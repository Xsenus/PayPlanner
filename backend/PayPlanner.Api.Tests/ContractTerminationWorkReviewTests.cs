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
        Assert.IsType<ConflictObjectResult>((await Calculate(source, draft.Version, "all", [hourlyLine, fixedLine], preview.ResultVersion)).Result);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_WORK_REVIEWED").ToArrayAsync());

        var anotherPreview = Value(await Calculate(reloaded, newVersion, "all", [hourlyLine, fixedLine]));
        var timer = await db.TaskTimeEntries.SingleAsync(item => item.TaskId == hourly.Id);
        timer.CorrectedSeconds = 3600;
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

    private static T Value<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);
}
