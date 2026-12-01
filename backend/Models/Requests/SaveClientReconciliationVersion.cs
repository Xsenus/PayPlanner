namespace PayPlanner.Api.Models.Requests;

public sealed record SaveClientReconciliationVersion(
    int CompanyId, int ContractId, int ReceiptId, int RefundId,
    DateOnly PeriodFrom, DateOnly PeriodTo, decimal OpeningBalance, bool Reviewed,
    IReadOnlyList<ReviewedReconciliationRow> Rows);

public sealed record ReviewedReconciliationRow(
    DateOnly Date, string SourceKind, int SourceId, string DocumentNumber, string Description, decimal Debit, decimal Credit);
