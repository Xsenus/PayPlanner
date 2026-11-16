using System.ComponentModel.DataAnnotations;
using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Http;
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
using PayPlanner.Api.Services.Contracts;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using System.Globalization;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Xunit;

namespace PayPlanner.Api.Tests;

public class ContractsControllerTests
{
    [Fact]
    public async Task Create_RecoversOriginalNumberAndDoesNotRecreateDeletedContract()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var creator = await CreateContractUserAsync(db, "contract-create-recovery", canCreate: true, canEdit: true, canDelete: true);
        var other = await CreateContractUserAsync(db, "contract-create-recovery-other", canCreate: true, canEdit: true, canDelete: true);
        var controller = CreateControllerForUser(db, creator.Id);
        var request = BuildContractRequest(client.Id, "");
        request.Date = new DateTime(2027, 1, 1);
        var requestId = Guid.NewGuid();
        request.CreateRequestId = requestId;

        Assert.IsType<NoContentResult>((await controller.GetCreationResult(requestId, default)).Result);
        var created = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>((await controller.Create(request, default)).Result).Value);
        var replayed = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>((await controller.Create(request, default)).Result).Value);
        Assert.Equal(created.Id, replayed.Id);
        Assert.Equal("1-01/01-27", replayed.Number);
        Assert.Equal(created.Id, Assert.IsType<ContractDto>(
            Assert.IsType<OkObjectResult>((await controller.GetCreationResult(requestId, default)).Result).Value).Id);
        Assert.IsType<NoContentResult>((await CreateControllerForUser(db, other.Id).GetCreationResult(requestId, default)).Result);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());

        request.Title = "Изменённые данные";
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        Assert.IsType<BadRequestObjectResult>((await controller.Update(created.Id, request, default)).Result);
        request.Title = null;

        Assert.IsType<NoContentResult>(await controller.Delete(created.Id, default));
        Assert.IsType<NotFoundResult>((await controller.Create(request, default)).Result);
        Assert.IsType<NotFoundResult>((await controller.GetCreationResult(requestId, default)).Result);
        Assert.Empty(await db.Contracts.ToListAsync());
        Assert.Single(await db.ContractCreateReceipts.ToListAsync());
    }

    [Fact]
    public async Task ContractNumbers_ContinueAcrossDaysAndMonthsAndRestartInJanuary()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new FormRequirementsService(db));

        async Task CreateAndCheckNumber(DateTime date, string expectedNumber)
        {
            var preview = await controller.GetNextNumber(date, null, default);
            Assert.Equal(expectedNumber, Assert.IsType<NextContractNumberDto>(Assert.IsType<OkObjectResult>(preview.Result).Value).Number);

            var request = BuildContractRequest(client.Id, "");
            request.Date = date;
            var created = await controller.Create(request, default);
            Assert.Equal(expectedNumber, Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(created.Result).Value).Number);
        }

        await CreateAndCheckNumber(new DateTime(2026, 12, 30), "1-30/12-26");
        await CreateAndCheckNumber(new DateTime(2026, 12, 31), "1-31/12-26");
        await CreateAndCheckNumber(new DateTime(2027, 1, 1), "1-01/01-27");
        await CreateAndCheckNumber(new DateTime(2027, 1, 2), "2-02/01-27");
        await CreateAndCheckNumber(new DateTime(2027, 12, 31), "3-31/12-27");
        await CreateAndCheckNumber(new DateTime(2028, 1, 1), "1-01/01-28");
    }

    [Theory]
    [InlineData("first-free", int.MaxValue, 2147483647)]
    [InlineData("max-plus-one", 1, 1)]
    public async Task ContractNumbers_ContinuePastTheInt32LimitAndUseTheNextYearsStart(string strategy, int start, int nextYearStart)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "contracts.numbering.startNumber", Value = start.ToString(System.Globalization.CultureInfo.InvariantCulture) },
            new SystemSetting { Key = "contracts.numbering.strategy", Value = strategy });
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db));
        var date = new DateTime(2027, 1, 1);
        var first = BuildContractRequest(client.Id, "2147483647-01/01-27");
        first.Date = date;
        Assert.IsType<CreatedResult>((await controller.Create(first, default)).Result);

        var january = await controller.GetNextNumber(date.AddDays(1), null, default);
        var preview = Assert.IsType<NextContractNumberDto>(Assert.IsType<OkObjectResult>(january.Result).Value);
        Assert.Equal("2147483648-02/01-27", preview.Number);
        Assert.False(preview.AutomaticNumberUnavailable);
        var second = BuildContractRequest(client.Id, "");
        second.Date = date.AddDays(1);
        Assert.Equal(preview.Number, Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(
            (await controller.Create(second, default)).Result).Value).Number);

        var nextYear = await controller.GetNextNumber(date.AddYears(1), null, default);
        Assert.Equal($"{nextYearStart}-01/01-28", Assert.IsType<NextContractNumberDto>(
            Assert.IsType<OkObjectResult>(nextYear.Result).Value).Number);
    }

    [Fact]
    public async Task ContractNumbers_KeepManualSaveAvailableWhenTheAutomaticNumberWouldBeTooLong()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new FormRequirementsService(db));
        const string suffix = "-01/01-27";
        var date = new DateTime(2027, 1, 1);
        var seed = BuildContractRequest(client.Id, new string('9', Contract.NumberMaxLength - suffix.Length) + suffix);
        seed.Date = date;
        Assert.IsType<CreatedResult>((await controller.Create(seed, default)).Result);

        var checkedNumber = await controller.GetNextNumber(date, null, default);
        var preview = Assert.IsType<NextContractNumberDto>(Assert.IsType<OkObjectResult>(checkedNumber.Result).Value);
        Assert.True(preview.AutomaticNumberUnavailable);
        Assert.True(preview.AllowManualNumberEdit);
        Assert.Empty(preview.Number);
        var draft = BuildContractRequest(client.Id, "");
        draft.Date = date;
        Assert.IsType<ConflictObjectResult>((await controller.Create(draft, default)).Result);
        Assert.Single(await db.Contracts.AsNoTracking().ToListAsync());

        draft.Number = "Резерв-27";
        Assert.Equal(draft.Number, Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(
            (await controller.Create(draft, default)).Result).Value).Number);
        var nextYear = await controller.GetNextNumber(date.AddYears(1), null, default);
        var nextPreview = Assert.IsType<NextContractNumberDto>(Assert.IsType<OkObjectResult>(nextYear.Result).Value);
        Assert.Equal("1-01/01-28", nextPreview.Number);
        Assert.False(nextPreview.AutomaticNumberUnavailable);
    }

    [Theory]
    [InlineData("first-free")]
    [InlineData("max-plus-one")]
    public async Task ContractNumbers_KeepGlobalUniquenessForTemplatesWithoutYear(string strategy)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "contracts.numbering.template", Value = "{NN}-{DD}" },
            new SystemSetting { Key = "contracts.numbering.strategy", Value = strategy });
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db));

        async Task<string> CreateAsync(DateTime date, string number)
        {
            var request = BuildContractRequest(client.Id, number);
            request.Date = date;
            var created = await controller.Create(request, default);
            return Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(created.Result).Value).Number;
        }

        var january = new DateTime(2027, 1, 1);
        await CreateAsync(january.AddYears(-1), "01-01");
        await CreateAsync(january.AddYears(-1), "99-01");
        await CreateAsync(january.AddDays(1), "02-02");
        Assert.Equal("03-01", await CreateAsync(january, ""));
        Assert.Equal("02-01", await CreateAsync(january.AddYears(1), ""));
    }

    [Fact]
    public async Task ContractNumbers_ShareSavedNumbersAndPendingWorkOrderReservations()
    {
        var commands = new RecordingCommandInterceptor();
        await using var db = await CreateContextAsync(commands);
        var client = await CreateClientAsync(db);
        var january = new DateTime(2027, 1, 1);
        var clientCase = new ClientCase { ClientId = client.Id, Title = "Дело с заказ-нарядом" };
        db.ClientCases.Add(clientCase);
        db.FormFieldRequirements.Add(new FormFieldRequirement { Section = "contracts", FieldKey = "Number", IsRequired = true });
        await db.SaveChangesAsync();
        var attempt = new GeneratedFinancialDocumentAttempt
        {
            UploadKey = Guid.NewGuid(),
            ClientCaseId = clientCase.Id,
            WorkOrderId = 1,
            ActorId = 1,
            ActorName = "Сотрудник",
            Kind = "contract",
            EntityId = 900,
            RequestSha256 = new string('a', 64),
            FrozenDomainJson = "{}",
            FrozenDomainSha256 = new string('b', 64),
            ContentSha256 = new string('c', 64),
            ContentSizeBytes = 1,
        };
        db.GeneratedFinancialNumberClaims.Add(new GeneratedFinancialNumberClaim
        {
            Attempt = attempt, Kind = "contract", DateKey = "2027-01-02", Number = "1-02/01-27",
        });
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db));

        UpsertContractRequest Request(string number, DateTime date)
        {
            var request = BuildContractRequest(client.Id, number);
            request.Date = date;
            return request;
        }

        commands.ReaderCommands.Clear();
        var preview = await controller.GetNextNumber(january, null, default);
        Assert.Equal("2-01/01-27", Assert.IsType<NextContractNumberDto>(Assert.IsType<OkObjectResult>(preview.Result).Value).Number);
        var numberingReads = commands.ReaderCommands.Where(sql => sql.Contains("\"Contracts\"", StringComparison.Ordinal)
            || sql.Contains("\"GeneratedFinancialNumberClaims\"", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, numberingReads.Count);
        Assert.All(numberingReads, sql =>
        {
            Assert.Contains("UNION ALL", sql, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("\"Contracts\"", sql, StringComparison.Ordinal);
            Assert.Contains("\"GeneratedFinancialNumberClaims\"", sql, StringComparison.Ordinal);
        });
        var collision = await controller.Create(Request("1-02/01-27", january), default);
        var problem = Assert.IsType<ValidationProblemDetails>(Assert.IsType<ObjectResult>(collision.Result).Value);
        Assert.Contains(nameof(UpsertContractRequest.Number), problem.Errors.Keys);

        var automatic = Request("", january);
        var validation = new List<ValidationResult>();
        Assert.True(Validator.TryValidateObject(automatic, new ValidationContext(automatic), validation, validateAllProperties: true));
        var first = await controller.Create(automatic, default);
        Assert.Equal("2-01/01-27", Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(first.Result).Value).Number);
        var nextYear = await controller.Create(Request("", january.AddYears(1)), default);
        Assert.Equal("1-01/01-28", Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(nextYear.Result).Value).Number);

        await using var transaction = await db.Database.BeginTransactionAsync();
        var claims = new GeneratedFinancialClaims(db);
        var number = await claims.NextNumberAsync(GeneratedFinancialDocumentKind.Contract, clientCase.Id, 1,
            january.AddDays(3), "2-01/01-27", default);
        Assert.Equal("2-01/01-27-2", number);
        await transaction.RollbackAsync();
    }

    [Fact]
    public async Task Create_RejectsBlankNumberWhenAutomaticNumberingIsDisabled()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        db.SystemSettings.Add(new SystemSetting { Key = "contracts.rules.autoGenerateWhenEmpty", Value = "false" });
        await db.SaveChangesAsync();
        var controller = new ContractsController(db, new FormRequirementsService(db));

        var rejected = await controller.Create(BuildContractRequest(client.Id, ""), default);
        var problem = Assert.IsType<ValidationProblemDetails>(Assert.IsType<ObjectResult>(rejected.Result).Value);
        Assert.Contains(nameof(UpsertContractRequest.Number), problem.Errors.Keys);
        Assert.Empty(await db.Contracts.ToListAsync());
    }

    [Fact]
    public async Task CounterpartyRole_OmittedUpdatePreservesRoleAndExplicitNullClearsIt()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());
        UpsertContractRequest Payload() => new()
        {
            Number = "ROLE-1",
            Date = new DateTime(2026, 5, 1),
            Amount = 100m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
        };

        var create = Payload();
        create.CounterpartyRole = "Supplier";
        var created = await controller.Create(create, default);
        var dto = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(created.Result).Value);
        Assert.Equal("Supplier", dto.CounterpartyRole);

        var omitted = await controller.Update(dto.Id, Payload(), default);
        Assert.Equal("Supplier", Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(omitted.Result).Value).CounterpartyRole);
        var clear = Payload();
        clear.CounterpartyRole = null;
        var cleared = await controller.Update(dto.Id, clear, default);
        Assert.Null(Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(cleared.Result).Value).CounterpartyRole);
    }

    [Fact]
    public async Task StatusSummary_UsesContractVisibilityAndInclusiveDateRange()
    {
        await using var db = await CreateContextAsync();
        var (_, viewer) = await CreateHiddenContractDocumentFixtureAsync(db, "status-summary");
        var client = await CreateClientAsync(db, email: "summary-client@example.test");
        client.ResponsibleUserId = viewer.Id;
        var start = new DateTime(2026, 5, 1);
        var end = new DateTime(2026, 5, 31);
        Contract MakeContract(string number, DateTime date, string status, decimal? amount = null,
            string billingMode = ContractBillingMode.Fixed) => new()
        {
            Number = number,
            Date = date,
            Status = status,
            Amount = amount,
            BillingMode = billingMode,
            ClientContracts = [new ClientContract { ClientId = client.Id }],
        };
        var previouslySigned = MakeContract("SIGNED-OLDER", start.AddDays(-5), ContractStatus.Terminated, 777.35m);
        previouslySigned.ConcludedAt = DateTime.SpecifyKind(start.AddHours(-3), DateTimeKind.Utc);
        previouslySigned.TerminationDate = end;
        previouslySigned.CounterpartyRole = " supplier ";
        var legacyRole = MakeContract("SIGNED-LEGACY-ROLE", start.AddDays(-4), ContractStatus.Terminated, 222.65m);
        legacyRole.CounterpartyRole = "Legacy";
        legacyRole.ConcludedAt = previouslySigned.ConcludedAt;
        legacyRole.TerminationDate = end;
        var clientRole = MakeContract("SIGNED-CLIENT", start.AddDays(-3), ContractStatus.Terminated, 100m);
        clientRole.CounterpartyRole = "CLIENT";
        clientRole.ConcludedAt = previouslySigned.ConcludedAt;
        clientRole.TerminationDate = end;
        var signedAfter = MakeContract("SIGNED-AFTER", start.AddDays(-5), ContractStatus.Concluded, 900m);
        signedAfter.ConcludedAt = DateTime.SpecifyKind(end.AddDays(1).AddHours(-3), DateTimeKind.Utc);
        db.UserSettings.Add(new UserSetting { UserId = viewer.Id, Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey, Value = "Europe/Moscow" });
        db.Contracts.AddRange(
            previouslySigned,
            legacyRole,
            clientRole,
            signedAfter,
            MakeContract("SUMMARY-1", start, ContractStatus.Concluded, 1000.10m),
            MakeContract("SUMMARY-2", end, "concluded", 2000.25m, "fixed"),
            MakeContract("SUMMARY-3", end, ContractStatus.Terminated, 0m),
            MakeContract("SUMMARY-4", end.AddDays(1), ContractStatus.Concluded, 70_000m),
            MakeContract("SUMMARY-5", start, "legacy-unknown"),
            MakeContract("SUMMARY-6", start, ContractStatus.Concluded, 99_000m, ContractBillingMode.Actual),
            MakeContract("SUMMARY-7", start, ContractStatus.Concluded));
        await db.SaveChangesAsync();

        var result = await CreateControllerForUser(db, viewer.Id).GetStatusSummary(start, end, CancellationToken.None);
        var summary = Assert.IsType<ContractStatusSummaryDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(6, summary.Total);
        Assert.Contains(new ContractStatusCountDto(ContractStatus.Concluded, 4, 3000.35m, 2), summary.ByStatus);
        Assert.Contains(new ContractStatusCountDto(ContractStatus.Terminated, 1, 0m, 1), summary.ByStatus);
        Assert.Contains(new ContractStatusCountDto(null, 1), summary.ByStatus);
        Assert.Equal(3, summary.ByStatus.Count);
        Assert.Equal(new DateOnly(2026, 5, 1), summary.From);
        Assert.Equal(new DateOnly(2026, 5, 31), summary.To);
        Assert.Equal(new ContractStatusCountDto(null, 3, 1100m, 3), summary.SignedInPeriod);
        Assert.Equal(new ContractStatusCountDto(null, 3, 1100m, 3), summary.TerminatedInPeriod);
        var supplier = Assert.Single(summary.ByCounterpartyRole!, row => row.Role == "Supplier");
        Assert.Equal(1, supplier.Signed.Count);
        Assert.Equal(1, supplier.Terminated.Count);
        Assert.Equal(222.65m, Assert.Single(summary.ByCounterpartyRole!, row => row.Role is null).Signed.FixedAmount);
        Assert.Equal(100m, Assert.Single(summary.ByCounterpartyRole!, row => row.Role == "Client").Terminated.FixedAmount);
        var journal = await CreateControllerForUser(db, viewer.Id).Get(
            start, end, clientId: null, search: null, sortBy: null, sortDir: null, status: ContractStatus.Concluded);
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(journal).Value));
        Assert.Equal(4, json.RootElement.GetProperty("total").GetInt32());
        foreach (var dateBasis in new[] { "signed", "terminated" })
        {
            foreach (var (filter, expectedNumber, expectedRole) in new (string Filter, string Number, string? Role)[]
                { ("Supplier", "SIGNED-OLDER", "Supplier"), ("Client", "SIGNED-CLIENT", "Client"), ("Unspecified", "SIGNED-LEGACY-ROLE", null) })
            {
                var activity = await CreateControllerForUser(db, viewer.Id).Get(
                    start, end, clientId: null, search: null, sortBy: null, sortDir: null, dateBasis: dateBasis, counterpartyRole: filter);
                var payload = JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(activity).Value);
                Assert.Equal(1, payload.GetProperty("total").GetInt32());
                var item = Assert.Single(payload.GetProperty("items").EnumerateArray());
                Assert.Equal(expectedNumber, item.GetProperty("Number").GetString());
                Assert.Equal(expectedRole, item.GetProperty("CounterpartyRole").GetString());
            }
        }
    }

    [Fact]
    public async Task Get_OrdersContractActivityByEventDateAndIdBeforePaging()
    {
        await using var db = await CreateContextAsync();
        var day = new DateTime(2026, 6, 10);
        var first = new Contract { Number = "ACTIVITY-FIRST", Date = day.AddDays(-1), TerminationDate = day };
        var second = new Contract { Number = "ACTIVITY-SECOND", Date = day.AddDays(-2), TerminationDate = day };
        var later = new Contract { Number = "ACTIVITY-LATER", Date = day.AddDays(-3), TerminationDate = day.AddDays(1) };
        db.Contracts.Add(first);
        await db.SaveChangesAsync();
        db.Contracts.AddRange(second, later);
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var result = await controller.Get(day, day.AddDays(1), null, null, "activityDate", "desc",
            page: 2, pageSize: 1, dateBasis: "terminated");
        var payload = JsonSerializer.SerializeToElement(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Equal(3, payload.GetProperty("total").GetInt32());
        Assert.Equal(second.Id, Assert.Single(payload.GetProperty("items").EnumerateArray()).GetProperty("Id").GetInt32());
    }

    [Fact]
    public async Task Attachments_EnforceContractScopeAndExportAndDoNotDuplicateRetriedUpload()
    {
        await using var db = await CreateContextAsync();
        var (contractId, hiddenUser) = await CreateHiddenContractDocumentFixtureAsync(db, "attachments");
        var editor = await CreateContractUserAsync(db, "attachment-editor", canCreate: false, canEdit: true, canDelete: false);
        var reader = await CreateContractUserAsync(db, "attachment-reader", canCreate: false, canEdit: false, canDelete: false, canExport: false);
        var controller = CreateControllerForUser(db, editor.Id);
        var readerController = CreateControllerForUser(db, reader.Id);
        var hiddenController = CreateControllerForUser(db, hiddenUser.Id);
        var key = Guid.NewGuid();
        await using var stream = new MemoryStream("signed document"u8.ToArray());
        var file = new FormFile(stream, 0, stream.Length, "file", "signed.pdf");

        Assert.IsType<NotFoundResult>((await hiddenController.GetAttachments(contractId)).Result);
        Assert.IsType<ForbidResult>((await readerController.UploadAttachment(contractId, file, key, CancellationToken.None)).Result);
        var saved = Assert.IsType<ObjectResult>((await controller.UploadAttachment(contractId, file, key, CancellationToken.None)).Result);
        Assert.Equal(StatusCodes.Status201Created, saved.StatusCode);
        var attachment = Assert.IsType<ContractAttachmentDto>(saved.Value);
        stream.Position = 0;
        var repeated = Assert.IsType<OkObjectResult>((await controller.UploadAttachment(contractId, file, key, CancellationToken.None)).Result);
        Assert.Equal(attachment.Id, Assert.IsType<ContractAttachmentDto>(repeated.Value).Id);
        await using var otherStream = new MemoryStream("different file"u8.ToArray());
        var otherFile = new FormFile(otherStream, 0, otherStream.Length, "file", "signed.pdf");
        Assert.IsType<ConflictObjectResult>((await controller.UploadAttachment(contractId, otherFile, key, CancellationToken.None)).Result);
        Assert.Equal(1, await db.ContractAttachments.CountAsync());
        Assert.IsType<ForbidResult>(await readerController.DownloadAttachment(contractId, attachment.Id, CancellationToken.None));
        Assert.IsType<NotFoundResult>(await hiddenController.DownloadAttachment(contractId, attachment.Id, CancellationToken.None));
        var download = Assert.IsType<FileContentResult>(await controller.DownloadAttachment(contractId, attachment.Id, CancellationToken.None));
        Assert.Equal("signed.pdf", download.FileDownloadName);
        Assert.Equal("signed document"u8.ToArray(), download.FileContents);
    }

    [Fact]
    public async Task CreateAddendum_SavesOneEscapedDraftAndRequiresEditExportAndVisibility()
    {
        await using var db = await CreateContextAsync();
        var (contractId, hiddenUser) = await CreateHiddenContractDocumentFixtureAsync(db, "addendum");
        var editor = await CreateContractUserAsync(db, "addendum-editor", canCreate: false, canEdit: true, canDelete: false);
        var noExport = await CreateContractUserAsync(db, "addendum-no-export", canCreate: false, canEdit: true, canDelete: false, canExport: false);
        var controller = CreateControllerForUser(db, editor.Id);
        var request = new CreateContractAddendumRequest
        {
            Number = "1/2026",
            Date = new DateOnly(2026, 11, 13),
            Terms = "Изменение срока\n<script>alert(1)</script>",
            RequestId = Guid.NewGuid(),
        };
        Assert.IsType<NotFoundResult>((await CreateControllerForUser(db, hiddenUser.Id).CreateAddendum(contractId, request, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await CreateControllerForUser(db, noExport.Id).CreateAddendum(contractId, request, CancellationToken.None)).Result);
        var original = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contractId);

        var created = Assert.IsType<ObjectResult>((await controller.CreateAddendum(contractId, request, CancellationToken.None)).Result);
        Assert.Equal(StatusCodes.Status201Created, created.StatusCode);
        var attachment = Assert.IsType<ContractAttachmentDto>(created.Value);
        var retry = Assert.IsType<OkObjectResult>((await controller.CreateAddendum(contractId, request, CancellationToken.None)).Result);
        Assert.Equal(attachment.Id, Assert.IsType<ContractAttachmentDto>(retry.Value).Id);
        var changed = new CreateContractAddendumRequest
        {
            Number = request.Number,
            Date = request.Date,
            Terms = "Другие условия",
            RequestId = request.RequestId,
        };
        Assert.IsType<ConflictObjectResult>((await controller.CreateAddendum(contractId, changed, CancellationToken.None)).Result);
        Assert.Equal(1, await db.ContractAttachments.CountAsync());
        var download = Assert.IsType<FileContentResult>(await controller.DownloadAttachment(contractId, attachment.Id, CancellationToken.None));
        Assert.Equal("Дополнительное соглашение 1-2026 от 2026-11-13 (проект).doc", download.FileDownloadName);
        var html = System.Text.Encoding.UTF8.GetString(download.FileContents);
        Assert.Contains("Изменение срока<br>&lt;script&gt;", html);
        Assert.DoesNotContain("<script>", html);

        var search = await controller.GetAttachments(contractId, page: 3, search: "СОГЛАШЕНИЕ 1-2026");
        var matches = Assert.IsType<PagedResponse<ContractAttachmentDto>>(Assert.IsType<OkObjectResult>(search.Result).Value);
        Assert.Equal(1, matches.Page);
        Assert.Equal(1, matches.Total);
        Assert.Equal(attachment.Id, Assert.Single(matches.Items).Id);
        var literalSearch = await controller.GetAttachments(contractId, search: "%");
        Assert.Empty(Assert.IsType<PagedResponse<ContractAttachmentDto>>(Assert.IsType<OkObjectResult>(literalSearch.Result).Value).Items);

        var current = await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contractId);
        Assert.Equal(original.Status, current.Status);
        Assert.Equal(original.ValidUntil, current.ValidUntil);
        Assert.Equal(original.SellerSnapshotJson, current.SellerSnapshotJson);
    }

    [Fact]
    public async Task DocumentCases_OnlyListsExplicitlyLinkedVisibleCases()
    {
        await using var db = await CreateContextAsync();
        var (hiddenContractId, current) = await CreateHiddenContractDocumentFixtureAsync(db, "document-cases");
        var client = await CreateClientAsync(db, email: "own-case@example.test");
        client.ResponsibleUserId = current.Id;
        var contract = new Contract { Number = "VISIBLE-DOCUMENT-CASES", Date = DateTime.UtcNow.Date };
        contract.ClientContracts.Add(new ClientContract { ClientId = client.Id });
        var visibleCase = new ClientCase { ClientId = client.Id, Title = "Открытое дело", CaseNumber = "22" };
        var hiddenCase = new ClientCase { ClientId = client.Id, Title = "Скрытое дело", IsHiddenFromExecutor = true };
        var unrelatedCase = new ClientCase { ClientId = client.Id, Title = "Другое дело" };
        db.AddRange(contract, visibleCase, hiddenCase, unrelatedCase);
        await db.SaveChangesAsync();
        db.ClientCaseContracts.AddRange(
            new ClientCaseContract { ContractId = contract.Id, ClientCaseId = visibleCase.Id },
            new ClientCaseContract { ContractId = contract.Id, ClientCaseId = hiddenCase.Id });
        await db.SaveChangesAsync();
        var controller = CreateControllerForUser(db, current.Id);

        Assert.IsType<ForbidResult>((await controller.GetDocumentCases(contract.Id)).Result);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = current.RoleId,
            Section = RolePermissionCatalog.Cases,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        await db.SaveChangesAsync();

        Assert.IsType<NotFoundResult>((await controller.GetDocumentCases(hiddenContractId)).Result);
        var result = Assert.IsType<OkObjectResult>((await controller.GetDocumentCases(contract.Id)).Result);
        var page = Assert.IsType<PagedResponse<ContractDocumentCaseDto>>(result.Value);
        Assert.Equal(1, page.Total);
        Assert.Equal(new ContractDocumentCaseDto(visibleCase.Id, visibleCase.Title, "22"), Assert.Single(page.Items));
    }

    [Fact]
    public async Task Comments_RequireContractVisibilityAndEditPermissionForPosting()
    {
        await using var db = await CreateContextAsync();
        var (contractId, hiddenViewer) = await CreateHiddenContractDocumentFixtureAsync(db, "comments");
        var editor = await CreateContractUserAsync(db, "comments-editor", canCreate: false, canEdit: true, canDelete: false);
        var reader = await CreateContractUserAsync(db, "comments-reader", canCreate: false, canEdit: false, canDelete: false);
        var editorController = CreateControllerForUser(db, editor.Id);
        var readerController = CreateControllerForUser(db, reader.Id);
        var hiddenController = CreateControllerForUser(db, hiddenViewer.Id);
        var request = new CreateContractCommentRequest { Text = "  Согласовано с бухгалтерией.  " };

        Assert.IsType<NotFoundResult>((await hiddenController.GetComments(contractId)).Result);
        Assert.IsType<NotFoundResult>((await hiddenController.CreateComment(contractId, request, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await readerController.CreateComment(contractId, request, CancellationToken.None)).Result);
        var invalid = Assert.IsType<ObjectResult>((await editorController.CreateComment(contractId,
            new CreateContractCommentRequest { Text = " " }, CancellationToken.None)).Result);
        Assert.Equal(StatusCodes.Status400BadRequest, invalid.StatusCode);

        var saved = Assert.IsType<ObjectResult>((await editorController.CreateComment(contractId, request, CancellationToken.None)).Result);
        Assert.Equal(StatusCodes.Status201Created, saved.StatusCode);
        var comment = Assert.IsType<ContractCommentDto>(saved.Value);
        Assert.Equal(editor.FullName, comment.AuthorName);
        Assert.Equal("Согласовано с бухгалтерией.", comment.Text);
        var list = Assert.IsType<OkObjectResult>((await readerController.GetComments(contractId)).Result);
        var page = Assert.IsType<PagedResponse<ContractCommentDto>>(list.Value);
        Assert.Equal(1, page.Total);
        var persisted = Assert.Single(page.Items);
        Assert.Equal(comment.Id, persisted.Id);
        Assert.Equal(DateTimeKind.Utc, persisted.CreatedAt.Kind);
    }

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
    public async Task UpdateStatus_NormalizesLifecycleDatesAsLocalDatesWithoutUtcMarker()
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

        var terminateOk = Assert.IsType<OkObjectResult>(terminateAction.Result);
        var terminatedDto = Assert.IsType<ContractDto>(terminateOk.Value);
        Assert.Equal(ContractStatus.Terminated, terminatedDto.Status);
        AssertLocalDateKind(terminatedDto.TerminationDate);
        Assert.DoesNotContain("Z", JsonSerializer.Serialize(new { terminatedDto.TerminationDate }));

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
    public async Task Terminate_StoresTermsAndUpdatesStatus()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var controller = new ContractsController(db, new NoopFormRequirementsService());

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

        var actionResult = await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                TerminationDate = new DateTime(2026, 5, 2, 21, 30, 0, DateTimeKind.Utc),
                Reason = "Соглашение сторон",
                Terms = "Услуги прекращаются с даты расторжения",
                FinancialTerms = "Без взаимных штрафов",
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var dto = Assert.IsType<ContractDto>(ok.Value);
        Assert.Equal(ContractStatus.Terminated, dto.Status);
        AssertLocalDate(dto.TerminationDate, 2026, 5, 2);
        Assert.Equal("Соглашение сторон", dto.TerminationReason);
        Assert.Equal("Услуги прекращаются с даты расторжения", dto.TerminationTerms);
        Assert.Equal("Без взаимных штрафов", dto.TerminationFinancialTerms);
        Assert.DoesNotContain("Z", JsonSerializer.Serialize(new { dto.TerminationDate }));

        var retry = await controller.Terminate(createdDto.Id, new TerminateContractRequest
        {
            TerminationDate = new DateTime(2026, 5, 3),
            Reason = "Другая причина",
            Terms = "Другие условия",
            FinancialTerms = "Другая сумма",
        }, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(retry.Result);

        db.ChangeTracker.Clear();
        var stored = await db.Contracts.AsNoTracking().SingleAsync(contract => contract.Id == createdDto.Id);
        Assert.Equal(ContractStatus.Terminated, stored.Status);
        AssertLocalDate(stored.TerminationDate, 2026, 5, 2);
        Assert.Equal("Услуги прекращаются с даты расторжения", stored.TerminationTerms);
        Assert.Equal("Без взаимных штрафов", stored.TerminationFinancialTerms);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Terminate_RequiresReconciliationAfterInvoiceCompensation(bool refund)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoicePaymentAsync(db, "INV-COMPENSATED", new DateTime(2026, 5, 10), 1000m);
        invoice.ClientId = client.Id;
        invoice.PaidAmount = 600m;
        invoice.Status = PaymentStatus.Cancelled;
        var contract = new Contract { Number = "CT-COMPENSATED", Date = invoice.Date, Amount = 1000m };
        invoice.Contract = contract;
        db.Contracts.Add(contract);
        db.MoneyOperations.Add(new MoneyOperation
        {
            LinkedInvoiceId = invoice.InvoiceId, Amount = 1m, Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact, Source = MoneyOperationSource.Bank, Currency = "RUB",
            MatchComment = "Обычный расход", Date = invoice.Date,
        });
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);
        async Task<ContractTerminationCheckDto> ReadCheckAsync() =>
            Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetTerminationCheck(contract.Id, default)).Result).Value);
        var initial = await ReadCheckAsync();
        Assert.NotNull(initial.SettlementVersion);
        if (refund)
        {
            db.MoneyOperations.Add(new MoneyOperation
            {
                LinkedInvoiceId = invoice.InvoiceId, Amount = 600m, Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact, Source = MoneyOperationSource.Bank, Currency = "RUB",
                MatchComment = "Возврат оплаты при аннулировании счёта.", Date = invoice.Date,
            });
        }
        else
        {
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                ClientId = client.Id, PaymentId = invoice.Id, InvoiceId = invoice.InvoiceId, Amount = 600m,
                Type = ClientBalanceTransactionType.AdvanceFromCancelledInvoice, Direction = ClientBalanceDirection.Credit,
                ExternalKey = ClientBalanceService.BuildCancelledInvoiceAdvanceKey(invoice.Id),
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var updated = await ReadCheckAsync();
        Assert.True(updated.RequiresSettlementReconciliation);
        Assert.Null(updated.SettlementVersion);
        var request = new TerminateContractRequest
        {
            TerminationDate = invoice.Date, Terms = "По соглашению сторон", AgreedAmount = 0m,
            SettlementVersion = initial.SettlementVersion,
        };
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        request.AgreedAmount = null;
        Assert.IsType<BadRequestObjectResult>((await controller.Terminate(contract.Id, request, default)).Result);
        request.FinancialTerms = "Оплата сверена. Дополнительных расчётов нет.";
        var completed = await controller.Terminate(contract.Id, request, default);
        var result = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(completed.Result).Value);
        Assert.Equal(request.FinancialTerms, result.TerminationFinancialTerms);
        Assert.Equal(refund ? 2 : 1, await db.MoneyOperations.CountAsync());
        Assert.Equal(refund ? 0 : 1, await db.ClientBalanceTransactions.CountAsync());
    }

    [Theory]
    [InlineData(null, "К возврату: 100,00 ₽.")]
    [InlineData(100, "К зачёту: 100,00 ₽.")]
    [InlineData(40, "К возврату: 60,00 ₽. К зачёту: 40,00 ₽.")]
    public async Task Terminate_RechecksSettlementAndSavesConfirmedAmountsWithTheAgreement(int? offset, string outcome)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoicePaymentAsync(db, "INV-AGREED", new DateTime(2026, 5, 10), 1000m);
        var controller = CreateAdminController(db);
        var created = await controller.Create(new UpsertContractRequest
        {
            Number = "CT-AGREED",
            Date = invoice.Date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = 1000m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = [invoice.Id],
        }, CancellationToken.None);
        var id = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(created.Result).Value).Id;
        async Task<ContractTerminationCheckDto> ReadCheckAsync() =>
            Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetTerminationCheck(id, CancellationToken.None)).Result).Value);
        var initial = await ReadCheckAsync();
        Assert.NotNull(initial.SettlementVersion);

        var payment = await db.Payments.SingleAsync(item => item.Id == invoice.Id);
        payment.PaidAmount = 600m;
        payment.Status = PaymentStatus.Processing;
        await db.SaveChangesAsync();
        var request = new TerminateContractRequest
        {
            TerminationDate = new DateTime(2026, 5, 22),
            Terms = "По соглашению сторон",
            AgreedAmount = 500m,
            SettlementVersion = initial.SettlementVersion,
        };

        Assert.IsType<ConflictObjectResult>((await controller.Terminate(id, request, CancellationToken.None)).Result);
        Assert.NotEqual(ContractStatus.Terminated, (await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == id)).Status);
        request.SettlementVersion = (await ReadCheckAsync()).SettlementVersion;
        request.OverpaymentToOffset = 101m;
        var invalidOffset = Assert.IsAssignableFrom<ObjectResult>((await controller.Terminate(id, request, CancellationToken.None)).Result);
        var invalidOffsetDetails = Assert.IsType<ValidationProblemDetails>(invalidOffset.Value);
        Assert.Contains(nameof(TerminateContractRequest.OverpaymentToOffset), invalidOffsetDetails.Errors.Keys);
        Assert.NotEqual(ContractStatus.Terminated, (await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == id)).Status);
        controller.ModelState.Clear();
        request.OverpaymentToOffset = offset;
        var completed = await controller.Terminate(id, request, CancellationToken.None);
        var result = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(completed.Result).Value);
        Assert.Equal(ContractStatus.Terminated, result.Status);
        Assert.Contains(outcome, result.TerminationFinancialTerms);
        Assert.Contains("подлежит отмене часть текущего долга: 400,00 ₽.", result.TerminationFinancialTerms);
        var storedInvoice = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoice.Id);
        Assert.Equal(600m, storedInvoice.PaidAmount);
        Assert.Equal(1000m, storedInvoice.Amount);
        Assert.Equal(PaymentStatus.Processing, storedInvoice.Status);
        Assert.IsType<ConflictObjectResult>((await controller.Terminate(id, request, CancellationToken.None)).Result);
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

        var actionResult = await controller.UpsertDocumentTemplateSettings(
            new InvoiceDocumentTemplateSettingsRequest
            {
                ActiveTemplateKey = "custom-contract",
                Templates =
                [
                    new InvoiceDocumentTemplateRequest
                    {
                        Key = "custom-contract",
                        Name = "Краткий договор",
                        Html = "<html><body>Шаблон {{contract.number}} / {{customer.name}}</body></html>",
                    },
                ],
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var settings = Assert.IsType<InvoiceDocumentTemplateSettingsDto>(ok.Value);
        Assert.Equal("custom-contract", settings.ActiveTemplateKey);
        Assert.Contains(settings.Tokens, token => token.Key == "contract.number");

        var stored = await db.SystemSettings.AsNoTracking().SingleAsync(setting => setting.Key == "contracts.documentTemplates");
        Assert.Contains("custom-contract", stored.Value);

        var historyAction = await controller.GetDocumentTemplateHistory(CancellationToken.None);
        var historyOk = Assert.IsType<OkObjectResult>(historyAction.Result);
        var history = Assert.IsAssignableFrom<IReadOnlyList<DocumentTemplateVersionDto>>(historyOk.Value);
        Assert.Equal(2, history.Count);
        Assert.Equal("contract", history[0].DocumentType);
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

        await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                TerminationDate = new DateTime(2026, 5, 22),
                Terms = "Стороны прекращают обязательства по соглашению.\r\nДокументы передаются по описи.",
                Reason = "Соглашение сторон",
                FinancialTerms = "Учтено оплат: 600 ₽.\n\nК доплате: 40 ₽. Примечание: <условие>.",
            },
            CancellationToken.None);

        var actionResult = await controller.GetTerminationAgreement(createdDto.Id, "html", CancellationToken.None);

        var content = Assert.IsType<ContentResult>(actionResult);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Соглашение о расторжении договора № CT-TERM-1", content.Content);
        Assert.Contains("Стороны прекращают обязательства по соглашению.<br>Документы передаются по описи.", content.Content);
        Assert.Contains("Учтено оплат: 600 ₽.<br><br>К доплате: 40 ₽. Примечание: &lt;условие&gt;.", content.Content);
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
        Assert.Equal(1, check.InvoiceCount);
        var row = Assert.Single(check.Invoices);
        Assert.Equal(0m, row.Paid);
        Assert.Equal(15_000m, row.Outstanding);

        var terminateResult = await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                TerminationDate = new DateTime(2026, 5, 22),
                Terms = "Расторжение по соглашению сторон.",
                Reason = "Соглашение сторон",
            },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(terminateResult.Result);
        Assert.Contains("неоплаченные счета", Assert.IsType<string>(badRequest.Value));
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task Terminate_ReportsOnlyVisibleInvoiceBalances(bool canSeeOneInvoice, bool hiddenInvoiceHasNoAggregate)
    {
        await using var db = await CreateContextAsync();
        var viewer = await CreateContractUserAsync(db, "contracts-restricted-balances", canCreate: false, canEdit: true, canDelete: false);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = viewer.RoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var date = new DateTime(2026, 5, 1);
        var contract = new Contract { Number = "RESTRICTED-BALANCES", Date = date, Status = ContractStatus.Concluded };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var ownInvoice = await CreateInvoicePaymentAsync(db, "VISIBLE-BALANCE", date, 420m);
        var otherInvoice = hiddenInvoiceHasNoAggregate
            ? new Payment
            {
                Account = "HIDDEN-BALANCE",
                Date = date,
                Amount = 15_000m,
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
            }
            : await CreateInvoicePaymentAsync(db, "HIDDEN-BALANCE", date, 15_000m);
        if (hiddenInvoiceHasNoAggregate) db.Payments.Add(otherInvoice);
        ownInvoice.ContractId = contract.Id;
        otherInvoice.ContractId = contract.Id;
        if (canSeeOneInvoice)
        {
            db.PaymentResponsibles.Add(new PaymentResponsible { PaymentId = ownInvoice.Id, UserId = viewer.Id });
        }
        await db.SaveChangesAsync();

        var controller = CreateControllerForUser(db, viewer.Id);
        var read = await controller.GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(read.Result).Value);
        Assert.True(check.HasUnpaidInvoices);
        Assert.Equal(2, check.InvoiceCount);
        Assert.Equal(canSeeOneInvoice ? 1 : 0, check.UnpaidInvoiceCount);
        Assert.Equal(canSeeOneInvoice ? 420m : 0m, check.UnpaidInvoiceAmount);
        Assert.Equal(canSeeOneInvoice ? new[] { ownInvoice.Id } : Array.Empty<int>(), check.Invoices.Select(invoice => invoice.Id));
        Assert.Null(check.SettlementVersion);

        var result = await controller.Terminate(contract.Id, new TerminateContractRequest
        {
            TerminationDate = date.AddDays(12),
            Terms = "По соглашению сторон",
            Reason = "Соглашение сторон",
        }, CancellationToken.None);
        var error = Assert.IsType<BadRequestObjectResult>(result.Result);
        Assert.Equal("Сверка счетов неполная. Уточните остаток у сотрудника с доступом и заполните финансовые условия расторжения.", error.Value);
        Assert.Equal(ContractStatus.Concluded, (await db.Contracts.AsNoTracking().SingleAsync(row => row.Id == contract.Id)).Status);
    }

    [Theory]
    [InlineData(ContractStatus.Terminated)]
    [InlineData(ContractStatus.Cancelled)]
    public async Task GetTerminationCheck_ReturnsCurrentClosedContractStatus(string status)
    {
        await using var db = await CreateContextAsync();
        var contract = new Contract { Number = "TERMINATION-STATUS", Date = new DateTime(2026, 5, 1), Status = status };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var read = await CreateAdminController(db).GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(read.Result).Value);
        Assert.Equal(contract.Id, check.ContractId);
        Assert.Equal(status, check.ContractStatus);
        Assert.False(string.IsNullOrEmpty(check.FinancialReviewVersion));
    }

    [Fact]
    public async Task Terminate_RequiresTermsForUnpaidStandalonePaymentAndPreservesPayment()
    {
        await using var db = await CreateContextAsync();
        var contract = new Contract { Number = "STANDALONE-DEBT", Date = new DateTime(2026, 5, 1) };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();
        var payment = await CreateStandalonePaymentAsync(db, new DateTime(2026, 5, 15), 1000m);
        payment.ContractId = contract.Id;
        payment.PaidAmount = 300m;
        payment.PaidDate = new DateTime(2026, 5, 16);
        payment.LastPaymentDate = new DateTime(2026, 5, 17);
        payment.Status = PaymentStatus.Processing;
        db.ContractPayments.Add(new ContractPayment { ContractId = contract.Id, PaymentId = payment.Id });
        await db.SaveChangesAsync();
        var controller = CreateAdminController(db);
        var read = await controller.GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(read.Result).Value);
        Assert.False(check.HasUnpaidInvoices);
        Assert.True(check.HasStandalonePayments);
        Assert.True(check.HasStandaloneOutstanding);
        var row = Assert.Single(check.StandalonePayments);
        Assert.Equal(300m, row.Paid);
        Assert.Equal(700m, row.Outstanding);
        Assert.Equal(new DateOnly(2026, 5, 15), row.DueDate);
        Assert.Equal(new DateOnly(2026, 5, 17), row.LastPaidDate);
        Assert.False(row.RequiresInvoiceLinkReview);
        Assert.False(check.HasRestrictedStandalonePayments);
        Assert.Null(check.SettlementVersion);

        var viewer = await CreateContractUserAsync(db, "contracts-standalone-debt", canCreate: false, canEdit: true, canDelete: false);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = viewer.RoleId,
            Section = RolePermissionCatalog.Accounts,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        var restrictedRead = await CreateControllerForUser(db, viewer.Id).GetTerminationCheck(contract.Id, CancellationToken.None);
        var restrictedCheck = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(restrictedRead.Result).Value);
        Assert.True(restrictedCheck.HasStandaloneOutstanding);
        Assert.Empty(restrictedCheck.StandalonePayments);
        Assert.True(restrictedCheck.HasRestrictedStandalonePayments);
        Assert.Null(restrictedCheck.SettlementVersion);
        db.ChangeTracker.Clear();
        var unchangedRead = await CreateControllerForUser(db, viewer.Id).GetTerminationCheck(contract.Id, CancellationToken.None);
        var unchangedCheck = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(unchangedRead.Result).Value);
        Assert.Equal(restrictedCheck.FinancialReviewVersion, unchangedCheck.FinancialReviewVersion);

        var request = new TerminateContractRequest
        {
            TerminationDate = new DateTime(2026, 5, 20),
            Terms = "По соглашению сторон",
        };
        Assert.IsType<BadRequestObjectResult>((await controller.Terminate(contract.Id, request, CancellationToken.None)).Result);
        request.FinancialTerms = "Клиент оплатит остаток 700 руб.";
        request.FinancialReviewVersion = check.FinancialReviewVersion;
        Assert.False(string.IsNullOrEmpty(request.FinancialReviewVersion));
        var changedPayment = await db.Payments.SingleAsync(item => item.Id == payment.Id);
        changedPayment.PaidAmount = 450m;
        await db.SaveChangesAsync();

        var staleResult = await controller.Terminate(contract.Id, request, CancellationToken.None);
        Assert.IsType<ConflictObjectResult>(staleResult.Result);
        Assert.NotEqual(ContractStatus.Terminated, (await db.Contracts.AsNoTracking().SingleAsync(item => item.Id == contract.Id)).Status);

        var restrictedAgain = await CreateControllerForUser(db, viewer.Id).GetTerminationCheck(contract.Id, default);
        var hidden = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(restrictedAgain.Result).Value);
        Assert.Equal(restrictedCheck.FinancialReviewVersion, hidden.FinancialReviewVersion);

        var reread = await controller.GetTerminationCheck(contract.Id, default);
        var fresh = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(reread.Result).Value);
        Assert.Equal(550m, Assert.Single(fresh.StandalonePayments).Outstanding);
        Assert.NotEqual(request.FinancialReviewVersion, fresh.FinancialReviewVersion);
        request.FinancialReviewVersion = fresh.FinancialReviewVersion;
        request.FinancialTerms = "Клиент оплатит остаток 550 руб.";
        var saved = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>((await controller.Terminate(contract.Id, request, default)).Result).Value);
        Assert.Equal(request.FinancialTerms, saved.TerminationFinancialTerms);

        var storedPayment = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == payment.Id);
        Assert.Equal(450m, storedPayment.PaidAmount);
        Assert.Equal(1000m, storedPayment.Amount);
        Assert.Equal(PaymentStatus.Processing, storedPayment.Status);
    }

    [Fact]
    public async Task GetTerminationCheck_FlagsLegacyAndExternalInvoiceReferencesForReview()
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 5, 1);
        var contract = new Contract { Number = "REVIEW-INVOICE-LINKS", Date = date };
        db.Add(contract);
        await db.SaveChangesAsync();
        var invoice = await CreateInvoicePaymentAsync(db, "EXTERNAL", date, 500m);

        var accountReference = await CreateStandalonePaymentAsync(db, date, 120m);
        accountReference.ContractId = contract.Id;
        accountReference.Account = "OLD-REF";
        var legacyReference = await CreateStandalonePaymentAsync(db, date, 240m);
        legacyReference.ContractId = contract.Id;
        legacyReference.LegacyAccountNumber = "OLD-NUMBER";
        var externalReference = await CreateStandalonePaymentAsync(db, date, 360m);
        externalReference.ContractId = contract.Id;
        externalReference.InvoiceId = invoice.InvoiceId;
        await db.SaveChangesAsync();

        var read = await CreateAdminController(db).GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(read.Result).Value);
        Assert.True(check.HasStandaloneOutstanding);
        Assert.Null(check.SettlementVersion);
        Assert.Equal(new[] { accountReference.Id, legacyReference.Id, externalReference.Id },
            check.StandalonePayments.Select(payment => payment.Id));
        Assert.All(check.StandalonePayments, payment => Assert.True(payment.RequiresInvoiceLinkReview));
        Assert.All(check.StandalonePayments.Where(payment => payment.Id != externalReference.Id),
            payment => Assert.Null(payment.ReferencedInvoice));
        Assert.Equal(new ContractTerminationPaymentInvoiceDto(invoice.Id, "Income"),
            Assert.Single(check.StandalonePayments, payment => payment.Id == externalReference.Id).ReferencedInvoice);

        var viewer = await CreateContractUserAsync(db, "contracts-review-payment-links", canCreate: false, canEdit: false, canDelete: false);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = viewer.RoleId,
            Section = RolePermissionCatalog.Payments,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        var restricted = await CreateControllerForUser(db, viewer.Id).GetTerminationCheck(contract.Id, CancellationToken.None);
        var restrictedCheck = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(restricted.Result).Value);
        var restrictedPayment = Assert.Single(restrictedCheck.StandalonePayments, payment => payment.Id == externalReference.Id);
        Assert.True(restrictedPayment.RequiresInvoiceLinkReview);
        Assert.Null(restrictedPayment.ReferencedInvoice);
    }

    [Theory]
    [InlineData(600, 0)]
    [InlineData(200, 400)]
    public async Task GetTerminationCheck_UsesActiveInstallmentDebtAndKeepsPaidAmounts(int paid, int debt)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoice = await CreateInvoicePaymentAsync(db, "INV-TERMINATION", new DateTime(2026, 6, 1), 1000m);
        var contract = new Contract
        {
            Number = "CT-TERMINATION",
            Date = invoice.Date,
            Amount = 1000m,
            ClientContracts = [new ClientContract { ClientId = client.Id }],
        };
        db.Contracts.Add(contract);
        invoice.Contract = contract;
        invoice.ClientId = client.Id;
        db.Payments.AddRange(
            new Payment
            {
                InvoiceId = invoice.InvoiceId,
                ClientId = client.Id,
                Date = invoice.Date,
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Amount = 600m,
                PaidAmount = paid,
                Status = paid == 600 ? PaymentStatus.Completed : PaymentStatus.Processing,
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            },
            new Payment
            {
                InvoiceId = invoice.InvoiceId,
                ClientId = client.Id,
                Date = invoice.Date.AddMonths(1),
                Type = PaymentType.Income,
                DocumentKind = DocumentKind.Payment,
                Amount = 400m,
                Status = PaymentStatus.Cancelled,
                SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var result = await CreateAdminController(db).GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(debt > 0, check.HasUnpaidInvoices);
        Assert.Equal((decimal)debt, check.UnpaidInvoiceAmount);
        var row = Assert.Single(check.Invoices);
        Assert.Equal((decimal)paid, row.Paid);
        Assert.Equal((decimal)debt, row.Outstanding);
        Assert.True(row.OwnershipConfirmed);
        Assert.Collection(row.Installments,
            installment =>
            {
                Assert.Equal(new DateOnly(2026, 6, 1), installment.DueDate);
                Assert.Equal(600m, installment.Amount);
                Assert.Equal((decimal)paid, installment.Paid);
                Assert.Equal((decimal)debt, installment.Outstanding);
                Assert.Equal(0m, installment.CancelledAmount);
                Assert.True(installment.HasReceivedMoney);
            },
            installment =>
            {
                Assert.Equal(new DateOnly(2026, 7, 1), installment.DueDate);
                Assert.Equal(400m, installment.CancelledAmount);
                Assert.Equal(0m, installment.Outstanding);
                Assert.False(installment.HasReceivedMoney);
            });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TerminationCountsPartiallyPaidDirectLegacyInvoiceOnce(bool alsoLinked)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 6, 1);
        var contract = new Contract
        {
            Number = "CT-TERM-DIRECT",
            Date = date,
            Amount = 500m,
            Status = ContractStatus.Concluded,
            ClientContracts = [new ClientContract { ClientId = client.Id }],
        };
        var invoice = new Payment
        {
            Contract = contract,
            ClientId = client.Id,
            Account = "INV-TERM-DIRECT",
            Date = date,
            Amount = 500m,
            PaidAmount = 200m,
            PaidDate = date.AddDays(1),
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Processing,
        };
        db.Payments.Add(invoice);
        if (alsoLinked)
        {
            db.ContractInvoices.Add(new ContractInvoice { Contract = contract, Invoice = invoice });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = CreateAdminController(db);
        var checkedContract = await controller.GetTerminationCheck(contract.Id, CancellationToken.None);
        var check = Assert.IsType<ContractTerminationCheckDto>(Assert.IsType<OkObjectResult>(checkedContract.Result).Value);
        var row = Assert.Single(check.Invoices);
        Assert.Equal(1, check.InvoiceCount);
        Assert.Equal(invoice.Id, row.Id);
        Assert.Equal("INV-TERM-DIRECT", row.Number);
        Assert.Equal(200m, row.Paid);
        Assert.Equal(300m, row.Outstanding);
        Assert.Equal(300m, check.UnpaidInvoiceAmount);
        Assert.Empty(check.StandalonePayments);
        Assert.Null(row.InstallmentCancellationVersion);
        Assert.NotNull(check.SettlementVersion);

        var statusChange = await controller.UpdateStatus(contract.Id,
            new UpdateNamedStatusRequest { Status = ContractStatus.Terminated }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(statusChange.Result);

        var request = new TerminateContractRequest
        {
            TerminationDate = date.AddDays(2),
            Terms = "Соглашение сторон",
            Reason = "Заявление клиента",
            FinancialReviewVersion = check.FinancialReviewVersion,
        };
        Assert.IsType<BadRequestObjectResult>((await controller.Terminate(contract.Id, request, CancellationToken.None)).Result);
        request.AgreedAmount = 250m;
        request.SettlementVersion = check.SettlementVersion;
        var response = await controller.Terminate(contract.Id, request, CancellationToken.None);
        var result = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        Assert.Equal(ContractStatus.Terminated, result.Status);
        Assert.Contains("Учтено оплат: 200,00 ₽.", result.TerminationFinancialTerms);
        Assert.Contains("К доплате: 50,00 ₽.", result.TerminationFinancialTerms);
        Assert.Contains("подлежит отмене часть текущего долга: 250,00 ₽.", result.TerminationFinancialTerms);
        var stored = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == invoice.Id);
        Assert.Null(stored.InvoiceId);
        Assert.Equal(500m, stored.Amount);
        Assert.Equal(200m, stored.PaidAmount);
        Assert.Equal(invoice.PaidDate, stored.PaidDate);
        Assert.Equal(PaymentStatus.Processing, stored.Status);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UpdateStatus_Terminated_RequiresAgreementForContractsWithInvoices(bool paid)
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var invoicePayment = await CreateInvoicePaymentAsync(db, "INV-STATUS-UNPAID", new DateTime(2026, 5, 11), 18_500m);
        if (paid)
        {
            invoicePayment.PaidAmount = invoicePayment.Amount;
            invoicePayment.PaidDate = invoicePayment.Date;
            invoicePayment.IsPaid = true;
            invoicePayment.Status = PaymentStatus.Completed;
            await db.SaveChangesAsync();
        }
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
        Assert.DoesNotContain("500", message, StringComparison.Ordinal);

        var directUpdate = await controller.Update(createdDto.Id, new UpsertContractRequest
        {
            Number = createdDto.Number,
            Date = new DateTime(2026, 5, 1),
            BillingMode = ContractBillingMode.Fixed,
            Status = ContractStatus.Terminated,
            Amount = 18_500m,
            Clients = [new UpsertContractClientRequest { ClientId = client.Id }],
            InvoiceIds = [invoicePayment.Id],
            TerminationDate = new DateTime(2026, 5, 20),
            TerminationTerms = "Попытка сохранить соглашение через общее редактирование.",
            TerminationFinancialTerms = "Сумма указана без сверки.",
        }, default);
        Assert.Equal(message, Assert.IsType<BadRequestObjectResult>(directUpdate.Result).Value);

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

        var terminateResult = await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                TerminationDate = new DateTime(2026, 5, 22),
                Terms = "Стороны прекращают обязательства.",
                Reason = "Соглашение сторон",
                FinancialTerms = "Возвратов нет.",
            },
            CancellationToken.None);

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

        var terminateResult = await controller.Terminate(
            createdDto.Id,
            new TerminateContractRequest
            {
                TerminationDate = new DateTime(2026, 5, 22),
                Terms = "Стороны прекращают обязательства.",
                Reason = "Соглашение сторон",
                FinancialTerms = "Возвратов нет.",
            },
            CancellationToken.None);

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
        Assert.Equal(8_000m, dto.ActiveIncomeInvoiceAmountTotal);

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
    public async Task GetAndGetById_CountOnlyActiveIncomeInvoicesForInvoicingProgress()
    {
        await using var db = await CreateContextAsync();
        var client = await CreateClientAsync(db);
        var date = new DateTime(2026, 4, 14);
        var contract = new Contract
        {
            Number = "CT-INVOICING",
            Date = date,
            BillingMode = ContractBillingMode.Fixed,
            Amount = 20_000m,
            ClientContracts = { new ClientContract { ClientId = client.Id } },
        };
        db.Contracts.Add(contract);
        await db.SaveChangesAsync();

        var active = await CreateInvoicePaymentAsync(db, "INV-PROGRESS-ACTIVE", date, 5_000m);
        active.ContractId = contract.Id;
        var legacy = await CreateInvoicePaymentAsync(db, "INV-PROGRESS-LEGACY", date, 2_000m);
        db.ContractInvoices.AddRange(
            new ContractInvoice { ContractId = contract.Id, InvoiceId = active.Id },
            new ContractInvoice { ContractId = contract.Id, InvoiceId = legacy.Id });

        var expense = await CreateInvoicePaymentAsync(db, "INV-PROGRESS-EXPENSE", date, 3_000m);
        expense.ContractId = contract.Id;
        expense.Type = PaymentType.Expense;
        var cancelled = await CreateInvoicePaymentAsync(db, "INV-PROGRESS-CANCELLED", date, 4_000m);
        cancelled.ContractId = contract.Id;
        cancelled.Status = PaymentStatus.Cancelled;
        var cancelledWorkflow = await CreateInvoicePaymentAsync(db, "INV-PROGRESS-WORKFLOW", date, 6_000m);
        cancelledWorkflow.ContractId = contract.Id;
        cancelledWorkflow.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Cancelled;
        await db.SaveChangesAsync();

        var controller = new ContractsController(db, new NoopFormRequirementsService());
        var detail = await controller.GetById(contract.Id, CancellationToken.None);
        var detailDto = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(detail.Result).Value);
        var list = await controller.Get(
            from: null, to: null, clientId: client.Id, search: null, sortBy: null, sortDir: null,
            page: 1, pageSize: 20, ct: CancellationToken.None);
        var listDto = Assert.Single(GetAnonymousProperty<IEnumerable<ContractDto>>(
            Assert.IsType<OkObjectResult>(list).Value!, "items"));

        foreach (var dto in new[] { detailDto, listDto })
        {
            Assert.Equal(7_000m, dto.ActiveIncomeInvoiceAmountTotal);
            Assert.Equal(20_000m, dto.InvoiceAmountTotal);
            Assert.Equal(5, dto.InvoiceIds.Count);
        }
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

    private static ContractsController CreateControllerForUser(
        PaymentContext db,
        int userId,
        IEmailService? emailService = null,
        IYandexDiskService? yandexDiskService = null,
        bool includeAdminRoleClaim = false)
        => new(db, new NoopFormRequirementsService(), emailService: emailService, yandexDiskService: yandexDiskService)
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
            yandexDiskService: yandexDiskService)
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
