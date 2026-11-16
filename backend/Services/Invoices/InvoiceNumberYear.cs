using System.Globalization;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Invoices;

internal static class InvoiceNumberYear
{
    public static bool IncludesWorkOrders(int year) => year >= 2027;

    // Journal writes and work-order reservation/publication serialize against the same year.
    // The SQLite write transaction supplies the corresponding serialization.
    public static Task LockAsync(PaymentContext db, int year, CancellationToken ct)
        => db.Database.IsNpgsql()
            ? db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(831036, {year})", ct)
            : Task.CompletedTask;

    public static IQueryable<Invoice> ReservedInvoices(PaymentContext db, int year, bool includeActiveOrphans = false)
    {
        var invoices = db.Invoices.AsNoTracking();
        if (year < 2027) return InYear(invoices.Where(invoice => invoice.Payments.Any()), year);

        // A soft-deleted invoice keeps its number if it had payment records.
        // Cleanup of an orphan without payment history must not reserve its number.
        return InYear(invoices.IgnoreQueryFilters().Where(invoice =>
            invoice.Payments.Any() || (includeActiveOrphans && !EF.Property<bool>(invoice, "IsDeleted"))), year);
    }

    private static IQueryable<Invoice> InYear(IQueryable<Invoice> invoices, int year)
    {
        var start = new DateTime(year, 1, 1);
        if (year == DateTime.MaxValue.Year) return invoices.Where(invoice => invoice.Date >= start);
        var end = start.AddYears(1);
        return invoices.Where(invoice => invoice.Date >= start && invoice.Date < end);
    }

    public static IQueryable<string> ReservedNumbers(PaymentContext db, int year, int? excludedPaymentId = null)
    {
        var invoices = ReservedInvoices(db, year);
        if (excludedPaymentId is int paymentId)
            invoices = invoices.Where(invoice => !invoice.Payments.Any(payment => payment.Id == paymentId));

        var numbers = invoices.Select(invoice => invoice.Number);
        // Publishing turns a pending claim into an invoice. Read both in the same statement.
        return IncludesWorkOrders(year) ? numbers.Concat(PendingWorkOrderNumbers(db, year).Select(claim => claim.Number)) : numbers;
    }

    public static IQueryable<GeneratedFinancialNumberClaim> PendingWorkOrderNumbers(PaymentContext db, int year)
    {
        var prefix = year.ToString("0000", CultureInfo.InvariantCulture) + "-";
        return db.GeneratedFinancialNumberClaims.AsNoTracking().Where(claim => claim.Kind == "invoice"
            && claim.DateKey.StartsWith(prefix) && claim.Attempt.PublishedDocumentId == null
            && !db.CaseDocumentUploadRetirements.Any(retirement => retirement.CaseId == claim.Attempt.ClientCaseId
                && retirement.ActorId == claim.Attempt.ActorId && retirement.UploadKey == claim.Attempt.UploadKey));
    }
}
