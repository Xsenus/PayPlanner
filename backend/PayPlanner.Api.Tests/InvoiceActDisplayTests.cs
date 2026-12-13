using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Companies;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class InvoicesControllerListTests
{
    [Theory]
    [InlineData("single-default", true)]
    [InlineData("multiple-sellers", false)]
    [InlineData("different-default", false)]
    [InlineData("different-snapshot", false)]
    [InlineData("different-client", false)]
    [InlineData("archived-seller", false)]
    [InlineData("invoice-has-snapshot", false)]
    [InlineData("no-acts-permission", false)]
    public async Task InvoiceActDisplay_RequiresDirectVisibleLinkAndUnambiguousLegacySeller(string scenario, bool visible)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedOwnershipBoundaryAsync(db, conflicting: false);
        seed.First.Type = seed.Second.Type = PaymentType.Income;
        seed.Second.DocumentKind = DocumentKind.Payment;
        seed.Second.Description = "unique-payment-search";
        if (scenario != "no-acts-permission")
            seed.FirstUser.Role!.Permissions.Add(new RolePermission
            {
                Section = RolePermissionCatalog.Acts,
                CanView = true,
                ViewScope = DataVisibilityScope.Own,
            });
        var seller = new LegalEntity { ShortName = "Own company" };
        var other = new LegalEntity { ShortName = "Other company" };
        if (scenario == "archived-seller") seller.ProfileStatus = CompanyProfileStatuses.Archived;
        db.LegalEntities.AddRange(seller, other);
        await db.SaveChangesAsync();

        db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.mainCompanyId", Value = seller.Id.ToString() });
        if (scenario == "multiple-sellers")
            db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{seller.Id},{other.Id}]" });
        if (scenario == "different-default")
            db.SystemSettings.Add(new SystemSetting { Key = "legalEntities.defaultMainCompanyId", Value = other.Id.ToString() });
        if (scenario == "invoice-has-snapshot") seed.First.SellerSnapshotJson = SellerLegalEntityComposer.ToSnapshotJson(other);

        var act = new Act
        {
            Number = "DIRECT-SIGNED",
            Date = seed.First.Date.AddMonths(4),
            Amount = 125m,
            InvoiceId = seed.First.Id,
            InvoiceNumber = seed.First.Account,
            ClientId = scenario == "different-client" ? null : seed.First.ClientId,
            SellerCompanyId = seller.Id,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            SellerSnapshotJson = SellerLegalEntityComposer.ToSnapshotJson(scenario == "different-snapshot" ? other : seller),
        };
        db.Acts.Add(act);
        if (visible)
        {
            for (var index = 0; index < 30; index++)
            {
                var child = CreatePayment(seed.First.Date.AddDays(index), 10m, "Another related payment");
                child.InvoiceId = seed.First.InvoiceId;
                child.ClientId = seed.First.ClientId;
                db.Payments.Add(child);
            }
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db);
        controller.ControllerContext.HttpContext.User = BoundaryPrincipal(seed.FirstUser);
        var registry = new AccountsController(db) { ControllerContext = controller.ControllerContext };
        var result = await registry.GetRegistry(null, null, null, "unique-payment-search", null, null, null);
        var row = Assert.Single(Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value).Items);
        var detail = Assert.IsType<InvoiceDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetById(seed.First.Id, CancellationToken.None)).Result).Value);
        if (visible)
        {
            Assert.Equal(act.Id, Assert.Single(row.Acts).Id);
            Assert.Equal(act.Id, Assert.Single(detail.Acts).Id);
            Assert.True(detail.Acts[0].InvoiceLinkReadOnly);
            Assert.Equal(act.Id, detail.ActId);
            var exact = await registry.GetRegistry(null, null, null, null, null, null, null, invoiceId: seed.First.Id, pageSize: 1);
            var exactRow = Assert.Single(Assert.IsType<AccountsPageResponse>(Assert.IsType<OkObjectResult>(exact.Result).Value).Items);
            Assert.Equal(31, exactRow.Payments.Count(payment => payment.DocumentKind == DocumentKind.Payment));
        }
        else
        {
            Assert.Empty(row.Acts);
            Assert.Empty(detail.Acts);
            Assert.Null(detail.ActId);
        }
        Assert.Empty(await db.Acts.ApplyInvoiceActOwnership(db.Payments).ToListAsync());
        Assert.False(db.ChangeTracker.HasChanges());
        Assert.Null((await db.Payments.AsNoTracking().SingleAsync(item => item.Id == seed.First.Id)).SellerCompanyId);
    }

    [Theory]
    [InlineData("omitted")]
    [InlineData("selected")]
    [InlineData("different-owner")]
    [InlineData("renumber")]
    [InlineData("sibling-link")]
    public async Task InvoiceActDisplay_UpdatePreservesFrozenLinkWithoutLockingOrdinaryActs(string scenario)
    {
        await using var db = await CreateContextAsync();
        var seed = await SeedOwnershipBoundaryAsync(db, conflicting: false);
        seed.First.Type = seed.Second.Type = PaymentType.Income;
        if (scenario != "sibling-link")
        {
            seed.Second.InvoiceId = null;
            seed.Second.DocumentKind = DocumentKind.Payment;
            seed.Second.Account = null;
        }
        var otherClient = await CreateClientAsync(db, "Unrelated customer");
        var seller = new LegalEntity { ShortName = "Historical seller" };
        db.LegalEntities.Add(seller);
        db.SystemSettings.Add(new SystemSetting { Key = "invoices.rules.maxActsPerInvoice", Value = "2" });
        await db.SaveChangesAsync();
        var originalLink = scenario == "sibling-link" ? seed.Second.Id : seed.First.Id;
        var frozen = new Act
        {
            Number = "FROZEN",
            Date = seed.First.Date,
            Amount = 750m,
            InvoiceId = originalLink,
            InvoiceNumber = seed.First.Account,
            ClientId = seed.First.ClientId,
            SellerCompanyId = seller.Id,
            SellerSnapshotJson = SellerLegalEntityComposer.ToSnapshotJson(seller),
            Status = ActStatus.Signed,
        };
        var editable = new Act
        {
            Number = "EDITABLE",
            Date = seed.First.Date,
            Amount = 250m,
            InvoiceId = seed.First.Id,
            InvoiceNumber = seed.First.Account,
            ClientId = seed.First.ClientId
        };
        var replacement = new Act { Number = "REPLACEMENT", Date = seed.First.Date, Amount = 400m, ClientId = seed.First.ClientId };
        db.Acts.AddRange(frozen, editable, replacement);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db);
        controller.ControllerContext.HttpContext.User = BoundaryPrincipal(seed.FirstUser);
        var request = new UpsertInvoiceRequest
        {
            Number = scenario == "renumber" ? "CHANGED" : seed.First.Account!,
            Date = seed.First.AccountDate!.Value,
            DueDate = seed.First.Date,
            Amount = seed.First.Amount,
            Type = seed.First.Type,
            Status = seed.First.Status,
            WorkflowStatus = seed.First.InvoiceWorkflowStatus,
            ClientId = scenario == "different-owner" ? otherClient.Id : seed.First.ClientId,
            ActIds = scenario switch
            {
                "omitted" => [replacement.Id],
                "selected" => [replacement.Id, frozen.Id],
                _ => [frozen.Id],
            },
        };
        var result = await controller.Update(seed.First.Id, request, CancellationToken.None);
        if (scenario is "omitted" or "selected")
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.Null((await db.Acts.AsNoTracking().SingleAsync(act => act.Id == editable.Id)).InvoiceId);
            Assert.Equal(seed.First.Id, (await db.Acts.AsNoTracking().SingleAsync(act => act.Id == replacement.Id)).InvoiceId);
        }
        else
        {
            Assert.IsType<ConflictObjectResult>(result.Result);
            Assert.Equal(seed.First.Id, (await db.Acts.AsNoTracking().SingleAsync(act => act.Id == editable.Id)).InvoiceId);
            Assert.Null((await db.Acts.AsNoTracking().SingleAsync(act => act.Id == replacement.Id)).InvoiceId);
        }
        var stored = await db.Acts.AsNoTracking().SingleAsync(act => act.Id == frozen.Id);
        Assert.Equal(originalLink, stored.InvoiceId);
        Assert.Equal(frozen.ClientId, stored.ClientId);
        Assert.Equal(frozen.InvoiceNumber, stored.InvoiceNumber);
        Assert.Equal(frozen.SellerSnapshotJson, stored.SellerSnapshotJson);
        Assert.Equal(frozen.UpdatedAt, stored.UpdatedAt);
        Assert.Equal(seed.First.ClientId, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == seed.First.Id)).ClientId);
    }
}
