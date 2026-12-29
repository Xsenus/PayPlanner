using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.Mvc.ModelBinding.Validation;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using Xunit;

namespace PayPlanner.Api.Tests;

// Direct controller calls bypass MVC validation, including nested positional records.
public sealed class ContractTerminationRequestValidationTests : IDisposable
{
    private readonly ServiceProvider _services;

    public ContractTerminationRequestValidationTests()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddControllers();
        _services = services.BuildServiceProvider();
    }

    public void Dispose() => _services.Dispose();

    private ModelStateDictionary Validate(object request)
    {
        var context = new ActionContext(new DefaultHttpContext { RequestServices = _services },
            new RouteData(), new ActionDescriptor());
        _services.GetRequiredService<IObjectModelValidator>().Validate(context, null, string.Empty, request);
        return context.ModelState;
    }

    [Theory]
    [InlineData(ContractTerminationInstallmentDecision.KeepActive)]
    [InlineData(ContractTerminationInstallmentDecision.CancelRemaining)]
    [InlineData(ContractTerminationInstallmentDecision.Suspend)]
    public void DraftWithEditedInstallments_ReachesControllerValidation(string action)
    {
        var draft = new SaveContractTerminationDraftRequest
        {
            TerminationDate = new DateTime(2026, 12, 29),
            FinancialTerms = "Погашение долга по рассрочке",
            InstallmentDecisions = [new(1, action)]
        };
        Assert.True(Validate(draft).IsValid);
    }

    [Fact]
    public void Draft_InvalidInstallmentsReportTheExactRowAndField()
    {
        var state = Validate(new SaveContractTerminationDraftRequest
        {
            InstallmentDecisions = [new(0, " "), new(2, new string('x', 25))]
        });
        Assert.False(state.IsValid);
        Assert.Equal(3, state.ErrorCount);
        Assert.Contains("InstallmentDecisions[0].PaymentId", state.Keys);
        Assert.Contains("InstallmentDecisions[0].Action", state.Keys);
        Assert.Contains("InstallmentDecisions[1].Action", state.Keys);
    }

    [Fact]
    public void DebtAndSchedule_RequireVersionAndEnforceItsLength()
    {
        var id = Guid.NewGuid();
        var date = new DateOnly(2026, 12, 29);
        var debt = new KeepContractTerminationDebtRequest(id, id, id, null, "v1");
        var schedule = new ReplaceTerminationScheduleRequest(id, id, id, null, "v1", date);
        var invoice = new CreateTerminationRemainderInvoiceRequest(id, id, id, null, "v1", date);
        Assert.True(Validate(debt).IsValid);
        Assert.True(Validate(schedule).IsValid);
        Assert.True(Validate(invoice).IsValid);
        Assert.Contains("Version", Validate(debt with { Version = "" }).Keys);
        Assert.Contains("Version", Validate(schedule with { Version = new string('x', 1025) }).Keys);
        Assert.Contains("Version", Validate(invoice with { Version = " " }).Keys);
    }

    [Fact]
    public void WorkDispute_ValidatesActionsNotesAndVersions()
    {
        var id = Guid.NewGuid();
        var dispute = new RecordContractTerminationWorkDisputeRequest(id, id, 1, "Review", "Проверить работы");
        var details = new SendContractTerminationWorkDetailsRequest(id, id, id, 1, "v1");
        var resolution = new ResolveContractTerminationWorkDisputeRequest(id, id, id, 1, 1, "Согласовано", true);
        Assert.True(Validate(dispute).IsValid);
        Assert.True(Validate(details).IsValid);
        Assert.True(Validate(resolution).IsValid);
        Assert.Contains("Action", Validate(dispute with { Action = new string('x', 17) }).Keys);
        Assert.Contains("Details", Validate(dispute with { Details = "" }).Keys);
        Assert.Contains("Version", Validate(details with { Version = "" }).Keys);
        Assert.Contains("Note", Validate(resolution with { Note = new string('x', 2001) }).Keys);
    }

    [Fact]
    public void Settlement_ValidatesNestedRefundAndOptionalCreditTargets()
    {
        var id = Guid.NewGuid();
        var credit = new RequestTerminationBalanceCredit(id, id, id, null, "v1", 1, 1, 1, true);
        var split = new RequestTerminationRefundSplit(1m, 1, 1, true);
        var refund = new RequestTerminationRefund(id, id, id, null, "v1", 1, 1, 1, 1, "Получатель", "Счёт", null, Split: split);
        var order = new RecordTerminationRefundOrder(1, "1", new DateOnly(2026, 12, 29));
        Assert.True(Validate(credit).IsValid);
        Assert.True(Validate(refund).IsValid);
        Assert.True(Validate(order).IsValid);
        Assert.Contains("TargetContractId", Validate(credit with { TargetContractId = 0 }).Keys);
        Assert.Contains("Split.ConsentDocumentVersion", Validate(refund with { Split = split with { ConsentDocumentVersion = 0 } }).Keys);
        Assert.Contains("RecipientAccount", Validate(refund with { RecipientAccount = "" }).Keys);
        Assert.Contains("Number", Validate(order with { Number = new string('x', 33) }).Keys);
    }
}
