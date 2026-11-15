using System;
using System.Collections.Generic;

namespace PayPlanner.Api.Models;

/// <summary>
/// Модель договора между компанией и клиентами.
/// </summary>
public class Contract : PayPlanner.Api.Services.Companies.IDocumentSeller
{
    public const int NumberMaxLength = 100;

    /// <summary>
    /// Уникальный идентификатор договора.
    /// </summary>
    public int Id { get; set; }

    /// <summary>Собственная компания-продавец (сторона договора), выбранная для документа; пусто — компания по умолчанию.</summary>
    public int? SellerCompanyId { get; set; }

    /// <summary>Филиал, офис или точка компании; пусто — реквизиты самой компании.</summary>
    public int? SellerBranchId { get; set; }

    /// <summary>Снимок реквизитов, сохранённый при первой выдаче документа договора.</summary>
    public string? SellerSnapshotJson { get; set; }

    /// <summary>Правило новых документов; null сохраняет поведение старых записей.</summary>
    public string? SellerSnapshotPolicy { get; set; }

    /// <summary>
    /// Номер договора.
    /// </summary>
    public string Number { get; set; } = string.Empty;

    /// <summary>
    /// Заголовок или короткое описание договора.
    /// </summary>
    public string? Title { get; set; }

    /// <summary>
    /// Дата договора (подписания).
    /// </summary>
    public DateTime Date { get; set; }

    /// <summary>
    /// Дата начала действия договора.
    /// </summary>
    public DateTime? StartDate { get; set; }

    /// <summary>
    /// Расширенное описание условий договора.
    /// </summary>
    public string? Description { get; set; }

    public string BillingMode { get; set; } = ContractBillingMode.Fixed;

    public string? CounterpartyRole { get; set; }

    public string Status { get; set; } = ContractStatus.Draft;

    public DateTime? SentForSigningAt { get; set; }

    public DateTime? ConcludedAt { get; set; }

    public bool IsOpenEnded { get; set; }

    /// <summary>
    /// Сумма договора (если применимо).
    /// </summary>
    public decimal? Amount { get; set; }

    /// <summary>
    /// Дата окончания действия договора (если задана).
    /// </summary>
    public DateTime? ValidUntil { get; set; }

    /// <summary>
    /// Дата расторжения договора.
    /// </summary>
    public DateTime? TerminationDate { get; set; }

    public string? TerminationReason { get; set; }

    public string? TerminationTerms { get; set; }

    public string? TerminationFinancialTerms { get; set; }

    public DateTime? CancelledAt { get; set; }

    public string? CancelledReason { get; set; }

    /// <summary>
    /// Дата и время создания записи.
    /// </summary>
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>
    /// Дата и время последнего обновления записи.
    /// </summary>
    public DateTime? UpdatedAt { get; set; }

    /// <summary>
    /// Навигационное свойство для связи многие-ко-многим с клиентами.
    /// </summary>
    public ICollection<ClientContract> ClientContracts { get; set; } = new List<ClientContract>();

    public ICollection<LegalEntityContract> LegalEntityContracts { get; set; } = new List<LegalEntityContract>();

    /// <summary>
    /// Дела, к которым договор привязан напрямую.
    /// </summary>
    public ICollection<ClientCaseContract> ClientCaseContracts { get; set; } = new List<ClientCaseContract>();

    /// <summary>
    /// Клиенты, привязанные к договору.
    /// </summary>
    public ICollection<Client> Clients { get; set; } = new List<Client>();

    public ICollection<LegalEntity> LegalEntities { get; set; } = new List<LegalEntity>();

    /// <summary>
    /// Ручные привязки актов к договору.
    /// </summary>
    public ICollection<ContractAct> ContractActs { get; set; } = new List<ContractAct>();

    /// <summary>
    /// Ручные привязки счетов к договору.
    /// </summary>
    public ICollection<ContractInvoice> ContractInvoices { get; set; } = new List<ContractInvoice>();

    /// <summary>
    /// Ручные привязки начислений к договору.
    /// </summary>
    public ICollection<ContractPayment> ContractPayments { get; set; } = new List<ContractPayment>();

    /// <summary>
    /// Канонически связанные с договором документы платежного реестра.
    /// </summary>
    public ICollection<Payment> Payments { get; set; } = new List<Payment>();
}
