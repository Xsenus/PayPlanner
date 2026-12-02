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
    public string Status { get; set; } = ContractStatus.Draft;
    public bool WaitingForTerminationConfirmation { get; set; }
    public bool HasTerminationRefund { get; set; }
    public bool HasTerminationBalanceCredit { get; set; }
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
    public bool HasUnpaidInvoices { get; set; }
    public int? UnpaidInvoiceCount { get; set; }
    public decimal? UnpaidInvoiceAmount { get; set; }
    public IReadOnlyList<ContractTerminationInvoiceDto>? Invoices { get; set; }
    public bool CanEditInstallmentDecisions { get; set; }
    public string Version { get; set; } = string.Empty;
    public ContractTerminationDraftDto? Draft { get; set; }
}

public sealed record ContractTerminationInvoiceDto(int PaymentId, string? Number, DateTime Date, decimal Amount,
    decimal? PaidAmount, decimal? OutstandingAmount, string Status, bool NeedsVerification,
    IReadOnlyList<ContractTerminationInstallmentDto> Installments)
{
    public ContractTerminationInstallmentSuspensionDto? InstallmentSuspension { get; init; }
    public InvoiceAccrualReversalDto? AccrualReversal { get; init; }
}

public sealed record ContractTerminationInstallmentSuspensionDto(Guid Id, DateTime SuspendedAtUtc, bool CanResume);

public sealed record ContractTerminationScheduleStateDto(ContractTerminationInstallmentSuspensionDto? Suspension, Guid? DraftVersion = null);

public sealed record ContractTerminationInstallmentDto(int PaymentId, DateTime DueDate, DateTime? PaidDate,
    decimal Amount, decimal PaidAmount, decimal OutstandingAmount, string Status)
{
    public decimal? AccrualAdjustment { get; init; }
}

public sealed class ContractTerminationDraftDto
{
    public Guid Id { get; set; }
    public Guid Version { get; set; }
    public string Step { get; set; } = string.Empty;
    public DateTime? TerminationDate { get; set; }
    public string? Terms { get; set; }
    public string? Reason { get; set; }
    public string? FinancialTerms { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public bool NeedsReview { get; set; }
    public bool HasConfirmation { get; set; }
    public ContractTerminationConfirmationDto? Confirmation { get; set; }
    public ContractTerminationConfirmationRequestDto? ConfirmationRequest { get; set; }
    public IReadOnlyList<ContractTerminationInstallmentDecision>? InstallmentDecisions { get; set; }
    public bool InstallmentDecisionsNeedReview { get; set; }
}

public sealed record ContractTerminationConfirmationDto(int Id, int CaseId, string CaseTitle, string FileName, int Version);

public sealed record ContractTerminationCaseDto(int Id, string Title, string? CaseNumber, bool CanUpload);

public sealed record ContractTerminationCasesDto(IReadOnlyList<ContractTerminationCaseDto> Items, bool HasMore);
