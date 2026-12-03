using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

public static class MaxRecipientLinkStatuses
{
    public const string Pending = "pending";
    public const string Verified = "verified";
    public const string OptedOut = "opted-out";
    public const string Blocked = "blocked";
}

public sealed class MaxRecipientLink
{
    public int Id { get; set; }
    public Guid PublicId { get; set; } = Guid.NewGuid();
    public int? UserId { get; set; }
    public User? User { get; set; }
    public int? ClientPortalAccountId { get; set; }
    public ClientPortalAccount? ClientPortalAccount { get; set; }
    public long? MaxUserId { get; set; }
    public long? MaxChatId { get; set; }
    [MaxLength(32)] public string Status { get; set; } = MaxRecipientLinkStatuses.Pending;
    [MaxLength(64)] public string LinkTokenHash { get; set; } = string.Empty;
    public DateTime LinkTokenExpiresAt { get; set; }
    public DateTime? VerifiedAt { get; set; }
    public DateTime? OptedOutAt { get; set; }
    public DateTime? LastSeenAt { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}

public sealed class MaxInboundEvent
{
    public int Id { get; set; }
    [MaxLength(64)] public string Fingerprint { get; set; } = string.Empty;
    [MaxLength(64)] public string UpdateType { get; set; } = string.Empty;
    public long? MaxUserId { get; set; }
    public long? MaxChatId { get; set; }
    [MaxLength(256)] public string? ExternalMessageId { get; set; }
    [MaxLength(256)] public string? CallbackId { get; set; }
    [MaxLength(64)] public string PayloadHash { get; set; } = string.Empty;
    [MaxLength(32)] public string ProcessingStatus { get; set; } = "recorded";
    public DateTime OccurredAt { get; set; }
    public DateTime ReceivedAt { get; set; } = DateTime.UtcNow;
    public DateTime ExpiresAt { get; set; }
}

public static class MaxCorrespondenceStatuses
{
    public const string Routed = "routed";
    public const string PendingRouting = "pending-routing";
}

public sealed class MaxInboundCorrespondenceMessage
{
    public int Id { get; set; }
    public Guid PublicId { get; set; } = Guid.NewGuid();
    public int InboundEventId { get; set; }
    public MaxInboundEvent InboundEvent { get; set; } = null!;
    public int RecipientLinkId { get; set; }
    public MaxRecipientLink RecipientLink { get; set; } = null!;
    public int ClientPortalAccountId { get; set; }
    public ClientPortalAccount ClientPortalAccount { get; set; } = null!;
    public int? ClientCaseId { get; set; }
    public ClientCase? ClientCase { get; set; }
    [MaxLength(256)] public string ExternalMessageId { get; set; } = string.Empty;
    [MaxLength(12000)] public string ProtectedText { get; set; } = string.Empty;
    [MaxLength(256)] public string BodyPreview { get; set; } = "Содержимое скрыто: входящее сообщение MAX.";
    [MaxLength(32)] public string Status { get; set; } = MaxCorrespondenceStatuses.PendingRouting;
    public DateTime OccurredAt { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime ExpiresAt { get; set; }
    public DateTime? RoutedAt { get; set; }
    public int? RoutedByUserId { get; set; }
    public User? RoutedByUser { get; set; }
}

public static class MaxOutboxStatuses
{
    public const string Queued = "queued";
    public const string Processing = "processing";
    public const string Sent = "sent";
    public const string Failed = "failed";
    public const string Cancelled = "cancelled";
}

public sealed class MaxOutboxMessage
{
    public int Id { get; set; }
    public Guid PublicId { get; set; } = Guid.NewGuid();
    [MaxLength(64)] public string EventKey { get; set; } = string.Empty;
    [MaxLength(32)] public string Scenario { get; set; } = string.Empty;
    public int RecipientLinkId { get; set; }
    public MaxRecipientLink RecipientLink { get; set; } = null!;
    public int? RecipientUserId { get; set; }
    public User? RecipientUser { get; set; }
    public int? ObserverTaskId { get; set; }
    public int? OverduePaymentId { get; set; }
    public string? OverdueTransitionToken { get; set; }
    [MaxLength(12000)] public string ProtectedText { get; set; } = string.Empty;
    [MaxLength(512)] public string? ProtectedActionUrl { get; set; }
    [MaxLength(128)] public string? ActionText { get; set; }
    [MaxLength(256)] public string BodyPreview { get; set; } = "Содержимое скрыто: сообщение MAX.";
    [MaxLength(64)] public string IdempotencyKey { get; set; } = string.Empty;
    [MaxLength(32)] public string Status { get; set; } = MaxOutboxStatuses.Queued;
    public int AttemptCount { get; set; }
    public int MaxAttempts { get; set; } = 5;
    public DateTime NextAttemptAt { get; set; } = DateTime.UtcNow;
    [MaxLength(256)] public string? ProviderMessageId { get; set; }
    [MaxLength(128)] public string? LastErrorCode { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? SentAt { get; set; }
}
