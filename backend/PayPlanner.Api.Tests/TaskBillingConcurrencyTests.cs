using System.Diagnostics;
using System.Reflection;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Notifications;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TaskBillingConcurrencyTests(PostgreSqlModelTemplate modelTemplate) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData("link", false)]
    [InlineData("link", true)]
    [InlineData("create", false)]
    [InlineData("create", true)]
    public async Task MovingTaskAndBillingItCannotCommitIncompatibleBindings(string billingOperation, bool billingFirst)
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;
        var firstOperation = billingFirst ? billingOperation : "move";
        var secondOperation = billingFirst ? "move" : billingOperation;
        var (first, second) = await fixture.RaceAsync(firstOperation, secondOperation);
        Assert.IsAssignableFrom<ObjectResult>(first);
        Assert.True(first is OkObjectResult or CreatedResult, $"First operation returned {first.GetType().Name}.");

        await using var db = fixture.Open();
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.Equal(billingFirst ? fixture.OriginalClientId : fixture.OtherClientId, task.ClientId);
        Assert.Equal(billingFirst ? fixture.OriginalCaseId : fixture.OtherCaseId, task.ClientCaseId);
        if (billingFirst)
        {
            Assert.NotNull(task.BillingInvoiceId);
            var invoice = await db.Payments.SingleAsync(item => item.Id == task.BillingInvoiceId);
            Assert.Equal(task.ClientId, invoice.ClientId);
            Assert.Equal(task.ClientCaseId, invoice.ClientCaseId);
        }
        else Assert.Null(task.BillingInvoiceId);
        Assert.IsType<BadRequestObjectResult>(second);
    }

    [Theory]
    [InlineData("link", "create")]
    [InlineData("create", "link")]
    public async Task ConcurrentInvoiceCreationAndLinkingCannotBillTheSameTaskTwice(string firstOperation, string secondOperation)
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;
        var (first, second) = await fixture.RaceAsync(firstOperation, secondOperation);
        Assert.True(first is OkObjectResult or CreatedResult);
        Assert.IsType<BadRequestObjectResult>(second);
        await using var db = fixture.Open();
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        Assert.NotNull(task.BillingInvoiceId);
        Assert.Equal(firstOperation == "link", task.BillingInvoiceId == fixture.InvoiceId);
        Assert.Equal(firstOperation == "create" ? 2 : 1, await db.Payments.CountAsync());
    }

    [Fact]
    public async Task ConcurrentAutomaticInvoicesWaitForTheirYearAndSaveDistinctNumbers()
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;

        var (december, january) = await fixture.RaceAsync("numberDecember", "numberJanuary", expectYearLock: false);
        Assert.IsType<CreatedResult>(december);
        Assert.IsType<CreatedResult>(january);
        var (first, second) = await fixture.RaceAsync("numberJanuary", "numberJanuary", expectYearLock: true);
        Assert.IsType<CreatedResult>(first);
        Assert.IsType<CreatedResult>(second);

        await using var db = fixture.Open();
        var rows = await db.Invoices.AsNoTracking().Where(invoice => invoice.Number != "RACE-EXISTING")
            .OrderBy(invoice => invoice.Date).ThenBy(invoice => invoice.Id)
            .Select(invoice => new { invoice.Date, invoice.Number }).ToArrayAsync();
        Assert.Collection(rows,
            row => { Assert.Equal(new DateTime(2026, 12, 31), row.Date); Assert.Equal("500", row.Number); },
            row => { Assert.Equal(new DateTime(2027, 1, 1), row.Date); Assert.Equal("1", row.Number); },
            row => { Assert.Equal(new DateTime(2027, 1, 1), row.Date); Assert.Equal("2", row.Number); },
            row => { Assert.Equal(new DateTime(2027, 1, 1), row.Date); Assert.Equal("3", row.Number); });
        var paymentLinks = await db.Payments.AsNoTracking().Where(payment => payment.Id != fixture.InvoiceId)
            .Select(payment => new { payment.Account, payment.InvoiceId, CanonicalNumber = payment.Invoice!.Number }).ToArrayAsync();
        Assert.Equal(4, paymentLinks.Length);
        Assert.Equal(4, paymentLinks.Select(payment => payment.InvoiceId).Distinct().Count());
        Assert.All(paymentLinks, payment => Assert.Equal(payment.CanonicalNumber, payment.Account));
    }

    [Theory]
    [InlineData("numberContractSecondClient", "2-01/01-27")]
    [InlineData("numberContractSecondClientNextDay", "2-02/01-27")]
    public async Task ConcurrentAutomaticContractsForDifferentClientsSaveDistinctNumbers(string secondOperation, string expectedSecondNumber)
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;

        var (first, second) = await fixture.RaceAsync("numberContractFirstClient", secondOperation, expectRowLock: true);
        var firstContract = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(first).Value);
        var secondContract = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(second).Value);
        Assert.Equal("1-01/01-27", firstContract.Number);
        Assert.Equal(expectedSecondNumber, secondContract.Number);
        await using var db = fixture.Open();
        Assert.Equal(2, await db.Contracts.CountAsync());
    }

    [Fact]
    public async Task ConcurrentIdenticalContractCreatesReuseTheCommittedNumber()
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;

        var (first, second) = await fixture.RaceAsync("replayNumberedContract", "replayNumberedContract", expectRowLock: true);
        var created = Assert.IsType<ContractDto>(Assert.IsType<CreatedResult>(first).Value);
        var replayed = Assert.IsType<ContractDto>(Assert.IsType<OkObjectResult>(second).Value);
        Assert.Equal(created.Id, replayed.Id);
        Assert.Equal(created.Number, replayed.Number);
        await using var db = fixture.Open();
        Assert.Single(await db.Contracts.ToListAsync());
        Assert.Single(await db.ContractCreateReceipts.ToListAsync());
    }

    [Theory]
    [InlineData("replayNumberedAct", false)]
    [InlineData("changeNumberedAct", true)]
    public async Task ConcurrentActCreatesWithTheSameKeyWaitBeforeLockingTheSameClient(string secondOperation, bool changed)
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;

        var (first, second) = await fixture.RaceAsync("replayNumberedAct", secondOperation, expectRowLock: true);
        var created = Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(first).Value);
        Assert.Equal("1", created.Number);
        if (changed)
        {
            var conflict = Assert.IsType<ConflictObjectResult>(second);
            Assert.Contains("уже создал акт", Assert.IsType<string>(conflict.Value));
        }
        else
        {
            var replay = Assert.IsType<ActDto>(Assert.IsType<OkObjectResult>(second).Value);
            Assert.Equal(created.Id, replay.Id);
            Assert.Equal(created.Number, replay.Number);
        }

        await using var db = fixture.Open();
        Assert.Equal(created.Id, (await db.Acts.SingleAsync()).Id);
        Assert.Equal(created.Id, (await db.ActCreateReceipts.SingleAsync()).ActId);
    }

    [Fact]
    public async Task ConcurrentAutomaticActsForDifferentClientsContinueTheSameYear()
    {
        await using var fixture = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (fixture is null) return;

        var (first, second) = await fixture.RaceAsync("replayNumberedAct", "numberActSecondClient", expectRowLock: true);
        Assert.Equal("1", Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(first).Value).Number);
        Assert.Equal("2", Assert.IsType<ActDto>(Assert.IsType<CreatedResult>(second).Value).Number);
        await using var db = fixture.Open();
        Assert.Equal(2, await db.Acts.CountAsync());
        Assert.Equal(2, await db.ActCreateReceipts.CountAsync());
    }

    [Theory]
    [InlineData("deleteInvoice", true)]
    [InlineData("moveInvoice", true)]
    [InlineData("deleteInvoice", false)]
    [InlineData("moveInvoice", false)]
    public async Task LinkingTaskPreventsConcurrentInvoiceDeletionOrCounterpartyChange(string operation, bool hasInvoiceEntity = true)
    {
        await using var fixture = await Fixture.CreateAsync(hasInvoiceEntity, modelTemplate);
        if (fixture is null) return;
        var (linked, invoiceChange) = await fixture.RaceAsync("link", operation);
        Assert.IsType<OkObjectResult>(linked);
        Assert.IsType<BadRequestObjectResult>(invoiceChange);
        await using var db = fixture.Open();
        var task = await db.TaskJournalItems.AsNoTracking().SingleAsync();
        var invoice = await db.Payments.AsNoTracking().SingleAsync(item => item.Id == fixture.InvoiceId);
        Assert.Equal(invoice.Id, task.BillingInvoiceId);
        Assert.Equal(task.ClientId, invoice.ClientId);
        Assert.Equal(task.ClientCaseId, invoice.ClientCaseId);
    }

    [Fact]
    public async Task FixtureCleanupWaitsForOwnedConnectionsWithoutTerminatingThem()
    {
        await using var fixture = await Fixture.CreateAsync();
        if (fixture is null) return;
        await using var held = fixture.Open();
        await held.Database.OpenConnectionAsync();
        var databaseName = held.Database.GetDbConnection().Database;
        var waiting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.WaitingForCleanupConnections = () => waiting.TrySetResult();
        var cleanup = fixture.DisposeAsync().AsTask();
        try
        {
            var reached = await Task.WhenAny(waiting.Task, cleanup).WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Same(waiting.Task, reached);
            Assert.False(cleanup.IsCompleted);
            Assert.Equal(1, await held.Database.SqlQueryRaw<int>("SELECT 1 AS \"Value\"").SingleAsync());
        }
        finally
        {
            await held.Database.CloseConnectionAsync();
            await cleanup;
        }

        var settings = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES"))
        { Database = "postgres", Pooling = false };
        await using var admin = new NpgsqlConnection(settings.ConnectionString);
        await admin.OpenAsync();
        await using var exists = new NpgsqlCommand("SELECT count(*) FROM pg_database WHERE datname = @name", admin);
        exists.Parameters.AddWithValue("name", databaseName);
        Assert.Equal(0L, (long)(await exists.ExecuteScalarAsync())!);
    }

    [Fact]
    public async Task ModelFixtureClonesKeepBillingSeedsAndOpenInterceptorsIndependent()
    {
        await using var first = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        await using var second = await Fixture.CreateAsync(modelTemplate: modelTemplate);
        if (first is null || second is null) return;
        Assert.Equal(first.UserId, second.UserId);
        Assert.Equal(first.TaskId, second.TaskId);
        Assert.Equal(first.InvoiceId, second.InvoiceId);
        var firstInterceptor = new CountingSaveInterceptor();
        var secondInterceptor = new CountingSaveInterceptor();
        await using var firstDb = first.Open(firstInterceptor);
        await using var secondDb = second.Open(secondInterceptor);
        Assert.NotEqual(firstDb.Database.GetDbConnection().Database, secondDb.Database.GetDbConnection().Database);
        Assert.Equal("false", (await firstDb.SystemSettings.SingleAsync(row => row.Key == "notifications.email.enabled")).Value);
        Assert.Equal(2, await firstDb.Clients.CountAsync());
        Assert.Equal(2, await secondDb.Clients.CountAsync());
        firstDb.Clients.Add(new Client { Name = "first billing clone only" });
        await firstDb.SaveChangesAsync();
        Assert.Equal(1, firstInterceptor.Saves);
        Assert.Equal(0, secondInterceptor.Saves);
        Assert.False(await secondDb.Clients.AnyAsync(row => row.Name == "first billing clone only"));
        secondDb.Clients.Add(new Client { Name = "second billing clone only" });
        await secondDb.SaveChangesAsync();
        Assert.Equal(1, firstInterceptor.Saves);
        Assert.Equal(1, secondInterceptor.Saves);
        await using var reopened = first.Open();
        Assert.True(await reopened.Clients.AnyAsync(row => row.Name == "first billing clone only"));
        Assert.False(await reopened.Clients.AnyAsync(row => row.Name == "second billing clone only"));
        Assert.Single(await firstDb.TaskJournalItems.ToArrayAsync());
        Assert.Single(await secondDb.TaskJournalItems.ToArrayAsync());
    }

    private sealed class Fixture(string connectionString, string adminConnectionString, string databaseName,
        PostgreSqlModelTemplate.DatabaseLease? modelLease = null) : IAsyncDisposable
    {
        public int UserId { get; private set; }
        public int TaskId { get; private set; }
        public int InvoiceId { get; private set; }
        public int OriginalClientId { get; private set; }
        public int OriginalCaseId { get; private set; }
        public int OtherClientId { get; private set; }
        public int OtherCaseId { get; private set; }
        public Action? WaitingForCleanupConnections { get; set; }

        public PostgreSqlPaymentContext Open(IInterceptor? interceptor = null)
        {
            var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(connectionString);
            if (interceptor is not null) options.AddInterceptors(interceptor);
            return new PostgreSqlPaymentContext(options.Options);
        }

        public static async Task<Fixture?> CreateAsync(bool hasInvoiceEntity = true, PostgreSqlModelTemplate? modelTemplate = null)
        {
            var setupStarted = Stopwatch.GetTimestamp();
            var configured = Environment.GetEnvironmentVariable("PAYPLANNER_TEST_POSTGRES");
            if (string.IsNullOrWhiteSpace(configured))
            {
                Assert.False(string.Equals(Environment.GetEnvironmentVariable("CI"), "true", StringComparison.OrdinalIgnoreCase),
                    "PAYPLANNER_TEST_POSTGRES must be configured in CI.");
                return null;
            }

            var name = "payplanner_task_billing_" + Guid.NewGuid().ToString("N");
            var admin = new NpgsqlConnectionStringBuilder(configured) { Database = "postgres", Pooling = false };
            var schemaStarted = Stopwatch.GetTimestamp();
            PostgreSqlModelTemplate.DatabaseLease? modelLease = null;
            if (modelTemplate is not null)
            {
                modelLease = await modelTemplate.CreateDatabaseAsync();
                name = modelLease.Name;
            }
            else
            {
                await using (var connection = new NpgsqlConnection(admin.ConnectionString))
                {
                    await connection.OpenAsync();
                    await using var create = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", connection);
                    await create.ExecuteNonQueryAsync();
                }
            }
            var target = new NpgsqlConnectionStringBuilder(admin.ConnectionString) { Database = name };
            var fixture = new Fixture(modelLease?.ConnectionString ?? target.ConnectionString, admin.ConnectionString, name, modelLease);
            try
            {
                await using var db = fixture.Open();
                if (modelLease is null) await db.Database.EnsureCreatedAsync();
                var mode = modelLease is null ? "native-pg" : "model-pg";
                ReportPhase(mode, "schema", schemaStarted);
                var seedStarted = Stopwatch.GetTimestamp();
                var role = await db.Roles.FirstOrDefaultAsync(item => item.Name == "admin") ?? new Role { Name = "admin" };
                var actor = new User { Role = role, Email = "billing-race@payplanner.local", FullName = "Synthetic billing actor", PasswordHash = "unused", IsActive = true, IsApproved = true };
                var original = new Client { Name = "Original synthetic client" };
                var other = new Client { Name = "Other synthetic client" };
                var originalCase = new ClientCase { Client = original, Title = "Original synthetic case" };
                var otherCase = new ClientCase { Client = other, Title = "Other synthetic case" };
                var invoice = new Payment
                {
                    Invoice = hasInvoiceEntity ? new Invoice { Number = "RACE-EXISTING", Date = DateTime.UtcNow.Date } : null,
                    Account = "RACE-EXISTING",
                    DocumentKind = DocumentKind.Invoice,
                    Type = PaymentType.Income,
                    Client = original,
                    ClientCase = originalCase,
                    Amount = 100m,
                    Date = DateTime.UtcNow.Date,
                };
                var task = new TaskJournalItem
                {
                    Client = original,
                    ClientCase = originalCase,
                    AuthorUser = actor,
                    AssigneeUser = actor,
                    Title = "Synthetic billing task",
                    ObjectName = original.Name,
                    DueAt = DateTime.UtcNow.AddDays(1),
                    ClientBillingClassification = TaskClientBillingClassification.Billable,
                };
                db.AddRange(actor, original, other, originalCase, otherCase, invoice, task);
                await db.SaveChangesAsync();
                fixture.UserId = actor.Id;
                fixture.TaskId = task.Id;
                fixture.InvoiceId = invoice.Id;
                fixture.OriginalClientId = original.Id;
                fixture.OtherClientId = other.Id;
                fixture.OriginalCaseId = originalCase.Id;
                fixture.OtherCaseId = otherCase.Id;
                ReportPhase(mode, "seed", seedStarted);
                ReportPhase(mode, "setup", setupStarted);
                return fixture;
            }
            catch
            {
                await fixture.DisposeAsync();
                throw;
            }
        }

        public async Task<(IActionResult First, IActionResult Second)> RaceAsync(string firstOperation, string secondOperation,
            bool? expectYearLock = null, bool? expectRowLock = null)
        {
            var barrier = new BeforeSaveBarrier();
            await using var firstDb = Open(barrier);
            await using var secondDb = Open();
            await firstDb.Database.OpenConnectionAsync();
            await secondDb.Database.OpenConnectionAsync();
            var secondPid = ((NpgsqlConnection)secondDb.Database.GetDbConnection()).ProcessID;
            var first = ExecuteAsync(firstDb, firstOperation);
            Task<IActionResult>? second = null;
            var blocked = false;
            try
            {
                await Task.WhenAny(barrier.Arrived.Task, first).WaitAsync(TimeSpan.FromSeconds(15));
                Assert.False(first.IsCompleted, "First operation must reach the save barrier before returning.");
                second = ExecuteAsync(secondDb, secondOperation);
                // A fixed implementation blocks on the first row lock; the old implementation
                // completes the competing write. Wait for either observable state, not a timing guess.
                blocked = await WaitForCompletionOrDatabaseLockAsync(second, secondPid, expectYearLock.HasValue);
            }
            finally { barrier.Release.TrySetResult(); }
            var firstResult = await first.WaitAsync(TimeSpan.FromSeconds(20));
            Assert.NotNull(second);
            var secondResult = await second.WaitAsync(TimeSpan.FromSeconds(20));
            if (expectYearLock is bool expected) Assert.Equal(expected, blocked);
            if (expectRowLock is bool expectedRowLock) Assert.Equal(expectedRowLock, blocked);
            return (firstResult, secondResult);
        }

        private async Task<bool> WaitForCompletionOrDatabaseLockAsync(Task operation, int pid, bool observeAnnualSeries)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            await using var observer = new NpgsqlConnection(connectionString);
            await observer.OpenAsync(timeout.Token);
            while (!operation.IsCompleted)
            {
                var sql = observeAnnualSeries
                    ? "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = @pid AND NOT granted AND locktype = 'advisory' AND classid = 831036 AND objid = 2027 AND objsubid = 2)"
                    : "SELECT cardinality(pg_blocking_pids(@pid)) > 0";
                await using var query = new NpgsqlCommand(sql, observer);
                query.Parameters.AddWithValue("pid", pid);
                if (await query.ExecuteScalarAsync(timeout.Token) is true) return true;
                await Task.Delay(10, timeout.Token);
            }
            return false;
        }

        private async Task<IActionResult> ExecuteAsync(PostgreSqlPaymentContext db, string operation)
        {
            var context = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([
                        new Claim(ClaimTypes.NameIdentifier, UserId.ToString()),
                        new Claim(ClaimTypes.Role, "admin"), new Claim(ClaimTypes.Name, "Synthetic billing actor"),
                    ], "Synthetic")),
                },
            };
            var tasks = new TasksController(db, DispatchProxy.Create<INotificationService, NoOutboundNotifications>()) { ControllerContext = context };
            var invoices = new InvoicesController(db, null!, new NoRequiredFields()) { ControllerContext = context };
            return operation switch
            {
                "move" => (await tasks.UpdateTask(TaskId, new UpsertTaskJournalItemRequest
                {
                    ClientId = OtherClientId,
                    ClientCaseId = OtherCaseId,
                    Title = "Moved synthetic task",
                    AssigneeUserId = UserId,
                    DueAt = DateTime.UtcNow.AddDays(1),
                    Status = "new",
                }, CancellationToken.None)).Result!,
                "link" => (await tasks.LinkTaskBillingInvoice(TaskId, new LinkTaskBillingInvoiceRequest
                { InvoiceId = InvoiceId, ConfirmedIncludedInInvoice = true }, CancellationToken.None)).Result!,
                "create" => (await invoices.Create(InvoiceRequest(false, true), CancellationToken.None)).Result!,
                "numberDecember" => (await invoices.Create(NumberedInvoiceRequest(new DateTime(2026, 12, 31), "500"), CancellationToken.None)).Result!,
                "numberJanuary" => (await invoices.Create(NumberedInvoiceRequest(new DateTime(2027, 1, 1)), CancellationToken.None)).Result!,
                "numberContractFirstClient" => await CreateNumberedContractAsync(db, context, OriginalClientId, new DateTime(2027, 1, 1)),
                "numberContractSecondClient" => await CreateNumberedContractAsync(db, context, OtherClientId, new DateTime(2027, 1, 1)),
                "numberContractSecondClientNextDay" => await CreateNumberedContractAsync(db, context, OtherClientId, new DateTime(2027, 1, 2)),
                "replayNumberedContract" => await CreateNumberedContractAsync(db, context, OriginalClientId, new DateTime(2027, 1, 1), contractCreateRequestId),
                "replayNumberedAct" => await CreateNumberedActAsync(db, context, OriginalClientId, new DateTime(2027, 1, 1), actCreateRequestId, null),
                "changeNumberedAct" => await CreateNumberedActAsync(db, context, OriginalClientId, new DateTime(2027, 1, 1), actCreateRequestId, "Изменённый акт"),
                "numberActSecondClient" => await CreateNumberedActAsync(db, context, OtherClientId, new DateTime(2027, 2, 1), Guid.NewGuid(), null),
                "moveInvoice" => (await invoices.Update(InvoiceId, InvoiceRequest(true, false), CancellationToken.None)).Result!,
                "deleteInvoice" => await invoices.Delete(InvoiceId, CancellationToken.None),
                _ => throw new ArgumentOutOfRangeException(nameof(operation)),
            };
        }

        private readonly Guid contractCreateRequestId = Guid.NewGuid();
        private readonly Guid actCreateRequestId = Guid.NewGuid();

        private static async Task<IActionResult> CreateNumberedActAsync(PaymentContext db, ControllerContext context, int clientId,
            DateTime date, Guid requestId, string? title)
        {
            var controller = new ActsController(db, new NoRequiredFields()) { ControllerContext = context };
            return (await controller.Create(new UpsertActRequest
            {
                CreateRequestId = requestId,
                Date = date,
                ClientId = clientId,
                Title = title,
                LineItems = [new ActLineItemRequest { SourceKey = "manual:concurrency", Name = "Услуги", Quantity = 1m, Price = 100m }],
            }, CancellationToken.None)).Result!;
        }

        private static async Task<IActionResult> CreateNumberedContractAsync(PaymentContext db, ControllerContext context, int clientId, DateTime date, Guid? requestId = null)
        {
            var controller = new ContractsController(db, new NoRequiredFields()) { ControllerContext = context };
            return (await controller.Create(new UpsertContractRequest
            {
                CreateRequestId = requestId,
                Date = date,
                Amount = 100m,
                Clients = [new UpsertContractClientRequest { ClientId = clientId }],
            }, CancellationToken.None)).Result!;
        }

        private UpsertInvoiceRequest InvoiceRequest(bool otherClient, bool newInvoice) => new()
        {
            Number = newInvoice ? "RACE-CREATED" : "RACE-EXISTING",
            Date = DateTime.UtcNow.Date,
            ClientId = otherClient ? OtherClientId : OriginalClientId,
            ClientCaseId = otherClient ? OtherCaseId : OriginalCaseId,
            Amount = 100m,
            BillingTaskIds = newInvoice ? [TaskId] : [],
        };

        private UpsertInvoiceRequest NumberedInvoiceRequest(DateTime date, string? number = null) => new()
        {
            Number = number,
            AssignNumberOnSave = number is null,
            Date = date,
            ClientId = OtherClientId,
            Amount = 100m,
        };

        public async ValueTask DisposeAsync()
        {
            var started = Stopwatch.GetTimestamp();
            if (modelLease is not null)
            {
                await modelLease.DisposeAsync();
                ReportPhase("model-pg", "cleanup", started);
                return;
            }
            Assert.StartsWith("payplanner_task_billing_", databaseName, StringComparison.Ordinal);
            await using var connection = new NpgsqlConnection(adminConnectionString);
            await connection.OpenAsync();
            await PostgreSqlMigratedTemplate.DropOwnedDatabaseAsync(connection, databaseName, WaitingForCleanupConnections);
            ReportPhase("native-pg", "cleanup", started);
        }

        private static void ReportPhase(string mode, string phase, long started)
        {
            try { Console.WriteLine(FormattableString.Invariant($"PP_FIXTURE_PHASE family=TaskBillingConcurrency mode={mode} phase={phase} elapsedMs={Stopwatch.GetElapsedTime(started).TotalMilliseconds:F3}")); }
            catch (Exception error) when (error is IOException or ObjectDisposedException)
            { /* Diagnostics must not hide a business failure or lose a lease. */ }
        }
    }

    private sealed class CountingSaveInterceptor : SaveChangesInterceptor
    {
        public int Saves { get; private set; }
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<Client>().Any(entry => entry.State == EntityState.Added)) Saves++;
            return ValueTask.FromResult(result);
        }
    }

    private sealed class BeforeSaveBarrier : SaveChangesInterceptor
    {
        public TaskCompletionSource Arrived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Arrived.TrySetResult();
            await Release.Task.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            return result;
        }
    }

    public class NoOutboundNotifications : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.ReturnType == typeof(Task)) return Task.CompletedTask;
            if (targetMethod?.ReturnType == typeof(Task<IReadOnlyList<NotificationDelivery>>))
                return Task.FromResult<IReadOnlyList<NotificationDelivery>>([]);
            throw new InvalidOperationException("Unexpected notification contract in synthetic test.");
        }
    }

    private sealed class NoRequiredFields : IFormRequirementsService
    {
        public Task<List<string>> GetRequiredFieldsAsync(string section, CancellationToken ct = default) => Task.FromResult(new List<string>());
        public Task<List<string>> GetMissingFieldsAsync(string section, object model, CancellationToken ct = default) => Task.FromResult(new List<string>());
    }
}
