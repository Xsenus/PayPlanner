using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.Tasks;

namespace PayPlanner.Api.Services;

public sealed record HearingTaskCandidate(int Id, string Title, DateTime DueAt, string Version);
public sealed record HearingTaskRow(string Key, string Kind, DateTime HearingAt, DateTime DueAt, bool AllDay,
    string SourceTitle, string? CourtCaseNumber, string? CourtInstance, string Status, int? TaskId,
    bool CanCreate, IReadOnlyList<HearingTaskCandidate> Candidates);
public sealed record HearingTaskReview(int CaseId, bool ShowHearingWizard, bool SuggestHigherCourt, IReadOnlyList<HearingTaskRow> Items);
public sealed record HearingTaskDecision(string Key, DateTime HearingAt, DateTime DueAt, int? TaskId = null, string? TaskVersion = null);

public static partial class ClientCaseDeadlineTaskSyncService
{
    private const string LinkedHistory = "Задача связана с судебным заседанием по выбору сотрудника.";
    private const string WizardHistory = "Задача создана по выбору сотрудника в карточке судебного заседания.";

    // A deadline can change because the administrator changed the lead time.
    // Remember the sitting itself to distinguish that change from a reschedule.
    private static string HearingMetadata(CaseDeadline source)
        => source.TaskType == "courtHearing" && source.HearingAt is DateTime at
            ? JsonSerializer.Serialize(new { hearingSource = source.Key, instant = NormalizeDueAt(at, false).Ticks / 10, source.DateOnly }, JsonOptions)
            : "{}";

    internal static bool IsReservedTag(string? tag)
        => string.Equals(tag?.Trim(), DeadlineTag, StringComparison.OrdinalIgnoreCase)
            || tag?.Trim().StartsWith(DeadlineTag + ":", StringComparison.OrdinalIgnoreCase) == true;

    private sealed class PlannedTask(CaseDeadline deadline, TaskJournalItem? generated)
    {
        public CaseDeadline Deadline { get; } = deadline;
        public TaskJournalItem? Generated { get; } = generated;
        public TaskJournalItem? Existing { get; set; }
        public List<TaskJournalItem> Candidates { get; } = [];
        public DateTime DueAt => NormalizeDueAt(Deadline.DueAt!.Value, Deadline.DateOnly);
        public DateTime HearingAt => NormalizeDueAt(Deadline.HearingAt!.Value, false);
        public bool IsUpcoming(DateTime now) => Deadline.TaskType == "courtHearing" && Deadline.HearingAt.HasValue
            && (Deadline.DateOnly ? HearingAt.Date >= now.Date : HearingAt > now);
    }

    private static bool CanLink(TaskJournalItem task, CaseOwner owner)
        => task.ClientId == owner.ClientId && task.LegalEntityId == owner.LegalEntityId
            && task.Status is "new" or "inProgress" or "waiting" or "revision"
            && !task.IsCaseFinalReport && task.SalesRequestId is null
            && !task.RecurrenceEnabled && task.RecurrencePreviousTaskId is null
            && (task.ClientCaseId.HasValue || (task.BillingInvoiceId is null && task.BillingContractId is null
                && string.IsNullOrEmpty(task.BillingModeSnapshot) && !task.ContractorPaymentEnabled && task.ContractorPaymentId is null));

    private static async Task<List<PlannedTask>> PlanTasksAsync(PaymentContext db, ClientCase clientCase, CaseOwner owner,
        IReadOnlyList<CaseDeadline> sources, DateTime now, bool readOnly, CancellationToken ct)
    {
        // User-facing labels alone never authorize the synchronizer to change a task.
        var generatedQuery = db.TaskJournalItems.Where(task => task.ClientCaseId == clientCase.Id
            && task.TagsJson.Contains(DeadlineTag) && task.Comments.Any(comment => comment.Kind == "system"
                && (comment.Text == GeneratedHearingHistory || comment.Text == WizardHistory
                    || comment.Text == GeneratedControlHistory || comment.Text == GeneratedAppealHistory)));
        var generated = readOnly
            ? await generatedQuery.AsNoTracking().Where(task => task.Type == "courtHearing").ToListAsync(ct)
            : await generatedQuery.Include(task => task.Participants).ToListAsync(ct);
        var tagged = generated.Where(task => task.ClientCaseId == clientCase.Id)
            .Select(task => (Task: task, Tags: DeserializeList(task.TagsJson))).ToArray();
        var byTag = tagged.SelectMany(row => row.Tags.Select(tag => (tag, row.Task)))
            .ToLookup(row => row.tag, row => row.Task, StringComparer.OrdinalIgnoreCase);
        var closedIds = generated.Where(task => task.Type == "courtHearing" && ClosedTaskStatuses.Contains(task.Status))
            .Select(task => task.Id).ToArray();
        var closedSources = closedIds.Length == 0 ? new Dictionary<int, string?>()
            : await db.TaskJournalItems.AsNoTracking().Where(task => closedIds.Contains(task.Id))
                .Select(task => new
                {
                    task.Id,
                    Source = task.Comments.Where(comment => comment.Kind == "system" && comment.MetadataJson.StartsWith("{\"hearingSource\":"))
                        .OrderByDescending(comment => comment.Id).Select(comment => comment.MetadataJson).FirstOrDefault(),
                }).ToDictionaryAsync(task => task.Id, task => task.Source, ct);
        var plan = new List<PlannedTask>();
        foreach (var deadline in WithHearingAttendance(sources, tagged))
        {
            var tasks = byTag[BuildDeadlineTag(deadline.Key)]
                .OrderBy(task => ClosedTaskStatuses.Contains(task.Status))
                .ThenByDescending(task => task.UpdatedAt ?? task.CreatedAt)
                .ThenByDescending(task => task.Id);
            if (!readOnly && deadline.TaskType == "courtHearing" && !deadline.HearingAt.HasValue)
            {
                // A cancelled/removed sitting can have several historical automation rows.
                // Retire all open rows for this exact role in the same transaction.
                foreach (var task in tasks.Where(task => task.Type == "courtHearing"
                    && !ClosedTaskStatuses.Contains(task.Status)).DistinctBy(task => task.Id))
                    plan.Add(new PlannedTask(deadline, task));
                continue;
            }
            var generatedTask = tasks.FirstOrDefault();
            var slot = new PlannedTask(deadline, generatedTask);
            plan.Add(slot);
            if (deadline.TaskType != "courtHearing" || !deadline.HearingAt.HasValue) continue;
            if (generatedTask is not null && !ClosedTaskStatuses.Contains(generatedTask.Status))
                slot.Existing = generatedTask;
            else
            {
                // A restored court source may require work again. A user's cancellation does not.
                slot.Existing = tasks.FirstOrDefault(task =>
                    (closedSources.GetValueOrDefault(task.Id) is { } source
                        ? source == HearingMetadata(deadline)
                        : task.DueAt == slot.DueAt || (!deadline.IsAttendance && task.DueAt == NormalizeDueAt(slot.HearingAt, deadline.DateOnly)))
                    && !(task.Status == "cancelled" && task.Result == CancelledHearingResult));
            }
        }

        var hearings = plan.Where(slot => slot.Deadline.TaskType == "courtHearing" && slot.Deadline.HearingAt.HasValue)
            .OrderByDescending(slot => slot.Deadline.IsAttendance)
            .ThenBy(slot => slot.HearingAt).ThenBy(slot => slot.Deadline.Key, StringComparer.Ordinal).ToArray();
        if (hearings.Length == 0) return plan;
        var dueTimes = hearings.Select(slot => slot.DueAt).Distinct().ToArray();
        var manualQuery = db.TaskJournalItems.AsNoTracking()
            .Where(task => task.Type == "courtHearing" && dueTimes.Contains(task.DueAt)
                && (task.ClientCaseId == clientCase.Id || (task.ClientCaseId == null
                    && task.ClientId == owner.ClientId && task.LegalEntityId == owner.LegalEntityId
                    && task.Status != "cancelled" && task.Status != "done")));
        if (readOnly) manualQuery = manualQuery.Include(task => task.Participants);
        var generatedIds = generated.Select(task => task.Id).ToArray();
        var manual = await manualQuery.Where(task => !generatedIds.Contains(task.Id)).OrderBy(task => task.Id)
            .Select(task => new
            {
                Task = task,
                Linked = task.Comments.Any(comment => comment.Kind == "system" && comment.Text == LinkedHistory),
            }).ToArrayAsync(ct);
        if (manual.Length == 0) return plan;

        // An explicit link remains reserved even when its hearing has moved or been cancelled.
        var byTime = manual.Where(row => !row.Linked || !DeserializeList(row.Task.TagsJson).Any(IsReservedTag))
            .Select(row => row.Task).OrderBy(task => ClosedTaskStatuses.Contains(task.Status)).ToLookup(task => task.DueAt);
        var linked = manual.Where(row => row.Linked && row.Task.ClientCaseId == clientCase.Id).Select(row => row.Task)
            .SelectMany(task => DeserializeList(task.TagsJson).Where(IsReservedTag).Select(tag => (tag, task)))
            .ToLookup(row => row.tag, row => row.task, StringComparer.OrdinalIgnoreCase);
        var used = new HashSet<int>();
        // Resolve explicit links before matching by time. One manual task can cover only one role,
        // even when two courts sit simultaneously or preparation coincides with another hearing.
        foreach (var slot in hearings)
        {
            var bound = linked[BuildDeadlineTag(slot.Deadline.Key)]
                .FirstOrDefault(task => task.DueAt == slot.DueAt && used.Add(task.Id));
            if (bound is not null) slot.Existing = bound;
        }
        foreach (var slot in hearings)
        {
            if (slot.Existing is not null && (slot.Existing != slot.Generated
                || slot.Existing.DueAt == slot.DueAt || ClosedTaskStatuses.Contains(slot.Existing.Status))) continue;

            var sameTime = byTime[slot.DueAt];
            var current = sameTime.FirstOrDefault(task => task.ClientCaseId == clientCase.Id && used.Add(task.Id));
            if (current is not null)
            {
                slot.Existing = current;
                if (!ClosedTaskStatuses.Contains(current.Status))
                    slot.Candidates.AddRange(sameTime.Where(task => task.ClientCaseId == clientCase.Id
                        && CanLink(task, owner) && !DeserializeList(task.TagsJson).Any(IsReservedTag)));
            }
            else if (slot.IsUpcoming(now))
            {
                slot.Candidates.AddRange(sameTime.Where(task => task.ClientCaseId is null
                    && CanLink(task, owner) && !DeserializeList(task.TagsJson).Any(IsReservedTag)));
            }
        }
        return plan;
    }

    private static string CandidateVersion(TaskJournalItem task)
        => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            task.Id,
            task.ClientCaseId,
            task.ClientId,
            task.LegalEntityId,
            task.Type,
            task.Title,
            task.Status,
            DueAt = task.DueAt.Ticks,
            UpdatedAt = task.UpdatedAt?.Ticks,
            task.TagsJson,
            task.AuthorUserId,
            task.AssigneeUserId,
            task.StatusTransitionToken,
        })));

    internal static async Task<(HearingTaskReview Review, bool Changed)> ReviewHearingsAsync(PaymentContext db,
        ClientCase clientCase, CourtTaskSettings settings, SectionAccessContext? access, bool editCase,
        string actorName, HearingTaskDecision? request, CancellationToken ct)
    {
        HearingTaskReview Empty() => new(clientCase.Id, settings.ShowHearingWizard, settings.SuggestHigherCourt, []);
        var owner = ResolveOwner(clientCase);
        if (access?.Permission?.CanView != true || owner is null || IsFinishedCaseStatus(clientCase.Status))
        {
            if (request is not null) throw new DbUpdateConcurrencyException();
            return (Empty(), false);
        }
        var now = DateTime.UtcNow;
        var sources = BuildDeadlines(clientCase, new HashSet<int>(), settings)
            .Where(source => source.TaskType == "courtHearing" && source.HearingAt.HasValue
                && (source.DateOnly ? source.HearingAt.Value.Date >= now.Date : source.HearingAt > now)).ToArray();
        if (sources.Length == 0)
        {
            if (request is not null) throw new DbUpdateConcurrencyException();
            return (Empty(), false);
        }
        var plan = await PlanTasksAsync(db, clientCase, owner.Value, sources, now, readOnly: true, ct);
        var slots = plan.Where(slot => slot.IsUpcoming(now))
            .OrderBy(slot => slot.HearingAt).ThenBy(slot => slot.Deadline.IsAttendance).ToArray();
        var ids = slots.SelectMany(slot => slot.Candidates.Select(task => task.Id)
            .Append(slot.Existing?.Id ?? 0)).Where(id => id > 0).Distinct().ToArray();
        var visibleIds = ids.Length == 0 ? new HashSet<int>() : await db.TaskJournalItems.AsNoTracking()
            .ApplyTaskVisibility(access.Visibility, db).Where(task => ids.Contains(task.Id)).Select(task => task.Id).ToHashSetAsync(ct);
        var restrictExecutor = editCase && slots.Any(slot => slot.Candidates.Count > 0)
            && await TaskModificationPolicy.RestrictExecutorAsync(db, ct);

        HearingTaskRow Map(PlannedTask slot)
        {
            var hearing = slot.Deadline;
            var existing = slot.Existing;
            var visible = existing is not null && visibleIds.Contains(existing.Id);
            var status = existing is null ? "missing"
                : visible && ClosedTaskStatuses.Contains(existing.Status) ? existing.Status : "existing";
            var candidates = slot.Candidates.Where(task => editCase && visibleIds.Contains(task.Id)
                    && TaskModificationPolicy.Allows(task, access.Visibility.UserId, access.Visibility.IsAdmin,
                        access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor))
                .Select(task => new HearingTaskCandidate(task.Id, task.Title, slot.DueAt, CandidateVersion(task))).ToArray();
            return new(hearing.Key, hearing.IsAttendance ? "attendance" : "preparation", slot.HearingAt, slot.DueAt,
                hearing.DateOnly, string.IsNullOrWhiteSpace(hearing.SourceTitle) ? "Судебное заседание" : hearing.SourceTitle,
                hearing.CourtEvent?.CourtCaseNumber, hearing.CourtEvent?.CourtInstance,
                status, visible ? existing!.Id : null, editCase && access.Permission.CanCreate && existing is null, candidates);
        }

        var review = Empty() with { Items = slots.Select(Map).ToArray() };
        if (request is null) return (review, false);
        var row = review.Items.SingleOrDefault(item => item.Key == request.Key
            && item.HearingAt == request.HearingAt && item.DueAt == request.DueAt);
        if (row is null) throw new DbUpdateConcurrencyException();
        var selected = slots.Single(slot => slot.Deadline.Key == request.Key);
        var actorId = access.Visibility.UserId;
        if (request.TaskId is int taskId)
        {
            if (row.TaskId == taskId && row.Candidates.Count == 0
                && selected.Existing != selected.Generated
                && HasTag(selected.Existing!, BuildDeadlineTag(row.Key))) return (review, false);
            if (!row.Candidates.Any(task => task.Id == taskId && task.Version == request.TaskVersion))
                throw new DbUpdateConcurrencyException();

            // CaseTaskSyncScope pins case-owned rows. A candidate without a case can be
            // selected in a second case at the same time, so lock it and its executors too.
            if (db.Database.IsNpgsql())
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    SELECT "Id" FROM "TaskJournalItems" WHERE "Id" = {taskId} FOR UPDATE NOWAIT;
                    SELECT "Id" FROM "TaskJournalParticipants" WHERE "TaskJournalItemId" = {taskId} ORDER BY "Id" FOR SHARE NOWAIT;
                    """, ct);
            var task = await db.TaskJournalItems.Include(item => item.Participants).ApplyTaskVisibility(access.Visibility, db)
                .SingleOrDefaultAsync(item => item.Id == taskId, ct);
            if (task is null || CandidateVersion(task) != request.TaskVersion || !CanLink(task, owner.Value)
                || !TaskModificationPolicy.Allows(task, actorId, access.Visibility.IsAdmin,
                    access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor))
                throw new DbUpdateConcurrencyException();
            task.ClientCaseId = clientCase.Id;
            task.TagsJson = SerializeList([.. DeserializeList(task.TagsJson), BuildDeadlineTag(row.Key)]);
            task.UpdatedAt = now;
            AddHistory(db, task, actorId, actorName, LinkedHistory, now);
        }
        else
        {
            if (selected.Existing is not null && selected.Existing == selected.Generated && row.Status == "existing")
                return (review, false);
            if (!row.CanCreate) throw new DbUpdateConcurrencyException();
            var assignee = await ResolveAssigneeAsync(db, clientCase, actorId, ct);
            var task = BuildTask(clientCase, owner.Value, selected.Deadline, row.DueAt, assignee?.Id ?? actorId,
                assignee is null ? actorName : DisplayName(assignee), assignee?.Email ?? "", actorId, actorName, now);
            task.Comments.Single().Text = WizardHistory;
            db.TaskJournalItems.Add(task);
            await TaskBillingDefaults.ApplyAsync(db, [task], now, ct,
                selected.Deadline.IsAttendance ? new HashSet<TaskJournalItem> { task } : null);
        }
        db.SetAuditReason($"Задача судебного заседания по делу #{clientCase.Id}.");
        await db.SaveChangesAsync(ct);
        var updated = await ReviewHearingsAsync(db, clientCase, settings, access, editCase, actorName, null, ct);
        return (updated.Review, true);
    }
}
