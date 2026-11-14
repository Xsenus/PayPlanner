namespace PayPlanner.Api.Models.Requests;

public sealed record TaskCalendarExportRequest(
    DateTime? From,
    DateTime? To,
    int? ClientCaseId,
    int? ClientId,
    int? LegalEntityId,
    int[]? ReminderMinutes,
    int[]? AssigneeUserIds,
    int[]? TaskIds,
    string? CalendarTimeZoneId = null);
