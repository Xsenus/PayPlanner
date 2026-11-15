using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Services.Documents;

internal static class CashOrderBasisDocuments
{
    internal const string IncomeAction = "Оплата от клиента";
    internal const string CashReceiptAction = "Прием наличных";

    internal sealed record Snapshot(int PaymentId, int? InvoiceId, int? CompanyId, int? BranchId,
        int? ClientId, int? LegalEntityId, string? LegacyAccount, Basis Documents)
    {
        internal bool Matches(Payment payment) => PaymentId == payment.Id && InvoiceId == payment.InvoiceId
            && CompanyId == payment.SellerCompanyId && BranchId == payment.SellerBranchId
            && ClientId == payment.ClientId && LegalEntityId == payment.LegalEntityId;
    }

    internal sealed record Basis(Reference? Invoice = null, Reference? Act = null, Reference? Contract = null)
    {
        public Basis VisibleThrough(Basis current) => new(
            SameSource(Invoice, current.Invoice),
            SameSource(Act, current.Act),
            SameSource(Contract, current.Contract));

        private static Reference? SameSource(Reference? saved, Reference? current)
            => saved?.Id == current?.Id ? saved : null;
    }

    internal sealed record Reference(int Id, string Number, DateTime Date)
    {
        public string? Format(string kind) => string.IsNullOrWhiteSpace(Number) || Date == default
            ? null
            : $"{kind} №{Number.Trim()} от {Date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture)}";
    }

    internal static string? Capture(Payment payment, Basis basis)
        => basis is { Invoice: null, Act: null, Contract: null } ? null
            : JsonSerializer.Serialize(new Snapshot(payment.Id, payment.InvoiceId, payment.SellerCompanyId,
                payment.SellerBranchId, payment.ClientId, payment.LegalEntityId, payment.Account?.Trim(), basis));

    internal static async Task<string?> CaptureAsync(PaymentContext db, ClaimsPrincipal user, Payment payment, CancellationToken ct)
    {
        if (payment.Type != PaymentType.Income)
            return null;

        var access = await BankStatementImportAccess.ResolveAsync(db, user, ct);
        if (access is null || !access.Visibility.IsAdmin && payment.SellerCompanyId is int companyId
            && !access.AllowedCompanyIds.Contains(companyId))
            return null;

        return Capture(payment, await ResolveAsync(db, user, access, payment, ct));
    }

    internal static Snapshot? Read(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<Snapshot>(json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static string? FormatSaved(string? basis, Snapshot snapshot, Basis current)
    {
        var visible = snapshot.Documents.VisibleThrough(current);
        var invoice = visible.Invoice?.Format("Счёт");
        var references = new[] { invoice, visible.Act?.Format("Акт"), visible.Contract?.Format("Договор") }
            .OfType<string>().ToArray();
        if (references.Length == 0)
            return null;

        const string separator = ". ";
        var action = basis == CashReceiptAction || basis?.StartsWith(CashReceiptAction + separator, StringComparison.Ordinal) == true
            ? CashReceiptAction : IncomeAction;
        var prefix = action + separator;
        var legacyInvoicePrefix = prefix + $"счет №{snapshot.LegacyAccount}";
        if (invoice is not null && !string.IsNullOrWhiteSpace(snapshot.LegacyAccount))
        {
            if (basis == legacyInvoicePrefix)
                basis = action;
            else if (basis?.StartsWith(legacyInvoicePrefix + separator, StringComparison.Ordinal) == true)
                basis = prefix + basis[(legacyInvoicePrefix.Length + separator.Length)..];
        }

        var referenceText = string.Join(separator, references);
        if (basis == action)
            return prefix + referenceText;
        if (basis?.StartsWith(prefix, StringComparison.Ordinal) == true)
            return prefix + referenceText + separator + basis[prefix.Length..];
        return string.IsNullOrWhiteSpace(basis) ? referenceText : referenceText + separator + basis;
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
        var basis = new Basis(Invoice: invoice);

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
                basis = basis with { Act = reference };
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
                && contract.SellerBranchId == payment.SellerBranchId
                && (payment.ClientId == null && payment.LegalEntityId == null
                    || !contract.ClientContracts.Any() && !contract.LegalEntityContracts.Any()
                    || payment.ClientId != null && contract.ClientContracts.Any(link => link.ClientId == payment.ClientId)
                    || payment.LegalEntityId != null && contract.LegalEntityContracts.Any(link => link.LegalEntityId == payment.LegalEntityId)));
        if (!contractAccess.Visibility.IsAdmin)
            contracts = BankStatementImportAccess.ScopeKnownDocumentCompanies(db, contracts, access.AllowedCompanyIds);

        var contractReference = await contracts.Select(contract => new Reference(contract.Id, contract.Number, contract.Date))
            .FirstOrDefaultAsync(ct);
        return basis with { Contract = contractReference };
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
