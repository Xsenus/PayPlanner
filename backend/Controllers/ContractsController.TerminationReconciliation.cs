using System.Text.Json.Serialization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const int ReconciliationSourceLimit = 500;
    private const string ReviewReconciliationLinks = "Проверьте связи счетов, актов и оплат по договору. Есть документы с противоречивыми реквизитами.";

    private sealed record ReconciliationMovement(int Id, int InvoiceId, int? CompanyId, DateTime Date,
        string? Number, decimal Amount, string? Currency, MoneyOperationMatchStatus Status,
        MoneyOperationDirection Direction, bool LateReceipt, bool Refund, bool BankFact, int? BalanceTransactionId);

    [HttpGet("{id:int}/termination-reconciliation/preview")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<ContractTerminationReconciliationDto>> GetTerminationReconciliation(
        int id, [FromQuery] DateOnly date, CancellationToken ct)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (date == default) return ValidationError(nameof(date), "Укажите дату расторжения.");
        if (await CheckTerminationWriteAccessAsync(id, ct) is { } denied) return denied;
        return await FinancialSourceLease.RunAsync<ContractTerminationReconciliationDto>(_db, async lease =>
        {
            await lease.AcquireContractTerminationAsync(id, ct);
            var contract = await LoadEditableContractDetailAsync(id, ct);
            if (contract is null) return NotFound();
            if (IsTerminationClosed(contract)) return Conflict(new { message = "Договор уже закрыт." });

            var result = await CalculateTerminationReconciliationAsync(contract, date, ct);
            if (result.Result is { } error) return error;
            var source = result.Value!;
            await lease.CommitAsync(ct);
            return Ok(source.Preview with { ReviewVersion = ReconciliationPreviewProtector().Protect(HashReconciliationPreview(source)) });
        }, ct);
    }

    private sealed record ReconciliationPreviewSource(int CompanyId, int? ClientId, int? LegalEntityId, int? BranchId,
        string ContractNumber, ContractTerminationReconciliationDto Preview)
    {
        [JsonIgnore]
        public TerminationFinancialFacts? Facts { get; init; }
    }

    private sealed record TerminationFinancialFacts(decimal NetPaid, ContractTerminationReconciliationRowDto[] Settlements,
        IReadOnlyDictionary<int, decimal> InvoiceAccruals, Act[] Acts, IReadOnlySet<int> IssuedActIds, bool HasOtherAccruals,
        bool HasUnsignedServiceAct);

    private async Task<ActionResult<ReconciliationPreviewSource>> CalculateTerminationReconciliationAsync(
        Contract contract, DateOnly date, CancellationToken ct, FinancialSourceLease? actLease = null)
    {
        var id = contract.Id;
        var money = await ResolveTerminationReconciliationAccessAsync(ct);
        if (money is null) return Forbid();

        var (party, partyError) = await ResolveTerminationReconciliationPartyAsync(contract, ct);
        if (partyError is not null) return partyError;
        var from = DateOnly.FromDateTime(contract.StartDate ?? contract.Date);
        if (date < from) return BadRequest(new { message = "Дата расторжения раньше даты начала договора." });
        var companyId = contract.SellerCompanyId;
        if (companyId is null && money.OwnCompanyIds.Length == 1) companyId = money.OwnCompanyIds[0];
        if (companyId is null)
            return Conflict(new { message = "Укажите собственную компанию в карточке договора для расчёта акта сверки." });
        if (!money.AllowedCompanyIds.Contains(companyId.Value)) return Forbid();
        var company = await _db.LegalEntities.AsNoTracking().Where(item => item.Id == companyId)
            .Select(item => item.FullName ?? item.ShortName).SingleOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(company)) return Conflict(new { message = ReviewReconciliationLinks });
        if (contract.SellerBranchId is int branchId && !await BankStatementImportAccess.UndeletedCompanyBranches(_db)
            .AnyAsync(branch => branch.Id == branchId && branch.LegalEntityId == companyId, ct))
            return Conflict(new { message = ReviewReconciliationLinks });

        var invoices = GetContractInvoicePayments(contract)
            .Where(item => item.Type == PaymentType.Income).ToArray();
        var invoiceIds = invoices.Where(item => item.InvoiceId.HasValue).Select(item => item.InvoiceId!.Value).ToArray();
        var payments = contract.Payments.Concat(contract.ContractPayments.Select(link => link.Payment))
            .Concat(invoices).Concat(invoices.SelectMany(invoice => invoice.Invoice?.Payments ?? []))
            .DistinctBy(item => item.Id)
            .Where(item => item.Type == PaymentType.Income || item.InvoiceId.HasValue && invoiceIds.Contains(item.InvoiceId.Value)).ToArray();
        var paymentIds = payments.Select(item => item.Id).ToArray();
        if (payments.Length > ReconciliationSourceLimit || invoices.Length > ReconciliationSourceLimit)
            return Conflict(new { message = "В договоре слишком много связанных документов для одного расчёта акта сверки." });
        if (invoiceIds.Distinct().Count() != invoiceIds.Length
            || invoices.Any(invoice => invoice.InvoiceId.HasValue && invoice.Invoice?.Payments.All(item => item.Id != invoice.Id) != false)
            || payments.Any(item => item.Type != PaymentType.Income || item.ContractId.HasValue && item.ContractId != id
                || item.ClientId.HasValue && item.ClientId != party!.ClientId
                || item.LegalEntityId.HasValue && item.LegalEntityId != party!.LegalEntityId
                || item.SellerCompanyId.HasValue && item.SellerCompanyId != companyId
                || item.SellerBranchId.HasValue && item.SellerBranchId != contract.SellerBranchId
                || item.DocumentKind == DocumentKind.Invoice && invoices.All(invoice => invoice.Id != item.Id)
                || item.InvoiceId.HasValue && !invoiceIds.Contains(item.InvoiceId.Value)))
            return Conflict(new { message = ReviewReconciliationLinks });

        var directActIds = contract.ContractActs.Select(link => link.ActId).ToArray();
        var through = date.ToDateTime(TimeOnly.MaxValue);
        var actQuery = _db.Acts.AsNoTracking().Where(item => item.Date <= through
                && (directActIds.Contains(item.Id) || item.InvoiceId.HasValue && paymentIds.Contains(item.InvoiceId.Value)
                    || item.OriginalAct != null && (directActIds.Contains(item.OriginalAct.Id)
                        || item.OriginalAct.InvoiceId.HasValue && paymentIds.Contains(item.OriginalAct.InvoiceId.Value))))
            .OrderBy(item => item.Id).Take(ReconciliationSourceLimit + 1);
        if (actLease is not null && _db.Database.IsNpgsql())
        {
            // Status changes on an original act lock its row independently of the contract.
            var ids = await actQuery.Select(item => item.Id).ToArrayAsync(ct);
            if (ids.Length > ReconciliationSourceLimit)
                return Conflict(new { message = "В договоре слишком много актов для одного расчёта." });
            await actLease.AcquireActRowsAsync(ids, ct);
        }
        var acts = await actQuery.ToArrayAsync(ct);
        if (acts.Length > ReconciliationSourceLimit)
            return Conflict(new { message = "В договоре слишком много актов для одного расчёта." });
        if (acts.Any(item => item.ClientId.HasValue && item.ClientId != party!.ClientId
                || item.LegalEntityId.HasValue && item.LegalEntityId != party!.LegalEntityId
                || item.SellerCompanyId.HasValue && item.SellerCompanyId != companyId
                || item.SellerBranchId.HasValue && item.SellerBranchId != contract.SellerBranchId
                || item.InvoiceId.HasValue && !paymentIds.Contains(item.InvoiceId.Value)))
            return Conflict(new { message = ReviewReconciliationLinks });

        // Ordinary allocated receipts, late receipts and their confirmed refunds share one cash history.
        var facts = _db.MoneyOperations.AsNoTracking().Where(item => item.AccountingType == MoneyOperationAccountingType.Fact
            && (item.LinkedInvoiceId.HasValue && invoiceIds.Contains(item.LinkedInvoiceId.Value)
                || item.LateInvoiceReceipt != null && item.LateInvoiceReceipt.InvoiceId.HasValue
                    && invoiceIds.Contains(item.LateInvoiceReceipt.InvoiceId.Value)
                || item.ConfirmedLateReceiptRefund != null && item.ConfirmedLateReceiptRefund.InvoiceId.HasValue
                    && invoiceIds.Contains(item.ConfirmedLateReceiptRefund.InvoiceId.Value)));
        var movements = await facts.OrderBy(item => item.Id).Take(ReconciliationSourceLimit + 1)
            .Select(item => new ReconciliationMovement(item.Id,
                (item.LinkedInvoiceId ?? item.LateInvoiceReceipt!.InvoiceId ?? item.ConfirmedLateReceiptRefund!.InvoiceId)!.Value,
                item.MoneyAccount != null ? item.MoneyAccount.CompanyId : null, item.Date, item.PaymentOrderNumber,
                item.Amount, item.Currency, item.MatchStatus, item.Direction, item.LateInvoiceReceipt != null,
                item.ConfirmedLateReceiptRefund != null, item.Source == MoneyOperationSource.Bank && item.SourceMovementKey != null
                    && item.BankStatementImportBatch != null && item.BankStatementImportBatch.CompanyId == companyId
                    && item.BankStatementImportBatch.MoneyAccountId == item.MoneyAccountId,
                item.LateInvoiceReceipt!.BalanceTransactionId)).ToArrayAsync(ct);
        if (movements.Length > ReconciliationSourceLimit)
            return Conflict(new { message = "В договоре слишком много денежных операций для одного расчёта." });
        if (movements.Any(item => item.CompanyId != companyId))
            return Conflict(new { message = ReviewReconciliationLinks });
        var permittedCount = await BankStatementImportAccess.ScopeMoneyOperations(_db, facts, money).CountAsync(ct);
        if (permittedCount != movements.Length) return Forbid();

        var balanceRows = await _db.ClientBalanceTransactions.AsNoTracking()
            .Where(item => (item.InvoiceId.HasValue && invoiceIds.Contains(item.InvoiceId.Value)
                    || item.PaymentId.HasValue && paymentIds.Contains(item.PaymentId.Value)))
            .OrderBy(item => item.Id).Take(ReconciliationSourceLimit + 1).ToArrayAsync(ct);
        if (balanceRows.Length > ReconciliationSourceLimit || balanceRows.Any(item =>
            item.SellerCompanyId.HasValue && item.SellerCompanyId != companyId
            || item.ClientId.HasValue && item.ClientId != party!.ClientId
            || item.LegalEntityId.HasValue && item.LegalEntityId != party!.LegalEntityId))
            return Conflict(new { message = ReviewReconciliationLinks });

        var reversals = await ReadTerminationReversalsAsync(contract, ct);
        var remainders = await _db.TerminationRemainderInvoices.AsNoTracking()
            .Where(item => invoiceIds.Contains(item.InvoiceId) || paymentIds.Contains(item.PaymentId))
            .ToArrayAsync(ct);
        var remainderProcessIds = remainders.Select(item => item.ProcessId).ToArray();
        var scopedProcesses = await _db.ContractTerminationProcesses.AsNoTracking()
            .Where(item => item.ContractId == id && remainderProcessIds.Contains(item.Id)).Select(item => item.Id).ToArrayAsync(ct);
        var invoiceByPayment = invoices.ToDictionary(item => item.Id);
        var actById = acts.ToDictionary(item => item.Id);
        foreach (var remainder in remainders)
        {
            if (!scopedProcesses.Contains(remainder.ProcessId)
                || !invoiceByPayment.TryGetValue(remainder.PaymentId, out var payment)
                || payment.InvoiceId != remainder.InvoiceId || payment.DocumentKind != DocumentKind.Invoice
                || payment.Amount != remainder.AmountMinor / 100m || !directActIds.Contains(remainder.BasisActId)
                || payment.Status == PaymentStatus.Cancelled
                || InvoiceWorkflowStatus.Normalize(payment.InvoiceWorkflowStatus) == InvoiceWorkflowStatus.Cancelled
                || reversals.ContainsKey(payment.Id)
                || payment.Invoice!.Payments.Any(item => item.Id != payment.Id)
                || payment.ClientId != party!.ClientId || payment.LegalEntityId != party.LegalEntityId
                || payment.SellerCompanyId != companyId || payment.SellerBranchId != contract.SellerBranchId)
                return Conflict(new { message = ReviewRemainderInvoice });

            // For a period before the underlying Act was issued there is no service accrual yet.
            if (!actById.TryGetValue(remainder.BasisActId, out var basis))
            {
                if (DateOnly.FromDateTime(InvoiceReconciliationDate(payment)) <= date)
                    return Conflict(new { message = ReviewRemainderInvoice });
                continue;
            }
            if (!IsRemainderBasisAct(basis) || basis.Amount != remainder.BasisAmountMinor / 100m
                || acts.Any(item => item.OriginalActId == basis.Id || item.InvoiceId == payment.Id))
                return Conflict(new { message = ReviewRemainderInvoice });
        }
        var remainderIds = remainders.Select(item => item.PaymentId).ToHashSet();
        var replacement = await ReadTerminationRetiredInstallmentsAsync(id, invoiceIds, invoices, payments, ct);
        if (replacement.Result is { } scheduleError) return scheduleError;
        if (acts.Any(a => a.OriginalActId is int parentId
                && (!actById.TryGetValue(parentId, out var parent) || parent.OriginalActId.HasValue
                    || parent.InvoiceId != a.InvoiceId)))
            return Conflict(new { message = ReviewReconciliationLinks });
        List<InvoiceActQueryExtensions.AcceptedActVersion> versions;
        try
        {
            versions = await _db.ReadAcceptedActVersionsAsync(actById, through, ct);
        }
        catch (System.Text.Json.JsonException)
        {
            return Conflict(new { message = ReviewReconciliationLinks });
        }
        var currentIds = new HashSet<int>();
        var (rows, issue) = BuildTerminationReconciliationRows(invoices, payments, acts, versions, currentIds,
            from, movements, balanceRows,
            reversals, remainderIds, replacement.Value!, date, out var invoiceAccruals, out var hasUnsignedServiceAct);
        if (issue is not null) return Conflict(new { message = issue });
        var financialRows = rows!;
        var opening = financialRows.Where(row => row.Date < from).Sum(row => row.Debit - row.Credit);
        var period = financialRows.Where(row => row.Date >= from).OrderBy(row => row.Date).ThenBy(row => row.Kind, StringComparer.Ordinal)
            .ThenBy(row => row.SourceId).ToArray();
        var preview = new ContractTerminationReconciliationDto(company, party!.Name, from, date, opening,
            period.Where(row => row.Kind is "invoice" or "act" or "accrual").Sum(row => row.Debit),
            period.Where(row => row.Kind == "adjustment").Sum(row => row.Debit),
            period.Sum(row => row.Credit),
            period.Where(row => row.Kind is "refund" or "creditTransfer").Sum(row => row.Debit),
            opening + period.Sum(row => row.Debit - row.Credit), period);
        var settlements = financialRows.Where(row => row.Credit != 0m || row.Kind is "refund" or "creditTransfer")
            .OrderBy(row => row.Date).ThenBy(row => row.Kind, StringComparer.Ordinal).ThenBy(row => row.SourceId).ToArray();
        var netPaid = settlements.Sum(row => row.Kind is "refund" or "creditTransfer" ? -row.Debit : row.Credit);
        return new ReconciliationPreviewSource(companyId.Value, party.ClientId, party.LegalEntityId, contract.SellerBranchId, contract.Number, preview)
        {
            Facts = new(netPaid, settlements, invoiceAccruals, acts, currentIds,
                financialRows.Any(row => row.Kind == "accrual" && row.Debit != 0m), hasUnsignedServiceAct),
        };
    }

    private async Task<BankStatementImportAccessContext?> ResolveTerminationReconciliationAccessAsync(CancellationToken ct)
    {
        var accounts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        var acts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (!HasCompleteSection(accounts) || !HasCompleteSection(acts)) return null;
        var money = await BankStatementImportAccess.ResolveAsync(_db, User, ct);
        return money is { Section.Permission.CanView: true, Visibility.SeesAll: true } ? money : null;
    }

    private static bool HasCompleteSection(SectionAccessContext? access)
        => access is { Permission.CanView: true, Visibility.SeesAll: true };

    private sealed record ReconciliationParty(int? ClientId, int? LegalEntityId, string Name);

    private async Task<(ReconciliationParty? Party, ActionResult? Error)> ResolveTerminationReconciliationPartyAsync(
        Contract contract, CancellationToken ct)
    {
        if (contract.ClientContracts.Count + contract.LegalEntityContracts.Count != 1)
            return (null, Conflict(new { message = "Для расчёта акта сверки у договора должен быть один контрагент." }));
        if (contract.ClientContracts.SingleOrDefault() is { } client)
        {
            var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Clients, ct, requireApprovedUser: true);
            if (access?.Permission?.CanView != true) return (null, Forbid());
            var name = await _db.Clients.AsNoTracking().ApplyClientVisibility(access.Visibility)
                .Where(item => item.Id == client.ClientId).Select(item => item.Name).SingleOrDefaultAsync(ct);
            return string.IsNullOrWhiteSpace(name) ? (null, Forbid()) : (new(client.ClientId, null, name), null);
        }

        var entity = contract.LegalEntityContracts.Single();
        var entities = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.LegalEntities, ct, requireApprovedUser: true);
        if (entities?.Permission?.CanView != true) return (null, Forbid());
        var title = await _db.LegalEntities.AsNoTracking().ApplyLegalEntityVisibility(entities.Visibility)
            .Where(item => item.Id == entity.LegalEntityId).Select(item => item.FullName ?? item.ShortName).SingleOrDefaultAsync(ct);
        return string.IsNullOrWhiteSpace(title) ? (null, Forbid()) : (new(null, entity.LegalEntityId, title), null);
    }
}
