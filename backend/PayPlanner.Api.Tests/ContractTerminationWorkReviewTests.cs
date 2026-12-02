using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationWorkReviewTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConfirmsServerCalculatedWorkFromTheAuthorizedContractAndPreservesPaymentFacts(bool postgres)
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
        var started = new DateTime(2026, 5, 5, 8, 0, 0, DateTimeKind.Utc);
        var date = new DateTime(2026, 5, 20);
        var contract = new Contract
        {
            Number = "РАБОТЫ-ТЕСТ",
            Date = started.Date.AddDays(1),
            SellerCompanyId = company.Id,
            Status = ContractStatus.Concluded,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        var other = new Contract { Number = "ДРУГОЙ-ДОГОВОР", Date = started.Date, SellerCompanyId = company.Id };
        db.AddRange(contract, other);
        await db.SaveChangesAsync();
        var clientCase = new ClientCase
        {
            ClientId = client.Id,
            Title = "Дело с двумя договорами",
            ClientCaseContracts = { new() { ContractId = contract.Id }, new() { ContractId = other.Id } },
        };
        var exclusiveCase = new ClientCase
        {
            ClientId = client.Id,
            Title = "Отдельное дело",
            ClientCaseContracts = { new() { ContractId = contract.Id } },
        };
        var tariff = new ServiceDictionaryItem { Name = "Клиентский тариф", Unit = "час", DefaultPrice = 800m };
        var invoice = new Payment
        {
            Invoice = new Invoice { Number = "ТЕСТ-ОПЛАТА", Date = started.Date },
            ContractId = contract.Id,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Completed,
            Amount = 600m,
            PaidAmount = 600m,
            IsPaid = true,
            Date = started.Date,
            PaidDate = started.Date,
        };
        db.AddRange(clientCase, exclusiveCase, tariff, invoice);
        await db.SaveChangesAsync();
        var hourly = Task("Работа с исправленным таймером", clientCase.Id, contract.Id);
        hourly.UpdatedAt = DateTime.SpecifyKind(date.AddDays(2), DateTimeKind.Utc);
        var fixedWork = Task("Работа по единственному договору дела", exclusiveCase.Id, null);
        var ambiguous = Task("Задача без договора в общем деле", clientCase.Id, null);
        var later = Task("Не подтверждена на дату расторжения", clientCase.Id, contract.Id);
        later.UpdatedAt = DateTime.SpecifyKind(date.AddDays(2), DateTimeKind.Utc);
        var excluded = Task("По другому договору", clientCase.Id, other.Id);
        var internalTask = Task("Внутреннее согласование", clientCase.Id, contract.Id);
        internalTask.ClientBillingClassification = TaskClientBillingClassification.Internal;
        db.AddRange(hourly, fixedWork, ambiguous, later, excluded, internalTask);
        await db.SaveChangesAsync();
        // The audit hook stamps imported test rows on insert. Preserve the historical timestamp for the legacy task.
        await db.TaskJournalItems.Where(item => item.Id == fixedWork.Id)
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.UpdatedAt, started.AddDays(2)));
        db.TaskStatusNotificationOutboxes.Add(new TaskStatusNotificationOutbox
        {
            TaskJournalItemId = hourly.Id,
            EventKey = $"fixture:{hourly.Id}",
            EventType = TaskCompletionNotificationPolicy.ApprovalEventType,
            StatusTransitionToken = hourly.StatusTransitionToken,
            ActorUserId = actor,
            CreatedAt = started.AddDays(2),
        });
        db.TaskTimeEntries.Add(new TaskTimeEntry
        {
            Id = Guid.NewGuid(),
            TaskId = hourly.Id,
            UserId = actor,
            StartedAtUtc = started,
            StoppedAtUtc = started.AddMinutes(30),
            CorrectedSeconds = 4500,
        });
        db.TaskTimeEntries.Add(new TaskTimeEntry
        {
            Id = Guid.NewGuid(),
            TaskId = fixedWork.Id,
            UserId = actor,
            StartedAtUtc = DateTime.SpecifyKind(date.AddHours(8), DateTimeKind.Utc),
            StoppedAtUtc = DateTime.SpecifyKind(date.AddDays(1).AddHours(14), DateTimeKind.Utc),
        });
        await db.SaveChangesAsync();

        var controller = Controller(actor);
        var check = Value(await controller.GetTerminationCheck(contract.Id, default));
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = "Сверить выполненные работы",
            ReviewedVersion = check.Version,
        }, default));
        var source = Value(await Read(draft.Version));
        var reconciliation = Value(await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(date), default));
        Assert.Equal(0m, reconciliation.Paid);
        Assert.Equal(600m, source.PaidTotal);
        var recordedWork = Assert.Single(source.Tasks, item => item.Id == hourly.Id);
        Assert.Equal(4500, recordedWork.WorkSeconds);
        Assert.Equal(DateOnly.FromDateTime(started.AddDays(2)), recordedWork.CompletedOn);
        Assert.True(recordedWork.CanInclude);
        var recordedFixedWork = Assert.Single(source.Tasks, item => item.Id == fixedWork.Id);
        Assert.True(recordedFixedWork.CanInclude, recordedFixedWork.ReviewNote);
        Assert.False(recordedFixedWork.HasCompleteTime);
        Assert.False(Assert.Single(source.Tasks, item => item.Id == ambiguous.Id).CanInclude);
        Assert.False(Assert.Single(source.Tasks, item => item.Id == later.Id).CanInclude);
        Assert.DoesNotContain(source.Tasks, item => item.Id == excluded.Id || item.Id == internalTask.Id);

        var hourlyLine = new ContractTerminationWorkLineRequest { TaskId = hourly.Id, Rate = 800m, UseRecordedTime = true, ServiceId = tariff.Id };
        var hourlyTooLate = new ContractTerminationWorkLineRequest { TaskId = fixedWork.Id, Rate = 800m, UseRecordedTime = true };
        var fixedLine = new ContractTerminationWorkLineRequest { TaskId = fixedWork.Id, Rate = 125.50m };
        Assert.IsType<BadRequestObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine])).Result);
        Assert.IsType<BadRequestObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine, hourlyLine])).Result);
        Assert.IsType<BadRequestObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine, hourlyTooLate])).Result);
        Assert.IsType<BadRequestObjectResult>((await Calculate(source, draft.Version, "selected",
            [new() { TaskId = ambiguous.Id, Rate = 50m }], note: "Выбраны работы")).Result);
        Assert.IsType<BadRequestObjectResult>((await Calculate(source, draft.Version, "selected",
            [new() { TaskId = hourly.Id, Rate = 801m, ServiceId = tariff.Id }], note: "Выбраны работы")).Result);

        var preview = Value(await Calculate(source, draft.Version, "all", [hourlyLine, fixedLine]));
        Assert.Equal(1_125.50m, preview.Result.WorkTotal);
        Assert.Equal(525.50m, preview.Result.Difference);
        Assert.Equal("debt", preview.Result.Settlement);
        Assert.Null(await db.ContractTerminationProcesses.Where(item => item.Id == draft.Id).Select(item => item.WorkReviewJson).SingleAsync());
        Assert.IsType<ConflictObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine,
            new() { TaskId = fixedWork.Id, Rate = 126m }], preview.ResultVersion)).Result);
        Assert.IsType<ConflictObjectResult>((await Calculate(source, Guid.NewGuid(), "all", [hourlyLine, fixedLine], preview.ResultVersion)).Result);

        var confirmed = Value(await Calculate(source, draft.Version, "all", [hourlyLine, fixedLine], preview.ResultVersion));
        var newVersion = confirmed.DraftVersion!.Value;
        Assert.NotEqual(draft.Version, newVersion);
        Assert.NotNull(confirmed.Result.ConfirmedAtUtc);
        var reloaded = Value(await Read(newVersion));
        Assert.False(reloaded.NeedsReview);
        Assert.Equal(1_125.50m, reloaded.Saved?.WorkTotal);
        Assert.Equal("review", reloaded.ServiceAct?.State);
        Assert.IsType<ConflictObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine, fixedLine], preview.ResultVersion)).Result);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_WORK_REVIEWED").ToArrayAsync());

        var anotherPreview = Value(await Calculate(reloaded, newVersion, "all", [hourlyLine, fixedLine]));
        var timer = await db.TaskTimeEntries.SingleAsync(item => item.TaskId == hourly.Id);
        timer.CorrectedSeconds = 1;
        timer.Revision++;
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await Calculate(reloaded, newVersion, "all",
            [hourlyLine, fixedLine], anotherPreview.ResultVersion)).Result);
        var changed = Value(await Read(newVersion));
        Assert.True(changed.NeedsReview);
        Assert.IsType<ConflictObjectResult>((await Calculate(reloaded, newVersion, "all", [hourlyLine, fixedLine])).Result);
        var none = Value(await Calculate(changed, newVersion, "none", [], note: "Аванс, услуги не оказаны"));
        Assert.Equal(0m, none.Result.WorkTotal);
        Assert.Equal(-600m, none.Result.Difference);
        Assert.Equal("overpayment", none.Result.Settlement);
        var manual = Value(await Calculate(changed, newVersion, "selected",
            [new() { Description = "Этап согласован письменно", Rate = 600m }], note: "Стоимость из соглашения"));
        Assert.Equal("balanced", manual.Result.Settlement);
        Assert.Equal(600m, await db.Payments.Where(item => item.Id == invoice.Id).Select(item => item.PaidAmount).SingleAsync());
        Assert.Empty(await db.Acts.AsNoTracking().ToArrayAsync());

        ContractTerminationWorkLineRequest[] actLines =
        [
            new() { TaskId = hourly.Id, Rate = 1000m, UseRecordedTime = true },
            new() { Description = "Этап согласован письменно", Rate = 599.72m },
        ];
        const string actNote = "Согласованы работы и один измеренный интервал";
        var actPreview = Value(await Calculate(changed, newVersion, "selected", actLines, note: actNote));
        Assert.Equal(600m, actPreview.Result.WorkTotal);
        var actWork = Value(await Calculate(changed, newVersion, "selected", actLines, actPreview.ResultVersion, actNote));
        var actDraftVersion = actWork.DraftVersion!.Value;
        var planned = Value(await Read(actDraftVersion)).ServiceAct!;
        Assert.Equal("available", planned.State);
        Assert.Equal(invoice.Invoice!.Number, planned.InvoiceNumber);
        var command = new CreateContractTerminationServiceActRequest(draft.Id, actDraftVersion, planned.Version!);
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationServiceAct(contract.Id,
            command with { Version = changed.Version }, default)).Result);
        var legacyAct = new Act
        {
            Number = "СТАРЫЙ-АКТ",
            InvoiceNumber = invoice.Invoice!.Number,
            ClientId = client.Id,
            SellerCompanyId = company.Id,
            Date = date,
            Amount = 600m,
        };
        db.Acts.Add(legacyAct);
        await db.SaveChangesAsync();
        Assert.Equal("review", Value(await Read(actDraftVersion)).ServiceAct?.State);
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationServiceAct(contract.Id, command, default)).Result);
        await db.Acts.Where(item => item.Id == legacyAct.Id).ExecuteDeleteAsync();
        db.ContractInvoices.Add(new() { ContractId = other.Id, InvoiceId = invoice.Id });
        await db.SaveChangesAsync();
        Assert.Equal("review", Value(await Read(actDraftVersion)).ServiceAct?.State);
        Assert.IsType<ConflictObjectResult>((await controller.CreateTerminationServiceAct(contract.Id, command, default)).Result);
        await db.ContractInvoices.Where(item => item.ContractId == other.Id && item.InvoiceId == invoice.Id).ExecuteDeleteAsync();
        var prepared = Value(await controller.CreateTerminationServiceAct(contract.Id, command, default));
        var replay = Value(await controller.CreateTerminationServiceAct(contract.Id, command, default));
        Assert.Equal(prepared, replay);
        Assert.Equal("draft", prepared.State);
        var act = await db.Acts.Include(item => item.LineItems).Include(item => item.ContractActs).SingleAsync();
        Assert.Equal(invoice.Id, act.InvoiceId);
        Assert.Equal(contract.Id, Assert.Single(act.ContractActs).ContractId);
        Assert.Equal(company.Id, act.SellerCompanyId);
        Assert.Equal(600m, act.Amount);
        Assert.Equal(0.28m, Assert.Single(act.LineItems, line => line.SortOrder == 1).Price);
        Assert.Contains("0 ч 0 мин 1 с", Assert.Single(act.LineItems, line => line.SortOrder == 1).Name);
        Assert.Equal(ActWorkflowStatus.Draft, act.WorkflowStatus);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_SERVICE_ACT_PREPARED").ToArrayAsync());
        var blocked = Assert.IsType<ConflictObjectResult>((await controller.GetTerminationReconciliationReadiness(
            contract.Id, draft.Id, actDraftVersion, DateOnly.FromDateTime(date), default)).Result);
        Assert.Contains("оформите акт оказанных услуг", blocked.Value!.ToString());
        await db.Acts.Where(item => item.Id == act.Id).ExecuteUpdateAsync(update => update
            .SetProperty(item => item.Status, ActStatus.Signed).SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.Signed));
        var issued = Value(await Read(actDraftVersion));
        Assert.False(issued.NeedsReview);
        Assert.Equal("covered", issued.ServiceAct?.State);
        var issuedReconciliation = Value(await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(date), default));
        Assert.Equal(0m, issuedReconciliation.Balance);
        Assert.Equal(0m, Assert.Single(issuedReconciliation.Rows, row => row.Kind == "linkedAct").Debit);

        TaskJournalItem Task(string title, int caseId, int? contractLink) => new()
        {
            Title = title,
            ObjectName = "Проверка",
            ClientId = client.Id,
            ClientCaseId = caseId,
            BillingContractId = contractLink,
            Status = "done",
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            DueAt = started.AddDays(3),
            CreatedAt = started,
            UpdatedAt = started.AddDays(2),
        };
        Task<ActionResult<ContractTerminationWorkReviewDto>> Read(Guid version)
            => controller.GetTerminationWork(contract.Id, draft.Id, version, default);
        Task<ActionResult<CalculateContractTerminationWorkDto>> Calculate(ContractTerminationWorkReviewDto review, Guid version,
            string mode, ContractTerminationWorkLineRequest[] lines, string? resultVersion = null, string? note = null)
            => controller.CalculateTerminationWork(contract.Id, new()
            {
                DraftId = draft.Id,
                DraftVersion = version,
                Version = review.Version,
                Mode = mode,
                Lines = lines,
                ResultVersion = resultVersion,
                DecisionNote = note,
            }, default);
        ContractsController Controller(int id) => new(db, new FormRequirementsService(db))
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, id.ToString())], "test")),
                },
            },
        };
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CreatesStandaloneActWithExactRoundedTotalWhenNoInvoiceAccrualExists(bool postgres)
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
        var contract = new Contract
        {
            Number = "БЕЗ-СЧЁТА",
            Date = date.AddDays(-7),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db))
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
        var draft = Value(await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = date,
            Terms = "Рассчитать оказанные услуги",
            ReviewedVersion = check.Version,
        }, default));
        var review = Value(await controller.GetTerminationWork(contract.Id, draft.Id, draft.Version, default));
        CalculateContractTerminationWorkRequest Request(string? resultVersion = null) => new()
        {
            DraftId = draft.Id,
            DraftVersion = draft.Version,
            Version = review.Version,
            Mode = "selected",
            DecisionNote = "Услуга по письменному соглашению",
            Lines = [new() { Description = "Доля этапа", Quantity = 0.01m, Rate = 95.50m }],
            ResultVersion = resultVersion,
        };
        var preview = Value(await controller.CalculateTerminationWork(contract.Id, Request(), default));
        Assert.Equal(0.96m, preview.Result.WorkTotal);
        var saved = Value(await controller.CalculateTerminationWork(contract.Id, Request(preview.ResultVersion), default));
        var version = saved.DraftVersion!.Value;
        var available = Value(await controller.GetTerminationWork(contract.Id, draft.Id, version, default)).ServiceAct!;
        Assert.Equal("available", available.State);
        Assert.Null(available.InvoiceNumber);
        var prepared = Value(await controller.CreateTerminationServiceAct(contract.Id,
            new(draft.Id, version, available.Version!), default));
        Assert.Equal("draft", prepared.State);
        var act = await db.Acts.Include(item => item.LineItems).SingleAsync();
        Assert.Equal(0.96m, act.Amount);
        Assert.Null(act.InvoiceId);
        Assert.Equal(0.96m, Assert.Single(act.LineItems).Price);
        var draftReconciliation = Value(await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(date), default));
        Assert.Empty(draftReconciliation.Rows);
        await db.Acts.Where(item => item.Id == act.Id).ExecuteUpdateAsync(update => update
            .SetProperty(item => item.Status, ActStatus.Signed).SetProperty(item => item.WorkflowStatus, ActWorkflowStatus.Signed));
        var issuedReconciliation = Value(await controller.GetTerminationReconciliation(contract.Id, DateOnly.FromDateTime(date), default));
        Assert.Equal(0.96m, Assert.Single(issuedReconciliation.Rows).Debit);
        Assert.Equal(0.96m, issuedReconciliation.Balance);
        Assert.Equal("covered", Value(await controller.GetTerminationWork(contract.Id, draft.Id, version, default)).ServiceAct?.State);
        Assert.Empty(await db.Payments.AsNoTracking().ToArrayAsync());
    }

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);
}
