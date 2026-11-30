using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using static PayPlanner.Api.Services.Banking.BankStatementImportRules;

namespace PayPlanner.Api.Services.Banking;

public sealed partial class BankStatementImportService
{
    private const string RefundCategory = "Возврат клиенту";
    private const string RefundDebitReviewMessage = "Списание с кодом возврата требует ручной сверки.";
    private const string RefundDebitConfirmedMessage = "Списание подтверждено по выписке и связано с задачей на возврат.";

    private static int? ReadRefundReceiptId(string? purpose)
    {
        var first = purpose?.IndexOf(BankLateInvoiceReceipt.RefundReferencePrefix, StringComparison.OrdinalIgnoreCase) ?? -1;
        if (first < 0 || purpose!.IndexOf(BankLateInvoiceReceipt.RefundReferencePrefix,
                first + BankLateInvoiceReceipt.RefundReferencePrefix.Length, StringComparison.OrdinalIgnoreCase) >= 0)
            return null;
        var match = Regex.Match(purpose,
            @"(?<![\w-])PP-REFUND-([1-9][0-9]{0,9})(?![\w-])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
        return match.Success && int.TryParse(match.Groups[1].Value, out var id) ? id : null;
    }

    private static bool HasRefundReference(BankStatementImportItem item)
        => item.Direction == MoneyOperationDirection.Expense
            && item.Purpose?.Contains(BankLateInvoiceReceipt.RefundReferencePrefix, StringComparison.OrdinalIgnoreCase) == true;

    private static string? RefundCounterpartyAccountKey(int companyId, string? value)
    {
        var account = NormalizeBankAccount(value);
        return account.Length is >= 15 and <= 34 && account.All(char.IsAsciiLetterOrDigit)
            ? Hash($"refund-counterparty|{companyId}|{account}")
            : null;
    }

    private sealed record RefundCandidate(BankLateInvoiceReceipt Receipt, string? CounterpartyName, decimal Amount,
        DateTime ReceiptDate, DateTime TaskCreatedAt, string? CounterpartyAccountKey);

    private async Task<Dictionary<int, RefundCandidate>> LoadRefundCandidatesAsync(
        BankStatementImportContext context, int[] ids, CancellationToken ct)
    {
        if (ids.Length == 0 || !string.Equals(context.Account.Currency, "RUB", StringComparison.OrdinalIgnoreCase)) return [];
        var scope = context.Access?.Visibility;
        var seesAll = scope is null || scope.SeesAll;
        var visibleUsers = scope?.VisibleUserIds.ToArray() ?? [];
        // The original request supplies authority for this bank reconciliation.
        // File imports still respect visibility of the original bank movement.
        var candidates = await db.BankLateInvoiceReceipts.Where(receipt => ids.Contains(receipt.MoneyOperationId)
                && receipt.InvoiceId.HasValue && receipt.RefundTaskId.HasValue && receipt.RefundBankOperationId == null
                && receipt.RefundTask != null && receipt.RefundTask.Status != "cancelled"
                && receipt.MoneyOperation.Source == MoneyOperationSource.Bank
                && receipt.MoneyOperation.Direction == MoneyOperationDirection.Income
                && receipt.MoneyOperation.AccountingType == MoneyOperationAccountingType.Fact
                && receipt.MoneyOperation.MoneyAccountId == context.Account.Id
                && receipt.MoneyOperation.BankStatementImportBatch!.CompanyId == context.CompanyId
                && receipt.MoneyOperation.LinkedInvoiceId == null
                && receipt.MoneyOperation.MatchStatus == MoneyOperationMatchStatus.ClarificationRequired
                && receipt.MoneyOperation.SourceMovementKey != null && receipt.MoneyOperation.Currency == context.Account.Currency
                && (seesAll || receipt.MoneyOperation.ResponsibleUserId.HasValue
                    && visibleUsers.Contains(receipt.MoneyOperation.ResponsibleUserId.Value)))
            .Select(receipt => new RefundCandidate(receipt, receipt.MoneyOperation.CounterpartyName, receipt.MoneyOperation.Amount,
                receipt.MoneyOperation.Date, receipt.RefundTask!.CreatedAt, receipt.CounterpartyAccountKey))
            .ToDictionaryAsync(item => item.Receipt.MoneyOperationId, ct);
        if (candidates.Count == 0) return candidates;

        var withoutAccount = candidates.Values.Where(candidate => candidate.CounterpartyAccountKey is null)
            .Select(candidate => candidate.Receipt.MoneyOperationId).ToArray();
        if (withoutAccount.Length > 0)
        {
            // Native rows imported before the fingerprint was introduced still retain bank-verified details.
            var rawAccounts = await db.BankStatementImportRows.AsNoTracking().Where(row =>
                    row.MoneyOperationId.HasValue && withoutAccount.Contains(row.MoneyOperationId.Value)
                    && row.BankStatementOperationId.HasValue && row.IsBooked == true
                    && row.Batch!.MoneyAccountId == context.Account.Id && row.Batch!.CompanyId == context.CompanyId)
                .Select(row => new { Id = row.MoneyOperationId!.Value, row.BankStatementOperation!.CounterpartyAccount }).ToListAsync(ct);
            foreach (var group in rawAccounts.GroupBy(row => row.Id))
            {
                var keys = group.Select(row => RefundCounterpartyAccountKey(context.CompanyId, row.CounterpartyAccount))
                    .OfType<string>().Distinct().ToArray();
                if (keys.Length > 1) candidates.Remove(group.Key);
                else if (keys.Length == 1) candidates[group.Key] = candidates[group.Key] with { CounterpartyAccountKey = keys[0] };
            }
        }
        if (candidates.Count == 0) return candidates;

        // Compare bank-source rows even if a previous debit was edited or rolled back in the journal.
        var earliestDate = candidates.Values.Min(candidate => candidate.TaskCreatedAt.Date);
        var earlierDebits = await db.BankStatementImportRows.AsNoTracking()
            .Where(row => row.Batch!.MoneyAccountId == context.Account.Id && row.Batch!.CompanyId == context.CompanyId
                && row.Direction == MoneyOperationDirection.Expense && row.Date >= earliestDate && row.IsBooked != false
                && (row.Status == BankStatementImportRowStatus.Created || row.Status == BankStatementImportRowStatus.RolledBack
                    || row.Status == BankStatementImportRowStatus.RollbackSkipped)
                && row.Purpose != null && row.Purpose.ToUpper().Contains(BankLateInvoiceReceipt.RefundReferencePrefix))
            .Select(row => new { row.Purpose, row.Amount, row.CounterpartyName })
            .ToListAsync(ct);
        foreach (var debit in earlierDebits)
            if (ReadRefundReceiptId(debit.Purpose) is int id && candidates.TryGetValue(id, out var candidate)
                && debit.Amount == candidate.Amount && SameRefundCounterparty(candidate.CounterpartyName, debit.CounterpartyName))
                candidates.Remove(id);
        return candidates;
    }

    private static bool IsRefundDebit(BankStatementImportContext context, RefundCandidate candidate, BankStatementImportItem item)
    {
        if (item.Amount != candidate.Amount || item.Date.Date < candidate.ReceiptDate.Date || item.Date.Date < candidate.TaskCreatedAt.Date
            || !SameRefundCounterparty(candidate.CounterpartyName, item.CounterpartyName))
            return false;
        var expectedAccount = candidate.CounterpartyAccountKey;
        return expectedAccount is null || expectedAccount == RefundCounterpartyAccountKey(context.CompanyId, item.CounterpartyAccount);
    }

    private static bool SameRefundCounterparty(string? expected, string? actual)
    {
        if (string.IsNullOrWhiteSpace(expected) || string.IsNullOrWhiteSpace(actual)) return false;
        var name = NormalizeNameForMatch(expected);
        return name.Length >= 4 && name == NormalizeNameForMatch(actual);
    }

    private void CompleteRefundDebit(BankStatementImportContext context, BankLateInvoiceReceipt receipt, MoneyOperation debit)
    {
        receipt.RefundBankOperationId = debit.Id;
        db.ObjectAuditEvents.Add(new ObjectAuditEvent
        {
            ObjectType = "moneyOperation",
            ObjectId = receipt.MoneyOperationId,
            Action = "LATE_RECEIPT_REFUND_CONFIRMED",
            Description = RefundDebitConfirmedMessage,
            ActorUserId = context.ImportedByUserId,
            ActorUserName = context.User?.GetDisplayName(),
            CreatedAt = debit.MatchedAt!.Value,
            MetadataJson = JsonSerializer.Serialize(new
            {
                receipt.InvoiceId,
                receipt.RefundTaskId,
                DebitOperationId = debit.Id,
                debit.Amount,
                debit.Date,
                debit.BankStatementImportBatchId,
            }),
        });
    }
}
