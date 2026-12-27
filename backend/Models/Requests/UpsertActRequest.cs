using System.ComponentModel.DataAnnotations;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Models.Requests;

public class UpsertActRequest
{
    [Range(1, int.MaxValue)]
    public int? SellerCompanyId { get; set; }
    [Range(1, int.MaxValue)]
    public int? SellerBranchId { get; set; }

    [MaxLength(100)]
    public string? Number { get; set; }

    [MaxLength(200)]
    public string? Title { get; set; }

    [Required]
    public DateTime Date { get; set; }

    [Range(0, double.MaxValue)]
    public decimal Amount { get; set; }

    [MaxLength(32)]
    public string CreationMode { get; set; } = ActCreationMode.Manual;

    [MaxLength(100)]
    public string? InvoiceNumber { get; set; }

    public int? InvoiceId { get; set; }

    [MaxLength(32)]
    public string? CounterpartyInn { get; set; }

    [Required]
    public ActStatus Status { get; set; } = ActStatus.Created;

    [MaxLength(32)]
    public string? WorkflowStatus { get; set; }

    public int? ClientId { get; set; }

    public int? LegalEntityId { get; set; }

    // The act editor does not send a contract selection. Only an explicit null clears it.
    private int? _contractId;
    internal bool ContractIdSpecified { get; private set; }
    public int? ContractId
    {
        get => _contractId;
        set
        {
            _contractId = value;
            ContractIdSpecified = true;
        }
    }

    public int? ResponsibleId { get; set; }

    public string? Comment { get; set; }

    public List<ActLineItemRequest> LineItems { get; set; } = new();
}

public class ActLineItemRequest
{
    [Required]
    [MaxLength(128)]
    public string SourceKey { get; set; } = string.Empty;

    [MaxLength(2000)]
    public string? Name { get; set; }

    [Range(typeof(decimal), "0.0000001", "79228162514264337593543950335", ParseLimitsInInvariantCulture = true)]
    public decimal Quantity { get; set; }

    [MaxLength(32)]
    public string? Unit { get; set; }

    [Range(typeof(decimal), "0", "79228162514264337593543950335", ParseLimitsInInvariantCulture = true)]
    public decimal Price { get; set; }

    /// <summary>Код ставки НДС: none, 0, 5, 7, 10, 20, 22; пусто — ставка не задана.</summary>
    [PayPlanner.Api.Services.Tax.VatRateCode]
    [MaxLength(8)]
    public string? VatRate { get; set; }
}
