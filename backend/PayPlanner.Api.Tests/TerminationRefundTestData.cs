using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Tests;

internal static class TerminationRefundTestData
{
    internal static async Task<ContractTerminationRefund> PrepareAsync(PaymentContext db, TaskJournalItem task, bool legacyProcess = false)
    {
        var company = new LegalEntity { ShortName = "Синтетический продавец" };
        var client = new Client { Name = "Синтетический получатель" };
        var contract = new Contract { Number = "SYN-REFUND-TRACKING", Date = DateTime.UnixEpoch, Status = ContractStatus.Terminated };
        if (task.Id == 0) db.TaskJournalItems.Add(task);
        db.AddRange(company, client, contract);
        await db.SaveChangesAsync();
        var proof = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var bank = new MoneyAccount { Source = MoneyOperationSource.Bank, CompanyId = company.Id, Name = "Синтетический счёт" };
        var process = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            CompletedAtUtc = DateTime.UnixEpoch,
            CreatedAtUtc = DateTime.UnixEpoch,
            UpdatedAtUtc = DateTime.UnixEpoch,
        };
        var version = new ContractTerminationReconciliationVersion
        {
            Id = Guid.NewGuid(),
            ProcessId = process.Id,
            CompanyId = company.Id,
            ClientId = client.Id,
            ContentSha256 = new string('A', 64),
            PeriodFrom = new DateOnly(1970, 1, 1),
            PeriodTo = new DateOnly(1970, 1, 1),
            PreparedAtUtc = DateTime.UnixEpoch,
        };
        if (legacyProcess) await TerminationEvidenceTestData.InsertLegacyProcessAsync(db, process);
        else version.Process = process;
        db.AddRange(bank, version);
        await db.SaveChangesAsync();
        return new ContractTerminationRefund
        {
            ProcessId = process.Id,
            ReconciliationVersionId = version.Id,
            ClosingDocumentId = proof.Id,
            ClosingDocumentVersion = proof.Version,
            DetailsDocumentId = proof.Id,
            DetailsDocumentVersion = proof.Version,
            CompanyId = company.Id,
            MoneyAccountId = bank.Id,
            RecipientAccountKey = new string('B', 64),
            RecipientAccountTail = "0022",
            RecipientName = client.Name,
            AmountMinor = 125000,
            Purpose = "Синтетический возврат",
            RefundTaskId = task.Id,
            RequestedAtUtc = DateTime.UnixEpoch,
        };
    }
}
