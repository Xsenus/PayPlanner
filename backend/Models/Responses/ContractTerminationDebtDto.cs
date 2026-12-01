namespace PayPlanner.Api.Models.Responses;

public sealed record ContractTerminationDebtInvoiceDto(int PaymentId, string? Number, decimal PaidAmount, decimal OutstandingAmount,
    DateTime DueDate, IReadOnlyList<ContractTerminationInstallmentDto> Installments);

public sealed record ContractTerminationDebtDto(decimal WorkTotal, decimal PaidTotal, decimal Debt, decimal ReconciliationBalance,
    decimal Outstanding, decimal Shortfall, decimal Excess, IReadOnlyList<ContractTerminationDebtInvoiceDto> Invoices,
    string Message, string? Version = null, Guid? ReconciliationVersionId = null, Guid? SignatureExceptionId = null,
    DateTime? ConfirmedAtUtc = null, Guid? DraftVersion = null);
