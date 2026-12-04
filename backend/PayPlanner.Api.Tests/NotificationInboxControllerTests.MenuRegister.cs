using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationInboxControllerTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MenuRegisterMarksOnlyVisibleTaskAssignmentsThroughItsSnapshot(bool postgres)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgres ? await templates.PostgreSql.CreateDatabaseAsync("pp_task_register_") : null;
        await using var db = postgres ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease!.ConnectionString).Options) : await CreateContextAsync();
        var user = await CreateUserAsync(db, "task-register-user@example.test");
        var other = await CreateUserAsync(db, "task-register-other@example.test");
        db.RolePermissions.Add(new()
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var first = CreateTask(user.Id, "Первая задача");
        var second = CreateTask(user.Id, "Вторая задача");
        var foreign = CreateTask(other.Id, "Чужая задача");
        db.TaskJournalItems.AddRange(first, second, foreign);
        await db.SaveChangesAsync();

        UserNotification Notice(string key, int taskId, int recipientId, string type = UserNotificationTypes.TaskAssigned)
        {
            var result = CreateNotification(recipientId, key, type);
            result.TaskJournalItemId = taskId;
            return result;
        }

        var wrongUser = Notice("wrong-user", first.Id, other.Id);
        var wrongTask = Notice("wrong-task", foreign.Id, user.Id);
        var otherType = Notice("changed", first.Id, user.Id, UserNotificationTypes.TaskChanged);
        var snoozed = Notice("snoozed", first.Id, user.Id);
        snoozed.SnoozedUntil = DateTime.SpecifyKind(DateTime.UtcNow.AddDays(2), DateTimeKind.Unspecified);
        db.UserNotifications.AddRange(Notice("first", first.Id, user.Id), Notice("second", second.Id, user.Id),
            Notice("duplicate", second.Id, user.Id), wrongUser, wrongTask, otherType, snoozed);
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id);
        var snapshot = await ReadRegisterPage(controller, "tasks", pageSize: 1);
        Assert.Equal(second.Id, Assert.Single(snapshot.Items).Id);
        Assert.Equal(2, (await MenuSummary(controller)).NewTasks);
        var pageTwo = await ReadRegisterPage(controller, "tasks", snapshot.Cutoff, snapshot.NextBefore, pageSize: 1);
        Assert.Equal(first.Id, Assert.Single(pageTwo.Items).Id);
        Assert.Null(pageTwo.NextBefore);

        var late = Notice("late", second.Id, user.Id);
        db.UserNotifications.Add(late);
        await db.SaveChangesAsync();
        Assert.Equal(3, await SetMenuRegisterRead(controller, "tasks", snapshot));
        Assert.Equal(0, await SetMenuRegisterRead(controller, "tasks", snapshot));
        Assert.Equal(1, (await MenuSummary(controller)).NewTasks);
        var unread = await db.UserNotifications.AsNoTracking().Where(item => !item.IsRead)
            .OrderBy(item => item.Id).Select(item => item.Id).ToListAsync();
        Assert.Equal(new[] { wrongUser.Id, wrongTask.Id, otherType.Id, snoozed.Id, late.Id }.Order(), unread);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MenuRegisterUsesInvoiceModeAndRecordsViewsAcrossBatchesWithoutTouchingMoney(bool postgres)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgres ? await templates.PostgreSql.CreateDatabaseAsync("pp_invoice_register_") : null;
        await using var db = postgres ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease!.ConnectionString).Options) : await CreateContextAsync();
        var manager = await AddInvoiceMenuUser(db, "invoice-register-admin", DataVisibilityScope.All);
        (await db.Roles.SingleAsync(role => role.Id == manager.RoleId)).Name = "admin";
        var user = await AddInvoiceMenuUser(db, "invoice-register-user", DataVisibilityScope.Own);
        var other = await AddInvoiceMenuUser(db, "invoice-register-other", DataVisibilityScope.Own);
        var own = InvoiceMenuPayment("100", DateTime.UtcNow.AddDays(-2), user.Id);
        var foreign = InvoiceMenuPayment("101", DateTime.UtcNow, other.Id);
        db.Payments.AddRange(own, foreign);
        await db.SaveChangesAsync();
        db.UserNotifications.AddRange(CreationNotice(user.Id, "own-invoice", own.Id),
            CreationNotice(user.Id, "own-invoice-second", own.Id), CreationNotice(user.Id, "foreign-invoice", foreign.Id));
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id);
        var snapshot = await ReadRegisterPage(controller, "invoices");
        Assert.Equal("unreadCreation", snapshot.InvoiceMode);
        Assert.Equal(own.Id, Assert.Single(snapshot.Items).Id);
        Assert.Equal(2, await SetMenuRegisterRead(controller, "invoices", snapshot));
        Assert.Equal(0, (await MenuSummary(controller)).NewInvoices);

        var boundary = await SetInvoiceMenuMode(InvoiceMenuController(db, manager.Id), "unopened");
        Assert.IsType<ConflictObjectResult>((await controller.ReadMenuUnreadRegister("invoices",
            new(snapshot.Cutoff, snapshot.InvoiceMode), default)).Result);
        var cards = Enumerable.Range(1, 251).Select(i => InvoiceMenuPayment($"view-{i}", boundary, user.Id)).ToArray();
        db.Payments.AddRange(cards);
        await db.SaveChangesAsync();
        var unopened = await ReadRegisterPage(controller, "invoices", pageSize: 2);
        Assert.Equal("unopened", unopened.InvoiceMode);
        Assert.Equal(2, unopened.Items.Count);
        Assert.Equal(251, (await MenuSummary(controller)).NewInvoices);

        db.Payments.Add(InvoiceMenuPayment("new-arrival", boundary.AddMinutes(2), user.Id));
        await db.SaveChangesAsync();
        Assert.Equal(251, await SetMenuRegisterRead(controller, "invoices", unopened));
        Assert.Equal(0, await SetMenuRegisterRead(controller, "invoices", unopened));
        Assert.Equal(1, (await MenuSummary(controller)).NewInvoices);
        Assert.Equal(251, await db.UserSettings.AsNoTracking()
            .CountAsync(setting => setting.UserId == user.Id && setting.Key.StartsWith("invoices.menuCounter.view.")));
        Assert.Equal(254, await db.Payments.CountAsync());
        Assert.False(await db.CashOrders.AnyAsync());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MenuRegisterKeepsAnInvoiceAttachedToAnOlderPaymentAfterSnapshotUnopened(bool postgres)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgres ? await templates.PostgreSql.CreateDatabaseAsync("pp_invoice_snapshot_") : null;
        await using var db = postgres ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease!.ConnectionString).Options) : await CreateContextAsync();
        var manager = await AddInvoiceMenuUser(db, "invoice-snapshot-admin", DataVisibilityScope.All);
        (await db.Roles.SingleAsync(role => role.Id == manager.RoleId)).Name = "admin";
        var user = await AddInvoiceMenuUser(db, "invoice-snapshot-user", DataVisibilityScope.Own);
        var legacy = InvoiceMenuPayment("201", DateTime.UtcNow.AddDays(-1), user.Id);
        legacy.DocumentKind = DocumentKind.Payment;
        db.Payments.Add(legacy);
        await db.SaveChangesAsync();
        var start = await SetInvoiceMenuMode(InvoiceMenuController(db, manager.Id), "unopened");

        var earlier = InvoiceMenuPayment("202", start, user.Id);
        var later = InvoiceMenuPayment("203", start, user.Id);
        db.Payments.AddRange(earlier, later);
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id);
        var snapshot = await ReadRegisterPage(controller, "invoices", pageSize: 1);
        Assert.Equal(later.Id, Assert.Single(snapshot.Items).Id);
        Assert.True(legacy.Id < earlier.Id && earlier.Id < snapshot.Cutoff);
        var creationBoundary = Assert.IsType<DateTimeOffset>(snapshot.InvoiceCreatedThrough);

        var createdAt = DateTime.UtcNow;
        Assert.True(createdAt > creationBoundary.UtcDateTime);
        legacy.DocumentKind = DocumentKind.Invoice;
        legacy.Invoice = new Invoice { Number = "201", CreatedAt = createdAt, Date = createdAt.Date };
        await db.SaveChangesAsync();
        Assert.Equal(3, (await MenuSummary(controller)).NewInvoices);

        var pageTwo = await ReadRegisterPage(controller, "invoices", snapshot.Cutoff, snapshot.NextBefore, pageSize: 2,
            invoiceMode: snapshot.InvoiceMode, invoiceCreatedThrough: snapshot.InvoiceCreatedThrough);
        Assert.Equal(earlier.Id, Assert.Single(pageTwo.Items).Id);
        Assert.Null(pageTwo.NextBefore);
        Assert.IsType<ConflictObjectResult>((await controller.GetMenuUnreadRegister("invoices", snapshot.Cutoff,
            before: earlier.Id, invoiceMode: snapshot.InvoiceMode)).Result);
        Assert.IsType<ConflictObjectResult>((await controller.ReadMenuUnreadRegister("invoices",
            new(snapshot.Cutoff, snapshot.InvoiceMode), default)).Result);
        Assert.Equal(2, await SetMenuRegisterRead(controller, "invoices", snapshot));
        Assert.Equal(1, (await MenuSummary(controller)).NewInvoices);
        var fresh = await ReadRegisterPage(controller, "invoices");
        Assert.Equal(legacy.Id, Assert.Single(fresh.Items).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MenuRegisterGroupsMessagesWithoutReadingArchivedChatsOrNewArrivals(bool postgres)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgres ? await templates.PostgreSql.CreateDatabaseAsync("pp_chat_register_") : null;
        await using var db = postgres ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease!.ConnectionString).Options) : await CreateContextAsync();
        var user = await CreateUserAsync(db, "chat-register-user@example.test");
        var other = await CreateUserAsync(db, "chat-register-other@example.test");
        var visible = new InternalChatThread
        {
            Kind = InternalChatThreadKinds.Direct,
            Name = "Личная переписка",
            Members = [new() { UserId = user.Id }, new() { UserId = other.Id }],
            Messages = [new() { AuthorUserId = other.Id }, new() { AuthorUserId = other.Id }, new() { AuthorUserId = user.Id }],
        };
        var archive = new InternalChatThread
        {
            Name = "Архив",
            Members = [new() { UserId = user.Id, IsArchived = true }],
            Messages = [new() { AuthorUserId = other.Id }],
        };
        db.InternalChatThreads.AddRange(visible, archive);
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id);
        var snapshot = await ReadRegisterPage(controller, "messages");
        var item = Assert.Single(snapshot.Items);
        Assert.Equal(2, item.UnreadCount);
        Assert.Equal(other.FullName, item.Title);
        Assert.Equal(item.UnreadCount, (await MenuSummary(controller)).UnreadMessages);

        db.InternalChatMessages.Add(new() { ThreadId = visible.Id, AuthorUserId = other.Id });
        await db.SaveChangesAsync();
        Assert.Equal(1, await SetMenuRegisterRead(controller, "messages", snapshot));
        Assert.Equal(0, await SetMenuRegisterRead(controller, "messages", snapshot));
        Assert.Equal(1, (await MenuSummary(controller)).UnreadMessages);
        Assert.Equal(1, (await MenuSummary(CreateController(db, other.Id))).UnreadMessages);
        Assert.False(await db.InternalChatMembers.AsNoTracking().AnyAsync(member => member.ThreadId == archive.Id && member.LastReadMessageId != null));
    }

    private static async Task<MenuUnreadRegisterDto> ReadRegisterPage(NotificationInboxController controller,
        string section, int? cutoff = null, int? before = null, int pageSize = 25,
        string? invoiceMode = null, DateTimeOffset? invoiceCreatedThrough = null)
        => Assert.IsType<MenuUnreadRegisterDto>(Assert.IsType<OkObjectResult>(
            (await controller.GetMenuUnreadRegister(section, cutoff, before, pageSize, invoiceMode, invoiceCreatedThrough)).Result).Value);

    private static async Task<int> SetMenuRegisterRead(NotificationInboxController controller, string section, MenuUnreadRegisterDto snapshot)
        => Assert.IsType<UserNotificationBulkActionResultDto>(Assert.IsType<OkObjectResult>(
            (await controller.ReadMenuUnreadRegister(section,
                new(snapshot.Cutoff, snapshot.InvoiceMode, snapshot.InvoiceCreatedThrough), default)).Result).Value).UpdatedCount;
}
