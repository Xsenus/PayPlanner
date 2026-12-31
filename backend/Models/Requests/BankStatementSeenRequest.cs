namespace PayPlanner.Api.Models.Requests;

public sealed class BankStatementSeenRequest
{
    public string ClaimId { get; set; } = string.Empty;
}
