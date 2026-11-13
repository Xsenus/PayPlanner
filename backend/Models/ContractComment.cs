namespace PayPlanner.Api.Models;

public sealed class ContractComment
{
    public const int MaximumTextLength = 4000;

    public int Id { get; set; }
    public int ContractId { get; set; }
    public int? AuthorUserId { get; set; }
    public string AuthorName { get; set; } = string.Empty;
    public string Text { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; }
}
