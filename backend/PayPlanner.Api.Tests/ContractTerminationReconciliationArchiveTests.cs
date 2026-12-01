using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationArchiveTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SavesReviewedVersionAndPreservesItsPdfAfterSourceChanges(bool postgres)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int actorId = 501;
        const int secondActorId = 601;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, secondActorId);
        var company = new LegalEntity { ShortName = "Фирма для сверки" };
        var client = new Client { Name = "Контрагент <тест>", IsActive = true };
        db.AddRange(company, client);
        await db.SaveChangesAsync();
        db.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = company.Id.ToString() });
        var date = new DateOnly(2026, 5, 28);
        var contract = new Contract
        {
            Number = "ТЕСТ-СВЕРКА-АРХИВ",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        var anotherContract = new Contract
        {
            Number = "ДРУГОЙ-ДОГОВОР",
            Date = contract.Date,
            Status = ContractStatus.Concluded,
            SellerCompanyId = company.Id,
            ClientContracts = { new() { ClientId = client.Id } },
        };
        db.AddRange(contract, anotherContract);
        await db.SaveChangesAsync();

        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date.ToDateTime(TimeOnly.MinValue),
            Terms = "Соглашение о расторжении",
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        };
        var invoice = new Payment
        {
            Date = contract.Date,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            Invoice = new Invoice { Number = "531", Date = contract.Date },
            Account = "531",
            Amount = 100m,
            ContractId = contract.Id,
            SellerCompanyId = company.Id,
            ClientId = client.Id,
        };
        db.AddRange(draft, invoice);
        await db.SaveChangesAsync();
        var controller = Controller(actorId);
        var renderer = new RecordingPdf();
        var preview = await ReadPreview();
        Assert.NotNull(preview.ReviewVersion);
        var request = new SaveContractTerminationReconciliationVersionRequest(draft.Id, draft.Version, date, preview.ReviewVersion, true);

        Assert.IsType<BadRequestObjectResult>((await Save(request with { Reviewed = false })).Result);
        Assert.IsType<ConflictObjectResult>((await Save(request with { DraftVersion = Guid.NewGuid() })).Result);
        Assert.IsType<ConflictObjectResult>((await Controller(secondActorId)
            .SaveTerminationReconciliationVersion(contract.Id, request, renderer, default)).Result);
        await ChangeInvoice(110m);
        Assert.IsType<ConflictObjectResult>((await Save(request)).Result);
        Assert.Empty(renderer.Html);
        Assert.Empty(await db.ContractTerminationReconciliationVersions.ToArrayAsync());

        preview = await ReadPreview();
        request = request with { ReviewVersion = preview.ReviewVersion };
        renderer.AfterRender = () => ChangeInvoice(120m);
        Assert.IsType<ConflictObjectResult>((await Save(request)).Result);
        Assert.Single(renderer.Html);
        Assert.Empty(await db.ContractTerminationReconciliationVersions.ToArrayAsync());
        renderer.AfterRender = null;

        preview = await ReadPreview();
        request = request with { ReviewVersion = preview.ReviewVersion };
        renderer.Valid = false;
        var unavailable = Assert.IsType<ObjectResult>((await Save(request)).Result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, unavailable.StatusCode);
        Assert.Empty(await db.ContractTerminationReconciliationVersions.ToArrayAsync());
        renderer.Valid = true;
        var first = Assert.IsType<ContractTerminationReconciliationVersionDto>(Assert.IsType<OkObjectResult>((await Save(request)).Result).Value);
        Assert.Contains("Контрагент &lt;тест&gt;", renderer.Html[^1]);
        Assert.Contains("Задолженность клиента на 28.05.2026: 120,00", renderer.Html[^1]);
        var initialBytes = renderer.LastProduced;
        var replay = Assert.IsType<ContractTerminationReconciliationVersionDto>(Assert.IsType<OkObjectResult>((await Save(request)).Result).Value);
        Assert.Equal(first, replay);
        Assert.Equal(3, renderer.Html.Count);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERMINATION_ACT_VERSION_SAVED").ToArrayAsync());

        var originalRows = preview.Rows.ToArray();
        await ChangeInvoice(150m);
        preview = await ReadPreview();
        var second = Assert.IsType<ContractTerminationReconciliationVersionDto>(Assert.IsType<OkObjectResult>(
            (await Save(request with { ReviewVersion = preview.ReviewVersion })).Result).Value);
        Assert.NotEqual(first.Id, second.Id);
        Assert.NotEqual(initialBytes, renderer.LastProduced);
        var versions = Assert.IsType<ContractTerminationReconciliationVersionsDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetTerminationReconciliationVersions(contract.Id, draft.Id, default)).Result).Value);
        Assert.Equal(2, versions.Items.Count);
        Assert.Contains(versions.Items, item => item.Id == first.Id);
        Assert.Contains(versions.Items, item => item.Id == second.Id);
        var downloaded = Assert.IsType<FileContentResult>(
            await controller.DownloadTerminationReconciliationVersion(contract.Id, first.Id, draft.Id, default));
        Assert.Equal("application/pdf", downloaded.ContentType);
        Assert.Equal(initialBytes, downloaded.FileContents);
        Assert.IsType<NotFoundResult>(await controller.DownloadTerminationReconciliationVersion(anotherContract.Id, first.Id, draft.Id, default));
        Assert.IsType<NotFoundResult>(await controller.DownloadTerminationReconciliationVersion(contract.Id, first.Id, Guid.NewGuid(), default));

        var snapshot = Assert.IsType<ContractTerminationReconciliationDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, draft.Id, default)).Result).Value);
        Assert.Equal(originalRows, snapshot.Rows.ToArray());
        Assert.Equal(120m, snapshot.Charged);
        Assert.Null(snapshot.ReviewVersion);
        Assert.IsType<NotFoundResult>(
            (await controller.GetTerminationReconciliationVersionSnapshot(anotherContract.Id, first.Id, draft.Id, default)).Result);
        Assert.IsType<NotFoundResult>(
            (await controller.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, Guid.NewGuid(), default)).Result);

        var reviewerRole = new Role { Name = "archive-reviewer" };
        var staff = new User
        {
            Email = "archive-reviewer@example.test",
            FullName = "Редактор договора",
            PasswordHash = "test",
            IsEmployee = true,
            IsActive = true,
            IsApproved = true,
            Role = reviewerRole,
        };
        foreach (var section in new[] { RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Acts,
                     RolePermissionCatalog.Payments, RolePermissionCatalog.Clients })
            reviewerRole.Permissions.Add(new() { Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        db.Add(staff);
        await db.SaveChangesAsync();
        var staffController = Controller(staff.Id);
        Assert.IsType<NotFoundResult>(await staffController.DownloadTerminationReconciliationVersion(contract.Id, first.Id, draft.Id, default));
        Assert.IsType<NotFoundResult>(
            (await staffController.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, draft.Id, default)).Result);
        var access = new UserCompanyAccess { UserId = staff.Id, LegalEntityId = company.Id };
        db.Add(access);
        await db.SaveChangesAsync();
        var permitted = Assert.IsType<FileContentResult>(
            await staffController.DownloadTerminationReconciliationVersion(contract.Id, first.Id, draft.Id, default));
        Assert.Equal(initialBytes, permitted.FileContents);
        Assert.IsType<OkObjectResult>(
            (await staffController.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, draft.Id, default)).Result);
        db.Remove(access);
        await db.SaveChangesAsync();
        Assert.IsType<NotFoundResult>(await staffController.DownloadTerminationReconciliationVersion(contract.Id, first.Id, draft.Id, default));
        Assert.IsType<NotFoundResult>(
            (await staffController.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, draft.Id, default)).Result);

        var stored = await db.ContractTerminationReconciliationVersions.SingleAsync(version => version.Id == first.Id);
        stored.SnapshotJson = await db.ContractTerminationReconciliationVersions.Where(version => version.Id == second.Id)
            .Select(version => version.SnapshotJson).SingleAsync();
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>(
            (await controller.GetTerminationReconciliationVersionSnapshot(contract.Id, first.Id, draft.Id, default)).Result);

        async Task ChangeInvoice(decimal amount)
        {
            var current = (await db.Payments.FindAsync(invoice.Id))!;
            current.Amount = amount;
            await db.SaveChangesAsync();
        }

        async Task<ContractTerminationReconciliationDto> ReadPreview()
            => Assert.IsType<ContractTerminationReconciliationDto>(Assert.IsType<OkObjectResult>(
                (await controller.GetTerminationReconciliation(contract.Id, date, default)).Result).Value);

        Task<ActionResult<ContractTerminationReconciliationVersionDto>> Save(SaveContractTerminationReconciliationVersionRequest selection)
            => controller.SaveTerminationReconciliationVersion(contract.Id, selection, renderer, default);

        ContractsController Controller(int userId)
            => new(db, new FormRequirementsService(db))
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        User = new ClaimsPrincipal(new ClaimsIdentity(
                            [new Claim(ClaimTypes.NameIdentifier, userId.ToString())], "test")),
                    },
                },
            };
    }

    private sealed class RecordingPdf : IInvoiceDocumentPdfService
    {
        public List<string> Html { get; } = [];
        public Func<Task>? AfterRender { get; set; }
        public bool Valid { get; set; } = true;
        public byte[] LastProduced { get; private set; } = [];

        public async Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Html.Add(html);
            if (AfterRender is not null) await AfterRender();
            LastProduced = Valid ? "%PDF-1.4 "u8.ToArray().Concat([(byte)Html.Count]).ToArray() : "error"u8.ToArray();
            return LastProduced;
        }
    }
}
