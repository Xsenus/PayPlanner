using System.Globalization;
using System.IO.Compression;
using System.Security.Claims;
using System.Text.Json;
using System.Xml.Linq;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Invoices;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class CashOrderDocumentDateTests(PostgreSqlModelTemplate databases) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, "Безналичная оплата")]
    [InlineData(true, "Безналичная оплата")]
    [InlineData(false, "БЕЗНАЛичная оплата")]
    [InlineData(true, "БЕЗНАЛичная оплата")]
    public Task CompletedNonCashPayment_StaysInBankJournalWithoutCreatingCashOrder(bool postgres, string sourceName)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "Asia/Novosibirsk");
            var source = await db.PaymentSources.FindAsync(payment.PaymentSourceId);
            Assert.NotNull(source);
            source.Name = sourceName;
            await db.SaveChangesAsync();

            var cash = CreateController(db, userId);
            var payments = new PaymentsController(db, new FormRequirementsService(db))
            {
                ControllerContext = cash.ControllerContext,
            };
            var update = (Payment)db.Entry(payment).CurrentValues.ToObject();
            db.ChangeTracker.Clear();
            Assert.IsType<OkObjectResult>(await payments.Update(payment.Id, update, CancellationToken.None));
            Assert.IsType<BadRequestObjectResult>(await cash.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Empty(await db.CashOrders.ToListAsync());

            var money = new MoneyOperationsController(db, NullLogger<MoneyOperationsController>.Instance)
            {
                ControllerContext = cash.ControllerContext,
            };
            var bank = await money.GetPaged(null, null, MoneyOperationSource.Bank, null, null, null);
            var bankPage = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(bank.Result).Value);
            var row = Assert.Single(bankPage.Items);
            Assert.Equal(MoneyOperationSource.Bank, row.Source);
            Assert.False(row.CanCreateCashOrder);
            var cashResult = await money.GetPaged(null, null, MoneyOperationSource.Cash, null, null, null);
            var cashPage = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(cashResult.Result).Value);
            Assert.Empty(cashPage.Items);
        });

    [Theory]
    [InlineData("Наличные", true, false)]
    [InlineData("Касса", true, false)]
    [InlineData("Cash", true, false)]
    [InlineData("Безналичная оплата", false, true)]
    [InlineData("Банковский перевод", false, true)]
    [InlineData("Безналичная оплата картой", false, false)]
    [InlineData("Карта", false, false)]
    [InlineData("ЮMoney", false, false)]
    public void SourceNames_PreserveCashBankCardAndWalletChannels(string name, bool cash, bool bank)
    {
        Assert.Equal(cash, BankStatementImportRules.IsCashPaymentSource(name));
        Assert.Equal(bank, BankStatementImportRules.IsBankPaymentSource(name));
    }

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
            Assert.Empty(await db.CashOrders.ToListAsync());
            var created = CreatedOrder(await controller.CreateFromPayment(payment.Id, CancellationToken.None));
            Assert.Equal(orderType, created.Type);
            Assert.StartsWith(expected, created.Basis);
            Assert.Contains("счет №ТЕСТ-001", created.Basis);
            Assert.Equal(payment.PaidAmount, created.Amount);
            var savedPrint = Assert.IsType<ContentResult>(await controller.Print(created.Id, CancellationToken.None));
            Assert.Contains(expected, savedPrint.Content);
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
    public Task SavedCashOrder_DownloadsKeepItsNumberAndDateInsteadOfPaymentDate()
        => WithDatabaseAsync(postgres: false, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "Asia/Novosibirsk");
            const string orderNumber = "ПКО-2080-0042";
            var order = new CashOrder
            {
                Number = orderNumber,
                Date = new DateTime(2080, 1, 2),
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Amount = 37m,
                PaymentId = payment.Id,
                Basis = "Синтетическое сохранённое основание",
                CreatedAt = new DateTime(2080, 1, 2, 10, 0, 0, DateTimeKind.Utc),
            };
            db.CashOrders.Add(order);
            await db.SaveChangesAsync();
            db.ChangeTracker.Clear();
            var storedOrder = await db.CashOrders.SingleAsync();
            var orderBefore = ScalarSnapshot(db, storedOrder);
            var paymentBefore = await PaymentSnapshotAsync(db, payment.Id);

            var renderer = new RecordingCashOrderPdfService();
            var controller = CreateController(db, userId, renderer);
            var print = Assert.IsType<ContentResult>(await controller.Print(order.Id, CancellationToken.None));
            var pdf = Assert.IsType<FileContentResult>(await controller.DownloadPdf(order.Id, CancellationToken.None));
            Assert.Equal($"cash-order-{orderNumber}.pdf", pdf.FileDownloadName);
            Assert.Equal("application/pdf", pdf.ContentType);
            Assert.Equal(RecordingCashOrderPdfService.Bytes, pdf.FileContents);
            // Проверяем переданный PDF-рендереру HTML, а не утверждаем, что заглушка проверяет вид PDF.
            var pdfHtml = Assert.Single(renderer.Inputs);
            Assert.Equal(print.Content, pdfHtml);
            Assert.Contains($"""<td class="value">{orderNumber}</td><td class="value">02.01.2080</td>""", pdfHtml);
            Assert.Contains($"""<div class="receipt-subtitle receipt-number"><span>к приходному кассовому ордеру №</span><div class="line">{orderNumber}</div></div>""", pdfHtml);
            Assert.Contains("""<div class="receipt-date receipt-date-main"><span>от</span><span>"</span><div class="line">2</div><span>" января</span><div class="line">2080</div>""", pdfHtml);
            Assert.DoesNotContain("01.01.2099", pdfHtml);

            var word = Assert.IsType<FileContentResult>(await controller.DownloadWord(order.Id, CancellationToken.None));
            Assert.Equal($"cash-order-{orderNumber}.docx", word.FileDownloadName);
            using var archive = new ZipArchive(new MemoryStream(word.FileContents), ZipArchiveMode.Read);
            using var part = Assert.IsType<ZipArchiveEntry>(archive.GetEntry("word/document.xml")).Open();
            var document = XDocument.Load(part);
            XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
            var cells = document.Descendants(w + "tr")
                .Select(row => row.Elements(w + "tc")
                    .Select(cell => string.Concat(cell.Descendants(w + "t").Select(run => run.Value))).ToArray())
                .ToArray();
            Assert.Contains(cells, row => row.SequenceEqual(new[] { orderNumber, "02.01.2080" }));
            Assert.Contains(cells, row => row.SequenceEqual(new[] { "к приходному кассовому ордеру №", orderNumber }));
            Assert.Contains(cells, row => row.SequenceEqual(new[] { "от", "\"", "2", "\" января", "2080", "г." }));
            Assert.DoesNotContain("01.01.2099", cells.SelectMany(row => row));

            db.ChangeTracker.Clear();
            Assert.Equal(orderBefore, ScalarSnapshot(db, await db.CashOrders.SingleAsync()));
            Assert.Equal(paymentBefore, await PaymentSnapshotAsync(db, payment.Id));
            Assert.Empty(await db.MoneyOperations.ToListAsync());
        });

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public Task EditTransferredCashReceipt_PreservesTransferAndUpdatesExistingOrder(bool postgres, bool invoiceSource)
        => WithDatabaseAsync(postgres, async db =>
        {
            var (payment, userId) = await SeedAsync(db, "Asia/Novosibirsk");
            var invoice = new Invoice { Number = "ТЕСТ-345", Date = new DateTime(2098, 11, 10) };
            var counterpart = new Payment
            {
                Invoice = invoice,
                DocumentKind = invoiceSource ? DocumentKind.Payment : DocumentKind.Invoice,
                Account = invoice.Number,
                AccountDate = invoice.Date,
                Date = new DateTime(2098, 12, 20),
                PlannedDate = new DateTime(2098, 12, 20),
                Amount = 200m,
                PaidAmount = invoiceSource ? 0m : 200m,
                IsPaid = !invoiceSource,
                Status = invoiceSource ? PaymentStatus.Pending : PaymentStatus.Completed,
                Type = PaymentType.Income,
            };
            db.Payments.Add(counterpart);
            payment.Invoice = invoice;
            payment.DocumentKind = invoiceSource ? DocumentKind.Invoice : DocumentKind.Payment;
            payment.Account = "ТЕСТ-345 / прежнее обозначение";
            payment.AccountDate = new DateTime(2098, 11, 9);
            payment.Date = invoiceSource ? new DateTime(2098, 12, 29) : payment.LastPaymentDate!.Value;
            await db.SaveChangesAsync();

            var remainderDate = new DateTime(2099, 3, 1);
            var source = invoiceSource ? payment : counterpart;
            var remainder = invoiceSource ? counterpart : payment;
            payment.SystemNotes = invoiceSource
                ? PaymentRemainderTransferRules.BuildSourceMarker(source.Id, 300m, 100m, 200m, remainderDate)
                : PaymentRemainderTransferRules.BuildMarker(source.Id, 300m, 200m, 100m, remainderDate);
            db.PaymentRemainderTransfers.Add(new PaymentRemainderTransfer
            {
                SourcePaymentId = source.Id,
                RemainderPaymentId = remainder.Id,
                SourceOriginalAmount = 300m,
                PaidAmount = invoiceSource ? 100m : 200m,
                RemainderAmount = invoiceSource ? 200m : 100m,
                RemainderDate = remainderDate,
            });
            await db.SaveChangesAsync();

            var cashController = CreateController(db, userId);
            var existingOrder = CreatedOrder(await cashController.CreateFromPayment(payment.Id, CancellationToken.None));
            var controller = new PaymentsController(db, new FormRequirementsService(db))
            {
                ControllerContext = cashController.ControllerContext,
            };
            var correctedDate = new DateTime(2099, 1, 3);
            var initialBinding = new { Account = (string?)payment.Account, payment.AccountDate, payment.InvoiceId, payment.DocumentKind };
            var initialDates = new { payment.Date, payment.PlannedDate, payment.PaidDate, payment.LastPaymentDate };
            var request = (Payment)db.Entry(payment).CurrentValues.ToObject();
            request.PaymentOrderNumber = existingOrder.Number;
            request.PaymentDocumentDate = correctedDate;
            db.ChangeTracker.Clear();

            request.Account = "Чужой счёт";
            Assert.IsType<ConflictObjectResult>(await controller.UpdateInvoiceManaged(payment.Id, request, CancellationToken.None));
            request.Account = initialBinding.Account;

            for (var attempt = 0; attempt < 2; attempt++)
            {
                var result = Assert.IsType<OkObjectResult>(await controller.UpdateInvoiceManaged(payment.Id, request, CancellationToken.None));
                var updated = Assert.IsType<Payment>(result.Value);
                Assert.Equal(correctedDate, updated.PaymentDocumentDate);
                Assert.Equal(existingOrder.Number, updated.PaymentOrderNumber);
                Assert.Equal(initialBinding, new { updated.Account, updated.AccountDate, updated.InvoiceId, updated.DocumentKind });
                Assert.Equal(initialDates, new { updated.Date, updated.PlannedDate, updated.PaidDate, updated.LastPaymentDate });
                Assert.Equal(100m, updated.PaidAmount);
                db.ChangeTracker.Clear();
            }

            var persistedOrder = await db.CashOrders.AsNoTracking().SingleAsync();
            Assert.Equal(existingOrder.Id, persistedOrder.Id);
            Assert.Equal(existingOrder.Number, persistedOrder.Number);
            Assert.Equal(CashOrderStatus.Posted, persistedOrder.Status);
            Assert.Equal(correctedDate, persistedOrder.Date);
            Assert.Equal(payment.Id, persistedOrder.PaymentId);
            Assert.Equal(invoice.Id, persistedOrder.InvoiceId);
            Assert.Equal(100m, persistedOrder.Amount);
            Assert.Empty(await db.MoneyOperations.ToArrayAsync());
            var transfer = await db.PaymentRemainderTransfers.AsNoTracking().SingleAsync();
            Assert.Equal(source.Id, transfer.SourcePaymentId);
            Assert.Equal(remainder.Id, transfer.RemainderPaymentId);
            Assert.Equal(remainderDate, transfer.RemainderDate);
            var print = Assert.IsType<ContentResult>(await cashController.PrintForPayment(payment.Id, CancellationToken.None));
            Assert.Contains("03.01.2099", print.Content);
        });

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

    private static CashOrdersController CreateController(PaymentContext db, int userId, IInvoiceDocumentPdfService? pdfService = null)
        => new(db, pdfService)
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

    private sealed class RecordingCashOrderPdfService : IInvoiceDocumentPdfService
    {
        public static byte[] Bytes => "%PDF-test"u8.ToArray();
        public List<string> Inputs { get; } = [];

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Inputs.Add(html);
            return Task.FromResult(Bytes);
        }
    }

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
