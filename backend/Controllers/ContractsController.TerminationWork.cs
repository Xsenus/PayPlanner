using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const int TerminationTaskLimit = 300;
    private const int TerminationTimeLimit = 6000;
    private const string TerminationWorkChanged = "Задачи, учёт времени или расчёты изменились. Обновите список и проверьте стоимость работ.";

    private sealed record TerminationWorkSource(DateOnly Date, decimal PaidTotal, string Fingerprint,
        ContractTerminationWorkTaskDto[] Tasks, ContractTerminationTariffDto[] Tariffs, ReconciliationPreviewSource Financial);
    private sealed record SavedTerminationWork(string SourceFingerprint, ContractTerminationWorkResultDto Result,
        TerminationWorkDispute? Dispute = null, TerminationDebtDisposition? DebtDisposition = null);

    [HttpGet("{id:int}/termination-work")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationWorkReviewDto>> GetTerminationWork(int id, [FromQuery] Guid draftId,
        [FromQuery] Guid draftVersion, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationWorkReviewDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || !MatchesTerminationDraft(draft, draftId, draftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            var actual = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (actual.Result is { } blocked) return blocked;
            var source = actual.Value!;
            var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
            var needsReview = saved is not null && saved.SourceFingerprint != source.Fingerprint;
            var serviceAct = saved is not null && !needsReview
                ? await ReadTerminationServiceActAsync(contract, draft, source, saved.Result, ct)
                : null;
            var dispute = saved?.Dispute is not null ? await MapTerminationWorkDisputeAsync(contract, draft, saved, source, ct) : null;
            await lease.CommitAsync(ct);
            return Ok(new ContractTerminationWorkReviewDto(source.Date, TerminationWorkProtector().Protect(source.Fingerprint),
                source.PaidTotal, source.Tasks, source.Tariffs, saved?.Result, needsReview, serviceAct?.View, dispute));
        }, ct);
    }

    [HttpPost("{id:int}/termination-work")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<CalculateContractTerminationWorkDto>> CalculateTerminationWork(int id,
        [FromBody] CalculateContractTerminationWorkRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = TerminationWorkChanged });
        return await FinancialSourceLease.RunAsync<CalculateContractTerminationWorkDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } forbidden)
                return forbidden;
            var draft = await ActiveTerminationDrafts(id).SingleOrDefaultAsync(ct);
            if (IsTerminationClosed(contract) || draft is null || !MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                return Conflict(new { message = TerminationDraftChanged });
            var actual = await ReadTerminationWorkSourceAsync(contract, draft, ct);
            if (actual.Result is { } blocked) return blocked;
            var source = actual.Value!;
            if (source.Fingerprint != expected) return Conflict(new { message = TerminationWorkChanged });
            if (request.ResultVersion is not null)
            {
                await lease.AcquireTerminationWorkTasksAsync(source.Tasks.Select(task => task.Id), ct);
                actual = await ReadTerminationWorkSourceAsync(contract, draft, ct);
                if (actual.Result is { } changed) return changed;
                source = actual.Value!;
                if (source.Fingerprint != expected) return Conflict(new { message = TerminationWorkChanged });
            }
            var (result, error) = BuildTerminationWorkResult(source, request);
            if (result is null) return BadRequest(new { message = error });
            var resultFingerprint = HashTerminationWork(new { source.Fingerprint, draft.Version, request.Mode, Result = result });
            if (request.ResultVersion is not null)
            {
                if (ReadTerminationWorkToken(request.ResultVersion) != resultFingerprint)
                    return Conflict(new { message = "Проверьте итог расчёта перед подтверждением." });
                var previous = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
                if (previous?.Dispute is { } currentDispute
                    && ReadWorkDisputeDeliveryState(currentDispute) == ContractTerminationConfirmationRequest.Sending)
                    return Conflict(new { message = "Дождитесь результата отправки детализации." });
                var now = DateTime.UtcNow;
                result = result with { ConfirmedAtUtc = now };
                draft.WorkReviewJson = JsonSerializer.Serialize(new SavedTerminationWork(source.Fingerprint, result,
                    previous?.Dispute, previous?.DebtDisposition));
                draft.Version = Guid.NewGuid();
                draft.UpdatedAtUtc = now;
                draft.UpdatedByUserId = User.GetUserId();
                _db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "contract",
                    ObjectId = id,
                    Action = "TERMINATION_WORK_REVIEWED",
                    Description = "Подтверждён расчёт фактически оказанных услуг при расторжении.",
                    ActorUserId = User.GetUserId(),
                    ActorUserName = User.GetDisplayName(),
                    CreatedAt = now,
                    MetadataJson = JsonSerializer.Serialize(new { draft.Id, draft.Version, source.Date, source.Fingerprint, result }),
                });
                await _db.SaveChangesAsync(ct);
                await lease.CommitAsync(ct);
                return Ok(new CalculateContractTerminationWorkDto(result, string.Empty, draft.Version));
            }
            await lease.CommitAsync(ct);
            return Ok(new CalculateContractTerminationWorkDto(result, TerminationWorkProtector().Protect(resultFingerprint)));
        }, ct);
    }

    private async Task<ActionResult<TerminationWorkSource>> ReadTerminationWorkSourceAsync(Contract contract,
        ContractTerminationProcess draft, CancellationToken ct)
    {
        if (draft.TerminationDate is not DateTime savedDate || savedDate.Date == DateTime.MaxValue.Date)
            return Conflict(new { message = "Сначала сохраните дату расторжения." });
        var date = DateOnly.FromDateTime(savedDate);
        var tasksAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Tasks, ct, requireApprovedUser: true);
        var casesAccess = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct, requireApprovedUser: true);
        if (!HasCompleteSection(tasksAccess) || !HasCompleteSection(casesAccess))
            return StatusCode(StatusCodes.Status403Forbidden, new { message = "Для расчёта всех работ нужен полный просмотр задач и дел." });

        var financial = await CalculateTerminationReconciliationAsync(contract, date, ct);
        if (financial.Result is { } blocked) return blocked;
        var amounts = financial.Value!;
        var paidTotal = amounts.Facts!.NetPaid;
        if (paidTotal < 0) return Conflict(new { message = "Сумма возвратов и зачётов превышает оплаты. Проверьте расчёты по договору." });
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(_db, User.GetUserId(), ct);
        var cutoff = CalendarTimeZoneHelper.FromUserLocalToUtc(savedDate.Date.AddDays(1), zone);
        var cases = _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(casesAccess!.Visibility)
            .Where(item => item.ClientId == amounts.ClientId && item.LegalEntityId == amounts.LegalEntityId);
        var linkedCases = cases.Where(item => item.ClientCaseContracts.Any(link => link.ContractId == contract.Id));
        var tasks = await _db.TaskJournalItems.AsNoTracking().ApplyTaskVisibility(tasksAccess!.Visibility, _db)
            .Where(task => task.CreatedAt < cutoff && task.ClientBillingClassification != TaskClientBillingClassification.Internal
                && (task.ClientId == null || task.ClientId == amounts.ClientId)
                && (task.LegalEntityId == null || task.LegalEntityId == amounts.LegalEntityId)
                && (task.BillingContractId == contract.Id
                    && (!task.ClientCaseId.HasValue || cases.Any(item => item.Id == task.ClientCaseId))
                    || task.BillingContractId == null && linkedCases.Any(item => item.Id == task.ClientCaseId)))
            .OrderBy(task => task.Id).Take(TerminationTaskLimit + 1)
            .Select(task => new
            {
                task.Id,
                task.Title,
                CaseTitle = task.ClientCase == null ? null : task.ClientCase.Title,
                task.Status,
                task.StatusTransitionToken,
                task.CreatedAt,
                task.UpdatedAt,
                IsBound = task.BillingContractId == contract.Id || task.ClientCase != null
                    && task.ClientCase.ClientCaseContracts.Count() == 1,
            }).ToArrayAsync(ct);
        if (tasks.Length > TerminationTaskLimit)
            return Conflict(new { message = "Для одного расчёта доступно до 300 задач. Проверьте привязки договора к делам." });

        var ids = tasks.Select(task => task.Id).ToArray();
        var time = await _db.TaskTimeEntries.AsNoTracking().Where(entry => ids.Contains(entry.TaskId) && entry.StartedAtUtc < cutoff)
            .OrderBy(entry => entry.TaskId).ThenBy(entry => entry.Id).Take(TerminationTimeLimit + 1)
            .Select(entry => new { entry.Id, entry.TaskId, entry.StartedAtUtc, entry.StoppedAtUtc, entry.CorrectedSeconds, entry.Revision })
            .ToArrayAsync(ct);
        if (time.Length > TerminationTimeLimit)
            return Conflict(new { message = "В задачах слишком много интервалов времени для одного расчёта." });
        var timing = time.ToLookup(entry => entry.TaskId);
        var transitions = await _db.TaskStatusNotificationOutboxes.AsNoTracking()
            .Where(item => ids.Contains(item.TaskJournalItemId) && item.TaskJournalItem.Status == "done"
                && item.StatusTransitionToken == item.TaskJournalItem.StatusTransitionToken
                && (item.EventType == TaskCompletionNotificationPolicy.OrdinaryEventType
                    || item.EventType == TaskCompletionNotificationPolicy.CoalescedEventType
                    || item.EventType == TaskCompletionNotificationPolicy.ApprovalEventType))
            .GroupBy(item => item.TaskJournalItemId)
            .Select(group => new { Id = group.Key, When = group.Min(item => item.CreatedAt) })
            .ToDictionaryAsync(item => item.Id, item => item.When, ct);

        var rows = tasks.Select(task =>
        {
            var done = task.Status.Equals("done", StringComparison.OrdinalIgnoreCase);
            var completed = transitions.TryGetValue(task.Id, out var known) ? known : (DateTime?)null;
            var byCutoff = (completed ?? task.UpdatedAt ?? task.CreatedAt) < cutoff;
            var intervals = timing[task.Id];
            var timeComplete = intervals.All(entry => entry.StoppedAtUtc is DateTime stopped && stopped <= cutoff);
            var seconds = intervals.Where(entry => entry.StoppedAtUtc is DateTime stopped && stopped <= cutoff)
                .Sum(entry => (long?)entry.CorrectedSeconds ?? (entry.StoppedAtUtc!.Value - entry.StartedAtUtc).Ticks / TimeSpan.TicksPerSecond);
            var include = done && task.IsBound && byCutoff;
            var note = !task.IsBound ? "У дела несколько договоров. Уточните, к какому относятся работы."
                : done && !byCutoff ? "Завершение на выбранную дату не подтверждено." : null;
            return new ContractTerminationWorkTaskDto(task.Id, task.Title, task.CaseTitle, task.Status, include,
                completed.HasValue ? DateOnly.FromDateTime(CalendarTimeZoneHelper.ToUserLocal(completed.Value, zone)) : null,
                seconds, timeComplete && seconds > 0, note);
        }).ToArray();
        var dictionary = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Dictionaries, ct, requireApprovedUser: true);
        var tariffs = dictionary?.Permission?.CanView == true
            ? await _db.Services.AsNoTracking().Where(item => item.IsActive && item.DefaultPrice > 0)
                .OrderBy(item => item.Name).ThenBy(item => item.Id).Take(500)
                .Select(item => new ContractTerminationTariffDto(item.Id, item.Name, item.Unit, item.DefaultPrice)).ToArrayAsync(ct)
            : [];
        var fingerprint = HashTerminationWork(new
        {
            draft.Id,
            Date = date,
            Zone = zone.Id,
            PaidTotal = paidTotal,
            amounts.CompanyId,
            amounts.ClientId,
            amounts.LegalEntityId,
            amounts.BranchId,
            amounts.Facts.Settlements,
            Rows = rows,
            Tokens = tasks.Select(task => task.StatusTransitionToken),
            Time = time,
        });
        return new TerminationWorkSource(date, paidTotal, fingerprint, rows, tariffs, amounts);
    }

    private static (ContractTerminationWorkResultDto? Result, string? Error) BuildTerminationWorkResult(TerminationWorkSource source,
        CalculateContractTerminationWorkRequest request)
    {
        var note = Normalize(request.DecisionNote);
        if (request.Lines is null || request.Lines.Length > TerminationTaskLimit || request.Lines.Any(line => line is null))
            return (null, "Проверьте перечень работ.");
        var mode = request.Mode;
        if (mode != "none" && mode != "all" && mode != "selected")
            return (null, "Выберите, как определить объём работ.");
        if (mode == "none" && (request.Lines.Length != 0 || note is null))
            return (null, "Укажите, почему работ по договору не было.");
        if (mode != "none" && request.Lines.Length == 0)
            return (null, "Выберите выполненные задачи или внесите подтверждённые работы.");
        if (mode == "selected" && note is null)
            return (null, "Объясните, почему состав работ изменён.");

        var tasks = source.Tasks.Where(task => task.CanInclude).ToDictionary(task => task.Id);
        var rates = source.Tariffs.ToDictionary(item => item.Id);
        var used = new HashSet<int>();
        var lines = new List<ContractTerminationWorkLineDto>();
        foreach (var line in request.Lines)
        {
            if (line.Rate is <= 0m or > 1_000_000_000m || decimal.Round(line.Rate, 2) != line.Rate
                || line.Quantity is <= 0m or > 10_000m || decimal.Round(line.Quantity, 2) != line.Quantity)
                return (null, "Проверьте количество и цену работы. Допустимо не более двух знаков после запятой.");
            ContractTerminationWorkTaskDto? task = null;
            if (line.TaskId is int taskId && (!used.Add(taskId) || !tasks.TryGetValue(taskId, out task)))
                return (null, "Выберите каждую подтверждённую выполненную задачу только один раз.");
            if (task is null && (mode != "selected" || Normalize(line.Description) is null || line.UseRecordedTime))
                return (null, "Для работы вне журнала укажите название и основание ручного расчёта.");
            if (line.UseRecordedTime && (task?.HasCompleteTime != true || task.WorkSeconds > 36_000_000))
                return (null, "Почасовую стоимость можно посчитать только по завершённым интервалам до даты расторжения.");

            var unit = line.UseRecordedTime ? "час" : Normalize(line.Unit) ?? "шт";
            if (line.ServiceId is int serviceId)
            {
                if (!rates.TryGetValue(serviceId, out var tariff) || tariff.Price != line.Rate
                    || line.UseRecordedTime && tariff.Unit.Trim().ToLowerInvariant() is not ("час" or "ч" or "ч."))
                    return (null, "Тариф не совпадает с выбранной услугой. Проверьте цену и единицу измерения.");
                if (!line.UseRecordedTime) unit = tariff.Unit;
            }
            long? seconds = line.UseRecordedTime ? task!.WorkSeconds : null;
            var quantity = seconds.HasValue ? seconds.Value / 3600m : line.Quantity;
            var amount = decimal.Round(quantity * line.Rate, 2, MidpointRounding.AwayFromZero);
            if (amount <= 0m) return (null, "Стоимость каждой выбранной работы должна быть больше нуля.");
            lines.Add(new ContractTerminationWorkLineDto(task?.Id, task?.Title ?? line.Description!.Trim(),
                unit, quantity, line.Rate, amount, seconds, line.ServiceId));
        }
        if (mode == "all" && used.Count != tasks.Count)
            return (null, "Включите все подтверждённые задачи или выберите редактирование перечня.");
        var total = lines.Sum(item => item.Amount);
        var difference = total - source.PaidTotal;
        return (new ContractTerminationWorkResultDto(total, source.PaidTotal, difference,
            difference > 0m ? "debt" : difference < 0m ? "overpayment" : "balanced", mode, lines, note), null);
    }

    private IDataProtector TerminationWorkProtector() => TerminationActorProtector().CreateProtector("work-review.v1");

    private string? ReadTerminationWorkToken(string? token)
    {
        if (string.IsNullOrWhiteSpace(token) || token.Length > 1024) return null;
        try { return TerminationWorkProtector().Unprotect(token); }
        catch (CryptographicException) { return null; }
    }

    private static string HashTerminationWork<T>(T value) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));
}
