using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Cases;
using PayPlanner.Api.Services.LegalIntegrations;

namespace PayPlanner.Api.Services;

public static partial class ClientCaseDeadlineTaskSyncService
{
    private const string DeadlineTag = "case-deadline";
    private const string AttendanceKeyPrefix = "attendance-";
    private const string GeneratedHearingHistory = "Задача создана автоматически после назначения судебного заседания.";
    private const string GeneratedControlHistory = "Контрольная задача создана из процессуального срока карточки дела.";
    private const string GeneratedAppealHistory = "Задача создана автоматически по поданной апелляционной жалобе.";
    private const string CancelledHearingResult = "Судебное заседание отменено, перенесено или больше не активно.";
    private const string AttendanceTitle = "Участвовать в судебном заседании";
    private const string AppealReviewTaskTitle = "Изучить решение, оценить обжалование";
    private const string CassationReviewTaskTitle = "Оценить кассацию, подготовить жалобу";
    private const string AppealObjectionTaskTitle = "Подготовить возражения на апелляцию";
    private const string AppealHearingFollowupTaskTitle = "Отслеживать назначение заседания";
    private const string AppealHearingScheduledResult = "Заседание апелляционной инстанции назначено. Проверьте его дату в карточке дела.";
    private const string AppealHearingCompletedResult = "Апелляционное заседание проведено. Проверьте итог в карточке дела.";
    private const string RescheduledHearingTaskTitle = "Учесть новую дату, проверить готовность";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly HashSet<string> ClosedTaskStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "done", "cancelled"
    };

    public static Task<bool> SyncAsync(
        PaymentContext db,
        int clientCaseId,
        int? actorUserId,
        string actorName,
        CancellationToken ct)
        => CaseTaskSyncScope.RunAsync(db, clientCaseId, () => SyncCoreAsync(db, clientCaseId, actorUserId, actorName, ct), ct);

    internal static Task<bool> SyncInstanceHearingsAsync(PaymentContext db, int clientCaseId, string instance,
        string sourceUrl, int? actorUserId, string actorName, CancellationToken ct)
        => CaseTaskSyncScope.RunAsync(db, clientCaseId,
            () => SyncCoreAsync(db, clientCaseId, actorUserId, actorName, ct, instance, sourceUrl), ct);

    private static async Task<bool> SyncCoreAsync(PaymentContext db, int clientCaseId, int? actorUserId, string actorName,
        CancellationToken ct, string? instance = null, string? sourceUrl = null)
    {
        var clientCase = await db.ClientCases
            .Include(item => item.Client)
            .Include(item => item.LegalEntity)
            .Include(item => item.ProceduralDeadlines)
            .Include(item => item.CourtEvents)
            .Include(item => item.CourtComplaints)
            .AsSplitQuery()
            .FirstOrDefaultAsync(item => item.Id == clientCaseId, ct);
        if (clientCase is null)
        {
            return false;
        }

        var now = DateTime.UtcNow;
        var normalizedActorName = NormalizeActorName(actorName);

        if (IsFinishedCaseStatus(clientCase.Status))
        {
            if (instance is not null) return false;
            var closedTaskCount = await ClientCaseTaskSyncService.CloseActiveTasksForClosedCaseAsync(
                db,
                clientCase.Id,
                actorUserId,
                normalizedActorName,
                ct);
            await db.SaveChangesAsync(ct);
            return closedTaskCount > 0;
        }

        var owner = ResolveOwner(clientCase);
        if (owner is null)
        {
            return false;
        }

        var taskJournalChanged = false;
        List<TaskJournalItem> billingEvents = [];
        HashSet<TaskJournalItem> newAttendance = [];
        var assignee = await ResolveAssigneeAsync(db, clientCase, actorUserId, ct);
        var assigneeUserId = assignee?.Id ?? actorUserId;
        var assigneeName = assignee is null ? normalizedActorName : DisplayName(assignee);
        var assigneeEmail = assignee?.Email ?? string.Empty;
        var preferred = (await ReadAssignmentAsync(db, clientCase, ct)).Employee;
        HashSet<int> ownComplaintIds = [];
        if (instance is null && clientCase.CourtComplaints.Count > 0)
        {
            ownComplaintIds = await db.ClientCaseCourtComplaints.AsNoTracking()
                .Where(complaint => complaint.ClientCaseId == clientCaseId && complaint.CourtInstance.ClientCaseId == clientCaseId)
                .Select(complaint => complaint.Id).ToHashSetAsync(ct);
        }
        var settings = await CourtTaskSettings.LoadAsync(db, ct);
        var sources = BuildDeadlines(clientCase, ownComplaintIds, settings);
        var plan = await PlanTasksAsync(db, clientCase, owner.Value, sources, now, readOnly: false, ct);
        var generatedIds = plan.Where(item => item.Generated is not null).Select(item => item.Generated!.Id).Distinct().ToArray();
        var fixedAssignments = generatedIds.Length == 0 ? [] : await db.TaskJournalItems.AsNoTracking()
            .Where(task => generatedIds.Contains(task.Id) && task.Comments.Any(c => c.Kind == "system" && c.Text == AssignedHistory)
                && db.Users.Any(user => user.Id == task.AssigneeUserId && user.IsActive && user.IsApproved && !user.IsExternalContractor))
            .Select(task => task.Id).ToHashSetAsync(ct);
        foreach (var item in plan)
        {
            if (item.Protected) continue;
            var deadline = item.Deadline;
            // A linked card is authoritative only for its own hearings. Keep the full plan
            // above so coincident manual tasks are still counted once across all instances.
            if (instance is not null && (deadline.TaskType != "courtHearing"
                || deadline.CourtEvent is not { SourceType: "sudrf" } source
                || source.CourtInstance != instance || source.SourceUrl != sourceUrl)) continue;
            var tag = BuildDeadlineTag(deadline.Key);
            var activeTask = item.Generated;
            if (deadline.DueAt.HasValue && deadline.TaskType == "courtHearing")
            {
                if ((item.Existing is not null && item.Existing != activeTask) || item.Candidates.Count > 0)
                {
                    // A manual task covers the new time. Only retire our own superseded task.
                    if (activeTask is null || ClosedTaskStatuses.Contains(activeTask.Status)) continue;
                    deadline = deadline with { DueAt = null };
                }
                else if (item.Existing is not null && ClosedTaskStatuses.Contains(item.Existing.Status)) continue;
            }

            if (!deadline.DueAt.HasValue)
            {
                if (activeTask is not null && !ClosedTaskStatuses.Contains(activeTask.Status))
                {
                    var writReceived = deadline.Key == "writ-obtain" && clientCase.ExecutiveWritReceivedAt.HasValue;
                    var writSubmitted = deadline.Key == "writ-submit" && clientCase.ExecutiveWritSubmittedAt.HasValue;
                    var appealHearingScheduled = deadline.CompleteOnHearing;
                    var isAppealComplaintTask = deadline.Key.StartsWith("appeal-followup-", StringComparison.Ordinal)
                        || deadline.Key.StartsWith("appeal-objection-", StringComparison.Ordinal);
                    var isCourtHearing = deadline.TaskType == "courtHearing";
                    activeTask.Status = writReceived || writSubmitted || appealHearingScheduled ? "done" : "cancelled";
                    if (activeTask.Status == "cancelled") billingEvents.Add(activeTask);
                    activeTask.Result = writReceived
                        ? $"Исполнительный лист получен {clientCase.ExecutiveWritReceivedAt!.Value:dd.MM.yyyy}."
                        : writSubmitted
                            ? $"Исполнительный лист подан {clientCase.ExecutiveWritSubmittedAt!.Value:dd.MM.yyyy} в {(clientCase.ExecutiveWritSubmittedTo == "bank" ? "банк" : "ФССП")}."
                        : appealHearingScheduled
                            ? deadline.CompletionResult ?? AppealHearingScheduledResult
                        : isAppealComplaintTask
                            ? "Жалоба или заседание больше не требуют этого действия. Проверьте карточку дела."
                        : item.Duplicate
                            ? DuplicateHearingResult
                        : isCourtHearing
                            ? CancelledHearingResult
                            : "Срок удален из карточки дела.";
                    activeTask.UpdatedAt = now;
                    AddHistory(db, activeTask, actorUserId, normalizedActorName, writReceived
                        ? "Получение исполнительного листа отмечено в карточке дела, задача выполнена."
                        : writSubmitted
                            ? "Подача исполнительного листа отмечена в карточке дела, задача выполнена."
                        : appealHearingScheduled
                            ? deadline.CompletionResult == AppealHearingCompletedResult
                                ? "Апелляционное заседание проведено, задача отслеживания выполнена."
                                : "Заседание апелляционной инстанции назначено, задача отслеживания выполнена."
                        : isAppealComplaintTask
                            ? "Связанная жалоба или заседание изменены, задача отменена."
                        : item.Duplicate
                            ? "Дублирующая автоматическая задача той же роли заседания отменена при синхронизации."
                        : isCourtHearing
                            ? "Судебное заседание отменено, перенесено или завершено, связанная задача отменена."
                            : "Срок удален из карточки дела, контрольная задача отменена.", now);
                    taskJournalChanged = true;
                }
                else if (deadline.Key == "writ-submit" && clientCase.ExecutiveWritSubmittedAt.HasValue
                    && activeTask?.Status == "done"
                    && activeTask.Result?.StartsWith("Исполнительный лист подан", StringComparison.Ordinal) == true)
                {
                    var correctedResult = $"Исполнительный лист подан {clientCase.ExecutiveWritSubmittedAt.Value:dd.MM.yyyy} в {(clientCase.ExecutiveWritSubmittedTo == "bank" ? "банк" : "ФССП")}.";
                    if (!string.Equals(activeTask.Result, correctedResult, StringComparison.Ordinal))
                    {
                        activeTask.Result = correctedResult;
                        activeTask.UpdatedAt = now;
                        AddHistory(db, activeTask, actorUserId, normalizedActorName, "Сведения о подаче исполнительного листа исправлены в карточке дела.", now);
                        taskJournalChanged = true;
                    }
                }
                else if (deadline.Key.StartsWith("appeal-followup-", StringComparison.Ordinal)
                    && deadline.CompletionResult == AppealHearingCompletedResult
                    && activeTask?.Status == "done"
                    && activeTask.Result == AppealHearingScheduledResult)
                {
                    activeTask.Result = AppealHearingCompletedResult;
                    activeTask.UpdatedAt = now;
                    AddHistory(db, activeTask, actorUserId, normalizedActorName,
                        "Судебное заседание проведено, итог задачи отслеживания уточнён.", now);
                    taskJournalChanged = true;
                }

                continue;
            }

            var dueAt = NormalizeDueAt(deadline.DueAt.Value, deadline.DateOnly);
            if (deadline.IsAttendance && (activeTask is null || ClosedTaskStatuses.Contains(activeTask.Status))
                && (deadline.DateOnly ? dueAt.Date < now.Date : dueAt < now)) continue;
            if (deadline.Title is AppealReviewTaskTitle or CassationReviewTaskTitle
                && activeTask?.Status == "done"
                && activeTask.DueAt == dueAt
                && string.Equals(activeTask.Description, BuildDescription(clientCase, deadline), StringComparison.Ordinal))
            {
                // Saving the same court decision must not recreate completed review work.
                continue;
            }
            if (deadline.Key is "writ-obtain" or "writ-submit"
                && activeTask?.Status == "done"
                && activeTask.DueAt == dueAt
                && !(deadline.Key == "writ-obtain"
                    && !clientCase.ExecutiveWritReceivedAt.HasValue
                    && activeTask.Result?.StartsWith("Исполнительный лист получен", StringComparison.Ordinal) == true)
                && !(deadline.Key == "writ-submit"
                    && !clientCase.ExecutiveWritSubmittedAt.HasValue
                    && activeTask.Result?.StartsWith("Исполнительный лист подан", StringComparison.Ordinal) == true))
            {
                // Repeated synchronization must not reopen a completed writ action.
                continue;
            }
            if (deadline.Key.StartsWith("appeal-followup-", StringComparison.Ordinal)
                && activeTask?.Status == "done"
                && activeTask.DueAt == dueAt
                && !(deadline.ResumeOnInvalidatedHearing
                    && activeTask.Result is AppealHearingScheduledResult or AppealHearingCompletedResult))
            {
                continue;
            }
            if (deadline.Key.StartsWith("appeal-objection-", StringComparison.Ordinal)
                && activeTask?.Status == "done"
                && activeTask.DueAt == dueAt)
            {
                continue;
            }
            var taskDeadline = deadline.TaskType == "courtHearing" && !deadline.IsAttendance
                && activeTask is not null
                && ((item.LastHearingMetadata is { } previous
                        ? previous != HearingMetadata(deadline)
                        : LegacyHearingMoved(clientCase, deadline, activeTask.Description))
                    || (activeTask.Title == RescheduledHearingTaskTitle && UsesAutomaticHearingTitle(activeTask))
                    || activeTask.Description?.EndsWith($"Контроль: {RescheduledHearingTaskTitle}.", StringComparison.Ordinal) == true
                    || activeTask.Description?.Contains($"\n{RescheduledHearingTaskTitle}.", StringComparison.Ordinal) == true)
                    ? deadline with { Title = RescheduledHearingTaskTitle }
                    : deadline;
            if (activeTask is null || ClosedTaskStatuses.Contains(activeTask.Status))
            {
                if (!ShouldCreate(deadline, settings)) continue;
                var task = BuildTask(
                    clientCase,
                    owner.Value,
                    taskDeadline,
                    dueAt,
                    preferred?.Id ?? assigneeUserId,
                    preferred is null ? assigneeName : DisplayName(preferred),
                    preferred?.Email ?? assigneeEmail,
                    actorUserId,
                    normalizedActorName,
                    now);
                if (preferred is not null) PinAssignment(task, actorUserId, normalizedActorName, now);
                db.TaskJournalItems.Add(task);
                if (task.Type == "courtHearing") billingEvents.Add(task);
                if (deadline.IsAttendance) newAttendance.Add(task);
                taskJournalChanged = true;
                continue;
            }

            var changed = false;
            changed |= SetIfChanged(activeTask, static (task, value) => task.ObjectName = value, activeTask.ObjectName, BuildObjectName(owner.Value.Name, clientCase.Title));
            var automaticTitle = BuildTaskTitle(clientCase, owner.Value, taskDeadline);
            var manualTitle = deadline.TaskType == "courtHearing" && !UsesAutomaticHearingTitle(activeTask);
            if (!manualTitle)
                changed |= SetIfChanged(activeTask, static (task, value) => task.Title = value, activeTask.Title, automaticTitle);
            changed |= SetIfChanged(activeTask, static (task, value) => task.Description = value, activeTask.Description ?? string.Empty, BuildDescription(clientCase, taskDeadline, automaticTitle, manualTitle));
            changed |= SetIfChanged(activeTask, static (task, value) => task.Type = value, activeTask.Type, deadline.TaskType);
            changed |= SetIfChanged(activeTask, static (task, value) => task.Priority = value, activeTask.Priority, ResolvePriority(dueAt, now));
            changed |= SetIfChanged(activeTask, static (task, value) => task.Status = value, activeTask.Status, activeTask.Status == "cancelled" ? "new" : activeTask.Status);
            changed |= SetIfChanged(activeTask, static (task, value) => task.RemindersJson = value, activeTask.RemindersJson, SerializeList(["before7d", "before3d", "before1d", "atDue", "dailyOverdue"]));
            changed |= SetIfChanged(activeTask, static (task, value) => task.ChannelsJson = value, activeTask.ChannelsJson, SerializeList(["inApp", "email"]));
            var customTags = DeserializeList(activeTask.TagsJson).Where(value => !IsReservedTag(value));
            var tags = SerializeList([DeadlineTag, tag, deadline.CategoryTag, .. customTags]);
            changed |= SetIfChanged(activeTask, static (task, value) => task.TagsJson = value, activeTask.TagsJson, tags);

            if (activeTask.DueAt != dueAt)
            {
                activeTask.DueAt = dueAt;
                changed = true;
            }

            if (activeTask.ClientId != owner.Value.ClientId || activeTask.LegalEntityId != owner.Value.LegalEntityId)
            {
                activeTask.ClientId = owner.Value.ClientId;
                activeTask.LegalEntityId = owner.Value.LegalEntityId;
                changed = true;
            }

            if (!fixedAssignments.Contains(activeTask.Id)
                && (activeTask.AssigneeUserId != assigneeUserId || activeTask.AssigneeName != assigneeName))
            {
                activeTask.AssigneeUserId = assigneeUserId;
                activeTask.AssigneeName = assigneeName;
                UpsertPrimaryAssignee(activeTask, assigneeUserId, assigneeName, assigneeEmail, now);
                changed = true;
            }

            if (changed)
            {
                activeTask.UpdatedAt = now;
                AddHistory(db, activeTask, actorUserId, normalizedActorName, deadline.TaskType == "courtHearing"
                    ? "Задача по судебному заседанию синхронизирована с карточкой суда."
                    : "Контрольная задача синхронизирована со сроками карточки дела.", now, HearingMetadata(deadline));
                taskJournalChanged = true;
            }
        }

        await TaskBillingDefaults.ApplyAsync(db, billingEvents, now, ct, newAttendance);
        await db.SaveChangesAsync(ct);
        return taskJournalChanged;
    }

    private static TaskJournalItem BuildTask(
        ClientCase clientCase,
        CaseOwner owner,
        CaseDeadline deadline,
        DateTime dueAt,
        int? assigneeUserId,
        string assigneeName,
        string assigneeEmail,
        int? actorUserId,
        string actorName,
        DateTime now)
    {
        var tag = BuildDeadlineTag(deadline.Key);
        var isControlReminder = deadline.TaskType == "control";
        var title = BuildTaskTitle(clientCase, owner, deadline);
        var task = new TaskJournalItem
        {
            ClientId = owner.ClientId,
            LegalEntityId = owner.LegalEntityId,
            ClientCaseId = clientCase.Id,
            ClientBillingClassification = isControlReminder
                ? TaskClientBillingClassification.Internal
                : TaskClientBillingClassification.Legacy,
            BillingDecisionAt = isControlReminder ? now : null,
            ObjectName = BuildObjectName(owner.Name, clientCase.Title),
            Title = title,
            Description = BuildDescription(clientCase, deadline, title),
            AssigneeUserId = assigneeUserId,
            AssigneeName = assigneeName,
            AuthorUserId = actorUserId ?? assigneeUserId,
            AuthorName = actorName,
            DueAt = dueAt,
            PlannedDurationMinutes = deadline.DateOnly ? 60 : Math.Max(30, deadline.DurationMinutes),
            Type = deadline.TaskType,
            Priority = ResolvePriority(dueAt, now),
            Status = "new",
            Result = null,
            RemindersJson = SerializeList(["before7d", "before3d", "before1d", "atDue", "dailyOverdue"]),
            ChannelsJson = SerializeList(["inApp", "email"]),
            TagsJson = SerializeList([DeadlineTag, tag, deadline.CategoryTag]),
            CreatedAt = now,
            UpdatedAt = now,
        };

        UpsertPrimaryAssignee(task, assigneeUserId, assigneeName, assigneeEmail, now);
        task.Comments.Add(CreateHistory(task.Id, actorUserId, actorName, deadline.TaskType == "courtHearing"
            ? GeneratedHearingHistory
            : deadline.Key.StartsWith("appeal-followup-", StringComparison.Ordinal)
                || deadline.Key.StartsWith("appeal-objection-", StringComparison.Ordinal)
                ? GeneratedAppealHistory
                : GeneratedControlHistory, now, HearingMetadata(deadline)));
        return task;
    }

    private static IReadOnlyList<CaseDeadline> BuildDeadlines(ClientCase clientCase, IReadOnlySet<int> ownComplaintIds, CourtTaskSettings settings)
    {
        if (ClientCaseStageClassifier.IsPretrial(clientCase))
        {
            return
            [
                CreateDeadline("due", "Крайний срок по делу", clientCase.DueDate, true, 60)
            ];
        }

        var result = new List<CaseDeadline>();
        var separateDeadlineTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var appealDecisionAt = FindAppealDecisionAt(clientCase);
        foreach (var deadline in clientCase.ProceduralDeadlines.OrderBy(item => item.DueAt).ThenBy(item => item.Id))
        {
            separateDeadlineTypes.Add(deadline.DeadlineType);
            var isClosed = string.Equals(deadline.Status, "closed", StringComparison.OrdinalIgnoreCase)
                || string.Equals(deadline.Status, "cancelled", StringComparison.OrdinalIgnoreCase)
                || string.Equals(deadline.Status, "archived", StringComparison.OrdinalIgnoreCase);
            result.Add(CreateDeadline(
                $"entity-{deadline.Id}",
                ResolveReviewTaskTitle(clientCase, deadline, appealDecisionAt),
                isClosed ? null : deadline.DueAt,
                deadline.AllDay,
                deadline.AllDay ? 60 : 90,
                isHearing: string.Equals(deadline.DeadlineType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase),
                preparationDays: settings.PreparationDays) with
            { DeadlineType = deadline.DeadlineType.ToLowerInvariant(), SourceTitle = deadline.Title });
        }

        var hearingEvents = clientCase.CourtEvents
            .Where(item => string.Equals(item.EventType, CourtSyncNormalization.EventTypes.Hearing, StringComparison.OrdinalIgnoreCase))
            .OrderBy(item => item.ScheduledAt)
            .ThenBy(item => item.Id)
            .ToList();
        foreach (var courtEvent in hearingEvents)
        {
            var isInactive = courtEvent.HearingOutcome is not null
                || courtEvent.MovementStatus is CourtSyncNormalization.MovementStatuses.Held
                or CourtSyncNormalization.MovementStatuses.Postponed
                or CourtSyncNormalization.MovementStatuses.Cancelled
                or CourtSyncNormalization.MovementStatuses.Completed
                or CourtSyncNormalization.MovementStatuses.Suspended
                or CourtSyncNormalization.MovementStatuses.Archived;
            result.Add(CreateDeadline(
                $"court-event-{courtEvent.Id}",
                string.IsNullOrWhiteSpace(courtEvent.Title) ? "Судебное заседание" : courtEvent.Title.Trim(),
                isInactive ? null : courtEvent.ScheduledAt,
                courtEvent.AllDay,
                courtEvent.AllDay ? 60 : 90,
                isHearing: true,
                courtEvent, settings.PreparationDays));
        }

        if (hearingEvents.Any(item => ReplacesPrimaryHearing(clientCase, item))) separateDeadlineTypes.Add("hearing");

        var legacyDeadlines = new CaseDeadline[]
        {
            CreateDeadline("due", "Крайний срок по делу", clientCase.DueDate, true, 60),
            CreateDeadline("claim", "Дата подачи иска", clientCase.ClaimFiledAt, true, 60),
            CreateDeadline("appeal", IsAppealReviewDue(clientCase.CourtDecisionAt, clientCase.AppealDeadlineAt) ? AppealReviewTaskTitle : "Срок апелляции", clientCase.AppealDeadlineAt, true, 60),
            CreateDeadline("cassation", IsCassationReviewDue(appealDecisionAt, clientCase.CassationDeadlineAt) ? CassationReviewTaskTitle : "Срок кассации", clientCase.CassationDeadlineAt, true, 60),
            CreateDeadline("motion", "Срок подачи ходатайства", clientCase.MotionDeadlineAt, true, 60),
            CreateDeadline("objection", "Срок подачи возражений", clientCase.ObjectionDeadlineAt, true, 60),
            CreateDeadline("hearing", "Судебное заседание", clientCase.NextHearingAt, false, 90, isHearing: true, preparationDays: settings.PreparationDays),
        };

        result.AddRange(legacyDeadlines.Where(item => !separateDeadlineTypes.Contains(item.Key)));
        result.Add(new CaseDeadline(
            "writ-obtain",
            "Получить исполнительный лист",
            clientCase.ExecutiveWritReceivedAt.HasValue
                ? null
                : clientCase.CourtDecisionEffectiveAt?.Date.AddDays(settings.WritObtainDays),
            true,
            60,
            "control",
            "исполнительный-лист",
            null,
            null));
        result.Add(new CaseDeadline(
            "writ-submit",
            "Подать исполнительный лист в ФССП или банк",
            clientCase.ExecutiveWritSubmittedAt.HasValue ? null : clientCase.ExecutiveWritReceivedAt?.Date.AddDays(settings.WritSubmitDays),
            true,
            60,
            "control",
            "исполнительный-лист",
            null,
            null));
        var appealHearings = clientCase.CourtEvents
            .Where(item => item.CourtInstance == "appeal"
                && item.EventType == CourtSyncNormalization.EventTypes.Hearing)
            .OrderBy(item => item.ScheduledAt)
            .ThenBy(item => item.Id)
            .ToArray();
        foreach (var complaint in clientCase.CourtComplaints.Where(item => item.ClientCaseId == clientCase.Id
            && ownComplaintIds.Contains(item.Id) && item.ComplaintType == "appealComplaint" && item.TargetInstance == "appeal"))
        {
            var filed = !complaint.IsArchived
                && complaint.FiledAt.HasValue
                && complaint.Status is ("filed" or "accepted");
            var ourFiledAppeal = filed && complaint.FiledBy == "ours";
            var opponentFiledAppeal = filed && complaint.FiledBy == "opponent";
            var matchingHearings = appealHearings
                .Where(item => !complaint.FiledAt.HasValue || item.ScheduledAt.Date >= complaint.FiledAt.Value.Date)
                .ToArray();
            var hearing = matchingHearings.FirstOrDefault(item => item.HearingOutcome is null
                && item.MovementStatus is not CourtSyncNormalization.MovementStatuses.Held
                    and not CourtSyncNormalization.MovementStatuses.Postponed
                    and not CourtSyncNormalization.MovementStatuses.Cancelled
                    and not CourtSyncNormalization.MovementStatuses.Completed
                    and not CourtSyncNormalization.MovementStatuses.Suspended
                    and not CourtSyncNormalization.MovementStatuses.Archived);
            var latestHearing = matchingHearings.LastOrDefault();
            var appealAlreadyHeard = hearing is null
                && (latestHearing?.HearingOutcome is "considered" or "interim"
                    || latestHearing?.MovementStatus is CourtSyncNormalization.MovementStatuses.Held
                        or CourtSyncNormalization.MovementStatuses.Completed);
            var resumeOnInvalidatedHearing = hearing is null
                && (latestHearing?.HearingOutcome == "postponed"
                    || latestHearing?.MovementStatus is CourtSyncNormalization.MovementStatuses.Postponed
                        or CourtSyncNormalization.MovementStatuses.Cancelled
                        or CourtSyncNormalization.MovementStatuses.Suspended);
            result.Add(new CaseDeadline(
                $"appeal-followup-{complaint.Id}",
                AppealHearingFollowupTaskTitle,
                ourFiledAppeal && hearing is null && !appealAlreadyHeard ? complaint.FiledAt!.Value.Date.AddDays(settings.AppealFollowupDays) : null,
                true, 60, "control", "апелляция", null, null,
                ourFiledAppeal && (hearing is not null || appealAlreadyHeard), complaint.FiledAt,
                ourFiledAppeal && resumeOnInvalidatedHearing,
                appealAlreadyHeard ? AppealHearingCompletedResult : null));
            result.Add(new CaseDeadline(
                $"appeal-objection-{complaint.Id}",
                AppealObjectionTaskTitle,
                opponentFiledAppeal ? hearing?.ScheduledAt : null,
                hearing?.AllDay ?? false, 90, "control", "апелляция", hearing, hearing?.ScheduledAt));
        }
        if (settings.CompactHearingTitles)
            for (var i = 0; i < result.Count; i++)
                if (result[i].TaskType == "courtHearing") result[i] = result[i] with { CompactTitle = true };
        return result;
    }

    internal static bool ReplacesPrimaryHearing(ClientCase clientCase, ClientCaseCourtEvent courtEvent)
        => courtEvent.SourceType != "sudrf" || courtEvent.CourtInstance is not ("appeal" or "cassation")
            || string.IsNullOrWhiteSpace(courtEvent.SourceUrl) || string.IsNullOrWhiteSpace(clientCase.CourtUrl)
            || string.Equals(courtEvent.SourceUrl, clientCase.CourtUrl, StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<CaseDeadline> WithHearingAttendance(
        IReadOnlyList<CaseDeadline> deadlines, IReadOnlyList<(TaskJournalItem Task, IReadOnlyList<string> Tags)> existingTasks)
    {
        // Retain the original source key for preparation. The calendar uses it to determine document readiness.
        var currentKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var deadline in deadlines)
        {
            if (!currentKeys.Add(deadline.Key)) continue;
            yield return deadline;
            if (deadline.TaskType != "courtHearing") continue;

            var key = AttendanceKeyPrefix + deadline.Key;
            currentKeys.Add(key);
            yield return deadline with { Key = key, Title = AttendanceTitle, DueAt = deadline.HearingAt };
        }

        // A detailed event can replace NextHearingAt, or a hearing can become a non-hearing event.
        // Reconcile only the generated hearing pair whose source is no longer present.
        foreach (var (task, tags) in existingTasks)
        {
            if (task.Type != "courtHearing" || ClosedTaskStatuses.Contains(task.Status)) continue;
            if (!tags.Contains(DeadlineTag) || !tags.Contains("судебное-заседание")) continue;
            foreach (var tag in tags)
            {
                if (tag is null || !tag.StartsWith(DeadlineTag + ":", StringComparison.Ordinal)) continue;
                var key = tag[(DeadlineTag.Length + 1)..];
                var source = key.StartsWith(AttendanceKeyPrefix, StringComparison.Ordinal)
                    ? key[AttendanceKeyPrefix.Length..] : key;
                if ((source == "hearing" || IsGeneratedSource(source, "court-event-")
                    || IsGeneratedSource(source, "entity-")) && currentKeys.Add(key))
                {
                    yield return CreateDeadline(key, "", null, false, 90, isHearing: true);
                }
            }
        }
    }

    private static bool IsGeneratedSource(string source, string prefix)
        => source.StartsWith(prefix, StringComparison.Ordinal)
            && int.TryParse(source.AsSpan(prefix.Length), out var id) && id > 0;

    private static bool IsAppealReviewDue(DateTime? decisionAt, DateTime? deadlineAt)
        => decisionAt.HasValue && deadlineAt.HasValue && deadlineAt.Value.Date >= decisionAt.Value.Date;

    private static DateTime? FindAppealDecisionAt(ClientCase clientCase)
        => clientCase.CourtEvents
            .Where(item => item.EventType == CourtSyncNormalization.EventTypes.Decision
                && item.CourtInstance == "appeal"
                && item.MovementStatus is CourtSyncNormalization.MovementStatuses.Held
                    or CourtSyncNormalization.MovementStatuses.Completed
                && item.ScheduledAt.Date <= DateTime.UtcNow.Date)
            .Select(item => (DateTime?)item.ScheduledAt)
            .OrderByDescending(item => item)
            .FirstOrDefault();

    private static bool IsCassationReviewDue(DateTime? appealDecisionAt, DateTime? deadlineAt)
        => appealDecisionAt.HasValue && deadlineAt.HasValue && deadlineAt.Value.Date >= appealDecisionAt.Value.Date;

    private static string ResolveReviewTaskTitle(ClientCase clientCase, ClientCaseProceduralDeadline deadline, DateTime? appealDecisionAt)
    {
        var defaultTitle = ResolveDeadlineTitle(deadline.DeadlineType);
        if (!string.IsNullOrWhiteSpace(deadline.Title) && !string.Equals(deadline.Title.Trim(), defaultTitle, StringComparison.OrdinalIgnoreCase))
        {
            return deadline.Title;
        }
        if (string.Equals(deadline.DeadlineType, "appeal", StringComparison.OrdinalIgnoreCase)
            && IsAppealReviewDue(clientCase.CourtDecisionAt, deadline.DueAt))
        {
            return AppealReviewTaskTitle;
        }
        if (string.Equals(deadline.DeadlineType, "cassation", StringComparison.OrdinalIgnoreCase)
            && IsCassationReviewDue(appealDecisionAt, deadline.DueAt))
        {
            return CassationReviewTaskTitle;
        }
        return string.IsNullOrWhiteSpace(deadline.Title) ? defaultTitle : deadline.Title;
    }

    private static CaseDeadline CreateDeadline(
        string key,
        string title,
        DateTime? dueAt,
        bool dateOnly,
        int durationMinutes,
        bool isHearing = false,
        ClientCaseCourtEvent? courtEvent = null,
        int preparationDays = 3)
        => new(
            key,
            isHearing ? "Подготовиться к заседанию" : title,
            isHearing ? dueAt?.AddDays(-preparationDays) : dueAt,
            dateOnly,
            durationMinutes,
            isHearing ? "courtHearing" : "control",
            isHearing ? "судебное-заседание" : "процессуальный-срок",
            courtEvent,
            isHearing ? dueAt : null,
            SourceTitle: title);

    private static string ResolveDeadlineTitle(string deadlineType)
        => deadlineType.ToLowerInvariant() switch
        {
            "appeal" => "Срок апелляции",
            "cassation" => "Срок кассации",
            "motion" => "Срок подачи ходатайства",
            "objection" => "Срок подачи возражений",
            "claim" => "Дата подачи иска",
            "hearing" => "Судебное заседание",
            _ => "Процессуальный срок",
        };

    private static string FormatDays(DateTime dueAt, DateTime reference)
    {
        var days = (dueAt.Date - reference.Date).Days;
        var unit = days % 100 is >= 11 and <= 14 ? "дней"
            : (days % 10) switch { 1 => "день", 2 or 3 or 4 => "дня", _ => "дней" };
        return $"{days} {unit}";
    }

    private static bool ShouldCreate(CaseDeadline deadline, CourtTaskSettings settings)
    {
        if (deadline.TaskType == "courtHearing")
            return deadline.IsAttendance ? settings.AttendanceEnabled : settings.PreparationEnabled;
        if (deadline.Key.StartsWith("writ-", StringComparison.Ordinal)) return settings.WritsEnabled;
        if (deadline.Key.StartsWith("appeal-", StringComparison.Ordinal)) return settings.AppealsEnabled;
        return (deadline.DeadlineType ?? deadline.Key) switch
        {
            "appeal" or "cassation" => settings.AppealsEnabled,
            "due" or "claim" => settings.OtherEnabled,
            _ => settings.DeadlinesEnabled,
        };
    }

    private static bool LegacyHearingMoved(ClientCase clientCase, CaseDeadline deadline, string? description)
    {
        // Old preparations stored the hearing in the description, not in the system
        // comment. A preparation deadline alone says nothing about a change of hearing.
        const string prefix = "Заседание назначено на ";
        if (description is null || deadline.HearingAt is not { } at) return false;
        var line = description.Split('\n').LastOrDefault(value => value.StartsWith(prefix, StringComparison.Ordinal));
        if (line is null) return false;
        var previous = line[prefix.Length..].TrimEnd('\r', '.');
        var current = FormatHearingAt(clientCase, deadline, at);
        if (previous == current) return false;
        // Compare only the precision known for both dates. A time added on the
        // same court calendar day is not a move. UTC cannot establish local dates.
        const string date = "dd.MM.yyyy";
        const string local = "dd.MM.yyyy HH:mm 'по местному времени суда'";
        const string utc = "dd.MM.yyyy HH:mm 'UTC'";
        static bool TryRead(string value, string format, out DateTime parsed)
            => DateTime.TryParseExact(value, format, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out parsed);

        if (TryRead(previous, utc, out var before))
            return TryRead(current, utc, out var afterUtc) && before != afterUtc;

        var previousDayOnly = TryRead(previous, date, out before);
        if (!previousDayOnly && !TryRead(previous, local, out before)) return false;
        var currentDayOnly = TryRead(current, date, out var after);
        if (!currentDayOnly && !TryRead(current, local, out after)) return false;
        return previousDayOnly || currentDayOnly ? before.Date != after.Date : before != after;
    }

    private const string ManualHearingTitle = "Название задачи задано вручную.";

    private static bool UsesAutomaticHearingTitle(TaskJournalItem task)
        => task.Description is { } description && (description.StartsWith("Контроль: ", StringComparison.Ordinal)
                || description.Contains("\nКонтроль: ", StringComparison.Ordinal))
            ? !description.Contains($"\n{ManualHearingTitle}", StringComparison.Ordinal)
                && description.EndsWith($"Контроль: {task.Title}.", StringComparison.Ordinal)
            : task.Title is AttendanceTitle or "Подготовиться к заседанию" or RescheduledHearingTaskTitle;

    private static string BuildTaskTitle(ClientCase clientCase, CaseOwner owner, CaseDeadline deadline)
    {
        if (!deadline.CompactTitle || deadline.TaskType != "courtHearing") return deadline.Title;
        var names = owner.Name.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        var client = string.Join(" ", names);
        if (owner.ClientId.HasValue && names.Length is 2 or 3)
        {
            var initials = names.Skip(1).SelectMany(name => name.Split('.', StringSplitOptions.RemoveEmptyEntries))
                .Take(2).Select(name => System.Globalization.StringInfo.GetNextTextElement(name) + ".");
            client = $"{names[0]} {string.Concat(initials)}".Trim();
        }
        if (client.Length > 160) client = string.Concat(client.AsSpan(0, char.IsHighSurrogate(client[159]) ? 159 : 160), "…");
        var number = deadline.CourtEvent?.CourtCaseNumber?.Trim();
        if (string.IsNullOrEmpty(number) && (deadline.CourtEvent is null || ReplacesPrimaryHearing(clientCase, deadline.CourtEvent)))
            number = clientCase.CourtCaseNumber?.Trim();
        number = number?.TrimStart('№').TrimStart();
        var reference = string.IsNullOrEmpty(number) ? $"ДЕЛО CRM №{clientCase.Id}" : $"ДЕЛО №{number}";
        var action = deadline.IsAttendance ? "С/З"
            : deadline.Title == RescheduledHearingTaskTitle ? "ПОДГ. К С/З (ПЕРЕНОС)" : "ПОДГ. К С/З";
        return $"{(client.Length == 0 ? "" : client.ToUpperInvariant() + " - ")}{action} {reference}";
    }

    private static string BuildDescription(ClientCase clientCase, CaseDeadline deadline, string? automaticTitle = null, bool manualTitle = false)
    {
        var parts = new List<string>
        {
            deadline.TaskType == "courtHearing"
                ? $"Судебное заседание по делу «{clientCase.Title}» назначено судом."
                : $"Автоконтроль процессуального срока по делу «{clientCase.Title}».",
        };

        if (!string.IsNullOrWhiteSpace(clientCase.CaseNumber))
        {
            parts.Add($"Номер дела: {clientCase.CaseNumber.Trim()}.");
        }

        if (!string.IsNullOrWhiteSpace(clientCase.Stage))
        {
            parts.Add($"Этап: {clientCase.Stage.Trim()}.");
        }

        var courtName = string.IsNullOrWhiteSpace(deadline.CourtEvent?.CourtName)
            ? clientCase.CourtName : deadline.CourtEvent.CourtName;
        if (!string.IsNullOrWhiteSpace(courtName))
        {
            parts.Add($"Суд: {courtName.Trim()}.");
        }

        if (deadline.Title == AppealReviewTaskTitle && clientCase.CourtDecisionAt.HasValue)
        {
            parts.Add($"Решение вынесено {clientCase.CourtDecisionAt.Value:dd.MM.yyyy}. Оцените необходимость подачи жалобы до истечения срока обжалования.");
        }
        if (deadline.Title == CassationReviewTaskTitle && FindAppealDecisionAt(clientCase) is { } appealDecisionAt)
        {
            parts.Add($"Решение апелляции вынесено {appealDecisionAt:dd.MM.yyyy}. Оцените необходимость кассации и подготовьте жалобу до истечения срока кассации.");
        }
        if (deadline.Key.StartsWith("appeal-followup-", StringComparison.Ordinal) && deadline.ReferenceDate.HasValue)
        {
            parts.Add($"Жалоба нашей стороны подана {deadline.ReferenceDate.Value:dd.MM.yyyy}. Проверьте, назначено ли заседание апелляционной инстанции. Дата задачи — внутренний ориентир через {FormatDays(deadline.DueAt!.Value, deadline.ReferenceDate.Value)} после подачи.");
        }
        if (deadline.Key.StartsWith("appeal-objection-", StringComparison.Ordinal))
        {
            parts.Add("Апелляционная жалоба подана против нашей стороны. Подготовьте возражения до заседания апелляционной инстанции.");
        }
        if (deadline.Key == "writ-obtain" && clientCase.CourtDecisionEffectiveAt.HasValue)
        {
            parts.Add($"Решение вступило в силу {clientCase.CourtDecisionEffectiveAt.Value:dd.MM.yyyy}. Получите исполнительный лист. Дата задачи — внутренний ориентир через {FormatDays(deadline.DueAt!.Value, clientCase.CourtDecisionEffectiveAt.Value)}, не процессуальный срок.");
        }
        if (deadline.Key == "writ-submit" && clientCase.ExecutiveWritReceivedAt.HasValue)
        {
            parts.Add($"Исполнительный лист получен {clientCase.ExecutiveWritReceivedAt.Value:dd.MM.yyyy}. Подайте его в ФССП или банк. Дата задачи — внутренний ориентир через {FormatDays(deadline.DueAt!.Value, clientCase.ExecutiveWritReceivedAt.Value)}, не процессуальный срок.");
        }

        if (deadline.CourtEvent is { } courtEvent)
        {
            if (!string.IsNullOrWhiteSpace(courtEvent.Title))
            {
                parts.Add($"Событие: {courtEvent.Title.Trim()}.");
            }
            if (!string.IsNullOrWhiteSpace(courtEvent.CourtCaseNumber))
            {
                parts.Add($"Номер в суде: {courtEvent.CourtCaseNumber.Trim()}.");
            }

            if (!string.IsNullOrWhiteSpace(courtEvent.Courtroom))
            {
                parts.Add($"Зал или место: {courtEvent.Courtroom.Trim()}.");
            }

            if (!string.IsNullOrWhiteSpace(courtEvent.JudgeName))
            {
                parts.Add($"Судья: {courtEvent.JudgeName.Trim()}.");
            }
        }

        if (deadline.HearingAt is { } hearingAt)
        {
            parts.Add($"Заседание назначено на {FormatHearingAt(clientCase, deadline, hearingAt)}.");
        }

        if (deadline.CompactTitle) parts.Add($"{deadline.Title}.");
        // The policy can temporarily generate the very same text the employee chose.
        if (manualTitle) parts.Add(ManualHearingTitle);
        parts.Add($"Контроль: {automaticTitle ?? deadline.Title}.");
        return string.Join(Environment.NewLine, parts);
    }

    private static string FormatHearingAt(ClientCase clientCase, CaseDeadline deadline, DateTime hearingAt)
    {
        if (deadline.DateOnly)
            return $"{hearingAt:dd.MM.yyyy}";

        var courtEvent = deadline.CourtEvent;
        var courtUrl = courtEvent?.SourceUrl;
        if (string.IsNullOrWhiteSpace(courtUrl)
            && (courtEvent is null || (!string.IsNullOrWhiteSpace(courtEvent.CourtName)
                && string.Equals(courtEvent.CourtName.Trim(), clientCase.CourtName?.Trim(), StringComparison.OrdinalIgnoreCase))))
        {
            courtUrl = clientCase.CourtUrl;
        }

        if (Uri.TryCreate(courtUrl, UriKind.Absolute, out var source)
            && (source.Scheme is "http" or "https")
            && (source.IdnHost.Equals("sam.sudrf.ru", StringComparison.OrdinalIgnoreCase)
                || source.IdnHost.EndsWith(".sam.sudrf.ru", StringComparison.OrdinalIgnoreCase)
                || source.IdnHost.EndsWith("--sam.sudrf.ru", StringComparison.OrdinalIgnoreCase))
            && TimeZoneInfo.TryFindSystemTimeZoneById("Europe/Samara", out var courtTimeZone))
        {
            return $"{CalendarTimeZoneHelper.FormatUserDateTime(hearingAt, courtTimeZone)} по местному времени суда";
        }

        return $"{CalendarTimeZoneHelper.NormalizeUtcInstant(hearingAt):dd.MM.yyyy HH:mm} UTC";
    }

    private static DateTime NormalizeDueAt(DateTime value, bool dateOnly)
    {
        var normalized = value.Kind == DateTimeKind.Unspecified
            ? DateTime.SpecifyKind(value, DateTimeKind.Utc)
            : value.ToUniversalTime();

        return dateOnly ? normalized.Date.AddHours(9) : normalized;
    }

    private static string ResolvePriority(DateTime dueAt, DateTime now)
    {
        if (dueAt <= now.AddDays(1)) return "urgent";
        if (dueAt <= now.AddDays(3)) return "high";
        return "normal";
    }

    private const string AssignedHistory = "Исполнитель автозадачи выбран в карточке дела.";

    private static void PinAssignment(TaskJournalItem task, int? actorId, string actorName, DateTime now)
        => task.Comments.Add(CreateHistory(task.Id, actorId, actorName, AssignedHistory, now,
            JsonSerializer.Serialize(new { after = task.AssigneeUserId })));

    private static string AssignmentKey(int caseId) => $"cases.deadlineTaskAssignee.{caseId}";

    private static IQueryable<User> Employees(PaymentContext db)
        => db.Users.AsNoTracking().Where(u => u.IsActive && u.IsApproved && !u.IsExternalContractor);

    private static async Task<User> RequireEmployeeAsync(PaymentContext db, int id, CancellationToken ct)
        => await Employees(db).SingleOrDefaultAsync(u => u.Id == id, ct) ?? throw new DbUpdateConcurrencyException();

    private static async Task<(int? Id, User? Employee)> ReadAssignmentAsync(PaymentContext db, ClientCase clientCase, CancellationToken ct)
    {
        if (clientCase.IsHiddenFromExecutor) return (null, null);
        var key = AssignmentKey(clientCase.Id);
        var value = await db.SystemSettings.AsNoTracking().Where(s => s.Key == key).Select(s => s.Value).SingleOrDefaultAsync(ct);
        if (!int.TryParse(value, out var id) || id <= 0) return (null, null);
        return (id, await Employees(db).SingleOrDefaultAsync(u => u.Id == id, ct));
    }

    private static async Task SaveAssignmentAsync(PaymentContext db, int caseId, int? id, DateTime now, CancellationToken ct)
    {
        var key = AssignmentKey(caseId);
        var current = await db.SystemSettings.SingleOrDefaultAsync(s => s.Key == key, ct);
        if (id is null)
        {
            if (current is not null) db.SystemSettings.Remove(current);
            return;
        }
        if (current is null)
        {
            current = new SystemSetting { Key = key, CreatedAt = now };
            db.SystemSettings.Add(current);
        }
        current.Value = id.Value.ToString(System.Globalization.CultureInfo.InvariantCulture);
        current.UpdatedAt = now;
    }

    private static async Task<User?> ResolveAssigneeAsync(PaymentContext db, ClientCase clientCase, int? actorUserId, CancellationToken ct)
    {
        var userId = clientCase.ResponsibleUserId
            ?? clientCase.Client?.ResponsibleUserId
            ?? clientCase.LegalEntity?.ResponsibleUserId
            ?? actorUserId;

        if (!userId.HasValue)
        {
            return null;
        }

        return await db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(user => user.Id == userId.Value && user.IsActive && user.IsApproved, ct);
    }

    private static CaseOwner? ResolveOwner(ClientCase clientCase)
    {
        if (clientCase.ClientId.HasValue && clientCase.Client is not null)
        {
            return new CaseOwner(clientCase.ClientId.Value, null, clientCase.Client.Name);
        }

        if (clientCase.LegalEntityId.HasValue && clientCase.LegalEntity is not null)
        {
            var name = !string.IsNullOrWhiteSpace(clientCase.LegalEntity.ShortName)
                ? clientCase.LegalEntity.ShortName.Trim()
                : !string.IsNullOrWhiteSpace(clientCase.LegalEntity.FullName)
                    ? clientCase.LegalEntity.FullName.Trim()
                    : $"Юрлицо #{clientCase.LegalEntity.Id}";
            return new CaseOwner(null, clientCase.LegalEntityId.Value, name);
        }

        return null;
    }

    private static void UpsertPrimaryAssignee(TaskJournalItem task, int? userId, string displayName, string email, DateTime now)
    {
        var participant = task.Participants
            .Where(item => item.Role == "assignee")
            .OrderBy(item => item.SortOrder)
            .FirstOrDefault();

        if (participant is null)
        {
            task.Participants.Add(new TaskJournalParticipant
            {
                UserId = userId,
                Role = "assignee",
                DisplayName = displayName,
                Email = email,
                SortOrder = 0,
                ApprovalStatus = "pending",
                CreatedAt = now,
                UpdatedAt = now,
            });
            return;
        }

        participant.UserId = userId;
        participant.DisplayName = displayName;
        participant.Email = email;
        participant.SortOrder = 0;
        participant.UpdatedAt = now;
    }

    private static void AddHistory(PaymentContext db, TaskJournalItem task, int? actorUserId, string actorName, string text,
        DateTime now, string metadata = "{}")
        => db.TaskJournalComments.Add(CreateHistory(task.Id, actorUserId, actorName, text, now, metadata));

    private static TaskJournalComment CreateHistory(int taskId, int? actorUserId, string actorName, string text,
        DateTime now, string metadata = "{}")
        => new()
        {
            TaskJournalItemId = taskId,
            AuthorUserId = actorUserId,
            AuthorName = actorName,
            Kind = "system",
            Text = text,
            MetadataJson = metadata,
            CreatedAt = now,
            UpdatedAt = now,
        };

    private static bool HasTag(TaskJournalItem task, string tag)
        => DeserializeList(task.TagsJson).Contains(tag, StringComparer.OrdinalIgnoreCase);

    internal static bool IsUnclassifiedControlReminder(TaskJournalItem task)
        => task.Type == "control"
            && task.ClientCaseId.HasValue
            && task.BillingInvoiceId is null
            && task.BillingContractId is null
            && task.BillingModeSnapshot is null
            && task.BillingDecisionAt is null
            && HasTag(task, DeadlineTag);

    private static string BuildDeadlineTag(string key) => $"{DeadlineTag}:{key}";

    private static string BuildObjectName(string ownerName, string? caseTitle)
        => string.IsNullOrWhiteSpace(caseTitle) ? ownerName.Trim() : $"{ownerName.Trim()} - {caseTitle.Trim()}";

    private static string DisplayName(User user)
        => string.IsNullOrWhiteSpace(user.FullName) ? user.Email : user.FullName.Trim();

    private static string NormalizeActorName(string actorName)
        => string.IsNullOrWhiteSpace(actorName) ? "Система" : actorName.Trim();

    private static bool IsFinishedCaseStatus(ClientCaseStatus status)
        => status is ClientCaseStatus.Closed or ClientCaseStatus.Lost;

    private static string SerializeList(IEnumerable<string> values)
        => JsonSerializer.Serialize(values.Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.OrdinalIgnoreCase).ToList(), JsonOptions);

    private static IReadOnlyList<string> DeserializeList(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return Array.Empty<string>();
        }

        try
        {
            return JsonSerializer.Deserialize<List<string>>(raw, JsonOptions) ?? [];
        }
        catch (JsonException)
        {
            return Array.Empty<string>();
        }
    }

    private static bool SetIfChanged(TaskJournalItem task, Action<TaskJournalItem, string> setter, string current, string value)
    {
        if (string.Equals(current, value, StringComparison.Ordinal))
        {
            return false;
        }

        setter(task, value);
        return true;
    }

    private readonly record struct CaseDeadline(
        string Key,
        string Title,
        DateTime? DueAt,
        bool DateOnly,
        int DurationMinutes,
        string TaskType,
        string CategoryTag,
        ClientCaseCourtEvent? CourtEvent,
        DateTime? HearingAt,
        bool CompleteOnHearing = false,
        DateTime? ReferenceDate = null,
        bool ResumeOnInvalidatedHearing = false,
        string? CompletionResult = null,
        string? DeadlineType = null,
        string? SourceTitle = null,
        bool CompactTitle = false)
    {
        public bool IsAttendance => Key.StartsWith(AttendanceKeyPrefix, StringComparison.Ordinal);
    }
    private readonly record struct CaseOwner(int? ClientId, int? LegalEntityId, string Name);
}
