using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Services;

public static class ClientBalanceService
{
    private const decimal AmountEpsilon = 0.009m;
    private const int DescriptionMaxLength = 500;
    internal const string CancelledInvoiceRefundComment = "Возврат оплаты при аннулировании счёта.";

    public static Task<decimal> GetBalanceAsync(PaymentContext db, int clientId, CancellationToken ct = default)
        => GetBalanceAsync(db, clientId, null, ct);

    public static Task<decimal> GetLegalEntityBalanceAsync(PaymentContext db, int legalEntityId, CancellationToken ct = default)
        => GetBalanceAsync(db, null, legalEntityId, ct);

    private static Task<decimal> GetBalanceAsync(PaymentContext db, int? clientId, int? legalEntityId, CancellationToken ct = default)
        => db.ClientBalanceTransactions
            .AsNoTracking()
            .Where(item => item.ClientId == clientId && item.LegalEntityId == legalEntityId && item.SellerCompanyId == null)
            .SumAsync(item => item.Direction == ClientBalanceDirection.Credit ? item.Amount : -item.Amount, ct);

    internal static async Task<IQueryable<ClientBalanceTransaction>> ReadableBalanceRowsAsync(
        PaymentContext db, ClaimsPrincipal? user, int? clientId, int? legalEntityId, int? paymentId, CancellationToken ct)
    {
        var access = await BankStatementImportAccess.ResolveAsync(db, user, ct);
        var companies = access?.Permission.CanView == true ? access.AllowedCompanyIds : [];
        if (paymentId is > 0 && companies.Length > 0)
        {
            var company = await db.Payments.AsNoTracking().Where(item => item.Id == paymentId
                    && item.ClientId == clientId && item.LegalEntityId == legalEntityId && item.Type == PaymentType.Income)
                .Select(item => item.SellerCompanyId).SingleOrDefaultAsync(ct);
            companies = company.HasValue && companies.Contains(company.Value) ? [company.Value] : [];
        }
        return db.ClientBalanceTransactions.AsNoTracking()
            .Where(item => item.ClientId == clientId && item.LegalEntityId == legalEntityId
                && (item.SellerCompanyId == null || companies.Contains(item.SellerCompanyId.Value)));
    }

    internal static async Task<decimal> GetAvailableForPaymentAsync(
        PaymentContext db, ClaimsPrincipal? user, int? clientId, int? legalEntityId, int paymentId, CancellationToken ct)
    {
        var visible = await ReadableBalanceRowsAsync(db, user, clientId, legalEntityId, paymentId, ct);
        var totals = await visible.GroupBy(item => item.SellerCompanyId)
            .Select(group => new { CompanyId = group.Key, Amount = group.Sum(item => item.Direction == ClientBalanceDirection.Credit ? item.Amount : -item.Amount) })
            .ToListAsync(ct);
        return totals.Count <= 1 ? totals.Sum(item => item.Amount) : totals.Sum(item => Math.Max(0m, item.Amount));
    }

    internal static Task<decimal> GetSellerBalanceAsync(PaymentContext db, int? clientId, int? legalEntityId, int companyId, CancellationToken ct)
        => db.ClientBalanceTransactions.AsNoTracking()
            .Where(item => item.ClientId == clientId && item.LegalEntityId == legalEntityId && item.SellerCompanyId == companyId)
            .SumAsync(item => item.Direction == ClientBalanceDirection.Credit ? item.Amount : -item.Amount, ct);

    public static Task<decimal> GetAppliedCreditAmountAsync(PaymentContext db, int paymentId, CancellationToken ct = default)
        => db.ClientBalanceTransactions
            .AsNoTracking()
            .Where(item =>
                item.PaymentId == paymentId
                && item.Type == ClientBalanceTransactionType.CreditApplied
                && item.Direction == ClientBalanceDirection.Debit)
            .SumAsync(item => item.Amount, ct);

    public static async Task UpsertPaymentOverpaymentAsync(
        PaymentContext db,
        Payment payment,
        decimal rawPaidAmount,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default)
    {
        if (!HasValidCounterpartyOwner(payment) || payment.Type != PaymentType.Income)
        {
            if (await BalanceSourceMutationRules.LoadAsync(db, payment.Id, BuildPaymentOverpaymentKey(payment.Id), ct) is not null)
                throw new BalanceSourceHistoryException();
            return;
        }

        var overpaymentAmount = NormalizeAmount(rawPaidAmount - payment.Amount);
        var externalKey = BuildPaymentOverpaymentKey(payment.Id);
        var existing = await BalanceSourceMutationRules.LoadAsync(db, payment.Id, externalKey, ct);
        if (existing is not null)
        {
            await BalanceSourceMutationRules.ValidateAsync(db, existing, payment, ClientBalanceTransactionType.Overpayment, Math.Max(0m, overpaymentAmount), ct);
            if (overpaymentAmount > AmountEpsilon && Math.Abs(existing.Amount - overpaymentAmount) <= AmountEpsilon) return;
        }

        if (overpaymentAmount <= AmountEpsilon)
        {
            if (existing is not null)
            {
                db.ClientBalanceTransactions.Remove(existing);
            }
            return;
        }

        var actor = httpContext?.User.GetDisplayName();
        var actorUserId = httpContext?.User.GetUserId();
        var actorTimeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actorUserId, ct);
        var description = $"Переплата по платежу #{payment.Id}";

        if (existing is null)
        {
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                ClientId = payment.ClientId,
                LegalEntityId = payment.LegalEntityId,
                InvoiceId = payment.InvoiceId,
                PaymentId = payment.Id,
                Amount = overpaymentAmount,
                Type = ClientBalanceTransactionType.Overpayment,
                Direction = ClientBalanceDirection.Credit,
                Description = description,
                ExternalKey = externalKey,
                CreatedAt = utcNow,
                CreatedByUserId = actorUserId,
                CreatedByUserName = actor,
            });
            return;
        }

        existing.ClientId = payment.ClientId;
        existing.LegalEntityId = payment.LegalEntityId;
        existing.InvoiceId = payment.InvoiceId;
        existing.PaymentId = payment.Id;
        existing.Amount = overpaymentAmount;
        existing.Type = ClientBalanceTransactionType.Overpayment;
        existing.Direction = ClientBalanceDirection.Credit;
        existing.Description = description;
    }

    public static async Task<(bool Success, string? Error, decimal AppliedAmount)> ApplyCreditAsync(
        PaymentContext db,
        int clientId,
        int paymentId,
        decimal requestedAmount,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default,
        string? description = null,
        int? sourcePaymentId = null,
        string? externalKey = null)
        => await ApplyCounterpartyCreditAsync(db, clientId, null, paymentId, requestedAmount, utcNow, httpContext, ct,
            description, sourcePaymentId, externalKey, allowCompanyCredit: true);

    public static async Task<(bool Success, string? Error, decimal AppliedAmount)> ApplyLegalEntityCreditAsync(
        PaymentContext db,
        int legalEntityId,
        int paymentId,
        decimal requestedAmount,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default,
        string? description = null,
        int? sourcePaymentId = null,
        string? externalKey = null)
        => await ApplyCounterpartyCreditAsync(db, null, legalEntityId, paymentId, requestedAmount, utcNow, httpContext, ct,
            description, sourcePaymentId, externalKey, allowCompanyCredit: true);

    public static async Task<(bool Success, string? Error, decimal AppliedAmount)> ApplyCounterpartyCreditAsync(
        PaymentContext db,
        int? clientId,
        int? legalEntityId,
        int paymentId,
        decimal requestedAmount,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default,
        string? description = null,
        int? sourcePaymentId = null,
        string? externalKey = null,
        bool allowCompanyCredit = false,
        decimal? companyCreditLimit = null)
    {
        if (!HasSingleOwner(clientId, legalEntityId))
        {
            return (false, "Counterparty owner is required.", 0m);
        }

        var amount = NormalizeAmount(requestedAmount);
        if (amount <= AmountEpsilon)
        {
            return (false, "Amount must be greater than zero.", 0m);
        }

        var payment = await db.Payments.FirstOrDefaultAsync(item => item.Id == paymentId, ct);
        if (payment is null)
        {
            return (false, "Payment not found.", 0m);
        }

        if (payment.ClientId != clientId || payment.LegalEntityId != legalEntityId)
        {
            return (false, "Payment does not belong to this counterparty.", 0m);
        }

        if (payment.Status == PaymentStatus.Cancelled || payment.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled)
            return (false, "Нельзя зачесть баланс в аннулированный платёж или счёт.", 0m);
        if (payment.InvoiceId is int invoiceId && await Invoices.PostedInvoiceAccrualReversal.ExistsAsync(db, invoiceId, ct))
            return (false, Invoices.PostedInvoiceAccrualReversal.ClosedInvoiceMessage, 0m);

        PaymentDomainService.Normalize(payment);
        var outstanding = NormalizeAmount(payment.Amount - payment.PaidAmount);
        if (outstanding <= AmountEpsilon)
        {
            return (false, "Payment is already paid.", 0m);
        }

        var balance = await GetBalanceAsync(db, clientId, legalEntityId, ct);
        int? fundingCompanyId = null;
        decimal companyBalance = 0m;
        if (allowCompanyCredit && sourcePaymentId is null && payment.Type == PaymentType.Income && payment.SellerCompanyId is int sellerId)
        {
            var visible = await ReadableBalanceRowsAsync(db, httpContext?.User, clientId, legalEntityId, paymentId, ct);
            companyBalance = await visible.Where(item => item.SellerCompanyId == sellerId)
                .SumAsync(item => item.Direction == ClientBalanceDirection.Credit ? item.Amount : -item.Amount, ct);
            if (companyCreditLimit.HasValue) companyBalance = Math.Min(companyBalance, companyCreditLimit.Value);
            if (companyBalance > AmountEpsilon) fundingCompanyId = sellerId;
        }

        var availableBalance = Math.Max(0m, balance) + Math.Max(0m, companyBalance);
        if (availableBalance <= AmountEpsilon)
            return (false, "Counterparty balance is empty.", 0m);
        decimal? selectedSourceBalance = null;
        if (sourcePaymentId.HasValue)
        {
            if (sourcePaymentId.Value == paymentId)
            {
                return (false, "Advance source payment cannot be the target payment.", 0m);
            }

            var sourceBalance = await GetUnallocatedAdvanceAvailableAmountAsync(db, sourcePaymentId.Value, clientId, legalEntityId, ct);
            if (sourceBalance <= AmountEpsilon)
            {
                return (false, "Selected advance source has no available balance.", 0m);
            }

            selectedSourceBalance = sourceBalance;
            availableBalance = Math.Min(balance, sourceBalance);
        }

        var applied = Math.Min(amount, Math.Min(availableBalance, outstanding));
        applied = NormalizeAmount(applied);
        if (applied <= AmountEpsilon)
        {
            return (false, "Nothing to apply.", 0m);
        }

        var actor = httpContext?.User.GetDisplayName();
        var actorUserId = httpContext?.User.GetUserId();
        var actorTimeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actorUserId, ct);
        var actorToday = PaymentDomainService.ResolveLocalToday(utcNow, actorTimeZone);

        ApplyPaidAmount(payment, applied, utcNow, actorToday, actorTimeZone);

        var debitDescription = NormalizeDescription(!string.IsNullOrWhiteSpace(description)
            ? description
            : sourcePaymentId.HasValue
                ? $"Зачет аванса по платежу #{sourcePaymentId.Value} в платеж #{payment.Id}"
                : $"Зачет баланса в платеж #{payment.Id}");
        var key = NormalizeExternalKey(externalKey)
            ?? (sourcePaymentId.HasValue ? BuildUnallocatedAdvanceApplicationKey(sourcePaymentId.Value, payment.Id, utcNow) : null);
        var companyPart = fundingCompanyId.HasValue ? Math.Min(applied, companyBalance) : 0m;
        if (companyPart > AmountEpsilon)
            AddDebit(companyPart, fundingCompanyId, key);
        var legacyPart = applied - companyPart;
        if (legacyPart > AmountEpsilon)
            AddDebit(legacyPart, null, companyPart > AmountEpsilon && key is not null ? key + ":legacy" : key);

        void AddDebit(decimal part, int? companyId, string? debitKey)
        {
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                ClientId = clientId,
                LegalEntityId = legalEntityId,
                SellerCompanyId = companyId,
                InvoiceId = payment.InvoiceId,
                PaymentId = payment.Id,
                Amount = part,
                Type = ClientBalanceTransactionType.CreditApplied,
                Direction = ClientBalanceDirection.Debit,
                Description = debitDescription,
                ExternalKey = debitKey,
                CreatedAt = utcNow,
                CreatedByUserId = actorUserId,
                CreatedByUserName = actor,
            });
        }

        PaymentDomainService.AppendSystemNote(
            payment,
            $"Зачтено с баланса контрагента: {applied:N2}",
            utcNow,
            actor,
            actorTimeZone);

        if (sourcePaymentId.HasValue
            && selectedSourceBalance.HasValue
            && selectedSourceBalance.Value - applied <= AmountEpsilon)
        {
            var sourcePayment = await db.Payments.FirstOrDefaultAsync(item => item.Id == sourcePaymentId.Value, ct);
            if (sourcePayment?.AdvanceReviewStatus == PaymentAdvanceReviewStatus.AcceptedAsAdvance)
            {
                PaymentAdvanceReviewService.MarkAllocated(
                    sourcePayment,
                    $"Аванс полностью распределен по платежу #{payment.Id}",
                    utcNow,
                    httpContext);
            }
        }

        db.SetAuditReason(sourcePaymentId.HasValue
            ? $"Контроль аванса: аванс #{sourcePaymentId.Value} зачтен в платеж #{payment.Id} на сумму {applied:N2}."
            : $"Зачет баланса контрагента в платеж #{payment.Id} на сумму {applied:N2}.");

        await InvoicePaymentStateService.RefreshAfterPaymentChangeAsync(db, payment, utcNow, ct);

        return (true, null, applied);
    }

    internal static Task<bool> ApplyTerminationCreditAsync(PaymentContext db, Guid processId,
        ClientBalanceTransaction credit, IReadOnlyList<Payment> targets, int invoiceId, string sourceContractNumber,
        DateTime utcNow, HttpContext context, CancellationToken ct)
    {
        if (credit.Id <= 0 || credit.Direction != ClientBalanceDirection.Credit
            || credit.Type != ClientBalanceTransactionType.TerminationCredit || credit.SellerCompanyId is not int companyId
            || credit.ExternalKey != ContractTerminationBalanceCredit.LedgerKey(processId))
            return Task.FromResult(false);

        return ApplySellerCreditToInvoiceAsync(db, credit.ClientId, credit.LegalEntityId, companyId, invoiceId, targets,
            credit.Amount, $"Зачёт переплаты по расторгнутому договору № {sourceContractNumber}",
            ContractTerminationBalanceCredit.ApplicationKeyPrefix(processId), utcNow, context, ct);
    }

    internal static async Task<bool> ApplySellerCreditToInvoiceAsync(PaymentContext db, int? clientId, int? legalEntityId,
        int companyId, int invoiceId, IReadOnlyList<Payment> targets, decimal amount, string reason, string keyPrefix,
        DateTime utcNow, HttpContext context, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null || amount <= 0m || !HasSingleOwner(clientId, legalEntityId) || targets.Count == 0
            || targets.Any(payment => payment.InvoiceId != invoiceId || payment.Type != PaymentType.Income
                || payment.SellerCompanyId != companyId || payment.ClientId != clientId || payment.LegalEntityId != legalEntityId))
            return false;

        var actorId = context.User.GetUserId();
        var actor = context.User.GetDisplayName();
        var zone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actorId, ct);
        var today = PaymentDomainService.ResolveLocalToday(utcNow, zone);
        var description = NormalizeDescription(reason);
        var remaining = amount;
        foreach (var payment in targets)
        {
            if (remaining == 0m) break;
            if (payment.Status == PaymentStatus.Cancelled || payment.InvoiceWorkflowStatus == InvoiceWorkflowStatus.Cancelled)
                continue;
            PaymentDomainService.Normalize(payment);
            var part = Math.Min(remaining, Math.Max(0m, NormalizeAmount(payment.Amount - payment.PaidAmount)));
            if (part <= AmountEpsilon) continue;
            ApplyPaidAmount(payment, part, utcNow, today, zone);
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                ClientId = clientId,
                LegalEntityId = legalEntityId,
                SellerCompanyId = companyId,
                InvoiceId = invoiceId,
                PaymentId = payment.Id,
                Direction = ClientBalanceDirection.Debit,
                Type = ClientBalanceTransactionType.CreditApplied,
                Amount = part,
                ExternalKey = keyPrefix + payment.Id.ToString(System.Globalization.CultureInfo.InvariantCulture),
                Description = description,
                CreatedAt = utcNow,
                CreatedByUserId = actorId,
                CreatedByUserName = actor,
            });
            PaymentDomainService.AppendSystemNote(payment, $"{description}: {part:N2}", utcNow, actor, zone);
            remaining -= part;
        }
        if (remaining != 0m) return false;
        await InvoicePaymentStateService.RefreshInvoiceAggregateAsync(db, invoiceId, utcNow, ct);
        return true;
    }

    private static void ApplyPaidAmount(Payment payment, decimal amount, DateTime utcNow, DateTime today, TimeZoneInfo zone)
    {
        payment.PaidAmount = NormalizeAmount(payment.PaidAmount + amount);
        payment.LastPaymentDate ??= today;
        PaymentDomainService.ApplyStatusRules(payment, utcNow, zone);
    }

    public static async Task<bool> TryCreateCancelledInvoiceAdvanceAsync(
        PaymentContext db,
        Payment payment,
        decimal requestedAmount,
        string reason,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default,
        int? sellerCompanyId = null)
    {
        if (!HasValidCounterpartyOwner(payment) || payment.Type != PaymentType.Income
            || sellerCompanyId.HasValue && sellerCompanyId != payment.SellerCompanyId)
        {
            return false;
        }

        var amount = NormalizeAmount(requestedAmount);
        if (amount <= AmountEpsilon)
        {
            return false;
        }

        var externalKey = BuildCancelledInvoiceAdvanceKey(payment.Id) + (sellerCompanyId.HasValue ? ":seller" : string.Empty);
        if (await db.ClientBalanceTransactions.AnyAsync(item => item.ExternalKey == externalKey, ct)) return false;

        var actor = httpContext?.User.GetDisplayName();
        var actorUserId = httpContext?.User.GetUserId();
        var description = NormalizeDescription($"Аванс по аннулированному счёту №{payment.Account}. Причина: {reason}");

        db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
        {
            ClientId = payment.ClientId,
            LegalEntityId = payment.LegalEntityId,
            SellerCompanyId = sellerCompanyId,
            InvoiceId = payment.InvoiceId,
            PaymentId = payment.Id,
            Amount = amount,
            Type = ClientBalanceTransactionType.AdvanceFromCancelledInvoice,
            Direction = ClientBalanceDirection.Credit,
            Description = description,
            ExternalKey = externalKey,
            CreatedAt = utcNow,
            CreatedByUserId = actorUserId,
            CreatedByUserName = actor,
        });
        return true;
    }

    public static async Task UpsertUnallocatedAdvanceAsync(
        PaymentContext db,
        Payment payment,
        decimal requestedAmount,
        string? reason,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default)
    {
        if (!HasValidCounterpartyOwner(payment) || payment.Type != PaymentType.Income)
        {
            if (await BalanceSourceMutationRules.LoadAsync(db, payment.Id, BuildUnallocatedAdvanceKey(payment.Id), ct) is not null)
                throw new BalanceSourceHistoryException();
            return;
        }

        var amount = NormalizeAmount(requestedAmount);
        var externalKey = BuildUnallocatedAdvanceKey(payment.Id);
        var existing = await BalanceSourceMutationRules.LoadAsync(db, payment.Id, externalKey, ct);
        if (existing is not null)
        {
            await BalanceSourceMutationRules.ValidateAsync(db, existing, payment, ClientBalanceTransactionType.UnallocatedAdvance, Math.Max(0m, amount), ct);
            if (amount > AmountEpsilon && Math.Abs(existing.Amount - amount) <= AmountEpsilon) return;
        }
        else if (amount > AmountEpsilon
            && await PaymentBalanceHistoryRules.ValidateAdvanceCreditAsync(db, payment, amount, ct) is not null)
        {
            throw new BalanceSourceHistoryException();
        }

        if (amount <= AmountEpsilon)
        {
            if (existing is not null)
            {
                db.ClientBalanceTransactions.Remove(existing);
            }
            return;
        }

        var actor = httpContext?.User.GetDisplayName();
        var actorUserId = httpContext?.User.GetUserId();
        var description = string.IsNullOrWhiteSpace(reason)
            ? $"Нераспределенный аванс по платежу #{payment.Id}"
            : $"Нераспределенный аванс по платежу #{payment.Id}. {reason.Trim()}";

        if (existing is null)
        {
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                ClientId = payment.ClientId,
                LegalEntityId = payment.LegalEntityId,
                InvoiceId = payment.InvoiceId,
                PaymentId = payment.Id,
                Amount = amount,
                Type = ClientBalanceTransactionType.UnallocatedAdvance,
                Direction = ClientBalanceDirection.Credit,
                Description = description,
                ExternalKey = externalKey,
                CreatedAt = utcNow,
                CreatedByUserId = actorUserId,
                CreatedByUserName = actor,
            });
            return;
        }

        existing.ClientId = payment.ClientId;
        existing.LegalEntityId = payment.LegalEntityId;
        existing.InvoiceId = payment.InvoiceId;
        existing.PaymentId = payment.Id;
        existing.Amount = amount;
        existing.Type = ClientBalanceTransactionType.UnallocatedAdvance;
        existing.Direction = ClientBalanceDirection.Credit;
        existing.Description = description;
    }

    public static async Task RemoveUnallocatedAdvanceAsync(PaymentContext db, int paymentId, CancellationToken ct = default)
    {
        var externalKey = BuildUnallocatedAdvanceKey(paymentId);
        var existing = await BalanceSourceMutationRules.LoadAsync(db, paymentId, externalKey, ct);
        if (existing is not null)
        {
            await BalanceSourceMutationRules.ValidateAsync(db, existing, null, ClientBalanceTransactionType.UnallocatedAdvance, 0m, ct);
            db.ClientBalanceTransactions.Remove(existing);
        }
    }

    public static async Task<(bool Success, string? Error, decimal RefundedAmount)> RefundUnallocatedAdvanceAsync(
        PaymentContext db,
        Payment payment,
        string? description,
        DateTime utcNow,
        HttpContext? httpContext,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(payment);

        if (!HasValidCounterpartyOwner(payment) || payment.AdvanceReviewStatus != PaymentAdvanceReviewStatus.AcceptedAsAdvance)
        {
            return (false, "Вернуть можно только платеж, принятый как нераспределенный аванс.", 0m);
        }

        var externalKey = BuildUnallocatedAdvanceRefundKey(payment.Id);
        if (await BalanceSourceMutationRules.LoadAsync(db, payment.Id, externalKey, ct) is not null)
            return (false, "Возврат уже есть в истории. Повторное изменение требует сверки истории.", 0m);
        var sourceCredit = await BalanceSourceMutationRules.LoadAsync(db, payment.Id, BuildUnallocatedAdvanceKey(payment.Id), ct);
        if (sourceCredit is null) return (false, "Основание аванса не подтверждено; требуется сверка истории.", 0m);
        await BalanceSourceMutationRules.ValidateAsync(db, sourceCredit, payment, ClientBalanceTransactionType.UnallocatedAdvance, sourceCredit.Amount, ct);
        var available = await GetUnallocatedAdvanceAvailableAmountAsync(db, payment.Id, payment.ClientId, payment.LegalEntityId, ct);
        if (available <= AmountEpsilon)
        {
            return (false, "У выбранного аванса нет доступного остатка для возврата.", 0m);
        }

        var balance = await GetBalanceAsync(db, payment.ClientId, payment.LegalEntityId, ct);
        if (available > balance + AmountEpsilon)
            return (false, "Общий остаток баланса уже использован. Возврат этого аванса требует сверки распределения оплаты.", 0m);

        var actor = httpContext?.User.GetDisplayName();
        var actorUserId = httpContext?.User.GetUserId();
        var refundDescription = string.IsNullOrWhiteSpace(description)
            ? $"Возврат нераспределенного аванса по платежу #{payment.Id}"
            : description.Trim();

        db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
        {
            ClientId = payment.ClientId,
            LegalEntityId = payment.LegalEntityId,
            PaymentId = payment.Id,
            Amount = available,
            Type = ClientBalanceTransactionType.Refund,
            Direction = ClientBalanceDirection.Debit,
            Description = refundDescription,
            ExternalKey = externalKey,
            CreatedAt = utcNow,
            CreatedByUserId = actorUserId,
            CreatedByUserName = actor,
        });

        return (true, null, available);
    }

    public static string BuildPaymentOverpaymentKey(int paymentId) => $"payment-overpayment:{paymentId}";

    public static string BuildCancelledInvoiceAdvanceKey(int paymentId) => $"invoice-cancellation-advance:{paymentId}";

    public static string BuildCancelledInvoiceReallocationKey(int sourcePaymentId, int targetPaymentId)
        => $"invoice-cancellation-reallocate:{sourcePaymentId}:{targetPaymentId}";

    public static string BuildUnallocatedAdvanceKey(int paymentId) => $"payment-unallocated-advance:{paymentId}";

    public static string BuildUnallocatedAdvanceApplicationKeyPrefix(int sourcePaymentId)
        => $"payment-unallocated-advance-apply:{sourcePaymentId}:";

    public static string BuildUnallocatedAdvanceApplicationKey(int sourcePaymentId, int targetPaymentId, DateTime utcNow)
        => $"{BuildUnallocatedAdvanceApplicationKeyPrefix(sourcePaymentId)}{targetPaymentId}:{utcNow.Ticks}";

    public static string BuildUnallocatedAdvanceRefundKey(int sourcePaymentId)
        => $"payment-unallocated-advance-refund:{sourcePaymentId}";

    public static async Task<decimal> GetUnallocatedAdvanceAvailableAmountAsync(
        PaymentContext db,
        int sourcePaymentId,
        int? clientId,
        int? legalEntityId,
        CancellationToken ct = default)
    {
        if (!HasSingleOwner(clientId, legalEntityId))
        {
            return 0m;
        }

        var credited = await db.ClientBalanceTransactions
            .AsNoTracking()
            .Where(item =>
                item.ClientId == clientId
                && item.LegalEntityId == legalEntityId
                && item.PaymentId == sourcePaymentId
                && item.Type == ClientBalanceTransactionType.UnallocatedAdvance
                && item.Direction == ClientBalanceDirection.Credit)
            .SumAsync(item => item.Amount, ct);

        var externalKeyPrefix = BuildUnallocatedAdvanceApplicationKeyPrefix(sourcePaymentId);
        var applied = await db.ClientBalanceTransactions
            .AsNoTracking()
            .Where(item =>
                item.ClientId == clientId
                && item.LegalEntityId == legalEntityId
                && item.Type == ClientBalanceTransactionType.CreditApplied
                && item.Direction == ClientBalanceDirection.Debit
                && item.ExternalKey != null
                && item.ExternalKey.StartsWith(externalKeyPrefix))
            .SumAsync(item => item.Amount, ct);

        var refundKey = BuildUnallocatedAdvanceRefundKey(sourcePaymentId);
        var refunded = await db.ClientBalanceTransactions
            .AsNoTracking()
            .Where(item =>
                item.ClientId == clientId
                && item.LegalEntityId == legalEntityId
                && item.Type == ClientBalanceTransactionType.Refund
                && item.Direction == ClientBalanceDirection.Debit
                && item.ExternalKey == refundKey)
            .SumAsync(item => item.Amount, ct);

        return NormalizeAmount(Math.Max(credited - applied - refunded, 0m));
    }

    private static decimal NormalizeAmount(decimal value)
        => Math.Round(value, 2, MidpointRounding.AwayFromZero);

    private static bool HasValidCounterpartyOwner(Payment payment)
        => HasSingleOwner(payment.ClientId, payment.LegalEntityId);

    private static bool HasSingleOwner(int? clientId, int? legalEntityId)
        => (clientId.HasValue && clientId.Value > 0 && !legalEntityId.HasValue)
            || (legalEntityId.HasValue && legalEntityId.Value > 0 && !clientId.HasValue);

    internal static string NormalizeDescription(string? description, int maxLength = DescriptionMaxLength)
    {
        var normalized = string.IsNullOrWhiteSpace(description) ? string.Empty : description.Trim();
        if (normalized.Length <= maxLength) return normalized;
        var length = maxLength;
        if (length > 0 && char.IsHighSurrogate(normalized[length - 1]) && char.IsLowSurrogate(normalized[length])) --length;
        return normalized[..length];
    }

    private static string? NormalizeExternalKey(string? externalKey)
    {
        var normalized = string.IsNullOrWhiteSpace(externalKey) ? null : externalKey.Trim();
        return normalized;
    }
}
