using System;
using System.Collections.Generic;

namespace PayPlanner.Api.Models.Responses;

public class ContractDto
{
    public int Id { get; set; }
    public int? SellerCompanyId { get; set; }
    public int? SellerBranchId { get; set; }
    /// <summary>Реквизиты продавца зафиксированы при выдаче документа и больше не меняются.</summary>
    public bool SellerFrozen { get; set; }
    public string? SellerSnapshotPolicy { get; set; }
    public PayPlanner.Api.Services.Companies.SellerSnapshotMetadata? SellerSnapshotInfo { get; set; }
    public string Number { get; set; } = string.Empty;
    public string? Title { get; set; }
    public DateTime Date { get; set; }
    public DateTime? StartDate { get; set; }
    public string? Description { get; set; }
    public string BillingMode { get; set; } = ContractBillingMode.Fixed;

    public string? CounterpartyRole { get; set; }
    public string Status { get; set; } = ContractStatus.Draft;
    public DateTime? SentForSigningAt { get; set; }
    public DateTime? ConcludedAt { get; set; }
    public bool IsOpenEnded { get; set; }
    public decimal? Amount { get; set; }
    public DateTime? ValidUntil { get; set; }
    public DateTime? TerminationDate { get; set; }
    public string? TerminationReason { get; set; }
    public string? TerminationTerms { get; set; }
    public string? TerminationFinancialTerms { get; set; }
    public DateTime? CancelledAt { get; set; }
    public string? CancelledReason { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
    public int? AuditCreatedByUserId { get; set; }
    public string? AuditCreatedByUserName { get; set; }
    public DateTime? AuditUpdatedAt { get; set; }
    public int? AuditUpdatedByUserId { get; set; }
    public string? AuditUpdatedByUserName { get; set; }
    public bool AuditIsDeleted { get; set; }
    public DateTime? AuditDeletedAt { get; set; }
    public int? AuditDeletedByUserId { get; set; }
    public string? AuditDeletedByUserName { get; set; }
    public decimal InvoiceAmountTotal { get; set; }
    public decimal ActiveIncomeInvoiceAmountTotal { get; set; }
    public decimal ActAmountTotal { get; set; }
    public decimal PaymentAmountTotal { get; set; }
    public IReadOnlyCollection<ContractClientDto> Clients { get; set; } = Array.Empty<ContractClientDto>();
    public IReadOnlyCollection<ContractLegalEntityDto> LegalEntities { get; set; } = Array.Empty<ContractLegalEntityDto>();
    public IReadOnlyCollection<int> ActIds { get; set; } = Array.Empty<int>();
    public IReadOnlyCollection<int> InvoiceIds { get; set; } = Array.Empty<int>();
    public IReadOnlyCollection<int> PaymentIds { get; set; } = Array.Empty<int>();
}

public class ContractClientDto
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string? Company { get; set; }
    public string? Comment { get; set; }
}

public class ContractLegalEntityDto
{
    public int Id { get; set; }
    public string ShortName { get; set; } = string.Empty;
    public string? FullName { get; set; }
    public string? Inn { get; set; }
    public string? Kpp { get; set; }
    public string? Comment { get; set; }
}

public sealed class ContractTerminationCheckDto
{
    public int ContractId { get; set; }
    public string? ContractStatus { get; set; }
    public bool HasUnpaidInvoices { get; set; }
    public int UnpaidInvoiceCount { get; set; }
    public decimal UnpaidInvoiceAmount { get; set; }
    public IReadOnlyList<ContractTerminationInvoiceDto> Invoices { get; set; } = [];
    public int InvoiceCount { get; set; }
    public bool HasStandalonePayments { get; set; }
    public bool HasStandaloneOutstanding { get; set; }
    public bool HasRestrictedStandalonePayments { get; set; }
    public bool RequiresSettlementReconciliation { get; set; }
    public IReadOnlyList<ContractTerminationPaymentDto> StandalonePayments { get; set; } = [];
    public string? SettlementVersion { get; set; }
    public string? FinancialReviewVersion { get; set; }
}

public sealed record ContractTerminationPaymentDto(
    int Id, string? Reference, string Direction, DateOnly DueDate, decimal Paid, decimal Outstanding,
    bool RequiresInvoiceLinkReview = false)
{
    public ContractTerminationPaymentInvoiceDto? ReferencedInvoice { get; init; }
    public DateOnly? LastPaidDate { get; init; }
}

public sealed record ContractTerminationPaymentInvoiceDto(int Id, string Direction);

public sealed record ContractTerminationInvoiceDto(
    int Id, string? Number, string Direction, decimal Amount, decimal Paid, decimal Outstanding, bool OwnershipConfirmed,
    decimal CancellableInstallmentAmount, IReadOnlyList<ContractTerminationInstallmentDto> Installments,
    string? InstallmentCancellationVersion = null, decimal ClosableInstallmentOutstanding = 0m,
    decimal ClosableDirectOutstanding = 0m, decimal CancelledOutstanding = 0m);

public sealed record ContractTerminationInstallmentDto(
    int Id, DateOnly DueDate, decimal Amount, decimal Paid, decimal Outstanding, decimal CancelledAmount,
    bool HasReceivedMoney);
