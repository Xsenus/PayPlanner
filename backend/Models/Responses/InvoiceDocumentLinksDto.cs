namespace PayPlanner.Api.Models.Responses;

public sealed record ApprovedPaymentContractDto(string? FromNumber, string ToNumber, DateTime DecidedAt)
{
    public bool Outdated { get; init; }
}

public sealed record PaymentContractPrintDto(int InvoicePaymentId, string? InvoiceNumber, int PaymentId,
    string? PaymentNumber, decimal PaidAmount, string? FromNumber, string ToNumber, DateTime DecidedAt);

public sealed record InvoiceDocumentLinkDto(int Id, string Kind, string? Number, string Handling, int[] ContractIds)
{
    public bool CanReviewService { get; init; }
    public bool CanPrintService { get; init; }
    public ApprovedPaymentServiceDto? ServiceCorrection { get; init; }
    public bool CanRequestPaymentReview { get; init; }
    public bool CanPrintPaymentCorrection { get; init; }
    public ApprovedPaymentContractDto? ApprovedContractChange { get; init; }
}

public sealed record InvoiceDocumentLinksDto(
    InvoiceDocumentLinkDto Invoice,
    IReadOnlyList<InvoiceDocumentLinkDto> Acts,
    IReadOnlyList<InvoiceDocumentLinkDto> Payments,
    IReadOnlyDictionary<int, string> Contracts,
    bool Truncated);
