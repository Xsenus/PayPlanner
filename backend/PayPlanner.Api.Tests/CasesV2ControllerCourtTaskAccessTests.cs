using System.Data.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Cases;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    private sealed class BeforeCourtWrite : DbTransactionInterceptor
    {
        public Func<PaymentContext, Task>? Revoke { get; set; }

        public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
            CancellationToken cancellationToken = default)
        {
            if (Revoke is not { } revoke) return result;
            Revoke = null;
            // The second context commits between the endpoint's preflight and its write transaction.
            var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
            await using var writer = new PaymentContext(options, useObjectAuditModel: true);
            await revoke(writer);
            return result;
        }
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    public async Task CourtTaskRules_RechecksBothSectionsWhenEditIsRevokedDuringRequest(bool cases, bool link)
    {
        var hook = new BeforeCourtWrite();
        await using var db = await CreateContextAsync(hook);
        var fixture = await SeedCourtTaskRules(db);
        var manual = fixture.Manual(fixture.HearingAt, false);
        if (link)
        {
            db.TaskJournalItems.Add(manual);
            await db.SaveChangesAsync();
        }
        var slot = Assert.Single((await fixture.Review()).Items, row => row.Kind == "attendance");
        var candidate = link ? Assert.Single(slot.Candidates) : null;
        if (!link) Assert.True(slot.CanCreate);
        var decision = new HearingTaskDecision(slot.Key, slot.HearingAt, slot.DueAt, candidate?.Id, candidate?.Version);
        var section = cases ? RolePermissionCatalog.Cases : RolePermissionCatalog.Tasks;
        hook.Revoke = async other =>
        {
            var grant = await other.RolePermissions.SingleAsync(row => row.RoleId == fixture.User.RoleId && row.Section == section);
            Assert.True(grant.CanView);
            if (cases || link)
            {
                grant.CanEdit = false;
                grant.CanEditOthers = false;
            }
            else grant.CanCreate = false;
            await other.SaveChangesAsync();
        };
        var denied = await fixture.Controller.ApplyHearingTask(fixture.Case.Id, decision, default);
        Assert.Null(hook.Revoke);
        Assert.IsType<ForbidResult>(denied.Result);
        Assert.Empty(await db.TaskJournalComments.AsNoTracking().ToListAsync());
        var tasks = await db.TaskJournalItems.AsNoTracking().ToArrayAsync();
        if (link)
        {
            var intact = Assert.Single(tasks);
            Assert.Null(intact.ClientCaseId);
            Assert.Equal(manual.TagsJson, intact.TagsJson);
        }
        else Assert.Empty(tasks);
    }

    [Fact]
    public async Task CourtTaskRules_RejectsAdminDemotionBeforeSettingsWrite()
    {
        var hook = new BeforeCourtWrite();
        await using var db = await CreateContextAsync(hook);
        var fixture = await SeedCourtTaskRules(db);
        fixture.User.Role!.Name = "admin";
        await db.SaveChangesAsync();
        hook.Revoke = async other =>
        {
            var role = await other.Roles.SingleAsync(item => item.Id == fixture.User.RoleId);
            role.Name = "court-reader";
            await other.SaveChangesAsync();
        };
        var result = await fixture.Controller.UpdateCourtTaskSettings(new CourtTaskSettings { AttendanceEnabled = false }, default);
        Assert.Null(hook.Revoke);
        Assert.IsType<ForbidResult>(result.Result);
        Assert.False(await db.SystemSettings.AsNoTracking().AnyAsync(item => item.Key == "cases.courtTaskSettings"));
    }
}
