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
    bool CanCreate, IReadOnlyList<HearingTaskCandidate> Candidates,
    string? AssigneeName = null, string? AssignmentVersion = null);
public sealed record HearingTaskReview(int CaseId, bool ShowHearingWizard, bool SuggestHigherCourt, IReadOnlyList<HearingTaskRow> Items,
    int? DefaultAssigneeId = null, string? DefaultAssigneeName = null, bool CanSetDefault = false, bool CanAssignOnCreate = false);
public sealed record HearingTaskDecision(string Key, DateTime HearingAt, DateTime DueAt, int? TaskId = null, string? TaskVersion = null,
    int? AssigneeUserId = null, bool RememberAssignee = false, int? ExpectedDefaultId = null);

public static partial class ClientCaseDeadlineTaskSyncService
{
    private const string DuplicateHearingResult = "Дублирующая автоматическая задача заседания отменена. Основная задача сохранена.";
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
        public string? LastHearingMetadata { get; init; }
        public TaskJournalItem? Existing { get; set; }
        public List<TaskJournalItem> Candidates { get; } = [];
        public Dictionary<int, PlannedTask> Reassignments { get; } = [];
        public bool Protected { get; init; }
        public bool HasProtectedMismatch => Protected && Existing is not null && Existing == Generated && Existing.DueAt != DueAt;
        public bool Duplicate { get; init; }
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

    private static bool HasProtectedHearingData(TaskJournalItem task, CaseOwner owner)
        => task.Type != "courtHearing" || task.ClientId != owner.ClientId || task.LegalEntityId != owner.LegalEntityId
            || task.IsCaseFinalReport || task.SalesRequestId.HasValue || task.IsUnderControl || task.RecurrenceEnabled
            || task.RecurrencePreviousTaskId.HasValue || task.Status is "onApproval" or "approved" or "overdueApproval"
            || task.BillingInvoiceId.HasValue || task.BillingContractId.HasValue || !string.IsNullOrEmpty(task.BillingModeSnapshot)
            || task.ContractorPaymentEnabled || task.ContractorPaymentId.HasValue || task.ContractorPaymentAmount.GetValueOrDefault() != 0
            || task.ContractorPaymentDueDate.HasValue || task.ContractorPaymentOnResult
            || task.ContractorPaymentResultDelayDays.GetValueOrDefault() != 0;

    private static bool CanReassignHearing(TaskJournalItem task, CaseOwner owner)
        => task.Status == "new" && !HasProtectedHearingData(task, owner)
            && task.ClientBillingClassification != TaskClientBillingClassification.Billable
            && (task.BillingDecisionAt is null || task.BillingDecisionAt == task.CreatedAt)
            && string.IsNullOrEmpty(task.Result) && task.ApprovalDueAt is null;

    private static IQueryable<TaskJournalItem> UneditedHearingTasks(PaymentContext db, IQueryable<TaskJournalItem> query)
    {
        query = query.Where(task => task.Comments.Any(comment =>
            comment.Kind == "system" && comment.Text == GeneratedHearingHistory));
        if (!db.UseObjectAuditModel)
            return query.Where(task => task.UpdatedAt == null || task.UpdatedAt == task.CreatedAt);

        // ApplyAuditMetadata stamps UpdatedAt on INSERT, after the task was constructed.
        // Verify that exact creation stamp and reject all subsequent edits, even within one tick.
        return query.Where(task => db.ObjectAuditEvents.Any(entry => entry.ObjectType == "task-journal-item"
                && entry.ObjectId == task.Id && entry.Action == "Created" && entry.CreatedAt == task.UpdatedAt)
            && !db.ObjectAuditEvents.Any(entry => entry.ObjectType == "task-journal-item"
                && entry.ObjectId == task.Id && entry.Action != "Created"));
    }

    private static bool MatchesLegacyHearing(TaskJournalItem task, CaseDeadline deadline)
    {
        var hearingAt = NormalizeDueAt(deadline.HearingAt!.Value, false);
        if (deadline.IsAttendance) return task.DueAt == NormalizeDueAt(hearingAt, deadline.DateOnly);
        // Through 1.14.993 the lead time was always three days. The newly configured
        // due date cannot identify old work: moving the hearing may produce that same date.
        if (task.DueAt == NormalizeDueAt(hearingAt.AddDays(-3), deadline.DateOnly)) return true;
        // The earliest hearing tasks were due at the sitting itself.
        return task.Title is not ("Подготовиться к заседанию" or RescheduledHearingTaskTitle)
            && task.DueAt == NormalizeDueAt(hearingAt, deadline.DateOnly);
    }

    private static async Task<List<PlannedTask>> PlanTasksAsync(PaymentContext db, ClientCase clientCase, CaseOwner owner,
        IReadOnlyList<CaseDeadline> sources, DateTime now, bool readOnly, CancellationToken ct)
    {
        // User-facing labels alone never authorize the synchronizer to change a task.
        var generatedQuery = db.TaskJournalItems.Where(task => task.ClientCaseId == clientCase.Id
            && task.TagsJson.Contains(DeadlineTag) && task.Comments.Any(comment => comment.Kind == "system"
                && (comment.Text == GeneratedHearingHistory || comment.Text == WizardHistory
                    || comment.Text == GeneratedControlHistory || comment.Text == GeneratedAppealHistory)));
        var generated = readOnly
            ? await generatedQuery.AsNoTracking().Include(task => task.Participants)
                .Where(task => task.Type == "courtHearing").ToListAsync(ct)
            : await generatedQuery.Include(task => task.Participants).ToListAsync(ct);
        var activeIds = generated.Where(task => task.Type == "courtHearing" && !ClosedTaskStatuses.Contains(task.Status))
            .Select(task => task.Id).ToArray();
        var protectedIds = activeIds.Length == 0 ? new HashSet<int>() : await db.TaskJournalItems.AsNoTracking()
            .Where(task => activeIds.Contains(task.Id) && (task.Files.Any() || task.Comments.Any(comment => comment.Kind != "system")
                || db.TaskTimeEntries.Any(entry => entry.TaskId == task.Id)
                || task.DeadlineChangeRequests.Any(request => request.Status == "pending")
                || db.ContractTerminationConfirmationRequests.Any(request => request.TaskId == task.Id
                    && request.DeliveryState != ContractTerminationConfirmationRequest.Unavailable
                    && request.Process.CompletedAtUtc == null && request.Process.ConfirmationDocumentId == null)))
            .Select(task => task.Id).ToHashSetAsync(ct);
        bool Protected(TaskJournalItem task) => protectedIds.Contains(task.Id) || HasProtectedHearingData(task, owner);
        var tagged = generated.Where(task => task.ClientCaseId == clientCase.Id)
            .Select(task => (Task: task, Tags: DeserializeList(task.TagsJson))).ToArray();
        var byTag = tagged.SelectMany(row => row.Tags.Select(tag => (tag, row.Task)))
            .ToLookup(row => row.tag, row => row.Task, StringComparer.OrdinalIgnoreCase);
        // Open preparations also need their last hearing instant when the lead time changes.
        var hearingIds = generated.Where(task => task.Type == "courtHearing" && (!readOnly || ClosedTaskStatuses.Contains(task.Status)))
            .Select(task => task.Id).ToArray();
        var hearingSources = hearingIds.Length == 0 ? new Dictionary<int, string?>()
            : await db.TaskJournalItems.AsNoTracking().Where(task => hearingIds.Contains(task.Id))
                .Select(task => new
                {
                    task.Id,
                    Source = task.Comments.Where(comment => comment.Kind == "system" && comment.MetadataJson.StartsWith("{\"hearingSource\":"))
                        .OrderByDescending(comment => comment.Id).Select(comment => comment.MetadataJson).FirstOrDefault(),
                }).ToDictionaryAsync(task => task.Id, task => task.Source, ct);
        var plan = new List<PlannedTask>();
        foreach (var deadline in WithHearingAttendance(sources, tagged))
        {
            // Determine coverage before ranking by status. An open task on an old date
            // must not displace work already completed or cancelled by the user for this sitting.
            string? metadata = null;
            bool CoversHearing(TaskJournalItem task)
            {
                if (deadline.TaskType != "courtHearing" || !deadline.HearingAt.HasValue) return false;
                if (!ClosedTaskStatuses.Contains(task.Status))
                    return task.DueAt == NormalizeDueAt(deadline.DueAt!.Value, deadline.DateOnly);
                if (task.Status == "cancelled" && task.Result is CancelledHearingResult or DuplicateHearingResult)
                    return false; // A restored court source may require new work.
                return hearingSources.GetValueOrDefault(task.Id) is { } source
                    ? source == (metadata ??= HearingMetadata(deadline))
                    : MatchesLegacyHearing(task, deadline);
            }

            var tasks = byTag[BuildDeadlineTag(deadline.Key)]
                .DistinctBy(task => task.Id)
                .OrderByDescending(CoversHearing)
                .ThenBy(task => ClosedTaskStatuses.Contains(task.Status))
                .ThenByDescending(task => deadline.TaskType == "courtHearing" && Protected(task))
                // A freshly inserted duplicate has a newer audit stamp. Keep the original ID.
                .ThenBy(task => deadline.TaskType == "courtHearing" && !ClosedTaskStatuses.Contains(task.Status) ? task.Id : 0)
                .ThenByDescending(task => task.UpdatedAt ?? task.CreatedAt)
                .ThenByDescending(task => task.Id);
            if (!readOnly && deadline.TaskType == "courtHearing" && !deadline.HearingAt.HasValue)
            {
                // A cancelled/removed sitting can have several historical automation rows.
                // Retire all open rows for this exact role in the same transaction.
                foreach (var task in tasks.Where(task => !Protected(task) && !ClosedTaskStatuses.Contains(task.Status)))
                    plan.Add(new PlannedTask(deadline, task));
                continue;
            }
            var generatedTask = tasks.FirstOrDefault();
            var slot = new PlannedTask(deadline, generatedTask)
            {
                LastHearingMetadata = generatedTask is null ? null : hearingSources.GetValueOrDefault(generatedTask.Id),
                Protected = deadline.TaskType == "courtHearing" && generatedTask is not null
                    && !ClosedTaskStatuses.Contains(generatedTask.Status) && Protected(generatedTask),
            };
            plan.Add(slot);
            if (!readOnly && deadline.TaskType == "courtHearing" && generatedTask is not null)
            {
                foreach (var copy in tasks.Skip(1).Where(task => !ClosedTaskStatuses.Contains(task.Status) && !Protected(task)))
                    plan.Add(new PlannedTask(deadline with { DueAt = null, HearingAt = null }, copy) { Duplicate = true });
            }
            if (deadline.TaskType != "courtHearing" || !deadline.HearingAt.HasValue) continue;
            if (generatedTask is not null && (!ClosedTaskStatuses.Contains(generatedTask.Status) || CoversHearing(generatedTask)))
                slot.Existing = generatedTask;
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
            if (slot.HasProtectedMismatch) continue;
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
        if (readOnly)
        {
            // Matching by time is provisional. The user may assign the manual task
            // to another simultaneous sitting of the same role, even after sync.
            var simultaneous = hearings.GroupBy(slot =>
                (slot.HearingAt, slot.DueAt, slot.Deadline.DateOnly, slot.Deadline.IsAttendance))
                .Where(group => group.Count() > 1 && group.Any(slot => slot.Candidates.Count > 0)).ToArray();
            var possibleIds = simultaneous.SelectMany(group => group)
                .Where(slot => slot.Existing is not null && slot.Existing == slot.Generated
                    && !slot.Protected && slot.Existing.DueAt == slot.DueAt && CanReassignHearing(slot.Existing, owner))
                .Select(slot => slot.Existing!.Id).ToArray();
            var movable = possibleIds.Length == 0 ? new HashSet<int>()
                : await UneditedHearingTasks(db, db.TaskJournalItems.AsNoTracking())
                    .Where(task => possibleIds.Contains(task.Id)).Select(task => task.Id).ToHashSetAsync(ct);
            foreach (var group in simultaneous)
            {
                var donors = group.Where(slot => slot.Existing is not null && slot.Existing != slot.Generated
                    && slot.Candidates.Any(candidate => candidate.Id == slot.Existing.Id)).ToArray();
                if (donors.Length == 0) continue;
                foreach (var recipient in group)
                {
                    if (recipient.Existing is not null && !movable.Contains(recipient.Existing.Id)) continue;
                    foreach (var donor in donors)
                    {
                        var candidate = donor.Existing!;
                        if (recipient.Candidates.Any(task => task.Id == candidate.Id)) continue;
                        recipient.Candidates.Add(candidate);
                        if (recipient.Existing is not null) recipient.Reassignments.Add(candidate.Id, donor);
                    }
                }
            }
        }
        return plan;
    }

    private static string CandidateVersion(ClientCase clientCase, TaskJournalItem task, PlannedTask slot)
    {
        // A manual task can be offered for several simultaneous hearings, even in
        // different cases. Bind the choice to both sources when exchanging tasks.
        static object Source(PlannedTask item)
        {
            var hearing = item.Deadline.CourtEvent;
            return new
            {
                item.Deadline.Key,
                item.Deadline.DateOnly,
                item.Deadline.SourceTitle,
                HearingAt = item.HearingAt.Ticks,
                DueAt = item.DueAt.Ticks,
                EventId = hearing?.Id,
                CourtId = hearing?.CourtId,
                CourtInstance = hearing?.CourtInstance,
                CourtName = hearing?.CourtName,
                CourtCaseNumber = hearing?.CourtCaseNumber,
                Courtroom = hearing?.Courtroom,
                JudgeName = hearing?.JudgeName,
                ExternalKey = hearing?.ExternalKey,
                SourceUrl = hearing?.SourceUrl,
            };
        }

        static object TaskState(TaskJournalItem item) => new
        {
            item.Id,
            item.ClientCaseId,
            item.ClientId,
            item.LegalEntityId,
            item.Type,
            item.Title,
            item.Status,
            DueAt = NormalizeDueAt(item.DueAt, false).Ticks,
            UpdatedAt = item.UpdatedAt is DateTime updated ? NormalizeDueAt(updated, false).Ticks : (long?)null,
            item.TagsJson,
            item.AuthorUserId,
            item.AssigneeUserId,
            item.AssigneeName,
            item.StatusTransitionToken,
            // Participant-only edits need not update the task's timestamp.
            Participants = item.Participants.OrderBy(p => p.Id).Select(p => new
            {
                p.Id,
                p.UserId,
                p.Role,
                p.SortOrder,
                p.DisplayName,
                p.Email,
                p.IsObserverSubscription,
                p.ApprovalStatus,
            }),
        };

        var context = new
        {
            clientCase.Id,
            clientCase.ClientId,
            clientCase.LegalEntityId,
            clientCase.CourtName,
            clientCase.CourtCaseNumber,
            Hearing = Source(slot),
            Task = TaskState(task),
            Reassign = slot.Reassignments.TryGetValue(task.Id, out var donor) ? new
            {
                Hearing = Source(donor),
                Task = TaskState(slot.Generated!),
                slot.Generated!.Description,
            } : null,
        };
        return Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(context)));
    }

    internal sealed record HearingAssignment(TaskJournalItem Task, bool Created, int? PreviousUserId = null, string? PreviousName = null);

    internal sealed record HearingResult(HearingTaskReview Review, bool Changed, HearingAssignment? Assignment = null);

    internal static async Task<HearingResult> ReviewHearingsAsync(PaymentContext db,
        ClientCase clientCase, CourtTaskSettings settings, SectionAccessContext? access, bool editCase,
        string actorName, HearingTaskDecision? request, CancellationToken ct)
    {
        HearingTaskReview Empty() => new(clientCase.Id, settings.ShowHearingWizard, settings.SuggestHigherCourt, []);
        var owner = ResolveOwner(clientCase);
        if (access?.Permission?.CanView != true || owner is null || IsFinishedCaseStatus(clientCase.Status))
        {
            if (request is not null) throw new DbUpdateConcurrencyException();
            return new(Empty(), false);
        }
        var now = DateTime.UtcNow;
        var preference = await ReadAssignmentAsync(db, clientCase, ct);
        var canAssignOnCreate = editCase && !clientCase.IsHiddenFromExecutor && access.Permission.CanCreate;
        var canSetDefault = canAssignOnCreate && (access.Permission.CanEdit || access.Permission.CanEditOthers);
        var summary = Empty() with
        {
            CanSetDefault = canSetDefault,
            CanAssignOnCreate = canAssignOnCreate,
            DefaultAssigneeId = canSetDefault ? preference.Id : null,
            DefaultAssigneeName = canSetDefault && preference.Employee is { } employee ? DisplayName(employee) : null,
        };
        if (request is { Key: "case-assignee" })
        {
            if (!canSetDefault || request.ExpectedDefaultId != preference.Id)
                throw new DbUpdateConcurrencyException();
            if (request.AssigneeUserId is int newId) await RequireEmployeeAsync(db, newId, ct);
            await SaveAssignmentAsync(db, clientCase.Id, request.AssigneeUserId, now, ct);
            db.SetAuditReason($"Исполнитель новых автозадач дела #{clientCase.Id}.");
            await db.SaveChangesAsync(ct);
            var refreshed = await ReviewHearingsAsync(db, clientCase, settings, access, editCase, actorName, null, ct);
            return new(refreshed.Review, true);
        }
        var sources = BuildDeadlines(clientCase, new HashSet<int>(), settings)
            .Where(source => source.TaskType == "courtHearing" && source.HearingAt.HasValue
                && (source.DateOnly ? source.HearingAt.Value.Date >= now.Date : source.HearingAt > now)).ToArray();
        if (sources.Length == 0)
        {
            if (request is not null) throw new DbUpdateConcurrencyException();
            return new(summary, false);
        }
        var plan = await PlanTasksAsync(db, clientCase, owner.Value, sources, now, readOnly: true, ct);
        var slots = plan.Where(slot => slot.IsUpcoming(now))
            .OrderBy(slot => slot.HearingAt).ThenBy(slot => slot.Deadline.IsAttendance).ToArray();
        var ids = slots.SelectMany(slot => slot.Candidates.Select(task => task.Id)
            .Append(slot.Existing?.Id ?? 0)).Where(id => id > 0).Distinct().ToArray();
        var visibleIds = ids.Length == 0 ? new HashSet<int>() : await db.TaskJournalItems.AsNoTracking()
            .ApplyTaskVisibility(access.Visibility, db).Where(task => ids.Contains(task.Id)).Select(task => task.Id).ToHashSetAsync(ct);
        var restrictExecutor = editCase && slots.Any(slot => slot.Candidates.Count > 0 || slot.Generated != null)
            && await TaskModificationPolicy.RestrictExecutorAsync(db, ct);

        HearingTaskRow Map(PlannedTask slot)
        {
            var hearing = slot.Deadline;
            var existing = slot.Existing;
            var visible = existing is not null && visibleIds.Contains(existing.Id);
            var status = existing is null ? "missing"
                : slot.HasProtectedMismatch ? "mismatch"
                : visible && ClosedTaskStatuses.Contains(existing.Status) ? existing.Status : "existing";
            var candidates = slot.Candidates.Where(task => editCase && visibleIds.Contains(task.Id)
                    && (!slot.Reassignments.ContainsKey(task.Id) || (visible
                        && TaskModificationPolicy.Allows(slot.Generated!, access.Visibility.UserId, access.Visibility.IsAdmin,
                            access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor)))
                    && TaskModificationPolicy.Allows(task, access.Visibility.UserId, access.Visibility.IsAdmin,
                        access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor))
                .Select(task => new HearingTaskCandidate(task.Id, task.Title, slot.DueAt, CandidateVersion(clientCase, task, slot))).ToArray();
            var canAssign = visible && editCase && !clientCase.IsHiddenFromExecutor && existing == slot.Generated
                && !slot.Protected && status == "existing" && existing!.Status == "new"
                && string.IsNullOrEmpty(existing.Result) && existing.Participants.Count(p => p.Role == "assignee") <= 1
                && TaskModificationPolicy.Allows(existing, access.Visibility.UserId, access.Visibility.IsAdmin,
                    access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor);
            return new(hearing.Key, hearing.IsAttendance ? "attendance" : "preparation", slot.HearingAt, slot.DueAt,
                hearing.DateOnly, string.IsNullOrWhiteSpace(hearing.SourceTitle) ? "Судебное заседание" : hearing.SourceTitle,
                hearing.CourtEvent?.CourtCaseNumber, hearing.CourtEvent?.CourtInstance,
                status, visible ? existing!.Id : null, editCase && access.Permission.CanCreate && existing is null, candidates,
                visible ? existing!.AssigneeName : null, canAssign ? CandidateVersion(clientCase, existing!, slot) : null);
        }

        var review = summary with { Items = slots.Select(Map).ToArray() };
        if (request is null) return new(review, false);
        var row = review.Items.SingleOrDefault(item => item.Key == request.Key
            && item.HearingAt == request.HearingAt && item.DueAt == request.DueAt);
        if (row is null || row.Status == "mismatch") throw new DbUpdateConcurrencyException();
        var selected = slots.Single(slot => slot.Deadline.Key == request.Key);
        var actorId = access.Visibility.UserId;
        HearingAssignment? assignment = null;
        if (request.AssigneeUserId is int employeeId)
        {
            if (clientCase.IsHiddenFromExecutor || (request.RememberAssignee && (!canSetDefault || request.ExpectedDefaultId != preference.Id)))
                throw new DbUpdateConcurrencyException();
            var chosen = await RequireEmployeeAsync(db, employeeId, ct);
            if (request.TaskId is int generatedId)
            {
                if (row.TaskId != generatedId || row.AssignmentVersion is null || request.TaskVersion != row.AssignmentVersion)
                    throw new DbUpdateConcurrencyException();
                var generated = await db.TaskJournalItems.Include(t => t.Participants)
                    .SingleAsync(t => t.Id == generatedId && t.ClientCaseId == clientCase.Id, ct);
                if (CandidateVersion(clientCase, generated, selected) != row.AssignmentVersion
                    || generated.Participants.Any(p => p.UserId == employeeId && p.Role != "assignee"))
                    throw new DbUpdateConcurrencyException();
                var before = generated.AssigneeUserId;
                if (before != chosen.Id)
                    assignment = new(generated, false, before, generated.AssigneeName);
                generated.AssigneeUserId = chosen.Id;
                generated.AssigneeName = DisplayName(chosen);
                UpsertPrimaryAssignee(generated, chosen.Id, generated.AssigneeName, chosen.Email, now);
                generated.UpdatedAt = now;
                AddHistory(db, generated, actorId, actorName, AssignedHistory, now,
                    JsonSerializer.Serialize(new { before, after = chosen.Id, request.RememberAssignee }));
            }
            else
            {
                if (!canAssignOnCreate || !row.CanCreate) throw new DbUpdateConcurrencyException();
                var task = BuildTask(clientCase, owner.Value, selected.Deadline, row.DueAt, chosen.Id,
                    DisplayName(chosen), chosen.Email, actorId, actorName, now);
                task.Comments.Single().Text = WizardHistory;
                PinAssignment(task, actorId, actorName, now);
                assignment = new(task, true);
                db.TaskJournalItems.Add(task);
                await TaskBillingDefaults.ApplyAsync(db, [task], now, ct,
                    selected.Deadline.IsAttendance ? new HashSet<TaskJournalItem> { task } : null);
            }
            if (request.RememberAssignee) await SaveAssignmentAsync(db, clientCase.Id, employeeId, now, ct);
        }
        else if (request.TaskId is int taskId)
        {
            if (row.TaskId == taskId && row.Candidates.Count == 0
                && selected.Existing != selected.Generated
                && HasTag(selected.Existing!, BuildDeadlineTag(row.Key))) return new(review, false);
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
            if (task is null || CandidateVersion(clientCase, task, selected) != request.TaskVersion || !CanLink(task, owner.Value)
                || !TaskModificationPolicy.Allows(task, actorId, access.Visibility.IsAdmin,
                    access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor))
                throw new DbUpdateConcurrencyException();
            if (selected.Reassignments.TryGetValue(taskId, out var donor))
            {
                // The case transaction pins both tasks. Keep the automation's assignment,
                // deadline, billing and ID. Only the confirmed source changes.
                var generatedId = selected.Generated!.Id;
                var generated = await UneditedHearingTasks(db, db.TaskJournalItems.ApplyTaskVisibility(access.Visibility, db))
                    .Include(item => item.Participants)
                    .SingleOrDefaultAsync(item => item.Id == generatedId && item.ClientCaseId == clientCase.Id, ct);
                if (generated is null || !CanReassignHearing(generated, owner.Value)
                    || generated.DueAt != donor.DueAt || !HasTag(generated, BuildDeadlineTag(row.Key))
                    || !TaskModificationPolicy.Allows(generated, actorId, access.Visibility.IsAdmin,
                        access.Permission.CanEdit, access.Permission.CanEditOthers, restrictExecutor))
                    throw new DbUpdateConcurrencyException();
                generated.TagsJson = SerializeList(DeserializeList(generated.TagsJson).Select(tag =>
                    tag == BuildDeadlineTag(row.Key) ? BuildDeadlineTag(donor.Deadline.Key) : tag));
                var donorTitle = BuildTaskTitle(clientCase, owner.Value, donor.Deadline);
                var manualTitle = !UsesAutomaticHearingTitle(generated);
                if (!manualTitle) generated.Title = donorTitle;
                generated.Description = BuildDescription(clientCase, donor.Deadline, donorTitle, manualTitle);
                generated.UpdatedAt = now;
                AddHistory(db, generated, actorId, actorName,
                    "После выбора ручной задачи автозадача связана с другим заседанием на то же время.",
                    now, HearingMetadata(donor.Deadline));
            }
            task.ClientCaseId = clientCase.Id;
            task.TagsJson = SerializeList([.. DeserializeList(task.TagsJson), BuildDeadlineTag(row.Key)]);
            task.UpdatedAt = now;
            AddHistory(db, task, actorId, actorName, LinkedHistory, now);
        }
        else
        {
            if (selected.Existing is not null && selected.Existing == selected.Generated && row.Status == "existing")
                return new(review, false);
            if (!row.CanCreate) throw new DbUpdateConcurrencyException();
            var assignee = preference.Employee ?? await ResolveAssigneeAsync(db, clientCase, actorId, ct);
            var task = BuildTask(clientCase, owner.Value, selected.Deadline, row.DueAt, assignee?.Id ?? actorId,
                assignee is null ? actorName : DisplayName(assignee), assignee?.Email ?? "", actorId, actorName, now);
            task.Comments.Single().Text = WizardHistory;
            if (preference.Employee is not null) PinAssignment(task, actorId, actorName, now);
            assignment = new(task, true);
            db.TaskJournalItems.Add(task);
            await TaskBillingDefaults.ApplyAsync(db, [task], now, ct,
                selected.Deadline.IsAttendance ? new HashSet<TaskJournalItem> { task } : null);
        }
        db.SetAuditReason($"Задача судебного заседания по делу #{clientCase.Id}.");
        await db.SaveChangesAsync(ct);
        if (assignment is { Created: false })
            await TaskChatMembership.SynchronizeExistingAsync(db, [assignment.Task], ct);
        var updated = await ReviewHearingsAsync(db, clientCase, settings, access, editCase, actorName, null, ct);
        return new(updated.Review, true, assignment);
    }
}
