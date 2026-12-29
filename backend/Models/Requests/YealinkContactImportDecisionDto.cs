namespace PayPlanner.Api.Models.Requests;

public class YealinkContactImportDecisionDto
{
    public int RowId { get; set; }
    public string Action { get; set; } = string.Empty;
    public string? ExpectedSourceType { get; set; }
    public int? ExpectedSourceId { get; set; }
}
