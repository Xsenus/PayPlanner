using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class TasksControllerTests
{
    private const string LinkMarker12 = "[PayPlanner:TaskContractorPayment]:12";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ContractorPaymentLink_OtherIdIsNeverCancelledOrReassigned(bool enabled)
    {
        await using var db = await CreateContextAsync();
        var (task, author) = await SeedContractorLinkTaskAsync(db);
        task.ContractorPaymentEnabled = enabled;
        var other = LinkExpense(LinkMarker12 + "3\nДругая задача");
        db.Payments.Add(other);
        await db.SaveChangesAsync();

        await CompleteContractorLinkTaskAsync(db, author);

        AssertUnchangedLinkExpense(await db.Payments.AsNoTracking().SingleAsync(p => p.Id == other.Id), other.SystemNotes);
        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.NotEqual(other.Id, saved.ContractorPaymentId);
        if (!enabled)
        {
            Assert.Null(saved.ContractorPaymentId);
            Assert.Equal(1, await db.Payments.CountAsync());
            return;
        }
        var own = await db.Payments.AsNoTracking().SingleAsync(p => p.Id != other.Id);
        Assert.Equal(own.Id, saved.ContractorPaymentId);
        Assert.StartsWith(LinkMarker12 + "\n", own.SystemNotes);
        Assert.Equal(700m, own.Amount);
    }

    [Fact]
    public async Task ContractorPaymentLink_OnlyExactLineIsReusedOnCompletionAndReplay()
    {
        await using var db = await CreateContextAsync();
        var (_, author) = await SeedContractorLinkTaskAsync(db);
        var other = LinkExpense(LinkMarker12 + "3");
        var own = LinkExpense($"История\r\n{LinkMarker12}\r\nУсловия");
        db.Payments.AddRange(other, own);
        await db.SaveChangesAsync();

        await CompleteContractorLinkTaskAsync(db, author);
        await CompleteContractorLinkTaskAsync(db, author, repeat: true);

        Assert.Equal(own.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).ContractorPaymentId);
        Assert.Equal(2, await db.Payments.CountAsync());
        AssertUnchangedLinkExpense(await db.Payments.AsNoTracking().SingleAsync(p => p.Id == other.Id), other.SystemNotes);
        var retained = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == own.Id);
        Assert.Equal(700m, retained.Amount);
        Assert.Equal($"История\r\n{LinkMarker12}\r\nУсловия", retained.SystemNotes);
        Assert.Equal(own.Id, (await db.PaymentResponsibles.AsNoTracking().SingleAsync()).PaymentId);
    }

    [Theory]
    [InlineData("duplicate")]
    [InlineData("duplicateWithLink")]
    [InlineData("twoTasksInNotes")]
    [InlineData("malformed")]
    [InlineData("quoted")]
    [InlineData("leadingZero")]
    [InlineData("foreignMarker")]
    [InlineData("shared")]
    [InlineData("otherOwner")]
    [InlineData("deleted")]
    [InlineData("manual")]
    [InlineData("invoice")]
    public async Task ContractorPaymentLink_DoesNotChangeOrReplaceDisputedPayment(string reason)
    {
        await using var db = await CreateContextAsync();
        var (task, author) = await SeedContractorLinkTaskAsync(db);
        var notes = reason switch
        {
            "twoTasksInNotes" => LinkMarker12 + "\n" + LinkMarker12 + "3",
            "foreignMarker" => LinkMarker12 + "3",
            "malformed" => LinkMarker12 + "-ошибка",
            "quoted" => "Комментарий " + LinkMarker12,
            "leadingZero" => "[PayPlanner:TaskContractorPayment]:012",
            "manual" => "Ручная операция",
            _ => LinkMarker12,
        };
        var expense = LinkExpense(notes);
        if (reason == "invoice") expense.DocumentKind = DocumentKind.Invoice;
        if (reason == "foreignMarker")
        {
            // Legacy descriptions cannot override another task's explicit marker.
            expense.Description = "Оплата исполнителю по задаче";
            expense.Notes = "Автоматически создано из задачи.";
        }
        db.Payments.Add(expense);
        if (reason is "duplicate" or "duplicateWithLink") db.Payments.Add(LinkExpense(LinkMarker12));
        if (reason is "foreignMarker" or "shared" or "manual" or "duplicateWithLink")
            task.ContractorPayment = expense;
        if (reason is "shared" or "otherOwner")
            db.TaskJournalItems.Add(new TaskJournalItem
            {
                Id = 123,
                Title = "Другая задача",
                ObjectName = "Дело",
                ContractorPayment = expense,
                ContractorPaymentEnabled = false,
                DueAt = task.DueAt,
            });
        await db.SaveChangesAsync();
        if (reason == "deleted")
        {
            db.Entry(expense).Property<bool>("IsDeleted").CurrentValue = true;
            await db.SaveChangesAsync();
        }
        var originalId = task.ContractorPaymentId;
        var count = await db.Payments.IgnoreQueryFilters().CountAsync();

        await CompleteContractorLinkTaskAsync(db, author);
        Assert.Equal(0, await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db));

        var saved = await db.TaskJournalItems.AsNoTracking().SingleAsync(t => t.Id == 12);
        Assert.Equal(originalId, saved.ContractorPaymentId);
        var rows = await db.Payments.IgnoreQueryFilters().AsNoTracking().ToListAsync();
        Assert.Equal(count, rows.Count);
        Assert.All(rows, row => AssertUnchangedLinkExpense(row, notes));
        Assert.Empty(await db.PaymentResponsibles.ToListAsync());
    }

    [Theory]
    [InlineData("paid")]
    [InlineData("partial")]
    [InlineData("paidDate")]
    [InlineData("lastPaymentDate")]
    [InlineData("cash")]
    [InlineData("balance")]
    [InlineData("isPaid")]
    [InlineData("processing")]
    public async Task ContractorPaymentLink_BackfillRecoversExistingExpenseOnceWithoutRewritingHistory(string kind)
    {
        await using var db = await CreateContextAsync();
        var (task, author) = await SeedContractorLinkTaskAsync(db);
        task.Status = "done";
        task.Result = "Принято";
        var expense = LinkExpense(LinkMarker12);
        expense.Status = kind == "paid" ? PaymentStatus.Completed : PaymentStatus.Pending;
        expense.PaidAmount = kind == "partial" ? 50m : 0m;
        expense.PaidDate = kind == "paidDate" ? expense.Date : null;
        expense.LastPaymentDate = kind == "lastPaymentDate" ? expense.Date : null;
        expense.IsPaid = kind == "isPaid";
        if (kind == "processing") expense.Status = PaymentStatus.Processing;
        if (kind == "cash")
            db.CashOrders.Add(new CashOrder
            {
                Number = "CASE-12",
                Payment = expense,
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Amount = 20m,
                Date = expense.Date,
            });
        if (kind == "balance")
            db.ClientBalanceTransactions.Add(new ClientBalanceTransaction
            {
                Payment = expense,
                Amount = 20m,
                ClientId = task.ClientId,
                Direction = ClientBalanceDirection.Debit,
                Type = ClientBalanceTransactionType.Refund,
                Description = "История выплаты",
            });
        db.Payments.Add(expense);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        Assert.Equal(1, await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db));
        db.ChangeTracker.Clear();
        Assert.Equal(0, await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db));
        await CompleteContractorLinkTaskAsync(db, author, repeat: true);

        Assert.Equal(expense.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).ContractorPaymentId);
        var row = await db.Payments.AsNoTracking().SingleAsync();
        Assert.Equal(expense.Status, row.Status);
        Assert.Equal(expense.IsPaid, row.IsPaid);
        Assert.Equal(expense.PaidAmount, row.PaidAmount);
        Assert.Equal(expense.PaidDate, row.PaidDate);
        Assert.Equal(expense.LastPaymentDate, row.LastPaymentDate);
        Assert.Equal(300m, row.Amount);
        Assert.Equal("Исходный получатель", row.CounterpartyName);
        Assert.Equal(LinkMarker12, row.SystemNotes);
        Assert.Null(row.ExpenseClientId);
        Assert.Empty(await db.PaymentResponsibles.ToListAsync());
    }

    [Fact]
    public async Task ContractorPaymentLink_BackfillRepairsPendingDetailsOnFirstPass()
    {
        await using var db = await CreateContextAsync();
        var (task, _) = await SeedContractorLinkTaskAsync(db);
        task.Status = "done";
        var payment = LinkExpense(LinkMarker12);
        payment.CounterpartyName = "";
        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(1, await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db));
        db.ChangeTracker.Clear();
        Assert.Equal(0, await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db));
        Assert.Equal(payment.Id, (await db.TaskJournalItems.AsNoTracking().SingleAsync()).ContractorPaymentId);
        var saved = await db.Payments.AsNoTracking().Include(p => p.Responsibles).SingleAsync();
        Assert.Equal(task.AssigneeUserId, Assert.Single(saved.Responsibles).UserId);
        Assert.Equal(task.AssigneeName, saved.CounterpartyName);
        Assert.Equal(task.ClientId, saved.ExpenseClientId);
        Assert.Equal(300m, saved.Amount);
        Assert.Equal(new DateTime(2026, 5, 12), saved.Date);
        Assert.Equal(PaymentStatus.Pending, saved.Status);
    }

    [Theory]
    [InlineData("shared")]
    [InlineData("marker")]
    [InlineData("paid")]
    [InlineData("posted")]
    public async Task ContractorPaymentLink_LegacyNameGuessSkipsTaskOrHistoricalExpense(string reason)
    {
        await using var db = await CreateContextAsync();
        var (task, _) = await SeedContractorLinkTaskAsync(db);
        var expense = LinkExpense(reason == "marker" ? LinkMarker12 : "Условия");
        expense.CounterpartyName = "";
        expense.Description = task.AssigneeName + " по договору";
        if (reason == "shared") task.ContractorPayment = expense;
        if (reason == "paid") expense.PaidAmount = 5m;
        if (reason == "posted")
            db.CashOrders.Add(new CashOrder
            {
                Number = "R-12",
                Payment = expense,
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Amount = 30m,
                Date = expense.Date,
            });
        var regular = LinkExpense("Старая запись");
        regular.CounterpartyName = "";
        regular.Description = expense.Description;
        db.Payments.AddRange(expense, regular);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        Assert.Equal(2, await LegacyExpensePaymentRecipientBackfillService.EnsureRecognizedRecipientsAsync(db));
        Assert.Equal(0, await LegacyExpensePaymentRecipientBackfillService.EnsureRecognizedRecipientsAsync(db));
        var rows = await db.Payments.AsNoTracking().Include(p => p.Responsibles).ToDictionaryAsync(p => p.Id);
        Assert.Empty(rows[expense.Id].Responsibles);
        Assert.True(string.IsNullOrEmpty(rows[expense.Id].CounterpartyName));
        Assert.Equal(task.AssigneeUserId, Assert.Single(rows[regular.Id].Responsibles).UserId);
    }

    [Fact]
    public async Task ContractorPaymentLink_TwoSqliteStartupRepairsCreateOnlyOneExpense()
    {
        var directory = Directory.CreateTempSubdirectory("payplanner-sal03-");
        try
        {
            var connection = new Microsoft.Data.Sqlite.SqliteConnectionStringBuilder
            {
                DataSource = Path.Combine(directory.FullName, "startup.db"),
                Pooling = false,
                DefaultTimeout = 10,
            };
            var options = new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection.ToString()).Options;
            await using var setup = new PaymentContext(options);
            await setup.Database.EnsureCreatedAsync();
            var (task, _) = await SeedContractorLinkTaskAsync(setup);
            task.Status = "done";
            await setup.SaveChangesAsync();
            var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            async Task<int> RepairAsync()
            {
                await using var db = new PaymentContext(options);
                await ready.Task;
                return await TaskContractorPaymentBackfillService.EnsureGeneratedPaymentDetailsAsync(db);
            }
            var first = RepairAsync();
            var second = RepairAsync();
            ready.SetResult();
            var changes = await Task.WhenAll(first, second);
            Assert.Equal(new[] { 0, 1 }, changes.OrderBy(value => value));
            var payment = await setup.Payments.AsNoTracking().SingleAsync();
            Assert.Equal(payment.Id, (await setup.TaskJournalItems.AsNoTracking().SingleAsync()).ContractorPaymentId);
            Assert.Equal(700m, payment.Amount);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    private static Payment LinkExpense(string notes) => new()
    {
        DocumentKind = DocumentKind.Payment,
        Type = PaymentType.Expense,
        Status = PaymentStatus.Pending,
        Date = new DateTime(2026, 5, 12),
        Amount = 300m,
        CounterpartyName = "Исходный получатель",
        Description = "Сохранённый расход",
        SystemNotes = notes,
    };

    private static void AssertUnchangedLinkExpense(Payment row, string notes)
    {
        Assert.Equal(PaymentStatus.Pending, row.Status);
        Assert.Equal(300m, row.Amount);
        Assert.Equal(new DateTime(2026, 5, 12), row.Date);
        Assert.Equal("Исходный получатель", row.CounterpartyName);
        Assert.Equal(notes, row.SystemNotes);
        Assert.Null(row.ExpenseClientId);
    }

    private static async Task<(TaskJournalItem Task, User Author)> SeedContractorLinkTaskAsync(PaymentContext db)
    {
        var author = await CreateAdminUserAsync(db, "author@example.test", "Постановщик");
        var executor = await CreateAdminUserAsync(db, "executor@example.test", "Исполнитель", isExternalContractor: true);
        var client = await CreateClientAsync(db, "Заказчик");
        var task = new TaskJournalItem
        {
            Id = 12,
            Title = "Результат",
            ObjectName = client.Name,
            ClientId = client.Id,
            AuthorUserId = author.Id,
            AuthorName = author.FullName,
            AssigneeUserId = executor.Id,
            AssigneeName = executor.FullName,
            Status = "inProgress",
            DueAt = DateTime.UtcNow.AddHours(2),
            ContractorPaymentEnabled = true,
            ContractorPaymentOnResult = true,
            ContractorPaymentAmount = 700m,
            ContractorPaymentResultDelayDays = 5,
        };
        db.TaskJournalItems.Add(task);
        return (task, author);
    }

    private async Task CompleteContractorLinkTaskAsync(PaymentContext db, User author, bool repeat = false)
    {
        db.ChangeTracker.Clear();
        var controller = CreateController(db, new RecordingNotificationService(), author);
        var action = await controller.UpdateStatus(12, new UpdateTaskJournalStatusRequest
        {
            Status = "done",
            Result = repeat ? null : "Принято",
        }, CancellationToken.None);
        Assert.IsType<OkObjectResult>(action.Result);
        db.ChangeTracker.Clear();
    }
}
