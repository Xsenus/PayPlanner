using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Tax;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaxRegisterDocumentAccessTests
{
    private static readonly DateTime OperationDay = new(2026, 3, 12);

    private sealed record Fixture(PaymentContext Db, LegalEntity Company, LegalEntity Other, User Actor) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Db.DisposeAsync();

        public TaxRegisterEntryRequest Request(int? documentId) => new()
        {
            LegalEntityId = Company.Id,
            Type = TaxRegisterTypes.Income,
            OperationDate = OperationDay,
            Amount = 125.50m,
            DocumentId = documentId,
            DocumentRef = "Документ № 42",
            Description = "Поступление",
        };

        public TaxRegisterController Controller(string identity = "current")
        {
            var claims = new List<Claim> { new(ClaimTypes.Role, "admin") };
            if (identity != "no-id")
                claims.Add(new Claim(ClaimTypes.NameIdentifier, (identity == "unknown" ? int.MaxValue : Actor.Id).ToString()));
            var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, identity == "anonymous" ? null : "TestAuth"));
            var action = new ActionContext(new DefaultHttpContext { User = principal }, new RouteData(),
                new ControllerActionDescriptor
                {
                    ActionName = nameof(TaxRegisterController.Create),
                    EndpointMetadata = [new AuthorizeAttribute { Policy = "Admin" }],
                });
            return new TaxRegisterController(Db, new TaxRegisterService(Db)) { ControllerContext = new ControllerContext(action) };
        }

        public async Task<Payment> AddDocumentAsync(DocumentKind kind, string seller)
        {
            var invoice = kind == DocumentKind.Invoice ? new Invoice { Number = "42", Date = OperationDay } : null;
            var document = new Payment
            {
                // The register points to the payment row. Its ID must not accidentally equal Invoice.Id.
                Id = 401,
                DocumentKind = kind,
                Invoice = invoice,
                Account = invoice?.Number,
                AccountDate = invoice?.Date,
                Type = PaymentType.Income,
                Status = PaymentStatus.Completed,
                Date = OperationDay,
                PlannedDate = OperationDay,
                Amount = 125.50m,
                PaidAmount = 125.50m,
                IsPaid = true,
                PaidDate = OperationDay,
                LegalEntityId = seller == "foreign" ? Company.Id : Other.Id,
                SellerCompanyId = seller switch
                {
                    "legacy" or "foreign-snapshot" => null,
                    "foreign" or "foreign-explicit" => Other.Id,
                    _ => Company.Id,
                },
                SellerSnapshotJson = seller switch
                {
                    "legacy" or "foreign-explicit" => SellerLegalEntityComposer.ToSnapshotJson(Company),
                    "frozen" => SellerLegalEntityComposer.ToSnapshotJson(Company, imagesFrozen: true, frozenAtUtc: OperationDay),
                    "foreign-snapshot" or "conflict" => SellerLegalEntityComposer.ToSnapshotJson(Other),
                    "malformed" => "{",
                    _ => null,
                },
            };
            Db.Payments.Add(document);
            await Db.SaveChangesAsync();
            if (invoice is not null) Assert.NotEqual(invoice.Id, document.Id);
            return document;
        }
    }

    private static async Task<Fixture> CreateAsync()
    {
        var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite("Data Source=:memory:").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        var company = new LegalEntity { ShortName = "Владелец регистра" };
        var other = new LegalEntity { ShortName = "Другая компания" };
        var admin = new User
        {
            FullName = "Администратор",
            Email = "tax-admin@example.test",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            Role = new Role { Name = "admin" },
        };
        db.LegalEntities.AddRange(company, other);
        db.Users.Add(admin);
        await db.SaveChangesAsync();
        // An old snapshot stays with the recorded company even if a different one is the default now.
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{company.Id},{other.Id}]" },
            new SystemSetting { Key = "legalEntities.defaultMainCompanyId", Value = other.Id.ToString() });
        await db.SaveChangesAsync();
        return new(db, company, other, admin);
    }

    private static TaxRegisterEntryDto Success(ActionResult<TaxRegisterEntryDto> outcome)
        => Assert.IsType<TaxRegisterEntryDto>(Assert.IsType<OkObjectResult>(outcome.Result).Value);

    private static void Rejected(ActionResult<TaxRegisterEntryDto> outcome)
    {
        var result = Assert.IsAssignableFrom<IStatusCodeActionResult>(outcome.Result);
        Assert.InRange(result.StatusCode ?? 0, 400, 499);
    }

    private static async Task AssertUnchangedDraftAsync(Fixture fixture, int id, int? documentId)
    {
        var draft = await fixture.Db.TaxRegisterEntries.AsNoTracking().SingleAsync();
        Assert.Equal(id, draft.Id);
        Assert.Equal(fixture.Company.Id, draft.LegalEntityId);
        Assert.Equal(documentId, draft.DocumentId);
        Assert.Equal("Документ № 42", draft.DocumentRef);
        Assert.Equal("Поступление", draft.Description);
        Assert.Equal(125.50m, draft.Amount);
        Assert.Equal(TaxRegisterStatuses.Draft, draft.Status);
        Assert.Null(draft.ApprovedAt);
        Assert.Null(draft.ApprovedByUserId);
        var created = await fixture.Db.TaxRegisterEvents.AsNoTracking().SingleAsync();
        Assert.Equal(id, created.TaxRegisterEntryId);
        Assert.Equal(TaxRegisterActions.Created, created.Action);
    }

    [Theory]
    [InlineData("current", true)]
    [InlineData("role", false)]
    [InlineData("approval", false)]
    [InlineData("inactive", false)]
    [InlineData("no-id", false)]
    [InlineData("unknown", false)]
    [InlineData("anonymous", false)]
    public async Task AdminFilter_RequiresCurrentApprovedAdministratorBeforeCallingAction(string change, bool allowed)
    {
        await using var fixture = await CreateAsync();
        var controller = fixture.Controller(change);
        var context = new ActionExecutingContext(controller.ControllerContext, [], new Dictionary<string, object?>(), controller);
        var db = fixture.Db;
        if (change == "role") await db.Roles.ExecuteUpdateAsync(set => set.SetProperty(row => row.Name, "accountant"));
        if (change == "approval") await db.Users.ExecuteUpdateAsync(set => set.SetProperty(row => row.IsApproved, false));
        if (change == "inactive") await db.Users.ExecuteUpdateAsync(set => set.SetProperty(row => row.IsActive, false));
        var invoked = false;

        await controller.OnActionExecutionAsync(context, async () =>
        {
            invoked = true;
            Success(await controller.Create(fixture.Request(null), default));
            return new ActionExecutedContext(context, [], controller);
        });

        Assert.Equal(allowed, invoked);
        if (allowed)
        {
            Assert.Null(context.Result);
            Assert.Equal(fixture.Actor.Id, (await db.TaxRegisterEntries.AsNoTracking().SingleAsync()).CreatedByUserId);
            Assert.Equal(fixture.Actor.Id, (await db.TaxRegisterEvents.AsNoTracking().SingleAsync()).UserId);
        }
        else
        {
            Assert.IsType<ForbidResult>(context.Result);
            Assert.False(await db.TaxRegisterEntries.AnyAsync());
            Assert.False(await db.TaxRegisterEvents.AnyAsync());
        }
    }

    [Theory]
    [InlineData(DocumentKind.Payment, "explicit")]
    [InlineData(DocumentKind.Invoice, "explicit")]
    [InlineData(DocumentKind.Invoice, "frozen")]
    [InlineData(DocumentKind.Invoice, "legacy")]
    [InlineData(DocumentKind.Payment, "legacy")]
    [InlineData(DocumentKind.Payment, "reference-only")]
    public async Task Entry_CreateEditApprovePreservesDocumentOrManualReference(DocumentKind kind, string seller)
    {
        await using var fixture = await CreateAsync();
        var document = seller == "reference-only" ? null : await fixture.AddDocumentAsync(kind, seller);
        var controller = fixture.Controller();
        var request = fixture.Request(document?.Id);
        var before = (document?.SellerCompanyId, document?.SellerSnapshotJson);

        var created = Success(await controller.Create(request, default));
        await AssertUnchangedDraftAsync(fixture, created.Id, document?.Id);
        request.Description = "Уточнено";
        var edited = Success(await controller.Update(created.Id, request, default));
        Assert.Equal(request.Description, edited.Description);
        var approved = Success(await controller.Approve(created.Id, default));

        Assert.Equal(TaxRegisterStatuses.Approved, approved.Status);
        Assert.Equal(document?.Id, created.DocumentId);
        Assert.Equal(document?.Id, edited.DocumentId);
        Assert.Equal(document?.Id, approved.DocumentId);
        var stored = await fixture.Db.TaxRegisterEntries.AsNoTracking().SingleAsync();
        Assert.Equal(document?.Id, stored.DocumentId);
        Assert.Equal(request.DocumentRef, stored.DocumentRef);
        Assert.Equal(request.Description, stored.Description);
        Assert.Equal(fixture.Actor.Id, stored.ApprovedByUserId);
        Assert.Equal(new[] { TaxRegisterActions.Created, TaxRegisterActions.Approved },
            await fixture.Db.TaxRegisterEvents.AsNoTracking().OrderBy(row => row.Id).Select(row => row.Action).ToArrayAsync());
        if (document is not null)
        {
            var original = await fixture.Db.Payments.AsNoTracking().SingleAsync();
            Assert.Equal(before, (original.SellerCompanyId, original.SellerSnapshotJson));
            Assert.Equal(125.50m, original.Amount);
        }
    }

    [Theory]
    [InlineData(DocumentKind.Payment, "foreign")]
    [InlineData(DocumentKind.Invoice, "foreign")]
    [InlineData(DocumentKind.Invoice, "foreign-snapshot")]
    [InlineData(DocumentKind.Invoice, "conflict")]
    [InlineData(DocumentKind.Payment, "foreign-explicit")]
    [InlineData(DocumentKind.Invoice, "malformed")]
    [InlineData(DocumentKind.Payment, "missing")]
    [InlineData(DocumentKind.Invoice, "invoice-id")]
    public async Task Entry_UnverifiedDocumentCannotBeAttachedOnCreateOrEdit(DocumentKind kind, string seller)
    {
        await using var fixture = await CreateAsync();
        var controller = fixture.Controller();
        var document = await fixture.AddDocumentAsync(kind, seller);
        var invalidId = seller switch
        {
            "missing" => int.MaxValue,
            "invoice-id" => document.InvoiceId!.Value,
            _ => document.Id,
        };
        var invalid = fixture.Request(invalidId);
        invalid.Description = "Неприменённая правка";

        Rejected(await controller.Create(invalid, default));
        Assert.False(await fixture.Db.TaxRegisterEntries.AnyAsync());
        Assert.False(await fixture.Db.TaxRegisterEvents.AnyAsync());

        var draft = Success(await controller.Create(fixture.Request(null), default));
        Rejected(await controller.Update(draft.Id, invalid, default));
        await AssertUnchangedDraftAsync(fixture, draft.Id, null);
    }

    [Theory]
    [InlineData(DocumentKind.Payment, "company")]
    [InlineData(DocumentKind.Invoice, "company")]
    [InlineData(DocumentKind.Invoice, "snapshot")]
    [InlineData(DocumentKind.Payment, "deleted")]
    public async Task Approve_RechecksDocumentEvenWithAnOlderTrackedPayment(DocumentKind kind, string change)
    {
        await using var fixture = await CreateAsync();
        var document = await fixture.AddDocumentAsync(kind, "explicit");
        var controller = fixture.Controller();
        var draft = Success(await controller.Create(fixture.Request(document.Id), default));
        var rows = fixture.Db.Payments.Where(item => item.Id == document.Id);
        var wrongCompany = SellerLegalEntityComposer.ToSnapshotJson(fixture.Other);
        var changed = change switch
        {
            "company" => await rows.ExecuteUpdateAsync(set => set.SetProperty(row => row.SellerCompanyId, fixture.Other.Id)),
            "snapshot" => await rows.ExecuteUpdateAsync(set => set.SetProperty(row => row.SellerSnapshotJson, wrongCompany)),
            _ => await rows.ExecuteUpdateAsync(set => set.SetProperty(row => EF.Property<bool>(row, "IsDeleted"), true)),
        };
        Assert.Equal(1, changed);
        Assert.Equal(fixture.Company.Id, document.SellerCompanyId);

        Rejected(await controller.Approve(draft.Id, default));

        await AssertUnchangedDraftAsync(fixture, draft.Id, document.Id);
        var book = await new TaxRegisterService(fixture.Db).BuildBookAsync(fixture.Company.Id, OperationDay.Year, default);
        Assert.Empty(book.Entries);
    }
}
