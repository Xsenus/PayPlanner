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
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Acts;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public class ActsControllerTests
{
    [Fact]
    public async Task Create_AllocatesAnnualNumberAndRejectsDuplicatesWithinTheYear()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        db.Acts.Add(new Act { Number = "58", Date = new DateTime(2026, 12, 31), ClientId = client.Id });
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var preview = Assert.IsType<OkObjectResult>((await controller.GetNextNumber(new DateTime(2027, 1, 1), default)).Result);
        using var previewJson = JsonDocument.Parse(JsonSerializer.Serialize(preview.Value));
        Assert.Equal(2027, previewJson.RootElement.GetProperty("year").GetInt32());
        Assert.Equal("1", previewJson.RootElement.GetProperty("nextNumber").GetString());
        Assert.IsType<BadRequestObjectResult>((await controller.GetNextNumber(new DateTime(2026, 12, 31), default)).Result);
        var request = new UpsertActRequest
        {
            Date = new DateTime(2027, 1, 1),
            ClientId = client.Id,
            LineItems = [new ActLineItemRequest { SourceKey = "manual:year", Name = "Услуги", Quantity = 1m, Price = 100m }],
        };

        var january = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("1", january.Number);
        request.Date = new DateTime(2027, 2, 1);
        request.Number = "1";
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.Number = string.Empty;
        var february = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("2", february.Number);
        request.Date = new DateTime(2028, 1, 1);
        var nextYear = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("1", nextYear.Number);

        await using var transaction = await db.Database.BeginTransactionAsync();
        var generated = await new GeneratedFinancialClaims(db).NextNumberAsync(GeneratedFinancialDocumentKind.Act,
            caseId: 1, workOrderId: 1, new DateTime(2027, 3, 1), requestedNumber: null, default);
        Assert.Equal("3", generated);
    }

    [Fact]
    public async Task Create_ContinuesPastInt32AndOffersManualNumberWhenTheYearIsExhausted()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2027, 1, 1);
        var archived = new Act { Number = "2147483647", Date = date, ClientId = client.Id };
        db.Acts.AddRange(archived, new Act { Number = "4", Date = date, ClientId = client.Id });
        await db.SaveChangesAsync();
        db.Acts.Remove(archived);
        await db.SaveChangesAsync();
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Date = date.AddMonths(1),
            ClientId = client.Id,
            Amount = 100m,
        };

        var preview = Assert.IsType<OkObjectResult>((await controller.GetNextNumber(request.Date, default)).Result);
        Assert.Equal("2147483648", JsonSerializer.SerializeToElement(preview.Value).GetProperty("nextNumber").GetString());
        var act = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("2147483648", act.Number);

        db.Acts.Add(new Act { Number = new string('9', Act.NumberMaxLength - 1) + "8", Date = date, ClientId = client.Id });
        await db.SaveChangesAsync();
        var maximum = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(new string('9', Act.NumberMaxLength), maximum.Number);

        var exhaustedPreview = Assert.IsType<ConflictObjectResult>((await controller.GetNextNumber(request.Date, default)).Result);
        var exhaustedSave = Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        const string manualNumberMessage = "В годовой серии актов нет следующего номера. Укажите свободный номер вручную.";
        Assert.Equal(manualNumberMessage,
            JsonSerializer.SerializeToElement(exhaustedPreview.Value).GetProperty("message").GetString());
        Assert.Equal(manualNumberMessage,
            JsonSerializer.SerializeToElement(exhaustedSave.Value).GetProperty("message").GetString());
        Assert.Equal(4, await db.Acts.CountAsync());

        request.Number = "А-2027";
        Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
        request.Date = date.AddYears(1);
        request.Number = string.Empty;
        var nextYear = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("1", nextYear.Number);
    }

    [Fact]
    public async Task Create_ReplaysOnlyForTheOriginalActorWithoutAllocatingAnotherNumber()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var actor = await CreateAdminUserAsync(db, "Создатель акта", "act-receipt-owner@example.com");
        var other = await CreateAdminUserAsync(db, "Другой администратор", "act-receipt-other@example.com");
        var controller = CreateControllerForUser(db, actor.Id);
        var otherController = CreateControllerForUser(db, other.Id);
        var requestId = Guid.NewGuid();
        var request = new UpsertActRequest
        {
            CreateRequestId = requestId,
            Date = new DateTime(2027, 1, 1),
            ClientId = client.Id,
            LineItems = [new ActLineItemRequest { SourceKey = "manual:replay", Name = "Услуги", Quantity = 1m, Price = 100m }],
        };

        var saved = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("1", saved.Number);
        var replay = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(saved.Id, replay.Id);
        Assert.Equal(saved.Number, replay.Number);
        var recovered = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await controller.GetCreationResult(requestId, default)).Result).Value);
        Assert.Equal(saved.Id, recovered.Id);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        Assert.IsType<NoContentResult>((await otherController.GetCreationResult(requestId, default)).Result);

        request.Comment = "Исправленный комментарий";
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.Update(saved.Id, request, default)).Result);
        request.Comment = null;
        request.CreateRequestId = Guid.NewGuid();
        var next = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal("2", next.Number);
        Assert.Equal(2, await db.Acts.CountAsync());
        Assert.Equal(2, await db.ActCreateReceipts.CountAsync());

        Assert.IsType<NoContentResult>(await controller.Delete(saved.Id, default));
        request.CreateRequestId = requestId;
        Assert.IsType<NotFoundResult>((await controller.Create(request, default)).Result);
        Assert.IsType<NotFoundResult>((await controller.GetCreationResult(requestId, default)).Result);
        Assert.Equal(next.Id, (await db.Acts.SingleAsync()).Id);
        Assert.Equal(2, await db.ActCreateReceipts.CountAsync());

        request.CreateRequestId = Guid.NewGuid();
        request.Number = saved.Number;
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.Date = new DateTime(2028, 1, 1);
        Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);
    }

    [Fact]
    public async Task Update_RejectsOccupiedNumberWhenMovingActToAnotherYear()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Date = new DateTime(2027, 12, 31), Number = "1", ClientId = client.Id,
            LineItems = [new ActLineItemRequest { SourceKey = "manual:year", Name = "Услуги", Quantity = 1m, Price = 100m }],
        };
        var december = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        request.Date = new DateTime(2028, 1, 1);
        Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result);

        Assert.IsType<ConflictObjectResult>((await controller.Update(december.Id, request, default)).Result);
        db.ChangeTracker.Clear();
        var original = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == december.Id);
        Assert.Equal(new DateTime(2027, 12, 31), original.Date);
        Assert.Equal("1", original.Number);

        request.Number = "2";
        var updated = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await controller.Update(december.Id, request, default)).Result).Value);
        Assert.Equal("2", updated.Number);
        Assert.Equal(request.Date, updated.Date);
    }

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

    [Fact]
    public async Task CreateCorrection_CopiesOriginalActAndShowsCorrectionChain()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        await CreateUserAsync(db, "Администратор", "admin-correction@example.com", isActive: true, isApproved: true);
        var original = await CreateManualActAsync(db, client.Id, "ACT-COR-1", 12_500m, ActStatus.Signed);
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

        var controller = CreateAdminController(db, timeProvider: new FixedActTimeProvider(
            new DateTimeOffset(2026, 11, 14, 12, 0, 0, TimeSpan.Zero)));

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
    public async Task CreateCorrection_UsesLocalYearAndSkipsNumbersFromOtherActsInThatYear()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var now = new DateTimeOffset(2026, 12, 31, 17, 30, 0, TimeSpan.Zero);
        var controller = CreateAdminController(db, timeProvider: new FixedActTimeProvider(now));
        db.UserSettings.Add(new UserSetting
        {
            UserId = 1,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = "Asia/Novosibirsk",
        });
        var original = new Act { Number = "7", Date = new DateTime(2026, 12, 12), ClientId = client.Id };
        var otherOriginal = new Act { Number = "7", Date = new DateTime(2025, 12, 12), ClientId = client.Id };
        db.Acts.AddRange(original, otherOriginal);
        db.Acts.AddRange(
            new Act { Number = "7-К1", Date = new DateTime(2026, 12, 30), OriginalAct = original, ClientId = client.Id },
            new Act { Number = "7-К2", Date = new DateTime(2027, 5, 1), ClientId = client.Id });
        await db.SaveChangesAsync();

        var first = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(
            (await controller.CreateCorrection(original.Id, null, default)).Result).Value);
        var second = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(
            (await controller.CreateCorrection(otherOriginal.Id, null, default)).Result).Value);

        Assert.Equal(new DateTime(2027, 1, 1), first.Date);
        Assert.Equal("7-К1", first.Number);
        Assert.Equal("7-К3", second.Number);
        Assert.Equal(otherOriginal.Id, second.OriginalActId);
        Assert.Equal("7", original.Number);
        Assert.Equal("7", otherOriginal.Number);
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
        Assert.False(await db.Acts.AsNoTracking().AnyAsync(act => act.Number == "ACT-WRONG-CONTRACT"));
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

    [Fact]
    public async Task Create_SecondAct_UsesOnlyRemainingInvoiceLineItems()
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

        var controller = new ActsController(db, new NoopFormRequirementsService());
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
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("ACT-104", content.Content);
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
        var normalizedHtml = content.Content!.Replace("&nbsp;", " ").Replace("\u00A0", " ");
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("ACT-104-P", normalizedHtml);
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
        Assert.IsType<CreatedResult>(incomeCreate.Result);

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
        Assert.Equal("ACT-105-IN", onlyAct.Number);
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

        Assert.Equal("ACT-200", dto.Number);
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

        var signedAt = new DateTime(2026, 4, 28, 10, 0, 0, DateTimeKind.Utc);
        var manualAct = await CreateManualActAsync(db, client.Id, "ACT-CMAN", 2_000m, ActStatus.Signed);
        manualAct.SignedAt = signedAt.AddDays(-1);
        var canonicalAct = await CreateManualActAsync(db, client.Id, "ACT-CAN", 5_000m, ActStatus.Signed, canonicalInvoice.Id);
        canonicalAct.SignedAt = signedAt;
        var legacyAct = await CreateManualActAsync(db, client.Id, "ACT-LEG", 6_000m, ActStatus.Terminated, legacyInvoice.Id);
        legacyAct.SignedAt = signedAt.AddDays(1);
        var unrelatedAct = await CreateManualActAsync(db, client.Id, "ACT-OUT", 7_000m, ActStatus.Signed);
        unrelatedAct.SignedAt = signedAt.AddDays(2);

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
        var summary = Assert.IsType<OkObjectResult>(await controller.GetSummary(null, null, null, null, null, contract.Id, null));
        Assert.NotNull(summary.Value);
        Assert.Equal(signedAt, Assert.IsType<DateTime>(summary.Value.GetType().GetProperty("lastSignedAt")?.GetValue(summary.Value)));
        Assert.Equal(canonicalAct.Id, Assert.IsType<int>(summary.Value.GetType().GetProperty("lastSignedActId")?.GetValue(summary.Value)));
        Assert.Equal(canonicalAct.Number, summary.Value.GetType().GetProperty("lastSignedActNumber")?.GetValue(summary.Value));
        Assert.Equal(5_000m, Assert.IsType<decimal>(summary.Value.GetType().GetProperty("lastSignedActAmount")?.GetValue(summary.Value)));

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

        var undatedAct = await CreateManualActAsync(db, client.Id, "ACT-UNDATED", 100m, ActStatus.Signed);
        var cancelledAct = await CreateManualActAsync(db, client.Id, "ACT-CANCELLED", 100m, ActStatus.Signed);
        cancelledAct.WorkflowStatus = ActWorkflowStatus.Cancelled;
        cancelledAct.SignedAt = signedAt.AddDays(3);
        var sameTimeAct = await CreateManualActAsync(db, client.Id, "ACT-TIE", 100m, ActStatus.Signed);
        sameTimeAct.SignedAt = signedAt;
        db.ContractActs.AddRange(
            new ContractAct { ContractId = contract.Id, ActId = undatedAct.Id },
            new ContractAct { ContractId = contract.Id, ActId = cancelledAct.Id },
            new ContractAct { ContractId = contract.Id, ActId = sameTimeAct.Id });
        await db.SaveChangesAsync();

        var updatedSummary = Assert.IsType<OkObjectResult>(await controller.GetSummary(null, null, null, null, null, contract.Id, null));
        Assert.NotNull(updatedSummary.Value);
        Assert.Equal(sameTimeAct.Id, Assert.IsType<int>(updatedSummary.Value.GetType().GetProperty("lastSignedActId")?.GetValue(updatedSummary.Value)));
        var firstSignedPage = await controller.Get(
            null, null, null, null, null, contract.Id, null, null, null,
            "signedAt", "desc", 1, 1, signedWithDateOnly: true);
        var secondSignedPage = await controller.Get(
            null, null, null, null, null, contract.Id, null, null, null,
            "signedAt", "desc", 2, 1, signedWithDateOnly: true);
        var thirdSignedPage = await controller.Get(
            null, null, null, null, null, contract.Id, null, null, null,
            "signedAt", "desc", 3, 1, signedWithDateOnly: true);
        var fourthSignedPage = await controller.Get(
            null, null, null, null, null, contract.Id, null, null, null,
            "signedAt", "desc", 4, 1, signedWithDateOnly: true);
        Assert.Equal(sameTimeAct.Id, Assert.Single(ExtractActItems(firstSignedPage)).Id);
        Assert.Equal(canonicalAct.Id, Assert.Single(ExtractActItems(secondSignedPage)).Id);
        Assert.Equal(manualAct.Id, Assert.Single(ExtractActItems(thirdSignedPage)).Id);
        Assert.Empty(ExtractActItems(fourthSignedPage));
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
                WorkflowStatus = " onapproval ",
            },
            new Act
            {
                Number = "ACT-305-5",
                Date = new DateTime(2026, 4, 21),
                Amount = 1_000m,
                ClientId = client.Id,
                Status = ActStatus.Created,
                WorkflowStatus = ActWorkflowStatus.Draft,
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

        Assert.Equal(11_000m, Assert.IsType<decimal>(created.GetType().GetProperty("amount")?.GetValue(created)));
        Assert.Equal(2, Assert.IsType<int>(created.GetType().GetProperty("count")?.GetValue(created)));
        Assert.Equal(11_000m, Assert.IsType<decimal>(transferred.GetType().GetProperty("amount")?.GetValue(transferred)));
        Assert.Equal(1, Assert.IsType<int>(transferred.GetType().GetProperty("count")?.GetValue(transferred)));
        Assert.Equal(12_000m, Assert.IsType<decimal>(signed.GetType().GetProperty("amount")?.GetValue(signed)));
        Assert.Equal(1, Assert.IsType<int>(signed.GetType().GetProperty("count")?.GetValue(signed)));
        Assert.Equal(13_000m, Assert.IsType<decimal>(terminated.GetType().GetProperty("amount")?.GetValue(terminated)));
        Assert.Equal(1, Assert.IsType<int>(terminated.GetType().GetProperty("count")?.GetValue(terminated)));
        Assert.Equal(47_000m, Assert.IsType<decimal>(response.GetType().GetProperty("totalAmount")?.GetValue(response)));
        Assert.Equal(5, Assert.IsType<int>(response.GetType().GetProperty("totalCount")?.GetValue(response)));
        var statuses = Assert.IsAssignableFrom<IReadOnlyList<DocumentWorkflowStatusCountDto>>(
            response.GetType().GetProperty("byWorkflowStatus")?.GetValue(response));
        Assert.Contains(new DocumentWorkflowStatusCountDto(ActWorkflowStatus.OnApproval, 1), statuses);
        Assert.Equal(5, statuses.Sum(row => row.Count));

        var date = new DateTime(2026, 4, 21);
        var filteredList = Assert.IsType<OkObjectResult>(await controller.Get(date, date, ActStatus.Created,
            null, null, null, null, null, null, null, null, workflowStatus: ActWorkflowStatus.OnApproval));
        var payload = JsonSerializer.SerializeToElement(filteredList.Value);
        Assert.Equal(1, payload.GetProperty("total").GetInt32());
        var item = Assert.Single(payload.GetProperty("items").EnumerateArray());
        Assert.Equal("ACT-305-1", item.GetProperty("Number").GetString());
        Assert.Equal(ActWorkflowStatus.OnApproval, item.GetProperty("WorkflowStatus").GetString());

        var filteredSummary = Assert.IsType<OkObjectResult>(await controller.GetSummary(date, date, ActStatus.Created,
            null, null, null, null, workflowStatus: ActWorkflowStatus.OnApproval));
        var summaryPayload = JsonSerializer.SerializeToElement(filteredSummary.Value);
        Assert.Equal(1, summaryPayload.GetProperty("totalCount").GetInt32());
        Assert.Equal(10_000m, summaryPayload.GetProperty("created").GetProperty("amount").GetDecimal());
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
    public async Task Update_LinksHistoricalManualActWithoutConsumingInvoicePositions()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 4, 22);
        var invoice = await CreateInvoiceAsync(db, "INV-HISTORICAL", date, client.Id,
            [new InvoiceLineItem { Name = "Работа из счёта", Quantity = 2m, Unit = "час", Price = 1_500m }]);
        var invoiceLineId = await db.InvoiceLineItems.Where(line => line.PaymentId == invoice.Id)
            .Select(line => line.Id).SingleAsync();
        var sourceKey = $"db:{invoiceLineId}";
        var controller = new ActsController(db, new NoopFormRequirementsService());
        var request = new UpsertActRequest
        {
            Number = "ACT-HISTORICAL",
            Date = date,
            InvoiceNumber = "INV-HISTORICAL",
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Manual,
            Amount = 1_200m,
            LineItems =
            [
                new ActLineItemRequest
                {
                    SourceKey = sourceKey, Name = "Историческая консультация",
                    Quantity = 2m, Unit = "час", Price = 600m, VatRate = "20",
                },
            ],
        };
        var created = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);

        request.InvoiceId = invoice.Id;
        var linked = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>((await controller.Update(created.Id, request, default)).Result).Value);
        Assert.Equal(invoice.Id, linked.InvoiceId);
        Assert.Equal(ActCreationMode.Manual, linked.CreationMode);
        Assert.Equal(1_200m, linked.Amount);
        var retained = Assert.Single(linked.LineItems);
        Assert.Equal("Историческая консультация", retained.Name);
        Assert.Equal("20", retained.VatRate);
        Assert.Null(retained.InvoiceLineItemId);

        var newAct = await controller.Create(new UpsertActRequest
        {
            Number = "ACT-FROM-POSITIONS",
            Date = date,
            InvoiceId = invoice.Id,
            ClientId = client.Id,
            Status = ActStatus.Created,
            CreationMode = ActCreationMode.Partial,
            LineItems = [new ActLineItemRequest { SourceKey = sourceKey, Quantity = 2m }],
        }, default);
        var fromInvoice = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(newAct.Result).Value);
        Assert.Equal(3_000m, fromInvoice.Amount);
        Assert.Equal(invoiceLineId, Assert.Single(fromInvoice.LineItems).InvoiceLineItemId);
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

    private sealed class FixedActTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private static ActsController CreateAdminController(
        PaymentContext db, IYandexDiskService? yandexDiskService = null, TimeProvider? timeProvider = null)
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
            yandexDiskService: yandexDiskService,
            timeProvider: timeProvider)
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
