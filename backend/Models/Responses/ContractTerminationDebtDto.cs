namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationDebtInvoiceDto(int PaymentId, string? Number, decimal PaidAmount, decimal OutstandingAmount,
    DateTime DueDate, IReadOnlyList<ContractTerminationInstallmentDto> Installments);

public sealed record ContractTerminationDebtDto(decimal WorkTotal, decimal PaidTotal, decimal Debt, decimal ReconciliationBalance,
    decimal Outstanding, decimal Shortfall, decimal Excess, IReadOnlyList<ContractTerminationDebtInvoiceDto> Invoices,
    string Message, string? Version = null, Guid? ReconciliationVersionId = null, Guid? SignatureExceptionId = null,
    DateTime? ConfirmedAtUtc = null, Guid? DraftVersion = null)
{
    public ContractTerminationRemainderOfferDto? RemainderOffer { get; init; }
    public ContractTerminationRemainderInvoiceDto? RemainderInvoice { get; init; }
    public ContractTerminationScheduleOfferDto? ScheduleOffer { get; init; }
    public ContractTerminationScheduleReceiptDto? ScheduleReplacement { get; init; }
}

public sealed record ContractTerminationRemainderOfferDto(int BasisActId, string BasisActNumber, decimal Amount,
    DateOnly IssueDate, string Version);

public sealed record ContractTerminationRemainderInvoiceDto(int PaymentId, string Number, int BasisActId,
    decimal Amount, DateOnly DueDate);

public sealed record ContractTerminationScheduleOfferDto(int InvoicePaymentId, string Number, decimal Amount, decimal OldOutstanding,
    int UnpaidCount, DateOnly EarliestDueDate, string Version);

public sealed record ContractTerminationScheduleReceiptDto(int PaymentId, int InvoicePaymentId, decimal Amount,
    DateOnly DueDate, IReadOnlyList<int> RetiredPaymentIds, Guid? DraftVersion = null);
