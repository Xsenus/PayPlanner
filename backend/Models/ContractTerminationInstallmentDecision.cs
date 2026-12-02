using System.ComponentModel.DataAnnotations;

namespace PayPlanner.Api.Models;

public sealed record ContractTerminationInstallmentDecision(
    [property: Range(1, int.MaxValue)] int PaymentId,
    [property: Required, StringLength(24)] string Action)
{
    public const string CancelRemaining = "CancelRemaining";
    public const string Suspend = "Suspend";
    public const string KeepActive = "KeepActive";

    public static bool IsKnownAction(string? action) => action is CancelRemaining or Suspend or KeepActive;
}
