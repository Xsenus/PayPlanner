using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationDebtTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "keep")]
    [InlineData(false, "shortfall")]
    [InlineData(false, "excess")]
    [InlineData(false, "replace-exact")]
    [InlineData(false, "reconsider")]
    [InlineData(false, "replace-excess")]
    [InlineData(false, "replace-shortfall")]
    [InlineData(true, "keep")]
    [InlineData(true, "shortfall")]
    [InlineData(true, "excess")]
    [InlineData(true, "replace-exact")]
    [InlineData(true, "reconsider")]
    [InlineData(true, "replace-excess")]
    [InlineData(true, "replace-shortfall")]
    public async Task UsesOnlyCollectibleBalancesAndRetainsExactScheduleThroughClosing(bool postgres, string scenario)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actor = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor);
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var client = new Client { Name = "Синтетический клиент", IsActive = true };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var date = new DateTime(2026, 5, 20);
        var day = DateOnly.FromDateTime(date);
        var contract = new Contract
        {
            Number = "ДОЛГ-ТЕСТ",
            Date = date.AddDays(-19),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        confirmation.ClientCase.ClientId = client.Id;
        var amount = scenario switch { "shortfall" => 50_000m, "excess" => 120_000m, _ => 100_000m };
        var replacing = scenario is "replace-excess" or "replace-shortfall" or "replace-exact";
        var expectedOutstanding = scenario switch { "replace-excess" => 80_000m, "replace-shortfall" => 50_000m, _ => amount - 40_000m };
        var invoice = new Invoice { Number = "ДОЛГ-01", Date = date.AddDays(-15) };
        var head = new Payment
        {
            Invoice = invoice,
            ContractId = contract.Id,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Amount = amount,
            Date = invoice.Date,
            Status = PaymentStatus.Processing,
            PaidAmount = 40_000m,
            PaidDate = date.AddDays(-5),
        };
        var paid = new Payment
        {
            Invoice = invoice,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            Amount = 40_000m,
            PaidAmount = 40_000m,
            Status = PaymentStatus.Completed,
            IsPaid = true,
            Date = date.AddDays(-5),
            PaidDate = date.AddDays(-5),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var pending = new Payment
        {
            Invoice = invoice,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            Amount = replacing ? 30_000m : expectedOutstanding,
            Status = PaymentStatus.Pending,
            Date = date.AddDays(10),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        db.AddRange(head, paid, pending);
        Payment? secondPending = null;
        if (replacing)
        {
            secondPending = new Payment
            {
                Invoice = invoice,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Amount = expectedOutstanding - pending.Amount,
                Status = PaymentStatus.Pending,
                Date = date.AddDays(20),
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            };
            db.Payments.Add(secondPending);
        }
        await db.SaveChangesAsync();
        db.Set<PaymentResponsible>().Add(new() { PaymentId = pending.Id, UserId = actor });
        if (replacing || scenario is "keep" or "shortfall" or "reconsider")
        {
            var act = new Act
            {
                Number = "ДОЛГ-АКТ",
                Date = date,
                Amount = scenario == "shortfall" ? 100_000m - amount : amount,
                InvoiceId = scenario == "shortfall" ? null : head.Id,
                ClientId = client.Id,
                SellerCompanyId = company.Id,
                Status = ActStatus.Signed,
                WorkflowStatus = ActWorkflowStatus.Signed,
                ContractActs = { new() { ContractId = contract.Id } },
            };
            db.Acts.Add(act);
        }
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "test")),
                },
            },
        };
        if (scenario == "replace-exact")
        {
            db.ChangeTracker.Clear();
            using var initialMonitor = new PaymentStatusUpdater(new BorrowedScopes(db), NullLogger<PaymentStatusUpdater>.Instance);
            Assert.True(await initialMonitor.RunOnceAsync() > 0);
            await AssertReminderEligibilityAsync(db, [pending.Id, secondPending!.Id], expected: true);
        }

        var check = Value(await controller.GetTerminationCheck(contract.Id, default));
        var termination = new TerminateContractRequest
        {
            ExpectedVersion = check.Version,
            TerminationDate = date,
            Terms = "Условия расторжения согласованы",
            FinancialTerms = "Оплатить подтверждённый остаток по действующим срокам",
            ConfirmationDocumentId = confirmation.Id,
        };
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = termination.Terms,
            FinancialTerms = termination.FinancialTerms,
            ConfirmationDocumentId = confirmation.Id,
            ReviewedVersion = check.Version,
            InstallmentDecisions = scenario == "replace-exact"
                ? [new(head.Id, ContractTerminationInstallmentDecision.CancelRemaining)] : null,
        }, default));
        var work = Value(await controller.GetTerminationWork(contract.Id, draft.Id, draft.Version, default));
        CalculateContractTerminationWorkRequest Calculation(string? reviewed = null) => new()
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            Version = work.Version,
            Mode = "selected",
            DecisionNote = "Подтверждённый объём",
            Lines = [new() { Description = "Работы", Rate = 100_000m }],
            ResultVersion = reviewed,
        };
        var preview = Value(await controller.CalculateTerminationWork(contract.Id, Calculation(), default));
        var reviewed = Value(await controller.CalculateTerminationWork(contract.Id, Calculation(preview.ResultVersion), default));
        var version = reviewed.DraftVersion!.Value;
        var unsignedDebt = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default));
        Assert.Equal(60_000m, unsignedDebt.Debt);
        Assert.Equal(expectedOutstanding, unsignedDebt.Outstanding);
        Assert.Equal(Math.Max(0m, 60_000m - expectedOutstanding), unsignedDebt.Shortfall);
        Assert.Equal(Math.Max(0m, expectedOutstanding - 60_000m), unsignedDebt.Excess);
        Assert.Null(unsignedDebt.Version);
        Assert.Null(unsignedDebt.ScheduleOffer);
        Assert.Equal(replacing ? 3 : 2, Assert.Single(unsignedDebt.Invoices).Installments.Count);
        if (secondPending is not null)
        {
            await AssertScheduleReplacementAsync(db, controller, contract, head, paid, [pending, secondPending], draft,
                version, termination, day, expectedOutstanding, actor);
            return;
        }
        if (scenario is not ("keep" or "reconsider")) return;

        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, termination);
        var candidate = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default));
        Assert.NotNull(candidate.Version);
        var readiness = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, version, day, default)).Result);
        Assert.Contains("Подтвердите, какие действующие", readiness.Value!.ToString());
        var keep = new KeepContractTerminationDebtRequest(draft.Id, version, termination.ReconciliationVersionId!.Value, null, candidate.Version!);
        Assert.IsType<ConflictObjectResult>((await controller.KeepTerminationDebt(contract.Id, keep with { Version = work.Version }, default)).Result);
        var first = Value(await controller.KeepTerminationDebt(contract.Id, keep, default));
        var replay = Value(await controller.KeepTerminationDebt(contract.Id, keep, default));
        Assert.Equal(JsonSerializer.Serialize(first), JsonSerializer.Serialize(replay));
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_RECEIVABLES_KEPT").ToArrayAsync());

        if (scenario == "reconsider")
        {
            async Task<ContractTerminationDraftDto> ChangePlan(Guid currentVersion, string action)
            {
                var current = Value(await controller.GetTerminationCheck(contract.Id, default));
                return Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
                {
                    DraftId = draft.Id,
                    DraftVersion = currentVersion,
                    TerminationDate = date,
                    Terms = termination.Terms,
                    FinancialTerms = termination.FinancialTerms,
                    ReviewedVersion = current.Version,
                    InstallmentDecisions = [new(head.Id, action)],
                }, default));
            }

            var changedDraft = await ChangePlan(first.DraftVersion!.Value, ContractTerminationInstallmentDecision.CancelRemaining);
            var decision = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, changedDraft.Version, default));
            Assert.Null(decision.ConfirmedAtUtc);
            Assert.Null(decision.Version);
            Assert.NotNull(decision.ScheduleOffer);
            Assert.Contains("черновик", decision.Message);
            Assert.IsType<ConflictObjectResult>((await controller.KeepTerminationDebt(contract.Id, keep, default)).Result);
            Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
                contract.Id, draft.Id, changedDraft.Version, day, default)).Result);
            termination.DraftVersion = changedDraft.Version;
            termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
            Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
            Assert.Empty(await db.TerminationScheduleReplacements.AsNoTracking().ToArrayAsync());
            Assert.Equal(PaymentStatus.Pending, await db.Payments.Where(item => item.Id == pending.Id).Select(item => item.Status).SingleAsync());

            var restored = await ChangePlan(changedDraft.Version, ContractTerminationInstallmentDecision.KeepActive);
            var offer = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, restored.Version, default));
            Assert.Null(offer.ConfirmedAtUtc);
            Assert.NotNull(offer.Version);
            var accepted = Value(await controller.KeepTerminationDebt(contract.Id,
                keep with { DraftVersion = restored.Version, Version = offer.Version! }, default));
            Assert.True(Value(await controller.GetTerminationReconciliationReadiness(
                contract.Id, draft.Id, accepted.DraftVersion!.Value, day, default)).InstallmentDebtConfirmed);
            return;
        }

        var changedPayment = await db.Payments.SingleAsync(item => item.Id == pending.Id);
        changedPayment.Date = date.AddDays(15);
        changedPayment.PlannedDate = changedPayment.Date;
        await db.SaveChangesAsync();
        var changed = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, first.DraftVersion!.Value, default));
        Assert.Null(changed.ConfirmedAtUtc);
        Assert.NotNull(changed.Version);
        Assert.IsType<ConflictObjectResult>((await controller.KeepTerminationDebt(contract.Id, keep, default)).Result);
        var second = Value(await controller.KeepTerminationDebt(contract.Id,
            keep with { DraftVersion = first.DraftVersion.Value, Version = changed.Version! }, default));
        Assert.NotNull(second.ConfirmedAtUtc);
        var finalReadiness = Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, second.DraftVersion!.Value, day, default));
        Assert.Equal(termination.ReconciliationVersionId, finalReadiness.VersionId);
        Assert.True(finalReadiness.InstallmentDebtConfirmed);

        termination.DraftVersion = second.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
        // A sent act still covers the work and keeps the exact same reconciliation amount,
        // but no longer satisfies the signature rule even after a successful readiness check.
        var serviceAct = db.Acts.Where(item => item.InvoiceId == head.Id);
        await serviceAct.ExecuteUpdateAsync(update => update.SetProperty(item => item.Status, ActStatus.Transferred)
            .SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.OnSigning));
        var unsigned = Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, termination, default)).Result);
        Assert.Contains("подпись клиента", unsigned.Value!.ToString());
        var noLongerReady = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, second.DraftVersion.Value, day, default)).Result);
        Assert.Equal(unsigned.Value.ToString(), noLongerReady.Value!.ToString());
        Assert.Null((await db.ContractTerminationProcesses.AsNoTracking().SingleAsync()).CompletedAtUtc);
        await serviceAct.ExecuteUpdateAsync(update => update.SetProperty(item => item.Status, ActStatus.Signed)
            .SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.Signed));
        Assert.Equal(ContractStatus.Terminated, Value(await controller.Terminate(contract.Id, termination, default)).Status);
        var retained = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == pending.Id);
        Assert.Equal(PaymentStatus.Pending, retained.Status);
        Assert.Equal(60_000m, retained.Amount);
        Assert.Equal(date.AddDays(15), retained.Date);
        Assert.Equal(3, await db.Payments.CountAsync());

        db.ChangeTracker.Clear();
        using var monitor = new PaymentStatusUpdater(new BorrowedScopes(db), NullLogger<PaymentStatusUpdater>.Instance);
        Assert.True(await monitor.RunOnceAsync() > 0);
        Assert.Equal(PaymentStatus.Overdue, await db.Payments.Where(item => item.Id == pending.Id).Select(item => item.Status).SingleAsync());
        Assert.Single(await db.PaymentOverdueNotificationOutboxes.AsNoTracking().Where(item => item.PaymentId == pending.Id).ToArrayAsync());
        Assert.Equal(actor, await db.Set<PaymentResponsible>().Where(item => item.PaymentId == pending.Id).Select(item => item.UserId).SingleAsync());
    }

    private static async Task AssertReminderEligibilityAsync(PaymentContext db, int[] paymentIds, bool expected)
    {
        var entries = await db.PaymentOverdueNotificationOutboxes.AsNoTracking()
            .Where(item => paymentIds.Contains(item.PaymentId)).ToArrayAsync();
        Assert.Equal(paymentIds.Order(), entries.Select(item => item.PaymentId).Order());
        foreach (var entry in entries)
        {
            Assert.Equal(expected, await PaymentOverdueNotificationQueue.CurrentPayments(db, entry).AnyAsync());
            var source = new PaymentOverdueMaxDelivery.Source(entry.PaymentId, entry.TransitionToken);
            var delivery = await PaymentOverdueMaxDelivery.CheckAsync(db, 0, source, default);
            Assert.False(delivery.Paused);
            Assert.Equal(expected, delivery.Current);
        }
    }

    private static async Task AssertScheduleReplacementAsync(PaymentContext db, ContractsController controller, Contract contract,
        Payment head, Payment paid, Payment[] old, ContractTerminationDraftDto draft, Guid version, TerminateContractRequest termination,
        DateOnly cutoff, decimal oldOutstanding, int actor)
    {
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, termination);
        var candidate = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default));
        var offer = Assert.IsType<ContractTerminationScheduleOfferDto>(candidate.ScheduleOffer);
        Assert.Equal(oldOutstanding, offer.OldOutstanding);
        Assert.Equal(old.Length, offer.UnpaidCount);
        Assert.Equal(60_000m, offer.Amount);
        Assert.Equal(head.Id, offer.InvoicePaymentId);
        Assert.Null(candidate.Version);
        Assert.Null(candidate.RemainderOffer);
        var before = Value(await controller.GetTerminationReconciliation(contract.Id, cutoff, default));
        var originalDates = old.Select(item => item.Date).Order().ToArray();

        var request = new ReplaceTerminationScheduleRequest(draft.Id, version, candidate.ReconciliationVersionId!.Value,
            candidate.SignatureExceptionId, offer.Version, offer.EarliestDueDate.AddDays(7));
        Assert.IsType<BadRequestObjectResult>((await controller.ReplaceTerminationSchedule(contract.Id,
            request with { DueDate = offer.EarliestDueDate.AddDays(-1) }, default)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.ReplaceTerminationSchedule(contract.Id,
            request with { Version = before.ReviewVersion! }, default)).Result);
        Assert.Empty(await db.TerminationScheduleReplacements.AsNoTracking().ToArrayAsync());

        var receipt = Value(await controller.ReplaceTerminationSchedule(contract.Id, request, default));
        var replay = Value(await controller.ReplaceTerminationSchedule(contract.Id, request, default));
        Assert.Equal(JsonSerializer.Serialize(receipt), JsonSerializer.Serialize(replay));
        Assert.IsType<ConflictObjectResult>((await controller.ReplaceTerminationSchedule(contract.Id,
            request with { DueDate = request.DueDate.AddDays(1) }, default)).Result);
        Assert.Equal(60_000m, receipt.Amount);
        Assert.NotEqual(version, receipt.DraftVersion);
        Assert.Equal(old.Select(item => item.Id).Order(), receipt.RetiredPaymentIds);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_PAYMENT_SCHEDULE_REPLACED").ToArrayAsync());

        var retiredIds = receipt.RetiredPaymentIds.ToArray();
        var retired = await db.Payments.AsNoTracking().Where(item => retiredIds.Contains(item.Id)).OrderBy(item => item.Id).ToArrayAsync();
        Assert.Equal(oldOutstanding, retired.Sum(item => item.Amount));
        Assert.Equal(originalDates, retired.Select(item => item.Date).Order());
        Assert.All(retired, row =>
        {
            Assert.Equal(PaymentStatus.Cancelled, row.Status);
            Assert.Equal(0m, row.PaidAmount);
            Assert.Contains("Расторжение договора №" + contract.Number, row.InvoiceCancelledReason ?? string.Empty);
        });
        if (draft.InstallmentDecisions?.Any() == true)
            await AssertReminderEligibilityAsync(db, retiredIds, expected: false);
        var newPayment = await db.Payments.AsNoTracking().Include(item => item.Responsibles).SingleAsync(item => item.Id == receipt.PaymentId);
        Assert.Equal(head.InvoiceId, newPayment.InvoiceId);
        Assert.Equal(PaymentStatus.Pending, newPayment.Status);
        Assert.Equal(request.DueDate, DateOnly.FromDateTime(newPayment.Date));
        Assert.Equal(actor, Assert.Single(newPayment.Responsibles).UserId);
        var after = Value(await controller.GetTerminationReconciliation(contract.Id, cutoff, default));
        var current = Value(await controller.GetTerminationReconciliation(contract.Id, offer.EarliestDueDate, default));
        Assert.Equal(JsonSerializer.Serialize(before.Rows), JsonSerializer.Serialize(after.Rows));
        Assert.Equal(JsonSerializer.Serialize(before.Rows), JsonSerializer.Serialize(current.Rows));
        Assert.Equal(60_000m, current.Balance);
        Assert.Equal(0m, current.Adjustments);
        var applied = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, receipt.DraftVersion!.Value, default));
        Assert.Equal(60_000m, applied.Outstanding);
        Assert.NotNull(applied.ConfirmedAtUtc);
        Assert.Null(applied.ScheduleOffer);
        Assert.Equal(receipt.PaymentId, applied.ScheduleReplacement?.PaymentId);
        var finalReadiness = Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, receipt.DraftVersion.Value, cutoff, default));
        Assert.Equal(termination.ReconciliationVersionId, finalReadiness.VersionId);
        Assert.True(finalReadiness.InstallmentDebtConfirmed);

        var invoices = new InvoicesController(db, null!, new FormRequirementsService(db)) { ControllerContext = controller.ControllerContext };
        var invoice = Value(await invoices.GetById(head.Id, default));
        Assert.Equal(60_000m, invoice.OutstandingAmount);
        Assert.Equal(100_000m, invoice.Amount);
        Assert.IsType<ConflictObjectResult>(await invoices.Delete(head.Id, default));
        termination.DraftVersion = receipt.DraftVersion;
        var refreshed = Value(await controller.GetTerminationCheck(contract.Id, default));
        Assert.False(refreshed.Draft!.InstallmentDecisionsNeedReview);
        Assert.Null(refreshed.Draft.InstallmentDecisions);
        termination.ExpectedVersion = refreshed.Version;
        Assert.Equal(ContractStatus.Terminated, Value(await controller.Terminate(contract.Id, termination, default)).Status);

        var movement = new MoneyOperation
        {
            Amount = receipt.Amount,
            Currency = "RUB",
            AccountingType = MoneyOperationAccountingType.Fact,
            Direction = MoneyOperationDirection.Income,
            Source = MoneyOperationSource.Bank,
            Date = offer.EarliestDueDate.ToDateTime(TimeOnly.MinValue),
            MoneyAccount = new MoneyAccount { Name = "Синтетический расчётный счёт", CompanyId = head.SellerCompanyId },
        };
        db.MoneyOperations.Add(movement);
        await db.SaveChangesAsync();
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await MoneyOperationInvoiceAllocationService.ApplyAsync(db, movement, head.InvoiceId!.Value);
            await transaction.CommitAsync();
        }
        Assert.Equal(40_000m, await db.Payments.Where(item => item.Id == paid.Id).Select(item => item.PaidAmount).SingleAsync());
        Assert.Equal(60_000m, await db.Payments.Where(item => item.Id == receipt.PaymentId).Select(item => item.PaidAmount).SingleAsync());
        Assert.Equal(0m, Value(await invoices.GetById(head.Id, default)).OutstandingAmount);
        Assert.Equal(2, await db.TerminationRetiredInstallments.CountAsync());
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task RemainderInvoiceCollectsExistingActWithoutChangingSignedReconciliation(bool postgres, bool organization)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actor = 503;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor);
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var client = organization ? null : new Client { Name = "Синтетический клиент", IsActive = true };
        var entity = organization ? new LegalEntity { ShortName = "Синтетический покупатель" } : null;
        db.Add(company);
        if (client is not null) db.Add(client);
        if (entity is not null) db.Add(entity);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var date = new DateTime(2026, 5, 20);
        var cutOff = DateOnly.FromDateTime(date);
        var contract = new Contract
        {
            Number = "ОСТАТОК-ТЕСТ",
            Date = date.AddDays(-19),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
        };
        if (client is not null) contract.ClientContracts.Add(new() { ClientId = client.Id });
        if (entity is not null) contract.LegalEntityContracts.Add(new() { LegalEntityId = entity.Id });
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var confirmation = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        confirmation.ClientCase.ClientId = client?.Id;
        confirmation.ClientCase.LegalEntityId = entity?.Id;
        var basis = new Act
        {
            Number = "АКТ-01",
            Date = date,
            Amount = 100_000m,
            ClientId = client?.Id,
            LegalEntityId = entity?.Id,
            SellerCompanyId = company.Id,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            ContractActs = { new() { ContractId = contract.Id } },
            LineItems = { new() { Name = "Работы", Quantity = 1m, Price = 100_000m, VatRate = "none" } },
        };
        var advance = new Payment
        {
            ContractId = contract.Id,
            ClientId = client?.Id,
            LegalEntityId = entity?.Id,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
            Amount = 40_000m,
            PaidAmount = 40_000m,
            Status = PaymentStatus.Completed,
            IsPaid = true,
            Date = date.AddDays(-5),
            PaidDate = date.AddDays(-5),
        };
        db.AddRange(basis, advance);
        await db.SaveChangesAsync();

        var principal = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "test"));
        var controller = new ContractsController(db, new FormRequirementsService(db), caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = principal } },
        };
        var termination = new TerminateContractRequest
        {
            ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version,
            TerminationDate = date,
            Terms = "Согласовано",
            FinancialTerms = "Оплата по акту",
            ConfirmationDocumentId = confirmation.Id,
        };
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = termination.Terms,
            FinancialTerms = termination.FinancialTerms,
            ConfirmationDocumentId = confirmation.Id,
            ReviewedVersion = termination.ExpectedVersion,
        }, default));
        var source = Value(await controller.GetTerminationWork(contract.Id, draft.Id, draft.Version, default));
        CalculateContractTerminationWorkRequest Calculate(string? resultVersion = null) => new()
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            Version = source.Version,
            Mode = "selected",
            DecisionNote = "Подтверждённый объём",
            Lines = [new() { Description = "Работы", Rate = 100_000m }],
            ResultVersion = resultVersion,
        };
        var preview = Value(await controller.CalculateTerminationWork(contract.Id, Calculate(), default));
        var version = Value(await controller.CalculateTerminationWork(contract.Id, Calculate(preview.ResultVersion), default)).DraftVersion!.Value;
        Assert.Null(Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default)).RemainderOffer);
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, termination);

        var before = Value(await controller.GetTerminationReconciliation(contract.Id, cutOff, default));
        var plan = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default));
        var offer = Assert.IsType<ContractTerminationRemainderOfferDto>(plan.RemainderOffer);
        Assert.Equal(60_000m, plan.ReconciliationBalance);
        Assert.Equal(60_000m, offer.Amount);
        Assert.Equal(basis.Id, offer.BasisActId);
        var request = new CreateTerminationRemainderInvoiceRequest(draft.Id, version, plan.ReconciliationVersionId!.Value,
            plan.SignatureExceptionId, offer.Version, offer.IssueDate.AddDays(7));
        Assert.IsType<BadRequestObjectResult>((await controller.CreateTerminationRemainderInvoice(contract.Id,
            request with { DueDate = offer.IssueDate.AddDays(-1) }, default)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationRemainderInvoice(contract.Id,
            request with { Version = source.Version }, default)).Result);
        Assert.Empty(await db.TerminationRemainderInvoices.ToArrayAsync());

        var invoice = Value(await controller.CreateTerminationRemainderInvoice(contract.Id, request, default));
        Assert.Equal(invoice, Value(await controller.CreateTerminationRemainderInvoice(contract.Id, request, default)));
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationRemainderInvoice(contract.Id,
            request with { DueDate = request.DueDate.AddDays(1) }, default)).Result);
        Assert.Single(await db.TerminationRemainderInvoices.ToArrayAsync());
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_REMAINDER_ISSUED").ToArrayAsync());
        var payment = await db.Payments.AsNoTracking().Include(item => item.Invoice).Include(item => item.Responsibles)
            .SingleAsync(item => item.Id == invoice.PaymentId);
        Assert.Equal(offer.IssueDate, DateOnly.FromDateTime(payment.Invoice!.Date));
        Assert.Equal(request.DueDate, DateOnly.FromDateTime(payment.Date));
        Assert.Equal(60_000m, payment.Amount);
        Assert.Equal(0m, payment.PaidAmount);
        Assert.Equal(InvoiceWorkflowStatus.Draft, payment.InvoiceWorkflowStatus);
        Assert.Equal(actor, Assert.Single(payment.Responsibles).UserId);
        var line = await db.Set<InvoiceLineItem>().SingleAsync(item => item.PaymentId == invoice.PaymentId);
        Assert.Equal("none", line.VatRate);
        Assert.Equal(60_000m, line.Price);
        var invoiceController = new InvoicesController(db, null!, new FormRequirementsService(db))
        {
            ControllerContext = controller.ControllerContext,
        };
        var actController = new ActsController(db, new FormRequirementsService(db))
        {
            ControllerContext = controller.ControllerContext,
        };
        Assert.Equal(basis.Id, Value(await invoiceController.GetById(invoice.PaymentId, default)).TerminationBasisActId);
        Assert.IsType<ConflictObjectResult>((await actController.MarkNotSigned(basis.Id, default)).Result);
        Assert.IsType<ConflictObjectResult>(await actController.Delete(basis.Id, default));
        var original = await db.Acts.AsNoTracking().SingleAsync(item => item.Id == basis.Id);
        Assert.Null(original.InvoiceId);
        Assert.Equal(100_000m, original.Amount);

        var after = Value(await controller.GetTerminationReconciliation(contract.Id, cutOff, default));
        Assert.Equal(JsonSerializer.Serialize(before with { ReviewVersion = null }), JsonSerializer.Serialize(after with { ReviewVersion = null }));
        var afterIssue = Value(await controller.GetTerminationReconciliation(contract.Id, offer.IssueDate, default));
        Assert.Equal(JsonSerializer.Serialize(before.Rows), JsonSerializer.Serialize(afterIssue.Rows));
        Assert.Equal(60_000m, afterIssue.Balance);
        var updated = Value(await controller.GetTerminationDebt(contract.Id, draft.Id, version, default));
        Assert.Equal(invoice, updated.RemainderInvoice);
        Assert.Null(updated.RemainderOffer);
        Assert.Equal(0m, updated.Shortfall);
        Assert.Equal(60_000m, updated.Outstanding);
        Assert.Equal(plan.ReconciliationVersionId, updated.ReconciliationVersionId);

        var keep = Value(await controller.KeepTerminationDebt(contract.Id, new KeepContractTerminationDebtRequest(draft.Id, version,
            request.ReconciliationVersionId, request.SignatureExceptionId, updated.Version!), default));
        var finalReadiness = Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, keep.DraftVersion!.Value, cutOff, default));
        Assert.Equal(termination.ReconciliationVersionId, finalReadiness.VersionId);
        Assert.False(finalReadiness.InstallmentDebtConfirmed);
        termination.DraftVersion = keep.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
        Assert.Equal(ContractStatus.Terminated, Value(await controller.Terminate(contract.Id, termination, default)).Status);
        Assert.Equal(PaymentStatus.Pending, await db.Payments.Where(item => item.Id == invoice.PaymentId).Select(item => item.Status).SingleAsync());

        UpsertInvoiceRequest PaidRequest(decimal amount) => new()
        {
            Number = invoice.Number,
            Date = offer.IssueDate.ToDateTime(TimeOnly.MinValue),
            DueDate = request.DueDate.ToDateTime(TimeOnly.MinValue),
            PaidDate = offer.IssueDate.ToDateTime(TimeOnly.MinValue),
            ClientId = client?.Id,
            LegalEntityId = entity?.Id,
            ContractId = contract.Id,
            Amount = amount,
            WorkflowStatus = InvoiceWorkflowStatus.Draft,
            Status = PaymentStatus.Completed,
            ActionReason = "Оплата подтверждена",
        };
        Assert.IsType<ConflictObjectResult>((await invoiceController.Update(invoice.PaymentId, PaidRequest(60_001m), default)).Result);
        var received = Value(await invoiceController.Update(invoice.PaymentId, PaidRequest(60_000m), default));
        Assert.Equal(60_000m, received.PaidAmount);
        Assert.Equal(0m, received.OutstandingAmount);
        Assert.Equal(basis.Id, received.TerminationBasisActId);
        Assert.Equal(60_000m, Value(await invoiceController.Update(invoice.PaymentId, PaidRequest(60_000m), default)).PaidAmount);
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private sealed class BorrowedScopes(PaymentContext db) : IServiceScopeFactory
    {
        public IServiceScope CreateScope() => new BorrowedScope(db);

        private sealed class BorrowedScope(PaymentContext context) : IServiceScope, IServiceProvider
        {
            public IServiceProvider ServiceProvider => this;
            public object? GetService(Type serviceType) => serviceType == typeof(PaymentContext) ? context : null;
            public void Dispose() { }
        }
    }
}
