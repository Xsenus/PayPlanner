using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

/// <summary>Идентичность отправления или исполнительного производства внутри дела.</summary>
public sealed class CaseJournalEntry
{
    public int Id { get; set; }
    public int ClientCaseId { get; set; }
    [MaxLength(16)] public required string Kind { get; set; }
    [MaxLength(80)] public string? NumberKey { get; set; }
    [ConcurrencyCheck] public int CurrentVersion { get; set; }
}

/// <summary>Снимок на момент ручной записи. Изменение добавляет новую версию.</summary>
public sealed class CaseJournalRevision
{
    public int Id { get; set; }
    public int EntryId { get; set; }
    public CaseJournalEntry Entry { get; set; } = null!;
    public int Version { get; set; }
    public Guid OperationId { get; set; }
    [MaxLength(64)] public required string RequestHash { get; set; }
    public DateTime OccurredAt { get; set; }
    public DateTime CreatedAt { get; set; }
    public int AuthorId { get; set; }
    [MaxLength(256)] public required string AuthorName { get; set; }
    [MaxLength(16)] public required string Status { get; set; }
    [MaxLength(1000)] public string? Note { get; set; }
    public int? DocumentId { get; set; }
    public ClientCaseDocument? Document { get; set; }

    [MaxLength(12)] public string? Direction { get; set; }
    [MaxLength(12)] public string? ItemType { get; set; }
    [MaxLength(250)] public string? Correspondent { get; set; }
    [MaxLength(14)] public string? TrackingNumber { get; set; }
    [MaxLength(500)] public string? Subject { get; set; }

    [MaxLength(80)] public string? ProceedingNumber { get; set; }
    [MaxLength(300)] public string? Department { get; set; }
    [MaxLength(250)] public string? Debtor { get; set; }
    [MaxLength(250)] public string? Officer { get; set; }
    public decimal? Amount { get; set; }
    public decimal? Balance { get; set; }
    [MaxLength(300)] public string? Action { get; set; }

    // Одинаковый регистронезависимый поиск по кириллице в SQLite и PostgreSQL.
    public required string SearchText { get; set; }
}
