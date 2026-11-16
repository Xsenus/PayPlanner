using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Cases;

namespace PayPlanner.Api.Services;

public static class ClientCaseFinalReportTaskService
{
    public const string AssigneeUserIdSettingKey = "tasks.automation.caseFinalReport.assigneeUserId";
    public const string TaskTag = "case-final-report";
    internal const string AssigneeAccessError = "Ответственному за итоговые отчёты нужен доступ ко всем делам и к журналу задач.";
    private const string TaskTitle = "Закрыть дело, сформировать отчёт";

    public sealed record Assignee(int Id, string Name, string Email, bool IsAdmin, bool CanEditOwnTasks);

    internal static string MissingAssigneeError(bool bulk = false)
        => $"Перед закрытием {(bulk ? "дел" : "дела")} выберите в настройках журнала задач ответственного за итоговые отчёты с доступом ко всем делам и к журналу задач.";

    public static async Task<HashSet<int>> FilterCourtCaseIdsAsync(
        PaymentContext db,
        IReadOnlyCollection<ClientCase> cases,
        CancellationToken ct)
    {
        var result = cases.Where(HasCourtFields).Select(item => item.Id).ToHashSet();
        var remainingIds = cases.Select(item => item.Id).Where(id => id > 0 && !result.Contains(id)).ToArray();
        if (remainingIds.Length == 0) return result;

        var relatedIds = await db.ClientCases.AsNoTracking()
            .Where(item => remainingIds.Contains(item.Id)
                && (item.CourtInstances.Any()
                    || item.CourtEvents.Any()
                    || item.CourtParties.Any(party => !party.IsArchived)))
            .Select(item => item.Id)
            .ToListAsync(ct);
        result.UnionWith(relatedIds);
        return result;
    }

    public static bool HasCourtFields(ClientCase item)
        => !string.IsNullOrWhiteSpace(item.CourtName)
            || !string.IsNullOrWhiteSpace(item.OurCourtRole)
            || !string.IsNullOrWhiteSpace(item.CourtCaseNumber)
            || !string.IsNullOrWhiteSpace(item.JudicialUid)
            || !string.IsNullOrWhiteSpace(item.CourtUrl)
            || item.NextHearingAt.HasValue;

    public static Task<Assignee?> ResolveAssigneeAsync(PaymentContext db, CancellationToken ct)
        => ResolveAssigneeAsync(db, null, ct, lockAccess: false);

    internal static async Task<Assignee?> ResolveAssigneeForClosureAsync(PaymentContext db, int? actorId, CancellationToken ct)
    {
        if (db.Database.IsNpgsql())
        {
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT \"Key\" FROM \"SystemSettings\" WHERE \"Key\" = {AssigneeUserIdSettingKey} FOR SHARE NOWAIT", ct);
        }

        return await ResolveAssigneeAsync(db, actorId, ct, lockAccess: true);
    }

    private static async Task<Assignee?> ResolveAssigneeAsync(PaymentContext db, int? actorId, CancellationToken ct, bool lockAccess)
    {
        var raw = await db.SystemSettings.AsNoTracking()
            .Where(setting => setting.Key == AssigneeUserIdSettingKey)
            .Select(setting => setting.Value)
            .FirstOrDefaultAsync(ct);
        if (!int.TryParse(raw, out var userId) || userId <= 0)
        {
            return null;
        }

        if (lockAccess && userId != actorId)
            await CaseEditTransaction.LockUserAccessAsync(db, userId, ct);

        return (await GetEligibleAssigneesAsync(db, ct, userId)).SingleOrDefault();
    }

    public static async Task<IReadOnlyList<Assignee>> GetEligibleAssigneesAsync(PaymentContext db, CancellationToken ct, int? userId = null)
    {
        var candidates = await db.Users.AsNoTracking()
            .Where(user => user.IsActive && user.IsApproved && (!userId.HasValue || user.Id == userId.Value))
            .Select(user => new
            {
                user.Id,
                user.FullName,
                user.Email,
                RoleName = user.Role == null ? null : user.Role.Name,
                CaseScope = db.RolePermissions
                    .Where(permission => permission.RoleId == user.RoleId && permission.Section == RolePermissionCatalog.Cases && permission.CanView)
                    .Select(permission => permission.ViewScope)
                    .FirstOrDefault(),
                CanEditVisibleTasks = db.RolePermissions
                    .Where(permission => permission.RoleId == user.RoleId && permission.Section == RolePermissionCatalog.Tasks && permission.CanView)
                    .Select(permission => (bool?)permission.CanEdit)
                    .FirstOrDefault(),
            })
            .ToListAsync(ct);
        return candidates
            .Select(candidate => new { Candidate = candidate, IsAdmin = string.Equals(candidate.RoleName, "admin", StringComparison.OrdinalIgnoreCase) })
            .Where(entry => entry.IsAdmin
                || entry.Candidate.CanEditVisibleTasks.HasValue
                    && DataVisibilityScope.Normalize(entry.Candidate.CaseScope, DataVisibilityScope.Own) == DataVisibilityScope.All)
            .Select(entry => new Assignee(entry.Candidate.Id,
                string.IsNullOrWhiteSpace(entry.Candidate.FullName) ? entry.Candidate.Email : entry.Candidate.FullName.Trim(),
                entry.Candidate.Email, entry.IsAdmin, entry.IsAdmin || entry.Candidate.CanEditVisibleTasks == true))
            .ToArray();
    }

    public static async Task<int> CreateForClosedCasesAsync(
        PaymentContext db,
        IReadOnlyCollection<int> clientCaseIds,
        Assignee assignee,
        int? actorUserId,
        string? actorName,
        CancellationToken ct)
    {
        var ids = clientCaseIds.Where(id => id > 0).Distinct().ToArray();
        if (ids.Length == 0) return 0;

        var existingCaseIds = await db.TaskJournalItems.AsNoTracking()
            .Where(task => task.ClientCaseId.HasValue && ids.Contains(task.ClientCaseId.Value)
                && task.IsCaseFinalReport && task.Status != "cancelled" && task.Status != "done")
            .Select(task => task.ClientCaseId!.Value)
            .Distinct()
            .ToListAsync(ct);
        var existing = existingCaseIds.ToHashSet();
        var cases = await db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Where(item => ids.Contains(item.Id))
            .ToListAsync(ct);

        var now = DateTime.UtcNow;
        var assigneeName = assignee.Name;
        var authorName = string.IsNullOrWhiteSpace(actorName) ? "Система" : actorName.Trim();
        var created = 0;
        foreach (var clientCase in cases)
        {
            if (!existing.Add(clientCase.Id)) continue;
            var ownerName = clientCase.Client?.Name
                ?? clientCase.LegalEntity?.ShortName
                ?? clientCase.LegalEntity?.FullName
                ?? $"Дело #{clientCase.Id}";
            var objectName = $"{ownerName.Trim()} - {clientCase.Title.Trim()}";
            var task = new TaskJournalItem
            {
                ClientCaseId = clientCase.Id,
                ClientId = clientCase.ClientId,
                LegalEntityId = clientCase.LegalEntityId,
                ObjectName = objectName.Length > 300 ? objectName[..300] : objectName,
                Title = TaskTitle,
                Description = "Проверьте завершение работы по делу, подготовьте итоговый отчёт и приложите подтверждающие документы. Срок через 10 дней после закрытия дела — внутренний рабочий ориентир.",
                AssigneeUserId = assignee.Id,
                AssigneeName = assigneeName,
                AuthorUserId = actorUserId ?? assignee.Id,
                AuthorName = authorName,
                DueAt = now.AddDays(10),
                PlannedDurationMinutes = 60,
                Type = "task",
                Priority = "normal",
                Status = "new",
                TagsJson = JsonSerializer.Serialize(new[] { TaskTag }),
                IsCaseFinalReport = true,
                RemindersJson = JsonSerializer.Serialize(new[] { "before3d", "before1d", "atDue", "dailyOverdue" }),
                ChannelsJson = JsonSerializer.Serialize(new[] { "inApp", "email" }),
                CreatedAt = now,
                UpdatedAt = now,
            };
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = assignee.Id,
                Role = "assignee",
                DisplayName = assigneeName,
                Email = assignee.Email,
                SortOrder = 0,
                ApprovalStatus = "pending",
                CreatedAt = now,
                UpdatedAt = now,
            });
            task.Comments.Add(new TaskJournalComment
            {
                AuthorUserId = actorUserId,
                AuthorName = authorName,
                Kind = "system",
                Text = "Задача на итоговый отчёт создана после закрытия дела.",
                MetadataJson = "{}",
                CreatedAt = now,
                UpdatedAt = now,
            });
            db.TaskJournalItems.Add(task);
            created++;
        }

        return created;
    }

    public static async Task<int> CancelForReopenedCasesAsync(
        PaymentContext db,
        IReadOnlyCollection<int> clientCaseIds,
        int? actorUserId,
        string? actorName,
        CancellationToken ct)
    {
        var ids = clientCaseIds.Where(id => id > 0).Distinct().ToArray();
        if (ids.Length == 0) return 0;

        var tasks = await db.TaskJournalItems
            .Where(task => task.ClientCaseId.HasValue && ids.Contains(task.ClientCaseId.Value)
                && task.IsCaseFinalReport && task.Status != "cancelled" && task.Status != "done")
            .ToListAsync(ct);
        var now = DateTime.UtcNow;
        foreach (var task in tasks)
        {
            task.Status = "cancelled";
            task.Result = "Дело снова открыто; итоговый отчёт потребуется после нового закрытия.";
            task.UpdatedAt = now;
            db.TaskJournalComments.Add(new TaskJournalComment
            {
                TaskJournalItemId = task.Id,
                AuthorUserId = actorUserId,
                AuthorName = string.IsNullOrWhiteSpace(actorName) ? "Система" : actorName.Trim(),
                Kind = "history",
                Text = "Дело открыто повторно. Задача итогового отчёта отменена.",
                MetadataJson = "{}",
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        return tasks.Count;
    }
}
