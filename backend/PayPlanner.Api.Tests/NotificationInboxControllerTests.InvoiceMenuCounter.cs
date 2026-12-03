using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class NotificationInboxControllerTests
{
    [Fact]
    public async Task InvoiceMenuCounterRequiresResponsibilityAndAReadableInvoiceForEachUnreadNotice()
    {
        await using var db = await CreateContextAsync();
        var user = await AddInvoiceMenuUser(db, "invoice-menu-reader", DataVisibilityScope.All);
        var other = await AddInvoiceMenuUser(db, "invoice-menu-other", DataVisibilityScope.All);
        var invoice = InvoiceMenuPayment("101", DateTime.UtcNow, user.Id, new Invoice { Number = "101" });
        var secondary = InvoiceMenuPayment("101", DateTime.UtcNow, user.Id, invoice.Invoice);
        secondary.DocumentKind = DocumentKind.Payment;
        var reassigned = InvoiceMenuPayment("102", DateTime.UtcNow, other.Id);
        db.Payments.AddRange(invoice, secondary, reassigned);
        await db.SaveChangesAsync();

        var first = CreationNotice(user.Id, "invoice-menu-first", invoice.Id);
        var duplicate = CreationNotice(user.Id, "invoice-menu-duplicate", invoice.Id);
        db.UserNotifications.AddRange(first, duplicate, CreationNotice(user.Id, "invoice-menu-installment", secondary.Id),
            CreationNotice(user.Id, "invoice-menu-reassigned", reassigned.Id));
        await db.SaveChangesAsync();

        var inbox = CreateController(db, user.Id);
        var cards = InvoiceMenuController(db, user.Id);
        Assert.IsType<NotFoundResult>((await cards.GetById(secondary.Id, default)).Result);
        Assert.Equal(1, (await MenuSummary(inbox)).NewInvoices);
        Assert.Equal(0, (await MenuSummary(CreateController(db, other.Id))).NewInvoices);

        Assert.IsType<OkObjectResult>((await inbox.MarkRead(first.Id, default)).Result);
        Assert.Equal(1, (await MenuSummary(inbox)).NewInvoices);
        Assert.IsType<OkObjectResult>((await inbox.MarkRead(duplicate.Id, default)).Result);
        Assert.Equal(0, (await MenuSummary(inbox)).NewInvoices);
        Assert.IsType<OkObjectResult>((await inbox.MarkUnread(first.Id, default)).Result);
        Assert.Equal(1, (await MenuSummary(inbox)).NewInvoices);

        invoice.Responsibles.Clear();
        await db.SaveChangesAsync();
        Assert.Equal(0, (await MenuSummary(inbox)).NewInvoices);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task InvoiceMenuCounterViewBoundaryAndSeenCardsSurviveSwitchingModes(bool postgres)
    {
        await using var templates = new CurrentModelDatabaseTemplates();
        await using var lease = postgres ? await templates.PostgreSql.CreateDatabaseAsync("pp_invoice_menu_") : null;
        await using var db = postgres
            ? new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease!.ConnectionString).Options)
            : await CreateContextAsync();
        var manager = await AddInvoiceMenuUser(db, "invoice-menu-admin", DataVisibilityScope.All);
        var managerRole = await db.Roles.SingleAsync(role => role.Id == manager.RoleId);
        managerRole.Name = "admin";
        var user = await AddInvoiceMenuUser(db, "invoice-menu-view", DataVisibilityScope.All);
        var colleague = await AddInvoiceMenuUser(db, "invoice-menu-colleague", DataVisibilityScope.All);
        var admin = InvoiceMenuController(db, manager.Id);
        var ordinary = InvoiceMenuController(db, user.Id);
        Assert.IsType<ForbidResult>((await ordinary.GetMenuCounterSettings(default)).Result);
        Assert.IsType<ForbidResult>((await ordinary.SetMenuCounterSettings(new("unopened"), default)).Result);

        var before = Assert.IsType<InvoiceMenuCounterSettings>(Assert.IsType<OkObjectResult>(
            (await admin.GetMenuCounterSettings(default)).Result).Value);
        Assert.Equal("unreadCreation", before.Mode);
        Assert.Null(before.TrackingStartedAt);
        var boundary = await SetInvoiceMenuMode(admin, "unopened");

        var sellerA = new LegalEntity { ShortName = "Компания A" };
        var sellerB = new LegalEntity { ShortName = "Компания B" };
        db.LegalEntities.AddRange(sellerA, sellerB);
        await db.SaveChangesAsync();
        var historical = InvoiceMenuPayment("100", boundary.AddDays(-2), user.Id);
        var first = InvoiceMenuPayment("101", boundary.AddSeconds(1), user.Id,
            new Invoice { Number = "101", CreatedAt = boundary.AddSeconds(1) });
        first.SellerCompanyId = sellerA.Id;
        first.InvoiceWorkflowStatus = InvoiceWorkflowStatus.Paid;
        var second = InvoiceMenuPayment("101", boundary.AddSeconds(2), colleague.Id);
        second.SellerCompanyId = sellerB.Id;
        var laterLine = InvoiceMenuPayment("101", boundary.AddSeconds(3), user.Id, first.Invoice);
        laterLine.DocumentKind = DocumentKind.Payment;
        laterLine.SellerCompanyId = sellerA.Id;
        var broken = InvoiceMenuPayment("102", boundary.AddSeconds(4), user.Id,
            new Invoice { Number = "102", CreatedAt = boundary.AddSeconds(4) });
        broken.SellerCompanyId = sellerA.Id;
        var conflictingLine = InvoiceMenuPayment("102", boundary.AddSeconds(4), user.Id, broken.Invoice);
        conflictingLine.SellerCompanyId = sellerB.Id;
        db.Payments.AddRange(historical, first, second, laterLine, broken, conflictingLine);
        await db.SaveChangesAsync();

        var inbox = CreateController(db, user.Id);
        var otherInbox = CreateController(db, colleague.Id);
        Assert.Equal(2, (await MenuSummary(inbox)).NewInvoices);
        Assert.Equal(2, (await MenuSummary(otherInbox)).NewInvoices);
        Assert.IsType<NotFoundResult>((await ordinary.MarkViewed(laterLine.Id, default)).Result);
        Assert.IsType<NotFoundResult>((await ordinary.MarkViewed(broken.Id, default)).Result);
        Assert.False(await MarkInvoiceMenuSeen(ordinary, historical.Id));
        Assert.True(await MarkInvoiceMenuSeen(ordinary, first.Id));
        Assert.False(await MarkInvoiceMenuSeen(ordinary, first.Id));
        Assert.Equal(1, (await MenuSummary(inbox)).NewInvoices);
        Assert.Equal(2, (await MenuSummary(otherInbox)).NewInvoices);

        Assert.Equal(boundary, await SetInvoiceMenuMode(admin, "unreadCreation"));
        Assert.True(await MarkInvoiceMenuSeen(ordinary, second.Id));
        Assert.Equal(boundary, await SetInvoiceMenuMode(admin, "unopened"));
        Assert.Equal(0, (await MenuSummary(inbox)).NewInvoices);
        Assert.Equal(2, (await MenuSummary(otherInbox)).NewInvoices);

        var permission = await db.RolePermissions.SingleAsync(row => row.RoleId == colleague.RoleId
            && row.Section == RolePermissionCatalog.Accounts);
        permission.CanView = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await InvoiceMenuController(db, colleague.Id).MarkViewed(first.Id, default)).Result);
        Assert.Equal(0, (await MenuSummary(otherInbox)).NewInvoices);

        manager.IsApproved = false;
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await admin.GetMenuCounterSettings(default)).Result);
        Assert.IsType<ForbidResult>((await admin.SetMenuCounterSettings(new("unreadCreation"), default)).Result);
        manager.IsApproved = true;
        managerRole.Name = "former-menu-admin";
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>((await admin.SetMenuCounterSettings(new("unreadCreation"), default)).Result);
    }

    [Fact]
    public async Task InvoiceMenuCounterConcurrentViewingWritesOnePrivateSetting()
    {
        var connectionString = new SqliteConnectionStringBuilder
        { DataSource = $"invoice-menu-{Guid.NewGuid():N}", Mode = SqliteOpenMode.Memory, Cache = SqliteCacheMode.Shared, Pooling = false }
            .ToString();
        await using var open = new SqliteConnection(connectionString);
        await open.OpenAsync();
        var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connectionString).Options;
        await using var db = new PaymentContext(options);
        await db.Database.EnsureCreatedAsync();
        var user = await AddInvoiceMenuUser(db, "invoice-menu-parallel", DataVisibilityScope.All);
        var manager = await AddInvoiceMenuUser(db, "invoice-menu-parallel-admin", DataVisibilityScope.All);
        var role = await db.Roles.SingleAsync(item => item.Id == manager.RoleId);
        role.Name = "admin";
        await db.SaveChangesAsync();
        var boundary = await SetInvoiceMenuMode(InvoiceMenuController(db, manager.Id), "unopened");
        var invoice = InvoiceMenuPayment("500", boundary.AddSeconds(1), user.Id);
        db.Payments.Add(invoice);
        await db.SaveChangesAsync();

        var results = await Task.WhenAll(Enumerable.Range(0, 2).Select(_ => Task.Run(async () =>
        {
            await using var requestDb = new PaymentContext(options);
            return await MarkInvoiceMenuSeen(InvoiceMenuController(requestDb, user.Id), invoice.Id);
        })));
        Assert.Single(results, result => result);
        Assert.Equal(0, (await MenuSummary(CreateController(db, user.Id))).NewInvoices);
        var view = await db.UserSettings.SingleAsync(row => row.UserId == user.Id);
        var exposedSettings = new UserSettingsController(db) { ControllerContext = CreateController(db, user.Id).ControllerContext };
        Assert.IsType<NotFoundResult>((await exposedSettings.Get(view.Key)).Result);
        Assert.IsType<BadRequestResult>((await exposedSettings.Upsert(view.Key, new UpsertUserSettingRequest { Value = "1" })).Result);
        Assert.IsType<BadRequestResult>((await exposedSettings.Initialize(view.Key, new UpsertUserSettingRequest { Value = "1" })).Result);
    }

    private static async Task<User> AddInvoiceMenuUser(PaymentContext db, string name, string scope)
    {
        var user = await CreateUserAsync(db, name + "@example.test");
        db.RolePermissions.Add(new RolePermission { RoleId = user.RoleId, Section = RolePermissionCatalog.Accounts, CanView = true, ViewScope = scope });
        await db.SaveChangesAsync();
        return user;
    }

    private static InvoicesController InvoiceMenuController(PaymentContext db, int userId)
        => new(db, null!, null!) { ControllerContext = CreateController(db, userId).ControllerContext };

    private static Payment InvoiceMenuPayment(string number, DateTime created, int responsible, Invoice? invoice = null)
        => new()
        {
            Invoice = invoice,
            Account = number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            CreatedAt = created,
            AccountDate = created.Date,
            Responsibles = [new() { UserId = responsible }],
        };

    private static UserNotification CreationNotice(int userId, string key, int invoiceId)
    {
        var notice = CreateNotification(userId, key, UserNotificationTypes.InvoiceCreated);
        notice.ObjectType = "invoice";
        notice.ObjectId = invoiceId;
        return notice;
    }

    private static async Task<DateTime> SetInvoiceMenuMode(InvoicesController controller, string mode)
        => Assert.IsType<InvoiceMenuCounterSettings>(Assert.IsType<OkObjectResult>(
            (await controller.SetMenuCounterSettings(new(mode), default)).Result).Value).TrackingStartedAt!.Value;

    private static async Task<bool> MarkInvoiceMenuSeen(InvoicesController controller, int id)
        => Assert.IsType<bool>(Assert.IsType<OkObjectResult>((await controller.MarkViewed(id, default)).Result).Value);
}
