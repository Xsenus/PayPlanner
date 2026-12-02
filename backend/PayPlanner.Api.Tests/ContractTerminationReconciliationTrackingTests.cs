using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class ContractTerminationReconciliationTrackingTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task TracksAcceptedVersionUntilReplacedAndEscalatesAtOfficialDeadline(bool postgres, bool organization)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        const int senderId = 501;
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, senderId);
        var company = new LegalEntity { ShortName = "Тестовая фирма" };
        var entity = new LegalEntity { ShortName = "Тестовая организация" };
        var client = new Client { Name = "Тестовый клиент", IsActive = true };
        var department = new DepartmentDictionaryItem { Name = "Отдел сверки", IsActive = true };
        var contract = new Contract { Number = "СИН-СРОК-СВЕРКИ", Date = new DateTime(2026, 5, 1), Status = ContractStatus.Concluded };
        db.AddRange(company, entity, client, department, contract);
        await db.SaveChangesAsync();

        var managerRole = new Role { Name = "termination-tracking-manager" };
        var partySection = organization ? RolePermissionCatalog.LegalEntities : RolePermissionCatalog.Clients;
        foreach (var section in new[] { RolePermissionCatalog.Tasks, RolePermissionCatalog.Acts, RolePermissionCatalog.Cases,
            RolePermissionCatalog.Contracts, RolePermissionCatalog.Accounts, RolePermissionCatalog.Payments,
            partySection })
            managerRole.Permissions.Add(new()
            {
                Section = section,
                CanView = true,
                CanEdit = true,
                ViewScope = section == partySection || section == RolePermissionCatalog.Contracts ? DataVisibilityScope.Own : DataVisibilityScope.All
            });
        var manager = new User
        {
            Email = "termination-tracking-manager@example.test",
            FullName = "Руководитель",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            IsEmployee = true,
            Role = managerRole,
            DepartmentId = department.Id
        };
        var sender = await db.Users.FindAsync(senderId);
        sender!.DepartmentId = department.Id;
        db.AddRange(manager, new UserSetting { UserId = senderId, Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey, Value = "UTC" },
            new SystemSetting { Key = "cases.productionCalendar", Value = """{"nonWorkingDates":[{"date":"2026-05-25"}]}""" });
        await db.SaveChangesAsync();
        if (organization)
        {
            entity.ResponsibleUserId = manager.Id;
            contract.LegalEntityContracts.Add(new() { LegalEntityId = entity.Id });
        }
        else
        {
            client.ResponsibleUserId = manager.Id;
            contract.ClientContracts.Add(new() { ClientId = client.Id });
        }
        db.AddRange(new UserCompanyAccess { UserId = manager.Id, LegalEntityId = company.Id },
            new SystemSetting
            {
                Key = ContractExpirationRecipientSettings.SettingKey,
                Value = ContractExpirationRecipientSettings.Serialize(new()
                {
                    DepartmentManagersEnabled = true,
                    DepartmentManagers = [new() { DepartmentId = department.Id, ManagerUserId = manager.Id }],
                })
            });
        var draft = new ContractTerminationProcess { Id = Guid.NewGuid(), Version = Guid.NewGuid(), ContractId = contract.Id };
        var acceptedAt = new DateTime(2026, 5, 22, 12, 0, 0, DateTimeKind.Utc);
        var dueAt = new DateTime(2026, 6, 1, 12, 0, 0, DateTimeKind.Utc);
        var old = Version('A', ContractTerminationReconciliationEmail.Sent, acceptedAt);
        var uncertain = Version('B', ContractTerminationReconciliationEmail.Uncertain, acceptedAt.AddMinutes(5));
        var sending = Version('C', ContractTerminationReconciliationEmail.Sending, acceptedAt.AddMinutes(8));
        var unavailable = Version('D', ContractTerminationReconciliationEmail.Unavailable, acceptedAt.AddMinutes(9));
        db.AddRange(draft, old, uncertain, sending, unavailable);
        await db.SaveChangesAsync();
        if (postgres)
        {
            await using var other = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(db.Database.GetConnectionString()!).Options);
            var attempts = await Task.WhenAll(TerminationReconciliationSignatureTasks.SyncAsync(db, acceptedAt, null, default),
                TerminationReconciliationSignatureTasks.SyncAsync(other, acceptedAt, null, default));
            Assert.Single(attempts, attempt => attempt.Changed);
        }
        else
        {
            Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, acceptedAt, null, default)).Changed);
        }
        var first = await Read(old.Id);
        Assert.Equal(dueAt, first.SignatureDueAtUtc);
        Assert.Null(first.EscalatedAtUtc);
        Assert.NotNull(first.SignatureTask);
        Assert.Equal(senderId, first.SignatureTask!.AssigneeUserId);
        Assert.Equal(TaskClientBillingClassification.Internal, first.SignatureTask.ClientBillingClassification);
        Assert.Equal(1, await db.TaskJournalItems.CountAsync());
        Assert.False((await TerminationReconciliationSignatureTasks.SyncAsync(db, dueAt.AddSeconds(-1), null, default)).Changed);

        await db.TaskJournalItems.Where(task => task.Id == first.SignatureTaskId).ExecuteUpdateAsync(update => update
            .SetProperty(task => task.Status, "done").SetProperty(task => task.DueAt, dueAt.AddDays(30)));
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, dueAt, null, default)).Changed);
        first = await Read(old.Id);
        Assert.Equal(dueAt, first.SignatureTask!.DueAt);
        Assert.Equal("new", first.SignatureTask.Status);
        Assert.Equal(dueAt, first.EscalatedAtUtc);
        Assert.Equal(manager.Id, first.EscalationTask?.AssigneeUserId);
        Assert.Equal("high", first.EscalationTask?.Priority);
        Assert.False((await TerminationReconciliationSignatureTasks.SyncAsync(db, dueAt.AddDays(1), null, default)).Changed);
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "TERM_ACT_SIGN_ESCALATED").ToArrayAsync());

        var replacement = Version('E', ContractTerminationReconciliationEmail.Sent, dueAt.AddDays(1));
        db.Add(replacement);
        await db.SaveChangesAsync();
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, dueAt.AddDays(1), null, default)).Changed);
        var pending = await TerminationReconciliationSignatureTasks.Waiting(db).AsNoTracking().SingleAsync();
        Assert.Equal(replacement.Id, pending.VersionId);
        Assert.NotNull(pending.SignatureTaskId);
        first = await Read(old.Id);
        Assert.Equal("cancelled", first.SignatureTask?.Status);
        Assert.Equal("cancelled", first.EscalationTask?.Status);

        await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(update => update.SetProperty(item => item.Status, ContractStatus.Terminated));
        Assert.True((await TerminationReconciliationSignatureTasks.SyncAsync(db, dueAt.AddDays(1), null, default)).Changed);
        Assert.Equal("cancelled", (await Read(replacement.Id)).SignatureTask?.Status);
        Assert.False(await TerminationReconciliationSignatureTasks.Waiting(db).AnyAsync());

        Task<ContractTerminationReconciliationEmail> Read(Guid versionId) => db.ContractTerminationReconciliationEmails.AsNoTracking()
            .Include(item => item.SignatureTask).Include(item => item.EscalationTask).SingleAsync(item => item.VersionId == versionId);

        ContractTerminationReconciliationVersion Version(char hash, string state, DateTime at) => new()
        {
            Id = Guid.NewGuid(),
            ProcessId = draft.Id,
            CompanyId = company.Id,
            ClientId = organization ? null : client.Id,
            LegalEntityId = organization ? entity.Id : null,
            PeriodFrom = new DateOnly(2026, 5, 1),
            PeriodTo = new DateOnly(2026, 6, 1),
            ContentSha256 = new string(hash, 64),
            SnapshotJson = "{}",
            Pdf = "%PDF-1.7 synthetic"u8.ToArray(),
            PreparedByUserId = senderId,
            PreparedAtUtc = at.AddDays(-3),
            EmailDelivery = new ContractTerminationReconciliationEmail
            {
                AttemptId = Guid.NewGuid(),
                State = state,
                RequestedAtUtc = at.AddDays(-2),
                RequestedByUserId = senderId,
                CheckedAtUtc = state == ContractTerminationReconciliationEmail.Sending ? null : at,
                Recipient = "counterparty@example.test",
            },
        };
    }
}
