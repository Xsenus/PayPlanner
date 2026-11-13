using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Payments;

internal sealed record InvoiceAllocationReversalSnapshot(
    IReadOnlyList<InvoiceAllocationPaymentState> Before,
    IReadOnlyList<InvoiceAllocationPaymentState> After)
{
    public int Version { get; init; } = 1;

    public static InvoiceAllocationPaymentState[] Capture(IEnumerable<Payment> payments)
        => payments.OrderBy(payment => payment.Id).Select(payment => new InvoiceAllocationPaymentState(
            payment.Id, payment.InvoiceId, payment.SellerCompanyId, payment.SellerBranchId, payment.Type, payment.DocumentKind,
            payment.ClientId, payment.LegalEntityId, payment.ExpenseClientId, payment.ExpenseLegalEntityId, payment.ContractId,
            payment.Amount, payment.PaidAmount, payment.Status, payment.PaymentStatusId, payment.InvoiceWorkflowStatus, payment.IsPaid,
            DateOnly.FromDateTime(payment.Date), DateOnly.FromDateTime(payment.PlannedDate), Date(payment.PaidDate),
            Date(payment.LastPaymentDate), Date(payment.PaymentDocumentDate), payment.PaymentOrderNumber)).ToArray();

    private static DateOnly? Date(DateTime? value) => value is { } date ? DateOnly.FromDateTime(date) : null;
}

internal sealed record InvoiceAllocationPaymentState(
    int PaymentId, int? InvoiceId, int? CompanyId, int? BranchId, PaymentType Type, DocumentKind DocumentKind,
    int? ClientId, int? LegalEntityId, int? ExpenseClientId, int? ExpenseLegalEntityId, int? ContractId,
    decimal Amount, decimal PaidAmount, PaymentStatus Status, int? PaymentStatusId, string WorkflowStatus, bool IsPaid,
    DateOnly Date, DateOnly PlannedDate, DateOnly? PaidDate, DateOnly? LastPaymentDate,
    DateOnly? PaymentDocumentDate, string? PaymentOrderNumber)
{
    public void RestoreSettlement(Payment payment)
    {
        payment.PaidAmount = PaidAmount;
        payment.Status = Status;
        payment.PaymentStatusId = PaymentStatusId;
        payment.InvoiceWorkflowStatus = WorkflowStatus;
        payment.IsPaid = IsPaid;
        payment.Date = Date.ToDateTime(TimeOnly.MinValue);
        payment.PlannedDate = PlannedDate.ToDateTime(TimeOnly.MinValue);
        payment.PaidDate = PaidDate?.ToDateTime(TimeOnly.MinValue);
        payment.LastPaymentDate = LastPaymentDate?.ToDateTime(TimeOnly.MinValue);
        payment.PaymentDocumentDate = PaymentDocumentDate?.ToDateTime(TimeOnly.MinValue);
        payment.PaymentOrderNumber = PaymentOrderNumber;
    }
}
