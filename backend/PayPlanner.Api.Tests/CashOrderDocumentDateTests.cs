using System.Data.Common;
using System.Globalization;
using System.IO.Compression;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class CashOrderDocumentDateTests(PostgreSqlModelTemplate databases) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task PrintForPayment_UsesOnlyAuthorizedUnambiguousBasisDocuments(bool postgres)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, adminId) = await SeedAsync(db, "UTC");
            var companyId = await db.LegalEntities.Select(company => company.Id).SingleAsync();
            var cashier = new User
            {
                Email = "basis-reader@example.test",
                PasswordHash = "hash",
                FullName = "Кассир",
                IsActive = true,
                IsApproved = true,
                IsEmployee = true,
                Role = new Role { Name = "basis-reader" },
            };
            db.Users.Add(cashier);
            await db.SaveChangesAsync();
            db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = cashier.Id, LegalEntityId = companyId });
            var permissions = new[] { RolePermissionCatalog.Payments, RolePermissionCatalog.Accounts,
                RolePermissionCatalog.Acts, RolePermissionCatalog.Contracts }
                .Select(section => new RolePermission
                {
                    RoleId = cashier.RoleId,
                    Section = section,
                    CanView = true,
                    ViewScope = DataVisibilityScope.All,
                }).ToArray();
            db.RolePermissions.AddRange(permissions);

            var customer = new Client { Name = "Заказчик по документам" };
            var otherCustomer = new Client { Name = "Другой заказчик" };
            var invoice = new Invoice { Number = "INV-10", Date = new DateTime(2098, 12, 1) };
            var contract = new Contract { Number = "CON-30", Date = new DateTime(2098, 11, 23), SellerCompanyId = companyId };
            contract.ClientContracts.Add(new ClientContract { Client = customer });
            var header = new Payment
            {
                Invoice = invoice,
                Contract = contract,
                Date = invoice.Date,
                PlannedDate = invoice.Date,
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
                SellerCompanyId = companyId,
                Client = customer,
            };
            payment.Invoice = invoice;
            payment.Client = customer;
            payment.SellerCompanyId = companyId;
            payment.Account = "INV-10";
            payment.Description = "Рассрочка по счету №INV-10 · платеж 2/3";
            db.Payments.Add(header);
            var act = new Act
            {
                Invoice = header,
                Number = "ACT-20",
                Date = new DateTime(2098, 12, 20),
                SellerCompanyId = companyId,
                Client = customer,
            };
            db.Acts.Add(act);
            db.Clients.Add(otherCustomer);
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();

            var pdf = new CapturePdf();
            var controller = CreateController(db, cashier.Id, pdf);
            async Task<string> PreviewAsync() => System.Net.WebUtility.HtmlDecode(
                Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, default)).Content!);
            const string expected = "Оплата от клиента. Счёт №INV-10 от 01.12.2098. Акт №ACT-20 от 20.12.2098. Договор №CON-30 от 23.11.2098. Рассрочка по счету №INV-10 · платеж 2/3";
            var full = await PreviewAsync();
            Assert.Equal(3, full.Split(expected, StringSplitOptions.None).Length);
            Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());

            var actPermission = db.RolePermissions.Where(item => item.RoleId == cashier.RoleId
                && item.Section == RolePermissionCatalog.Acts);
            await actPermission.ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanView, false));
            var withoutAct = await PreviewAsync();
            Assert.Contains("Счёт №INV-10 от 01.12.2098", withoutAct);
            Assert.Contains("Договор №CON-30 от 23.11.2098", withoutAct);
            Assert.DoesNotContain("ACT-20", withoutAct);
            await actPermission.ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanView, true));

            var secondAct = new Act
            {
                InvoiceId = header.Id,
                Number = "ACT-OTHER",
                Date = act.Date,
                SellerCompanyId = companyId,
                ClientId = customer.Id,
            };
            db.Acts.Add(secondAct);
            await db.SaveChangesAsync();
            var ambiguous = await PreviewAsync();
            Assert.Contains("Счёт №INV-10 от 01.12.2098", ambiguous);
            Assert.DoesNotContain("ACT-20", ambiguous);
            Assert.DoesNotContain("ACT-OTHER", ambiguous);

            await db.RolePermissions.Where(item => item.RoleId == cashier.RoleId && item.Section != RolePermissionCatalog.Payments)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanView, false));
            var denied = await PreviewAsync();
            Assert.DoesNotContain("01.12.2098", denied);
            Assert.DoesNotContain("ACT-20", denied);
            Assert.DoesNotContain("CON-30", denied);
            Assert.Contains(payment.Description, denied);
            Assert.Empty(await db.CashOrders.ToListAsync());

            db.Acts.Remove(secondAct);
            await db.SaveChangesAsync();
            var saved = CreatedOrder(await CreateController(db, adminId).CreateFromPayment(payment.Id, default));
            Assert.Equal(expected, saved.PrintedBasis);
            Assert.DoesNotContain("CON-30", saved.Basis!);
            var savedHtml = await PreviewAsync();
            Assert.Contains(saved.Basis!, savedHtml);
            Assert.DoesNotContain("CON-30", savedHtml);

            await db.RolePermissions.Where(item => item.RoleId == cashier.RoleId)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanView, true));
            await db.Contracts.Where(item => item.Id == contract.Id).ExecuteUpdateAsync(setters =>
                setters.SetProperty(item => item.Number, "CON-EDITED"));
            db.ChangeTracker.Clear();
            Assert.Equal(expected, Order(await controller.GetById(saved.Id, default)).PrintedBasis);
            Assert.Contains(expected, await PreviewAsync());
            var html = Assert.IsType<ContentResult>(await controller.Print(saved.Id, default));
            Assert.Contains(expected, System.Net.WebUtility.HtmlDecode(html.Content!));
            Assert.IsType<FileContentResult>(await controller.DownloadPdf(saved.Id, default));
            Assert.Contains(expected, System.Net.WebUtility.HtmlDecode(pdf.Html));
            var word = Assert.IsType<FileContentResult>(await controller.DownloadWord(saved.Id, default));
            using var archive = new ZipArchive(new MemoryStream(word.FileContents));
            using var reader = new StreamReader(archive.GetEntry("word/document.xml")!.Open());
            Assert.Contains(expected, System.Net.WebUtility.HtmlDecode(await reader.ReadToEndAsync()));

            await actPermission.ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanView, false));
            var reduced = Order(await controller.GetById(saved.Id, default)).PrintedBasis!;
            Assert.Contains("CON-30", reduced);
            Assert.DoesNotContain("ACT-20", reduced);
            Assert.IsType<FileContentResult>(await controller.DownloadPdf(saved.Id, default));
            Assert.DoesNotContain("ACT-20", pdf.Html);

            await db.ClientContracts.Where(link => link.ContractId == contract.Id).ExecuteDeleteAsync();
            db.ClientContracts.Add(new ClientContract { ContractId = contract.Id, ClientId = otherCustomer.Id });
            await db.SaveChangesAsync();
            var wrongParty = Order(await controller.GetById(saved.Id, default)).PrintedBasis!;
            Assert.Contains("Счёт №INV-10 от 01.12.2098", wrongParty);
            Assert.DoesNotContain("CON-30", wrongParty);
            var savedWithWrongParty = await PreviewAsync();
            Assert.DoesNotContain("CON-30", savedWithWrongParty);
            Assert.DoesNotContain("CON-EDITED", savedWithWrongParty);
        });

    [Theory]
    [InlineData(false, PaymentType.Income, CashOrderType.Incoming, "Оплата от клиента")]
    [InlineData(true, PaymentType.Income, CashOrderType.Incoming, "Оплата от клиента")]
    [InlineData(false, PaymentType.Expense, CashOrderType.Outgoing, "Выдача наличных")]
    [InlineData(true, PaymentType.Expense, CashOrderType.Outgoing, "Выдача наличных")]
    public Task CreateFromPayment_BasisMatchesDirectionAndPreview(bool postgres, PaymentType type, CashOrderType orderType, string expected)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "UTC");
            payment.Type = type;
            payment.Account = "  ТЕСТ-001  ";
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var before = await PaymentSnapshotAsync(db, payment.Id);
            var controller = CreateController(db, userId);
            var preview = Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, CancellationToken.None));
            Assert.Contains(expected, preview.Content);
            Assert.Contains("счет №ТЕСТ-001", preview.Content);
            const string tag = """<div class="payment-preview">Предпросмотр. Ордер ещё не оформлен.</div>""";
            Assert.Equal(type == PaymentType.Income ? 2 : 1, preview.Content!.Split(tag, StringSplitOptions.None).Length - 1);
            Assert.Empty(await db.CashOrders.ToListAsync());
            var created = CreatedOrder(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(orderType, created.Type);
            Assert.StartsWith(expected, created.Basis);
            Assert.Contains("счет №ТЕСТ-001", created.Basis);
            Assert.Equal(payment.PaidAmount, created.Amount);
            var savedPrint = Assert.IsType<ContentResult>(await controller.Print(created.Id, CancellationToken.None));
            Assert.Contains(expected, savedPrint.Content);
            Assert.DoesNotContain(tag, savedPrint.Content);
            Assert.DoesNotContain(tag, Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, default)).Content);
            Assert.Contains("счет №ТЕСТ-001", savedPrint.Content);
            var repeated = Order(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(created.Id, repeated.Id);
            Assert.Equal(created.Basis, repeated.Basis);
            Assert.Single(await db.CashOrders.ToListAsync());
            Assert.Empty(await db.MoneyOperations.ToListAsync());
            db.ChangeTracker.Clear();
            Assert.Equal(before, await PaymentSnapshotAsync(db, payment.Id));
        });

    [Theory]
    [InlineData(false, "UTC")]
    [InlineData(true, "UTC")]
    [InlineData(false, "Asia/Novosibirsk")]
    [InlineData(true, "Asia/Novosibirsk")]
    public Task CreateFromPayment_PreservesSelectedDayAcrossPreviewSaveReloadAndRetry(bool postgres, string timeZoneId)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, timeZoneId);
            var selectedDay = new DateTime(2099, 1, 1);
            Assert.Equal(selectedDay, payment.PaymentDocumentDate);
            Assert.Equal(DateTimeKind.Unspecified, payment.PaymentDocumentDate!.Value.Kind);
            Assert.NotEqual(payment.PaymentDocumentDate, payment.PlannedDate);
            Assert.NotEqual(payment.PaymentDocumentDate, payment.PaidDate);
            Assert.NotEqual(payment.PaymentDocumentDate, payment.LastPaymentDate);
            db.ChangeTracker.Clear();
            var before = await PaymentSnapshotAsync(db, payment.Id);
            var controller = CreateController(db, userId);

            var preview = Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, CancellationToken.None));
            AssertPrintedSelectedDay(preview.Content!);
            Assert.Empty(await db.CashOrders.ToListAsync());
            Assert.Empty(await db.MoneyOperations.ToListAsync());

            var created = CreatedOrder(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(selectedDay, created.Date);
            Assert.StartsWith("ПКО-2099-", created.Number);
            Assert.Equal(payment.PaidAmount, created.Amount);
            Assert.Equal(payment.Id, created.PaymentId);
            var repeated = Order(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(created.Id, repeated.Id);
            Assert.Equal(created.Number, repeated.Number);
            Assert.Equal(selectedDay, repeated.Date);

            db.ChangeTracker.Clear();
            var reloaded = Order(await controller.GetById(created.Id, CancellationToken.None));
            Assert.Equal(selectedDay, reloaded.Date);
            var savedPrint = Assert.IsType<ContentResult>(await controller.Print(created.Id, CancellationToken.None));
            var paymentPrint = Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, CancellationToken.None));
            AssertPrintedSelectedDay(savedPrint.Content!);
            AssertPrintedSelectedDay(paymentPrint.Content!);
            Assert.Single(await db.CashOrders.ToListAsync());
            Assert.Empty(await db.MoneyOperations.ToListAsync());
            Assert.Single(await db.Payments.ToListAsync());
            db.ChangeTracker.Clear();
            Assert.Equal(before, await PaymentSnapshotAsync(db, payment.Id));
        });

    [Theory]
    [InlineData(false, "last")]
    [InlineData(true, "last")]
    [InlineData(false, "paid")]
    [InlineData(true, "paid")]
    [InlineData(false, "date")]
    [InlineData(true, "date")]
    public Task CreateFromPayment_WithoutSelectedDayRetainsLegacyFallback(bool postgres, string fallback)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "UTC");
            payment.PaymentDocumentDate = null;
            if (fallback != "last") payment.LastPaymentDate = null;
            if (fallback == "date") payment.PaidDate = null;
            await db.SaveChangesAsync();
            var expected = fallback == "last" ? new DateTime(2098, 12, 31)
                : fallback == "paid" ? new DateTime(2098, 12, 30) : new DateTime(2098, 12, 29);
            db.ChangeTracker.Clear();
            var before = await PaymentSnapshotAsync(db, payment.Id);
            var controller = CreateController(db, userId);

            var created = CreatedOrder(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(expected, created.Date);
            Assert.NotEqual(payment.PlannedDate, created.Date);
            var repeated = Order(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(created.Id, repeated.Id);
            Assert.Single(await db.CashOrders.ToListAsync());
            Assert.Empty(await db.MoneyOperations.ToListAsync());
            db.ChangeTracker.Clear();
            Assert.Equal(before, await PaymentSnapshotAsync(db, payment.Id));
        });

    [Theory]
    [InlineData(false, CashOrderStatus.Draft)]
    [InlineData(true, CashOrderStatus.Draft)]
    [InlineData(false, CashOrderStatus.Posted)]
    [InlineData(true, CashOrderStatus.Posted)]
    public Task CreateFromPayment_ReturnsExistingOrderWithoutRewritingHistory(bool postgres, CashOrderStatus status)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "Asia/Novosibirsk");
            var oldOrder = new CashOrder
            {
                Number = "ПКО-2080-0042",
                Date = new DateTime(2080, 1, 2),
                Type = CashOrderType.Incoming,
                Status = status,
                Amount = 37m,
                PaymentId = payment.Id,
                Basis = "Сохранённое основание",
                Appendix = "Сохранённое приложение",
                Comment = "Сохранённый комментарий",
                CreatedAt = new DateTime(2080, 1, 2, 10, 0, 0, DateTimeKind.Utc),
            };
            db.CashOrders.Add(oldOrder);
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var stored = await db.CashOrders.SingleAsync(order => order.Id == oldOrder.Id);
            var orderBefore = ScalarSnapshot(db, stored);
            var paymentBefore = await PaymentSnapshotAsync(db, payment.Id);
            var controller = CreateController(db, userId);

            for (var attempt = 0; attempt < 2; attempt++)
            {
                var result = Order(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
                Assert.Equal(oldOrder.Id, result.Id);
                Assert.Equal(new DateTime(2080, 1, 2), result.Date);
                Assert.Equal("ПКО-2080-0042", result.Number);
                Assert.Equal(37m, result.Amount);
                Assert.Equal(status, result.Status);
            }
            var print = Assert.IsType<ContentResult>(await controller.PrintForPayment(payment.Id, CancellationToken.None));
            Assert.Contains("02.01.2080", print.Content);
            Assert.DoesNotContain("01.01.2099", print.Content);
            db.ChangeTracker.Clear();
            Assert.Equal(orderBefore, ScalarSnapshot(db, await db.CashOrders.SingleAsync()));
            Assert.Equal(paymentBefore, await PaymentSnapshotAsync(db, payment.Id));
            Assert.Empty(await db.MoneyOperations.ToListAsync());
        });

    [Fact]
    public async Task CreateFromPayment_PostgreSqlConcurrentRequestsReturnTheSameOrder()
    {
        await using var lease = await databases.CreateDatabaseAsync();
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(lease.ConnectionString).Options;
        await using var seed = new PostgreSqlPaymentContext(options);
        var (payment, userId) = await SeedAsync(seed, "UTC");
        seed.CashOrders.Add(new CashOrder
        {
            PaymentId = payment.Id,
            MoneyOperation = new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                Date = new DateTime(2099, 1, 1),
                Amount = 10m,
                Currency = "RUB",
            },
            Number = "РКО-2099-0001",
            Date = new DateTime(2099, 1, 1),
            Type = CashOrderType.Outgoing,
            Status = CashOrderStatus.Posted,
            Amount = 10m,
            Currency = "RUB",
        });
        await seed.SaveChangesAsync();
        var preview = Assert.IsType<ContentResult>(await CreateController(seed, userId).PrintForPayment(payment.Id, default));
        Assert.DoesNotContain("РКО-2099-0001", preview.Content);

        var concurrentOptions = new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString).AddInterceptors(new TwoRequestGate(command =>
                command.Contains("FROM \"Payments\"", StringComparison.Ordinal)
                && command.EndsWith("FOR UPDATE", StringComparison.Ordinal))).Options;
        await using var first = new PostgreSqlPaymentContext(concurrentOptions);
        await using var second = new PostgreSqlPaymentContext(concurrentOptions);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(40));
        var results = await Task.WhenAll(
            CreateController(first, userId).CreateFromPayment(payment.Id, timeout.Token),
            CreateController(second, userId).CreateFromPayment(payment.Id, timeout.Token));

        var created = CreatedOrder(Assert.Single(results.OfType<CreatedResult>()));
        Assert.Equal(created.Id, Order(Assert.Single(results.OfType<OkObjectResult>())).Id);
        Assert.Equal("ПКО-2099-0001", created.Number);
        Assert.Equal(2, await seed.CashOrders.CountAsync());
        Assert.Equal(created.Id, await seed.CashOrders.Where(order => order.MoneyOperationId == null).Select(order => order.Id).SingleAsync());
    }

    [Theory]
    [InlineData("")]
    [InlineData("ПКО-2099-0001")]
    public async Task Create_PostgreSqlJournalAndPaymentUseTheSameAnnualSeries(string manualNumber)
    {
        await using var lease = await databases.CreateDatabaseAsync();
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql(lease.ConnectionString)
            .AddInterceptors(new TwoRequestGate(command => command.Contains("pg_advisory_xact_lock(831039,", StringComparison.Ordinal)))
            .Options;
        await using var journal = new PostgreSqlPaymentContext(options);
        await using var receipt = new PostgreSqlPaymentContext(options);
        var (payment, userId) = await SeedAsync(journal, "UTC");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(40));

        var results = await Task.WhenAll(
            CreateController(journal, userId).Create(new CashOrder
            {
                Type = CashOrderType.Incoming,
                Date = new DateTime(2099, 1, 1),
                Number = manualNumber,
                Amount = 25m,
                Currency = "RUB",
            }, timeout.Token),
            CreateController(receipt, userId).CreateFromPayment(payment.Id, timeout.Token));

        var numbers = await journal.CashOrders.AsNoTracking().OrderBy(order => order.Number)
            .Select(order => order.Number).ToArrayAsync(timeout.Token);
        if (manualNumber.Length != 0 && results[0] is ConflictObjectResult)
        {
            Assert.Equal("ПКО-2099-0001", CreatedOrder(results[1]).Number);
            Assert.Equal(new[] { "ПКО-2099-0001" }, numbers);
        }
        else
        {
            Assert.All(results, result => Assert.IsType<CreatedResult>(result));
            Assert.Equal(new[] { "ПКО-2099-0001", "ПКО-2099-0002" }, numbers);
        }
    }

    private sealed class TwoRequestGate(Func<string, bool> matches) : DbCommandInterceptor
    {
        private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int arrivals;

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (matches(command.CommandText))
            {
                if (Interlocked.Increment(ref arrivals) == 2) ready.TrySetResult();
                await ready.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private async Task WithDatabaseAsync(bool postgres, Func<PaymentContext, Task> action)
    {
        if (postgres)
        {
            await using var lease = await databases.CreateDatabaseAsync();
            await using var db = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
                .UseNpgsql(lease.ConnectionString).Options);
            await action(db);
            return;
        }
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var sqlite = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(connection).Options);
        await sqlite.Database.EnsureCreatedAsync();
        await action(sqlite);
    }

    private static async Task<(Payment Payment, int UserId)> SeedAsync(PaymentContext db, string timeZoneId)
    {
        var user = new User
        {
            Email = $"cash-order-day-{Guid.NewGuid():N}@example.test",
            PasswordHash = "hash",
            FullName = "Синтетический бухгалтер",
            IsActive = true,
            IsApproved = true,
            Role = new Role { Name = "admin" },
        };
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var source = new PaymentSource { Name = "Наличные", IsActive = true };
        db.Users.Add(user);
        db.LegalEntities.Add(company);
        db.PaymentSources.Add(source);
        await db.SaveChangesAsync();
        db.UserSettings.Add(new UserSetting
        {
            UserId = user.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = timeZoneId,
        });
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "legalEntities.defaultMainCompanyId", Value = company.Id.ToString(CultureInfo.InvariantCulture) },
            new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = $"[{company.Id}]" });
        var payment = JsonSerializer.Deserialize<Payment>("""
            {"date":"2098-12-29","plannedDate":"2099-03-01","paidDate":"2098-12-30",
             "lastPaymentDate":"2098-12-31","paymentDocumentDate":"2099-01-01"}
            """, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        payment.Type = PaymentType.Income;
        payment.Status = PaymentStatus.Completed;
        payment.Amount = 100m;
        payment.PaidAmount = 100m;
        payment.IsPaid = true;
        payment.PaymentSourceId = source.Id;
        payment.DocumentKind = DocumentKind.Payment;
        payment.Description = "Синтетическая оплата для проверки календарного дня";
        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        return (payment, user.Id);
    }

    private sealed class CapturePdf : IInvoiceDocumentPdfService
    {
        public string Html { get; private set; } = string.Empty;

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Html = html;
            return Task.FromResult(Encoding.UTF8.GetBytes("synthetic-pdf"));
        }
    }

    private static CashOrdersController CreateController(PaymentContext db, int userId, IInvoiceDocumentPdfService? pdf = null) => new(db, pdf)
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [new Claim(ClaimTypes.NameIdentifier, userId.ToString(CultureInfo.InvariantCulture)), new Claim(ClaimTypes.Role, "admin")], "Test")),
            },
        },
    };

    private static CashOrderDto CreatedOrder(IActionResult result) => Assert.IsType<CashOrderDto>(Assert.IsType<CreatedResult>(result).Value);

    private static CashOrderDto Order(IActionResult result) => Assert.IsType<CashOrderDto>(Assert.IsType<OkObjectResult>(result).Value);

    private static async Task<string> PaymentSnapshotAsync(PaymentContext db, int id)
        => ScalarSnapshot(db, await db.Payments.SingleAsync(payment => payment.Id == id));

    private static string ScalarSnapshot(PaymentContext db, object row)
        => JsonSerializer.Serialize(db.Entry(row).Properties.ToDictionary(property => property.Metadata.Name, property => property.CurrentValue));

    private static void AssertPrintedSelectedDay(string html)
    {
        Assert.Contains("01.01.2099", html);
        var receipt = html.IndexOf("receipt-date receipt-date-main", StringComparison.Ordinal);
        Assert.True(receipt >= 0, "Официальная форма должна содержать дату квитанции");
        Assert.Contains("<div class=\"line\">1</div>", html[receipt..]);
        Assert.Contains("января", html[receipt..]);
        Assert.Contains("<div class=\"line\">2099</div>", html[receipt..]);
    }
}
