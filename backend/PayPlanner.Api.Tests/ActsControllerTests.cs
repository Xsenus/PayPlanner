using System.ComponentModel.DataAnnotations;
using System.Data.Common;
using System.Globalization;
using System.Reflection;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Acts;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public class ActsControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Save_RejectsNullActLineItemWithoutChangingFinancialData(bool update)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 10, 10);
        var existing = new Act { Number = "NULL-LINE", Date = date, ClientId = client.Id, Amount = 10_000m };
        if (update) { db.Acts.Add(existing); await db.SaveChangesAsync(); }
        var request = new UpsertActRequest
        {
            Number = "NULL-LINE",
            Date = date,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Manual,
            LineItems = [null!, new ActLineItemRequest { SourceKey = "manual:valid", Name = "Service", Quantity = 1m, Price = 10m, VatRate = "20" }]
        };
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var action = update ? await controller.Update(existing.Id, request, default) : await controller.Create(request, default);
        var error = Assert.IsType<ObjectResult>(action.Result);
        var details = Assert.IsType<ValidationProblemDetails>(error.Value);
        Assert.Contains("Позиция акта не может быть пустой.", details.Errors.SelectMany(item => item.Value));
        db.ChangeTracker.Clear();
        Assert.Equal(update ? 1 : 0, await db.Acts.CountAsync());
        if (update) Assert.Equal(10_000m, (await db.Acts.SingleAsync()).Amount);
        Assert.Empty(await db.Set<ActLineItem>().ToListAsync());
    }

    [Fact]
    public async Task Create_PartialModeRejectsQuantityThatWouldChangeAfterStorage()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "PRECISION-PARTIAL", new DateTime(2026, 10, 10), client.Id,
            [new InvoiceLineItem { Name = "Service", Quantity = 2, Price = 10, VatRate = "20" }]);
        var item = await db.InvoiceLineItems.SingleAsync();
        var action = await new ActsController(db, new NoopFormRequirementsService()).Create(new UpsertActRequest
        {
            Number = "PRECISION-PARTIAL",
            Date = new DateTime(2026, 10, 10),
            ClientId = client.Id,
            InvoiceId = invoice.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Partial,
            LineItems = [new ActLineItemRequest { SourceKey = $"db:{item.Id}", Quantity = 1.50001m }]
        }, default);
        Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Empty(await db.Acts.ToListAsync());
    }

    [Theory]
    [InlineData("1.5", "10.075")]
    [InlineData("1.50001", "10")]
    public async Task Create_RejectsLinePrecisionThatWouldChangeAfterStorage(string quantity, string price)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var action = await new ActsController(db, new NoopFormRequirementsService()).Create(new UpsertActRequest
        {
            Number = "PRECISION",
            Date = new DateTime(2026, 10, 10),
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Manual,
            LineItems = [new ActLineItemRequest { SourceKey = "manual:precision", Name = "Service",
                Quantity = decimal.Parse(quantity, CultureInfo.InvariantCulture), Price = decimal.Parse(price, CultureInfo.InvariantCulture), VatRate = "20" }]
        }, default);
        var error = Assert.IsType<ObjectResult>(action.Result);
        var details = Assert.IsType<ValidationProblemDetails>(error.Value);
        Assert.Contains("В цене допускается до двух знаков после запятой, в количестве — до четырёх.", details.Errors.SelectMany(item => item.Value));
        Assert.Empty(await db.Acts.ToListAsync());
        Assert.Empty(await db.Set<ActLineItem>().ToListAsync());
    }

    [Fact]
    public void DocumentTemplateSettings_ReplacesRetiredCondensedDefault_AndPreservesCustomTemplates()
    {
        const string retiredDefault = """
<style>body { font-family: "DejaVu Sans Condensed"; } @page WordSection1 { } .name { width: 45%; }</style>
<div class="signature-party-cell">{{seller.signatureHtml}}</div>
""";
        const string customHtml = "<html><body>custom-act-{{act.number}}</body></html>";
        var response = ActDocumentTemplateEngine.CreateResponse(new ActDocumentTemplateEngine.ActDocumentTemplateSettingsStorage
        {
            ActiveTemplateKey = ActDocumentTemplateEngine.DefaultTemplateKey,
            Templates =
            [
                new ActDocumentTemplateEngine.ActDocumentTemplateStorageItem
                {
                    Key = ActDocumentTemplateEngine.DefaultTemplateKey,
                    Name = "Стандартный акт",
                    Html = retiredDefault,
                },
                new ActDocumentTemplateEngine.ActDocumentTemplateStorageItem
                {
                    Key = "act-custom",
                    Name = "Свой акт",
                    Html = customHtml,
                },
            ],
        });

        Assert.Equal(ActDocumentTemplateEngine.DefaultTemplateHtml, response.Templates.Single(item => item.Key == ActDocumentTemplateEngine.DefaultTemplateKey).Html);
        Assert.Equal(customHtml, response.Templates.Single(item => item.Key == "act-custom").Html);
    }

    [Fact]
    public async Task DocumentTemplateSettings_SaveRenderHistoryAndRestore()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-TEMPLATE-1", 12_500m, ActStatus.Created);
        var controller = CreateAdminController(db);
        var request = new InvoiceDocumentTemplateSettingsRequest
        {
            ActiveTemplateKey = "act-custom",
            PrintWithSignatureAndSealByDefault = false,
            IncludeWorkOrderReference = true,
            Templates =
            [
                new InvoiceDocumentTemplateRequest
                {
                    Key = "act-custom",
                    Name = "Проверочный акт",
                    Html = "<html><body>CUSTOM {{act.number}} {{#lineItems}}{{name}}={{total}}{{/lineItems}}</body></html>",
                },
            ],
        };

        var saveAction = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(saveAction.Result);
        request.IncludeWorkOrderReference = null;
        var legacySave = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);
        Assert.True(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(legacySave.Result).Value)
            .IncludeWorkOrderReference);

        var documentAction = await controller.GetDocument(act.Id, "html", false, CancellationToken.None);
        var document = Assert.IsType<ContentResult>(documentAction);
        var normalizedDocument = System.Net.WebUtility.HtmlDecode(document.Content!)
            .Replace("\u00A0", " ")
            .Replace("\u202F", " ");
        Assert.Contains("CUSTOM ACT-TEMPLATE-1", normalizedDocument);
        Assert.Contains("12 500,00", normalizedDocument);

        var historyAction = await controller.GetDocumentTemplateHistory(CancellationToken.None);
        var historyOk = Assert.IsType<OkObjectResult>(historyAction.Result);
        var history = Assert.IsAssignableFrom<IReadOnlyList<DocumentTemplateVersionDto>>(historyOk.Value);
        Assert.Equal(2, history.Count);
        Assert.Equal("act", history[0].DocumentType);

        var baseline = history.Single(version => version.Revision == 1);
        var restoreAction = await controller.RestoreDocumentTemplateVersion(baseline.Id, CancellationToken.None);
        var restoreOk = Assert.IsType<OkObjectResult>(restoreAction.Result);
        var restored = Assert.IsType<InvoiceDocumentTemplateSettingsDto>(restoreOk.Value);
        Assert.Equal(ActDocumentTemplateEngine.DefaultTemplateKey, restored.ActiveTemplateKey);
        Assert.False(restored.IncludeWorkOrderReference);
        var selected = await controller.RestoreDocumentTemplateVersion(history.Single(row => row.Revision == 2).Id, CancellationToken.None);
        Assert.True(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(selected.Result).Value)
            .IncludeWorkOrderReference);
        request.IncludeWorkOrderReference = false;
        var disabled = await controller.UpsertDocumentTemplateSettings(request, CancellationToken.None);
        Assert.False(Assert.IsType<InvoiceDocumentTemplateSettingsDto>(Assert.IsType<OkObjectResult>(disabled.Result).Value)
            .IncludeWorkOrderReference);
    }

    [Fact]
    public void UpsertActRequest_AllowsLongCommentForLegalNotes()
    {
        var request = new UpsertActRequest
        {
            Number = "ACT-LONG-COMMENT",
            Date = new DateTime(2026, 5, 29),
            Amount = 18000m,
            Status = ActStatus.Created,
            Comment = new string('a', 1500),
        };
        var results = new List<ValidationResult>();

        var isValid = Validator.TryValidateObject(request, new ValidationContext(request), results, validateAllProperties: true);

        Assert.True(isValid, string.Join(Environment.NewLine, results.Select(item => item.ErrorMessage)));
    }

    [Fact]
    public void ActLineItemRequest_ValidatesDecimalRange_UnderRussianCulture()
    {
        var previousCulture = CultureInfo.CurrentCulture;
        var previousUiCulture = CultureInfo.CurrentUICulture;
        try
        {
            CultureInfo.CurrentCulture = new CultureInfo("ru-RU");
            CultureInfo.CurrentUICulture = new CultureInfo("ru-RU");
            var request = new ActLineItemRequest
            {
                SourceKey = "audit-line",
                Name = "Тестовая позиция",
                Quantity = 1m,
                Price = 150_000m,
            };
            var results = new List<ValidationResult>();

            var isValid = Validator.TryValidateObject(
                request,
                new ValidationContext(request),
                results,
                validateAllProperties: true);

            Assert.True(isValid, string.Join("; ", results.Select(item => item.ErrorMessage)));
        }
        finally
        {
            CultureInfo.CurrentCulture = previousCulture;
            CultureInfo.CurrentUICulture = previousUiCulture;
        }
    }

    [Fact]
    public async Task Get_ForbidsAuthenticatedUserWithoutActsView()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateActsUserAsync(db, "acts-no-view", canExport: false, canView: false);
        var controller = CreateControllerForUser(db, user.Id);

        var result = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: null,
            sortDir: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            includeLineItems: false,
            workflowStatus: null,
            legalEntityId: null,
            caseId: null,
            invoiceId: null,
            paymentId: null);

        Assert.IsType<ForbidResult>(result);
    }

    [Fact]
    public async Task Create_FullAct_WithLongComment_PersistsCommentAndInvoiceLineItems_InLocalSqliteFile()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"payplanner-act-{Guid.NewGuid():N}.db");
        var db = await CreateFileContextAsync(dbPath);
        try
        {
            var client = await CreateClientAsync(db);
            var invoice = await CreateInvoiceAsync(
                db,
                "INV-LONG-COMMENT",
                new DateTime(2026, 5, 29),
                client.Id,
                new[]
                {
                    new InvoiceLineItem { Name = "Service A", Quantity = 1m, Unit = "service", Price = 8000m, SortOrder = 0 },
                    new InvoiceLineItem { Name = "Service B", Quantity = 1m, Unit = "service", Price = 10000m, SortOrder = 1 },
                });
            var longComment = string.Join(Environment.NewLine, Enumerable.Repeat("legal note", 180));
            var controller = new ActsController(db, new NoopFormRequirementsService());

            var result = await controller.Create(new UpsertActRequest
            {
                Number = "ACT-LONG-COMMENT",
                Date = new DateTime(2026, 5, 29),
                CreationMode = ActCreationMode.Full,
                InvoiceId = invoice.Id,
                InvoiceNumber = invoice.Account,
                Status = ActStatus.Created,
                ClientId = client.Id,
                Comment = longComment,
            }, CancellationToken.None);

            var created = Assert.IsType<CreatedResult>(result.Result);
            var dto = Assert.IsType<ActDto>(created.Value);
            Assert.Equal(18000m, dto.Amount);
            Assert.Equal(longComment, dto.Comment);
            Assert.Equal(2, dto.LineItems.Count);

            var stored = await db.Acts.Include(item => item.LineItems).SingleAsync(item => item.Id == dto.Id);
            Assert.Equal(longComment, stored.Comment);
            Assert.Equal(2, stored.LineItems.Count);
        }
        finally
        {
            await db.DisposeAsync();
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath))
            {
                File.Delete(dbPath);
            }
        }
    }

    [Fact]
    public async Task Create_NormalizesActDateAsLocalDateWithoutUtcMarker()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-LOCAL-DATE",
                Date = new DateTime(2026, 6, 5, 21, 30, 0, DateTimeKind.Utc),
                Amount = 12_000m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        AssertLocalDate(dto.Date, 2026, 6, 5);

        var stored = await db.Acts.SingleAsync(item => item.Id == dto.Id);
        AssertLocalDate(stored.Date, 2026, 6, 5);

        var json = JsonSerializer.Serialize(new { dto.Date });
        Assert.Contains("\"Date\":\"2026-06-05T00:00:00\"", json);
        Assert.DoesNotContain("Z", json);
    }

    [Fact]
    public async Task Create_AssignsCurrentUserAsResponsible_WhenResponsibleNotProvided()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var responsible = await CreateUserAsync(
            db,
            "Тестовый Ответственный",
            "responsible@example.com",
            isActive: true,
            isApproved: true);
        client.ResponsibleUserId = responsible.Id;
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, responsible.Id.ToString()),
                    ], "TestAuth")),
                },
            },
        };

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-AUTH-1",
                Date = new DateTime(2026, 4, 20),
                Amount = 9_500m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(responsible.Id, dto.ResponsibleId);
        Assert.Equal(responsible.FullName, dto.ResponsibleName);
    }

    [Fact]
    public async Task SigningWorkflowActions_UpdateStatusAndTimestamps()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var createAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-SIGN-1",
                Date = new DateTime(2026, 4, 20),
                Amount = 9_500m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<ActDto>(created.Value);

        var sendAction = await controller.SendToSigning(createdDto.Id, CancellationToken.None);

        var sendOk = Assert.IsType<OkObjectResult>(sendAction.Result);
        var sentDto = Assert.IsType<ActDto>(sendOk.Value);
        Assert.Equal(ActStatus.Transferred, sentDto.Status);
        Assert.Equal(ActWorkflowStatus.OnSigning, sentDto.WorkflowStatus);
        Assert.NotNull(sentDto.SentForSigningAt);
        AssertUtcInstantKind(sentDto.SentForSigningAt);
        AssertUtcInstantKind(sentDto.CreatedAt);
        AssertUtcInstantKind(sentDto.UpdatedAt);
        Assert.Null(sentDto.SignedAt);

        var signAction = await controller.MarkSigned(createdDto.Id, CancellationToken.None);

        var signOk = Assert.IsType<OkObjectResult>(signAction.Result);
        var signedDto = Assert.IsType<ActDto>(signOk.Value);
        Assert.Equal(ActStatus.Signed, signedDto.Status);
        Assert.Equal(ActWorkflowStatus.Signed, signedDto.WorkflowStatus);
        Assert.NotNull(signedDto.SentForSigningAt);
        Assert.NotNull(signedDto.SignedAt);
        AssertUtcInstantKind(signedDto.SentForSigningAt);
        AssertUtcInstantKind(signedDto.SignedAt);
        AssertUtcInstantKind(signedDto.CreatedAt);
        AssertUtcInstantKind(signedDto.UpdatedAt);

        db.ChangeTracker.Clear();
        var stored = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == createdDto.Id);
        Assert.Equal(ActStatus.Signed, stored.Status);
        Assert.Equal(ActWorkflowStatus.Signed, stored.WorkflowStatus);
        Assert.NotNull(stored.SentForSigningAt);
        Assert.NotNull(stored.SignedAt);
    }

    [Fact]
    public async Task WorkflowActions_ReturnNotFoundForHiddenAct()
    {
        await using var db = await CreateContextAsync();
        var current = await CreateActsUserAsync(db, "acts-workflow-own", canExport: true, viewScope: DataVisibilityScope.Own);
        var other = await CreateAdminUserAsync(db, "Другой ответственный", "acts-workflow-other@example.com");
        var client = await CreateClientAsync(db);
        client.ResponsibleUserId = other.Id;
        var hiddenAct = await CreateManualActAsync(db, client.Id, "ACT-HIDDEN-WORKFLOW", 12_000m, ActStatus.Created);
        hiddenAct.ResponsibleId = other.Id;
        await db.SaveChangesAsync();
        var controller = CreateControllerForUser(db, current.Id);

        var sendAction = await controller.SendToSigning(hiddenAct.Id, CancellationToken.None);
        var signAction = await controller.MarkSigned(hiddenAct.Id, CancellationToken.None);
        var cancelAction = await controller.Cancel(
            hiddenAct.Id,
            new CancelActRequest { Reason = "Попытка отменить скрытый акт" },
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(sendAction.Result);
        Assert.IsType<NotFoundResult>(signAction.Result);
        Assert.IsType<NotFoundResult>(cancelAction.Result);

        var stored = await db.Acts.AsNoTracking().SingleAsync(item => item.Id == hiddenAct.Id);
        Assert.Equal(ActStatus.Created, stored.Status);
        Assert.Equal(ActWorkflowStatus.Draft, stored.WorkflowStatus);
        Assert.Null(stored.SentForSigningAt);
        Assert.Null(stored.SignedAt);
        Assert.Null(stored.CancelledAt);
        Assert.Null(stored.CancelledReason);
    }

    [Fact]
    public async Task MarkSigned_NotifiesResponsibleWithActsAccess()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var actor = await CreateAdminUserAsync(db, "Администратор", "act-admin@example.com");
        var responsible = await CreateUserAsync(db, "Ответственный по акту", "act-responsible@example.com", isActive: true, isApproved: true);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = responsible.RoleId,
            Section = RolePermissionCatalog.Acts,
            CanView = true,
            ViewScope = DataVisibilityScope.Own
        });
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-NOTIFY-SIGNED", 12_000m, ActStatus.Transferred);
        act.WorkflowStatus = ActWorkflowStatus.OnSigning;
        act.ResponsibleId = responsible.Id;
        await db.SaveChangesAsync();
        var controller = new ActsController(
            db,
            new NoopFormRequirementsService(),
            notificationService: CreateNotificationService(db))
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, actor.Id.ToString()),
                        new Claim(ClaimTypes.Name, actor.FullName),
                        new Claim(ClaimTypes.Role, "admin"),
                    ], "TestAuth")),
                },
            },
        };

        var action = await controller.MarkSigned(act.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var dto = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal(ActWorkflowStatus.Signed, dto.WorkflowStatus);
        var notification = await db.UserNotifications.SingleAsync();
        Assert.Equal(responsible.Id, notification.RecipientUserId);
        Assert.Equal(UserNotificationTypes.ActChanged, notification.Type);
        Assert.Equal("act", notification.ObjectType);
        Assert.Equal(act.Id, notification.ObjectId);
        Assert.Contains("Подписан", notification.BodyPreview);
    }

    [Theory]
    [InlineData("mark-signed")]
    [InlineData("workflow-status")]
    [InlineData("edit")]
    public async Task SigningLinkedAct_PreservesInvoiceLinkAndAmount(string command)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-618", new DateTime(2026, 4, 20), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Unit = "шт", Quantity = 1m, Price = 15_000m }]);
        var act = await CreateManualActAsync(db, client.Id, "ACT-61", 12_345.67m, ActStatus.Created, invoice.Id);
        act.WorkflowStatus = ActWorkflowStatus.RequiresClientSignature;
        act.InvoiceNumber = invoice.Account;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var before = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetById(act.Id, CancellationToken.None)).Result).Value);
        Assert.Equal(invoice.Id, before.InvoiceId);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, before.WorkflowStatus);

        var result = command switch
        {
            "mark-signed" => await controller.MarkSigned(act.Id, CancellationToken.None),
            "workflow-status" => await controller.UpdateWorkflowStatus(act.Id,
                new UpdateNamedStatusRequest { Status = ActWorkflowStatus.Signed }, CancellationToken.None),
            _ => await controller.Update(act.Id, new UpsertActRequest
            {
                Number = before.Number,
                Date = before.Date,
                ClientId = before.ClientId,
                InvoiceId = before.InvoiceId,
                InvoiceNumber = before.InvoiceNumber,
                CreationMode = ActCreationMode.Manual,
                Amount = before.Amount,
                Status = ActStatus.Signed,
                WorkflowStatus = ActWorkflowStatus.Signed,
            }, CancellationToken.None),
        };

        var signed = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(ActWorkflowStatus.Signed, signed.WorkflowStatus);
        Assert.Equal(invoice.Id, signed.InvoiceId);
        Assert.Equal(invoice.Account, signed.InvoiceNumber);
        db.ChangeTracker.Clear();
        var stored = await db.Acts.AsNoTracking().ApplyInvoiceActOwnership(db.Payments).SingleAsync(row => row.Id == act.Id);
        Assert.Equal(ActStatus.Signed, stored.Status);
        Assert.Equal(invoice.Id, stored.InvoiceId);
        Assert.Equal(invoice.Account, stored.InvoiceNumber);
        Assert.Equal(12_345.67m, stored.Amount);
    }

    [Theory]
    [InlineData(ActCreationMode.Full, "unchanged")]
    [InlineData(ActCreationMode.Partial, "unchanged")]
    [InlineData(ActCreationMode.Full, "price")]
    [InlineData(ActCreationMode.Partial, "price")]
    [InlineData(ActCreationMode.Partial, "name")]
    [InlineData(ActCreationMode.Full, "forbidden")]
    public async Task SigningLinkedAct_ValidatesTheStoredInvoiceSnapshotInsideEdit(string mode, string scenario)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-619", new DateTime(2026, 4, 20), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Unit = "шт", Quantity = 2m, Price = 5_000m }]);
        var source = await db.InvoiceLineItems.SingleAsync(item => item.PaymentId == invoice.Id);
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Number = "ACT-62",
            Date = invoice.Date.AddDays(1),
            InvoiceId = invoice.Id,
            InvoiceNumber = invoice.Account,
            ClientId = client.Id,
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
            CreationMode = mode,
            LineItems = [new ActLineItemRequest { SourceKey = $"db:{source.Id}", Quantity = mode == ActCreationMode.Full ? 2m : 1m }],
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        var id = Assert.IsType<ActDto>(created.Value).Id;
        var before = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetById(id, CancellationToken.None)).Result).Value);
        var original = Assert.Single(before.LineItems);
        Assert.Equal(mode == ActCreationMode.Full ? 10_000m : 5_000m, before.Amount);

        // После GET, но до PUT счёт могли изменить в другом окне.
        var changed = await db.InvoiceLineItems.SingleAsync(item => item.Id == source.Id);
        if (scenario == "name") changed.Name = "Другая услуга";
        if (scenario is "price" or "forbidden") changed.Price = 5_750m;
        if (scenario == "forbidden")
        {
            var denied = await CreateActsUserAsync(db, "no-edit", canExport: false, canView: false);
            controller = CreateControllerForUser(db, denied.Id);
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        request.Number = before.Number;
        request.Amount = before.Amount;
        request.WorkflowStatus = ActWorkflowStatus.Signed;
        request.Status = ActStatus.Signed;

        var result = await controller.Update(id, request, CancellationToken.None);
        if (scenario == "unchanged")
            Assert.IsType<OkObjectResult>(result.Result);
        else
        {
            if (scenario == "forbidden") Assert.IsType<ForbidResult>(result.Result);
            else
            {
                var conflict = Assert.IsType<ConflictObjectResult>(result.Result);
                Assert.Contains("статус", conflict.Value?.ToString());
            }
            db.ChangeTracker.Clear();
            var rejected = await db.Acts.AsNoTracking().Include(row => row.LineItems).SingleAsync(row => row.Id == id);
            Assert.Equal(before.UpdatedAt, rejected.UpdatedAt);
            Assert.Equal(before.Status, rejected.Status);
            Assert.Equal(before.WorkflowStatus, rejected.WorkflowStatus);
            Assert.Null(rejected.SignedAt);
            Assert.Equal(before.InvoiceId, rejected.InvoiceId);
            Assert.Equal(before.Amount, rejected.Amount);
            Assert.Equal(original.Id, Assert.Single(rejected.LineItems).Id);
            if (scenario == "forbidden") return;

            var signOnly = await controller.UpdateWorkflowStatus(id,
                new UpdateNamedStatusRequest { Status = ActWorkflowStatus.Signed }, CancellationToken.None);
            Assert.IsType<OkObjectResult>(signOnly.Result);
        }

        db.ChangeTracker.Clear();
        var saved = await db.Acts.AsNoTracking().Include(row => row.LineItems).SingleAsync(row => row.Id == id);
        Assert.Equal(ActStatus.Signed, saved.Status);
        Assert.Equal(before.InvoiceId, saved.InvoiceId);
        Assert.Equal(before.Amount, saved.Amount);
        Assert.Equal(mode, saved.CreationMode);
        var line = Assert.Single(saved.LineItems);
        Assert.Equal(original.Id, line.Id);
        Assert.Equal(original.Name, line.Name);
        Assert.Equal(original.Quantity, line.Quantity);
        Assert.Equal(original.Price, line.Price);
    }

    [Fact]
    public async Task UpdateWorkflowStatus_AcceptsRequiresClientSignature()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var createAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-SIGN-CLIENT-1",
                Date = new DateTime(2026, 4, 20),
                Amount = 9_500m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<ActDto>(created.Value);

        var updateAction = await controller.UpdateWorkflowStatus(
            createdDto.Id,
            new UpdateNamedStatusRequest { Status = ActWorkflowStatus.RequiresClientSignature },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var dto = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal(ActStatus.Created, dto.Status);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, dto.WorkflowStatus);
        Assert.Null(dto.SentForSigningAt);
        Assert.Null(dto.SignedAt);
    }

    [Fact]
    public async Task Create_DerivesLegacyStatusFromWorkflowStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-STATUS-SYNC-1",
                Date = new DateTime(2026, 4, 20),
                Amount = 9_500m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                Status = ActStatus.Signed,
                WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(ActStatus.Created, dto.Status);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, dto.WorkflowStatus);
    }

    [Fact]
    public async Task Cancel_StoresReasonAndUpdatesWorkflowStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var actor = await CreateAdminUserAsync(db, "Администратор", "admin@example.com");
        var act = await CreateManualActAsync(db, client.Id, "ACT-CANCEL-1", 7_500m, ActStatus.Signed);
        act.WorkflowStatus = ActWorkflowStatus.Signed;
        act.Comment = "Исходный комментарий";
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, actor.Id.ToString()),
                        new Claim(ClaimTypes.Role, "admin"),
                    ], "TestAuth")),
                },
            },
        };

        var action = await controller.Cancel(
            act.Id,
            new CancelActRequest { Reason = "Клиент отказался подписывать акт" },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var dto = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal(ActStatus.Terminated, dto.Status);
        Assert.Equal(ActWorkflowStatus.Cancelled, dto.WorkflowStatus);
        Assert.NotNull(dto.CancelledAt);
        AssertUtcInstantKind(dto.CancelledAt);
        AssertUtcInstantKind(dto.CreatedAt);
        AssertUtcInstantKind(dto.UpdatedAt);
        Assert.Equal(actor.Id, dto.CancelledByUserId);
        Assert.Equal("Клиент отказался подписывать акт", dto.CancelledReason);
        Assert.Contains("Клиент отказался подписывать акт", dto.Comment, StringComparison.Ordinal);

        db.ChangeTracker.Clear();
        var stored = await db.Acts.AsNoTracking().SingleAsync(item => item.Id == act.Id);
        Assert.Equal(ActStatus.Terminated, stored.Status);
        Assert.Equal(ActWorkflowStatus.Cancelled, stored.WorkflowStatus);
        Assert.NotNull(stored.CancelledAt);
        Assert.Equal(actor.Id, stored.CancelledByUserId);
        Assert.Equal("Клиент отказался подписывать акт", stored.CancelledReason);
        Assert.Contains("Акт аннулирован", stored.Comment, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Cancel_RejectsEmptyReason()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-CANCEL-EMPTY", 7_500m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Cancel(
            act.Id,
            new CancelActRequest { Reason = "   " },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("reason", message, StringComparison.OrdinalIgnoreCase);
    }

    private static async Task SetIssuedSellerAsync(PaymentContext db, Act act)
    {
        var company = new LegalEntity { ShortName = "Исходная организация" };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();
        act.SellerCompanyId = company.Id;
        act.SellerSnapshotJson = PayPlanner.Api.Services.Companies.SellerLegalEntityComposer.ToSnapshotJson(company, imagesFrozen: true);
        await db.SaveChangesAsync();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CorrectionReview_RestoresLegacyInvoiceVersionsAfterExplicitDecisions(bool postgres)
    {
        await using var template = new PostgreSqlMigratedTemplate();
        await using var scope = await ActAnnualTestScope.CreateAsync(template, postgres);
        var db = scope.Db;
        var original = scope.Source.Existing;
        var date = new DateTime(2026, 4, 1);
        var invoice = await CreateInvoiceAsync(db, "REV-LEGACY", date, scope.Source.OwnClient.Id,
            [new InvoiceLineItem { Name = "Service", Quantity = 10m, Price = 100m }]);
        original.InvoiceId = invoice.Id;
        original.Status = ActStatus.Signed;
        original.WorkflowStatus = ActWorkflowStatus.Signed;
        await db.SaveChangesAsync();

        async Task<int> Version(string number, ActStatus status, string workflow, DateTime? signedAt = null, int? invoiceId = null)
        {
            var act = new Act
            {
                Number = number,
                Date = date,
                Amount = 100m,
                OriginalActId = original.Id,
                InvoiceId = invoiceId ?? invoice.Id,
                ClientId = original.ClientId,
                ResponsibleId = original.ResponsibleId,
                Status = status,
                WorkflowStatus = workflow,
                SignedAt = signedAt,
                CreatedAt = date,
            };
            db.Acts.Add(act);
            await db.SaveChangesAsync();
            return act.Id;
        }

        async Task Record(int id, string action)
        {
            db.ObjectAuditEvents.Add(new ObjectAuditEvent { ObjectType = "act", ObjectId = id, Action = action, CreatedAt = date });
            await db.SaveChangesAsync();
        }

        async Task Current(int expected, int? excluding = null)
        {
            db.ChangeTracker.Clear();
            var ids = excluding.HasValue
                ? db.Acts.Where(a => a.Id == original.Id).EffectiveActIds(db, excluding)
                : db.EffectiveInvoiceActIds([invoice.Id]);
            Assert.Equal(expected, await ids.SingleAsync());
        }

        async Task Cancel(int id)
        {
            var request = new CancelActRequest { Reason = "Вернуть предыдущую версию" };
            Assert.IsType<OkObjectResult>((await scope.Source.Controller.Cancel(id, request, default)).Result);
        }

        await Version("DRAFT", ActStatus.Created, ActWorkflowStatus.Draft, date.AddDays(7));
        await Version("PENDING", ActStatus.Created, ActWorkflowStatus.OnApproval);
        await Version("REJECTED", ActStatus.Created, ActWorkflowStatus.ApprovalRejected);
        await Version("CANCELLED", ActStatus.Terminated, ActWorkflowStatus.Cancelled, date.AddDays(8));
        await Version("FOREIGN", ActStatus.Signed, ActWorkflowStatus.Signed, date.AddDays(9), scope.Source.Invoice.Id);
        var modern = await Version("MODERN", ActStatus.Created, ActWorkflowStatus.Approved);
        var submitted = await Version("SUBMITTED", ActStatus.Signed, ActWorkflowStatus.Signed, date.AddHours(12));
        await Record(modern, "CorrectionCreated");
        await Record(submitted, "CorrectionSubmitted");
        await Current(original.Id);
        var sent = await Version("TRANSFERRED", ActStatus.Transferred, ActWorkflowStatus.OnSigning);
        await db.Acts.Where(a => a.Id == sent).ExecuteUpdateAsync(s => s.SetProperty(a => a.SentForSigningAt, date.AddHours(4)));
        await Current(sent);
        await Cancel(sent);
        await Current(original.Id);

        var undated = await Version("NO-SIGNED-AT", ActStatus.Signed, ActWorkflowStatus.Signed);
        var approved = await Version("APPROVED", ActStatus.Created, ActWorkflowStatus.Approved);
        // Restore historical timestamps directly because SaveChanges also stamps UpdatedAt.
        await db.Acts.Where(a => a.Id == modern).ExecuteUpdateAsync(s => s.SetProperty(a => a.UpdatedAt, date));
        await db.Acts.Where(a => a.Id == undated).ExecuteUpdateAsync(s => s
            .SetProperty(a => a.CreatedAt, date.AddHours(60))
            .SetProperty(a => a.UpdatedAt, (DateTime?)null));
        await db.Acts.Where(a => a.Id == approved).ExecuteUpdateAsync(s => s.SetProperty(a => a.UpdatedAt, date.AddDays(2)));
        var signed = await Version("SIGNED", ActStatus.Signed, ActWorkflowStatus.Signed, date.AddDays(3));
        var tied = await Version("TIED", ActStatus.Signed, ActWorkflowStatus.Signed, date.AddDays(3));
        var older = await Version("OLDER", ActStatus.Signed, ActWorkflowStatus.Signed, date.AddDays(1));
        await Current(tied);
        await Current(signed, excluding: tied);

        await Record(submitted, "CorrectionApproved");
        await Record(modern, "CorrectionApproved");
        await Current(modern);
        await Current(submitted, excluding: modern);
        await Cancel(modern);
        await Current(submitted);
        await Cancel(submitted);
        await Current(tied);
        await Cancel(tied);
        await Current(signed);
        await Cancel(signed);
        await Current(undated);
        await Cancel(undated);
        await Current(approved);
        await Cancel(approved);
        var corrections = await db.Acts.AsNoTracking().Where(a => a.OriginalActId == original.Id).ToDictionaryAsync(a => a.Id);
        var beforeCancellation = corrections[approved].CancelledAt!.Value.AddDays(-1);
        var history = await db.ReadAcceptedActVersionsAsync(corrections, beforeCancellation, CancellationToken.None);
        var historicalApproval = Assert.Single(history, version => version.Act.Id == approved);
        Assert.Equal(0, historicalApproval.DecisionId);
        Assert.Equal(date.AddDays(2), historicalApproval.Rank);
        await Current(older);
        await Cancel(older);
        await Current(original.Id);
    }

    [Fact]
    public async Task CorrectionReview_UsesDecisionOrderAndRestoresThePreviousVersionOnCancel()
    {
        await using var db = await CreateContextAsync();
        var ct = CancellationToken.None;
        var client = await CreateClientAsync(db);
        var author = CreateAdminController(db);
        var reviewer = await CreateAdminUserAsync(db, "Согласующий", "review@example.invalid");
        var manager = await CreateAdminUserAsync(db, "Руководитель", "manager@example.invalid");
        var assigned = CreateControllerForUser(db, reviewer.Id, includeAdminRoleClaim: true);
        var deputy = CreateControllerForUser(db, manager.Id, includeAdminRoleClaim: true);
        var invoice = await CreateInvoiceAsync(db, "REV-A", new DateTime(2026, 4, 15), client.Id,
            [new InvoiceLineItem { Name = "Позиция", Quantity = 10m, Unit = "шт.", Price = 100m, SortOrder = 0 }]);
        var original = await CreateManualActAsync(db, client.Id, "REV-O", 400m, ActStatus.Signed, invoice.Id);
        var lineId = await db.InvoiceLineItems.Where(l => l.PaymentId == invoice.Id).Select(l => l.Id).SingleAsync();
        original.CreationMode = ActCreationMode.Partial;
        original.LineItems.Add(new ActLineItem
        {
            Name = "Позиция",
            Price = 100m,
            Quantity = 4m,
            Unit = "шт.",
            SourceSortOrder = 0,
            SourceKey = $"db:{lineId}",
            InvoiceLineItemId = lineId,
        });
        await SetIssuedSellerAsync(db, original);
        var issuedCompany = await db.LegalEntities.SingleAsync(c => c.Id == original.SellerCompanyId);
        var issuedSeal = new CompanyBrandImageVersion
        {
            LegalEntityId = issuedCompany.Id,
            Kind = CompanyBrandImageKinds.Seal,
            Sha256 = new string('b', 64),
            DataUrl = "data:image/png;base64,U0VBTA==",
        };
        db.CompanyBrandImageVersions.Add(issuedSeal);
        await db.SaveChangesAsync();
        original.SellerSnapshotJson = PayPlanner.Api.Services.Companies.SellerLegalEntityComposer.ToSnapshotJson(
            issuedCompany, sealVersionId: issuedSeal.Id, imagesFrozen: true);
        await db.SaveChangesAsync();

        async Task<int> NewDraft(decimal quantity)
        {
            db.ChangeTracker.Clear();
            var result = await author.CreateCorrection(original.Id, new CreateActCorrectionRequest { Reason = "Изменение" }, ct);
            var draft = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(result.Result).Value);
            db.ChangeTracker.Clear();
            var change = new UpsertActRequest
            {
                Number = draft.Number,
                Date = draft.Date,
                InvoiceId = invoice.Id,
                ClientId = client.Id,
                ResponsibleId = draft.ResponsibleId,
                InvoiceNumber = invoice.Account,
                CreationMode = ActCreationMode.Partial,
                Status = ActStatus.Created,
                WorkflowStatus = ActWorkflowStatus.Draft,
                LineItems = [new ActLineItemRequest { SourceKey = $"db:{lineId}", Quantity = quantity }],
            };
            var edited = await author.Update(draft.Id, change, ct);
            if (quantity > 10m)
            {
                Assert.IsType<BadRequestObjectResult>(edited.Result);
                // Simulate a previously valid draft whose services are no longer available.
                db.ChangeTracker.Clear();
                var entity = await db.Acts.Include(a => a.LineItems).SingleAsync(a => a.Id == draft.Id);
                entity.Amount = 100m * quantity;
                Assert.Single(entity.LineItems).Quantity = quantity;
                await db.SaveChangesAsync();
            }
            else
            {
                var dto = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(edited.Result).Value);
                Assert.Equal(100m * quantity, dto.Amount);
                Assert.Equal($"db:{lineId}", Assert.Single(dto.LineItems).SourceKey);
            }
            db.ChangeTracker.Clear();
            change.WorkflowStatus = ActWorkflowStatus.Approved;
            Assert.IsType<ConflictObjectResult>((await author.Update(draft.Id, change, ct)).Result);
            db.ChangeTracker.Clear();
            return draft.Id;
        }

        async Task AssertCurrent(int id, decimal quantity)
        {
            db.ChangeTracker.Clear();
            var effective = db.EffectiveInvoiceActIds([invoice.Id]);
            Assert.Equal(id, await effective.SingleAsync());
            Assert.Equal(quantity, await db.Set<ActLineItem>().Where(x => effective.Contains(x.ActId)).SumAsync(x => x.Quantity));
        }

        async Task<ActionResult?> Transition(ActsController controller, int id, string next)
        {
            db.ChangeTracker.Clear();
            var updated = await db.Acts.Where(a => a.Id == id).Select(a => a.UpdatedAt).SingleAsync();
            return (await controller.UpdateWorkflowStatus(id, new UpdateNamedStatusRequest
            {
                Status = next,
                Reason = "Проверено",
                ExpectedUpdatedAt = updated.HasValue ? new DateTimeOffset(DateTime.SpecifyKind(updated.Value, DateTimeKind.Utc)) : null,
            }, ct)).Result;
        }

        var first = await NewDraft(3m);
        var second = await NewDraft(2m);
        await AssertCurrent(original.Id, 4m);
        Assert.IsType<ConflictObjectResult>((await author.MarkSigned(first, ct)).Result);
        Assert.IsType<OkObjectResult>(await Transition(author, second, ActWorkflowStatus.OnApproval));
        Assert.IsType<ConflictObjectResult>(await Transition(author, second, ActWorkflowStatus.Approved));
        db.SystemSettings.AddRange(
            new SystemSetting { Key = CorrectionReviewSettings.Reviewer, Value = reviewer.Id.ToString() },
            new SystemSetting { Key = CorrectionReviewSettings.Manager, Value = manager.Id.ToString() });
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>((await assigned.UpdateWorkflowStatus(second, new UpdateNamedStatusRequest
        {
            Status = ActWorkflowStatus.Approved,
            Reason = "Старая версия",
            ExpectedUpdatedAt = DateTimeOffset.UnixEpoch,
        }, ct)).Result);
        Assert.IsType<ForbidResult>(await Transition(author, second, ActWorkflowStatus.Approved));
        Assert.IsType<ForbidResult>(await Transition(deputy, second, ActWorkflowStatus.Approved));
        // Simulate a missing archived image between submission and the decision.
        var seal = await db.CompanyBrandImageVersions.SingleAsync();
        db.CompanyBrandImageVersions.Remove(seal);
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>(await Transition(assigned, second, ActWorkflowStatus.Approved));
        await AssertCurrent(original.Id, 4m);
        Assert.False(await db.ObjectAuditEvents.AnyAsync(e => e.ObjectType == "act" && e.ObjectId == second && e.Action == "CorrectionApproved"));
        db.CompanyBrandImageVersions.Add(seal);
        await db.SaveChangesAsync();
        Assert.IsType<OkObjectResult>(await Transition(assigned, second, ActWorkflowStatus.Approved));
        await AssertCurrent(second, 2m);
        var overbooked = await NewDraft(11m);
        Assert.IsType<OkObjectResult>(await Transition(author, overbooked, ActWorkflowStatus.OnApproval));
        Assert.IsType<ConflictObjectResult>(await Transition(assigned, overbooked, ActWorkflowStatus.Approved));
        await AssertCurrent(second, 2m);
        Assert.IsType<OkObjectResult>(await Transition(author, first, ActWorkflowStatus.OnApproval));
        await db.Users.Where(u => u.Id == reviewer.Id).ExecuteUpdateAsync(x => x.SetProperty(u => u.IsActive, false));
        Assert.IsType<OkObjectResult>(await Transition(deputy, first, ActWorkflowStatus.Approved));
        await AssertCurrent(first, 3m);
        Assert.IsType<OkObjectResult>((await author.MarkSigned(second, ct)).Result);
        await AssertCurrent(first, 3m);
        Assert.IsType<ConflictObjectResult>(await author.Delete(original.Id, ct));
        Assert.IsType<ConflictObjectResult>(await author.Delete(first, ct));
        var cancel = new CancelActRequest { Reason = "Вернуть прежнюю версию" };
        Assert.IsType<OkObjectResult>((await author.Cancel(first, cancel, ct)).Result);
        await AssertCurrent(second, 2m);
        Assert.IsType<ConflictObjectResult>((await author.Cancel(first, new CancelActRequest { Reason = "Повтор" }, ct)).Result);
        Assert.IsType<ConflictObjectResult>((await author.MarkSigned(first, ct)).Result);
        Assert.IsType<ConflictObjectResult>(await Transition(author, first, ActWorkflowStatus.Draft));
        // The original used four. Another act has already consumed seven of the ten units.
        var other = await CreateManualActAsync(db, client.Id, "REV-OTHER", 700m, ActStatus.Signed, invoice.Id);
        other.CreationMode = ActCreationMode.Partial;
        other.LineItems.Add(new ActLineItem
        {
            Name = "Позиция",
            Price = 100m,
            Quantity = 7m,
            Unit = "шт.",
            SourceSortOrder = 0,
            SourceKey = $"db:{lineId}",
            InvoiceLineItemId = lineId,
        });
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>(await Transition(author, second, ActWorkflowStatus.Cancelled));
        db.ChangeTracker.Clear();
        Assert.IsType<ConflictObjectResult>((await author.Cancel(second, cancel, ct)).Result);
        db.ChangeTracker.Clear();
        Assert.Equal(1, await db.ObjectAuditEvents.CountAsync(e => e.Action == "CorrectionCancelled"));
        Assert.Contains(second, await db.EffectiveInvoiceActIds([invoice.Id]).ToArrayAsync());
        var release = await db.Acts.SingleAsync(a => a.Id == other.Id);
        release.Status = ActStatus.Terminated;
        await db.SaveChangesAsync();
        Assert.IsType<OkObjectResult>(await Transition(author, second, ActWorkflowStatus.Cancelled));
        await AssertCurrent(original.Id, 4m);
        Assert.Equal(cancel.Reason, (await db.Acts.FindAsync(first))!.CancelledReason);
        Assert.Equal(2, await db.ObjectAuditEvents.CountAsync(e => e.Action == "CorrectionApproved"));
        Assert.Equal(2, await db.ObjectAuditEvents.CountAsync(e => e.Action == "CorrectionCancelled"));
        Assert.Equal(ActStatus.Signed, (await db.Acts.FindAsync(original.Id))!.Status);
    }

    [Fact]
    public async Task CreateCorrection_CopiesOriginalActAndShowsCorrectionChain()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        await CreateUserAsync(db, "Администратор", "admin-correction@example.com", isActive: true, isApproved: true);
        var original = await CreateManualActAsync(db, client.Id, "ACT-COR-1", 12_500m, ActStatus.Signed);
        await SetIssuedSellerAsync(db, original);
        var contract = await CreateContractAsync(db, "CON-COR-1");
        db.Set<ActLineItem>().Add(new ActLineItem
        {
            ActId = original.Id,
            SortOrder = 10,
            SourceKey = "manual-1",
            Name = "Представительство в суде",
            Quantity = 1,
            Unit = "усл.",
            Price = 12_500m,
        });
        db.ContractActs.Add(new ContractAct
        {
            ContractId = contract.Id,
            ActId = original.Id,
        });
        await db.SaveChangesAsync();

        var controller = CreateAdminController(db);

        var action = await controller.CreateCorrection(
            original.Id,
            new CreateActCorrectionRequest { Reason = "Изменился объем услуг" },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var correction = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(original.Id, correction.OriginalActId);
        Assert.Equal(original.Number, correction.OriginalActNumber);
        Assert.Equal("ACT-COR-1-К1", correction.Number);
        Assert.Equal(ActStatus.Created, correction.Status);
        Assert.Equal(ActWorkflowStatus.Draft, correction.WorkflowStatus);
        Assert.Equal(original.Amount, correction.Amount);
        Assert.Contains("Изменился объем услуг", correction.Comment, StringComparison.Ordinal);

        var line = Assert.Single(correction.LineItems);
        Assert.Equal("manual-1", line.SourceKey);
        Assert.Equal("Представительство в суде", line.Name);
        Assert.Equal(12_500m, line.Price);

        Assert.True(await db.ContractActs.AsNoTracking().AnyAsync(link =>
            link.ContractId == contract.Id && link.ActId == correction.Id));

        var originalAction = await controller.GetById(original.Id, CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(originalAction.Result);
        var originalDto = Assert.IsType<ActDto>(ok.Value);
        var correctionLink = Assert.Single(originalDto.CorrectionActs);
        Assert.Equal(correction.Id, correctionLink.Id);
        Assert.Equal(correction.Number, correctionLink.Number);
    }

    [Fact]
    public async Task Create_ManualActWithContractId_CreatesContractLinkAndUpdatesContractActTotal()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var contract = await CreateContractAsync(db, "CON-ACT-MANUAL");
        contract.BillingMode = ContractBillingMode.Fixed;
        contract.Amount = 20_000m;
        db.ClientContracts.Add(new ClientContract
        {
            ClientId = client.Id,
            ContractId = contract.Id,
        });
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-MANUAL-CONTRACT",
                Date = new DateTime(2026, 4, 23),
                Amount = 12_500m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                ContractId = contract.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(contract.Id, dto.ContractId);
        Assert.True(await db.ContractActs.AsNoTracking().AnyAsync(link =>
            link.ContractId == contract.Id && link.ActId == dto.Id));

        var contractsController = new ContractsController(db, new NoopFormRequirementsService());
        var contractAction = await contractsController.GetById(contract.Id, CancellationToken.None);
        var contractOk = Assert.IsType<OkObjectResult>(contractAction.Result);
        var contractDto = Assert.IsType<ContractDto>(contractOk.Value);
        Assert.Equal(12_500m, contractDto.ActAmountTotal);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task Update_ContractLinks_DistinguishesMissingFieldFromExplicitNull(bool correction, bool clear)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = CreateAdminController(db);
        var original = await CreateManualActAsync(db, client.Id, "ACT-LINK", 100m,
            correction ? ActStatus.Signed : ActStatus.Created);
        if (correction) await SetIssuedSellerAsync(db, original);
        var first = await CreateContractAsync(db, "ACT-FIRST");
        var second = await CreateContractAsync(db, "ACT-SECOND");
        foreach (var contract in new[] { first, second })
        {
            db.ClientContracts.Add(new ClientContract { ClientId = client.Id, ContractId = contract.Id });
            db.ContractActs.Add(new ContractAct { ActId = original.Id, ContractId = contract.Id });
        }
        await db.SaveChangesAsync();
        var id = original.Id;
        var number = original.Number;
        if (correction)
        {
            var created = await controller.CreateCorrection(id, new CreateActCorrectionRequest { Reason = "Уточнение" }, CancellationToken.None);
            var draft = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(created.Result).Value);
            id = draft.Id;
            number = draft.Number;
        }

        db.ChangeTracker.Clear();
        var request = JsonSerializer.Deserialize<UpsertActRequest>(clear ? "{\"contractId\":null}" : "{}", JsonSerializerOptions.Web)!;
        request.ClientId = client.Id;
        request.Date = original.Date;
        request.Number = number;
        request.Amount = 100m;
        request.Comment = "Изменено только примечание";
        request.WorkflowStatus = ActWorkflowStatus.Draft;
        var result = await controller.Update(id, request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(result.Result);
        var links = await db.ContractActs.AsNoTracking().Where(link => link.ActId == id)
            .OrderBy(link => link.ContractId).Select(link => link.ContractId).ToArrayAsync();
        if (clear) Assert.Empty(links);
        else Assert.Equal([first.Id, second.Id], links);
        if (correction) Assert.Equal(2, await db.ContractActs.CountAsync(link => link.ActId == original.Id));
    }

    [Fact]
    public async Task Update_ManualActContractId_ReplacesContractLink()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var firstContract = await CreateContractAsync(db, "CON-ACT-FIRST");
        var secondContract = await CreateContractAsync(db, "CON-ACT-SECOND");
        db.ClientContracts.AddRange(
            new ClientContract { ClientId = client.Id, ContractId = firstContract.Id },
            new ClientContract { ClientId = client.Id, ContractId = secondContract.Id });
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var createAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-MOVE-CONTRACT",
                Date = new DateTime(2026, 4, 24),
                Amount = 8_000m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                ContractId = firstContract.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var createdDto = Assert.IsType<ActDto>(created.Value);

        var updateAction = await controller.Update(
            createdDto.Id,
            new UpsertActRequest
            {
                Number = "ACT-MOVE-CONTRACT",
                Date = new DateTime(2026, 4, 24),
                Amount = 9_000m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                ContractId = secondContract.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updated = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal(secondContract.Id, updated.ContractId);
        var links = await db.ContractActs
            .AsNoTracking()
            .Where(link => link.ActId == createdDto.Id)
            .Select(link => link.ContractId)
            .ToListAsync();
        Assert.Equal([secondContract.Id], links);
    }

    [Fact]
    public async Task Create_RejectsContractThatIsNotLinkedToActClient()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var otherClient = await CreateClientAsync(db);
        var contract = await CreateContractAsync(db, "CON-ACT-OTHER-CLIENT");
        db.ClientContracts.Add(new ClientContract
        {
            ClientId = otherClient.Id,
            ContractId = contract.Id,
        });
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-WRONG-CONTRACT",
                Date = new DateTime(2026, 4, 25),
                Amount = 7_000m,
                CreationMode = ActCreationMode.Manual,
                ClientId = client.Id,
                ContractId = contract.Id,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action.Result);
        Assert.Contains("Client is not linked", Convert.ToString(badRequest.Value), StringComparison.OrdinalIgnoreCase);
        Assert.False(await db.Acts.AsNoTracking().AnyAsync());
    }

    [Theory]
    [InlineData(1, false)]
    [InlineData(3, false)]
    [InlineData(1, true)]
    public async Task FullActSelection_RejectsChangedRemainderAndAcceptsReviewedQuantity(int used, bool cancel)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-REVIEW", new DateTime(2026, 4, 15), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Quantity = 3m, Unit = "шт", Price = 500m }]);
        var key = $"db:{await db.InvoiceLineItems.Select(item => item.Id).SingleAsync()}";
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var previous = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(new UpsertActRequest
        {
            Date = invoice.Date,
            ClientId = client.Id,
            InvoiceId = invoice.Id,
            CreationMode = ActCreationMode.Partial,
            LineItems = [new ActLineItemRequest { SourceKey = key, Quantity = used }],
        }, default)).Result).Value);
        var request = new UpsertActRequest
        {
            Date = invoice.Date,
            ClientId = client.Id,
            InvoiceId = invoice.Id,
            CreationMode = ActCreationMode.Full,
            LineItems = [new ActLineItemRequest { SourceKey = key, Quantity = cancel ? 3m - used : 3m }],
        };
        if (cancel)
        {
            var cancelled = await controller.UpdateWorkflowStatus(previous.Id,
                new UpdateNamedStatusRequest { Status = ActWorkflowStatus.Cancelled, Reason = "Проверка остатка" }, default);
            Assert.IsType<OkObjectResult>(cancelled.Result);
        }

        var conflict = Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        Assert.Equal("actInvoiceRemainderChanged", JsonSerializer.SerializeToElement(conflict.Value).GetProperty("code").GetString());
        Assert.Equal(previous.Id, await db.Acts.AsNoTracking().Select(item => item.Id).SingleAsync());
        Assert.Equal((decimal)used, await db.Set<ActLineItem>().AsNoTracking().Select(item => item.Quantity).SingleAsync());
        Assert.False(await db.ActCreateReceipts.AnyAsync());

        var available = cancel ? 3m : 3m - used;
        if (available == 0m) return;
        request.LineItems[0].Quantity = available;
        var saved = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(available, Assert.Single(saved.LineItems).Quantity);
        Assert.Equal(available * 500m, saved.Amount);
    }

    [Fact]
    public async Task FullActSelection_RejectsRemovedSourceInsteadOfSwitchingToManual()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-REMOVED", new DateTime(2026, 4, 15), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "шт", Price = 500m }]);
        var source = await db.InvoiceLineItems.SingleAsync();
        db.InvoiceLineItems.Remove(source);
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var result = await controller.Create(new UpsertActRequest
        {
            Date = invoice.Date,
            ClientId = client.Id,
            InvoiceId = invoice.Id,
            CreationMode = ActCreationMode.Full,
            LineItems = [new ActLineItemRequest { SourceKey = $"db:{source.Id}", Name = "Услуга", Quantity = 1m, Unit = "шт", Price = 500m }],
        }, default);

        Assert.IsType<ConflictObjectResult>(result.Result);
        Assert.False(await db.Acts.AnyAsync());
    }

    [Fact]
    public async Task FullActSelection_EditChecksEachKeyWithoutConsumingItsOwnQuantity()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-EDIT", new DateTime(2026, 4, 15), client.Id,
        [
            new InvoiceLineItem { Name = "Первая", Quantity = 2m, Unit = "шт", Price = 500m, SortOrder = 0 },
            new InvoiceLineItem { Name = "Вторая", Quantity = 1m, Unit = "шт", Price = 500m, SortOrder = 1 },
        ]);
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Date = invoice.Date,
            ClientId = client.Id,
            InvoiceId = invoice.Id,
            CreationMode = ActCreationMode.Full,
        };
        var original = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        var keys = original.LineItems.OrderBy(item => item.SourceSortOrder).Select(item => item.SourceKey).ToArray();
        request.Number = original.Number;
        request.Title = "Обновлённый акт";
        request.Amount = original.Amount;
        request.LineItems =
        [
            new ActLineItemRequest { SourceKey = keys[0], Quantity = 1m },
            new ActLineItemRequest { SourceKey = keys[1], Quantity = 2m },
        ];
        Assert.IsType<ConflictObjectResult>((await controller.Update(original.Id, request, default)).Result);
        request.LineItems.RemoveAt(1);
        request.LineItems[0].Quantity = 2m;
        Assert.IsType<ConflictObjectResult>((await controller.Update(original.Id, request, default)).Result);
        var unchanged = await db.Acts.AsNoTracking().Include(item => item.LineItems).SingleAsync();
        Assert.Equal(original.Title, unchanged.Title);
        Assert.Equal(original.UpdatedAt, unchanged.UpdatedAt);
        Assert.Equal(original.LineItems.Select(item => item.Id).Order(), unchanged.LineItems.Select(item => (int?)item.Id).Order());

        request.LineItems =
        [
            new ActLineItemRequest { SourceKey = keys[1], Quantity = 1m },
            new ActLineItemRequest { SourceKey = $" {keys[0].ToUpperInvariant()} ", Quantity = 1.25m },
            new ActLineItemRequest { SourceKey = keys[0], Quantity = 0.75m },
        ];
        var updated = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await controller.Update(original.Id, request, default)).Result).Value);
        Assert.Equal(request.Title, updated.Title);
        Assert.Equal(original.Amount, updated.Amount);
        Assert.Equal(2, updated.LineItems.Count);
        Assert.Equal(2m, updated.LineItems.Single(item => item.SourceKey == keys[0]).Quantity);
    }

    [Fact]
    public async Task Create_FullAct_UsesAllRemainingInvoiceLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-100",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Подготовка иска", Quantity = 1m, Unit = "усл.ед.", Price = 10_000m, SortOrder = 0 },
                new InvoiceLineItem { Name = "Участие в заседании", Quantity = 2m, Unit = "усл.ед.", Price = 5_000m, SortOrder = 1 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Number = "ACT-100",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        };

        var action = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(20_000m, dto.Amount);
        Assert.Equal(ActCreationMode.Full, dto.CreationMode);
        Assert.Equal(invoicePayment.Id, dto.InvoiceId);
        Assert.Equal("INV-100", dto.InvoiceNumber);
        Assert.Equal(2, dto.LineItems.Count);
        Assert.Collection(
            dto.LineItems.OrderBy(item => item.SourceSortOrder),
            first =>
            {
                Assert.Equal("Подготовка иска", first.Name);
                Assert.Equal(1m, first.Quantity);
            },
            second =>
            {
                Assert.Equal("Участие в заседании", second.Name);
                Assert.Equal(2m, second.Quantity);
            });
    }

    [Fact]
    public async Task Create_PartialAct_RejectsQuantityAboveRemaining()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-101",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Подготовка жалобы", Quantity = 1m, Unit = "усл.ед.", Price = 7_000m, SortOrder = 0 },
            ]);

        var sourceKey = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == invoicePayment.Id)
            .Select(item => $"db:{item.Id}")
            .SingleAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Number = "ACT-101",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Partial,
            LineItems =
            [
                new ActLineItemRequest
                {
                    SourceKey = sourceKey,
                    Quantity = 2m,
                },
            ],
        };

        var action = await controller.Create(request, CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action.Result);
        var message = Assert.IsType<string>(badRequest.Value);
        Assert.Contains("остатка", message, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_LegacyLineIdentityCannotLinkUnrelatedRowsOrDuplicateKeys(bool duplicate)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "LEGACY-A", new DateTime(2026, 4, 15), client.Id, []);
        var lines = new List<InvoiceLineItemDto>
        {
            new() { Id = 123456, SourceKey = "legacy:0", Name = "Консультация", Price = 100m, Quantity = 2m, Unit = "шт" },
        };
        if (duplicate)
            lines.Add(new InvoiceLineItemDto { SourceKey = "LEGACY:0", Name = "Другая услуга", Price = 200m, Quantity = 1m });
        invoice.Amount = 200m;
        invoice.SystemNotes = InvoiceLineItemStorage.Marker + JsonSerializer.Serialize(lines);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateAdminController(db);
        var response = await controller.Create(new UpsertActRequest
        {
            Number = "ACT-LEGACY-A",
            Date = invoice.Date,
            InvoiceId = invoice.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        }, CancellationToken.None);
        if (duplicate)
        {
            Assert.IsType<ConflictObjectResult>(response.Result);
            Assert.Empty(await db.Acts.ToListAsync());
        }
        else
        {
            Assert.IsType<CreatedResult>(response.Result);
            var line = await db.Set<ActLineItem>().SingleAsync();
            Assert.Equal("legacy:0", line.SourceKey);
            Assert.Null(line.InvoiceLineItemId);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_SecondAct_UsesOnlyRemainingInvoiceLineItems(bool withCorrectionDraft)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-102",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Подготовка документов", Quantity = 2m, Unit = "усл.ед.", Price = 4_000m, SortOrder = 0 },
                new InvoiceLineItem { Name = "Выезд в суд", Quantity = 1m, Unit = "усл.ед.", Price = 8_000m, SortOrder = 1 },
            ]);

        var sourceKey = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == invoicePayment.Id && item.SortOrder == 0)
            .Select(item => $"db:{item.Id}")
            .SingleAsync();

        var controller = withCorrectionDraft ? CreateAdminController(db) : new ActsController(db, new NoopFormRequirementsService());
        var partialRequest = new UpsertActRequest
        {
            Number = "ACT-102-1",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Partial,
            LineItems =
            [
                new ActLineItemRequest
                {
                    SourceKey = sourceKey,
                    Quantity = 1m,
                },
            ],
        };

        var partialAction = await controller.Create(partialRequest, CancellationToken.None);
        Assert.IsType<CreatedResult>(partialAction.Result);

        if (withCorrectionDraft)
        {
            var source = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(partialAction.Result).Value);
            await SetIssuedSellerAsync(db, await db.Acts.SingleAsync(a => a.Id == source.Id));
            db.ChangeTracker.Clear();
            var response = await controller.CreateCorrection(source.Id, new CreateActCorrectionRequest { Reason = "Замена" }, CancellationToken.None);
            var draft = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(response.Result).Value);
            Assert.Equal(ActWorkflowStatus.Draft, draft.WorkflowStatus);
            db.ChangeTracker.Clear();
        }

        var fullRequest = new UpsertActRequest
        {
            Number = "ACT-102-2",
            Date = new DateTime(2026, 4, 17),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        };

        var fullAction = await controller.Create(fullRequest, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(fullAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(12_000m, dto.Amount);
        Assert.Collection(
            dto.LineItems.OrderBy(item => item.SourceSortOrder),
            first =>
            {
                Assert.Equal("Подготовка документов", first.Name);
                Assert.Equal(1m, first.Quantity);
            },
            second =>
            {
                Assert.Equal("Выезд в суд", second.Name);
                Assert.Equal(1m, second.Quantity);
            });
    }

    [Theory]
    [InlineData("workflow-status", 2, ActWorkflowStatus.Approved)]
    [InlineData("send-to-signing", 2, ActWorkflowStatus.OnSigning)]
    [InlineData("mark-signed", 2, ActWorkflowStatus.Signed)]
    [InlineData("mark-not-signed", 2, ActWorkflowStatus.NotSigned)]
    [InlineData("workflow-status", 1, ActWorkflowStatus.Approved)]
    [InlineData("send-to-signing", 1, ActWorkflowStatus.OnSigning)]
    [InlineData("mark-signed", 1, ActWorkflowStatus.Signed)]
    [InlineData("mark-not-signed", 1, ActWorkflowStatus.NotSigned)]
    public async Task RestoreTerminatedInvoiceAct_RequiresTheWholeSnapshotAndRetriesAfterCancellation(
        string command, int occupied, string expectedWorkflow)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "Автор акта", "restore-actor@example.test");
        var recipient = await CreateAdminUserAsync(db, "Ответственный", "restore-recipient@example.test");
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-620", new DateTime(2026, 4, 20), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Unit = "шт", Quantity = 2m, Price = 5_000m }]);
        var source = await db.InvoiceLineItems.AsNoTracking().SingleAsync(item => item.PaymentId == invoice.Id);
        var notifications = DispatchProxy.Create<INotificationService, RecordingNotificationServiceProxy>();
        var recorder = (RecordingNotificationServiceProxy)(object)notifications;
        var controller = new ActsController(db, new NoopFormRequirementsService(), notificationService: notifications)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(BuildUserClaims(actor.Id, includeAdminRoleClaim: true), "Test")),
                },
            },
        };

        async Task<ActDto> CreateAsync(string number, int quantity)
        {
            var result = await controller.Create(new UpsertActRequest
            {
                Number = number,
                Date = invoice.Date.AddDays(1),
                InvoiceId = invoice.Id,
                InvoiceNumber = invoice.Account,
                ClientId = client.Id,
                ResponsibleId = recipient.Id,
                Status = ActStatus.Created,
                CreationMode = quantity == 2 ? ActCreationMode.Full : ActCreationMode.Partial,
                LineItems = [new ActLineItemRequest { SourceKey = $"db:{source.Id}", Quantity = quantity }],
            }, CancellationToken.None);
            return Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        }

        var original = await CreateAsync("ACT-620-1", 2);
        var snapshot = Assert.Single(original.LineItems);
        var cancelled = await controller.Cancel(original.Id, new CancelActRequest { Reason = "Замена акта" }, CancellationToken.None);
        Assert.IsType<OkObjectResult>(cancelled.Result);
        var replacement = await CreateAsync("ACT-620-2", occupied);
        Assert.Equal((decimal)occupied, Assert.Single(replacement.LineItems).Quantity);
        var before = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == original.Id);
        recorder.Calls.Clear();

        Task<ActionResult<ActDto>> RestoreAsync() => command switch
        {
            "workflow-status" => controller.UpdateWorkflowStatus(original.Id,
                new UpdateNamedStatusRequest { Status = ActWorkflowStatus.Approved, Reason = "Восстановление" }, CancellationToken.None),
            "send-to-signing" => controller.SendToSigning(original.Id, CancellationToken.None),
            "mark-signed" => controller.MarkSigned(original.Id, CancellationToken.None),
            "mark-not-signed" => controller.MarkNotSigned(original.Id, CancellationToken.None),
            _ => throw new ArgumentOutOfRangeException(nameof(command)),
        };

        var conflict = Assert.IsType<ConflictObjectResult>((await RestoreAsync()).Result);
        Assert.Contains("остатка", JsonSerializer.SerializeToElement(conflict.Value).GetProperty("message").GetString());
        Assert.Empty(recorder.Calls);
        var stored = await db.Acts.AsNoTracking().Include(act => act.LineItems).SingleAsync(act => act.Id == original.Id);
        Assert.Equal(ActStatus.Terminated, stored.Status);
        Assert.Equal(ActWorkflowStatus.Cancelled, stored.WorkflowStatus);
        Assert.Equal(before.UpdatedAt, stored.UpdatedAt);
        Assert.Equal(before.CancelledAt, stored.CancelledAt);
        Assert.Equal(actor.Id, stored.CancelledByUserId);
        Assert.Equal("Замена акта", stored.CancelledReason);
        Assert.Equal(before.Comment, stored.Comment);
        Assert.Null(stored.SignedAt);
        Assert.Null(stored.SentForSigningAt);
        Assert.Equal(10_000m, stored.Amount);
        var rejectedLine = Assert.Single(stored.LineItems);
        Assert.Equal(snapshot.Id, rejectedLine.Id);
        Assert.Equal(2m, rejectedLine.Quantity);
        Assert.Equal(5_000m, rejectedLine.Price);
        Assert.Equal(ActStatus.Created, (await db.Acts.AsNoTracking().SingleAsync(act => act.Id == replacement.Id)).Status);

        var release = await controller.Cancel(replacement.Id, new CancelActRequest { Reason = "Отмена замены" }, CancellationToken.None);
        Assert.IsType<OkObjectResult>(release.Result);
        (await db.InvoiceLineItems.SingleAsync(item => item.Id == source.Id)).Price = 6_000m;
        await db.SaveChangesAsync();
        recorder.Calls.Clear();

        var restored = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await RestoreAsync()).Result).Value);
        Assert.Equal(expectedWorkflow, restored.WorkflowStatus);
        Assert.NotEqual(ActStatus.Terminated, restored.Status);
        Assert.Null(restored.CancelledAt);
        Assert.Null(restored.CancelledByUserId);
        Assert.Null(restored.CancelledReason);
        Assert.Equal(before.Comment, restored.Comment);
        Assert.Equal(10_000m, restored.Amount);
        var restoredLine = Assert.Single(restored.LineItems);
        Assert.Equal(snapshot.Id, restoredLine.Id);
        Assert.Equal(snapshot.SourceKey, restoredLine.SourceKey);
        Assert.Equal(2m, restoredLine.Quantity);
        Assert.Equal(5_000m, restoredLine.Price);
        Assert.Equal(nameof(INotificationService.NotifyActChangedAsync), Assert.Single(recorder.Calls).MethodName);
        Assert.Equal(restored.Status, (await db.Acts.AsNoTracking().SingleAsync(act => act.Id == original.Id)).Status);
    }

    [Fact]
    public async Task RestoreTerminatedInvoiceAct_PartialFitsNextToAnotherActAndActiveTransitionsKeepHistory()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-621", new DateTime(2026, 4, 20), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Unit = "шт", Quantity = 2m, Price = 5_000m }]);
        var source = await db.InvoiceLineItems.AsNoTracking().SingleAsync(item => item.PaymentId == invoice.Id);
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Number = "ACT-621-1",
            Date = invoice.Date,
            InvoiceId = invoice.Id,
            ClientId = client.Id,
            Status = ActStatus.Terminated,
            CreationMode = ActCreationMode.Partial,
            LineItems = [new ActLineItemRequest { SourceKey = $"db:{source.Id}", Quantity = 1m }],
        };
        var created = Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);
        var original = Assert.IsType<ActDto>(created.Value);
        request.Number = "ACT-621-2";
        request.Status = ActStatus.Created;
        Assert.IsType<CreatedResult>((await controller.Create(request, CancellationToken.None)).Result);

        var restored = await controller.SendToSigning(original.Id, CancellationToken.None);
        Assert.IsType<OkObjectResult>(restored.Result);
        var currentSource = await db.InvoiceLineItems.SingleAsync(item => item.Id == source.Id);
        currentSource.Quantity = 0.5m;
        currentSource.Price = 6_000m;
        await db.SaveChangesAsync();

        var signed = await controller.MarkSigned(original.Id, CancellationToken.None);
        var dto = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(signed.Result).Value);
        Assert.Equal(ActStatus.Signed, dto.Status);
        Assert.Equal(5_000m, dto.Amount);
        var line = Assert.Single(dto.LineItems);
        Assert.Equal(Assert.Single(original.LineItems).Id, line.Id);
        Assert.Equal(1m, line.Quantity);
        Assert.Equal(5_000m, line.Price);
    }

    [Theory]
    [InlineData("missing-source")]
    [InlineData("split-key")]
    [InlineData("copied-key")]
    [InlineData("manual-line")]
    public async Task RestoreTerminatedInvoiceAct_ChecksSourceIdentityAndAggregatesCopiedLines(string scenario)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoiceAsync(db, "INV-622", new DateTime(2026, 4, 20), client.Id,
            [new InvoiceLineItem { Name = "Услуга", Unit = "шт", Quantity = 2m, Price = 5_000m }]);
        var source = await db.InvoiceLineItems.AsNoTracking().SingleAsync(item => item.PaymentId == invoice.Id);
        var original = await CreateManualActAsync(db, client.Id, "ACT-622-1", 10_000m, ActStatus.Terminated, invoice.Id);
        original.WorkflowStatus = ActWorkflowStatus.Cancelled;
        if (scenario == "missing-source") original.CreationMode = ActCreationMode.Full;
        var key = scenario switch
        {
            "missing-source" => $"db:{source.Id + 1}",
            "manual-line" => "manual:service",
            _ => $"db:{source.Id}",
        };
        original.LineItems.Add(new ActLineItem
        {
            SourceKey = key,
            Name = source.Name,
            Price = source.Price,
            Quantity = scenario == "split-key" ? 1m : 2m,
        });
        if (scenario == "split-key")
            original.LineItems.Add(new ActLineItem
            {
                SortOrder = 1,
                SourceKey = $"DB:{source.Id}",
                Name = source.Name,
                Price = source.Price,
                Quantity = 1m,
            });
        var other = await CreateManualActAsync(db, client.Id, "ACT-622-2", 5_000m, ActStatus.Created, invoice.Id);
        other.LineItems.Add(new ActLineItem
        {
            SourceKey = $"DB:{source.Id}",
            Name = source.Name,
            Price = source.Price,
            Quantity = 1m,
        });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var response = await controller.MarkSigned(original.Id, CancellationToken.None);
        if (scenario == "manual-line")
            Assert.IsType<OkObjectResult>(response.Result);
        else
            Assert.IsType<ConflictObjectResult>(response.Result);
        var stored = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == original.Id);
        Assert.Equal(scenario == "manual-line" ? ActStatus.Signed : ActStatus.Terminated, stored.Status);
    }

    [Fact]
    public async Task Create_TerminatedAct_DoesNotConsumeInvoiceLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-103",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Консультация", Quantity = 1m, Unit = "усл.ед.", Price = 3_000m, SortOrder = 0 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var terminatedRequest = new UpsertActRequest
        {
            Number = "ACT-103-1",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Terminated,
            CreationMode = ActCreationMode.Full,
        };

        var terminatedAction = await controller.Create(terminatedRequest, CancellationToken.None);
        Assert.IsType<CreatedResult>(terminatedAction.Result);

        var nextRequest = new UpsertActRequest
        {
            Number = "ACT-103-2",
            Date = new DateTime(2026, 4, 17),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        };

        var nextAction = await controller.Create(nextRequest, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(nextAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        var lineItem = Assert.Single(dto.LineItems);
        Assert.Equal("Консультация", lineItem.Name);
        Assert.Equal(1m, lineItem.Quantity);
        Assert.Equal(3_000m, dto.Amount);
    }

    [Fact]
    public async Task GetDocument_RendersActLineItems_AsHtml()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-104",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Подготовка заявления", Quantity = 1m, Unit = "усл.ед.", Price = 9_000m, SortOrder = 0 },
                new InvoiceLineItem { Name = "Выезд в суд", Quantity = 1m, Unit = "усл.ед.", Price = 6_000m, SortOrder = 1 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var createRequest = new UpsertActRequest
        {
            Number = "ACT-104",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        };

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);

        var documentResult = await controller.GetDocument(dto.Id, "html", true, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(documentResult);
        var normalizedHtml = System.Net.WebUtility.HtmlDecode(content.Content!)
            .Replace("\u00A0", " ")
            .Replace("\u202F", " ");
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains($"<h1>Акт № {dto.Number} от 16 апреля 2026 г.</h1>", normalizedHtml);
        Assert.Contains("Подготовка заявления", content.Content);
        Assert.Contains("Выезд в суд", content.Content);
    }

    [Fact]
    public async Task GetDocument_ForPartialAct_RendersOnlySelectedActLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-104-P",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Prep docs", Quantity = 2m, Unit = "pcs", Price = 4_000m, SortOrder = 0 },
                new InvoiceLineItem { Name = "Court visit", Quantity = 1m, Unit = "pcs", Price = 8_000m, SortOrder = 1 },
            ]);

        var sourceKey = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == invoicePayment.Id && item.SortOrder == 0)
            .Select(item => $"db:{item.Id}")
            .SingleAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var createRequest = new UpsertActRequest
        {
            Number = "ACT-104-P",
            Date = new DateTime(2026, 4, 16),
            Amount = 0m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Partial,
            LineItems =
            [
                new ActLineItemRequest
                {
                    SourceKey = sourceKey,
                    Quantity = 1m,
                },
            ],
        };

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);

        var documentResult = await controller.GetDocument(dto.Id, "html", true, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(documentResult);
        var normalizedHtml = System.Net.WebUtility.HtmlDecode(content.Content!)
            .Replace("\u00A0", " ")
            .Replace("\u202F", " ");
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains($"<h1>Акт № {dto.Number} от 16 апреля 2026 г.</h1>", normalizedHtml);
        Assert.Contains("Prep docs", normalizedHtml);
        Assert.DoesNotContain("Court visit", normalizedHtml);
        Assert.Contains("Всего оказано услуг 1", normalizedHtml);
        Assert.Contains("4 000,00", normalizedHtml);
    }

    [Fact]
    public void ActDocumentTemplateEngine_RendersReferenceLikeTemplate()
    {
        var client = new Client
        {
            Name = "Хрустеев Сергей Петрович",
            Address = "Самарская область, г. Новокуйбышевск, ул. Суворова, д. 21А, кв. 11",
            Passports =
            [
                new ClientPassport
                {
                    Series = "36 07",
                    Number = "763332",
                },
            ],
        };

        var act = new Act
        {
            Number = "1199",
            Date = new DateTime(2025, 12, 25),
            Amount = 20_000m,
            Comment = "Служебный комментарий из учета",
            Client = client,
            InvoiceNumber = "182",
            Invoice = new Payment
            {
                Account = "182",
                Date = new DateTime(2025, 12, 24),
                InvoiceDocumentTemplateKey = "invoice-offer",
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "АДМ/ Ознакомление с материалами дела (за 1 том)",
                    Quantity = 1m,
                    Unit = "усл.ед.",
                    Price = 10_000m,
                    SortOrder = 0,
                },
                new ActLineItem
                {
                    Name = "ПР/ Юридические услуги / анализ дела",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 10_000m,
                    SortOrder = 1,
                },
            ],
            new LegalEntity
            {
                ShortName = "ИП Кожеваткин Андрей Владимирович",
                FullName = "Индивидуальный предприниматель Кожеваткин Андрей Владимирович",
                Inn = "633009620345",
                Address = "446200, Самарская обл, г Новокуйбышевск, ул. Миронова д. 9",
                TreasuryAccountNumber = "40802810414500006073",
                TreasuryBankName = "ООО \"Банк Точка\"",
                TreasuryBankBik = "044525104",
                TreasuryCorrAccountNumber = "30101810745374525104",
                VatWithoutVat = true,
            },
            includeSignatureAndSeal: false);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");

        Assert.Contains("<main class=\"document\">", normalizedHtml);
        Assert.Contains("<h1>", normalizedHtml);
        Assert.Contains("<table class=\"parties\">", normalizedHtml);
        Assert.Contains("Акт № 1199 от 25 декабря 2025 г.", normalizedHtml);
        Assert.Contains("Счет-договор № 182 от 24.12.2025", normalizedHtml);
        Assert.Contains("к/с 30101810745374525104", normalizedHtml);
        Assert.Contains("Паспорт серия 36 07 № 763332", normalizedHtml);
        Assert.True(
            normalizedHtml.IndexOf(client.Address, StringComparison.Ordinal) <
            normalizedHtml.IndexOf("Паспорт серия 36 07 № 763332", StringComparison.Ordinal));
        Assert.Contains("Всего оказано услуг 2", normalizedHtml);
        Assert.Contains("20 000,00", normalizedHtml);
        Assert.Contains("@page { size: A4; margin: 15mm 14mm; }", normalizedHtml);
        Assert.Contains("font-family: Arial, \"DejaVu Sans\", sans-serif", normalizedHtml);
        Assert.DoesNotContain("DejaVu Sans Condensed", normalizedHtml);
        Assert.Contains(".name { width: 53%;", normalizedHtml);
        Assert.Contains(".qty { width: 8%;", normalizedHtml);
        Assert.Contains(".unit { width: 9%;", normalizedHtml);
        Assert.Contains(".price, .sum { width: 12.5%;", normalizedHtml);
        Assert.Contains(".sign-content .seal { display: block; width: 90px; height: 90px;", normalizedHtml);
        Assert.Contains("В том числе НДС:", normalizedHtml);
        Assert.Contains("Служебный комментарий из учета", normalizedHtml);
        Assert.Contains("ИСПОЛНИТЕЛЬ", normalizedHtml);
    }

    [Fact]
    public void ActDocumentTemplateEngine_UsesInvoiceDateAndInvoiceClientPassport()
    {
        var actClient = new Client
        {
            Id = 100,
            Name = "Сорокина Светлана Геннадьевна",
            Address = "446103, Россия, Самарская обл, г Чапаевск, ул Достоевского, д 8",
        };

        var invoiceClient = new Client
        {
            Id = 101,
            Name = "Сорокина Светлана Геннадьевна",
            Passports =
            [
                new ClientPassport
                {
                    Series = "9999",
                    Number = "000001",
                    IssuedBy = "Тестовый паспорт",
                    UpdatedAt = new DateTime(2026, 4, 20),
                },
                new ClientPassport
                {
                    Series = "8113",
                    Number = "527051",
                    IssuedBy = "ТП УФМС России по республике Бурятия",
                    IssuedAt = new DateTime(2013, 10, 9),
                    DepartmentCode = "030-035",
                    IsPrimary = true,
                    UpdatedAt = new DateTime(2026, 4, 15),
                },
            ],
        };

        var act = new Act
        {
            Number = "34",
            Date = new DateTime(2026, 4, 24),
            Amount = 17_500m,
            Client = actClient,
            Invoice = new Payment
            {
                Type = PaymentType.Income,
                Account = "34",
                AccountDate = new DateTime(2026, 4, 15),
                Date = new DateTime(2026, 4, 27),
                Client = invoiceClient,
                Invoice = new Invoice
                {
                    Number = "34",
                    Date = new DateTime(2026, 4, 15),
                },
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Юридические услуги",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 17_500m,
                    SortOrder = 0,
                },
            ],
            mainCompany: null,
            includeSignatureAndSeal: false);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");

        Assert.Contains("Счет № 34 от 15.04.2026", normalizedHtml);
        Assert.DoesNotContain("Счет-договор № 34", normalizedHtml);
        Assert.DoesNotContain("Счет № 34 от 27.04.2026", normalizedHtml);
        Assert.Contains("Паспорт серия 8113 № 527051", normalizedHtml);
        Assert.DoesNotContain("9999", normalizedHtml);
    }

    [Fact]
    public void ActDocumentTemplateEngine_FormatsDocumentDatesAsLocalCalendarDates()
    {
        var act = new Act
        {
            Number = "LOCAL-ACT",
            Date = new DateTime(2026, 6, 8, 23, 30, 0, DateTimeKind.Utc),
            Amount = 15_000m,
            Client = new Client
            {
                Name = "Клиент акта",
            },
            Invoice = new Payment
            {
                Type = PaymentType.Income,
                Account = "INV-ACT-LOCAL",
                AccountDate = new DateTime(2026, 6, 4, 21, 30, 0, DateTimeKind.Utc),
                Date = new DateTime(2026, 6, 12, 22, 0, 0, DateTimeKind.Utc),
                Client = new Client
                {
                    Name = "Клиент счета",
                    Passports =
                    [
                        new ClientPassport
                        {
                            Series = "4321",
                            Number = "098765",
                            IssuedAt = new DateTime(2026, 6, 5, 21, 0, 0, DateTimeKind.Utc),
                            IssuedBy = "ОВД",
                            IsPrimary = true,
                        },
                    ],
                },
                Invoice = new Invoice
                {
                    Number = "INV-ACT-LOCAL",
                    Date = new DateTime(2026, 6, 4, 21, 30, 0, DateTimeKind.Utc),
                },
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Юридические услуги",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 15_000m,
                },
            ],
            mainCompany: null,
            includeSignatureAndSeal: false);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");
        Assert.Contains("Акт № LOCAL-ACT от 8 июня 2026 г.", normalizedHtml);
        Assert.Contains("Счет № INV-ACT-LOCAL от 04.06.2026", normalizedHtml);
        Assert.Contains("Паспорт серия 4321 № 098765, выдан 05.06.2026", normalizedHtml);
        Assert.DoesNotContain("T00:00:00", normalizedHtml, StringComparison.Ordinal);
        var visibleHtml = Regex.Replace(normalizedHtml, "<style[\\s\\S]*?</style>", string.Empty, RegexOptions.IgnoreCase);
        Assert.DoesNotContain("Z", visibleHtml, StringComparison.Ordinal);
    }

    [Fact]
    public void ActDocumentTemplateEngine_RendersExtendedBuyerBlock_LikeInvoice()
    {
        var invoiceClient = new Client
        {
            Id = 101,
            Name = "Тестовый клиент",
            Notes = """__PP_CLIENT_PROFILE_V2__:{"inn":"123456789012","snils":"123-456-789 00","passportSeries":"1234","passportNumber":"567890","passportIssuedBy":"ОВД Тестового района","passportIssueDate":"2020-01-12T00:00:00","passportDepartmentCode":"123-456","passportEntries":[{"series":"1234","number":"567890","issuedBy":"ОВД Тестового района","issueDate":"2020-01-12T00:00:00","departmentCode":"123-456"}]}""",
            Addresses =
            [
                new AddressRecord
                {
                    Type = AddressType.Registration,
                    Value = "Самара, ул. Тестовая, д. 1",
                    IsPrimary = true,
                },
            ],
        };

        var act = new Act
        {
            Number = "35",
            Date = new DateTime(2026, 4, 24),
            Amount = 17_500m,
            Invoice = new Payment
            {
                Type = PaymentType.Income,
                Account = "35",
                AccountDate = new DateTime(2026, 4, 15),
                Client = invoiceClient,
                Invoice = new Invoice
                {
                    Number = "35",
                    Date = new DateTime(2026, 4, 15),
                },
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Юридические услуги",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 17_500m,
                    SortOrder = 0,
                },
            ],
            mainCompany: null,
            includeSignatureAndSeal: false);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");

        Assert.Contains("Тестовый клиент, ИНН 123456789012, СНИЛС 123-456-789 00", normalizedHtml);
        Assert.Contains("Паспорт серия 1234 № 567890", normalizedHtml);
        Assert.Contains("Самара, ул. Тестовая, д. 1", normalizedHtml);

        var buyerNameIndex = normalizedHtml.IndexOf("Тестовый клиент", StringComparison.Ordinal);
        var innIndex = normalizedHtml.IndexOf("ИНН 123456789012", StringComparison.Ordinal);
        var snilsIndex = normalizedHtml.IndexOf("СНИЛС 123-456-789 00", StringComparison.Ordinal);
        var passportIndex = normalizedHtml.IndexOf("Паспорт серия 1234 № 567890", StringComparison.Ordinal);
        var addressIndex = normalizedHtml.IndexOf("Самара, ул. Тестовая, д. 1", StringComparison.Ordinal);
        Assert.True(buyerNameIndex >= 0, "Buyer name should be present in the rendered act.");
        Assert.True(innIndex > buyerNameIndex, "ИНН should be rendered after the buyer name.");
        Assert.True(snilsIndex > innIndex, "СНИЛС should be rendered after ИНН.");
        Assert.True(addressIndex > snilsIndex, "Address should be rendered after СНИЛС.");
        Assert.True(passportIndex > addressIndex, "Passport details should be rendered after the address.");
    }

    [Fact]
    public void ActDocumentTemplateEngine_RendersLegalEntityBuyerBlock_LikeInvoice()
    {
        var legalEntity = new LegalEntity
        {
            Id = 301,
            ShortName = "ООО Ромашка",
            FullName = "Общество с ограниченной ответственностью \"Ромашка\"",
            Inn = "6311000000",
            Kpp = "631101001",
            Ogrn = "1236300000000",
            Director = "Романов Роман Романович",
            Addresses =
            [
                new AddressRecord
                {
                    Type = AddressType.Legal,
                    Value = "Самара, ул. Юридическая, д. 5",
                    IsPrimary = true,
                },
            ],
        };
        var act = new Act
        {
            Number = "36",
            Date = new DateTime(2026, 4, 24),
            Amount = 45_000m,
            Invoice = new Payment
            {
                Type = PaymentType.Income,
                Account = "77",
                AccountDate = new DateTime(2026, 4, 10),
                LegalEntity = legalEntity,
                CounterpartyName = "ООО Ромашка",
                Invoice = new Invoice
                {
                    Number = "77",
                    Date = new DateTime(2026, 4, 10),
                },
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Юридические услуги",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 45_000m,
                    SortOrder = 0,
                },
            ],
            mainCompany: null,
            includeSignatureAndSeal: false);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");

        Assert.Contains("Общество с ограниченной ответственностью &quot;Ромашка&quot;, ИНН 6311000000, КПП 631101001, ОГРН 1236300000000", normalizedHtml);
        Assert.Contains("Самара, ул. Юридическая, д. 5", normalizedHtml);
        Assert.Contains("Счет № 77 от 10.04.2026", normalizedHtml);
        Assert.Contains("/ Романов Р.Р. /", normalizedHtml);
    }

    [Fact]
    public void ActDocumentTemplateEngine_RendersEstablishedSlashSignaturesForBothParties()
    {
        var act = new Act
        {
            Number = "36",
            Date = new DateTime(2026, 4, 24),
            Amount = 10_000m,
            Client = new Client
            {
                Name = "Губанова Оксана Ивановна",
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Юридические услуги",
                    Quantity = 1m,
                    Unit = "услуга",
                    Price = 10_000m,
                    SortOrder = 0,
                },
            ],
            new LegalEntity
            {
                ShortName = "ИП Кожеваткин Андрей Владимирович",
                FullName = "Индивидуальный предприниматель Кожеваткин Андрей Владимирович",
                Director = "Кожеваткин Андрей Владимирович",
                DirectorSignatureDataUrl = "data:image/png;base64,signature-demo",
                SealDataUrl = "data:image/png;base64,seal-demo",
            },
            includeSignatureAndSeal: true);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");

        Assert.Contains("class=\"sign-line\"", normalizedHtml);
        Assert.Contains("class=\"sign-content\"", normalizedHtml);
        Assert.Contains("class=\"signature\" width=\"76\" height=\"42\"", normalizedHtml);
        Assert.Contains("class=\"seal\" width=\"90\" height=\"90\"", normalizedHtml);
        Assert.Equal(2, Regex.Matches(normalizedHtml, "<span class=\"mark\">", RegexOptions.CultureInvariant).Count);
        Assert.Contains("data:image/png;base64,signature-demo", normalizedHtml);
        Assert.Contains("data:image/png;base64,seal-demo", normalizedHtml);
        Assert.Contains("/ Кожеваткин А. В. /", normalizedHtml);
        Assert.Contains("/ Губанова О.И. /", normalizedHtml);
        Assert.DoesNotContain("signature-lines-table", normalizedHtml);
        Assert.DoesNotContain("расшифровка подписи", normalizedHtml);
    }

    [Fact]
    public void ActDocumentTemplateEngine_RendersExpenseActWithSupplierAsExecutorAndCompanyAsCustomer()
    {
        var supplier = new Client
        {
            Id = 201,
            Name = "Исаева Марина",
        };
        var caseClient = new Client
        {
            Id = 202,
            Name = "Павлов Павел Олегович",
        };
        var company = new LegalEntity
        {
            ShortName = "ИП Кожеваткин Андрей Владимирович",
            FullName = "Индивидуальный предприниматель Кожеваткин Андрей Владимирович",
            Inn = "633009620345",
            Address = "446200, Самарская обл, г Новокуйбышевск, ул. Миронова д. 9",
            TreasuryAccountNumber = "40802810414500006073",
            TreasuryBankName = "ТОЧКА ПАО БАНКА \"ФК ОТКРЫТИЕ\"",
            TreasuryBankBik = "044525999",
            TreasuryCorrAccountNumber = "30101810845250000999",
            Director = "Кожеваткин Андрей Владимирович",
            DirectorSignatureDataUrl = "data:image/png;base64,signature-demo",
            SealDataUrl = "data:image/png;base64,seal-demo",
        };
        var act = new Act
        {
            Number = "160",
            Date = new DateTime(2022, 6, 17),
            Amount = 1_200m,
            Client = caseClient,
            InvoiceNumber = "160",
            Invoice = new Payment
            {
                Type = PaymentType.Expense,
                Account = "160",
                AccountDate = new DateTime(2022, 6, 16),
                Client = supplier,
                ExpenseClient = caseClient,
            },
        };

        var html = ActDocumentTemplateEngine.RenderHtml(
            act,
            [
                new ActLineItem
                {
                    Name = "Подготовка письма о возможности заключения мирового соглашения",
                    Quantity = 1m,
                    Unit = "усл.ед.",
                    Price = 1_200m,
                    SortOrder = 0,
                },
            ],
            company,
            includeSignatureAndSeal: true);

        var normalizedHtml = html.Replace("&nbsp;", " ").Replace("\u00A0", " ");
        var supplierIndex = normalizedHtml.IndexOf("Исаева Марина", StringComparison.Ordinal);
        var companyIndex = normalizedHtml.IndexOf("Индивидуальный предприниматель Кожеваткин Андрей Владимирович", StringComparison.Ordinal);

        Assert.True(supplierIndex >= 0, "Поставщик должен быть исполнителем расходного акта.");
        Assert.True(companyIndex > supplierIndex, "Наша организация должна быть заказчиком расходного акта.");
        Assert.Contains("Счет № 160 от 16.06.2022", normalizedHtml);
        Assert.Contains("р/с 40802810414500006073", normalizedHtml);
        Assert.Contains("ТОЧКА ПАО БАНКА &quot;ФК ОТКРЫТИЕ&quot;", normalizedHtml);
        Assert.DoesNotContain("Павлов Павел Олегович", normalizedHtml);
        Assert.DoesNotContain("data:image/png;base64,signature-demo", normalizedHtml);
        Assert.DoesNotContain("data:image/png;base64,seal-demo", normalizedHtml);

        var wordBytes = ActWordDocumentRenderer.Render(html);
        using var wordStream = new MemoryStream(wordBytes);
        using var archive = new System.IO.Compression.ZipArchive(wordStream, System.IO.Compression.ZipArchiveMode.Read);
        var htmlEntry = Assert.Single(archive.Entries, entry => entry.FullName == "word/afchunk.html");
        using var htmlReader = new StreamReader(htmlEntry.Open());
        var wordHtml = htmlReader.ReadToEnd();
        Assert.Contains("font-family: Arial", wordHtml);
        Assert.Contains(".name { width: 53%;", wordHtml);
        Assert.Contains(".qty { width: 8%;", wordHtml);
        Assert.DoesNotContain("DejaVu Sans Condensed", wordHtml);
    }

    [Fact]
    public async Task Get_FiltersActsByInvoiceType()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var incomeInvoicePayment = await CreateInvoiceAsync(
            db,
            "INV-105-IN",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Доходная услуга", Quantity = 1m, Unit = "усл.ед.", Price = 11_000m, SortOrder = 0 },
            ],
            PaymentType.Income);
        var expenseInvoicePayment = await CreateInvoiceAsync(
            db,
            "INV-105-EX",
            new DateTime(2026, 4, 15),
            client.Id,
            [
                new InvoiceLineItem { Name = "Расходная услуга", Quantity = 1m, Unit = "усл.ед.", Price = 9_000m, SortOrder = 0 },
            ],
            PaymentType.Expense);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var incomeCreate = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-105-IN",
                Date = new DateTime(2026, 4, 16),
                Amount = 0m,
                InvoiceId = incomeInvoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);
        var incomeCreated = Assert.IsType<CreatedResult>(incomeCreate.Result);
        var incomeAct = Assert.IsType<ActDto>(incomeCreated.Value);

        var expenseCreate = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-105-EX",
                Date = new DateTime(2026, 4, 16),
                Amount = 0m,
                InvoiceId = expenseInvoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);
        Assert.IsType<CreatedResult>(expenseCreate.Result);

        var action = await controller.Get(
            null,
            null,
            null,
            PaymentType.Income,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            1,
            20,
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var items = Assert.IsAssignableFrom<IEnumerable<ActDto>>(ok.Value?.GetType().GetProperty("items")?.GetValue(ok.Value));
        var total = Assert.IsType<int>(ok.Value?.GetType().GetProperty("total")?.GetValue(ok.Value));
        var materialized = items.ToList();

        var onlyAct = Assert.Single(materialized);
        Assert.Equal(1, total);
        Assert.Equal(incomeAct.Id, onlyAct.Id);
        Assert.Equal(incomeAct.Number, onlyAct.Number);
        Assert.Equal(PaymentType.Income, onlyAct.Type);
    }

    [Fact]
    public async Task Create_ManualAct_RoundTripsStandaloneFields()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var request = new UpsertActRequest
        {
            Number = "ACT-200",
            Title = "Ручной акт",
            Date = new DateTime(2026, 4, 20),
            Amount = 12_345m,
            CreationMode = ActCreationMode.Manual,
            InvoiceNumber = "MAN-200",
            CounterpartyInn = "1234567890",
            Status = ActStatus.Transferred,
            ClientId = client.Id,
            Comment = "Услуги без привязки к счёту",
        };

        var action = await controller.Create(request, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);

        Assert.Equal("1", dto.Number);
        Assert.Equal("Ручной акт", dto.Title);
        Assert.Equal(12_345m, dto.Amount);
        Assert.Equal(ActCreationMode.Manual, dto.CreationMode);
        Assert.Equal("MAN-200", dto.InvoiceNumber);
        Assert.Equal("1234567890", dto.CounterpartyInn);
        Assert.Equal(ActStatus.Transferred, dto.Status);
        Assert.Equal(ActWorkflowStatus.OnSigning, dto.WorkflowStatus);
        Assert.Equal(client.Id, dto.ClientId);
        Assert.Equal("Услуги без привязки к счёту", dto.Comment);
        Assert.Empty(dto.LineItems);

        var storedAct = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == dto.Id);
        Assert.Equal(ActWorkflowStatus.OnSigning, storedAct.WorkflowStatus);
    }

    [Fact]
    public async Task Update_ManualModeWithoutSelection_ClearsExistingInvoiceLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-201",
            new DateTime(2026, 4, 18),
            client.Id,
            [
                new InvoiceLineItem { Name = "Подготовка позиции", Quantity = 1m, Unit = "усл.ед.", Price = 7_000m, SortOrder = 0 },
                new InvoiceLineItem { Name = "Выезд на заседание", Quantity = 2m, Unit = "усл.ед.", Price = 4_000m, SortOrder = 1 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var createRequest = new UpsertActRequest
        {
            Number = "ACT-201",
            Date = new DateTime(2026, 4, 19),
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Full,
        };

        var createAction = await controller.Create(createRequest, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(15_000m, dto.Amount);
        Assert.Equal(2, dto.LineItems.Count);

        var updateRequest = new UpsertActRequest
        {
            Number = "ACT-201-UPDATED",
            Title = "Обновлённый акт",
            Date = new DateTime(2026, 4, 20),
            Amount = 1m,
            InvoiceId = invoicePayment.Id,
            ClientId = client.Id,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.RequiresClientSignature,
            CreationMode = ActCreationMode.Manual,
            Comment = "Ручной режим должен убрать позиции счета",
        };

        var updateAction = await controller.Update(dto.Id, updateRequest, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(updateAction.Result);
        var updated = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal("ACT-201-UPDATED", updated.Number);
        Assert.Equal("Обновлённый акт", updated.Title);
        Assert.Equal(ActStatus.Created, updated.Status);
        Assert.Equal(ActWorkflowStatus.RequiresClientSignature, updated.WorkflowStatus);
        Assert.Equal("Ручной режим должен убрать позиции счета", updated.Comment);
        Assert.Equal(ActCreationMode.Manual, updated.CreationMode);
        Assert.Equal(1m, updated.Amount);
        Assert.Empty(updated.LineItems);

        db.ChangeTracker.Clear();
        Assert.Empty(await db.Set<ActLineItem>().AsNoTracking().Where(item => item.ActId == dto.Id).ToListAsync());
    }

    [Fact]
    public async Task Delete_SoftDeletesAct_AndRemovesStoredLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-202",
            new DateTime(2026, 4, 18),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга для удаления", Quantity = 1m, Unit = "усл.ед.", Price = 5_500m, SortOrder = 0 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var createAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-202",
                Date = new DateTime(2026, 4, 19),
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(createAction.Result);
        var dto = Assert.IsType<ActDto>(created.Value);

        var deleteAction = await controller.Delete(dto.Id, CancellationToken.None);

        Assert.IsType<NoContentResult>(deleteAction);
        Assert.Null(await db.Acts.AsNoTracking().SingleOrDefaultAsync(item => item.Id == dto.Id));
        Assert.Equal(0, await db.Set<ActLineItem>().AsNoTracking().CountAsync(item => item.ActId == dto.Id));
    }

    [Fact]
    public async Task Get_FiltersByClientIds_ParsesInputAndPaginates()
    {
        await using var db = await CreateContextAsync();
        var firstClient = await CreateClientAsync(db, "Первый клиент");
        var secondClient = await CreateClientAsync(db, "Второй клиент");

        db.Acts.AddRange(
            new Act
            {
                Number = "ACT-301",
                Date = new DateTime(2026, 4, 21),
                Amount = 1_000m,
                ClientId = firstClient.Id,
                Status = ActStatus.Created,
            },
            new Act
            {
                Number = "ACT-302",
                Date = new DateTime(2026, 4, 22),
                Amount = 2_000m,
                ClientId = secondClient.Id,
                Status = ActStatus.Created,
            },
            new Act
            {
                Number = "ACT-303",
                Date = new DateTime(2026, 4, 23),
                Amount = 3_000m,
                ClientId = secondClient.Id,
                Status = ActStatus.Signed,
            });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Get(
            null,
            null,
            null,
            null,
            null,
            null,
            $"0, bad, {secondClient.Id}",
            null,
            null,
            "number",
            "asc",
            1,
            1,
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var response = ok.Value;
        Assert.NotNull(response);
        var items = Assert.IsAssignableFrom<IEnumerable<ActDto>>(response.GetType().GetProperty("items")?.GetValue(response)).ToList();
        var total = Assert.IsType<int>(response.GetType().GetProperty("total")?.GetValue(response));
        var page = Assert.IsType<int>(response.GetType().GetProperty("page")?.GetValue(response));
        var pageSize = Assert.IsType<int>(response.GetType().GetProperty("pageSize")?.GetValue(response));

        var firstItem = Assert.Single(items);
        Assert.Equal(2, total);
        Assert.Equal(1, page);
        Assert.Equal(1, pageSize);
        Assert.Equal("ACT-302", firstItem.Number);
        Assert.Equal(secondClient.Id, firstItem.ClientId);
    }

    [Fact]
    public async Task Get_UsesActIdAsStableTieBreakerBetweenPages()
    {
        await using var db = await CreateContextAsync();
        var sharedDate = new DateTime(2026, 7, 17);
        var acts = Enumerable.Range(1, 5)
            .Select(number => new Act
            {
                Number = $"ACT-STABLE-{number}",
                Date = sharedDate,
                Amount = number * 1_000m,
                Status = ActStatus.Created,
            })
            .ToList();
        db.Acts.AddRange(acts);
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var firstPage = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: null,
            sortDir: "asc",
            page: 1,
            pageSize: 2,
            ct: CancellationToken.None);
        var secondPage = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: null,
            sortDir: "asc",
            page: 2,
            pageSize: 2,
            ct: CancellationToken.None);
        var descendingPage = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: null,
            sortDir: "desc",
            page: 1,
            pageSize: 2,
            ct: CancellationToken.None);

        Assert.Equal(
            acts.Take(2).Select(act => act.Id),
            ExtractActItems(firstPage).Select(act => act.Id));
        Assert.Equal(
            acts.Skip(2).Take(2).Select(act => act.Id),
            ExtractActItems(secondPage).Select(act => act.Id));
        Assert.Equal(
            acts.AsEnumerable().Reverse().Take(2).Select(act => act.Id),
            ExtractActItems(descendingPage).Select(act => act.Id));
    }

    private static List<ActDto> ExtractActItems(IActionResult action)
    {
        var ok = Assert.IsType<OkObjectResult>(action);
        Assert.NotNull(ok.Value);
        var response = ok.Value;
        var items = response.GetType().GetProperty("items")?.GetValue(response);
        return Assert.IsAssignableFrom<IEnumerable<ActDto>>(items).ToList();
    }

    [Fact]
    public async Task Get_FiltersByContractId_UsingManualAndInvoiceLinks()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var contract = await CreateContractAsync(db, "ACT-CTR-1");

        var canonicalInvoice = await CreateInvoiceAsync(
            db,
            "INV-ACT-CAN",
            new DateTime(2026, 4, 25),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 5_000m, SortOrder = 0 },
            ]);
        canonicalInvoice.ContractId = contract.Id;

        var legacyInvoice = await CreateInvoiceAsync(
            db,
            "INV-ACT-LEG",
            new DateTime(2026, 4, 26),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 6_000m, SortOrder = 0 },
            ]);

        var manualAct = await CreateManualActAsync(db, client.Id, "ACT-CMAN", 2_000m, ActStatus.Created);
        await CreateManualActAsync(db, client.Id, "ACT-CAN", 5_000m, ActStatus.Created, canonicalInvoice.Id);
        await CreateManualActAsync(db, client.Id, "ACT-LEG", 6_000m, ActStatus.Created, legacyInvoice.Id);
        await CreateManualActAsync(db, client.Id, "ACT-OUT", 7_000m, ActStatus.Created);

        db.ContractActs.Add(new ContractAct
        {
            ContractId = contract.Id,
            ActId = manualAct.Id,
        });
        db.ContractInvoices.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = legacyInvoice.Id,
        });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Get(
            null,
            null,
            null,
            null,
            null,
            contract.Id,
            null,
            null,
            null,
            "number",
            "asc",
            1,
            20,
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var response = ok.Value;
        Assert.NotNull(response);
        var items = Assert.IsAssignableFrom<IEnumerable<ActDto>>(response.GetType().GetProperty("items")?.GetValue(response)).ToList();

        Assert.Equal(new[] { "ACT-CAN", "ACT-CMAN", "ACT-LEG" }, items.Select(item => item.Number).ToArray());
        Assert.DoesNotContain(items, item => item.Number == "ACT-OUT");
    }

    [Fact]
    public async Task Get_FiltersByInvoiceIdAndPaymentId()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var invoice = await CreateInvoiceAsync(
            db,
            "INV-ACT-REL",
            new DateTime(2026, 4, 27),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 8_000m, SortOrder = 0 },
            ]);

        var linkedPayment = new Payment
        {
            Amount = 4_000m,
            CounterpartyName = "Тестовый клиент",
            Date = invoice.Date.AddDays(1),
            PlannedDate = invoice.Date.AddDays(1),
            Description = "Платеж по счету INV-ACT-REL",
            DocumentKind = DocumentKind.Payment,
            InvoiceId = invoice.InvoiceId,
            ClientId = client.Id,
            Account = invoice.Account,
            AccountDate = invoice.AccountDate,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = PaymentType.Income,
        };
        db.Payments.Add(linkedPayment);
        await db.SaveChangesAsync();

        var linkedAct = await CreateManualActAsync(db, client.Id, "ACT-INV-FILTER", 8_000m, ActStatus.Created, invoice.Id);
        var outsideAct = await CreateManualActAsync(db, client.Id, "ACT-OUT-FILTER", 9_000m, ActStatus.Created);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var invoiceAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            invoiceId: invoice.Id);

        var invoiceOk = Assert.IsType<OkObjectResult>(invoiceAction);
        var invoiceItems = Assert.IsAssignableFrom<IEnumerable<ActDto>>(invoiceOk.Value?.GetType().GetProperty("items")?.GetValue(invoiceOk.Value)).ToList();
        Assert.Collection(invoiceItems, item => Assert.Equal(linkedAct.Id, item.Id));

        var paymentAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            paymentId: linkedPayment.Id);

        var paymentOk = Assert.IsType<OkObjectResult>(paymentAction);
        var paymentItems = Assert.IsAssignableFrom<IEnumerable<ActDto>>(paymentOk.Value?.GetType().GetProperty("items")?.GetValue(paymentOk.Value)).ToList();
        Assert.Collection(paymentItems, item => Assert.Equal(linkedAct.Id, item.Id));
        Assert.DoesNotContain(paymentItems, item => item.Id == outsideAct.Id);
    }

    [Fact]
    public async Task Get_OmitsLineItemsByDefault_AndCanIncludeThem()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-LIST-LINES", 7_500m, ActStatus.Created);
        db.Set<ActLineItem>().Add(new ActLineItem
        {
            ActId = act.Id,
            Name = "Service",
            Quantity = 1m,
            Unit = "pcs",
            Price = 7_500m,
            SortOrder = 0,
        });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var listAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var listOk = Assert.IsType<OkObjectResult>(listAction);
        var listItems = Assert.IsAssignableFrom<IEnumerable<ActDto>>(listOk.Value?.GetType().GetProperty("items")?.GetValue(listOk.Value)).ToList();
        var listItem = Assert.Single(listItems);
        Assert.Empty(listItem.LineItems);

        var fullAction = await controller.Get(
            from: null,
            to: null,
            status: null,
            type: null,
            clientId: null,
            contractId: null,
            clientIds: null,
            responsibleId: null,
            search: null,
            sortBy: "number",
            sortDir: "asc",
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None,
            includeLineItems: true);

        var fullOk = Assert.IsType<OkObjectResult>(fullAction);
        var fullItems = Assert.IsAssignableFrom<IEnumerable<ActDto>>(fullOk.Value?.GetType().GetProperty("items")?.GetValue(fullOk.Value)).ToList();
        Assert.Single(Assert.Single(fullItems).LineItems);
    }

    [Fact]
    public async Task GetById_ReturnsActDto_WhenActExists()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-304", 7_500m, ActStatus.Transferred);
        act.Date = new DateTime(2026, 4, 21, 23, 30, 0, DateTimeKind.Utc);
        act.SentForSigningAt = new DateTime(2026, 4, 22, 7, 30, 0, DateTimeKind.Utc);
        act.SignedAt = new DateTime(2026, 4, 23, 8, 45, 0, DateTimeKind.Utc);
        act.UpdatedAt = new DateTime(2026, 4, 23, 9, 15, 0, DateTimeKind.Utc);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetById(act.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var dto = Assert.IsType<ActDto>(ok.Value);
        Assert.Equal(act.Id, dto.Id);
        Assert.Equal("ACT-304", dto.Number);
        Assert.Equal(client.Id, dto.ClientId);
        Assert.Equal(7_500m, dto.Amount);
        Assert.Equal(ActStatus.Transferred, dto.Status);
        AssertLocalDate(dto.Date, 2026, 4, 21);
        AssertUtcInstantKind(dto.SentForSigningAt);
        AssertUtcInstantKind(dto.SignedAt);
        AssertUtcInstantKind(dto.CreatedAt);
        AssertUtcInstantKind(dto.UpdatedAt);
        AssertUtcInstantKind(dto.AuditUpdatedAt);
    }

    [Fact]
    public async Task GetById_ReturnsNotFound_WhenActMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetById(42_424, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action.Result);
    }

    [Fact]
    public async Task GetSummary_ReturnsTotalsForEveryStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        db.Acts.AddRange(
            new Act
            {
                Number = "ACT-305-1",
                Date = new DateTime(2026, 4, 21),
                Amount = 10_000m,
                ClientId = client.Id,
                Status = ActStatus.Created,
            },
            new Act
            {
                Number = "ACT-305-2",
                Date = new DateTime(2026, 4, 21),
                Amount = 11_000m,
                ClientId = client.Id,
                Status = ActStatus.Transferred,
            },
            new Act
            {
                Number = "ACT-305-3",
                Date = new DateTime(2026, 4, 21),
                Amount = 12_000m,
                ClientId = client.Id,
                Status = ActStatus.Signed,
            },
            new Act
            {
                Number = "ACT-305-4",
                Date = new DateTime(2026, 4, 21),
                Amount = 13_000m,
                ClientId = client.Id,
                Status = ActStatus.Terminated,
            });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetSummary(null, null, null, null, null, null, null, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var response = ok.Value;
        Assert.NotNull(response);

        var created = response.GetType().GetProperty("created")?.GetValue(response);
        var transferred = response.GetType().GetProperty("transferred")?.GetValue(response);
        var signed = response.GetType().GetProperty("signed")?.GetValue(response);
        var terminated = response.GetType().GetProperty("terminated")?.GetValue(response);
        Assert.NotNull(created);
        Assert.NotNull(transferred);
        Assert.NotNull(signed);
        Assert.NotNull(terminated);

        Assert.Equal(10_000m, Assert.IsType<decimal>(created.GetType().GetProperty("amount")?.GetValue(created)));
        Assert.Equal(1, Assert.IsType<int>(created.GetType().GetProperty("count")?.GetValue(created)));
        Assert.Equal(11_000m, Assert.IsType<decimal>(transferred.GetType().GetProperty("amount")?.GetValue(transferred)));
        Assert.Equal(1, Assert.IsType<int>(transferred.GetType().GetProperty("count")?.GetValue(transferred)));
        Assert.Equal(12_000m, Assert.IsType<decimal>(signed.GetType().GetProperty("amount")?.GetValue(signed)));
        Assert.Equal(1, Assert.IsType<int>(signed.GetType().GetProperty("count")?.GetValue(signed)));
        Assert.Equal(13_000m, Assert.IsType<decimal>(terminated.GetType().GetProperty("amount")?.GetValue(terminated)));
        Assert.Equal(1, Assert.IsType<int>(terminated.GetType().GetProperty("count")?.GetValue(terminated)));
        Assert.Equal(46_000m, Assert.IsType<decimal>(response.GetType().GetProperty("totalAmount")?.GetValue(response)));
        Assert.Equal(4, Assert.IsType<int>(response.GetType().GetProperty("totalCount")?.GetValue(response)));
    }

    [Fact]
    public async Task GetResponsibles_ReturnsOnlyApprovedActiveUsers_AndUsesEmailFallback()
    {
        await using var db = await CreateContextAsync();
        var namedUser = await CreateUserAsync(db, "Анна Иванова", "anna@example.com", isActive: true, isApproved: true);
        var fallbackUser = await CreateUserAsync(db, string.Empty, "fallback@example.com", isActive: true, isApproved: true);
        await CreateUserAsync(db, "Неактивный", "inactive@example.com", isActive: false, isApproved: true);
        await CreateUserAsync(db, "Не подтвержден", "pending@example.com", isActive: true, isApproved: false);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetResponsibles(CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var items = Assert.IsAssignableFrom<IEnumerable<ActResponsibleDto>>(ok.Value).ToList();

        Assert.Equal(2, items.Count);
        Assert.Contains(items, item => item.Id == namedUser.Id && item.FullName == "Анна Иванова");
        Assert.Contains(items, item => item.Id == fallbackUser.Id && item.FullName == "fallback@example.com");
    }

    [Fact]
    public async Task Create_ReturnsValidationProblem_WhenModelStateIsInvalid()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());
        controller.ModelState.AddModelError("Number", "Required");

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-306",
                Date = new DateTime(2026, 4, 21),
                Amount = 1_000m,
                CreationMode = ActCreationMode.Manual,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action.Result);
        var problem = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains("Number", problem.Errors.Keys);
    }

    [Fact]
    public async Task Create_ReturnsValidationProblem_WhenCreationModeIsInvalid()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-307",
                Date = new DateTime(2026, 4, 21),
                Amount = 1_000m,
                CreationMode = "broken-mode",
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action.Result);
        var problem = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains(nameof(UpsertActRequest.CreationMode), problem.Errors.Keys);
    }

    [Fact]
    public async Task Update_ReturnsValidationProblem_WhenModelStateIsInvalid()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-308", 2_500m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService());
        controller.ModelState.AddModelError("Number", "Required");

        var action = await controller.Update(
            act.Id,
            new UpsertActRequest
            {
                Number = "ACT-308-UPD",
                Date = new DateTime(2026, 4, 22),
                Amount = 2_700m,
                CreationMode = ActCreationMode.Manual,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action.Result);
        var problem = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains("Number", problem.Errors.Keys);
    }

    [Fact]
    public async Task Update_ReturnsNotFound_WhenActMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Update(
            78_901,
            new UpsertActRequest
            {
                Number = "ACT-309",
                Date = new DateTime(2026, 4, 22),
                Amount = 1_500m,
                CreationMode = ActCreationMode.Manual,
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(action.Result);
    }

    [Fact]
    public async Task Update_ReturnsValidationProblem_WhenCreationModeIsInvalid()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-310", 2_500m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Update(
            act.Id,
            new UpsertActRequest
            {
                Number = "ACT-310-UPD",
                Date = new DateTime(2026, 4, 22),
                Amount = 2_800m,
                CreationMode = "invalid-mode",
                Status = ActStatus.Created,
            },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action.Result);
        var problem = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains(nameof(UpsertActRequest.CreationMode), problem.Errors.Keys);
    }

    [Fact]
    public async Task Delete_ReturnsNotFound_WhenActMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Delete(90_001, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
    }

    [Fact]
    public async Task GetDocument_ReturnsNotFound_WhenActMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetDocument(70_001, "html", true, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
    }

    [Fact]
    public async Task GetDocument_RequiresActsExportPermission()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-DOC-NO-EXPORT", 10_000m, ActStatus.Created);
        var user = await CreateActsUserAsync(db, "acts-doc-no-export", canExport: false);
        var controller = CreateControllerForUser(db, user.Id);

        var action = await controller.GetDocument(act.Id, "html", false, CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
    }

    [Fact]
    public async Task GetDocument_ReturnsNotFoundForHiddenAct()
    {
        await using var db = await CreateContextAsync();
        var current = await CreateActsUserAsync(db, "acts-doc-own", canExport: true, viewScope: DataVisibilityScope.Own);
        var owner = await CreateAdminUserAsync(db, "acts-doc-owner", "acts-doc-owner@example.com");
        var client = await CreateClientAsync(db);
        client.ResponsibleUserId = owner.Id;
        var act = await CreateManualActAsync(db, client.Id, "ACT-DOC-HIDDEN", 10_000m, ActStatus.Created);
        act.ResponsibleId = owner.Id;
        await db.SaveChangesAsync();
        var controller = CreateControllerForUser(db, current.Id);

        var action = await controller.GetDocument(act.Id, "html", false, CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
    }

    [Fact]
    public async Task GetDocument_ReturnsWordFile_ForUnknownFormat_AndSanitizesFileName()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT:311/TEST?", 9_000m, ActStatus.Created);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = "not-json",
        });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetDocument(act.Id, "xlsx", false, CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("application/msword", file.ContentType);
        Assert.EndsWith(".doc", file.FileDownloadName, StringComparison.Ordinal);
        Assert.DoesNotContain(":", file.FileDownloadName, StringComparison.Ordinal);
        Assert.DoesNotContain("/", file.FileDownloadName, StringComparison.Ordinal);
        Assert.DoesNotContain("?", file.FileDownloadName, StringComparison.Ordinal);
        Assert.Contains("<!DOCTYPE html>", Encoding.UTF8.GetString(file.FileContents), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task GetDocument_ReturnsPdfFile_WhenPdfServiceConfigured()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-312", 9_500m, ActStatus.Created);

        var company = new LegalEntity
        {
            ShortName = "ООО Тест",
            FullName = "Общество с ограниченной ответственностью Тест",
            Inn = "1234567890",
            TreasuryBankBik = "044525104",
            TreasuryAccountNumber = "40802810414500006073",
            TreasuryCorrAccountNumber = "30101810745374525104",
        };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();

        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = $"[{company.Id}]",
        });
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.defaultMainCompanyId",
            Value = company.Id.ToString(),
        });
        await db.SaveChangesAsync();

        var pdfBytes = new byte[] { 1, 2, 3, 4 };
        var controller = new ActsController(db, new NoopFormRequirementsService(), new FakeInvoiceDocumentPdfService(pdfBytes));

        var action = await controller.GetDocument(act.Id, "pdf", false, CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("application/pdf", file.ContentType);
        Assert.Equal("act-ACT-312.pdf", file.FileDownloadName);
        Assert.Equal(pdfBytes, file.FileContents);
    }

    [Fact]
    public async Task GetDocument_ReturnsProblem_WhenPdfServiceMissing()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-313", 10_000m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetDocument(act.Id, "pdf", true, CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action);
        Assert.Equal(503, result.StatusCode);
    }

    [Fact]
    public async Task SendActEmail_ReturnsValidationProblem_WhenModelStateIsInvalid()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-MAIL-VAL", 10_000m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService(), emailService: new RecordingEmailService());
        controller.ModelState.AddModelError("Email", "Invalid");

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest { Email = "broken" },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action);
        var details = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains("Email", details.Errors.Keys);
    }

    [Fact]
    public async Task SendActEmail_ReturnsNotFound_WhenActDoesNotExist()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService(), emailService: new RecordingEmailService());

        var action = await controller.SendActEmail(
            999,
            new SendInvoiceEmailRequest { Email = "mail@example.com" },
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
    }

    [Fact]
    public async Task SendActEmail_RequiresRecipient_WhenRequestAndClientEmailAreEmpty()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        client.Email = "   ";
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-MAIL-EMPTY", 10_000m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService(), emailService: new RecordingEmailService());

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest(),
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Equal("Recipient email is required.", badRequest.Value);
    }

    [Fact]
    public async Task SendActEmail_NormalizesHtmlFormatToWord_AndUsesCustomContent()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        client.Email = "client@example.com";
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-MAIL", 10_000m, ActStatus.Created);
        var emailService = new RecordingEmailService();
        var controller = new ActsController(db, new NoopFormRequirementsService(), emailService: emailService);

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest
            {
                Email = "custom@example.com",
                Subject = "Custom subject",
                Message = "Custom body",
                Format = "html",
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        Assert.NotNull(ok.Value);
        Assert.Equal("word", ok.Value!.GetType().GetProperty("format")!.GetValue(ok.Value));
        Assert.Equal("custom@example.com", emailService.ToEmail);
        Assert.Equal("Custom subject", emailService.Subject);
        Assert.Equal("Custom body", emailService.Body);
        Assert.Equal("act-ACT-313-MAIL.doc", emailService.AttachmentFileName);
        Assert.Equal("application/msword", emailService.AttachmentContentType);
    }

    [Fact]
    public async Task SendActEmail_RequiresActsExportPermission()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        client.Email = "client@example.com";
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-MAIL-FORBID", 10_000m, ActStatus.Created);
        var user = await CreateActsUserAsync(db, "acts-no-export", canExport: false);
        var emailService = new RecordingEmailService();
        var controller = CreateControllerForUser(db, user.Id, emailService);

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task SendActEmail_ForbidsAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        client.Email = "client@example.com";
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-STALE-ADMIN", 10_000m, ActStatus.Created);
        var user = await CreateActsUserAsync(db, "acts-stale-admin-no-export", canExport: false);
        var emailService = new RecordingEmailService();
        var controller = CreateControllerForUser(db, user.Id, emailService, includeAdminRoleClaim: true);

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest { Format = "word" },
            CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task SendActEmail_ReturnsNotFoundForHiddenAct()
    {
        await using var db = await CreateContextAsync();
        var (actId, current) = await CreateHiddenActDocumentFixtureAsync(db, "mail");
        var emailService = new RecordingEmailService();
        var controller = CreateControllerForUser(db, current.Id, emailService);

        var action = await controller.SendActEmail(
            actId,
            new SendInvoiceEmailRequest { Email = "hidden@example.test", Format = "word" },
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(action);
        Assert.Null(emailService.ToEmail);
    }

    [Fact]
    public async Task SendActEmail_ReturnsProblem_WhenPdfServiceIsMissing()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        client.Email = "client@example.com";
        await db.SaveChangesAsync();
        var act = await CreateManualActAsync(db, client.Id, "ACT-313-MAIL-PDF", 10_000m, ActStatus.Created);
        var controller = new ActsController(db, new NoopFormRequirementsService(), emailService: new RecordingEmailService());

        var action = await controller.SendActEmail(
            act.Id,
            new SendInvoiceEmailRequest
            {
                Email = "pdf@example.com",
                Format = "pdf",
            },
            CancellationToken.None);

        var problem = Assert.IsType<ObjectResult>(action);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, problem.StatusCode);
    }

    [Fact]
    public async Task UploadDocumentToYandexDisk_UploadsActDocumentAndWritesAudit()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-YD-1", 15_000m, ActStatus.Created);
        act.Title = "Акт по юридическим услугам";
        await db.SaveChangesAsync();
        var yandexDiskService = new RecordingYandexDiskService();
        var controller = CreateAdminController(db, yandexDiskService);

        var action = await controller.UploadDocumentToYandexDisk(
            act.Id,
            "word",
            includeSignatureAndSeal: false,
            overwrite: true,
            CancellationToken.None);

        var result = Assert.IsType<YandexDiskOperationResultDto>(action.Value);
        Assert.True(result.Success);
        Assert.Equal("/CRM/act-ACT-YD-1.doc", result.Path);
        Assert.NotNull(yandexDiskService.Upload);
        Assert.Equal("act", yandexDiskService.Upload.DocumentKind);
        Assert.Equal("Акт", yandexDiskService.Upload.DocumentType);
        Assert.Equal("ACT-YD-1", yandexDiskService.Upload.DocumentNumber);
        Assert.Equal("Акт по юридическим услугам", yandexDiskService.Upload.DocumentTitle);
        Assert.Equal("Тестовый клиент", yandexDiskService.Upload.ClientName);
        Assert.Equal("act-ACT-YD-1.doc", yandexDiskService.Upload.OriginalFileName);
        Assert.Equal("application/msword", yandexDiskService.Upload.ContentType);
        Assert.True(yandexDiskService.Upload.OverwriteExisting);
        Assert.NotEmpty(yandexDiskService.UploadBytes!);

        var audit = await db.ObjectAuditEvents.AsNoTracking().SingleAsync(item =>
            item.ObjectType == "act"
            && item.ObjectId == act.Id
            && item.Action == "YandexDiskUploaded");
        Assert.Contains("отправлен на Яндекс.Диск", audit.Description);

        var syncState = await db.YandexDiskCrmSyncStates.AsNoTracking().SingleAsync(item =>
            item.DocumentKind == "act"
            && item.ObjectType == "act"
            && item.ObjectId == act.Id);
        Assert.Equal(YandexDiskCrmSyncStatus.Success, syncState.Status);
        Assert.Equal("/CRM/act-ACT-YD-1.doc", syncState.YandexDiskPath);
        Assert.Equal("act-ACT-YD-1.doc", syncState.FileName);
        Assert.Equal(1, syncState.AttemptCount);
    }

    [Fact]
    public async Task UploadDocumentToYandexDisk_ReturnsNotFoundForHiddenAct()
    {
        await using var db = await CreateContextAsync();
        var (actId, current) = await CreateHiddenActDocumentFixtureAsync(db, "yandex", canCreateYandexDisk: true);
        var yandexDiskService = new RecordingYandexDiskService();
        var controller = CreateControllerForUser(db, current.Id, yandexDiskService: yandexDiskService);

        var action = await controller.UploadDocumentToYandexDisk(
            actId,
            "word",
            includeSignatureAndSeal: false,
            overwrite: true,
            CancellationToken.None);

        Assert.IsType<NotFoundResult>(action.Result);
        Assert.Null(yandexDiskService.Upload);
    }

    [Fact]
    public async Task GetDocument_LoadsMainCompany_FromDefaultLegacyAndJsonSettings()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-314", 11_000m, ActStatus.Created);

        var company = new LegalEntity
        {
            ShortName = "ИП Тестов",
            FullName = "Индивидуальный предприниматель Тестов Тест",
            Inn = "123456789012",
        };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.defaultMainCompanyId",
            Value = company.Id.ToString(),
        });
        await db.SaveChangesAsync();
        var defaultContent = Assert.IsType<ContentResult>(await controller.GetDocument(act.Id, "html", false, CancellationToken.None));
        Assert.Contains(company.FullName, defaultContent.Content);

        db.SystemSettings.RemoveRange(db.SystemSettings);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyId",
            Value = company.Id.ToString(),
        });
        await db.SaveChangesAsync();
        var legacyContent = Assert.IsType<ContentResult>(await controller.GetDocument(act.Id, "html", false, CancellationToken.None));
        Assert.Contains(company.FullName, legacyContent.Content);

        db.SystemSettings.RemoveRange(db.SystemSettings);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = $"[{company.Id}]",
        });
        await db.SaveChangesAsync();
        var idsContent = Assert.IsType<ContentResult>(await controller.GetDocument(act.Id, "html", false, CancellationToken.None));
        Assert.Contains(company.FullName, idsContent.Content);

        db.SystemSettings.RemoveRange(db.SystemSettings);
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.mainCompanyIds",
            Value = "not-json",
        });
        await db.SaveChangesAsync();
        var invalidJsonContent = Assert.IsType<ContentResult>(await controller.GetDocument(act.Id, "html", false, CancellationToken.None));
        Assert.DoesNotContain(company.FullName, invalidJsonContent.Content);
    }

    [Fact]
    public async Task GetDocument_PrefersPrimaryMainCompanyAddressRecord_OverLegacyAddress()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var act = await CreateManualActAsync(db, client.Id, "ACT-314-ADDR", 11_000m, ActStatus.Created);

        var company = new LegalEntity
        {
            ShortName = "ИП Тестов",
            FullName = "Индивидуальный предприниматель Тестов Тест",
            Inn = "123456789012",
            Address = "Старый адрес компании",
        };
        db.LegalEntities.Add(company);
        await db.SaveChangesAsync();

        db.AddressRecords.Add(new AddressRecord
        {
            LegalEntityId = company.Id,
            Type = AddressType.Legal,
            Value = "г. Москва, ул. Ильинка, д. 9",
            UnrestrictedValue = "109012, Россия, г. Москва, ул. Ильинка, д. 9",
            IsPrimary = true,
        });
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.defaultMainCompanyId",
            Value = company.Id.ToString(),
        });
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());
        var content = Assert.IsType<ContentResult>(await controller.GetDocument(act.Id, "html", false, CancellationToken.None));

        Assert.Contains("109012, Россия, г. Москва, ул. Ильинка, д. 9", content.Content);
        Assert.DoesNotContain("Старый адрес компании", content.Content);
    }

    [Fact]
    public async Task Create_RejectsSelectingLineItemsWithoutInvoice()
    {
        await using var db = await CreateContextAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-315",
                Date = new DateTime(2026, 4, 22),
                Amount = 1_000m,
                CreationMode = ActCreationMode.Manual,
                Status = ActStatus.Created,
                LineItems =
                [
                    new ActLineItemRequest
                    {
                        SourceKey = "db:1",
                        Quantity = 1m,
                    },
                ],
            },
            CancellationToken.None);

        var result = Assert.IsType<ObjectResult>(action.Result);
        var problem = Assert.IsType<ValidationProblemDetails>(result.Value);
        Assert.Contains("LineItems[0].Name", problem.Errors.Keys);
    }

    [Fact]
    public async Task Create_ManualAct_WithManualLineItems_CalculatesAmountAndPersistsRows()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-315-MANUAL",
                Date = new DateTime(2026, 4, 22),
                Amount = 1m,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Manual,
                LineItems =
                [
                    new ActLineItemRequest
                    {
                        SourceKey = "manual:1",
                        Name = "Подготовка документов",
                        Quantity = 2m,
                        Unit = "усл.",
                        Price = 3_500m,
                    },
                    new ActLineItemRequest
                    {
                        SourceKey = "manual:2",
                        Name = "Выезд в суд",
                        Quantity = 1m,
                        Unit = "усл.",
                        Price = 8_000m,
                    },
                ],
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(15_000m, dto.Amount);
        Assert.Equal(ActCreationMode.Manual, dto.CreationMode);
        Assert.Equal(2, dto.LineItems.Count);
        Assert.Collection(
            dto.LineItems.OrderBy(item => item.SourceSortOrder),
            first =>
            {
                Assert.Equal("manual:1", first.SourceKey);
                Assert.Equal("Подготовка документов", first.Name);
                Assert.Equal(2m, first.Quantity);
                Assert.Equal("усл.", first.Unit);
                Assert.Equal(3_500m, first.Price);
            },
            second =>
            {
                Assert.Equal("manual:2", second.SourceKey);
                Assert.Equal("Выезд в суд", second.Name);
                Assert.Equal(1m, second.Quantity);
                Assert.Equal("усл.", second.Unit);
                Assert.Equal(8_000m, second.Price);
            });

        var stored = await db.Set<ActLineItem>()
            .AsNoTracking()
            .Where(item => item.ActId == dto.Id)
            .OrderBy(item => item.SortOrder)
            .ToListAsync();

        Assert.Equal(2, stored.Count);
        Assert.Equal("manual:1", stored[0].SourceKey);
        Assert.Equal("Подготовка документов", stored[0].Name);
        Assert.Equal("manual:2", stored[1].SourceKey);
        Assert.Equal("Выезд в суд", stored[1].Name);
    }

    [Fact]
    public async Task Create_InvoiceWithoutStoredLineItems_FallsBackToManualAmount()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var invoice = new Invoice
        {
            Number = "INV-316",
            Date = new DateTime(2026, 4, 22),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var invoicePayment = new Payment
        {
            Amount = 0m,
            CounterpartyName = "Client",
            Date = invoice.Date,
            PlannedDate = invoice.Date,
            Description = "Счет без строк",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            ClientId = client.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = PaymentType.Income,
        };
        db.Payments.Add(invoicePayment);
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-316",
                Date = new DateTime(2026, 4, 23),
                Amount = 4_321m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(4_321m, dto.Amount);
        Assert.Equal(ActCreationMode.Manual, dto.CreationMode);
        Assert.Empty(dto.LineItems);
    }

    [Fact]
    public async Task Create_InvoiceWithoutStoredLineItems_AllowsManualLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);

        var invoice = new Invoice
        {
            Number = "INV-316-MANUAL",
            Date = new DateTime(2026, 4, 22),
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var invoicePayment = new Payment
        {
            Amount = 0m,
            CounterpartyName = "Client",
            Date = invoice.Date,
            PlannedDate = invoice.Date,
            Description = "Счет без строк",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            ClientId = client.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = PaymentType.Income,
        };
        db.Payments.Add(invoicePayment);
        await db.SaveChangesAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-316-MANUAL",
                Date = new DateTime(2026, 4, 23),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Manual,
                LineItems =
                [
                    new ActLineItemRequest
                    {
                        SourceKey = "manual:invoice-1",
                        Name = "Дополнительная консультация",
                        Quantity = 3m,
                        Unit = "час",
                        Price = 2_000m,
                    },
                ],
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(ActCreationMode.Manual, dto.CreationMode);
        Assert.Equal(invoicePayment.Id, dto.InvoiceId);
        Assert.Equal(6_000m, dto.Amount);
        var lineItem = Assert.Single(dto.LineItems);
        Assert.Equal("manual:invoice-1", lineItem.SourceKey);
        Assert.Equal("Дополнительная консультация", lineItem.Name);
        Assert.Equal(3m, lineItem.Quantity);
        Assert.Equal("час", lineItem.Unit);
        Assert.Equal(2_000m, lineItem.Price);
    }

    [Fact]
    public async Task Create_PartialModeWithInvoiceSelection_UsesSelectedLineItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-317",
            new DateTime(2026, 4, 22),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга по акту", Quantity = 2m, Unit = "усл.", Price = 1_500m, SortOrder = 0 },
            ]);

        var sourceKey = await db.InvoiceLineItems
            .AsNoTracking()
            .Where(item => item.PaymentId == invoicePayment.Id)
            .Select(item => $"db:{item.Id}")
            .SingleAsync();

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-317",
                Date = new DateTime(2026, 4, 23),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Partial,
                LineItems =
                [
                    new ActLineItemRequest
                    {
                        SourceKey = sourceKey,
                        Quantity = 1m,
                    },
                ],
            },
            CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var dto = Assert.IsType<ActDto>(created.Value);
        Assert.Equal(ActCreationMode.Partial, dto.CreationMode);
        Assert.Equal(1_500m, dto.Amount);
        Assert.Single(dto.LineItems);
    }

    [Fact]
    public async Task Create_PartialAct_RequiresAtLeastOneValidLineItem()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-318",
            new DateTime(2026, 4, 22),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 2_000m, SortOrder = 0 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-318",
                Date = new DateTime(2026, 4, 23),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Partial,
            },
            CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(action.Result);
    }

    [Fact]
    public async Task Create_PartialAct_RejectsUnknownInvoiceSourceKey()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-319",
            new DateTime(2026, 4, 22),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 2_000m, SortOrder = 0 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-319",
                Date = new DateTime(2026, 4, 23),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Partial,
                LineItems =
                [
                    new ActLineItemRequest
                    {
                        SourceKey = "db:999999",
                        Quantity = 1m,
                    },
                ],
            },
            CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(action.Result);
    }

    [Fact]
    public async Task Create_FullAct_ReturnsError_WhenInvoiceHasNoRemainingItems()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoiceAsync(
            db,
            "INV-320",
            new DateTime(2026, 4, 22),
            client.Id,
            [
                new InvoiceLineItem { Name = "Услуга", Quantity = 1m, Unit = "усл.", Price = 3_000m, SortOrder = 0 },
            ]);

        var controller = new ActsController(db, new NoopFormRequirementsService());

        var firstAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-320-1",
                Date = new DateTime(2026, 4, 23),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);
        Assert.IsType<CreatedResult>(firstAction.Result);

        var secondAction = await controller.Create(
            new UpsertActRequest
            {
                Number = "ACT-320-2",
                Date = new DateTime(2026, 4, 24),
                Amount = 0m,
                InvoiceId = invoicePayment.Id,
                ClientId = client.Id,
                Status = ActStatus.Created,
                CreationMode = ActCreationMode.Full,
            },
            CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(secondAction.Result);
    }

    [Fact]
    public async Task GetDocument_UsesExportFallback_WhenNumberIsBlank()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        db.Acts.Add(new Act
        {
            Number = "   ",
            Date = new DateTime(2026, 4, 23),
            Amount = 5_000m,
            CreationMode = ActCreationMode.Manual,
            Status = ActStatus.Created,
            ClientId = client.Id,
        });
        await db.SaveChangesAsync();

        var actId = await db.Acts.AsNoTracking().Select(item => item.Id).SingleAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());

        var action = await controller.GetDocument(actId, "word", false, CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("act-export.doc", file.FileDownloadName);
    }

    [Fact]
    public async Task ActNotifications_LoadEligibleRecipientOnceAndDelegateVisibilityCheck()
    {
        var interceptor = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(interceptor);
        var actor = await CreateAdminUserAsync(db, "Автор акта", "act-notification-actor@example.com");
        var responsible = await CreateAdminUserAsync(db, "Ответственный по акту", "act-notification-recipient@example.com");
        var act = new Act
        {
            Number = "ACT-NOTIFICATION-QUERY",
            Date = new DateTime(2026, 7, 20),
            Amount = 15_000m,
            Status = ActStatus.Created,
            WorkflowStatus = ActWorkflowStatus.Draft,
            ResponsibleId = responsible.Id,
        };
        db.Acts.Add(act);
        await db.SaveChangesAsync();

        var notificationService = DispatchProxy.Create<INotificationService, RecordingNotificationServiceProxy>();
        var recorder = (RecordingNotificationServiceProxy)(object)notificationService;
        var controller = new ActsController(
            db,
            new NoopFormRequirementsService(),
            notificationService: notificationService)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(BuildUserClaims(actor.Id, includeAdminRoleClaim: true), "Test")),
                },
            },
        };
        interceptor.ReaderCommands.Clear();

        await InvokeNotificationMethodAsync(controller, "NotifyActCreatedAsync", act, CancellationToken.None);
        await InvokeNotificationMethodAsync(controller, "NotifyActChangedAsync", act, new[] { "Статус" }, CancellationToken.None);

        Assert.Equal(2, interceptor.ReaderCommands.Count(command =>
            command.Contains("FROM \"Users\"", StringComparison.Ordinal)
            && command.Contains("RolePermissions", StringComparison.Ordinal)));
        Assert.DoesNotContain(interceptor.ReaderCommands, command =>
            command.Contains("FROM \"Acts\"", StringComparison.Ordinal));
        Assert.Equal(2, recorder.Calls.Count);
        Assert.All(recorder.Calls, call => Assert.Equal(new[] { responsible.Id }, call.RecipientUserIds));
        Assert.Equal(["NotifyActCreatedAsync", "NotifyActChangedAsync"], recorder.Calls.Select(call => call.MethodName));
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

    private static async Task InvokeNotificationMethodAsync(
        ActsController controller,
        string methodName,
        params object[] arguments)
    {
        var method = typeof(ActsController).GetMethod(methodName, BindingFlags.Instance | BindingFlags.NonPublic);
        Assert.NotNull(method);
        var task = Assert.IsAssignableFrom<Task>(method.Invoke(controller, arguments));
        await task;
    }

    private static async Task<PaymentContext> CreateFileContextAsync(string dbPath)
    {
        var options = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite($"Data Source={dbPath}")
            .Options;

        var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        return db;
    }

    private static async Task<Client> CreateClientAsync(PaymentContext db, string name = "Тестовый клиент")
    {
        var client = new Client
        {
            Name = "Тестовый клиент",
            Company = "ООО Тест",
            IsActive = true,
        };

        db.Clients.Add(client);
        await db.SaveChangesAsync();
        return client;
    }

    private static async Task<Payment> CreateInvoiceAsync(
        PaymentContext db,
        string invoiceNumber,
        DateTime date,
        int clientId,
        IEnumerable<InvoiceLineItem> lineItems,
        PaymentType type = PaymentType.Income)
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
            Amount = lineItems.Sum(item => item.Quantity * item.Price),
            CounterpartyName = "Тестовый клиент",
            Date = date,
            PlannedDate = date,
            Description = $"Счет {invoiceNumber}",
            DocumentKind = DocumentKind.Invoice,
            InvoiceId = invoice.Id,
            ClientId = clientId,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Notes = string.Empty,
            Status = PaymentStatus.Pending,
            SystemNotes = string.Empty,
            Type = type,
        };

        db.Payments.Add(payment);
        await db.SaveChangesAsync();

        var persistedLineItems = lineItems
            .Select(item => new InvoiceLineItem
            {
                PaymentId = payment.Id,
                Name = item.Name,
                Quantity = item.Quantity,
                Unit = item.Unit,
                Price = item.Price,
                SortOrder = item.SortOrder,
            })
            .ToList();

        db.InvoiceLineItems.AddRange(persistedLineItems);
        await db.SaveChangesAsync();
        return payment;
    }

    private static async Task<Contract> CreateContractAsync(PaymentContext db, string number)
    {
        var contract = new Contract
        {
            Number = number,
            Date = new DateTime(2026, 4, 1),
            BillingMode = ContractBillingMode.Actual,
            IsOpenEnded = true,
        };

        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        return contract;
    }

    private static async Task<Act> CreateManualActAsync(
        PaymentContext db,
        int? clientId,
        string number,
        decimal amount,
        ActStatus status,
        int? invoiceId = null)
    {
        var act = new Act
        {
            Number = number,
            Date = new DateTime(2026, 4, 21),
            Amount = amount,
            CreationMode = ActCreationMode.Manual,
            Status = status,
            ClientId = clientId,
            InvoiceId = invoiceId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Acts.Add(act);
        await db.SaveChangesAsync();
        return act;
    }

    private static async Task<User> CreateUserAsync(
        PaymentContext db,
        string fullName,
        string email,
        bool isActive,
        bool isApproved)
    {
        var role = await db.Roles.FirstOrDefaultAsync(item => item.Name == "manager");
        if (role is null)
        {
            role = new Role
            {
                Name = "manager",
                Description = "manager",
                CreatedAt = DateTime.UtcNow,
            };
            db.Roles.Add(role);
            await db.SaveChangesAsync();
        }

        var user = new User
        {
            Email = email,
            PasswordHash = "hash",
            FullName = fullName,
            RoleId = role.Id,
            IsActive = isActive,
            IsApproved = isApproved,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static async Task<User> CreateAdminUserAsync(PaymentContext db, string fullName, string email)
    {
        var role = await db.Roles.FirstOrDefaultAsync(item => item.Name == "admin");
        if (role is null)
        {
            role = new Role
            {
                Name = "admin",
                Description = "Администратор",
                CreatedAt = DateTime.UtcNow,
            };
            db.Roles.Add(role);
            await db.SaveChangesAsync();
        }

        var user = new User
        {
            Email = email,
            PasswordHash = "hash",
            FullName = fullName,
            RoleId = role.Id,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };

        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static async Task<User> CreateActsUserAsync(
        PaymentContext db,
        string name,
        bool canExport,
        string viewScope = DataVisibilityScope.All,
        bool canCreateYandexDisk = false,
        bool canView = true)
    {
        var role = new Role
        {
            Name = $"{name}-{Guid.NewGuid():N}",
            Description = name,
            Permissions =
            {
                new RolePermission
                {
                    Section = RolePermissionCatalog.Acts,
                    CanView = canView,
                    CanCreate = canView,
                    CanEdit = canView,
                    CanDelete = canView,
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

    private static async Task<(int ActId, User Current)> CreateHiddenActDocumentFixtureAsync(
        PaymentContext db,
        string name,
        bool canCreateYandexDisk = false)
    {
        var current = await CreateActsUserAsync(
            db,
            $"acts-{name}-own",
            canExport: true,
            viewScope: DataVisibilityScope.Own,
            canCreateYandexDisk: canCreateYandexDisk);
        var owner = await CreateAdminUserAsync(db, $"acts-{name}-owner", $"acts-{name}-owner@example.com");
        var client = await CreateClientAsync(db);
        client.Email = "client@example.com";
        client.ResponsibleUserId = owner.Id;
        var act = await CreateManualActAsync(db, client.Id, $"ACT-HIDDEN-{name.ToUpperInvariant()}", 10_000m, ActStatus.Created);
        act.ResponsibleId = owner.Id;
        await db.SaveChangesAsync();
        return (act.Id, current);
    }

    private static ActsController CreateControllerForUser(
        PaymentContext db,
        int userId,
        IEmailService? emailService = null,
        IYandexDiskService? yandexDiskService = null,
        bool includeAdminRoleClaim = false)
        => new(
            db,
            new NoopFormRequirementsService(),
            emailService: emailService,
            yandexDiskService: yandexDiskService)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        BuildUserClaims(userId, includeAdminRoleClaim),
                        "Test")),
                },
            },
        };

    private static Claim[] BuildUserClaims(int userId, bool includeAdminRoleClaim)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString()),
            new(ClaimTypes.Name, "Test user"),
        };
        if (includeAdminRoleClaim)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        return claims.ToArray();
    }

    private static ActsController CreateAdminController(PaymentContext db, IYandexDiskService? yandexDiskService = null)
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

        var admin = db.Users.SingleOrDefault(user => user.Id == 1);
        if (admin is null)
        {
            admin = new User
            {
                Id = 1,
                Email = "acts-admin@example.com",
                PasswordHash = "hash",
                FullName = "Администратор",
                RoleId = adminRole.Id,
                IsActive = true,
                IsApproved = true,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            };
            db.Users.Add(admin);
        }
        else
        {
            admin.RoleId = adminRole.Id;
            admin.IsActive = true;
            admin.IsApproved = true;
        }
        db.SaveChanges();

        var controller = new ActsController(
            db,
            new NoopFormRequirementsService(),
            yandexDiskService: yandexDiskService)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, "1"),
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
            new RecordingEmailService(),
            new NoopTelegramNotificationService(),
            NullLogger<NotificationService>.Instance);
    }

    private sealed class NoopFormRequirementsService : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default)
            => Task.FromResult(new List<string>());

        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default)
            => Task.FromResult(new List<string>());
    }

    private sealed class FakeInvoiceDocumentPdfService : IInvoiceDocumentPdfService
    {
        private readonly byte[] _bytes;

        public FakeInvoiceDocumentPdfService(byte[] bytes)
        {
            _bytes = bytes;
        }

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
            => Task.FromResult(_bytes);
    }

    private static void AssertLocalDate(DateTime actual, int year, int month, int day)
    {
        Assert.Equal(new DateTime(year, month, day), actual);
        Assert.Equal(DateTimeKind.Unspecified, actual.Kind);
    }

    private static void AssertUtcInstantKind(DateTime? actual)
    {
        Assert.True(actual.HasValue);
        Assert.Equal(DateTimeKind.Utc, actual.Value.Kind);
    }

    private sealed class RecordingEmailService : IEmailService
    {
        public string? ToEmail { get; private set; }
        public string? Subject { get; private set; }
        public string? Body { get; private set; }
        public string? AttachmentFileName { get; private set; }
        public byte[]? AttachmentBytes { get; private set; }
        public string? AttachmentContentType { get; private set; }

        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName)
            => Task.CompletedTask;

        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName)
            => Task.CompletedTask;

        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason)
            => Task.CompletedTask;

        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail)
            => Task.CompletedTask;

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

        public Task<TelegramSendResult> SendMessageWithTokenAsync(long chatId, string text, string botToken, CancellationToken cancellationToken = default, TelegramBotConnectionSettings? connection = null)
            => Task.FromResult(new TelegramSendResult(true, "sent"));

        public Task<TelegramNotificationSettingsDto> GetSettingsAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(new TelegramNotificationSettingsDto());
    }

    private class RecordingNotificationServiceProxy : DispatchProxy
    {
        public List<(string MethodName, IReadOnlyCollection<int> RecipientUserIds)> Calls { get; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            Assert.NotNull(targetMethod);
            Assert.NotNull(args);
            var recipientUserIds = Assert.IsAssignableFrom<IReadOnlyCollection<int>>(args[^2]);
            Calls.Add((targetMethod.Name, recipientUserIds.ToArray()));
            return Task.CompletedTask;
        }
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
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    private sealed class RecordingYandexDiskService : IYandexDiskService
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
