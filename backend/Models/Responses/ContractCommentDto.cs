namespace PayPlanner.Api.Models.Responses;

public sealed record ContractCommentDto(int Id, int ContractId, string AuthorName, string Text, DateTime CreatedAt);
