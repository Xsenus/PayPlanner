using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Companies;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    private const string CashPrintOwnOrg = "CashPrintFixture-Org-A";
    private const string CashPrintForeignOrg = "CashPrintFixture-Org-B";
    private const string CashPrintOwnChief = "CashPrintFixtureChiefA A. A.";
    private const string CashPrintForeignChief = "CashPrintFixtureChiefB B. B.";

    [Theory]
    [InlineData(false)] // Контроль: глобальная компания совпадает с владельцем операции.
    [InlineData(true)]  // Регрессия: глобальная компания B недоступна сотруднику компании A.
    public async Task CashPrintSource_KnownMovementAndOrderAccountUseOwnCompany(bool foreignDefault)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres: false);
        var db = fixture.Db;
        CashPrintRequirePrivateSqlite(db);
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var controller = await CreateCashPrintSourceControllerAsync(db, seed, foreignDefault);
        var order = await SeedCashPrintBoundOrderAsync(db, seed, foreign: false);
        var before = await CaptureCashPrintSourceStateAsync(db);
        await CashPrintFreezeReadsAsync(db);

        var result = await controller.Print(order.Id, default);

        // Проверка отсутствия записи выполняется до ожидаемых регрессионных утверждений.
        await AssertCashPrintSourceUnchangedAsync(db, before);
        var html = CashPrintRequireHtml(result);
        Assert.Contains(order.Number, html);
        Assert.Equal(new[] { seed.Actor.FullName, seed.Actor.FullName, seed.Actor.FullName },
            new[] { CashPrintHiddenSlot(html, "word-cashier"), CashPrintSignerRow(html, "order-cashier"),
                CashPrintSignerRow(html, "cashier-sign") });
        // Обе компании имеют одинаковую настройку НДС; меняется только происхождение подписей.
        Assert.Equal("НДС 20,00 руб.", CashPrintHiddenSlot(html, "word-tax"));
        AssertOwnCashPrintCompany(html);
    }

    [Fact]
    public async Task CashPrintSource_ForeignBoundMovementRemainsNotFound()
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres: false);
        var db = fixture.Db;
        CashPrintRequirePrivateSqlite(db);
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var controller = await CreateCashPrintSourceControllerAsync(db, seed, foreignDefault: true);
        var order = await SeedCashPrintBoundOrderAsync(db, seed, foreign: true);
        var before = await CaptureCashPrintSourceStateAsync(db);
        await CashPrintFreezeReadsAsync(db);

        var result = await controller.Print(order.Id, default);

        await AssertCashPrintSourceUnchangedAsync(db, before);
        Assert.IsType<NotFoundResult>(result);
    }

    [Fact]
    public async Task CashPrintSource_ExplicitPaymentSellerUsesOwnCompanyWithoutCreatingOrder()
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres: false);
        var db = fixture.Db;
        CashPrintRequirePrivateSqlite(db);
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var controller = await CreateCashPrintSourceControllerAsync(db, seed, foreignDefault: true);
        // Владелец документа задан явно; никаких исторических догадок или снимков реквизитов.
        var payment = new Payment
        {
            Date = BankScopeDate,
            PlannedDate = BankScopeDate,
            Amount = 120m,
            PaidAmount = 120m,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            SellerCompanyId = seed.Company.Id,
            Description = "CashPrintFixture-ExplicitSeller",
            Notes = "",
            SystemNotes = "",
        };
        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        var paymentId = payment.Id;
        db.ChangeTracker.Clear();
        var persisted = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == paymentId);
        Assert.Equal(seed.Company.Id, persisted.SellerCompanyId);
        Assert.Null(persisted.SellerBranchId);
        Assert.Null(persisted.SellerSnapshotJson);
        Assert.Empty(await db.CashOrders.IgnoreQueryFilters().ToArrayAsync());
        var before = await CaptureCashPrintSourceStateAsync(db);
        await CashPrintFreezeReadsAsync(db);

        var result = await controller.PrintForPayment(paymentId, default);

        await AssertCashPrintSourceUnchangedAsync(db, before);
        Assert.Empty(await db.CashOrders.IgnoreQueryFilters().ToArrayAsync());
        var html = CashPrintRequireHtml(result);
        Assert.Contains($">{paymentId}<", html);
        AssertOwnCashPrintCompany(html);
    }

    [Theory]
    [InlineData("movement")]
    [InlineData("movement-with-other-seller")]
    [InlineData("order")]
    public async Task CashPrintSource_AccountOwnerWinsOverDocumentAndDefault(string source)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres: false);
        var db = fixture.Db;
        CashPrintRequirePrivateSqlite(db);
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var controller = await CreateCashPrintSourceControllerAsync(db, seed, foreignDefault: true);
        var order = await SeedCompanyCashOrderAsync(db, seed, foreign: false, paymentSource: false);
        Assert.NotNull(order.MoneyOperation?.MoneyAccountId);
        if (source == "order")
        {
            order.MoneyAccountId = order.MoneyOperation!.MoneyAccountId;
            order.CompanyId = seed.Company.Id;
            order.MoneyOperation = null;
            order.MoneyOperationId = null;
        }
        else
        {
            Assert.Null(order.CompanyId);
            Assert.Null(order.MoneyAccountId);
            if (source == "movement-with-other-seller")
            {
                order.Payment = new Payment
                {
                    Date = BankScopeDate,
                    PlannedDate = BankScopeDate,
                    Amount = order.Amount,
                    Type = PaymentType.Income,
                    Description = "CashPrintFixture-Unrelated",
                    SellerCompanyId = seed.Other.Id,
                    SellerSnapshotJson = SellerLegalEntityComposer.ToSnapshotJson(
                        new LegalEntity { Id = seed.Other.Id, ShortName = CashPrintForeignOrg }),
                };
            }
        }

        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureCashPrintSourceStateAsync(db);
        await CashPrintFreezeReadsAsync(db);
        var result = await controller.Print(order.Id, default);
        await AssertCashPrintSourceUnchangedAsync(db, before);
        AssertOwnCashPrintCompany(CashPrintRequireHtml(result));
    }

    [Theory]
    [InlineData("branch")]
    [InlineData("branch-signer")]
    [InlineData("snapshot")]
    [InlineData("frozen-no-current-id")]
    [InlineData("malformed-snapshot")]
    [InlineData("other-snapshot")]
    [InlineData("no-owner")]
    [InlineData("broken-registry")]
    [InlineData("forbidden")]
    public async Task CashPrintSource_PaymentRespectsCompanyBoundaryAndSavedSeller(string origin)
    {
        await using var fixture = await CreateModelDatabaseAsync(postgres: false);
        var db = fixture.Db;
        CashPrintRequirePrivateSqlite(db);
        var seed = await SeedAccountScopeAsync(db, admin: false);
        var controller = await CreateCashPrintSourceControllerAsync(db, seed, foreignDefault: true);
        var payment = new Payment
        {
            Date = BankScopeDate,
            PlannedDate = BankScopeDate,
            Amount = 120m,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Description = "CashPrintFixture-Document",
            SellerCompanyId = seed.Company.Id,
        };
        switch (origin)
        {
            case "branch":
            case "branch-signer":
                var branch = new CompanyBranch
                {
                    LegalEntityId = seed.Company.Id,
                    Name = "Synthetic branch",
                    SignerJson = """{"lastName":"CashPrintBranchLeader","firstName":"Alex","middleName":"Alan"}""",
                };
                db.CompanyBranches.Add(branch);
                await db.SaveChangesAsync();
                if (origin == "branch") payment.SellerCompanyId = null;
                else payment.Type = PaymentType.Expense;
                payment.SellerBranchId = branch.Id;
                break;
            case "snapshot":
            case "frozen-no-current-id":
            case "other-snapshot":
                var matching = origin != "other-snapshot";
                if (origin == "frozen-no-current-id") payment.SellerCompanyId = null;
                payment.SellerSnapshotJson = SellerLegalEntityComposer.ToSnapshotJson(new LegalEntity
                {
                    Id = matching ? seed.Company.Id : seed.Other.Id,
                    ShortName = matching ? "CashPrintFrozen-A" : CashPrintForeignOrg,
                });
                break;
            case "malformed-snapshot":
                payment.SellerSnapshotJson = "{";
                break;
            case "broken-registry":
                var registry = await db.SystemSettings.SingleAsync(item => item.Key == "legalEntities.mainCompanyIds");
                registry.Value = "invalid";
                payment.SellerCompanyId = null;
                break;
            case "no-owner":
                payment.SellerCompanyId = null;
                break;
            case "forbidden":
                payment.SellerCompanyId = seed.Other.Id;
                break;
        }

        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureCashPrintSourceStateAsync(db);
        await CashPrintFreezeReadsAsync(db);
        var result = await controller.PrintForPayment(payment.Id, default);
        await AssertCashPrintSourceUnchangedAsync(db, before);
        if (origin == "forbidden")
        {
            Assert.IsType<NotFoundResult>(result);
            return;
        }

        var html = CashPrintRequireHtml(result);
        Assert.DoesNotContain(CashPrintForeignChief, html);
        Assert.DoesNotContain(CashPrintForeignOrg, html);
        if (origin == "branch-signer")
        {
            Assert.Contains("CashPrintBranchLeader A. A.", html);
            Assert.Contains(CashPrintOwnOrg, html);
        }
        else if (origin is "snapshot" or "frozen-no-current-id")
        {
            Assert.Contains("CashPrintFrozen-A", html);
            Assert.DoesNotContain(CashPrintOwnOrg, html);
            Assert.Contains(CashPrintOwnChief, html);
        }
        else if (origin is "no-owner" or "broken-registry")
        {
            Assert.DoesNotContain(CashPrintOwnOrg, html);
        }
        else
        {
            AssertOwnCashPrintCompany(html);
        }
    }

    private static void CashPrintRequirePrivateSqlite(PaymentContext db)
    {
        Assert.True(db.Database.IsSqlite());
        Assert.Equal(":memory:", new SqliteConnectionStringBuilder(db.Database.GetDbConnection().ConnectionString).DataSource);
    }

    private static async Task<CashOrdersController> CreateCashPrintSourceControllerAsync(PaymentContext db,
        AccountScopeSeed seed, bool foreignDefault)
    {
        var own = await db.LegalEntities.SingleAsync(item => item.Id == seed.Company.Id);
        own.ShortName = CashPrintOwnOrg;
        own.ChiefAccountantJson = """{"lastName":"CashPrintFixtureChiefA","firstName":"Alpha","middleName":"Anchor"}""";
        own.VatWithoutVat = false;
        var foreign = await db.LegalEntities.SingleAsync(item => item.Id == seed.Other.Id);
        foreign.ShortName = CashPrintForeignOrg;
        foreign.ChiefAccountantJson = """{"lastName":"CashPrintFixtureChiefB","firstName":"Beta","middleName":"Bound"}""";
        foreign.VatWithoutVat = false;
        db.SystemSettings.Add(new SystemSetting
        {
            Key = "legalEntities.defaultMainCompanyId",
            Value = (foreignDefault ? seed.Other.Id : seed.Company.Id).ToString(CultureInfo.InvariantCulture),
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var controller = new CashOrdersController(db)
        {
            ControllerContext = CreateController(db, seed.Actor.Id, isAdminClaim: false).ControllerContext,
        };
        var access = await BankStatementImportAccess.ResolveAsync(db, controller.User, default);
        Assert.NotNull(access);
        Assert.False(access!.Visibility.IsAdmin);
        Assert.True(access.Visibility.SeesAll);
        Assert.True(access.Permission.CanView);
        Assert.Contains(seed.Company.Id, access.OwnCompanyIds);
        Assert.Contains(seed.Other.Id, access.OwnCompanyIds);
        Assert.Equal(new[] { seed.Company.Id }, access.AllowedCompanyIds);
        return controller;
    }

    private static async Task<CashOrder> SeedCashPrintBoundOrderAsync(PaymentContext db, AccountScopeSeed seed, bool foreign)
    {
        var order = await SeedCompanyCashOrderAsync(db, seed, foreign, paymentSource: false);
        var movement = Assert.IsType<MoneyOperation>(order.MoneyOperation);
        Assert.NotNull(movement.MoneyAccountId);
        var account = await db.MoneyAccounts.SingleAsync(item => item.Id == movement.MoneyAccountId.Value);
        var ownerId = foreign ? seed.Other.Id : seed.Company.Id;
        Assert.Equal(ownerId, account.CompanyId);
        Assert.Equal(MoneyOperationSource.Cash, account.Source);
        order.CompanyId = ownerId;
        order.MoneyAccountId = account.Id;
        order.CreatedByUserName = seed.Actor.FullName;
        movement.Currency = "RUB";
        movement.VatAmount = 20m;
        await db.SaveChangesAsync();
        var id = order.Id;
        var movementId = movement.Id;
        db.ChangeTracker.Clear();

        var persisted = await db.CashOrders.AsNoTracking().SingleAsync(item => item.Id == id);
        var persistedMovement = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == movementId);
        Assert.Equal(ownerId, persisted.CompanyId);
        Assert.Equal(account.Id, persisted.MoneyAccountId);
        Assert.Equal(movementId, persisted.MoneyOperationId);
        Assert.Equal(account.Id, persistedMovement.MoneyAccountId);
        Assert.Equal(MoneyOperationAccountingType.Fact, persistedMovement.AccountingType);
        Assert.Equal(MoneyOperationDirection.Income, persistedMovement.Direction);
        Assert.Equal(MoneyOperationSource.Cash, persistedMovement.Source);
        Assert.Equal(persisted.Amount, persistedMovement.Amount);
        Assert.Equal(20m, persistedMovement.VatAmount);
        Assert.Equal(seed.Actor.FullName, persisted.CreatedByUserName);
        return persisted;
    }

    private static async Task CashPrintFreezeReadsAsync(PaymentContext db)
    {
        // Только индивидуальная in-memory SQLite из штатной тестовой фабрики.
        CashPrintRequirePrivateSqlite(db);
        await db.Database.ExecuteSqlRawAsync("PRAGMA query_only = ON;");
        await AssertCashPrintReadOnlyAsync(db);
    }

    private static async Task AssertCashPrintReadOnlyAsync(PaymentContext db)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = "PRAGMA query_only;";
        Assert.Equal(1L, Convert.ToInt64(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture));
    }

    private static async Task AssertCashPrintSourceUnchangedAsync(PaymentContext db, string before)
    {
        await AssertCashPrintReadOnlyAsync(db);
        Assert.False(db.ChangeTracker.HasChanges());
        db.ChangeTracker.Clear();
        Assert.Equal(before, await CaptureCashPrintSourceStateAsync(db));
    }

    private static async Task<string> CaptureCashPrintSourceStateAsync(PaymentContext db) => JsonSerializer.Serialize(new
    {
        // Штатный снимок операций/счетов/платежей плюс поля происхождения печатной формы.
        Standard = await CaptureManualCompanyAsync(db),
        Orders = await db.CashOrders.IgnoreQueryFilters().AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new
            {
                item.Id,
                item.Number,
                item.Status,
                item.Date,
                item.Amount,
                item.Currency,
                item.CompanyId,
                item.MoneyAccountId,
                item.MoneyOperationId,
                item.PaymentId,
                item.CreatedByUserId,
                item.CreatedByUserName,
                item.UpdatedAt,
                item.UpdatedByUserId,
                item.UpdatedByUserName
            }).ToArrayAsync(),
        Movements = await db.MoneyOperations.IgnoreQueryFilters().AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new { item.Id, item.MoneyAccountId, item.Date, item.Amount, item.VatRate, item.VatAmount, item.Currency })
            .ToArrayAsync(),
        Payments = await db.Payments.IgnoreQueryFilters().AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new
            {
                item.Id,
                item.Status,
                item.Type,
                item.SellerCompanyId,
                item.SellerBranchId,
                item.SellerSnapshotJson,
                item.Date,
                item.Amount,
                item.PaidAmount
            }).ToArrayAsync(),
        Companies = await db.LegalEntities.IgnoreQueryFilters().AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new { item.Id, item.ShortName, item.ChiefAccountantJson, item.VatWithoutVat }).ToArrayAsync(),
        Defaults = await db.SystemSettings.AsNoTracking().OrderBy(item => item.Id)
            .Select(item => new { item.Id, item.Key, item.Value }).ToArrayAsync(),
        Access = await db.UserCompanyAccesses.AsNoTracking().OrderBy(item => item.UserId).ThenBy(item => item.LegalEntityId)
            .Select(item => new { item.UserId, item.LegalEntityId }).ToArrayAsync(),
    });

    private static string CashPrintRequireHtml(IActionResult action)
    {
        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.NotNull(content.Content);
        return content.Content!;
    }

    private static string CashPrintSingleSlot(string html, string pattern)
        => WebUtility.HtmlDecode(Assert.Single(Regex.Matches(html, pattern, RegexOptions.Singleline)
            .Cast<Match>()).Groups["value"].Value);

    private static string CashPrintHiddenSlot(string html, string slotClass)
        => CashPrintSingleSlot(html, $"""<span class="{Regex.Escape(slotClass)}">(?<value>[^<]*)</span>""");

    private static string CashPrintSignerRow(string html, string rowClass)
    {
        var rows = Regex.Matches(html,
            $"""<div class="sign-row {Regex.Escape(rowClass)}">(?<row>.*?)(?=<div class="sign-row |</section>)""",
            RegexOptions.Singleline);
        var row = Assert.Single(rows.Cast<Match>()).Groups["row"].Value;
        return CashPrintSingleSlot(row, """<span class="positioned-text">(?<value>[^<]*)</span>""");
    }

    private static void AssertOwnCashPrintCompany(string html)
    {
        // Проверяем три независимых места бухгалтерской подписи и обе части бланка.
        var chiefs = new[] { CashPrintHiddenSlot(html, "word-chief"), CashPrintSignerRow(html, "order-chief"),
            CashPrintSignerRow(html, "chief-sign") };
        var organizations = Regex.Matches(html, """<div class="org-line"><span>(?<value>[^<]*)</span></div>""")
            .Cast<Match>().Select(match => WebUtility.HtmlDecode(match.Groups["value"].Value)).ToArray();
        Assert.Equal(new[] { CashPrintOwnChief, CashPrintOwnChief, CashPrintOwnChief }, chiefs);
        Assert.Equal(new[] { CashPrintOwnOrg, CashPrintOwnOrg }, organizations);
        Assert.DoesNotContain(CashPrintForeignChief, html);
        Assert.DoesNotContain(CashPrintForeignOrg, html);
    }
}
