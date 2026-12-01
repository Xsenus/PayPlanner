using System.Globalization;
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
using PayPlanner.Api.Services.Tax;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string TerminationServiceActReview = "Проверьте существующие документы по договору. Для расхождения нужен корректировочный документ.";
    private sealed record TerminationServiceActPlan(ContractTerminationServiceActDto View, Payment? Invoice = null, string? Fingerprint = null);

    [HttpPost("{id:int}/termination-service-act")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationServiceActDto>> CreateTerminationServiceAct(int id,
        [FromBody] CreateContractTerminationServiceActRequest request, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (User.GetUserId() is not > 0) return Unauthorized();
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanCreate, ct) is { } forbidden)
            return forbidden;
        var expected = ReadTerminationWorkToken(request.Version);
        if (expected is null) return Conflict(new { message = TerminationWorkChanged });

        try
        {
            return await FinancialSourceLease.RunAsync<ContractTerminationServiceActDto>(_db, async lease =>
            {
                await lease.AcquireContractTerminationAsync(id, ct);
                var contract = await LoadEditableContractDetailAsync(id, ct);
                if (contract is null) return NotFound();
                var draft = await ActiveTerminationDrafts(id).AsNoTracking().SingleOrDefaultAsync(ct);
                if (IsTerminationClosed(contract) || draft is null || !MatchesTerminationDraft(draft, request.DraftId, request.DraftVersion))
                    return Conflict(new { message = TerminationDraftChanged });
                var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
                if (saved?.Result.ConfirmedAtUtc is null) return Conflict(new { message = "Сначала подтвердите расчёт выполненных работ." });

                var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
                if (read.Result is { } blocked) return blocked;
                await lease.AcquireTerminationServiceActsAsync(read.Value!.Financial.Facts!.Acts.Select(act => act.Id), ct);
                await lease.AcquireTerminationWorkTasksAsync(read.Value!.Tasks.Select(task => task.Id), ct);
                var numbering = new ActAnnualNumberingService(_db);
                await numbering.LockAsync(ct);
                if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } noEdit)
                    return noEdit;
                if (await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanCreate, ct) is { } noCreate)
                    return noCreate;
                read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
                if (read.Result is { } changed) return changed;
                var source = read.Value!;
                if (source.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
                var plan = await ReadTerminationServiceActAsync(contract, draft, source, saved.Result, ct);
                if (plan.View.State is "draft" or "covered")
                {
                    await lease.CommitAsync(ct);
                    return Ok(plan.View);
                }
                if (plan.Fingerprint is null) return Conflict(new { message = plan.View.Message });
                if (plan.Fingerprint != expected) return Conflict(new { message = "Документы изменились. Снова откройте расчёт работ." });

                var financial = source.Financial;
                var date = source.Date.ToDateTime(TimeOnly.MinValue);
                var lines = saved.Result.Lines.Select(BuildTerminationServiceActLine).ToList();
                var total = VatCalculator.DocumentTotal(lines.Select(line => new VatLine(line.Quantity, line.Price, line.VatRate)));
                if (total != saved.Result.WorkTotal) return Conflict(new { message = "Сумма позиций акта не совпадает с подтверждённым расчётом." });
                var invoiceNumber = ResolveTerminationServiceInvoiceNumber(plan.Invoice);
                var counterpartyInn = financial.LegalEntityId is int organizationId
                    ? await _db.LegalEntities.AsNoTracking().Where(item => item.Id == organizationId).Select(item => item.Inn).SingleOrDefaultAsync(ct)
                    : null;
                var actRequest = new UpsertActRequest
                {
                    ClientId = financial.ClientId,
                    LegalEntityId = financial.LegalEntityId,
                    SellerCompanyId = financial.CompanyId,
                    SellerBranchId = financial.BranchId,
                    ContractId = id,
                    InvoiceId = plan.Invoice?.Id,
                    InvoiceNumber = invoiceNumber,
                    CounterpartyInn = counterpartyInn,
                    Date = date,
                    Amount = total,
                    Title = $"Акт оказанных услуг при расторжении договора №{contract.Number}",
                    ResponsibleId = User.GetUserId(),
                    LineItems = lines.Select(line => new ActLineItemRequest
                    {
                        SourceKey = line.SourceKey,
                        Name = line.Name,
                        Quantity = line.Quantity,
                        Unit = line.Unit,
                        Price = line.Price,
                    }).ToList(),
                };
                var missing = (await _formRequirements.GetMissingFieldsAsync("acts", actRequest, ct))
                    .Where(field => !string.Equals(field, nameof(UpsertActRequest.Number), StringComparison.OrdinalIgnoreCase)).ToArray();
                if (missing.Length > 0)
                    return BadRequest(new { message = "Для создания акта заполните обязательные реквизиты.", missingFields = missing });

                var act = new Act
                {
                    Number = await numbering.NextAsync(date, ct),
                    Title = actRequest.Title,
                    Date = date,
                    Amount = total,
                    ClientId = financial.ClientId,
                    LegalEntityId = financial.LegalEntityId,
                    SellerCompanyId = financial.CompanyId,
                    SellerBranchId = financial.BranchId,
                    InvoiceId = plan.Invoice?.Id,
                    InvoiceNumber = invoiceNumber,
                    CounterpartyInn = counterpartyInn,
                    ResponsibleId = actRequest.ResponsibleId,
                    LineItems = lines,
                    ContractActs = { new() { ContractId = id } },
                };
                await _documentSeller.InitializeForCreationAsync(act, await LoadMainCompanyAsync(ct), ct);
                _db.Acts.Add(act);
                await _db.SaveChangesAsync(ct);
                _db.ObjectAuditEvents.Add(new ObjectAuditEvent
                {
                    ObjectType = "contract",
                    ObjectId = id,
                    Action = "TERMINATION_SERVICE_ACT_PREPARED",
                    Description = "Создан черновик акта оказанных услуг по подтверждённому расчёту расторжения.",
                    ActorUserId = User.GetUserId(),
                    ActorUserName = User.GetDisplayName(),
                    CreatedAt = DateTime.UtcNow,
                    MetadataJson = JsonSerializer.Serialize(new { draft.Id, draft.Version, ActId = act.Id, act.InvoiceId, act.Amount, saved.SourceFingerprint }),
                });
                await _db.SaveChangesAsync(ct);
                await lease.CommitAsync(ct);
                return Ok(ExistingTerminationServiceAct(act));
            }, ct);
        }
        catch (ActAnnualNumberExhaustedException failure)
        {
            return UnprocessableEntity(new { message = failure.Message });
        }
    }

    private async Task<TerminationServiceActPlan> ReadTerminationServiceActAsync(Contract contract, ContractTerminationProcess draft,
        TerminationWorkSource source, ContractTerminationWorkResultDto work, CancellationToken ct)
    {
        if (HasActiveWorkDispute(draft)) return new(new("review", ActiveWorkDispute));
        var financial = source.Financial;
        var facts = financial.Facts!;
        var accounts = facts.InvoiceAccruals.Where(item => item.Value != 0m).ToArray();
        var candidates = facts.Acts.Where(act => act.CancelledAt.HasValue
                ? DateOnly.FromDateTime(act.CancelledAt.Value) > source.Date
                : act.Status != ActStatus.Terminated && ActWorkflowStatus.Normalize(act.WorkflowStatus) != ActWorkflowStatus.Cancelled)
            .ToArray();
        var candidateIds = candidates.Select(act => act.Id).ToArray();
        var accrualIds = accounts.Select(item => item.Key).ToArray();
        if ((candidateIds.Length > 0 && await _db.ContractActs.AsNoTracking().AnyAsync(link =>
                candidateIds.Contains(link.ActId) && link.ContractId != contract.Id, ct))
            || (accrualIds.Length > 0 && await _db.ContractInvoices.AsNoTracking().AnyAsync(link =>
                accrualIds.Contains(link.InvoiceId) && link.ContractId != contract.Id, ct)))
            return new(new("review", "Счёт или акт связан с несколькими договорами. Проверьте, к какому договору относятся работы."));
        var invoices = GetContractInvoicePayments(contract).Where(item => item.Type == PaymentType.Income).ToArray();
        var invoiceNumbers = invoices.Select(ResolveTerminationServiceInvoiceNumber).OfType<string>()
            .Select(number => number.Trim().ToUpperInvariant()).Distinct().ToArray();
        var knownActs = facts.Acts.Select(act => act.Id).ToArray();
        var directActs = contract.ContractActs.Select(link => link.ActId).Distinct().ToArray();
        var paymentIds = invoices.SelectMany(invoice => (invoice.Invoice?.Payments ?? []).Select(item => item.Id).Append(invoice.Id))
            .Distinct().ToArray();
        if (await _db.Acts.AsNoTracking().AnyAsync(act => !knownActs.Contains(act.Id)
                && act.Status != ActStatus.Terminated && act.WorkflowStatus != ActWorkflowStatus.Cancelled
                && (directActs.Contains(act.Id) || act.InvoiceId.HasValue && paymentIds.Contains(act.InvoiceId.Value)
                    || !act.InvoiceId.HasValue && act.InvoiceNumber != null && invoiceNumbers.Contains(act.InvoiceNumber.Trim().ToUpper())
                        && (act.ClientId == financial.ClientId || !act.ClientId.HasValue)
                        && (act.LegalEntityId == financial.LegalEntityId || !act.LegalEntityId.HasValue)), ct))
            return new(new("review", "Проверьте акт с другой датой или без точной связи со счётом. Мастер может повторно учесть эти работы."));

        if (candidates.Length > 0 && (facts.HasOtherAccruals || (accounts.Length > 0
            && (candidates.Any(act => !act.InvoiceId.HasValue) || accounts.Sum(item => item.Value) != work.WorkTotal))))
            return new(new("review", TerminationServiceActReview));
        var issued = financial.Preview.Rows.Where(row => row.Kind is "act" or "linkedAct")
            .Select(row => row.SourceId).ToHashSet();
        if (candidates.Length == 1 && candidates[0].Amount == work.WorkTotal && candidates[0].OriginalActId == null)
        {
            var existing = ExistingTerminationServiceAct(candidates[0]);
            if (existing.State == "draft" || issued.Contains(candidates[0].Id)) return new(existing);
        }
        if (candidates.Length > 0)
        {
            var current = candidates.GroupBy(act => act.OriginalActId ?? act.Id)
                .Select(group => group.OrderBy(act => act.Date).ThenBy(act => act.Id).Last()).ToArray();
            return current.All(act => issued.Contains(act.Id)) && current.Sum(act => act.Amount) == work.WorkTotal
                ? new(new("covered", "Подтверждённые акты уже покрывают стоимость работ."))
                : new(new("review", TerminationServiceActReview));
        }
        if (work.WorkTotal == 0m) return new(new("not-required", "Подтверждённых работ нет. Акт оказанных услуг не требуется."));
        if (await HasOpenTerminationActObjectionsAsync(draft.Id, ct))
            return new(new("review", "Сначала урегулируйте разногласия по акту сверки."));
        if (facts.HasOtherAccruals || accounts.Length > 1 || accounts.Length == 1 && accounts[0].Value != work.WorkTotal)
            return new(new("review", "Начисления по договору требуют сверки со стоимостью работ. Сначала проверьте счета и корректировки."));
        var invoice = accounts.Length == 1 ? invoices.SingleOrDefault(item => item.Id == accounts[0].Key) : null;
        if (accounts.Length != 0 && invoice is null)
            return new(new("review", "CRM не смогла подтвердить счёт для акта. Проверьте связь счёта с договором."));
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Acts, permission => permission.CanCreate, ct) is not null)
            return new(new("review", "Для подготовки черновика нужно право создания актов."));

        var number = ResolveTerminationServiceInvoiceNumber(invoice);
        var fingerprint = HashTerminationWork(new { Action = "service-act", draft.Id, draft.Version, source.Fingerprint, work, InvoiceId = invoice?.Id, Number = number });
        return new(new("available", "Можно подготовить черновик акта на подтверждённую стоимость работ.",
            InvoiceNumber: number, Version: TerminationWorkProtector().Protect(fingerprint)), invoice, fingerprint);
    }

    private async Task<ActionResult?> RequireTerminationServiceActAsync(Contract contract, ContractTerminationProcess draft,
        FinancialSourceLease lease, CancellationToken ct)
    {
        if (HasActiveWorkDispute(draft)) return Conflict(new { message = ActiveWorkDispute });
        if (draft.WorkReviewJson is null) return null;
        var saved = ReadTerminationPackageJson<SavedTerminationWork>(draft.WorkReviewJson);
        if (saved?.Result.ConfirmedAtUtc is null)
            return Conflict(new { message = "Снова подтвердите расчёт выполненных работ." });
        if (await CheckWorkDisputeResolutionAsync(contract.Id, saved, lease, ct) is { } resolutionError)
            return resolutionError;
        var read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
        if (read.Result is { } blocked) return blocked;
        await lease.AcquireTerminationServiceActsAsync(read.Value!.Financial.Facts!.Acts.Select(act => act.Id), ct);
        await lease.AcquireTerminationWorkTasksAsync(read.Value!.Tasks.Select(task => task.Id), ct);
        read = await ReadTerminationWorkSourceAsync(contract, draft, ct);
        if (read.Result is { } changed) return changed;
        var source = read.Value!;
        if (source.Fingerprint != saved.SourceFingerprint) return Conflict(new { message = TerminationWorkChanged });
        var plan = await ReadTerminationServiceActAsync(contract, draft, source, saved.Result, ct);
        return plan.View.State is "covered" or "not-required"
            ? null
            : Conflict(new { message = "До закрытия договора оформите акт оказанных услуг по подтверждённому расчёту.", detail = plan.View.Message });
    }

    private static ContractTerminationServiceActDto ExistingTerminationServiceAct(Act act)
    {
        var issued = act.Status is ActStatus.Signed or ActStatus.Transferred || act.SignedAt.HasValue || act.SentForSigningAt.HasValue
            || ActWorkflowStatus.Normalize(act.WorkflowStatus) is ActWorkflowStatus.Approved or ActWorkflowStatus.Signed or ActWorkflowStatus.OnSigning;
        return new(issued ? "covered" : "draft",
            issued ? "Акт на эту сумму уже оформлен." : "Черновик акта готов. Откройте его, проверьте реквизиты и оформите в разделе «Акты».",
            act.Id, act.Number, act.InvoiceNumber);
    }

    private static string? ResolveTerminationServiceInvoiceNumber(Payment? invoice)
        => Normalize(invoice?.Invoice?.Number ?? invoice?.Account ?? invoice?.LegacyAccountNumber);

    private static ActLineItem BuildTerminationServiceActLine(ContractTerminationWorkLineDto line, int index)
    {
        var quantity = decimal.Round(line.Quantity, 4, MidpointRounding.AwayFromZero);
        var item = new ActLineItem
        {
            SortOrder = index + 1,
            SourceKey = $"termination-work:{index + 1}",
            Name = line.Description,
            Quantity = quantity,
            Unit = line.Unit,
            Price = line.Rate,
        };
        // Printing with an unspecified tax rate uses the exact quantity-price
        // product. Keep the confirmed kopecks and describe the original basis.
        if (quantity * line.Rate != line.Amount)
        {
            var culture = CultureInfo.GetCultureInfo("ru-RU");
            var rate = line.Rate.ToString("0.00", culture);
            var basis = line.WorkSeconds is long seconds
                ? $"{seconds / 3600} ч {seconds % 3600 / 60} мин {seconds % 60} с, {rate} ₽/ч"
                : $"{line.Quantity.ToString("0.##", culture)} {line.Unit} по {rate} ₽";
            item.Name = $"{line.Description} ({basis})";
            item.Quantity = 1m;
            item.Unit = "усл.";
            item.Price = line.Amount;
        }
        return item;
    }
}
