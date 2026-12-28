using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Contracts;
using PayPlanner.Api.Services.Notifications;
using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Xunit;

namespace PayPlanner.Api.Tests;

public class ContractsControllerTests
{
    [Fact]
    public async Task Get_ForbidsAuthenticatedUserWithoutContractsView()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(
            db,
            "contracts-no-view",
            canCreate: false,
            canEdit: false,
            canDelete: false,
            canView: false);
        var controller = CreateControllerForUser(db, user.Id);

        var result = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            status: null,
            invoiceId: null,
            actId: null,
            paymentId: null,
            legalEntityId: null);

        Assert.IsType<ForbidResult>(result);
    }

    [Fact]
    public async Task Get_UsesFixedNarrowQueryBudget_WhenPageContainsManyContracts()
    {
        var interceptor = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(interceptor);
        var user = await CreateContractUserAsync(
            db,
            "contracts-list-query-budget",
            canCreate: true,
            canEdit: true,
            canDelete: true);
        db.Contracts.Add(new Contract
        {
            Number = "BUDGET-001",
            Date = new DateTime(2026, 8, 1),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
        });
        await db.SaveChangesAsync();
        var controller = CreateControllerForUser(db, user.Id);

        interceptor.ReaderCommands.Clear();
        await controller.Get(null, null, null, null, null, null, 1, 20, CancellationToken.None);
        var singleContractQueryCount = interceptor.ReaderCommands.Count;

        db.Contracts.AddRange(Enumerable.Range(2, 11).Select(index => new Contract
        {
            Number = $"BUDGET-{index:000}",
            Date = new DateTime(2026, 8, Math.Min(index, 28)),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
        }));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        interceptor.ReaderCommands.Clear();
        await controller.Get(null, null, null, null, null, null, 1, 20, CancellationToken.None);

        Assert.Equal(singleContractQueryCount, interceptor.ReaderCommands.Count);
        Assert.Equal(9, singleContractQueryCount);
        Assert.DoesNotContain(interceptor.ReaderCommands, command =>
            command.Contains("InvoiceLineItems", StringComparison.Ordinal)
            || command.Contains("InvoiceClientCases", StringComparison.Ordinal)
            || command.Contains("CashOrders", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Create_RequiresAmount_WhenBillingModeIsFixed()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-001",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = null,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Create(request, CancellationToken.None);

        var badRequest = Assert.IsType<ObjectResult>(actionResult.Result);
        var details = Assert.IsType<ValidationProblemDetails>(badRequest.Value);
        Assert.Contains(nameof(request.Amount), details.Errors.Keys);
    }

    [Fact]
    public async Task Create_NormalizesContractDatesAsLocalDatesWithoutUtcMarker()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var actionResult = await controller.Create(new UpsertContractRequest
        {
            Number = "CT-LOCAL-DATE",
            Date = new DateTime(2026, 6, 5, 21, 30, 0, DateTimeKind.Utc),
            StartDate = new DateTime(2026, 6, 6, 20, 15, 0, DateTimeKind.Utc),
            ValidUntil = new DateTime(2026, 12, 31, 23, 45, 0, DateTimeKind.Utc),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        }, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        AssertLocalDate(dto.Date, 2026, 6, 5);
        AssertLocalDate(dto.StartDate, 2026, 6, 6);
        AssertLocalDate(dto.ValidUntil, 2026, 12, 31);

        var stored = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == dto.Id);
        AssertLocalDate(stored.Date, 2026, 6, 5);
        AssertLocalDate(stored.StartDate, 2026, 6, 6);
        AssertLocalDate(stored.ValidUntil, 2026, 12, 31);

        var json = JsonSerializer.Serialize(new
        {
            dto.Date,
            dto.StartDate,
            dto.ValidUntil
        });
        Assert.Contains("\"Date\":\"2026-06-05T00:00:00\"", json);
        Assert.Contains("\"StartDate\":\"2026-06-06T00:00:00\"", json);
        Assert.Contains("\"ValidUntil\":\"2026-12-31T00:00:00\"", json);
        Assert.DoesNotContain("Z", json);
    }

    [Fact]
    public void ContractDocumentTemplateEngine_FormatsDocumentDatesAsLocalCalendarDates()
    {
        var contract = new Contract
        {
            Number = "CT-LOCAL-DOC",
            Date = new DateTime(2026, 6, 5, 21, 30, 0, DateTimeKind.Utc),
            StartDate = new DateTime(2026, 6, 6, 20, 15, 0, DateTimeKind.Utc),
            ValidUntil = new DateTime(2026, 12, 31, 23, 45, 0, DateTimeKind.Utc),
            TerminationDate = new DateTime(2026, 7, 1, 22, 0, 0, DateTimeKind.Utc),
            CancelledAt = new DateTime(2026, 7, 2, 22, 0, 0, DateTimeKind.Utc),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            Status = ContractStatus.Terminated,
            TerminationReason = "Соглашение сторон",
            TerminationTerms = "Услуги прекращаются",
            TerminationFinancialTerms = "Без штрафов",
            Title = "Юридическое сопровождение",
        };

        var html = ContractDocumentTemplateEngine.RenderHtml(
            "{{contract.date}}|{{contract.startDate}}|{{contract.validUntil}}|{{contract.detailsRowsHtml}}|{{contract.conditionsHtml}}",
            contract,
            mainCompany: null);
        var terminationHtml = ContractDocumentTemplateEngine.RenderTerminationAgreementHtml(contract, mainCompany: null);

        Assert.Contains("05.06.2026|06.06.2026|31.12.2026", html);
        Assert.Contains("Дата расторжения", html);
        Assert.Contains("01.07.2026", html);
        Assert.Contains("к договору от 05.06.2026", terminationHtml);
        Assert.Contains("с 01.07.2026", terminationHtml);
        Assert.DoesNotContain("T00:00:00", html + terminationHtml, StringComparison.Ordinal);
        Assert.DoesNotContain("Z", html + terminationHtml, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Create_ClearsAmountAndValidUntil_WhenBillingModeIsActualAndContractIsOpenEnded()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-002",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            Amount = 15_000m,
            ValidUntil = new DateTime(2026, 12, 31),
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        Assert.Equal(ContractBillingMode.Actual, dto.BillingMode);
        Assert.Equal(ContractStatus.Draft, dto.Status);
        Assert.True(dto.IsOpenEnded);
        Assert.Null(dto.Amount);
        Assert.Null(dto.ValidUntil);

        var contract = await db.Contracts.AsNoTracking().SingleAsync();
        Assert.Equal(ContractBillingMode.Actual, contract.BillingMode);
        Assert.Equal(ContractStatus.Draft, contract.Status);
        Assert.True(contract.IsOpenEnded);
        Assert.Null(contract.Amount);
        Assert.Null(contract.ValidUntil);
    }

    [Fact]
    public async Task Get_FiltersByContractStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-WF-CONCLUDED",
                Date = new DateTime(2026, 4, 14),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Concluded,
                Amount = 10_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);

        await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-WF-DRAFT",
                Date = new DateTime(2026, 4, 15),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Draft,
                Amount = 8_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);

        var actionResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            status: ContractStatus.Concluded);

        var ok = Assert.IsType<OkObjectResult>(actionResult);
        var items = GetAnonymousProperty<IEnumerable<ContractDto>>(ok.Value!, "items").ToList();
        var item = Assert.Single(items);
        Assert.Equal("CT-WF-CONCLUDED", item.Number);
        Assert.Equal(ContractStatus.Concluded, item.Status);
    }

    [Fact]
    public async Task Get_FiltersByRelatedInvoiceActAndPayment()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-REL-FILTER",
            Date = new DateTime(2026, 4, 21),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };
        var outsideContract = new Contract
        {
            Number = "CT-REL-OUT",
            Date = new DateTime(2026, 4, 22),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
        };
        db.Contracts.AddRange(contract, outsideContract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-CT-REL", new DateTime(2026, 4, 23), 14_000m);
        invoicePayment.ContractId = contract.Id;
        var act = await CreateActAsync(db, invoicePayment.Id, new DateTime(2026, 4, 24), 6_000m);
        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 25), 5_000m);
        payment.ContractId = contract.Id;
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var invoiceResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            invoiceId: invoicePayment.Id);
        var invoiceItems = GetAnonymousProperty<IEnumerable<ContractDto>>(Assert.IsType<OkObjectResult>(invoiceResult).Value!, "items").ToList();
        Assert.Collection(invoiceItems, item => Assert.Equal(contract.Id, item.Id));

        var actResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            actId: act.Id);
        var actItems = GetAnonymousProperty<IEnumerable<ContractDto>>(Assert.IsType<OkObjectResult>(actResult).Value!, "items").ToList();
        Assert.Collection(actItems, item => Assert.Equal(contract.Id, item.Id));

        var paymentResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            paymentId: payment.Id);
        var paymentItems = GetAnonymousProperty<IEnumerable<ContractDto>>(Assert.IsType<OkObjectResult>(paymentResult).Value!, "items").ToList();
        Assert.Collection(paymentItems, item => Assert.Equal(contract.Id, item.Id));
        Assert.DoesNotContain(paymentItems, item => item.Id == outsideContract.Id);
    }

    [Fact]
    public async Task SigningWorkflowActions_UpdateStatusAndTimestamps()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-SIGN-1",
                Date = new DateTime(2026, 4, 20),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 25_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var sendAction = await controller.SendToSigning(createdDto.Id, CancellationToken.None);

        var sendOk = Assert.IsType<OkObjectResult>(sendAction.Result);
        var sentDto = Assert.IsType<ContractDto>(sendOk.Value);
        Assert.Equal(ContractStatus.OnSigning, sentDto.Status);
        AssertUtcInstantKind(sentDto.SentForSigningAt);
        Assert.Null(sentDto.ConcludedAt);
        Assert.Contains("Z", JsonSerializer.Serialize(new { sentDto.SentForSigningAt }));

        var concludeAction = await controller.MarkConcluded(createdDto.Id, CancellationToken.None);

        var concludeOk = Assert.IsType<OkObjectResult>(concludeAction.Result);
        var concludedDto = Assert.IsType<ContractDto>(concludeOk.Value);
        Assert.Equal(ContractStatus.Concluded, concludedDto.Status);
        AssertUtcInstantKind(concludedDto.SentForSigningAt);
        AssertUtcInstantKind(concludedDto.ConcludedAt);
        Assert.Contains("Z", JsonSerializer.Serialize(new { concludedDto.SentForSigningAt, concludedDto.ConcludedAt }));

        db.ChangeTracker.Clear();
        var stored = await db.Contracts.AsNoTracking().SingleAsync(contract => contract.Id == createdDto.Id);
        Assert.Equal(ContractStatus.Concluded, stored.Status);
        Assert.NotNull(stored.SentForSigningAt);
        Assert.NotNull(stored.ConcludedAt);
    }

    [Fact]
    public async Task MarkConcluded_NotifiesClientResponsibleWithContractsAccess()
    {
        var interceptor = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(interceptor);

        var responsibleRole = new Role { Name = "contract-responsible" };
        responsibleRole.Permissions.Add(new RolePermission
        {
            Section = RolePermissionCatalog.Contracts,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var adminRole = new Role { Name = "admin" };
        db.Roles.AddRange(responsibleRole, adminRole);
        await db.SaveChangesAsync();

        var responsible = new User
        {
            Email = "responsible@example.test",
            FullName = "Responsible User",
            RoleId = responsibleRole.Id,
            IsActive = true,
            IsApproved = true,
        };
        var actor = new User
        {
            Email = "admin@example.test",
            FullName = "Admin User",
            RoleId = adminRole.Id,
            IsActive = true,
            IsApproved = true,
        };
        var additionalResponsibles = Enumerable.Range(1, 11)
            .Select(index => new User
            {
                Email = $"responsible-{index}@example.test",
                FullName = $"Responsible User {index}",
                RoleId = responsibleRole.Id,
                IsActive = true,
                IsApproved = true,
            })
            .ToArray();
        db.Users.AddRange(additionalResponsibles.Append(responsible).Append(actor));
        await db.SaveChangesAsync();

        var client = await CreateClientAsync(db);
        client.ResponsibleUserId = responsible.Id;
        var additionalClients = additionalResponsibles
            .Select((user, index) => new Client
            {
                Name = $"Тестовый клиент {index + 1}",
                Company = $"ООО Тест {index + 1}",
                ResponsibleUserId = user.Id,
            })
            .ToArray();
        db.Clients.AddRange(additionalClients);
        var contract = new Contract
        {
            Number = "CT-NOTIFY-1",
            Date = new DateTime(2026, 6, 18),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 30_000m,
            Status = ContractStatus.OnSigning,
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        db.ClientContracts.AddRange(
            additionalClients
                .Select(linkedClient => new ClientContract
                {
                    ContractId = contract.Id,
                    ClientId = linkedClient.Id,
                })
                .Append(new ClientContract { ContractId = contract.Id, ClientId = client.Id }));
        await db.SaveChangesAsync();

        var controller = CreateAdminController(
            db,
            notificationService: CreateNotificationService(db),
            actorUserId: actor.Id);
        interceptor.ReaderCommands.Clear();

        var actionResult = await controller.MarkConcluded(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractStatus.Concluded, dto.Status);

        var notifications = await db.UserNotifications.AsNoTracking().ToListAsync(CancellationToken.None);
        Assert.Equal(12, notifications.Count);
        Assert.Equal(
            additionalResponsibles.Select(user => user.Id).Append(responsible.Id).Order(),
            notifications.Select(notification => notification.RecipientUserId).Order());
        Assert.All(notifications, notification =>
        {
            Assert.Equal(UserNotificationTypes.ContractChanged, notification.Type);
            Assert.Equal("contract", notification.ObjectType);
            Assert.Equal(contract.Id, notification.ObjectId);
            Assert.Contains("CT-NOTIFY-1", notification.BodyPreview);
        });
        var recipientSelectionCommand = Assert.Single(interceptor.ReaderCommands, command =>
            command.Contains("UNION", StringComparison.Ordinal)
            && command.Contains("ClientContracts", StringComparison.Ordinal)
            && command.Contains("LegalEntityContracts", StringComparison.Ordinal)
            && command.Contains("ContractInvoices", StringComparison.Ordinal)
            && command.Contains("ContractPayments", StringComparison.Ordinal)
            && command.Contains("ContractActs", StringComparison.Ordinal)
            && command.Contains("PaymentResponsibles", StringComparison.Ordinal));
        Assert.Contains("Users", recipientSelectionCommand, StringComparison.Ordinal);
        Assert.Contains("RolePermissions", recipientSelectionCommand, StringComparison.Ordinal);
        Assert.Equal(12, interceptor.ReaderCommands.Count(command =>
            command.Contains("SELECT EXISTS", StringComparison.Ordinal)
            && command.Contains("FROM \"Contracts\"", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task WriteEndpoints_RequireContractActionPermissions()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var noCreateUser = await CreateContractUserAsync(db, "contracts-no-create", canCreate: false, canEdit: true, canDelete: true);
        var noEditUser = await CreateContractUserAsync(db, "contracts-no-edit", canCreate: true, canEdit: false, canDelete: true);
        var noDeleteUser = await CreateContractUserAsync(db, "contracts-no-delete", canCreate: true, canEdit: true, canDelete: false);
        var editContract = new Contract
        {
            Number = "CT-NO-EDIT",
            Date = new DateTime(2026, 6, 20),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 10_000m,
            Status = ContractStatus.Draft,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        var deleteContract = new Contract
        {
            Number = "CT-NO-DELETE",
            Date = new DateTime(2026, 6, 21),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            Status = ContractStatus.Draft,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Contracts.AddRange(editContract, deleteContract);
        await db.SaveChangesAsync();

        var createResult = await CreateControllerForUser(db, noCreateUser.Id).Create(
            BuildContractRequest(client.Id, "CT-FORBID-CREATE"),
            CancellationToken.None);
        var updateResult = await CreateControllerForUser(db, noEditUser.Id).Update(
            editContract.Id,
            BuildContractRequest(client.Id, "CT-FORBID-UPDATE"),
            CancellationToken.None);
        var statusResult = await CreateControllerForUser(db, noEditUser.Id).UpdateStatus(
            editContract.Id,
            new UpdateNamedStatusRequest
            {
                Status = ContractStatus.Concluded,
                Reason = "Проверка прав роли",
            },
            CancellationToken.None);
        var deleteResult = await CreateControllerForUser(db, noDeleteUser.Id).Delete(deleteContract.Id, CancellationToken.None);

        Assert.IsType<ForbidResult>(createResult.Result);
        Assert.IsType<ForbidResult>(updateResult.Result);
        Assert.IsType<ForbidResult>(statusResult.Result);
        Assert.IsType<ForbidResult>(deleteResult);
        Assert.False(await db.Contracts.AsNoTracking().AnyAsync(item => item.Number == "CT-FORBID-CREATE"));

        var unchangedEditContract = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == editContract.Id);
        Assert.Equal("CT-NO-EDIT", unchangedEditContract.Number);
        Assert.Equal(ContractStatus.Draft, unchangedEditContract.Status);
        Assert.True(await db.Contracts.AsNoTracking().AnyAsync(item => item.Id == deleteContract.Id));
    }

    [Fact]
    public async Task UpdateStatus_AcceptsRequiresClientSignature()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-SIGN-CLIENT-1",
                Date = new DateTime(2026, 4, 20),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 25_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var updateAction = await controller.UpdateStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest { Status = ContractStatus.RequiresClientSignature },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractStatus.RequiresClientSignature, dto.Status);
        Assert.Null(dto.SentForSigningAt);
        Assert.Null(dto.ConcludedAt);
    }

    [Fact]
    public async Task UpdateStatus_UsesTerminationActionAndNormalizesCancellationDate()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var terminateCreateResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-STATUS-TERM",
                Date = new DateTime(2026, 4, 20),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Concluded,
                Amount = 25_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var terminateCreated = Assert.IsType<CreatedResult>(terminateCreateResult.Result);
        var terminateCreatedDto = Assert.IsType<ContractDto>(terminateCreated.Value);

        var terminateAction = await controller.UpdateStatus(
            terminateCreatedDto.Id,
            new UpdateNamedStatusRequest { Status = ContractStatus.Terminated },
            CancellationToken.None);

        var invalidStatus = Assert.IsType<BadRequestObjectResult>(terminateAction.Result);
        Assert.Contains("Расторгнуть", Assert.IsType<string>(invalidStatus.Value));
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking()
            .SingleAsync(item => item.Id == terminateCreatedDto.Id)).Status);

        var cancelCreateResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-STATUS-CANCEL",
                Date = new DateTime(2026, 4, 20),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 25_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var cancelCreated = Assert.IsType<CreatedResult>(cancelCreateResult.Result);
        var cancelCreatedDto = Assert.IsType<ContractDto>(cancelCreated.Value);

        var cancelAction = await controller.UpdateStatus(
            cancelCreatedDto.Id,
            new UpdateNamedStatusRequest { Status = ContractStatus.Cancelled, Reason = "Ошибочно создан" },
            CancellationToken.None);

        var cancelOk = Assert.IsType<OkObjectResult>(cancelAction.Result);
        var cancelledDto = Assert.IsType<ContractDto>(cancelOk.Value);
        Assert.Equal(ContractStatus.Cancelled, cancelledDto.Status);
        AssertLocalDateKind(cancelledDto.CancelledAt);
        Assert.DoesNotContain("Z", JsonSerializer.Serialize(new { cancelledDto.CancelledAt }));
    }

    [Fact]
    public async Task Update_RejectsTerminationFromGeneralEditorWithoutWritingOtherEdits()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-EDIT-GUARD",
            Title = "Исходный договор",
            Date = new DateTime(2026, 4, 20),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 25000m,
            Status = ContractStatus.Concluded,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        var id = Assert.IsType<ContractDto>(created.Value).Id;

        request.Title = "Не должно сохраниться";
        request.Status = ContractStatus.Terminated;
        var rejected = Assert.IsType<BadRequestObjectResult>((await controller.Update(id, request, default)).Result);
        Assert.Contains("Расторгнуть", Assert.IsType<string>(rejected.Value));

        var stored = await db.Contracts.AsNoTracking().SingleAsync(row => row.Id == id);
        Assert.Equal(ContractStatus.Concluded, stored.Status);
        Assert.Equal("Исходный договор", stored.Title);
        Assert.Null(stored.TerminationDate);
        Assert.Null(stored.TerminationTerms);
    }

    [Theory]
    [InlineData(ContractStatus.Terminated, ContractStatus.Terminated, true, false)]
    [InlineData(ContractStatus.Cancelled, ContractStatus.Cancelled, false, true)]
    [InlineData(ContractStatus.Terminated, ContractStatus.Draft, false, false)]
    [InlineData(ContractStatus.Cancelled, ContractStatus.Concluded, false, false)]
    public async Task ClientCardEdit_PreservesOnlyCurrentClosure(
        string original, string target, bool keepTermination, bool keepCancellation)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var start = new DateTime(2026, 4, 1);
        var closedAt = start.AddDays(18);
        var input = new ClientCardContractRequest
        {
            Number = "CT-CARD",
            Date = start,
            StartDate = start,
            BillingMode = ContractBillingMode.Actual,
            Status = original,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            TerminationDate = original == ContractStatus.Terminated ? closedAt : null,
            TerminationReason = original == ContractStatus.Terminated ? "Основание" : null,
            TerminationTerms = original == ContractStatus.Terminated ? "Условия" : null,
            TerminationFinancialTerms = original == ContractStatus.Terminated ? "Без доплаты" : null,
            CancelledAt = original == ContractStatus.Cancelled ? closedAt : null,
            CancelledReason = original == ContractStatus.Cancelled ? "Аннулирован по заявлению" : null,
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(input, default)).Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        input.ClientCardBaseline = new() { Status = original, Version = dto.UpdatedAt ?? dto.CreatedAt };
        input.Status = target;
        input.Title = "Изменено";
        // A forged or stale snapshot of hidden links must not turn this into a financial link edit.
        input.InvoiceIds = [123456];
        input.ActIds = [123456];
        input.PaymentIds = [123456];
        input.StartDate = null;
        input.TerminationTerms = "Не заменять сохранённые условия";
        input.CancelledReason = "Не заменять сохранённое основание";
        Assert.IsType<OkObjectResult>((await controller.UpdateFromClientCard(dto.Id, input, default)).Result);
        var stored = await db.Contracts.AsNoTracking().SingleAsync(row => row.Id == dto.Id);
        Assert.Empty(await db.ContractActs.Where(link => link.ContractId == dto.Id).ToListAsync());
        Assert.Empty(await db.ContractInvoices.Where(link => link.ContractId == dto.Id).ToListAsync());
        Assert.Empty(await db.ContractPayments.Where(link => link.ContractId == dto.Id).ToListAsync());
        Assert.Equal(target, stored.Status);
        Assert.Equal(start, stored.StartDate);
        Assert.Equal(keepTermination ? closedAt : (DateTime?)null, stored.TerminationDate);
        Assert.Equal(keepTermination ? "Основание" : null, stored.TerminationReason);
        Assert.Equal(keepTermination ? "Условия" : null, stored.TerminationTerms);
        Assert.Equal(keepTermination ? "Без доплаты" : null, stored.TerminationFinancialTerms);
        Assert.Equal(keepCancellation ? closedAt : (DateTime?)null, stored.CancelledAt);
        Assert.Equal(keepCancellation ? "Аннулирован по заявлению" : null, stored.CancelledReason);
    }

    [Theory]
    [InlineData(ContractStatus.Concluded)]
    [InlineData(ContractStatus.Draft)]
    public async Task ClientCardEdit_DoesNotRewriteCanonicalOnlyDocuments(string target)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var date = new DateTime(2026, 4, 20);
        var input = new ClientCardContractRequest
        {
            Number = "CT-CANONICAL",
            Date = date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = 9000m,
            Status = ContractStatus.Concluded,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(input, default)).Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        var invoice = await CreateInvoicePaymentAsync(db, "CT-CANONICAL-INV", date, 6000m);
        var payment = await CreateStandalonePaymentAsync(db, date, 2400m);
        var indirect = await CreateStandalonePaymentAsync(db, date, 75m);
        indirect.InvoiceId = invoice.InvoiceId;
        invoice.ContractId = dto.Id;
        payment.ContractId = dto.Id;
        await db.SaveChangesAsync();

        input.ClientCardBaseline = new() { Status = dto.Status, Version = dto.UpdatedAt ?? dto.CreatedAt };
        input.Status = target;
        input.Title = "Новое название";
        input.Amount = 3000m;
        // The canonical invoice must count even though the compact form sends no linked document IDs.
        var rejected = Assert.IsType<ObjectResult>((await controller.UpdateFromClientCard(dto.Id, input, default)).Result);
        var details = Assert.IsType<ValidationProblemDetails>(rejected.Value);
        Assert.Contains("Сумма привязанных счетов превышает сумму договора.", details.Errors[nameof(input.Amount)]);
        controller = new ContractsController(db, new NoopFormRequirementsService());
        input.Amount = 9000m;
        Assert.IsType<OkObjectResult>((await controller.UpdateFromClientCard(dto.Id, input, default)).Result);
        Assert.Equal(dto.Id, await db.Payments.AsNoTracking().Where(row => row.Id == invoice.Id).Select(row => row.ContractId).SingleAsync());
        Assert.Equal(dto.Id, await db.Payments.AsNoTracking().Where(row => row.Id == payment.Id).Select(row => row.ContractId).SingleAsync());
        var storedIndirect = await db.Payments.AsNoTracking().SingleAsync(row => row.Id == indirect.Id);
        Assert.Null(storedIndirect.ContractId);
        Assert.Equal(invoice.InvoiceId, storedIndirect.InvoiceId);
        Assert.Empty(await db.ContractInvoices.Where(row => row.ContractId == dto.Id).ToListAsync());
        Assert.Empty(await db.ContractPayments.Where(row => row.ContractId == dto.Id).ToListAsync());
        var stored = await db.Contracts.AsNoTracking().SingleAsync(row => row.Id == dto.Id);
        Assert.Equal(target, stored.Status);
        Assert.Equal(input.Title, stored.Title);
    }

    [Theory]
    [InlineData("no-baseline")]
    [InlineData("stale-status")]
    [InlineData("stale-version")]
    [InlineData("direct-termination")]
    [InlineData("concurrent-termination")]
    public async Task ClientCardEdit_RejectsInvalidOrStaleRequestBeforeWriting(string reason)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var input = new ClientCardContractRequest
        {
            Number = "CT-STALE",
            Title = "Сохранённый",
            Date = new DateTime(2026, 4, 1),
            BillingMode = ContractBillingMode.Actual,
            Status = ContractStatus.Concluded,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(input, default)).Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        var version = dto.UpdatedAt ?? dto.CreatedAt;
        input.ClientCardBaseline = reason == "no-baseline" ? null : new()
        {
            Status = reason == "stale-status" ? ContractStatus.Draft : ContractStatus.Concluded,
            Version = reason == "stale-version" ? version.AddMinutes(-1) : version,
        };
        if (reason == "concurrent-termination")
        {
            // A second editor finished the workflow after this form opened.
            await db.Contracts.Where(row => row.Id == dto.Id).ExecuteUpdateAsync(update => update
                .SetProperty(row => row.Status, ContractStatus.Terminated)
                .SetProperty(row => row.TerminationTerms, "Новое соглашение")
                .SetProperty(row => row.UpdatedAt, version.AddMinutes(1)));
        }
        input.Title = "Устаревшая форма";
        input.Status = reason == "direct-termination" ? ContractStatus.Terminated : ContractStatus.Draft;
        var response = (await controller.UpdateFromClientCard(dto.Id, input, default)).Result;
        if (reason is "no-baseline" or "direct-termination") Assert.IsType<BadRequestObjectResult>(response);
        else Assert.IsType<ConflictObjectResult>(response);
        var stored = await db.Contracts.AsNoTracking().SingleAsync(row => row.Id == dto.Id);
        Assert.Equal("Сохранённый", stored.Title);
        Assert.Equal(reason == "concurrent-termination" ? ContractStatus.Terminated : ContractStatus.Concluded, stored.Status);
        Assert.Equal(reason == "concurrent-termination" ? "Новое соглашение" : null, stored.TerminationTerms);
    }

    [Fact]
    public async Task Terminate_StoresTermsAndUpdatesStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-TERM-1",
                Date = new DateTime(2026, 4, 21),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Concluded,
                Amount = 30_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var request = new TerminateContractRequest
        {
            ConfirmationDocumentId = await AddConfirmationAsync(db, createdDto.Id),
            ExpectedVersion = await ReadTerminationVersionAsync(controller, createdDto.Id),
            TerminationDate = new DateTime(2026, 5, 2, 21, 30, 0, DateTimeKind.Utc),
            Reason = "Соглашение сторон",
            Terms = "Услуги прекращаются с даты расторжения",
            FinancialTerms = "Без взаимных штрафов",
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, createdDto.Id, request);
        var actionResult = await controller.Terminate(createdDto.Id, request, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractStatus.Terminated, dto.Status);
        AssertLocalDate(dto.TerminationDate, 2026, 5, 2);
        Assert.Equal("Соглашение сторон", dto.TerminationReason);
        Assert.Equal("Услуги прекращаются с даты расторжения", dto.TerminationTerms);
        Assert.Equal("Без взаимных штрафов", dto.TerminationFinancialTerms);
        Assert.DoesNotContain("Z", JsonSerializer.Serialize(new { dto.TerminationDate }));

        db.ChangeTracker.Clear();
        var stored = await db.Contracts.AsNoTracking().SingleAsync(contract => contract.Id == createdDto.Id);
        Assert.Equal(ContractStatus.Terminated, stored.Status);
        AssertLocalDate(stored.TerminationDate, 2026, 5, 2);
        Assert.Equal("Услуги прекращаются с даты расторжения", stored.TerminationTerms);
    }

    [Fact]
    public async Task Cancel_AllowsDraftAndStoresReason()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-CANCEL-1",
                Date = new DateTime(2026, 4, 22),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 12_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.Cancel(
            createdDto.Id,
            new CancelContractRequest { Reason = "Ошибочно созданный договор" },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractStatus.Cancelled, dto.Status);
        AssertLocalDateKind(dto.CancelledAt);
        Assert.Equal("Ошибочно созданный договор", dto.CancelledReason);
        Assert.DoesNotContain("Z", JsonSerializer.Serialize(new { dto.CancelledAt }));

        db.ChangeTracker.Clear();
        var stored = await db.Contracts.AsNoTracking().SingleAsync(contract => contract.Id == createdDto.Id);
        Assert.Equal(ContractStatus.Cancelled, stored.Status);
        AssertLocalDateKind(stored.CancelledAt);
        Assert.Equal("Ошибочно созданный договор", stored.CancelledReason);
    }

    [Fact]
    public async Task Cancel_CancelsUnpaidInvoicesAndDeletesDraftActs()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var unpaidInvoice = await CreateInvoicePaymentAsync(db, "INV-CANCEL-UNPAID", new DateTime(2026, 4, 22), 14_000m);
        var paidInvoice = await CreateInvoicePaymentAsync(db, "INV-CANCEL-PAID", new DateTime(2026, 4, 22), 9_000m);
        paidInvoice.Status = PaymentStatus.Completed;
        paidInvoice.IsPaid = true;
        paidInvoice.PaidAmount = paidInvoice.Amount;
        paidInvoice.LastPaymentDate = paidInvoice.Date;
        await db.SaveChangesAsync();
        var draftAct = await CreateActAsync(db, unpaidInvoice.Id, new DateTime(2026, 4, 23), 5_000m);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-CANCEL-SIDE-1",
                Date = new DateTime(2026, 4, 22),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 23_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
                InvoiceIds = [unpaidInvoice.Id, paidInvoice.Id],
                ActIds = [draftAct.Id],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.Cancel(
            createdDto.Id,
            new CancelContractRequest { Reason = "Ошибочно созданный договор" },
            CancellationToken.None);

        Assert.IsType<OkObjectResult>(actionResult.Result);
        db.ChangeTracker.Clear();
        var storedUnpaidInvoice = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == unpaidInvoice.Id);
        var storedPaidInvoice = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == paidInvoice.Id);
        Assert.Equal(PaymentStatus.Cancelled, storedUnpaidInvoice.Status);
        Assert.Equal(InvoiceWorkflowStatus.Cancelled, storedUnpaidInvoice.InvoiceWorkflowStatus);
        Assert.Equal("Ошибочно созданный договор", storedUnpaidInvoice.InvoiceCancelledReason);
        Assert.Contains("аннулирован вместе с договором № CT-CANCEL-SIDE-1", storedUnpaidInvoice.SystemNotes);
        Assert.Equal(PaymentStatus.Completed, storedPaidInvoice.Status);
        Assert.False(await db.Acts.AsNoTracking().AnyAsync(act => act.Id == draftAct.Id));
    }

    [Fact]
    public async Task Cancel_ClearsInvoiceCaseLinksAndWritesHistory()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var clientCase = await CreateClientCaseAsync(db, client.Id);
        var invoice = await CreateInvoicePaymentAsync(db, "INV-CANCEL-CASE", new DateTime(2026, 4, 24), 17_000m);
        invoice.ClientCaseId = clientCase.Id;
        invoice.ClientCaseReference = "CASE-CANCEL-1";
        db.InvoiceClientCases.Add(new InvoiceClientCase
        {
            PaymentId = invoice.Id,
            ClientCaseId = clientCase.Id,
        });
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-CANCEL-CASE-1",
                Date = new DateTime(2026, 4, 24),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 17_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
                InvoiceIds = [invoice.Id],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.Cancel(
            createdDto.Id,
            new CancelContractRequest { Reason = "Ошибочно созданный договор" },
            CancellationToken.None);

        Assert.IsType<OkObjectResult>(actionResult.Result);
        db.ChangeTracker.Clear();
        var storedInvoice = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == invoice.Id);
        Assert.Null(storedInvoice.ClientCaseId);
        Assert.Null(storedInvoice.ClientCaseReference);
        Assert.False(await db.InvoiceClientCases.AsNoTracking().AnyAsync(link => link.PaymentId == invoice.Id));
        var contractHistory = await db.ObjectAuditEvents.AsNoTracking()
            .Where(item => item.ObjectType == "contract" && item.ObjectId == createdDto.Id && item.Action == "Updated")
            .ToListAsync();
        Assert.Contains(contractHistory, item => item.MetadataJson?.Contains("reason", StringComparison.OrdinalIgnoreCase) == true);
    }

    [Fact]
    public async Task Cancel_RejectsConcludedContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-CANCEL-2",
                Date = new DateTime(2026, 4, 23),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Concluded,
                Amount = 12_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.Cancel(
            createdDto.Id,
            new CancelContractRequest { Reason = "Нельзя аннулировать заключённый договор" },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(actionResult.Result);
        Assert.Contains("черновиков", Assert.IsType<string>(badRequest.Value));
    }

    [Theory]
    [InlineData("dual", 137)]
    [InlineData("same-amount", 274)]
    [InlineData("legacy", 137)]
    [InlineData("direct", 137)]
    public async Task ContractPrint_CountsPaymentIdentityOnceAcrossLinks(string path, int expected)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 6, 18);
        var contract = new Contract
        {
            Number = "TEST-PAYMENT-TOTAL",
            Date = date,
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var first = await CreateStandalonePaymentAsync(db, date, 137m);
        if (path != "legacy") first.ContractId = contract.Id;
        if (path != "direct")
        {
            var linked = path == "same-amount" ? await CreateStandalonePaymentAsync(db, date, 137m) : first;
            db.ContractPayments.Add(new ContractPayment { ContractId = contract.Id, PaymentId = linked.Id });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var details = await controller.GetById(contract.Id, CancellationToken.None);
        var dto = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(details.Result).Value);
        Assert.Equal((decimal)expected, dto.PaymentAmountTotal);
        Assert.Equal(path == "same-amount" ? 2 : 1, dto.PaymentIds.Count);
        db.ChangeTracker.Clear();
        var result = await controller.GetDocument(contract.Id, "html", null, CancellationToken.None);
        var html = System.Net.WebUtility.HtmlDecode(Assert.IsType<ContentResult>(result).Content);
        var loaded = db.Contracts.Local.Single(item => item.Id == contract.Id);
        var custom = ContractDocumentTemplateEngine.RenderHtml("{{contract.paymentTotal}}", loaded, null);
        var amount = $"{expected},00 ₽";
        Assert.Equal(amount, System.Net.WebUtility.HtmlDecode(custom));
        Assert.Contains($"Связанные оплаты</th><td>{amount}</td>", html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task GetDocument_ReturnsContractHtml()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var controller = new ContractsController(db, new NoopFormRequirementsService());

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-DOC-1",
                Date = new DateTime(2026, 5, 21),
                Title = "Юридическое сопровождение",
                Description = "Консультации и подготовка документов",
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.GetDocument(createdDto.Id, "html", templateKey: null, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(actionResult);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Договор № CT-DOC-1", content.Content);
        Assert.Contains("Юридическое сопровождение", content.Content);
        Assert.Contains("client@example.com", content.Content);
    }

    [Fact]
    public async Task SetSeller_SavesChoice_FreezesRequisitesOnExport_AndRejectsLaterChanges()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var company = new LegalEntity { ShortName = "ООО Продавец", Inn = "7707083893", Kpp = "770701001" };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();
        db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{company.Id}]" });
        db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.defaultMainCompanyId", Value = company.Id.ToString() });
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var created = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>((await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-SELLER-1",
                Date = new DateTime(2026, 5, 21),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 10_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None)).Result).Value);

        var foreign = await controller.SetSeller(created.Id, new DocumentSellerRequest { CompanyId = 999 }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(foreign.Result);

        var ok = await controller.SetSeller(created.Id, new DocumentSellerRequest { CompanyId = company.Id }, CancellationToken.None);
        Assert.IsType<OkObjectResult>(ok.Result);
        Assert.Equal(company.Id, (await db.Contracts.AsNoTracking().SingleAsync()).SellerCompanyId);

        await controller.GetDocument(created.Id, "html", templateKey: null, CancellationToken.None);
        Assert.Null((await db.Contracts.AsNoTracking().SingleAsync()).SellerSnapshotJson);

        await controller.GetDocument(created.Id, "word", templateKey: null, CancellationToken.None);
        var frozen = await db.Contracts.AsNoTracking().SingleAsync();
        Assert.NotNull(frozen.SellerSnapshotJson);
        Assert.Contains("770701001", frozen.SellerSnapshotJson);

        var locked = await controller.SetSeller(created.Id, new DocumentSellerRequest { CompanyId = null }, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(locked.Result);
    }

    [Fact]
    public async Task GetDocument_RequiresContractExportPermission()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var createResult = await CreateAdminController(db).Create(
            new UpsertContractRequest
            {
                Number = "CT-DOC-FORBID",
                Date = new DateTime(2026, 5, 21),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);
        var user = await CreateContractUserAsync(db, "contracts-doc-no-export", canCreate: true, canEdit: true, canDelete: true, canExport: false);
        var controller = CreateControllerForUser(db, user.Id);

        var actionResult = await controller.GetDocument(createdDto.Id, "html", templateKey: null, CancellationToken.None);

        Assert.IsType<ForbidResult>(actionResult);
    }

    [Fact]
    public async Task GetTerminationAgreement_RequiresContractExportPermission()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(db, "contracts-termination-no-export", canCreate: true, canEdit: true, canDelete: true, canExport: false);
        var controller = CreateControllerForUser(db, user.Id);

        var actionResult = await controller.GetTerminationAgreement(123_456, "html", CancellationToken.None);

        Assert.IsType<ForbidResult>(actionResult);
    }

    [Fact]
    public async Task GetDocument_ReturnsNotFoundForHiddenContract()
    {
        await using var db = await CreateContextAsync();
        var (contractId, current) = await CreateHiddenContractDocumentFixtureAsync(db, "doc");
        var controller = CreateControllerForUser(db, current.Id);

        var actionResult = await controller.GetDocument(contractId, "html", templateKey: null, CancellationToken.None);

        Assert.IsType<NotFoundResult>(actionResult);
    }

    [Fact]
    public async Task GetTerminationAgreement_ReturnsNotFoundForHiddenContract()
    {
        await using var db = await CreateContextAsync();
        var (contractId, current) = await CreateHiddenContractDocumentFixtureAsync(db, "termination", terminated: true);
        var controller = CreateControllerForUser(db, current.Id);

        var actionResult = await controller.GetTerminationAgreement(contractId, "html", CancellationToken.None);

        Assert.IsType<NotFoundResult>(actionResult);
    }

    [Fact]
    public async Task SendEmail_UsesClientEmailAndAttachesContractDocument()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var emailService = new CapturingEmailService();
        var controller = new ContractsController(db, new NoopFormRequirementsService(), emailService: emailService);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-MAIL-1",
                Date = new DateTime(2026, 5, 21),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.SendEmail(
            createdDto.Id,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult);
        Assert.True(GetAnonymousProperty<bool>(ok.Value!, "sent"));
        Assert.Equal("client@example.com", emailService.ToEmail);
        Assert.Equal("Договор № CT-MAIL-1", emailService.Subject);
        Assert.Equal("contract-CT-MAIL-1.doc", emailService.AttachmentFileName);
        Assert.Equal("application/msword", emailService.AttachmentContentType);
        Assert.Contains("Договор № CT-MAIL-1", Encoding.UTF8.GetString(emailService.AttachmentBytes!));
    }

    [Fact]
    public async Task SendEmail_RequiresContractExportPermission()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var createResult = await CreateAdminController(db).Create(
            new UpsertContractRequest
            {
                Number = "CT-MAIL-FORBID",
                Date = new DateTime(2026, 5, 21),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);
        var user = await CreateContractUserAsync(db, "contracts-no-export", canCreate: true, canEdit: true, canDelete: true, canExport: false);
        var emailService = new CapturingEmailService();
        var controller = CreateControllerForUser(db, user.Id, emailService);

        var actionResult = await controller.SendEmail(
            createdDto.Id,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(actionResult);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task SendEmail_ForbidsAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var createResult = await CreateAdminController(db).Create(
            new UpsertContractRequest
            {
                Number = "CT-MAIL-STALE-ADMIN",
                Date = new DateTime(2026, 5, 21),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);
        var user = await CreateContractUserAsync(db, "contracts-stale-admin-no-export", canCreate: true, canEdit: true, canDelete: true, canExport: false);
        var emailService = new CapturingEmailService();
        var controller = CreateControllerForUser(db, user.Id, emailService, includeAdminRoleClaim: true);

        var actionResult = await controller.SendEmail(
            createdDto.Id,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(actionResult);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task SendEmail_ReturnsNotFoundForHiddenContract()
    {
        await using var db = await CreateContextAsync();
        var (contractId, current) = await CreateHiddenContractDocumentFixtureAsync(db, "mail");
        var emailService = new CapturingEmailService();
        var controller = CreateControllerForUser(db, current.Id, emailService);

        var actionResult = await controller.SendEmail(
            contractId,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(actionResult);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task UploadDocumentToYandexDisk_UploadsContractDocumentAndWritesAudit()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var yandexDiskService = new CapturingYandexDiskService();
        var controller = CreateAdminController(db, yandexDiskService: yandexDiskService);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-YD-1",
                Date = new DateTime(2026, 5, 21),
                Title = "Сопровождение сделки",
                BillingMode = ContractBillingMode.Fixed,
                Amount = 45_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var actionResult = await controller.UploadDocumentToYandexDisk(
            createdDto.Id,
            "word",
            templateKey: null,
            overwrite: true,
            CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(actionResult.Value);
        Assert.True(result.Success);
        Assert.Equal("/CRM/contract-CT-YD-1.doc", result.Path);
        Assert.NotNull(yandexDiskService.Upload);
        Assert.Equal("contract", yandexDiskService.Upload.DocumentKind);
        Assert.Equal("Договор", yandexDiskService.Upload.DocumentType);
        Assert.Equal("CT-YD-1", yandexDiskService.Upload.DocumentNumber);
        Assert.Equal("Сопровождение сделки", yandexDiskService.Upload.DocumentTitle);
        Assert.Equal("Тестовый клиент", yandexDiskService.Upload.ClientName);
        Assert.Equal("contract-CT-YD-1.doc", yandexDiskService.Upload.OriginalFileName);
        Assert.Equal("application/msword", yandexDiskService.Upload.ContentType);
        Assert.True(yandexDiskService.Upload.OverwriteExisting);
        Assert.Contains("Договор № CT-YD-1", Encoding.UTF8.GetString(yandexDiskService.UploadBytes!));

        var audit = await db.ObjectAuditEvents.AsNoTracking().SingleAsync(item =>
            item.ObjectType == "contract"
            && item.ObjectId == createdDto.Id
            && item.Action == "YandexDiskUploaded");
        Assert.Equal("YandexDiskUploaded", audit.Action);
        Assert.Contains("отправлен на Яндекс.Диск", audit.Description);

        var syncState = await db.YandexDiskCrmSyncStates.AsNoTracking().SingleAsync(item =>
            item.DocumentKind == "contract"
            && item.ObjectType == "contract"
            && item.ObjectId == createdDto.Id);
        Assert.Equal(YandexDiskCrmSyncStatus.Success, syncState.Status);
        Assert.Equal("/CRM/contract-CT-YD-1.doc", syncState.YandexDiskPath);
        Assert.Equal("contract-CT-YD-1.doc", syncState.FileName);
        Assert.Equal(1, syncState.AttemptCount);
    }

    [Fact]
    public async Task UploadDocumentToYandexDisk_ReturnsNotFoundForHiddenContract()
    {
        await using var db = await CreateContextAsync();
        var (contractId, current) = await CreateHiddenContractDocumentFixtureAsync(db, "yandex", canCreateYandexDisk: true);
        var yandexDiskService = new CapturingYandexDiskService();
        var controller = CreateControllerForUser(db, current.Id, yandexDiskService: yandexDiskService);

        var actionResult = await controller.UploadDocumentToYandexDisk(
            contractId,
            "word",
            templateKey: null,
            overwrite: true,
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(actionResult.Result);
        Assert.Null(yandexDiskService.Upload);
    }

    [Fact]
    public async Task NumberingAndRulesSettings_ForbidAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(
            db,
            "contracts-stale-admin-settings",
            canCreate: true,
            canEdit: true,
            canDelete: true);
        var controller = CreateControllerForUser(db, user.Id, includeAdminRoleClaim: true);

        var numberingResult = await controller.UpsertNumberingSettings(
            new ContractNumberingSettingsRequest
            {
                StartNumber = 10,
                AllocationStrategy = "global",
                Template = "{NNN}",
            },
            CancellationToken.None);
        var rulesResult = await controller.UpsertRulesSettings(
            new ContractRulesSettingsRequest
            {
                AutoGenerateWhenEmpty = true,
                AllowManualNumberEdit = true,
                RequireSignedServiceActsOnTermination = false,
            },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(numberingResult.Result);
        Assert.IsType<ForbidResult>(rulesResult.Result);
        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task NumberingSettings_ForbidAdminClaimWhenUserIsMissingInDatabase()
    {
        await using var db = await CreateContextAsync();
        await CreateContractUserAsync(db, "contracts-existing-user", canCreate: true, canEdit: true, canDelete: true);
        var controller = CreateControllerForUser(db, 987654, includeAdminRoleClaim: true);

        var result = await controller.UpsertNumberingSettings(
            new ContractNumberingSettingsRequest
            {
                StartNumber = 10,
                AllocationStrategy = "global",
                Template = "{NNN}",
            },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task DocumentTemplateSettings_ForbidAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(
            db,
            "contracts-stale-admin-template",
            canCreate: true,
            canEdit: true,
            canDelete: true);
        var controller = CreateControllerForUser(db, user.Id, includeAdminRoleClaim: true);

        var actionResult = await controller.UpsertDocumentTemplateSettings(
            new InvoiceDocumentTemplateSettingsRequest
            {
                ActiveTemplateKey = "default",
                Templates =
                [
                    new InvoiceDocumentTemplateRequest
                    {
                        Key = "default",
                        Name = "Default",
                        Html = "<html><body>template</body></html>",
                    },
                ],
            },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(actionResult.Result);
        Assert.Empty(await db.SystemSettings.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task DocumentTemplateSettings_StoresCustomActiveTemplate()
    {
        await using var db = await CreateContextAsync();
        var controller = CreateAdminController(db);

        var request = new InvoiceDocumentTemplateSettingsRequest
        {
            ActiveTemplateKey = "custom-contract",
            IncludeWorkOrderReference = true,
            Templates =
            [
                new InvoiceDocumentTemplateRequest
                {
                    Key = "custom-contract",
                    Name = "Краткий договор",
                    Html = "<html><body>Шаблон {{contract.number}} / {{customer.name}}</body></html>",
                },
            ],
        };
        var actionResult = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var settings = Assert.IsType<InvoiceDocumentTemplateSettingsDto>(ok.Value);
        Assert.Equal("custom-contract", settings.ActiveTemplateKey);
        Assert.Contains(settings.Tokens, token => token.Key == "contract.number");
        Assert.True(settings.IncludeWorkOrderReference);
        request.IncludeWorkOrderReference = null;
        var legacySave = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);
        Assert.True(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(legacySave.Result).Value)
            .IncludeWorkOrderReference);

        var stored = await db.SystemSettings.AsNoTracking().SingleAsync(setting => setting.Key == "contracts.documentTemplates");
        Assert.Contains("custom-contract", stored.Value);

        var historyAction = await controller.GetDocumentTemplateHistory(CancellationToken.None);
        var historyOk = Assert.IsType<OkObjectResult>(historyAction.Result);
        var history = Assert.IsAssignableFrom<IReadOnlyList<DocumentTemplateVersionDto>>(historyOk.Value);
        Assert.Equal(2, history.Count);
        Assert.Equal("contract", history[0].DocumentType);
        var baseline = await controller.RestoreDocumentTemplateVersion(history.Single(row => row.Revision == 1).Id, CancellationToken.None);
        Assert.False(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(baseline.Result).Value)
            .IncludeWorkOrderReference);
        var selected = await controller.RestoreDocumentTemplateVersion(history.Single(row => row.Revision == 2).Id, CancellationToken.None);
        Assert.True(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(selected.Result).Value)
            .IncludeWorkOrderReference);
        request.IncludeWorkOrderReference = false;
        var disabled = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);
        Assert.False(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(disabled.Result).Value)
            .IncludeWorkOrderReference);
    }

    [Fact]
    public async Task GetDocument_UsesConfiguredActiveTemplate()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-TPL-1",
                Date = new DateTime(2026, 5, 22),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 19_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        await controller.UpsertDocumentTemplateSettings(
            new InvoiceDocumentTemplateSettingsRequest
            {
                ActiveTemplateKey = "custom-contract",
                Templates =
                [
                    new InvoiceDocumentTemplateRequest
                    {
                        Key = "custom-contract",
                        Name = "Краткий договор",
                        Html = "<html><body>Кастомный договор {{contract.number}} для {{customer.name}}</body></html>",
                    },
                ],
            },
            CancellationToken.None);

        var actionResult = await controller.GetDocument(createdDto.Id, "html", null, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(actionResult);
        Assert.Contains("Кастомный договор CT-TPL-1", content.Content);
        Assert.Contains("Тестовый клиент", content.Content);
    }

    [Fact]
    public async Task GetTerminationAgreement_ReturnsAgreementForTerminatedContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-TERM-1",
                Date = new DateTime(2026, 5, 1),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 42_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var request = new TerminateContractRequest
        {
            ConfirmationDocumentId = await AddConfirmationAsync(db, createdDto.Id),
            ExpectedVersion = await ReadTerminationVersionAsync(controller, createdDto.Id),
            TerminationDate = new DateTime(2026, 5, 22),
            Terms = "Стороны прекращают обязательства по соглашению.",
            Reason = "Соглашение сторон",
            FinancialTerms = "Возвратов и штрафов нет.",
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, createdDto.Id, request);
        Assert.IsType<OkObjectResult>((await controller.Terminate(createdDto.Id, request, CancellationToken.None)).Result);

        var actionResult = await controller.GetTerminationAgreement(createdDto.Id, "html", CancellationToken.None);

        var content = Assert.IsType<ContentResult>(actionResult);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Соглашение о расторжении договора № CT-TERM-1", content.Content);
        Assert.Contains("Стороны прекращают обязательства", content.Content);
        Assert.Contains("Возвратов и штрафов нет", content.Content);
    }

    [Fact]
    public async Task Terminate_RequiresFinancialTerms_WhenContractHasUnpaidInvoices()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-UNPAID-1", new DateTime(2026, 5, 10), 15_000m);
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-UNPAID-1",
                Date = new DateTime(2026, 5, 1),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 15_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
                InvoiceIds = [invoicePayment.Id],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var checkResult = await controller.GetTerminationCheck(createdDto.Id, CancellationToken.None);
        var checkOk = Assert.IsType<OkObjectResult>(checkResult.Result);
        var check = Assert.IsType<ContractTerminationCheckDto>(checkOk.Value);
        Assert.True(check.HasUnpaidInvoices);
        Assert.Equal(1, check.UnpaidInvoiceCount);
        Assert.Equal(15_000m, check.UnpaidInvoiceAmount);

        var terminateResult = await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                ExpectedVersion = check.Version,
                TerminationDate = new DateTime(2026, 5, 22),
                Terms = "Расторжение по соглашению сторон.",
                Reason = "Соглашение сторон",
            },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(terminateResult.Result);
        Assert.Contains("неоплаченные счета", Assert.IsType<string>(badRequest.Value));
    }

    [Theory]
    [InlineData(ContractTerminationConfirmationRequest.Sent)]
    [InlineData(ContractTerminationConfirmationRequest.Unavailable)]
    [InlineData(ContractTerminationConfirmationRequest.Uncertain)]
    public async Task RequestTerminationConfirmation_TracksMailOutcomeAndDoesNotRepeatAnUncertainSend(string outcome)
    {
        await using var db = await CreateContextAsync();
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var client = await CreateClientAsync(db, "termination-client@example.test");
        var contract = new Contract
        {
            Number = "SYN-REQUEST",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Add(contract);
        await db.SaveChangesAsync();
        var caseItem = await CreateClientCaseAsync(db, client.Id);
        var unrelatedClient = await CreateClientAsync(db, "different@example.test");
        var unrelated = await CreateClientCaseAsync(db, unrelatedClient.Id);
        db.ClientCaseContracts.Add(new ClientCaseContract { ContractId = contract.Id, ClientCaseId = unrelated.Id });
        db.ClientCaseWorkOrders.Add(new ClientCaseWorkOrder { ClientCaseId = caseItem.Id, Title = "Предварительный расчёт" });
        await db.SaveChangesAsync();
        var mail = new CapturingEmailService { OperationalOutcome = outcome };
        var controller = CreateAdminController(db, emailService: mail);
        var cases = new CasesV2Controller(db) { ControllerContext = controller.ControllerContext };
        var date = new DateTime(2026, 6, 2);
        Assert.IsType<BadRequestObjectResult>((await controller.GetTerminationConfirmationPreview(contract.Id, unrelated.Id, date, default)).Result);
        var preview = Assert.IsType<ContractTerminationConfirmationPreviewDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetTerminationConfirmationPreview(contract.Id, caseItem.Id, date, default)).Result).Value);
        Assert.Equal("termination-client@example.test", preview.Recipient);
        Assert.Contains("02.06.2026", preview.Body);
        var review = await ReadTerminationCheckAsync(controller, contract.Id);
        var request = new RequestContractTerminationConfirmation
        {
            CaseId = caseItem.Id,
            TerminationDate = date,
            Terms = "Условия черновика",
            ReviewedVersion = review.Version,
            PreviewVersion = "wrong-preview-version",
        };
        Assert.IsType<ConflictObjectResult>((await controller.RequestTerminationConfirmation(contract.Id, request, default)).Result);
        Assert.Empty(await db.ContractTerminationConfirmationRequests.AsNoTracking().ToArrayAsync());
        Assert.Equal(0, mail.OperationalCalls);

        request.PreviewVersion = preview.Version;
        var sent = Assert.IsType<ContractTerminationConfirmationRequestDto>(Assert.IsType<OkObjectResult>(
            (await controller.RequestTerminationConfirmation(contract.Id, request, default)).Result).Value);
        Assert.Equal(outcome, sent.DeliveryState);
        Assert.Equal(1, mail.OperationalCalls);
        Assert.Equal(preview.Recipient, mail.ToEmail);
        Assert.Equal(preview.Body, mail.Body);
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(task.Id, sent.TaskId);
        Assert.Equal(caseItem.Id, task.ClientCaseId);
        Assert.Equal(1, task.AssigneeUserId);
        Assert.Equal(TaskClientBillingClassification.Internal, task.ClientBillingClassification);
        var requested = CalendarTimeZoneHelper.ToUserLocal(sent.RequestedAtUtc, CalendarTimeZoneHelper.ResolveTimeZone(null));
        var due = CalendarTimeZoneHelper.ToUserLocal(sent.ReplyDueAtUtc, CalendarTimeZoneHelper.ResolveTimeZone(null));
        var workingDays = Enumerable.Range(1, (due.Date - requested.Date).Days)
            .Count(offset => !ProceduralDeadlineCalculator.IsRussianNonWorkingDay(requested.Date.AddDays(offset)));
        Assert.Equal(3, workingDays);

        var waiting = outcome != ContractTerminationConfirmationRequest.Unavailable;
        Assert.Equal(waiting, sent.Waiting);
        Assert.Equal(waiting ? "new" : "cancelled", task.Status);
        var service = new CasesV2Controller.UpsertClientCaseWorkOrderItemRequest { ServiceName = "Новая услуга", Quantity = 1, UnitPrice = 1000m };
        var amendment = await cases.AddWorkOrderItem(caseItem.Id, service, default);
        var draft = (await ReadTerminationCheckAsync(controller, contract.Id)).Draft!;
        Assert.Equal(sent.Id, draft.ConfirmationRequest!.Id);
        if (waiting)
        {
            Assert.IsType<ConflictObjectResult>(amendment.Result);
            Assert.False(await db.ClientCaseWorkOrderItems.AsNoTracking().AnyAsync());
            var repeated = Assert.IsType<ContractTerminationConfirmationRequestDto>(Assert.IsType<OkObjectResult>(
                (await controller.RequestTerminationConfirmation(contract.Id, request, default)).Result).Value);
            Assert.Equal(sent.Id, repeated.Id);
            Assert.Equal(1, mail.OperationalCalls);

            var evidence = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
            var resumed = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
                (await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
                {
                    DraftId = draft.Id,
                    DraftVersion = draft.Version,
                    Terms = draft.Terms,
                    TerminationDate = draft.TerminationDate,
                    ConfirmationDocumentId = evidence.Id,
                }, default)).Result).Value);
            Assert.False(resumed.ConfirmationRequest!.Waiting);
            Assert.Equal("done", (await db.TaskJournalItems.AsNoTracking().SingleAsync()).Status);
            amendment = await cases.AddWorkOrderItem(caseItem.Id, service, default);
        }
        Assert.IsType<OkObjectResult>(amendment.Result);
        Assert.Equal(service.ServiceName, (await db.ClientCaseWorkOrderItems.AsNoTracking().SingleAsync()).ServiceName);
    }

    [Fact]
    public async Task Termination_WrittenEvidenceMustBeReadableFromAnEligibleCaseAndPersistsItsVersion()
    {
        await using var db = await CreateContextAsync();
        var party = await CreateClientAsync(db);
        var contract = new Contract
        {
            Number = "SYN-EVIDENCE",
            Date = new DateTime(2026, 6, 1),
            Status = ContractStatus.Concluded,
            ClientContracts = [new ClientContract { ClientId = party.Id }],
        };
        var other = new Contract { Number = "SYN-OTHER", Date = new DateTime(2026, 6, 1), Status = ContractStatus.Concluded };
        db.AddRange(contract, other);
        await db.SaveChangesAsync();
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var valid = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var unrelated = await TerminationEvidenceTestData.AddDocumentAsync(db, other.Id);
        var missing = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id, available: false);
        var controller = CreateAdminController(db);
        var options = Assert.IsType<ContractTerminationCasesDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetTerminationCases(contract.Id, search: null)).Result).Value);
        Assert.Contains(options.Items, row => row.Id == valid.ClientCaseId && row.CanUpload);
        Assert.DoesNotContain(options.Items, row => row.Id == unrelated.ClientCaseId);
        var preview = await ReadTerminationCheckAsync(controller, contract.Id);
        var draftAction = await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            Terms = "Условия с подтверждением",
            ConfirmationDocumentId = valid.Id,
        }, default);
        var saved = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(draftAction.Result).Value);
        Assert.Equal(valid.Id, saved.Confirmation?.Id);
        Assert.Equal(2, saved.Confirmation?.Version);

        var request = new TerminateContractRequest
        {
            ExpectedVersion = preview.Version,
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            TerminationDate = new DateTime(2026, 6, 2),
            Terms = "Условия с подтверждением",
        };
        foreach (int? invalid in new int?[] { null, unrelated.Id, missing.Id })
        {
            request.ConfirmationDocumentId = invalid;
            Assert.IsType<BadRequestObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        }
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id)).Status);
        Assert.Null((await db.ContractTerminationProcesses.AsNoTracking().SingleAsync()).CompletedAtUtc);
        var fresh = await ReadTerminationCheckAsync(CreateAdminController(db), contract.Id);
        Assert.Equal(valid.ClientCaseId, fresh.Draft?.Confirmation?.CaseId);
        request.ConfirmationDocumentId = valid.Id;
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);
        Assert.IsType<OkObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        var completed = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync();
        Assert.Equal(valid.Id, completed.ConfirmationDocumentId);
        Assert.Equal(valid.ClientCaseId, completed.ConfirmationCaseId);
        Assert.Equal(valid.Version, completed.ConfirmationDocumentVersion);
        Assert.NotNull(completed.CompletedAtUtc);
    }

    [Fact]
    public async Task TerminationDraft_ResumesPersistedConditionsAndCommitsOnlyItsCurrentVersion()
    {
        await using var db = await CreateContextAsync();
        var initiator = await CreateContractUserAsync(db, "termination-initiator", true, true, true);
        var colleague = await CreateContractUserAsync(db, "termination-colleague", true, true, true);
        var reader = await CreateContractUserAsync(db, "termination-reader", false, false, false);
        var party = await CreateClientAsync(db);
        var contract = new Contract
        {
            Number = "CT-PERSIST-DRAFT",
            ClientContracts = [new ClientContract { ClientId = party.Id }],
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var initiatingController = CreateControllerForUser(db, initiator.Id);
        var preview = await ReadTerminationCheckAsync(initiatingController, contract.Id);
        Assert.Null(preview.Draft);
        var savedAction = await initiatingController.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            ReviewedVersion = preview.Version,
            Terms = "Частично заполненные условия",
            TerminationDate = new DateTime(2026, 6, 2),
        }, default);
        var saved = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(savedAction.Result).Value);
        Assert.False(saved.NeedsReview);
        Assert.Equal("Conditions", saved.Step);
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);

        db.ChangeTracker.Clear();
        var freshController = CreateControllerForUser(db, colleague.Id);
        var resumed = await ReadTerminationCheckAsync(freshController, contract.Id);
        Assert.NotNull(resumed.Draft);
        Assert.Equal(saved.Id, resumed.Draft.Id);
        Assert.Equal(saved.Version, resumed.Draft.Version);
        Assert.Equal("Частично заполненные условия", resumed.Draft.Terms);
        AssertLocalDate(resumed.Draft.TerminationDate, 2026, 6, 2);
        Assert.False(resumed.Draft.NeedsReview);
        var readonlyController = CreateControllerForUser(db, reader.Id);
        Assert.IsType<ForbidResult>((await readonlyController.GetTerminationCheck(contract.Id, default)).Result);
        Assert.IsType<ForbidResult>((await readonlyController.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            Terms = "Изменение без прав",
        }, default)).Result);

        var wrongActor = await freshController.Terminate(contract.Id, new TerminateContractRequest
        {
            ExpectedVersion = preview.Version,
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            TerminationDate = new DateTime(2026, 6, 2),
            Terms = "Проверка чужой версии",
        }, default);
        Assert.IsType<ConflictObjectResult>(wrongActor.Result);

        var editRequest = new SaveContractTerminationDraftRequest
        {
            ReviewedVersion = resumed.Version,
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            Terms = "Согласованные условия коллеги",
            TerminationDate = new DateTime(2026, 6, 2),
        };
        var updated = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
            (await freshController.SaveTerminationDraft(contract.Id, editRequest, default)).Result).Value);
        Assert.Equal(saved.Id, updated.Id);
        Assert.NotEqual(saved.Version, updated.Version);
        editRequest.Terms = "Устаревшая правка другой вкладки";
        Assert.IsType<ConflictObjectResult>((await freshController.SaveTerminationDraft(contract.Id, editRequest, default)).Result);

        var current = await ReadTerminationCheckAsync(freshController, contract.Id);
        var finish = new TerminateContractRequest
        {
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            ExpectedVersion = current.Version,
            TerminationDate = new DateTime(2026, 6, 2),
            Terms = "Согласованные условия коллеги",
        };
        Assert.IsType<ConflictObjectResult>((await freshController.Terminate(contract.Id, finish, default)).Result);
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
        finish.DraftVersion = updated.Version;
        finish.ConfirmationDocumentId = await AddConfirmationAsync(db, contract.Id, colleague.Id);
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, freshController, contract.Id, finish);
        Assert.IsType<OkObjectResult>((await freshController.Terminate(contract.Id, finish, default)).Result);
        Assert.Equal(ContractStatus.Terminated, (await db.Contracts.AsNoTracking().SingleAsync()).Status);
        var process = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync();
        Assert.Equal(saved.Id, process.Id);
        Assert.NotNull(process.CompletedAtUtc);
        Assert.Equal(initiator.Id, process.InitiatedByUserId);
        Assert.Equal(colleague.Id, process.UpdatedByUserId);
        Assert.Equal("Согласованные условия коллеги", process.Terms);
        Assert.Null((await ReadTerminationCheckAsync(freshController, contract.Id)).Draft);
    }

    [Fact]
    public async Task TerminationDraft_ReopeningAfterAccountChangesRequiresNewReview()
    {
        await using var db = await CreateContextAsync();
        var contract = new Contract { Number = "CT-DRAFT-FINANCE", Date = new DateTime(2026, 5, 1), Status = ContractStatus.Concluded };
        var invoice = await CreateInvoicePaymentAsync(db, "INV-DRAFT-FINANCE", new DateTime(2026, 5, 10), 12_500m);
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        db.ContractInvoices.Add(new ContractInvoice { ContractId = contract.Id, InvoiceId = invoice.Id });
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);

        var preview = await ReadTerminationCheckAsync(controller, contract.Id);
        var draftAction = await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            ReviewedVersion = preview.Version,
            FinancialTerms = "Оплатить остаток отдельно",
        }, default);
        var saved = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(draftAction.Result).Value);
        Assert.False(saved.NeedsReview);
        var invoiceToUpdate = await db.Payments.SingleAsync(item => item.Id == invoice.Id);
        invoiceToUpdate.Amount = 14000m;
        await db.SaveChangesAsync();
        var reopened = await ReadTerminationCheckAsync(CreateAdminController(db), contract.Id);
        Assert.NotNull(reopened.Draft);
        Assert.True(reopened.Draft.NeedsReview);
        Assert.Equal(14000m, reopened.UnpaidInvoiceAmount);
        Assert.Equal("Оплатить остаток отдельно", reopened.Draft.FinancialTerms);

        var stored = await db.ContractTerminationProcesses.AsNoTracking().SingleAsync();
        using var snapshot = JsonDocument.Parse(stored.SourceSnapshotJson);
        var debt = Assert.Single(snapshot.RootElement.GetProperty("Debts").EnumerateArray());
        Assert.Equal(invoice.Id, debt.GetProperty("PaymentId").GetInt32());
        Assert.Equal("12500", debt.GetProperty("Amount").GetString());
    }

    [Fact]
    public async Task Terminate_RejectsRedistributedDebtEvenWhenCountAndTotalStayTheSame()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var first = await CreateInvoicePaymentAsync(db, "INV-REVIEW-1", new DateTime(2026, 5, 10), 10_000m);
        var second = await CreateInvoicePaymentAsync(db, "INV-REVIEW-2", new DateTime(2026, 5, 11), 20_000m);
        var controller = CreateAdminController(db);
        var create = await controller.Create(new UpsertContractRequest
        {
            Number = "CT-REVIEW-DEBT",
            Date = new DateTime(2026, 5, 1),
            BillingMode = ContractBillingMode.Fixed,
            Status = ContractStatus.Concluded,
            Amount = 30_000m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = [first.Id, second.Id],
        }, default);
        var contract = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var reviewed = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.Equal(2, reviewed.UnpaidInvoiceCount);
        Assert.Equal(30_000m, reviewed.UnpaidInvoiceAmount);

        var liveInvoices = await db.Payments.Where(item => item.Id == first.Id || item.Id == second.Id).ToArrayAsync();
        foreach (var invoice in liveInvoices) invoice.Amount += invoice.Id == first.Id ? 1000m : -1000m;
        await db.SaveChangesAsync();

        var current = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.Equal(reviewed.UnpaidInvoiceCount, current.UnpaidInvoiceCount);
        Assert.Equal(reviewed.UnpaidInvoiceAmount, current.UnpaidInvoiceAmount);
        var request = new TerminateContractRequest
        {
            ExpectedVersion = reviewed.Version,
            TerminationDate = new DateTime(2026, 6, 1),
            Terms = "Расторжение по соглашению",
            FinancialTerms = "Остаток оплачивается отдельно",
        };
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        var unchanged = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id);
        Assert.Equal(ContractStatus.Concluded, unchanged.Status);
        Assert.Null(unchanged.TerminationDate);

        request.ExpectedVersion = current.Version;
        request.ConfirmationDocumentId = await AddConfirmationAsync(db, contract.Id);
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);
        Assert.IsType<OkObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        request.Terms = "Повтор не должен переписать условия";
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        Assert.Equal("Расторжение по соглашению",
            (await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id)).TerminationTerms);
    }

    [Fact]
    public async Task GetTerminationCheck_WithoutAccountsPermissionMasksAmountsButStillRequiresFinancialTerms()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(db, "termination-no-accounts", true, true, true);
        var client = await CreateClientAsync(db);
        client.ResponsibleUserId = user.Id;
        var invoice = await CreateInvoicePaymentAsync(db, "INV-REVIEW-HIDDEN", new DateTime(2026, 5, 10), 10_000m);
        var admin = CreateAdminController(db);
        var create = await admin.Create(new UpsertContractRequest
        {
            Number = "CT-REVIEW-HIDDEN",
            Date = new DateTime(2026, 5, 1),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 10_000m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = [invoice.Id],
        }, default);
        var contract = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(create.Result).Value);
        var controller = CreateControllerForUser(db, user.Id);
        var preview = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.True(preview.HasUnpaidInvoices);
        Assert.Null(preview.UnpaidInvoiceCount);
        Assert.Null(preview.UnpaidInvoiceAmount);
        Assert.Null(preview.Invoices);
        Assert.False(preview.CanEditInstallmentDecisions);
        Assert.False(string.IsNullOrWhiteSpace(preview.Version));
        Assert.IsType<ForbidResult>((await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            ReviewedVersion = preview.Version,
            InstallmentDecisions = [],
        }, default)).Result);
        var result = await controller.Terminate(contract.Id, new TerminateContractRequest
        {
            ExpectedVersion = preview.Version,
            TerminationDate = new DateTime(2026, 6, 1),
            Terms = "Соглашение",
        }, default);
        Assert.Contains("Заполните финансовые условия",
            Assert.IsType<string>(Assert.IsType<BadRequestObjectResult>(result.Result).Value));
    }

    [Theory]
    [InlineData(false, 600, 0, false)]
    [InlineData(true, 600, 0, false)]
    [InlineData(false, 200, 400, false)]
    [InlineData(true, 200, 400, false)]
    [InlineData(false, 600, 0, true)]
    [InlineData(true, 200, 400, true)]
    public async Task GetTerminationCheck_AfterUnpaidInstallmentCancellation_PreservesReceivedMoneyAndUsesRemainingDebt(
        bool canonicalContractLink,
        int receivedAmount,
        int expectedDebt,
        bool legacyMissingInstallmentOwner)
    {
        await using var db = await CreateContextAsync();
        var user = await CreateContractUserAsync(db, "termination-installments", true, true, true);
        user.Role!.Name = "admin";
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoicePaymentAsync(db, "INV-TERMINATION-INSTALLMENTS", new DateTime(2026, 6, 1), 1_000m);
        invoice.ClientId = client.Id;
        var contract = new Contract
        {
            Number = "CT-TERMINATION-INSTALLMENTS",
            Date = invoice.Date,
            Status = ContractStatus.Concluded,
            BillingMode = ContractBillingMode.Fixed,
            Amount = invoice.Amount,
            ClientContracts = [new ClientContract { ClientId = client.Id }],
        };
        db.Contracts.Add(contract);
        var receivedInstallment = new Payment
        {
            InvoiceId = invoice.InvoiceId,
            ClientId = legacyMissingInstallmentOwner ? null : client.Id,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 600m,
            PaidAmount = receivedAmount,
            Status = receivedAmount == 600 ? PaymentStatus.Completed : PaymentStatus.Processing,
            IsPaid = receivedAmount == 600,
            Date = invoice.Date,
            PaidDate = invoice.Date,
            LastPaymentDate = invoice.Date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var unpaidInstallment = new Payment
        {
            InvoiceId = invoice.InvoiceId,
            ClientId = legacyMissingInstallmentOwner ? null : client.Id,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 400m,
            Status = PaymentStatus.Pending,
            Date = invoice.Date.AddMonths(1),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        db.Payments.AddRange(receivedInstallment, unpaidInstallment);
        await db.SaveChangesAsync();
        if (canonicalContractLink)
        {
            invoice.ContractId = contract.Id;
        }
        else
        {
            db.ContractInvoices.Add(new ContractInvoice { ContractId = contract.Id, InvoiceId = invoice.Id });
        }
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db, actorUserId: user.Id);
        var invoicesController = new InvoicesController(db, new CapturingEmailService(), new NoopFormRequirementsService())
        {
            ControllerContext = controller.ControllerContext,
        };

        var cancellation = await invoicesController.Cancel(invoice.Id, new CancelInvoiceRequest
        {
            Reason = "Сохранить полученную оплату и отменить неоплаченные взносы",
            CancellationScope = InvoiceCancellationScope.UnpaidInstallmentsOnly,
        }, CancellationToken.None);
        var cancelledInvoice = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(cancellation.Result).Value);
        Assert.Equal((decimal)expectedDebt, cancelledInvoice.OutstandingAmount);
        db.ChangeTracker.Clear();

        var checkAction = await controller.GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(checkAction.Result).Value);
        Assert.Equal(expectedDebt > 0, check.HasUnpaidInvoices);
        Assert.Equal(expectedDebt > 0 ? 1 : 0, check.UnpaidInvoiceCount);
        Assert.Equal((decimal)expectedDebt, check.UnpaidInvoiceAmount);

        var request = new TerminateContractRequest
        {
            ExpectedVersion = check.Version,
            ConfirmationDocumentId = expectedDebt == 0 ? await AddConfirmationAsync(db, contract.Id, user.Id) : null,
            TerminationDate = new DateTime(2026, 7, 1),
            Terms = "Стороны прекращают обязательства",
            Reason = "Соглашение сторон",
        };
        if (expectedDebt == 0)
        {
            await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, contract.Id, request);
            var cancelledAt = await db.Payments.AsNoTracking().Where(item => item.Id == unpaidInstallment.Id)
                .Select(item => item.InvoiceCancelledAt).SingleAsync();
            Assert.NotNull(cancelledAt);
            var cancellationDay = DateOnly.FromDateTime(cancelledAt.Value);
            var reconciliation = Assert.IsType<ContractTerminationReconciliationDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetTerminationReconciliation(contract.Id, cancellationDay, default)).Result).Value);
            var cancellationRow = Assert.Single(reconciliation.Rows, row => row.Kind == "adjustment");
            Assert.Equal(cancellationDay, cancellationRow.Date);
            Assert.Equal(-400m, cancellationRow.Debit);
        }
        var termination = await controller.Terminate(contract.Id, request, CancellationToken.None);
        if (expectedDebt == 0)
        {
            Assert.IsType<OkObjectResult>(termination.Result);
        }
        else
        {
            Assert.IsType<BadRequestObjectResult>(termination.Result);
        }

        var storedReceived = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == receivedInstallment.Id);
        Assert.Equal((decimal)receivedAmount, storedReceived.PaidAmount);
        Assert.Equal(600m, storedReceived.Amount);
        Assert.Equal(receivedInstallment.PaidDate, storedReceived.PaidDate);
        Assert.Equal(PaymentStatus.Cancelled,
            (await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == unpaidInstallment.Id)).Status);
        Assert.Empty(await db.ClientBalanceTransactions.ToListAsync());
    }

    [Fact]
    public async Task GetTerminationCheck_WithActivePartiallyPaidInstallments_PreservesTheirOutstandingDebt()
    {
        await using var db = await CreateContextAsync();
        var invoice = await CreateInvoicePaymentAsync(db, "INV-TERMINATION-ACTIVE", new DateTime(2026, 6, 1), 1_000m);
        invoice.PaidAmount = 200m;
        invoice.Status = PaymentStatus.Processing;
        var contract = new Contract
        {
            Number = "CT-TERMINATION-ACTIVE",
            Date = invoice.Date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = invoice.Amount,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
        };
        db.Contracts.Add(contract);
        db.Payments.AddRange(new Payment
        {
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 600m,
            PaidAmount = 200m,
            Status = PaymentStatus.Processing,
            Date = invoice.Date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        }, new Payment
        {
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 400m,
            Status = PaymentStatus.Pending,
            Date = invoice.Date.AddMonths(1),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateAdminController(db);
        var check = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.True(check.HasUnpaidInvoices);
        Assert.Equal(1, check.UnpaidInvoiceCount);
        Assert.Equal(800m, check.UnpaidInvoiceAmount);
        var summary = Assert.Single(check.Invoices!);
        Assert.Equal("INV-TERMINATION-ACTIVE", summary.Number);
        Assert.Equal(1_000m, summary.Amount);
        Assert.Equal(200m, summary.PaidAmount);
        Assert.Equal(800m, summary.OutstandingAmount);
        Assert.False(summary.NeedsVerification);
        Assert.Collection(summary.Installments,
            item =>
            {
                Assert.Equal(600m, item.Amount);
                Assert.Equal(200m, item.PaidAmount);
                Assert.Equal(400m, item.OutstandingAmount);
            }, item =>
            {
                Assert.Equal(invoice.Date.AddMonths(1), item.DueDate);
                Assert.Equal(400m, item.Amount);
                Assert.Equal(0m, item.PaidAmount);
            });

        var saved = await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
        {
            TerminationDate = invoice.Date.AddMonths(2),
            Terms = "Черновик сверки",
            ReviewedVersion = check.Version,
        }, default);
        Assert.False(Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(saved.Result).Value).NeedsReview);
        var next = await db.Payments.SingleAsync(payment => payment.Id == summary.Installments[1].PaymentId);
        next.PlannedDate = invoice.Date.AddMonths(1).AddDays(3);
        await db.SaveChangesAsync();
        var reread = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.Equal(check.UnpaidInvoiceAmount, reread.UnpaidInvoiceAmount);
        Assert.Equal(next.PlannedDate.Date, Assert.Single(reread.Invoices!).Installments[1].DueDate);
        Assert.True(reread.Draft!.NeedsReview);
    }

    [Fact]
    public async Task SaveTerminationDraft_RecordsSeparateInstallmentChoicesAndRequiresFreshReviewBeforeClosing()
    {
        await using var db = await CreateContextAsync();
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var date = new DateTime(2026, 6, 1);
        var first = await CreateInvoicePaymentAsync(db, "SYN-PLAN-1", date, 400m);
        var second = await CreateInvoicePaymentAsync(db, "SYN-PLAN-2", date, 300m);
        var other = await CreateInvoicePaymentAsync(db, "SYN-PLAN-OTHER", date, 200m);
        var contract = new Contract
        {
            Number = "SYN-PLAN",
            Date = date,
            Status = ContractStatus.Concluded,
            ContractInvoices = [new ContractInvoice { InvoiceId = first.Id }, new ContractInvoice { InvoiceId = second.Id }],
        };
        db.Add(contract);
        db.Payments.AddRange(new[] { first, second, other }.Select(invoice => new Payment
        {
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = invoice.Amount,
            Status = PaymentStatus.Pending,
            Date = date.AddDays(5),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        }));
        await db.SaveChangesAsync();
        var evidence = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var controller = CreateAdminController(db);
        var check = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.True(check.CanEditInstallmentDecisions);
        ContractTerminationInstallmentDecision cancel = new(first.Id, ContractTerminationInstallmentDecision.CancelRemaining);
        ContractTerminationInstallmentDecision suspend = new(second.Id, ContractTerminationInstallmentDecision.Suspend);
        var save = new SaveContractTerminationDraftRequest
        {
            ReviewedVersion = check.Version,
            Terms = "Закрытие после сверки",
            TerminationDate = date.AddMonths(1),
            FinancialTerms = "Остаток на сверке",
            InstallmentDecisions = [cancel, suspend with { PaymentId = other.Id }],
        };
        Assert.IsType<BadRequestObjectResult>((await controller.SaveTerminationDraft(contract.Id, save, default)).Result);
        save.InstallmentDecisions = [cancel, cancel];
        Assert.IsType<BadRequestObjectResult>((await controller.SaveTerminationDraft(contract.Id, save, default)).Result);
        Assert.Empty(await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync());

        save.InstallmentDecisions = [suspend, cancel];
        var saved = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
            (await controller.SaveTerminationDraft(contract.Id, save, default)).Result).Value);
        Assert.Equal(new[] { cancel, suspend }, saved.InstallmentDecisions);
        Assert.False(saved.InstallmentDecisionsNeedReview);
        var reopened = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.Equal(saved.InstallmentDecisions, reopened.Draft!.InstallmentDecisions);
        Assert.Equal(700m, reopened.UnpaidInvoiceAmount);
        Assert.All(await db.Payments.AsNoTracking().ToArrayAsync(), payment => Assert.Equal(PaymentStatus.Pending, payment.Status));

        var finish = await controller.Terminate(contract.Id, new TerminateContractRequest
        {
            ExpectedVersion = reopened.Version,
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            Terms = save.Terms,
            TerminationDate = save.TerminationDate!.Value,
            FinancialTerms = save.FinancialTerms,
            ConfirmationDocumentId = evidence.Id,
        }, default);
        Assert.Contains("оставшимся взносам", Assert.IsType<string>(Assert.IsType<BadRequestObjectResult>(finish.Result).Value));
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync()).Status);

        var installmentId = Assert.Single(Assert.Single(reopened.Invoices!, invoice => invoice.PaymentId == first.Id).Installments).PaymentId;
        var installment = await db.Payments.SingleAsync(item => item.Id == installmentId);
        installment.PlannedDate = date.AddDays(9);
        await db.SaveChangesAsync();
        save.DraftId = saved.Id;
        save.DraftVersion = saved.Version;
        Assert.IsType<ConflictObjectResult>((await controller.SaveTerminationDraft(contract.Id, save, default)).Result);
        var refreshed = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.True(refreshed.Draft!.InstallmentDecisionsNeedReview);
        Assert.Null(refreshed.Draft.InstallmentDecisions);

        save.ReviewedVersion = refreshed.Version;
        save.InstallmentDecisions = null;
        var termsOnly = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
            (await controller.SaveTerminationDraft(contract.Id, save, default)).Result).Value);
        Assert.True((await ReadTerminationCheckAsync(controller, contract.Id)).Draft!.InstallmentDecisionsNeedReview);
        save.DraftVersion = termsOnly.Version;
        save.InstallmentDecisions = [suspend, cancel with { Action = ContractTerminationInstallmentDecision.KeepActive }];
        var revised = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
            (await controller.SaveTerminationDraft(contract.Id, save, default)).Result).Value);
        Assert.False(revised.InstallmentDecisionsNeedReview);
        Assert.Equal(ContractTerminationInstallmentDecision.KeepActive, revised.InstallmentDecisions![0].Action);
    }

    [Fact]
    public async Task ChangeTerminationInstallmentSuspension_RequiresReviewedChoiceAndRecoversQueuedMaxSource()
    {
        await using var db = await CreateContextAsync();
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var date = new DateTime(2026, 6, 1);
        var invoice = await CreateInvoicePaymentAsync(db, "SYN-PAUSE", date, 400m);
        var installment = new Payment
        {
            Id = 134567,
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 400m,
            PaidAmount = 50m,
            Status = PaymentStatus.Overdue,
            Date = date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var contract = new Contract
        {
            Number = "SYN-PAUSE-CONTRACT",
            Date = date,
            Status = ContractStatus.Concluded,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
        };
        var other = new Contract
        {
            Number = "SYN-SHARED-INVOICE",
            Date = date,
            Status = ContractStatus.Concluded,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
        };
        var token = Guid.NewGuid().ToString("N");
        var source = $"payment-overdue:{installment.Id}:{token}:recipient:1";
        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(source))).ToLowerInvariant();
        var max = new MaxOutboxMessage
        {
            EventKey = $"sha256:{hash[..57]}",
            IdempotencyKey = hash,
            ProtectedText = "synthetic",
            Scenario = MaxMessengerScenarios.Notifications,
            RecipientUserId = 1,
            RecipientLink = new MaxRecipientLink { UserId = 1, LinkTokenHash = "synthetic", Status = MaxRecipientLinkStatuses.Verified },
        };
        db.AddRange(contract, other, installment, max);
        db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = 1,
            EventKey = source,
            Title = "Synthetic overdue installment",
            ObjectType = "payment",
            ObjectId = installment.Id,
            Type = UserNotificationTypes.PaymentChanged,
        });
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);
        var preview = await ReadTerminationCheckAsync(controller, contract.Id);
        var saved = Assert.IsType<ContractTerminationDraftDto>(Assert.IsType<OkObjectResult>(
            (await controller.SaveTerminationDraft(contract.Id, new SaveContractTerminationDraftRequest
            {
                Terms = "Возобновление возможно",
                TerminationDate = date.AddMonths(1),
                ReviewedVersion = preview.Version,
                InstallmentDecisions = [new(invoice.Id, ContractTerminationInstallmentDecision.Suspend)],
            }, default)).Result).Value);
        var request = new ChangeTerminationInstallmentSuspensionRequest
        {
            Suspended = true,
            DraftId = saved.Id,
            DraftVersion = saved.Version,
            ReviewedVersion = "stale",
        };
        Assert.IsType<ConflictObjectResult>((await controller.ChangeTerminationInstallmentSuspension(contract.Id, invoice.Id, request, default)).Result);
        request.ReviewedVersion = preview.Version;
        var pause = Assert.IsType<ContractTerminationScheduleStateDto>(Assert.IsType<OkObjectResult>(
            (await controller.ChangeTerminationInstallmentSuspension(contract.Id, invoice.Id, request, default)).Result).Value);
        var repeated = Assert.IsType<ContractTerminationScheduleStateDto>(Assert.IsType<OkObjectResult>(
            (await controller.ChangeTerminationInstallmentSuspension(contract.Id, invoice.Id, request, default)).Result).Value);
        Assert.Equal(pause.Suspension!.Id, repeated.Suspension!.Id);
        Assert.True(Assert.Single((await ReadTerminationCheckAsync(controller, contract.Id)).Invoices!).InstallmentSuspension!.CanResume);
        Assert.False(Assert.Single((await ReadTerminationCheckAsync(controller, other.Id)).Invoices!).InstallmentSuspension!.CanResume);
        Assert.IsType<ConflictObjectResult>(await controller.Delete(contract.Id, default));
        var newOwner = await CreateClientAsync(db);
        var reattach = BuildContractRequest(newOwner.Id, "SYN-CANNOT-MOVE-A-PAUSED-INVOICE");
        reattach.InvoiceIds = [invoice.Id];
        Assert.IsType<ConflictObjectResult>((await controller.Create(reattach, default)).Result);
        var queued = await db.MaxOutboxMessages.AsNoTracking().SingleAsync();
        Assert.Equal(installment.Id, queued.OverduePaymentId);
        Assert.Equal(token, queued.OverdueTransitionToken);

        request.Suspended = false;
        request.SuspensionId = pause.Suspension.Id;
        Assert.IsType<ConflictObjectResult>((await controller.ChangeTerminationInstallmentSuspension(other.Id, invoice.Id, request, default)).Result);
        // Actual ledger changes during a pause must not prevent resuming the exact held schedule.
        var payment = await db.Payments.SingleAsync(item => item.Id == installment.Id);
        payment.PlannedDate = date.AddDays(3);
        await db.SaveChangesAsync();
        var reopened = Assert.IsType<ContractTerminationScheduleStateDto>(Assert.IsType<OkObjectResult>(
            (await controller.ChangeTerminationInstallmentSuspension(contract.Id, invoice.Id, request, default)).Result).Value);
        Assert.Null(reopened.Suspension);
        Assert.NotNull(reopened.DraftVersion);
        Assert.IsType<OkObjectResult>((await controller.ChangeTerminationInstallmentSuspension(contract.Id, invoice.Id, request, default)).Result);
        var history = await db.InvoiceInstallmentSuspensions.AsNoTracking().SingleAsync();
        Assert.Equal(1, history.SuspendedByUserId);
        Assert.Equal(1, history.ResumedByUserId);
        Assert.NotNull(history.ResumedAtUtc);
        var current = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == installment.Id);
        Assert.Equal(400m, current.Amount);
        Assert.Equal(50m, current.PaidAmount);
        Assert.Equal(PaymentStatus.Overdue, current.Status);
        var finishedReview = await ReadTerminationCheckAsync(controller, contract.Id);
        Assert.Null(finishedReview.Draft!.InstallmentDecisions);
        Assert.Null(Assert.Single(finishedReview.Invoices!).InstallmentSuspension);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task TerminationSettlementPreview_SeparatesRecordedPaymentsAndReviewsScopedActs(bool hideActs, bool mixedPayments)
    {
        await using var db = await CreateContextAsync();
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, 1);
        var date = new DateTime(2026, 6, 1);
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoicePaymentAsync(db, "SYN-PREVIEW", date, 100_000m);
        invoice.ClientId = client.Id;
        var contract = new Contract
        {
            Number = "SYN-SETTLEMENT-PREVIEW",
            Date = date,
            Status = ContractStatus.Concluded,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
            ClientContracts = [new ClientContract { ClientId = client.Id }],
        };
        db.Add(contract);
        var first = Installment(40_000m, 40_000m, PaymentStatus.Completed, 0);
        var partial = Installment(30_000m, 10_000m, PaymentStatus.Processing, 1);
        var pending = Installment(20_000m, 0m, PaymentStatus.Pending, 2);
        var cancelled = Installment(10_000m, 0m, PaymentStatus.Cancelled, 3);
        db.AddRange(first, partial, pending, cancelled);
        if (mixedPayments)
        {
            var otherPayment = Installment(100m, 0m, PaymentStatus.Pending, 4);
            otherPayment.SystemNotes = string.Empty;
            db.Add(otherPayment);
        }
        await db.SaveChangesAsync();
        var signed = new Act
        {
            Number = "SYN-SIGNED",
            Date = date,
            Amount = 50_000m,
            ClientId = client.Id,
            InvoiceId = partial.Id,
            Status = ActStatus.Signed,
            SignedAt = date.AddDays(2),
        };
        var unlinked = new Act
        {
            Number = "SYN-UNLINKED",
            Date = date,
            Amount = 1_000m,
            ClientId = client.Id,
            ContractActs = [new ContractAct { ContractId = contract.Id }],
        };
        var unrelatedClient = await CreateClientAsync(db);
        var mislinked = new Act
        {
            Number = "SYN-OTHER-OWNER",
            Date = date,
            Amount = 90_000m,
            ClientId = unrelatedClient.Id,
            InvoiceId = invoice.Id,
        };
        db.AddRange(signed, unlinked, mislinked);
        await db.SaveChangesAsync();
        var correction = new Act
        {
            Number = "SYN-CORRECTION",
            Date = date.AddDays(3),
            Amount = 2_000m,
            ClientId = client.Id,
            OriginalActId = signed.Id,
        };
        db.Add(correction);
        await db.SaveChangesAsync();

        var controller = CreateAdminController(db);
        if (hideActs)
        {
            var staff = await CreateContractUserAsync(db, "preview-accounts-only", true, true, true);
            db.RolePermissions.Add(new RolePermission { RoleId = staff.RoleId, Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = DataVisibilityScope.All });
            await db.SaveChangesAsync();
            controller = CreateControllerForUser(db, staff.Id);
        }
        var reviewed = await ReadTerminationCheckAsync(controller, contract.Id);
        var request = new PreviewTerminationSettlementRequest { ReviewedVersion = reviewed.Version };
        Assert.IsType<NotFoundResult>((await controller.GetTerminationSettlementPreview(contract.Id, first.Id, request, default)).Result);
        var result = await controller.GetTerminationSettlementPreview(contract.Id, invoice.Id, request, default);
        var preview = Assert.IsType<ContractTerminationSettlementPreviewDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.True(preview.ActsNeedReview);
        if (hideActs)
        {
            Assert.Null(preview.Acts);
            Assert.False(preview.CanPostReversal);
            Assert.IsType<ForbidResult>((await controller.PostTerminationReversal(contract.Id, invoice.Id,
                new PostTerminationReversalRequest { PostingVersion = "direct-request", NoExternalClosingDocuments = true }, default)).Result);
        }
        else
        {
            var acts = Assert.IsAssignableFrom<IReadOnlyList<ContractTerminationClosingActDto>>(preview.Acts);
            Assert.Equal(3, acts.Count);
            var signedRow = Assert.Single(acts, act => act.Id == signed.Id);
            Assert.True(signedRow.LinkedToInvoice);
            Assert.True(signedRow.RequiresDocumentReview);
            Assert.Equal(ActWorkflowStatus.Signed, signedRow.WorkflowStatus);
            Assert.True(Assert.Single(acts, act => act.Id == correction.Id).LinkedToInvoice);
            Assert.True(Assert.Single(acts, act => act.Id == correction.Id).IsCorrection);
            Assert.False(Assert.Single(acts, act => act.Id == unlinked.Id).LinkedToInvoice);
            Assert.DoesNotContain(acts, act => act.Id == mislinked.Id);
        }
        if (mixedPayments)
        {
            Assert.Null(preview.Calculation);
            Assert.Contains("отдельной сверки", preview.CalculationIssue);
        }
        else
        {
            var calculation = Assert.IsType<ContractTerminationReversalPreviewDto>(preview.Calculation);
            Assert.Equal(100_000m, calculation.InvoiceAmount);
            Assert.Equal(90_000m, calculation.CurrentAccrual);
            Assert.Equal(-40_000m, calculation.Adjustment);
            Assert.Equal(50_000m, calculation.AdjustedAccrual);
            Assert.Equal(50_000m, calculation.RecordedPayments);
            Assert.Equal(0m, calculation.Balance);
            Assert.Equal([partial.Id, pending.Id], calculation.Items.Select(item => item.PaymentId));
            Assert.Equal(10_000m, calculation.Items[0].RecordedPayments);
            Assert.All(calculation.Items, item => Assert.Equal(-20_000m, item.Adjustment));
        }

        Assert.Equal(10_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == partial.Id)).PaidAmount);
        Assert.Equal(ActStatus.Signed, (await db.Acts.AsNoTracking().SingleAsync(item => item.Id == signed.Id)).Status);
        Assert.Empty(await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync());
        (await db.Payments.SingleAsync(item => item.Id == pending.Id)).PlannedDate = date.AddMonths(5);
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await controller.GetTerminationSettlementPreview(contract.Id, invoice.Id, request, default)).Result);

        Payment Installment(decimal amount, decimal paid, PaymentStatus status, int month) => new()
        {
            InvoiceId = invoice.InvoiceId,
            ClientId = client.Id,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = amount,
            PaidAmount = paid,
            Status = status,
            Date = date.AddMonths(month),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
    }

    [Theory]
    [InlineData("unpaid", 0, -10_000)]
    [InlineData("direct", 3_500, -6_500)]
    [InlineData("linked", 3_500, -6_500)]
    [InlineData("conflicting", null, null)]
    [InlineData("paid", null, null)]
    [InlineData("legacy", null, null)]
    public async Task TerminationSettlementPreview_UsesOnlySupportedOrdinaryInvoiceRemainder(
        string scenario, int? expectedRecordedPayments, int? expectedAdjustment)
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 6, 1);
        var invoice = await CreateInvoicePaymentAsync(db, "SYN-ORDINARY", date, 10_000m);
        var contract = new Contract
        {
            Number = "SYN-ORDINARY-TERMINATION",
            Date = date,
            Status = ContractStatus.Concluded,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
        };
        db.Add(contract);
        if (scenario == "legacy") invoice.Invoice = null;
        if (scenario is "direct" or "paid")
        {
            invoice.PaidAmount = scenario == "paid" ? 10_000m : 3_500m;
            invoice.Status = scenario == "paid" ? PaymentStatus.Completed : PaymentStatus.Processing;
        }
        Payment? linked = null;
        if (scenario is "linked" or "conflicting")
        {
            linked = new Payment
            {
                InvoiceId = invoice.InvoiceId,
                DocumentKind = DocumentKind.Payment,
                Type = PaymentType.Income,
                Amount = scenario == "linked" ? 3_500m : 9_000m,
                PaidAmount = 3_500m,
                Status = scenario == "linked" ? PaymentStatus.Completed : PaymentStatus.Processing,
                Date = date,
            };
            db.Add(linked);
        }
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);
        var reviewed = await ReadTerminationCheckAsync(controller, contract.Id);
        var request = new PreviewTerminationSettlementRequest { ReviewedVersion = reviewed.Version };
        var response = await controller.GetTerminationSettlementPreview(contract.Id, invoice.Id, request, default);
        var preview = Assert.IsType<ContractTerminationSettlementPreviewDto>(Assert.IsType<OkObjectResult>(response.Result).Value);

        if (expectedAdjustment is int adjustment)
        {
            var calculation = Assert.IsType<ContractTerminationReversalPreviewDto>(preview.Calculation);
            Assert.Equal(10_000m, calculation.InvoiceAmount);
            Assert.Equal(10_000m, calculation.CurrentAccrual);
            Assert.Equal(adjustment, calculation.Adjustment);
            Assert.Equal((decimal?)expectedRecordedPayments, calculation.RecordedPayments);
            Assert.Equal(calculation.RecordedPayments, calculation.AdjustedAccrual);
            Assert.Equal(0m, calculation.Balance);
            Assert.Empty(calculation.Items);
            Assert.Null(preview.CalculationIssue);
        }
        else
        {
            Assert.Null(preview.Calculation);
            Assert.Contains(scenario == "paid" ? "нет неоплаченного остатка" : "отдельной сверки", preview.CalculationIssue);
        }

        Assert.Equal(invoice.PaidAmount, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoice.Id)).PaidAmount);
        Assert.Empty(await db.ContractTerminationProcesses.AsNoTracking().ToArrayAsync());
        if (linked is not null)
        {
            (await db.Payments.SingleAsync(item => item.Id == linked.Id)).DocumentKind = DocumentKind.Accrual;
            await db.SaveChangesAsync();
            Assert.IsType<ConflictObjectResult>((await controller.GetTerminationSettlementPreview(contract.Id, invoice.Id, request, default)).Result);
        }
    }

    [Fact]
    public async Task GetTerminationCheck_WithConflictingInvoiceOwner_DoesNotUseForeignPaymentAmounts()
    {
        await using var db = await CreateContextAsync();
        var invoice = await CreateInvoicePaymentAsync(db, "INV-TERMINATION-CONFLICT", new DateTime(2026, 6, 1), 1_000m);
        invoice.PaidAmount = 600m;
        invoice.Status = PaymentStatus.Processing;
        var foreignClient = await CreateClientAsync(db);
        var contract = new Contract
        {
            Number = "CT-TERMINATION-CONFLICT",
            Date = invoice.Date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = invoice.Amount,
            ContractInvoices = [new ContractInvoice { InvoiceId = invoice.Id }],
        };
        db.Contracts.Add(contract);
        db.Payments.AddRange(new Payment
        {
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 600m,
            PaidAmount = 600m,
            Status = PaymentStatus.Completed,
            Date = invoice.Date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        }, new Payment
        {
            InvoiceId = invoice.InvoiceId,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Amount = 100_000m,
            ClientId = foreignClient.Id,
            Status = PaymentStatus.Pending,
            Date = invoice.Date,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var action = await CreateAdminController(db).GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.True(check.HasUnpaidInvoices);
        Assert.Equal(1, check.UnpaidInvoiceCount);
        Assert.Equal(400m, check.UnpaidInvoiceAmount);
        var invoiceReview = Assert.Single(check.Invoices!);
        Assert.True(invoiceReview.NeedsVerification);
        Assert.Null(invoiceReview.PaidAmount);
        Assert.Null(invoiceReview.OutstandingAmount);
        Assert.Empty(invoiceReview.Installments);
    }

    [Fact]
    public async Task UpdateStatus_Terminated_RequiresTerminationActionAndKeepsContractActive()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-STATUS-UNPAID", new DateTime(2026, 5, 11), 18_500m);
        var controller = CreateAdminController(db);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-STATUS-UNPAID",
                Date = new DateTime(2026, 5, 1),
                BillingMode = ContractBillingMode.Fixed,
                Status = ContractStatus.Concluded,
                Amount = 18_500m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
                InvoiceIds = [invoicePayment.Id],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var terminateAction = await controller.UpdateStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest
            {
                Status = ContractStatus.Terminated,
                Reason = "Быстрое расторжение",
            },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(terminateAction.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("Расторгнуть", message, StringComparison.OrdinalIgnoreCase);

        var stored = await db.Contracts.AsNoTracking().SingleAsync(contract => contract.Id == createdDto.Id);
        Assert.Equal(ContractStatus.Concluded, stored.Status);
        Assert.Null(stored.TerminationDate);
        Assert.Null(stored.TerminationTerms);
    }

    [Fact]
    public async Task Terminate_SendsClientEmailNotification_WhenEmailServiceConfigured()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        await EnableContractTerminationClientEmailsAsync(db);
        var emailService = new CapturingEmailService();
        var controller = CreateAdminController(db, emailService);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-NOTIFY-1",
                Date = new DateTime(2026, 5, 1),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 18_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var request = new TerminateContractRequest
        {
            ConfirmationDocumentId = await AddConfirmationAsync(db, createdDto.Id),
            ExpectedVersion = await ReadTerminationVersionAsync(controller, createdDto.Id),
            TerminationDate = new DateTime(2026, 5, 22),
            Terms = "Стороны прекращают обязательства.",
            Reason = "Соглашение сторон",
            FinancialTerms = "Возвратов нет.",
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, createdDto.Id, request);
        var terminateResult = await controller.Terminate(createdDto.Id, request, CancellationToken.None);

        Assert.IsType<OkObjectResult>(terminateResult.Result);
        Assert.Equal("client@example.com", emailService.ToEmail);
        Assert.Equal("Договор № CT-NOTIFY-1 расторгнут", emailService.Subject);
        Assert.Contains("Дата расторжения: 22.05.2026", emailService.Body);
        Assert.Contains("Стороны прекращают обязательства", emailService.Body);
        Assert.Contains("Возвратов нет", emailService.Body);
    }

    [Fact]
    public async Task Terminate_DoesNotSendClientEmailNotification_WhenSettingDisabled()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db, email: "client@example.com");
        var emailService = new CapturingEmailService();
        var controller = CreateAdminController(db, emailService);

        var createResult = await controller.Create(
            new UpsertContractRequest
            {
                Number = "CT-NOTIFY-OFF",
                Date = new DateTime(2026, 5, 1),
                BillingMode = ContractBillingMode.Fixed,
                Amount = 18_000m,
                Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createResult.Result);
        var createdDto = Assert.IsType<ContractDto>(created.Value);

        var request = new TerminateContractRequest
        {
            ConfirmationDocumentId = await AddConfirmationAsync(db, createdDto.Id),
            ExpectedVersion = await ReadTerminationVersionAsync(controller, createdDto.Id),
            TerminationDate = new DateTime(2026, 5, 22),
            Terms = "Стороны прекращают обязательства.",
            Reason = "Соглашение сторон",
            FinancialTerms = "Возвратов нет.",
        };
        await TerminationEvidenceTestData.PrepareSignedTerminationActAsync(db, controller, createdDto.Id, request);
        var terminateResult = await controller.Terminate(createdDto.Id, request, CancellationToken.None);

        Assert.IsType<OkObjectResult>(terminateResult.Result);
        Assert.Null(emailService.ToEmail);
        Assert.Null(emailService.Subject);
    }

    [Fact]
    public async Task Update_ClearsAmountAndValidUntil_WhenSwitchingToActualOpenEndedContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-003",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            ValidUntil = new DateTime(2026, 12, 31),
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                    Comment = "Исходный клиент",
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = contract.Number,
            Date = contract.Date,
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            Amount = 99_999m,
            ValidUntil = new DateTime(2027, 1, 1),
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Update(contract.Id, request, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractBillingMode.Actual, dto.BillingMode);
        Assert.True(dto.IsOpenEnded);
        Assert.Null(dto.Amount);
        Assert.Null(dto.ValidUntil);

        var updatedContract = await db.Contracts.AsNoTracking().SingleAsync();
        Assert.Equal(ContractBillingMode.Actual, updatedContract.BillingMode);
        Assert.True(updatedContract.IsOpenEnded);
        Assert.Null(updatedContract.Amount);
        Assert.Null(updatedContract.ValidUntil);
    }

    [Fact]
    public async Task Create_RejectsFixedContract_WhenLinkedInvoicesExceedContractAmount()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-30", new DateTime(2026, 4, 14), 18_000m);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-004",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 10_000m,
            InvoiceIds = [invoicePayment.Id],
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Create(request, CancellationToken.None);

        var badRequest = Assert.IsType<ObjectResult>(actionResult.Result);
        var details = Assert.IsType<ValidationProblemDetails>(badRequest.Value);
        Assert.Contains(nameof(request.Amount), details.Errors.Keys);
    }

    [Fact]
    public async Task Create_AssignsCanonicalContractId_ToSelectedInvoices()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-31", new DateTime(2026, 4, 14), 8_000m);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-005",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 10_000m,
            InvoiceIds = [invoicePayment.Id],
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
        Assert.Equal(8_000m, dto.InvoiceAmountTotal);

        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoicePayment.Id);
        Assert.Equal(dto.Id, storedPayment.ContractId);
    }

    [Fact]
    public async Task Create_AssignsCanonicalContractId_ToSelectedPayments()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 15), 3_500m);

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = "CT-005A",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            PaymentIds = [payment.Id],
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var actionResult = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(created.Value);
        Assert.Equal([payment.Id], dto.PaymentIds.OrderBy(id => id).ToArray());
        Assert.Equal(3_500m, dto.PaymentAmountTotal);

        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == payment.Id);
        Assert.Equal(dto.Id, storedPayment.ContractId);
    }

    [Fact]
    public async Task GetById_UsesCanonicalInvoiceContractLinks_ForTotalsAndIds()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32", new DateTime(2026, 4, 14), 12_500m);
        invoicePayment.ContractId = contract.Id;
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(12_500m, dto.InvoiceAmountTotal);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task Get_UsesCanonicalContractLinks_ForTotalsAndIds()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006-LIST",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32-LIST", new DateTime(2026, 4, 14), 12_500m);
        invoicePayment.ContractId = contract.Id;

        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 15), 5_500m);
        payment.ContractId = contract.Id;

        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.Get(
            from: null,
            to: null,
            clientId: client.Id,
            search: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult);
        var items = GetAnonymousProperty<IEnumerable<ContractDto>>(ok.Value!, "items").ToList();
        var dto = Assert.Single(items);
        Assert.Equal(contract.Id, dto.Id);
        Assert.Equal(12_500m, dto.InvoiceAmountTotal);
        Assert.Equal(5_500m, dto.PaymentAmountTotal);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
        Assert.Equal([payment.Id], dto.PaymentIds.OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task Get_FiltersByLegalEntity()
    {
        await using var db = await CreateContextAsync();

        var targetLegalEntity = new LegalEntity { ShortName = "ООО Целевой контрагент" };
        var otherLegalEntity = new LegalEntity { ShortName = "ООО Другой контрагент" };
        db.LegalEntities.AddRange(targetLegalEntity, otherLegalEntity);
        await db.SaveChangesAsync();

        var targetContract = new Contract
        {
            Number = "LE-TARGET",
            Date = new DateTime(2026, 4, 10),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            LegalEntityContracts =
            {
                new LegalEntityContract { LegalEntityId = targetLegalEntity.Id },
            },
        };
        var otherContract = new Contract
        {
            Number = "LE-OTHER",
            Date = new DateTime(2026, 4, 11),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            LegalEntityContracts =
            {
                new LegalEntityContract { LegalEntityId = otherLegalEntity.Id },
            },
        };
        db.Contracts.AddRange(targetContract, otherContract);
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            legalEntityId: targetLegalEntity.Id);

        var ok = Assert.IsType<OkObjectResult>(actionResult);
        var items = GetAnonymousProperty<IEnumerable<ContractDto>>(ok.Value!, "items").ToList();
        var item = Assert.Single(items);
        Assert.Equal(targetContract.Id, item.Id);
        Assert.Equal("LE-TARGET", item.Number);
    }

    [Fact]
    public async Task GetById_KeepsLegacyManualInvoiceLinks_VisibleBeforeResave()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006A",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32A", new DateTime(2026, 4, 14), 7_500m);
        db.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = invoicePayment.Id,
        });
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(7_500m, dto.InvoiceAmountTotal);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task GetById_UsesCanonicalPaymentContractLinks_ForTotalsAndIds_WithoutCountingInvoiceDocuments()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006B",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 16), 4_250m);
        payment.ContractId = contract.Id;

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32B", new DateTime(2026, 4, 16), 9_500m);
        invoicePayment.ContractId = contract.Id;
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(4_250m, dto.PaymentAmountTotal);
        Assert.Equal([payment.Id], dto.PaymentIds.OrderBy(id => id).ToArray());
        Assert.Equal(9_500m, dto.InvoiceAmountTotal);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task CorrectionTotals_KeepHistoryAndCountOnlyOneVersionPerAct(bool direct, bool invoiceLinked)
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 4, 15);
        var contract = new Contract
        {
            Number = "CT-REV",
            Date = date,
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var invoice = await CreateInvoicePaymentAsync(db, "REV", date, 10_000m);
        if (invoiceLinked) invoice.ContractId = contract.Id;
        int? owner = invoiceLinked ? invoice.Id : null;
        var original = await CreateActAsync(db, owner, date, 3_800m);
        var first = await CreateActAsync(db, owner, date.AddDays(1), 2_000m);
        var later = await CreateActAsync(db, owner, date.AddDays(2), 3_100m);
        first.OriginalActId = later.OriginalActId = original.Id;
        if (direct)
        {
            foreach (var act in new[] { original, first, later })
                db.ContractActs.Add(new ContractAct { ActId = act.Id, ContractId = contract.Id });
        }
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        async Task Verify(decimal expected)
        {
            db.ChangeTracker.Clear();
            var details = await controller.GetById(contract.Id, ct);
            var detail = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(details.Result).Value);
            var list = Assert.IsType<OkObjectResult>(await controller.Get(null, null, null, null, null, null, 1, 20, ct));
            var item = Assert.Single(GetAnonymousProperty<IEnumerable<ContractDto>>(list.Value!, "items"));
            foreach (var dto in new[] { detail, item })
            {
                Assert.Equal(expected, dto.ActAmountTotal);
                Assert.Equal(direct ? 3 : 0, dto.ActIds.Count);
                Assert.Equal(invoiceLinked ? 10_000m : 0m, dto.InvoiceAmountTotal);
            }
        }
        async Task Accept(int id)
        {
            db.ObjectAuditEvents.Add(new ObjectAuditEvent
            {
                ObjectType = "act",
                ObjectId = id,
                Action = "CorrectionApproved",
                CreatedAt = DateTime.UtcNow,
            });
            var act = await db.Acts.SingleAsync(a => a.Id == id);
            act.WorkflowStatus = ActWorkflowStatus.Approved;
            await db.SaveChangesAsync();
        }

        await Verify(3_800m);
        var cancellation = await controller.Cancel(contract.Id, new CancelContractRequest { Reason = "Аннулирование" }, ct);
        Assert.IsType<ConflictObjectResult>(cancellation.Result);
        Assert.IsType<ConflictObjectResult>(await controller.Delete(contract.Id, ct));
        if (direct)
        {
            var change = BuildContractRequest(client.Id, contract.Number);
            change.ActIds = [original.Id];
            Assert.IsType<ConflictObjectResult>((await controller.Update(contract.Id, change, ct)).Result);
        }
        await Verify(3_800m);
        Assert.Equal(3, await db.Acts.CountAsync());
        await Accept(later.Id);
        await Verify(3_100m);
        await Accept(first.Id);
        await Verify(2_000m);
        (await db.Acts.SingleAsync(a => a.Id == first.Id)).Status = ActStatus.Terminated;
        await db.SaveChangesAsync();
        await Verify(3_100m);
        (await db.Acts.SingleAsync(a => a.Id == later.Id)).Status = ActStatus.Terminated;
        await db.SaveChangesAsync();
        await Verify(3_800m);
    }

    [Fact]
    public async Task GetById_UsesActsLinkedThroughCanonicalInvoices_ForActAmountTotal_WithoutCreatingManualActIds()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006D",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32C", new DateTime(2026, 4, 17), 10_000m);
        invoicePayment.ContractId = contract.Id;

        var act = await CreateActAsync(db, invoicePayment.Id, new DateTime(2026, 4, 18), 3_800m);
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(3_800m, dto.ActAmountTotal);
        Assert.Empty(dto.ActIds);
        Assert.Equal(10_000m, dto.InvoiceAmountTotal);
    }

    [Fact]
    public async Task GetById_UsesActsLinkedThroughLegacyInvoices_ForActAmountTotal_WithoutCreatingManualActIds()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006E",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32D", new DateTime(2026, 4, 19), 11_000m);
        db.ContractInvoices.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = invoicePayment.Id,
        });

        var act = await CreateActAsync(db, invoicePayment.Id, new DateTime(2026, 4, 20), 4_600m);
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(4_600m, dto.ActAmountTotal);
        Assert.Empty(dto.ActIds);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task GetById_UsesPaymentsLinkedThroughCanonicalInvoices_ForPaymentAmountTotal_WithoutCreatingManualPaymentIds()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006F",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-32E", new DateTime(2026, 4, 21), 13_000m);
        invoicePayment.ContractId = contract.Id;

        var linkedPayment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 22), 5_700m);
        linkedPayment.InvoiceId = invoicePayment.InvoiceId;
        linkedPayment.Account = invoicePayment.Account;
        linkedPayment.AccountDate = invoicePayment.AccountDate;

        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(13_000m, dto.InvoiceAmountTotal);
        Assert.Equal(5_700m, dto.PaymentAmountTotal);
        Assert.Equal([invoicePayment.Id], dto.InvoiceIds.OrderBy(id => id).ToArray());
        Assert.Equal([linkedPayment.Id], dto.PaymentIds.OrderBy(id => id).ToArray());
    }

    [Fact]
    public async Task GetById_KeepsLegacyManualPaymentLinks_VisibleBeforeResave()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-006C",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 17), 6_100m);
        db.ContractPayments.Add(new ContractPayment
        {
            ContractId = contract.Id,
            PaymentId = payment.Id,
        });
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.GetById(contract.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(6_100m, dto.PaymentAmountTotal);
        Assert.Equal([payment.Id], dto.PaymentIds.OrderBy(id => id).ToArray());
    }

    [Theory]
    [InlineData("иванов")]
    [InlineData("ИВАНОВ")]
    [InlineData("иВаНоВ")]
    public async Task Get_SearchesByLinkedClientName_IgnoringCase(string searchTerm)
    {
        await using var db = await CreateContextAsync();
        var matchingClient = new Client
        {
            Name = "Иванов Иван Иванович",
            Company = "ООО Ромашка",
        };
        var otherClient = new Client
        {
            Name = "Петров Петр Петрович",
            Company = "ООО Василек",
        };
        db.Clients.AddRange(matchingClient, otherClient);
        await db.SaveChangesAsync();

        db.Contracts.AddRange(
            new Contract
            {
                Number = "CT-CLIENT-MATCH",
                Date = new DateTime(2026, 4, 14),
                BillingMode = ContractBillingMode.Actual,
                IsOpenEnded = true,
                ClientContracts =
                {
                    new ClientContract
                    {
                        ClientId = matchingClient.Id,
                    },
                },
            },
            new Contract
            {
                Number = "CT-CLIENT-OTHER",
                Date = new DateTime(2026, 4, 15),
                BillingMode = ContractBillingMode.Actual,
                IsOpenEnded = true,
                ClientContracts =
                {
                    new ClientContract
                    {
                        ClientId = otherClient.Id,
                    },
                },
            });
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var actionResult = await controller.Get(
            from: null,
            to: null,
            clientId: null,
            search: searchTerm,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult);
        var items = GetAnonymousProperty<IEnumerable<ContractDto>>(ok.Value!, "items").ToList();
        var total = GetAnonymousProperty<int>(ok.Value!, "total");

        Assert.Equal(1, total);
        var item = Assert.Single(items);
        Assert.Equal("CT-CLIENT-MATCH", item.Number);
        Assert.Equal("Иванов Иван Иванович", Assert.Single(item.Clients).Name);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Update_PreservesCanonicalInvoiceAndPaymentWhenRenaming(bool useClientCard)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var contract = new Contract
        {
            Number = "CT-SYNTHETIC-LINKS",
            Date = new DateTime(2026, 4, 21),
            BillingMode = ContractBillingMode.Actual,
            Status = ContractStatus.Concluded,
            IsOpenEnded = true,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoice = await CreateInvoicePaymentAsync(db, "INV-SYNTHETIC-LINKS", contract.Date, 1000m);
        var payment = await CreateStandalonePaymentAsync(db, contract.Date, 500m);
        invoice.ContractId = contract.Id;
        payment.ContractId = contract.Id;
        await db.SaveChangesAsync();
        Assert.Empty(await db.ContractInvoices.ToListAsync());
        Assert.Empty(await db.ContractPayments.ToListAsync());

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var read = Assert.IsType<OkObjectResult>((await controller.GetById(contract.Id, default)).Result);
        var dto = Assert.IsType<ContractDto>(read.Value);
        Assert.Contains(invoice.Id, dto.InvoiceIds);
        Assert.Contains(payment.Id, dto.PaymentIds);
        UpsertContractRequest request = useClientCard
            ? new ClientCardContractRequest { ClientCardBaseline = new() { Status = dto.Status, Version = dto.UpdatedAt ?? dto.CreatedAt } }
            : new UpsertContractRequest();
        request.Number = dto.Number;
        request.Title = "Только новое название";
        request.Status = dto.Status;
        request.Date = dto.Date;
        request.BillingMode = dto.BillingMode;
        request.IsOpenEnded = dto.IsOpenEnded;
        request.Clients = [new UpsertContractClientRequest { ClientId = client.Id }];
        request.ActIds = [.. dto.ActIds];
        request.InvoiceIds = [.. dto.InvoiceIds];
        request.PaymentIds = [.. dto.PaymentIds];
        if (request is ClientCardContractRequest compact)
            Assert.IsType<OkObjectResult>((await controller.UpdateFromClientCard(contract.Id, compact, default)).Result);
        else
            Assert.IsType<OkObjectResult>((await controller.Update(contract.Id, request, default)).Result);

        var saved = await db.Contracts.AsNoTracking().SingleAsync(x => x.Id == contract.Id);
        Assert.Equal("Только новое название", saved.Title);
        var observed = await db.Payments.AsNoTracking()
            .Where(x => x.Id == invoice.Id || x.Id == payment.Id)
            .OrderBy(x => x.Id).Select(x => x.ContractId).ToArrayAsync();
        Assert.Equal(new int?[] { contract.Id, contract.Id }, observed);
    }

    [Theory]
    [InlineData("invoice", true)]
    [InlineData("invoice", false)]
    [InlineData("empty", true)]
    [InlineData("empty", false)]
    [InlineData("legacy", true)]
    [InlineData("scalar", true)]
    [InlineData("explicit-add", true)]
    [InlineData("explicit-remove", true)]
    [InlineData("new", true)]
    public async Task ContractPaymentOrigin_RoundTripDoesNotReassignReceipts(string source, bool posted)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        Contract Create(string number) => new()
        {
            Number = number,
            Date = new DateTime(2026, 4, 21),
            BillingMode = ContractBillingMode.Actual,
            Status = ContractStatus.Concluded,
            IsOpenEnded = true,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };

        var first = Create("ORIGINAL");
        var current = Create("CURRENT");
        db.Contracts.AddRange(first, current);
        await db.SaveChangesAsync();
        var invoice = await CreateInvoicePaymentAsync(db, "INV-ROUNDTRIP", current.Date, 1500m);
        invoice.ContractId = current.Id;
        var payment = await CreateStandalonePaymentAsync(db, current.Date, 500m);
        if (source is "invoice" or "empty")
            payment.InvoiceId = invoice.InvoiceId;
        int? original = source switch
        {
            "empty" or "legacy" => null,
            "scalar" or "explicit-remove" => current.Id,
            _ => first.Id,
        };
        payment.ContractId = original;
        if (posted)
        {
            payment.Status = PaymentStatus.Completed;
            payment.PaidAmount = payment.Amount;
            payment.IsPaid = true;
        }

        int? manual = source switch
        {
            "legacy" or "explicit-remove" => current.Id,
            "invoice" or "explicit-add" or "new" => first.Id,
            _ => null,
        };
        if (manual.HasValue)
            db.ContractPayments.Add(new ContractPayment { ContractId = manual.Value, PaymentId = payment.Id });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var read = Assert.IsType<OkObjectResult>((await controller.GetById(current.Id, default)).Result);
        var dto = Assert.IsType<ContractDto>(read.Value);
        var adding = source is "explicit-add" or "new";
        Assert.Equal(!adding, dto.PaymentIds.Contains(payment.Id));
        var request = new UpsertContractRequest
        {
            Number = source == "new" ? "NEW" : dto.Number,
            Title = "Новое название",
            Date = dto.Date,
            BillingMode = dto.BillingMode,
            IsOpenEnded = dto.IsOpenEnded,
            Status = dto.Status,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = source == "new" ? [] : [.. dto.InvoiceIds],
            PaymentIds = source == "explicit-remove" ? [] : adding ? [payment.Id] : [.. dto.PaymentIds],
        };

        var response = source == "new"
            ? (await controller.Create(request, default)).Result
            : (await controller.Update(current.Id, request, default)).Result;
        var rejected = adding || source == "explicit-remove";
        if (rejected)
            Assert.IsType<ConflictObjectResult>(response);
        else
            Assert.IsType<OkObjectResult>(response);

        db.ChangeTracker.Clear();
        Assert.Equal(2, await db.Contracts.CountAsync());
        Assert.Equal(rejected ? null : request.Title, (await db.Contracts.SingleAsync(x => x.Id == current.Id)).Title);
        var saved = await db.Payments.SingleAsync(x => x.Id == payment.Id);
        Assert.Equal(original, saved.ContractId);
        Assert.Equal(payment.InvoiceId, saved.InvoiceId);
        Assert.Equal(payment.PaidAmount, saved.PaidAmount);
        var links = await db.ContractPayments.Where(x => x.PaymentId == saved.Id).Select(x => x.ContractId).ToListAsync();
        Assert.Equal(manual.HasValue ? new[] { manual.Value } : Array.Empty<int>(), links);
    }

    [Fact]
    public async Task Update_ClearsCanonicalContractId_WhenInvoiceIsRemovedFromContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-007",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-33", new DateTime(2026, 4, 14), 5_000m);
        invoicePayment.ContractId = contract.Id;
        db.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = invoicePayment.Id,
        });
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = contract.Number,
            Date = contract.Date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = contract.Amount,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = [],
        };

        var actionResult = await controller.Update(contract.Id, request, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Empty(dto.InvoiceIds);
        Assert.Equal(0m, dto.InvoiceAmountTotal);

        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoicePayment.Id);
        Assert.Null(storedPayment.ContractId);
        Assert.False(await db.ContractInvoices.AsNoTracking().AnyAsync(item => item.ContractId == contract.Id && item.InvoiceId == invoicePayment.Id));
    }

    [Fact]
    public async Task Update_ClearsCanonicalContractId_WhenPaymentIsRemovedFromContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var contract = new Contract
        {
            Number = "CT-007A",
            Date = new DateTime(2026, 4, 14),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
            ClientContracts =
            {
                new ClientContract
                {
                    ClientId = client.Id,
                },
            },
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 4, 18), 5_200m);
        payment.ContractId = contract.Id;
        db.ContractPayments.Add(new ContractPayment
        {
            ContractId = contract.Id,
            PaymentId = payment.Id,
        });
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var request = new UpsertContractRequest
        {
            Number = contract.Number,
            Date = contract.Date,
            BillingMode = contract.BillingMode,
            IsOpenEnded = contract.IsOpenEnded,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            PaymentIds = [],
        };

        var actionResult = await controller.Update(contract.Id, request, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Empty(dto.PaymentIds);
        Assert.Equal(0m, dto.PaymentAmountTotal);

        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == payment.Id);
        Assert.Null(storedPayment.ContractId);
        Assert.False(await db.ContractPayments.AsNoTracking().AnyAsync(item => item.ContractId == contract.Id && item.PaymentId == payment.Id));
    }

    private static async Task<PaymentContext> CreateContextAsync(DbCommandInterceptor? interceptor = null)
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();

        var optionsBuilder = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection);
        if (interceptor is not null)
        {
            optionsBuilder.AddInterceptors(interceptor);
        }

        var db = new PaymentContext(optionsBuilder.Options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static UpsertContractRequest BuildContractRequest(int clientId, string number)
        => new()
        {
            Number = number,
            Date = new DateTime(2026, 6, 20),
            BillingMode = ContractBillingMode.Fixed,
            Amount = 12_000m,
            Clients = [new UpsertContractClientRequest { ClientId = clientId }],
        };

    private static async Task<User> CreateContractUserAsync(
        PaymentContext db,
        string name,
        bool canCreate,
        bool canEdit,
        bool canDelete,
        bool canView = true,
        bool canExport = true,
        string viewScope = DataVisibilityScope.All,
        bool canCreateYandexDisk = false)
    {
        var role = new Role
        {
            Name = $"{name}-{Guid.NewGuid():N}",
            Description = name,
            Permissions =
            {
                new RolePermission
                {
                    Section = RolePermissionCatalog.Contracts,
                    CanView = canView,
                    CanCreate = canCreate,
                    CanEdit = canEdit,
                    CanDelete = canDelete,
                    CanExport = canExport,
                    ViewScope = viewScope,
                },
            },
        };
        if (canCreateYandexDisk)
        {
            role.Permissions.Add(new RolePermission
            {
                Section = RolePermissionCatalog.YandexDisk,
                CanView = true,
                CanCreate = true,
                ViewScope = DataVisibilityScope.All,
            });
        }

        var user = new User
        {
            Email = $"{name}-{Guid.NewGuid():N}@example.test",
            FullName = name,
            PasswordHash = "test",
            Role = role,
            IsActive = true,
            IsApproved = true,
        };

        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static async Task<(int ContractId, User Current)> CreateHiddenContractDocumentFixtureAsync(
        PaymentContext db,
        string name,
        bool terminated = false,
        bool canCreateYandexDisk = false)
    {
        var current = await CreateContractUserAsync(
            db,
            $"contracts-{name}-own",
            canCreate: true,
            canEdit: true,
            canDelete: true,
            canExport: true,
            viewScope: DataVisibilityScope.Own,
            canCreateYandexDisk: canCreateYandexDisk);
        var owner = await CreateContractUserAsync(
            db,
            $"contracts-{name}-owner",
            canCreate: true,
            canEdit: true,
            canDelete: true,
            canExport: true);
        var client = await CreateClientAsync(db, email: "client@example.com");
        client.ResponsibleUserId = owner.Id;

        var contract = new Contract
        {
            Number = $"CT-HIDDEN-{name.ToUpperInvariant()}",
            Date = new DateTime(2026, 5, 21),
            Title = "Скрытый договор",
            BillingMode = ContractBillingMode.Fixed,
            Amount = 45_000m,
            Status = terminated ? ContractStatus.Terminated : ContractStatus.Draft,
            TerminationDate = terminated ? new DateTime(2026, 6, 1) : null,
            TerminationTerms = terminated ? "Соглашение сторон" : null,
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        db.ClientContracts.Add(new ClientContract
        {
            ContractId = contract.Id,
            ClientId = client.Id,
        });
        await db.SaveChangesAsync();

        return (contract.Id, current);
    }

    private static async Task<ContractTerminationCheckDto> ReadTerminationCheckAsync(ContractsController controller, int contractId)
        => Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetTerminationCheck(contractId, default)).Result).Value);

    private static async Task<int> AddConfirmationAsync(PaymentContext db, int contractId, int actorId = 1)
    {
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        return (await TerminationEvidenceTestData.AddDocumentAsync(db, contractId)).Id;
    }

    private static async Task<string> ReadTerminationVersionAsync(ContractsController controller, int contractId)
        => (await ReadTerminationCheckAsync(controller, contractId)).Version;

    private static ContractsController CreateControllerForUser(
        PaymentContext db,
        int userId,
        IEmailService? emailService = null,
        IYandexDiskService? yandexDiskService = null,
        bool includeAdminRoleClaim = false)
        => new(db, new NoopFormRequirementsService(), emailService: emailService, yandexDiskService: yandexDiskService,
            caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        BuildContractUserClaims(userId, includeAdminRoleClaim),
                        "Test")),
                },
            },
        };

    private static Claim[] BuildContractUserClaims(int userId, bool includeAdminRoleClaim)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString(CultureInfo.InvariantCulture)),
            new(ClaimTypes.Name, "Пользователь договоров"),
        };
        if (includeAdminRoleClaim)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        return claims.ToArray();
    }

    private static async Task<Client> CreateClientAsync(PaymentContext db, string? email = null)
    {
        var client = new Client
        {
            Name = "Тестовый клиент",
            Company = "ООО Тест",
            Email = email ?? string.Empty,
        };

        db.Clients.Add(client);
        await db.SaveChangesAsync();
        return client;
    }

    private static async Task<ClientCase> CreateClientCaseAsync(PaymentContext db, int clientId)
    {
        var clientCase = new ClientCase
        {
            ClientId = clientId,
            CaseNumber = "CASE-CANCEL-1",
            Title = "Дело для аннулирования договора",
            CaseType = "Договор",
            Stage = "Подготовка",
        };

        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        return clientCase;
    }

    private static ContractsController CreateAdminController(
        PaymentContext db,
        IEmailService? emailService = null,
        IYandexDiskService? yandexDiskService = null,
        INotificationService? notificationService = null,
        int actorUserId = 1)
    {
        var controller = new ContractsController(
            db,
            new NoopFormRequirementsService(),
            emailService: emailService,
            notificationService: notificationService,
            yandexDiskService: yandexDiskService,
            caseDocumentStorage: TerminationEvidenceTestData.Storage)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, actorUserId.ToString(CultureInfo.InvariantCulture)),
                        new Claim(ClaimTypes.Name, "Администратор"),
                        new Claim(ClaimTypes.Role, "admin"),
                    ], "Test")),
                },
            },
        };

        return controller;
    }

    private static NotificationService CreateNotificationService(PaymentContext db)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>())
            .Build();

        return new NotificationService(
            db,
            configuration,
            new CapturingEmailService(),
            new NoopTelegramNotificationService(),
            NullLogger<NotificationService>.Instance);
    }

    private static async Task EnableContractTerminationClientEmailsAsync(PaymentContext db)
    {
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "notifications.email.contractTerminationClientEnabled",
            Value = "true",
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
    }

    private static async Task<Payment> CreateInvoicePaymentAsync(PaymentContext db, string invoiceNumber, DateTime date, decimal amount)
    {
        var invoice = new Invoice
        {
            Number = invoiceNumber,
            Date = date,
        };

        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var payment = new Payment
        {
            Amount = amount,
            CounterpartyName = "Тестовый клиент",
            Date = date,
            PlannedDate = date,
            Description = $"Счет {invoiceNumber}",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = PaymentType.Income,
        };

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        return payment;
    }

    private static async Task<Payment> CreateStandalonePaymentAsync(PaymentContext db, DateTime date, decimal amount)
    {
        var payment = new Payment
        {
            Amount = amount,
            CounterpartyName = "Тестовый клиент",
            Date = date,
            PlannedDate = date,
            Description = $"Платеж {date:dd.MM.yyyy}",
            DocumentKind = DocumentKind.Payment,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = PaymentType.Income,
        };

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        return payment;
    }

    private static async Task<Act> CreateActAsync(PaymentContext db, int? invoiceId, DateTime date, decimal amount)
    {
        var act = new Act
        {
            Number = $"ACT-{date:yyyyMMddHHmmss}",
            Date = date,
            Amount = amount,
            CreationMode = ActCreationMode.Manual,
            InvoiceId = invoiceId,
            Status = ActStatus.Created,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Acts.Add(act);
        await db.SaveChangesAsync();
        return act;
    }

    private static T GetAnonymousProperty<T>(object value, string propertyName)
    {
        var property = value.GetType().GetProperty(propertyName);
        Assert.NotNull(property);
        return Assert.IsAssignableFrom<T>(property.GetValue(value));
    }

    private sealed class NoopFormRequirementsService : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default)
            => Task.FromResult(new List<string>());

        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default)
            => Task.FromResult(new List<string>());
    }

    private sealed class RecordingCommandInterceptor : DbCommandInterceptor
    {
        public List<string> ReaderCommands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            ReaderCommands.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }
    }

    private static void AssertLocalDate(DateTime? actual, int year, int month, int day)
    {
        Assert.True(actual.HasValue);
        AssertLocalDate(actual.Value, year, month, day);
    }

    private static void AssertLocalDateKind(DateTime? actual)
    {
        Assert.True(actual.HasValue);
        Assert.Equal(actual.Value.Date, actual.Value);
        Assert.Equal(DateTimeKind.Unspecified, actual.Value.Kind);
    }

    private static void AssertUtcInstantKind(DateTime? actual)
    {
        Assert.True(actual.HasValue);
        Assert.Equal(DateTimeKind.Utc, actual.Value.Kind);
    }

    private static void AssertLocalDate(DateTime actual, int year, int month, int day)
    {
        Assert.Equal(new DateTime(year, month, day), actual);
        Assert.Equal(DateTimeKind.Unspecified, actual.Kind);
    }

    private sealed class CapturingEmailService : IEmailService
    {
        public string? ToEmail { get; private set; }
        public string? Subject { get; private set; }
        public string? Body { get; private set; }
        public string? AttachmentFileName { get; private set; }
        public byte[]? AttachmentBytes { get; private set; }
        public string? AttachmentContentType { get; private set; }
        public string OperationalOutcome { get; init; } = ContractTerminationConfirmationRequest.Sent;
        public int OperationalCalls { get; private set; }

        public Task<bool> SendOperationalEmailAsync(string toEmail, string subject, string body, CancellationToken cancellationToken)
        {
            OperationalCalls++;
            ToEmail = toEmail;
            Subject = subject;
            Body = body;
            if (OperationalOutcome == ContractTerminationConfirmationRequest.Uncertain)
                throw new TimeoutException("Synthetic unknown SMTP outcome");
            return Task.FromResult(OperationalOutcome == ContractTerminationConfirmationRequest.Sent);
        }

        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => Task.CompletedTask;
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => Task.CompletedTask;
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => Task.CompletedTask;

        public Task SendEmailAsync(
            string toEmail,
            string subject,
            string body,
            bool isHtml = false,
            CancellationToken cancellationToken = default,
            PayPlanner.Api.Services.Notifications.EmailSendSettings? settings = null)
        {
            ToEmail = toEmail;
            Subject = subject;
            Body = body;
            return Task.CompletedTask;
        }

        public Task SendEmailWithAttachmentAsync(
            string toEmail,
            string subject,
            string body,
            string attachmentFileName,
            byte[] attachmentBytes,
            string attachmentContentType)
        {
            ToEmail = toEmail;
            Subject = subject;
            Body = body;
            AttachmentFileName = attachmentFileName;
            AttachmentBytes = attachmentBytes;
            AttachmentContentType = attachmentContentType;
            return Task.CompletedTask;
        }
    }

    private sealed class NoopTelegramNotificationService : ITelegramNotificationService
    {
        public Task<TelegramSendResult> SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
            => Task.FromResult(new TelegramSendResult(true, "sent"));

        public Task<TelegramSendResult> SendMessageWithTokenAsync(
            long chatId,
            string text,
            string botToken,
            CancellationToken cancellationToken = default,
            TelegramBotConnectionSettings? connection = null)
            => Task.FromResult(new TelegramSendResult(true, "sent"));

        public Task<TelegramNotificationSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new TelegramNotificationSettingsDto());
    }

    private sealed class CapturingYandexDiskService : IYandexDiskService
    {
        public YandexDiskCrmDocumentUpload? Upload { get; private set; }
        public byte[]? UploadBytes { get; private set; }

        public Task<YandexDiskSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskSettingsDto { IsConfigured = true, RootPath = "/CRM" });

        public Task<YandexDiskSettingsDto> UpdateSettingsAsync(UpdateYandexDiskSettingsRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskSettingsDto { IsConfigured = true, RootPath = request.RootPath ?? "/CRM" });

        public Task<YandexDiskConnectionTestDto> TestConnectionAsync(TestYandexDiskConnectionRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskConnectionTestDto { Success = true, RootPath = "/CRM" });

        public Task<YandexDiskListResponseDto> ListAsync(string? path, int limit, int offset, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskListResponseDto());

        public Task<YandexDiskOperationResultDto> CreateFolderAsync(string? path, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = path ?? "/" });

        public Task<YandexDiskOperationResultDto> CopyAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = toPath ?? "/" });

        public Task<YandexDiskOperationResultDto> MoveAsync(string? fromPath, string? toPath, bool overwrite, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = toPath ?? "/" });

        public Task<YandexDiskOperationResultDto> DeleteAsync(string? path, bool permanently, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = path ?? "/" });

        public Task<YandexDiskOperationResultDto> UploadAsync(string? path, Stream content, string? contentType, bool overwrite, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = path ?? "/" });

        public Task<YandexDiskDownload> DownloadAsync(string? path, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskDownload("file.txt", "text/plain", []));

        public Task<YandexDiskTextFileDto> GetTextFileAsync(string? path, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskTextFileDto { Path = path ?? "/", Content = string.Empty });

        public Task<YandexDiskOperationResultDto> SaveTextFileAsync(UpdateYandexDiskTextFileRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskOperationResultDto { Success = true, Path = request.Path ?? "/" });

        public Task<YandexDiskCrmSyncSettingsDto> GetCrmSyncSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncSettingsDto());

        public Task<YandexDiskCrmSyncSettingsDto> UpdateCrmSyncSettingsAsync(UpdateYandexDiskCrmSyncSettingsRequest request, CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncSettingsDto());

        public Task<YandexDiskCrmSyncPreviewDto> PreviewCrmSyncAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new YandexDiskCrmSyncPreviewDto());

        public async Task<YandexDiskOperationResultDto> UploadCrmDocumentAsync(YandexDiskCrmDocumentUpload upload, CancellationToken cancellationToken = default)
        {
            Upload = upload;
            using var memory = new MemoryStream();
            await upload.Content.CopyToAsync(memory, cancellationToken);
            UploadBytes = memory.ToArray();
            return new YandexDiskOperationResultDto { Success = true, Path = $"/CRM/{upload.OriginalFileName}" };
        }
    }
}
