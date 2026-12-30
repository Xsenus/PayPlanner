using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services.Notifications;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class InternalChatControllerTests : IClassFixture<PostgreSqlMigratedTemplate>, IClassFixture<SqliteMigratedTemplate>
{
    [Fact]
    public async Task TaskChat_MessageKeepsOriginalCaseAfterTaskMoveAndSendRetry()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("chat-case-author@example.test", "Постановщик");
        var assignee = await fixture.AddUserAsync("chat-case-assignee@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("chat-case-observer@example.test", "Наблюдатель");
        var task = await fixture.AddTaskAsync(author.Id, assignee.Id, observer.Id);
        var client = new Client { Name = "Тестовый клиент" };
        var originalCase = new ClientCase { Client = client, Title = "Первое дело" };
        var nextCase = new ClientCase { Client = client, Title = "Второе дело" };
        fixture.Db.ClientCases.AddRange(originalCase, nextCase);
        task.Client = client;
        task.ClientCase = originalCase;
        await fixture.Db.SaveChangesAsync();

        var controller = fixture.Controller(author);
        var opened = await controller.OpenTaskChat(task.Id, default);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(opened.Result).Value);
        var legacy = new InternalChatMessage { ThreadId = thread.Id, AuthorUserId = author.Id, Text = "Старое сообщение" };
        fixture.Db.InternalChatMessages.Add(legacy);
        await fixture.Db.SaveChangesAsync();
        var request = new SendInternalChatMessageRequest { Text = "До переноса", ClientRequestId = Guid.NewGuid() };
        var first = await controller.SendMessage(thread.Id, request, default);
        var firstMessage = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(first.Result).Value);

        task.ClientCase = nextCase;
        await fixture.Db.SaveChangesAsync();
        var replay = await controller.SendMessage(thread.Id, request, default);
        var replayedMessage = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(replay.Result).Value);
        Assert.Equal(firstMessage.Id, replayedMessage.Id);
        var second = await controller.SendMessage(thread.Id, new SendInternalChatMessageRequest { Text = "После переноса" }, default);
        Assert.IsType<CreatedAtActionResult>(second.Result);

        var messages = await fixture.Db.InternalChatMessages.AsNoTracking().Where(message => message.ThreadId == thread.Id)
            .OrderBy(message => message.Id).Select(message => message.CaseIdAtPublication).ToArrayAsync();
        Assert.Equal(new int?[] { null, originalCase.Id, nextCase.Id }, messages);
    }

    private readonly PostgreSqlMigratedTemplate postgresTemplate;
    private readonly SqliteMigratedTemplate sqliteTemplate;

    public InternalChatControllerTests(PostgreSqlMigratedTemplate postgresTemplate, SqliteMigratedTemplate sqliteTemplate)
        => (this.postgresTemplate, this.sqliteTemplate) = (postgresTemplate, sqliteTemplate);

    private Task<Fixture> CreateMigratedFixtureAsync(bool postgres, bool independentSqliteConnections = false, params IInterceptor[] interceptors)
        => Fixture.CreateFromTemplateAsync(postgresTemplate, sqliteTemplate, postgres, independentSqliteConnections, interceptors);

    [Fact]
    public async Task UrlTokensDoNotCreateMentionsOnSendReplayOrEdit()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("link-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("link-member@example.test", "Коллега");
        var outsider = await fixture.AddUserAsync("link-outsider@example.test", "Посторонний");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        { Name = "Ссылки и упоминания", MemberUserIds = [colleague.Id] }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var member = await fixture.Db.InternalChatMembers.SingleAsync(item => item.ThreadId == thread.Id && item.UserId == colleague.Id);
        member.NotificationMode = InternalChatNotificationModes.Mentions;
        await fixture.Db.SaveChangesAsync();
        var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        var events = ((NotificationProxy)(object)notifications).Events;
        var controller = fixture.Controller(author, notifications: notifications);
        var request = new SendInternalChatMessageRequest
        { Text = $"Ссылка https://example.test/path?user=@[{colleague.Id}]", ClientRequestId = Guid.NewGuid() };
        var sent = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await controller.SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
        Assert.Empty(sent.MentionUserIds);
        var replay = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await controller.SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
        Assert.Equal(sent.Id, replay.Id);
        Assert.Empty(replay.MentionUserIds);
        Assert.Empty(events);

        var list = new SendInternalChatMessageRequest { Text = $"Список\n* *https://example.test/u/@[{colleague.Id}]*" };
        var emphasized = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await controller.SendMessage(thread.Id, list, CancellationToken.None)).Result).Value);
        Assert.Equal(colleague.Id, Assert.Single(emphasized.MentionUserIds));
        Assert.Equal(colleague.Id, Assert.Single(events).RecipientUserId);
        events.Clear();

        var explicitRequest = new SendInternalChatMessageRequest { Text = request.Text, MentionUserIds = [colleague.Id] };
        var direct = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await controller.SendMessage(thread.Id, explicitRequest, CancellationToken.None)).Result).Value);
        Assert.Equal(colleague.Id, Assert.Single(direct.MentionUserIds));
        Assert.Equal(colleague.Id, Assert.Single(events).RecipientUserId);

        var edit = new EditInternalChatMessageRequest { Text = $"http://example.test/@[{outsider.Id}]\nОтветьте @[{colleague.Id}]" };
        var edited = Assert.IsType<InternalChatMessageDto>(Assert.IsType<OkObjectResult>(
            (await controller.EditMessage(sent.Id, edit, CancellationToken.None)).Result).Value);
        Assert.Equal(colleague.Id, Assert.Single(edited.MentionUserIds));
        Assert.IsType<BadRequestObjectResult>((await controller.EditMessage(sent.Id,
            new EditInternalChatMessageRequest { Text = $"Ответьте @[{outsider.Id}]" }, CancellationToken.None)).Result);
    }

    [Fact]
    public async Task FailedNotificationRemainsPendingAndCanBeRetriedOnce()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("recovery-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("recovery-colleague@example.test", "Коллега");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        { Name = "Восстановление уведомления", MemberUserIds = [colleague.Id] }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var failedNotifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        ((NotificationProxy)(object)failedNotifications).FailNext = true;
        var realtime = new CountingRealtimeUpdate();
        var sent = await fixture.Controller(author, notifications: failedNotifications, realtime: realtime).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Ответьте, пожалуйста" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        Assert.Equal(1, realtime.ChangedCount);
        Assert.True((await fixture.Db.InternalChatMessages.AsNoTracking().SingleAsync(item => item.Id == message.Id))
            .NotificationDispatchPending);

        var recoveredNotifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        Assert.True(await InternalChatNotificationRecoveryService.DispatchMessageAsync(
            fixture.Db, recoveredNotifications, message.Id, CancellationToken.None));
        Assert.False(await InternalChatNotificationRecoveryService.DispatchMessageAsync(
            fixture.Db, recoveredNotifications, message.Id, CancellationToken.None));
        var delivered = Assert.Single(((NotificationProxy)(object)recoveredNotifications).Events);
        Assert.Equal(colleague.Id, delivered.RecipientUserId);
        Assert.False((await fixture.Db.InternalChatMessages.AsNoTracking().SingleAsync(item => item.Id == message.Id))
            .NotificationDispatchPending);
    }

    [Fact]
    public async Task RecoveryWorkerClaimsOnlyDueMessages()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("worker-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("worker-colleague@example.test", "Коллега");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        { Name = "Фоновый повтор", MemberUserIds = [colleague.Id] }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var failedNotifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        ((NotificationProxy)(object)failedNotifications).FailNext = true;
        var sent = await fixture.Controller(author, notifications: failedNotifications).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Важный вопрос" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        var recoveredNotifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        using var services = new ServiceCollection()
            .AddScoped(_ => fixture.NewDb())
            .AddScoped(_ => recoveredNotifications)
            .BuildServiceProvider();
        var worker = new InternalChatNotificationRecoveryService(services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<InternalChatNotificationRecoveryService>.Instance);
        Assert.Equal(0, await worker.RunOnceAsync());
        await fixture.Db.InternalChatMessages.Where(item => item.Id == message.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.LastNotificationDispatchAttemptAt,
                DateTime.UtcNow.AddMinutes(-6)));
        Assert.Equal(1, await worker.RunOnceAsync());
        Assert.Equal(0, await worker.RunOnceAsync());
        Assert.Single(((NotificationProxy)(object)recoveredNotifications).Events);
    }

    [Fact]
    public async Task SendKeyIsScopedToAuthorAndThreadAndCannotResurrectDeletedMessage()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("send-key-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("send-key-colleague@example.test", "Коллега");
        var outsider = await fixture.AddUserAsync("send-key-outsider@example.test", "Посторонний");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        { Name = "Ключ отправки", MemberUserIds = [colleague.Id] }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var key = Guid.NewGuid();
        var request = new SendInternalChatMessageRequest { Text = "Сообщение", ClientRequestId = key };
        var first = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(author).SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
        var second = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(colleague).SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
        Assert.NotEqual(first.Id, second.Id);
        Assert.IsType<ForbidResult>((await fixture.Controller(outsider).SendMessage(thread.Id, request, CancellationToken.None)).Result);
        await fixture.Db.InternalChatMessages.Where(item => item.Id == first.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.DeletedAt, DateTime.UtcNow));
        Assert.IsType<ConflictObjectResult>((await fixture.Controller(author).SendMessage(thread.Id, request,
            CancellationToken.None)).Result);
        Assert.Equal(2, await fixture.Db.InternalChatMessages.CountAsync());
    }

    [Theory]
    [InlineData("copy")]
    [InlineData("database")]
    public async Task FailedAttachmentDoesNotPublishMessageOrThreadActivity(string failure)
    {
        var root = Path.Combine(Path.GetTempPath(), "pp_chat_atomic_" + Guid.NewGuid().ToString("N"));
        try
        {
            await using var fixture = await Fixture.CreateAsync(failure == "database" ? new RejectAttachmentSave() : null);
            var author = await fixture.AddUserAsync("atomic-chat-author@example.test", "Автор");
            var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
            {
                Name = "Атомарное вложение"
            }, CancellationToken.None);
            var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
            var before = await fixture.Db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            IFormFile file = failure == "copy" ? new FaultingChatFile()
                : new FormFile(new MemoryStream([1, 2, 3]), 0, 3, "file", "document.txt")
                { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var files = failure == "copy"
                ? new List<IFormFile>
                {
                    new FormFile(new MemoryStream([4, 5, 6]), 0, 3, "file", "first.txt")
                    { Headers = new HeaderDictionary(), ContentType = "text/plain" },
                    file
                }
                : new List<IFormFile> { file };

            await Assert.ThrowsAsync<IOException>(() => fixture.Controller(author, configuration: configuration).SendMessage(
                thread.Id, new SendInternalChatMessageRequest { Text = "Документ", Files = files }, CancellationToken.None));

            Assert.False(await fixture.Db.InternalChatMessages.AsNoTracking().AnyAsync(item => item.ThreadId == thread.Id));
            Assert.False(await fixture.Db.InternalChatAttachments.AsNoTracking().AnyAsync());
            var after = await fixture.Db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            Assert.Equal(before.LastMessageAt, after.LastMessageAt);
            Assert.Equal(before.UpdatedAt, after.UpdatedAt);
            var attachments = Path.Combine(root, "internal-chat-files", thread.Id.ToString());
            Assert.Empty(Directory.Exists(attachments) ? Directory.EnumerateFiles(attachments) : []);
        }
        finally
        {
            Assert.StartsWith("pp_chat_atomic_", Path.GetFileName(root), StringComparison.Ordinal);
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task FailedMessageDeletionKeepsAttachmentBytesAndDatabaseLink()
    {
        var root = Path.Combine(Path.GetTempPath(), "pp_chat_delete_" + Guid.NewGuid().ToString("N"));
        try
        {
            await using var fixture = await Fixture.CreateAsync(new RejectAttachmentDelete());
            var author = await fixture.AddUserAsync("delete-author@example.test", "Автор");
            var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
                { Name = "Удаление вложения" }, CancellationToken.None)).Result).Value);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            var file = new FormFile(new MemoryStream([7, 8, 9]), 0, 3, "file", "evidence.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author, configuration: configuration).SendMessage(channel.Id,
                    new SendInternalChatMessageRequest { Text = "Документ", Files = [file] }, CancellationToken.None)).Result).Value);
            var attachment = await fixture.Db.InternalChatAttachments.AsNoTracking().SingleAsync();
            var path = Path.Combine(root, "internal-chat-files", channel.Id.ToString(), attachment.StoredFileName);

            await Assert.ThrowsAsync<IOException>(() => fixture.Controller(author, configuration: configuration)
                .DeleteMessage(message.Id, CancellationToken.None));

            Assert.Equal(new byte[] { 7, 8, 9 }, await File.ReadAllBytesAsync(path));
            await using var independent = fixture.NewDb();
            Assert.Null((await independent.InternalChatMessages.AsNoTracking().SingleAsync(item => item.Id == message.Id)).DeletedAt);
            Assert.True(await independent.InternalChatAttachments.AsNoTracking().AnyAsync(item => item.Id == attachment.Id));
        }
        finally
        {
            Assert.StartsWith("pp_chat_delete_", Path.GetFileName(root), StringComparison.Ordinal);
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Theory]
    [InlineData("deleted", true)]
    [InlineData("conflict", false)]
    public async Task ManagedAttachmentDeletionUsesDomainTransactionAndNeverDeletesBytesEarly(string outcome, bool deleted)
    {
        var root = Path.Combine(Path.GetTempPath(), "pp_chat_managed_delete_" + Guid.NewGuid().ToString("N"));
        try
        {
            await using var fixture = await Fixture.CreateAsync();
            var author = await fixture.AddUserAsync("managed-delete-author@example.test", "Автор");
            var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
                { Name = "Управляемое удаление" }, CancellationToken.None)).Result).Value);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            var file = new FormFile(new MemoryStream([1, 3, 5]), 0, 3, "file", "evidence.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author, configuration: configuration).SendMessage(channel.Id,
                    new SendInternalChatMessageRequest { Text = "Материал", Files = [file] }, CancellationToken.None)).Result).Value);
            var attachment = await fixture.Db.InternalChatAttachments.AsNoTracking().SingleAsync();
            var path = Path.Combine(root, "internal-chat-files", channel.Id.ToString(), attachment.StoredFileName);
            var storage = new RecordingChatDeletion(fixture.Db, outcome);

            var result = await fixture.Controller(author, configuration: configuration, productStorageDeletion: storage)
                .DeleteMessage(message.Id, CancellationToken.None);

            if (deleted) Assert.IsType<NoContentResult>(result);
            else Assert.IsType<ObjectResult>(result);
            Assert.Equal(1, storage.Calls);
            Assert.Equal(LegacyStorageSources.InternalChat, storage.Source);
            Assert.Equal(attachment.Id, storage.FileId);
            Assert.Equal(path, storage.Path);
            Assert.Equal(new byte[] { 1, 3, 5 }, await File.ReadAllBytesAsync(path));
            await using var independent = fixture.NewDb();
            Assert.Equal(deleted, (await independent.InternalChatMessages.AsNoTracking()
                .SingleAsync(item => item.Id == message.Id)).DeletedAt.HasValue);
            Assert.Equal(!deleted, await independent.InternalChatAttachments.AsNoTracking()
                .AnyAsync(item => item.Id == attachment.Id));
        }
        finally
        {
            Assert.StartsWith("pp_chat_managed_delete_", Path.GetFileName(root), StringComparison.Ordinal);
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CommittedAttachmentRetainsItsBytesEvenIfRealtimeFails(bool failRealtime)
    {
        var root = Path.Combine(Path.GetTempPath(), "pp_chat_committed_" + Guid.NewGuid().ToString("N"));
        try
        {
            await using var fixture = await Fixture.CreateAsync();
            var author = await fixture.AddUserAsync("committed-chat-author@example.test", "Автор");
            var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
            {
                Name = "Проверенное вложение"
            }, CancellationToken.None);
            var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            var file = new FormFile(new MemoryStream([4, 5, 6]), 0, 3, "file", "document.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var requestId = Guid.NewGuid();
            var request = new SendInternalChatMessageRequest { Text = "Готово", Files = [file], ClientRequestId = requestId };
            var controller = fixture.Controller(author, configuration: configuration,
                realtime: failRealtime ? new RejectRealtimeUpdate() : NoOpRealtimeNotificationPublisher.Instance);
            var first = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await controller.SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
            var retry = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author, configuration: configuration).SendMessage(thread.Id, request, CancellationToken.None)).Result).Value);
            Assert.Equal(first.Id, retry.Id);
            Assert.IsType<ConflictObjectResult>((await fixture.Controller(author).SendMessage(thread.Id,
                new SendInternalChatMessageRequest { Text = "Другой текст", ClientRequestId = requestId },
                CancellationToken.None)).Result);

            var saved = await fixture.Db.InternalChatMessages.AsNoTracking()
                .Include(item => item.Attachments).SingleAsync(item => item.ThreadId == thread.Id);
            var attachment = Assert.Single(saved.Attachments);
            Assert.Equal(new byte[] { 4, 5, 6 }, await File.ReadAllBytesAsync(Path.Combine(root,
                "internal-chat-files", thread.Id.ToString(), attachment.StoredFileName)));
            Assert.Single(Directory.EnumerateFiles(Path.Combine(root, "internal-chat-files", thread.Id.ToString())));
            Assert.NotNull((await fixture.Db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id)).LastMessageAt);
        }
        finally
        {
            Assert.StartsWith("pp_chat_committed_", Path.GetFileName(root), StringComparison.Ordinal);
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task PostgreSqlAttachmentSaveFailureRollsBackMessageAndKeepsFilesOwned()
    {
        var raw = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
        if (string.IsNullOrWhiteSpace(raw))
        {
            Assert.False(string.Equals(Environment.GetEnvironmentVariable("CI"), "true", StringComparison.OrdinalIgnoreCase),
                "PAYPLANNER_TEST_POSTGRES must be configured in CI.");
            return;
        }
        var name = "pp_chat_atomic_" + Guid.NewGuid().ToString("N");
        var root = Path.Combine(Path.GetTempPath(), name);
        var adminSettings = new NpgsqlConnectionStringBuilder(raw) { Database = "postgres", Pooling = false };
        await using var admin = new NpgsqlConnection(adminSettings.ConnectionString);
        await admin.OpenAsync();
        var created = false;
        try
        {
            await using (var command = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", admin))
            {
                await command.ExecuteNonQueryAsync();
                created = true;
            }
            var settings = new NpgsqlConnectionStringBuilder(adminSettings.ConnectionString) { Database = name };
            var interceptor = new RejectAttachmentSave();
            await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(settings.ConnectionString).AddInterceptors(interceptor).Options);
            await db.Database.MigrateAsync();
            db.SystemSettings.Add(new SystemSetting { Key = "notifications.email.enabled", Value = "false" });
            var role = new Role { Name = "employee", Description = "Сотрудник" };
            var author = new User
            {
                Email = "atomic-postgres@example.test",
                FullName = "Автор",
                PasswordHash = "test",
                Role = role,
                IsActive = true,
                IsApproved = true
            };
            db.Users.Add(author);
            await db.SaveChangesAsync();
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            InternalChatController Controller()
            {
                var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
                return new InternalChatController(db, notifications, NoOpRealtimeNotificationPublisher.Instance,
                    configuration: configuration)
                {
                    ControllerContext = new ControllerContext
                    {
                        HttpContext = new DefaultHttpContext
                        {
                            User = new ClaimsPrincipal(new ClaimsIdentity(
                            [new Claim(ClaimTypes.NameIdentifier, author.Id.ToString()),
                                new Claim(ClaimTypes.Name, author.FullName)], "test"))
                        }
                    }
                };
            }
            var channel = await Controller().CreateChannel(new CreateInternalChatChannelRequest
            { Name = "PostgreSQL вложение" }, CancellationToken.None);
            var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channel.Result).Value);
            var before = await db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            var file = new FormFile(new MemoryStream([1, 2, 3]), 0, 3, "file", "document.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };

            await Assert.ThrowsAsync<IOException>(() => Controller().SendMessage(thread.Id,
                new SendInternalChatMessageRequest { Text = "Документ", Files = [file] }, CancellationToken.None));
            Assert.False(await db.InternalChatMessages.AsNoTracking().AnyAsync());
            Assert.False(await db.InternalChatAttachments.AsNoTracking().AnyAsync());
            var after = await db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            Assert.Equal(before.LastMessageAt, after.LastMessageAt);
            Assert.Equal(before.UpdatedAt, after.UpdatedAt);
            var directory = Path.Combine(root, "internal-chat-files", thread.Id.ToString());
            Assert.Empty(Directory.Exists(directory) ? Directory.EnumerateFiles(directory) : Array.Empty<string>());
        }
        finally
        {
            if (created)
            {
                await PostgreSqlMigratedTemplate.DropOwnedDatabaseAsync(admin, name);
            }
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            Assert.StartsWith("pp_chat_atomic_", Path.GetFileName(root), StringComparison.Ordinal);
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task PostgreSqlMessageDeletionCommitsBeforeRemovingLegacyBytes()
    {
        var raw = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
        if (string.IsNullOrWhiteSpace(raw))
        {
            Assert.False(string.Equals(Environment.GetEnvironmentVariable("CI"), "true", StringComparison.OrdinalIgnoreCase),
                "PAYPLANNER_TEST_POSTGRES must be configured in CI.");
            return;
        }
        var name = "pp_chat_delete_" + Guid.NewGuid().ToString("N");
        var root = Path.Combine(Path.GetTempPath(), name);
        var settings = new NpgsqlConnectionStringBuilder(raw) { Database = "postgres", Pooling = false };
        await using var admin = new NpgsqlConnection(settings.ConnectionString);
        await admin.OpenAsync();
        var created = false;
        try
        {
            await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", admin))
            { await create.ExecuteNonQueryAsync(); created = true; }
            settings.Database = name;
            await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(settings.ConnectionString).Options);
            await db.Database.MigrateAsync();
            db.SystemSettings.Add(new SystemSetting { Key = "notifications.email.enabled", Value = "false" });
            var author = new User
            {
                Email = "delete-postgres@example.test",
                FullName = "Автор",
                PasswordHash = "test",
                Role = new Role { Name = "employee", Description = "Сотрудник" },
                IsActive = true,
                IsApproved = true
            };
            db.Users.Add(author);
            await db.SaveChangesAsync();
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["FileStorage:RootPath"] = root }).Build();
            var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
            var controller = new InternalChatController(db, notifications, NoOpRealtimeNotificationPublisher.Instance,
                configuration: configuration)
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim(ClaimTypes.NameIdentifier, author.Id.ToString()),
                            new Claim(ClaimTypes.Name, author.FullName)], "test"))
                    }
                }
            };
            var createdChannel = await controller.CreateChannel(new CreateInternalChatChannelRequest
            { Name = "Удаление PostgreSQL" }, CancellationToken.None);
            var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(createdChannel.Result).Value);
            var message = new InternalChatMessage { ThreadId = channel.Id, AuthorUserId = author.Id, Text = "Файл" };
            var attachment = new InternalChatAttachment
            {
                Message = message,
                FileName = "evidence.txt",
                StoredFileName = Guid.NewGuid().ToString("N") + ".txt",
                ContentType = "text/plain",
                Size = 3,
                UploadedByUserId = author.Id
            };
            db.InternalChatAttachments.Add(attachment);
            await db.SaveChangesAsync();
            var path = Path.Combine(root, "internal-chat-files", channel.Id.ToString(), attachment.StoredFileName);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            await File.WriteAllBytesAsync(path, [1, 2, 3]);

            Assert.IsType<NoContentResult>(await controller.DeleteMessage(message.Id, CancellationToken.None));

            db.ChangeTracker.Clear();
            Assert.NotNull((await db.InternalChatMessages.AsNoTracking().SingleAsync(item => item.Id == message.Id)).DeletedAt);
            Assert.False(await db.InternalChatAttachments.AsNoTracking().AnyAsync(item => item.Id == attachment.Id));
            Assert.False(File.Exists(path));
        }
        finally
        {
            Assert.Matches("^pp_chat_delete_[a-f0-9]{32}$", name);
            if (created)
            {
                await PostgreSqlMigratedTemplate.DropOwnedDatabaseAsync(admin, name);
            }
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    private sealed class RejectRealtimeUpdate : IRealtimeNotificationPublisher
    {
        public Task PublishUserNotificationAsync(UserNotification notification, bool toastEnabled = true,
            CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task PublishTaskJournalChangedAsync(CancellationToken cancellationToken = default)
            => throw new IOException("Owned synthetic realtime failure.");
    }

    private sealed class CountingRealtimeUpdate : IRealtimeNotificationPublisher
    {
        public int ChangedCount { get; private set; }
        public Task PublishUserNotificationAsync(UserNotification notification, bool toastEnabled = true,
            CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task PublishTaskJournalChangedAsync(CancellationToken cancellationToken = default)
        {
            ChangedCount++;
            return Task.CompletedTask;
        }
    }

    private sealed class RejectAttachmentSave : SaveChangesInterceptor
    {
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context?.ChangeTracker.Entries<InternalChatMessage>()
                .Any(entry => entry.State == EntityState.Added && entry.Entity.Attachments.Count > 0) == true)
                throw new IOException("Owned synthetic database save failure.");
            return ValueTask.FromResult(result);
        }
    }

    private sealed class RejectAttachmentDelete : SaveChangesInterceptor
    {
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context?.ChangeTracker.Entries<InternalChatAttachment>()
                .Any(entry => entry.State == EntityState.Deleted) == true)
                throw new IOException("Owned synthetic attachment delete failure.");
            return ValueTask.FromResult(result);
        }
    }

    private sealed class RecordingChatDeletion(PaymentContext db, string outcome) : IProductStorageDeletionService
    {
        public int Calls { get; private set; }
        public string? Source { get; private set; }
        public long FileId { get; private set; }
        public string? Path { get; private set; }

        public Task<string> DeleteAsync(string source, long fileId, string name, string contentType,
            string compatibilityPath, int? actorId, CancellationToken ct)
        {
            Assert.NotNull(db.Database.CurrentTransaction);
            Assert.Equal("evidence.txt", name);
            Assert.Equal("text/plain", contentType);
            Assert.True(actorId > 0);
            Calls++;
            Source = source;
            FileId = fileId;
            Path = compatibilityPath;
            return Task.FromResult(outcome);
        }
    }

    private sealed class FaultingChatFile : IFormFile
    {
        public string ContentType { get; set; } = "text/plain";
        public string ContentDisposition { get; set; } = string.Empty;
        public IHeaderDictionary Headers { get; set; } = new HeaderDictionary();
        public long Length => 3;
        public string Name => "file";
        public string FileName => "document.txt";
        public Stream OpenReadStream() => new MemoryStream([1, 2, 3]);
        public void CopyTo(Stream target) => throw new IOException("Owned synthetic copy failure.");
        public async Task CopyToAsync(Stream target, CancellationToken cancellationToken = default)
        {
            await target.WriteAsync(new byte[] { 1 }, cancellationToken);
            throw new IOException("Owned synthetic copy failure.");
        }
    }

    [Theory]
    [InlineData("available")]
    [InlineData("unavailable")]
    [InlineData("deletedObject")]
    [InlineData("outsider")]
    [InlineData("removed")]
    [InlineData("deletedMessage")]
    public async Task DownloadAttachment_ManagedCopiesKeepMembershipAndDeletionGuards(string scenario)
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("managed-chat-author@example.test", "Автор");
        var member = await fixture.AddUserAsync("managed-chat-member@example.test", "Участник");
        var outsider = await fixture.AddUserAsync("managed-chat-outsider@example.test", "Посторонний");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Документы",
            MemberUserIds = [member.Id],
        }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Документ" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        var attachment = new InternalChatAttachment
        {
            MessageId = message.Id,
            FileName = "managed.txt",
            StoredFileName = "missing-managed.txt",
            ContentType = "text/plain",
            Size = 3,
            UploadedByUserId = author.Id,
        };
        fixture.Db.InternalChatAttachments.Add(attachment);
        await fixture.Db.SaveChangesAsync();
        if (scenario == "removed")
            await fixture.Db.InternalChatMembers.Where(item => item.ThreadId == thread.Id && item.UserId == member.Id)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.IsActive, false));
        if (scenario == "deletedMessage")
            await fixture.Db.InternalChatMessages.Where(item => item.Id == message.Id)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.DeletedAt, DateTime.UtcNow));
        var reader = new RecordingChatProductReader(scenario switch
        {
            "unavailable" => ProductStorageReadStatus.Unavailable,
            "deletedObject" => ProductStorageReadStatus.Deleted,
            _ => ProductStorageReadStatus.Available,
        });
        var result = await fixture.Controller(scenario == "outsider" ? outsider : member, productStorageReader: reader)
            .DownloadAttachment(attachment.Id, CancellationToken.None);
        if (scenario is "outsider" or "removed")
        {
            Assert.IsType<ForbidResult>(result);
            Assert.Equal(0, reader.Calls);
        }
        else if (scenario == "deletedMessage")
        {
            Assert.IsType<NotFoundResult>(result);
            Assert.Equal(0, reader.Calls);
        }
        else
        {
            Assert.Equal(1, reader.Calls);
            Assert.Equal(attachment.Id, reader.FileId);
            if (scenario == "unavailable") Assert.Equal(503, Assert.IsType<ObjectResult>(result).StatusCode);
            else if (scenario == "deletedObject") Assert.IsType<NotFoundResult>(result);
            else
            {
                var download = Assert.IsType<FileStreamResult>(result);
                Assert.Equal(attachment.FileName, download.FileDownloadName);
                Assert.True(download.EnableRangeProcessing);
                await using var stream = download.FileStream;
                using var memory = new MemoryStream();
                await stream.CopyToAsync(memory);
                Assert.Equal(new byte[] { 1, 2, 3 }, memory.ToArray());
            }
        }
    }

    [Theory]
    [InlineData(false, "visible")]
    [InlineData(true, "visible")]
    [InlineData(false, "revoked")]
    [InlineData(true, "revoked")]
    [InlineData(false, "deleted")]
    [InlineData(true, "deleted")]
    [InlineData(false, "hidden")]
    [InlineData(true, "hidden")]
    [InlineData(false, "canceled")]
    [InlineData(true, "canceled")]
    public async Task DownloadAttachment_RechecksManagedFileAfterProviderRead(bool postgres, string change)
    {
        await using var fixture = await CreateMigratedFixtureAsync(postgres, independentSqliteConnections: true);
        var author = await fixture.AddUserAsync("managed-read-author@example.test", "Автор");
        var member = await fixture.AddUserAsync("managed-read-member@example.test", "Участник");
        var (threadId, attachment) = await CaptureDownloadAttachmentAsync(fixture, author, member);

        await using var concurrent = CaptureFreshDb(fixture, independentSqlite: true);
        using var abort = new CancellationTokenSource();
        var reader = new ReplayChatProductReader(ProductStorageReadStatus.Available, async () =>
        {
            switch (change)
            {
                case "revoked":
                    await RemoveDownloadMemberAsync(concurrent, threadId, member.Id);
                    break;
                case "deleted":
                    var deletedAt = DateTime.UtcNow;
                    Assert.Equal(1, await concurrent.InternalChatMessages.Where(item => item.Id == attachment.MessageId)
                        .ExecuteUpdateAsync(set => set.SetProperty(item => item.DeletedAt, deletedAt)));
                    break;
                case "hidden":
                    var result = await fixture.Controller(member, db: concurrent)
                        .SetHistoryVisibility(threadId, Body(attachment.MessageId, 0), default);
                    Assert.IsType<OkObjectResult>(result.Result);
                    break;
                case "canceled":
                    abort.Cancel();
                    break;
            }
        });
        var controller = fixture.Controller(member, productStorageReader: reader);
        if (change == "canceled")
        {
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => controller.DownloadAttachment(attachment.Id, abort.Token));
        }
        else
        {
            var result = await controller.DownloadAttachment(attachment.Id, abort.Token);
            if (change == "revoked") Assert.IsType<ForbidResult>(result);
            else if (change is "deleted" or "hidden") Assert.IsType<NotFoundResult>(result);
            else
            {
                var file = Assert.IsType<FileStreamResult>(result);
                Assert.Equal(attachment.ContentType, file.ContentType);
                Assert.Equal(attachment.FileName, file.FileDownloadName);
                Assert.True(file.EnableRangeProcessing);
                Assert.Equal(0, reader.Disposals);
                await using var stream = file.FileStream;
                using var buffer = new MemoryStream();
                await stream.CopyToAsync(buffer);
                Assert.Equal(new byte[] { 4, 5, 6 }, buffer.ToArray());
            }
        }
        Assert.Equal(1, reader.Calls);
        Assert.Equal(1, reader.Disposals);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DownloadAttachment_RechecksAccessBeforeLegacyFallback(bool postgres)
    {
        await using var fixture = await CreateMigratedFixtureAsync(postgres, independentSqliteConnections: true);
        var author = await fixture.AddUserAsync("legacy-read-author@example.test", "Автор");
        var member = await fixture.AddUserAsync("legacy-read-member@example.test", "Участник");
        var (threadId, attachment) = await CaptureDownloadAttachmentAsync(fixture, author, member);
        using var root = new ChatOriginalRoot();
        var directory = Path.Combine(root.Path, "internal-chat-files", threadId.ToString());
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, attachment.StoredFileName);
        byte[] original = [1, 2, 3];
        await System.IO.File.WriteAllBytesAsync(path, original);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["FileStorage:RootPath"] = root.Path,
        }).Build();
        var initial = fixture.Controller(member, configuration: configuration,
            productStorageReader: new ReplayChatProductReader(ProductStorageReadStatus.Legacy, null));
        var download = Assert.IsType<PhysicalFileResult>(await initial.DownloadAttachment(attachment.Id, default));
        Assert.Equal(path, download.FileName);
        Assert.Equal(attachment.FileName, download.FileDownloadName);
        Assert.Equal(attachment.ContentType, download.ContentType);
        Assert.True(download.EnableRangeProcessing);

        await using var concurrent = CaptureFreshDb(fixture, independentSqlite: true);
        var reader = new ReplayChatProductReader(ProductStorageReadStatus.Legacy,
            () => RemoveDownloadMemberAsync(concurrent, threadId, member.Id));
        var revoked = fixture.Controller(member, configuration: configuration, productStorageReader: reader);
        Assert.IsType<ForbidResult>(await revoked.DownloadAttachment(attachment.Id, default));
        Assert.Equal(1, reader.Calls);
        Assert.Equal(original, await System.IO.File.ReadAllBytesAsync(path));
    }

    private static async Task<(int ThreadId, InternalChatAttachment Attachment)> CaptureDownloadAttachmentAsync(
        Fixture fixture, User author, User member)
    {
        var thread = await CaptureChannelAsync(fixture, author, member);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Документ" }, default);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        var attachment = new InternalChatAttachment
        {
            MessageId = message.Id,
            FileName = "chat.txt",
            StoredFileName = "chat.txt",
            ContentType = "text/plain",
            Size = 3,
            UploadedByUserId = author.Id,
        };
        fixture.Db.InternalChatAttachments.Add(attachment);
        await fixture.Db.SaveChangesAsync();
        return (thread.Id, attachment);
    }

    private static async Task RemoveDownloadMemberAsync(PaymentContext db, int threadId, int memberId)
        => Assert.Equal(1, await db.InternalChatMembers.Where(item => item.ThreadId == threadId && item.UserId == memberId)
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.IsActive, false)));

    private sealed class RecordingChatProductReader(ProductStorageReadStatus status) : IProductStorageReader
    {
        public int Calls { get; private set; }
        public long FileId { get; private set; }
        public Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            Calls++;
            FileId = fileId;
            Assert.Equal(LegacyStorageSources.InternalChat, source);
            return Task.FromResult(new ProductStorageReadResult(status, status == ProductStorageReadStatus.Available
                ? new(LegacyStorageSources.GetObjectId(source, fileId), 1, contentType, logicalName, 3, new MemoryStream([1, 2, 3]), "mirror")
                : null));
        }
    }

    [Fact]
    public async Task NoReplyReminder_OnlyAuthorCanEnable_AndAnotherPersonsReplyStopsIt()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("reminder-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("reminder-colleague@example.test", "Коллега");
        var outsider = await fixture.AddUserAsync("reminder-outsider@example.test", "Посторонний");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Обсуждение",
            MemberUserIds = [colleague.Id]
        }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Прошу ответить" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);

        Assert.IsType<ForbidResult>((await fixture.Controller(outsider).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await fixture.Controller(colleague).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None)).Result);
        var enabled = await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None);
        Assert.True(Assert.IsType<InternalChatMessageDto>(Assert.IsType<OkObjectResult>(enabled.Result).Value).NoReplyReminderEnabled);
        var dueAt = (await fixture.Db.InternalChatMessages.FindAsync(message.Id))!.NextNoReplyReminderAt;
        Assert.InRange(dueAt!.Value, DateTime.UtcNow.AddHours(23), DateTime.UtcNow.AddHours(25));
        await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None);
        Assert.Equal(dueAt, (await fixture.Db.InternalChatMessages.FindAsync(message.Id))!.NextNoReplyReminderAt);
        await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = false }, CancellationToken.None);
        Assert.Null((await fixture.Db.InternalChatMessages.FindAsync(message.Id))!.NextNoReplyReminderAt);
        await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None);

        await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Сам себе отвечаю", ReplyToMessageId = message.Id }, CancellationToken.None);
        Assert.NotNull((await fixture.Db.InternalChatMessages.FindAsync(message.Id))!.NextNoReplyReminderAt);
        await fixture.Controller(colleague).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Ответ", ReplyToMessageId = message.Id }, CancellationToken.None);
        Assert.Null((await fixture.Db.InternalChatMessages.FindAsync(message.Id))!.NextNoReplyReminderAt);
        Assert.IsType<BadRequestObjectResult>((await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None)).Result);
    }

    [Fact]
    public async Task NoReplyReminder_SendsOnceWhenDue_AndStopsAfterAccessRevoked()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("due-author@example.test", "Автор");
        var colleague = await fixture.AddUserAsync("due-colleague@example.test", "Коллега");
        var created = await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Обсуждение",
            MemberUserIds = [colleague.Id]
        }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Ожидаю ответа" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        await fixture.Controller(author).SetNoReplyReminder(message.Id,
            new SetInternalChatNoReplyReminderRequest { Enabled = true }, CancellationToken.None);
        var stored = (await fixture.Db.InternalChatMessages.FindAsync(message.Id))!;
        stored.NextNoReplyReminderAt = DateTime.UtcNow.AddMinutes(-1);
        await fixture.Db.SaveChangesAsync();

        var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        using var services = new ServiceCollection()
            .AddSingleton(fixture.Db)
            .AddSingleton(notifications)
            .BuildServiceProvider();
        var service = new InternalChatNoReplyReminderService(services.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<InternalChatNoReplyReminderService>.Instance);
        Assert.Equal(1, await service.RunOnceAsync());
        Assert.Equal(0, await service.RunOnceAsync());
        var reminderEvents = ((NotificationProxy)(object)notifications).Events;
        Assert.Single(reminderEvents);
        Assert.Equal(UserNotificationTypes.ChatNoReplyReminder, reminderEvents[0].Type);
        Assert.Equal(author.Id, reminderEvents[0].RecipientUserId);

        stored.NextNoReplyReminderAt = DateTime.UtcNow.AddMinutes(-1);
        var member = await fixture.Db.InternalChatMembers.SingleAsync(item => item.ThreadId == thread.Id && item.UserId == author.Id);
        member.IsActive = false;
        await fixture.Db.SaveChangesAsync();
        Assert.Equal(0, await service.RunOnceAsync());
        Assert.Null(stored.NextNoReplyReminderAt);
        Assert.Single(reminderEvents);
    }

    [Fact]
    public async Task OpenTaskChat_AllowsOnlyTaskParticipants_AndSynchronizesMembers()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("author@example.test", "Автор");
        var assignee = await fixture.AddUserAsync("assignee@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("observer@example.test", "Наблюдатель");
        var outsider = await fixture.AddUserAsync("outsider@example.test", "Посторонний");
        var task = await fixture.AddTaskAsync(author.Id, assignee.Id, observer.Id);

        var outsiderResult = await fixture.Controller(outsider).OpenTaskChat(task.Id, CancellationToken.None);
        Assert.IsType<ForbidResult>(outsiderResult.Result);

        var result = await fixture.Controller(assignee).OpenTaskChat(task.Id, CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var dto = Assert.IsType<InternalChatThreadDto>(ok.Value);
        Assert.Equal(InternalChatThreadKinds.Task, dto.Kind);
        Assert.Equal(task.Id, dto.TaskJournalItemId);

        var members = await fixture.Db.InternalChatMembers.Where(item => item.ThreadId == dto.Id && item.IsActive).Select(item => item.UserId).ToListAsync();
        Assert.Equal([author.Id, assignee.Id, observer.Id], members.Order().ToArray());

        var posted = await fixture.Controller(author).SendMessage(dto.Id,
            new SendInternalChatMessageRequest { Text = "Посмотрите приложенные документы" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(posted.Result).Value);
        var reopened = await fixture.Controller(assignee).OpenTaskChat(task.Id, CancellationToken.None);
        var unread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(reopened.Result).Value);
        Assert.Equal(1, unread.UnreadCount);
        Assert.Equal(message.Id, unread.FirstUnreadMessageId);
    }

    [Fact]
    public async Task OpenTaskChat_UsesThreadCreatedByConcurrentRequest()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("race-author@example.test", "Постановщик");
        var assignee = await fixture.AddUserAsync("race-assignee@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("race-observer@example.test", "Наблюдатель");
        var task = await fixture.AddTaskAsync(author.Id, assignee.Id, observer.Id);

        var connection = fixture.Db.Database.GetDbConnection();
        var winnerOptions = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
        await using var winnerDb = new PaymentContext(winnerOptions);
        var interceptor = new ConcurrentTaskChatCreationInterceptor(async () =>
        {
            winnerDb.InternalChatThreads.Add(new InternalChatThread
            {
                Kind = InternalChatThreadKinds.Task,
                Name = task.Title,
                TaskJournalItemId = task.Id,
                CreatedByUserId = author.Id,
                Members =
                [
                    new InternalChatMember { UserId = author.Id, Role = "owner" },
                    new InternalChatMember { UserId = assignee.Id },
                    new InternalChatMember { UserId = observer.Id }
                ]
            });
            await winnerDb.SaveChangesAsync();
        });
        var contenderOptions = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).AddInterceptors(interceptor).Options;
        await using var contenderDb = new PaymentContext(contenderOptions);

        var result = await fixture.Controller(assignee, contenderDb).OpenTaskChat(task.Id, CancellationToken.None);
        var dto = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(task.Id, dto.TaskJournalItemId);
        Assert.Equal(3, dto.MemberUserIds.Count);
        Assert.Equal(1, await winnerDb.InternalChatThreads.CountAsync(item => item.TaskJournalItemId == task.Id));
    }

    [Theory]
    [InlineData("all", true)]
    [InlineData("responsible", true)]
    [InlineData("creator", true)]
    [InlineData("department", true)]
    [InlineData("own-other", false)]
    [InlineData("other-department", false)]
    [InlineData("revoked", false)]
    [InlineData("inactive", false)]
    [InlineData("unapproved", false)]
    public async Task RequestTaskChat_ListAndSearchRespectTheCurrentRequestScope(string change, bool allowed)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, reader, request, task, threadId) = await SeedRequestTaskChatAsync(fixture);
        var chat = fixture.Controller(reader);
        var permission = await fixture.Db.RolePermissions.SingleAsync(p =>
            p.RoleId == reader.RoleId && p.Section == RolePermissionCatalog.Requests);
        permission.ViewScope = change switch
        {
            "responsible" or "creator" or "own-other" => DataVisibilityScope.Own,
            "department" or "other-department" => DataVisibilityScope.Department,
            _ => DataVisibilityScope.All
        };
        if (change == "responsible") request.ResponsibleUserId = reader.Id;
        if (change == "creator") request.CreatedByUserId = reader.Id;
        if (change == "revoked") permission.CanView = false;
        if (change == "inactive") reader.IsActive = false;
        if (change == "unapproved") reader.IsApproved = false;
        reader.Department = change == "department" ? author.Department : "Legal";
        await fixture.Db.SaveChangesAsync();

        var list = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(
            Assert.IsType<OkObjectResult>((await chat.GetThreads(default)).Result).Value);
        if (allowed)
        {
            var visible = Assert.Single(list);
            Assert.Equal(threadId, visible.Id);
            Assert.Equal(task.Id, visible.TaskJournalItemId);
        }
        else
        {
            Assert.Empty(list);
        }
        var search = await chat.GetMessages(threadId, null, "PRIVATE", null, null, null, ct: default);
        if (allowed)
        {
            var page = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(search.Result).Value);
            Assert.Equal("PRIVATE request discussion", Assert.Single(page.Items).Text);
            Assert.IsType<OkObjectResult>((await chat.OpenTaskChat(task.Id, default)).Result);
        }
        else
        {
            AssertRequestChatDenied(search.Result);
            AssertRequestChatDenied((await chat.OpenTaskChat(task.Id, default)).Result);
        }
    }

    [Theory]
    [InlineData("assignee")]
    [InlineData("observer")]
    [InlineData("guest")]
    public async Task RequestTaskChat_ChangingRoleAccessRevokesOnlyRequestThreads(string membership)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, reader, request, task, threadId) = await SeedRequestTaskChatAsync(fixture);
        if (membership == "observer")
        {
            var observerId = Assert.Single(task.Participants).UserId;
            reader = await fixture.Db.Users.SingleAsync(user => user.Id == observerId);
        }
        if (membership == "guest")
        {
            reader = await fixture.AddUserAsync("request-guest@example.test", "Guest");
            Assert.IsType<NoContentResult>(await fixture.Controller(author).UpdateTaskGuests(threadId,
                new UpdateInternalChatGuestsRequest { GuestUserIds = [reader.Id] }, default));
        }
        var chat = fixture.Controller(reader);
        Assert.IsType<OkObjectResult>((await chat.OpenTaskChat(task.Id, default)).Result);
        var ordinary = await fixture.AddTaskAsync(author.Id, reader.Id, author.Id);
        ordinary.ClientCaseId = task.ClientCaseId;
        ordinary.ClientId = task.ClientId;
        ordinary.Title = "Ordinary case task";
        await fixture.Db.SaveChangesAsync();
        var ordinaryThread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(
            (await chat.OpenTaskChat(ordinary.Id, default)).Result).Value);

        // Change the live permission without refreshing tracked users or the controller.
        var permissions = fixture.Db.RolePermissions.Where(p =>
            p.RoleId == reader.RoleId && p.Section == RolePermissionCatalog.Requests);
        Assert.Equal(1, await permissions.ExecuteUpdateAsync(set => set.SetProperty(p => p.CanView, false)));

        var list = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(
            Assert.IsType<OkObjectResult>((await chat.GetThreads(default)).Result).Value);
        Assert.Equal(ordinaryThread.Id, Assert.Single(list).Id);
        Assert.IsType<OkObjectResult>((await chat.OpenTaskChat(ordinary.Id, default)).Result);
        AssertRequestChatDenied((await chat.OpenTaskChat(task.Id, default)).Result);
        AssertRequestChatDenied((await chat.GetMessages(threadId, null, "PRIVATE", null, null, null, ct: default)).Result);
        AssertRequestChatDenied((await chat.SendMessage(threadId,
            new SendInternalChatMessageRequest { Text = "After revocation" }, default)).Result);
        AssertRequestChatDenied(await chat.MarkRead(threadId, new MarkInternalChatReadRequest(), default));
        AssertRequestChatDenied(await chat.SetPersonalState(threadId,
            new UpdateInternalChatPersonalStateRequest { State = "archived" }, default));
        AssertRequestChatDenied(await chat.SetNotificationMode(threadId,
            new UpdateInternalChatNotificationModeRequest { Mode = InternalChatNotificationModes.Muted }, default));
        var member = await fixture.Db.InternalChatMembers.AsNoTracking().SingleAsync(row =>
            row.UserId == reader.Id && row.ThreadId == threadId);
        Assert.Null(member.LastReadMessageId);
        Assert.False(member.IsArchived);
        Assert.Equal(InternalChatNotificationModes.All, member.NotificationMode);
        Assert.Equal(1, await fixture.Db.InternalChatMessages.CountAsync(message => message.ThreadId == threadId));
        Assert.Equal(request.Id, (await fixture.Db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == task.Id)).SalesRequestId);

        Assert.Equal(1, await permissions.ExecuteUpdateAsync(set => set.SetProperty(p => p.CanView, true)));
        Assert.IsType<OkObjectResult>((await chat.OpenTaskChat(task.Id, default)).Result);
    }

    [Fact]
    public async Task RequestTaskChat_BroadInboxAccessStillRequiresRequestAndSourceThread()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, reader, _, task, threadId) = await SeedRequestTaskChatAsync(fixture);
        var db = fixture.Db;
        foreach (var section in new[] { RolePermissionCatalog.Cases, RolePermissionCatalog.Accounts,
            RolePermissionCatalog.Payments, RolePermissionCatalog.Acts, RolePermissionCatalog.Contracts })
        {
            db.RolePermissions.Add(new RolePermission
            {
                RoleId = reader.RoleId,
                Section = section,
                CanView = true,
                ViewScope = DataVisibilityScope.All
            });
        }
        var ordinary = await fixture.AddTaskAsync(author.Id, reader.Id, Assert.Single(task.Participants).UserId!.Value);
        db.UserNotifications.AddRange(
            new UserNotification
            {
                RecipientUserId = reader.Id,
                Type = UserNotificationTypes.ChatTaskCreated,
                ObjectType = "internalChat",
                ObjectId = threadId,
                TaskJournalItemId = ordinary.Id,
                EventKey = "request-chat"
            },
            new UserNotification
            {
                RecipientUserId = reader.Id,
                Type = UserNotificationTypes.TaskAssigned,
                ObjectType = "task",
                ObjectId = task.Id,
                TaskJournalItemId = task.Id,
                EventKey = "request-task"
            },
            new UserNotification
            {
                RecipientUserId = reader.Id,
                Type = UserNotificationTypes.TaskAssigned,
                ObjectType = "task",
                ObjectId = task.Id,
                EventKey = "request-task-by-id"
            },
            new UserNotification
            {
                RecipientUserId = reader.Id,
                Type = UserNotificationTypes.TaskAssigned,
                ObjectType = "task",
                ObjectId = ordinary.Id,
                TaskJournalItemId = ordinary.Id,
                EventKey = "ordinary-task"
            });
        await db.SaveChangesAsync();
        var inbox = new NotificationInboxController(db) { ControllerContext = fixture.Controller(reader).ControllerContext };
        async Task<int> Unread() => Assert.IsType<int>(Assert.IsType<OkObjectResult>((await inbox.GetUnreadCount(default)).Result).Value);
        Assert.Equal(4, await Unread());
        var permission = await db.RolePermissions.SingleAsync(p => p.RoleId == reader.RoleId && p.Section == RolePermissionCatalog.Requests);
        permission.CanView = false;
        await db.SaveChangesAsync();
        Assert.Equal(1, await Unread());
    }

    [Fact]
    public async Task RequestTaskChat_GuestInvitationAndRetryCannotBypassScope()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, reader, _, task, threadId) = await SeedRequestTaskChatAsync(fixture);
        var guest = await fixture.AddUserAsync("other-guest@example.test", "Guest");
        var chat = fixture.Controller(author);
        var invite = new UpdateInternalChatGuestsRequest { GuestUserIds = [guest.Id] };
        var permission = await fixture.Db.RolePermissions.SingleAsync(p =>
            p.RoleId == reader.RoleId && p.Section == RolePermissionCatalog.Requests);
        permission.ViewScope = DataVisibilityScope.Own;
        var message = await fixture.Db.InternalChatMessages.SingleAsync(m => m.ThreadId == threadId);
        message.NotificationDispatchPending = true;
        await fixture.Db.SaveChangesAsync();

        Assert.IsType<BadRequestObjectResult>(await chat.UpdateTaskGuests(threadId, invite, default));
        Assert.False(await fixture.Db.InternalChatMembers.AnyAsync(m => m.ThreadId == threadId && m.UserId == guest.Id));
        var opened = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(
            (await chat.OpenTaskChat(task.Id, default)).Result).Value);
        Assert.Equal(author.Id, Assert.Single(opened.MemberUserIds));
        var notifications = DispatchProxy.Create<INotificationService, NotificationProxy>();
        Assert.True(await InternalChatNotificationRecoveryService.DispatchMessageAsync(fixture.Db, notifications, message.Id, default));
        Assert.Empty(((NotificationProxy)(object)notifications).Events);

        permission.ViewScope = DataVisibilityScope.All;
        await fixture.Db.SaveChangesAsync();
        Assert.IsType<NoContentResult>(await chat.UpdateTaskGuests(threadId, invite, default));
        permission.CanView = false;
        await fixture.Db.SaveChangesAsync();
        opened = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(
            (await chat.OpenTaskChat(task.Id, default)).Result).Value);
        Assert.Empty(opened.GuestUserIds);
        Assert.IsType<NoContentResult>(await chat.UpdateTaskGuests(threadId, new UpdateInternalChatGuestsRequest(), default));
        Assert.False(await fixture.Db.InternalChatMembers.AnyAsync(m => m.ThreadId == threadId && m.UserId == guest.Id && m.IsActive));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RequestTaskChat_TaskFromMessagePreservesRequestAndChecksAssignee(bool allowed)
    {
        await using var fixture = await Fixture.CreateAsync();
        var (author, reader, request, original, threadId) = await SeedRequestTaskChatAsync(fixture);
        var message = await fixture.Db.InternalChatMessages.SingleAsync(m => m.ThreadId == threadId);
        var permission = await fixture.Db.RolePermissions.SingleAsync(p =>
            p.RoleId == reader.RoleId && p.Section == RolePermissionCatalog.Requests);
        permission.CanView = allowed;
        await fixture.Db.SaveChangesAsync();
        var result = await fixture.Controller(author).CreateTaskFromMessage(message.Id,
            new CreateTaskFromInternalChatMessageRequest
            {
                Title = "Follow up",
                AssigneeUserId = reader.Id,
                DueAt = DateTime.UtcNow.AddDays(2)
            }, default);
        var created = await fixture.Db.TaskJournalItems.AsNoTracking().SingleOrDefaultAsync(t => t.Id != original.Id);
        if (allowed)
        {
            Assert.IsType<OkObjectResult>(result.Result);
            Assert.NotNull(created);
            Assert.Equal(request.Id, created.SalesRequestId);
            Assert.Equal(message.Text, created.Description);
        }
        else
        {
            AssertRequestChatDenied(result.Result);
            Assert.Null(created);
            Assert.Equal(1, await fixture.Db.InternalChatMessages.CountAsync());
        }
    }

    [Fact]
    public async Task RequestTaskChat_ObserverSubscriptionDoesNotGrantAccessEvenWithRequestPermission()
    {
        await using var fixture = await Fixture.CreateAsync();
        var (_, _, _, task, threadId) = await SeedRequestTaskChatAsync(fixture);
        var participant = Assert.Single(task.Participants);
        participant.IsObserverSubscription = true;
        await fixture.Db.SaveChangesAsync();
        var observer = await fixture.Db.Users.SingleAsync(user => user.Id == participant.UserId);
        var chat = fixture.Controller(observer);
        AssertRequestChatDenied((await chat.OpenTaskChat(task.Id, default)).Result);
        AssertRequestChatDenied((await chat.GetMessages(threadId, null, null, null, null, null)).Result);
    }

    private static void AssertRequestChatDenied(IActionResult? result)
        => Assert.True(result is ForbidResult or NotFoundResult or NotFoundObjectResult, $"Expected denied chat access, got {result?.GetType().Name}.");

    private static async Task<(User Author, User Reader, SalesRequest Request, TaskJournalItem Task, int ThreadId)>
        SeedRequestTaskChatAsync(Fixture fixture)
    {
        var db = fixture.Db;
        var author = await fixture.AddUserAsync("request-author@example.test", "Manager");
        var reader = await fixture.AddUserAsync("request-reader@example.test", "Assignee");
        var observer = await fixture.AddUserAsync("request-observer@example.test", "Observer");
        author.Role = new Role { Name = "admin", Description = "Admin" };
        author.Department = "Sales";
        db.RolePermissions.AddRange(
            new RolePermission { RoleId = reader.RoleId, Section = RolePermissionCatalog.Tasks, CanView = true, ViewScope = DataVisibilityScope.All },
            new RolePermission { RoleId = reader.RoleId, Section = RolePermissionCatalog.Requests, CanView = true, ViewScope = DataVisibilityScope.All });
        var status = new SalesRequestStatus { Key = "chat-privacy", Title = "Privacy" };
        var clientCase = new ClientCase { Client = new Client { Name = "Client" }, Title = "Existing case" };
        db.SalesRequestStatuses.Add(status);
        db.ClientCases.Add(clientCase);
        await db.SaveChangesAsync();
        var request = new SalesRequest
        {
            ClientId = clientCase.ClientId!.Value,
            ClientCaseId = clientCase.Id,
            StatusId = status.Id,
            CreatedByUserId = author.Id,
            ResponsibleUserId = author.Id,
            Summary = "Private request"
        };
        db.SalesRequests.Add(request);
        await db.SaveChangesAsync();
        var task = await fixture.AddTaskAsync(author.Id, reader.Id, observer.Id);
        task.ClientCaseId = clientCase.Id;
        task.ClientId = clientCase.ClientId;
        task.SalesRequestId = request.Id;
        await db.SaveChangesAsync();
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(author).OpenTaskChat(task.Id, default)).Result).Value);
        db.InternalChatMessages.Add(new InternalChatMessage
        {
            ThreadId = thread.Id,
            AuthorUserId = author.Id,
            Text = "PRIVATE request discussion"
        });
        await db.SaveChangesAsync();
        return (author, reader, request, task, thread.Id);
    }

    [Fact]
    public async Task TaskGuest_CanReadOnlyWhileInvited_AndCannotBeAddedByExecutor()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("guest-author@example.test", "Постановщик");
        var assignee = await fixture.AddUserAsync("guest-assignee@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("guest-observer@example.test", "Наблюдатель");
        var accountant = await fixture.AddUserAsync("guest-accountant@example.test", "Бухгалтер");
        var task = await fixture.AddTaskAsync(author.Id, assignee.Id, observer.Id);
        var opened = await fixture.Controller(author).OpenTaskChat(task.Id, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(opened.Result).Value);

        Assert.IsType<ForbidResult>(await fixture.Controller(assignee).UpdateTaskGuests(thread.Id,
            new UpdateInternalChatGuestsRequest { GuestUserIds = [accountant.Id] }, CancellationToken.None));
        Assert.IsType<NoContentResult>(await fixture.Controller(author).UpdateTaskGuests(thread.Id,
            new UpdateInternalChatGuestsRequest { GuestUserIds = [accountant.Id] }, CancellationToken.None));
        Assert.DoesNotContain(task.Participants, participant => participant.UserId == accountant.Id);
        Assert.IsType<OkObjectResult>((await fixture.Controller(accountant).OpenTaskChat(task.Id, CancellationToken.None)).Result);
        Assert.IsType<OkObjectResult>((await fixture.Controller(accountant).GetMessages(thread.Id,
            null, null, null, null, null, false, 50, CancellationToken.None)).Result);

        var attachmentMessage = new InternalChatMessage { ThreadId = thread.Id, AuthorUserId = author.Id, Text = "Документ" };
        fixture.Db.InternalChatMessages.Add(attachmentMessage);
        await fixture.Db.SaveChangesAsync();
        var attachment = new InternalChatAttachment
        {
            MessageId = attachmentMessage.Id,
            FileName = "report.txt",
            StoredFileName = "report.txt",
            UploadedByUserId = author.Id,
            Size = 1
        };
        fixture.Db.InternalChatAttachments.Add(attachment);
        await fixture.Db.SaveChangesAsync();
        Assert.IsType<NotFoundResult>(await fixture.Controller(accountant).DownloadAttachment(attachment.Id, CancellationToken.None));

        Assert.IsType<NoContentResult>(await fixture.Controller(author).UpdateTaskGuests(thread.Id,
            new UpdateInternalChatGuestsRequest(), CancellationToken.None));
        Assert.IsType<ForbidResult>((await fixture.Controller(accountant).GetMessages(thread.Id,
            null, null, null, null, null, false, 50, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await fixture.Controller(accountant).OpenTaskChat(task.Id, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>(await fixture.Controller(accountant).DownloadAttachment(attachment.Id, CancellationToken.None));
    }

    [Fact]
    public async Task ObserverSubscription_DoesNotAuthorizeChatEvenWithAStaleMembership()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("obs-chat-author@example.test", "Постановщик");
        var executor = await fixture.AddUserAsync("obs-chat-executor@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("obs-chat-recipient@example.test", "Наблюдатель");
        var task = await fixture.AddTaskAsync(author.Id, executor.Id, observer.Id);
        var oldThread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(observer).OpenTaskChat(task.Id, default)).Result).Value);
        var message = new InternalChatMessage { ThreadId = oldThread.Id, AuthorUserId = author.Id, Text = "История" };
        fixture.Db.InternalChatMessages.Add(message);
        await fixture.Db.SaveChangesAsync();
        var attachment = new InternalChatAttachment
        {
            MessageId = message.Id,
            FileName = "test.txt",
            Size = 1,
            StoredFileName = "test.txt",
            UploadedByUserId = author.Id
        };
        fixture.Db.InternalChatAttachments.Add(attachment);
        var participant = task.Participants.Single(item => item.UserId == observer.Id);
        participant.IsObserverSubscription = true;
        await fixture.Db.SaveChangesAsync();

        var chat = fixture.Controller(observer);
        Assert.IsType<ForbidResult>((await chat.OpenTaskChat(task.Id, default)).Result);
        Assert.IsType<ForbidResult>((await chat.GetMessages(oldThread.Id, null, null, null, null, null, false, 50, default)).Result);
        Assert.IsType<ForbidResult>((await chat.SendMessage(oldThread.Id, new SendInternalChatMessageRequest { Text = "Попытка" }, default)).Result);
        Assert.IsType<ForbidResult>(await chat.DownloadAttachment(attachment.Id, default));
        await using var stream = new MemoryStream([1]);
        var file = new Microsoft.AspNetCore.Http.FormFile(stream, 0, 1, "Files", "test.txt");
        Assert.IsType<ForbidResult>((await chat.SendMessage(oldThread.Id, new SendInternalChatMessageRequest { Files = [file] }, default)).Result);

        Assert.IsType<NoContentResult>(await fixture.Controller(author).UpdateTaskGuests(oldThread.Id,
            new UpdateInternalChatGuestsRequest { GuestUserIds = [observer.Id] }, default));
        Assert.IsType<OkObjectResult>((await chat.GetMessages(oldThread.Id, null, null, null, null, null, false, 50, default)).Result);
        Assert.IsType<CreatedAtActionResult>((await chat.SendMessage(oldThread.Id, new SendInternalChatMessageRequest { Text = "Ответ гостя" }, default)).Result);
    }

    [Fact]
    public async Task RemovedTaskParticipant_LosesChatAndAttachmentAccessWithoutReopeningTask()
    {
        await using var fixture = await Fixture.CreateAsync();
        var author = await fixture.AddUserAsync("removed-author@example.test", "Постановщик");
        var assignee = await fixture.AddUserAsync("removed-assignee@example.test", "Исполнитель");
        var observer = await fixture.AddUserAsync("removed-observer@example.test", "Наблюдатель");
        var task = await fixture.AddTaskAsync(author.Id, assignee.Id, observer.Id);
        var opened = await fixture.Controller(author).OpenTaskChat(task.Id, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(opened.Result).Value);
        var sent = await fixture.Controller(author).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Конфиденциальная переписка" }, CancellationToken.None);
        Assert.IsType<CreatedAtActionResult>(sent.Result);

        fixture.Db.TaskJournalParticipants.RemoveRange(task.Participants);
        await fixture.Db.SaveChangesAsync();
        var list = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(observer).GetThreads(CancellationToken.None)).Result).Value);
        Assert.DoesNotContain(list, item => item.Id == thread.Id);
        Assert.IsType<ForbidResult>((await fixture.Controller(observer).GetMessages(thread.Id,
            null, null, null, null, null, false, 50, CancellationToken.None)).Result);
        Assert.IsType<ForbidResult>((await fixture.Controller(observer).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Ответ после исключения" }, CancellationToken.None)).Result);
    }

    [Fact]
    public async Task PersonalHideAndArchive_AffectOnlyOwnerAndHiddenChatReturnsOnNewMessage()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("hide-owner@example.test", "Владелец");
        var colleague = await fixture.AddUserAsync("hide-colleague@example.test", "Коллега");
        var created = await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Обсуждение",
            MemberUserIds = [colleague.Id]
        }, CancellationToken.None);
        var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        Assert.IsType<NoContentResult>(await fixture.Controller(owner).SetPersonalState(thread.Id,
            new UpdateInternalChatPersonalStateRequest { State = "hidden" }, CancellationToken.None));
        var hidden = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        Assert.DoesNotContain(hidden, item => item.Id == thread.Id);
        var colleagueList = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(colleague).GetThreads(CancellationToken.None)).Result).Value);
        Assert.Contains(colleagueList, item => item.Id == thread.Id);

        await fixture.Controller(colleague).SendMessage(thread.Id,
            new SendInternalChatMessageRequest { Text = "Новая сверка" }, CancellationToken.None);
        var restored = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        Assert.Contains(restored, item => item.Id == thread.Id && item.UnreadCount == 1);

        Assert.IsType<NoContentResult>(await fixture.Controller(owner).SetPersonalState(thread.Id,
            new UpdateInternalChatPersonalStateRequest { State = "archived" }, CancellationToken.None));
        var archived = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        Assert.Contains(archived, item => item.Id == thread.Id && item.IsArchived);
        Assert.IsType<BadRequestObjectResult>(await fixture.Controller(owner).SetPersonalState(thread.Id,
            new UpdateInternalChatPersonalStateRequest { State = "deleted" }, CancellationToken.None));
    }

    [Fact]
    public async Task OpenDirect_ReusesSingleThreadRegardlessOfParticipantOrder()
    {
        await using var fixture = await Fixture.CreateAsync();
        var first = await fixture.AddUserAsync("first@example.test", "Первый");
        var second = await fixture.AddUserAsync("second@example.test", "Второй");

        var firstResult = await fixture.Controller(first).OpenDirect(second.Id, CancellationToken.None);
        var created = Assert.IsType<CreatedAtActionResult>(firstResult.Result);
        var firstDto = Assert.IsType<InternalChatThreadDto>(created.Value);
        var secondResult = await fixture.Controller(second).OpenDirect(first.Id, CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(secondResult.Result);
        var secondDto = Assert.IsType<InternalChatThreadDto>(ok.Value);

        Assert.Equal(firstDto.Id, secondDto.Id);
        Assert.Equal(1, await fixture.Db.InternalChatThreads.CountAsync(item => item.Kind == InternalChatThreadKinds.Direct));
        Assert.Equal(2, await fixture.Db.InternalChatMembers.CountAsync(item => item.ThreadId == firstDto.Id));
    }

    [Fact]
    public async Task OpenDirect_UsesThreadCreatedByConcurrentRequest()
    {
        await using var fixture = await Fixture.CreateAsync();
        var first = await fixture.AddUserAsync("direct-race-first@example.test", "Первый");
        var second = await fixture.AddUserAsync("direct-race-second@example.test", "Второй");
        var directKey = first.Id < second.Id ? $"{first.Id}:{second.Id}" : $"{second.Id}:{first.Id}";

        var connection = fixture.Db.Database.GetDbConnection();
        var winnerOptions = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options;
        await using var winnerDb = new PaymentContext(winnerOptions);
        var interceptor = new ConcurrentTaskChatCreationInterceptor(async () =>
        {
            winnerDb.InternalChatThreads.Add(new InternalChatThread
            {
                Kind = InternalChatThreadKinds.Direct,
                Name = "Первый / Второй",
                DirectKey = directKey,
                CreatedByUserId = second.Id,
                Members =
                [
                    new InternalChatMember { UserId = first.Id, Role = "member" },
                    new InternalChatMember { UserId = second.Id, Role = "member" }
                ]
            });
            await winnerDb.SaveChangesAsync();
        });
        var contenderOptions = new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).AddInterceptors(interceptor).Options;
        await using var contenderDb = new PaymentContext(contenderOptions);

        var result = await fixture.Controller(first, contenderDb).OpenDirect(second.Id, CancellationToken.None);
        var dto = Assert.IsType<InternalChatThreadDto>(Assert.IsType<OkObjectResult>(result.Result).Value);
        Assert.Equal(2, dto.MemberUserIds.Count);
        Assert.Equal(1, await winnerDb.InternalChatThreads.CountAsync(item => item.DirectKey == directKey));
    }

    [Fact]
    public async Task Messages_EnforceOwnershipMembershipAndPinLimit()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("owner@example.test", "Владелец");
        var member = await fixture.AddUserAsync("member@example.test", "Участник");
        var outsider = await fixture.AddUserAsync("outside@example.test", "Посторонний");
        var channelResult = await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Рабочий канал",
            MemberUserIds = [member.Id]
        }, CancellationToken.None);
        var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channelResult.Result).Value);

        var outsiderRead = await fixture.Controller(outsider).GetMessages(channel.Id, null, null, null, null, null, false, 50, CancellationToken.None);
        Assert.IsType<ForbidResult>(outsiderRead.Result);

        var sent = new List<InternalChatMessageDto>();
        for (var index = 1; index <= 4; index++)
        {
            var result = await fixture.Controller(member).SendMessage(channel.Id, new SendInternalChatMessageRequest { Text = $"Сообщение {index}" }, CancellationToken.None);
            sent.Add(Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(result.Result).Value));
        }

        for (var index = 0; index < 3; index++)
            Assert.IsType<NoContentResult>(await fixture.Controller(owner).TogglePin(sent[index].Id, new PinInternalChatMessageRequest { Pinned = true }, CancellationToken.None));
        Assert.IsType<ConflictObjectResult>(await fixture.Controller(owner).TogglePin(sent[3].Id, new PinInternalChatMessageRequest { Pinned = true }, CancellationToken.None));

        var forbiddenEdit = await fixture.Controller(owner).EditMessage(sent[0].Id, new EditInternalChatMessageRequest { Text = "Чужая правка" }, CancellationToken.None);
        Assert.IsType<ForbidResult>(forbiddenEdit.Result);
        var ownEdit = await fixture.Controller(member).EditMessage(sent[0].Id, new EditInternalChatMessageRequest { Text = "Исправлено" }, CancellationToken.None);
        Assert.Equal("Исправлено", Assert.IsType<InternalChatMessageDto>(Assert.IsType<OkObjectResult>(ownEdit.Result).Value).Text);
    }

    [Fact]
    public async Task GetMessages_UsesFiftyItemCursorPage()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("page@example.test", "Автор");
        var channelResult = await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest { Name = "История" }, CancellationToken.None);
        var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channelResult.Result).Value);
        fixture.Db.InternalChatMessages.AddRange(Enumerable.Range(1, 55).Select(index => new InternalChatMessage
        {
            ThreadId = channel.Id,
            AuthorUserId = owner.Id,
            Text = $"Текст {index}",
            CreatedAt = DateTime.UtcNow.AddSeconds(index)
        }));
        await fixture.Db.SaveChangesAsync();
        var latestMessageId = await fixture.Db.InternalChatMessages.Where(item => item.ThreadId == channel.Id)
            .MaxAsync(item => item.Id);
        fixture.Db.InternalChatAttachments.AddRange(
            new InternalChatAttachment { MessageId = latestMessageId, FileName = "first.pdf", StoredFileName = "first-stored.pdf", UploadedByUserId = owner.Id },
            new InternalChatAttachment { MessageId = latestMessageId, FileName = "second.pdf", StoredFileName = "second-stored.pdf", UploadedByUserId = owner.Id });
        fixture.Db.InternalChatReactions.Add(new InternalChatReaction
        {
            MessageId = latestMessageId,
            UserId = owner.Id,
            Emoji = "👍"
        });
        fixture.Db.InternalChatMentions.Add(new InternalChatMention
        {
            MessageId = latestMessageId,
            UserId = owner.Id
        });
        await fixture.Db.SaveChangesAsync();
        fixture.Db.ChangeTracker.Clear();

        var firstResult = await fixture.Controller(owner).GetMessages(channel.Id, null, null, null, null, null, false, 50, CancellationToken.None);
        var first = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(firstResult.Result).Value);
        Assert.Equal(50, first.Items.Count);
        Assert.True(first.HasMore);
        Assert.NotNull(first.NextBeforeId);
        var latest = first.Items[^1];
        Assert.Equal(latestMessageId, latest.Id);
        Assert.Equal(2, latest.Attachments.Count);
        Assert.Equal("👍", Assert.Single(latest.Reactions).Emoji);
        Assert.Contains(owner.Id, latest.MentionUserIds);

        var secondResult = await fixture.Controller(owner).GetMessages(channel.Id, first.NextBeforeId, null, null, null, null, false, 50, CancellationToken.None);
        var second = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(secondResult.Result).Value);
        Assert.Equal(5, second.Items.Count);
        Assert.False(second.HasMore);
    }

    [Fact]
    public async Task UnreadMessages_ExposeReadCursorAndPageForwardWithoutSkippingMessages()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("unread-owner@example.test", "Автор");
        var reader = await fixture.AddUserAsync("unread-reader@example.test", "Читатель");
        var outsider = await fixture.AddUserAsync("unread-outsider@example.test", "Посторонний");
        var created = await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest
        {
            Name = "Много непрочитанных",
            MemberUserIds = [reader.Id]
        }, CancellationToken.None);
        var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        fixture.Db.InternalChatMessages.AddRange(Enumerable.Range(1, 60).Select(index => new InternalChatMessage
        {
            ThreadId = channel.Id,
            AuthorUserId = owner.Id,
            Text = $"Сообщение {index}"
        }));
        await fixture.Db.SaveChangesAsync();
        var fifthId = await fixture.Db.InternalChatMessages.Where(item => item.ThreadId == channel.Id)
            .OrderBy(item => item.Id).Skip(4).Select(item => item.Id).FirstAsync();
        Assert.IsType<NoContentResult>(await fixture.Controller(reader).MarkRead(channel.Id,
            new MarkInternalChatReadRequest { MessageId = fifthId }, CancellationToken.None));

        var threads = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(reader).GetThreads(CancellationToken.None)).Result).Value);
        var listed = Assert.Single(threads);
        Assert.Equal(fifthId, listed.LastReadMessageId);
        Assert.Equal(55, listed.UnreadCount);
        Assert.Equal(fifthId + 1, listed.FirstUnreadMessageId);

        var first = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(reader).GetMessages(channel.Id, null, null, null, null, null, false, 50,
                CancellationToken.None, fifthId)).Result).Value);
        Assert.Equal(50, first.Items.Count);
        Assert.True(first.HasNewer);
        Assert.Equal("Сообщение 6", first.Items[0].Text);
        Assert.True(first.Items.Zip(first.Items.Skip(1)).All(pair => pair.First.Id < pair.Second.Id));

        var second = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(reader).GetMessages(channel.Id, null, null, null, null, null, false, 50,
                CancellationToken.None, first.Items[^1].Id)).Result).Value);
        Assert.Equal(5, second.Items.Count);
        Assert.False(second.HasNewer);
        Assert.Equal("Сообщение 60", second.Items[^1].Text);
        Assert.IsType<BadRequestObjectResult>((await fixture.Controller(reader).GetMessages(channel.Id, fifthId,
            null, null, null, null, false, 50, CancellationToken.None, fifthId)).Result);
        Assert.IsType<ForbidResult>((await fixture.Controller(outsider).GetMessages(channel.Id, null,
            null, null, null, null, false, 50, CancellationToken.None, fifthId)).Result);
    }

    [Fact]
    public async Task ChatDates_ReadFromDatabase_AreSerializedAsUtc()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("dates@example.test", "Автор");
        var created = await fixture.Controller(owner).CreateChannel(
            new CreateInternalChatChannelRequest { Name = "Время сообщений" }, CancellationToken.None);
        var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(created.Result).Value);
        var storedUtc = new DateTime(2026, 9, 23, 18, 30, 0, DateTimeKind.Unspecified);
        var thread = await fixture.Db.InternalChatThreads.SingleAsync(item => item.Id == channel.Id);
        thread.CreatedAt = storedUtc;
        thread.LastMessageAt = storedUtc;
        fixture.Db.InternalChatMessages.Add(new InternalChatMessage
        {
            ThreadId = channel.Id,
            AuthorUserId = owner.Id,
            Text = "Сообщение около полуночи",
            CreatedAt = storedUtc
        });
        await fixture.Db.SaveChangesAsync();
        fixture.Db.ChangeTracker.Clear();

        var threads = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        var listed = Assert.Single(threads);
        Assert.Equal(DateTimeKind.Utc, listed.CreatedAt.Kind);
        Assert.Equal(DateTimeKind.Utc, listed.LastMessageAt?.Kind);
        Assert.EndsWith("Z", JsonSerializer.Serialize(listed.CreatedAt).Trim('"'));

        var page = Assert.IsType<InternalChatMessagePageDto>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetMessages(channel.Id, null, null, null, null, null, false, 50, CancellationToken.None)).Result).Value);
        var message = Assert.Single(page.Items);
        Assert.Equal(DateTimeKind.Utc, message.CreatedAt.Kind);
        Assert.Equal(new DateTime(2026, 9, 23, 18, 30, 0, DateTimeKind.Utc), message.CreatedAt);
        Assert.EndsWith("Z", JsonSerializer.Serialize(message.CreatedAt).Trim('"'));
    }

    [Fact]
    public async Task CreateTaskFromMessage_RequiresTaskCreationPermissionInAdditionToChatMembership()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("task-owner@example.test", "Автор");
        var outsider = await fixture.AddUserAsync("task-outsider@example.test", "Посторонний");
        var channelResult = await fixture.Controller(owner).CreateChannel(
            new CreateInternalChatChannelRequest { Name = "Обсуждение" }, CancellationToken.None);
        var channel = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(channelResult.Result).Value);
        var sent = await fixture.Controller(owner).SendMessage(channel.Id,
            new SendInternalChatMessageRequest { Text = "Подготовить документ" }, CancellationToken.None);
        var message = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(sent.Result).Value);
        var request = new CreateTaskFromInternalChatMessageRequest
        {
            Title = "Подготовить документ",
            DueAt = DateTime.UtcNow.AddDays(1)
        };
        var permission = new RolePermission
        {
            RoleId = owner.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            CanCreate = false
        };
        fixture.Db.RolePermissions.Add(permission);
        await fixture.Db.SaveChangesAsync();

        var denied = await fixture.Controller(owner).CreateTaskFromMessage(message.Id, request, CancellationToken.None);
        Assert.IsType<ForbidResult>(denied.Result);
        Assert.Equal(0, await fixture.Db.TaskJournalItems.CountAsync());

        permission.CanCreate = true;
        await fixture.Db.SaveChangesAsync();
        var nonMember = await fixture.Controller(outsider).CreateTaskFromMessage(message.Id, request, CancellationToken.None);
        Assert.IsType<ForbidResult>(nonMember.Result);

        var allowed = await fixture.Controller(owner).CreateTaskFromMessage(message.Id, request, CancellationToken.None);
        Assert.IsType<OkObjectResult>(allowed.Result);
        Assert.Equal(1, await fixture.Db.TaskJournalItems.CountAsync());
    }

    [Fact]
    public async Task MarkRead_RejectsOtherThreadAndUnknownMessagesWithoutClearingUnreadCount()
    {
        await using var fixture = await Fixture.CreateAsync();
        var owner = await fixture.AddUserAsync("read-owner@example.test", "Автор");
        var member = await fixture.AddUserAsync("read-member@example.test", "Сотрудник");
        var first = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest
            {
                Name = "Первый чат",
                MemberUserIds = [member.Id]
            }, CancellationToken.None)).Result).Value);
        var second = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(owner).CreateChannel(new CreateInternalChatChannelRequest
            {
                Name = "Второй чат",
                MemberUserIds = [member.Id]
            }, CancellationToken.None)).Result).Value);
        var firstMessage = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(member).SendMessage(first.Id,
                new SendInternalChatMessageRequest { Text = "Новый документ" }, CancellationToken.None)).Result).Value);
        var otherMessage = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
            (await fixture.Controller(member).SendMessage(second.Id,
                new SendInternalChatMessageRequest { Text = "Другое обсуждение" }, CancellationToken.None)).Result).Value);

        Assert.IsType<BadRequestObjectResult>(await fixture.Controller(owner).MarkRead(first.Id,
            new MarkInternalChatReadRequest { MessageId = otherMessage.Id }, CancellationToken.None));
        Assert.IsType<BadRequestObjectResult>(await fixture.Controller(owner).MarkRead(first.Id,
            new MarkInternalChatReadRequest { MessageId = otherMessage.Id + 100 }, CancellationToken.None));
        var unread = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        Assert.Equal(1, unread.Single(item => item.Id == first.Id).UnreadCount);
        var inbox = new NotificationInboxController(fixture.Db)
        {
            ControllerContext = fixture.Controller(owner).ControllerContext,
        };
        var before = Assert.IsType<MenuUnreadSummaryDto>(Assert.IsType<OkObjectResult>(
            (await inbox.GetUnreadSummary(CancellationToken.None)).Result).Value);
        Assert.Equal(2, before.UnreadMessages);

        Assert.IsType<NoContentResult>(await fixture.Controller(owner).MarkRead(first.Id,
            new MarkInternalChatReadRequest { MessageId = firstMessage.Id }, CancellationToken.None));
        var read = Assert.IsAssignableFrom<IReadOnlyList<InternalChatThreadDto>>(Assert.IsType<OkObjectResult>(
            (await fixture.Controller(owner).GetThreads(CancellationToken.None)).Result).Value);
        Assert.Equal(0, read.Single(item => item.Id == first.Id).UnreadCount);
        var after = Assert.IsType<MenuUnreadSummaryDto>(Assert.IsType<OkObjectResult>(
            (await inbox.GetUnreadSummary(CancellationToken.None)).Result).Value);
        Assert.Equal(1, after.UnreadMessages);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ChatSendReplayRequiresSameBytesBeyondFileNameAndSize(bool changedBytes)
    {
        const string prefix = "pp_chat_replay_bytes_";
        var root = Path.GetFullPath(Path.Combine(Path.GetTempPath(), prefix + Guid.NewGuid().ToString("N")));
        try
        {
            await using var fixture = await Fixture.CreateAsync();
            var author = await fixture.AddUserAsync("chat-replay-byte-author@example.test", "Автор");
            var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
                { Name = "Повтор вложения" }, CancellationToken.None)).Result).Value);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["FileStorage:RootPath"] = root,
                ["Email:Enabled"] = "false",
                ["BackgroundServices:Enabled"] = "false"
            }).Build();
            using var originalStream = new MemoryStream([4, 5, 6]);
            using var replayStream = new MemoryStream(changedBytes ? new byte[] { 6, 5, 4 } : new byte[] { 4, 5, 6 });
            static IFormFile File(Stream stream) => new FormFile(stream, 0, 3, "file", "document.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var key = Guid.NewGuid();
            var original = new SendInternalChatMessageRequest { Text = "Готово", Files = [File(originalStream)], ClientRequestId = key };
            var replay = new SendInternalChatMessageRequest { Text = "Готово", Files = [File(replayStream)], ClientRequestId = key };
            var first = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author, configuration: configuration).SendMessage(thread.Id, original, CancellationToken.None)).Result).Value);
            var result = (await fixture.Controller(author, configuration: configuration).SendMessage(thread.Id, replay, CancellationToken.None)).Result;
            if (changedBytes) Assert.IsType<ConflictObjectResult>(result);
            else Assert.Equal(first.Id, Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(result).Value).Id);
            var saved = Assert.Single(await fixture.Db.InternalChatMessages.AsNoTracking().Include(message => message.Attachments)
                .Where(message => message.ThreadId == thread.Id).ToArrayAsync());
            var attachment = Assert.Single(saved.Attachments);
            var filesRoot = Path.Combine(root, "internal-chat-files", thread.Id.ToString());
            Assert.Equal(new byte[] { 4, 5, 6 }, await System.IO.File.ReadAllBytesAsync(Path.Combine(filesRoot, attachment.StoredFileName)));
            Assert.Single(Directory.EnumerateFiles(filesRoot));
        }
        finally
        {
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(root));
            Assert.StartsWith(prefix, Path.GetFileName(root), StringComparison.Ordinal);
            Assert.True(Guid.TryParseExact(Path.GetFileName(root)[prefix.Length..], "N", out _));
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    [Theory]
    [InlineData(false, "exact")]
    [InlineData(true, "exact")]
    [InlineData(false, "changed")]
    [InlineData(true, "changed")]
    [InlineData(false, "managed")]
    [InlineData(true, "managed")]
    [InlineData(false, "managedChanged")]
    [InlineData(true, "managedChanged")]
    [InlineData(false, "unavailable")]
    [InlineData(true, "unavailable")]
    [InlineData(false, "deleted")]
    [InlineData(true, "deleted")]
    [InlineData(false, "missing")]
    [InlineData(true, "missing")]
    [InlineData(false, "longer")]
    [InlineData(true, "longer")]
    [InlineData(false, "outsider")]
    [InlineData(true, "outsider")]
    [InlineData(false, "revoked")]
    [InlineData(true, "revoked")]
    [InlineData(false, "deletedDuringRead")]
    [InlineData(true, "deletedDuringRead")]
    [InlineData(false, "badLength")]
    [InlineData(true, "badLength")]
    [InlineData(false, "shortBody")]
    [InlineData(true, "shortBody")]
    public async Task ChatReplayChecksBytesAndFreshAuthorityOnMigratedDatabase(bool postgres, string scenario)
    {
        const string prefix = "pp_chat_replay_boundaries_";
        var root = Path.GetFullPath(Path.Combine(Path.GetTempPath(), prefix + Guid.NewGuid().ToString("N")));
        try
        {
            await using var fixture = await CreateMigratedFixtureAsync(postgres);
            var author = await fixture.AddUserAsync("replay-author@example.test", "Автор");
            var outsider = await fixture.AddUserAsync("replay-outsider@example.test", "Посторонний");
            var thread = Assert.IsType<InternalChatThreadDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author).CreateChannel(new CreateInternalChatChannelRequest
                { Name = "Проверка повтора" }, default)).Result).Value);
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["FileStorage:RootPath"] = root,
                ["Email:Enabled"] = "false",
                ["BackgroundServices:Enabled"] = "false"
            }).Build();
            using var original = new MemoryStream([4, 5, 6]);
            using var replay = new MemoryStream(scenario is "changed" or "managedChanged" ? [6, 5, 4]
                : scenario == "shortBody" ? [4, 5] : [4, 5, 6]);
            static IFormFile File(Stream stream, long size = 3) => new FormFile(stream, 0, size, "file", "document.txt")
            { Headers = new HeaderDictionary(), ContentType = "text/plain" };
            var key = Guid.NewGuid();
            var first = Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(
                (await fixture.Controller(author, configuration: configuration).SendMessage(thread.Id,
                    new SendInternalChatMessageRequest { Text = "Готово", ClientRequestId = key, Files = [File(original)] }, default)).Result).Value);
            var attachment = await fixture.Db.InternalChatAttachments.SingleAsync();
            var directory = Path.Combine(root, "internal-chat-files", thread.Id.ToString());
            var path = Path.Combine(directory, attachment.StoredFileName);
            var before = await fixture.Db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            if (scenario == "missing") System.IO.File.Delete(path);
            if (scenario == "longer") await System.IO.File.WriteAllBytesAsync(path, [4, 5, 6, 7]);
            var status = scenario switch
            {
                "unavailable" => ProductStorageReadStatus.Unavailable,
                "deleted" => ProductStorageReadStatus.Deleted,
                _ => ProductStorageReadStatus.Available
            };
            var reader = new ReplayChatProductReader(status, scenario is "revoked" or "deletedDuringRead" ? async () =>
            {
                if (scenario == "revoked")
                    await fixture.Db.InternalChatMembers.Where(item => item.ThreadId == thread.Id && item.UserId == author.Id)
                        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.IsActive, false));
                else
                {
                    var deletedAt = DateTime.UtcNow;
                    await fixture.Db.InternalChatMessages.Where(item => item.Id == first.Id)
                        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.DeletedAt, deletedAt));
                }
            }
            : null);
            var useReader = scenario is "managed" or "managedChanged" or "unavailable" or "deleted" or "outsider" or "revoked" or "deletedDuringRead";
            var result = (await fixture.Controller(scenario == "outsider" ? outsider : author,
                configuration: configuration, productStorageReader: useReader ? reader : null).SendMessage(thread.Id,
                new SendInternalChatMessageRequest
                {
                    Text = "Готово",
                    ClientRequestId = key,
                    Files = [File(replay, scenario == "badLength" ? 4 : 3)]
                }, default)).Result;
            if (scenario is "changed" or "managedChanged" or "deletedDuringRead" or "badLength") Assert.IsType<ConflictObjectResult>(result);
            else if (scenario == "shortBody") Assert.IsType<BadRequestObjectResult>(result);
            else if (scenario is "outsider" or "revoked") Assert.IsType<ForbidResult>(result);
            else if (scenario is "unavailable" or "deleted" or "missing" or "longer")
                Assert.Equal(503, Assert.IsType<ObjectResult>(result).StatusCode);
            else Assert.Equal(first.Id, Assert.IsType<InternalChatMessageDto>(Assert.IsType<CreatedAtActionResult>(result).Value).Id);
            Assert.Equal(useReader && scenario != "outsider" ? 1 : 0, reader.Calls);
            Assert.Equal(useReader && status == ProductStorageReadStatus.Available && scenario != "outsider" ? 1 : 0, reader.Disposals);
            Assert.Single(await fixture.Db.InternalChatMessages.AsNoTracking().ToArrayAsync());
            Assert.Single(await fixture.Db.InternalChatAttachments.AsNoTracking().ToArrayAsync());
            var after = await fixture.Db.InternalChatThreads.AsNoTracking().SingleAsync(item => item.Id == thread.Id);
            Assert.Equal(before.LastMessageAt, after.LastMessageAt);
            Assert.Equal(before.UpdatedAt, after.UpdatedAt);
            Assert.Equal(scenario == "missing" ? 0 : 1, Directory.EnumerateFiles(directory).Count());
            if (scenario != "missing") Assert.Equal(scenario == "longer" ? new byte[] { 4, 5, 6, 7 } : [4, 5, 6], await System.IO.File.ReadAllBytesAsync(path));
        }
        finally
        {
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(root));
            Assert.StartsWith(prefix, Path.GetFileName(root), StringComparison.Ordinal);
            Assert.True(Guid.TryParseExact(Path.GetFileName(root)[prefix.Length..], "N", out _));
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    private sealed class ReplayChatProductReader(ProductStorageReadStatus status, Func<Task>? onRead) : IProductStorageReader
    {
        public int Calls { get; private set; }
        public int Disposals { get; private set; }
        public async Task<ProductStorageReadResult> OpenReadAsync(string source, long fileId, string logicalName,
            string contentType, CancellationToken cancellationToken)
        {
            Calls++;
            Assert.Equal(LegacyStorageSources.InternalChat, source);
            if (onRead is not null) await onRead();
            return new(status, status == ProductStorageReadStatus.Available
                ? new(LegacyStorageSources.GetObjectId(source, fileId), 1, contentType, logicalName, 3,
                    new DisposalObservedStream(() => Disposals++), "mirror") : null);
        }
    }

    private sealed class DisposalObservedStream(Action onDispose) : MemoryStream(new byte[] { 4, 5, 6 })
    {
        protected override void Dispose(bool disposing)
        {
            if (disposing) onDispose();
            base.Dispose(disposing);
        }
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly SqliteConnection? _connection;
        private NpgsqlConnection? _admin;
        private string? _databaseName;
        private PostgreSqlMigratedTemplate.DatabaseLease? _databaseLease;
        private SqliteMigratedTemplate.DatabaseLease? _sqliteLease;
        private string? _sqliteRoot;
        private readonly Role _role;
        public PaymentContext Db { get; }
        public bool UsesPostgreSqlTemplate => _databaseLease is not null;

        public PaymentContext NewDb() => new(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(_connection ?? throw new InvalidOperationException("This fixture has no shared SQLite connection.")).Options);

        private Fixture(SqliteConnection? connection, PaymentContext db, Role role)
        {
            _connection = connection;
            Db = db;
            _role = role;
        }

        public static async Task<Fixture> CreateAsync(SaveChangesInterceptor? interceptor = null)
        {
            var connection = new SqliteConnection("Data Source=:memory:");
            await connection.OpenAsync();
            var builder = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection);
            if (interceptor is not null) builder.AddInterceptors(interceptor);
            var options = builder.Options;
            var db = new PaymentContext(options);
            await db.Database.EnsureCreatedAsync();
            var role = new Role { Name = "employee", Description = "Сотрудник" };
            db.Roles.Add(role);
            await db.SaveChangesAsync();
            return new Fixture(connection, db, role);
        }

        public static async Task<Fixture> CreateSharedModelAsync()
        {
            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = "pp_chat_history_" + Guid.NewGuid().ToString("N"),
                Mode = SqliteOpenMode.Memory,
                Cache = SqliteCacheMode.Shared,
                Pooling = false
            }.ConnectionString;
            var connection = new SqliteConnection(connectionString);
            await connection.OpenAsync();
            var options = new DbContextOptionsBuilder<PaymentContext>()
                .UseSqlite(connection, sqlite => sqlite.MigrationsAssembly(typeof(PaymentContext).Assembly.FullName)).Options;
            var db = new PaymentContext(options);
            try
            {
                await db.Database.EnsureCreatedAsync();
                var role = new Role { Name = "employee", Description = "Сотрудник" };
                db.Roles.Add(role);
                await db.SaveChangesAsync();
                return new Fixture(connection, db, role);
            }
            catch
            {
                await db.DisposeAsync();
                await connection.DisposeAsync();
                throw;
            }
        }

        public static async Task<Fixture> CreatePostgresModelAsync()
        {
            var raw = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
            Assert.False(string.IsNullOrWhiteSpace(raw), "An isolated PostgreSQL test role is required.");
            var settings = new NpgsqlConnectionStringBuilder(raw) { Database = "postgres", Pooling = false };
            Assert.Contains(settings.Host, new[] { "127.0.0.1", "localhost", "::1" });
            Assert.Equal("payplanner_ci", settings.Username);
            var name = "pp_chat_replay_" + Guid.NewGuid().ToString("N");
            var admin = new NpgsqlConnection(settings.ConnectionString);
            await admin.OpenAsync();
            var created = false;
            PaymentContext? db = null;
            try
            {
                await using (var check = new NpgsqlCommand("SELECT current_user, current_database(), current_setting('server_version_num')::int", admin))
                await using (var reader = await check.ExecuteReaderAsync())
                {
                    Assert.True(await reader.ReadAsync());
                    Assert.Equal("payplanner_ci", reader.GetString(0));
                    Assert.Equal("postgres", reader.GetString(1));
                    Assert.Equal(17, reader.GetInt32(2) / 10000);
                }
                await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", admin))
                    await create.ExecuteNonQueryAsync();
                created = true;
                settings.Database = name;
                db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                    .UseNpgsql(settings.ConnectionString, pg => pg.MigrationsAssembly(typeof(PaymentContext).Assembly.FullName)).Options);
                await db.Database.EnsureCreatedAsync();
                var role = new Role { Name = "employee", Description = "Сотрудник" };
                db.Roles.Add(role);
                await db.SaveChangesAsync();
                return new Fixture(null, db, role) { _admin = admin, _databaseName = name };
            }
            catch
            {
                if (db is not null) await db.DisposeAsync();
                try { if (created) await DropOwnedAsync(admin, name); }
                finally { await admin.DisposeAsync(); }
                throw;
            }
        }

        // Upgrade/downgrade scenarios and external fixture callers retain real uncached migrations.
        public static Task<Fixture> CreateMigratedAsync(bool postgres, bool independentSqliteConnections = false, params IInterceptor[] interceptors)
            => CreateMigratedCoreAsync(null, null, postgres, independentSqliteConnections, interceptors);

        public static Task<Fixture> CreateFromTemplateAsync(PostgreSqlMigratedTemplate template, SqliteMigratedTemplate sqliteTemplate, bool postgres,
            bool independentSqliteConnections = false, params IInterceptor[] interceptors)
            => CreateMigratedCoreAsync(template, sqliteTemplate, postgres, independentSqliteConnections, interceptors);

        private static async Task<Fixture> CreateMigratedCoreAsync(PostgreSqlMigratedTemplate? template, SqliteMigratedTemplate? sqliteTemplate, bool postgres,
            bool independentSqliteConnections, IInterceptor[] interceptors)
        {
            PostgreSqlMigratedTemplate.DatabaseLease? databaseLease = null;
            SqliteMigratedTemplate.DatabaseLease? sqliteLease = null;
            SqliteConnection? sqlite = null;
            NpgsqlConnection? admin = null;
            string? name = null;
            string? sqliteRoot = null;
            PaymentContext? db = null;
            Fixture? fixture = null;
            try
            {
                if (postgres && template is not null)
                {
                    databaseLease = await template.CreateDatabaseAsync("pp_chat_replay_");
                    name = databaseLease.Name;
                    db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                        .UseNpgsql(databaseLease.ConnectionString).AddInterceptors(interceptors).Options);
                }
                else if (postgres)
                {
                    var raw = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
                    Assert.False(string.IsNullOrWhiteSpace(raw), "Chat replay requires owned local PostgreSQL.");
                    var settings = new NpgsqlConnectionStringBuilder(raw) { Database = "postgres", Pooling = false };
                    Assert.Contains(settings.Host, new[] { "127.0.0.1", "localhost", "::1" });
                    admin = new NpgsqlConnection(settings.ConnectionString);
                    await admin.OpenAsync();
                    var candidate = "pp_chat_replay_" + Guid.NewGuid().ToString("N");
                    await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{candidate}\"", admin))
                        await create.ExecuteNonQueryAsync();
                    name = candidate;
                    settings.Database = name;
                    db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                        .UseNpgsql(settings.ConnectionString).AddInterceptors(interceptors).Options);
                }
                else
                {
                    if (independentSqliteConnections)
                    {
                        sqliteRoot = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "pp_chat_registry_" + Guid.NewGuid().ToString("N")));
                        Directory.CreateDirectory(sqliteRoot);
                    }
                    if (sqliteTemplate is not null)
                    {
                        sqliteLease = sqliteRoot is null ? await sqliteTemplate.CreateDatabaseAsync()
                            : await sqliteTemplate.CreateFileDatabaseAsync(Path.Combine(sqliteRoot, "owned.sqlite"));
                        sqlite = sqliteLease.Connection;
                    }
                    else
                    {
                        sqlite = new SqliteConnection(sqliteRoot is null ? "Data Source=:memory:"
                            : new SqliteConnectionStringBuilder { DataSource = Path.Combine(sqliteRoot, "owned.sqlite"), Pooling = false }.ConnectionString);
                        await sqlite.OpenAsync();
                    }
                    db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
                        .UseSqlite(sqlite).UsePayPlannerSqliteMigrations().AddInterceptors(interceptors).Options);
                }
                var role = new Role { Name = "chat-replay-employee", Description = "Сотрудник" };
                fixture = new Fixture(sqlite, db, role)
                { _admin = admin, _databaseName = name, _databaseLease = databaseLease, _sqliteLease = sqliteLease, _sqliteRoot = sqliteRoot };
                // The context owns this non-pooled connection until disposal; each observer owns another.
                if (databaseLease is not null) await db.Database.OpenConnectionAsync();
                if (databaseLease is null && sqliteLease is null) await db.Database.MigrateAsync();
                Assert.False(db.Database.HasPendingModelChanges());
                var email = await db.SystemSettings.SingleOrDefaultAsync(item => item.Key == "notifications.email.enabled");
                if (email is null) db.SystemSettings.Add(new SystemSetting { Key = "notifications.email.enabled", Value = "false" });
                else email.Value = "false";
                db.Roles.Add(role);
                await db.SaveChangesAsync();
                return fixture;
            }
            catch
            {
                if (fixture is not null) await fixture.DisposeAsync();
                else
                {
                    if (db is not null) await db.DisposeAsync();
                    if (sqliteLease is not null) await sqliteLease.DisposeAsync();
                    else if (sqlite is not null) await sqlite.DisposeAsync();
                    if (databaseLease is not null) await databaseLease.DisposeAsync();
                    if (admin is not null)
                    {
                        try { if (name is not null) await DropOwnedAsync(admin, name); }
                        finally { await admin.DisposeAsync(); }
                    }
                    if (sqliteRoot is not null) RemoveOwnedSqliteRoot(sqliteRoot);
                }
                throw;
            }
        }

        private static async Task DropOwnedAsync(NpgsqlConnection admin, string name)
        {
            const string prefix = "pp_chat_replay_";
            Assert.StartsWith(prefix, name, StringComparison.Ordinal);
            Assert.True(Guid.TryParseExact(name[prefix.Length..], "N", out _));
            Assert.Contains(admin.Host, new[] { "127.0.0.1", "localhost", "::1" });
            Assert.Equal("postgres", admin.Database);
            await using var sessions = new NpgsqlCommand("SELECT count(*) FROM pg_stat_activity WHERE datname = @name", admin);
            sessions.Parameters.AddWithValue("name", name);
            var deadline = DateTime.UtcNow.AddSeconds(5);
            long remaining;
            do
            {
                remaining = (long)(await sessions.ExecuteScalarAsync())!;
                if (remaining == 0) break;
                await Task.Delay(50);
            }
            while (DateTime.UtcNow < deadline);
            Assert.Equal(0L, remaining);
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\"", admin);
            await drop.ExecuteNonQueryAsync();
        }

        private static void RemoveOwnedSqliteRoot(string root)
        {
            const string prefix = "pp_chat_registry_";
            Assert.Equal(Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), Path.GetDirectoryName(Path.GetFullPath(root)));
            Assert.StartsWith(prefix, Path.GetFileName(root), StringComparison.Ordinal);
            Assert.True(Guid.TryParseExact(Path.GetFileName(root)[prefix.Length..], "N", out _));
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }

        public async Task<User> AddUserAsync(string email, string name)
        {
            var user = new User
            {
                Email = email,
                FullName = name,
                PasswordHash = "test",
                RoleId = _role.Id,
                IsActive = true,
                IsApproved = true
            };
            Db.Users.Add(user);
            await Db.SaveChangesAsync();
            return user;
        }

        public async Task<TaskJournalItem> AddTaskAsync(int authorId, int assigneeId, int observerId)
        {
            var task = new TaskJournalItem
            {
                ObjectName = "Объект",
                Title = "Задача",
                AuthorUserId = authorId,
                AuthorName = "Автор",
                AssigneeUserId = assigneeId,
                AssigneeName = "Исполнитель",
                DueAt = DateTime.UtcNow.AddDays(1),
                Participants = [new TaskJournalParticipant { UserId = observerId, DisplayName = "Наблюдатель", Role = "observer" }]
            };
            Db.TaskJournalItems.Add(task);
            await Db.SaveChangesAsync();
            return task;
        }

        public InternalChatController Controller(User user, PaymentContext? db = null,
            IProductStorageReader? productStorageReader = null, IConfiguration? configuration = null,
            IRealtimeNotificationPublisher? realtime = null, INotificationService? notifications = null,
            IProductStorageDeletionService? productStorageDeletion = null,
            InternalChatOriginalWriter? chatWriter = null, IStoragePolicyService? chatPolicies = null,
            IProductStorageBindingService? chatBindings = null, StorageWorkerAvailability? storageWorkerAvailability = null)
        {
            notifications ??= DispatchProxy.Create<INotificationService, NotificationProxy>();
            var controller = new InternalChatController(db ?? Db, notifications, realtime ?? NoOpRealtimeNotificationPublisher.Instance,
                configuration: configuration, productStorageReader: productStorageReader,
                productStorageDeletion: productStorageDeletion, chatWriter: chatWriter, chatPolicies: chatPolicies,
                chatBindings: chatBindings, storageWorkerAvailability: storageWorkerAvailability)
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext
                    {
                        User = new ClaimsPrincipal(new ClaimsIdentity(
                        [
                            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
                            new Claim(ClaimTypes.Name, user.FullName)
                        ], "test"))
                    }
                }
            };
            return controller;
        }

        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();
            if (_sqliteLease is not null) await _sqliteLease.DisposeAsync();
            else if (_connection is not null) await _connection.DisposeAsync();
            if (_databaseLease is not null) await _databaseLease.DisposeAsync();
            if (_admin is not null)
            {
                try { if (_databaseName is not null) await DropOwnedAsync(_admin, _databaseName); }
                finally { await _admin.DisposeAsync(); }
            }
            if (_sqliteRoot is not null) RemoveOwnedSqliteRoot(_sqliteRoot);
        }
    }

    private sealed class ConcurrentTaskChatCreationInterceptor(Func<Task> createWinner) : SaveChangesInterceptor
    {
        private bool _created;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (!_created && eventData.Context?.ChangeTracker.Entries<InternalChatThread>()
                    .Any(entry => entry.State == EntityState.Added) == true)
            {
                _created = true;
                await createWinner();
            }
            return result;
        }
    }

    private class NotificationProxy : DispatchProxy
    {
        public List<NotificationEventEnvelope> Events { get; } = [];
        public bool FailNext { get; set; }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod is null) return null;
            if (targetMethod.Name == nameof(INotificationService.NotifyAsync) && args?[0] is NotificationEventEnvelope envelope)
            {
                if (FailNext)
                {
                    FailNext = false;
                    throw new IOException("Имитирован сбой уведомления");
                }
                Events.Add(envelope);
            }
            var returnType = targetMethod.ReturnType;
            if (returnType == typeof(Task)) return Task.CompletedTask;
            if (returnType == typeof(Task<bool>)) return Task.FromResult(true);
            if (returnType == typeof(Task<IReadOnlyList<NotificationDelivery>>))
                return Task.FromResult<IReadOnlyList<NotificationDelivery>>([]);
            if (returnType.IsGenericType && returnType.GetGenericTypeDefinition() == typeof(Task<>))
            {
                var resultType = returnType.GenericTypeArguments[0];
                var defaultValue = resultType.IsValueType ? Activator.CreateInstance(resultType) : null;
                return typeof(Task).GetMethod(nameof(Task.FromResult))!.MakeGenericMethod(resultType).Invoke(null, [defaultValue]);
            }
            return null;
        }
    }
}
