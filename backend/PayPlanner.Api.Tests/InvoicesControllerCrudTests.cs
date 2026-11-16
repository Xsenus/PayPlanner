using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Filters;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public class InvoicesControllerCrudTests
{
    private const string InvoiceMaxClientCasesSettingKey = "invoices.rules.maxClientCasesPerInvoice";
    private const string InvoiceMaxActsSettingKey = "invoices.rules.maxActsPerInvoice";
    private const string InstallmentPaymentMarker = "[pp:installment-payment]";

    [Fact]
    public async Task GetReferenceDictionaries_UsesAccountsPermissionAndReturnsInvoiceLookups()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Invoice User");
        var category = new ServiceCategoryDictionaryItem
        {
            Name = "Legal services",
            Description = string.Empty,
            ColorHex = "#111827",
            IsActive = true,
        };
        db.ServiceCategories.Add(category);
        db.InvoiceUnits.Add(new InvoiceUnitDictionaryItem
        {
            Name = "service",
            Description = string.Empty,
            ColorHex = "#475569",
            IsActive = true,
        });
        await db.SaveChangesAsync();
        db.Services.Add(new ServiceDictionaryItem
        {
            Name = "Claim drafting",
            Description = string.Empty,
            Unit = "service",
            DefaultPrice = 15_000m,
            ColorHex = "#111827",
            CategoryId = category.Id,
            IsActive = true,
        });
        await db.SaveChangesAsync();

        var method = typeof(InvoicesController).GetMethod(nameof(InvoicesController.GetReferenceDictionaries));
        Assert.NotNull(method);
        var permission = Assert.Single(method.GetCustomAttributes(typeof(RequireSectionPermissionAttribute), inherit: true));
        var sectionPermission = Assert.IsType<RequireSectionPermissionAttribute>(permission);
        Assert.Equal(RolePermissionCatalog.Accounts, sectionPermission.Section);
        Assert.Equal(RequireSectionPermissionOperations.View, sectionPermission.Operation);

        var controller = CreateController(db, isAdmin: false, userId: actorUserId);
        var action = await controller.GetReferenceDictionaries(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var dto = Assert.IsType<InvoiceReferenceDictionariesDto>(ok.Value);
        Assert.Single(dto.InvoiceUnits);
        Assert.Single(dto.Services);
        Assert.Single(dto.ServiceCategories);
        Assert.Equal("Claim drafting", dto.Services.Single().Name);
        Assert.Equal(category.Id, dto.Services.Single().CategoryId);
    }

    [Fact]
    public async Task Create_PersistsFullInvoiceAggregate_WithRelationsAndInstallments()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Alpha");
        var contractId = await CreateContractAsync(db, clientId, "CTR-501");
        var caseId1 = await CreateClientCaseAsync(db, clientId, "Case Alpha");
        var caseId2 = await CreateClientCaseAsync(db, clientId, "Case Beta");
        var actId1 = await CreateActAsync(db, clientId, "ACT-501");
        var actId2 = await CreateActAsync(db, clientId, "ACT-502");
        var responsibleId1 = await CreateUserAsync(db, "Responsible One");
        var responsibleId2 = await CreateUserAsync(db, "Responsible Two");
        var invoiceServiceId = await CreateServiceAsync(db, "Primary Service");
        var lineServiceId = await CreateServiceAsync(db, "Line Service");
        var paymentSourceId = await CreatePaymentSourceAsync(db, "Bank");
        var incomeTypeId = await CreateIncomeTypeAsync(db, "Legal income");
        var dealTypeId = await CreateDealTypeAsync(db, "Consulting");
        var paymentStatusEntityId = await CreatePaymentStatusEntityAsync(db, "Awaiting signature");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-501", clientId, new DateTime(2026, 4, 15), 18_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 16);
        request.ContractId = contractId;
        request.ClientCaseId = caseId1;
        request.ClientCaseIds = [caseId1, caseId2];
        request.ClientCaseReference = " CASE-REF-501 ";
        request.Description = " Full invoice graph ";
        request.IsNotForAccounting = true;
        request.ActId = actId1;
        request.ActIds = [actId1, actId2];
        request.ActReference = " ACT-REF-501 ";
        request.CounterpartyName = "Legacy counterparty";
        request.PaymentSourceId = paymentSourceId;
        request.ServiceId = invoiceServiceId;
        request.IncomeTypeId = incomeTypeId;
        request.DealTypeId = dealTypeId;
        request.PaymentStatusEntityId = paymentStatusEntityId;
        request.ResponsibleIds = [responsibleId1, responsibleId1, responsibleId2];
        request.LineItems =
        [
            new InvoiceLineItemRequest
            {
                ServiceId = lineServiceId,
                Name = "Draft statement of claim",
                Quantity = 1m,
                Unit = "service",
                Price = 12_000m,
            },
            new InvoiceLineItemRequest
            {
                Name = "Court attendance",
                Quantity = 2m,
                Unit = "hour",
                Price = 3_000m,
            },
        ];
        request.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 15),
            new DateTime(2026, 5, 15),
            new DateTime(2026, 6, 15));

        var action = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        Assert.Equal("INV-501", dto.Number);
        Assert.Equal(new DateTime(2026, 4, 15), dto.Date);
        Assert.Equal(new DateTime(2026, 6, 15), dto.DueDate);
        Assert.Equal(18_000m, dto.Amount);
        Assert.Equal(PaymentType.Income, dto.Type);
        Assert.Equal(PaymentStatus.Completed, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, dto.WorkflowStatus);
        Assert.True(dto.IsPaid);
        Assert.Equal(new DateTime(2026, 4, 16), dto.PaidDate);
        Assert.Equal(clientId, dto.ClientId);
        Assert.Equal(contractId, dto.ContractId);
        Assert.Equal(invoiceServiceId, dto.ServiceId);
        Assert.Equal(2, dto.ClientCaseIds.Count);
        Assert.Equal(new[] { caseId1, caseId2 }, dto.ClientCaseIds.OrderBy(id => id).ToArray());
        Assert.Equal(2, dto.ActIds.Count);
        Assert.Equal(new[] { actId1, actId2 }, dto.ActIds.OrderBy(id => id).ToArray());
        Assert.Equal(2, dto.Responsibles.Count);
        Assert.Equal(new[] { responsibleId1, responsibleId2 }, dto.Responsibles.Select(item => item.Id).OrderBy(id => id).ToArray());
        Assert.Equal(2, dto.LineItems.Count);

        db.ChangeTracker.Clear();

        var storedParent = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == dto.Id);

        Assert.Equal("INV-501", storedParent.Account);
        Assert.Equal(new DateTime(2026, 4, 15), storedParent.AccountDate);
        Assert.Equal(new DateTime(2026, 6, 15), storedParent.Date);
        Assert.Equal(18_000m, storedParent.Amount);
        Assert.Equal(PaymentStatus.Completed, storedParent.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, storedParent.InvoiceWorkflowStatus);
        Assert.Equal(18_000m, storedParent.PaidAmount);
        Assert.Equal(new DateTime(2026, 4, 16), storedParent.PaidDate);
        Assert.Equal("CASE-REF-501", storedParent.ClientCaseReference);
        Assert.Equal("ACT-REF-501", storedParent.Notes);
        Assert.Equal("Full invoice graph", storedParent.Description);
        Assert.True(storedParent.IsNotForAccounting);
        Assert.Equal(contractId, storedParent.ContractId);
        Assert.Equal(paymentSourceId, storedParent.PaymentSourceId);
        Assert.Equal(invoiceServiceId, storedParent.ServiceId);
        Assert.Equal(incomeTypeId, storedParent.IncomeTypeId);
        Assert.Equal(dealTypeId, storedParent.DealTypeId);
        Assert.Equal(paymentStatusEntityId, storedParent.PaymentStatusId);
        Assert.Null(storedParent.CounterpartyName);
        Assert.NotNull(storedParent.InvoiceId);
        Assert.Contains(storedParent.ClientCaseId ?? 0, new[] { caseId1, caseId2 });

        var storedResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => item.PaymentId == dto.Id)
            .Select(item => item.UserId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { responsibleId1, responsibleId2 }, storedResponsibleIds);

        var storedCaseIds = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == dto.Id)
            .Select(item => item.ClientCaseId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { caseId1, caseId2 }, storedCaseIds);

        var storedLineItems = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == dto.Id)
            .OrderBy(item => item.SortOrder)
            .ToListAsync();
        Assert.Equal(2, storedLineItems.Count);
        Assert.Equal(lineServiceId, storedLineItems[0].ServiceId);
        Assert.Equal("Draft statement of claim", storedLineItems[0].Name);
        Assert.Equal(1m, storedLineItems[0].Quantity);
        Assert.Equal("service", storedLineItems[0].Unit);
        Assert.Equal(12_000m, storedLineItems[0].Price);
        Assert.Null(storedLineItems[1].ServiceId);
        Assert.Equal("Court attendance", storedLineItems[1].Name);
        Assert.Equal(2m, storedLineItems[1].Quantity);
        Assert.Equal("hour", storedLineItems[1].Unit);
        Assert.Equal(3_000m, storedLineItems[1].Price);

        var storedActs = await db.Acts
            .AsNoTracking()
            .Where(act => act.Id == actId1 || act.Id == actId2)
            .OrderBy(act => act.Id)
            .ToListAsync();
        Assert.All(storedActs, act =>
        {
            Assert.Equal(dto.Id, act.InvoiceId);
            Assert.Equal("INV-501", act.InvoiceNumber);
        });

        var storedInstallments = await LoadInstallmentPaymentsAsync(db, storedParent.InvoiceId!.Value, dto.Id);
        Assert.Equal(2, storedInstallments.Count);
        Assert.Equal(new[] { new DateTime(2026, 5, 15), new DateTime(2026, 6, 15) }, storedInstallments.Select(item => item.Date).ToArray());
        Assert.All(storedInstallments, installment =>
        {
            Assert.Equal(DocumentKind.Payment, installment.DocumentKind);
            Assert.Equal(storedParent.InvoiceId, installment.InvoiceId);
            Assert.Equal("INV-501", installment.Account);
            Assert.Equal(new DateTime(2026, 4, 15), installment.AccountDate);
            Assert.Equal(clientId, installment.ClientId);
            Assert.Equal(contractId, installment.ContractId);
            Assert.Equal(paymentSourceId, installment.PaymentSourceId);
            Assert.Equal(invoiceServiceId, installment.ServiceId);
            Assert.Equal(incomeTypeId, installment.IncomeTypeId);
            Assert.Equal(dealTypeId, installment.DealTypeId);
            Assert.Equal(paymentStatusEntityId, installment.PaymentStatusId);
            Assert.Contains(installment.ClientCaseId ?? 0, new[] { caseId1, caseId2 });
            Assert.False(installment.IsPaid);
            Assert.Contains("Основной долг: 9 000,00 ₽", installment.Notes, StringComparison.Ordinal);
            Assert.Contains("Проценты: 0,00 ₽", installment.Notes, StringComparison.Ordinal);
        });
        Assert.All(storedInstallments, installment =>
        {
            Assert.Equal(new[] { caseId1, caseId2 }, installment.InvoiceClientCases.Select(link => link.ClientCaseId).OrderBy(id => id).ToArray());
        });

        var installmentResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => storedInstallments.Select(payment => payment.Id).Contains(item.PaymentId))
            .OrderBy(item => item.PaymentId)
            .ThenBy(item => item.UserId)
            .Select(item => item.UserId)
            .ToListAsync();
        Assert.Equal(new[] { responsibleId1, responsibleId2, responsibleId1, responsibleId2 }, installmentResponsibleIds);
    }

    [Fact]
    public async Task Create_LinksBillableTasksAndMarksThemAsInvoiced()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Client - Billing Case",
            Title = "Prepare legal opinion",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-TASK-1", clientId, new DateTime(2026, 7, 15), 0m);
        request.ClientCaseId = caseId;
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];
        request.ExpectedBillingTaskUpdatedAtById = new Dictionary<int, DateTimeOffset?> { [task.Id] = null };
        request.LineItems =
        [
            new InvoiceLineItemRequest
            {
                Name = $"Prepare legal opinion (task #{task.Id})",
                Quantity = 1,
                Unit = "service",
                Price = 0,
            },
        ];

        request.Type = PaymentType.Expense;
        var expenseRejected = Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
        Assert.Contains("только в доходный счёт", JsonSerializer.SerializeToElement(expenseRejected.Value).GetProperty("message").GetString());
        Assert.Empty(await db.Invoices.AsNoTracking().ToListAsync());
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        request.Type = PaymentType.Income;

        var action = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();
        var linkedTask = await db.TaskJournalItems
            .Include(item => item.Comments)
            .SingleAsync(item => item.Id == task.Id);
        Assert.Equal(dto.Id, linkedTask.BillingInvoiceId);
        Assert.Contains(linkedTask.Comments, comment => comment.Kind == "history" && comment.Text.Contains("INV-TASK-1"));

        var remainingTask = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Case",
            Title = "Review legal opinion",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
        };
        db.TaskJournalItems.Add(remainingTask);
        await db.SaveChangesAsync();

        var secondRequest = CreateRequest("INV-TASK-2", clientId, new DateTime(2026, 7, 16), 100m);
        secondRequest.ClientCaseIds = [caseId];
        secondRequest.BillingTaskIds = [task.Id, remainingTask.Id];
        var rejected = Assert.IsType<BadRequestObjectResult>((await controller.Create(secondRequest, CancellationToken.None)).Result);
        var message = JsonSerializer.SerializeToElement(rejected.Value).GetProperty("message").GetString();
        Assert.Contains("уже включена в счёт", message);
        var billingLinks = await db.TaskJournalItems.AsNoTracking().ToDictionaryAsync(item => item.Id, item => item.BillingInvoiceId);
        Assert.Equal(dto.Id, billingLinks[task.Id]);
        Assert.Null(billingLinks[remainingTask.Id]);
        Assert.Equal(1, await db.Invoices.CountAsync());
    }

    [Theory]
    [InlineData("edited")]
    [InlineData("task-moved-to-another-case")]
    [InlineData("case-and-task-transferred")]
    public async Task Create_RejectsAStaleTaskDraftBeforeCreatingTheInvoice(string change)
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var currentClientId = change == "case-and-task-transferred"
            ? await CreateClientAsync(db, "Another Client")
            : clientId;
        var currentCaseId = change == "task-moved-to-another-case"
            ? await CreateClientCaseAsync(db, clientId, "Another Billing Case")
            : caseId;
        if (currentClientId != clientId)
        {
            var transferredCase = await db.ClientCases.SingleAsync(item => item.Id == caseId);
            transferredCase.ClientId = currentClientId;
        }

        var selectedAt = new DateTime(2026, 7, 15, 10, 10, 10, DateTimeKind.Utc);
        var task = new TaskJournalItem
        {
            ClientId = currentClientId,
            ClientCaseId = currentCaseId,
            ObjectName = "Billing Case",
            Title = "Уточнённая работа",
            AuthorUserId = actorId,
            DueAt = selectedAt,
            UpdatedAt = selectedAt.AddSeconds(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var request = CreateRequest("INV-TASK-STALE", clientId, selectedAt, 100m);
        request.CreateRequestId = Guid.NewGuid();
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];
        request.ExpectedBillingTaskUpdatedAtById = new Dictionary<int, DateTimeOffset?> { [task.Id + 1] = selectedAt };
        var invalidSnapshot = Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
        Assert.Equal("invoice-billing-tasks-changed", JsonSerializer.SerializeToElement(invalidSnapshot.Value).GetProperty("code").GetString());

        request.ExpectedBillingTaskUpdatedAtById = new Dictionary<int, DateTimeOffset?> { [task.Id] = selectedAt };
        var changedTasks = Assert.IsType<UnprocessableEntityObjectResult>((await controller.Create(request, default)).Result);
        Assert.Equal("invoice-billing-tasks-changed", JsonSerializer.SerializeToElement(changedTasks.Value).GetProperty("code").GetString());
        Assert.Empty(await db.Invoices.ToListAsync());
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);

        request.ExpectedBillingTaskUpdatedAtById[task.Id] = selectedAt.AddSeconds(1);
        if (change != "edited")
        {
            var stillInvalid = Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
            var response = JsonSerializer.SerializeToElement(stillInvalid.Value);
            var message = response.ValueKind == JsonValueKind.String
                ? response.GetString()
                : response.GetProperty("message").GetString();
            Assert.Contains(change == "task-moved-to-another-case" ? "Добавьте в счёт все дела" : "Дела не связаны", message);
            Assert.Empty(await db.Invoices.ToListAsync());
        }

        request.ClientId = currentClientId;
        request.ClientCaseIds = [currentCaseId];
        var saved = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(saved.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        var replay = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(saved.Id, replay.Id);
        Assert.Equal(1, await db.Invoices.CountAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_RejectsWholeInvoiceWhenSelectedTaskIsHiddenOrCancelled(bool cancelled)
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Invoice creator");
        var otherId = await CreateUserAsync(db, "Other task owner");
        var roleId = await db.Users.Where(user => user.Id == actorId).Select(user => user.RoleId).SingleAsync();
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = roleId, Section = RolePermissionCatalog.Accounts, CanView = true, CanCreate = true },
            new RolePermission { RoleId = roleId, Section = RolePermissionCatalog.Tasks, CanView = true });
        var clientId = await CreateClientAsync(db, "Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var tasks = new[] { actorId, cancelled ? actorId : otherId }.Select((authorId, index) => new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Case",
            Title = $"Work {index + 1}",
            AuthorUserId = authorId,
            AuthorName = "Task author",
            DueAt = DateTime.UtcNow,
            Status = cancelled && index == 1 ? "cancelled" : "done",
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
        }).ToArray();
        db.TaskJournalItems.AddRange(tasks);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateController(db, isAdmin: false, userId: actorId);
        var request = CreateRequest("INV-TASK-RECHECK", clientId, new DateTime(2026, 7, 15), 1_000m);
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = tasks.Select(task => task.Id).ToList();

        var rejected = Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        var error = JsonSerializer.SerializeToElement(rejected.Value).GetProperty("message").GetString();
        Assert.Contains(cancelled ? "есть отменённые" : "задач недоступны", error);
        Assert.Empty(await db.Payments.AsNoTracking().ToListAsync());
        Assert.Empty(await db.Invoices.AsNoTracking().ToListAsync());
        Assert.All(await db.TaskJournalItems.AsNoTracking().ToListAsync(), task => Assert.Null(task.BillingInvoiceId));

        request.BillingTaskIds = [tasks[0].Id];
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        var invoice = Assert.IsType<InvoiceDto>(created.Value);
        var links = await db.TaskJournalItems.AsNoTracking().ToDictionaryAsync(task => task.Id, task => task.BillingInvoiceId);
        Assert.Equal(invoice.Id, links[tasks[0].Id]);
        Assert.Null(links[tasks[1].Id]);
    }

    [Fact]
    public async Task Update_RejectsChangingInvoiceTypeOwnerOrCasesWhileTaskIsLinked()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var otherClientId = await CreateClientAsync(db, "Other Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var otherCaseId = await CreateClientCaseAsync(db, clientId, "Other Case");
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Client - Billing Case",
            Title = "Paid work",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-TASK-OWNER", clientId, new DateTime(2026, 7, 15), 0m);
        createRequest.ClientCaseId = caseId;
        createRequest.ClientCaseIds = [caseId];
        createRequest.BillingTaskIds = [task.Id];
        createRequest.LineItems = [new InvoiceLineItemRequest { Name = "Paid work", Quantity = 1, Unit = "service", Price = 0 }];
        var created = Assert.IsType<CreatedResult>((await controller.Create(createRequest, CancellationToken.None)).Result);
        var invoice = Assert.IsType<InvoiceDto>(created.Value);

        var otherCaseRequest = CreateRequest("INV-TASK-OWNER", clientId, new DateTime(2026, 7, 15), 0m);
        otherCaseRequest.ClientCaseId = otherCaseId;
        otherCaseRequest.ClientCaseIds = [otherCaseId];
        Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, otherCaseRequest, CancellationToken.None)).Result);

        var otherClientRequest = CreateRequest("INV-TASK-OWNER", otherClientId, new DateTime(2026, 7, 15), 0m);
        Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, otherClientRequest, CancellationToken.None)).Result);

        var withoutCases = CreateRequest("INV-TASK-OWNER", clientId, new DateTime(2026, 7, 15), 0m);
        withoutCases.ClientCaseIds = [];
        Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, withoutCases, default)).Result);

        var expense = CreateRequest("INV-TASK-OWNER", clientId, new DateTime(2026, 7, 15), 0m);
        expense.ClientCaseIds = [caseId];
        expense.Type = PaymentType.Expense;
        var typeRejected = Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, expense, default)).Result);
        Assert.Contains("должен оставаться доходным", JsonSerializer.SerializeToElement(typeRejected.Value).GetProperty("message").GetString());

        db.ChangeTracker.Clear();
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        var payment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoice.Id);
        Assert.Equal(clientId, payment.ClientId);
        Assert.Equal(caseId, payment.ClientCaseId);
        Assert.Equal(PaymentType.Income, payment.Type);
    }

    [Fact]
    public async Task Update_PreservesOlderIncomeInvoiceWithTaskLinksButNoRecordedCases()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Billing Client");
        var taskCase = await CreateClientCaseAsync(db, client, "Billing Case");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("INV-HISTORICAL-NO-CASE", client, new DateTime(2026, 7, 15), 100m);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        var task = new TaskJournalItem
        {
            ClientId = client, ClientCaseId = taskCase, BillingInvoiceId = invoice.Id,
            ObjectName = "Billing Case", Title = "Платная работа", DueAt = DateTime.UtcNow,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.Description = "Уточнённое описание";
        Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>((await controller.Update(invoice.Id, request, default)).Result).Value);

        var stored = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoice.Id);
        Assert.Equal(request.Description, stored.Description);
        Assert.Null(stored.ClientCaseId);
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
    }

    [Fact]
    public async Task Cancel_ReleasesBillableTaskForAnotherInvoice_AndRecordsHistory()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Client",
            Title = "Completed billable work",
            Status = "done",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(-1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-TASK-CANCEL", clientId, new DateTime(2026, 7, 15), 0m);
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];
        request.Status = PaymentStatus.Cancelled;
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        Assert.Null((await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        request.Status = PaymentStatus.Pending;
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        var invoice = Assert.IsType<InvoiceDto>(created.Value);
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);

        var shortcut = await controller.UpdateWorkflowStatus(
            invoice.Id,
            new UpdateNamedStatusRequest { Status = InvoiceWorkflowStatus.Cancelled },
            CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(shortcut.Result);
        var directUpdate = CreateRequest("INV-TASK-CANCEL", clientId, new DateTime(2026, 7, 15), 0m);
        directUpdate.ClientCaseIds = [caseId];
        directUpdate.Status = PaymentStatus.Cancelled;
        Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, directUpdate, CancellationToken.None)).Result);
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);

        var cancelled = await controller.Cancel(
            invoice.Id,
            new CancelInvoiceRequest { Reason = "Ошибочный счёт" },
            CancellationToken.None);
        Assert.IsType<OkObjectResult>(cancelled.Result);

        db.ChangeTracker.Clear();
        var releasedTask = await db.TaskJournalItems
            .Include(item => item.Comments)
            .SingleAsync(item => item.Id == task.Id);
        Assert.Null(releasedTask.BillingInvoiceId);
        Assert.Equal("done", releasedTask.Status);
        Assert.Equal(TaskClientBillingClassification.Billable, releasedTask.ClientBillingClassification);
        Assert.Contains(releasedTask.Comments, comment =>
            comment.Kind == "history"
            && comment.Text.Contains("Ошибочный счёт")
            && comment.Text.Contains("снова ожидает выставления счёта"));

        var reopen = await controller.UpdateWorkflowStatus(
            invoice.Id,
            new UpdateNamedStatusRequest { Status = InvoiceWorkflowStatus.Draft },
            CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(reopen.Result);

        var replacement = CreateRequest("INV-TASK-REPLACEMENT", clientId, new DateTime(2026, 7, 16), 0m);
        replacement.ClientCaseIds = [caseId];
        replacement.BillingTaskIds = [task.Id];
        var replacementResult = Assert.IsType<CreatedResult>((await controller.Create(replacement, CancellationToken.None)).Result);
        Assert.Equal(Assert.IsType<InvoiceDto>(replacementResult.Value).Id,
            (await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
    }

    [Fact]
    public async Task Cancel_ReleaseOfAnActiveLinkedTaskPreservesItsCalendarStatusAndSchedule()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Calendar Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Calendar Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Calendar Case");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CALENDAR-CANCEL", clientId, new DateTime(2026, 7, 15), 0m);
        request.ClientCaseIds = [caseId];
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(
            (await controller.Create(request, CancellationToken.None)).Result).Value);
        var dueAt = new DateTime(2026, 7, 20, 9, 30, 0, DateTimeKind.Utc);
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Calendar Client",
            Title = "Active task linked to invoice",
            Status = "inProgress",
            AssigneeName = "Calendar Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Calendar Admin",
            DueAt = dueAt,
            BillingInvoiceId = invoice.Id,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var result = await controller.Cancel(invoice.Id,
            new CancelInvoiceRequest { Reason = "Ошибочный счёт" }, CancellationToken.None);

        Assert.IsType<OkObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var stored = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id);
        Assert.Null(stored.BillingInvoiceId);
        Assert.Equal("inProgress", stored.Status);
        Assert.Equal(dueAt, stored.DueAt);
        Assert.Equal(caseId, stored.ClientCaseId);
    }

    [Fact]
    public async Task Cancel_RejectsPaidInvoiceWithoutMoneyDecision_AndKeepsTaskLinked()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Billing Case");
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Billing Client",
            Title = "Paid billable work",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-TASK-PAID", clientId, new DateTime(2026, 7, 15), 100m);
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 7, 16);
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        var invoice = Assert.IsType<InvoiceDto>(created.Value);

        var rejected = await controller.Cancel(
            invoice.Id,
            new CancelInvoiceRequest { Reason = "Ошибка" },
            CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(rejected.Result);

        db.ChangeTracker.Clear();
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        Assert.Equal(PaymentStatus.Completed, (await db.Payments.SingleAsync(item => item.Id == invoice.Id)).Status);
    }

    [Fact]
    public async Task Create_RejectsInternalClientTaskFromInvoice()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Internal Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Internal Billing Client");
        var caseId = await CreateClientCaseAsync(db, clientId, "Internal Billing Case");
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Internal Billing Client - Internal Billing Case",
            Title = "Unpaid client work",
            AssigneeName = "Internal Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Internal Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Internal,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-INTERNAL-1", clientId, new DateTime(2026, 7, 21), 0m);
        request.ClientCaseId = caseId;
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];

        var action = await controller.Create(request, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Contains("только ещё не выставленные платные задачи", Convert.ToString(badRequest.Value), StringComparison.OrdinalIgnoreCase);
        Assert.Null((await db.TaskJournalItems.SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
    }

    [Fact]
    public async Task Create_RejectsInvoiceForTerminatedContract()
    {
        await using var db = await CreateContextAsync();

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Terminated Contract");
        var contractId = await CreateContractAsync(db, clientId, "CTR-TERM-CREATE", ContractStatus.Terminated);
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-TERM-CREATE", clientId, new DateTime(2026, 4, 17), 11_000m);
        request.ContractId = contractId;

        var action = await controller.Create(request, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Contains("расторгнутому договору", Convert.ToString(badRequest.Value), StringComparison.OrdinalIgnoreCase);
        Assert.False(await db.Payments.AsNoTracking().AnyAsync(payment => payment.Account == "INV-TERM-CREATE"));
    }

    [Fact]
    public async Task Update_RejectsNewLinkToTerminatedContract()
    {
        await using var db = await CreateContextAsync();

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Terminated Link");
        var contractId = await CreateContractAsync(db, clientId, "CTR-TERM-LINK", ContractStatus.Terminated);
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-TERM-LINK", clientId, new DateTime(2026, 4, 18), 12_000m);
        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateRequest = CreateRequest("INV-TERM-LINK", clientId, new DateTime(2026, 4, 18), 12_000m);
        updateRequest.ContractId = contractId;

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(updateAction.Result);
        Assert.Contains("расторгнутому договору", Convert.ToString(badRequest.Value), StringComparison.OrdinalIgnoreCase);
        var stored = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Null(stored.ContractId);
    }

    [Fact]
    public async Task Update_AllowsSavingInvoiceAlreadyLinkedToTerminatedContract()
    {
        await using var db = await CreateContextAsync();

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Existing Terminated Contract");
        var contractId = await CreateContractAsync(db, clientId, "CTR-TERM-EXISTING");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-TERM-EXISTING", clientId, new DateTime(2026, 4, 19), 13_000m);
        createRequest.ContractId = contractId;
        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        await db.Contracts
            .Where(contract => contract.Id == contractId)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(contract => contract.Status, ContractStatus.Terminated)
                .SetProperty(contract => contract.TerminationDate, new DateTime(2026, 4, 20))
                .SetProperty(contract => contract.TerminationTerms, "Договор расторгнут после выставления счета"));

        var updateRequest = CreateRequest("INV-TERM-EXISTING", clientId, new DateTime(2026, 4, 19), 13_500m);
        updateRequest.ContractId = contractId;

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updated = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(contractId, updated.ContractId);
        Assert.Equal(13_500m, updated.Amount);
    }

    [Fact]
    public async Task Get_FiltersByWorkflowStatus()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Workflow");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var approvedRequest = CreateRequest("INV-WF-APPROVED", clientId, new DateTime(2026, 4, 15), 10_000m);
        approvedRequest.Status = PaymentStatus.Completed;
        approvedRequest.PaidDate = new DateTime(2026, 4, 16);
        approvedRequest.WorkflowStatus = InvoiceWorkflowStatus.Approved;
        await controller.Create(approvedRequest, CancellationToken.None);

        var signingRequest = CreateRequest("INV-WF-SIGN", clientId, new DateTime(2026, 4, 16), 8_000m);
        signingRequest.WorkflowStatus = InvoiceWorkflowStatus.OnSigning;
        await controller.Create(signingRequest, CancellationToken.None);

        var action = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: null,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: null,
            type: null,
            sortBy: null,
            sortDir: null,
            clientRole: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            workflowStatus: InvoiceWorkflowStatus.Approved);

        var ok = Assert.IsType<OkObjectResult>(action);
        var items = GetAnonymousProperty<List<InvoiceDto>>(ok.Value, "items");
        var item = Assert.Single(items);
        Assert.Equal("INV-WF-APPROVED", item.Number);
        Assert.Equal(InvoiceWorkflowStatus.Approved, item.WorkflowStatus);
    }

    [Fact]
    public async Task Create_NormalizesInvoiceCalendarDatesWithoutUtcMarker()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Local Dates");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var request = CreateRequest(
            "INV-DATE-KIND",
            clientId,
            new DateTime(2026, 6, 4, 23, 30, 0, DateTimeKind.Utc),
            12_000m);
        request.DueDate = new DateTime(2026, 6, 10, 22, 15, 0, DateTimeKind.Utc);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 6, 7, 21, 45, 0, DateTimeKind.Utc);

        var action = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        AssertLocalDate(new DateTime(2026, 6, 4), dto.Date);
        AssertLocalDate(new DateTime(2026, 6, 10), dto.DueDate);
        AssertLocalDate(new DateTime(2026, 6, 7), dto.PaidDate);

        var json = JsonSerializer.Serialize(new { dto.Date, dto.DueDate, dto.PaidDate });
        Assert.DoesNotContain("Z", json, StringComparison.Ordinal);

        db.ChangeTracker.Clear();
        var stored = await db.Payments
            .AsNoTracking()
            .Include(payment => payment.Invoice)
            .SingleAsync(payment => payment.Id == dto.Id);

        AssertLocalDate(new DateTime(2026, 6, 4), stored.AccountDate);
        AssertLocalDate(new DateTime(2026, 6, 10), stored.Date);
        AssertLocalDate(new DateTime(2026, 6, 7), stored.PaidDate);
        AssertLocalDate(new DateTime(2026, 6, 7), stored.LastPaymentDate);
        Assert.NotNull(stored.Invoice);
        AssertLocalDate(new DateTime(2026, 6, 4), stored.Invoice!.Date);
    }

    [Fact]
    public async Task SigningWorkflowActions_UpdateStatusAndTimestamps()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Signing");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createAction = await controller.Create(
            CreateRequest("INV-SIGN-1", clientId, new DateTime(2026, 4, 20), 12_000m),
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var sendAction = await controller.SendToSigning(createdDto.Id, CancellationToken.None);

        var sendOk = Assert.IsType<OkObjectResult>(sendAction.Result);
        var sentDto = Assert.IsType<InvoiceDto>(sendOk.Value);
        Assert.Equal(InvoiceWorkflowStatus.OnSigning, sentDto.WorkflowStatus);
        Assert.NotNull(sentDto.SentForSigningAt);
        Assert.Equal(DateTimeKind.Utc, sentDto.SentForSigningAt.Value.Kind);
        Assert.Null(sentDto.SignedAt);

        var signAction = await controller.MarkSigned(createdDto.Id, CancellationToken.None);

        var signOk = Assert.IsType<OkObjectResult>(signAction.Result);
        var signedDto = Assert.IsType<InvoiceDto>(signOk.Value);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, signedDto.WorkflowStatus);
        Assert.NotNull(signedDto.SentForSigningAt);
        Assert.NotNull(signedDto.SignedAt);
        Assert.Equal(DateTimeKind.Utc, signedDto.SentForSigningAt.Value.Kind);
        Assert.Equal(DateTimeKind.Utc, signedDto.SignedAt.Value.Kind);
        Assert.Contains("Z", JsonSerializer.Serialize(new { signedDto.SentForSigningAt, signedDto.SignedAt }), StringComparison.Ordinal);

        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, stored.InvoiceWorkflowStatus);
        Assert.NotNull(stored.InvoiceSentForSigningAt);
        Assert.NotNull(stored.InvoiceSignedAt);
        Assert.Equal(PaymentStatus.Pending, stored.Status);
    }

    [Fact]
    public async Task Update_PersistsSignedWorkflowStatusAcrossSiblingInvoiceRows()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Sibling Status");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createAction = await controller.Create(
            CreateRequest("INV-SIGN-SIBLING", clientId, new DateTime(2026, 4, 20), 12_000m),
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        db.Payments.Add(new Payment
        {
            Account = parent.Account,
            AccountDate = parent.AccountDate,
            Amount = 6_000m,
            ClientId = parent.ClientId,
            CreatedAt = DateTime.UtcNow,
            Date = parent.Date.AddDays(30),
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = parent.InvoiceId,
            InvoiceWorkflowStatus = InvoiceWorkflowStatus.NotSigned,
            PlannedDate = parent.Date.AddDays(30),
            Status = PaymentStatus.Pending,
            Type = parent.Type,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-SIGN-SIBLING", clientId, new DateTime(2026, 4, 20), 12_000m);
        updateRequest.WorkflowStatus = InvoiceWorkflowStatus.SignedByClient;

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, dto.WorkflowStatus);
        Assert.NotNull(dto.SentForSigningAt);
        Assert.NotNull(dto.SignedAt);

        db.ChangeTracker.Clear();
        var invoiceRows = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == parent.InvoiceId && payment.DocumentKind == DocumentKind.Invoice)
            .OrderBy(payment => payment.Id)
            .ToListAsync();

        Assert.Equal(2, invoiceRows.Count);
        Assert.All(invoiceRows, row =>
        {
            Assert.Equal(InvoiceWorkflowStatus.SignedByClient, row.InvoiceWorkflowStatus);
            Assert.NotNull(row.InvoiceSentForSigningAt);
            Assert.NotNull(row.InvoiceSignedAt);
        });
    }

    [Fact]
    public async Task UpdateWorkflowStatus_PersistsStatusAcrossSiblingInvoiceRows()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Quick Sibling Status");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createAction = await controller.Create(
            CreateRequest("INV-SIGN-QUICK-SIBLING", clientId, new DateTime(2026, 4, 20), 12_000m),
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        db.Payments.Add(new Payment
        {
            Account = parent.Account,
            AccountDate = parent.AccountDate,
            Amount = 18_000m,
            ClientId = parent.ClientId,
            CreatedAt = DateTime.UtcNow,
            Date = parent.Date.AddDays(30),
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = parent.InvoiceId,
            InvoiceWorkflowStatus = InvoiceWorkflowStatus.NotSigned,
            PlannedDate = parent.Date.AddDays(30),
            Status = PaymentStatus.Pending,
            Type = parent.Type,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateAction = await controller.UpdateWorkflowStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest { Status = InvoiceWorkflowStatus.SignedByClient },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, dto.WorkflowStatus);

        db.ChangeTracker.Clear();
        var statuses = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == parent.InvoiceId && payment.DocumentKind == DocumentKind.Invoice)
            .Select(payment => payment.InvoiceWorkflowStatus)
            .Distinct()
            .ToListAsync();

        var status = Assert.Single(statuses);
        Assert.Equal(InvoiceWorkflowStatus.SignedByClient, status);
    }

    [Fact]
    public async Task UpdateWorkflowStatus_AcceptsRequiresClientSignature_WithoutChangingPaymentStatus()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Signature Required");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-SIGN-REQUIRED", clientId, new DateTime(2026, 4, 21), 9_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 22);

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateAction = await controller.UpdateWorkflowStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest { Status = InvoiceWorkflowStatus.RequiresClientSignature },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Completed, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.RequiresClientSignature, dto.WorkflowStatus);
        Assert.True(dto.IsPaid);
        Assert.Equal(new DateTime(2026, 4, 22), dto.PaidDate);
        Assert.Null(dto.SentForSigningAt);
        Assert.Null(dto.SignedAt);

        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Completed, stored.Status);
        Assert.Equal(InvoiceWorkflowStatus.RequiresClientSignature, stored.InvoiceWorkflowStatus);
        Assert.True(stored.IsPaid);
        Assert.Equal(new DateTime(2026, 4, 22), stored.PaidDate);
    }

    [Fact]
    public async Task UpdateWorkflowStatus_RequiresReason_WhenUserSettingEnabled()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(
            db,
            "Strict Manager",
            roleName: "admin",
            requiresFinancialActionReason: true);
        var clientId = await CreateClientAsync(db, "Client Reason Required");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createAction = await controller.Create(
            CreateRequest("INV-REASON-REQUIRED", clientId, new DateTime(2026, 4, 23), 9_000m),
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateAction = await controller.UpdateWorkflowStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest { Status = InvoiceWorkflowStatus.OnApproval },
            CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(updateAction.Result);

        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(InvoiceWorkflowStatus.Draft, stored.InvoiceWorkflowStatus);
    }

    [Fact]
    public async Task UpdateWorkflowStatus_WritesReasonToAuditJournal()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(
            db,
            "Strict Manager",
            roleName: "admin",
            requiresFinancialActionReason: true);
        var clientId = await CreateClientAsync(db, "Client Reason Journal");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createAction = await controller.Create(
            CreateRequest("INV-REASON-JOURNAL", clientId, new DateTime(2026, 4, 24), 9_000m),
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateAction = await controller.UpdateWorkflowStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest
            {
                Status = InvoiceWorkflowStatus.OnApproval,
                Reason = "Отправлено руководителю на согласование",
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(InvoiceWorkflowStatus.OnApproval, dto.WorkflowStatus);

        var auditEvent = await db.ObjectAuditEvents
            .AsNoTracking()
            .OrderByDescending(item => item.Id)
            .FirstAsync(item =>
                item.ObjectType == "payment"
                && item.ObjectId == createdDto.Id
                && item.Action == "Updated");

        Assert.NotNull(auditEvent.MetadataJson);
        using var metadata = JsonDocument.Parse(auditEvent.MetadataJson!);
        Assert.Contains("InvoiceWorkflowStatus", auditEvent.MetadataJson);
        Assert.Equal(
            "Отправлено руководителю на согласование",
            metadata.RootElement.GetProperty("reason").GetString());
    }

    [Fact]
    public async Task Cancel_StoresReasonAndCancelsGeneratedInstallments()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Cancel");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CANCEL-1", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: new DateTime(2026, 4, 20),
            new DateTime(2026, 5, 20),
            new DateTime(2026, 6, 20));

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest { Reason = "Клиент отказался от услуги" },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.Cancelled, dto.WorkflowStatus);
        Assert.NotNull(dto.CancelledAt);
        Assert.Equal(actorUserId, dto.CancelledByUserId);
        Assert.Equal("Клиент отказался от услуги", dto.CancelledReason);

        db.ChangeTracker.Clear();
        var storedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedParent.Status);
        Assert.Equal(InvoiceWorkflowStatus.Cancelled, storedParent.InvoiceWorkflowStatus);
        Assert.NotNull(storedParent.InvoiceCancelledAt);
        Assert.Equal(actorUserId, storedParent.InvoiceCancelledByUserId);
        Assert.Equal("Клиент отказался от услуги", storedParent.InvoiceCancelledReason);
        Assert.Contains("Счёт аннулирован", storedParent.SystemNotes, StringComparison.Ordinal);

        var installments = await LoadInstallmentPaymentsAsync(db, storedParent.InvoiceId!.Value, storedParent.Id);
        Assert.Equal(2, installments.Count);
        Assert.All(installments, installment =>
        {
            Assert.Equal(PaymentStatus.Cancelled, installment.Status);
            Assert.False(installment.IsPaid);
            Assert.Equal(0m, installment.PaidAmount);
            Assert.Contains("Платёж рассрочки аннулирован", installment.SystemNotes, StringComparison.Ordinal);
        });
    }

    [Fact]
    public async Task Cancel_CancelsLinkedActs()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client With Act");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CANCEL-ACT", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: new DateTime(2026, 4, 20),
            new DateTime(2026, 5, 20),
            new DateTime(2026, 6, 20));

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var linkedAct = new Act
        {
            Number = "ACT-CANCEL-LINKED",
            Title = "Linked act",
            Date = new DateTime(2026, 4, 21),
            Amount = 12_000m,
            ClientId = clientId,
            InvoiceId = createdDto.Id,
            InvoiceNumber = request.Number,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            SignedAt = new DateTime(2026, 4, 22),
        };
        var unrelatedAct = new Act
        {
            Number = "ACT-CANCEL-OTHER",
            Title = "Unrelated act",
            Date = new DateTime(2026, 4, 21),
            Amount = 12_000m,
            ClientId = clientId,
            InvoiceNumber = request.Number,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            SignedAt = new DateTime(2026, 4, 22),
        };
        db.Acts.AddRange(linkedAct, unrelatedAct);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest { Reason = "Работа прекращена" },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);

        db.ChangeTracker.Clear();
        var storedLinkedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == linkedAct.Id);
        Assert.Equal(ActStatus.Terminated, storedLinkedAct.Status);
        Assert.Equal(ActWorkflowStatus.Cancelled, storedLinkedAct.WorkflowStatus);
        Assert.NotNull(storedLinkedAct.CancelledAt);
        Assert.Equal(actorUserId, storedLinkedAct.CancelledByUserId);
        Assert.Equal("Работа прекращена", storedLinkedAct.CancelledReason);
        Assert.Contains("Акт аннулирован вместе со счётом №INV-CANCEL-ACT", storedLinkedAct.Comment, StringComparison.Ordinal);
        Assert.Contains("Работа прекращена", storedLinkedAct.Comment, StringComparison.Ordinal);

        var storedUnrelatedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == unrelatedAct.Id);
        Assert.Equal(ActStatus.Signed, storedUnrelatedAct.Status);
        Assert.Equal(ActWorkflowStatus.Signed, storedUnrelatedAct.WorkflowStatus);

        var storedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var installments = await LoadInstallmentPaymentsAsync(db, storedParent.InvoiceId!.Value, storedParent.Id);
        Assert.Equal(2, installments.Count);
        Assert.All(installments, installment => Assert.Equal(PaymentStatus.Cancelled, installment.Status));
    }

    [Fact]
    public async Task Cancel_RejectsInvoiceWithReceivedMoney()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Paid Cancel");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CANCEL-PAID", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 21);

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest { Reason = "Ошибка в счёте" },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(cancelAction.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("полученной оплатой", message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Cancel_PaidInvoiceWithAdvanceAction_CreatesClientBalanceCredit()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Paid Advance");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CANCEL-ADV", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 21);

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Ошибочный счёт",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.LeaveAsAdvance,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.Cancelled, dto.WorkflowStatus);
        Assert.Equal(0m, dto.PaidAmount);

        db.ChangeTracker.Clear();
        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedPayment.Status);
        Assert.Equal(0m, storedPayment.PaidAmount);
        Assert.False(storedPayment.IsPaid);
        Assert.Null(storedPayment.PaidDate);
        Assert.Null(storedPayment.LastPaymentDate);
        Assert.Contains("аванс контрагента", storedPayment.SystemNotes, StringComparison.OrdinalIgnoreCase);

        var balanceTransaction = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync();
        Assert.Equal(clientId, balanceTransaction.ClientId);
        Assert.Equal(storedPayment.InvoiceId, balanceTransaction.InvoiceId);
        Assert.Equal(createdDto.Id, balanceTransaction.PaymentId);
        Assert.Equal(12_000m, balanceTransaction.Amount);
        Assert.Equal(ClientBalanceTransactionType.AdvanceFromCancelledInvoice, balanceTransaction.Type);
        Assert.Equal(ClientBalanceDirection.Credit, balanceTransaction.Direction);
        Assert.Equal(ClientBalanceService.BuildCancelledInvoiceAdvanceKey(createdDto.Id), balanceTransaction.ExternalKey);
        Assert.Contains("Ошибочный счёт", balanceTransaction.Description, StringComparison.Ordinal);

        var balance = await ClientBalanceService.GetBalanceAsync(db, clientId);
        Assert.Equal(12_000m, balance);
    }

    [Fact]
    public async Task Cancel_PaidLegalEntityInvoiceWithAdvanceAction_CreatesLegalEntityBalanceCredit()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var legalEntityId = await CreateLegalEntityAsync(db, "Legal Entity Advance");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateLegalEntityRequest("INV-CANCEL-LEGAL-ADV", legalEntityId, new DateTime(2026, 4, 20), 12_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 21);

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Legal entity advance",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.LeaveAsAdvance,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);
        Assert.Equal(0m, dto.PaidAmount);

        db.ChangeTracker.Clear();
        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Null(storedPayment.ClientId);
        Assert.Equal(legalEntityId, storedPayment.LegalEntityId);
        Assert.Equal(PaymentStatus.Cancelled, storedPayment.Status);

        var balanceTransaction = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync();
        Assert.Null(balanceTransaction.ClientId);
        Assert.Equal(legalEntityId, balanceTransaction.LegalEntityId);
        Assert.Equal(storedPayment.InvoiceId, balanceTransaction.InvoiceId);
        Assert.Equal(createdDto.Id, balanceTransaction.PaymentId);
        Assert.Equal(12_000m, balanceTransaction.Amount);
        Assert.Equal(ClientBalanceTransactionType.AdvanceFromCancelledInvoice, balanceTransaction.Type);
        Assert.Equal(ClientBalanceDirection.Credit, balanceTransaction.Direction);

        var balance = await ClientBalanceService.GetLegalEntityBalanceAsync(db, legalEntityId);
        Assert.Equal(12_000m, balance);
    }

    [Fact]
    public async Task Cancel_InstallmentInvoiceWithPaidGeneratedPayment_TransfersPaidAmountToAdvance()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Installment Advance");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-CANCEL-INST-ADV", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: new DateTime(2026, 4, 20),
            new DateTime(2026, 5, 20),
            new DateTime(2026, 6, 20));

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var storedParent = await db.Payments.SingleAsync(payment => payment.Id == createdDto.Id);
        var generatedPayment = await db.Payments
            .Where(payment =>
                payment.InvoiceId == storedParent.InvoiceId
                && payment.Id != storedParent.Id
                && payment.SystemNotes != null
                && payment.SystemNotes.Contains(InstallmentPaymentMarker))
            .OrderBy(payment => payment.Id)
            .FirstAsync();
        generatedPayment.Status = PaymentStatus.Completed;
        generatedPayment.PaidAmount = generatedPayment.Amount;
        generatedPayment.IsPaid = true;
        generatedPayment.PaidDate = new DateTime(2026, 5, 21);
        generatedPayment.LastPaymentDate = new DateTime(2026, 5, 21);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Отмена рассрочки",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.LeaveAsAdvance,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);

        db.ChangeTracker.Clear();
        var installments = await LoadInstallmentPaymentsAsync(db, storedParent.InvoiceId!.Value, storedParent.Id);
        Assert.All(installments, installment =>
        {
            Assert.Equal(PaymentStatus.Cancelled, installment.Status);
            Assert.False(installment.IsPaid);
            Assert.Equal(0m, installment.PaidAmount);
        });

        var balanceTransaction = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync();
        Assert.Equal(generatedPayment.Amount, balanceTransaction.Amount);
        Assert.Equal(ClientBalanceTransactionType.AdvanceFromCancelledInvoice, balanceTransaction.Type);

        var balance = await ClientBalanceService.GetBalanceAsync(db, clientId);
        Assert.Equal(generatedPayment.Amount, balance);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Cancel_UnpaidInstallmentsOnly_PreservesPaidGeneratedPayment(bool closePartialRemainder)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Keep Paid Installment");
        var contractId = await CreateContractAsync(db, clientId, "CTR-KEEP-PAID");
        var caseId = await CreateClientCaseAsync(db, clientId, "Installment Case");
        var billableTask = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId,
            ObjectName = "Client Keep Paid Installment - Installment Case",
            Title = "Billable installment work",
            AssigneeName = "Admin User",
            AuthorUserId = actorUserId,
            AuthorName = "Admin User",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(billableTask);
        await db.SaveChangesAsync();
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var invoiceDate = DateTime.UtcNow.Date.AddDays(5);
        var request = CreateRequest("INV-CANCEL-UNPAID-INST", clientId, invoiceDate, 12_000m);
        request.ContractId = contractId;
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [billableTask.Id];
        request.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: invoiceDate,
            invoiceDate.AddDays(15),
            invoiceDate.AddDays(45));

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var storedParent = await db.Payments.SingleAsync(payment => payment.Id == createdDto.Id);
        var generatedPayments = await db.Payments
            .Where(payment =>
                payment.InvoiceId == storedParent.InvoiceId
                && payment.Id != storedParent.Id
                && payment.SystemNotes != null
                && payment.SystemNotes.Contains(InstallmentPaymentMarker))
            .OrderBy(payment => payment.Date)
            .ToListAsync();
        var paidInstallment = generatedPayments[0];
        var amountPaid = closePartialRemainder ? 500m : paidInstallment.Amount;
        var partialRemainder = paidInstallment.Amount - amountPaid;
        paidInstallment.Status = closePartialRemainder ? PaymentStatus.Processing : PaymentStatus.Completed;
        paidInstallment.PaidAmount = amountPaid;
        paidInstallment.IsPaid = !closePartialRemainder;
        paidInstallment.PaidDate = paidInstallment.Date;
        paidInstallment.LastPaymentDate = paidInstallment.Date;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var stale = await controller.Cancel(createdDto.Id, new CancelInvoiceRequest
        {
            Reason = "Проверка изменившегося графика",
            CancellationScope = InvoiceCancellationScope.UnpaidInstallmentsOnly,
            ExpectedUnpaidInstallmentAmount = generatedPayments[1].Amount + 1m,
        }, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(stale.Result);
        var wrongContract = await controller.Cancel(createdDto.Id, new CancelInvoiceRequest
        {
            Reason = "Проверка связи с договором",
            CancellationScope = InvoiceCancellationScope.UnpaidInstallmentsOnly,
            ExpectedUnpaidInstallmentAmount = generatedPayments[1].Amount,
            ExpectedContractId = int.MaxValue,
        }, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(wrongContract.Result);
        Assert.NotEqual(PaymentStatus.Cancelled,
            (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == generatedPayments[1].Id)).Status);

        var contracts = new ContractsController(db, new NoopFormRequirementsService())
        {
            ControllerContext = controller.ControllerContext,
        };
        async Task<ContractTerminationInvoiceDto> ReadScheduleAsync()
        {
            db.ChangeTracker.Clear();
            var read = await contracts.GetTerminationCheck(contractId, CancellationToken.None);
            var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(read.Result).Value);
            var row = Assert.Single(check.Invoices);
            db.ChangeTracker.Clear();
            return row;
        }
        var versionBeforeDateChange = Assert.IsType<string>((await ReadScheduleAsync()).InstallmentCancellationVersion);
        var unpaid = await db.Payments.SingleAsync(payment => payment.Id == generatedPayments[1].Id);
        unpaid.PlannedDate = unpaid.PlannedDate.AddDays(3);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var sameAmountChangedSchedule = await controller.Cancel(createdDto.Id, new CancelInvoiceRequest
        {
            Reason = "График поменялся без изменения суммы",
            CancellationScope = InvoiceCancellationScope.UnpaidInstallmentsOnly,
            ExpectedUnpaidInstallmentAmount = generatedPayments[1].Amount,
            ExpectedContractId = contractId,
            ExpectedInstallmentCancellationVersion = versionBeforeDateChange,
        }, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(sameAmountChangedSchedule.Result);
        Assert.NotEqual(PaymentStatus.Cancelled,
            (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == unpaid.Id)).Status);
        var schedule = await ReadScheduleAsync();
        var currentVersion = Assert.IsType<string>(schedule.InstallmentCancellationVersion);
        Assert.NotEqual(versionBeforeDateChange, currentVersion);
        Assert.Equal(closePartialRemainder ? generatedPayments[1].Amount + partialRemainder : 0m,
            schedule.ClosableInstallmentOutstanding);

        var cancellation = new CancelInvoiceRequest
        {
            Reason = "Оставить оплаченную часть",
            CancellationScope = closePartialRemainder ? InvoiceCancellationScope.InstallmentRemainders : InvoiceCancellationScope.UnpaidInstallmentsOnly,
            ExpectedUnpaidInstallmentAmount = generatedPayments[1].Amount + partialRemainder,
            ExpectedContractId = contractId,
            ExpectedInstallmentCancellationVersion = currentVersion,
        };
        foreach (var status in new[] { ContractStatus.Terminated, ContractStatus.Cancelled })
        {
            var contract = await db.Contracts.SingleAsync(item => item.Id == contractId);
            contract.Status = status;
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();

            var rejected = Assert.IsType<ConflictObjectResult>((await controller.Cancel(createdDto.Id, cancellation, default)).Result);
            Assert.Contains("Договор уже закрыт", JsonSerializer.SerializeToElement(rejected.Value).GetProperty("message").GetString());
            Assert.Equal(unpaid.Status, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == unpaid.Id)).Status);
            Assert.Equal(amountPaid, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == paidInstallment.Id)).PaidAmount);
        }
        var reopened = await db.Contracts.SingleAsync(item => item.Id == contractId);
        reopened.Status = ContractStatus.Draft;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var invoiceEditorId = await CreateUserAsync(db, "Редактор счетов");
        var roleId = await db.Users.Where(user => user.Id == invoiceEditorId).Select(user => user.RoleId).SingleAsync();
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = roleId, Section = RolePermissionCatalog.Accounts, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All },
            new RolePermission { RoleId = roleId, Section = RolePermissionCatalog.Contracts, CanView = true, ViewScope = DataVisibilityScope.All });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var invoiceEditor = CreateController(db, isAdmin: false, userId: invoiceEditorId);
        Assert.IsType<ForbidResult>((await invoiceEditor.Cancel(createdDto.Id, cancellation, default)).Result);
        Assert.Equal(unpaid.Status, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == unpaid.Id)).Status);

        var cancelAction = await controller.Cancel(createdDto.Id, cancellation, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Processing, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, dto.WorkflowStatus);
        Assert.Equal(amountPaid, dto.PaidAmount);
        Assert.Equal(0m, dto.OutstandingAmount);
        Assert.Null(dto.CancelledAt);
        Assert.Null(dto.CancelledReason);
        Assert.Equal(createdDto.Id,
            (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == billableTask.Id)).BillingInvoiceId);

        db.ChangeTracker.Clear();
        var storedUpdatedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Processing, storedUpdatedParent.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, storedUpdatedParent.InvoiceWorkflowStatus);
        Assert.Equal(amountPaid, storedUpdatedParent.PaidAmount);
        Assert.Equal(12_000m, storedUpdatedParent.Amount);
        Assert.Null(storedUpdatedParent.InvoiceCancelledAt);
        Assert.Contains(closePartialRemainder ? "Закрыты остатки графика" : "Оплаченные платежи сохранены",
            storedUpdatedParent.SystemNotes, StringComparison.Ordinal);

        var installments = await LoadInstallmentPaymentsAsync(db, storedUpdatedParent.InvoiceId!.Value, storedUpdatedParent.Id);
        Assert.Equal(closePartialRemainder ? 3 : 2, installments.Count);
        var storedPaid = Assert.Single(installments, item => item.Id == paidInstallment.Id);
        Assert.Equal(PaymentStatus.Completed, storedPaid.Status);
        Assert.True(storedPaid.IsPaid);
        Assert.Equal(amountPaid, storedPaid.Amount);
        Assert.Equal(amountPaid, storedPaid.PaidAmount);
        Assert.Equal(paidInstallment.PaidDate, storedPaid.PaidDate);
        var storedUnpaid = Assert.Single(installments, item => item.Id == unpaid.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedUnpaid.Status);
        Assert.False(storedUnpaid.IsPaid);
        Assert.Equal(0m, storedUnpaid.PaidAmount);
        Assert.Contains("Неоплаченный платёж рассрочки отменён", storedUnpaid.SystemNotes, StringComparison.Ordinal);
        if (closePartialRemainder)
        {
            var closed = Assert.Single(installments, item => item.Id != paidInstallment.Id && item.Id != unpaid.Id);
            Assert.Equal(PaymentStatus.Cancelled, closed.Status);
            Assert.Equal(partialRemainder, closed.Amount);
            Assert.Equal(0m, closed.PaidAmount);
            var repair = await controller.RepairLegacyInstallments(storedUpdatedParent.InvoiceId.Value, dryRun: false);
            var repairSummary = Assert.IsType<InvoiceLegacyInstallmentRepairSummaryDto>(Assert.IsType<OkObjectResult>(repair.Result).Value);
            Assert.False(repairSummary.LegacyAggregateDetected);
            Assert.False(repairSummary.ConvertedLegacyAggregateDetected);
            Assert.Equal(0, repairSummary.CreatedPayments);
            Assert.Equal(3, (await LoadInstallmentPaymentsAsync(db, storedUpdatedParent.InvoiceId.Value, storedUpdatedParent.Id)).Count);
        }

        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());
        Assert.Empty(await db.MoneyOperations.AsNoTracking().ToListAsync());

        var clientCase = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == caseId);
        Assert.Contains("INV-CANCEL-UNPAID-INST", clientCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains(closePartialRemainder ? "закрыты неоплаченные остатки" : "отменены только неоплаченные платежи",
            clientCase.EventHistory, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Оставить оплаченную часть", clientCase.EventHistory, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(1000, 6000, 5000, 1)]
    [InlineData(6500, 5500, 6000, 2)]
    public async Task Cancel_PartOfInstallmentDebtStartsWithTheLastInstallment(
        int amountToClose, int firstAmount, int secondAmount, int cancelledCount)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Installment remainder admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Installment remainder client");
        var contractId = await CreateContractAsync(db, client, "CTR-PART-REMAINDER");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = DateTime.UtcNow.Date.AddDays(5);
        var invoiceRequest = CreateRequest("INV-PART-REMAINDER", client, date, 12_000m);
        invoiceRequest.ContractId = contractId;
        invoiceRequest.InstallmentPlan = CreateInstallmentPlanRequest(12_000m, date, date.AddDays(15), date.AddDays(45));
        var created = await controller.Create(invoiceRequest, default);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var installments = (await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId!.Value, invoice.Id))
            .OrderBy(payment => payment.PlannedDate).ThenBy(payment => payment.Id).ToList();
        Assert.Equal(2, installments.Count);
        var first = await db.Payments.SingleAsync(payment => payment.Id == installments[0].Id);
        first.Status = PaymentStatus.Processing;
        first.PaidAmount = 500m;
        first.PaidDate = date;
        first.LastPaymentDate = date;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var contracts = new ContractsController(db, new NoopFormRequirementsService()) { ControllerContext = controller.ControllerContext };
        var check = await contracts.GetTerminationCheck(contractId, default);
        var before = Assert.Single(Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(check.Result).Value).Invoices);
        Assert.Equal(11_500m, before.ClosableInstallmentOutstanding);
        db.ChangeTracker.Clear();

        var request = new CancelInvoiceRequest
        {
            Reason = "Часть долга прощена по соглашению",
            CancellationScope = InvoiceCancellationScope.InstallmentRemainders,
            ExpectedContractId = contractId,
            ExpectedUnpaidInstallmentAmount = before.ClosableInstallmentOutstanding,
            ExpectedInstallmentCancellationVersion = Assert.IsType<string>(before.InstallmentCancellationVersion),
            InstallmentAmountToClose = amountToClose + 0.001m,
        };
        Assert.IsType<BadRequestObjectResult>((await controller.Cancel(invoice.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        request.InstallmentAmountToClose = amountToClose;
        var last = await db.Payments.SingleAsync(payment => payment.Id == installments[1].Id);
        var originalClientId = last.ClientId;
        last.ClientId = await CreateClientAsync(db, "Different installment client");
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        Assert.IsType<NotFoundResult>((await controller.Cancel(invoice.Id, request, default)).Result);
        var unchanged = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId.Value, invoice.Id);
        Assert.Equal(2, unchanged.Count);
        Assert.Equal(12_000m, unchanged.Sum(payment => payment.Amount));
        Assert.Equal(500m, unchanged.Sum(payment => payment.PaidAmount));

        last = await db.Payments.SingleAsync(payment => payment.Id == installments[1].Id);
        last.ClientId = originalClientId;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var closed = await controller.Cancel(invoice.Id, request, default);
        var result = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(closed.Result).Value);
        Assert.Equal(12_000m, result.Amount);
        Assert.Equal(500m, result.PaidAmount);
        Assert.Equal(11_500m - amountToClose, result.OutstandingAmount);

        var stored = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId.Value, invoice.Id);
        var keptFirst = Assert.Single(stored, payment => payment.Id == installments[0].Id);
        var keptSecond = Assert.Single(stored, payment => payment.Id == installments[1].Id);
        Assert.Equal((decimal)firstAmount, keptFirst.Amount);
        Assert.Equal((decimal)secondAmount, keptSecond.Amount);
        Assert.Equal(500m, keptFirst.PaidAmount);
        Assert.Equal(date, keptFirst.PaidDate);
        var cancelled = stored.Where(payment => payment.Status == PaymentStatus.Cancelled).ToList();
        Assert.Equal(cancelledCount, cancelled.Count);
        Assert.Equal((decimal)amountToClose, cancelled.Sum(payment => payment.Amount));
        Assert.Empty(await db.MoneyOperations.ToListAsync());
        db.ChangeTracker.Clear();
        var refreshed = await contracts.GetTerminationCheck(contractId, default);
        var after = Assert.Single(Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(refreshed.Result).Value).Invoices);
        Assert.Equal(result.OutstandingAmount, after.Outstanding);
        Assert.Equal((decimal)amountToClose, after.CancelledOutstanding);
        Assert.NotEqual(before.InstallmentCancellationVersion, after.InstallmentCancellationVersion);
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.Cancel(invoice.Id, request, default)).Result);
    }

    [Theory]
    [InlineData(PaymentStatus.Processing, false)]
    [InlineData(PaymentStatus.Processing, true)]
    [InlineData(PaymentStatus.Overdue, false)]
    [InlineData(PaymentStatus.Overdue, true)]
    public async Task Cancel_DirectInvoiceRemainderKeepsTheReceiptOnTheOriginalInvoice(PaymentStatus status, bool closeInSteps)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Direct remainder admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Direct remainder client");
        var contractId = await CreateContractAsync(db, client, "CTR-DIRECT-REMAINDER");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = DateTime.UtcNow.Date.AddDays(-2);
        var invoiceRequest = CreateRequest("INV-DIRECT-REMAINDER", client, date, 1000m);
        invoiceRequest.ContractId = contractId;
        var created = await controller.Create(invoiceRequest, default);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var payment = await db.Payments.SingleAsync(item => item.Id == invoice.Id);
        payment.Status = status;
        payment.PaidAmount = 600m;
        payment.PaidDate = date;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var contracts = new ContractsController(db, new NoopFormRequirementsService()) { ControllerContext = controller.ControllerContext };
        var check = await contracts.GetTerminationCheck(contractId, default);
        var dto = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(check.Result).Value);
        var row = Assert.Single(dto.Invoices);
        Assert.Equal(600m, row.Paid);
        Assert.Equal(400m, row.ClosableDirectOutstanding);
        db.ChangeTracker.Clear();

        var request = new CancelInvoiceRequest
        {
            Reason = "Согласовано при расторжении",
            CancellationScope = InvoiceCancellationScope.DirectInvoiceRemainder,
            ExpectedContractId = contractId,
            ExpectedUnpaidInstallmentAmount = 400m,
            ExpectedInstallmentCancellationVersion = Assert.IsType<string>(row.InstallmentCancellationVersion),
        };
        if (closeInSteps)
        {
            request.InstallmentAmountToClose = 150.25m;
            var partial = await controller.Cancel(invoice.Id, request, default);
            var partialDto = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(partial.Result).Value);
            Assert.Equal(600m, partialDto.PaidAmount);
            Assert.Equal(249.75m, partialDto.OutstandingAmount);
            db.ChangeTracker.Clear();
            Assert.IsType<ConflictObjectResult>((await controller.Cancel(invoice.Id, request, default)).Result);
            db.ChangeTracker.Clear();
            var updated = await contracts.GetTerminationCheck(contractId, default);
            var updatedRow = Assert.Single(Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(updated.Result).Value).Invoices);
            Assert.Equal(249.75m, updatedRow.ClosableDirectOutstanding);
            Assert.Equal(150.25m, updatedRow.CancelledOutstanding);
            request.ExpectedUnpaidInstallmentAmount = 249.75m;
            request.ExpectedInstallmentCancellationVersion = Assert.IsType<string>(updatedRow.InstallmentCancellationVersion);
            request.InstallmentAmountToClose = null;
            db.ChangeTracker.Clear();
        }
        var closed = await controller.Cancel(invoice.Id, request, default);
        var result = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(closed.Result).Value);
        Assert.Equal(1000m, result.Amount);
        Assert.Equal(600m, result.PaidAmount);
        Assert.Equal(0m, result.OutstandingAmount);
        var records = await db.Payments.AsNoTracking().Where(item => item.InvoiceId == invoice.InvoiceEntityId).ToListAsync();
        Assert.Equal(closeInSteps ? 3 : 2, records.Count);
        var receipt = Assert.Single(records, item => item.Id == invoice.Id);
        Assert.Equal(600m, receipt.PaidAmount);
        Assert.Equal(date, receipt.PaidDate);
        Assert.False(receipt.IsPaid);
        var cancelled = records.Where(item => item.Id != invoice.Id).ToList();
        Assert.All(cancelled, item => { Assert.Equal(PaymentStatus.Cancelled, item.Status); Assert.Equal(0m, item.PaidAmount); });
        Assert.Equal(400m, cancelled.Sum(item => item.Amount));
        Assert.Empty(await db.MoneyOperations.ToListAsync());
        db.ChangeTracker.Clear();
        var afterClosure = await contracts.GetTerminationCheck(contractId, default);
        var refreshed = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(afterClosure.Result).Value);
        Assert.Equal(400m, Assert.Single(refreshed.Invoices).CancelledOutstanding);
        var version = Assert.IsType<string>(refreshed.SettlementVersion);
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.Cancel(invoice.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        var termination = await contracts.Terminate(contractId, new TerminateContractRequest
        {
            TerminationDate = date,
            Terms = "Соглашение сторон",
            Reason = "Согласовано при расторжении",
            AgreedAmount = 600m,
            SettlementVersion = version,
        }, default);
        var agreement = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(termination.Result).Value);
        Assert.Contains("По счетам уже отменено неоплаченных остатков: 400,00 ₽.", agreement.TerminationFinancialTerms);
    }

    [Fact]
    public async Task Cancel_ContractRemainderRechecksOtherInvoicesAndEnforcesTheAgreementAmount()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Agreement remainder admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Agreement remainder client");
        var contractId = await CreateContractAsync(db, client, "CTR-AGREEMENT-REMAINDER");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var contracts = new ContractsController(db, new NoopFormRequirementsService()) { ControllerContext = controller.ControllerContext };
        var date = DateTime.UtcNow.Date.AddDays(-2);
        var first = await CreatePartiallyPaidInvoiceAsync("INV-AGREEMENT-FIRST", 1_000m, 600m);
        var second = await CreatePartiallyPaidInvoiceAsync("INV-AGREEMENT-SECOND", 200m, 100m);
        var before = await ReadReviewAsync();
        var firstBefore = Assert.Single(before.Invoices, invoice => invoice.Id == first.Id);
        var secondBefore = Assert.Single(before.Invoices, invoice => invoice.Id == second.Id);
        Assert.Equal(500m, before.UnpaidInvoiceAmount);

        var competingClosure = await controller.Cancel(second.Id, Closure(secondBefore, before, 70m), default);
        Assert.IsType<OkObjectResult>(competingClosure.Result);
        db.ChangeTracker.Clear();

        var staged = Closure(firstBefore, before, 60m);
        staged.ContractAgreedAmount = 1_100m;
        var stale = Assert.IsType<ConflictObjectResult>((await controller.Cancel(first.Id, staged, default)).Result);
        Assert.Contains("Счета или платежи договора изменились", stale.Value?.ToString());

        var refreshed = await ReadReviewAsync();
        var firstRefreshed = Assert.Single(refreshed.Invoices, invoice => invoice.Id == first.Id);
        Assert.Equal(firstBefore.InstallmentCancellationVersion, firstRefreshed.InstallmentCancellationVersion);
        Assert.Equal(430m, refreshed.UnpaidInvoiceAmount);
        Assert.NotEqual(before.FinancialReviewVersion, refreshed.FinancialReviewVersion);
        staged.ExpectedContractFinancialReviewVersion = refreshed.FinancialReviewVersion;
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.Cancel(first.Id, staged, default)).Result);
        Assert.Equal(1, await db.Payments.AsNoTracking().CountAsync(payment => payment.InvoiceId == first.InvoiceEntityId));
        Assert.Empty(await db.MoneyOperations.AsNoTracking().ToListAsync());

        db.ChangeTracker.Clear();
        staged.InstallmentAmountToClose = 30m;
        var accepted = await controller.Cancel(first.Id, staged, default);
        var invoiceAfter = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(accepted.Result).Value);
        Assert.Equal(600m, invoiceAfter.PaidAmount);
        Assert.Equal(370m, invoiceAfter.OutstandingAmount);
        var after = await ReadReviewAsync();
        Assert.Equal(400m, after.UnpaidInvoiceAmount);
        Assert.Equal(100m, after.Invoices.Sum(invoice => invoice.CancelledOutstanding));

        CancelInvoiceRequest Closure(ContractTerminationInvoiceDto row, ContractTerminationCheckDto review, decimal amount) => new()
        {
            Reason = "Согласовано при расторжении",
            CancellationScope = InvoiceCancellationScope.DirectInvoiceRemainder,
            ExpectedContractId = contractId,
            ExpectedUnpaidInstallmentAmount = row.ClosableDirectOutstanding,
            ExpectedInstallmentCancellationVersion = Assert.IsType<string>(row.InstallmentCancellationVersion),
            ExpectedContractFinancialReviewVersion = Assert.IsType<string>(review.FinancialReviewVersion),
            InstallmentAmountToClose = amount,
        };

        async Task<InvoiceDto> CreatePartiallyPaidInvoiceAsync(string number, decimal total, decimal paid)
        {
            var request = CreateRequest(number, client, date, total);
            request.ContractId = contractId;
            var created = await controller.Create(request, default);
            var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
            var payment = await db.Payments.SingleAsync(item => item.Id == invoice.Id);
            payment.Status = PaymentStatus.Processing;
            payment.PaidAmount = paid;
            payment.PaidDate = date;
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            return invoice;
        }

        async Task<ContractTerminationCheckDto> ReadReviewAsync()
            => Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>((await contracts.GetTerminationCheck(contractId, default)).Result).Value);
    }

    [Fact]
    public async Task Cancel_OverdueDirectInvoiceRemainderRequiresConfirmedPaymentDate()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Direct remainder admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Direct remainder client");
        var contractId = await CreateContractAsync(db, client, "CTR-UNCONFIRMED-REMAINDER");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var invoiceRequest = CreateRequest("INV-UNCONFIRMED-REMAINDER", client, DateTime.UtcNow.Date.AddDays(-2), 1000m);
        invoiceRequest.ContractId = contractId;
        var created = await controller.Create(invoiceRequest, default);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var payment = await db.Payments.SingleAsync(item => item.Id == invoice.Id);
        payment.Status = PaymentStatus.Overdue;
        payment.PaidAmount = 600m;
        payment.PaidDate = DateTime.UtcNow.Date.AddDays(-1);
        await db.SaveChangesAsync();
        var contracts = new ContractsController(db, new NoopFormRequirementsService()) { ControllerContext = controller.ControllerContext };
        var before = await contracts.GetTerminationCheck(contractId, default);
        var beforeRow = Assert.Single(Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(before.Result).Value).Invoices);
        Assert.Equal(400m, beforeRow.ClosableDirectOutstanding);
        var originalVersion = Assert.IsType<string>(beforeRow.InstallmentCancellationVersion);

        payment.PaidDate = null;
        payment.LastPaymentDate = null;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var check = await contracts.GetTerminationCheck(contractId, default);
        var row = Assert.Single(Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(check.Result).Value).Invoices);
        Assert.Equal(400m, row.Outstanding);
        Assert.Equal(0m, row.ClosableDirectOutstanding);
        Assert.Null(row.InstallmentCancellationVersion);

        var request = new CancelInvoiceRequest
        {
            Reason = "Согласовано при расторжении",
            CancellationScope = InvoiceCancellationScope.DirectInvoiceRemainder,
            ExpectedContractId = contractId,
            ExpectedUnpaidInstallmentAmount = 400m,
            ExpectedInstallmentCancellationVersion = originalVersion,
        };
        Assert.IsType<ConflictObjectResult>((await controller.Cancel(invoice.Id, request, default)).Result);
        Assert.False(await db.Payments.AnyAsync(item => item.InvoiceId == invoice.InvoiceEntityId && item.Id != invoice.Id));
    }

    [Fact]
    public async Task Cancel_PaidInvoiceWithReallocateAction_AppliesCreditToTargetInvoice()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Reallocate");
        var sourceCaseId = await CreateClientCaseAsync(db, clientId, "Source Case Reallocate");
        var targetCaseId = await CreateClientCaseAsync(db, clientId, "Target Case Reallocate");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var sourceRequest = CreateRequest("INV-CANCEL-REALLOC-SRC", clientId, new DateTime(2026, 4, 20), 12_000m);
        sourceRequest.Status = PaymentStatus.Completed;
        sourceRequest.PaidDate = new DateTime(2026, 4, 21);
        sourceRequest.ClientCaseIds = [sourceCaseId];
        var sourceAction = await controller.Create(sourceRequest, CancellationToken.None);
        var sourceCreated = Assert.IsType<CreatedResult>(sourceAction.Result);
        var sourceDto = Assert.IsType<InvoiceDto>(sourceCreated.Value);

        var targetRequest = CreateRequest("INV-CANCEL-REALLOC-DST", clientId, new DateTime(2026, 4, 22), 12_000m);
        targetRequest.ClientCaseIds = [targetCaseId];
        var targetAction = await controller.Create(
            targetRequest,
            CancellationToken.None);
        var targetCreated = Assert.IsType<CreatedResult>(targetAction.Result);
        var targetDto = Assert.IsType<InvoiceDto>(targetCreated.Value);

        var cancelAction = await controller.Cancel(
            sourceDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Перевыставили счёт",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.Reallocate,
                TargetPaymentId = targetDto.Id,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);

        db.ChangeTracker.Clear();
        var storedSource = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == sourceDto.Id);
        var storedTarget = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == targetDto.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedSource.Status);
        Assert.Equal(0m, storedSource.PaidAmount);
        Assert.Equal(PaymentStatus.Completed, storedTarget.Status);
        Assert.Equal(12_000m, storedTarget.PaidAmount);
        Assert.Contains($"счёт #{targetDto.Id}", storedSource.SystemNotes, StringComparison.OrdinalIgnoreCase);

        var balanceTransactions = await db.ClientBalanceTransactions
            .AsNoTracking()
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Collection(
            balanceTransactions,
            credit =>
            {
                Assert.Equal(ClientBalanceTransactionType.AdvanceFromCancelledInvoice, credit.Type);
                Assert.Equal(ClientBalanceDirection.Credit, credit.Direction);
                Assert.Equal(12_000m, credit.Amount);
                Assert.Equal(sourceDto.Id, credit.PaymentId);
                Assert.Equal(ClientBalanceService.BuildCancelledInvoiceAdvanceKey(sourceDto.Id), credit.ExternalKey);
                Assert.Contains("INV-CANCEL-REALLOC-SRC", credit.Description, StringComparison.Ordinal);
            },
            debit =>
            {
                Assert.Equal(ClientBalanceTransactionType.CreditApplied, debit.Type);
                Assert.Equal(ClientBalanceDirection.Debit, debit.Direction);
                Assert.Equal(12_000m, debit.Amount);
                Assert.Equal(targetDto.Id, debit.PaymentId);
                Assert.Equal(ClientBalanceService.BuildCancelledInvoiceReallocationKey(sourceDto.Id, targetDto.Id), debit.ExternalKey);
                Assert.Contains("INV-CANCEL-REALLOC-SRC", debit.Description, StringComparison.Ordinal);
                Assert.Contains("INV-CANCEL-REALLOC-DST", debit.Description, StringComparison.Ordinal);
                Assert.Contains("Перевыставили счёт", debit.Description, StringComparison.Ordinal);
            });
        Assert.Contains($"аннулированному счёту #{sourceDto.Id}", storedTarget.SystemNotes, StringComparison.OrdinalIgnoreCase);

        var sourceCase = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == sourceCaseId);
        Assert.Contains("Счёт №INV-CANCEL-REALLOC-SRC", sourceCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("аннулирован", sourceCase.EventHistory, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("зачтена в счёт №INV-CANCEL-REALLOC-DST", sourceCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("Перевыставили счёт", sourceCase.EventHistory, StringComparison.Ordinal);

        var targetCase = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == targetCaseId);
        Assert.Contains("В счёт №INV-CANCEL-REALLOC-DST", targetCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("зачтена оплата по аннулированному счёту №INV-CANCEL-REALLOC-SRC", targetCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("Перевыставили счёт", targetCase.EventHistory, StringComparison.Ordinal);

        var balance = await ClientBalanceService.GetBalanceAsync(db, clientId);
        Assert.Equal(0m, balance);
    }

    [Fact]
    public async Task Cancel_PaidLegalEntityInvoiceWithReallocateAction_AppliesCreditToLegalEntityTarget()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var legalEntityId = await CreateLegalEntityAsync(db, "Legal Entity Reallocate");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var sourceRequest = CreateLegalEntityRequest("INV-CANCEL-LEGAL-REALLOC-SRC", legalEntityId, new DateTime(2026, 4, 20), 12_000m);
        sourceRequest.Status = PaymentStatus.Completed;
        sourceRequest.PaidDate = new DateTime(2026, 4, 21);
        var sourceAction = await controller.Create(sourceRequest, CancellationToken.None);
        var sourceCreated = Assert.IsType<CreatedResult>(sourceAction.Result);
        var sourceDto = Assert.IsType<InvoiceDto>(sourceCreated.Value);

        var targetAction = await controller.Create(
            CreateLegalEntityRequest("INV-CANCEL-LEGAL-REALLOC-DST", legalEntityId, new DateTime(2026, 4, 22), 12_000m),
            CancellationToken.None);
        var targetCreated = Assert.IsType<CreatedResult>(targetAction.Result);
        var targetDto = Assert.IsType<InvoiceDto>(targetCreated.Value);

        var cancelAction = await controller.Cancel(
            sourceDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Legal entity reallocate",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.Reallocate,
                TargetPaymentId = targetDto.Id,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);

        db.ChangeTracker.Clear();
        var storedSource = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == sourceDto.Id);
        var storedTarget = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == targetDto.Id);
        Assert.Null(storedSource.ClientId);
        Assert.Equal(legalEntityId, storedSource.LegalEntityId);
        Assert.Null(storedTarget.ClientId);
        Assert.Equal(legalEntityId, storedTarget.LegalEntityId);
        Assert.Equal(PaymentStatus.Cancelled, storedSource.Status);
        Assert.Equal(0m, storedSource.PaidAmount);
        Assert.Equal(PaymentStatus.Completed, storedTarget.Status);
        Assert.Equal(12_000m, storedTarget.PaidAmount);

        var balanceTransactions = await db.ClientBalanceTransactions
            .AsNoTracking()
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Collection(
            balanceTransactions,
            credit =>
            {
                Assert.Null(credit.ClientId);
                Assert.Equal(legalEntityId, credit.LegalEntityId);
                Assert.Equal(ClientBalanceTransactionType.AdvanceFromCancelledInvoice, credit.Type);
                Assert.Equal(ClientBalanceDirection.Credit, credit.Direction);
                Assert.Equal(12_000m, credit.Amount);
                Assert.Equal(sourceDto.Id, credit.PaymentId);
                Assert.Equal(ClientBalanceService.BuildCancelledInvoiceAdvanceKey(sourceDto.Id), credit.ExternalKey);
                Assert.Contains("INV-CANCEL-LEGAL-REALLOC-SRC", credit.Description, StringComparison.Ordinal);
            },
            debit =>
            {
                Assert.Null(debit.ClientId);
                Assert.Equal(legalEntityId, debit.LegalEntityId);
                Assert.Equal(ClientBalanceTransactionType.CreditApplied, debit.Type);
                Assert.Equal(ClientBalanceDirection.Debit, debit.Direction);
                Assert.Equal(12_000m, debit.Amount);
                Assert.Equal(targetDto.Id, debit.PaymentId);
                Assert.Equal(ClientBalanceService.BuildCancelledInvoiceReallocationKey(sourceDto.Id, targetDto.Id), debit.ExternalKey);
                Assert.Contains("INV-CANCEL-LEGAL-REALLOC-SRC", debit.Description, StringComparison.Ordinal);
                Assert.Contains("INV-CANCEL-LEGAL-REALLOC-DST", debit.Description, StringComparison.Ordinal);
                Assert.Contains("Legal entity reallocate", debit.Description, StringComparison.Ordinal);
            });
        Assert.Contains($"аннулированному счёту #{sourceDto.Id}", storedTarget.SystemNotes, StringComparison.OrdinalIgnoreCase);

        var balance = await ClientBalanceService.GetLegalEntityBalanceAsync(db, legalEntityId);
        Assert.Equal(0m, balance);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Cancel_PaidCashInvoiceWithRefundAction_CreatesExpenseOperationAndCashOrder(bool exhausted)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Refund");
        var caseId = await CreateClientCaseAsync(db, clientId, "Refund Case");
        var cashSourceId = await CreatePaymentSourceAsync(db, "Касса");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var request = CreateRequest("INV-CANCEL-REFUND", clientId, new DateTime(2026, 4, 20), 12_000m);
        request.Status = PaymentStatus.Completed;
        request.PaidDate = new DateTime(2026, 4, 21);
        request.PaymentSourceId = cashSourceId;
        request.ClientCaseIds = [caseId];

        var createAction = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        const string series = "РКО-2027-";
        var leading = series + new string('9', 64 - series.Length - 1);
        if (exhausted)
        {
            db.CashOrders.Add(new CashOrder
            {
                Number = leading + "9", Type = CashOrderType.Outgoing, Status = CashOrderStatus.Posted,
                Date = new DateTime(2027, 1, 1), Amount = 100m,
            });
        }
        db.CashOrders.Add(new CashOrder
        {
            Number = exhausted ? leading + "8" : series + "0002",
            Type = CashOrderType.Outgoing,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2027, 1, 1),
            Amount = 100m,
        });
        await db.SaveChangesAsync();
        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Возврат клиенту",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.Refund,
                RefundDate = new DateTime(2027, 1, 2),
            },
            CancellationToken.None);

        if (exhausted)
        {
            var conflict = Assert.IsType<ConflictObjectResult>(cancelAction.Result);
            Assert.Contains("РКО за 2027 год",
                JsonSerializer.SerializeToElement(conflict.Value).GetProperty("message").GetString(), StringComparison.Ordinal);
            db.ChangeTracker.Clear();
            var unchanged = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
            Assert.Equal(PaymentStatus.Completed, unchanged.Status);
            Assert.Equal(12_000m, unchanged.PaidAmount);
            Assert.Empty(await db.MoneyOperations.ToListAsync());
            Assert.Equal(2, await db.CashOrders.CountAsync());
            Assert.Empty(await db.ClientBalanceTransactions.ToListAsync());
            return;
        }

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Cancelled, dto.Status);

        db.ChangeTracker.Clear();
        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedPayment.Status);
        Assert.Equal(0m, storedPayment.PaidAmount);
        Assert.Contains("возвращена клиенту", storedPayment.SystemNotes, StringComparison.OrdinalIgnoreCase);

        var operation = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(MoneyOperationSource.Cash, operation.Source);
        Assert.Equal(MoneyOperationDirection.Expense, operation.Direction);
        Assert.Equal(MoneyOperationAccountingType.Fact, operation.AccountingType);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal(12_000m, operation.Amount);
        Assert.Equal(new DateTime(2027, 1, 2), operation.Date);
        Assert.Equal(storedPayment.InvoiceId, operation.LinkedInvoiceId);
        Assert.Equal("Возврат клиенту", operation.CategoryName);
        Assert.Contains("Возврат клиенту", operation.Purpose, StringComparison.Ordinal);

        var cashOrder = await db.CashOrders.AsNoTracking().SingleAsync(order => order.MoneyOperationId == operation.Id);
        Assert.Equal(CashOrderType.Outgoing, cashOrder.Type);
        Assert.Equal(CashOrderStatus.Posted, cashOrder.Status);
        Assert.Equal(12_000m, cashOrder.Amount);
        Assert.Equal(operation.Id, cashOrder.MoneyOperationId);
        Assert.Equal(storedPayment.InvoiceId, cashOrder.InvoiceId);
        Assert.Equal(clientId, cashOrder.ClientId);
        Assert.Equal("РКО-2027-0003", cashOrder.Number);

        var balance = await ClientBalanceService.GetBalanceAsync(db, clientId);
        Assert.Equal(0m, balance);

        var clientCase = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == caseId);
        Assert.Contains("Счёт №INV-CANCEL-REFUND", clientCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("аннулирован", clientCase.EventHistory, StringComparison.OrdinalIgnoreCase);
        Assert.Contains($"денежной операцией #{operation.Id}", clientCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("Возврат клиенту", clientCase.EventHistory, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Create_ExpenseInvoice_UsesExpenseClientAsCaseOwner()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var supplierId = await CreateClientAsync(db, "Supplier");
        var expenseClientId = await CreateClientAsync(db, "Expense Client");
        var expenseCaseId = await CreateClientCaseAsync(db, expenseClientId, "Expense Case");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-EXP-1", supplierId, new DateTime(2026, 4, 18), 7_500m);
        request.Type = PaymentType.Expense;
        request.ExpenseClientId = expenseClientId;
        request.ClientCaseIds = [expenseCaseId];

        var action = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);
        Assert.Equal(PaymentType.Expense, dto.Type);
        Assert.Equal(supplierId, dto.ClientId);
        Assert.Equal(expenseClientId, dto.ExpenseClientId);
        Assert.Equal(new[] { expenseCaseId }, dto.ClientCaseIds);

        db.ChangeTracker.Clear();

        var storedParent = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == dto.Id);
        Assert.Equal(supplierId, storedParent.ClientId);
        Assert.Equal(expenseClientId, storedParent.ExpenseClientId);
        Assert.Equal(expenseCaseId, storedParent.ClientCaseId);

        var storedCaseIds = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == dto.Id)
            .Select(item => item.ClientCaseId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { expenseCaseId }, storedCaseIds);
    }

    [Fact]
    public async Task Update_ReplacesInvoiceGraph_AndResyncsInstallmentsAndRelations()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Beta");
        var contractId1 = await CreateContractAsync(db, clientId, "CTR-600-A");
        var contractId2 = await CreateContractAsync(db, clientId, "CTR-600-B");
        var caseId1 = await CreateClientCaseAsync(db, clientId, "Case One");
        var caseId2 = await CreateClientCaseAsync(db, clientId, "Case Two");
        var actId1 = await CreateActAsync(db, clientId, "ACT-600-A");
        var actId2 = await CreateActAsync(db, clientId, "ACT-600-B");
        var responsibleId1 = await CreateUserAsync(db, "Responsible A");
        var responsibleId2 = await CreateUserAsync(db, "Responsible B");
        var serviceId1 = await CreateServiceAsync(db, "Service A");
        var serviceId2 = await CreateServiceAsync(db, "Service B");
        var paymentSourceId1 = await CreatePaymentSourceAsync(db, "Cash desk");
        var paymentSourceId2 = await CreatePaymentSourceAsync(db, "Wire");
        var incomeTypeId1 = await CreateIncomeTypeAsync(db, "Income A");
        var incomeTypeId2 = await CreateIncomeTypeAsync(db, "Income B");
        var dealTypeId1 = await CreateDealTypeAsync(db, "Deal A");
        var dealTypeId2 = await CreateDealTypeAsync(db, "Deal B");
        var paymentStatusId1 = await CreatePaymentStatusEntityAsync(db, "Status A");
        var paymentStatusId2 = await CreatePaymentStatusEntityAsync(db, "Status B");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-600", clientId, new DateTime(2026, 4, 10), 12_000m);
        createRequest.Status = PaymentStatus.Completed;
        createRequest.PaidDate = new DateTime(2026, 4, 11);
        createRequest.ContractId = contractId1;
        createRequest.ClientCaseIds = [caseId1];
        createRequest.ActIds = [actId1];
        createRequest.ClientCaseReference = " old-case-ref ";
        createRequest.ActReference = " old-act-ref ";
        createRequest.Description = " old description ";
        createRequest.IsNotForAccounting = true;
        createRequest.PaymentSourceId = paymentSourceId1;
        createRequest.ServiceId = serviceId1;
        createRequest.IncomeTypeId = incomeTypeId1;
        createRequest.DealTypeId = dealTypeId1;
        createRequest.PaymentStatusEntityId = paymentStatusId1;
        createRequest.ResponsibleIds = [responsibleId1, responsibleId2];
        createRequest.LineItems =
        [
            new InvoiceLineItemRequest
            {
                ServiceId = serviceId1,
                Name = "Initial service",
                Quantity = 1m,
                Unit = "service",
                Price = 12_000m,
            },
        ];
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var originalParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var originalInstallmentIds = (await LoadInstallmentPaymentsAsync(db, originalParent.InvoiceId!.Value, createdDto.Id))
            .Select(payment => payment.Id)
            .OrderBy(id => id)
            .ToArray();

        var historicalDate = new DateTime(2025, 4, 20);
        var historicalInvoice = await controller.Create(CreateRequest("INV-601", clientId, historicalDate, 100m), CancellationToken.None);
        Assert.IsType<CreatedResult>(historicalInvoice.Result);
        var historical = new Act
        {
            Number = "HISTORICAL-601",
            InvoiceNumber = "INV-601",
            ClientId = clientId,
            Date = historicalDate,
        };
        db.Acts.Add(historical);
        await db.SaveChangesAsync();

        var updateRequest = CreateRequest("INV-601", clientId, new DateTime(2026, 4, 20), 15_000m);
        updateRequest.Status = PaymentStatus.Pending;
        updateRequest.PaidDate = null;
        updateRequest.ContractId = contractId2;
        updateRequest.ClientCaseIds = [caseId2];
        updateRequest.ActIds = [actId2];
        updateRequest.ClientCaseReference = " new-case-ref ";
        updateRequest.ActReference = " new-act-ref ";
        updateRequest.Description = " new description ";
        updateRequest.IsNotForAccounting = false;
        updateRequest.PaymentSourceId = paymentSourceId2;
        updateRequest.ServiceId = serviceId2;
        updateRequest.IncomeTypeId = incomeTypeId2;
        updateRequest.DealTypeId = dealTypeId2;
        updateRequest.PaymentStatusEntityId = paymentStatusId2;
        updateRequest.ResponsibleIds = [responsibleId2];
        updateRequest.LineItems =
        [
            new InvoiceLineItemRequest
            {
                ServiceId = serviceId2,
                Name = "Updated service",
                Quantity = 3m,
                Unit = "hour",
                Price = 5_000m,
            },
        ];
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 15_000m,
            startDate: new DateTime(2026, 4, 20),
            new DateTime(2026, 5, 15),
            new DateTime(2026, 6, 15),
            new DateTime(2026, 7, 15));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);

        Assert.Equal("INV-601", updatedDto.Number);
        Assert.Equal(new DateTime(2026, 4, 20), updatedDto.Date);
        Assert.Equal(new DateTime(2026, 7, 15), updatedDto.DueDate);
        Assert.Equal(15_000m, updatedDto.Amount);
        Assert.Equal(PaymentStatus.Pending, updatedDto.Status);
        Assert.False(updatedDto.IsPaid);
        Assert.Null(updatedDto.PaidDate);
        Assert.Equal(new[] { caseId2 }, updatedDto.ClientCaseIds);
        Assert.Equal(new[] { actId2 }, updatedDto.ActIds);
        Assert.Equal(new[] { responsibleId2 }, updatedDto.Responsibles.Select(item => item.Id).ToArray());
        Assert.Single(updatedDto.LineItems);
        Assert.Equal("Updated service", updatedDto.LineItems[0].Name);

        db.ChangeTracker.Clear();

        var updatedParent = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == createdDto.Id);

        Assert.Equal("INV-601", updatedParent.Account);
        Assert.Equal(new DateTime(2026, 4, 20), updatedParent.AccountDate);
        Assert.Equal(new DateTime(2026, 7, 15), updatedParent.Date);
        Assert.Equal(15_000m, updatedParent.Amount);
        Assert.Equal(PaymentStatus.Pending, updatedParent.Status);
        Assert.False(updatedParent.IsPaid);
        Assert.Equal(0m, updatedParent.PaidAmount);
        Assert.Null(updatedParent.PaidDate);
        Assert.Equal(contractId2, updatedParent.ContractId);
        Assert.Equal(caseId2, updatedParent.ClientCaseId);
        Assert.Equal("new-case-ref", updatedParent.ClientCaseReference);
        Assert.Equal("new-act-ref", updatedParent.Notes);
        Assert.Equal("new description", updatedParent.Description);
        Assert.False(updatedParent.IsNotForAccounting);
        Assert.Equal(paymentSourceId2, updatedParent.PaymentSourceId);
        Assert.Equal(serviceId2, updatedParent.ServiceId);
        Assert.Equal(incomeTypeId2, updatedParent.IncomeTypeId);
        Assert.Equal(dealTypeId2, updatedParent.DealTypeId);
        Assert.Equal(paymentStatusId2, updatedParent.PaymentStatusId);

        var updatedResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => item.PaymentId == createdDto.Id)
            .Select(item => item.UserId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { responsibleId2 }, updatedResponsibleIds);

        var updatedCaseIds = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == createdDto.Id)
            .Select(item => item.ClientCaseId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { caseId2 }, updatedCaseIds);

        var updatedLineItems = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == createdDto.Id)
            .OrderBy(item => item.SortOrder)
            .ToListAsync();
        Assert.Single(updatedLineItems);
        Assert.Equal(serviceId2, updatedLineItems[0].ServiceId);
        Assert.Equal("Updated service", updatedLineItems[0].Name);
        Assert.Equal(3m, updatedLineItems[0].Quantity);
        Assert.Equal("hour", updatedLineItems[0].Unit);
        Assert.Equal(5_000m, updatedLineItems[0].Price);

        var detachedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId1);
        Assert.Null(detachedAct.InvoiceId);
        Assert.Null(detachedAct.InvoiceNumber);

        var attachedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId2);
        Assert.Equal(createdDto.Id, attachedAct.InvoiceId);
        Assert.Equal("INV-601", attachedAct.InvoiceNumber);
        var savedHistorical = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == historical.Id);
        Assert.Null(savedHistorical.InvoiceId);
        Assert.Equal("INV-601", savedHistorical.InvoiceNumber);

        var updatedInstallments = await LoadInstallmentPaymentsAsync(db, updatedParent.InvoiceId!.Value, createdDto.Id);
        Assert.Equal(3, updatedInstallments.Count);
        Assert.Equal(new[] { new DateTime(2026, 5, 15), new DateTime(2026, 6, 15), new DateTime(2026, 7, 15) }, updatedInstallments.Select(item => item.Date).ToArray());
        Assert.Contains(originalInstallmentIds[0], updatedInstallments.Select(item => item.Id));
        Assert.Contains(originalInstallmentIds[1], updatedInstallments.Select(item => item.Id));
        Assert.Single(updatedInstallments.Select(item => item.Id).Except(originalInstallmentIds));
        Assert.All(updatedInstallments, installment =>
        {
            Assert.Equal("INV-601", installment.Account);
            Assert.Equal(new DateTime(2026, 4, 20), installment.AccountDate);
            Assert.Equal(clientId, installment.ClientId);
            Assert.Equal(contractId2, installment.ContractId);
            Assert.Equal(caseId2, installment.ClientCaseId);
            Assert.Equal(paymentSourceId2, installment.PaymentSourceId);
            Assert.Equal(serviceId2, installment.ServiceId);
            Assert.Equal(incomeTypeId2, installment.IncomeTypeId);
            Assert.Equal(dealTypeId2, installment.DealTypeId);
            Assert.Equal(paymentStatusId2, installment.PaymentStatusId);
        });
        Assert.All(updatedInstallments, installment =>
        {
            Assert.Equal(new[] { caseId2 }, installment.InvoiceClientCases.Select(link => link.ClientCaseId).ToArray());
        });

        var updatedInstallmentResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => updatedInstallments.Select(payment => payment.Id).Contains(item.PaymentId))
            .Select(item => item.UserId)
            .Distinct()
            .ToListAsync();
        Assert.Equal(new[] { responsibleId2 }, updatedInstallmentResponsibleIds);
    }

    [Fact]
    public async Task Update_WithoutReplacingInstallmentPlan_SyncsGeneratedInstallmentCaseLinks()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Installment Case Sync Client");
        var contractId = await CreateContractAsync(db, clientId, "CTR-CASE-SYNC");
        var caseId1 = await CreateClientCaseAsync(db, clientId, "Initial Case");
        var caseId2 = await CreateClientCaseAsync(db, clientId, "Updated Case");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-CASE-SYNC", clientId, new DateTime(2026, 4, 10), 12_000m);
        createRequest.ContractId = contractId;
        createRequest.ClientCaseIds = [caseId1];
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 12_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();
        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var originalInstallmentIds = (await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, createdDto.Id))
            .Select(payment => payment.Id)
            .OrderBy(id => id)
            .ToArray();

        var updateRequest = CreateRequest("INV-CASE-SYNC", clientId, new DateTime(2026, 4, 10), 12_000m);
        updateRequest.ContractId = contractId;
        updateRequest.ClientCaseIds = [caseId2];

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(new[] { caseId2 }, updatedDto.ClientCaseIds);

        db.ChangeTracker.Clear();
        var updatedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(caseId2, updatedParent.ClientCaseId);

        var updatedInstallments = await LoadInstallmentPaymentsAsync(db, updatedParent.InvoiceId!.Value, createdDto.Id);
        Assert.Equal(originalInstallmentIds, updatedInstallments.Select(payment => payment.Id).OrderBy(id => id).ToArray());
        Assert.All(updatedInstallments, installment =>
        {
            Assert.Equal(contractId, installment.ContractId);
            Assert.Equal(caseId2, installment.ClientCaseId);
            Assert.Equal(new[] { caseId2 }, installment.InvoiceClientCases.Select(link => link.ClientCaseId).ToArray());
        });
    }

    [Fact]
    public async Task Update_ChangesInvoiceClient_PropagatesToGeneratedInstallments()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var originalClientId = await CreateClientAsync(db, "Original Client");
        var newClientId = await CreateClientAsync(db, "New Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-CL-CHANGE-1", originalClientId, new DateTime(2026, 4, 10), 9_000m);
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 9_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();
        var createdParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var createdInstallments = await LoadInstallmentPaymentsAsync(db, createdParent.InvoiceId!.Value, createdParent.Id);
        Assert.Equal(2, createdInstallments.Count);
        Assert.All(createdInstallments, installment => Assert.Equal(originalClientId, installment.ClientId));

        var updateRequest = CreateRequest("INV-CL-CHANGE-1", newClientId, new DateTime(2026, 4, 10), 9_000m);

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        _ = Assert.IsType<InvoiceDto>(ok.Value);

        db.ChangeTracker.Clear();
        var updatedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(newClientId, updatedParent.ClientId);
        var updatedInstallments = await LoadInstallmentPaymentsAsync(db, updatedParent.InvoiceId!.Value, updatedParent.Id);
        Assert.Equal(2, updatedInstallments.Count);
        Assert.All(updatedInstallments, installment =>
        {
            Assert.Equal(newClientId, installment.ClientId);
            Assert.Equal("INV-CL-CHANGE-1", installment.Account);
            Assert.Equal(new DateTime(2026, 4, 10), installment.AccountDate);
        });
    }

    [Fact]
    public async Task Update_ToLegalEntity_PropagatesToRegularLinkedPayments()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var originalClientId = await CreateClientAsync(db, "Original Client");
        var legalEntityId = await CreateLegalEntityAsync(db, "Lada Lux");
        var responsibleId1 = await CreateUserAsync(db, "Original Responsible");
        var responsibleId2 = await CreateUserAsync(db, "Updated Responsible");
        var paymentSourceId = await CreatePaymentSourceAsync(db, "Bank");
        var serviceId = await CreateServiceAsync(db, "Legal Service");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-LINKED-OWNER", originalClientId, new DateTime(2026, 4, 10), 50_000m);
        createRequest.ResponsibleIds = [responsibleId1];

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var createdParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var firstLinkedPayment = new Payment
        {
            InvoiceId = createdParent.InvoiceId,
            Account = createdParent.Account,
            AccountDate = createdParent.AccountDate,
            Date = new DateTime(2026, 5, 10),
            PlannedDate = new DateTime(2026, 5, 10),
            Amount = 35_000m,
            PaidAmount = 0m,
            Status = PaymentStatus.Overdue,
            Type = PaymentType.Income,
            ClientId = originalClientId,
            Description = "First linked payment",
            DocumentKind = DocumentKind.Payment,
            CreatedAt = DateTime.UtcNow,
        };
        firstLinkedPayment.Responsibles.Add(new PaymentResponsible { UserId = responsibleId1 });

        var secondLinkedPayment = new Payment
        {
            InvoiceId = createdParent.InvoiceId,
            Account = createdParent.Account,
            AccountDate = createdParent.AccountDate,
            Date = new DateTime(2026, 6, 10),
            PlannedDate = new DateTime(2026, 6, 10),
            Amount = 50_000m,
            PaidAmount = 50_000m,
            PaidDate = new DateTime(2026, 5, 15),
            LastPaymentDate = new DateTime(2026, 5, 15),
            IsPaid = true,
            Status = PaymentStatus.Completed,
            Type = PaymentType.Income,
            ClientId = originalClientId,
            Description = "Second linked payment",
            DocumentKind = DocumentKind.Payment,
            CreatedAt = DateTime.UtcNow,
        };
        secondLinkedPayment.Responsibles.Add(new PaymentResponsible { UserId = responsibleId1 });

        db.Payments.AddRange(firstLinkedPayment, secondLinkedPayment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateLegalEntityRequest("INV-LINKED-OWNER", legalEntityId, new DateTime(2026, 4, 10), 135_000m);
        updateRequest.ResponsibleIds = [responsibleId2];
        updateRequest.PaymentSourceId = paymentSourceId;
        updateRequest.ServiceId = serviceId;

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        _ = Assert.IsType<InvoiceDto>(ok.Value);

        db.ChangeTracker.Clear();
        var updatedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Null(updatedParent.ClientId);
        Assert.Equal(legalEntityId, updatedParent.LegalEntityId);
        Assert.Equal(135_000m, updatedParent.Amount);

        var linkedPayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == updatedParent.InvoiceId && payment.DocumentKind == DocumentKind.Payment)
            .ToListAsync();
        linkedPayments = linkedPayments.OrderBy(payment => payment.Amount).ToList();
        Assert.Equal(2, linkedPayments.Count);
        Assert.Equal(new[] { 35_000m, 50_000m }, linkedPayments.Select(payment => payment.Amount).ToArray());
        Assert.Equal(0m, linkedPayments[0].PaidAmount);
        Assert.Equal(50_000m, linkedPayments[1].PaidAmount);
        Assert.True(linkedPayments[1].IsPaid);
        Assert.Equal(PaymentStatus.Completed, linkedPayments[1].Status);
        Assert.Equal(new DateTime(2026, 5, 15), linkedPayments[1].PaidDate);
        Assert.Equal(new DateTime(2026, 5, 15), linkedPayments[1].LastPaymentDate);
        Assert.All(linkedPayments, payment =>
        {
            Assert.Null(payment.ClientId);
            Assert.Equal(legalEntityId, payment.LegalEntityId);
            Assert.Equal("INV-LINKED-OWNER", payment.Account);
            Assert.Equal(new DateTime(2026, 4, 10), payment.AccountDate);
            Assert.Equal(paymentSourceId, payment.PaymentSourceId);
            Assert.Equal(serviceId, payment.ServiceId);
        });

        var linkedResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => linkedPayments.Select(payment => payment.Id).Contains(item.PaymentId))
            .Select(item => item.UserId)
            .Distinct()
            .ToListAsync();
        Assert.Equal(new[] { responsibleId2 }, linkedResponsibleIds);
    }

    [Fact]
    public async Task Update_PropagatesDueDateToSingleRegularLinkedPayment()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Single Payment Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-SINGLE-PAYMENT", clientId, new DateTime(2026, 4, 10), 20_000m);
        createRequest.DueDate = new DateTime(2026, 4, 15);

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var createdParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var linkedPayment = new Payment
        {
            InvoiceId = createdParent.InvoiceId,
            Account = createdParent.Account,
            AccountDate = createdParent.AccountDate,
            Date = new DateTime(2026, 4, 15),
            PlannedDate = new DateTime(2026, 4, 15),
            Amount = 20_000m,
            PaidAmount = 0m,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            ClientId = clientId,
            Description = "Единственный платеж по счету",
            DocumentKind = DocumentKind.Payment,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(linkedPayment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-SINGLE-PAYMENT", clientId, new DateTime(2026, 4, 10), 20_000m);
        updateRequest.DueDate = new DateTime(2026, 5, 20);

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(new DateTime(2026, 5, 20), updatedDto.DueDate);

        db.ChangeTracker.Clear();
        var updatedLinkedPayment = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == linkedPayment.Id);
        Assert.Equal(new DateTime(2026, 5, 20), updatedLinkedPayment.Date);
        Assert.Equal(new DateTime(2026, 5, 20), updatedLinkedPayment.PlannedDate);
    }

    [Fact]
    public async Task Update_WhenInvoiceDateChangesAndDueDateWasUntouched_SyncsDueDateAndSingleLinkedPayment()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Bannova Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-DATE-FOLLOW", clientId, new DateTime(2026, 6, 9), 21_000m);
        createRequest.DueDate = new DateTime(2026, 6, 9);

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var createdParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var linkedPayment = new Payment
        {
            InvoiceId = createdParent.InvoiceId,
            Account = createdParent.Account,
            AccountDate = createdParent.AccountDate,
            Date = new DateTime(2026, 6, 9),
            PlannedDate = new DateTime(2026, 6, 9),
            Amount = 21_000m,
            PaidAmount = 0m,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            ClientId = clientId,
            Description = "Одиночный платеж по счету",
            DocumentKind = DocumentKind.Payment,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(linkedPayment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-DATE-FOLLOW", clientId, new DateTime(2026, 6, 17), 21_000m);
        updateRequest.DueDate = new DateTime(2026, 6, 9);

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(new DateTime(2026, 6, 17), updatedDto.Date);
        Assert.Equal(new DateTime(2026, 6, 17), updatedDto.DueDate);

        db.ChangeTracker.Clear();
        var updatedInvoicePayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var updatedLinkedPayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == linkedPayment.Id);
        Assert.Equal(new DateTime(2026, 6, 17), updatedInvoicePayment.Date);
        Assert.Equal(new DateTime(2026, 6, 17), updatedLinkedPayment.Date);
        Assert.Equal(new DateTime(2026, 6, 17), updatedLinkedPayment.PlannedDate);
    }

    [Fact]
    public async Task Update_WhenInvoiceDateChangesAndDueDateWasManual_KeepsRequestedDueDate()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Bannova Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-MANUAL-DUE", clientId, new DateTime(2026, 6, 9), 21_000m);
        createRequest.DueDate = new DateTime(2026, 6, 25);

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-MANUAL-DUE", clientId, new DateTime(2026, 6, 17), 21_000m);
        updateRequest.DueDate = new DateTime(2026, 6, 25);

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(new DateTime(2026, 6, 17), updatedDto.Date);
        Assert.Equal(new DateTime(2026, 6, 25), updatedDto.DueDate);

        db.ChangeTracker.Clear();
        var updatedInvoicePayment = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(new DateTime(2026, 6, 25), updatedInvoicePayment.Date);
    }

    [Fact]
    public async Task Update_ForksProtectedRepresentativePayment_WhenInvoiceWouldOverwriteLegacyAdvance()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Legacy");
        var contractId1 = await CreateContractAsync(db, clientId, "CTR-LEGACY-A");
        var contractId2 = await CreateContractAsync(db, clientId, "CTR-LEGACY-B");
        var caseId1 = await CreateClientCaseAsync(db, clientId, "Legacy Case");
        var caseId2 = await CreateClientCaseAsync(db, clientId, "Updated Case");
        var actId1 = await CreateActAsync(db, clientId, "ACT-LEGACY-A");
        var actId2 = await CreateActAsync(db, clientId, "ACT-LEGACY-B");
        var responsibleId1 = await CreateUserAsync(db, "Legacy Responsible");
        var responsibleId2 = await CreateUserAsync(db, "Updated Responsible");
        var serviceId1 = await CreateServiceAsync(db, "Legacy Service");
        var serviceId2 = await CreateServiceAsync(db, "Updated Service");
        var paymentSourceId = await CreatePaymentSourceAsync(db, "Bank");

        var invoice = new Invoice
        {
            Number = "INV-LEG-1",
            Date = new DateTime(2026, 4, 10),
            CreatedAt = DateTime.UtcNow,
        };

        var legacyRepresentative = new Payment
        {
            Invoice = invoice,
            Account = "INV-LEG-1",
            AccountDate = new DateTime(2026, 4, 10),
            Date = new DateTime(2026, 4, 10),
            PlannedDate = new DateTime(2026, 4, 15),
            Amount = 5_000m,
            PaidAmount = 5_000m,
            PaidDate = new DateTime(2026, 4, 10),
            LastPaymentDate = new DateTime(2026, 4, 10),
            IsPaid = true,
            Status = PaymentStatus.Completed,
            Type = PaymentType.Income,
            ClientId = clientId,
            ContractId = contractId1,
            ClientCaseId = caseId1,
            Description = "Legacy advance",
            DocumentKind = DocumentKind.Invoice,
            PaymentSourceId = paymentSourceId,
            ServiceId = serviceId1,
            CreatedAt = DateTime.UtcNow,
        };
        legacyRepresentative.Responsibles.Add(new PaymentResponsible { UserId = responsibleId1 });
        legacyRepresentative.InvoiceClientCases.Add(new InvoiceClientCase { ClientCaseId = caseId1 });
        legacyRepresentative.InvoiceClientCases.Add(new InvoiceClientCase { ClientCaseId = caseId2 });
        legacyRepresentative.InvoiceLineItems.Add(new InvoiceLineItem
        {
            ServiceId = serviceId1,
            SortOrder = 0,
            Name = "Legacy advance line",
            Quantity = 1m,
            Unit = "service",
            Price = 5_000m,
            CreatedAt = DateTime.UtcNow,
        });

        db.Payments.Add(legacyRepresentative);
        await db.SaveChangesAsync();

        var linkedTask = new TaskJournalItem
        {
            ClientId = clientId,
            ClientCaseId = caseId2,
            ObjectName = "Client Legacy - Updated Case",
            Title = "Previously billed work",
            AssigneeName = "Admin User",
            AuthorUserId = actorUserId,
            AuthorName = "Admin User",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingInvoiceId = legacyRepresentative.Id,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(linkedTask);
        await db.SaveChangesAsync();

        db.Payments.Add(new Payment
        {
            InvoiceId = legacyRepresentative.InvoiceId,
            Account = legacyRepresentative.Account,
            AccountDate = legacyRepresentative.AccountDate,
            Date = new DateTime(2026, 5, 15),
            PlannedDate = new DateTime(2026, 5, 15),
            Amount = 2_000m,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            ClientId = clientId,
            ContractId = contractId1,
            ClientCaseId = caseId1,
            Description = "Linked legacy payment",
            DocumentKind = DocumentKind.Payment,
            CreatedAt = DateTime.UtcNow,
        });

        var legacyAct = await db.Acts.SingleAsync(act => act.Id == actId1);
        legacyAct.InvoiceId = legacyRepresentative.Id;
        legacyAct.InvoiceNumber = legacyRepresentative.Account;

        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var updateRequest = CreateRequest("INV-LEG-1", clientId, new DateTime(2026, 4, 10), 25_000m);
        updateRequest.ContractId = contractId2;
        updateRequest.ClientCaseIds = [caseId2];
        updateRequest.ActIds = [actId2];
        updateRequest.ResponsibleIds = [responsibleId2];
        updateRequest.Description = "Updated invoice total";
        updateRequest.PaymentSourceId = paymentSourceId;
        updateRequest.ServiceId = serviceId2;
        updateRequest.LineItems =
        [
            new InvoiceLineItemRequest
            {
                ServiceId = serviceId2,
                Name = "Updated invoice line",
                Quantity = 1m,
                Unit = "service",
                Price = 25_000m,
            },
        ];

        var updateAction = await controller.Update(legacyRepresentative.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.NotEqual(legacyRepresentative.Id, updatedDto.Id);

        db.ChangeTracker.Clear();

        var preservedAdvance = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == legacyRepresentative.Id);
        Assert.Equal(DocumentKind.Payment, preservedAdvance.DocumentKind);
        Assert.Equal(5_000m, preservedAdvance.Amount);
        Assert.Equal(5_000m, preservedAdvance.PaidAmount);
        Assert.True(preservedAdvance.IsPaid);
        Assert.Equal(PaymentStatus.Completed, preservedAdvance.Status);
        Assert.Equal(new DateTime(2026, 4, 10), preservedAdvance.PaidDate);
        Assert.Equal(contractId1, preservedAdvance.ContractId);
        Assert.Equal(caseId1, preservedAdvance.ClientCaseId);
        Assert.Equal("Legacy advance", preservedAdvance.Description);

        var updatedRepresentative = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == updatedDto.Id);
        var updatedTask = await db.TaskJournalItems.AsNoTracking()
            .Include(item => item.Comments)
            .SingleAsync(item => item.Id == linkedTask.Id);
        Assert.Equal(updatedDto.Id, updatedTask.BillingInvoiceId);
        Assert.Contains(updatedTask.Comments, comment => comment.Kind == "history" && comment.Text.Contains("сохранена после обновления счёта"));
        Assert.Equal(DocumentKind.Invoice, updatedRepresentative.DocumentKind);
        Assert.Equal(25_000m, updatedRepresentative.Amount);
        Assert.Equal(contractId2, updatedRepresentative.ContractId);
        Assert.Equal(caseId2, updatedRepresentative.ClientCaseId);
        Assert.Equal(serviceId2, updatedRepresentative.ServiceId);
        Assert.Equal(paymentSourceId, updatedRepresentative.PaymentSourceId);
        Assert.Equal("Updated invoice total", updatedRepresentative.Description);

        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == updatedRepresentative.InvoiceId)
            .OrderBy(payment => payment.Id)
            .ToListAsync();
        Assert.Equal(3, aggregatePayments.Count);
        Assert.Single(aggregatePayments, payment => payment.DocumentKind == DocumentKind.Invoice);
        Assert.Contains(aggregatePayments, payment => payment.Id == legacyRepresentative.Id && payment.DocumentKind == DocumentKind.Payment);

        var oldResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => item.PaymentId == legacyRepresentative.Id)
            .Select(item => item.UserId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { responsibleId1 }, oldResponsibleIds);

        var newResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => item.PaymentId == updatedDto.Id)
            .Select(item => item.UserId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { responsibleId2 }, newResponsibleIds);

        var oldCaseLinks = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == legacyRepresentative.Id)
            .Select(item => item.ClientCaseId)
            .ToListAsync();
        Assert.Empty(oldCaseLinks);

        var newCaseLinks = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == updatedDto.Id)
            .Select(item => item.ClientCaseId)
            .OrderBy(id => id)
            .ToListAsync();
        Assert.Equal(new[] { caseId2 }, newCaseLinks);

        var oldLineItems = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == legacyRepresentative.Id)
            .ToListAsync();
        Assert.Empty(oldLineItems);

        var newLineItems = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == updatedDto.Id)
            .OrderBy(item => item.SortOrder)
            .ToListAsync();
        Assert.Single(newLineItems);
        Assert.Equal(serviceId2, newLineItems[0].ServiceId);
        Assert.Equal("Updated invoice line", newLineItems[0].Name);

        var detachedLegacyAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId1);
        Assert.Null(detachedLegacyAct.InvoiceId);
        Assert.Null(detachedLegacyAct.InvoiceNumber);

        var attachedUpdatedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId2);
        Assert.Equal(updatedDto.Id, attachedUpdatedAct.InvoiceId);
        Assert.Equal("INV-LEG-1", attachedUpdatedAct.InvoiceNumber);
    }

    [Fact]
    public async Task Update_DoesNotDuplicateMigratedInvoice_WhenPaidRowsCoverCorrectedAmount()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Земцов Виктор Александрович");
        var caseId = await CreateClientCaseAsync(db, clientId, "ЗЕМЦОВ - АДМИНИСТРАТИВНОЕ ПРАВОНАРУШЕНИЕ");
        var invoice = new Invoice
        {
            Number = "8",
            Date = new DateTime(2026, 2, 2),
            CreatedAt = DateTime.UtcNow,
        };
        var representative = new Payment
        {
            Invoice = invoice,
            Account = "8",
            AccountDate = new DateTime(2026, 2, 2),
            Date = new DateTime(2026, 2, 5),
            PlannedDate = new DateTime(2026, 2, 5),
            Amount = 100_101.10m,
            PaidAmount = 25_000m,
            Status = PaymentStatus.Overdue,
            Type = PaymentType.Income,
            ClientId = clientId,
            ClientCaseId = caseId,
            Description = "Migrated invoice with duplicated rows",
            DocumentKind = DocumentKind.Invoice,
            CreatedAt = DateTime.UtcNow,
        };

        db.Payments.Add(representative);
        await db.SaveChangesAsync();

        db.Payments.AddRange(
            CreateMigratedInvoiceRow(representative, 25_000m, PaymentStatus.Overdue),
            CreateMigratedInvoiceRow(representative, 15_000m, PaymentStatus.Completed, paidAmount: 15_000m),
            CreateMigratedInvoiceRow(representative, 10_000m, PaymentStatus.Completed, paidAmount: 10_000m),
            CreateMigratedInvoiceRow(representative, 0.10m, PaymentStatus.Cancelled),
            CreateMigratedInvoiceRow(representative, 1m, PaymentStatus.Cancelled),
            CreateMigratedInvoiceRow(representative, 100m, PaymentStatus.Cancelled),
            CreateMigratedInvoiceRow(representative, 25_000m, PaymentStatus.Cancelled),
            CreateMigratedInvoiceRow(representative, 25_000m, PaymentStatus.Overdue));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var initialPaymentCount = await db.Payments.CountAsync(payment => payment.InvoiceId == representative.InvoiceId);
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var updateRequest = CreateRequest("8", clientId, new DateTime(2026, 2, 2), 25_000m);
        updateRequest.ClientCaseIds = [caseId];
        updateRequest.Status = PaymentStatus.Completed;
        updateRequest.PaidDate = new DateTime(2026, 2, 5);
        updateRequest.DueDate = new DateTime(2026, 2, 5);
        updateRequest.Description = "Corrected invoice total";

        var updateAction = await controller.Update(representative.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(representative.Id, updatedDto.Id);
        Assert.Equal(25_000m, updatedDto.Amount);
        Assert.Equal(25_000m, updatedDto.PaidAmount);
        Assert.Equal(0m, updatedDto.OutstandingAmount);
        Assert.Equal(PaymentStatus.Completed, updatedDto.Status);

        db.ChangeTracker.Clear();

        var updatedPayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == representative.InvoiceId)
            .OrderBy(payment => payment.Id)
            .ToListAsync();
        Assert.Equal(initialPaymentCount, updatedPayments.Count);
        Assert.Equal(DocumentKind.Invoice, updatedPayments.Single(payment => payment.Id == representative.Id).DocumentKind);

        var getResult = await controller.Get(
            from: null,
            to: null,
            status: null,
            clientId: clientId,
            clientIds: null,
            contractId: null,
            caseId: null,
            responsibleId: null,
            search: "8",
            type: PaymentType.Income,
            sortBy: null,
            sortDir: null,
            clientRole: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            workflowStatus: null);

        var getOk = Assert.IsType<OkObjectResult>(getResult);
        var items = GetAnonymousProperty<List<InvoiceDto>>(getOk.Value, "items");
        var listedInvoice = Assert.Single(items, item => item.Id == representative.Id);
        Assert.Equal(25_000m, listedInvoice.Amount);
        Assert.Equal(25_000m, listedInvoice.PaidAmount);
        Assert.Equal(0m, listedInvoice.OutstandingAmount);
        Assert.Equal(PaymentStatus.Completed, listedInvoice.Status);
    }

    [Fact]
    public async Task Update_ClearsClientCaseLinks_WhenCasesRemoved()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Eta");
        var caseId = await CreateClientCaseAsync(db, clientId, "Case To Remove");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-CLR-1", clientId, new DateTime(2026, 4, 10), 9_000m);
        createRequest.ClientCaseIds = [caseId];

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateRequest = CreateRequest("INV-CLR-2", clientId, new DateTime(2026, 4, 11), 9_000m);
        updateRequest.ClientCaseId = null;
        updateRequest.ClientCaseIds = [];

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Empty(updatedDto.ClientCaseIds);
        Assert.Null(updatedDto.ClientCaseId);

        db.ChangeTracker.Clear();

        var updatedParent = await db.Payments
            .AsNoTracking()
            .SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Null(updatedParent.ClientCaseId);

        var updatedCaseIds = await db.Set<InvoiceClientCase>()
            .AsNoTracking()
            .Where(item => item.PaymentId == createdDto.Id)
            .Select(item => item.ClientCaseId)
            .ToListAsync();
        Assert.Empty(updatedCaseIds);
    }

    [Fact]
    public async Task Update_ToLegalEntity_CascadesOwnerToActsAndInstallments()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Owner Before");
        var legalEntityId = await CreateLegalEntityAsync(db, "Legal Entity Owner After");
        var actId = await CreateActAsync(db, clientId, "ACT-LEGAL-CASCADE");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var createRequest = CreateRequest("INV-LEGAL-CASCADE", clientId, new DateTime(2026, 4, 10), 18_000m);
        createRequest.ActIds = [actId];
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        var updateRequest = CreateLegalEntityRequest("INV-LEGAL-CASCADE", legalEntityId, new DateTime(2026, 4, 10), 18_000m);
        updateRequest.ActIds = [actId];
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updatedDto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Null(updatedDto.ClientId);
        Assert.Equal(legalEntityId, updatedDto.LegalEntityId);

        db.ChangeTracker.Clear();
        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.Id == createdDto.Id || payment.InvoiceId == parent.InvoiceId)
            .OrderBy(payment => payment.Id)
            .ToListAsync();
        Assert.Equal(3, aggregatePayments.Count);
        Assert.All(aggregatePayments, payment =>
        {
            Assert.Null(payment.ClientId);
            Assert.Equal(legalEntityId, payment.LegalEntityId);
        });

        var linkedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId);
        Assert.Null(linkedAct.ClientId);
        Assert.Equal(legalEntityId, linkedAct.LegalEntityId);
        Assert.Equal(createdDto.Id, linkedAct.InvoiceId);
        Assert.Equal("INV-LEGAL-CASCADE", linkedAct.InvoiceNumber);
    }

    [Fact]
    public async Task Update_RejectsChangingProtectedInstallmentPayment()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Gamma");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-700", clientId, new DateTime(2026, 4, 10), 10_000m);
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 10_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var installments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, createdDto.Id);
        var protectedInstallment = installments[0];

        var trackedProtectedInstallment = await db.Payments.SingleAsync(payment => payment.Id == protectedInstallment.Id);
        trackedProtectedInstallment.Status = PaymentStatus.Completed;
        trackedProtectedInstallment.IsPaid = true;
        trackedProtectedInstallment.PaidAmount = trackedProtectedInstallment.Amount;
        trackedProtectedInstallment.PaidDate = trackedProtectedInstallment.Date;
        trackedProtectedInstallment.LastPaymentDate = trackedProtectedInstallment.Date;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-701", clientId, new DateTime(2026, 4, 12), 10_000m);
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 10_000m,
            startDate: new DateTime(2026, 4, 12),
            new DateTime(2026, 5, 12),
            new DateTime(2026, 6, 12));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(updateAction.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("Нельзя изменить платеж рассрочки", message);

        db.ChangeTracker.Clear();

        var unchangedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal("INV-700", unchangedParent.Account);
        Assert.Equal(new DateTime(2026, 6, 10), unchangedParent.Date);

        var unchangedInstallments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId.Value, createdDto.Id);
        Assert.Equal(new[] { new DateTime(2026, 5, 10), new DateTime(2026, 6, 10) }, unchangedInstallments.Select(item => item.Date).ToArray());
        Assert.Equal(new[] { protectedInstallment.Id, installments[1].Id }, unchangedInstallments.Select(item => item.Id).OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task Delete_DetachesLinkedActs_AndRemovesInvoiceAggregate()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Delta");
        var actId = await CreateActAsync(db, clientId, "ACT-DEL-1");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-800", clientId, new DateTime(2026, 4, 10), 8_000m);
        createRequest.ActIds = [actId];
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 8_000m,
            startDate: new DateTime(2026, 4, 10),
            new DateTime(2026, 5, 10),
            new DateTime(2026, 6, 10));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == dto.Id);
        var invoiceEntityId = parent.InvoiceId!.Value;

        var deleteResult = await controller.Delete(dto.Id, CancellationToken.None);

        Assert.IsType<NoContentResult>(deleteResult);

        db.ChangeTracker.Clear();

        Assert.Empty(await db.Payments.AsNoTracking().Where(payment => payment.InvoiceId == invoiceEntityId).ToListAsync());
        Assert.Null(await db.Invoices.AsNoTracking().SingleOrDefaultAsync(invoice => invoice.Id == invoiceEntityId));

        var detachedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == actId);
        Assert.Null(detachedAct.InvoiceId);
        Assert.Null(detachedAct.InvoiceNumber);
    }

    [Fact]
    public async Task Delete_RejectsInvoiceLinkedToBillableTask_WithoutLosingBillingHistory()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var created = Assert.IsType<CreatedResult>((await controller.Create(
            CreateRequest("INV-LINKED-TASK", clientId, new DateTime(2026, 9, 27), 1_000m),
            CancellationToken.None)).Result);
        var invoice = Assert.IsType<InvoiceDto>(created.Value);
        var task = new TaskJournalItem
        {
            ClientId = clientId,
            ObjectName = "Billing Client",
            Title = "Paid work",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingInvoiceId = invoice.Id,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await controller.Delete(invoice.Id, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(result);
        Assert.Contains("платные задачи: 1", badRequest.Value?.ToString());
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        Assert.NotNull(await db.Payments.AsNoTracking().SingleOrDefaultAsync(payment => payment.Id == invoice.Id));
    }

    [Fact]
    public async Task Update_NormalizesInstallmentRowsThatStillUseInvoiceDocumentKind()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Legacy Marker");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-FIX-30", clientId, new DateTime(2026, 4, 8), 18_000m);
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 8),
            new DateTime(2026, 4, 8),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var installments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, createdDto.Id);
        Assert.Equal(3, installments.Count);

        var brokenFirstInstallment = await db.Payments.SingleAsync(payment => payment.Id == installments[0].Id);
        brokenFirstInstallment.DocumentKind = DocumentKind.Invoice;
        brokenFirstInstallment.Amount = 18_000m;
        brokenFirstInstallment.Date = new DateTime(2026, 4, 9);
        brokenFirstInstallment.PlannedDate = new DateTime(2026, 4, 9);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-FIX-30", clientId, new DateTime(2026, 4, 8), 18_000m);
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        _ = Assert.IsType<InvoiceDto>(ok.Value);

        db.ChangeTracker.Clear();

        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == parent.InvoiceId)
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToListAsync();

        Assert.Single(aggregatePayments, payment => payment.DocumentKind == DocumentKind.Invoice);

        var normalizedInstallments = aggregatePayments
            .Where(payment => payment.DocumentKind == DocumentKind.Payment)
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToList();

        Assert.Equal(3, normalizedInstallments.Count);
        Assert.Equal(brokenFirstInstallment.Id, normalizedInstallments[0].Id);
        Assert.Equal(6_000m, normalizedInstallments[0].Amount);
        Assert.Equal(new DateTime(2026, 4, 9), normalizedInstallments[0].Date);
        Assert.Contains(InstallmentPaymentMarker, normalizedInstallments[0].SystemNotes, StringComparison.Ordinal);
        Assert.All(normalizedInstallments, payment => Assert.Equal(DocumentKind.Payment, payment.DocumentKind));
    }

    [Fact]
    public async Task Update_ReusesMarkerlessLegacyInvoiceRows_WhenReplacingInstallmentPlan()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Legacy Markerless");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-FIX-31", clientId, new DateTime(2026, 4, 8), 18_000m);
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 8),
            new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var installments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, createdDto.Id);
        Assert.Equal(3, installments.Count);

        var legacyFirstInstallmentId = installments[0].Id;
        var brokenFirstInstallment = await db.Payments.SingleAsync(payment => payment.Id == legacyFirstInstallmentId);
        brokenFirstInstallment.DocumentKind = DocumentKind.Invoice;
        brokenFirstInstallment.SystemNotes = string.Empty;
        brokenFirstInstallment.Amount = 18_000m;
        brokenFirstInstallment.Date = new DateTime(2026, 4, 9);
        brokenFirstInstallment.PlannedDate = new DateTime(2026, 4, 9);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-FIX-31", clientId, new DateTime(2026, 4, 8), 18_000m);
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        _ = Assert.IsType<InvoiceDto>(ok.Value);

        db.ChangeTracker.Clear();

        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == parent.InvoiceId)
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToListAsync();

        Assert.Equal(4, aggregatePayments.Count);
        Assert.Single(aggregatePayments, payment => payment.DocumentKind == DocumentKind.Invoice);

        var normalizedInstallments = aggregatePayments
            .Where(payment => payment.DocumentKind == DocumentKind.Payment)
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToList();

        Assert.Equal(3, normalizedInstallments.Count);
        Assert.Equal(legacyFirstInstallmentId, normalizedInstallments[0].Id);
        Assert.Equal(6_000m, normalizedInstallments[0].Amount);
        Assert.Equal(new DateTime(2026, 4, 9), normalizedInstallments[0].Date);
        Assert.Contains(InstallmentPaymentMarker, normalizedInstallments[0].SystemNotes, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Update_RejectsProtectedMarkerlessLegacyInvoiceRow_WhenPlanNoLongerMatches()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Legacy Protected");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-FIX-32", clientId, new DateTime(2026, 4, 8), 18_000m);
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 8),
            new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        var installments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, createdDto.Id);
        Assert.Equal(3, installments.Count);

        var legacyFirstInstallmentId = installments[0].Id;
        var brokenFirstInstallment = await db.Payments.SingleAsync(payment => payment.Id == legacyFirstInstallmentId);
        brokenFirstInstallment.DocumentKind = DocumentKind.Invoice;
        brokenFirstInstallment.SystemNotes = string.Empty;
        brokenFirstInstallment.Amount = 18_000m;
        brokenFirstInstallment.Date = new DateTime(2026, 4, 9);
        brokenFirstInstallment.PlannedDate = new DateTime(2026, 4, 9);
        brokenFirstInstallment.Status = PaymentStatus.Completed;
        brokenFirstInstallment.IsPaid = true;
        brokenFirstInstallment.PaidAmount = 18_000m;
        brokenFirstInstallment.PaidDate = new DateTime(2026, 4, 9);
        brokenFirstInstallment.LastPaymentDate = new DateTime(2026, 4, 9);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updateRequest = CreateRequest("INV-FIX-32", clientId, new DateTime(2026, 4, 8), 18_000m);
        updateRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 18_000m,
            startDate: new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 9),
            new DateTime(2026, 4, 30),
            new DateTime(2026, 5, 7));

        var updateAction = await controller.Update(createdDto.Id, updateRequest, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(updateAction.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("старый платеж", message);

        db.ChangeTracker.Clear();

        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.InvoiceId == parent.InvoiceId)
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToListAsync();

        Assert.Equal(4, aggregatePayments.Count);
        var preservedLegacy = Assert.Single(aggregatePayments, payment => payment.Id == legacyFirstInstallmentId);
        Assert.Equal(DocumentKind.Invoice, preservedLegacy.DocumentKind);
        Assert.DoesNotContain(InstallmentPaymentMarker, preservedLegacy.SystemNotes ?? string.Empty, StringComparison.Ordinal);
    }

    [Fact]
    public async Task BulkDelete_RemovesSelectedInvoiceAggregates_AndDetachesActs()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Epsilon");
        var actId1 = await CreateActAsync(db, clientId, "ACT-BULK-1");
        var actId2 = await CreateActAsync(db, clientId, "ACT-BULK-2");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);

        var firstRequest = CreateRequest("INV-900-A", clientId, new DateTime(2026, 4, 1), 9_000m);
        firstRequest.ActIds = [actId1];
        firstRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 9_000m,
            startDate: new DateTime(2026, 4, 1),
            new DateTime(2026, 5, 1),
            new DateTime(2026, 6, 1));

        var firstCreate = await controller.Create(firstRequest, CancellationToken.None);
        var firstCreated = Assert.IsType<CreatedResult>(firstCreate.Result);
        var firstDto = Assert.IsType<InvoiceDto>(firstCreated.Value);

        var secondRequest = CreateRequest("INV-900-B", clientId, new DateTime(2026, 4, 2), 4_000m);
        secondRequest.ActIds = [actId2];

        var secondCreate = await controller.Create(secondRequest, CancellationToken.None);
        var secondCreated = Assert.IsType<CreatedResult>(secondCreate.Result);
        var secondDto = Assert.IsType<InvoiceDto>(secondCreated.Value);

        db.ChangeTracker.Clear();

        var firstParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == firstDto.Id);
        var secondParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == secondDto.Id);

        var bulkDeleteResult = await controller.BulkDelete(
            new BulkIdsRequest { Ids = [firstDto.Id, secondDto.Id] },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(bulkDeleteResult);
        Assert.Equal(4, GetAnonymousProperty<int>(ok.Value, "deleted"));

        db.ChangeTracker.Clear();

        Assert.Empty(await db.Payments.AsNoTracking().Where(payment =>
            payment.InvoiceId == firstParent.InvoiceId || payment.InvoiceId == secondParent.InvoiceId).ToListAsync());
        Assert.Null(await db.Invoices.AsNoTracking().SingleOrDefaultAsync(invoice => invoice.Id == firstParent.InvoiceId));
        Assert.Null(await db.Invoices.AsNoTracking().SingleOrDefaultAsync(invoice => invoice.Id == secondParent.InvoiceId));

        var detachedActs = await db.Acts
            .AsNoTracking()
            .Where(act => act.Id == actId1 || act.Id == actId2)
            .OrderBy(act => act.Id)
            .ToListAsync();
        Assert.All(detachedActs, act =>
        {
            Assert.Null(act.InvoiceId);
            Assert.Null(act.InvoiceNumber);
        });
    }

    [Fact]
    public async Task BulkDelete_RejectsEntireBatch_WhenOneInvoiceHasBillableTask()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Billing Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Billing Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var linked = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(
            CreateRequest("INV-BULK-LINKED", clientId, new DateTime(2026, 9, 27), 1_000m),
            CancellationToken.None)).Result).Value);
        var unlinked = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(
            CreateRequest("INV-BULK-OTHER", clientId, new DateTime(2026, 9, 28), 2_000m),
            CancellationToken.None)).Result).Value);
        db.TaskJournalItems.Add(new TaskJournalItem
        {
            ClientId = clientId,
            ObjectName = "Billing Client",
            Title = "Paid work",
            AssigneeName = "Billing Admin",
            AuthorUserId = actorUserId,
            AuthorName = "Billing Admin",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingInvoiceId = linked.Id,
            BillingDecisionAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await controller.BulkDelete(
            new BulkIdsRequest { Ids = [linked.Id, unlinked.Id] },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(result);
        Assert.Contains("платные задачи: 1", badRequest.Value?.ToString());
        Assert.Equal(2, await db.Payments.AsNoTracking().CountAsync(payment => payment.Id == linked.Id || payment.Id == unlinked.Id));
    }

    [Fact]
    public async Task ChangeResponsible_PropagatesToInstallmentPayments()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Zeta");
        var responsibleId1 = await CreateUserAsync(db, "Responsible Legacy");
        var responsibleId2 = await CreateUserAsync(db, "Responsible New");

        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var createRequest = CreateRequest("INV-RESP-1", clientId, new DateTime(2026, 4, 5), 11_000m);
        createRequest.ResponsibleIds = [responsibleId1];
        createRequest.InstallmentPlan = CreateInstallmentPlanRequest(
            total: 11_000m,
            startDate: new DateTime(2026, 4, 5),
            new DateTime(2026, 5, 5),
            new DateTime(2026, 6, 5));

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();

        var changeResult = await controller.ChangeResponsible(
            new BulkAssignResponsibleRequest
            {
                Ids = [dto.Id],
                ResponsibleUserId = responsibleId2,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(changeResult);
        Assert.Equal(1, GetAnonymousProperty<int>(ok.Value, "updated"));

        db.ChangeTracker.Clear();

        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == dto.Id);
        var aggregatePayments = await db.Payments
            .AsNoTracking()
            .Where(payment => payment.Id == dto.Id || payment.InvoiceId == parent.InvoiceId)
            .OrderBy(payment => payment.Id)
            .ToListAsync();

        Assert.Equal(3, aggregatePayments.Count);

        var responsibleRows = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => aggregatePayments.Select(payment => payment.Id).Contains(item.PaymentId))
            .OrderBy(item => item.PaymentId)
            .ThenBy(item => item.UserId)
            .ToListAsync();

        Assert.Equal(3, responsibleRows.Count);
        Assert.All(responsibleRows, row => Assert.Equal(responsibleId2, row.UserId));
    }

    private static UpsertInvoiceRequest CreateRequest(string number, int clientId, DateTime date, decimal amount)
    {
        return new UpsertInvoiceRequest
        {
            Number = number,
            Date = date,
            DueDate = date.AddDays(5),
            Amount = amount,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            ClientId = clientId,
        };
    }

    private static Payment CreateMigratedInvoiceRow(
        Payment representative,
        decimal amount,
        PaymentStatus status,
        decimal paidAmount = 0m)
    {
        return new Payment
        {
            InvoiceId = representative.InvoiceId,
            Account = representative.Account,
            AccountDate = representative.AccountDate,
            Date = representative.Date,
            PlannedDate = representative.PlannedDate,
            Amount = amount,
            PaidAmount = paidAmount,
            Status = status,
            Type = representative.Type,
            ClientId = representative.ClientId,
            ClientCaseId = representative.ClientCaseId,
            Description = "Migrated linked invoice row",
            DocumentKind = DocumentKind.Invoice,
            IsPaid = status == PaymentStatus.Completed,
            PaidDate = status == PaymentStatus.Completed ? representative.Date : null,
            LastPaymentDate = status == PaymentStatus.Completed ? representative.Date : null,
            CreatedAt = DateTime.UtcNow,
        };
    }

    private static UpsertInvoiceRequest CreateLegalEntityRequest(string number, int legalEntityId, DateTime date, decimal amount)
    {
        var request = CreateRequest(number, 0, date, amount);
        request.ClientId = null;
        request.LegalEntityId = legalEntityId;
        return request;
    }

    private static InvoiceInstallmentPlanRequest CreateInstallmentPlanRequest(decimal total, DateTime startDate, params DateTime[] dates)
    {
        var paymentAmount = dates.Length > 0 ? decimal.Round(total / dates.Length, 2) : total;

        return new InvoiceInstallmentPlanRequest
        {
            Total = total,
            DownPayment = 0m,
            AnnualRate = 0m,
            Months = Math.Max(1, dates.Length),
            StartDate = startDate,
            RoundingMode = InstallmentRoundingMode.None,
            ToPay = total,
            Overpay = 0m,
            LoanAmount = total,
            BaseMonthlyPayment = paymentAmount,
            RoundedMonthlyPayment = paymentAmount,
            Items = dates.Select((itemDate, index) =>
            {
                var isLast = index == dates.Length - 1;
                var payment = isLast ? total - paymentAmount * (dates.Length - 1) : paymentAmount;
                var balance = isLast ? 0m : Math.Max(0m, total - paymentAmount * (index + 1));

                return new InvoiceInstallmentPlanItemRequest
                {
                    Sequence = index + 1,
                    Date = itemDate,
                    Principal = payment,
                    Interest = 0m,
                    Payment = payment,
                    Balance = balance,
                };
            }).ToList(),
        };
    }

    private static async Task ConfigureInvoiceRulesAsync(PaymentContext db, int maxClientCases, int maxActs)
    {
        var now = DateTime.UtcNow;
        db.SystemSettings.AddRange(
            new SystemSetting
            {
                Key = InvoiceMaxClientCasesSettingKey,
                Value = maxClientCases.ToString(),
                CreatedAt = now,
                UpdatedAt = now,
            },
            new SystemSetting
            {
                Key = InvoiceMaxActsSettingKey,
                Value = maxActs.ToString(),
                CreatedAt = now,
                UpdatedAt = now,
            });
        await db.SaveChangesAsync();
    }

    private static async Task<List<Payment>> LoadInstallmentPaymentsAsync(PaymentContext db, int invoiceEntityId, int parentPaymentId)
    {
        return await db.Payments
            .AsNoTracking()
            .Include(payment => payment.InvoiceClientCases)
            .Where(payment =>
                payment.InvoiceId == invoiceEntityId
                && payment.Id != parentPaymentId
                && payment.SystemNotes != null
                && payment.SystemNotes.Contains(InstallmentPaymentMarker))
            .OrderBy(payment => payment.Date)
            .ThenBy(payment => payment.Id)
            .ToListAsync();
    }

    private static T GetAnonymousProperty<T>(object? source, string name)
    {
        Assert.NotNull(source);
        var property = source!.GetType().GetProperty(name);
        Assert.NotNull(property);
        return Assert.IsType<T>(property!.GetValue(source));
    }

    private static void AssertLocalDate(DateTime expected, DateTime actual)
    {
        Assert.Equal(DateTime.SpecifyKind(expected.Date, DateTimeKind.Unspecified), actual);
        Assert.Equal(DateTimeKind.Unspecified, actual.Kind);
    }

    private static void AssertLocalDate(DateTime expected, DateTime? actual)
    {
        Assert.NotNull(actual);
        AssertLocalDate(expected, actual.Value);
    }

    private static async Task<int> CreateClientAsync(PaymentContext db, string name)
    {
        var client = new Client
        {
            Name = name,
            IsActive = true,
        };

        db.Clients.Add(client);
        await db.SaveChangesAsync();
        return client.Id;
    }

    private static async Task<int> CreateLegalEntityAsync(PaymentContext db, string shortName)
    {
        var legalEntity = new LegalEntity
        {
            ShortName = shortName,
            FullName = shortName,
            CreatedAt = DateTime.UtcNow,
        };

        db.LegalEntities.Add(legalEntity);
        await db.SaveChangesAsync();
        return legalEntity.Id;
    }

    private static async Task<int> CreateContractAsync(PaymentContext db, int clientId, string number, string status = ContractStatus.Draft)
    {
        var contract = new Contract
        {
            Number = number,
            Title = $"Contract {number}",
            Date = new DateTime(2026, 4, 1),
            BillingMode = ContractBillingMode.Fixed,
            Status = status,
            Amount = 100_000m,
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        db.Set<ClientContract>().Add(new ClientContract
        {
            ClientId = clientId,
            ContractId = contract.Id,
        });
        await db.SaveChangesAsync();

        return contract.Id;
    }

    private static async Task<int> CreateClientCaseAsync(PaymentContext db, int clientId, string title)
    {
        var clientCase = new ClientCase
        {
            ClientId = clientId,
            Title = title,
            Status = ClientCaseStatus.Open,
        };

        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        return clientCase.Id;
    }

    private static async Task<int> CreateActAsync(PaymentContext db, int clientId, string number)
    {
        var act = new Act
        {
            Number = number,
            Title = $"Act {number}",
            Date = new DateTime(2026, 4, 1),
            Amount = 5_000m,
            ClientId = clientId,
            Status = ActStatus.Created,
        };

        db.Acts.Add(act);
        await db.SaveChangesAsync();
        return act.Id;
    }

    private static async Task<int> CreateServiceAsync(PaymentContext db, string name)
    {
        var service = new ServiceDictionaryItem
        {
            Name = name,
            Description = string.Empty,
            Unit = "service",
            DefaultPrice = 0m,
            ColorHex = "#111827",
            IsActive = true,
        };

        db.Services.Add(service);
        await db.SaveChangesAsync();
        return service.Id;
    }

    private static async Task<int> CreatePaymentSourceAsync(PaymentContext db, string name)
    {
        var entity = new PaymentSource
        {
            Name = name,
            Description = name,
            ColorHex = "#2563EB",
            IsActive = true,
        };

        db.PaymentSources.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateIncomeTypeAsync(PaymentContext db, string name)
    {
        var entity = new IncomeType
        {
            Name = name,
            Description = name,
            ColorHex = "#10B981",
            PaymentType = PaymentType.Income,
            IsActive = true,
        };

        db.IncomeTypes.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateDealTypeAsync(PaymentContext db, string name)
    {
        var entity = new DealType
        {
            Name = name,
            Description = name,
            ColorHex = "#3B82F6",
            IsActive = true,
        };

        db.DealTypes.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreatePaymentStatusEntityAsync(PaymentContext db, string name)
    {
        var entity = new PaymentStatusEntity
        {
            Name = name,
            Description = name,
            ColorHex = "#6B7280",
            IsActive = true,
        };

        db.PaymentStatuses.Add(entity);
        await db.SaveChangesAsync();
        return entity.Id;
    }

    private static async Task<int> CreateUserAsync(
        PaymentContext db,
        string fullName,
        string roleName = "user",
        bool requiresFinancialActionReason = false)
    {
        var role = new Role
        {
            Name = $"{roleName}-{Guid.NewGuid():N}",
            Description = roleName,
            CreatedAt = DateTime.UtcNow,
        };

        db.Roles.Add(role);
        await db.SaveChangesAsync();

        var user = new User
        {
            Email = $"{Guid.NewGuid():N}@example.com",
            PasswordHash = "hash",
            FullName = fullName,
            RoleId = role.Id,
            IsActive = true,
            IsApproved = true,
            RequiresFinancialActionReason = requiresFinancialActionReason,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user.Id;
    }

    private static async Task<PaymentContext> CreateContextAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;

        var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static InvoicesController CreateController(PaymentContext db, bool isAdmin, int? userId)
    {
        if (isAdmin && userId.HasValue)
        {
            var adminRole = db.Roles.SingleOrDefault(role => role.Name == "admin");
            if (adminRole is null)
            {
                adminRole = new Role
                {
                    Name = "admin",
                    Description = "Администратор",
                    CreatedAt = DateTime.UtcNow,
                };
                db.Roles.Add(adminRole);
                db.SaveChanges();
            }

            var user = db.Users.SingleOrDefault(item => item.Id == userId.Value);
            if (user is not null && user.RoleId != adminRole.Id)
            {
                user.RoleId = adminRole.Id;
                db.SaveChanges();
            }
        }

        var claims = new List<Claim>();
        if (isAdmin)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        if (userId.HasValue)
        {
            claims.Add(new Claim(ClaimTypes.NameIdentifier, userId.Value.ToString()));
            claims.Add(new Claim(ClaimTypes.Name, $"User {userId.Value}"));
        }

        var controller = new InvoicesController(db, new NoopEmailService(), new NoopFormRequirementsService())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(claims, authenticationType: "Test")),
                },
            },
        };

        return controller;
    }

    private sealed class NoopEmailService : IEmailService
    {
        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName, byte[] attachmentBytes, string attachmentContentType) => Task.CompletedTask;
    }

    private sealed class NoopFormRequirementsService : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default) => Task.FromResult(new List<string>());
        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default) => Task.FromResult(new List<string>());
    }
}
