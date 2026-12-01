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
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationDebtTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "keep")]
    [InlineData(false, "shortfall")]
    [InlineData(false, "excess")]
    [InlineData(true, "keep")]
    [InlineData(true, "shortfall")]
    [InlineData(true, "excess")]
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
            Amount = amount - paid.Amount,
            Status = PaymentStatus.Pending,
            Date = date.AddDays(10),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        db.AddRange(head, paid, pending);
        await db.SaveChangesAsync();
        db.Set<PaymentResponsible>().Add(new() { PaymentId = pending.Id, UserId = actor });
        if (scenario is "keep" or "shortfall")
        {
            var act = new Act
            {
                Number = "ДОЛГ-АКТ",
                Date = date,
                Amount = scenario == "keep" ? amount : 100_000m - amount,
                InvoiceId = scenario == "keep" ? head.Id : null,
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
        Assert.Equal(amount - 40_000m, unsignedDebt.Outstanding);
        Assert.Equal(scenario == "shortfall" ? 50_000m : 0m, unsignedDebt.Shortfall);
        Assert.Equal(scenario == "excess" ? 20_000m : 0m, unsignedDebt.Excess);
        Assert.Null(unsignedDebt.Version);
        Assert.Equal(2, Assert.Single(unsignedDebt.Invoices).Installments.Count);
        if (scenario != "keep") return;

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
        Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, second.DraftVersion!.Value, day, default)).VersionId);

        termination.DraftVersion = second.DraftVersion;
        termination.ExpectedVersion = Value(await controller.GetTerminationCheck(contract.Id, default)).Version;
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
        Assert.Equal(termination.ReconciliationVersionId, Value(await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, keep.DraftVersion!.Value, cutOff, default)).VersionId);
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
