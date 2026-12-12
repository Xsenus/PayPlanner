using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Controllers.V1;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using Xunit;
using PackageStorage = PayPlanner.Api.Tests.ContractTerminationReconciliationClosureTests.PackageStorage;
using RecordingMail = PayPlanner.Api.Tests.ContractTerminationReconciliationEmailTests.RecordingMail;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationRefundTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "details")]
    [InlineData(true, "details")]
    [InlineData(false, "cancel-details")]
    [InlineData(true, "cancel-details")]
    [InlineData(false, "refund")]
    [InlineData(true, "refund")]
    [InlineData(false, "balance")]
    [InlineData(true, "balance")]
    [InlineData(false, "balance-manual")]
    [InlineData(true, "balance-manual")]
    [InlineData(false, "offset")]
    [InlineData(true, "offset")]
    [InlineData(false, "split-balance")]
    [InlineData(true, "split-balance")]
    [InlineData(false, "split-offset")]
    [InlineData(true, "split-offset")]
    public async Task ClosedContractOverpaymentPreservesSignedActAndSettlesOnce(bool postgres, string disposition)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actor = 641;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor);
        db.Add(new UserSetting { UserId = actor, Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey, Value = "UTC" });
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        const string email = "termination-final@example.test";
        var client = new Client { Name = "Синтетический клиент", IsActive = true, Email = email };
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

        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationFinalActEmailPreview(contract.Id, default)).Result);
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
        var money = new MoneyOperationsController(db, NullLogger<MoneyOperationsController>.Instance)
        {
            ControllerContext = controller.ControllerContext,
        };
        var request = new RequestTerminationRefund(draft.Id, version, choice.ReconciliationVersionId,
            choice.SignatureExceptionId, choice.Version, bank.Id, actor, details.Id, details.Version, client.Name, recipientAccount, null);
        if (disposition is "details" or "cancel-details")
        {
            var manager = await ConfigureManagerAsync();
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundDetails(contract.Id, new("invalid"), default)).Result);
            var asked = Value(await controller.RequestRefundDetails(contract.Id, new(choice.Version), default));
            Assert.True(asked.CanConfirm);
            Assert.Null(asked.Confirmation);
            Assert.True(asked.DueAtUtc > asked.RequestedAtUtc);
            Assert.DoesNotContain(recipientAccount, asked.Letter);
            db.ChangeTracker.Clear();
            var repeated = Value(await controller.RequestRefundDetails(contract.Id, new(choice.Version), default));
            Assert.Equal(asked.TaskId, repeated.TaskId);
            var task = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == asked.TaskId);
            Assert.Equal(actor, task.AssigneeUserId);
            Assert.DoesNotContain(recipientAccount, task.Description);
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id, request, default)).Result);
            var detailsInput = new ConfirmTerminationRefundDetails(choice.Version, asked.TaskId, details.Id, details.Version);
            Assert.IsType<ConflictObjectResult>((await controller.ConfirmRefundDetails(contract.Id, detailsInput, default)).Result);
            await db.ClientCaseDocuments.Where(item => item.Id == details.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.ClientCaseId, task.ClientCaseId!.Value));
            Assert.IsType<ConflictObjectResult>((await controller.ConfirmRefundDetails(contract.Id,
                detailsInput with { DocumentVersion = detailsInput.DocumentVersion + 1 }, default)).Result);
            Assert.IsType<ForbidResult>((await controller.ConfirmRefundDetails(contract.Id,
                detailsInput with { TaskId = detailsInput.TaskId + 1 }, default)).Result);
            db.ChangeTracker.Clear();
            var due = asked.RequestedAtUtc.AddDays(5);
            Assert.False((await TerminationRefundControl.SyncDetailsAsync(db, due.AddMinutes(-1), 0, default)).Changed);
            Assert.True((await TerminationRefundControl.SyncDetailsAsync(db, due, 0, default)).Changed);
            Assert.False((await TerminationRefundControl.SyncDetailsAsync(db, due.AddHours(1), 0, default)).Changed);
            var detailsEscalationId = (await db.ContractTerminationRefundDetailsRequests.AsNoTracking().SingleAsync()).EscalationTaskId;
            var reviewTask = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == detailsEscalationId);
            Assert.Equal(manager, reviewTask.AssigneeUserId);
            Task<bool> CanRemindAsync(TaskJournalItem item, int recipientId, string reminder)
                => TerminationRefundControl.CanNotifyAsync(db, item.Id, recipientId, reminder,
                    FormattableString.Invariant($"task:{item.Id}:reminder:{reminder}:{item.DueAt:yyyyMMddHHmmss}"),
                    due.AddDays(14), default);
            Assert.True(await CanRemindAsync(task, actor, TerminationRefundControl.DetailsDueReminder));
            Assert.False(await CanRemindAsync(task, manager, TerminationRefundControl.DetailsDueReminder));
            Assert.True(await CanRemindAsync(reviewTask, manager, TerminationRefundControl.DetailsEscalationReminder));
            if (disposition == "cancel-details")
            {
                await db.TaskJournalItems.Where(item => item.Id == asked.TaskId)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, "cancelled"));
                db.ChangeTracker.Clear();
                Assert.IsType<ForbidResult>((await controller.ConfirmRefundDetails(contract.Id, detailsInput, default)).Result);
                Assert.Null(Value(await controller.GetTerminationRefund(contract.Id, default)).DetailsRequest);
                Assert.False(await CanRemindAsync(task, actor, TerminationRefundControl.DetailsDueReminder));
                Assert.False(await CanRemindAsync(reviewTask, manager, TerminationRefundControl.DetailsEscalationReminder));
                Assert.True((await TerminationRefundControl.SyncDetailsAsync(db, due.AddDays(1), 0, default)).Changed);
                Assert.Equal("cancelled", await db.TaskJournalItems.Where(item => item.Id == reviewTask.Id)
                    .Select(item => item.Status).SingleAsync());
                var replacement = Value(await controller.RequestRefundDetails(contract.Id, new(choice.Version), default));
                Assert.NotEqual(asked.TaskId, replacement.TaskId);
                Assert.False(await db.ContractTerminationRefunds.AnyAsync());
                return;
            }
            db.ChangeTracker.Clear();
            var confirmed = Value(await controller.ConfirmRefundDetails(contract.Id, detailsInput, default));
            Assert.Equal(details.Id, confirmed.Confirmation?.Id);
            Assert.False(confirmed.CanConfirm);
            Assert.False(await CanRemindAsync(task, actor, TerminationRefundControl.DetailsDueReminder));
            Assert.False(await CanRemindAsync(reviewTask, manager, TerminationRefundControl.DetailsEscalationReminder));
            db.ChangeTracker.Clear();
            Assert.Equal(confirmed, Value(await controller.ConfirmRefundDetails(contract.Id, detailsInput, default)));
            Assert.Equal(confirmed, Value(await controller.GetTerminationRefund(contract.Id, default)).DetailsRequest);
            Assert.Equal(2, await db.TaskJournalItems.CountAsync(item =>
                (item.Id == asked.TaskId || item.Id == detailsEscalationId) && item.Status == "done"));
            Assert.Equal(1, await db.ObjectAuditEvents.CountAsync(item => item.Action == "TERM_REFUND_DETAILS_REQUESTED"));
            Assert.Equal(1, await db.ObjectAuditEvents.CountAsync(item => item.Action == "TERM_REFUND_DETAILS_CONFIRMED"));
            Assert.False(await db.ContractTerminationRefunds.AnyAsync());
            Assert.False(await db.ContractTerminationBalanceCredits.AnyAsync());
            await db.ClientCaseDocuments.Where(item => item.Id == details.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, item => item.Version + 1));
            db.ChangeTracker.Clear();
            var expired = Value(await controller.GetTerminationRefund(contract.Id, default)).DetailsRequest;
            Assert.NotNull(expired);
            Assert.Null(expired.Confirmation);
            Assert.True(expired.CanConfirm);
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
                request with { DetailsDocumentVersion = details.Version + 1 }, default)).Result);
            return;
        }
        if (disposition is "split-balance" or "split-offset")
        {
            await SplitAndClose(disposition == "split-offset");
            return;
        }
        if (disposition == "offset")
        {
            await OffsetAndClose();
            return;
        }
        if (disposition is "balance" or "balance-manual")
        {
            await CreditBalanceAndClose();
            return;
        }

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
        var preparation = Assert.IsType<ContractTerminationRefundOrderDto>(receipt.PaymentOrder);
        Assert.True(preparation.CanRecord);
        Assert.NotEqual(receipt.TaskId, preparation.TaskId);
        var preparationTask = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == preparation.TaskId);
        Assert.Equal(actor, preparationTask.AssigneeUserId);
        Assert.Equal(details.ClientCaseId, preparationTask.ClientCaseId);
        Assert.Equal(AddWeekdays(newTask.CreatedAt, 1), preparationTask.DueAt);
        Assert.Contains(receipt.Purpose, preparationTask.Description);
        Assert.DoesNotContain(recipientAccount, preparationTask.Description!);
        Assert.Single(await db.ContractTerminationRefundOrders.ToArrayAsync());
        Assert.Empty(await db.MoneyOperations.ToArrayAsync());

        Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, receipt.DraftVersion.Value, dateOnly, default)).VersionId);
        termination.DraftVersion = receipt.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
        Assert.True(Value(await controller.Terminate(contract.Id, termination, default)).HasTerminationRefund);
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationFinalActEmailPreview(contract.Id, default)).Result);

        var refundReviewerId = await ConfigureManagerAsync();
        var orderReview = await VerifyRefundOrderEscalationAsync(preparation.TaskId, refundReviewerId);
        var input = new RecordTerminationRefundOrder(preparation.TaskId, " 00127 ", DateOnly.FromDateTime(DateTime.UtcNow.AddDays(-1)));
        Assert.IsType<NotFoundResult>((await controller.RecordTerminationRefundPaymentOrder(contract.Id,
            input with { TaskId = receipt.TaskId }, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.RecordTerminationRefundPaymentOrder(contract.Id,
            input with { OrderDate = input.OrderDate.AddDays(3) }, default)).Result);
        var savedProofId = await db.ContractTerminationRefunds.Select(item => item.ClosingDocumentId).SingleAsync();
        await db.ClientCaseDocuments.Where(item => item.Id == savedProofId)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, item => item.Version + 1));
        Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationRefundPaymentOrder(contract.Id, input, default)).Result);
        await db.ClientCaseDocuments.Where(item => item.Id == savedProofId)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, item => item.Version - 1));
        var registered = Value(await controller.RecordTerminationRefundPaymentOrder(contract.Id, input, default));
        Assert.Equal("00127", registered.Number);
        Assert.Equal(input.OrderDate, registered.OrderDate);
        Assert.False(registered.CanRecord);
        Assert.Equal(registered, Value(await controller.RecordTerminationRefundPaymentOrder(contract.Id, input, default)));
        Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationRefundPaymentOrder(contract.Id,
            input with { Number = "00128" }, default)).Result);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_REFUND_ORDER_RECORDED").ToArrayAsync());
        var afterPreparation = Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!;
        Assert.Equal(registered, afterPreparation.PaymentOrder);
        Assert.Null(afterPreparation.DebitOperationId);
        Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == registered.TaskId).Select(item => item.Status).SingleAsync());
        Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == orderReview.Id).Select(item => item.Status).SingleAsync());
        Assert.False(await CanNotifyOrderReviewAsync(orderReview, refundReviewerId));
        Assert.DoesNotContain((orderReview.Id, TerminationRefundControl.OrderEscalationReminder), await ReadReminderCallsAsync());
        Assert.Equal("new", await db.TaskJournalItems.Where(item => item.Id == receipt.TaskId).Select(item => item.Status).SingleAsync());
        Assert.Empty(await db.MoneyOperations.ToArrayAsync());

        var dueAt = DateTime.UtcNow.AddDays(-8);
        await db.TaskJournalItems.Where(item => item.Id == receipt.TaskId)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.DueAt, dueAt));
        var repeatKey = FormattableString.Invariant($"task:{receipt.TaskId}:reminder:{TerminationRefundControl.RepeatReminder}:{dueAt:yyyyMMddHHmmss}");
        Task<bool> CanRepeat(DateTime when, string key, int recipient)
            => TerminationRefundControl.CanNotifyAsync(db, receipt.TaskId, recipient, TerminationRefundControl.RepeatReminder, key, when, default);
        Assert.False(await CanRepeat(dueAt.AddDays(3).AddSeconds(-1), repeatKey, actor));
        Assert.True(await CanRepeat(dueAt.AddDays(3).AddSeconds(1), repeatKey, actor));
        Assert.False(await CanRepeat(dueAt.AddDays(4), repeatKey, refundReviewerId));
        Assert.False(await CanRepeat(dueAt.AddDays(4), repeatKey + "0", actor));
        Assert.False((await TerminationRefundControl.SyncAsync(db, dueAt.AddDays(7).AddSeconds(-1), 0, default)).Changed);
        Assert.Null(await db.ContractTerminationRefunds.Select(item => item.EscalationTaskId).SingleAsync());
        var notifications = new SystemJobsControllerTests.RecordingTaskReminderNotificationService();
        var services = new ServiceCollection();
        services.AddSingleton(db);
        services.AddSingleton<INotificationService>(notifications);
        await using var provider = services.BuildServiceProvider();
        var settings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Deployment:ValidationMarkerPath"] = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N")),
        }).Build();
        using var reminders = new TaskJournalReminderNotificationService(provider.GetRequiredService<IServiceScopeFactory>(),
            settings, NullLogger<TaskJournalReminderNotificationService>.Instance);
        Assert.True(await reminders.RunOnceAsync() >= 0);
        var escalationId = await db.ContractTerminationRefunds.Select(item => item.EscalationTaskId).SingleAsync();
        Assert.NotNull(escalationId);
        var escalation = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == escalationId);
        Assert.Equal(refundReviewerId, escalation.AssigneeUserId);
        Assert.Contains("риск претензий", escalation.Description);
        Assert.Equal(TaskClientBillingClassification.Internal, escalation.ClientBillingClassification);
        Assert.Contains((receipt.TaskId, "atDue"), notifications.Reminders);
        Assert.Contains((receipt.TaskId, TerminationRefundControl.RepeatReminder), notifications.Reminders);
        Assert.Contains((escalation.Id, TerminationRefundControl.EscalationReminder), notifications.Reminders);
        var escalationKey = FormattableString.Invariant($"task:{escalation.Id}:reminder:{TerminationRefundControl.EscalationReminder}:{escalation.DueAt:yyyyMMddHHmmss}");
        Task<bool> CanEscalate()
            => TerminationRefundControl.CanNotifyAsync(db, escalation.Id, refundReviewerId, TerminationRefundControl.EscalationReminder,
                escalationKey, DateTime.UtcNow, default);
        Assert.True(await CanEscalate());
        Assert.False((await TerminationRefundControl.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_REFUND_ESCALATED").ToArrayAsync());

        var wrong = await Import(receipt.Purpose, 29_999m, "900", "test-before-confirm");
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(wrong.Operations).MatchStatus);
        Assert.Null(Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt?.DebitOperationId);
        Assert.True(await CanEscalate());

        var debit = await Import(receipt.Purpose, 30_000m, "901", "test-confirm");
        var matched = Assert.Single(debit.Operations);
        var importedDebit = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == matched.Id);
        Assert.True(matched.MatchStatus == MoneyOperationMatchStatus.Matched, importedDebit.MatchComment);
        Assert.Equal("Возврат по расторжению подтверждён банковской выпиской.", importedDebit.MatchComment);
        var bookedRefund = await db.ContractTerminationRefunds.AsNoTracking().SingleAsync();
        Assert.Equal(matched.Id, bookedRefund.DebitOperationId);
        Assert.Equal(registered, Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!.PaymentOrder);
        Assert.Equal(escalation.Id, bookedRefund.EscalationTaskId);
        Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == escalation.Id).Select(item => item.Status).SingleAsync());
        Assert.False(await CanEscalate());
        Assert.False(await CanRepeat(DateTime.UtcNow, repeatKey, actor));
        notifications.Reminders.Clear();
        Assert.True(await reminders.RunOnceAsync() >= 0);
        Assert.DoesNotContain(notifications.Reminders, item => item.TaskId == receipt.TaskId || item.TaskId == escalation.Id);
        var duplicate = await Import(receipt.Purpose, 30_000m, "901", "test-confirm");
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
        await VerifyFinalActEmailAsync(pdf.Html, refundReviewerId, "Возврат по выписке");
        await VerifyFinalSignatureAsync(final.FollowUpTaskId!.Value, expectedManagerId: refundReviewerId);

        Task<bool> CanNotifyOrderReviewAsync(TaskJournalItem review, int recipientId)
            => TerminationRefundControl.CanNotifyAsync(db, review.Id, recipientId, TerminationRefundControl.OrderEscalationReminder,
                FormattableString.Invariant($"task:{review.Id}:reminder:{TerminationRefundControl.OrderEscalationReminder}:{review.DueAt:yyyyMMddHHmmss}"),
                DateTime.UtcNow, default);

        async Task<TaskJournalItem> VerifyRefundOrderEscalationAsync(int preparationTaskId, int managerId)
        {
            var due = DateTime.UtcNow.AddSeconds(-1).AddDays(-2);
            await db.TaskJournalItems.Where(item => item.Id == preparationTaskId)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.DueAt, due));
            Assert.False((await TerminationRefundControl.SyncAsync(db, due.AddDays(2).AddSeconds(-1), 0, default)).Changed);
            Assert.Null(await db.ContractTerminationRefundOrders.Select(item => item.EscalationTaskId).SingleAsync());
            Assert.True((await TerminationRefundControl.SyncAsync(db, due.AddDays(2), 0, default)).Changed);
            var review = (await db.ContractTerminationRefundOrders.AsNoTracking().Include(item => item.EscalationTask).SingleAsync()).EscalationTask!;
            Assert.Equal(managerId, review.AssigneeUserId);
            Assert.Equal(TaskClientBillingClassification.Internal, review.ClientBillingClassification);
            Assert.Contains($"№ {preparationTaskId}", review.Description);
            Assert.True(await CanNotifyOrderReviewAsync(review, managerId));
            Assert.False(await CanNotifyOrderReviewAsync(review, actor));
            var notifications = await ReadReminderCallsAsync();
            Assert.Contains((preparationTaskId, "atDue"), notifications);
            var reviewAfterSync = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == review.Id);
            Assert.Equal("new", reviewAfterSync.Status);
            Assert.Contains(TerminationRefundControl.OrderEscalationReminder, reviewAfterSync.RemindersJson);
            Assert.Contains("inApp", reviewAfterSync.ChannelsJson);
            Assert.True(reviewAfterSync.DueAt <= DateTime.UtcNow, reviewAfterSync.DueAt.ToString("O"));
            Assert.Contains((review.Id, TerminationRefundControl.OrderEscalationReminder), notifications);
            Assert.False((await TerminationRefundControl.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
            Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_REFUND_ORDER_ESCALATED").ToArrayAsync());
            return review;
        }

        async Task<int> ConfigureManagerAsync()
        {
            var department = new DepartmentDictionaryItem { Name = "Синтетический отдел расчётов", IsActive = true };
            db.Add(department);
            await db.SaveChangesAsync();
            await db.Users.Where(user => user.Id == actor).ExecuteUpdateAsync(set => set.SetProperty(user => user.DepartmentId, department.Id));
            var role = new Role { Name = "termination-calculation-manager" };
            foreach (var section in new[] { RolePermissionCatalog.Tasks, RolePermissionCatalog.Contracts, RolePermissionCatalog.Acts,
                RolePermissionCatalog.Cases, RolePermissionCatalog.Clients, RolePermissionCatalog.Accounts, RolePermissionCatalog.Payments })
                role.Permissions.Add(new()
                {
                    Section = section,
                    CanView = true,
                    CanEdit = section == RolePermissionCatalog.Tasks,
                    CanExport = section is RolePermissionCatalog.Contracts or RolePermissionCatalog.Acts,
                    ViewScope = DataVisibilityScope.All,
                });
            var reviewer = new User
            {
                Email = "termination-calculation-reviewer@example.test",
                FullName = "Руководитель расчётов",
                PasswordHash = "test",
                IsActive = true,
                IsApproved = true,
                IsEmployee = true,
                Role = role,
                DepartmentId = department.Id,
            };
            db.Add(reviewer);
            await db.SaveChangesAsync();
            db.AddRange(new UserCompanyAccess { UserId = reviewer.Id, LegalEntityId = company.Id }, new SystemSetting
            {
                Key = ContractExpirationRecipientSettings.SettingKey,
                Value = ContractExpirationRecipientSettings.Serialize(new()
                {
                    DepartmentManagersEnabled = true,
                    DepartmentManagers = [new() { DepartmentId = department.Id, ManagerUserId = reviewer.Id }],
                }),
            });
            await db.SaveChangesAsync();
            return reviewer.Id;
        }

        async Task VerifyFinalSignatureAsync(int followUpTaskId, bool manual = false, int? expectedManagerId = null)
        {
            int? managerId = manual ? await ConfigureManagerAsync() : expectedManagerId;
            if (manual)
            {
                Assert.True((await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
                await VerifySendEscalationAsync(followUpTaskId, managerId!.Value);
            }
            var review = Value(await controller.GetTerminationFinalActSignature(contract.Id, default));
            Assert.NotNull(review.ReviewVersion);
            Assert.Null(review.SignedAtUtc);
            var preliminary = await db.ContractTerminationReconciliationSignatures.AsNoTracking().SingleAsync();
            var duplicate = new RecordContractTerminationFinalActSignature(review.ReviewVersion!, preliminary.CaseId,
                preliminary.SignedDocumentId, preliminary.SignedDocumentVersion, true);
            var usedFile = Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationFinalActSignature(contract.Id, duplicate, default)).Result);
            Assert.Contains("уже приложен к другому акту", JsonSerializer.SerializeToElement(usedFile.Value).GetProperty("message").GetString());
            var proof = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
            Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationFinalActSignature(contract.Id,
                duplicate with { CaseId = proof.ClientCaseId, DocumentId = proof.Id, DocumentVersion = proof.Version }, default)).Result);
            proof.ClientCase.ClientId = client.Id;
            proof.OriginalFileName = manual ? "signed-final-act.png" : "signed-final-act.pdf";
            proof.ContentType = manual ? "image/png" : "application/pdf";
            await db.SaveChangesAsync();
            var cases = Value(await controller.GetTerminationFinalActSignatureCases(contract.Id, review.ReviewVersion!, null, default));
            Assert.Contains(cases.Items, item => item.Id == proof.ClientCaseId);
            var input = duplicate with { CaseId = proof.ClientCaseId, DocumentId = proof.Id, DocumentVersion = proof.Version };
            Assert.IsType<BadRequestObjectResult>((await controller.RecordTerminationFinalActSignature(contract.Id,
                input with { ConfirmedSigned = false }, default)).Result);
            Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationFinalActSignature(contract.Id,
                input with { DocumentVersion = proof.Version + 1 }, default)).Result);
            var title = contract.Number;
            await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, title + "-changed"));
            Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationFinalActSignature(contract.Id, input, default)).Result);
            await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, title));
            var signed = Value(await controller.RecordTerminationFinalActSignature(contract.Id, input, default));
            Assert.NotNull(signed.SignedAtUtc);
            Assert.Null(signed.ReviewVersion);
            Assert.Equal(proof.Id, signed.Document?.Id);
            Assert.Equal(signed, Value(await controller.RecordTerminationFinalActSignature(contract.Id, input, default)));
            Assert.IsType<ConflictObjectResult>((await controller.GetTerminationFinalActEmailPreview(contract.Id, default)).Result);

            Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == followUpTaskId).Select(item => item.Status).SingleAsync());
            var sendControl = await db.ContractTerminationFinalActSendEscalations.AsNoTracking()
                .SingleOrDefaultAsync(item => item.ProcessId == draft.Id);
            if (sendControl is not null)
                Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == sendControl.ReviewTaskId)
                    .Select(item => item.Status).SingleAsync());
            Assert.False(await TerminationFinalActTasks.CanNotifySignatureAsync(db, followUpTaskId, actor, 7, DateTime.UtcNow.AddDays(8), default));
            var recorded = await db.ContractTerminationFinalActSignatures.AsNoTracking().SingleAsync();
            Assert.Equal(draft.Id, recorded.ProcessId);
            Assert.Equal(managerId.HasValue, signed.ManagerAssigned);
            if (managerId.HasValue)
            {
                var assigned = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == recorded.ReviewTaskId);
                Assert.Equal(managerId, assigned.AssigneeUserId);
                Assert.Equal(proof.ClientCaseId, assigned.ClientCaseId);
                var manager = new ContractsController(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
                {
                    ControllerContext = new ControllerContext
                    {
                        HttpContext = new DefaultHttpContext
                        {
                            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, managerId.Value.ToString())], "test")),
                        }
                    },
                };
                var managerView = Value(await manager.GetTerminationFinalActSignature(contract.Id, default));
                Assert.Equal(proof.Id, managerView.Document?.Id);
                Assert.Equal(assigned.Id, managerView.ReviewTaskId);
                Assert.IsType<ForbidResult>((await manager.RecordTerminationFinalActSignature(contract.Id, input, default)).Result);
            }
            Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_FINAL_ACT_SIGNED").ToArrayAsync());
            Assert.Equal(preliminary.SignedDocumentId, await db.ContractTerminationReconciliationSignatures.Select(item => item.SignedDocumentId).SingleAsync());
            var casesV2 = new CasesV2Controller(db, caseDocumentStorage: TerminationEvidenceTestData.Storage)
            {
                ControllerContext = controller.ControllerContext,
            };
            var casesV1 = new CasesV1Controller(db) { ControllerContext = controller.ControllerContext };
            var legacyCases = new CasesController(db) { ControllerContext = controller.ControllerContext };
            Assert.IsType<ConflictObjectResult>(await casesV2.DeleteDocument(proof.ClientCaseId, proof.Id, default));
            Assert.IsType<ConflictObjectResult>(await casesV2.Delete(proof.ClientCaseId, default));
            Assert.IsType<ConflictObjectResult>(await casesV1.Delete(proof.ClientCaseId, default));
            Assert.IsType<ConflictObjectResult>(await legacyCases.Delete(proof.ClientCaseId, default));
            await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() =>
                db.ClientCaseDocuments.Where(item => item.Id == proof.Id).ExecuteDeleteAsync());
            await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, title + "-later"));
            Assert.Equal(proof.Id, Value(await controller.GetTerminationFinalActSignature(contract.Id, default)).Document?.Id);
            await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, title));

            var sentPdf = await db.ContractTerminationFinalActDeliveries.AsNoTracking()
                .Where(item => item.State == ContractTerminationReconciliationEmail.Sent).Select(item => item.Pdf).SingleOrDefaultAsync();
            var storage = await VerifyPackageAsync(sentPdf, proof);
            if (manual)
            {
                var managerUser = await db.Users.AsNoTracking().SingleAsync(item => item.Id == managerId);
                var manager = PackageController(storage,
                    new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, managerUser.Id.ToString())], "test")));
                Assert.IsType<FileContentResult>(await manager.DownloadTerminationPackage(contract.Id, default));
                await db.ClientCases.Where(item => item.Id == confirmation.ClientCaseId || item.Id == preliminary.CaseId)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.ResponsibleUserId, managerUser.Id));
                await db.RolePermissions.Where(item => item.RoleId == managerUser.RoleId && item.Section == RolePermissionCatalog.Cases)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.ViewScope, DataVisibilityScope.Own));
                Assert.IsType<ConflictObjectResult>(await manager.DownloadTerminationPackage(contract.Id, default));
                await db.ClientCases.Where(item => item.Id == proof.ClientCaseId)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.ResponsibleUserId, managerUser.Id));
                Assert.IsType<FileContentResult>(await manager.DownloadTerminationPackage(contract.Id, default));

                var archive = PackageController(storage, principal);
                storage.MissingId = proof.Id;
                Assert.Equal(StatusCodes.Status503ServiceUnavailable,
                    Assert.IsType<ObjectResult>(await archive.DownloadTerminationPackage(contract.Id, default)).StatusCode);
                storage.MissingId = null;
                await db.ClientCaseDocuments.Where(item => item.Id == proof.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.SizeBytes, 32L * 1024 * 1024));
                Assert.IsType<ConflictObjectResult>(await archive.DownloadTerminationPackage(contract.Id, default));
                await db.ClientCaseDocuments.Where(item => item.Id == proof.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.SizeBytes, proof.SizeBytes)
                        .SetProperty(item => item.Version, proof.Version + 1));
                Assert.IsType<ConflictObjectResult>(await archive.DownloadTerminationPackage(contract.Id, default));
                await db.ClientCaseDocuments.Where(item => item.Id == proof.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, proof.Version));
            }
        }

        async Task VerifyFinalActEmailAsync(string expectedHtml, int? sendReviewerId, params string[] expectedLines)
        {
            var pending = await ReadFinalActTaskAsync();
            var process = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync(item => item.Id == draft.Id);
            var refundTime = await db.ContractTerminationRefunds.Where(item => item.ProcessId == draft.Id)
                .Select(item => item.ConfirmedAtUtc).SingleOrDefaultAsync();
            var creditTime = await db.ContractTerminationBalanceCredits.Where(item => item.ProcessId == draft.Id)
                .Select(item => (DateTime?)item.BalanceTransaction!.CreatedAt).SingleOrDefaultAsync();
            Assert.Equal(!process.FinalActSendDueAtUtc.HasValue,
                (await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
            var sendingTask = await ReadFinalActTaskAsync();
            Assert.Equal(pending.Id, sendingTask.Id);
            Assert.Equal("new", sendingTask.Status);
            Assert.Contains("atDue", sendingTask.RemindersJson);
            var settlement = new[] { process.CompletedAtUtc!.Value, refundTime ?? DateTime.MinValue, creditTime ?? DateTime.MinValue }.Max();
            Assert.Equal(AddWeekdays(settlement, 1), sendingTask.DueAt);
            Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_FINAL_ACT_SEND_ACTIVATED").ToArrayAsync());
            TaskJournalItem? sendControlTask = null;
            if (sendReviewerId is int reviewer)
            {
                sendControlTask = await VerifySendEscalationAsync(sendingTask.Id, reviewer);
                sendingTask = await ReadFinalActTaskAsync();
            }

            var mail = new RecordingMail();
            var outgoingPdf = new TestPdf();
            var preview = Value(await controller.GetTerminationFinalActEmailPreview(contract.Id, default));
            Assert.Equal(email, preview.Recipient);
            Assert.Null(preview.Delivery);
            var request = new SendContractTerminationFinalAct(Guid.NewGuid(), preview.Confirmation!);
            Assert.IsType<ConflictObjectResult>((await Send(request with { Confirmation = request.Confirmation + "x" })).Result);
            await db.Clients.Where(item => item.Id == client.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Email, "changed@example.test"));
            Assert.IsType<ConflictObjectResult>((await Send(request)).Result);
            await db.Clients.Where(item => item.Id == client.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.Email, email));
            Assert.Empty(mail.Deliveries);
            if (disposition == "refund")
            {
                var oldNumber = contract.Number;
                await db.Contracts.Where(item => item.Id == contract.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, oldNumber + "-changed"));
                Assert.IsType<ConflictObjectResult>((await Send(request)).Result);
                await db.Contracts.Where(item => item.Id == contract.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Number, oldNumber));
                Assert.Empty(mail.Deliveries);
                Assert.Empty(await db.ContractTerminationFinalActDeliveries.ToArrayAsync());
            }

            if (disposition == "refund")
            {
                mail.Submit = _ => Task.FromResult(false);
                var unavailable = Value(await Send(request));
                Assert.Equal("Unavailable", unavailable.State);
                Assert.Equal(unavailable, Value(await Send(request)));
                Assert.IsType<ConflictObjectResult>((await Send(request with { AttemptId = Guid.NewGuid() })).Result);
                Assert.False((await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
                Assert.Equal(sendingTask.Title, (await ReadFinalActTaskAsync()).Title);
                Assert.Equal(sendingTask.DueAt, (await ReadFinalActTaskAsync()).DueAt);
                Assert.NotNull(sendControlTask);
                Assert.True(await CanNotifySendAsync(sendControlTask!, sendReviewerId!.Value, TerminationFinalActTasks.SendEscalationReminder));
                await VerifyPackageAsync(sentPdf: null);
                var retry = Value(await controller.GetTerminationFinalActEmailPreview(contract.Id, default));
                Assert.Equal(unavailable, retry.Delivery);
                request = new(Guid.NewGuid(), retry.Confirmation!);
            }
            var uncertain = disposition == "split-balance";
            mail.Submit = async _ =>
            {
                var sending = Value(await controller.GetTerminationFinalActEmailPreview(contract.Id, default));
                Assert.Equal("Sending", sending.Delivery?.State);
                Assert.Null(sending.Confirmation);
                Assert.Equal("Sending", Value(await Send(request with { AttemptId = Guid.NewGuid() })).State);
                return true;
            };
            if (uncertain) mail.Submit = _ => throw new System.Net.Mail.SmtpException("Synthetic transport interruption");
            var delivered = Value(await Send(request));
            Assert.Equal(uncertain ? "Uncertain" : "Sent", delivered.State);
            Assert.Equal(delivered, Value(await Send(request with { AttemptId = Guid.NewGuid() })));
            var after = Value(await controller.GetTerminationFinalActEmailPreview(contract.Id, default));
            Assert.Equal(delivered, after.Delivery);
            Assert.Null(after.Confirmation);
            Assert.Equal(disposition == "refund" ? 2 : 1, mail.Deliveries.Count);
            var attachment = mail.Deliveries.Last();
            Assert.Equal(email, attachment.Recipient);
            Assert.Equal("application/pdf", attachment.ContentType);
            Assert.Contains("подпишите акт", attachment.Body);
            Assert.Equal(expectedHtml, outgoingPdf.Html);
            Assert.All(expectedLines, line => Assert.Contains(line, outgoingPdf.Html));
            var saved = await db.ContractTerminationFinalActDeliveries.AsNoTracking().SingleAsync();
            Assert.Equal(draft.Id, saved.ProcessId);
            Assert.Equal(attachment.Bytes, saved.Pdf);
            Assert.Equal(request.AttemptId, saved.AttemptId);
            Assert.Equal(mail.Deliveries.Count, await db.ObjectAuditEvents.CountAsync(item => item.Action == "TERM_FINAL_ACT_EMAIL_OUTCOME"));
            if (sendControlTask is not null)
                Assert.Equal(uncertain,
                    await CanNotifySendAsync(sendControlTask, sendReviewerId!.Value, TerminationFinalActTasks.SendEscalationReminder));
            Assert.Equal(!uncertain, (await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
            if (sendControlTask is not null)
                Assert.Equal(uncertain ? "new" : "done", await db.TaskJournalItems.Where(item => item.Id == sendControlTask.Id)
                    .Select(item => item.Status).SingleAsync());
            var current = await ReadFinalActTaskAsync();
            Assert.Equal(sendingTask.Id, current.Id);
            Assert.Equal(sendingTask.AssigneeUserId, current.AssigneeUserId);
            var checkedAt = saved.CheckedAtUtc!.Value;
            if (uncertain)
            {
                Assert.Equal(sendingTask.Title, current.Title);
                Assert.Equal(sendingTask.DueAt, current.DueAt);
                Assert.False(await TerminationFinalActTasks.CanNotifySignatureAsync(db, current.Id, actor, 3, checkedAt.AddDays(4), default));
            }
            else
            {
                Assert.Equal("Получить подписанный итоговый акт сверки", current.Title);
                Assert.Equal("waiting", current.Status);
                Assert.Equal("[]", current.RemindersJson);
                Assert.Equal(AddWeekdays(checkedAt, 5), current.DueAt);
                Assert.Equal(current.DueAt, await db.ContractTerminationFinalActDeliveries.Select(item => item.SignatureDueAtUtc).SingleAsync());
                Assert.False((await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
                Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_FINAL_ACT_SIGNATURE_WAITING").ToArrayAsync());
                foreach (var days in new[] { 3, 5, 7 })
                {
                    Assert.False(await TerminationFinalActTasks.CanNotifySignatureAsync(db, current.Id, actor,
                        days, checkedAt.AddDays(days).AddSeconds(-1), default));
                    Assert.True(await TerminationFinalActTasks.CanNotifySignatureAsync(db, current.Id, actor,
                        days, checkedAt.AddDays(days).AddSeconds(1), default));
                }
                if (disposition == "refund")
                {
                    var oldDeliveryDate = checkedAt.AddDays(-8);
                    await db.ContractTerminationFinalActDeliveries.Where(item => item.ProcessId == draft.Id)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.CheckedAtUtc, oldDeliveryDate));
                    var calls = await ReadReminderCallsAsync();
                    Assert.Contains((current.Id, TerminationFinalActTasks.SignatureReminderPrefix + "3d"), calls);
                    Assert.Contains((current.Id, TerminationFinalActTasks.SignatureReminderPrefix + "5d"), calls);
                    Assert.Contains((current.Id, TerminationFinalActTasks.SignatureReminderPrefix + "7d"), calls);
                    Assert.DoesNotContain((current.Id, "atDue"), calls);
                    await db.ContractTerminationFinalActDeliveries.Where(item => item.ProcessId == draft.Id)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.CheckedAtUtc, checkedAt));
                }
            }
            if (!uncertain)
            {
                var untouchedRenderer = new TestPdf();
                var file = disposition == "refund" || disposition.StartsWith("split-", StringComparison.Ordinal)
                    ? await controller.DownloadTerminationRefundReconciliation(contract.Id, untouchedRenderer, default)
                    : await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, untouchedRenderer, default);
                Assert.Equal(attachment.Bytes, Assert.IsType<FileContentResult>(file).FileContents);
                Assert.Empty(untouchedRenderer.Html);
            }
            if (disposition == "refund") await VerifyPackageAsync(attachment.Bytes);
            Assert.Empty(await db.ContractTerminationReconciliationEmails.ToArrayAsync());

            Task<ActionResult<ClientReconciliationEmailDeliveryDto>> Send(SendContractTerminationFinalAct input)
                => controller.SendTerminationFinalActEmail(contract.Id, input, outgoingPdf, mail, default);
        }

        Task<bool> CanNotifySendAsync(TaskJournalItem task, int recipient, string reminderKey)
            => TerminationFinalActTasks.CanNotifySendControlAsync(db, task.Id, recipient, reminderKey,
                FormattableString.Invariant($"task:{task.Id}:reminder:{reminderKey}:{task.DueAt:yyyyMMddHHmmss}"), DateTime.UtcNow, default);

        async Task<TaskJournalItem> VerifySendEscalationAsync(int taskId, int reviewerId)
        {
            var overdue = DateTime.UtcNow.AddDays(-8);
            await db.TaskJournalItems.Where(item => item.Id == taskId).ExecuteUpdateAsync(set => set.SetProperty(item => item.DueAt, overdue));
            var task = await ReadFinalActTaskAsync();
            var repeatKey = FormattableString.Invariant($"task:{taskId}:reminder:{TerminationFinalActTasks.SendRepeatReminder}:{task.DueAt:yyyyMMddHHmmss}");
            Assert.False(await TerminationFinalActTasks.CanNotifySendControlAsync(db, taskId, actor, TerminationFinalActTasks.SendRepeatReminder,
                repeatKey, task.DueAt.AddDays(3).AddSeconds(-1), default));
            Assert.True(await CanNotifySendAsync(task, actor, TerminationFinalActTasks.SendRepeatReminder));
            Assert.False(await CanNotifySendAsync(task, reviewerId, TerminationFinalActTasks.SendRepeatReminder));
            Assert.False((await TerminationFinalActTasks.SyncSendEscalationsAsync(db, task.DueAt.AddDays(7).AddSeconds(-1), 0, default)).Changed);
            Assert.Empty(await db.ContractTerminationFinalActSendEscalations.ToArrayAsync());
            var calls = await ReadReminderCallsAsync();
            Assert.Contains((taskId, TerminationFinalActTasks.SendRepeatReminder), calls);
            var escalation = await db.ContractTerminationFinalActSendEscalations.AsNoTracking().Include(item => item.ReviewTask).SingleAsync();
            Assert.Equal(taskId, escalation.SendTaskId);
            Assert.Equal(reviewerId, escalation.ReviewTask.AssigneeUserId);
            Assert.Equal(TaskClientBillingClassification.Internal, escalation.ReviewTask.ClientBillingClassification);
            Assert.Contains("риск претензий", escalation.ReviewTask.Description);
            Assert.Contains((escalation.ReviewTaskId, TerminationFinalActTasks.SendEscalationReminder), calls);
            Assert.True(await CanNotifySendAsync(escalation.ReviewTask, reviewerId, TerminationFinalActTasks.SendEscalationReminder));
            Assert.False((await TerminationFinalActTasks.SyncSendEscalationsAsync(db, DateTime.UtcNow, 0, default)).Changed);
            Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_FINAL_ACT_SEND_ESCALATED").ToArrayAsync());
            return escalation.ReviewTask;
        }

        async Task<TaskJournalItem> ReadFinalActTaskAsync()
        {
            var refundId = await db.ContractTerminationRefunds.Where(item => item.ProcessId == draft.Id)
                .Select(item => item.FollowUpTaskId).SingleOrDefaultAsync();
            var creditId = await db.ContractTerminationBalanceCredits.Where(item => item.ProcessId == draft.Id)
                .Select(item => item.FollowUpTaskId).SingleOrDefaultAsync();
            return await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == (creditId ?? refundId));
        }

        async Task<IReadOnlyList<(int TaskId, string ReminderKey)>> ReadReminderCallsAsync()
        {
            var recorder = new SystemJobsControllerTests.RecordingTaskReminderNotificationService();
            var serviceCollection = new ServiceCollection();
            serviceCollection.AddSingleton(db);
            serviceCollection.AddSingleton<INotificationService>(recorder);
            await using var scopedProvider = serviceCollection.BuildServiceProvider();
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Deployment:ValidationMarkerPath"] = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N")),
            }).Build();
            using var worker = new TaskJournalReminderNotificationService(scopedProvider.GetRequiredService<IServiceScopeFactory>(),
                configuration, NullLogger<TaskJournalReminderNotificationService>.Instance);
            Assert.True(await worker.RunOnceAsync() >= 0);
            return recorder.Reminders;
        }

        static DateTime AddWeekdays(DateTime start, int count)
        {
            while (count > 0)
            {
                start = start.AddDays(1);
                if (start.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday)) count--;
            }
            return start;
        }

        async Task<PackageStorage> VerifyPackageAsync(byte[]? sentPdf, ClientCaseDocument? signedFile = null)
        {
            var preliminary = await db.ContractTerminationReconciliationSignatures.AsNoTracking()
                .Select(item => item.SignedDocument).SingleAsync();
            var sizes = new Dictionary<long, long> { [preliminary.Id] = preliminary.SizeBytes, [confirmation.Id] = confirmation.SizeBytes };
            if (signedFile is not null) sizes.Add(signedFile.Id, signedFile.SizeBytes);
            var storage = new PackageStorage(sizes);
            var result = Assert.IsType<FileContentResult>(await PackageController(storage, principal).DownloadTerminationPackage(contract.Id, default));
            Assert.Equal("application/zip", result.ContentType);
            using var zip = new ZipArchive(new MemoryStream(result.FileContents), ZipArchiveMode.Read);
            Assert.NotNull(zip.GetEntry("03-Подписанный-акт-сверки.pdf"));
            var sent = zip.GetEntry("06-Итоговый-акт-сверки.pdf");
            if (sentPdf is null) Assert.Null(sent);
            else
            {
                await using var entry = Assert.IsType<ZipArchiveEntry>(sent).Open();
                using var bytes = new MemoryStream();
                await entry.CopyToAsync(bytes);
                Assert.Equal(sentPdf, bytes.ToArray());
            }
            var signed = zip.Entries.Where(item => item.Name.StartsWith("07-Подписанный-итоговый-акт-сверки", StringComparison.Ordinal));
            if (signedFile is null) Assert.Empty(signed);
            else
            {
                var entry = Assert.Single(signed);
                Assert.EndsWith(Path.GetExtension(signedFile.OriginalFileName), entry.Name);
                using var reader = new StreamReader(entry.Open());
                Assert.StartsWith(signedFile.OriginalFileName, await reader.ReadToEndAsync());
            }
            return storage;
        }

        ContractsController PackageController(PackageStorage storage, ClaimsPrincipal user)
            => new(db, new FormRequirementsService(db), new TestPdf(), productStorageReader: storage)
            {
                ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = user } },
            };

        async Task<BankStatementImportResultDto> Import(string purpose, decimal amount, string number, string key)
        {
            const string header = "Дата;Сумма;Контрагент;Назначение;Номер;Счёт плательщика;Счёт получателя\n";
            var bankDate = DateTime.UtcNow.Date.ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
            var data = Encoding.UTF8.GetBytes(header + FormattableString.Invariant(
                $"{bankDate};{-amount};{client.Name};{purpose};{number};{bank.BankAccountNumber};{recipientAccount}\n"));
            using var stream = new MemoryStream(data);
            return Value(await money.ImportBankStatement(new FormFile(stream, 0, data.Length, "file", key + ".csv"),
                default, company.Id, bank.Id));
        }

        async Task SplitAndClose(bool useOffset)
        {
            const decimal returned = 12_345.67m;
            const decimal remainder = 17_654.33m;
            var consent = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
            consent.ClientCase.ClientId = client.Id;
            consent.OriginalFileName = "split-consent.pdf";
            await db.SaveChangesAsync();
            Contract? target = null;
            Payment? destination = null;
            if (useOffset)
            {
                target = new Contract
                {
                    Number = "ПЕРЕПЛАТА-ЦЕЛЬ",
                    SellerCompanyId = company.Id,
                    Status = ContractStatus.Concluded,
                    Date = date,
                    ClientContracts = [new ClientContract { ClientId = client.Id }],
                };
                destination = new Payment
                {
                    Contract = target,
                    Invoice = new Invoice { Number = "ОСТАТОК-20000", Date = date },
                    Date = date,
                    Amount = 20_000m,
                    ClientId = client.Id,
                    SellerCompanyId = company.Id,
                    Type = PaymentType.Income,
                    DocumentKind = DocumentKind.Invoice,
                    Status = PaymentStatus.Pending,
                };
                db.Add(destination);
                await db.SaveChangesAsync();
                var offer = Value(await controller.GetTerminationRefund(contract.Id, default, returned, "20000")).Offer!;
                Assert.Equal(destination.Id, Assert.Single(offer.OffsetTargets!).InvoicePaymentId);
            }
            var split = new RequestTerminationRefundSplit(returned, consent.Id, consent.Version, true, target?.Id, destination?.Id);
            foreach (var invalid in new[] { split with { ConfirmedConsent = false }, split with { RefundAmount = 30_000m },
                         split with { RefundAmount = returned + 0.001m } })
                Assert.IsType<BadRequestObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
                    request with { Split = invalid }, default)).Result);
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
                request with { Split = split with { ConsentDocumentVersion = consent.Version + 1 } }, default)).Result);
            Assert.Empty(await db.ContractTerminationRefunds.ToArrayAsync());
            Assert.Empty(await db.ContractTerminationBalanceCredits.ToArrayAsync());

            var selected = Value(await controller.RequestRefundOnTermination(contract.Id, request with { Split = split }, default));
            Assert.Equal(returned, selected.Amount);
            Assert.Equal(remainder, selected.RemainderAmount);
            Assert.False(selected.RemainderPosted);
            Assert.Equal(selected, Value(await controller.RequestRefundOnTermination(contract.Id, request with { Split = split }, default)));
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
                request with { Split = split with { RefundAmount = returned + 1m } }, default)).Result);
            int? sendReviewerId = useOffset ? null : await ConfigureManagerAsync();
            var orderReview = sendReviewerId is int reviewManagerId
                ? await VerifyRefundOrderEscalationAsync(selected.PaymentOrder!.TaskId, reviewManagerId)
                : null;
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());
            var unexpected = await Import(selected.Purpose, 30_000m, "903", "split-wrong-amount");
            Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(unexpected.Operations).MatchStatus);
            var pdf = new TestPdf();
            BankStatementImportResultDto? debit = null;
            if (!useOffset)
            {
                debit = await Import(selected.Purpose, returned, "904", "split-refund");
                var pending = Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!;
                Assert.NotNull(pending.DebitOperationId);
                Assert.Null(pending.FollowUpTaskId);
                Assert.Null(pending.FinalBalance);
                Assert.IsType<ConflictObjectResult>(await controller.DownloadTerminationRefundReconciliation(contract.Id, pdf, default));

                // Stale consent must block closing, but must not trap a real booked refund.
                await db.ClientCaseDocuments.Where(item => item.Id == consent.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, consent.Version + 1));
                Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(contract.Id,
                    draft.Id, selected.DraftVersion!.Value, dateOnly, default)).Result);
                var remainingPlan = Value(await controller.GetTerminationBalanceCredit(contract.Id, default)).Offer!;
                Assert.Equal(remainder, remainingPlan.Amount);
                var updated = Value(await controller.PrepareTerminationBalanceCredit(contract.Id,
                    new(draft.Id, selected.DraftVersion.Value, remainingPlan.ReconciliationVersionId,
                        remainingPlan.SignatureExceptionId, remainingPlan.Version, consent.Id, consent.Version + 1, actor, true), default));
                selected = selected with { DraftVersion = updated.DraftVersion };
            }
            else
            {
                await db.Payments.Where(item => item.Id == destination!.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Amount, remainder - 1m));
                Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(contract.Id,
                    draft.Id, selected.DraftVersion!.Value, dateOnly, default)).Result);
                await db.Payments.Where(item => item.Id == destination!.Id)
                    .ExecuteUpdateAsync(set => set.SetProperty(item => item.Amount, 20_000m));
            }
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());
            Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
                contract.Id, draft.Id, selected.DraftVersion!.Value, dateOnly, default)).VersionId);
            termination.DraftVersion = selected.DraftVersion;
            termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
            var closed = Value(await controller.Terminate(contract.Id, termination, default));
            Assert.True(closed.HasTerminationRefund);
            Assert.True(closed.HasTerminationBalanceCredit);
            if (useOffset)
            {
                var pending = Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!;
                Assert.True(pending.RemainderPosted);
                Assert.Null(pending.DebitOperationId);
                Assert.Null(pending.FinalBalance);
                Assert.IsType<ConflictObjectResult>(await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, pdf, default));
                var waiting = await ReadFinalActTaskAsync();
                Assert.Equal("waiting", waiting.Status);
                Assert.Equal("[]", waiting.RemindersJson);
                var outdatedDeadline = DateTime.UtcNow.AddDays(-1);
                await db.TaskJournalItems.Where(item => item.Id == waiting.Id).ExecuteUpdateAsync(set => set
                    .SetProperty(item => item.DueAt, outdatedDeadline)
                    .SetProperty(item => item.RemindersJson, """["atDue"]"""));
                Assert.False((await TerminationFinalActTasks.SyncAsync(db, DateTime.UtcNow, 0, default)).Changed);
                Assert.DoesNotContain((waiting.Id, "atDue"), await ReadReminderCallsAsync());
                debit = await Import(selected.Purpose, returned, "904", "split-refund");
                Assert.Equal(remainder, await db.Payments.Where(item => item.Id == destination!.Id)
                    .Select(item => item.PaidAmount).SingleAsync());
            }
            Assert.Equal(MoneyOperationMatchStatus.Matched, Assert.Single(debit!.Operations).MatchStatus);
            var shown = Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!;
            var order = Assert.IsType<ContractTerminationRefundOrderDto>(shown.PaymentOrder);
            Assert.False(order.CanRecord);
            Assert.Null(order.Number);
            Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == order.TaskId)
                .Select(item => item.Status).SingleAsync());
            if (orderReview is not null)
            {
                Assert.Equal("done", await db.TaskJournalItems.Where(item => item.Id == orderReview.Id).Select(item => item.Status).SingleAsync());
                Assert.False(await CanNotifyOrderReviewAsync(orderReview, sendReviewerId!.Value));
            }
            Assert.IsType<ConflictObjectResult>((await controller.RecordTerminationRefundPaymentOrder(contract.Id,
                new(order.TaskId, "128", dateOnly), default)).Result);
            Assert.Equal(0m, shown.FinalBalance);
            Assert.Equal(remainder, shown.RemainderAmount);
            Assert.True(shown.RemainderPosted);
            Assert.Equal(useOffset, shown.RemainderIsOffset);
            Assert.Equal(debit.BatchId, (await Import(selected.Purpose, returned, "904", "split-refund")).BatchId);
            Assert.IsType<FileContentResult>(await controller.DownloadTerminationRefundReconciliation(contract.Id, pdf, default));
            Assert.Contains("Возврат по выписке", pdf.Html);
            Assert.Contains(useOffset ? "Зачёт переплаты по другому договору" : "Перенос на баланс клиента", pdf.Html);
            Assert.Contains("Расчёты завершены", pdf.Html);
            var otherPdf = new TestPdf();
            Assert.IsType<FileContentResult>(await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, otherPdf, default));
            Assert.Equal(pdf.Html, otherPdf.Html);
            var credit = await db.ContractTerminationBalanceCredits.AsNoTracking().SingleAsync();
            var bankRefund = await db.ContractTerminationRefunds.AsNoTracking().SingleAsync();
            Assert.Equal(credit.FollowUpTaskId, shown.FollowUpTaskId);
            Assert.NotNull(credit.FollowUpTaskId);
            Assert.Null(bankRefund.FollowUpTaskId);
            Assert.Single(await db.TaskJournalItems.Where(task => task.Title.Contains("итоговый акт сверки")).ToArrayAsync());
            Assert.Equal("done", await db.TaskJournalItems.Where(task => task.Id == selected.TaskId).Select(task => task.Status).SingleAsync());
            Assert.Equal(remainder, (await db.ClientBalanceTransactions.AsNoTracking().SingleAsync(
                row => row.Id == credit.BalanceTransactionId)).Amount);
            var archived = Value(await controller.GetTerminationReconciliationVersionSnapshot(
                contract.Id, termination.ReconciliationVersionId!.Value, draft.Id, default));
            Assert.Equal(-30_000m, archived.Balance);
            await VerifyFinalActEmailAsync(pdf.Html, sendReviewerId, "Возврат по выписке",
                useOffset ? "Зачёт переплаты по другому договору" : "Перенос на баланс клиента");
            await VerifyFinalSignatureAsync(shown.FollowUpTaskId!.Value, expectedManagerId: sendReviewerId);
        }

        async Task OffsetAndClose()
        {
            var target = new Contract
            {
                Number = "ЦЕЛЕВОЙ ДОГОВОР",
                SellerCompanyId = company.Id,
                Status = ContractStatus.Concluded,
                Date = date,
                ClientContracts = [new ClientContract { ClientId = client.Id }],
            };
            var document = new Invoice { Number = "ЦЕЛЬ-50", Date = date };
            var representative = NewPayment(50_000m, date, DocumentKind.Invoice);
            var first = NewPayment(18_000m, date.AddDays(2), DocumentKind.Payment);
            var second = NewPayment(32_000m, date.AddDays(5), DocumentKind.Payment);
            db.AddRange(target, representative, first, second);
            await db.SaveChangesAsync();
            var offer = Assert.IsType<ContractTerminationBalanceCreditOfferDto>(
                Value(await controller.GetTerminationBalanceCredit(contract.Id, default, "цель-50", true)).Offer);
            var offered = Assert.Single(offer.OffsetTargets);
            Assert.Equal(target.Id, offered.ContractId);
            Assert.Equal(representative.Id, offered.InvoicePaymentId);
            Assert.Equal(50_000m, offered.Outstanding);
            var request = new RequestTerminationBalanceCredit(draft.Id, version, offer.ReconciliationVersionId,
                offer.SignatureExceptionId, offer.Version, details.Id, details.Version, actor, true, target.Id, representative.Id);
            Assert.IsType<BadRequestObjectResult>((await controller.PrepareTerminationBalanceCredit(contract.Id,
                request with { ConfirmedConsent = false }, default)).Result);
            Assert.IsType<BadRequestObjectResult>((await controller.PrepareTerminationBalanceCredit(contract.Id,
                request with { TargetContractId = contract.Id }, default)).Result);
            Assert.IsType<ConflictObjectResult>((await controller.PrepareTerminationBalanceCredit(contract.Id,
                request with { TargetInvoicePaymentId = first.Id }, default)).Result);

            var selected = Value(await controller.PrepareTerminationBalanceCredit(contract.Id, request, default));
            Assert.Equal(target.Id, selected.TargetContractId);
            Assert.Equal(representative.Id, selected.TargetInvoicePaymentId);
            Assert.Equal(selected, Value(await controller.PrepareTerminationBalanceCredit(contract.Id, request, default)));
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());
            Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
                contract.Id, draft.Id, selected.DraftVersion, dateOnly, default)).VersionId);
            termination.DraftVersion = selected.DraftVersion;
            termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;

            await db.Payments.Where(payment => payment.Id == second.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(payment => payment.Amount, 5_000m));
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());
            Assert.Equal(ContractStatus.Concluded, await db.Contracts.AsNoTracking().Where(item => item.Id == contract.Id)
                .Select(item => item.Status).SingleAsync());
            await db.Payments.Where(payment => payment.Id == second.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(payment => payment.Amount, 32_000m));

            var closed = Value(await controller.Terminate(contract.Id, termination, default));
            Assert.True(closed.HasTerminationBalanceCredit);
            Assert.False(closed.HasTerminationRefund);
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
            var movements = await db.ClientBalanceTransactions.AsNoTracking().ToArrayAsync();
            Assert.Equal(3, movements.Length);
            var transferred = Assert.Single(movements, entry => entry.Type == ClientBalanceTransactionType.TerminationCredit);
            Assert.Equal(30_000m, transferred.Amount);
            Assert.Equal(18_000m, Assert.Single(movements, entry => entry.PaymentId == first.Id).Amount);
            Assert.Equal(12_000m, Assert.Single(movements, entry => entry.PaymentId == second.Id).Amount);
            Assert.All(movements, entry => Assert.Equal(company.Id, entry.SellerCompanyId));
            Assert.Empty(await db.MoneyOperations.ToArrayAsync());
            Assert.Equal(30_000m, await db.Payments.AsNoTracking().Where(item => item.Id == representative.Id)
                .Select(item => item.PaidAmount).SingleAsync());
            var ownerBalances = new ClientBalancesController(db) { ControllerContext = controller.ControllerContext };
            var balance = Assert.IsType<ClientBalanceSummaryDto>(Assert.IsType<OkObjectResult>(
                await ownerBalances.GetSummary(client.Id, default, representative.Id)).Value);
            Assert.Equal(0m, balance.Balance);

            var pdf = new TestPdf();
            Assert.IsType<FileContentResult>(await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, pdf, default));
            Assert.Contains("Зачёт переплаты по другому договору", pdf.Html);
            Assert.Contains("Расчёты завершены", pdf.Html);
            var targetAct = Value(await controller.GetTerminationReconciliation(target.Id, DateOnly.FromDateTime(DateTime.UtcNow), default));
            Assert.Equal(20_000m, targetAct.Balance);
            Assert.Equal(30_000m, targetAct.Rows.Where(item => item.Kind == "offsetApplied").Sum(item => item.Credit));
            Assert.DoesNotContain(targetAct.Rows, item => item.Kind is "receipt" or "payment");
            var archive = Value(await controller.GetTerminationReconciliationVersionSnapshot(
                contract.Id, termination.ReconciliationVersionId!.Value, draft.Id, default));
            Assert.Equal(-30_000m, archive.Balance);
            Assert.DoesNotContain(archive.Rows, item => item.Kind == "offsetTransfer");
            await VerifyFinalActEmailAsync(pdf.Html, null, "Зачёт переплаты по другому договору");

            Payment NewPayment(decimal amount, DateTime planned, DocumentKind kind) => new()
            {
                Contract = target,
                Invoice = document,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                Amount = amount,
                Date = planned,
                Account = document.Number,
                Type = PaymentType.Income,
                DocumentKind = kind,
                Status = PaymentStatus.Pending,
                SystemNotes = kind == DocumentKind.Payment ? InvoiceManagedPaymentRules.InstallmentPaymentMarker : string.Empty,
            };
        }

        async Task CreditBalanceAndClose()
        {
            var offer = Assert.IsType<ContractTerminationBalanceCreditOfferDto>(
                Value(await controller.GetTerminationBalanceCredit(contract.Id, default)).Offer);
            var request = new RequestTerminationBalanceCredit(draft.Id, version, offer.ReconciliationVersionId,
                offer.SignatureExceptionId, offer.Version, details.Id, details.Version, actor, true);
            Assert.Equal(30_000m, offer.Amount);
            Assert.IsType<BadRequestObjectResult>((await controller.PrepareTerminationBalanceCredit(contract.Id,
                request with { ConfirmedConsent = false }, default)).Result);
            Assert.IsType<ConflictObjectResult>((await controller.PrepareTerminationBalanceCredit(contract.Id,
                request with { ConsentDocumentVersion = details.Version + 1 }, default)).Result);
            var selected = Value(await controller.PrepareTerminationBalanceCredit(contract.Id, request, default));
            Assert.Equal(selected, Value(await controller.PrepareTerminationBalanceCredit(contract.Id, request, default)));
            Assert.Null(selected.BalanceTransactionId);
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());
            Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
                contract.Id, draft.Id, selected.DraftVersion, dateOnly, default)).VersionId);

            var changedConsentVersion = details.Version + 1;
            await db.ClientCaseDocuments.Where(item => item.Id == details.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(item => item.Version, changedConsentVersion));
            termination.DraftVersion = selected.DraftVersion;
            termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
            Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());

            var refreshed = Value(await controller.GetTerminationBalanceCredit(contract.Id, default));
            Assert.Null(refreshed.Receipt!.Consent);
            var next = Value(await controller.PrepareTerminationBalanceCredit(contract.Id, request with
            {
                DraftVersion = selected.DraftVersion,
                ConsentDocumentVersion = changedConsentVersion,
                Version = refreshed.Offer!.Version,
            }, default));
            var refundOffer = Value(await controller.GetTerminationRefund(contract.Id, default)).Offer!;
            Assert.True(refundOffer.HasBalanceCredit);
            Assert.IsType<ConflictObjectResult>((await controller.RequestRefundOnTermination(contract.Id,
                new(draft.Id, next.DraftVersion, refundOffer.ReconciliationVersionId, refundOffer.SignatureExceptionId,
                    refundOffer.Version, bank.Id, actor, details.Id, changedConsentVersion, client.Name, "40817810000000000022", null),
                default)).Result);

            termination.DraftVersion = next.DraftVersion;
            termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
            var closed = Value(await controller.Terminate(contract.Id, termination, default));
            Assert.True(closed.HasTerminationBalanceCredit);
            Assert.False(closed.HasTerminationRefund);
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
            var final = Value(await controller.GetTerminationBalanceCredit(contract.Id, default)).Receipt!;
            var ledger = Assert.Single(await db.ClientBalanceTransactions.AsNoTracking().ToArrayAsync());
            Assert.Equal(ledger.Id, final.BalanceTransactionId);
            Assert.Equal(30_000m, ledger.Amount);
            Assert.Equal(company.Id, ledger.SellerCompanyId);
            Assert.Equal(client.Id, ledger.ClientId);
            Assert.Equal(ClientBalanceTransactionType.TerminationCredit, ledger.Type);
            Assert.Equal(ClientBalanceDirection.Credit, ledger.Direction);
            Assert.NotNull(final.FollowUpTaskId);
            Assert.Empty(await db.MoneyOperations.ToArrayAsync());
            Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_BALANCE_CREDIT_POSTED").ToArrayAsync());

            var pdf = new TestPdf();
            var file = await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, pdf, default);
            Assert.True(file is FileContentResult, file is ObjectResult error ? JsonSerializer.Serialize(error.Value) : file.GetType().Name);
            Assert.Contains("Перенос на баланс клиента", pdf.Html);
            Assert.True(pdf.Html.Contains("Расчёты завершены", StringComparison.Ordinal), pdf.Html);
            var archive = Value(await controller.GetTerminationReconciliationVersionSnapshot(
                contract.Id, termination.ReconciliationVersionId!.Value, draft.Id, default));
            Assert.Equal(-30_000m, archive.Balance);
            Assert.DoesNotContain(archive.Rows, row => row.Kind == "creditTransfer");
            if (disposition == "balance-manual")
                await VerifyFinalSignatureAsync(final.FollowUpTaskId!.Value, manual: true);
            else
                await VerifyFinalActEmailAsync(pdf.Html, null, "Перенос на баланс клиента");

            var anotherCompany = new LegalEntity { ShortName = "Вторая синтетическая компания" };
            db.Add(anotherCompany);
            await db.SaveChangesAsync();
            db.SystemSettings.Add(new SystemSetting
            {
                Key = "legalEntities.mainCompanyIds",
                Value = JsonSerializer.Serialize(new[] { company.Id, anotherCompany.Id }),
            });
            var target = NewInvoice(company.Id, "Баланс-01");
            var otherTarget = NewInvoice(anotherCompany.Id, "Баланс-02");
            db.AddRange(target, otherTarget);
            await db.SaveChangesAsync();
            var balances = new ClientBalancesController(db) { ControllerContext = controller.ControllerContext };
            Assert.Equal(30_000m, Assert.IsType<ClientBalanceSummaryDto>(Assert.IsType<OkObjectResult>(
                await balances.GetSummary(client.Id, default, target.Id)).Value).Balance);
            Assert.Equal(0m, Assert.IsType<ClientBalanceSummaryDto>(Assert.IsType<OkObjectResult>(
                await balances.GetSummary(client.Id, default, otherTarget.Id)).Value).Balance);
            Assert.IsType<BadRequestObjectResult>(await balances.ApplyCredit(client.Id,
                new() { PaymentId = otherTarget.Id, Amount = 5_000m, RequestId = Guid.NewGuid() }, default));
            var apply = new ApplyClientBalanceRequest { PaymentId = target.Id, RequestId = Guid.NewGuid(), Amount = 5_000m };
            var applied = Assert.IsType<BalanceApplicationResultDto>(Assert.IsType<OkObjectResult>(
                await balances.ApplyCredit(client.Id, apply, default)).Value);
            Assert.Equal(5_000m, applied.AppliedAmount);
            Assert.Equal(25_000m, applied.Balance);

            Payment NewInvoice(int seller, string number) => new()
            {
                Invoice = new Invoice { Number = number, Date = date },
                ClientId = client.Id,
                SellerCompanyId = seller,
                Amount = 10_000m,
                Date = date,
                Account = number,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Invoice,
                Status = PaymentStatus.Pending,
            };
        }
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
