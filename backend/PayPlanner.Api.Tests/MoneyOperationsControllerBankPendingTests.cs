using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests
{
    [Fact]
    public async Task BankPending_ReturnsOldestFiveVisibleImportsAndRefillsAfterClaimAndSeen()
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var account = await db.MoneyAccounts.SingleAsync(item => item.Id == seed.Batch.MoneyAccountId);
        var otherId = await db.Users.Where(item => item.Email == "scope-other@example.test").Select(item => item.Id).SingleAsync();
        for (var index = 0; index < 5; index++)
        {
            var hidden = BuildScopeBatch($"hidden-{index}", account, otherId);
            CompletePendingBankImport(hidden, BankScopeDate.AddMinutes(-10));
            db.BankStatementImportBatches.Add(hidden);
        }
        var imports = new[] { 4, 2, 0, 3, -1, 1 }.ToDictionary(offset => offset, offset =>
        {
            var batch = BuildScopeBatch($"visible-{offset}", account, seed.ActorId);
            CompletePendingBankImport(batch, BankScopeDate.AddMinutes(offset));
            return batch;
        });
        imports[-1].Status = BankStatementImportBatchStatus.AppliedWithErrors;
        db.BankStatementImportBatches.AddRange(imports.Values);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureBankScopeStateAsync(db);
        var controller = CreateController(db, seed.ActorId, isAdminClaim: false);
        var first = imports[-1].Id;
        var expected = new[] { first, seed.Batch.Id, imports[0].Id, imports[1].Id, imports[2].Id };
        Assert.Equal(expected, PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        Assert.Equal(expected, PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        Assert.Empty(await db.UserSettings.ToListAsync());

        var claim = PendingOk(await controller.ClaimBankStatementImport(first));
        var next = new[] { seed.Batch.Id, imports[0].Id, imports[1].Id, imports[2].Id, imports[3].Id };
        Assert.Equal(next, PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        var second = PendingOk(await controller.ClaimBankStatementImport(seed.Batch.Id));
        AssertPendingStatus(409, await controller.MarkBankStatementImportSeen(seed.Batch.Id, PendingSeen(claim)));
        Assert.True(PendingOk(await controller.MarkBankStatementImportSeen(first, PendingSeen(claim))).Seen);
        Assert.True(PendingOk(await controller.MarkBankStatementImportSeen(seed.Batch.Id, PendingSeen(second))).Seen);
        Assert.Equal(Enumerable.Range(0, 5).Select(offset => imports[offset].Id).ToArray(),
            PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
        Assert.Empty(await db.UserNotifications.ToListAsync());
        Assert.Empty(await db.NotificationDeliveries.ToListAsync());
    }

    [Fact]
    public async Task BankPending_ExcludesManualReprocessedUnfinishedAndRolledBackImportsFromEveryEndpoint()
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var account = await db.MoneyAccounts.SingleAsync(item => item.Id == seed.Batch.MoneyAccountId);
        BankStatementImportBatch AddExcluded(string label)
        {
            var batch = BuildScopeBatch(label, account, seed.ActorId);
            CompletePendingBankImport(batch, BankScopeDate);
            db.BankStatementImportBatches.Add(batch);
            return batch;
        }
        AddExcluded("file").Source = BankStatementImportSources.File;
        AddExcluded("manual-source").Source = BankStatementImportSources.ManualBank;
        AddExcluded("manual-trigger").Trigger = BankStatementImportTriggers.Manual;
        AddExcluded("reprocess").ParentBatchId = seed.Batch.Id;
        AddExcluded("unfinished").CompletedAt = null;
        var unfinished = AddExcluded("unfinished-errors");
        unfinished.Status = BankStatementImportBatchStatus.AppliedWithErrors;
        unfinished.CompletedAt = null;
        AddExcluded("loading").Status = BankStatementImportBatchStatus.Loading;
        AddExcluded("rolled-back").Status = BankStatementImportBatchStatus.RolledBack;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureBankScopeStateAsync(db);
        var controller = CreateController(db, seed.ActorId, isAdminClaim: false);
        Assert.Equal(new[] { seed.Batch.Id }, PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        var excluded = await db.BankStatementImportBatches.Where(item => item.Id != seed.Batch.Id).Select(item => item.Id).ToListAsync();
        foreach (var id in excluded.Append(int.MaxValue))
        {
            AssertPendingStatus(404, await controller.ClaimBankStatementImport(id));
            AssertPendingStatus(404, await controller.MarkBankStatementImportSeen(id, new() { ClaimId = Guid.NewGuid().ToString("N") }));
        }
        Assert.Empty(await db.UserSettings.ToListAsync());
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
    }

    [Fact]
    public async Task BankPending_TwoSessionsShareOneClaimAndRepeatedAcknowledgmentButOtherReaderIsIndependent()
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var id = seed.Batch.Id;
        var other = await db.Users.SingleAsync(item => item.Email == "scope-other@example.test");
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = other.RoleId,
            Section = RolePermissionCatalog.Payments,
            CanView = true,
            ViewScope = DataVisibilityScope.All,
        });
        db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = other.Id, LegalEntityId = seed.Batch.CompanyId!.Value });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await CaptureBankScopeStateAsync(db);
        await using var secondDb = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(db.Database.GetDbConnection()).Options);
        var first = CreateController(db, seed.ActorId, isAdminClaim: false);
        var second = CreateController(secondDb, seed.ActorId, isAdminClaim: false);
        var peer = CreateController(db, other.Id, isAdminClaim: false);
        Assert.Equal(new[] { id }, PendingOk(await first.GetPendingBankStatementImports()).BatchIds);
        Assert.Equal(new[] { id }, PendingOk(await second.GetPendingBankStatementImports()).BatchIds);
        var start = DateTime.UtcNow;
        var claim = PendingOk(await first.ClaimBankStatementImport(id));
        Assert.True(Guid.TryParseExact(claim.ClaimId, "N", out _));
        Assert.Equal(DateTimeKind.Utc, claim.ExpiresAt.Kind);
        Assert.InRange(claim.ExpiresAt, start.AddSeconds(119), DateTime.UtcNow.AddSeconds(121));
        AssertPendingStatus(409, await second.ClaimBankStatementImport(id));
        Assert.Empty(PendingOk(await second.GetPendingBankStatementImports()).BatchIds);
        Assert.Equal(new[] { id }, PendingOk(await peer.GetPendingBankStatementImports()).BatchIds);
        var peerClaim = PendingOk(await peer.ClaimBankStatementImport(id));
        Assert.NotEqual(claim.ClaimId, peerClaim.ClaimId);
        AssertPendingStatus(409, await peer.MarkBankStatementImportSeen(id, PendingSeen(claim)));
        Assert.True(PendingOk(await first.MarkBankStatementImportSeen(id, PendingSeen(claim))).Seen);
        Assert.True(PendingOk(await second.MarkBankStatementImportSeen(id, PendingSeen(claim))).Seen);
        AssertPendingStatus(409, await second.MarkBankStatementImportSeen(id, PendingSeen(peerClaim)));
        AssertPendingStatus(409, await second.ClaimBankStatementImport(id));
        Assert.True(PendingOk(await peer.MarkBankStatementImportSeen(id, PendingSeen(peerClaim))).Seen);
        Assert.Empty(PendingOk(await first.GetPendingBankStatementImports()).BatchIds);
        Assert.Empty(PendingOk(await peer.GetPendingBankStatementImports()).BatchIds);
        var readers = await db.UserSettings.Where(item => item.Key == $"money.bankStatement.pending.{id}")
            .OrderBy(item => item.UserId).Select(item => item.UserId).ToArrayAsync();
        Assert.Equal(new[] { seed.ActorId, other.Id }.OrderBy(value => value).ToArray(), readers);
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
    }

    [Fact]
    public async Task BankPending_ExpiredClaimReappearsAndOldTokenCannotAcknowledgeReplacement()
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var id = seed.Batch.Id;
        var before = await CaptureBankScopeStateAsync(db);
        var first = CreateController(db, seed.ActorId, isAdminClaim: false);
        var second = CreateController(db, seed.ActorId, isAdminClaim: false);
        var old = PendingOk(await first.ClaimBankStatementImport(id));
        foreach (var token in new[] { "", "invalid", Guid.NewGuid().ToString("D") })
            AssertPendingStatus(400, await first.MarkBankStatementImportSeen(id, new() { ClaimId = token }));
        db.ChangeTracker.Clear();
        var marker = db.UserSettings.Where(item => item.UserId == seed.ActorId && item.Key == $"money.bankStatement.pending.{id}");
        var expiredAt = DateTime.UtcNow.AddMinutes(-3);
        Assert.Equal(1, await marker.ExecuteUpdateAsync(update => update.SetProperty(item => item.UpdatedAt, expiredAt)));
        AssertPendingStatus(409, await first.MarkBankStatementImportSeen(id, PendingSeen(old)));
        Assert.Equal(new[] { id }, PendingOk(await second.GetPendingBankStatementImports()).BatchIds);
        var replacement = PendingOk(await second.ClaimBankStatementImport(id));
        Assert.NotEqual(old.ClaimId, replacement.ClaimId);
        AssertPendingStatus(409, await first.MarkBankStatementImportSeen(id, PendingSeen(old)));
        Assert.True(PendingOk(await second.MarkBankStatementImportSeen(id, PendingSeen(replacement))).Seen);
        Assert.Equal(1, await marker.ExecuteUpdateAsync(update => update.SetProperty(item => item.UpdatedAt, expiredAt)));
        Assert.Empty(PendingOk(await first.GetPendingBankStatementImports()).BatchIds);
        AssertPendingStatus(409, await first.ClaimBankStatementImport(id));
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
    }

    [Theory]
    [InlineData("view")]
    [InlineData("company")]
    public async Task BankPending_RechecksAccessBeforeEveryActionIncludingAcknowledgment(string restriction)
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var id = seed.Batch.Id;
        var foreign = await db.LegalEntities.SingleAsync(item => item.ShortName == "Чужая компания");
        db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = seed.ActorId, LegalEntityId = foreign.Id });
        await db.SaveChangesAsync();
        var before = await CaptureBankScopeStateAsync(db);
        var claim = PendingOk(await CreateController(db, seed.ActorId, isAdminClaim: false).ClaimBankStatementImport(id));
        var marker = await db.UserSettings.AsNoTracking().SingleAsync();
        db.ChangeTracker.Clear();
        if (restriction == "view")
            (await db.RolePermissions.SingleAsync(item => item.Section == RolePermissionCatalog.Payments)).CanView = false;
        else
            db.UserCompanyAccesses.Remove(await db.UserCompanyAccesses.SingleAsync(item =>
                item.UserId == seed.ActorId && item.LegalEntityId == seed.Batch.CompanyId));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var controller = CreateController(db, seed.ActorId, isAdminClaim: true);
        var pending = await controller.GetPendingBankStatementImports();
        var retry = await controller.ClaimBankStatementImport(id);
        var seen = await controller.MarkBankStatementImportSeen(id, PendingSeen(claim));
        if (restriction == "view")
        {
            Assert.IsType<ForbidResult>(pending.Result);
            Assert.IsType<ForbidResult>(retry.Result);
            Assert.IsType<ForbidResult>(seen.Result);
        }
        else
        {
            Assert.Empty(PendingOk(pending).BatchIds);
            AssertPendingStatus(404, retry);
            AssertPendingStatus(404, seen);
        }
        var stored = await db.UserSettings.AsNoTracking().SingleAsync();
        Assert.Equal((marker.Value, marker.UpdatedAt), (stored.Value, stored.UpdatedAt));
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
    }

    [Theory]
    [InlineData("foreign-company")]
    [InlineData("foreign-account")]
    [InlineData("foreign-raw")]
    [InlineData("mixed-responsible")]
    [InlineData("second-account-raw")]
    [InlineData("admin-unknown")]
    public async Task BankPending_RejectsInaccessiblePackageWithoutCreatingMarker(string boundary)
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db, boundary);
        var before = await CaptureBankScopeStateAsync(db);
        var controller = CreateController(db, seed.ActorId, isAdminClaim: true);
        Assert.Empty(PendingOk(await controller.GetPendingBankStatementImports()).BatchIds);
        AssertPendingStatus(404, await controller.ClaimBankStatementImport(seed.Batch.Id));
        AssertPendingStatus(404, await controller.MarkBankStatementImportSeen(seed.Batch.Id, new() { ClaimId = Guid.NewGuid().ToString("N") }));
        Assert.Empty(await db.UserSettings.ToListAsync());
        Assert.Equal(before, await CaptureBankScopeStateAsync(db));
    }

    [Fact]
    public async Task BankPending_UserSettingsCannotReadInitializeOrOverwriteServerMarkerEvenAsAdmin()
    {
        await using var fixture = await CreateModelDatabaseAsync(false);
        var db = fixture.Db;
        var seed = await SeedPendingBankImportAsync(db);
        var admin = await CreateUserAsync(db, "pending-admin@example.test", "Администратор", roleName: "admin");
        var controller = CreateController(db, seed.ActorId, isAdminClaim: false);
        var own = new UserSettingsController(db) { ControllerContext = controller.ControllerContext };
        var management = new UserSettingsController(db) { ControllerContext = CreateController(db, admin.Id).ControllerContext };
        var key = $"money.bankStatement.pending.{seed.Batch.Id}";
        var forged = new UpsertUserSettingRequest { Value = "seen:" + Guid.NewGuid().ToString("N") };
        AssertPendingStatus(400, await own.Initialize(key, forged));
        Assert.Empty(await db.UserSettings.ToListAsync());
        var claim = PendingOk(await controller.ClaimBankStatementImport(seed.Batch.Id));
        foreach (var name in new[] { key, key.ToUpperInvariant() })
        {
            AssertPendingStatus(404, await own.Get(name));
            AssertPendingStatus(404, await management.GetForUser(seed.ActorId, name));
            AssertPendingStatus(400, await own.Upsert(name, forged));
            AssertPendingStatus(400, await own.Initialize(name, forged));
            AssertPendingStatus(400, await management.UpsertForUser(seed.ActorId, name, forged));
        }
        var marker = await db.UserSettings.AsNoTracking().SingleAsync();
        Assert.Equal((seed.ActorId, key, "claim:" + claim.ClaimId), (marker.UserId, marker.Key, marker.Value));
        Assert.True(PendingOk(await controller.MarkBankStatementImportSeen(seed.Batch.Id, PendingSeen(claim))).Seen);
        AssertPendingStatus(404, await own.Get(key));
        AssertPendingStatus(400, await management.UpsertForUser(seed.ActorId, key, forged));
        Assert.Equal("seen:" + claim.ClaimId, (await db.UserSettings.AsNoTracking().SingleAsync()).Value);
    }

    private static async Task<BankScopeSeed> SeedPendingBankImportAsync(PaymentContext db, string boundary = "own")
    {
        var seed = await SeedBankScopeAsync(db, boundary);
        var batch = await db.BankStatementImportBatches.SingleAsync(item => item.Id == seed.Batch.Id);
        CompletePendingBankImport(batch, BankScopeDate);
        var permission = await db.RolePermissions.SingleAsync(item => item.Section == RolePermissionCatalog.Payments);
        permission.CanEdit = false;
        permission.CanCreate = false;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return new(seed.ActorId, batch);
    }

    private static void CompletePendingBankImport(BankStatementImportBatch batch, DateTime completedAt)
    {
        batch.Source = BankStatementImportSources.BackgroundBank;
        batch.Trigger = BankStatementImportTriggers.Background;
        batch.Status = BankStatementImportBatchStatus.Applied;
        batch.CompletedAt = completedAt;
    }

    private static T PendingOk<T>(ActionResult<T> result)
        => Assert.IsType<T>(Assert.IsType<OkObjectResult>(result.Result).Value);

    private static BankStatementSeenRequest PendingSeen(BankStatementClaimDto claim)
        => new() { ClaimId = claim.ClaimId };

    private static void AssertPendingStatus<T>(int expected, ActionResult<T> result)
        => Assert.Equal(expected, Assert.IsAssignableFrom<IStatusCodeActionResult>(result.Result).StatusCode);
}
