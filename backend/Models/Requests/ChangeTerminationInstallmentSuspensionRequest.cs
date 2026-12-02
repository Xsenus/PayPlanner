using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models.Requests;

public sealed class ChangeTerminationInstallmentSuspensionRequest
{
    [Required]
    public bool? Suspended { get; set; }

    public Guid? SuspensionId { get; set; }
    public Guid? DraftId { get; set; }
    public Guid? DraftVersion { get; set; }

    [StringLength(1024)]
    public string? ReviewedVersion { get; set; }
}
