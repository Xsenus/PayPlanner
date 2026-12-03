namespace PayPlanner.Api.Models;

public sealed record TaskOverdueEscalationSettingsDto(
    bool Enabled = false,
    string RecipientMode = "employee",
    int? RecipientUserId = null,
    int? DepartmentId = null);
