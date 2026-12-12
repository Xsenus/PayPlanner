using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Services.Clients;

public static class TerminationReconciliationSignatureTasks
{
    public const string ReminderPrefix = "termination-act-signature-";
    public const string SupersededResult = "Ожидание подписи по этой версии акта завершено.";
    private const int BatchSize = 25;

    public static IQueryable<ContractTerminationReconciliationEmail> Waiting(PaymentContext db)
        => db.ContractTerminationReconciliationEmails.Where(delivery => delivery.State == ContractTerminationReconciliationEmail.Sent
            && delivery.CheckedAtUtc.HasValue && delivery.Version.Signature == null && delivery.Version.Objection == null
            && delivery.Version.Process.CompletedAtUtc == null
            && db.Contracts.Any(contract => contract.Id == delivery.Version.Process.ContractId
                && contract.Status != ContractStatus.Cancelled && contract.Status != ContractStatus.Terminated)
            && !db.ContractTerminationReconciliationEmails.Any(newer => newer.Version.ProcessId == delivery.Version.ProcessId
                && newer.State == ContractTerminationReconciliationEmail.Sent && newer.CheckedAtUtc.HasValue
                && (newer.RequestedAtUtc > delivery.RequestedAtUtc
                    || newer.RequestedAtUtc == delivery.RequestedAtUtc && newer.VersionId.CompareTo(delivery.VersionId) > 0))
            && !db.ContractTerminationReconciliationSignatures.Any(newer => newer.Version.ProcessId == delivery.Version.ProcessId
                && (newer.Version.PreparedAtUtc > delivery.Version.PreparedAtUtc
                    || newer.Version.PreparedAtUtc == delivery.Version.PreparedAtUtc && newer.VersionId.CompareTo(delivery.VersionId) > 0)));

    public static async Task<(bool Changed, Guid? LastVersionId)> SyncAsync(
        PaymentContext db, DateTime now, Guid? afterVersionId, CancellationToken ct)
    {
        var waiting = Waiting(db);
        var actionable = waiting.Where(item => item.SignatureTaskId == null
                || item.SignatureTask != null && (item.SignatureTask.Status == "done" || item.SignatureTask.Status == "cancelled"
                    || item.SignatureDueAtUtc.HasValue && item.SignatureTask.DueAt != item.SignatureDueAtUtc.Value)
                || item.EscalatedAtUtc == null && item.SignatureDueAtUtc <= now)
            .Select(item => new { item.VersionId, item.Version.Process.ContractId });
        var obsolete = db.ContractTerminationReconciliationEmails.Where(item =>
                (item.SignatureTask != null && item.SignatureTask.Status != "done" && item.SignatureTask.Status != "cancelled"
                    || item.EscalationTask != null && item.EscalationTask.Status != "done" && item.EscalationTask.Status != "cancelled")
                && !waiting.Any(current => current.VersionId == item.VersionId))
            .Select(item => new { item.VersionId, item.Version.Process.ContractId });
        var work = actionable.Union(obsolete);
        if (afterVersionId is Guid previous) work = work.Where(item => item.VersionId.CompareTo(previous) > 0);
        var batch = await work.OrderBy(item => item.VersionId).Take(BatchSize).ToArrayAsync(ct);
        if (batch.Length == 0) return (false, null);

        IReadOnlyList<ContractExpirationDepartmentRoute>? routes = null;
        var changed = false;
        foreach (var item in batch)
        {
            var result = await FinancialSourceLease.RunAsync<bool>(db, async lease =>
            {
                await lease.AcquireTerminationDeliveryAsync(item.ContractId, null, ct);
                var delivery = await db.ContractTerminationReconciliationEmails.Include(row => row.SignatureTask)
                    .SingleAsync(row => row.VersionId == item.VersionId, ct);
                if (!await waiting.AnyAsync(row => row.VersionId == item.VersionId, ct))
                {
                    var stopped = await FinishTasksAsync(db, delivery.SignatureTaskId, delivery.EscalationTaskId,
                        "cancelled", SupersededResult, now, ct);
                    await lease.CommitAsync(ct);
                    return new OkObjectResult(stopped);
                }

                var subject = await ReadSubjectAsync(db, item.VersionId, ct);
                var wasChanged = false;
                if (delivery.SignatureTaskId is null)
                {
                    var owner = await ReadAssigneeAsync(db, subject, delivery.RequestedByUserId, subject.PreparedByUserId, canRecordResponse: true, ct);
                    if (owner is not null)
                    {
                        var sentAt = DateTime.SpecifyKind(delivery.CheckedAtUtc!.Value, DateTimeKind.Utc);
                        delivery.SignatureDueAtUtc ??= await WorkingDayDeadline.CalculateAsync(db, sentAt, owner.Id, days: 5, ct);
                        delivery.SignatureTask = BuildTask(subject, owner, delivery.SignatureDueAtUtc.Value, now, escalation: false);
                        AddAudit(db, subject, delivery, "TERM_ACT_SIGN_TASK", "Создана задача на получение подписанного акта сверки.", now, owner.Id);
                        wasChanged = true;
                    }
                }
                else if (delivery.SignatureTask is { Status: "done" or "cancelled" } waitingTask)
                {
                    waitingTask.Status = "new";
                    waitingTask.Result = null;
                    waitingTask.StatusTransitionToken = Guid.NewGuid().ToString("N");
                    waitingTask.UpdatedAt = now;
                    wasChanged = true;
                }
                if (delivery.SignatureTask is { } assignedTask && delivery.SignatureDueAtUtc is DateTime due && assignedTask.DueAt != due)
                {
                    assignedTask.DueAt = due;
                    assignedTask.UpdatedAt = now;
                    wasChanged = true;
                }

                if (delivery.EscalatedAtUtc is null && delivery.SignatureDueAtUtc is DateTime deadline && deadline <= now)
                {
                    routes ??= await ReadDepartmentRoutesAsync(db, ct);
                    var managerId = await ReadManagerIdAsync(db, delivery.SignatureTask?.AssigneeUserId, routes, ct);
                    var manager = await ReadAssigneeAsync(db, subject, managerId, null, canRecordResponse: false, ct);
                    if (manager is not null)
                    {
                        delivery.EscalatedAtUtc = now;
                        delivery.EscalationTask = BuildTask(subject, manager, now, now, escalation: true);
                        AddAudit(db, subject, delivery, "TERM_ACT_SIGN_ESCALATED", "Просрочка подписи акта сверки передана руководителю.", now, manager.Id);
                        wasChanged = true;
                    }
                }
                if (wasChanged) await db.SaveChangesAsync(ct);
                await lease.CommitAsync(ct);
                return new OkObjectResult(wasChanged);
            }, ct);
            changed |= result.Result is OkObjectResult { Value: true };
        }
        return (changed, batch.Length == BatchSize ? batch[^1].VersionId : null);
    }

    public static Task CompleteAsync(PaymentContext db, Guid versionId, DateTime now, bool signed, CancellationToken ct)
        => CompleteFollowUpAsync(db, versionId, now,
            signed ? "Приложен подписанный акт сверки." : "Получен ответ клиента с разногласиями по акту сверки.", ct);

    internal static Task CompleteWithoutClientSignatureAsync(PaymentContext db, Guid versionId, DateTime now, CancellationToken ct)
        => CompleteFollowUpAsync(db, versionId, now, "Расторжение оформлено по решению руководителя. Переписка сохранена.", ct);

    private static async Task CompleteFollowUpAsync(PaymentContext db, Guid versionId, DateTime now, string result, CancellationToken ct)
    {
        var tasks = await db.ContractTerminationReconciliationEmails.AsNoTracking().Where(item => item.VersionId == versionId)
            .Select(item => new { item.SignatureTaskId, item.EscalationTaskId }).SingleOrDefaultAsync(ct);
        if (tasks is not null)
            await FinishTasksAsync(db, tasks.SignatureTaskId, tasks.EscalationTaskId, "done", result, now, ct);
    }

    internal static async Task<TaskJournalItem?> CreateObjectionEscalationTaskAsync(PaymentContext db,
        ContractTerminationReconciliationObjection objection, int actorId, DateTime now, CancellationToken ct)
    {
        var subject = await ReadSubjectAsync(db, objection.VersionId, ct);
        var routes = await ReadDepartmentRoutesAsync(db, ct);
        var managerId = await ReadManagerIdAsync(db, objection.RecordedByUserId, routes, ct);
        var manager = await ReadAssigneeAsync(db, subject, managerId, null, canRecordResponse: false, ct, excludedUserId: actorId);
        if (manager is null) return null;
        var task = BuildTask(subject, manager, now, now, escalation: true);
        task.Title = "Рассмотреть разногласия по акту сверки";
        task.Description = "Клиент оспаривает акт сверки. Откройте черновик расторжения договора, прочитайте возражения клиента и сверьте строки акта.";
        return task;
    }

    internal static Task CompleteObjectionEscalationAsync(PaymentContext db, int? taskId, DateTime now, CancellationToken ct)
        => FinishTasksAsync(db, taskId, null, "done", "Разногласия по акту сверки урегулированы.", now, ct);

    internal static async Task<TaskJournalItem?> CreateWorkDisputeEscalationTaskAsync(PaymentContext db,
        Contract contract, int companyId, int? clientId, int? legalEntityId, int caseId, int actorId, DateTime now, CancellationToken ct)
    {
        var subject = new Subject(contract.Id, contract.Number, companyId, clientId, legalEntityId, actorId, caseId);
        var routes = await ReadDepartmentRoutesAsync(db, ct);
        var managerId = await ReadManagerIdAsync(db, actorId, routes, ct);
        var manager = await ReadAssigneeAsync(db, subject, managerId, null, canRecordResponse: true, ct,
            excludedUserId: actorId, requireCompleteWorkAccess: true);
        if (manager is null) return null;
        var task = BuildTask(subject, manager, now, now, escalation: true);
        task.Title = "Урегулировать спор об объёме работ";
        task.Description = "В черновике расторжения зафиксированы возражения клиента. Сверьте перечень работ и зафиксируйте решение.";
        task.ChannelsJson = """["inApp","max"]""";
        return task;
    }

    internal static Task CompleteWorkDisputeAsync(PaymentContext db, int taskId, DateTime now, CancellationToken ct)
        => FinishTasksAsync(db, taskId, null, "done", "Разногласия по объёму работ урегулированы.", now, ct);

    internal static Task<TaskJournalItem?> CreateRefundEscalationTaskAsync(PaymentContext db, Guid versionId,
        int ownerId, DateTime now, CancellationToken ct)
        => CreateSettlementEscalationAsync(db, versionId, ownerId, now, "Проверить просроченный возврат",
            "Списание по возврату не подтверждено через семь дней после срока. Проверьте платёж в банке и уточните статус для клиента. Есть риск претензий клиента.",
            TerminationRefundControl.EscalationReminder, ct);

    internal static Task<TaskJournalItem?> CreateRefundOrderEscalationTaskAsync(PaymentContext db, Guid versionId,
        int ownerId, int preparationTaskId, DateTime now, CancellationToken ct)
        => CreateSettlementEscalationAsync(db, versionId, ownerId, now, "Проверить просрочку подготовки платёжного поручения",
            $"Платёжное поручение на возврат не зарегистрировано спустя два дня после срока. Проверьте задачу подготовки № {preparationTaskId}.",
            TerminationRefundControl.OrderEscalationReminder, ct);

    internal static Task<TaskJournalItem?> CreateFinalActSendEscalationAsync(PaymentContext db, Guid versionId,
        int ownerId, DateTime now, CancellationToken ct)
        => CreateSettlementEscalationAsync(db, versionId, ownerId, now, "Проверить просрочку отправки итогового акта",
            "Отправка итогового акта не подтверждена спустя семь дней после срока. Проверьте её статус в карточке договора. Есть риск претензий клиента.",
            TerminationFinalActTasks.SendEscalationReminder, ct);

    internal static async Task<TaskJournalItem?> CreateRefundDetailsTaskAsync(PaymentContext db, Guid versionId,
        int caseId, int actorId, DateTime now, CancellationToken ct)
    {
        var subject = (await ReadSubjectAsync(db, versionId, ct)) with { CaseId = caseId };
        var responsible = await db.ClientCases.AsNoTracking().Where(item => item.Id == caseId)
            .Select(item => item.ResponsibleUserId).SingleAsync(ct);
        var assignee = await ReadAssigneeAsync(db, subject, responsible, actorId, canRecordResponse: false, ct,
            requireVisibleCase: true, requireRefundPreparationAccess: true);
        if (assignee is null) return null;
        var due = await WorkingDayDeadline.CalculateAsync(db, now, assignee.Id, days: 2, ct);
        var task = BuildTask(subject, assignee, due, now, escalation: false);
        task.Title = "Получить реквизиты клиента для возврата";
        task.Description = $"Запросите реквизиты по согласованному с клиентом каналу. Сохраните подтверждение в деле № {caseId} и выберите документ в разделе возврата договора /contracts/{subject.ContractId}.";
        task.RemindersJson = JsonSerializer.Serialize(new[] { TerminationRefundControl.DetailsDueReminder });
        task.ChannelsJson = """["inApp","max"]""";
        return task;
    }

    internal static async Task<bool> CanReceiveRefundDetailsReminderAsync(PaymentContext db, Guid versionId,
        int caseId, int userId, CancellationToken ct)
    {
        var subject = (await ReadSubjectAsync(db, versionId, ct)) with { CaseId = caseId };
        var assignee = await ReadAssigneeAsync(db, subject, userId, null, canRecordResponse: false, ct,
            requireVisibleCase: true, requireRefundPreparationAccess: true);
        return assignee?.Id == userId;
    }

    internal static Task<TaskJournalItem?> CreateRefundDetailsEscalationTaskAsync(PaymentContext db, Guid versionId,
        int caseId, int ownerId, int detailsTaskId, DateTime now, CancellationToken ct)
        => CreateSettlementEscalationAsync(db, versionId, ownerId, now, "Проверить ожидание реквизитов для возврата",
            $"Реквизиты не подтверждены за пять дней. Уточните статус по задаче № {detailsTaskId}. Если клиент согласен оставить переплату на балансе, приложите письменное согласие в карточке договора.",
            TerminationRefundControl.DetailsEscalationReminder, ct, caseId);

    private static async Task<TaskJournalItem?> CreateSettlementEscalationAsync(PaymentContext db, Guid versionId,
        int ownerId, DateTime now, string title, string description, string reminderKey, CancellationToken ct, int? caseId = null)
    {
        var subject = await ReadSubjectAsync(db, versionId, ct);
        if (caseId.HasValue) subject = subject with { CaseId = caseId };
        var routes = await ReadDepartmentRoutesAsync(db, ct);
        var managerId = await ReadManagerIdAsync(db, ownerId, routes, ct);
        var manager = await ReadAssigneeAsync(db, subject, managerId, null, canRecordResponse: false, ct,
            excludedUserId: ownerId, requireVisibleCase: true);
        if (manager is null) return null;
        var task = BuildTask(subject, manager, now, now, escalation: true);
        task.Title = title;
        task.Description = description;
        task.ChannelsJson = """["inApp","max"]""";
        task.RemindersJson = JsonSerializer.Serialize(new[] { reminderKey });
        return task;
    }

    internal static async Task<bool> CanReceiveSettlementEscalationAsync(PaymentContext db, Guid versionId, int ownerId,
        int recipientId, CancellationToken ct, int? caseId = null)
    {
        if (ownerId == recipientId || !await CanOverseeTerminationResponseAsync(db, ownerId, recipientId, ct)) return false;
        var subject = await ReadSubjectAsync(db, versionId, ct);
        if (caseId.HasValue) subject = subject with { CaseId = caseId };
        var recipient = await ReadAssigneeAsync(db, subject, recipientId, null, canRecordResponse: false, ct, requireVisibleCase: true);
        return recipient?.Id == recipientId;
    }

    internal static async Task<TaskJournalItem?> RecordFinalActSignatureAsync(PaymentContext db, Contract contract,
        ContractTerminationFinalActSignature signature, int? followUpTaskId, DateTime now, CancellationToken ct)
    {
        var ownerId = followUpTaskId is int taskId
            ? await db.TaskJournalItems.AsNoTracking().Where(item => item.Id == taskId)
                .Select(item => item.AssigneeUserId).SingleOrDefaultAsync(ct)
            : null;
        await FinishTasksAsync(db, followUpTaskId, null, "done", "Приложен подписанный итоговый акт сверки.", now, ct);
        var routes = await ReadDepartmentRoutesAsync(db, ct);
        var managerId = await ReadManagerIdAsync(db, ownerId ?? signature.RecordedByUserId, routes, ct);
        if (!managerId.HasValue || managerId == signature.RecordedByUserId) return null;
        var subject = new Subject(contract.Id, contract.Number, signature.CompanyId, signature.ClientId,
            signature.LegalEntityId, signature.RecordedByUserId, signature.CaseId);
        var manager = await ReadAssigneeAsync(db, subject, managerId, null, canRecordResponse: false, ct);
        if (manager?.Id != managerId || !manager.CaseId.HasValue) return null;
        var dueAt = await WorkingDayDeadline.CalculateAsync(db, now, manager.Id, days: 1, ct);
        var task = BuildTask(subject, manager, dueAt, now, escalation: true);
        task.Title = "Проверить подписанный итоговый акт сверки";
        task.Description = "Откройте итоговый акт в карточке расторгнутого договора и проверьте подписанный экземпляр.";
        return task;
    }

    internal static Task<bool> CanDecideObjectionAcceptanceAsync(PaymentContext db, int ownerId, int requesterId, int actorId, CancellationToken ct)
        => actorId == requesterId ? Task.FromResult(false) : CanOverseeTerminationResponseAsync(db, ownerId, actorId, ct);

    internal static async Task<bool> CanOverseeTerminationResponseAsync(PaymentContext db, int ownerId, int actorId, CancellationToken ct)
    {
        var actor = await db.Users.AsNoTracking().Where(user => user.Id == actorId && user.IsActive && user.IsApproved && user.Role != null)
            .Select(user => new { IsAdmin = user.Role!.Name.ToLower() == "admin", user.IsEmployee }).SingleOrDefaultAsync(ct);
        if (actor is null) return false;
        if (actor.IsAdmin) return true;
        if (!actor.IsEmployee) return false;
        var routes = await ReadDepartmentRoutesAsync(db, ct);
        return await ReadManagerIdAsync(db, ownerId, routes, ct) == actorId;
    }

    private static async Task<bool> FinishTasksAsync(PaymentContext db, int? taskId, int? escalationId, string status,
        string result, DateTime now, CancellationToken ct)
    {
        if (!taskId.HasValue && !escalationId.HasValue) return false;
        var token = Guid.NewGuid().ToString("N");
        return await db.TaskJournalItems.Where(task => (task.Id == taskId || task.Id == escalationId)
                && task.Status != "done" && task.Status != "cancelled")
            .ExecuteUpdateAsync(update => update.SetProperty(task => task.Status, status).SetProperty(task => task.Result, result)
                .SetProperty(task => task.StatusTransitionToken, token).SetProperty(task => task.UpdatedAt, now), ct) > 0;
    }

    private sealed record Subject(int ContractId, string Number, int CompanyId, int? ClientId, int? LegalEntityId, int PreparedByUserId, int? CaseId);
    private sealed record Assignee(int Id, string Name, int? CaseId);

    private static Task<Subject> ReadSubjectAsync(PaymentContext db, Guid versionId, CancellationToken ct)
        => db.ContractTerminationReconciliationVersions.AsNoTracking().Where(version => version.Id == versionId)
            .Join(db.Contracts.AsNoTracking(), version => version.Process.ContractId, contract => contract.Id,
                (version, contract) => new Subject(contract.Id, contract.Number, version.CompanyId, version.ClientId, version.LegalEntityId,
                    version.PreparedByUserId, db.ClientCases.Any(clientCase => clientCase.Id == version.Process.ConfirmationCaseId
                        && clientCase.ClientId == version.ClientId && clientCase.LegalEntityId == version.LegalEntityId)
                        ? version.Process.ConfirmationCaseId : null))
            .SingleAsync(ct);

    private static async Task<Assignee?> ReadAssigneeAsync(PaymentContext db, Subject subject, int? preferredId, int? fallbackId,
        bool canRecordResponse, CancellationToken ct, int? excludedUserId = null, bool requireCompleteWorkAccess = false,
        bool requireVisibleCase = false, bool requireRefundPreparationAccess = false)
    {
        var partySection = subject.ClientId.HasValue ? RolePermissionCatalog.Clients : RolePermissionCatalog.LegalEntities;
        var candidates = await db.Users.AsNoTracking().Where(user => user.IsActive && user.IsApproved && user.Role != null
                && user.Id != excludedUserId
                && (user.Role.Name.ToLower() == "admin" || (user.Id == preferredId || user.Id == fallbackId) && user.IsEmployee
                    && user.CompanyAccesses.Any(access => access.LegalEntityId == subject.CompanyId)
                    && user.Role.Permissions.Any(p => p.Section == RolePermissionCatalog.Tasks && p.CanView && p.CanEdit
                        && (!requireRefundPreparationAccess || p.CanCreate))
                    && user.Role.Permissions.Count(p => p.CanView && p.ViewScope == DataVisibilityScope.All
                        && (p.Section == RolePermissionCatalog.Acts && (!canRecordResponse || p.CanEdit)
                            || (p.Section == RolePermissionCatalog.Accounts || p.Section == RolePermissionCatalog.Payments)
                                && (!requireRefundPreparationAccess || p.CanEdit))) == 3))
            .OrderByDescending(user => user.Id == preferredId).ThenByDescending(user => user.Id == fallbackId).ThenBy(user => user.Id)
            .Select(user => new { user.Id, user.FullName, IsAdmin = user.Role!.Name.ToLower() == "admin" }).Take(3).ToArrayAsync(ct);
        foreach (var candidate in candidates)
        {
            if (candidate.IsAdmin) return new Assignee(candidate.Id, candidate.FullName, subject.CaseId);
            var principal = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, candidate.Id.ToString(CultureInfo.InvariantCulture))], "termination-follow-up"));
            var contracts = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Contracts, ct, requireApprovedUser: true);
            if (contracts?.Permission?.CanView != true || (canRecordResponse || requireRefundPreparationAccess) && !contracts.Permission.CanEdit
                || !await db.Contracts.AsNoTracking().ApplyContractVisibility(contracts.Visibility).AnyAsync(item => item.Id == subject.ContractId, ct))
                continue;
            var party = await db.ResolveSectionAccessAsync(principal, partySection, ct, requireApprovedUser: true);
            if (party?.Permission?.CanView != true) continue;
            var canSeeParty = subject.ClientId is int clientId
                ? await db.Clients.AsNoTracking().ApplyClientVisibility(party.Visibility).AnyAsync(item => item.Id == clientId, ct)
                : await db.LegalEntities.AsNoTracking().ApplyLegalEntityVisibility(party.Visibility).AnyAsync(item => item.Id == subject.LegalEntityId, ct);
            if (!canSeeParty) continue;
            var cases = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
            if (canRecordResponse && cases?.Permission is not { CanView: true, CanEdit: true }) continue;
            if (requireCompleteWorkAccess)
            {
                var tasks = await db.ResolveSectionAccessAsync(principal, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
                if (cases?.Visibility.SeesAll != true || tasks?.Visibility.SeesAll != true || tasks.Permission?.CanView != true)
                    continue;
            }
            var caseId = subject.CaseId is int linkedCaseId && cases?.Permission?.CanView == true
                && await db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(cases.Visibility).AnyAsync(item => item.Id == linkedCaseId, ct)
                    ? subject.CaseId : null;
            if (requireVisibleCase && subject.CaseId.HasValue && !caseId.HasValue) continue;
            return new Assignee(candidate.Id, candidate.FullName, caseId);
        }
        return null;
    }

    private static async Task<IReadOnlyList<ContractExpirationDepartmentRoute>> ReadDepartmentRoutesAsync(PaymentContext db, CancellationToken ct)
    {
        var settings = await ContractExpirationRecipientSettings.LoadAsync(db, ct);
        return settings.DepartmentManagersEnabled
            ? await ContractExpirationNotificationPolicy.DepartmentRoutesAsync(db, settings.DepartmentManagers, ct) : [];
    }

    private static async Task<int?> ReadManagerIdAsync(PaymentContext db, int? assigneeId,
        IReadOnlyList<ContractExpirationDepartmentRoute> routes, CancellationToken ct)
    {
        if (!assigneeId.HasValue || routes.Count == 0) return null;
        var assignee = await db.Users.AsNoTracking().Where(user => user.Id == assigneeId)
            .Select(user => new { user.DepartmentId, user.Department }).SingleOrDefaultAsync(ct);
        return routes.FirstOrDefault(route => assignee?.DepartmentId is int departmentId
            ? route.DepartmentId == departmentId
            : route.LegacyNameUnique && string.Equals(route.Name.Trim(), assignee?.Department?.Trim(),
                StringComparison.OrdinalIgnoreCase))?.ManagerUserId;
    }

    private static TaskJournalItem BuildTask(Subject subject, Assignee assignee, DateTime dueAt, DateTime now, bool escalation)
        => new()
        {
            Title = escalation ? "Проверить просроченную подпись акта сверки" : "Получить подписанный акт сверки",
            ObjectName = $"Договор № {subject.Number}",
            Description = escalation
                ? "Срок подписи предварительного акта сверки истёк. Откройте черновик расторжения и уточните, получен ли ответ клиента."
                : "Получите ответ клиента на предварительный акт сверки. Откройте черновик расторжения и приложите подписанный акт или запишите разногласия.",
            ClientId = subject.ClientId,
            LegalEntityId = subject.LegalEntityId,
            ClientCaseId = assignee.CaseId,
            AssigneeUserId = assignee.Id,
            AssigneeName = assignee.Name,
            AuthorUserId = assignee.Id,
            AuthorName = "Система",
            DueAt = dueAt,
            Type = "control",
            Priority = escalation ? "high" : "normal",
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = now,
            RemindersJson = escalation ? """["atDue"]""" : "[]",
            ChannelsJson = """["inApp"]""",
            CreatedAt = now,
            UpdatedAt = now,
        };

    private static void AddAudit(PaymentContext db, Subject subject, ContractTerminationReconciliationEmail delivery,
        string action, string description, DateTime now, int assigneeId)
        => db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "contract",
            ObjectId = subject.ContractId,
            Action = action,
            Description = description,
            CreatedAt = now,
            MetadataJson = JsonSerializer.Serialize(new { delivery.VersionId, AssigneeId = assigneeId, delivery.SignatureDueAtUtc }),
        });
}
