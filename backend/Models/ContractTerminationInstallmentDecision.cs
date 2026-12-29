using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

public sealed record ContractTerminationInstallmentDecision(
    [Range(1, int.MaxValue)] int PaymentId,
    [Required, StringLength(24)] string Action)
{
    public const string CancelRemaining = "CancelRemaining";
    public const string Suspend = "Suspend";
    public const string KeepActive = "KeepActive";

    public static bool IsKnownAction(string? action) => action is CancelRemaining or Suspend or KeepActive;
}
