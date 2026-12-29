using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private sealed record CourtEventSource(int CaseId, string Instance, int? CourtId, string? Name,
        string? Number, string? Room, string? Url);

    private async Task<ILookup<int, CourtEventSource>> LoadCourtEventSourcesAsync(int[] caseIds, CancellationToken ct)
    {
        if (caseIds.Length == 0) return Enumerable.Empty<CourtEventSource>().ToLookup(row => row.CaseId);
        var rows = await _db.ClientCaseCourtInstances.AsNoTracking()
            .Where(row => caseIds.Contains(row.ClientCaseId))
            .Select(row => new CourtEventSource(row.ClientCaseId, row.Instance, row.CourtId,
                row.CourtName, row.CourtCaseNumber, row.Courtroom, row.CourtUrl))
            .ToListAsync(ct);
        return rows.ToLookup(row => row.CaseId);
    }

    private static (string? Name, string? Number, string? Room) ResolveCourtEventFields(
        ClientCase clientCase, IEnumerable<CourtEventSource> sources, string instance, int? courtId)
    {
        CourtEventSource? selected = null;
        var caseUrl = NormalizeOptional(clientCase.CourtUrl);
        var matchingUrls = 0;
        var legacyFirst = instance == "first";
        foreach (var source in sources)
        {
            legacyFirst = false;
            if (caseUrl is not null && NormalizeOptional(source.Url) == caseUrl) matchingUrls++;
            if (NormalizeCourtInstance(source.Instance) != instance) continue;
            if (selected is not null) return default;
            selected = source;
        }
        if (courtId.HasValue && selected?.CourtId != courtId) return default;

        // A case can be linked directly to an appeal or share an old URL
        // across two instances. Only a unique matching link identifies it.
        var inherit = legacyFirst || (matchingUrls == 1 && selected is not null && NormalizeOptional(selected.Url) == caseUrl);
        return (
            NormalizeOptional(selected?.Name) ?? (inherit ? NormalizeOptional(clientCase.CourtName) : null),
            NormalizeOptional(selected?.Number) ?? (inherit ? NormalizeOptional(clientCase.CourtCaseNumber) : null),
            NormalizeOptional(selected?.Room) ?? (inherit ? NormalizeOptional(clientCase.Courtroom) : null));
    }

    private Task<IActionResult> WithCurrentCourtWriteAsync(int id, Func<ClientCase, Task<IActionResult>> write, CancellationToken ct)
        => CaseEditTransaction.RunRelatedAsync(_db, User, id, async (clientCase, _) =>
        {
            if (!await HasCurrentCourtCheckActorAsync(ct)) return Unauthorized();
            return await write(clientCase);
        }, ct);

    private async Task CompleteCourtWriteAsync(IActionResult result, bool journalChanged, Func<Task>? notifyAfterCommit, CancellationToken ct,
        long? notificationId = null)
    {
        if (result is not (OkObjectResult or CreatedResult or NoContentResult)) return;
        if (notificationId.HasValue && _notificationService is IDurableCourtNotificationService durable)
        {
            await DispatchAcceptedCaseEditNotificationsAsync([notificationId.Value], durable, ct);
            return;
        }
        if (notifyAfterCommit is not null)
        {
            await notifyAfterCommit();
            await _db.SaveChangesAsync(ct);
        }
        if (journalChanged) await _realtimePublisher.PublishTaskJournalChangedAsync(ct);
    }

    private async Task<long?> QueueCourtNotificationAsync(ClientCase clientCase, CaseCourtNotificationRequest request,
        int? actorUserId, string actorName, CancellationToken ct)
    {
        if (_notificationService is not IDurableCourtNotificationService) return null;
        if (ClientCaseStageClassifier.IsPretrial(clientCase))
        {
            if (!request.JournalChanged) return null;
            request = new("journal", "updated", null, null, true);
        }
        return (await new CaseCourtNotificationQueue(_db).EnqueueBatchAsync(clientCase, actorUserId ?? 0, actorName, [request], ct)).Single();
    }

    private async Task PinCourtEventDeadlineRowsAsync(int caseId, CancellationToken ct)
    {
        if (!_db.Database.IsNpgsql()) return;
        await _db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT "Id" FROM "ClientCaseProceduralDeadlines" WHERE "ClientCaseId" = {caseId} ORDER BY "Id" FOR UPDATE NOWAIT;
            SELECT "Id" FROM "ClientCaseCourtEvents" WHERE "ClientCaseId" = {caseId} ORDER BY "Id" FOR UPDATE NOWAIT;
            """, ct);
        await CaseEditTransaction.LockLinkedTasksAsync(_db, [caseId], ct);
    }

    private async Task PinCourtRelatedPartyAsync(int caseId, int? id, CancellationToken ct)
    {
        if (id.HasValue && _db.Database.IsNpgsql())
            await _db.Database.ExecuteSqlInterpolatedAsync($"SELECT \"Id\" FROM \"ClientCaseRelatedParties\" WHERE \"Id\" = {id.Value} AND \"ClientCaseId\" = {caseId} FOR SHARE NOWAIT", ct);
    }

    private async Task PinCourtPartyForWriteAsync(int caseId, int id, CancellationToken ct)
    {
        if (_db.Database.IsNpgsql())
            await _db.Database.ExecuteSqlInterpolatedAsync($"SELECT \"Id\" FROM \"ClientCaseCourtParties\" WHERE \"Id\" = {id} AND \"ClientCaseId\" = {caseId} FOR UPDATE NOWAIT", ct);
    }

    private async Task PinCourtDirectoryItemAsync(int? id, CancellationToken ct)
    {
        if (id.HasValue && _db.Database.IsNpgsql())
            await _db.Database.ExecuteSqlInterpolatedAsync($"SELECT \"Id\" FROM \"ClientCaseCourts\" WHERE \"Id\" = {id.Value} FOR SHARE NOWAIT", ct);
    }

    private async Task PinCourtComplaintDocumentAsync(int caseId, int? id, CancellationToken ct)
    {
        if (id.HasValue && _db.Database.IsNpgsql())
            await _db.Database.ExecuteSqlInterpolatedAsync($"SELECT \"Id\" FROM \"ClientCaseDocuments\" WHERE \"Id\" = {id.Value} AND \"ClientCaseId\" = {caseId} FOR SHARE NOWAIT", ct);
    }

    private async Task<ClientCaseCourtComplaint?> LoadCourtComplaintForWriteAsync(int caseId, string instance, int complaintId, CancellationToken ct)
    {
        var parent = await LoadCourtBindingInstanceAsync(caseId, instance, ct);
        if (parent is null) return null;
        if (_db.Database.IsNpgsql())
            await _db.Database.ExecuteSqlInterpolatedAsync($"SELECT \"Id\" FROM \"ClientCaseCourtComplaints\" WHERE \"Id\" = {complaintId} AND \"ClientCaseId\" = {caseId} AND \"CourtInstanceId\" = {parent.Id} FOR UPDATE NOWAIT", ct);
        return await _db.ClientCaseCourtComplaints.FirstOrDefaultAsync(row => row.Id == complaintId
            && row.ClientCaseId == caseId && row.CourtInstanceId == parent.Id && !row.IsArchived, ct);
    }
}
