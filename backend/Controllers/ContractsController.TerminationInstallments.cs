using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private sealed record TerminationInstallmentPlan(string Source, ContractTerminationInstallmentDecision[] Decisions);

    private static bool HasOutstandingTerminationInstallments(Contract contract)
        => GetContractInvoicePayments(contract).Any(invoice =>
            invoice.InvoiceWorkflowStatus != InvoiceWorkflowStatus.Cancelled && invoice.Status != PaymentStatus.Cancelled
            && invoice.Invoice?.Payments.Any(payment => payment.Id != invoice.Id
                && InvoiceManagedPaymentRules.IsGeneratedInstallmentPayment(payment)
                && InvoicePaymentStateService.ResolveOutstandingAmount(payment) > 0m) == true);

    private async Task<ActionResult?> ValidateTerminationInstallmentDecisionsAsync(Contract contract,
        ContractTerminationInstallmentDecision[] decisions, string? reviewed, string source, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Accounts, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanEdit: true }) return Forbid();
        if (decisions.Length > 100 || decisions.Any(item => item is null || item.PaymentId <= 0
                || !ContractTerminationInstallmentDecision.IsKnownAction(item.Action))
            || decisions.GroupBy(item => item.PaymentId).Any(group => group.Skip(1).Any()))
            return BadRequest("Укажите не больше одного действия для каждого графика рассрочки.");
        if (!string.Equals(reviewed, source, StringComparison.Ordinal))
            return Conflict(new { message = "Счета или взносы изменились. Заново проверьте график и выберите действие." });

        var invoices = await BuildTerminationInvoiceReviewAsync(contract, access.Visibility, ct);
        if (invoices is null) return Forbid();
        var eligible = invoices.Where(CanPlanTerminationInstallments)
            .Select(invoice => invoice.PaymentId).ToHashSet();
        return decisions.All(item => eligible.Contains(item.PaymentId))
            ? null
            : BadRequest("Выберите действие для действующего графика этого договора с неоплаченными взносами.");
    }

    private static bool CanPlanTerminationInstallments(ContractTerminationInvoiceDto invoice)
        => !invoice.NeedsVerification && invoice.Status != nameof(PaymentStatus.Cancelled)
            && invoice.Installments.Any(installment => installment.OutstandingAmount > 0m);

    private static TerminationInstallmentPlan? ReadTerminationInstallmentPlan(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonSerializer.Deserialize<TerminationInstallmentPlan>(json); }
        catch (JsonException) { return null; }
    }
}
