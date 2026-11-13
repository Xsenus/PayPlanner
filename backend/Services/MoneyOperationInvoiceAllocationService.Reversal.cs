using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Payments;

namespace PayPlanner.Api.Services;

public static partial class MoneyOperationInvoiceAllocationService
{
    // The caller must hold the operation lock, record the reversal in the same
    // transaction, and roll back the entire transaction if any step fails.
    public static async Task<IReadOnlyList<MoneyOperationInvoiceAllocation>> RestoreDistributedPaymentsAsync(
        PaymentContext db, MoneyOperation operation, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Invoice allocation reversal requires the caller's transaction.");
        if (db.ChangeTracker.Entries<Payment>().Any(entry => entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted))
            throw new MoneyInvoiceAllocationException("Сначала завершите несохранённые изменения платежей.");
        if (operation.Source != MoneyOperationSource.Bank || operation.AccountingType != MoneyOperationAccountingType.Fact
            || operation.Direction is not (MoneyOperationDirection.Income or MoneyOperationDirection.Expense)
            || operation.MatchStatus != MoneyOperationMatchStatus.Matched || operation.LinkedInvoiceId is null
            || operation.IsAdvancePayment || operation.InternalTransferId.HasValue || !HasConfirmedRubleCurrency(operation))
            throw new MoneyInvoiceAllocationException("Сторно доступно для сверенной банковской операции.");

        var rows = await db.MoneyOperationInvoiceAllocations.AsNoTracking()
            .Where(row => row.MoneyOperationId == operation.Id).OrderBy(row => row.InvoiceId).ThenBy(row => row.PaymentId).ToListAsync(ct);
        var groups = rows.GroupBy(row => row.InvoiceId).ToArray();
        var companyId = await db.MoneyAccounts.AsNoTracking().Where(account => account.Id == operation.MoneyAccountId)
            .Select(account => account.CompanyId).SingleOrDefaultAsync(ct);
        if (groups.Length is < 2 or > MaximumInvoicesPerDistribution || companyId is not > 0
            || !groups.Any(group => group.Key == operation.LinkedInvoiceId)
            || rows.Any(row => row.CompanyId != companyId || row.Currency != "RUB" || row.AmountInKopecks <= 0)
            || rows.Sum(row => (decimal)row.AmountInKopecks) != operation.Amount * 100m)
            throw new MoneyInvoiceAllocationException("Распределение неполное или относится к другой компании. Проверьте историю сверки.");

        var changes = new List<(Payment Payment, InvoiceAllocationPaymentState Before)>();
        var targetType = operation.Direction == MoneyOperationDirection.Income ? PaymentType.Income : PaymentType.Expense;
        foreach (var group in groups)
        {
            var snapshot = ReadReversalSnapshot(group);
            var payments = await LockAndReadInvoicePaymentsAsync(db, group.Key, loadedPayments: null, ct);
            if (payments.Any(payment => payment.SellerCompanyId != companyId || payment.Type != targetType)
                || !snapshot.After.SequenceEqual(InvoiceAllocationReversalSnapshot.Capture(payments)))
                throw new MoneyInvoiceAllocationException("Платежи счёта изменились после распределения. Сторно требует сверки истории.");

            var byId = payments.ToDictionary(payment => payment.Id);
            var paymentIds = byId.Keys.Order();
            if (!paymentIds.SequenceEqual(snapshot.Before.Select(state => state.PaymentId))
                || group.Any(row => !byId.ContainsKey(row.PaymentId)))
                throw new MoneyInvoiceAllocationException("Состав платежей в истории распределения не совпадает со счётом.");

            var states = snapshot.Before.Zip(snapshot.After).ToDictionary(pair => pair.First.PaymentId);
            if (group.Any(row => states[row.PaymentId].Second.PaidAmount - states[row.PaymentId].First.PaidAmount
                != row.AmountInKopecks / 100m))
                throw new MoneyInvoiceAllocationException("Суммы в истории распределения не совпадают с изменениями платежей.");

            changes.AddRange(states.Values.Where(pair => pair.First != pair.Second)
                .Select(pair => (byId[pair.First.PaymentId], pair.First)));
        }

        using var credit = new PaymentCreditInvariantScope(db);
        credit.IncludePayments(changes.Select(change => change.Payment));
        foreach (var (payment, before) in changes) before.RestoreSettlement(payment);
        await db.SaveChangesAsync(ct);
        if (!await credit.KeepsAppliedCreditAsync(ct))
            throw new MoneyInvoiceAllocationException(PaymentCreditInvariantScope.RejectionMessage);
        return rows;
    }

    private static InvoiceAllocationReversalSnapshot ReadReversalSnapshot(IEnumerable<MoneyOperationInvoiceAllocation> rows)
    {
        var snapshots = rows.Where(row => row.ReversalSnapshotJson is not null).Take(2).ToArray();
        if (snapshots.Length == 1)
        {
            try
            {
                var snapshot = JsonSerializer.Deserialize<InvoiceAllocationReversalSnapshot>(snapshots[0].ReversalSnapshotJson!);
                if (snapshot is { Version: 1, Before.Count: > 0, After.Count: > 0 }
                    && snapshot.Before.Count == snapshot.After.Count)
                    return snapshot;
            }
            catch (JsonException)
            {
                // A corrupted or unsupported snapshot cannot establish the former state.
            }
        }
        throw new MoneyInvoiceAllocationException("Для этого счёта нет подтверждённого состояния платежей до распределения.");
    }
}
