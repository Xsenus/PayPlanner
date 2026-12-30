using System.Reflection;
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
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public class InvoicesControllerCrudTests(PostgreSqlModelTemplate databases) : IClassFixture<PostgreSqlModelTemplate>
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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CreateReceipt_RetriesBeforeNumberResolutionEvenForImports(bool import)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Invoice author");
        var client = await CreateClientAsync(db, "Customer");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var body = JsonSerializer.Serialize(new
        {
            clientRequestId = Guid.NewGuid(),
            number = "RETRY-1",
            clientId = client,
            date = "2026-11-04",
            amount = 123.45m,
            allowDuplicateNumberOnImport = import,
        });
        async Task<InvoiceDto> Submit()
        {
            var request = JsonSerializer.Deserialize<UpsertInvoiceRequest>(body, JsonSerializerOptions.Web)!;
            var result = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
            var invoice = Assert.IsType<InvoiceDto>(result.Value);
            Assert.Equal($"/api/invoices/{invoice.Id}", result.Location);
            return invoice;
        }

        var first = await Submit();
        db.ChangeTracker.Clear();
        var retry = await Submit();
        Assert.Equal(first.Id, retry.Id);
        Assert.Equal(first.InvoiceEntityId, retry.InvoiceEntityId);
        Assert.Single(await db.Invoices.ToListAsync());
        Assert.Single(await db.Payments.ToListAsync());
    }

    [Fact]
    public async Task CreateReceipt_RollsBackInvalidScheduleThenRecoversTheCommittedAggregateOnce()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Author");
        var client = await CreateClientAsync(db, "Customer");
        var caseId = await CreateClientCaseAsync(db, client, "Case");
        var task = new TaskJournalItem
        {
            ClientId = client,
            ClientCaseId = caseId,
            ObjectName = "Case",
            Title = "Billable work",
            AssigneeName = "Author",
            AuthorUserId = actor,
            AuthorName = "Author",
            DueAt = DateTime.UtcNow,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        var notifications = DispatchProxy.Create<INotificationService, FailingInvoiceNotification>();
        var controller = new InvoicesController(db, new NoopEmailService(), new NoopFormRequirementsService(),
            notificationService: notifications)
        {
            ControllerContext = CreateController(db, isAdmin: true, userId: actor).ControllerContext,
        };
        var request = CreateRequest("RETRY-PLAN", client, new DateTime(2026, 11, 18), 50_000m);
        request.ClientRequestId = Guid.NewGuid();
        request.ResponsibleIds = [actor];
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [task.Id];
        request.LineItems = [new() { Name = "Work", Quantity = 1, Price = request.Amount }];
        request.InstallmentPlan = CreateManualInstallmentPlanRequest();
        request.InstallmentPlan.Items[1].Date = default;
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
        Assert.False(await db.Invoices.AnyAsync());
        Assert.False(await db.Payments.AnyAsync());
        Assert.False(await db.InvoiceCreateReceipts.AnyAsync());
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync()).BillingInvoiceId);

        request.InstallmentPlan = CreateManualInstallmentPlanRequest();
        await Assert.ThrowsAsync<IOException>(() => controller.Create(request, default));
        db.ChangeTracker.Clear();
        var receipt = await db.InvoiceCreateReceipts.AsNoTracking().SingleAsync();
        Assert.Equal(request.ClientRequestId, receipt.RequestId);
        Assert.Equal(actor, receipt.ActorUserId);
        var result = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var dto = Assert.IsType<InvoiceDto>(result.Value);
        Assert.Equal(receipt.InvoiceId, dto.InvoiceEntityId);
        Assert.Equal(receipt.PaymentId, dto.Id);
        Assert.Single(await db.Invoices.ToListAsync());
        Assert.Single(await db.InvoiceLineItems.ToListAsync());
        Assert.Equal(3, await db.Payments.CountAsync());
        var linked = await db.TaskJournalItems.Include(item => item.Comments).SingleAsync();
        Assert.Equal(dto.Id, linked.BillingInvoiceId);
        Assert.Equal("history", Assert.Single(linked.Comments).Kind);
        Assert.Equal(1, ((FailingInvoiceNotification)(object)notifications).Calls);
    }

    private class FailingInvoiceNotification : DispatchProxy
    {
        public int Calls { get; private set; }
        protected override object Invoke(MethodInfo? method, object?[]? args)
        {
            Assert.Equal(nameof(INotificationService.NotifyInvoiceCreatedAsync), method?.Name);
            Calls++;
            return Task.FromException(new IOException("Simulated response loss after commit"));
        }
    }

    [Fact]
    public async Task CreateReceipt_RechecksActorPermissionsAndVisibilityAndNeverRecreatesDeletedInvoice()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Employee");
        var other = await CreateUserAsync(db, "Other");
        var client = await CreateClientAsync(db, "Customer");
        var role = await db.Users.Where(user => user.Id == actor).Select(user => user.RoleId).SingleAsync();
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = role,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            CanCreate = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        var controller = CreateController(db, isAdmin: false, userId: actor);
        var otherController = CreateController(db, isAdmin: true, userId: other);
        var request = CreateRequest("RETRY-ACCESS", client, new DateTime(2026, 11, 4), 88m);
        request.ClientRequestId = Guid.NewGuid();
        request.ResponsibleIds = [other];
        var initial = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var invoice = Assert.IsType<InvoiceDto>(initial.Value);
        Assert.IsType<NotFoundResult>((await otherController.Create(request, default)).Result);
        request.Amount++;
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.Amount--;
        var rights = db.RolePermissions.Where(row => row.RoleId == role);
        await rights.ExecuteUpdateAsync(update => update.SetProperty(row => row.CanCreate, false));
        Assert.IsType<ForbidResult>((await controller.Create(request, default)).Result);
        await rights.ExecuteUpdateAsync(update => update.SetProperty(row => row.CanCreate, true)
            .SetProperty(row => row.ViewScope, DataVisibilityScope.Own));
        Assert.IsType<NotFoundResult>((await controller.Create(request, default)).Result);
        await rights.ExecuteUpdateAsync(update => update.SetProperty(row => row.ViewScope, DataVisibilityScope.All));
        await db.Users.Where(row => row.Id == actor).ExecuteUpdateAsync(update => update.SetProperty(row => row.IsApproved, false));
        Assert.IsType<ForbidResult>((await controller.Create(request, default)).Result);
        await db.Users.Where(row => row.Id == actor).ExecuteUpdateAsync(update => update.SetProperty(row => row.IsApproved, true));
        await db.Payments.Where(row => row.Id == invoice.Id).ExecuteUpdateAsync(update => update.SetProperty(row => row.Description, "Edited"));
        var latest = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        Assert.Equal("Edited", Assert.IsType<InvoiceDto>(latest.Value).Description);
        await db.Payments.Where(row => row.Id == invoice.Id).ExecuteDeleteAsync();
        await db.Invoices.Where(row => row.Id == invoice.InvoiceEntityId).ExecuteDeleteAsync();
        Assert.IsType<NotFoundResult>((await controller.Create(request, default)).Result);
        Assert.False(await db.Invoices.AnyAsync());
        Assert.Single(await db.InvoiceCreateReceipts.ToListAsync());
    }

    [Fact]
    public async Task CreateReceipt_UsesTheSameDefaultsAsKeylessCreationForAnApprovedLegacyRole()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Employee without configured role permissions");
        var client = await CreateClientAsync(db, "Customer");
        var controller = CreateController(db, isAdmin: false, userId: actor);
        var request = CreateRequest("LEGACY", client, new DateTime(2026, 11, 4), 42m);
        request.ResponsibleIds = [actor];
        Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        request.Number = "LEGACY-RETRY";
        request.ClientRequestId = Guid.NewGuid();
        var original = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var retry = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        Assert.Equal(original.Location, retry.Location);
        Assert.Equal(2, await db.Invoices.CountAsync());
        Assert.Single(await db.InvoiceCreateReceipts.ToListAsync());
    }

    [Fact]
    public async Task CreateReceipt_RequiresOneKeyAndKeepsLegacyCreditPayloadAndUpdatesCompatible()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Author");
        var client = await CreateClientAsync(db, "Customer");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("RETRY-EXPENSE", client, new DateTime(2026, 11, 4), 25m);
        request.ClientRequestId = Guid.Empty;
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
        request.ClientRequestId = Guid.NewGuid();
        request.CreationCredit = new(Guid.NewGuid(), 1, 10m);
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
        request.ClientRequestId = null;
        Assert.False(JsonSerializer.SerializeToElement(request).TryGetProperty("ClientRequestId", out _));
        Assert.False(await db.InvoiceCreateReceipts.AnyAsync());
        Assert.False(await db.BalanceApplicationReceipts.AnyAsync());
        request.CreationCredit = null;
        request.ClientRequestId = Guid.NewGuid();
        request.Type = PaymentType.Expense;
        request.ExpenseClientId = await CreateClientAsync(db, "Expense owner");
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var id = Assert.IsType<InvoiceDto>(created.Value).Id;
        var replay = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        Assert.Equal(id, Assert.IsType<InvoiceDto>(replay.Value).Id);
        Assert.IsType<BadRequestObjectResult>((await controller.Update(id, request, default)).Result);
        request.ClientRequestId = null;
        request.Description = "Changed";
        Assert.IsType<OkObjectResult>((await controller.Update(id, request, default)).Result);
        Assert.Single(await db.InvoiceCreateReceipts.ToListAsync());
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

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Create_ValidatesCaseFreeTaskOwnerAndContractThenRetainsInvoiceLink(bool company)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Invoice author", roleName: "admin");
        var owner = company ? await CreateLegalEntityAsync(db, "Company") : await CreateClientAsync(db, "Individual");
        var contract = new Contract
        {
            Number = "TASK-SCOPE",
            Date = DateTime.UtcNow.Date.AddDays(-2),
            BillingMode = ContractBillingMode.Actual,
            Status = ContractStatus.Concluded,
        };
        if (company) contract.LegalEntityContracts.Add(new LegalEntityContract { LegalEntityId = owner });
        else contract.ClientContracts.Add(new ClientContract { ClientId = owner });
        var task = new TaskJournalItem
        {
            Title = "Review",
            ObjectName = "Review",
            ClientId = company ? null : owner,
            LegalEntityId = company ? owner : null,
            AuthorUserId = actor,
            AuthorName = "Invoice author",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingContract = contract,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        db.TaskJournalItems.Add(task);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = company ? CreateLegalEntityRequest("BILL-SCOPE", owner, DateTime.UtcNow.Date, 500m)
            : CreateRequest("BILL-SCOPE", owner, DateTime.UtcNow.Date, 500m);
        request.BillingTaskIds = [task.Id];
        var controller = CreateController(db, isAdmin: true, userId: actor);
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        Assert.Empty(await db.Payments.AsNoTracking().ToArrayAsync());
        request.ContractId = contract.Id;
        var setting = new SystemSetting { Key = "tasks.allowActualInvoicesWithoutCase", Value = "false" };
        db.SystemSettings.Add(setting);
        await db.SaveChangesAsync();
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        setting.Value = "true";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var action = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(action.Result).Value);
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == task.Id);
        Assert.Equal(dto.Id, saved.BillingInvoiceId);
        Assert.Null(saved.ClientCaseId);
        var invoice = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == dto.Id);
        Assert.Equal(contract.Id, invoice.ContractId);
        Assert.Null(invoice.ClientCaseId);
        Assert.Equal(saved.ClientId, invoice.ClientId);
        Assert.Equal(saved.LegalEntityId, invoice.LegalEntityId);
        request.ContractId = null;
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await controller.Update(dto.Id, request, CancellationToken.None)).Result);
        Assert.Equal(contract.Id, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == dto.Id)).ContractId);
    }

    [Fact]
    public async Task Create_CompanyTaskAcceptsFirstCaseAndContractOnlyTogether()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Invoice author", roleName: "admin");
        var company = await CreateLegalEntityAsync(db, "Company");
        var contract = new Contract
        {
            Number = "FIRST-CASE",
            Date = DateTime.UtcNow.Date.AddDays(-2),
            BillingMode = ContractBillingMode.Actual,
            Status = ContractStatus.Concluded,
        };
        contract.LegalEntityContracts.Add(new LegalEntityContract { LegalEntityId = company });
        var first = new ClientCase { LegalEntityId = company, Title = "First", Status = ClientCaseStatus.Open };
        var other = new ClientCase { LegalEntityId = company, Title = "Other", Status = ClientCaseStatus.Open };
        db.ClientCases.AddRange(first, other);
        db.SystemSettings.Add(new SystemSetting { Key = "tasks.allowActualInvoicesWithoutCase", Value = "false" });
        TaskJournalItem CreateTask(string title) => new()
        {
            Title = title,
            ObjectName = title,
            LegalEntityId = company,
            AuthorUserId = actor,
            AuthorName = "Invoice author",
            DueAt = DateTime.UtcNow.AddDays(1),
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingContract = contract,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        var task = CreateTask("First");
        var withoutCase = CreateTask("Other");
        db.TaskJournalItems.AddRange(task, withoutCase);
        await db.SaveChangesAsync();
        task.ClientCaseId = first.Id;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = CreateLegalEntityRequest("BILL-FIRST", company, DateTime.UtcNow.Date, 500m);
        request.ContractId = contract.Id;
        request.BillingTaskIds = [task.Id];
        var controller = CreateController(db, isAdmin: true, userId: actor);
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        request.ClientCaseIds = [other.Id];
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        request.ClientCaseIds = [first.Id];
        request.BillingTaskIds = [task.Id, withoutCase.Id];
        Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
        Assert.Empty(await db.Payments.AsNoTracking().ToArrayAsync());
        request.BillingTaskIds = [task.Id];
        var result = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        var invoice = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == dto.Id);
        Assert.Equal(contract.Id, invoice.ContractId);
        Assert.Equal(company, invoice.LegalEntityId);
        Assert.Equal(first.Id, invoice.ClientCaseId);
        Assert.Equal(dto.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == task.Id)).BillingInvoiceId);
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == withoutCase.Id)).BillingInvoiceId);
    }

    [Fact]
    public async Task Create_BillingTasksRemainAtomicIfOneWasCancelledAfterTheDraftWasPrepared()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Author");
        var client = await CreateClientAsync(db, "Customer");
        var caseId = await CreateClientCaseAsync(db, client, "Case");
        TaskJournalItem Work(string title, string status) => new()
        {
            ClientId = client,
            ClientCaseId = caseId,
            ObjectName = "Case",
            Title = title,
            AssigneeName = "Author",
            AuthorUserId = actor,
            AuthorName = "Author",
            DueAt = DateTime.UtcNow,
            Status = status,
            ClientBillingClassification = TaskClientBillingClassification.Billable,
            BillingModeSnapshot = ContractBillingMode.Actual,
            BillingDecisionAt = DateTime.UtcNow,
        };
        var completed = Work("Report", "done");
        var cancelled = Work("Review", "new");
        db.TaskJournalItems.AddRange(completed, cancelled);
        await db.SaveChangesAsync();
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("BILL-WORK", client, new DateTime(2026, 11, 4), 120m);
        request.ClientCaseIds = [caseId];
        request.BillingTaskIds = [completed.Id, cancelled.Id];
        await db.TaskJournalItems.Where(item => item.Id == cancelled.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, "cancelled"));
        Assert.Equal("new", cancelled.Status);

        foreach (var key in new Guid?[] { null, Guid.NewGuid() })
        {
            request.ClientRequestId = key;
            Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
            Assert.False(await db.Invoices.AnyAsync());
            Assert.False(await db.Payments.AnyAsync());
            Assert.False(await db.InvoiceCreateReceipts.AnyAsync());
            Assert.False(await db.TaskJournalItems.AnyAsync(item => item.BillingInvoiceId != null || item.Comments.Any()));
        }

        request.BillingTaskIds = [completed.Id];
        var saved = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var dto = Assert.IsType<InvoiceDto>(saved.Value);
        var repeat = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        Assert.Equal(dto.Id, Assert.IsType<InvoiceDto>(repeat.Value).Id);
        var rows = await db.TaskJournalItems.AsNoTracking().Include(item => item.Comments).ToDictionaryAsync(item => item.Id);
        Assert.Equal(dto.Id, rows[completed.Id].BillingInvoiceId);
        Assert.Equal("done", rows[completed.Id].Status);
        Assert.Single(rows[completed.Id].Comments);
        Assert.Null(rows[cancelled.Id].BillingInvoiceId);
        Assert.Empty(rows[cancelled.Id].Comments);
        Assert.Equal("cancelled", rows[cancelled.Id].Status);
        Assert.Single(await db.InvoiceCreateReceipts.ToListAsync());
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

        var action = await controller.Create(request, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<InvoiceDto>(created.Value);

        db.ChangeTracker.Clear();
        var linkedTask = await db.TaskJournalItems
            .Include(item => item.Comments)
            .SingleAsync(item => item.Id == task.Id);
        Assert.Equal(dto.Id, linkedTask.BillingInvoiceId);
        Assert.Contains(linkedTask.Comments, comment => comment.Kind == "history" && comment.Text.Contains("INV-TASK-1"));
    }

    [Fact]
    public async Task Update_RejectsChangingInvoiceOwnerOrCaseWhileTaskIsLinked()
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

        db.ChangeTracker.Clear();
        Assert.Equal(invoice.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).BillingInvoiceId);
        Assert.Equal(clientId, (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == invoice.Id)).ClientId);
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

        Assert.IsType<ConflictObjectResult>((await controller.Restore(invoice.Id,
            new RestoreInvoiceRequest { Reason = "Проверка", CancelledAt = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(cancelled.Result).Value).CancelledAt },
            CancellationToken.None)).Result);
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

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(true, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, true, true)]
    [InlineData(true, false, true)]
    public async Task Save_PreservesUnrelatedOrSignedActWithTheSameInvoiceNumber(bool update, bool sameOwner, bool signed)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invoice client");
        var otherClient = sameOwner ? clientId : await CreateClientAsync(db, "Unrelated act client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("INV-SHARED", clientId, new DateTime(2026, 4, 17), 5_000m);
        var invoiceId = 0;
        if (update)
        {
            var created = await controller.Create(request, CancellationToken.None);
            invoiceId = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        }

        var actId = await CreateActAsync(db, otherClient, "UNRELATED");
        var act = await db.Acts.SingleAsync(item => item.Id == actId);
        act.InvoiceNumber = request.Number;
        if (signed)
        {
            act.Status = ActStatus.Signed;
            act.WorkflowStatus = ActWorkflowStatus.Signed;
        }
        await db.SaveChangesAsync();
        var before = act.UpdatedAt;
        db.ChangeTracker.Clear();

        if (update)
        {
            request.Number = "INV-RENAMED";
            Assert.IsType<OkObjectResult>((await controller.Update(invoiceId, request, CancellationToken.None)).Result);
        }
        else
        {
            Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        }

        var unchanged = await db.Acts.AsNoTracking().SingleAsync(item => item.Id == actId);
        Assert.Equal("INV-SHARED", unchanged.InvoiceNumber);
        Assert.Null(unchanged.InvoiceId);
        Assert.Equal(otherClient, unchanged.ClientId);
        Assert.Equal(before, unchanged.UpdatedAt);
    }

    private static async Task<(int Id, int Payment, int Author, int Reviewer, int Manager, int Target)> SeedPaymentReviewAsync(PaymentContext db, bool forService = false, bool draftPayment = false)
    {
        var author = await CreateUserAsync(db, "Author");
        var reviewer = await CreateUserAsync(db, "Reviewer");
        var manager = await CreateUserAsync(db, "Manager");
        foreach (var user in new[] { author, reviewer, manager })
        {
            var role = await db.Users.Where(u => u.Id == user).Select(u => u.RoleId).SingleAsync();
            var sections = new[] { RolePermissionCatalog.Accounts, RolePermissionCatalog.Payments, RolePermissionCatalog.Contracts };
            foreach (var section in forService ? sections.Append(RolePermissionCatalog.Acts) : sections)
            {
                db.RolePermissions.Add(new RolePermission
                {
                    RoleId = role,
                    Section = section,
                    CanView = true,
                    CanEdit = true,
                    ViewScope = DataVisibilityScope.All
                });
            }
        }
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "invoices.correctionReviewerUserId", Value = reviewer.ToString() },
            new SystemSetting { Key = "invoices.correctionManagerUserId", Value = manager.ToString() });
        var client = await CreateClientAsync(db, "Payment review");
        var original = await CreateContractAsync(db, client, "FROM");
        var target = await CreateContractAsync(db, client, "TO", ContractStatus.Concluded);
        await CreateContractAsync(db, client, "TERMINATED", ContractStatus.Terminated);
        await CreateContractAsync(db, await CreateClientAsync(db, "Other"), "OTHER");

        var controller = CreateController(db, isAdmin: true, userId: author);
        var request = CreateRequest("REVIEW", client, new DateTime(2026, 4, 17), 5_000m);
        request.ContractId = original;
        if (forService) request.LineItems = [new() { Name = "Прежняя", Quantity = 5, Price = 1000m, Unit = "шт" }];
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        var created = await controller.Create(request, CancellationToken.None);
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        if (forService)
        {
            db.ChangeTracker.Clear();
            return (id, 0, author, reviewer, manager, target);
        }
        // Clearing a saved receipt later creates a reversal, not a new draft.
        var linked = draftPayment
            ? CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Pending)
            : CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Completed, 500m);
        linked.DocumentKind = DocumentKind.Payment;
        linked.ContractId = original;
        db.Payments.Add(linked);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (id, linked.Id, author, reviewer, manager, target);
    }

    private static async Task<(int Id, int Line, int Author, int Reviewer, int Manager, int Target)> SeedServiceChangeAsync(PaymentContext db)
    {
        var (id, _, author, reviewer, manager, _) = await SeedPaymentReviewAsync(db, forService: true);
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        var line = await db.InvoiceLineItems.SingleAsync(i => i.PaymentId == id);
        var service = new ServiceDictionaryItem { Name = "Консультация", Unit = line.Unit, DefaultPrice = 7m };
        db.Services.Add(service);
        foreach (var qty in new[] { 2, 3 })
        {
            db.Acts.Add(new Act
            {
                Number = $"A-{qty}",
                Date = head.Date,
                Amount = qty * line.Price,
                ClientId = head.ClientId,
                InvoiceId = id,
                SellerCompanyId = head.SellerCompanyId,
                SellerBranchId = head.SellerBranchId,
                LineItems = [new ActLineItem
                {
                    Name = line.Name, InvoiceLineItemId = line.Id, SourceKey = $"db:{line.Id}", Quantity = qty,
                    Price = line.Price, Unit = line.Unit, VatRate = line.VatRate
                }]
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (id, line.Id, author, reviewer, manager, service.Id);
    }

    [Fact]
    public async Task ServiceChange_RequiresIndependentApprovalAndPreservesEachAllocation()
    {
        await using var db = await CreateContextAsync();
        await VerifyRequiresIndependentApprovalAndPreservesEachAllocationAsync(db);
    }

    [Fact]
    public async Task ServiceChange_RequiresIndependentApprovalAndPreservesEachAllocation_PostgreSql()
    {
        await using var lease = await databases.CreateDatabaseAsync();
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await VerifyRequiresIndependentApprovalAndPreservesEachAllocationAsync(db);
    }

    private static async Task VerifyRequiresIndependentApprovalAndPreservesEachAllocationAsync(PaymentContext db)
    {
        var (id, line, author, reviewer, manager, target) = await SeedServiceChangeAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, false, author);
        var approver = CreateController(db, false, reviewer);
        var fallback = CreateController(db, false, manager);
        var read = ReadReview(await writer.GetServiceChange(id, line, ct));
        Assert.True(read.Eligible);
        Assert.Equal([2m, 3m], read.Allocations.Select(a => a.Quantity).Order().ToArray());
        var request = new RequestInvoiceServiceChange(Guid.NewGuid(), read.SourceVersion, "Консультация", target, "Уточнение");
        Assert.IsType<BadRequestResult>((await writer.RequestServiceChange(id, line, request with { TargetName = "Другой текст" }, ct)).Result);
        var pending = ReadReview(await writer.RequestServiceChange(id, line, request, ct)).Request!;
        Assert.True(pending.CanWithdraw);
        Assert.False(pending.CanReview);
        Assert.False(pending.WaitingForReviewer);
        Assert.Equal(pending.Id, ReadReview(await writer.RequestServiceChange(id, line, request, ct)).Request!.Id);
        Assert.IsType<ConflictObjectResult>((await writer.RequestServiceChange(id, line, request with { RequestId = Guid.NewGuid() }, ct)).Result);
        Assert.IsType<ForbidResult>((await writer.DecideServiceChange(id, line, pending.Id, new("approve"), ct)).Result);
        Assert.IsType<ForbidResult>((await fallback.DecideServiceChange(id, line, pending.Id, new("approve"), ct)).Result);
        Assert.Equal("Прежняя", (await db.InvoiceLineItems.AsNoTracking().SingleAsync()).Name);
        var before = await db.Set<ActLineItem>().AsNoTracking().OrderBy(r => r.Id).ToArrayAsync();
        Assert.All(before, r => Assert.Equal("Прежняя", r.Name));
        var done = ReadReview(await approver.DecideServiceChange(id, line, pending.Id, new("approve"), ct));
        Assert.Equal("approved", done.Request!.Status);
        Assert.Equal(target, done.ServiceId);
        Assert.Equal("Консультация", done.Name);
        Assert.NotEqual(read.SourceVersion, done.SourceVersion);
        Assert.Equal(5000m, (await db.Payments.AsNoTracking().SingleAsync()).Amount);
        var after = await db.Set<ActLineItem>().AsNoTracking().OrderBy(r => r.Id).ToArrayAsync();
        Assert.All(after, r => Assert.Equal("Консультация", r.Name));
        Assert.Equal(before.Select(r => (r.Id, r.SourceKey, r.InvoiceLineItemId, r.Quantity, r.Unit, r.Price, r.VatRate)),
            after.Select(r => (r.Id, r.SourceKey, r.InvoiceLineItemId, r.Quantity, r.Unit, r.Price, r.VatRate)));
        Assert.Equal(3, await db.ObjectAuditEvents.CountAsync(a => a.Action == "InvoiceServiceReview" && a.ActorUserId == reviewer));
        Assert.IsType<ConflictObjectResult>((await approver.DecideServiceChange(id, line, pending.Id, new("approve"), ct)).Result);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ServiceChange_HtmlUsesAcceptedNamesAcrossTwoPartialActsEvenAfterCatalogueChanges(bool manual)
    {
        await using var db = await CreateContextAsync();
        var (id, line, author, reviewer, manager, target) = await SeedServiceChangeAsync(db);
        var ct = CancellationToken.None;
        foreach (var role in await db.RolePermissions.ToListAsync()) role.CanExport = true;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var writer = CreateController(db, false, author);
        var approver = CreateController(db, false, reviewer);
        var reader = CreateController(db, false, manager);
        var acts = new ActsController(db, new NoopFormRequirementsService()) { ControllerContext = reader.ControllerContext };
        var ids = await db.Acts.AsNoTracking().OrderBy(a => a.Id).Select(a => a.Id).ToArrayAsync();
        Assert.Equal(2, ids.Length);
        var proposed = manual ? "Уточнение по договору" : "Консультация";

        async Task CheckDocuments(string expected, string forbidden)
        {
            db.ChangeTracker.Clear();
            var documents = new List<IActionResult> { await reader.GetDocument(id, "html", null, false, ct) };
            foreach (var act in ids) documents.Add(await acts.GetDocument(act, "html", false, ct));
            foreach (var result in documents)
            {
                var html = System.Net.WebUtility.HtmlDecode(Assert.IsType<ContentResult>(result).Content ?? "");
                Assert.Contains(expected, html);
                Assert.DoesNotContain(forbidden, html);
                Assert.DoesNotContain("Переименовано в справочнике", html);
            }
            db.ChangeTracker.Clear();
        }

        await CheckDocuments("Прежняя", proposed);
        var before = ReadReview(await writer.GetServiceChange(id, line, ct));
        var request = new RequestInvoiceServiceChange(Guid.NewGuid(), before.SourceVersion, proposed,
            manual ? null : target, "Уточнение наименования");
        ReadReview(await writer.RequestServiceChange(id, line, request, ct));
        await CheckDocuments("Прежняя", proposed);
        ReadReview(await approver.DecideServiceChange(id, line, request.RequestId, new("approve"), ct));
        await CheckDocuments(proposed, "Прежняя");
        var service = await db.Services.SingleAsync(s => s.Id == target);
        service.Name = "Переименовано в справочнике";
        service.IsActive = false;
        await db.SaveChangesAsync();
        await CheckDocuments(proposed, "Прежняя");
        Assert.Equal(5000m, (await db.Payments.SingleAsync()).Amount);
        Assert.Equal([2m, 3m], await db.Set<ActLineItem>().OrderBy(a => a.Id).Select(a => a.Quantity).ToArrayAsync());
    }

    [Theory]
    [InlineData("bank")]
    [InlineData("cash-invoice")]
    [InlineData("cash-head")]
    [InlineData("cash-installment")]
    [InlineData("unrelated")]
    [InlineData("plan")]
    [InlineData("cancelled-order")]
    public async Task ServiceChange_ChecksExternalSettlementBeforeApproval(string source)
    {
        await using var db = await CreateContextAsync();
        await VerifyChecksExternalSettlementBeforeApprovalAsync(db, source);
    }

    [Theory]
    [InlineData("bank")]
    [InlineData("cash-invoice")]
    [InlineData("cash-head")]
    [InlineData("cash-installment")]
    [InlineData("unrelated")]
    [InlineData("plan")]
    [InlineData("cancelled-order")]
    public async Task ServiceChange_ChecksExternalSettlementBeforeApproval_PostgreSql(string source)
    {
        await using var lease = await databases.CreateDatabaseAsync();
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await VerifyChecksExternalSettlementBeforeApprovalAsync(db, source);
    }

    private static async Task VerifyChecksExternalSettlementBeforeApprovalAsync(PaymentContext db, string source)
    {
        var (id, line, author, reviewer, _, target) = await SeedServiceChangeAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, false, author);
        var approver = CreateController(db, false, reviewer);
        var initial = ReadReview(await writer.GetServiceChange(id, line, ct));
        var request = new RequestInvoiceServiceChange(Guid.NewGuid(), initial.SourceVersion, "Консультация", target, "Уточнение");
        var pending = ReadReview(await writer.RequestServiceChange(id, line, request, ct)).Request!;
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        Assert.NotNull(head.InvoiceId);
        if (source is "bank" or "plan")
        {
            db.MoneyOperations.Add(new MoneyOperation
            {
                Date = head.Date,
                Amount = 100m,
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = source == "plan" ? MoneyOperationAccountingType.Plan : MoneyOperationAccountingType.Fact,
                LinkedInvoiceId = head.InvoiceId
            });
        }
        else
        {
            var order = new CashOrder
            {
                Number = "P-1",
                Date = head.Date,
                Amount = 100m,
                ClientId = head.ClientId,
                Status = source == "cancelled-order" ? CashOrderStatus.Cancelled : CashOrderStatus.Posted
            };
            if (source == "unrelated")
            {
                var other = CreateRequest("OTHER-INVOICE", head.ClientId!.Value, head.Date, head.Amount);
                var created = await CreateController(db, isAdmin: true, userId: author).Create(other, ct);
                order.PaymentId = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
            }
            if (source == "cash-head") order.PaymentId = id;
            if (source is "cash-invoice" or "cancelled-order") order.InvoiceId = head.InvoiceId;
            if (source == "cash-installment")
            {
                var part = CreateMigratedInvoiceRow(head, 100m, PaymentStatus.Pending);
                part.DocumentKind = DocumentKind.Payment;
                order.Payment = part;
            }
            db.CashOrders.Add(order);
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var current = ReadReview(await approver.GetServiceChange(id, line, ct));
        var decision = await approver.DecideServiceChange(id, line, pending.Id, new("approve"), ct);
        if (source is "unrelated" or "plan" or "cancelled-order")
        {
            Assert.True(current.Eligible);
            Assert.Equal("approved", ReadReview(decision).Request!.Status);
            return;
        }
        Assert.IsType<ConflictObjectResult>(decision.Result);
        Assert.False(current.Eligible);
        Assert.True(current.Request!.Outdated);
        Assert.Equal(initial.Name, (await db.InvoiceLineItems.AsNoTracking().SingleAsync(i => i.Id == line)).Name);
        var rows = await db.Set<ActLineItem>().AsNoTracking().Where(r => r.InvoiceLineItemId == line).ToListAsync();
        Assert.Equal(2, rows.Count);
        Assert.All(rows, r => Assert.Equal(initial.Name, r.Name));
        Assert.Equal("withdrawn", ReadReview(await writer.DecideServiceChange(id, line, pending.Id, new("withdraw"), ct)).Request!.Status);
        Assert.IsType<ConflictObjectResult>((await writer.RequestServiceChange(id, line,
            request with { RequestId = Guid.NewGuid(), SourceVersion = current.SourceVersion }, ct)).Result);
        Assert.Single(await db.InvoiceServiceChanges.AsNoTracking().ToListAsync());
    }

    [Theory]
    [InlineData("signed")]
    [InlineData("quantity")]
    [InlineData("catalogue")]
    [InlineData("paid")]
    [InlineData("old-key")]
    [InlineData("seller")]
    public async Task ServiceChange_StopsEntireChangeIfAnyPartBecameStale(string reason)
    {
        await using var db = await CreateContextAsync();
        var (id, line, author, reviewer, _, target) = await SeedServiceChangeAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, false, author);
        var approver = CreateController(db, false, reviewer);
        var read = ReadReview(await writer.GetServiceChange(id, line, ct));
        var pending = ReadReview(await writer.RequestServiceChange(id, line,
            new(Guid.NewGuid(), read.SourceVersion, "Консультация", target, "Уточнение"), ct)).Request!;
        var first = await db.Set<ActLineItem>().Include(r => r.Act).OrderBy(r => r.Id).FirstAsync();
        switch (reason)
        {
            case "signed": first.Act.SignedAt = DateTime.UtcNow; break;
            case "quantity": first.Quantity -= 1; break;
            case "catalogue": (await db.Services.SingleAsync(s => s.Id == target)).IsActive = false; break;
            case "paid": (await db.Payments.SingleAsync()).PaidAmount = 10; break;
            case "old-key": first.SourceKey = "legacy:0"; break;
            case "seller": first.Act.SellerSnapshotJson = "{}"; break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.True(ReadReview(await approver.GetServiceChange(id, line, ct)).Request!.Outdated);
        Assert.IsType<ConflictObjectResult>((await approver.DecideServiceChange(id, line, pending.Id, new("approve"), ct)).Result);
        Assert.Equal("pending", (await db.InvoiceServiceChanges.AsNoTracking().SingleAsync()).Status);
        Assert.Equal("Прежняя", (await db.InvoiceLineItems.AsNoTracking().SingleAsync()).Name);
        Assert.All(await db.Set<ActLineItem>().AsNoTracking().ToArrayAsync(), r => Assert.Equal("Прежняя", r.Name));
        Assert.Equal("withdrawn", ReadReview(await writer.DecideServiceChange(id, line, pending.Id, new("withdraw"), ct)).Request!.Status);
    }

    [Fact]
    public async Task ServiceChange_RechecksRightsAndWaitsForAnIndependentReviewer()
    {
        await using var db = await CreateContextAsync();
        var (id, line, author, reviewer, manager, _) = await SeedServiceChangeAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, false, author);
        var approver = CreateController(db, false, reviewer);
        var fallback = CreateController(db, false, manager);
        var read = ReadReview(await writer.GetServiceChange(id, line, ct));
        var pending = ReadReview(await writer.RequestServiceChange(id, line,
            new(Guid.NewGuid(), read.SourceVersion, "Другая", null, "Уточнение"), ct)).Request!;
        var role = await db.Users.Where(u => u.Id == reviewer).Select(u => u.RoleId).SingleAsync();
        (await db.RolePermissions.SingleAsync(r => r.RoleId == role && r.Section == RolePermissionCatalog.Acts)).CanEdit = false;
        var setting = await db.SystemSettings.SingleAsync(s => s.Key == "invoices.correctionManagerUserId");
        setting.Value = author.ToString();
        await db.SaveChangesAsync();
        Assert.IsType<NotFoundResult>((await approver.GetServiceChange(id, line, ct)).Result);
        Assert.True(ReadReview(await writer.GetServiceChange(id, line, ct)).Request!.WaitingForReviewer);
        setting.Value = manager.ToString();
        await db.SaveChangesAsync();
        Assert.True(ReadReview(await fallback.GetServiceChange(id, line, ct)).Request!.CanReview);
        Assert.IsType<BadRequestResult>((await fallback.DecideServiceChange(id, line, pending.Id, new("reject"), ct)).Result);
        Assert.Equal("rejected", ReadReview(await fallback.DecideServiceChange(id, line, pending.Id, new("reject", "Уточните"), ct)).Request!.Status);
        Assert.Equal("Прежняя", (await db.InvoiceLineItems.AsNoTracking().SingleAsync()).Name);
    }

    private static T ReadReview<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private static PaymentsController ReceiptController(PaymentContext db, int actor)
        => new(db, new NoopFormRequirementsService())
        {
            ControllerContext = CreateController(db, false, actor).ControllerContext
        };

    private static ProposePaymentServiceChange RequestService(PaymentServiceReviewDto view, ServiceDictionaryItem target)
        => new(Guid.NewGuid(), view.Version, target.Id, target.Name, "Ошибка выбора услуги");

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PaymentServiceReview_PreservesOriginalAndUsesLatestIndependentDecision(bool postgres)
    {
        await using var lease = postgres ? await databases.CreateDatabaseAsync() : null;
        await using var db = lease == null ? await CreateContextAsync() : new PostgreSqlPaymentContext(
            new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options);
        var (head, payment, author, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = ReceiptController(db, author);
        var approver = ReceiptController(db, reviewer);
        var fallback = ReceiptController(db, manager);
        var first = new ServiceDictionaryItem { Name = "Первая услуга" };
        var second = new ServiceDictionaryItem { Name = "=Итоговая услуга" };
        db.Services.AddRange(first, second, new ServiceDictionaryItem { Name = "Архив", IsActive = false });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var original = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == payment);
        Assert.Null(original.ServiceId);
        Assert.IsType<NotFoundResult>((await writer.GetServiceReview(head, null, ct)).Result);
        var view = ReadReview(await writer.GetServiceReview(payment, null, ct));
        Assert.Null(view.Applied);
        Assert.DoesNotContain(view.Options, option => option.Name == "Архив");
        var matching = ReadReview(await writer.GetServiceReview(payment, "первая", ct));
        Assert.Equal(first.Id, Assert.Single(matching.Options).Id);
        var command = RequestService(view, first);
        var pending = ReadReview(await writer.ProposeServiceCorrection(payment, command, ct));
        Assert.True(pending.CanWithdraw);
        Assert.False(pending.CanReview);
        Assert.Equal(1, pending.Revision);
        Assert.Null(ReadReview(await writer.GetServiceReview(payment, null, ct)).Applied);
        Assert.Equal(pending.Id, ReadReview(await writer.ProposeServiceCorrection(payment, command, ct)).Id);
        Assert.IsType<ConflictObjectResult>((await writer.ProposeServiceCorrection(payment, RequestService(view, second), ct)).Result);
        Assert.IsType<ForbidResult>((await writer.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct)).Result);
        Assert.IsType<ForbidResult>((await fallback.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct)).Result);
        Assert.True(Assert.Single(ReadReview(await approver.GetServiceReview(payment, null, ct)).History).CanReview);
        var done = ReadReview(await approver.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct));
        Assert.Equal("approved", done.Status);
        Assert.IsType<ConflictObjectResult>((await approver.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct)).Result);
        Assert.Equal("approved", ReadReview(await writer.ProposeServiceCorrection(payment, command, ct)).Status);
        Assert.IsType<ConflictObjectResult>((await writer.ProposeServiceCorrection(payment, RequestService(view, second), ct)).Result);
        var revised = ReadReview(await writer.GetServiceReview(payment, null, ct));
        Assert.Equal(first.Id, revised.Applied!.ServiceId);
        Assert.DoesNotContain(revised.Options, option => option.Id == first.Id);
        var change = ReadReview(await writer.ProposeServiceCorrection(payment, RequestService(revised, second), ct));
        Assert.Equal(first.Name, change.FromName);
        Assert.Equal(first.Id, ReadReview(await writer.GetServiceReview(payment, null, ct)).Applied!.ServiceId);
        Assert.IsType<BadRequestObjectResult>((await approver.DecideServiceCorrection(payment, change.Id, new("rejected", " "), ct)).Result);
        ReadReview(await approver.DecideServiceCorrection(payment, change.Id, new("rejected", "Проверить акт"), ct));
        Assert.Equal(first.Id, ReadReview(await writer.GetServiceReview(payment, null, ct)).Applied!.ServiceId);
        change = ReadReview(await writer.ProposeServiceCorrection(payment, RequestService(revised, second), ct));
        ReadReview(await approver.DecideServiceCorrection(payment, change.Id, new("approved", null), ct));
        var final = ReadReview(await writer.GetServiceReview(payment, null, ct));
        Assert.Equal(3, final.Applied!.Revision);
        Assert.Equal(second.Name, final.Applied.Name);
        Assert.Equal(3, final.History.Count);
        Assert.Equal(6, await db.ObjectAuditEvents.CountAsync(e => e.ObjectType == "payment"
            && e.ObjectId == payment && e.Action == "PaymentServiceReview"));
        var stored = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == payment);
        Assert.Null(stored.ServiceId);
        Assert.Equal(original.PaidAmount, stored.PaidAmount);
        Assert.Equal(original.Amount, stored.Amount);
        Assert.Equal(original.ContractId, stored.ContractId);
        Assert.Equal(original.Status, stored.Status);

        Assert.IsType<NotFoundResult>((await approver.GetServiceCorrectionPrint(payment, 3, ct)).Result);
        foreach (var role in await db.RolePermissions.ToListAsync()) role.CanExport = true;
        var renamed = await db.Services.FindAsync(second.Id);
        renamed!.Name = "После переименования";
        renamed.IsActive = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await approver.GetServiceCorrectionPrint(payment, 1, ct)).Result);
        var sheet = ReadReview(await approver.GetServiceCorrectionPrint(payment, 3, ct));
        Assert.Equal(second.Name, sheet.Applied.Name);
        var invoiceController = CreateController(db, false, reviewer);
        var links = ReadReview(await invoiceController.GetDocumentLinks(head, ct));
        var linked = Assert.Single(links.Payments, p => p.Id == payment);
        Assert.True(linked.CanReviewService);
        Assert.True(linked.CanPrintService);
        Assert.Equal(final.Applied, linked.ServiceCorrection);
        var shown = Assert.IsType<Payment>(Assert.IsType<OkObjectResult>(await approver.GetById(payment, ct)).Value);
        Assert.Equal(second.Name, shown.ServiceCorrection!.Name);
        Assert.Null(shown.ServiceId);
        var v1 = new PayPlanner.Api.Controllers.V1.PaymentsV1Controller(db) { ControllerContext = approver.ControllerContext };
        var v2 = new PayPlanner.Api.Controllers.V2.PaymentsV2Controller(db) { ControllerContext = approver.ControllerContext };
        var old = Assert.IsType<Payment>(Assert.IsType<OkObjectResult>(await v1.GetById(payment, ct)).Value);
        Assert.Equal(second.Name, old.ServiceCorrection!.Name);
        var list = ReadReview(await v2.Get(null, null, null, null, ct: ct));
        Assert.Equal(second.Name, list.Items.Single(item => item.Id == payment).ServiceCorrection!.Name);
        foreach (var file in new[] { await v2.ExportCsv(null, null, null, null), await v2.ExportExcel(null, null, null, null) })
        {
            var content = System.Text.Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(file).FileContents);
            Assert.Contains(second.Name, content);
            if (((FileContentResult)file).ContentType.StartsWith("text/csv", StringComparison.Ordinal))
            {
                Assert.Contains("\"'" + second.Name + "\"", content);
                Assert.DoesNotContain("\"" + second.Name + "\"", content);
            }
            Assert.DoesNotContain(command.Reason, content);
            Assert.DoesNotContain(first.Name, content);
        }
    }

    [Fact]
    public async Task PaymentServiceReview_WaitsForIndependentReviewerAndRechecksStaleInput()
    {
        await using var db = await CreateContextAsync();
        var (_, payment, author, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = ReceiptController(db, author);
        var approver = ReceiptController(db, reviewer);
        var deputy = ReceiptController(db, manager);
        var other = ReceiptController(db, await CreateUserAsync(db, "No rights"));
        var original = new ServiceDictionaryItem { Name = "Консультация" };
        var target = new ServiceDictionaryItem { Name = "Экспертиза" };
        db.Services.AddRange(original, target);
        var row = await db.Payments.FindAsync(payment);
        row!.Service = original;
        var settings = await db.SystemSettings.Where(s => s.Key == "invoices.correctionReviewerUserId"
            || s.Key == "invoices.correctionManagerUserId").ToListAsync();
        foreach (var setting in settings) setting.Value = author.ToString();
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        Assert.IsType<NotFoundResult>((await other.GetServiceReview(payment, null, ct)).Result);
        var view = ReadReview(await writer.GetServiceReview(payment, null, ct));
        Assert.Equal(original.Name, view.OriginalName);
        Assert.IsType<ConflictObjectResult>((await writer.ProposeServiceCorrection(payment, RequestService(view, original), ct)).Result);
        var input = RequestService(view, target);
        Assert.IsType<ConflictObjectResult>((await writer.ProposeServiceCorrection(payment, input with { TargetName = "Не та" }, ct)).Result);
        var open = ReadReview(await writer.ProposeServiceCorrection(payment, input, ct));
        Assert.True(open.WaitingForReviewer);
        Assert.False(open.CanReview);
        Assert.IsType<ForbidResult>((await approver.DecideServiceCorrection(payment, open.Id, new("approved", null), ct)).Result);
        var settingManager = await db.SystemSettings.SingleAsync(s => s.Key == "invoices.correctionManagerUserId");
        settingManager.Value = manager.ToString();
        var changed = await db.Services.FindAsync(target.Id);
        changed!.Name = "Другая услуга";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var stale = Assert.Single(ReadReview(await deputy.GetServiceReview(payment, null, ct)).History);
        Assert.True(stale.CanReview);
        Assert.True(stale.Outdated);
        Assert.IsType<ConflictObjectResult>((await deputy.DecideServiceCorrection(payment, open.Id, new("approved", null), ct)).Result);
        Assert.IsType<ForbidResult>((await deputy.DecideServiceCorrection(payment, open.Id, new("withdrawn", null), ct)).Result);
        ReadReview(await writer.DecideServiceCorrection(payment, open.Id, new("withdrawn", null), ct));
        open = ReadReview(await writer.ProposeServiceCorrection(payment, RequestService(view, changed), ct));
        var paid = await db.Payments.FindAsync(payment);
        paid!.PaymentOrderNumber = "Изменён";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await deputy.DecideServiceCorrection(payment, open.Id, new("approved", null), ct)).Result);
        ReadReview(await deputy.DecideServiceCorrection(payment, open.Id, new("rejected", "Новые реквизиты"), ct));
        var latest = ReadReview(await writer.GetServiceReview(payment, null, ct));
        open = ReadReview(await writer.ProposeServiceCorrection(payment, RequestService(latest, changed), ct));
        ReadReview(await deputy.DecideServiceCorrection(payment, open.Id, new("approved", null), ct));
        Assert.Equal(target.Id, ReadReview(await writer.GetServiceReview(payment, null, ct)).Applied!.ServiceId);
        Assert.Equal(original.Id, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == payment)).ServiceId);
    }

    [Fact]
    public async Task PaymentServiceReview_DeniesRevokedAccountsPermissionAndRefundedPayment()
    {
        await using var db = await CreateContextAsync();
        var (_, payment, author, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = ReceiptController(db, author);
        var approver = ReceiptController(db, reviewer);
        var fallback = ReceiptController(db, manager);
        var target = new ServiceDictionaryItem { Name = "Другая" };
        db.Services.Add(target);
        await db.SaveChangesAsync();
        var view = ReadReview(await writer.GetServiceReview(payment, null, ct));
        var pending = ReadReview(await writer.ProposeServiceCorrection(payment, RequestService(view, target), ct));

        var role = await db.Users.Where(u => u.Id == reviewer).Select(u => u.RoleId).SingleAsync();
        var permission = await db.RolePermissions.SingleAsync(p => p.RoleId == role && p.Section == RolePermissionCatalog.Accounts);
        permission.CanEdit = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<NotFoundResult>((await approver.GetServiceReview(payment, null, ct)).Result);
        Assert.IsType<NotFoundResult>((await approver.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct)).Result);
        Assert.True(Assert.Single(ReadReview(await fallback.GetServiceReview(payment, null, ct)).History).CanReview);
        var receipt = await db.Payments.FindAsync(payment);
        receipt!.AdvanceReviewStatus = PaymentAdvanceReviewStatus.Refunded;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var outdated = ReadReview(await fallback.GetServiceReview(payment, null, ct));
        Assert.True(Assert.Single(outdated.History).Outdated);
        Assert.Empty(outdated.Options);
        Assert.IsType<ConflictObjectResult>((await fallback.DecideServiceCorrection(payment, pending.Id, new("approved", null), ct)).Result);
        ReadReview(await writer.DecideServiceCorrection(payment, pending.Id, new("withdrawn", null), ct));
        Assert.IsType<ConflictObjectResult>((await writer.ProposeServiceCorrection(payment, RequestService(outdated, target), ct)).Result);
        Assert.Null((await db.Payments.AsNoTracking().SingleAsync(p => p.Id == payment)).ServiceId);
        Assert.Equal("withdrawn", (await db.PaymentServiceCorrections.AsNoTracking().SingleAsync()).Status);
    }

    private static RequestPaymentContractCorrection NewReview(PaymentContractReviewDto read)
    {
        var target = Assert.Single(read.Options);
        return new(Guid.NewGuid(), target.Id, read.SourceVersion, target.Version, "Correct contract");
    }

    [Fact]
    public async Task PaymentContractReview_RequiresIndependentDecisionAndNeverRepostsPayment()
    {
        await using var db = await CreateContextAsync();
        await VerifyRequiresIndependentDecisionAndNeverRepostsPaymentAsync(db);
    }

    [Fact]
    public async Task PaymentContractReview_RequiresIndependentDecisionAndNeverRepostsPayment_PostgreSql()
    {
        await using var lease = await databases.CreateDatabaseAsync();
        await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).Options);
        await VerifyRequiresIndependentDecisionAndNeverRepostsPaymentAsync(db);
    }

    private static async Task VerifyRequiresIndependentDecisionAndNeverRepostsPaymentAsync(PaymentContext db)
    {
        var (id, payment, author, reviewer, manager, target) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: author);
        var approver = CreateController(db, isAdmin: true, userId: reviewer);
        var fallback = CreateController(db, isAdmin: true, userId: manager);
        var links = ReadReview(await writer.GetDocumentLinks(id, ct));
        Assert.True(Assert.Single(links.Payments).CanRequestPaymentReview);
        var origin = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == payment);
        var read = ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct));
        Assert.Equal("FROM", read.FromNumber);
        Assert.Equal(500m, read.PaidAmount);
        Assert.Empty(ReadReview(await writer.GetPaymentContractReview(id, payment, "OTHER", ct)).Options);
        var input = NewReview(read);
        Assert.Equal(target, input.TargetContractId);
        var posted = ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        Assert.True(posted.CanWithdraw);
        Assert.False(posted.WaitingForReviewer);
        Assert.False(posted.CanReview);
        Assert.Equal("pending", posted.Status);
        Assert.Equal(posted.Id, ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct)).Id);
        Assert.IsType<ConflictObjectResult>((await writer.ProposePaymentContractCorrection(id, payment, NewReview(read), ct)).Result);
        Assert.IsType<ForbidResult>((await writer.DecidePaymentContractReview(id, payment, posted.Id, new("approved", null), ct)).Result);
        Assert.IsType<ForbidResult>((await fallback.DecidePaymentContractReview(id, payment, posted.Id, new("approved", null), ct)).Result);
        var pending = ReadReview(await approver.GetPaymentContractReview(id, payment, null, ct));
        Assert.True(pending.Latest!.CanReview);
        Assert.Empty(pending.Options);
        var accepted = ReadReview(await approver.DecidePaymentContractReview(id, payment, posted.Id, new("approved", "Checked"), ct));
        Assert.Equal("approved", accepted.Status);
        Assert.IsType<ConflictObjectResult>((await approver.DecidePaymentContractReview(id, payment, posted.Id, new("approved", null), ct)).Result);
        Assert.IsType<ConflictObjectResult>((await writer.ProposePaymentContractCorrection(id, payment, NewReview(read), ct)).Result);
        db.ChangeTracker.Clear();
        var saved = await db.PaymentContractCorrections.SingleAsync();
        Assert.Equal(reviewer, saved.DecisionByUserId);
        Assert.Equal("Checked", saved.DecisionComment);
        Assert.Equal(2, await db.ObjectAuditEvents.CountAsync(e => e.Action == "PaymentContractReview" && e.ObjectId == payment));
        var after = await db.Payments.SingleAsync(p => p.InvoiceId == origin.InvoiceId && p.DocumentKind == DocumentKind.Payment);
        Assert.Equal((origin.Id, origin.ContractId, origin.PaidAmount, origin.PaidDate, origin.Status, origin.Amount),
            (after.Id, after.ContractId, after.PaidAmount, after.PaidDate, after.Status, after.Amount));
    }

    [Fact]
    public async Task PaymentContractReview_WaitsForIndependentReviewerAndResolvesFallbackOnDecision()
    {
        await using var db = await CreateContextAsync();
        var (id, payment, author, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: author);
        var fallback = CreateController(db, isAdmin: true, userId: manager);
        var stranger = CreateController(db, isAdmin: false, userId: await CreateUserAsync(db, "Reader"));
        var input = NewReview(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)));
        Assert.IsType<NotFoundResult>((await stranger.GetPaymentContractReview(id, payment, null, ct)).Result);
        Assert.IsType<NotFoundResult>((await stranger.ProposePaymentContractCorrection(id, payment, input, ct)).Result);
        (await db.Users.SingleAsync(u => u.Id == reviewer)).IsActive = false;
        (await db.SystemSettings.SingleAsync(s => s.Key == "invoices.correctionManagerUserId")).Value = author.ToString();
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var request = ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        Assert.True(request.WaitingForReviewer);
        Assert.False(request.CanReview);
        (await db.SystemSettings.SingleAsync(s => s.Key == "invoices.correctionManagerUserId")).Value = manager.ToString();
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.True(ReadReview(await fallback.GetPaymentContractReview(id, payment, null, ct)).Latest!.CanReview);
        Assert.IsType<ForbidResult>((await fallback.DecidePaymentContractReview(id, payment, request.Id, new("withdrawn", null), ct)).Result);
        Assert.IsType<BadRequestObjectResult>((await fallback.DecidePaymentContractReview(id, payment, request.Id, new("rejected", " "), ct)).Result);
        var decision = ReadReview(await fallback.DecidePaymentContractReview(id, payment, request.Id, new("rejected", "Check"), ct));
        Assert.Equal("rejected", decision.Status);
        var retry = input with { RequestId = Guid.NewGuid() };
        Assert.Equal("pending", ReadReview(await writer.ProposePaymentContractCorrection(id, payment, retry, ct)).Status);
        Assert.Equal("withdrawn", ReadReview(await writer.DecidePaymentContractReview(id, payment, retry.RequestId, new("withdrawn", null), ct)).Status);
        Assert.Equal(2, await db.PaymentContractCorrections.CountAsync());
    }

    [Theory]
    [InlineData("payment")]
    [InlineData("target")]
    [InlineData("link")]
    public async Task PaymentContractReview_ChangedDataPreventsApprovalButAllowsWithdrawal(string change)
    {
        await using var db = await CreateContextAsync();
        var (id, payment, author, reviewer, _, target) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: author);
        var approver = CreateController(db, isAdmin: true, userId: reviewer);
        var input = NewReview(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)));
        var request = ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        if (change == "payment") (await db.Payments.SingleAsync(p => p.Id == payment)).PaidAmount = 200m;
        if (change == "link") (await db.Payments.SingleAsync(p => p.Id == payment)).ContractId = null;
        if (change == "target") (await db.Contracts.SingleAsync(c => c.Id == target)).Number = "CHANGED";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.True(ReadReview(await approver.GetPaymentContractReview(id, payment, null, ct)).Latest!.Outdated);
        Assert.IsType<ConflictObjectResult>((await approver.DecidePaymentContractReview(id, payment, request.Id, new("approved", null), ct)).Result);
        Assert.Equal("withdrawn", ReadReview(await writer.DecidePaymentContractReview(id, payment, request.Id, new("withdrawn", null), ct)).Status);
        Assert.IsType<ConflictObjectResult>((await writer.ProposePaymentContractCorrection(id, payment, input, ct)).Result);
    }

    [Fact]
    public async Task DocumentLinks_OnlyShowsPermittedDocumentsAndLeavesOriginalsUnchanged()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Admin");
        var reader = await CreateUserAsync(db, "Accounts only");
        var client = await CreateClientAsync(db, "Document client");
        var contract = await CreateContractAsync(db, client, "LINK-CTR");
        var actId = await CreateActAsync(db, client, "LINK-ACT");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("LINK-INV", client, new DateTime(2026, 4, 17), 5_000m);
        request.ContractId = contract;
        request.ActIds = [actId];
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        var created = await controller.Create(request, CancellationToken.None);
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        var paid = CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Completed, 500m);
        paid.DocumentKind = DocumentKind.Payment;
        paid.ContractId = contract;
        db.Payments.Add(paid);
        var act = await db.Acts.SingleAsync(a => a.Id == actId);
        act.Status = ActStatus.Signed;
        act.WorkflowStatus = ActWorkflowStatus.Signed;
        db.ContractActs.Add(new ContractAct { ContractId = contract, ActId = actId });
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = await db.Users.Where(u => u.Id == reader).Select(u => u.RoleId).SingleAsync(),
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.All
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var links = await controller.GetDocumentLinks(id, CancellationToken.None);
        var data = Assert.IsType<InvoiceDocumentLinksDto>(Assert.IsType<OkObjectResult>(links.Result).Value);
        Assert.Equal("LINK-INV", data.Invoice.Number);
        Assert.Equal("LINK-CTR", data.Contracts[contract]);
        Assert.Equal(new[] { contract }, data.Invoice.ContractIds);
        Assert.Equal("correction", Assert.Single(data.Acts).Handling);
        Assert.Equal(new[] { contract }, data.Acts[0].ContractIds);
        Assert.Equal("correction", Assert.Single(data.Payments, row => row.Id == paid.Id).Handling);
        Assert.False(data.Truncated);
        Assert.Empty(db.ChangeTracker.Entries());

        var limited = CreateController(db, isAdmin: false, userId: reader);
        var result = await limited.GetDocumentLinks(id, CancellationToken.None);
        var visible = Assert.IsType<InvoiceDocumentLinksDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(id, visible.Invoice.Id);
        Assert.Empty(visible.Invoice.ContractIds);
        Assert.Empty(visible.Contracts);
        Assert.Empty(visible.Acts);
        Assert.Empty(visible.Payments);
        var fromAct = ReadReview(await controller.GetDocumentLinksForAct(actId, CancellationToken.None));
        var fromPayment = ReadReview(await controller.GetDocumentLinksForPayment(paid.Id, CancellationToken.None));
        Assert.Equal(id, fromAct.Invoice.Id);
        Assert.Equal(id, fromPayment.Invoice.Id);
        Assert.Contains(fromAct.Payments, row => row.Id == paid.Id);
        Assert.Contains(fromPayment.Acts, row => row.Id == actId);
        Assert.IsType<NotFoundResult>((await limited.GetDocumentLinksForAct(actId, CancellationToken.None)).Result);
        Assert.IsType<NotFoundResult>((await limited.GetDocumentLinksForPayment(paid.Id, CancellationToken.None)).Result);
        Assert.IsType<NotFoundResult>((await limited.GetDocumentLinks(int.MaxValue, CancellationToken.None)).Result);
        Assert.Empty(db.ChangeTracker.Entries());
        Assert.Equal(500m, await db.Payments.AsNoTracking().Where(p => p.Id == paid.Id).Select(p => p.PaidAmount).SingleAsync());
    }

    [Fact]
    public async Task DocumentLinks_UsesSavedIdentifiersForEachEntryAndIncludesTheSelectedPaymentBeyondTheLimit()
    {
        await using var db = await CreateContextAsync();
        var (id, payment, actor, _, _, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var head = await db.Payments.SingleAsync(row => row.Id == id);
        var original = await db.Payments.SingleAsync(row => row.Id == payment);
        var client = head.ClientId!.Value;
        var unlinked = await CreateActAsync(db, client, "NO-LINK");
        var other = await CreateActAsync(db, await CreateClientAsync(db, "Different party"), "OTHER-ACT");
        (await db.Acts.SingleAsync(a => a.Id == unlinked)).InvoiceNumber = head.Account;
        (await db.Acts.SingleAsync(a => a.Id == other)).InvoiceId = id;
        var role = await db.Users.Where(u => u.Id == actor).Select(u => u.RoleId).SingleAsync();
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = role,
            Section = RolePermissionCatalog.Acts,
            CanView = true,
            ViewScope = DataVisibilityScope.All
        });
        var more = Enumerable.Range(0, 101).Select(_ =>
        {
            var extra = CreateMigratedInvoiceRow(head, 1m, PaymentStatus.Completed, 1m);
            extra.DocumentKind = DocumentKind.Payment;
            return extra;
        }).ToList();
        db.Payments.AddRange(more);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<NotFoundResult>((await controller.GetDocumentLinksForAct(unlinked, ct)).Result);
        Assert.IsType<NotFoundResult>((await controller.GetDocumentLinksForAct(other, ct)).Result);
        Assert.IsType<NotFoundResult>((await controller.GetDocumentLinksForPayment(id, ct)).Result);
        var fromPayment = ReadReview(await controller.GetDocumentLinksForPayment(more[^1].Id, ct));
        Assert.True(fromPayment.Truncated);
        Assert.Equal(id, fromPayment.Invoice.Id);
        Assert.Equal(100, fromPayment.Payments.Count);
        Assert.Equal(more[^1].Id, fromPayment.Payments[0].Id);
        Assert.DoesNotContain(fromPayment.Acts, row => row.Id == other);
        Assert.Empty(db.ChangeTracker.Entries());
        var row = await db.Payments.SingleAsync(p => p.Id == original.Id);
        row.InvoiceId = null;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<NotFoundResult>((await controller.GetDocumentLinksForPayment(payment, ct)).Result);
    }

    [Fact]
    public async Task DocumentLinks_JunctionOnlyPaymentCanBeReviewedButConflictingContractsCannot()
    {
        await using var db = await CreateContextAsync();
        var (id, payment, actor, _, _, target) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var row = await db.Payments.SingleAsync(p => p.Id == payment);
        var former = row.ContractId!.Value;
        row.ContractId = null;
        db.ContractPayments.Add(new ContractPayment { PaymentId = payment, ContractId = former });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var single = Assert.Single(ReadReview(await controller.GetDocumentLinksForPayment(payment, ct)).Payments);
        Assert.Equal(new[] { former }, single.ContractIds);
        Assert.True(single.CanRequestPaymentReview);
        var proposal = NewReview(ReadReview(await controller.GetPaymentContractReview(id, payment, null, ct)));
        (await db.Payments.SingleAsync(p => p.Id == payment)).ContractId = target;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var conflict = Assert.Single(ReadReview(await controller.GetDocumentLinksForPayment(payment, ct)).Payments);
        Assert.Equal("review", conflict.Handling);
        Assert.False(conflict.CanRequestPaymentReview);
        Assert.Null(conflict.ApprovedContractChange);
        Assert.Equal(new[] { target, former }, conflict.ContractIds);
        Assert.IsType<NotFoundResult>((await controller.ProposePaymentContractCorrection(id, payment, proposal, ct)).Result);
        Assert.Empty(await db.PaymentContractCorrections.ToListAsync());
    }

    [Fact]
    public async Task DocumentLinks_ApprovalShowsSeparateNumbersOnlyForAccessibleDocuments()
    {
        await using var db = await CreateContextAsync();
        var (id, payment, actor, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: actor);
        var approver = CreateController(db, isAdmin: true, userId: reviewer);
        var reader = CreateController(db, isAdmin: false, userId: manager);
        var input = NewReview(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)));
        ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        Assert.Null(Assert.Single(ReadReview(await reader.GetDocumentLinks(id, ct)).Payments).ApprovedContractChange);
        ReadReview(await approver.DecidePaymentContractReview(id, payment, input.RequestId, new("approved", "OK"), ct));
        var role = await db.Users.Where(u => u.Id == manager).Select(u => u.RoleId).SingleAsync();
        var access = await db.RolePermissions.SingleAsync(p => p.RoleId == role && p.Section == RolePermissionCatalog.Contracts);
        access.CanEdit = false;
        await db.SaveChangesAsync();
        var chain = ReadReview(await reader.GetDocumentLinksForPayment(payment, ct));
        Assert.Null(chain.Invoice.ApprovedContractChange);
        var saved = Assert.Single(chain.Payments);
        Assert.False(saved.CanRequestPaymentReview);
        Assert.Equal("FROM", chain.Contracts[Assert.Single(saved.ContractIds)]);
        Assert.Equal("FROM", saved.ApprovedContractChange!.FromNumber);
        Assert.Equal("TO", saved.ApprovedContractChange.ToNumber);
        Assert.Equal(DateTimeKind.Utc, saved.ApprovedContractChange.DecidedAt.Kind);
        Assert.DoesNotContain(input.TargetContractId, chain.Contracts.Keys);
        access.CanView = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var hidden = ReadReview(await reader.GetDocumentLinksForPayment(payment, ct));
        Assert.Null(Assert.Single(hidden.Payments).ApprovedContractChange);
        Assert.Empty(hidden.Contracts);
    }

    [Theory]
    [InlineData(RolePermissionCatalog.Accounts)]
    [InlineData(RolePermissionCatalog.Payments)]
    [InlineData(RolePermissionCatalog.Contracts)]
    public async Task PaymentCorrectionPrint_RequiresFreshExportRightsAndIndependentApproval(string section)
    {
        await using var db = await CreateContextAsync();
        var (id, payment, actor, reviewer, manager, _) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: actor);
        var approver = CreateController(db, isAdmin: true, userId: reviewer);
        var reader = CreateController(db, isAdmin: false, userId: manager);
        var role = await db.Users.Where(u => u.Id == manager).Select(u => u.RoleId).SingleAsync();
        var permissions = await db.RolePermissions.Where(r => r.RoleId == role).ToListAsync();
        foreach (var permission in permissions)
        {
            permission.CanEdit = false;
            permission.CanExport = true;
        }
        await db.SaveChangesAsync();

        var input = NewReview(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)));
        ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        Assert.IsType<NotFoundResult>((await reader.GetPaymentContractPrint(id, payment, ct)).Result);
        var decision = ReadReview(await approver.DecidePaymentContractReview(id, payment, input.RequestId,
            new("approved", "Internal note"), ct));
        var row = Assert.Single(ReadReview(await reader.GetDocumentLinksForPayment(payment, ct)).Payments);
        Assert.False(row.CanRequestPaymentReview);
        Assert.True(row.CanPrintPaymentCorrection);
        Assert.False(row.ApprovedContractChange!.Outdated);
        Assert.IsType<NotFoundResult>((await reader.GetPaymentContractReview(id, payment, null, ct)).Result);
        Assert.IsType<NotFoundResult>((await reader.GetPaymentContractPrint(payment, id, ct)).Result);
        var document = ReadReview(await reader.GetPaymentContractPrint(id, payment, ct));
        Assert.Equal(id, document.InvoicePaymentId);
        Assert.Equal(payment, document.PaymentId);
        Assert.Equal("REVIEW", document.InvoiceNumber);
        Assert.Equal("FROM", document.FromNumber);
        Assert.Equal("TO", document.ToNumber);
        Assert.Equal(500m, document.PaidAmount);
        Assert.Equal(decision.DecidedAt!.Value.Ticks / 10, document.DecidedAt.Ticks / 10);
        Assert.Equal(DateTimeKind.Utc, document.DecidedAt.Kind);
        Assert.DoesNotContain("Internal note", System.Text.Json.JsonSerializer.Serialize(document));
        Assert.DoesNotContain(input.Reason, System.Text.Json.JsonSerializer.Serialize(document));

        var denied = await db.RolePermissions.SingleAsync(r => r.RoleId == role && r.Section == section);
        denied.CanExport = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<NotFoundResult>((await reader.GetPaymentContractPrint(id, payment, ct)).Result);
        var restricted = Assert.Single(ReadReview(await reader.GetDocumentLinksForPayment(payment, ct)).Payments);
        Assert.NotNull(restricted.ApprovedContractChange);
        Assert.False(restricted.CanPrintPaymentCorrection);
    }

    [Theory]
    [InlineData("payment")]
    [InlineData("invoice")]
    [InlineData("original")]
    [InlineData("target")]
    public async Task PaymentCorrectionPrint_RejectsDriftSinceTheDecision(string change)
    {
        await using var db = await CreateContextAsync();
        var (id, payment, actor, reviewer, _, target) = await SeedPaymentReviewAsync(db);
        var ct = CancellationToken.None;
        var writer = CreateController(db, isAdmin: true, userId: actor);
        var approver = CreateController(db, isAdmin: true, userId: reviewer);
        var role = await db.Users.Where(u => u.Id == actor).Select(u => u.RoleId).SingleAsync();
        foreach (var permission in await db.RolePermissions.Where(r => r.RoleId == role).ToListAsync())
            permission.CanExport = true;
        await db.SaveChangesAsync();
        var input = NewReview(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)));
        ReadReview(await writer.ProposePaymentContractCorrection(id, payment, input, ct));
        ReadReview(await approver.DecidePaymentContractReview(id, payment, input.RequestId, new("approved", null), ct));
        Assert.Equal("TO", ReadReview(await writer.GetPaymentContractPrint(id, payment, ct)).ToNumber);
        var paid = await db.Payments.SingleAsync(p => p.Id == payment);
        if (change == "payment") paid.PaidAmount += 1;
        if (change == "invoice") (await db.Payments.SingleAsync(p => p.Id == id)).Account = "NEW";
        if (change == "original") (await db.Contracts.SingleAsync(c => c.Id == paid.ContractId)).Number = "NEW";
        if (change == "target") (await db.Contracts.SingleAsync(c => c.Id == target)).Number = "NEW";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await writer.GetPaymentContractPrint(id, payment, ct)).Result);
        var stale = Assert.Single(ReadReview(await writer.GetDocumentLinksForPayment(payment, ct)).Payments);
        Assert.False(stale.CanPrintPaymentCorrection);
        Assert.NotNull(stale.ApprovedContractChange);
        Assert.True(stale.ApprovedContractChange.Outdated);
        Assert.True(ReadReview(await writer.GetPaymentContractReview(id, payment, null, ct)).Latest!.Outdated);
        Assert.Equal(PaymentContractCorrection.Approved, (await db.PaymentContractCorrections.SingleAsync()).Status);
        Assert.NotEqual(target, (await db.Payments.SingleAsync(p => p.Id == payment)).ContractId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DocumentLinks_RechecksOnlyTheChangedApprovalForEqualReceipts(bool postgres)
    {
        await using var lease = postgres ? await databases.CreateDatabaseAsync() : null;
        await using var db = lease == null ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(lease.ConnectionString).Options);
        var (id, first, actor, reviewer, _, _) = await SeedPaymentReviewAsync(db);
        var original = await db.Payments.SingleAsync(p => p.Id == first);
        var second = CreateMigratedInvoiceRow(original, original.Amount, PaymentStatus.Completed, original.PaidAmount);
        second.DocumentKind = DocumentKind.Payment;
        second.ContractId = original.ContractId;
        db.Payments.Add(second);
        var role = await db.Users.Where(u => u.Id == actor).Select(u => u.RoleId).SingleAsync();
        foreach (var access in await db.RolePermissions.Where(p => p.RoleId == role).ToListAsync())
            access.CanExport = true;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var writer = CreateController(db, false, actor);
        var approver = CreateController(db, false, reviewer);
        var ct = CancellationToken.None;
        foreach (var key in new[] { first, second.Id })
        {
            var request = NewReview(ReadReview(await writer.GetPaymentContractReview(id, key, null, ct)));
            ReadReview(await writer.ProposePaymentContractCorrection(id, key, request, ct));
            ReadReview(await approver.DecidePaymentContractReview(id, key, request.RequestId, new("approved", null), ct));
        }

        (await db.Payments.SingleAsync(p => p.Id == first)).PaymentOrderNumber = "changed";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var page = ReadReview(await writer.GetDocumentLinks(id, ct));
        Assert.Equal(2, page.Payments.Count);
        var stale = Assert.Single(page.Payments, row => row.Id == first);
        var current = Assert.Single(page.Payments, row => row.Id == second.Id);
        Assert.True(stale.ApprovedContractChange!.Outdated);
        Assert.False(stale.CanPrintPaymentCorrection);
        Assert.False(current.ApprovedContractChange!.Outdated);
        Assert.True(current.CanPrintPaymentCorrection);
        Assert.IsType<ConflictObjectResult>((await writer.GetPaymentContractPrint(id, first, ct)).Result);
        Assert.Equal(second.Id, ReadReview(await writer.GetPaymentContractPrint(id, second.Id, ct)).PaymentId);
        Assert.Empty(db.ChangeTracker.Entries());
    }

    [Fact]
    public async Task DocumentLinks_RequiresAnActiveApprovedAccountEvenForAnAdminClaim()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Inactive admin");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        (await db.Users.SingleAsync(u => u.Id == actor)).IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await controller.GetDocumentLinks(1, CancellationToken.None)).Result);
        var anonymous = CreateController(db, isAdmin: false, userId: null);
        Assert.IsType<UnauthorizedResult>((await anonymous.GetDocumentLinks(1, CancellationToken.None)).Result);
    }

    [Fact]
    public async Task CorrectionReviewerSettings_OmittedFieldsPreserveTheRouteAndUnknownPeopleDoNotReplaceIt()
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var first = await CreateUserAsync(db, "Reviewer", roleName: "admin");
        var second = await CreateUserAsync(db, "Deputy", roleName: "admin");
        var controller = CreateController(db, isAdmin: true, userId: first);
        var set = new InvoiceRulesSettingsRequest { CorrectionReviewerUserId = first, CorrectionManagerUserId = second };
        Assert.IsType<OkObjectResult>((await controller.UpsertRulesSettings(set, ct)).Result);
        set.CorrectionManagerUserId = int.MaxValue;
        set.CorrectionReviewerUserId = 0;
        Assert.IsType<BadRequestObjectResult>((await controller.UpsertRulesSettings(set, ct)).Result);
        var legacy = await controller.UpsertRulesSettings(new InvoiceRulesSettingsRequest { MaxActsPerInvoice = 2 }, ct);
        var rules = Assert.IsType<InvoiceRulesSettingsDto>(Assert.IsType<OkObjectResult>(legacy.Result).Value);
        Assert.Equal(first, rules.CorrectionReviewerUserId);
        Assert.Equal(second, rules.CorrectionManagerUserId);
        var clear = await controller.UpsertRulesSettings(new InvoiceRulesSettingsRequest { CorrectionReviewerUserId = 0 }, ct);
        var cleared = Assert.IsType<InvoiceRulesSettingsDto>(Assert.IsType<OkObjectResult>(clear.Result).Value);
        Assert.Equal(0, cleared.CorrectionReviewerUserId);
        Assert.Equal(second, cleared.CorrectionManagerUserId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Update_ProtectsCorrectionFamilyWithinOneActLimit(bool sendBoth)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        await ConfigureInvoiceRulesAsync(db, 1, 1);
        var actor = await CreateUserAsync(db, "Invoice owner");
        var client = await CreateClientAsync(db, "Client with corrected act");
        var first = await CreateActAsync(db, client, "FIRST");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("KEEP-FAMILY", client, new DateTime(2026, 4, 18), 1_400m);
        request.ActIds = [first];
        var created = await controller.Create(request, ct);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var draft = await CreateActAsync(db, client, "FIRST-1");
        var correction = await db.Acts.SingleAsync(a => a.Id == draft);
        correction.OriginalActId = first;
        correction.InvoiceId = invoice.Id;
        correction.InvoiceNumber = invoice.Number;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.ActIds = sendBoth ? [first, draft] : [];
        request.Description = "Примечание";
        var saved = await controller.Update(invoice.Id, request, ct);
        Assert.IsType<OkObjectResult>(saved.Result);
        db.ChangeTracker.Clear();
        var response = await controller.GetById(invoice.Id, ct);
        var result = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(2, result.Acts.Count);
        Assert.All(result.Acts, act => Assert.True(act.InvoiceLinkReadOnly));
        Assert.Equal(first, Assert.Single(result.Acts, x => x.CountsTowardInvoice).Id);
        Assert.IsType<ConflictObjectResult>(await controller.Delete(invoice.Id, ct));
        Assert.Equal(2, await db.Acts.CountAsync(a => a.InvoiceId == invoice.Id));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task Update_PreservesUsedLineKeysWhenServicesStayTheSame(bool legacy, bool omitItems)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, 1, 2);
        var actor = await CreateUserAsync(db, "Invoice owner");
        var client = await CreateClientAsync(db, "Client with two acts");
        var first = await CreateActAsync(db, client, "FIRST");
        var second = await CreateActAsync(db, client, "SECOND");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("KEEP-KEYS", client, new DateTime(2026, 4, 18), 1_400m);
        request.ActIds = [first, second];
        request.LineItems =
        [
            new() { Name = "Услуга", Quantity = 10, Price = 100, Unit = "шт" },
            new() { Name = "Услуга", Quantity = 4, Price = 100, Unit = "шт" }
        ];
        var created = await controller.Create(request, CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var original = invoice.LineItems;
        if (legacy)
        {
            var payment = await db.Payments.Include(p => p.InvoiceLineItems).SingleAsync(p => p.Id == invoice.Id);
            db.InvoiceLineItems.RemoveRange(payment.InvoiceLineItems);
            payment.SystemNotes = PayPlanner.Api.Services.Invoices.InvoiceLineItemStorage.MergeIntoSystemNotes("note", request.LineItems);
            original = PayPlanner.Api.Services.Invoices.InvoiceLineItemStorage.ExtractFromSystemNotes(payment.SystemNotes);
        }
        Assert.Equal(2, original.Count);
        foreach (var (act, index, quantity) in new[] { (first, 0, 3), (second, 0, 2), (second, 1, 1) })
        {
            var line = original[index];
            db.Set<ActLineItem>().Add(new ActLineItem
            {
                ActId = act,
                InvoiceLineItemId = line.Id,
                SourceKey = line.SourceKey,
                SortOrder = index,
                SourceSortOrder = index,
                Name = line.Name,
                Price = line.Price,
                Unit = line.Unit,
                Quantity = quantity
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.Description = "Только комментарий";
        if (omitItems) request.LineItems = null;
        var updated = await controller.Update(invoice.Id, request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(updated.Result);
        db.ChangeTracker.Clear();

        var reloaded = await controller.GetById(invoice.Id, CancellationToken.None);
        var current = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(reloaded.Result).Value);
        Assert.Equal(original.Select(item => item.SourceKey), current.LineItems.Select(item => item.SourceKey));
        var allocations = await db.Set<ActLineItem>().AsNoTracking().Where(item => item.Act.InvoiceId == invoice.Id)
            .GroupBy(item => item.SourceKey).Select(group => new { Key = group.Key, Used = group.Sum(row => row.Quantity) })
            .ToDictionaryAsync(row => row.Key, row => row.Used);
        Assert.Equal(new[] { 5m, 3m }, current.LineItems.Select(line => line.Quantity - allocations.GetValueOrDefault(line.SourceKey)));

        if (omitItems) return;
        // Same aggregate amount, but the first line would have fewer than its five allocated units.
        request.LineItems![0].Quantity = 4;
        request.LineItems[1].Quantity = 10;
        var refused = await controller.Update(invoice.Id, request, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(refused.Result);
        db.ChangeTracker.Clear();
        var after = await controller.GetById(invoice.Id, CancellationToken.None);
        var saved = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(after.Result).Value);
        Assert.Equal(original.Select(item => item.SourceKey), saved.LineItems.Select(item => item.SourceKey));
        Assert.Equal(new[] { 10m, 4m }, saved.LineItems.Select(line => line.Quantity));
    }

    [Theory]
    [InlineData("paid")]
    [InlineData("partial")]
    [InlineData("contract-removal")]
    [InlineData("advance-task")]
    [InlineData("legacy-row")]
    [InlineData("contract-link")]
    [InlineData("task")]
    [InlineData("draft")]
    [InlineData("matching-links")]
    public async Task Update_ChangesContractOnlyForUnpaidDraftWithoutConflictingLinks(string state)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var author = await CreateUserAsync(db, "Document admin");
        var client = await CreateClientAsync(db, "Invoice owner");
        var from = await CreateContractAsync(db, client, "ORIGINAL");
        var to = await CreateContractAsync(db, client, "REPLACEMENT");
        var controller = CreateController(db, isAdmin: true, userId: author);
        var request = CreateRequest("PROTECTED", client, new DateTime(2026, 4, 18), 2_000m);
        request.ContractId = from;
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(request, ct)).Result).Value).Id;
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        if (state is "paid" or "advance-task")
        {
            head.Status = request.Status = PaymentStatus.Completed;
            head.PaidAmount = head.Amount;
            head.IsPaid = true;
            head.PaidDate = request.PaidDate = head.Date;
        }
        if (state == "advance-task")
        {
            var planned = CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Pending);
            planned.DocumentKind = DocumentKind.Payment;
            db.Payments.Add(planned);
            request.Status = PaymentStatus.Pending;
            request.PaidDate = null;
        }
        if (state == "partial") head.PaidAmount = 200m;
        if (state == "legacy-row")
            db.Payments.Add(CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Completed, 500m));
        if (state is "contract-link" or "matching-links" or "contract-removal")
            db.ContractInvoices.Add(new ContractInvoice { InvoiceId = id, ContractId = state == "matching-links" ? to : from });
        if (state is "task" or "matching-links" or "advance-task")
            db.TaskJournalItems.Add(new TaskJournalItem
            {
                Title = "Billed task",
                ClientId = client,
                DueAt = head.Date,
                BillingInvoiceId = id,
                ClientBillingClassification = TaskClientBillingClassification.Billable,
                BillingContractId = state == "matching-links" ? to : from,
                BillingDecisionAt = head.Date
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.ContractId = state == "contract-removal" ? null : to;
        request.Description = "Changed draft";
        var result = await controller.Update(id, request, ct);
        var allowed = state is "draft" or "matching-links";
        if (allowed) Assert.IsType<OkObjectResult>(result.Result);
        else Assert.IsType<ConflictObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var saved = await db.Payments.SingleAsync(p => p.Id == id);
        Assert.Equal(allowed ? to : from, saved.ContractId);
        Assert.Equal(head.PaidAmount, saved.PaidAmount);
        if (!allowed) Assert.NotEqual(request.Description, saved.Description);
        if (state is "task" or "matching-links" or "advance-task")
        {
            var task = await db.TaskJournalItems.SingleAsync();
            Assert.Equal(saved.ContractId, task.BillingContractId);
            Assert.Equal(id, task.BillingInvoiceId);
            Assert.Equal(DocumentKind.Invoice, saved.DocumentKind);
        }
        if (state is "contract-link" or "matching-links" or "contract-removal")
            Assert.Equal(saved.ContractId, (await db.ContractInvoices.SingleAsync()).ContractId);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    [InlineData(false, true, true)]
    [InlineData(false, false, true)]
    public async Task Update_OnlyDraftPaymentFollowsInvoiceServiceWhenExistingServiceDiffers(bool paid, bool hadService, bool reversed = false)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var (id, paymentId, author, _, _, _) = await SeedPaymentReviewAsync(db, draftPayment: !paid && !reversed);
        var invoice = await db.Payments.SingleAsync(p => p.Id == id);
        var receipt = await db.Payments.SingleAsync(p => p.Id == paymentId);
        var original = await CreateServiceAsync(db, "Original service");
        var target = await CreateServiceAsync(db, "Invoice service");
        receipt.ServiceId = hadService ? original : null;
        invoice.ServiceId = target;
        if (reversed)
        {
            receipt.Status = PaymentStatus.Pending;
            receipt.IsPaid = false;
            receipt.PaidAmount = 0;
            receipt.PaidDate = null;
            receipt.LastPaymentDate = null;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(paid, InvoiceManagedPaymentRules.HasSettlementEvidence(receipt));
        if (!paid)
            Assert.Equal(reversed, (await db.PreviouslyPaidIdsAsync([paymentId], ct)).Contains(paymentId));
        var request = CreateRequest("REVIEW", invoice.ClientId!.Value, invoice.AccountDate!.Value, invoice.Amount);
        request.ContractId = invoice.ContractId;
        request.ServiceId = target;
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        request.Description = "Invoice note";
        var result = await CreateController(db, isAdmin: true, userId: author).Update(id, request, ct);
        Assert.IsType<OkObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var stored = await db.Payments.SingleAsync(p => p.Id == paymentId);
        Assert.Equal(paid || reversed ? receipt.ServiceId : target, stored.ServiceId);
        Assert.Equal(receipt.PaidAmount, stored.PaidAmount);
        Assert.Equal(receipt.ContractId, stored.ContractId);
        Assert.Equal(request.Description, (await db.Payments.SingleAsync(p => p.Id == id)).Description);
    }

    [Theory]
    [InlineData("paid-installment")]
    [InlineData("partial-summary")]
    [InlineData("missing-row")]
    [InlineData("bad-metadata")]
    [InlineData("cash-installment")]
    [InlineData("cash-order")]
    [InlineData("no-replacement")]
    public async Task Update_RejectsChangingContractWhenAnUnpaidScheduleCannotBeConfirmed(string risk)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var user = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Schedule owner");
        var first = await CreateContractAsync(db, client, "SCHEDULE-A");
        var second = await CreateContractAsync(db, client, "SCHEDULE-B");
        var controller = CreateController(db, isAdmin: true, userId: user);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("SUMMARY", client, date, 12_000m);
        request.ContractId = first;
        request.Status = PaymentStatus.Completed;
        request.PaidDate = date;
        request.InstallmentPlan = CreateInstallmentPlanRequest(request.Amount, date, date.AddMonths(1), date.AddMonths(2));
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(request, ct)).Result).Value).Id;
        var head = await db.Payments.SingleAsync(p => p.Id == id);
        var schedule = await db.Payments.Where(p => p.InvoiceId == head.InvoiceId && p.Id != id).OrderBy(p => p.Id).ToListAsync();
        Assert.Equal(2, schedule.Count);
        switch (risk)
        {
            case "paid-installment":
                schedule[0].Status = PaymentStatus.Completed;
                schedule[0].IsPaid = true;
                schedule[0].PaidAmount = schedule[0].Amount;
                schedule[0].PaidDate = date;
                break;
            case "partial-summary":
                head.PaidAmount = 100m;
                break;
            case "missing-row":
                db.Payments.Remove(schedule[1]);
                break;
            case "bad-metadata":
                schedule[1].SystemNotes = "Нет сведений о графике";
                break;
            case "cash-installment":
                db.CashOrders.Add(new CashOrder { Number = "P-2", Date = date, ClientId = client, Amount = 100m, PaymentId = schedule[0].Id });
                break;
            case "cash-order":
                db.CashOrders.Add(new CashOrder { Number = "P-1", Date = date, ClientId = client, Amount = 100m, PaymentId = id });
                break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await db.Payments.AsNoTracking().OrderBy(p => p.Id)
            .Select(p => new { p.Id, p.ContractId, p.Amount, p.PaidAmount, p.Status, p.PaidDate }).ToListAsync();
        var edit = CreateRequest("SUMMARY", client, date, request.Amount);
        edit.ContractId = second;
        if (risk != "no-replacement") edit.InstallmentPlan = request.InstallmentPlan;
        Assert.IsType<ConflictObjectResult>((await controller.Update(id, edit, ct)).Result);
        db.ChangeTracker.Clear();
        Assert.Equal(before, await db.Payments.AsNoTracking().OrderBy(p => p.Id)
            .Select(p => new { p.Id, p.ContractId, p.Amount, p.PaidAmount, p.Status, p.PaidDate }).ToListAsync());
    }

    [Fact]
    public async Task Update_PreservesPaidInstallmentServiceWhenSavingInvoiceWithoutPlan()
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var user = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Installments");
        var controller = CreateController(db, isAdmin: true, userId: user);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("PAID-SERVICE", client, date, 12_000m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(request.Amount, date, date.AddMonths(1), date.AddMonths(2));
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>((await controller.Create(request, ct)).Result).Value);
        var service = await CreateServiceAsync(db, "Original service");
        var invoice = await db.Payments.SingleAsync(p => p.Id == dto.Id);
        var installments = await db.Payments.Where(p => p.InvoiceId == invoice.InvoiceId && p.Id != dto.Id)
            .OrderBy(p => p.Date).ToArrayAsync();
        Assert.Equal(2, installments.Length);
        var paid = installments[0];
        paid.ServiceId = installments[1].ServiceId = service;
        paid.Status = PaymentStatus.Completed;
        paid.PaidDate = date;
        paid.IsPaid = true;
        paid.PaidAmount = paid.Amount;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var edit = CreateRequest(request.Number, client, date, request.Amount);
        edit.Description = "Invoice note";
        Assert.IsType<OkObjectResult>((await controller.Update(dto.Id, edit, ct)).Result);
        db.ChangeTracker.Clear();
        var saved = await db.Payments.Where(p => p.InvoiceId == invoice.InvoiceId && p.Id != dto.Id)
            .OrderBy(p => p.Date).ToArrayAsync();
        Assert.Equal(2, saved.Length);
        Assert.Equal(paid.Id, saved[0].Id);
        Assert.Equal(service, saved[0].ServiceId);
        Assert.Equal(paid.PaidAmount, saved[0].PaidAmount);
        Assert.Null(saved[1].ServiceId);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public async Task Update_DoesNotRebindProtectedDocumentsThroughTheInvoice(bool signedAct, bool unchangedContract)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Document admin");
        var client = await CreateClientAsync(db, "Protected documents");
        var prior = await CreateContractAsync(db, client, "FORMER");
        var next = await CreateContractAsync(db, client, "NEXT");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var request = CreateRequest("ORIGINAL", client, new DateTime(2026, 4, 18), 2_000m);
        request.ContractId = unchangedContract ? next : prior;
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        var created = await controller.Create(request, CancellationToken.None);
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        var head = await db.Payments.SingleAsync(item => item.Id == id);
        var payment = CreateMigratedInvoiceRow(head, 500m, PaymentStatus.Completed, 500m);
        payment.DocumentKind = DocumentKind.Payment;
        payment.ContractId = prior;
        if (signedAct)
        {
            var actId = await CreateActAsync(db, client, "SIGNED");
            var act = await db.Acts.SingleAsync(item => item.Id == actId);
            act.InvoiceId = head.Id;
            act.InvoiceNumber = head.Account;
            act.Status = ActStatus.Signed;
            act.WorkflowStatus = ActWorkflowStatus.Signed;
            request.ActIds = [actId];
        }
        else
        {
            db.Payments.Add(payment);
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.ContractId = next;
        request.Description = "New comment";
        var result = await controller.Update(id, request, CancellationToken.None);
        if (unchangedContract) Assert.IsType<OkObjectResult>(result.Result);
        else Assert.IsType<ConflictObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == id);
        Assert.Equal(unchangedContract ? next : prior, stored.ContractId);
        if (!unchangedContract) Assert.NotEqual(request.Description, stored.Description);
        if (!signedAct)
        {
            var original = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == payment.Id);
            Assert.Equal(prior, original.ContractId);
            Assert.Equal(500m, original.PaidAmount);
        }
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
    public async Task Create_WithManualInstallments_PreservesExactAmountsDatesAndInvoiceTotal()
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Manual Plan Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Manual Plan Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-MANUAL-1", clientId, new DateTime(2026, 11, 18), 50_000m);
        request.InstallmentPlan = CreateManualInstallmentPlanRequest();

        var action = await controller.Create(request, CancellationToken.None);

        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(action.Result).Value);
        db.ChangeTracker.Clear();
        var parent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == dto.Id);
        Assert.Equal(50_000m, parent.Amount);
        Assert.Equal(new DateTime(2026, 12, 3), parent.PlannedDate);
        var installments = await LoadInstallmentPaymentsAsync(db, parent.InvoiceId!.Value, parent.Id);
        Assert.Equal(new[] { 40_000m, 10_000m }, installments.Select(payment => payment.Amount));
        Assert.Equal(new[] { new DateTime(2026, 11, 20), new DateTime(2026, 12, 3) },
            installments.Select(payment => payment.PlannedDate));
        foreach (var installment in installments)
        {
            Assert.Equal(0m, installment.PaidAmount);
            Assert.Contains("\"IsManual\":true", installment.SystemNotes);
        }
    }

    [Theory]
    [InlineData(-2, false, "sibling")]
    [InlineData(2, false, "sibling")]
    [InlineData(-1, true, "sibling")]
    [InlineData(1, true, "automatic")]
    [InlineData(-2, false, "date")]
    [InlineData(2, false, "date")]
    [InlineData(1, true, "date")]
    [InlineData(1, false, "cent")]
    [InlineData(-1, true, "principal")]
    [InlineData(1, true, "interest")]
    [InlineData(2, false, "split")]
    public async Task Update_InstallmentsKeepOriginalReceiptAndValidateScheduledDateAndAmounts(
        int paymentOffset, bool partial, string change)
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Schedule Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Schedule Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var date = new DateTime(2026, 11, 18);
        var create = CreateRequest("INV-RECEIPT", clientId, date, 50_000m);
        var previousResponsible = await CreateUserAsync(db, "Former Manager");
        var newResponsible = await CreateUserAsync(db, "Current Manager");
        create.ResponsibleIds = [previousResponsible];
        var plan = CreateManualInstallmentPlanRequest();
        if (change is not ("sibling" or "date"))
        {
            plan.IsManual = false;
            plan.Items[0].Interest = plan.Overpay = 100m;
            plan.Items[0].Principal = 39_900m;
            plan.Items[0].Balance = plan.Items[1].Payment = plan.Items[1].Principal = 10_100m;
            plan.ToPay = 50_100m;
        }
        create.InstallmentPlan = plan;
        var created = await controller.Create(create, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();
        var paid = await db.Payments.SingleAsync(row => row.Amount == 40_000m);
        var unpaid = await db.Payments.SingleAsync(row => row.InvoiceId == paid.InvoiceId && row.Id != paid.Id && row.Id != dto.Id);
        var scheduled = paid.PlannedDate;
        var received = scheduled.AddDays(paymentOffset);
        paid.PaidAmount = partial ? 12_000.37m : paid.Amount;
        paid.LastPaymentDate = received;
        paid.PaidDate = partial ? null : received;
        paid.Date = partial ? scheduled : received;
        paid.Status = partial ? PaymentStatus.Processing : PaymentStatus.Completed;
        paid.IsPaid = !partial;
        paid.Description = "Сохранённое описание взноса";
        paid.Notes = "Сохранённые примечания";
        paid.SystemNotes += "\n  Данные поступления  ";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var update = CreateRequest(create.Number, clientId, date, 50_000m);
        update.ResponsibleIds = [newResponsible];
        var newDueDate = unpaid.PlannedDate.AddDays(5);
        plan.Items[1].Date = newDueDate;
        switch (change)
        {
            case "date":
                plan.StartDate = plan.Items[0].Date = received;
                break;
            case "cent":
                plan.Items[0].Payment -= 0.01m;
                plan.Items[0].Principal -= 0.01m;
                break;
            case "principal":
                plan.Items[0].Principal -= 0.01m;
                break;
            case "interest":
                plan.Items[0].Interest += 0.01m;
                break;
            case "split":
                plan.Items[0].Principal -= 1m;
                plan.Items[0].Interest += 1m;
                break;
        }
        update.InstallmentPlan = plan;
        var result = await controller.Update(dto.Id, update, CancellationToken.None);

        var allowed = change is "sibling" or "automatic";
        if (allowed) Assert.IsType<OkObjectResult>(result.Result);
        else Assert.Contains("Нельзя изменить платеж рассрочки", Assert.IsType<string>(Assert.IsType<BadRequestObjectResult>(result.Result).Value));
        db.ChangeTracker.Clear();
        var rows = await LoadInstallmentPaymentsAsync(db, paid.InvoiceId!.Value, dto.Id);
        Assert.Equal(2, rows.Count);
        var preserved = Assert.Single(rows, row => row.Id == paid.Id);
        var responsible = await db.Set<PaymentResponsible>().AsNoTracking()
            .SingleAsync(link => link.PaymentId == paid.Id);
        Assert.Equal(allowed ? newResponsible : previousResponsible, responsible.UserId);
        Assert.Equal(scheduled, preserved.PlannedDate);
        Assert.Equal(paid.Date, preserved.Date);
        Assert.Equal(paid.PaidDate, preserved.PaidDate);
        Assert.Equal(received, preserved.LastPaymentDate);
        Assert.Equal(paid.PaidAmount, preserved.PaidAmount);
        Assert.Equal(paid.Amount, preserved.Amount);
        Assert.Equal(paid.Status, preserved.Status);
        Assert.Equal(paid.IsPaid, preserved.IsPaid);
        Assert.Equal(paid.Description, preserved.Description);
        Assert.Equal(paid.Notes, preserved.Notes);
        Assert.Equal(paid.SystemNotes, preserved.SystemNotes);
        var other = Assert.Single(rows, row => row.Id == unpaid.Id);
        Assert.Equal(allowed ? newDueDate : unpaid.PlannedDate, other.PlannedDate);
        Assert.Equal(other.PlannedDate, other.Date);
        Assert.Equal(unpaid.Amount, other.Amount);
        Assert.Equal(0m, other.PaidAmount);
    }

    [Theory]
    [InlineData("match")]
    [InlineData("planned-date")]
    [InlineData("amount")]
    [InlineData("paid")]
    [InlineData("missing")]
    [InlineData("identity")]
    [InlineData("clear")]
    public async Task Update_ReplacingInstallmentsChecksTheOriginalPaymentsBeforeWriting(string scenario)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Schedule Snapshot", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Snapshot Client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 11, 18);
        var create = CreateRequest("INV-SNAPSHOT", clientId, date, 50_000m);
        create.InstallmentPlan = CreateManualInstallmentPlanRequest();
        var created = await controller.Create(create, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();

        var rows = await db.Payments.Where(row => row.InvoiceId == dto.InvoiceEntityId && row.Id != dto.Id)
            .OrderByDescending(row => row.Id).ToListAsync();
        Assert.Equal(2, rows.Count);
        var snapshot = rows.Select(row => new InvoiceInstallmentPaymentSnapshot(
            row.Id, DateOnly.FromDateTime(row.Date), DateOnly.FromDateTime(row.PlannedDate),
            row.Amount, row.PaidAmount, row.IsPaid, row.Status, null, null)).ToList();
        var changed = rows.Single(row => row.Amount == 40_000m);
        switch (scenario)
        {
            case "planned-date":
            case "clear":
                changed.PlannedDate = changed.PlannedDate.AddDays(1);
                break;
            case "amount":
                changed.Amount += 0.01m;
                break;
            case "paid":
                changed.PaidAmount = 100m;
                break;
            case "missing":
                snapshot.Clear();
                break;
            case "identity":
                snapshot[0] = snapshot[0] with { Id = snapshot[1].Id };
                break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var update = CreateRequest(create.Number, clientId, date, 50_000m);
        update.ExpectedInstallmentPayments = snapshot;
        update.ReplaceInstallmentPlan = true;
        var plan = CreateManualInstallmentPlanRequest();
        plan.Items[1].Date = plan.Items[1].Date.AddDays(5);
        update.InstallmentPlan = scenario == "clear" ? null : plan;

        var result = await controller.Update(dto.Id, update, CancellationToken.None);

        if (scenario == "match") Assert.IsType<OkObjectResult>(result.Result);
        else Assert.IsType<ConflictObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var stored = await LoadInstallmentPaymentsAsync(db, dto.InvoiceEntityId!.Value, dto.Id);
        Assert.Equal(2, stored.Count);
        var first = Assert.Single(stored, row => row.Id == changed.Id);
        Assert.Equal(changed.PlannedDate, first.PlannedDate);
        Assert.Equal(changed.Amount, first.Amount);
        Assert.Equal(changed.PaidAmount, first.PaidAmount);
        var second = Assert.Single(stored, row => row.Id != changed.Id);
        Assert.Equal(scenario == "match" ? plan.Items[1].Date : create.InstallmentPlan.Items[1].Date, second.PlannedDate);
    }

    [Theory]
    [InlineData("paid")]
    [InlineData("legacy")]
    [InlineData("duplicate")]
    [InlineData("malformed")]
    public async Task Update_ManualPlanNeverGuessesOrChangesAnAlreadyPaidAmount(string scenario)
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Manual Plan Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Manual Plan Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var date = new DateTime(2026, 11, 18);
        var create = CreateRequest("INV-MANUAL-EDIT", clientId, date, 50_000m);
        create.InstallmentPlan = CreateManualInstallmentPlanRequest();
        var created = await controller.Create(create, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();
        var first = await db.Payments.SingleAsync(row => row.Amount == 40_000m);
        var second = await db.Payments.SingleAsync(row => row.Amount == 10_000m);
        switch (scenario)
        {
            case "paid":
                first.Status = PaymentStatus.Completed;
                first.IsPaid = true;
                first.PaidAmount = first.Amount;
                first.PaidDate = first.LastPaymentDate = first.Date;
                break;
            case "legacy":
                first.DocumentKind = DocumentKind.Invoice;
                first.SystemNotes = string.Empty;
                break;
            case "duplicate":
                first.SystemNotes = second.SystemNotes;
                break;
            case "malformed":
                first.SystemNotes = $"{InstallmentPaymentMarker} broken";
                break;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var update = CreateRequest(create.Number, clientId, date, 50_000m);
        var plan = CreateManualInstallmentPlanRequest();
        plan.Items[0].Payment = plan.Items[0].Principal = 39_999.99m;
        plan.Items[0].Balance = plan.Items[1].Payment = plan.Items[1].Principal = 10_000.01m;
        update.InstallmentPlan = plan;

        var result = await controller.Update(dto.Id, update, CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(result.Result);
        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().Where(row => row.InvoiceId == first.InvoiceId).ToListAsync();
        Assert.Equal(3, stored.Count);
        var preserved = Assert.Single(stored, row => row.Id == first.Id);
        Assert.Equal(40_000m, preserved.Amount);
        Assert.Equal(first.PaidAmount, preserved.PaidAmount);
        Assert.Equal(first.SystemNotes, preserved.SystemNotes);
        Assert.Equal(10_000m, Assert.Single(stored, row => row.Id == second.Id).Amount);
    }

    [Theory]
    [InlineData("amount")]
    [InlineData("date")]
    [InlineData("precision")]
    public async Task Create_RejectsInvalidManualPlanWithoutSavingPayments(string invalidField)
    {
        await using var db = await CreateContextAsync();
        var actorUserId = await CreateUserAsync(db, "Invalid Plan Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invalid Plan Client");
        var controller = CreateController(db, isAdmin: true, userId: actorUserId);
        var request = CreateRequest("INV-MANUAL-INVALID", clientId, new DateTime(2026, 11, 18), 50_000m);
        var plan = CreateManualInstallmentPlanRequest();
        request.InstallmentPlan = plan;
        switch (invalidField)
        {
            case "amount":
                plan.Items[1].Payment = plan.Items[1].Principal = 9_999.99m;
                plan.Items[1].Balance = 0.01m;
                break;
            case "date":
                plan.Items[1].Date = default;
                break;
            case "precision":
                plan.Items[0].Payment = plan.Items[0].Principal = 40_000.001m;
                plan.Items[0].Balance = 9_999.999m;
                plan.Items[1].Payment = plan.Items[1].Principal = 9_999.999m;
                break;
        }

        var action = await controller.Create(request, CancellationToken.None);

        var error = Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Contains("ручного графика", Assert.IsType<string>(error.Value));
        db.ChangeTracker.Clear();
        Assert.False(await db.Payments.AsNoTracking().AnyAsync(payment => payment.Account == request.Number));
    }

    [Fact]
    public async Task Restore_ReturnsTheSameUnpaidInvoiceToDraftAfterOrdinaryCreation()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Invoice Admin", roleName: "admin");
        var owner = await CreateClientAsync(db, "Invoice test");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var command = CreateRequest("INV-RESTORE-1", owner, DateTime.UtcNow.Date, 1250m);
        var created = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(
            (await controller.Create(command, CancellationToken.None)).Result).Value);
        var cancelled = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(
            (await controller.Cancel(created.Id, new CancelInvoiceRequest { Reason = "Ошибка" }, CancellationToken.None)).Result).Value);
        var restored = await controller.Restore(created.Id,
            new RestoreInvoiceRequest { CancelledAt = cancelled.CancelledAt, Reason = "Сверено" }, CancellationToken.None);
        var result = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(restored.Result).Value);
        Assert.Equal(created.Id, result.Id);
        Assert.Equal(created.Number, result.Number);
        Assert.Equal(created.Amount, result.Amount);
        Assert.Equal(created.InvoiceEntityId, result.InvoiceEntityId);
        Assert.Equal(InvoiceWorkflowStatus.Draft, result.WorkflowStatus);
        Assert.Equal(PaymentStatus.Pending, result.Status);
        Assert.Equal(0m, result.PaidAmount);
        Assert.Single(await db.Payments.AsNoTracking().Where(p => p.InvoiceId == created.InvoiceEntityId).ToListAsync());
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
        Assert.IsType<ConflictObjectResult>((await controller.Restore(createdDto.Id,
            new RestoreInvoiceRequest { Reason = "Проверка", CancelledAt = dto.CancelledAt },
            CancellationToken.None)).Result);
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
        Assert.IsType<ConflictObjectResult>((await controller.Restore(createdDto.Id,
            new RestoreInvoiceRequest { Reason = "Проверка", CancelledAt = dto.CancelledAt },
            CancellationToken.None)).Result);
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

    [Fact]
    public async Task Cancel_UnpaidInstallmentsOnly_PreservesPaidGeneratedPayment()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var actorUserId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Client Keep Paid Installment");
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
        paidInstallment.Status = PaymentStatus.Completed;
        paidInstallment.PaidAmount = paidInstallment.Amount;
        paidInstallment.IsPaid = true;
        paidInstallment.PaidDate = paidInstallment.Date;
        paidInstallment.LastPaymentDate = paidInstallment.Date;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Оставить оплаченную часть",
                CancellationScope = InvoiceCancellationScope.UnpaidInstallmentsOnly,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var dto = Assert.IsType<InvoiceDto>(ok.Value);
        Assert.Equal(PaymentStatus.Processing, dto.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, dto.WorkflowStatus);
        Assert.Equal(paidInstallment.Amount, dto.PaidAmount);
        Assert.Equal(0m, dto.OutstandingAmount);
        Assert.Null(dto.CancelledAt);
        Assert.Null(dto.CancelledReason);
        Assert.Equal(createdDto.Id,
            (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == billableTask.Id)).BillingInvoiceId);

        db.ChangeTracker.Clear();
        var storedUpdatedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == createdDto.Id);
        Assert.Equal(PaymentStatus.Processing, storedUpdatedParent.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, storedUpdatedParent.InvoiceWorkflowStatus);
        Assert.Equal(paidInstallment.Amount, storedUpdatedParent.PaidAmount);
        Assert.Null(storedUpdatedParent.InvoiceCancelledAt);
        Assert.Contains("Оплаченные платежи сохранены", storedUpdatedParent.SystemNotes, StringComparison.Ordinal);

        var installments = await LoadInstallmentPaymentsAsync(db, storedUpdatedParent.InvoiceId!.Value, storedUpdatedParent.Id);
        Assert.Equal(2, installments.Count);
        Assert.Equal(PaymentStatus.Completed, installments[0].Status);
        Assert.True(installments[0].IsPaid);
        Assert.Equal(installments[0].Amount, installments[0].PaidAmount);
        Assert.Equal(PaymentStatus.Cancelled, installments[1].Status);
        Assert.False(installments[1].IsPaid);
        Assert.Equal(0m, installments[1].PaidAmount);
        Assert.Contains("Неоплаченный платёж рассрочки отменён", installments[1].SystemNotes, StringComparison.Ordinal);

        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());
        Assert.Empty(await db.MoneyOperations.AsNoTracking().ToListAsync());

        var clientCase = await db.ClientCases.AsNoTracking().SingleAsync(item => item.Id == caseId);
        Assert.Contains("INV-CANCEL-UNPAID-INST", clientCase.EventHistory, StringComparison.Ordinal);
        Assert.Contains("отменены только неоплаченные платежи", clientCase.EventHistory, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Оставить оплаченную часть", clientCase.EventHistory, StringComparison.Ordinal);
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

    [Fact]
    public async Task Cancel_PaidCashInvoiceWithRefundAction_CreatesExpenseOperationAndCashOrder()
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

        var cancelAction = await controller.Cancel(
            createdDto.Id,
            new CancelInvoiceRequest
            {
                Reason = "Возврат клиенту",
                ReceivedMoneyAction = InvoiceCancellationMoneyAction.Refund,
                RefundDate = new DateTime(2026, 4, 25),
            },
            CancellationToken.None);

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
        Assert.Equal(new DateTime(2026, 4, 25), operation.Date);
        Assert.Equal(storedPayment.InvoiceId, operation.LinkedInvoiceId);
        Assert.Equal("Возврат клиенту", operation.CategoryName);
        Assert.Contains("Возврат клиенту", operation.Purpose, StringComparison.Ordinal);

        var cashOrder = await db.CashOrders.AsNoTracking().SingleAsync();
        Assert.Equal(CashOrderType.Outgoing, cashOrder.Type);
        Assert.Equal(CashOrderStatus.Posted, cashOrder.Status);
        Assert.Equal(12_000m, cashOrder.Amount);
        Assert.Equal(operation.Id, cashOrder.MoneyOperationId);
        Assert.Equal(storedPayment.InvoiceId, cashOrder.InvoiceId);
        Assert.Equal(clientId, cashOrder.ClientId);
        Assert.StartsWith("РКО-2026-", cashOrder.Number, StringComparison.Ordinal);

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

    [Theory]
    [InlineData(false, false, true, true)]
    [InlineData(false, true, true, true)]
    [InlineData(true, false, true, true)]
    [InlineData(true, true, true, true)]
    [InlineData(false, false, false, true)]
    [InlineData(false, true, false, true)]
    [InlineData(true, false, false, true)]
    [InlineData(true, true, false, true)]
    [InlineData(false, false, true, false)]
    [InlineData(false, true, true, false)]
    [InlineData(true, false, true, false)]
    [InlineData(true, true, true, false)]
    public async Task ExpenseInvoice_MixedOwners_UsesExpenseCasesAndDefaultResponsible(
        bool update, bool expenseIsCompany, bool sameId, bool withCase)
    {
        await using var db = await CreateContextAsync();
        var scenario = await PrepareMixedExpenseInvoiceAsync(db, update, expenseIsCompany, sameId);
        var request = scenario.Request;
        int[] cases = withCase ? [scenario.ExpenseCase] : [];
        request.ClientCaseIds = cases.ToList();

        ObjectResult result = update
            ? Assert.IsType<OkObjectResult>((await scenario.Controller.Update(scenario.Id, request, default)).Result)
            : Assert.IsType<CreatedResult>((await scenario.Controller.Create(request, default)).Result);
        var dto = Assert.IsType<InvoiceDto>(result.Value);
        Assert.Equal(request.ClientId, dto.ClientId);
        Assert.Equal(request.LegalEntityId, dto.LegalEntityId);
        Assert.Equal(request.ExpenseClientId, dto.ExpenseClientId);
        Assert.Equal(request.ExpenseLegalEntityId, dto.ExpenseLegalEntityId);
        Assert.Equal(cases, dto.ClientCaseIds);
        Assert.Equal(scenario.ExpenseResponsible, Assert.Single(dto.Responsibles).Id);

        db.ChangeTracker.Clear();
        var stored = await db.Payments.SingleAsync();
        Assert.Equal(dto.Id, stored.Id);
        Assert.Equal(request.ClientId, stored.ClientId);
        Assert.Equal(request.LegalEntityId, stored.LegalEntityId);
        Assert.Equal(request.ExpenseClientId, stored.ExpenseClientId);
        Assert.Equal(request.ExpenseLegalEntityId, stored.ExpenseLegalEntityId);
        Assert.Equal(withCase ? (int?)scenario.ExpenseCase : null, stored.ClientCaseId);
        Assert.Equal(cases, await db.Set<InvoiceClientCase>().Select(link => link.ClientCaseId).ToArrayAsync());
        Assert.Equal(scenario.ExpenseResponsible, (await db.Set<PaymentResponsible>().SingleAsync()).UserId);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ExpenseInvoice_MixedOwners_RejectsOnlySupplierCaseWithoutChangingInvoice(
        bool update, bool expenseIsCompany)
    {
        await using var db = await CreateContextAsync();
        var scenario = await PrepareMixedExpenseInvoiceAsync(db, update, expenseIsCompany, sameId: true);
        var request = scenario.Request;
        request.ClientCaseIds = [scenario.ExpenseCase, scenario.SupplierCase];

        var action = update
            ? await scenario.Controller.Update(scenario.Id, request, default)
            : await scenario.Controller.Create(request, default);
        var rejected = Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Equal($"Дела не связаны с выбранным клиентом или юрлицом: {scenario.SupplierCase}", rejected.Value);

        db.ChangeTracker.Clear();
        if (!update)
        {
            Assert.False(await db.Payments.AnyAsync());
            Assert.False(await db.Invoices.AnyAsync());
            return;
        }

        var stored = await db.Payments.SingleAsync();
        Assert.Equal(scenario.Id, stored.Id);
        Assert.Null(stored.ExpenseClientId);
        Assert.Null(stored.ExpenseLegalEntityId);
        Assert.Equal(scenario.SupplierCase, stored.ClientCaseId);
        Assert.Equal(scenario.SupplierCase, (await db.Set<InvoiceClientCase>().SingleAsync()).ClientCaseId);
        Assert.Equal(scenario.SupplierResponsible, (await db.Set<PaymentResponsible>().SingleAsync()).UserId);
    }

    private static async Task<(InvoicesController Controller, UpsertInvoiceRequest Request, int Id,
        int ExpenseCase, int SupplierCase, int ExpenseResponsible, int SupplierResponsible)>
        PrepareMixedExpenseInvoiceAsync(PaymentContext db, bool update, bool expenseIsCompany, bool sameId)
    {
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);
        var actor = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var supplierResponsible = await CreateUserAsync(db, "Supplier manager");
        var expenseResponsible = await CreateUserAsync(db, "Expense manager");
        const int client = 71;
        var company = sameId ? client : 72;
        db.Clients.Add(new Client
        {
            Id = client,
            Name = "Individual",
            IsActive = true,
            ResponsibleUserId = expenseIsCompany ? supplierResponsible : expenseResponsible,
        });
        db.LegalEntities.Add(new LegalEntity
        {
            Id = company,
            ShortName = "Company",
            FullName = "Company",
            CreatedAt = DateTime.UtcNow,
            ResponsibleUserId = expenseIsCompany ? expenseResponsible : supplierResponsible,
        });
        var clientCase = await CreateClientCaseAsync(db, client, "Individual case");
        var companyCase = new ClientCase { LegalEntityId = company, Title = "Company case", Status = ClientCaseStatus.Open };
        db.ClientCases.Add(companyCase);
        await db.SaveChangesAsync();

        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 4, 18);
        var request = expenseIsCompany
            ? CreateRequest("INV-EXP-MIX", client, date, 7500m)
            : CreateLegalEntityRequest("INV-EXP-MIX", company, date, 7500m);
        request.Type = PaymentType.Expense;
        var supplierCase = expenseIsCompany ? clientCase : companyCase.Id;
        var id = 0;
        if (update)
        {
            // With no expense owner the supplier is the fallback for both fields.
            request.ClientCaseIds = [supplierCase];
            var created = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
            var original = Assert.IsType<InvoiceDto>(created.Value);
            Assert.Equal(supplierResponsible, Assert.Single(original.Responsibles).Id);
            id = original.Id;
            db.ChangeTracker.Clear();
        }

        if (expenseIsCompany) request.ExpenseLegalEntityId = company;
        else request.ExpenseClientId = client;
        return (controller, request, id, expenseIsCompany ? companyCase.Id : clientCase,
            supplierCase, expenseResponsible, supplierResponsible);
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

    [Theory]
    [InlineData("WhenInvoiceEmpty", false, false)]
    [InlineData("WhenInvoiceEmpty", true, true)]
    [InlineData("PerInstallment", false, false)]
    [InlineData("PerInstallment", true, true)]
    public async Task Update_InstallmentCaseOverrideSurvivesInvoiceResave(string mode, bool replacePlan, bool paid)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);
        db.SystemSettings.Add(new SystemSetting { Key = "invoices.rules.installmentCaseMode", Value = mode });
        await db.SaveChangesAsync();
        var userId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Case Override Client");
        var contractId = await CreateContractAsync(db, clientId, "CTR-OVERRIDE");
        var manual = await CreateClientCaseAsync(db, clientId, "For one installment");
        int? original = mode == "PerInstallment" ? await CreateClientCaseAsync(db, clientId, "Original") : null;
        int? revised = original.HasValue ? await CreateClientCaseAsync(db, clientId, "Revised") : null;
        var controller = CreateController(db, isAdmin: true, userId: userId);

        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-OVERRIDE", clientId, date, 12_000m);
        request.ContractId = contractId;
        request.ClientCaseIds = original.HasValue ? [original.Value] : [];
        request.InstallmentPlan = CreateInstallmentPlanRequest(12_000m, date, date.AddMonths(1), date.AddMonths(2));
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);

        db.ChangeTracker.Clear();
        var invoiceId = (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == dto.Id)).InvoiceId!.Value;
        var first = await db.Payments.Include(p => p.InvoiceClientCases)
            .Where(p => p.InvoiceId == invoiceId && p.Id != dto.Id).OrderBy(p => p.Date).ThenBy(p => p.Id).FirstAsync();
        first.ClientCaseId = manual;
        if (paid) first.ClientCaseReference = "Signed receipt";
        first.InvoiceClientCases.Clear();
        first.InvoiceClientCases.Add(new InvoiceClientCase { PaymentId = first.Id, ClientCaseId = manual });
        if (paid)
        {
            first.PaidAmount = first.Amount;
            first.IsPaid = true;
            first.PaidDate = date;
            first.Status = PaymentStatus.Completed;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var edit = CreateRequest("INV-OVERRIDE", clientId, date, 12_000m);
        edit.ContractId = contractId;
        edit.ClientCaseIds = revised.HasValue ? [revised.Value] : [];
        if (replacePlan) edit.InstallmentPlan = request.InstallmentPlan;
        var result = await controller.Update(dto.Id, edit, CancellationToken.None);
        Assert.IsType<OkObjectResult>(result.Result);

        db.ChangeTracker.Clear();
        var rows = await LoadInstallmentPaymentsAsync(db, invoiceId, dto.Id);
        Assert.True(rows.Count > 1);
        var separate = Assert.Single(rows, row => row.Id == first.Id);
        Assert.Equal(manual, separate.ClientCaseId);
        if (paid) Assert.Equal("Signed receipt", separate.ClientCaseReference);
        Assert.Equal(manual, Assert.Single(separate.InvoiceClientCases).ClientCaseId);
        Assert.Equal(first.PaidAmount, separate.PaidAmount);
        Assert.All(rows.Where(row => row.Id != first.Id), row => Assert.Equal(revised, row.ClientCaseId));
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, false)]
    [InlineData(true, false, false)]
    [InlineData(true, true, false)]
    [InlineData(true, false, true)]
    [InlineData(true, true, true)]
    public async Task Update_InvoiceCommentPreservesSettledPaymentCases(bool installment, bool empty, bool resendPlan)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);
        var admin = await CreateUserAsync(db, "Admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Settled cases");
        var contract = await CreateContractAsync(db, client, "CTR-RECEIPT");
        var invoiceCase = await CreateClientCaseAsync(db, client, "Invoice");
        var otherCase = await CreateClientCaseAsync(db, client, "Receipt");
        var controller = CreateController(db, isAdmin: true, userId: admin);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-RECEIPT", client, date, 12_000m);
        request.ContractId = contract;
        request.ClientCaseIds = [invoiceCase];
        if (installment)
            request.InstallmentPlan = CreateInstallmentPlanRequest(12_000m, date, date.AddMonths(1), date.AddMonths(2));
        var created = await controller.Create(request, CancellationToken.None);
        var id = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        db.ChangeTracker.Clear();
        var header = await db.Payments.SingleAsync(p => p.Id == id);
        Payment payment;
        if (installment)
        {
            payment = await db.Payments.Include(p => p.InvoiceClientCases)
                .Where(p => p.InvoiceId == header.InvoiceId && p.Id != id).OrderBy(p => p.Id).FirstAsync();
            payment.PaidAmount = 100m;
        }
        else
        {
            payment = CreateMigratedInvoiceRow(header, 100m, PaymentStatus.Completed, 100m);
            payment.DocumentKind = DocumentKind.Payment;
            payment.ContractId = contract;
            db.Payments.Add(payment);
        }
        payment.ClientCaseId = empty ? null : otherCase;
        payment.ClientCaseReference = empty ? null : "Receipt reference";
        payment.InvoiceClientCases.Clear();
        if (!empty)
            payment.InvoiceClientCases.Add(new InvoiceClientCase { ClientCaseId = otherCase });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        request.Description = "Changed comment only";
        if (resendPlan)
        {
            // The invoice editor sends the observed payment state on a schedule edit.
            var rows = await LoadInstallmentPaymentsAsync(db, header.InvoiceId!.Value, id);
            request.ReplaceInstallmentPlan = true;
            request.ExpectedInstallmentPayments = rows.Select(row => new InvoiceInstallmentPaymentSnapshot(
                row.Id, DateOnly.FromDateTime(row.Date), DateOnly.FromDateTime(row.PlannedDate),
                row.Amount, row.PaidAmount, row.IsPaid, row.Status, null, null)).ToList();
            var index = request.ExpectedInstallmentPayments.FindIndex(item => item.Id == payment.Id);
            var current = request.ExpectedInstallmentPayments[index];
            request.ExpectedInstallmentPayments[index] = current with { PaidAmount = 0m };
            var stale = await controller.Update(id, request, CancellationToken.None);
            Assert.IsType<ConflictObjectResult>(stale.Result);
            db.ChangeTracker.Clear();
            var unchanged = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == id);
            Assert.NotEqual(request.Description, unchanged.Description);
            request.ExpectedInstallmentPayments[index] = current;
        }
        else
        {
            request.InstallmentPlan = null;
        }
        var updated = await controller.Update(id, request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(updated.Result);
        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().Include(p => p.InvoiceClientCases).SingleAsync(p => p.Id == payment.Id);
        Assert.Equal(100m, stored.PaidAmount);
        Assert.Equal(payment.ClientCaseId, stored.ClientCaseId);
        Assert.Equal(payment.ClientCaseReference, stored.ClientCaseReference);
        Assert.Equal(empty ? Array.Empty<int>() : [otherCase], stored.InvoiceClientCases.Select(i => i.ClientCaseId));
        var storedInvoice = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == id);
        Assert.Equal(invoiceCase, storedInvoice.ClientCaseId);
        Assert.Equal(request.Description, storedInvoice.Description);
    }

    [Theory]
    [InlineData(false, "draft")]
    [InlineData(false, "reversed")]
    [InlineData(false, "processing")]
    [InlineData(true, "draft")]
    [InlineData(true, "reversed")]
    [InlineData(true, "processing")]
    [InlineData(false, "contract-only")]
    [InlineData(true, "contract-only")]
    [InlineData(false, "unchanged")]
    [InlineData(true, "unchanged")]
    public async Task ContractHistory_OnlyCleanDraftCanSwitchInvoiceAndSchedule(bool schedule, string scenario)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var author = await CreateUserAsync(db, "Document admin");
        var client = await CreateClientAsync(db, "Invoice client");
        var from = await CreateContractAsync(db, client, "FROM");
        var to = await CreateContractAsync(db, client, "TO");
        var svc = await CreateServiceAsync(db, "First");
        var next = await CreateServiceAsync(db, "Second");
        var controller = CreateController(db, isAdmin: true, userId: author);
        var date = new DateTime(2026, 4, 11);
        var request = CreateRequest("INV-CLEAN", client, date, 100m);
        request.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        request.ContractId = from;
        request.ServiceId = svc;
        if (schedule)
            request.InstallmentPlan = CreateInstallmentPlanRequest(100m, date, date, date.AddMonths(1));
        var create = await controller.Create(request, ct);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var rows = await db.Payments.OrderBy(p => p.Date).ToListAsync(ct);
        Assert.Equal(schedule ? 3 : 1, rows.Count);
        var subject = schedule ? rows.First(p => p.Id != dto.Id) : rows.Single();
        if (scenario is "reversed" or "contract-only" or "unchanged")
        {
            subject.PaidAmount = 10m;
            await db.SaveChangesAsync(ct);
            subject.PaidAmount = 0m;
            await db.SaveChangesAsync(ct);
        }
        if (scenario == "processing")
        {
            subject.Status = PaymentStatus.Processing;
            await db.SaveChangesAsync(ct);
        }
        var previous = await db.PreviouslyPaidIdsAsync([subject.Id], ct);
        Assert.Equal(scenario is "reversed" or "contract-only" or "unchanged", previous.Contains(subject.Id));
        var before = rows.ToDictionary(row => row.Id, row => (row.Amount, row.PaidAmount, row.Status, row.ContractId, row.ServiceId, row.ClientId, row.ClientCaseId));
        db.ChangeTracker.Clear();
        var edit = CreateRequest("INV-CLEAN", client, date, 100m);
        edit.WorkflowStatus = InvoiceWorkflowStatus.Draft;
        edit.ContractId = scenario == "unchanged" ? from : to;
        edit.ServiceId = scenario is "contract-only" or "unchanged" ? svc : next;
        var result = await controller.Update(dto.Id, edit, ct);
        db.ChangeTracker.Clear();
        var stored = await db.Payments.AsNoTracking().ToDictionaryAsync(row => row.Id, ct);
        Assert.Equal(before.Count, stored.Count);
        if (scenario == "draft")
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.All(stored.Values, row => Assert.Equal(to, row.ContractId));
            Assert.All(stored.Values, row => Assert.Equal(next, row.ServiceId));
        }
        else
        {
            if (scenario == "unchanged")
                Assert.IsType<OkObjectResult>(result.Result);
            else
                Assert.IsType<ConflictObjectResult>(result.Result);
            foreach (var (id, original) in before)
            {
                var row = stored[id];
                Assert.Equal(original, (row.Amount, row.PaidAmount, row.Status, row.ContractId, row.ServiceId, row.ClientId, row.ClientCaseId));
            }
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ProcessingInstallmentService_SkipsAmbiguousSchedule(bool duplicate)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var actor = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Invoice client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var enable = new InvoiceRulesSettingsRequest { FillEmptyProcessingInstallmentService = true };
        Assert.IsType<OkObjectResult>((await controller.UpsertRulesSettings(enable, ct)).Result);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-CONFLICTING", client, date, 100m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(100m, date, date, date.AddMonths(1));
        var create = await controller.Create(request, ct);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var rows = await db.Payments.Where(p => p.Id != dto.Id).OrderBy(p => p.Date).ToListAsync();
        rows[0].SystemNotes = duplicate ? rows[1].SystemNotes : "[pp:installment-payment] {}";
        foreach (var row in rows) row.Status = PaymentStatus.Processing;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var edit = CreateRequest("INV-CONFLICTING", client, date, 100m);
        edit.ServiceId = await CreateServiceAsync(db, "Invoice service");
        Assert.IsType<OkObjectResult>((await controller.Update(dto.Id, edit, ct)).Result);
        var saved = await db.Payments.AsNoTracking().ToDictionaryAsync(p => p.Id);
        Assert.Null(saved[rows[0].Id].ServiceId);
        Assert.Equal(duplicate ? null : edit.ServiceId, saved[rows[1].Id].ServiceId);
    }

    [Fact]
    public async Task ProcessingInstallmentService_OnlyAdminCanOptInAndOlderClientsPreserveTheChoice()
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var adminId = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var staffId = await CreateUserAsync(db, "Invoice staff");
        var admin = CreateController(db, isAdmin: true, userId: adminId);
        var staff = CreateController(db, isAdmin: false, userId: staffId);
        var enable = new InvoiceRulesSettingsRequest { FillEmptyProcessingInstallmentService = true };
        async Task<InvoiceRulesSettingsDto> ReadRules()
            => Assert.IsType<InvoiceRulesSettingsDto>(Assert.IsType<OkObjectResult>((await admin.GetRulesSettings(ct)).Result).Value);

        var limits = new InvoiceRulesSettingsRequest { MaxClientCasesPerInvoice = 5, MaxActsPerInvoice = 7 };
        Assert.IsType<OkObjectResult>((await admin.UpsertRulesSettings(limits, ct)).Result);
        Assert.False((await ReadRules()).FillEmptyProcessingInstallmentService);
        Assert.IsType<ForbidResult>((await staff.UpsertRulesSettings(enable, ct)).Result);
        Assert.False((await ReadRules()).FillEmptyProcessingInstallmentService);
        Assert.IsType<OkObjectResult>((await admin.UpsertRulesSettings(enable, ct)).Result);
        var afterEnable = await ReadRules();
        Assert.Equal(5, afterEnable.MaxClientCasesPerInvoice);
        Assert.Equal(7, afterEnable.MaxActsPerInvoice);
        var legacy = new InvoiceRulesSettingsRequest { MaxActsPerInvoice = 2 };
        Assert.IsType<OkObjectResult>((await admin.UpsertRulesSettings(legacy, ct)).Result);
        db.ChangeTracker.Clear();
        var retained = await ReadRules();
        Assert.True(retained.FillEmptyProcessingInstallmentService);
        Assert.Equal(5, retained.MaxClientCasesPerInvoice);
        Assert.Equal(2, retained.MaxActsPerInvoice);
        legacy.FillEmptyProcessingInstallmentService = false;
        Assert.IsType<OkObjectResult>((await admin.UpsertRulesSettings(legacy, ct)).Result);
        Assert.False((await ReadRules()).FillEmptyProcessingInstallmentService);
    }

    [Theory]
    [InlineData(null, false, false, false)]
    [InlineData(false, false, false, false)]
    [InlineData(true, false, false, false)]
    [InlineData(true, true, false, false)]
    [InlineData(true, false, true, false)]
    [InlineData(true, false, false, true)]
    [InlineData(true, true, true, false)]
    [InlineData(true, true, false, true)]
    public async Task Update_ProcessingInstallmentService_OnlyFillsEmptyUnpaidRow(
        bool? enabled, bool resendPlan, bool existingService, bool partial)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var actor = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var client = await CreateClientAsync(db, "Invoice client");
        var service = await CreateServiceAsync(db, "Invoice service");
        int? own = existingService ? await CreateServiceAsync(db, "Existing service") : null;
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-PROCESSING", client, date, 100m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(100m, date, date, date.AddMonths(1));
        var create = await controller.Create(request, ct);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var header = await db.Payments.SingleAsync(p => p.Id == dto.Id);
        var rows = await LoadInstallmentPaymentsAsync(db, header.InvoiceId!.Value, dto.Id);
        var target = await db.Payments.SingleAsync(p => p.Id == rows[0].Id);
        target.ServiceId = own;
        target.Status = PaymentStatus.Processing;
        target.PaidAmount = partial ? 10m : 0m;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        if (enabled.HasValue)
        {
            var change = new InvoiceRulesSettingsRequest { FillEmptyProcessingInstallmentService = enabled };
            Assert.IsType<OkObjectResult>((await controller.UpsertRulesSettings(change, ct)).Result);
        }
        Assert.Equal(own, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == target.Id)).ServiceId);
        request.ServiceId = service;
        if (resendPlan)
        {
            rows = await LoadInstallmentPaymentsAsync(db, header.InvoiceId.Value, dto.Id);
            request.ReplaceInstallmentPlan = true;
            request.ExpectedInstallmentPayments = rows.Select(row => new InvoiceInstallmentPaymentSnapshot(
                row.Id, DateOnly.FromDateTime(row.Date), DateOnly.FromDateTime(row.PlannedDate),
                row.Amount, row.PaidAmount, row.IsPaid, row.Status, null, null)).ToList();
        }
        else
        {
            request.InstallmentPlan = null;
        }
        Assert.IsType<OkObjectResult>((await controller.Update(dto.Id, request, ct)).Result);
        var saved = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == target.Id);
        Assert.Equal(enabled == true && !partial && !existingService ? service : own, saved.ServiceId);
        Assert.Equal(PaymentStatus.Processing, saved.Status);
        Assert.Equal(target.PaidAmount, saved.PaidAmount);
        Assert.Equal(target.Amount, saved.Amount);
        Assert.Equal(target.Date, saved.Date);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task Update_ReversedInstallmentKeepsServiceWhileUnpaidSiblingInherits(bool processing, bool resendPlan)
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invoice client");
        var serviceId = await CreateServiceAsync(db, "Invoice service");
        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var date = new DateTime(2026, 4, 10);
        var enable = new InvoiceRulesSettingsRequest { FillEmptyProcessingInstallmentService = true };
        Assert.IsType<OkObjectResult>((await controller.UpsertRulesSettings(enable, CancellationToken.None)).Result);
        var request = CreateRequest("INV-REVERSED", clientId, date, 100m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(100m, date, date, date.AddMonths(1));
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var rows = await db.Payments.Where(p => p.Id != dto.Id).OrderBy(p => p.Date).ToListAsync();
        rows[0].PaidAmount = 10m;
        await db.SaveChangesAsync();
        rows[0].PaidAmount = 0m;
        if (processing)
        {
            rows[0].Status = PaymentStatus.Processing;
            rows[1].Status = PaymentStatus.Processing;
        }
        rows[1].Description = "Edited but never paid";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var edit = CreateRequest("INV-REVERSED", clientId, date, 100m);
        if (resendPlan)
        {
            edit.InstallmentPlan = request.InstallmentPlan;
            edit.ReplaceInstallmentPlan = true;
            edit.ExpectedInstallmentPayments = rows.Select(row => new InvoiceInstallmentPaymentSnapshot(
                row.Id, DateOnly.FromDateTime(row.Date), DateOnly.FromDateTime(row.PlannedDate),
                row.Amount, row.PaidAmount, row.IsPaid, row.Status, null, null)).ToList();
        }
        edit.ServiceId = serviceId;
        Assert.IsType<OkObjectResult>((await controller.Update(dto.Id, edit, CancellationToken.None)).Result);
        var saved = await db.Payments.AsNoTracking().ToDictionaryAsync(p => p.Id);
        Assert.Null(saved[rows[0].Id].ServiceId);
        Assert.Equal(serviceId, saved[rows[1].Id].ServiceId);
    }

    [Fact]
    public async Task Update_StaleInvoiceCannotOverwriteConcurrentReceipt()
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invoice client");
        var serviceId = await CreateServiceAsync(db, "Paid service");
        var otherId = await CreateServiceAsync(db, "Requested service");
        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-STALE", clientId, date, 100m);
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        db.ChangeTracker.Clear();
        // Keep the original tracked row and simulate a payment committed before the lock.
        var tracked = await db.Payments.SingleAsync(p => p.Id == dto.Id);
        await db.Payments.Where(p => p.Id == dto.Id).ExecuteUpdateAsync(setters => setters
            .SetProperty(p => p.ServiceId, serviceId)
            .SetProperty(p => p.PaidAmount, 100m)
            .SetProperty(p => p.Status, PaymentStatus.Completed)
            .SetProperty(p => p.IsPaid, true)
            .SetProperty(p => p.PaidDate, date));
        Assert.Null(tracked.ServiceId);

        request.ServiceId = otherId;
        var result = await controller.Update(dto.Id, request, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(result.Result);
        var saved = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == dto.Id);
        Assert.Equal(serviceId, saved.ServiceId);
        Assert.Equal(100m, saved.PaidAmount);
    }

    [Theory]
    [InlineData(false, false, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    [InlineData(true, true, true)]
    public async Task Update_StandaloneInvoiceKeepsServiceAfterFirstReceipt(bool paidBefore, bool hadService, bool submitService)
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invoice client");
        var initialId = await CreateServiceAsync(db, "Initial service");
        var selectedId = await CreateServiceAsync(db, "Selected service");
        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-SINGLE", clientId, date, 100m);
        request.ServiceId = hadService ? initialId : null;
        if (paidBefore)
        {
            request.Status = PaymentStatus.Completed;
            request.PaidDate = date;
        }
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var expected = paidBefore ? request.ServiceId : selectedId;
        db.ChangeTracker.Clear();

        request.Status = PaymentStatus.Completed;
        request.PaidDate = date;
        request.Description = "Edited invoice";
        request.ServiceId = submitService ? selectedId : null;
        var update = await controller.Update(dto.Id, request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(update.Result);
        var saved = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == dto.Id);
        Assert.Equal(expected, saved.ServiceId);
        Assert.Equal(request.Description, saved.Description);
        Assert.Equal(100m, saved.PaidAmount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Update_OnlySummaryInvoiceCanChangeServiceWithPaidInstallments(bool legacyReceipt)
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Invoice admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Invoice client");
        var serviceId = await CreateServiceAsync(db, "New service");
        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-PLAN", clientId, date, 100m);
        request.InstallmentPlan = CreateInstallmentPlanRequest(100m, date, date, date.AddMonths(1));
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        db.ChangeTracker.Clear();
        var rows = await db.Payments.ToListAsync();
        Assert.Equal(3, rows.Count);
        foreach (var row in rows)
        {
            // In a converted schedule the invoice row itself is the final receipt.
            if (legacyReceipt && row.Id != dto.Id) row.Amount = 75m;
            row.PaidAmount = row.Amount;
            row.PaidDate = row.Date;
            row.IsPaid = true;
            row.Status = PaymentStatus.Completed;
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var edit = CreateRequest("INV-PLAN", clientId, date, 100m);
        edit.ServiceId = serviceId;
        edit.Status = PaymentStatus.Completed;
        edit.PaidDate = date;
        var update = await controller.Update(dto.Id, edit, CancellationToken.None);
        Assert.IsType<OkObjectResult>(update.Result);
        var saved = await db.Payments.AsNoTracking().ToListAsync();
        Assert.Equal(3, saved.Count);
        Assert.Equal(legacyReceipt ? (int?)null : serviceId, saved.Single(p => p.Id == dto.Id).ServiceId);
        Assert.All(saved.Where(p => p.Id != dto.Id), p => Assert.Null(p.ServiceId));
    }

    [Fact]
    public async Task Update_WithoutReplacingPlan_OnlyUnpaidInstallmentsInheritInvoiceService()
    {
        await using var db = await CreateContextAsync();
        var actorId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Installment client");
        var originalServiceId = await CreateServiceAsync(db, "Original service");
        var newServiceId = await CreateServiceAsync(db, "New service");
        var controller = CreateController(db, isAdmin: true, userId: actorId);
        var date = new DateTime(2026, 4, 10);
        var request = CreateRequest("INV-SERVICE", clientId, date, 12_000m);
        request.ServiceId = originalServiceId;
        request.InstallmentPlan = CreateInstallmentPlanRequest(12_000m, date, date, date.AddMonths(1), date.AddMonths(2));
        var create = await controller.Create(request, CancellationToken.None);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(create.Result).Value);

        db.ChangeTracker.Clear();
        var invoiceId = (await db.Payments.SingleAsync(p => p.Id == dto.Id)).InvoiceId!.Value;
        var rows = await db.Payments.Where(p => p.InvoiceId == invoiceId && p.Id != dto.Id)
            .OrderBy(p => p.Date).ToListAsync();
        Assert.Equal(3, rows.Count);
        rows[0].PaidAmount = rows[0].Amount;
        rows[0].IsPaid = true;
        rows[0].PaidDate = date;
        rows[0].Status = PaymentStatus.Completed;
        rows[1].ServiceId = null;
        rows[1].PaidAmount = 500m;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var edit = CreateRequest("INV-SERVICE", clientId, date, 12_000m);
        edit.ServiceId = newServiceId;
        var update = await controller.Update(dto.Id, edit, CancellationToken.None);
        Assert.IsType<OkObjectResult>(update.Result);

        var saved = await LoadInstallmentPaymentsAsync(db, invoiceId, dto.Id);
        Assert.Equal(originalServiceId, saved.Single(p => p.Id == rows[0].Id).ServiceId);
        Assert.Null(saved.Single(p => p.Id == rows[1].Id).ServiceId);
        Assert.Equal(newServiceId, saved.Single(p => p.Id == rows[2].Id).ServiceId);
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
        var plannedDates = new[] { new DateTime(2026, 5, 10), new DateTime(2026, 6, 10) };
        Assert.Equal(plannedDates, linkedPayments.Select(payment => payment.PlannedDate));
        var reopened = await controller.GetById(createdDto.Id, CancellationToken.None);
        var reopenedInvoice = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(reopened.Result).Value);
        Assert.Equal(plannedDates[1], reopenedInvoice.DueDate);
        Assert.Equal(0m, linkedPayments[0].PaidAmount);
        Assert.Equal(50_000m, linkedPayments[1].PaidAmount);
        Assert.True(linkedPayments[1].IsPaid);
        Assert.Equal(PaymentStatus.Completed, linkedPayments[1].Status);
        Assert.Equal(new DateTime(2026, 5, 15), linkedPayments[1].PaidDate);
        Assert.Equal(new DateTime(2026, 5, 15), linkedPayments[1].LastPaymentDate);
        Assert.Equal(serviceId, linkedPayments[0].ServiceId);
        Assert.Null(linkedPayments[1].ServiceId);
        Assert.All(linkedPayments, payment =>
        {
            Assert.Null(payment.ClientId);
            Assert.Equal(legalEntityId, payment.LegalEntityId);
            Assert.Equal("INV-LINKED-OWNER", payment.Account);
            Assert.Equal(new DateTime(2026, 4, 10), payment.AccountDate);
            Assert.Equal(paymentSourceId, payment.PaymentSourceId);
        });
        Assert.Equal(serviceId, linkedPayments[0].ServiceId);
        Assert.Null(linkedPayments[1].ServiceId);

        var linkedResponsibleIds = await db.Set<PaymentResponsible>()
            .AsNoTracking()
            .Where(item => linkedPayments.Select(payment => payment.Id).Contains(item.PaymentId))
            .Select(item => item.UserId)
            .Distinct()
            .ToListAsync();
        Assert.Equal(new[] { responsibleId2 }, linkedResponsibleIds);
    }

    [Fact]
    public async Task GetById_UnpaidInvoiceShowsSavedDueDateWhenItsPlannedDateIsOutdated()
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var adminId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var readerId = await CreateUserAsync(db, "Invoice Reader", roleName: "invoice-reader");
        var readerRoleId = await db.Users.Where(user => user.Id == readerId).Select(user => user.RoleId).SingleAsync();
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = readerRoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();

        var invoiceDate = new DateTime(2026, 12, 4);
        var dueDate = new DateTime(2027, 3, 25);
        var request = CreateRequest("INV-STALE-PLAN", await CreateClientAsync(db, "Synthetic Client"), invoiceDate, 10_000m);
        request.DueDate = dueDate;
        var admin = CreateController(db, isAdmin: true, userId: adminId);
        var created = await admin.Create(request, CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        var payment = await db.Payments.SingleAsync(row => row.Id == invoice.Id);
        payment.PlannedDate = invoiceDate;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var reader = CreateController(db, isAdmin: false, userId: readerId);
        var result = await reader.GetById(invoice.Id, CancellationToken.None);
        var saved = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(invoiceDate, saved.Date);
        Assert.Equal(dueDate, saved.DueDate);
        Assert.Null(saved.PaidDate);

        var preview = Assert.IsType<ContentResult>(await reader.GetPreview(invoice.Id));
        Assert.Contains("Срок оплаты:</strong> 25.03.2027", preview.Content);
        request.DueDate = dueDate.AddDays(1);
        Assert.IsType<ForbidResult>((await reader.Update(invoice.Id, request, CancellationToken.None)).Result);

        var persisted = await db.Payments.AsNoTracking().SingleAsync(row => row.Id == invoice.Id);
        Assert.Equal(dueDate, persisted.Date);
        Assert.Equal(invoiceDate, persisted.PlannedDate);
        Assert.Null(persisted.PaidDate);

        var reconciliation = InvoicePaymentStateService.EvaluateInvoiceAggregate([persisted], invoiceDate.AddDays(1));
        Assert.NotNull(reconciliation);
        Assert.Equal(dueDate, reconciliation.Suggested.Date);
        Assert.Equal(invoiceDate, reconciliation.Suggested.PlannedDate);
    }

    [Theory]
    [InlineData(DateTimeKind.Utc)]
    [InlineData(DateTimeKind.Unspecified)]
    public async Task Update_SavesInvoiceDueDateInBothFieldsAsTheSameCalendarDay(DateTimeKind dateKind)
    {
        await using var db = await CreateContextAsync();
        await ConfigureInvoiceRulesAsync(db, maxClientCases: 2, maxActs: 2);

        var adminId = await CreateUserAsync(db, "Admin User", roleName: "admin");
        var invoiceDate = new DateTime(2026, 12, 4);
        var request = CreateRequest("INV-CHANGE-DUE", await CreateClientAsync(db, "Synthetic Client"), invoiceDate, 10_000m);
        var controller = CreateController(db, isAdmin: true, userId: adminId);
        var created = await controller.Create(request, CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);

        request.DueDate = new DateTime(2027, 3, 25, 0, 30, 0, dateKind);
        var update = await controller.Update(invoice.Id, request, CancellationToken.None);
        var updated = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(update.Result).Value);
        Assert.Equal(new DateTime(2027, 3, 25), updated.DueDate);
        Assert.Null(updated.PaidDate);
        db.ChangeTracker.Clear();

        var persisted = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == invoice.Id);
        Assert.Equal(invoiceDate, persisted.AccountDate);
        Assert.Equal(new DateTime(2027, 3, 25), persisted.Date);
        Assert.Equal(persisted.Date, persisted.PlannedDate);
        Assert.Null(persisted.PaidDate);

        var result = await controller.GetById(invoice.Id, CancellationToken.None);
        var reopened = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(updated.DueDate, reopened.DueDate);
        Assert.Equal(DateTimeKind.Unspecified, reopened.DueDate!.Value.Kind);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    public async Task Update_ProtectsRegularReceiptsFromReschedulingAndDoubleBilling(bool full, bool addPlan)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Receipt Admin", roleName: "admin");
        var clientId = await CreateClientAsync(db, "Receipt Client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 11, 18);
        var create = CreateRequest("INV-REGULAR-PAID", clientId, date, 50_000m);
        create.DueDate = date.AddDays(2);
        var result = await controller.Create(create, default);
        var dto = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        var received = date.AddDays(1);
        var receipt = new Payment
        {
            InvoiceId = dto.InvoiceEntityId,
            Account = create.Number,
            AccountDate = date,
            Date = full ? received : date.AddDays(2),
            PlannedDate = date.AddDays(2),
            LastPaymentDate = received,
            PaidDate = full ? received : null,
            Amount = 50_000m,
            PaidAmount = full ? 50_000m : 5_000m,
            Status = full ? PaymentStatus.Completed : PaymentStatus.Processing,
            IsPaid = full,
            Type = PaymentType.Income,
            ClientId = clientId,
            DocumentKind = DocumentKind.Payment,
            Description = "Обычный платёж",
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(receipt);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var update = CreateRequest(create.Number, clientId, date, receipt.Amount);
        update.DueDate = date.AddDays(21);
        if (addPlan) update.InstallmentPlan = CreateManualInstallmentPlanRequest();
        var changed = await controller.Update(dto.Id, update, default);
        if (addPlan) Assert.IsType<ConflictObjectResult>(changed.Result);
        else Assert.IsType<OkObjectResult>(changed.Result);
        db.ChangeTracker.Clear();
        var rows = await db.Payments.AsNoTracking().Where(row => row.InvoiceId == dto.InvoiceEntityId).ToListAsync();
        Assert.Equal(2, rows.Count);
        var saved = Assert.Single(rows, row => row.Id == receipt.Id);
        Assert.Equal(receipt.Date, saved.Date);
        Assert.Equal(receipt.PlannedDate, saved.PlannedDate);
        Assert.Equal(receipt.LastPaymentDate, saved.LastPaymentDate);
        Assert.Equal(receipt.PaidDate, saved.PaidDate);
        Assert.Equal(receipt.PaidAmount, saved.PaidAmount);
        Assert.Equal(receipt.Status, saved.Status);
        Assert.Equal(addPlan ? create.DueDate : update.DueDate, Assert.Single(rows, row => row.Id == dto.Id).PlannedDate);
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
    public Task Update_ForksProtectedRepresentativePayment_WhenInvoiceWouldOverwriteLegacyAdvance()
        => VerifyProtectedAdvanceAsync(withContractLink: false);

    [Fact]
    public Task Update_ForksProtectedRepresentativeWithMatchingContractLink()
        => VerifyProtectedAdvanceAsync(withContractLink: true);

    private static async Task VerifyProtectedAdvanceAsync(bool withContractLink)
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

        if (withContractLink)
            db.ContractInvoices.Add(new ContractInvoice { InvoiceId = legacyRepresentative.Id, ContractId = contractId2 });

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
        Assert.Equal(serviceId1, preservedAdvance.ServiceId);
        Assert.True(preservedAdvance.IsPaid);
        Assert.Equal(PaymentStatus.Completed, preservedAdvance.Status);
        Assert.Equal(new DateTime(2026, 4, 10), preservedAdvance.PaidDate);
        Assert.Equal(contractId1, preservedAdvance.ContractId);
        Assert.Equal(caseId1, preservedAdvance.ClientCaseId);
        Assert.Equal("Legacy advance", preservedAdvance.Description);
        Assert.Equal(serviceId1, preservedAdvance.ServiceId);
        if (withContractLink)
        {
            var moved = await db.ContractInvoices.AsNoTracking().SingleAsync();
            Assert.Equal(updatedDto.Id, moved.InvoiceId);
            Assert.Equal(contractId2, moved.ContractId);
        }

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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Save_RejectsAutomaticScheduleCalculatedForAnotherInvoiceAmount(bool update)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Schedule Editor", roleName: "admin");
        var client = await CreateClientAsync(db, "Schedule Client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 12, 25);
        var plan = CreateInstallmentPlanRequest(90_000m, date, date, date.AddMonths(1), date.AddMonths(2));
        var request = CreateRequest("INV-STALE-PLAN", client, date, 50_000m);
        request.InstallmentPlan = plan;
        if (!update)
        {
            Assert.IsType<BadRequestObjectResult>((await controller.Create(request, CancellationToken.None)).Result);
            Assert.Empty(await db.Invoices.AsNoTracking().ToListAsync());
            Assert.Empty(await db.Payments.AsNoTracking().ToListAsync());
            return;
        }

        var initial = CreateRequest(request.Number, client, date, 90_000m);
        initial.InstallmentPlan = plan;
        var created = await controller.Create(initial, CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();
        var before = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId!.Value, invoice.Id);
        request.ReplaceInstallmentPlan = true;
        Assert.IsType<BadRequestObjectResult>((await controller.Update(invoice.Id, request, CancellationToken.None)).Result);
        db.ChangeTracker.Clear();
        Assert.Equal(90_000m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == invoice.Id)).Amount);
        var after = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId.Value, invoice.Id);
        Assert.Equal(before.Select(row => (row.Id, row.Amount, row.PlannedDate)),
            after.Select(row => (row.Id, row.Amount, row.PlannedDate)));
    }

    [Fact]
    public async Task Create_AutomaticScheduleChecksInvoiceTotalBeforeAdvanceAndInterest()
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateUserAsync(db, "Schedule Editor", roleName: "admin");
        var client = await CreateClientAsync(db, "Schedule Client");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 12, 25);
        var request = CreateRequest("INV-ADVANCE", client, date, 90_000m);
        var plan = CreateInstallmentPlanRequest(request.Amount, date, date.AddMonths(1));
        plan.DownPayment = 10_000m;
        plan.AnnualRate = 12m;
        plan.LoanAmount = plan.Items[0].Principal = 80_000m;
        plan.Overpay = plan.Items[0].Interest = 800m;
        plan.ToPay = 90_800m;
        plan.BaseMonthlyPayment = plan.RoundedMonthlyPayment = plan.Items[0].Payment = 80_800m;
        request.InstallmentPlan = plan;

        var created = await controller.Create(request, CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();
        var rows = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId!.Value, invoice.Id);
        Assert.Equal(80_800m, Assert.Single(rows).Amount);
        Assert.Equal(90_000m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == invoice.Id)).Amount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Update_ShortensUnpaidScheduleAndChangesInvoiceAmountInOneSave(bool postgres)
    {
        await using var lease = postgres ? await databases.CreateDatabaseAsync() : null;
        await using var db = lease is null ? await CreateContextAsync()
            : new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(lease.ConnectionString).Options);
        var actor = await CreateUserAsync(db, "Invoice Editor", roleName: "admin");
        var client = await CreateClientAsync(db, "Schedule Client");
        var caseId = await CreateClientCaseAsync(db, client, "Schedule Case");
        var controller = CreateController(db, isAdmin: true, userId: actor);
        var date = new DateTime(2026, 12, 25);
        UpsertInvoiceRequest Schedule(int months)
        {
            var amount = 15_000m * months;
            var request = CreateRequest("INV-RESCHEDULE", client, date, amount);
            request.ClientCaseIds = [caseId];
            request.ResponsibleIds = [actor];
            request.LineItems = [new() { Name = "Service", Quantity = 1, Unit = "шт", Price = amount }];
            request.InstallmentPlan = CreateInstallmentPlanRequest(amount, date,
                Enumerable.Range(0, months).Select(date.AddMonths).ToArray());
            request.DueDate = request.InstallmentPlan.Items[^1].Date;
            return request;
        }

        var created = await controller.Create(Schedule(20), CancellationToken.None);
        var invoice = Assert.IsType<InvoiceDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        db.ChangeTracker.Clear();
        var before = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId!.Value, invoice.Id);
        Assert.Equal(20, before.Count);
        var edit = Schedule(10);
        edit.ReplaceInstallmentPlan = true;
        edit.ExpectedInstallmentPayments = before.Select(row => new InvoiceInstallmentPaymentSnapshot(
            row.Id, DateOnly.FromDateTime(row.Date), DateOnly.FromDateTime(row.PlannedDate),
            row.Amount, row.PaidAmount, row.IsPaid, row.Status, null, null)).ToList();

        var original = edit.ExpectedInstallmentPayments[^1];
        edit.ExpectedInstallmentPayments[^1] = original with { PlannedDate = original.PlannedDate.AddDays(1) };
        var stale = await controller.Update(invoice.Id, edit, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(stale.Result);
        db.ChangeTracker.Clear();
        Assert.Equal(300_000m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == invoice.Id)).Amount);
        Assert.Equal(20, (await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId.Value, invoice.Id)).Count);

        edit.ExpectedInstallmentPayments[^1] = original;
        var saved = await controller.Update(invoice.Id, edit, CancellationToken.None);

        Assert.IsType<OkObjectResult>(saved.Result);
        db.ChangeTracker.Clear();
        var current = await db.Payments.Include(row => row.InvoiceLineItems).SingleAsync(row => row.Id == invoice.Id);
        Assert.Equal(150_000m, current.Amount);
        Assert.Equal(150_000m, Assert.Single(current.InvoiceLineItems).Price);
        Assert.Equal(date.AddMonths(9), current.PlannedDate);
        var after = await LoadInstallmentPaymentsAsync(db, invoice.InvoiceEntityId.Value, invoice.Id);
        Assert.Equal(before.Take(10).Select(row => row.Id), after.Select(row => row.Id));
        Assert.Equal(edit.InstallmentPlan!.Items.Select(item => item.Date), after.Select(row => row.PlannedDate));
        Assert.Equal(current.Amount, after.Sum(row => row.Amount));
        Assert.All(after, row =>
        {
            Assert.Equal(15_000m, row.Amount);
            Assert.Equal(0m, row.PaidAmount);
            Assert.Equal(caseId, row.ClientCaseId);
        });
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

    private static InvoiceInstallmentPlanRequest CreateManualInstallmentPlanRequest()
    {
        var startDate = new DateTime(2026, 11, 20);
        var plan = CreateInstallmentPlanRequest(50_000m, startDate, startDate, new DateTime(2026, 12, 3));
        plan.IsManual = true;
        plan.BaseMonthlyPayment = null;
        plan.RoundedMonthlyPayment = null;
        plan.Items[0].Payment = plan.Items[0].Principal = 40_000m;
        plan.Items[0].Balance = 10_000m;
        plan.Items[1].Payment = plan.Items[1].Principal = 10_000m;
        return plan;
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
