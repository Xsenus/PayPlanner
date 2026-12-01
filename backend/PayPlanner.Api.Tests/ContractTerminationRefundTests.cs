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
using RecordingMail = PayPlanner.Api.Tests.ContractTerminationReconciliationEmailTests.RecordingMail;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationRefundTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "refund")]
    [InlineData(true, "refund")]
    [InlineData(false, "balance")]
    [InlineData(true, "balance")]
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
        if (disposition == "balance")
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
        Assert.Empty(await db.MoneyOperations.ToArrayAsync());

        Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, receipt.DraftVersion.Value, dateOnly, default)).VersionId);
        termination.DraftVersion = receipt.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
        Assert.True(Value(await controller.Terminate(contract.Id, termination, default)).HasTerminationRefund);
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationFinalActEmailPreview(contract.Id, default)).Result);

        var wrong = await Import(receipt.Purpose, 29_999m, "900", "test-before-confirm");
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(wrong.Operations).MatchStatus);
        Assert.Null(Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt?.DebitOperationId);

        var debit = await Import(receipt.Purpose, 30_000m, "901", "test-confirm");
        var matched = Assert.Single(debit.Operations);
        var importedDebit = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == matched.Id);
        Assert.True(matched.MatchStatus == MoneyOperationMatchStatus.Matched, importedDebit.MatchComment);
        Assert.Equal("Возврат по расторжению подтверждён банковской выпиской.", importedDebit.MatchComment);
        var bookedRefund = await db.ContractTerminationRefunds.AsNoTracking().SingleAsync();
        Assert.Equal(matched.Id, bookedRefund.DebitOperationId);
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
        await VerifyFinalActEmailAsync(pdf.Html, "Возврат по выписке");

        async Task VerifyFinalActEmailAsync(string expectedHtml, params string[] expectedLines)
        {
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
            if (!uncertain)
            {
                var untouchedRenderer = new TestPdf();
                var file = disposition == "refund" || disposition.StartsWith("split-", StringComparison.Ordinal)
                    ? await controller.DownloadTerminationRefundReconciliation(contract.Id, untouchedRenderer, default)
                    : await controller.DownloadTerminationBalanceCreditReconciliation(contract.Id, untouchedRenderer, default);
                Assert.Equal(attachment.Bytes, Assert.IsType<FileContentResult>(file).FileContents);
                Assert.Empty(untouchedRenderer.Html);
            }
            Assert.Empty(await db.ContractTerminationReconciliationEmails.ToArrayAsync());

            Task<ActionResult<ClientReconciliationEmailDeliveryDto>> Send(SendContractTerminationFinalAct input)
                => controller.SendTerminationFinalActEmail(contract.Id, input, outgoingPdf, mail, default);
        }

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
                debit = await Import(selected.Purpose, returned, "904", "split-refund");
                Assert.Equal(remainder, await db.Payments.Where(item => item.Id == destination!.Id)
                    .Select(item => item.PaidAmount).SingleAsync());
            }
            Assert.Equal(MoneyOperationMatchStatus.Matched, Assert.Single(debit!.Operations).MatchStatus);
            var shown = Value(await controller.GetTerminationRefund(contract.Id, default)).Receipt!;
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
            await VerifyFinalActEmailAsync(pdf.Html, "Возврат по выписке",
                useOffset ? "Зачёт переплаты по другому договору" : "Перенос на баланс клиента");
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
            await VerifyFinalActEmailAsync(pdf.Html, "Зачёт переплаты по другому договору");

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
            await VerifyFinalActEmailAsync(pdf.Html, "Перенос на баланс клиента");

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
