using Microsoft.AspNetCore.Mvc;
using PayPlanner.Api.Controllers.V2;
using PayPlanner.Api.Models;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class CasesV2ControllerTests
{
    [Theory]
    [InlineData("abcdefghijklmnop")]
    [InlineData("31.02.2026 10:30")]
    [InlineData("01.11.2026 25:00")]
    public async Task Timeline_PreservesUnparsedPrefixAndDoesNotInventConversationEntry(string prefix)
    {
        await using var db = await CreateContextAsync();
        var owner = await CreateUserAsync(db, "history@example.test", "Владелец");
        var original = $"{prefix}: Комментарий по делу: Проверка судебного источника. Автор: Другой.";
        var item = new ClientCase
        {
            Client = new Client { Name = "Клиент", IsActive = true, ResponsibleUserId = owner.Id },
            Title = "История дела",
            Status = ClientCaseStatus.Open,
            EventHistory = string.Join("\n",
                "18.05.2026 10:34: Комментарий по делу: Подано. Автор: Владелец.",
                original,
                "18.05.2026 10:34: Проверка судебного источника зафиксирована. Инициатор: Владелец.",
                "Без отметки времени"),
        };
        db.ClientCases.Add(item);
        await db.SaveChangesAsync();
        var controller = CreateController(db, owner);

        var timeline = await controller.GetTimeline(item.Id, CancellationToken.None);
        var entries = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseTimelineEntryDto>>(
            Assert.IsType<OkObjectResult>(timeline.Result).Value);
        Assert.Equal(new[] { 3, 1, 4, 2 }, entries.Select(entry => entry.Id));
        Assert.All(entries, entry => Assert.Equal(item.Id, entry.ClientCaseId));
        Assert.NotNull(entries[0].OccurredAt);
        Assert.Equal(entries[0].OccurredAt, entries[1].OccurredAt);
        Assert.Null(entries[2].OccurredAt);
        Assert.Equal("Без отметки времени", entries[2].Text);
        Assert.Null(entries[3].OccurredAt);
        Assert.Equal(original, entries[3].Text);

        var history = await controller.GetCourtSyncLogs(item.Id, CancellationToken.None);
        var logs = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseCourtSyncLogDto>>(
            Assert.IsType<OkObjectResult>(history.Result).Value);
        Assert.Equal(2, logs.Count);
        Assert.Equal(entries[0].OccurredAt, logs[0].OccurredAt);
        Assert.Equal("Проверка судебного источника зафиксирована. Инициатор: Владелец.", logs[0].Message);
        Assert.Null(logs[1].OccurredAt);
        Assert.Equal(original, logs[1].Message);

        var conversation = await controller.GetConversation(item.Id, CancellationToken.None);
        var messages = Assert.IsAssignableFrom<IReadOnlyList<CasesV2Controller.ClientCaseConversationEntryDto>>(
            Assert.IsType<OkObjectResult>(conversation.Result).Value);
        var comment = Assert.Single(messages);
        Assert.Equal("Подано", comment.Text);
        Assert.Equal("Владелец", comment.AuthorName);
    }
}
