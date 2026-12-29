using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Controllers;

public partial class ContactsController
{
    private const string MergeHistoryConflict = "Объединение нарушит связь с историей операций. Требуется отдельная проверка.";

    private Task<bool> WouldBreakMergeHistoryAsync(object duplicate, CancellationToken ct)
    {
        // A committed receipt is replayed against the original party and payment. Reconciliation
        // archives and signatures also check the party when retrieving the exact signed version.
        // Check both active and restorable records without loading their contents.
        if (duplicate is Client client)
            return _db.Clients.IgnoreQueryFilters().AnyAsync(x => x.Id == client.Id && (
                _db.BalanceApplicationReceipts.Any(r => r.ClientId == x.Id && r.State == BalanceApplicationState.Committed)
                || _db.ClientReconciliationVersions.Any(v => v.ClientId == x.Id)
                || _db.ContractTerminationReconciliationVersions.Any(v => v.ClientId == x.Id)
                || _db.ContractTerminationFinalActSignatures.Any(s => s.ClientId == x.Id)), ct);

        if (duplicate is not LegalEntity company) return Task.FromResult(false);

        return _db.LegalEntities.IgnoreQueryFilters().AnyAsync(x => x.Id == company.Id && (
            _db.BalanceApplicationReceipts.Any(r => r.LegalEntityId == x.Id && r.State == BalanceApplicationState.Committed)
            || _db.ClientReconciliationVersions.Any(v => v.CompanyId == x.Id)
            || _db.ContractTerminationReconciliationVersions.Any(v => v.LegalEntityId == x.Id || v.CompanyId == x.Id)
            || _db.ContractTerminationFinalActSignatures.Any(s => s.LegalEntityId == x.Id || s.CompanyId == x.Id)
            // A counterparty can move. Moving the issuing company would change the ledger owner.
            || _db.ClientBalanceTransactions.Any(t => t.SellerCompanyId == x.Id)
            || _db.ContractTerminationBalanceCredits.Any(c => c.CompanyId == x.Id)
            || _db.ContractTerminationRefunds.Any(r => r.CompanyId == x.Id)
            || _db.TaxRegisterEntries.Any(t => t.LegalEntityId == x.Id)
            || _db.TaxRegisterYearCloses.Any(t => t.LegalEntityId == x.Id)
            // Frozen seller details and image versions remain readable after soft deletion.
            || _db.Contracts.Any(d => d.SellerCompanyId == x.Id && string.IsNullOrWhiteSpace(d.SellerSnapshotJson))
            || _db.Acts.Any(d => d.SellerCompanyId == x.Id && string.IsNullOrWhiteSpace(d.SellerSnapshotJson))
            || _db.Payments.Any(d => d.SellerCompanyId == x.Id && d.DocumentKind == DocumentKind.Invoice
                && string.IsNullOrWhiteSpace(d.SellerSnapshotJson))), ct);
    }
}
