namespace PayPlanner.Api.Models.Responses;

public sealed record ClientReconciliationLateReceipt(
    int Id, int InvoiceId, string InvoiceNumber, int ContractId, int? CaseId, int SellerCompanyId,
    DateOnly ReceiptDate, decimal Amount, int? BalanceTransactionId, int? RefundId, DateOnly? RefundDate);
