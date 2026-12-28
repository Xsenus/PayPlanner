namespace PayPlanner.Api.Models.Requests;

public sealed record ProposePaymentServiceChange(Guid RequestId, string Version, int TargetServiceId,
    string TargetName, string Reason);

public sealed record DecidePaymentServiceChange(string Decision, string? Comment);
