using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationRefundTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ClosedContractRefundIsLinkedOnlyToItsBookedDebitAndFinalReconciliationShowsZero(bool postgres)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actor = 641;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor);
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var client = new Client { Name = "Синтетический клиент", IsActive = true };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var bank = new MoneyAccount
        {
            Source = MoneyOperationSource.Bank,
            CompanyId = company.Id,
            Name = "Синтетический счёт компании",
            BankAccountNumber = "40702810000000000011",
        };
        var date = new DateTime(2026, 6, 15);
        var contract = new Contract
        {
            Number = "ВОЗВРАТ-ТЕСТ",
            Date = date.AddDays(-20),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.AddRange(bank, contract);
        await db.SaveChangesAsync();
        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        confirmation.ClientCase.ClientId = client.Id;
        var details = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        details.ClientCase.ClientId = client.Id;
        details.OriginalFileName = "recipient-details.pdf";
        db.Add(new Act
        {
            Number = "ВОЗВРАТ-АКТ",
            Date = date,
            Amount = 70_000m,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            ContractActs = { new() { ContractId = contract.Id } },
        });
        db.Add(new Payment
        {
            Date = date.AddDays(-3),
            Amount = 100_000m,
            PaidAmount = 100_000m,
            PaidDate = date.AddDays(-3),
            Status = PaymentStatus.Completed,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            IsPaid = true,
            ClientId = client.Id,
            ContractId = contract.Id,
            SellerCompanyId = company.Id,
        });
        await db.SaveChangesAsync();
        var principal = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "test"));
        var controller = new ContractsController(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = principal } },
        };

        var check = Value(await controller.GetTerminationCheck(contract.Id, default));
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = "Согласовано",
            FinancialTerms = "Возврат подтверждённой переплаты",
            ConfirmationDocumentId = confirmation.Id,
            ReviewedVersion = check.Version,
        }, default));
        var source = Value(await controller.GetTerminationWork(contract.Id, draft.Id, draft.Version, default));
        CalculateContractTerminationWorkRequest Calculate(string? token = null) => new()
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            Version = source.Version,
            Mode = "selected",
            DecisionNote = "Согласованные работы",
            Lines = [new() { Description = "Работы", Rate = 70_000m }],
            ResultVersion = token,
        };
        var work = Value(await controller.CalculateTerminationWork(contract.Id, Calculate(), default));
        var signedWork = Value(await controller.CalculateTerminationWork(contract.Id, Calculate(work.ResultVersion), default));
        var version = signedWork.DraftVersion!.Value;
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationRefund(contract.Id, default)).Result);
        var termination = new TerminateContractRequest
        {
            ExpectedVersion = check.Version,
            TerminationDate = date,
            Terms = "Согласовано",
            FinancialTerms = "Возврат подтверждённой переплаты",
            ConfirmationDocumentId = confirmation.Id,
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, termination);
        var dateOnly = DateOnly.FromDateTime(date);
        var before = Value(await controller.GetTerminationReconciliation(contract.Id, dateOnly, default));
        Assert.Equal(-30_000m, before.Balance);
        var choice = Assert.IsType<ContractTerminationRefundOfferDto>(Value(await controller.GetTerminationRefund(contract.Id, default)).Offer);
        Assert.Equal(30_000m, choice.Amount);
        Assert.Equal(bank.Id, Assert.Single(choice.BankAccounts).Id);
        Assert.Contains(choice.Accountants, item => item.Id == actor);
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, version, dateOnly, default)).Result);

        const string recipientAccount = "40817810000000000022";
        var request = new RequestTerminationRefund(draft.Id, version, choice.ReconciliationVersionId,
            choice.SignatureExceptionId, choice.Version, bank.Id, actor, details.Id, details.Version, client.Name, recipientAccount, null);
        Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
            request with { DetailsDocumentVersion = details.Version + 1 }, default)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
            request with { MoneyAccountId = bank.Id + 200 }, default)).Result);
        Assert.Empty(await db.ContractTerminationRefunds.ToArrayAsync());
        var receipt = Value(await controller.RequestRefundOnTermination(contract.Id, request, default));
        var replay = Value(await controller.RequestRefundOnTermination(contract.Id, request, default));
        Assert.Equal(receipt, replay);
        Assert.Equal(30_000m, receipt.Amount);
        Assert.NotNull(receipt.DraftVersion);
        Assert.Null(receipt.DebitOperationId);
        Assert.Equal("0022", receipt.RecipientAccountTail);
        Assert.DoesNotContain(recipientAccount, receipt.Purpose);
        var newTask = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == receipt.TaskId);
        Assert.Equal(actor, newTask.AssigneeUserId);
        Assert.Equal(details.ClientCaseId, newTask.ClientCaseId);
        Assert.DoesNotContain(recipientAccount, newTask.Description!);
        Assert.Empty(await db.MoneyOperations.ToArrayAsync());

        Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, receipt.DraftVersion.Value, dateOnly, default)).VersionId);
        termination.DraftVersion = receipt.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
        Assert.True(Value(await controller.Terminate(contract.Id, termination, default)).HasTerminationRefund);

        var money = new MoneyOperationsController(db, NullLogger<MoneyOperationsController>.Instance)
        {
            ControllerContext = controller.ControllerContext,
        };
        var bankDate = DateTime.UtcNow.Date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
        async Task<BankStatementImportResultDto> Import(decimal amount, string number, string key)
        {
            const string header = "Дата;Сумма;Контрагент;Назначение;Номер;Счёт плательщика;Счёт получателя\n";
            var data = Encoding.UTF8.GetBytes(header + FormattableString.Invariant(
                $"{bankDate};{-amount};{client.Name};{receipt.Purpose};{number};{bank.BankAccountNumber};{recipientAccount}\n"));
            using var stream = new MemoryStream(data);
            return Value(await money.ImportBankStatement(new FormFile(stream, 0, data.Length, "file", key + ".csv"),
                default, company.Id, bank.Id));
        }
        var wrong = await Import(29_999m, "900", "test-before-confirm");
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(wrong.Operations).MatchStatus);
        Assert.Null(Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt?.DebitOperationId);

        var debit = await Import(30_000m, "901", "test-confirm");
        var matched = Assert.Single(debit.Operations);
        var importedDebit = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == matched.Id);
        Assert.True(matched.MatchStatus == MoneyOperationMatchStatus.Matched, importedDebit.MatchComment);
        Assert.Equal("Возврат по расторжению подтверждён банковской выпиской.", importedDebit.MatchComment);
        var bookedRefund = await db.ContractTerminationRefunds.AsNoTracking().SingleAsync();
        Assert.Equal(matched.Id, bookedRefund.DebitOperationId);
        var duplicate = await Import(30_000m, "901", "test-confirm");
        Assert.Equal(debit.BatchId, duplicate.BatchId);
        var rollback = Value(await money.RollbackBankStatementImport(debit.BatchId!.Value, default));
        Assert.Equal(0, rollback.DeletedOperations);
        Assert.Equal(1, rollback.SkippedRows);
        var final = Assert.IsType<ContractTerminationRefundReceiptDto>(Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt);
        Assert.Equal(receipt.TaskId, final.TaskId);
        Assert.Equal(matched.Id, final.DebitOperationId);
        var pdf = new TestPdf();
        var download = await controller.DownloadTerminationRefundReconciliation(contract.Id, pdf, default);
        Assert.True(download is FileContentResult,
            download is ObjectResult error ? JsonSerializer.Serialize(error.Value) : download.GetType().Name);
        Assert.Equal(0m, final.FinalBalance);
        Assert.NotNull(final.FollowUpTaskId);
        var operation = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == final.DebitOperationId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal(MoneyOperationDirection.Expense, operation.Direction);
        Assert.Equal("Возврат клиенту", operation.CategoryName);
        Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == receipt.TaskId).Select(item => item.Status).SingleAsync());
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_REFUND_CONFIRMED").ToArrayAsync());
        Assert.Single(await db.ContractTerminationRefunds.ToArrayAsync());

        Assert.Contains("Возврат", pdf.Html);
        Assert.Contains("901", pdf.Html);
        var archived = Value(await controller.GetTerminationReconciliationVersionSnapshot(
            contract.Id, termination.ReconciliationVersionId!.Value, draft.Id, default));
        Assert.Equal(-30_000m, archived.Balance);
        Assert.DoesNotContain(archived.Rows, row => row.Kind == "refund");
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private sealed class TestPdf : IInvoiceDocumentPdfService
    {
        public string Html { get; private set; } = string.Empty;
        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Html = html;
            return Task.FromResult("%PDF-1.7 synthetic"u8.ToArray());
        }
    }
}
