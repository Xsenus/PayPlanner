using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Payments;
using static PayPlanner.Api.Services.Banking.BankStatementImportRules;

namespace PayPlanner.Api.Services.Banking;

public sealed partial class BankStatementImportService
{
    internal const string TerminationRefundDebitConfirmed = "Возврат по расторжению подтверждён банковской выпиской.";

    private static bool HasTerminationRefundReference(BankStatementImportItem item)
        => item.Direction == MoneyOperationDirection.Expense
            && item.Purpose?.Contains(ContractTerminationRefund.ReferencePrefix, StringComparison.OrdinalIgnoreCase) == true;

    private static Guid? ReadTerminationRefundId(string? purpose)
    {
        var prefix = ContractTerminationRefund.ReferencePrefix;
        var first = purpose?.IndexOf(prefix, StringComparison.OrdinalIgnoreCase) ?? -1;
        if (first < 0 || purpose!.IndexOf(prefix, first + prefix.Length, StringComparison.OrdinalIgnoreCase) >= 0) return null;
        var match = Regex.Match(purpose, @"(?<![\w-])PP-TERM-REFUND-([0-9a-f]{32})(?![\w-])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
        return match.Success && Guid.TryParseExact(match.Groups[1].Value, "N", out var id) && id != Guid.Empty ? id : null;
    }

    private async Task<Dictionary<Guid, ContractTerminationRefund>> LoadTerminationRefundCandidatesAsync(
        BankStatementImportContext context, Guid[] ids, CancellationToken ct)
    {
        if (ids.Length == 0 || context.Account.Currency != "RUB") return [];
        var allowedStaff = TerminationRefundPolicy.Accountants(db, context.CompanyId);
        var candidates = await db.ContractTerminationRefunds.AsNoTracking().Include(item => item.RefundTask)
            .Where(item => ids.Contains(item.ProcessId) && item.CompanyId == context.CompanyId
                && item.MoneyAccountId == context.Account.Id && !item.DebitOperationId.HasValue
                && item.RefundTask.Status != "cancelled" && item.RefundTask.AssigneeUserId.HasValue
                && allowedStaff.Any(user => user.Id == item.RefundTask.AssigneeUserId)
                && db.ClientCaseDocuments.Any(document => document.Id == item.DetailsDocumentId
                    && document.Version == item.DetailsDocumentVersion)
                && db.ClientCaseDocuments.Any(document => document.Id == item.ClosingDocumentId
                    && document.Version == item.ClosingDocumentVersion))
            .ToDictionaryAsync(item => item.ProcessId, ct);
        if (candidates.Count == 0) return candidates;

        // A repeated reference with the same amount already observed in the statement
        // stays a reconciliation case even if the first entry was later hidden.
        var earliest = candidates.Values.Min(item => item.RequestedAtUtc.Date);
        var prior = await db.MoneyOperations.IgnoreQueryFilters().AsNoTracking()
            .Where(item => item.MoneyAccountId == context.Account.Id && item.Source == MoneyOperationSource.Bank
                && item.Direction == MoneyOperationDirection.Expense && item.AccountingType == MoneyOperationAccountingType.Fact
                && item.Date >= earliest && item.Purpose != null && item.Purpose.ToUpper().Contains(ContractTerminationRefund.ReferencePrefix))
            .Select(item => new { item.Purpose, item.Amount }).ToArrayAsync(ct);
        foreach (var row in prior)
            if (ReadTerminationRefundId(row.Purpose) is Guid id && candidates.TryGetValue(id, out var candidate)
                && row.Amount == candidate.AmountMinor / 100m)
                candidates.Remove(id);
        return candidates;
    }

    private static bool MatchesTerminationRefund(BankStatementImportContext context, ContractTerminationRefund refund,
        BankStatementImportItem item)
        => item.Amount == refund.AmountMinor / 100m && item.Date.Date >= refund.RequestedAtUtc.Date
            && SameRefundCounterparty(refund.RecipientName, item.CounterpartyName)
            && RefundCounterpartyAccountKey(context.CompanyId, item.CounterpartyAccount) == refund.RecipientAccountKey;

    private async Task CompleteTerminationRefundsAsync(BankStatementImportContext context,
        List<(ContractTerminationRefund Refund, MoneyOperation Debit)> matches, CancellationToken ct)
    {
        if (matches.Count == 0) return;
        var processes = matches.Select(match => match.Refund.ProcessId).ToArray();
        var splitProcesses = await db.ContractTerminationBalanceCredits.AsNoTracking()
            .Where(item => processes.Contains(item.ProcessId)).Select(item => item.ProcessId).ToHashSetAsync(ct);
        var closedProcesses = await db.ContractTerminationProcesses.AsNoTracking()
            .Where(item => processes.Contains(item.Id) && item.CompletedAtUtc.HasValue)
            .Select(item => item.Id).ToHashSetAsync(ct);
        var followUps = new Dictionary<Guid, TaskJournalItem>();
        foreach (var (refund, debit) in matches)
        {
            var ownerId = refund.RefundTask.AssigneeUserId!.Value;
            var task = await db.TaskJournalItems.AsTracking()
                .SingleOrDefaultAsync(item => item.Id == refund.RefundTaskId && item.AssigneeUserId == ownerId
                    && item.Status != "cancelled", ct)
                ?? throw new BalanceApplicationConflictException();
            var now = debit.MatchedAt!.Value;
            if (task.Status != "done")
            {
                var entry = db.Entry(task);
                entry.Property(item => item.Status).CurrentValue = "done";
                entry.Property(item => item.Result).CurrentValue = $"{TerminationRefundDebitConfirmed} Операция № {debit.Id}.";
                entry.Property(item => item.UpdatedAt).CurrentValue = now;
            }
            // The closing transaction owns the combined reconciliation task.
            if (splitProcesses.Contains(refund.ProcessId)) continue;
            var closed = closedProcesses.Contains(refund.ProcessId);
            var followUp = new TaskJournalItem
            {
                Title = RefundFollowUpTitle,
                ObjectName = task.ObjectName,
                Description = $"Возврат подтверждён списанием № {debit.Id}."
                    + (closed ? " Передайте итоговый акт клиенту из карточки договора." : " Завершите расторжение договора."),
                ClientId = task.ClientId,
                LegalEntityId = task.LegalEntityId,
                ClientCaseId = task.ClientCaseId,
                AssigneeUserId = ownerId,
                AssigneeName = task.AssigneeName,
                AuthorUserId = ownerId,
                AuthorName = task.AssigneeName,
                DueAt = await WorkingDayDeadline.CalculateAsync(db, now, ownerId, days: 1, ct),
                Status = closed ? "new" : "waiting",
                Type = "control",
                ClientBillingClassification = TaskClientBillingClassification.Internal,
                BillingDecisionAt = now,
                ChannelsJson = """["inApp","max"]""",
                RemindersJson = closed ? """["atDue"]""" : "[]",
                CreatedAt = now,
                UpdatedAt = now,
            };
            db.TaskJournalItems.Add(followUp);
            followUps.Add(refund.ProcessId, followUp);
        }
        await db.SaveChangesAsync(ct);
        foreach (var (refund, debit) in matches)
        {
            var followUp = followUps.GetValueOrDefault(refund.ProcessId);
            int? followUpId = followUp?.Id;
            // Bind the booked debit and its generated task once, under the same account transaction.
            var confirmed = await db.ContractTerminationRefunds
                .Where(item => item.ProcessId == refund.ProcessId && !item.DebitOperationId.HasValue
                    && !item.FollowUpTaskId.HasValue)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(item => item.DebitOperationId, debit.Id)
                    .SetProperty(item => item.ConfirmedAtUtc, debit.MatchedAt)
                    .SetProperty(item => item.FollowUpTaskId, followUpId), ct);
            if (confirmed != 1) throw new BalanceApplicationConflictException();
            db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "moneyOperation",
                ObjectId = debit.Id,
                Action = "TERM_REFUND_CONFIRMED",
                Description = TerminationRefundDebitConfirmed,
                ActorUserId = context.ImportedByUserId,
                ActorUserName = context.User?.GetDisplayName(),
                CreatedAt = debit.MatchedAt!.Value,
                MetadataJson = JsonSerializer.Serialize(new
                {
                    refund.ProcessId,
                    refund.RefundTaskId,
                    FollowUpTaskId = followUpId,
                    debit.Amount,
                    debit.BankStatementImportBatchId,
                }),
            });
            if (followUp is not null) db.Entry(followUp).State = EntityState.Detached;
        }
        await TerminationRefundControl.CompleteAsync(db, processes, matches.Max(match => match.Debit.MatchedAt!.Value), ct);
    }
}
