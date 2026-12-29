namespace PayPlanner.Api.Models.Responses;

public class NotificationSettingsDto
{
    public EmailNotificationSettingsDto Email { get; set; } = new();
    public TelegramNotificationSettingsDto Telegram { get; set; } = new();
    public SmsNotificationSettingsDto Sms { get; set; } = new();
    public MaxNotificationDiagnosticsDto Max { get; set; } = new();
    public IReadOnlyList<NotificationSenderDto> Senders { get; set; } = Array.Empty<NotificationSenderDto>();
    public IReadOnlyList<NotificationPurposeDto> Purposes { get; set; } = Array.Empty<NotificationPurposeDto>();
    public IReadOnlyList<NotificationTemplateDto> Templates { get; set; } = Array.Empty<NotificationTemplateDto>();
}

public class NotificationChannelDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public bool IsEnabled { get; set; }
    public bool IsSendable { get; set; }
    public bool SupportsUserPreferences { get; set; }
    public bool SupportsDeliveryLog { get; set; }
    public bool RequiresProvider { get; set; }
    public bool IsFuture { get; set; }
}

public class EmailNotificationSettingsDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public bool ContractTerminationClientEmailsEnabled { get; set; }
    public string SmtpHost { get; set; } = string.Empty;
    public int SmtpPort { get; set; }
    public string SmtpUsername { get; set; } = string.Empty;
    public bool SmtpPasswordSet { get; set; }
    public string FromEmail { get; set; } = string.Empty;
    public string FromName { get; set; } = string.Empty;
    public bool EnableSsl { get; set; }
}

public class TelegramNotificationSettingsDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public bool BotTokenSet { get; set; }
    public string BotUsername { get; set; } = string.Empty;
    public int LinkedUsersCount { get; set; }
}

public class SmsNotificationSettingsDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public bool ProviderConfigured { get; set; }
    public bool AdapterConfigured { get; set; }
    public bool ApiTokenSet { get; set; }
    public string ProviderKey { get; set; } = string.Empty;
    public string ProviderAccount { get; set; } = string.Empty;
    public string SenderName { get; set; } = string.Empty;
    public IReadOnlyList<SmsProviderOptionDto> Providers { get; set; } = Array.Empty<SmsProviderOptionDto>();
    public int DailyLimit { get; set; } = 100;
    public int RecipientDailyLimit { get; set; } = 5;
    public int BurstLimitPerMinute { get; set; } = 20;
    public int MaxMessageLength { get; set; } = 480;
    public decimal LowBalanceThreshold { get; set; } = 500m;
    public bool EmergencyStop { get; set; }
    public IReadOnlyList<SmsEventTypeSettingDto> EventTypes { get; set; } = Array.Empty<SmsEventTypeSettingDto>();
    public bool QuietHoursEnabled { get; set; } = true;
    public string QuietHoursStart { get; set; } = "20:00";
    public string QuietHoursEnd { get; set; } = "09:00";
    public string QuietHoursTimeZone { get; set; } = "Europe/Moscow";
    public string Notes { get; set; } = string.Empty;
    public string StatusText { get; set; } = string.Empty;
    public SmsNotificationDiagnosticsDto Diagnostics { get; set; } = new();
}

public sealed class SmsProviderOptionDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public bool RequiresAccount { get; set; }
}

public class SmsEventTypeSettingDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public bool Enabled { get; set; }
}

public class SmsNotificationDiagnosticsDto
{
    public DateTime? LastCheckedAt { get; set; }
    public bool? ProviderHealthy { get; set; }
    public decimal? Balance { get; set; }
    public string BalanceCurrency { get; set; } = string.Empty;
    public string? IssueCode { get; set; }
    public string? Summary { get; set; }
    public DateTime? LastSuccessfulDeliveryAt { get; set; }
    public DateTime? LastFailedDeliveryAt { get; set; }
    public string? LastDeliveryError { get; set; }
    public int PendingCount { get; set; }
    public int QueuedCount { get; set; }
    public int AcceptedCount { get; set; }
    public int FailedCount { get; set; }
    public int DeliveredCount { get; set; }
    public int DeliverySampleSize { get; set; }
    public decimal? DeliveredRatePercent { get; set; }
}

public class MaxNotificationDiagnosticsDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public bool ApiConfirmed { get; set; } = true;
    public bool BotConfigured { get; set; }
    public bool BotTokenSet { get; set; }
    public bool WebhookSecretSet { get; set; }
    public bool ScenariosConfirmed { get; set; }
    public bool EmergencyStop { get; set; }
    public bool NotificationsEnabled { get; set; }
    public bool DocumentsEnabled { get; set; }
    public bool CorrespondenceEnabled { get; set; }
    public bool ConfirmationsEnabled { get; set; }
    public bool ClosedTaskChangesEnabled { get; set; }
    public bool QuietHoursEnabled { get; set; } = true;
    public string QuietHoursStart { get; set; } = "20:00";
    public string QuietHoursEnd { get; set; } = "09:00";
    public string QuietHoursTimeZone { get; set; } = "Asia/Novosibirsk";
    public int DailyLimitPerRecipient { get; set; } = 20;
    public int TechnicalPayloadRetentionDays { get; set; } = 30;
    public IReadOnlyList<MaxScenarioDto> Scenarios { get; set; } = Array.Empty<MaxScenarioDto>();
    public IReadOnlyList<string> AllowedEventTypes { get; set; } = Array.Empty<string>();
    public DateTime? LastSuccessfulDeliveryAt { get; set; }
    public DateTime? LastFailedDeliveryAt { get; set; }
    public string? LastDeliveryError { get; set; }
    public int PendingCount { get; set; }
    public int FailedCount { get; set; }
    public int SentCount { get; set; }
    public int DeliverySampleSize { get; set; }
    public decimal? SentRatePercent { get; set; }
    public int BlockedRecipientsCount { get; set; }
    public string StatusText { get; set; } = string.Empty;
}

public sealed class MaxScenarioDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public bool Enabled { get; set; }
    public bool RequiresVerifiedLink { get; set; }
}

public class WebPushPublicKeyDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public string PublicKey { get; set; } = string.Empty;
}

public class UserPushSubscriptionDto
{
    public int Id { get; set; }
    public string Endpoint { get; set; } = string.Empty;
    public string Browser { get; set; } = string.Empty;
    public string Platform { get; set; } = string.Empty;
    public string DeviceName { get; set; } = string.Empty;
    public bool IsActive { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public DateTime? LastSeenAt { get; set; }
    public DateTime? RevokedAt { get; set; }
    public DateTime? LastErrorAt { get; set; }
    public string? LastError { get; set; }
}

public class WebPushDiagnosticsDto
{
    public bool Enabled { get; set; }
    public bool Ready { get; set; }
    public bool PublicKeyConfigured { get; set; }
    public bool PrivateKeyConfigured { get; set; }
    public bool SubjectConfigured { get; set; }
    public int TotalSubscriptionsCount { get; set; }
    public int ActiveSubscriptionsCount { get; set; }
    public int RevokedSubscriptionsCount { get; set; }
    public int FailedSubscriptionsCount { get; set; }
    public int UsersWithActiveSubscriptionsCount { get; set; }
    public DateTime? LastSuccessfulDeliveryAt { get; set; }
    public DateTime? LastFailedDeliveryAt { get; set; }
    public string? LastDeliveryError { get; set; }
}

public class NotificationDeliveryDto
{
    public int Id { get; set; }
    public string EventKey { get; set; } = string.Empty;
    public string Channel { get; set; } = string.Empty;
    public int? SenderId { get; set; }
    public string SenderName { get; set; } = string.Empty;
    public int? RecipientUserId { get; set; }
    public string RecipientAddress { get; set; } = string.Empty;
    public string Subject { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public string? Error { get; set; }
    public string? ProviderKey { get; set; }
    public string? ProviderStatus { get; set; }
    public DateTime? ProviderStatusCheckedAt { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? SentAt { get; set; }
}

public class UserNotificationDto
{
    public int Id { get; set; }
    public string Type { get; set; } = string.Empty;
    public string TypeLabel { get; set; } = string.Empty;
    public string EventKey { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string BodyPreview { get; set; } = string.Empty;
    public string Tone { get; set; } = "blue";
    public bool ToastEnabled { get; set; } = true;
    public bool ForcedModalEnabled { get; set; } = true;
    public string ObjectType { get; set; } = string.Empty;
    public int? ObjectId { get; set; }
    public int? TaskId { get; set; }
    public string MetadataJson { get; set; } = "{}";
    public bool IsRead { get; set; }
    public DateTime? ReadAt { get; set; }
    public bool IsArchived { get; set; }
    public DateTime? ArchivedAt { get; set; }
    public DateTime? SnoozedUntil { get; set; }
    public DateTime CreatedAt { get; set; }
}

public sealed class SnoozeUserNotificationRequest
{
    public int Minutes { get; set; } = 30;
}

public class UserNotificationTypeDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string Tone { get; set; } = "blue";
    public string Priority { get; set; } = "normal";
    public string Domain { get; set; } = "system";
    public string DomainLabel { get; set; } = "Система";
    public IReadOnlyList<string> Channels { get; set; } = Array.Empty<string>();
    public bool Deduplicate { get; set; }
    public bool Digestible { get; set; }
    public bool ShowToastByDefault { get; set; }
    public string ToastPriority { get; set; } = "normal";
    public bool PushEligible { get; set; }
    public string PushPriority { get; set; } = "normal";
    public int GroupingWindowSeconds { get; set; }
    public bool RequiresAction { get; set; }
}

public class UserNotificationBulkActionResultDto
{
    public int UpdatedCount { get; set; }
}

public class NotificationRolePreferencesDto
{
    public IReadOnlyList<NotificationRolePreferenceDto> Roles { get; set; } = Array.Empty<NotificationRolePreferenceDto>();
}

public class NotificationRolePreferenceDto
{
    public int RoleId { get; set; }
    public string RoleName { get; set; } = string.Empty;
    public bool IsSystemRole { get; set; }
    public bool HasCustomPreferences { get; set; }
    public string DefaultProfileKey { get; set; } = string.Empty;
    public string DefaultProfileLabel { get; set; } = string.Empty;
    public string DefaultProfileDescription { get; set; } = string.Empty;
    public UserNotificationPreferenceDto Preferences { get; set; } = new();
}

public class UserNotificationPreferenceDto
{
    public IReadOnlyList<string> DisabledTypes { get; set; } = Array.Empty<string>();
    public IReadOnlyDictionary<string, IReadOnlyList<string>> DisabledChannels { get; set; } = new Dictionary<string, IReadOnlyList<string>>();
}

public class SendNotificationTestResponseDto
{
    public bool Success { get; set; }
    public string Channel { get; set; } = string.Empty;
    public string Recipient { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public string? Error { get; set; }
}

public class IssuePasswordResponseDto
{
    public int UserId { get; set; }
    public bool PasswordChanged { get; set; }
    public string? Password { get; set; }
    public IReadOnlyList<NotificationDeliveryDto> Deliveries { get; set; } = Array.Empty<NotificationDeliveryDto>();
}

public class NotificationSenderDto
{
    public int Id { get; set; }
    public string Channel { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public bool IsEnabled { get; set; }
    public bool Ready { get; set; }
    public IReadOnlyList<string> Purposes { get; set; } = Array.Empty<string>();
    public int SortOrder { get; set; }
    public EmailNotificationSenderDto? Email { get; set; }
    public TelegramNotificationSenderDto? Telegram { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class EmailNotificationSenderDto
{
    public string SmtpHost { get; set; } = string.Empty;
    public int SmtpPort { get; set; } = 587;
    public string SmtpUsername { get; set; } = string.Empty;
    public bool SmtpPasswordSet { get; set; }
    public string FromEmail { get; set; } = string.Empty;
    public string FromName { get; set; } = string.Empty;
    public bool EnableSsl { get; set; } = true;
}

public class TelegramNotificationSenderDto
{
    public bool BotTokenSet { get; set; }
    public string BotUsername { get; set; } = string.Empty;
    public string UpdateMode { get; set; } = "disabled";
    public bool WebhookSecretSet { get; set; }
    public string WebhookUrl { get; set; } = string.Empty;
    public DateTime? WebhookSyncedAt { get; set; }
    public DateTime? LastPollingAt { get; set; }
    public int SubscriptionsCount { get; set; }
    public string ProxyUrl { get; set; } = string.Empty;
    public string ProxyUsername { get; set; } = string.Empty;
    public bool ProxyPasswordSet { get; set; }
    public long? BotId { get; set; }
    public string BotFirstName { get; set; } = string.Empty;
    public string ProfileName { get; set; } = string.Empty;
    public string ProfileDescription { get; set; } = string.Empty;
    public string ProfileShortDescription { get; set; } = string.Empty;
    public IReadOnlyList<TelegramBotCommandDto> ProfileCommands { get; set; } = Array.Empty<TelegramBotCommandDto>();
    public bool HasProfilePhoto { get; set; }
    public DateTime? ProfileSyncedAt { get; set; }
    public bool CanJoinGroups { get; set; }
    public bool CanReadAllGroupMessages { get; set; }
    public bool SupportsInlineQueries { get; set; }
}

public class TelegramBotCommandDto
{
    public string Command { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
}

public class TelegramBotProfileDto
{
    public long? BotId { get; set; }
    public string BotUsername { get; set; } = string.Empty;
    public string BotFirstName { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string ShortDescription { get; set; } = string.Empty;
    public IReadOnlyList<TelegramBotCommandDto> Commands { get; set; } = Array.Empty<TelegramBotCommandDto>();
    public bool HasProfilePhoto { get; set; }
    public DateTime? SyncedAt { get; set; }
    public bool CanJoinGroups { get; set; }
    public bool CanReadAllGroupMessages { get; set; }
    public bool SupportsInlineQueries { get; set; }
}

public class TelegramBotProfileSyncResultDto
{
    public bool Success { get; set; }
    public string Message { get; set; } = string.Empty;
    public TelegramBotProfileDto? Profile { get; set; }
}

public class NotificationPurposeDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public IReadOnlyList<string> Channels { get; set; } = Array.Empty<string>();
}

public class NotificationTemplateDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public bool IsEnabled { get; set; } = true;
    public string Subject { get; set; } = string.Empty;
    public string Body { get; set; } = string.Empty;
    public string DefaultSubject { get; set; } = string.Empty;
    public string DefaultBody { get; set; } = string.Empty;
    public IReadOnlyList<NotificationTemplateVariableDto> Variables { get; set; } = Array.Empty<NotificationTemplateVariableDto>();
}

public class NotificationTemplateVariableDto
{
    public string Key { get; set; } = string.Empty;
    public string Label { get; set; } = string.Empty;
}
