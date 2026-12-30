using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;
using Fixture = PayPlanner.Api.Tests.ActsSourceAvailabilityTests.Fixture;

namespace PayPlanner.Api.Tests;

public sealed class ActCorrectionSourceTests
{
    [Fact]
    public async Task CreateCorrection_RequiresCreateEvenForOwnAct()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Permission(RolePermissionCatalog.Acts).CanCreate = false;
        await RejectAsync<ForbidResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_RequiresVisibleOriginalEvenWithCreate()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Existing.ClientId = f.ForeignClient.Id;
        f.Existing.ResponsibleId = f.Other.Id;
        await RejectAsync<NotFoundResult>(f);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CreateCorrection_RejectsHiddenInvoiceOrMismatchedOwner(bool visibleButWrongOwner)
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Existing.InvoiceId = f.Invoice.Id;
        if (visibleButWrongOwner)
            f.Permission(RolePermissionCatalog.Accounts).ViewScope = DataVisibilityScope.All;
        else
            f.Existing.ClientId = f.ForeignClient.Id;
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CreateCorrection_RequiresUnambiguousCurrentInvoiceRepresentative(bool ambiguous)
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Permission(RolePermissionCatalog.Accounts).ViewScope = DataVisibilityScope.All;
        var sibling = new Payment
        {
            InvoiceId = f.Invoice.InvoiceId,
            DocumentKind = DocumentKind.Invoice,
            Account = "SYN-SIBLING",
            ClientId = ambiguous ? f.OwnClient.Id : f.ForeignClient.Id,
            Amount = 1m,
            Type = PaymentType.Income,
            Date = f.Invoice.Date
        };
        f.Db.Payments.Add(sibling);
        await f.Db.SaveChangesAsync();
        f.Existing.ClientId = f.ForeignClient.Id;
        f.Existing.InvoiceId = ambiguous ? f.Invoice.Id : sibling.Id;
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_DoesNotCopyDeletedManualOwner()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Db.Entry(f.OwnClient).Property("IsDeleted").CurrentValue = true;
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_DoesNotUseTheOriginalToBypassRevokedContractView()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        await LinkContractsAsync(f);
        f.Permission(RolePermissionCatalog.Contracts).CanView = false;
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_RejectsOneHiddenContractAmongVisibleLinks()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        // Allow reading the act, but do not let its owner or responsible grant access to both contracts.
        f.Permission(RolePermissionCatalog.Acts).ViewScope = DataVisibilityScope.All;
        f.Existing.ResponsibleId = f.Other.Id;
        f.Db.ClientContracts.Add(new ClientContract { ContractId = f.Contract.Id, ClientId = f.OwnClient.Id });
        await LinkContractsAsync(f);
        Assert.Equal(new[] { f.Contract.Id }, await VisibleContractIdsAsync(f));
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_RejectsNewlyHiddenInvoiceDespiteTrackedStandaloneAct()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        await f.Db.Acts.Where(act => act.Id == f.Existing.Id).ExecuteUpdateAsync(update => update
            .SetProperty(act => act.ClientId, f.ForeignClient.Id)
            .SetProperty(act => act.InvoiceId, f.Invoice.Id));
        Assert.Null(f.Existing.InvoiceId);
        Assert.Equal(EntityState.Unchanged, f.Db.Entry(f.Existing).State);
        await RejectAsync<NotFoundObjectResult>(f);
    }

    [Fact]
    public async Task CreateCorrection_StandaloneKeepsOwnerAndCopiesCurrentLineWithoutClientOrAccountsAccess()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Permission(RolePermissionCatalog.Acts).CanEdit = false;
        f.Permission(RolePermissionCatalog.Accounts).CanView = false;
        f.Permission(RolePermissionCatalog.Clients).CanView = false;
        f.Existing.ClientId = f.ForeignClient.Id;
        var line = AddLine(f);
        await f.Db.SaveChangesAsync();
        await f.Db.Set<ActLineItem>().Where(row => row.Id == line.Id)
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.Name, "Current line"));
        Assert.Equal("Original line", line.Name);
        f.Commands.Clear();

        var dto = await CreateAsync(f);
        // After the insert, the controller loads the new draft for the response.
        // Count only reads of the original, including eager loads through a JOIN.
        var beforeInsert = f.Commands.TakeWhile(sql => !sql.Contains("INSERT INTO \"Acts\"", StringComparison.Ordinal)).ToList();
        Assert.True(beforeInsert.Count < f.Commands.Count);
        Assert.Single(beforeInsert, sql => sql.Contains("\"ActLineItem\"", StringComparison.Ordinal));

        Assert.Null(dto.InvoiceId);
        Assert.Equal(f.ForeignClient.Id, dto.ClientId);
        Assert.Equal("Current line", Assert.Single(dto.LineItems).Name);
    }

    [Fact]
    public async Task CreateCorrection_CopiesAllContractsVisibleThroughOriginalWithoutCounterpartyEdit()
    {
        await using var f = await Fixture.CreateAsync();
        await IssueSellerAsync(f);
        f.Permission(RolePermissionCatalog.Acts).CanEdit = false;
        f.Permission(RolePermissionCatalog.Accounts).ViewScope = DataVisibilityScope.All;
        f.Permission(RolePermissionCatalog.Clients).CanView = false;
        f.Existing.InvoiceId = f.Invoice.Id;
        AddLine(f);
        var second = await LinkContractsAsync(f);
        var expected = new[] { f.Contract.Id, second.Id };
        Assert.Equal(expected, await VisibleContractIdsAsync(f));

        var dto = await CreateAsync(f);

        Assert.Equal(f.Invoice.Id, dto.InvoiceId);
        Assert.Equal(f.ForeignClient.Id, dto.ClientId);
        Assert.Equal("Original line", Assert.Single(dto.LineItems).Name);
        Assert.Equal(expected, await f.Db.ContractActs.Where(link => link.ActId == dto.Id)
            .OrderBy(link => link.ContractId).Select(link => link.ContractId).ToArrayAsync());
    }

    [Fact]
    public async Task CreateCorrection_DoesNotSubstituteTheDefaultSellerWhenTheSnapshotIsMissing()
    {
        await using var f = await Fixture.CreateAsync();
        Assert.Null(f.Existing.SellerCompanyId);
        Assert.True(string.IsNullOrWhiteSpace(f.Existing.SellerSnapshotJson));
        await RejectAsync<ConflictObjectResult>(f);
    }

    private static async Task IssueSellerAsync(Fixture f)
    {
        var seller = new LegalEntity { ShortName = "Original synthetic seller" };
        f.Db.LegalEntities.Add(seller);
        await f.Db.SaveChangesAsync();
        f.Existing.SellerCompanyId = seller.Id;
        f.Existing.SellerSnapshotJson = PayPlanner.Api.Services.Companies.SellerLegalEntityComposer.ToSnapshotJson(seller, imagesFrozen: true);
        await f.Db.SaveChangesAsync();
    }

    private static ActLineItem AddLine(Fixture f) => f.Db.Set<ActLineItem>().Add(new ActLineItem
    {
        ActId = f.Existing.Id,
        SourceKey = "manual-1",
        Name = "Original line",
        Quantity = 1m,
        Price = f.Existing.Amount
    }).Entity;

    private static async Task<Contract> LinkContractsAsync(Fixture f)
    {
        f.Existing.ClientId = f.ForeignClient.Id;
        var second = new Contract { Number = "SYN-SECOND", Date = f.Contract.Date, IsOpenEnded = true };
        f.Db.ClientContracts.Add(new ClientContract { ClientId = f.ForeignClient.Id, Contract = second });
        f.Db.ContractActs.AddRange(new ContractAct { ActId = f.Existing.Id, ContractId = f.Contract.Id },
            new ContractAct { ActId = f.Existing.Id, Contract = second });
        await f.Db.SaveChangesAsync();
        return second;
    }

    private static async Task<int[]> VisibleContractIdsAsync(Fixture f)
    {
        var visibility = await f.Db.ResolveDataVisibilityAsync(f.Controller.User, RolePermissionCatalog.Contracts, default);
        return await f.Db.Contracts.ApplyContractVisibility(visibility).OrderBy(row => row.Id).Select(row => row.Id).ToArrayAsync();
    }

    private static async Task<ActDto> CreateAsync(Fixture f)
    {
        var result = await f.Controller.CreateCorrection(f.Existing.Id, new CreateActCorrectionRequest { Reason = "Update" }, default);
        var dto = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(result.Result).Value);
        Assert.Equal(f.Existing.Id, dto.OriginalActId);
        Assert.Single(f.Notifications.Calls);
        return dto;
    }

    private static async Task RejectAsync<T>(Fixture f) where T : ActionResult
    {
        AddLine(f);
        await f.Db.SaveChangesAsync();
        // Snapshot on the same in-memory connection without clearing the controller's tracked source.
        await using var verifier = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(f.Db.Database.GetDbConnection()).Options);
        var before = await Fixture.CaptureAsync(verifier);
        f.Commands.Clear();

        var result = await f.Controller.CreateCorrection(f.Existing.Id, new CreateActCorrectionRequest { Reason = "Update" }, default);

        Assert.IsType<T>(result.Result);
        Assert.DoesNotContain(f.Commands, sql => sql.Contains("\"ActLineItem\"", StringComparison.Ordinal)
            || sql.Contains("\"InvoiceLineItems\"", StringComparison.Ordinal)
            || sql.Contains("\"SystemNotes\"", StringComparison.Ordinal)
            || sql.Contains("INSERT INTO \"Acts\"", StringComparison.Ordinal)
            || sql.Contains("INSERT INTO \"ContractActs\"", StringComparison.Ordinal));
        Assert.Empty(f.Notifications.Calls);
        Assert.Equal(before, await Fixture.CaptureAsync(verifier));
    }
}
