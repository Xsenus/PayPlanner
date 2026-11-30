using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Invoices;

internal static class InvoiceInstallmentSuspensions
{
    internal const string ResumeBeforeClosing = "Возобновите приостановленные графики рассрочки перед закрытием договора.";

    internal static IQueryable<InvoiceInstallmentSuspension> Active(PaymentContext db)
        => db.InvoiceInstallmentSuspensions.Where(item => item.ResumedAtUtc == null);

    internal static IQueryable<Payment> PaymentsOnHold(PaymentContext db)
    {
        var active = Active(db);
        return db.Payments.Where(payment => payment.InvoiceId.HasValue
            && active.Any(item => item.InvoiceId == payment.InvoiceId.Value));
    }

    internal static Task<bool> HasActiveForContractAsync(PaymentContext db, int contractId, CancellationToken ct)
        => Active(db).AnyAsync(item => item.ContractId == contractId, ct);
}
