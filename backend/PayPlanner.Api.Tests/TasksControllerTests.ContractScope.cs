using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Tasks;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ContractScope_UsesProfileDateAndRespectsInvoiceSetting(bool company)
    {
        await using var db = await CreateContextAsync();
        var actor = await CreateAdminUserAsync(db, "scope@example.test", "Сотрудник");
        var principal = CreateController(db, new RecordingNotificationService(), actor).User;
        var (zone, localDay) = ResolveTimeZoneWithDifferentLocalDate();
        var today = DateTime.SpecifyKind(localDay.Date, DateTimeKind.Utc);
        db.UserSettings.Add(new UserSetting
        {
            UserId = actor.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = zone,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        var contract = new Contract
        {
            Number = "TEST-1008",
            Title = "Договор на один день",
            Date = today.AddDays(-2),
            StartDate = today,
            ValidUntil = today,
            Status = ContractStatus.Concluded,
            BillingMode = ContractBillingMode.Actual,
        };
        int? clientId = null;
        int? companyId = null;
        if (company)
        {
            companyId = (await CreateLegalEntityAsync(db, "Учебная компания")).Id;
            db.Set<LegalEntityContract>().Add(new LegalEntityContract { LegalEntityId = companyId.Value, Contract = contract });
        }
        else
        {
            clientId = (await CreateClientAsync(db, "Учебный клиент")).Id;
            db.ClientContracts.Add(new ClientContract { ClientId = clientId.Value, Contract = contract });
        }
        await db.SaveChangesAsync();
        var task = await CreateTaskAsync(db, actor.Id, clientId, actor.Id, legalEntityId: companyId);
        task.BillingContractId = contract.Id;
        task.BillingModeSnapshot = contract.BillingMode;
        task.ClientBillingClassification = TaskClientBillingClassification.Billable;
        await db.SaveChangesAsync();

        Task<bool> Eligible() => TaskInvoiceScope.CanInvoiceAsync(db, principal, [task], contract.Id, CancellationToken.None);
        Assert.True(await Eligible());
        contract.StartDate = today.AddDays(1);
        contract.ValidUntil = today.AddDays(2);
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        contract.StartDate = today.AddDays(-2);
        contract.ValidUntil = today.AddDays(-1);
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        contract.ValidUntil = today;
        var setting = new SystemSetting { Key = TaskInvoiceScope.Setting, Value = "false" };
        db.SystemSettings.Add(setting);
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        setting.Value = "unknown";
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        setting.Value = "true";
        await db.SaveChangesAsync();
        Assert.True(await Eligible());

        contract.BillingMode = ContractBillingMode.Fixed;
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        task.BillingModeSnapshot = ContractBillingMode.Fixed;
        await db.SaveChangesAsync();
        Assert.False(await Eligible());
        Assert.Contains(task.Id, await TaskInvoiceScope.MatchingTasksAsync(db, principal, [task.Id], false, CancellationToken.None));
        Assert.Null((await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == task.Id)).BillingInvoiceId);
    }
}
