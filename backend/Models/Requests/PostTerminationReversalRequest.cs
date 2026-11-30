using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class PostTerminationReversalRequest
{
    [Required, StringLength(1024)]
    public string PostingVersion { get; set; } = string.Empty;

    public bool NoExternalClosingDocuments { get; set; }
}
