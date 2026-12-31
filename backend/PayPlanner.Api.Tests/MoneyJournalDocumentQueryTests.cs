using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    [Theory]
    [InlineData(null, 2)]
    [InlineData("contract title", 3)]
    public void MoneyJournal_PostgreSqlDoesNotRepeatDocumentScopesPerField(string? search, int contractScopes)
    {
        using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=127.0.0.1;Database=offline").Options);
        var own = new DataVisibilityAccess(1, false, RolePermissionCatalog.Contracts, DataVisibilityScope.Own, [1]);
        // Trace each scoped source in the generated SQL without depending on table aliases or opening a connection.
        var sources = new MoneyJournalQuerySources(db.MoneyOperations, db.Payments,
            db.MoneyOperations.Where(row => row.Purpose != "scope-invoice-marker"), false,
            db.Contracts.ApplyContractVisibility(own).Where(row => row.Number != "scope-contract-marker"),
            db.Acts.ApplyActVisibility(own with { Section = RolePermissionCatalog.Acts }).Where(row => row.Number != "scope-act-marker"));
        var sql = new MoneyJournalQuery(db, sources).Build(null, null, null, null, null, null, null, null, search).ToQueryString();

        // Search covers every linked payment of an authorized invoice, including non-header contracts.
        Assert.Equal(1, sql.Split("scope-invoice-marker").Length - 1);
        Assert.Equal(contractScopes, sql.Split("scope-contract-marker").Length - 1);
        Assert.Equal(2, sql.Split("scope-act-marker").Length - 1);
        Assert.Equal(System.Data.ConnectionState.Closed, db.Database.GetDbConnection().State);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MoneyJournal_RanksReadableActsOnceAndRevokingInvoiceHidesContractSearchTotals(bool postgres)
    {
        await using var fixture = await CreateAccountSessionsFixtureAsync(postgres, admin: false);
        await using var db = fixture.Open();
        var seed = fixture.Seed;
        var invoice = await PrepareInvoiceScopeAsync(db, seed, "hidden-header");
        invoice.Operation.LinkedInvoiceId = invoice.Header.InvoiceId;
        invoice.Header.Contract = new Contract
        {
            Number = "RANK-1",
            Title = "Visible Contract",
            Date = BankScopeDate,
            SellerCompanyId = seed.Company.Id
        };
        var accounts = await db.RolePermissions.SingleAsync(row =>
            row.RoleId == seed.Actor.RoleId && row.Section == RolePermissionCatalog.Accounts);
        accounts.ViewScope = DataVisibilityScope.All;
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = seed.Actor.RoleId, Section = RolePermissionCatalog.Contracts, CanView = true, ViewScope = DataVisibilityScope.All },
            new RolePermission { RoleId = seed.Actor.RoleId, Section = RolePermissionCatalog.Acts, CanView = true, ViewScope = DataVisibilityScope.Own });
        Act Document(string number, int days, ActStatus status, int? responsible) => new()
        {
            Number = number,
            Date = BankScopeDate.AddDays(days),
            Status = status,
            Invoice = invoice.Header,
            ResponsibleId = responsible,
            SellerCompanyId = seed.Company.Id,
            Amount = 10m
        };
        var signed = Document("signed", 2, ActStatus.Signed, seed.Actor.Id);
        db.Acts.AddRange(signed,
            Document("earlier", 1, ActStatus.Signed, seed.Actor.Id),
            Document("unsigned", 3, ActStatus.Created, seed.Actor.Id),
            Document("hidden", 4, ActStatus.Signed, null),
            Document("terminated", 5, ActStatus.Terminated, seed.Actor.Id));
        await db.SaveChangesAsync();

        async Task<MoneyOperationsPageResponse> SearchAsync()
        {
            var result = await CreateController(db, seed.Actor.Id, isAdminClaim: false)
                .GetPaged(null, null, null, null, null, search: "visible contract");
            return result.Value ?? Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(result.Result).Value);
        }

        var page = await SearchAsync();
        var row = Assert.Single(page.Items);
        Assert.Equal(1, page.Total);
        Assert.Equal(10m, page.Summary.Income);
        Assert.Equal(signed.Id, row.LinkedActId);
        Assert.Equal(signed.Number, row.LinkedActNumber);
        Assert.Equal(signed.Date, row.LinkedActDate);
        Assert.Equal("RANK-1", row.LinkedContractNumber);

        accounts.ViewScope = DataVisibilityScope.Own;
        await db.SaveChangesAsync();
        var denied = await SearchAsync();
        Assert.Empty(denied.Items);
        Assert.Equal(0, denied.Total);
        Assert.Equal(0m, denied.Summary.Income);
        Assert.Equal(0m, denied.Summary.EndBalance);
    }
}
