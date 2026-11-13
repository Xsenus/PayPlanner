using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class CreateContractCommentRequest
{
    [Required]
    [MaxLength(ContractComment.MaximumTextLength)]
    public string Text { get; set; } = string.Empty;
}
