using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Models.Requests;

public class UpsertInvoiceRequest
{
    // Older creation-credit receipts hash the serialized request without this field.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? ClientRequestId { get; set; }

    public InvoiceCreationCreditRequest? CreationCredit { get; set; }

    /// <summary>Used only when creating a new invoice; existing seller selection has its own guarded endpoint.</summary>
    [Range(1, int.MaxValue)]
    public int? SellerCompanyId { get; set; }
    [Range(1, int.MaxValue)]
    public int? SellerBranchId { get; set; }

    [Required]
    [MaxLength(120)]
    public string Number { get; set; } = string.Empty;

    [Required]
    public DateTime Date { get; set; }

    public DateTime? DueDate { get; set; }

    [Range(0, double.MaxValue)]
    public decimal Amount { get; set; }

    [Required]
    public PaymentType Type { get; set; } = PaymentType.Income;

    [Required]
    public PaymentStatus Status { get; set; } = PaymentStatus.Pending;

    [MaxLength(32)]
    public string? WorkflowStatus { get; set; }

    public DateTime? PaidDate { get; set; }

    public int? ClientId { get; set; }

    public int? LegalEntityId { get; set; }

    public int? ExpenseClientId { get; set; }

    public int? ExpenseLegalEntityId { get; set; }

    public int? ContractId { get; set; }

    public int? ClientCaseId { get; set; }

    public List<int>? ClientCaseIds { get; set; }

    public List<int>? BillingTaskIds { get; set; }

    [MaxLength(300)]
    public string? ClientCaseReference { get; set; }

    [MaxLength(500)]
    public string? Description { get; set; }

    public bool IsNotForAccounting { get; set; }

    [MaxLength(300)]
    public string? ActReference { get; set; }

    public int? ActId { get; set; }

    public List<int>? ActIds { get; set; }

    [MaxLength(200)]
    public string? CounterpartyName { get; set; }

    public int? PaymentSourceId { get; set; }

    public int? ServiceId { get; set; }

    public int? IncomeTypeId { get; set; }

    public int? DealTypeId { get; set; }

    public int? PaymentStatusEntityId { get; set; }

    /// <summary>
    /// Режим импорта: при конфликте номера счёта автоматически подбирается уникальный номер (суффикс),
    /// чтобы загрузка не прерывалась из-за исторических дублей.
    /// </summary>
    public bool AllowDuplicateNumberOnImport { get; set; }

    public List<int>? ResponsibleIds { get; set; }

    public List<InvoiceLineItemRequest>? LineItems { get; set; }

    public bool ReplaceInstallmentPlan { get; set; }

    // Null keeps older callers compatible. An empty snapshot means that no linked payments were present.
    public List<InvoiceInstallmentPaymentSnapshot>? ExpectedInstallmentPayments { get; set; }

    public InvoiceInstallmentPlanRequest? InstallmentPlan { get; set; }

    [MaxLength(500)]
    public string? ActionReason { get; set; }
}

public sealed record InvoiceCreationCreditRequest(Guid RequestId, int SellerCompanyId, decimal Amount);

public sealed record InvoiceInstallmentPaymentSnapshot(
    int Id, DateOnly Date, DateOnly PlannedDate, decimal Amount, decimal PaidAmount, bool IsPaid,
    PaymentStatus Status, DateOnly? PaidDate, DateOnly? LastPaymentDate);

public class InvoiceLineItemRequest
{
    public int? ServiceId { get; set; }

    [MaxLength(2000)]
    public string? Name { get; set; }

    [Range(0, double.MaxValue)]
    public decimal Quantity { get; set; }

    [MaxLength(32)]
    public string? Unit { get; set; }

    [Range(0, double.MaxValue)]
    public decimal Price { get; set; }

    /// <summary>Код ставки НДС: none, 0, 5, 7, 10, 20, 22; пусто — ставка не задана.</summary>
    [PayPlanner.Api.Services.Tax.VatRateCode]
    [MaxLength(8)]
    public string? VatRate { get; set; }
}
