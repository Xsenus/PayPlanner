using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Fact]
    public async Task CaseControlMarker_RegistryFilterAndSummaryAgreeOnControlActivityAndNextCheck()
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "control-registry@example.test", "Ответственный");
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Tasks, viewScope: DataVisibilityScope.All);
        await GrantSectionPermissionAsync(db, owner, RolePermissionCatalog.Requests, viewScope: DataVisibilityScope.All);
        var now = DateTime.UtcNow;
        var client = new Client { Name = "Синтетический клиент", IsActive = true, ResponsibleUserId = owner.Id };
        ClientCase NewCase(string title) => new()
        {
            Client = client,
            Title = title,
            Status = ClientCaseStatus.Open,
            ResponsibleUserId = owner.Id,
            CreatedAt = now.AddDays(-21),
            InactivityRemindersEnabled = true,
        };
        var controlled = NewCase("Контрольное дело");
        var regular = NewCase("Дело с обычной задачей");
        var control = new TaskJournalItem
        {
            ClientCase = controlled,
            ObjectName = "Дело",
            Title = "Контроль",
            Status = "new",
            Type = "control",
            CreatedAt = now.AddDays(-1),
            DueAt = now.AddDays(3),
            InactivityControlCycleNumber = 1,
            InactivityControlNextCheckAt = now.AddDays(1),
            TagsJson = JsonSerializer.Serialize(new[] { "автоконтроль" }),
        };
        control.Comments.Add(new TaskJournalComment
        {
            AuthorName = "Система",
            Kind = "system",
            Text = "Автоматическое создание",
            CreatedAt = now,
        });
        db.TaskJournalItems.AddRange(control, new TaskJournalItem
        {
            ClientCase = regular,
            ObjectName = "Дело",
            Title = "Ручная задача",
            Status = "new",
            CreatedAt = now.AddDays(-1),
            DueAt = now.AddDays(3),
            TagsJson = "[\"не-автоконтроль\"]",
        });
        await db.SaveChangesAsync();

        var result = await CreateController(db, owner).Get(
            clientId: null, legalEntityId: null, status: null, search: null, responsibleUserId: null,
            caseType: null, priority: null, from: null, to: null, minFee: null, maxFee: null,
            sortBy: null, sortDir: null, page: 1, pageSize: 50, activity: "inactive", inactiveDays: 14, ct: default);
        var item = Assert.Single(GetAnonymousItems(Assert.IsType<OkObjectResult>(result).Value));
        Assert.Equal(controlled.Id, item.Id);
        Assert.Equal(controlled.CreatedAt, item.LastMeaningfulActivityAt);
        Assert.Equal(control.InactivityControlNextCheckAt, item.NextInactivityControlAt);
        Assert.Empty(item.InactivityControlExclusionReason);
        Assert.Equal(1, item.OpenTaskCount);
    }
}
