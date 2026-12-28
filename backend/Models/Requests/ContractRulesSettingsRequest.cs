namespace PayPlanner.Api.Models.Requests;

public class ContractRulesSettingsRequest
{
    public bool AutoGenerateWhenEmpty { get; set; } = true;

    public bool AllowManualNumberEdit { get; set; } = true;

    // An older client updating only number settings must preserve the current rule.
    public bool? RequireSignedServiceActsOnTermination { get; set; }
}
