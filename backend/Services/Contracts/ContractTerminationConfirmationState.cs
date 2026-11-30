using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Contracts;

internal static class ContractTerminationConfirmationState
{
    public static Task<bool> IsWaitingForCaseAsync(PaymentContext db, int caseId, CancellationToken ct)
        => db.ContractTerminationConfirmationRequests.AsNoTracking().AnyAsync(item => item.CaseId == caseId
            && item.DeliveryState != ContractTerminationConfirmationRequest.Unavailable
            && item.Process.CompletedAtUtc == null && item.Process.ConfirmationDocumentId == null
            && db.Contracts.Any(contract => contract.Id == item.Process.ContractId
                && contract.Status != ContractStatus.Cancelled && contract.Status != ContractStatus.Terminated), ct);
}
