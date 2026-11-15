using System;
using System.Collections.Generic;
using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

/// <summary>
/// Запрос на создание или обновление договора.
/// </summary>
public class UpsertContractRequest
{
    public Guid? CreateRequestId { get; set; }

    [Range(1, int.MaxValue)]
    public int? SellerCompanyId { get; set; }
    [Range(1, int.MaxValue)]
    public int? SellerBranchId { get; set; }

    [StringLength(Contract.NumberMaxLength)]
    public string Number { get; set; } = string.Empty;

    [Required]
    public DateTime Date { get; set; }

    [StringLength(200)]
    public string? Title { get; set; }

    [StringLength(2000)]
    public string? Description { get; set; }

    [Required]
    [StringLength(32)]
    public string BillingMode { get; set; } = ContractBillingMode.Fixed;

    private string? _counterpartyRole;
    public string? CounterpartyRole
    {
        get => _counterpartyRole;
        set
        {
            _counterpartyRole = value;
            CounterpartyRoleSpecified = true;
        }
    }

    [System.Text.Json.Serialization.JsonIgnore]
    public bool CounterpartyRoleSpecified { get; private set; }

    [StringLength(32)]
    public string? Status { get; set; }

    public bool IsOpenEnded { get; set; }

    [Range(typeof(decimal), "0", "79228162514264337593543950335", ParseLimitsInInvariantCulture = true)]
    public decimal? Amount { get; set; }

    public DateTime? StartDate { get; set; }

    public DateTime? ValidUntil { get; set; }

    public DateTime? TerminationDate { get; set; }

    [StringLength(1000)]
    public string? TerminationReason { get; set; }

    [StringLength(2000)]
    public string? TerminationTerms { get; set; }

    [StringLength(2000)]
    public string? TerminationFinancialTerms { get; set; }

    public DateTime? CancelledAt { get; set; }

    [StringLength(1000)]
    public string? CancelledReason { get; set; }

    public List<UpsertContractClientRequest> Clients { get; set; } = new();

    public List<UpsertContractLegalEntityRequest> LegalEntities { get; set; } = new();

    public List<int> ActIds { get; set; } = new();

    public List<int> InvoiceIds { get; set; } = new();

    public List<int> PaymentIds { get; set; } = new();
}

public class UpsertContractClientRequest
{
    public int ClientId { get; set; }

    [StringLength(1000)]
    public string? Comment { get; set; }
}

public class UpsertContractLegalEntityRequest
{
    public int LegalEntityId { get; set; }

    [StringLength(1000)]
    public string? Comment { get; set; }
}
