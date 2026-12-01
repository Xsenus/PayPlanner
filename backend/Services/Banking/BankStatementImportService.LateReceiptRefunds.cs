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
    internal const string RefundFollowUpTitle = "Подготовить итоговый акт сверки после возврата";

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

    internal static string? RefundCounterpartyAccountKey(int companyId, string? value)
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

    private async Task CompleteRefundDebitsAsync(BankStatementImportContext context,
        IReadOnlyCollection<(BankLateInvoiceReceipt Receipt, MoneyOperation Debit)> matches, CancellationToken ct)
    {
        if (matches.Count == 0) return;

        var taskIds = matches.Select(match => match.Receipt.RefundTaskId!.Value).Distinct().ToArray();
        var preparations = await db.TaskJournalItems.AsNoTracking()
            .Where(task => taskIds.Contains(task.Id) && task.Status != "cancelled")
            .Select(task => new { task.Id, task.AssigneeUserId, task.AuthorUserId }).ToDictionaryAsync(task => task.Id, ct);
        var ownerIds = preparations.Values.SelectMany(task => new[] { task.AssigneeUserId, task.AuthorUserId })
            .OfType<int>().Distinct().ToArray();
        var owners = await db.Users.AsNoTracking()
            .Where(user => ownerIds.Contains(user.Id) && user.IsActive && user.IsApproved && user.Role != null
                && (user.Role.Name.ToLower() == "admin" || (user.IsEmployee
                    && user.CompanyAccesses.Any(access => access.LegalEntityId == context.CompanyId)
                    && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Tasks
                        && permission.CanView && permission.CanEdit)
                    && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Payments && permission.CanView)
                    && user.Role.Permissions.Any(permission => permission.Section == RolePermissionCatalog.Accounts && permission.CanView))))
            .Select(user => new { user.Id, user.FullName }).ToDictionaryAsync(user => user.Id, ct);
        var dueDatesByOwner = new Dictionary<int, DateTime>();
        var followUps = new Dictionary<int, TaskJournalItem>();
        foreach (var (receipt, debit) in matches)
        {
            receipt.RefundBankOperationId = debit.Id;
            if (!preparations.TryGetValue(receipt.RefundTaskId!.Value, out var preparation)) continue;
            var owner = owners.GetValueOrDefault(preparation.AssigneeUserId ?? 0)
                ?? owners.GetValueOrDefault(preparation.AuthorUserId ?? 0);
            if (owner is null) continue;
            var now = debit.MatchedAt!.Value;
            if (!dueDatesByOwner.TryGetValue(owner.Id, out var dueAt))
            {
                dueAt = await WorkingDayDeadline.CalculateAsync(db, now, owner.Id, days: 1, ct);
                dueDatesByOwner.Add(owner.Id, dueAt);
            }
            var followUp = new TaskJournalItem
            {
                Title = RefundFollowUpTitle,
                ObjectName = $"Возврат по поступлению № {receipt.MoneyOperationId}",
                Description = $"""
                    Списание № {debit.Id} подтверждено по банковской выписке.
                    Найдите клиента, компанию и договор по исходному поступлению.
                    Проверьте поступление и возврат по выписке и подготовьте итоговый акт для клиента.
                    """,
                AssigneeUserId = owner.Id,
                AssigneeName = owner.FullName,
                AuthorUserId = owner.Id,
                AuthorName = owner.FullName,
                DueAt = dueAt,
                Type = "control",
                ClientBillingClassification = TaskClientBillingClassification.Internal,
                BillingDecisionAt = now,
                ChannelsJson = """["inApp"]""",
                RemindersJson = """["atDue"]""",
                CreatedAt = now,
                UpdatedAt = now,
            };
            db.TaskJournalItems.Add(followUp);
            followUps.Add(receipt.MoneyOperationId, followUp);
        }
        if (followUps.Count > 0) await db.SaveChangesAsync(ct);

        foreach (var (receipt, debit) in matches)
        {
            var followUp = followUps.GetValueOrDefault(receipt.MoneyOperationId);
            db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "moneyOperation",
                ObjectId = receipt.MoneyOperationId,
                Action = "LATE_RECEIPT_REFUND_CONFIRMED",
                Description = followUp is null
                    ? RefundDebitConfirmedMessage + " Контрольная задача не назначена: нет ответственного с доступом."
                    : RefundDebitConfirmedMessage,
                ActorUserId = context.ImportedByUserId,
                ActorUserName = context.User?.GetDisplayName(),
                CreatedAt = debit.MatchedAt!.Value,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    receipt.InvoiceId,
                    receipt.RefundTaskId,
                    DebitOperationId = debit.Id,
                    FollowUpTaskId = followUp?.Id,
                    debit.Amount,
                    debit.Date,
                    debit.BankStatementImportBatchId,
                }),
            });
        }
        foreach (var followUp in followUps.Values) db.Entry(followUp).State = EntityState.Detached;
    }
}
