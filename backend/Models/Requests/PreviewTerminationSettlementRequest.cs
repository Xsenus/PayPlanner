using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class PreviewTerminationSettlementRequest
{
    [Required, StringLength(1024)]
    public string ReviewedVersion { get; set; } = string.Empty;
}
