namespace PayPlanner.Api.Models.Responses;

public sealed record MenuUnreadSummaryDto(int Notifications, int NewTasks, int UnreadMessages, int NewInvoices = 0);
