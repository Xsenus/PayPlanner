using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class CreateContractAddendumRequest
{
    [Required, StringLength(50)]
    public string Number { get; init; } = string.Empty;

    public DateOnly Date { get; init; }

    [Required, StringLength(10000)]
    public string Terms { get; init; } = string.Empty;

    public Guid RequestId { get; init; }
}
