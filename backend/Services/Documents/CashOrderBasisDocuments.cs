using System.Globalization;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Documents;

internal static class CashOrderBasisDocuments
{
    internal sealed record Basis(string? Invoice = null, string? Act = null, string? Contract = null);

    private sealed record Reference(int Id, string Number, DateTime Date)
    {
        public string? Format(string kind) => string.IsNullOrWhiteSpace(Number) || Date == default
            ? null
            : $"{kind} №{Number.Trim()} от {Date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture)}";
    }

    internal static async Task<Basis> ResolveAsync(
        PaymentContext db,
        ClaimsPrincipal user,
        BankStatementImportAccessContext access,
        Payment payment,
        CancellationToken ct)
    {
        if (payment.Type != PaymentType.Income)
            return new Basis();

        var invoice = await ResolveInvoiceAsync(db, user, access, payment, ct);
        var basis = new Basis(Invoice: invoice?.Format("Счёт"));

        if (invoice is not null)
        {
            var actAccess = await db.ResolveSectionAccessAsync(user, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
            if (actAccess?.Permission?.CanView == true)
            {
                var linkedActs = db.Acts.AsNoTracking()
                    .Where(act => act.InvoiceId == invoice.Id && act.OriginalActId == null
                        && act.Status != ActStatus.Terminated && act.WorkflowStatus != ActWorkflowStatus.Cancelled);
                // An installment has no allocation to individual acts of the same invoice.
                var acts = linkedActs.ApplyActVisibility(actAccess.Visibility)
                    .Where(act => !linkedActs.Any(other => other.Id != act.Id)
                        && act.SellerCompanyId == payment.SellerCompanyId
                        && act.SellerBranchId == payment.SellerBranchId
                        && act.ClientId == payment.ClientId && act.LegalEntityId == payment.LegalEntityId);
                if (!actAccess.Visibility.IsAdmin)
                    acts = BankStatementImportAccess.ScopeKnownDocumentCompanies(db, acts, access.AllowedCompanyIds);

                var reference = await acts.Select(act => new Reference(act.Id, act.Number, act.Date)).FirstOrDefaultAsync(ct);
                if (reference?.Format("Акт") is { } actText)
                    basis = basis with { Act = actText };
            }
        }

        var contractAccess = await db.ResolveSectionAccessAsync(user, RolePermissionCatalog.Contracts, ct, requireApprovedUser: true);
        if (contractAccess?.Permission?.CanView != true)
            return basis;

        var invoiceId = invoice?.Id;
        var linkedContracts = db.Contracts.AsNoTracking().Where(contract =>
            contract.Id == payment.ContractId || contract.ContractPayments.Any(link => link.PaymentId == payment.Id)
            || invoiceId.HasValue && (contract.ContractInvoices.Any(link => link.InvoiceId == invoiceId)
                || contract.Payments.Any(header => header.Id == invoiceId)));
        var contracts = linkedContracts.ApplyContractVisibility(contractAccess.Visibility)
            .Where(contract => !linkedContracts.Any(other => other.Id != contract.Id)
                && contract.Status != ContractStatus.Cancelled
                && contract.SellerCompanyId == payment.SellerCompanyId
                && contract.SellerBranchId == payment.SellerBranchId);
        if (!contractAccess.Visibility.IsAdmin)
            contracts = BankStatementImportAccess.ScopeKnownDocumentCompanies(db, contracts, access.AllowedCompanyIds);

        var contractReference = await contracts.Select(contract => new Reference(contract.Id, contract.Number, contract.Date))
            .FirstOrDefaultAsync(ct);
        return basis with { Contract = contractReference?.Format("Договор") };
    }

    private static async Task<Reference?> ResolveInvoiceAsync(
        PaymentContext db,
        ClaimsPrincipal user,
        BankStatementImportAccessContext access,
        Payment payment,
        CancellationToken ct)
    {
        if (payment.InvoiceId is not int invoiceId || payment.SellerCompanyId is not int companyId)
            return null;

        var accountAccess = await db.ResolveSectionAccessAsync(user, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (accountAccess?.Permission?.CanView != true)
            return null;

        var linkedHeaders = db.Payments.AsNoTracking()
            .Where(header => header.InvoiceId == invoiceId && header.DocumentKind == DocumentKind.Invoice);
        var headers = InvoicePaymentAccess.ScopeHeaders(db, accountAccess, companyId)
            .Where(header => header.InvoiceId == invoiceId && header.Type == payment.Type
                && header.SellerBranchId == payment.SellerBranchId
                && header.ClientId == payment.ClientId && header.LegalEntityId == payment.LegalEntityId
                && !linkedHeaders.Any(other => other.Id != header.Id));
        if (!accountAccess.Visibility.IsAdmin)
            headers = BankStatementImportAccess.ScopePaymentCompanies(db, headers, access.AllowedCompanyIds);

        return await headers
            .Select(header => new Reference(header.Id, header.Invoice!.Number, header.Invoice!.Date))
            .FirstOrDefaultAsync(ct);
    }
}
