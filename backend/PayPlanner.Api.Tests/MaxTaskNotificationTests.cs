using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Clients;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed partial class MaxOutboxServiceTests
{
    private static IConfiguration TaskFrontend => new ConfigurationBuilder().AddInMemoryCollection(
        new Dictionary<string, string?> { ["App:FrontendUrl"] = "https://crm.example.test/" }).Build();

    private static async Task<TaskJournalItem> AddMaxTaskAsync(Fixture fixture, string title = "Подготовить договор")
    {
        var user = await fixture.Db.Users.SingleAsync(x => x.Id == fixture.UserId);
        fixture.Db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Tasks,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        });
        var task = new TaskJournalItem
        {
            Title = title,
            ObjectName = "Synthetic object",
            AssigneeUserId = user.Id,
            Description = "PRIVATE body with client and financial data",
            DueAt = fixture.Now.AddDays(1),
        };
        fixture.Db.TaskJournalItems.Add(task);
        await fixture.Db.SaveChangesAsync();
        return task;
    }

    private static MaxQueueRequest TaskRequest(Fixture fixture, TaskJournalItem task, string type = UserNotificationTypes.TaskAssigned) =>
        fixture.Request() with { NotificationType = type, ActionUrl = $"https://crm.example.test/tasks/{task.Id}", ActionText = "Открыть задачу" };

    [Theory]
    [InlineData(UserNotificationTypes.TaskAssigned)]
    [InlineData(UserNotificationTypes.TaskChanged)]
    [InlineData(UserNotificationTypes.TaskReminder)]
    [InlineData(UserNotificationTypes.TaskCancelled)]
    public void MaxTaskHtml_UsesSevenLinesWithVisibleClientAndOneSeparator(string type)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Novosibirsk");
        var task = new MaxTaskNotificationPresentation.TaskData(42, "ПРИМЕРОВ А.Б. - Проверить\nдоговор",
            new DateTime(2026, 12, 29, 3, 0, 0, DateTimeKind.Utc), "inProgress", "normal", "Иван & Пётр", 1);
        var result = MaxTaskNotificationPresentation.Render(task, type, new Uri("https://crm.example.test/tasks/42"),
            zone, """{"changeLabels":["Статус: private"]}""", visibleClientName: "Примеров Алексей Борисович");
        var lines = result.Html!.Split('\n');
        Assert.Equal(8, lines.Length);
        Assert.StartsWith("<b>", lines[0], StringComparison.Ordinal);
        const string client = "Клиент: <b>Примеров А.Б.</b>";
        const string subject = "<b>Задача №42 — Проверить договор</b>";
        if (type == UserNotificationTypes.TaskReminder)
        {
            Assert.Equal(client, lines[1]);
            Assert.Equal(subject, lines[2]);
            Assert.DoesNotContain("<b>Суть:</b>", result.Html, StringComparison.Ordinal);
        }
        else
        {
            Assert.Equal($"{client} · {subject}", lines[1]);
            Assert.StartsWith("<b>Суть:</b> ", lines[2], StringComparison.Ordinal);
        }
        Assert.StartsWith("<b>Действие:</b> ", lines[3], StringComparison.Ordinal);
        Assert.Equal("<b>Срок:</b> 29.12.2026 10:00 (Asia/Novosibirsk) · Статус: В работе · Приоритет: Обычный", System.Net.WebUtility.HtmlDecode(lines[4]));
        Assert.Equal("<b>Исполнитель:</b> Иван &amp; Пётр", lines[5]);
        Assert.Empty(lines[6]);
        Assert.Equal("<a href=\"https://crm.example.test/tasks/42\">Открыть задачу</a>", lines[7]);
        Assert.DoesNotContain("private", result.Html, StringComparison.Ordinal);
        if (type == UserNotificationTypes.TaskChanged)
            Assert.Equal("<b>Суть:</b> Изменены поля: статус", lines[2]);
    }

    public static TheoryData<string, string, string, string> MaxTaskEventCases => new()
    {
        { UserNotificationTypes.TaskAssigned, " — ВЫСОКИЙ", "Задача назначена исполнителю.", "Ознакомиться с задачей и сроком выполнения" },
        { UserNotificationTypes.TaskReminder, " — СРОЧНО", "", "Проверить выполнение задачи и действующий срок" },
        { UserNotificationTypes.TaskChanged, "", "Изменены данные задачи.", "Проверить изменения в карточке задачи" },
        { UserNotificationTypes.TaskComment, "", "В задаче появился новый комментарий.", "Прочитать комментарий в карточке задачи" },
        { UserNotificationTypes.TaskCompleted, "", "Работа по задаче завершена.", "Ознакомиться с результатом в карточке задачи" },
        { UserNotificationTypes.TaskCancelled, " — ВЫСОКИЙ", "Задача отменена.", "не требуется" },
        { UserNotificationTypes.TaskScheduleConflict, " — ВЫСОКИЙ", "Обнаружено пересечение задач в расписании.", "Проверить расписание и сроки задач" },
        { UserNotificationTypes.TaskApprovalRequested, " — ВЫСОКИЙ", "Задача передана на согласование.", "Принять решение в карточке задачи" },
        { UserNotificationTypes.TaskApproved, "", "Задача согласована.", "не требуется" },
        { UserNotificationTypes.TaskRevisionRequested, " — ВЫСОКИЙ", "Запрошена доработка задачи.", "Ознакомиться с замечаниями и доработать задачу" },
        { UserNotificationTypes.TaskDeadlineChangeRequested, " — ВЫСОКИЙ", "Запрошен перенос срока задачи.", "Рассмотреть запрос в карточке задачи" },
        { UserNotificationTypes.TaskDeadlineChangeApproved, "", "Перенос срока задачи согласован.", "Ознакомиться с новым сроком задачи" },
        { UserNotificationTypes.TaskDeadlineChangeRejected, " — ВЫСОКИЙ", "Запрос переноса срока задачи отклонён.", "Проверить действующий срок и решение в карточке задачи" },
        { UserNotificationTypes.TaskApprovalOverdue, " — СРОЧНО", "Срок согласования задачи истёк.", "Рассмотреть задачу в карточке согласования" },
    };

    [Theory]
    [MemberData(nameof(MaxTaskEventCases))]
    public async Task MaxTaskDelivery_FormatsOnlyVisibleFieldsAndUsesOneTrustedTaskLink(
        string type, string prioritySuffix, string summary, string action)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture, "Ответить <b>срочно</b> & проверить");
        task.AssigneeName = "Тест <a>\n";
        task.Priority = "urgent";
        await fixture.Db.SaveChangesAsync();
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type), default);
        var handler = new MaxMessengerServiceTests.RecordingHandler(_ => new HttpResponseMessage(System.Net.HttpStatusCode.OK)
        {
            Content = new StringContent("""{"message":{"body":{"mid":"mid.43"}}}"""),
        });
        using var http = new HttpClient(handler) { BaseAddress = new Uri("https://example.test/") };
        await fixture.Processor(new MaxApiClient(http), TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Sent, queued.Status);
        Assert.Equal(1, handler.CallCount);
        Assert.Contains("disable_link_preview=true", handler.RequestUri!.Query, StringComparison.Ordinal);
        using var body = System.Text.Json.JsonDocument.Parse(handler.RequestBody);
        var json = body.RootElement;
        Assert.Equal("html", json.GetProperty("format").GetString());
        Assert.False(json.TryGetProperty("attachments", out _));
        var html = json.GetProperty("text").GetString()!;
        Assert.Contains($"<b>Задача №{task.Id} — Ответить &lt;b&gt;срочно&lt;/b&gt; &amp; проверить</b>", html, StringComparison.Ordinal);
        Assert.Contains("<b>Действие:</b>", html, StringComparison.Ordinal);
        Assert.Contains("<b>Срок:</b> 01.08.2026 19:00 (Europe/Moscow) · Статус: Новая · Приоритет: Срочно", System.Net.WebUtility.HtmlDecode(html), StringComparison.Ordinal);
        Assert.Contains("<b>Исполнитель:</b> Тест &lt;a&gt;", html, StringComparison.Ordinal);
        Assert.DoesNotContain("PRIVATE", html, StringComparison.Ordinal);
        Assert.DoesNotContain("Клиент:", html, StringComparison.Ordinal);
        var lines = System.Net.WebUtility.HtmlDecode(html).Split('\n');
        Assert.Equal($"<b>{UserNotificationTypes.Find(type)!.Label}{prioritySuffix}</b>", lines[0]);
        Assert.Equal(summary.Length == 0 ? 7 : 8, lines.Length);
        if (summary.Length > 0)
            Assert.Equal($"<b>Суть:</b> {summary}", lines[2]);
        Assert.Equal($"<b>Действие:</b> {action}", lines[^5]);
        Assert.Equal(2, html.Split("https://", StringSplitOptions.None).Length);
        Assert.EndsWith($"<a href=\"https://crm.example.test/tasks/{task.Id}\">Открыть задачу</a>", html, StringComparison.Ordinal);
    }

    private static async Task SeedLongMaxTaskIdsAsync(Fixture fixture)
    {
        fixture.Db.TaskJournalItems.Add(new TaskJournalItem { Id = 2_000_000_000, Title = "Синтетический номер задачи" });
        await fixture.Db.SaveChangesAsync();
    }

    [Theory]
    [InlineData("current")]
    [InlineData("postponed")]
    [InlineData("booked")]
    [InlineData("permissions")]
    public async Task RefundReminder_RechecksBankConfirmationDeadlineAndAccountantBeforeMaxDelivery(string state)
    {
        await using var fixture = await Fixture.CreateAsync();
        await SeedLongMaxTaskIdsAsync(fixture);
        var task = await AddMaxTaskAsync(fixture, "Проверить возврат");
        task.DueAt = fixture.Now.AddDays(-4);
        var user = await fixture.Db.Users.Include(item => item.Role).SingleAsync();
        user.Role!.Name = "admin";
        var refund = await TerminationRefundTestData.PrepareAsync(fixture.Db, task);
        fixture.Db.Add(refund);
        await fixture.Db.SaveChangesAsync();
        var key = FormattableString.Invariant($"task:{task.Id}:reminder:{TerminationRefundControl.RepeatReminder}:{task.DueAt:yyyyMMddHHmmss}");
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = key }, default);
        if (state == "postponed") task.DueAt = fixture.Now.AddDays(-3).AddHours(-1);
        if (state == "permissions") user.Role.Name = "staff";
        if (state == "booked")
        {
            refund.DebitOperation = new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = refund.AmountMinor / 100m,
                Date = fixture.Now,
                MoneyAccountId = refund.MoneyAccountId,
            };
            refund.ConfirmedAtUtc = fixture.Now;
        }
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        if (state == "current")
        {
            Assert.Contains("Списание не подтверждено", Assert.Single(api.Messages).Text);
            Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Equal("refund-reminder-no-longer-current", message.LastErrorCode);
        }
    }

    [Theory]
    [InlineData("current")]
    [InlineData("registered")]
    [InlineData("postponed")]
    [InlineData("booked")]
    public async Task RefundOrderEscalation_RechecksPreparationBeforeSendingTheQueuedMaxReminder(string state)
    {
        await using var fixture = await Fixture.CreateAsync();
        await SeedLongMaxTaskIdsAsync(fixture);
        var review = await AddMaxTaskAsync(fixture, "Проверить подготовку платёжного поручения");
        review.DueAt = fixture.Now;
        var recipient = await fixture.Db.Users.Include(item => item.Role).SingleAsync();
        recipient.Role!.Name = "admin";
        var accountant = new User
        {
            Email = "synthetic-order-accountant@example.test",
            FullName = "Синтетический бухгалтер",
            PasswordHash = "test",
            Role = recipient.Role,
            IsActive = true,
            IsApproved = true,
        };
        fixture.Db.Add(accountant);
        await fixture.Db.SaveChangesAsync();
        var refund = await TerminationRefundTestData.PrepareAsync(fixture.Db, new TaskJournalItem
        {
            Title = "Синтетический возврат",
            AssigneeUserId = accountant.Id,
            DueAt = fixture.Now.AddDays(4),
        });
        var order = new ContractTerminationRefundOrder
        {
            Task = new TaskJournalItem { Title = "Подготовить поручение", AssigneeUserId = accountant.Id, DueAt = fixture.Now.AddDays(-2) },
            EscalationTask = review,
        };
        refund.PaymentOrder = order;
        fixture.Db.Add(refund);
        await fixture.Db.SaveChangesAsync();
        var key = FormattableString.Invariant($"task:{review.Id}:reminder:{TerminationRefundControl.OrderEscalationReminder}:{review.DueAt:yyyyMMddHHmmss}");
        Assert.True(key.Length > 64);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, review, UserNotificationTypes.TaskReminder) with { EventKey = key }, default);
        Assert.NotEqual(key, message.EventKey);
        Assert.Contains(key, fixture.ReadPayload(message), StringComparison.Ordinal);
        if (state == "postponed") order.Task.DueAt = fixture.Now.AddDays(-1);
        if (state == "registered")
        {
            order.Number = "42";
            order.OrderDate = DateOnly.FromDateTime(fixture.Now);
            order.RecordedAtUtc = fixture.Now;
            order.RecordedByUserId = accountant.Id;
        }
        if (state == "booked")
        {
            refund.DebitOperation = new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = refund.AmountMinor / 100m,
                Date = fixture.Now,
                MoneyAccountId = refund.MoneyAccountId,
            };
            refund.ConfirmedAtUtc = fixture.Now;
        }
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        if (state == "current")
        {
            Assert.Contains("спустя два дня", Assert.Single(api.Messages).Text);
            Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Equal("refund-reminder-no-longer-current", message.LastErrorCode);
        }
    }

    [Theory]
    [InlineData("waiting-for-bank")]
    [InlineData("sent")]
    [InlineData("signed")]
    public async Task FinalActReminder_EmitsOnlyTheCurrentStageInMax(string state)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture, "Задача по итоговому акту");
        task.DueAt = fixture.Now.AddDays(-1);
        var user = await fixture.Db.Users.Include(item => item.Role).SingleAsync();
        user.Role!.Name = "admin";
        var refund = await TerminationRefundTestData.PrepareAsync(fixture.Db, new TaskJournalItem
        {
            Title = "Проверить возврат",
            DueAt = fixture.Now.AddDays(-8),
        });
        refund.FollowUpTaskId = task.Id;
        var process = await fixture.Db.ContractTerminationProcesses.SingleAsync();
        var contract = await fixture.Db.Contracts.SingleAsync(item => item.Id == process.ContractId);
        contract.TerminationDate = fixture.Now.AddDays(-8);
        fixture.Db.Add(refund);
        if (state != "waiting-for-bank")
        {
            refund.DebitOperation = new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = refund.AmountMinor / 100m,
                Date = fixture.Now.AddDays(-9),
                MoneyAccountId = refund.MoneyAccountId,
            };
            refund.ConfirmedAtUtc = refund.DebitOperation.Date;
            process.FinalActSendDueAtUtc = fixture.Now.AddDays(-8);
            fixture.Db.Add(new ContractTerminationFinalActDelivery
            {
                ProcessId = refund.ProcessId,
                AttemptId = Guid.NewGuid(),
                State = ContractTerminationReconciliationEmail.Sent,
                RequestedAtUtc = fixture.Now.AddDays(-6),
                CheckedAtUtc = fixture.Now.AddDays(-6),
                SignatureDueAtUtc = task.DueAt,
            });
        }
        if (state == "signed")
        {
            var statement = await fixture.Db.ClientCaseDocuments.SingleAsync(item => item.Id == refund.ClosingDocumentId);
            fixture.Db.ContractTerminationFinalActSignatures.Add(new ContractTerminationFinalActSignature
            {
                ProcessId = refund.ProcessId,
                CompanyId = refund.CompanyId,
                CaseId = statement.ClientCaseId,
                SignedDocumentId = statement.Id,
                SignedDocumentVersion = statement.Version,
                RecordedByUserId = user.Id,
                RecordedAtUtc = fixture.Now.AddDays(-2),
            });
        }
        await fixture.Db.SaveChangesAsync();
        var dueKey = FormattableString.Invariant($"task:{task.Id}:reminder:atDue:{task.DueAt:yyyyMMddHHmmss}");
        var signatureKey = FormattableString.Invariant($"task:{task.Id}:reminder:{TerminationFinalActTasks.SignatureReminderPrefix}5d");
        var old = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = dueKey }, default);
        var signature = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = signatureKey }, default);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal("final-act-reminder-no-longer-current", old.LastErrorCode);
        if (state == "sent")
        {
            Assert.Contains("подпись ещё не приложена", Assert.Single(api.Messages).Text);
            Assert.Equal(MaxOutboxStatuses.Sent, signature.Status);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal("final-act-reminder-no-longer-current", signature.LastErrorCode);
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task FinalActSendOverdueReminder_ChecksConfirmedDeliveryBeforeMaxSends(bool management, bool confirmed)
    {
        await using var fixture = await Fixture.CreateAsync();
        await SeedLongMaxTaskIdsAsync(fixture);
        var task = await AddMaxTaskAsync(fixture, "Задача по отправке итогового акта");
        task.DueAt = fixture.Now.AddDays(-8);
        var recipient = await fixture.Db.Users.Include(item => item.Role).SingleAsync();
        recipient.Role!.Name = "admin";
        var send = task;
        if (management)
        {
            var accountant = new User
            {
                Email = "synthetic-accountant@example.test",
                FullName = "Синтетический бухгалтер",
                PasswordHash = "test",
                Role = recipient.Role,
                IsActive = true,
                IsApproved = true,
            };
            fixture.Db.Add(accountant);
            await fixture.Db.SaveChangesAsync();
            send = new TaskJournalItem { Title = "Передать итоговый акт", AssigneeUserId = accountant.Id, DueAt = task.DueAt };
            fixture.Db.Add(send);
            await fixture.Db.SaveChangesAsync();
        }
        var refund = await TerminationRefundTestData.PrepareAsync(fixture.Db, new TaskJournalItem { Title = "Синтетический возврат", DueAt = task.DueAt });
        refund.FollowUpTaskId = send.Id;
        refund.DebitOperation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = refund.AmountMinor / 100m,
            Date = fixture.Now.AddDays(-9),
            MoneyAccountId = refund.MoneyAccountId,
        };
        refund.ConfirmedAtUtc = refund.DebitOperation.Date;
        var process = await fixture.Db.ContractTerminationProcesses.SingleAsync();
        process.FinalActSendDueAtUtc = send.DueAt;
        (await fixture.Db.Contracts.SingleAsync(item => item.Id == process.ContractId)).TerminationDate = fixture.Now.AddDays(-10);
        fixture.Db.Add(refund);
        if (management)
            fixture.Db.Add(new ContractTerminationFinalActSendEscalation
            {
                ProcessId = refund.ProcessId,
                SendTaskId = send.Id,
                ReviewTaskId = task.Id,
            });
        await fixture.Db.SaveChangesAsync();
        var reminder = management ? TerminationFinalActTasks.SendEscalationReminder : TerminationFinalActTasks.SendRepeatReminder;
        var key = FormattableString.Invariant($"task:{task.Id}:reminder:{reminder}:{task.DueAt:yyyyMMddHHmmss}");
        Assert.True(key.Length > 64);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder) with { EventKey = key }, default);
        if (confirmed)
        {
            fixture.Db.Add(new ContractTerminationFinalActDelivery
            {
                ProcessId = refund.ProcessId,
                AttemptId = Guid.NewGuid(),
                State = ContractTerminationReconciliationEmail.Sent,
                RequestedAtUtc = fixture.Now,
                CheckedAtUtc = fixture.Now,
            });
            await fixture.Db.SaveChangesAsync();
        }
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        if (confirmed)
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
            Assert.Equal("final-act-reminder-no-longer-current", message.LastErrorCode);
        }
        else
        {
            Assert.Contains(management ? "риск претензий клиента" : "спустя три дня", Assert.Single(api.Messages).Text);
            Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
        }
    }

    [Theory]
    [MemberData(nameof(MaxTaskEventCases))]
    public async Task TaskNotification_RendersFreshTitleEventAndCanonicalLink(string type, string prioritySuffix, string summary, string action)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type) with { EventKey = new string('я', 240) }, CancellationToken.None);
        Assert.DoesNotContain(task.Title, fixture.ReadPayload(message));
        task.Title = "Актуальное название";
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        var sent = Assert.Single(api.Messages);
        var label = UserNotificationTypes.Find(type)!.Label;
        var body = type == UserNotificationTypes.TaskReminder
            ? $"Действие: {action}\nСрок: 01.08.2026 19:00 (Europe/Moscow)\nИсполнитель: не назначен\nСтатус: Новая · Приоритет: Обычный"
            : $"Суть: {summary}\nДействие: {action}\nСрок: 01.08.2026 19:00 (Europe/Moscow) · Статус: Новая · Приоритет: Обычный\nИсполнитель: не назначен";
        Assert.Equal(string.Join('\n', label + prioritySuffix,
            $"Задача №{task.Id} — Актуальное название", body,
            $"https://crm.example.test/tasks/{task.Id}"), sent.Text);
        Assert.Equal(7, sent.Text.Split('\n').Length);
        Assert.Equal($"https://crm.example.test/tasks/{task.Id}", sent.Url!.AbsoluteUri);
        Assert.DoesNotContain("PRIVATE", sent.Text);
        Assert.Equal(MaxOutboxStatuses.Sent, message.Status);
    }

    [Theory]
    [InlineData("visible")]
    [InlineData("noPermission")]
    [InlineData("outOfScope")]
    [InlineData("deleted")]
    [InlineData("contacts")]
    [InlineData("company")]
    public async Task TaskReminder_ClientInitialsRequireCurrentClientAccess(string state)
    {
        await using var fixture = await Fixture.CreateAsync(useObjectAuditModel: true);
        var task = await AddMaxTaskAsync(fixture);
        var user = await fixture.Db.Users.SingleAsync(item => item.Id == fixture.UserId);
        var permission = new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Clients,
            CanView = true,
            ViewScope = DataVisibilityScope.Own,
        };
        var client = new Client { Name = "Синтетический Павел Львович", ResponsibleUserId = user.Id };
        fixture.Db.AddRange(permission, client);
        await fixture.Db.SaveChangesAsync();
        task.ClientId = client.Id;
        await fixture.Db.SaveChangesAsync();
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder), default);
        Assert.DoesNotContain("Синтетический", fixture.ReadPayload(queued));
        if (state == "noPermission") permission.CanView = false;
        if (state == "outOfScope") client.ResponsibleUserId = null;
        if (state == "deleted") fixture.Db.Entry(client).Property<bool>("IsDeleted").CurrentValue = true;
        if (state == "contacts") client.Name += " private@example.test";
        if (state == "company") client.Company = "Компания";
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        var text = Assert.Single(api.Messages).Text;
        var prefix = state == "visible" ? "Клиент: Синтетический П.Л. · " : "";
        Assert.Equal(prefix + $"Задача №{task.Id} — {task.Title}", text.Split('\n')[1]);
        Assert.DoesNotContain("Павел", text);
        Assert.DoesNotContain("@", text);
        if (state != "visible") Assert.DoesNotContain("Синтетический", text);
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("participant")]
    [InlineData("active")]
    [InlineData("approval")]
    [InlineData("deleted")]
    [InlineData("sales")]
    public async Task TaskNotification_CancelsAfterAccessIsLost(string change)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        var user = await fixture.Db.Users.SingleAsync();
        if (change == "permission") (await fixture.Db.RolePermissions.SingleAsync()).CanView = false;
        if (change == "participant") task.AssigneeUserId = null;
        if (change == "active") user.IsActive = false;
        if (change == "approval") user.IsApproved = false;
        if (change == "deleted") fixture.Db.TaskJournalItems.Remove(task);
        if (change == "sales") task.SalesRequestId = 900;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, message.Status);
    }

    [Theory]
    [InlineData("https://foreign.example.test/tasks/1")]
    [InlineData("https://crm.example.test:444/tasks/1")]
    [InlineData("https://actor@crm.example.test/tasks/1")]
    [InlineData("https://crm.example.test/tasks/1?export=1")]
    [InlineData("https://crm.example.test/tasks/1#private")]
    [InlineData("https://crm.example.test/tasks/01")]
    [InlineData("https://crm.example.test/tasks/-1")]
    [InlineData("https://crm.example.test/tasks/2147483648")]
    [InlineData("https://crm.example.test/tasks/1/files")]
    public async Task TaskNotification_RejectsNoncanonicalTaskLinks(string url)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var message = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { ActionUrl = url }, CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal("task-link-invalid", message.LastErrorCode);
    }

    [Theory]
    [InlineData("optout")]
    [InlineData("unlink")]
    [InlineData("permission")]
    [InlineData("participant")]
    public async Task TaskNotification_RechecksSecurityAfterEarlierMessageInSameBatch(string revoke)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "task:first" }, CancellationToken.None);
        var second = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task) with { EventKey = "task:second" }, CancellationToken.None);
        var api = new CallbackMaxApi(async () =>
        {
            if (revoke == "optout") fixture.Db.UserSettings.Add(new UserSetting
            {
                UserId = fixture.UserId,
                Key = UserNotificationPreferenceSettings.SettingKey,
                Value = UserNotificationPreferenceSettings.Serialize(new UserNotificationPreferenceSnapshot(
                    [UserNotificationTypes.TaskAssigned], new Dictionary<string, IReadOnlyList<string>>())),
            });
            if (revoke == "unlink") (await fixture.Db.MaxRecipientLinks.SingleAsync()).Status = MaxRecipientLinkStatuses.OptedOut;
            if (revoke == "permission") (await fixture.Db.RolePermissions.SingleAsync()).CanView = false;
            if (revoke == "participant") task.AssigneeUserId = null;
            await fixture.Db.SaveChangesAsync();
        });
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Equal(1, api.Calls);
        Assert.Equal(MaxOutboxStatuses.Cancelled, second.Status);
    }

    [Fact]
    public async Task TaskNotification_FormatsOneLineTitleWithoutBreakingEmojiOrCopyingBody()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture, "  Договор\r\n\tготов\u202E " + string.Concat(Enumerable.Repeat("👩‍💻", 170)));
        await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        var text = Assert.Single(api.Messages).Text;
        var lines = text.Split('\n');
        Assert.Equal(7, lines.Length);
        Assert.StartsWith($"Задача №{task.Id} — Договор готов 👩‍💻", lines[1]);
        Assert.EndsWith("👩‍💻…", lines[1]);
        Assert.DoesNotContain('\u202E', text);
        Assert.DoesNotContain('\r', text);
        Assert.DoesNotContain("PRIVATE", text);
        Assert.True(text.Length < MaxApiClient.MaxTextLength);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TaskNotification_DeferredRetryStillChecksAccess(bool retry)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        if (!retry) await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task), CancellationToken.None);
        if (retry) await fixture.Processor(new RecordingApiClient(transientFailure: true), TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        fixture.MoveTimeTo(new DateTimeOffset(queued.NextAttemptAt, TimeSpan.Zero));
        task.AssigneeUserId = null;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
    }

    [Theory]
    [InlineData(false, "done")]
    [InlineData(false, "cancelled")]
    [InlineData(true, "done")]
    [InlineData(true, "cancelled")]
    [InlineData(false, " Done ")]
    [InlineData(true, " CANCELLED ")]
    public async Task TaskReminder_DeferredDeliveryCancelsAfterTaskCloses(bool retry, string status)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        if (!retry) await fixture.ConfigureLimitsAsync(quietHoursEnabled: true, dailyLimit: 20);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskReminder), CancellationToken.None);
        if (retry)
        {
            await fixture.Processor(new RecordingApiClient(transientFailure: true), TaskFrontend).ProcessBatchAsync(CancellationToken.None);
            Assert.Equal(MaxOutboxStatuses.Failed, queued.Status);
        }
        else
        {
            Assert.True(queued.NextAttemptAt > fixture.Now);
        }

        task.Status = status;
        await fixture.Db.SaveChangesAsync();
        fixture.MoveTimeTo(new DateTimeOffset(queued.NextAttemptAt, TimeSpan.Zero));
        var api = new RecordingApiClient();

        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal("task-no-longer-active", queued.LastErrorCode);
        Assert.Null(queued.ProviderMessageId);
        Assert.Null(queued.SentAt);
    }

    [Theory]
    [InlineData("done", false, false)]
    [InlineData("cancelled", false, false)]
    [InlineData(" DONE ", true, false)]
    [InlineData(" Cancelled ", true, false)]
    [InlineData("inProgress", false, true)]
    [InlineData("approved", true, true)]
    public async Task MaxChangedTask_DefaultChecksStatusImmediatelyBeforeDelivery(string status, bool legacy, bool send)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged), default);
        if (legacy)
        {
            fixture.SetPayload(queued, MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.TaskChanged));
            await fixture.Db.SaveChangesAsync();
        }
        var retry = new RecordingApiClient(transientFailure: true);
        await fixture.Processor(retry, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Failed, queued.Status);
        task.Status = status;
        await fixture.Db.SaveChangesAsync();
        fixture.MoveTimeTo(new DateTimeOffset(queued.NextAttemptAt, TimeSpan.Zero));
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        if (send)
        {
            Assert.Single(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Sent, queued.Status);
        }
        else
        {
            Assert.Empty(api.Messages);
            Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
            Assert.Equal("task-no-longer-active", queued.LastErrorCode);
            Assert.Null(queued.SentAt);
        }
    }

    [Fact]
    public async Task MaxChangedTask_ClosedChangeDoesNotConsumeCompletionQuota()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(false, 1);
        var task = await AddMaxTaskAsync(fixture);
        task.Status = "done";
        await fixture.Db.SaveChangesAsync();
        var skipped = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged), default);
        var completed = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskCompleted)
            with
        { EventKey = "task:completed" }, default);

        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Cancelled, skipped.Status);
        Assert.Equal(0, skipped.AttemptCount);
        Assert.Equal(MaxOutboxStatuses.Sent, completed.Status);
        Assert.Single(api.Messages);
    }

    [Theory]
    [InlineData("done", UserNotificationTypes.TaskCompleted)]
    [InlineData("cancelled", UserNotificationTypes.TaskCancelled)]
    public async Task MaxChangedTask_ClosingAfterQueueRestoresEndNotificationWithoutBypassingQuota(string status, string type)
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(false, 1);
        var task = await AddMaxTaskAsync(fixture);
        var changed = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged), default);
        task.Status = status;
        await fixture.Db.SaveChangesAsync();
        var end = TaskRequest(fixture, task, type);
        var completed = await fixture.Outbox.QueueAsync(end with { EventKey = "task:end" }, default);
        var another = await fixture.Outbox.QueueAsync(end with { EventKey = "task:another" }, default);
        Assert.True(completed.NextAttemptAt > fixture.Now);
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Cancelled, changed.Status);
        Assert.Equal(fixture.Now, completed.NextAttemptAt);
        Assert.True(another.NextAttemptAt > fixture.Now);
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Sent, completed.Status);
        Assert.Equal(MaxOutboxStatuses.Queued, another.Status);
        Assert.Single(api.Messages);
    }

    [Fact]
    public async Task MaxChangedTask_LegacyLookupDoesNotAssumeIncompleteHistoryIsAnUnboundTemplate()
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var key = new string('k', 75);
        var queued = await fixture.Outbox.QueueAsync(fixture.Request() with { NotificationType = UserNotificationTypes.TaskChanged, EventKey = key }, default);
        fixture.SetPayload(queued, MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.TaskChanged));
        for (var i = 0; i < 36; i++)
        {
            fixture.Db.UserNotifications.Add(new UserNotification
            {
                RecipientUserId = fixture.UserId,
                Type = UserNotificationTypes.TaskChanged,
                EventKey = i == 0 ? key : key + i,
                TaskJournalItemId = task.Id,
                Title = "Test",
                BodyPreview = "Test",
            });
        }
        task.Status = "done";
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Empty(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Cancelled, queued.Status);
        Assert.Equal("task-source-unresolved", queued.LastErrorCode);
    }

    [Fact]
    public async Task MaxChangedTask_RespectsSettingsDisabledDuringDelivery()
    {
        await using var fixture = await Fixture.CreateAsync();
        await fixture.ConfigureLimitsAsync(false, 20, closedTaskChangesEnabled: true);
        var task = await AddMaxTaskAsync(fixture);
        task.Status = "done";
        await fixture.Db.SaveChangesAsync();
        var first = await fixture.Outbox.QueueAsync(fixture.Request(), default);
        var next = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, UserNotificationTypes.TaskChanged)
            with
        { EventKey = "task:second" }, default);
        var api = new RecordingApiClient
        {
            BeforeSend = () => fixture.ConfigureLimitsAsync(false, 20, closedTaskChangesEnabled: false),
        };
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Equal(MaxOutboxStatuses.Sent, first.Status);
        Assert.Equal(MaxOutboxStatuses.Cancelled, next.Status);
        Assert.Single(api.Messages);
    }

    [Theory]
    [InlineData(64, false)]
    [InlineData(65, false)]
    [InlineData(65, true)]
    public async Task MaxChangedTask_NoTaskLinkStillChecksBoundNotification(int length, bool legacy)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var key = new string('k', length);
        var queued = await fixture.Outbox.QueueAsync(fixture.Request() with { NotificationType = UserNotificationTypes.TaskChanged, EventKey = key }, default);
        if (legacy) fixture.SetPayload(queued, MaxMessageTemplateCatalog.RenderNotification(UserNotificationTypes.TaskChanged));
        fixture.Db.UserNotifications.Add(new UserNotification
        {
            RecipientUserId = fixture.UserId,
            Type = UserNotificationTypes.TaskChanged,
            EventKey = key,
            TaskJournalItemId = task.Id,
            Title = "Test",
            BodyPreview = "Test",
        });
        task.Status = "done";
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        Assert.Empty(api.Messages);
        Assert.Equal("task-no-longer-active", queued.LastErrorCode);
    }

    [Theory]
    [InlineData(UserNotificationTypes.TaskCancelled, "cancelled")]
    [InlineData(UserNotificationTypes.TaskCompleted, "done")]
    [InlineData(UserNotificationTypes.TaskCompleted, "cancelled")]
    [InlineData(UserNotificationTypes.TaskComment, "done")]
    [InlineData(UserNotificationTypes.TaskComment, "cancelled")]
    [InlineData(UserNotificationTypes.TaskChanged, "done")]
    [InlineData(UserNotificationTypes.TaskChanged, "cancelled")]
    public async Task TaskNotification_ClosedTaskRetainsHistoricalEvents(string type, string status)
    {
        await using var fixture = await Fixture.CreateAsync();
        var task = await AddMaxTaskAsync(fixture);
        var queued = await fixture.Outbox.QueueAsync(TaskRequest(fixture, task, type), CancellationToken.None);
        if (type == UserNotificationTypes.TaskChanged)
            await fixture.ConfigureLimitsAsync(quietHoursEnabled: false, dailyLimit: 20, closedTaskChangesEnabled: true);
        task.Status = status;
        await fixture.Db.SaveChangesAsync();
        var api = new RecordingApiClient();

        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(CancellationToken.None);

        Assert.Single(api.Messages);
        Assert.Equal(MaxOutboxStatuses.Sent, queued.Status);
        Assert.Null(queued.LastErrorCode);
    }

    [Theory]
    [InlineData("active")]
    [InlineData("active-legacy")]
    [InlineData("returned-long")]
    [InlineData("bad-source-mismatch")]
    [InlineData("bad-source-missing-link")]
    [InlineData("bad-source-empty")]
    [InlineData("bad-source-spaces")]
    [InlineData("bad-source-manual-retry")]
    [InlineData("returned")]
    [InlineData("changed")]
    [InlineData("decided")]
    [InlineData("stale-retry")]
    [InlineData("stale-queue")]
    [InlineData("observer")]
    [InlineData("stale-legacy")]
    [InlineData("stale-retry-legacy")]
    [InlineData("unrelated-retry")]
    public async Task DeadlineReviewerQueue_ValidatesCurrentAssignment(string scenario)
    {
        await using var fixture = await Fixture.CreateAsync();
        var invalidSource = scenario.StartsWith("bad-source-", StringComparison.Ordinal);
        if (invalidSource || scenario.EndsWith("legacy", StringComparison.Ordinal) || scenario == "returned-long") await SeedLongMaxTaskIdsAsync(fixture);
        var task = await AddMaxTaskAsync(fixture);
        task.AssigneeUserId = null;
        task.AuthorUserId = fixture.UserId;
        var request = new TaskJournalDeadlineChangeRequest
        {
            TaskJournalItemId = task.Id,
            RequestedByName = "Исполнитель",
            ReviewerUserId = fixture.UserId,
            ReviewerName = "Постановщик",
            CurrentDueAt = task.DueAt,
            RequestedDueAt = task.DueAt.AddDays(1),
            Reason = "Перенос",
            Status = "pending",
            UpdatedAt = fixture.Now,
        };
        fixture.Db.TaskJournalDeadlineChangeRequests.Add(request);
        await fixture.Db.SaveChangesAsync();
        var root = $"task:{task.Id}:deadline-change-request:{request.Id}";
        var send = TaskRequest(fixture, task, UserNotificationTypes.TaskDeadlineChangeRequested) with
        {
            EventKey = scenario switch
            {
                "observer" => $"{root}:requested",
                "unrelated-retry" => new string('я', 240),
                _ => $"{root}:reviewer:{fixture.UserId}:{fixture.Now.Ticks}",
            },
        };
        if (scenario == "stale-queue")
        {
            request.ReviewerUserId = null;
            await fixture.Db.SaveChangesAsync();
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.QueueAsync(send, default));
            Assert.Empty(await fixture.Db.MaxOutboxMessages.ToListAsync());
            return;
        }
        var queued = await fixture.Outbox.QueueAsync(send, default);
        if (invalidSource)
        {
            Assert.StartsWith("sha256:", queued.EventKey);
            var suffix = scenario switch
            {
                "bad-source-empty" => string.Empty,
                "bad-source-spaces" => "   ",
                _ => send.EventKey + "1",
            };
            fixture.SetPayload(queued, $"pp-max-notification:v1:{send.NotificationType}\n{suffix}");
            if (scenario == "bad-source-missing-link") queued.ProtectedActionUrl = null;
        }
        if (scenario == "returned-long")
        {
            Assert.StartsWith("sha256:", queued.EventKey);
            Assert.Equal(send.EventKey, MaxMessageTemplateCatalog.SourceKey(fixture.ReadPayload(queued), queued.EventKey));
            request.ReviewerUserId = null;
            request.UpdatedAt = fixture.Now.AddSeconds(1);
            await fixture.Db.SaveChangesAsync();
            request.ReviewerUserId = fixture.UserId;
            request.UpdatedAt = fixture.Now.AddSeconds(2);
        }
        if (scenario.EndsWith("legacy", StringComparison.Ordinal))
        {
            Assert.StartsWith("sha256:", queued.EventKey);
            fixture.SetPayload(queued, "pp-max-notification:v1:" + send.NotificationType);
        }
        if (scenario is "changed" or "stale-retry" or "stale-retry-legacy" or "observer" or "unrelated-retry") request.ReviewerUserId = null;
        if (scenario == "decided") request.Status = "superseded";
        if (scenario is "returned" or "stale-legacy") request.UpdatedAt = fixture.Now.AddSeconds(1);
        if (scenario is "stale-retry" or "stale-retry-legacy" or "unrelated-retry" or "bad-source-manual-retry") queued.Status = MaxOutboxStatuses.Failed;
        await fixture.Db.SaveChangesAsync();
        if (scenario == "unrelated-retry") await fixture.Outbox.RetryAsync(queued.PublicId, fixture.UserId, "Тест", default);
        if (scenario is "stale-retry" or "stale-retry-legacy" or "bad-source-manual-retry")
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Outbox.RetryAsync(queued.PublicId, fixture.UserId, "Тест", default));
            Assert.Equal(MaxOutboxStatuses.Failed, queued.Status);
            return;
        }
        var api = new RecordingApiClient();
        await fixture.Processor(api, TaskFrontend).ProcessBatchAsync(default);
        var current = scenario is "active" or "active-legacy" or "observer" or "unrelated-retry";
        Assert.Equal(current ? 1 : 0, api.Messages.Count);
        Assert.Equal(current ? MaxOutboxStatuses.Sent : MaxOutboxStatuses.Cancelled, queued.Status);
        if (!current) Assert.Equal(invalidSource ? "deadline-source-invalid" : "deadline-reviewer-changed", queued.LastErrorCode);
    }

    private sealed class CallbackMaxApi(Func<Task> afterFirstSend) : IMaxApiClient
    {
        public int Calls { get; private set; }
        public Task<MaxApiResult> CheckHealthAsync(string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxApiResult(true));
        public Task<MaxUploadSlotResult> CreateUploadSlotAsync(string mediaType, string botToken, CancellationToken cancellationToken = default) => Task.FromResult(new MaxUploadSlotResult(false));
        public async Task<MaxApiResult> SendTextAsync(long userId, string text, string botToken, string? actionText = null, Uri? actionUrl = null, CancellationToken cancellationToken = default)
        {
            Calls++;
            if (Calls == 1) await afterFirstSend();
            return new MaxApiResult(true, "synthetic");
        }
    }
}
