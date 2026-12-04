namespace PayPlanner.Api.Models.Responses;

public sealed record MenuUnreadRegisterItem(int Id, string Title, int UnreadCount = 1);

public sealed record MenuUnreadRegisterDto(
    IReadOnlyList<MenuUnreadRegisterItem> Items, int Cutoff, int? NextBefore, string? InvoiceMode,
    DateTimeOffset? InvoiceCreatedThrough = null);
