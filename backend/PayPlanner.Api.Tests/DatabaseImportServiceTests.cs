using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class DatabaseImportServiceTests
{
    [Fact]
    public async Task ImportSqliteAsync_PreservesRecordedServicesAndMapsFirstReceipts()
    {
        var sourcePath = Path.Combine(Path.GetTempPath(), $"services-{Guid.NewGuid():N}.sqlite");
        await using var target = await CreateOpenConnectionAsync();
        var date = new DateTime(2026, 4, 10);
        async Task SeedAsync(SqliteConnection connection, bool incoming)
        {
            await using var db = CreateContext(connection);
            await db.Database.EnsureCreatedAsync();
            var service = new ServiceDictionaryItem { Name = incoming ? "Incoming" : "Original" };
            foreach (var label in new[] { "Paid", "Partial", "No service", "Reversed", "First receipt", "New" })
            {
                if (!incoming && label == "New") continue;
                var payment = CreatePayment(date, 100m, label);
                var withoutService = incoming ? label == "Partial" : label == "No service";
                payment.Service = withoutService ? null : service;
                if (incoming || label != "First receipt")
                {
                    payment.PaidAmount = label == "Partial" ? 30m : 100m;
                    payment.IsPaid = label != "Partial";
                    payment.Status = payment.IsPaid ? PaymentStatus.Completed : PaymentStatus.Pending;
                }
                db.Payments.Add(payment);
            }
            await db.SaveChangesAsync();
            if (!incoming)
            {
                var reversed = await db.Payments.SingleAsync(p => p.Description == "Reversed");
                reversed.PaidAmount = 0m;
                reversed.Status = PaymentStatus.Pending;
                reversed.IsPaid = false;
                await db.SaveChangesAsync();
            }
        }

        try
        {
            await using (var source = new SqliteConnection($"Data Source={sourcePath};Pooling=False"))
            {
                await source.OpenAsync();
                await SeedAsync(source, true);
            }
            await SeedAsync(target, false);
            var result = await CreateService(target).ImportSqliteAsync(sourcePath);
            Assert.True(result.Success);
            await using var verify = CreateContext(target);
            var services = await verify.Payments.Select(p => new { p.Description, Name = p.Service == null ? null : p.Service.Name })
                .ToDictionaryAsync(p => p.Description, p => p.Name);
            Assert.Equal("Original", services["Paid"]);
            Assert.Equal("Original", services["Partial"]);
            Assert.Equal("Original", services["Reversed"]);
            Assert.Null(services["No service"]);
            Assert.Equal("Incoming", services["First receipt"]);
            Assert.Equal("Incoming", services["New"]);
        }
        finally { TryDeleteFile(sourcePath); }
    }

    [Fact]
    public async Task ImportSqliteAsync_WhenDuplicatePaymentsShareKey_PreservesDeferredMappingsForRelations()
    {
        var sourcePath = Path.Combine(Path.GetTempPath(), $"payplanner-import-source-{Guid.NewGuid():N}.sqlite");
        await using var targetConnection = await CreateOpenConnectionAsync();

        try
        {
            await SeedDuplicatePaymentsSourceAsync(sourcePath);

            await using (var targetSetupDb = CreateContext(targetConnection))
            {
                await targetSetupDb.Database.EnsureCreatedAsync();
            }

            var service = CreateService(targetConnection);
            var result = await service.ImportSqliteAsync(sourcePath);

            Assert.True(result.Success);
            Assert.DoesNotContain(result.Tables, table => table.Errors > 0);

            await using var verifyDb = CreateContext(targetConnection);
            var importedPayment = await verifyDb.Payments.SingleAsync();
            var linkedCase = await verifyDb.ClientCases.SingleAsync(item => item.Title == "Linked case");
            var importedLink = await verifyDb.InvoiceClientCases.SingleAsync();

            Assert.Equal(importedPayment.Id, importedLink.PaymentId);
            Assert.Equal(linkedCase.Id, importedLink.ClientCaseId);
        }
        finally
        {
            TryDeleteFile(sourcePath);
        }
    }

    [Fact]
    public async Task ImportSqliteAsync_WhenImportingContractInvoices_MapsRelationsToImportedPayments()
    {
        var sourcePath = Path.Combine(Path.GetTempPath(), $"payplanner-import-source-{Guid.NewGuid():N}.sqlite");
        await using var targetConnection = await CreateOpenConnectionAsync();

        try
        {
            await SeedContractInvoiceSourceAsync(sourcePath);

            int existingTargetPaymentId;
            await using (var targetSetupDb = CreateContext(targetConnection))
            {
                await targetSetupDb.Database.EnsureCreatedAsync();

                var existingPayment = CreatePayment(
                    new DateTime(2026, 1, 5),
                    1_000m,
                    "Existing target payment");

                targetSetupDb.Payments.Add(existingPayment);
                await targetSetupDb.SaveChangesAsync();
                existingTargetPaymentId = existingPayment.Id;
            }

            var service = CreateService(targetConnection);
            var result = await service.ImportSqliteAsync(sourcePath);

            Assert.True(result.Success);
            Assert.DoesNotContain(result.Tables, table => table.Errors > 0);

            await using var verifyDb = CreateContext(targetConnection);
            var importedPayment = await verifyDb.Payments
                .SingleAsync(payment => payment.Description == "Imported contract invoice payment");
            var contractLink = await verifyDb.ContractInvoices.SingleAsync();

            Assert.NotEqual(existingTargetPaymentId, importedPayment.Id);
            Assert.Equal(importedPayment.Id, contractLink.InvoiceId);
        }
        finally
        {
            TryDeleteFile(sourcePath);
        }
    }

    [Theory]
    [InlineData("PaymentContractCorrections", true, true, false)]
    [InlineData("PaymentContractCorrections", false, true, false)]
    [InlineData("PaymentContractCorrections", false, false, true)]
    [InlineData("InvoiceServiceChanges", true, true, false)]
    [InlineData("InvoiceServiceChanges", false, true, false)]
    [InlineData("InvoiceServiceChanges", false, false, true)]
    [InlineData("PaymentServiceCorrections", true, false, false, "pending")]
    [InlineData("PaymentServiceCorrections", true, false, false, "approved")]
    [InlineData("PaymentServiceCorrections", true, false, false, "rejected")]
    [InlineData("PaymentServiceCorrections", true, false, false, "withdrawn")]
    [InlineData("PaymentServiceCorrections", false, true, false, "pending")]
    [InlineData("PaymentServiceCorrections", false, true, false, "approved")]
    [InlineData("PaymentServiceCorrections", false, true, false, "rejected")]
    [InlineData("PaymentServiceCorrections", false, true, false, "withdrawn")]
    [InlineData("PaymentServiceCorrections", false, false, true, "approved")]
    public async Task ImportSqliteAsync_PaymentReviewHistory_RejectsLossAndLeavesUnrelatedRowsAlone(
        string historyTable, bool incoming, bool samePayment, bool allowed, string status = "pending")
    {
        var path = Path.Combine(Path.GetTempPath(), $"payplanner-review-{Guid.NewGuid():N}.sqlite");
        await using var targetConnection = await CreateOpenConnectionAsync();
        var date = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Utc);

        static InvoiceServiceChange ServiceHistory(int paymentId) => new()
        {
            Id = Guid.NewGuid(),
            LineId = 7,
            InvoiceId = 81,
            InvoicePaymentId = paymentId,
            RequestedByUserId = 1,
            RequestedAt = DateTime.UtcNow,
            SourceVersion = new string('a', 64),
            SourceName = "One",
            TargetName = "Two",
            Reason = "Review"
        };

        static PaymentContractCorrection History(int paymentId) => new()
        {
            Id = Guid.NewGuid(),
            PaymentId = paymentId,
            InvoiceId = 81,
            InvoicePaymentId = 82,
            TargetContractId = 83,
            TargetContractNumber = "D-83",
            RequestedByUserId = 1,
            RequestedAt = DateTime.UtcNow,
            SourceVersion = new string('A', 64),
            TargetVersion = new string('B', 64),
            Reason = "Review"
        };

        void AddHistory(PaymentContext db, Payment row)
        {
            if (historyTable == "InvoiceServiceChanges") db.InvoiceServiceChanges.Add(ServiceHistory(row.Id));
            else if (historyTable == "PaymentContractCorrections") db.PaymentContractCorrections.Add(History(row.Id));
            else db.PaymentServiceCorrections.Add(new PaymentServiceCorrection
            {
                Id = Guid.NewGuid(),
                PaymentId = row.Id,
                PaymentCreatedAt = row.CreatedAt,
                Revision = 1,
                OriginalServiceId = row.ServiceId,
                TargetServiceId = 83,
                TargetName = "Two",
                RequestedByUserId = 1,
                RequestedAt = date,
                SourceVersion = new string('a', 64),
                Reason = "Review",
                Status = status,
                DecisionByUserId = status switch { "pending" => null, "withdrawn" => 1, _ => 2 },
                DecidedAt = status == "pending" ? null : date.AddHours(1)
            });
        }

        try
        {
            await using (var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString()))
            {
                await connection.OpenAsync();
                await using var source = CreateContext(connection);
                await source.Database.EnsureCreatedAsync();
                var row = CreatePayment(date, 700m, samePayment ? "Protected" : "Unrelated");
                source.Clients.Add(new Client { Name = "Import marker" });
                source.Payments.Add(row);
                await source.SaveChangesAsync();
                if (incoming)
                {
                    AddHistory(source, row);
                    await source.SaveChangesAsync();
                }
                else
                {
                    await source.Database.ExecuteSqlRawAsync("DROP TABLE PaymentContractCorrections");
                    await source.Database.ExecuteSqlRawAsync("DROP TABLE InvoiceServiceChanges");
                    await source.Database.ExecuteSqlRawAsync("DROP TABLE PaymentServiceCorrections");
                }
            }

            await using (var target = CreateContext(targetConnection))
            {
                await target.Database.EnsureCreatedAsync();
                var row = CreatePayment(date, 700m, "Protected");
                if (samePayment) row.Id = 73; // The import key matches even when the databases use different IDs.
                row.PaidAmount = 700m;
                row.IsPaid = true;
                row.Status = PaymentStatus.Completed;
                target.Payments.Add(row);
                await target.SaveChangesAsync();
                AddHistory(target, row);
                await target.SaveChangesAsync();
            }

            var result = await CreateService(targetConnection).ImportSqliteAsync(path, CancellationToken.None);
            Assert.Equal(allowed, result.Success);
            if (!allowed)
            {
                var problem = Assert.Single(result.Tables, t => t.Errors != 0);
                Assert.Equal(incoming ? historyTable : "Payments", problem.Table);
                Assert.Contains("согласования", problem.Message);
                if (incoming)
                {
                    Assert.Single(result.Tables);
                    Assert.Equal(1, problem.SourceRows);
                }
            }
            await using var check = CreateContext(targetConnection);
            Assert.Equal(allowed, await check.Clients.AnyAsync(client => client.Name == "Import marker"));
            Assert.Equal(allowed ? 2 : 1, await check.Payments.CountAsync());
            var original = await check.Payments.SingleAsync(row => row.Description == "Protected");
            if (historyTable == "PaymentServiceCorrections")
            {
                var correction = await check.PaymentServiceCorrections.SingleAsync();
                Assert.Equal(original.Id, correction.PaymentId);
                Assert.Equal(original.CreatedAt, correction.PaymentCreatedAt);
                Assert.Equal(original.ServiceId, correction.OriginalServiceId);
                Assert.Equal(status, correction.Status);
            }
            else if (historyTable == "InvoiceServiceChanges")
                Assert.Equal(original.Id, (await check.InvoiceServiceChanges.SingleAsync()).InvoicePaymentId);
            else
                Assert.Equal(original.Id, (await check.PaymentContractCorrections.SingleAsync()).PaymentId);
            Assert.Equal(PaymentStatus.Completed, original.Status);
            Assert.Equal(700m, original.PaidAmount);
        }
        finally
        {
            TryDeleteFile(path);
        }
    }

    [Theory]
    [InlineData(true, "ACT-A", false)]
    [InlineData(false, "ACT-A", false)]
    [InlineData(false, "ACT-B", false)]
    [InlineData(false, " act-b ", false)]
    [InlineData(false, "OTHER", true)]
    public async Task ImportSqliteAsync_CorrectionHistory_StopsOnlyUnsafeImports(bool incomingChain, string number, bool allowed)
    {
        var sourcePath = Path.Combine(Path.GetTempPath(), $"payplanner-import-acts-{Guid.NewGuid():N}.sqlite");
        await using var targetConnection = await CreateOpenConnectionAsync();
        var date = new DateTime(2026, 10, 12, 0, 0, 0, DateTimeKind.Utc);
        const string marker = "Import marker";

        Act Chain() => new()
        {
            Number = "ACT-B",
            Date = date,
            Amount = 75m,
            OriginalAct = new Act { Number = "ACT-A", Date = date, Amount = 100m }
        };

        try
        {
            await using (var connection = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = sourcePath,
                Pooling = false
            }.ToString()))
            {
                await connection.OpenAsync();
                await using var source = CreateContext(connection);
                await source.Database.EnsureCreatedAsync();
                source.Clients.Add(new Client { Name = marker });
                source.Acts.Add(incomingChain ? Chain() : new Act { Number = number, Date = date, Amount = 900m });
                await source.SaveChangesAsync();
            }

            await using (var target = CreateContext(targetConnection))
            {
                await target.Database.EnsureCreatedAsync();
                if (!incomingChain)
                {
                    target.Acts.Add(Chain());
                    await target.SaveChangesAsync();
                }
            }

            var result = await CreateService(targetConnection).ImportSqliteAsync(sourcePath, CancellationToken.None);
            Assert.Equal(allowed, result.Success);
            if (!allowed)
            {
                var problem = Assert.Single(result.Tables);
                Assert.Equal("Acts", problem.Table);
                Assert.Contains("корректиров", problem.Message);
                Assert.Equal(1, result.TablesWithErrors);
                Assert.Equal(1, problem.Errors);
                Assert.False(problem.Completed);
            }

            await using var check = CreateContext(targetConnection);
            Assert.Equal(allowed, await check.Clients.AnyAsync(client => client.Name == marker));
            var acts = await check.Acts.OrderBy(act => act.Number).ToArrayAsync();
            Assert.Equal(incomingChain ? 0 : allowed ? 3 : 2, acts.Length);
            if (!incomingChain)
            {
                Assert.Equal(100m, acts[0].Amount);
                Assert.Equal(75m, acts[1].Amount);
                Assert.Equal(acts[0].Id, acts[1].OriginalActId);
                if (allowed) Assert.Equal(900m, acts[2].Amount);
            }
        }
        finally
        {
            TryDeleteFile(sourcePath);
        }
    }

    private static DatabaseImportService CreateService(SqliteConnection targetConnection)
    {
        var factory = new TestPaymentContextFactory(CreateOptions(targetConnection), new HttpContextAccessor());
        var provider = new DatabaseProviderInfo(DatabaseProviderKind.Sqlite, targetConnection.ConnectionString);
        return new DatabaseImportService(factory, provider, NullLogger<DatabaseImportService>.Instance);
    }

    private static async Task SeedDuplicatePaymentsSourceAsync(string sourcePath)
    {
        await using var sourceConnection = new SqliteConnection($"Data Source={sourcePath}");
        await sourceConnection.OpenAsync();
        await using var sourceDb = CreateContext(sourceConnection);
        await sourceDb.Database.EnsureCreatedAsync();

        var client = new Client { Name = "Source client" };
        var primaryCase = new ClientCase { Client = client, Title = "Primary case" };
        var linkedCase = new ClientCase { Client = client, Title = "Linked case" };
        var invoice = new Invoice
        {
            Number = "INV-100",
            Date = new DateTime(2026, 4, 1),
        };

        var firstPayment = CreateInvoicePayment(invoice, client, primaryCase, "Duplicated invoice payment");
        var secondPayment = CreateInvoicePayment(invoice, client, primaryCase, "Duplicated invoice payment");

        sourceDb.ClientCases.Add(linkedCase);
        sourceDb.Payments.AddRange(firstPayment, secondPayment);
        await sourceDb.SaveChangesAsync();

        sourceDb.InvoiceClientCases.Add(new InvoiceClientCase
        {
            PaymentId = secondPayment.Id,
            ClientCaseId = linkedCase.Id,
        });

        await sourceDb.SaveChangesAsync();
    }

    private static async Task SeedContractInvoiceSourceAsync(string sourcePath)
    {
        await using var sourceConnection = new SqliteConnection($"Data Source={sourcePath}");
        await sourceConnection.OpenAsync();
        await using var sourceDb = CreateContext(sourceConnection);
        await sourceDb.Database.EnsureCreatedAsync();

        var client = new Client { Name = "Contract client" };
        var contract = new Contract
        {
            Number = "CTR-1",
            Date = new DateTime(2026, 4, 2),
        };
        var invoice = new Invoice
        {
            Number = "INV-200",
            Date = new DateTime(2026, 4, 2),
        };
        var payment = CreateInvoicePayment(invoice, client, null, "Imported contract invoice payment");

        sourceDb.Payments.Add(payment);
        sourceDb.Contracts.Add(contract);
        await sourceDb.SaveChangesAsync();

        sourceDb.ContractInvoices.Add(new ContractInvoice
        {
            ContractId = contract.Id,
            InvoiceId = payment.Id,
        });

        await sourceDb.SaveChangesAsync();
    }

    private static Payment CreateInvoicePayment(Invoice invoice, Client client, ClientCase? clientCase, string description)
    {
        var paymentDate = new DateTime(2026, 4, 15);
        return new Payment
        {
            Invoice = invoice,
            Client = client,
            ClientCase = clientCase,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Amount = 15_000m,
            Date = paymentDate,
            PlannedDate = paymentDate,
            Description = description,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
        };
    }

    private static Payment CreatePayment(DateTime date, decimal amount, string description)
        => new()
        {
            Amount = amount,
            Date = date,
            PlannedDate = date,
            Description = description,
            Status = PaymentStatus.Pending,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Payment,
        };

    private static PaymentContext CreateContext(SqliteConnection connection)
        => new(CreateOptions(connection), new HttpContextAccessor());

    private static DbContextOptions<PaymentContext> CreateOptions(SqliteConnection connection)
        => new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection)
            .Options;

    private static async Task<SqliteConnection> CreateOpenConnectionAsync()
    {
        var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        return connection;
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
        }
    }

    private sealed class TestPaymentContextFactory : IDbContextFactory<PaymentContext>
    {
        private readonly DbContextOptions<PaymentContext> _options;
        private readonly IHttpContextAccessor _httpContextAccessor;

        public TestPaymentContextFactory(DbContextOptions<PaymentContext> options, IHttpContextAccessor httpContextAccessor)
        {
            _options = options;
            _httpContextAccessor = httpContextAccessor;
        }

        public PaymentContext CreateDbContext()
            => new(_options, _httpContextAccessor);

        public Task<PaymentContext> CreateDbContextAsync(CancellationToken cancellationToken = default)
            => Task.FromResult(CreateDbContext());
    }
}
