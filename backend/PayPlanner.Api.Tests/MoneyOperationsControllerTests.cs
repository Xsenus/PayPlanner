using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Notifications;
using System.Reflection;
using System.Security.Claims;
using System.Text;
using Xunit;

namespace PayPlanner.Api.Tests;

public partial class MoneyOperationsControllerTests : IClassFixture<PostgreSqlModelTemplate>
{
    private readonly PostgreSqlModelTemplate bankModelTemplate;

    public MoneyOperationsControllerTests(PostgreSqlModelTemplate bankModelTemplate)
        => this.bankModelTemplate = bankModelTemplate;

    private Task<BankImportProvenanceModelTests.ModelDatabase> CreateModelDatabaseAsync(bool postgres)
        => BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, bankModelTemplate);

    private Task<AccountSessionsFixture> CreateAccountSessionsFixtureAsync(bool postgres, bool admin = true)
        => AccountSessionsFixture.CreateAsync(postgres, bankModelTemplate, admin);

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task CreateCashOperation_RejectsAccountWithUnknownCurrencyWithoutCreatingOrder(string currency)
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var account = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Cash, "Тестовая касса", currency);
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var result = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = account.Id,
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Date = new DateTime(2026, 5, 1),
            Amount = 100m,
            Currency = null,
        });

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Empty(await db.MoneyOperations.ToListAsync());
        Assert.Empty(await db.CashOrders.ToListAsync());
    }

    [Fact]
    public async Task CreateTransfer_RejectsAccountsWithUnknownCurrencyWithoutCreatingMovements()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var bank = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Тестовый банк", "");
        var cash = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Cash, "Тестовая касса", "");
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var result = await controller.CreateTransfer(new MoneyOperationTransferRequest
        {
            SourceMoneyAccountId = bank.Id,
            TargetMoneyAccountId = cash.Id,
            Amount = 100m,
            Currency = "",
            Date = new DateTime(2026, 5, 1),
        });

        Assert.IsType<BadRequestObjectResult>(result.Result);
        Assert.Empty(await db.MoneyOperations.ToListAsync());
        Assert.Empty(await db.CashOrders.ToListAsync());
    }

    [Fact]
    public async Task UpdateCashOperation_UnknownAccountCurrencyPreservesHistoricalOrder()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var account = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Cash, "Тестовая касса", "");
        var operation = new MoneyOperation
        {
            MoneyAccountId = account.Id,
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Date = new DateTime(2026, 5, 1),
            Amount = 100m,
            Currency = null,
            Purpose = "Прежнее"
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-9990",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = operation.Date,
            Amount = operation.Amount,
            Currency = null,
            MoneyOperationId = operation.Id
        });
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var result = await controller.Update(operation.Id, new MoneyOperation
        {
            MoneyAccountId = account.Id,
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Date = operation.Date,
            Amount = operation.Amount,
            Currency = null,
            Purpose = "Новое"
        });

        Assert.IsType<BadRequestObjectResult>(result);
        db.ChangeTracker.Clear();
        Assert.Equal("Прежнее", (await db.MoneyOperations.SingleAsync()).Purpose);
        var order = await db.CashOrders.SingleAsync();
        Assert.Equal(CashOrderStatus.Posted, order.Status);
        Assert.Null(order.Currency);
    }

    [Fact]
    public async Task CreateTransfer_CreatesPairedOperations_AndCashOrderForCashSide()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var actor = await CreateUserAsync(db, "synthetic-transfer-admin@fixture.local", "Администратор перевода", roleName: "admin");
        var bankAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основной банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        };
        var cashAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основная касса",
            Source = MoneyOperationSource.Cash,
            Currency = "RUB",
            IsActive = true,
        };
        db.MoneyAccounts.AddRange(bankAccount, cashAccount);
        await db.SaveChangesAsync();

        var controller = CreateController(db, actor.Id);

        var action = await controller.CreateTransfer(new MoneyOperationTransferRequest
        {
            SourceMoneyAccountId = bankAccount.Id,
            TargetMoneyAccountId = cashAccount.Id,
            Amount = 12_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 5, 22),
            Purpose = "Инкассация в кассу",
            PaymentOrderNumber = "TR-1",
        });

        var created = Assert.IsType<CreatedResult>(action.Result);
        var response = Assert.IsType<MoneyOperationTransferResponse>(created.Value);

        Assert.Equal(MoneyOperationDirection.Expense, response.SourceOperation.Direction);
        Assert.Equal(MoneyOperationSource.Bank, response.SourceOperation.Source);
        Assert.Equal(bankAccount.Id, response.SourceOperation.MoneyAccountId);
        Assert.Equal(cashAccount.Name, response.SourceOperation.PaidAccountName);
        Assert.Equal(MoneyOperationDirection.Income, response.TargetOperation.Direction);
        Assert.Equal(MoneyOperationSource.Cash, response.TargetOperation.Source);
        Assert.Equal(cashAccount.Id, response.TargetOperation.MoneyAccountId);
        Assert.Equal(bankAccount.Name, response.TargetOperation.PaidAccountName);
        Assert.Equal(MoneyOperationMatchStatus.Ignored, response.SourceOperation.MatchStatus);
        Assert.Equal(MoneyOperationMatchStatus.Ignored, response.TargetOperation.MatchStatus);

        var operations = await db.MoneyOperations
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Equal(2, operations.Count);

        var cashOrder = Assert.Single(await db.CashOrders.ToListAsync());
        Assert.Equal(response.TargetOperation.Id, cashOrder.MoneyOperationId);
        Assert.Equal(CashOrderType.Incoming, cashOrder.Type);
        Assert.Equal(CashOrderStatus.Posted, cashOrder.Status);
        Assert.Equal(12_000m, cashOrder.Amount);
    }

    [Fact]
    public async Task CreateTransfer_UsesProfileTimeZoneForDefaultDate()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var selectedZone = ResolveTimeZoneWithDifferentLocalDate();
        var user = await CreateUserAsync(db, "transfer-timezone@example.test", "Transfer Timezone User");
        user.IsEmployee = true;
        db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = user.Id, LegalEntityId = companyId });
        db.UserSettings.Add(new UserSetting
        {
            UserId = user.Id,
            Key = CalendarTimeZoneHelper.UserTimeZoneSettingKey,
            Value = selectedZone.TimeZoneId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });

        var bankAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Bank account",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        };
        var cashAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Cash account",
            Source = MoneyOperationSource.Cash,
            Currency = "RUB",
            IsActive = true,
        };
        db.MoneyAccounts.AddRange(bankAccount, cashAccount);
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id);

        var action = await controller.CreateTransfer(new MoneyOperationTransferRequest
        {
            SourceMoneyAccountId = bankAccount.Id,
            TargetMoneyAccountId = cashAccount.Id,
            Amount = 3_500m,
            Date = default,
        }, CancellationToken.None);

        var created = Assert.IsType<CreatedResult>(action.Result);
        var response = Assert.IsType<MoneyOperationTransferResponse>(created.Value);

        Assert.Equal(selectedZone.ProfileToday, response.SourceOperation.Date);
        Assert.Equal(selectedZone.ProfileToday, response.TargetOperation.Date);

        var operations = await db.MoneyOperations.OrderBy(item => item.Id).ToListAsync();
        Assert.Equal([selectedZone.ProfileToday, selectedZone.ProfileToday], operations.Select(item => item.Date).ToArray());

        var cashOrder = Assert.Single(await db.CashOrders.ToListAsync());
        Assert.Equal(selectedZone.ProfileToday, cashOrder.Date);
        Assert.Equal(response.TargetOperation.Id, cashOrder.MoneyOperationId);
    }

    [Fact]
    public async Task CreateUpdateDeleteMoneyOperation_RoundTripsSuccessfully()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Расчётный счёт");
        var nextMoneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Основной счёт", "USD");
        var primaryResponsible = await CreateUserAsync(db, "money-primary@example.test", "Мария Финансист");
        var nextResponsible = await CreateUserAsync(db, "money-next@example.test", "Олег Бухгалтер");
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var createAction = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "  Расчётный счёт  ",
            CounterpartyName = "  ООО Ромашка  ",
            ResponsibleUserId = primaryResponsible.Id,
            CategoryName = "  Аренда  ",
            Amount = 15_500m,
            VatRate = 20m,
            Currency = "  RUB  ",
            PaymentOrderNumber = "  873864  ",
            Date = new DateTime(2026, 4, 21),
            RecognitionDate = new DateTime(2026, 4, 22),
            IsAdvancePayment = true,
            Purpose = "  Оплата аренды  ",
            PaidInvoiceNumber = "  INV-51  ",
            PaidAmount = 15_500m,
            ProjectName = "  Проект Альфа  ",
            DirectionName = "  Корпоративное право  ",
            SalesPointName = "  Центральный офис  ",
            PaymentPriority = 2,
            PaidAccountName = "  Основной счёт  ",
        });

        var created = Assert.IsType<CreatedResult>(createAction);
        var createdOperation = Assert.IsType<MoneyOperation>(created.Value);
        Assert.Equal("Расчётный счёт", createdOperation.AccountName);
        Assert.Equal("ООО Ромашка", createdOperation.CounterpartyName);
        Assert.Equal(primaryResponsible.Id, createdOperation.ResponsibleUserId);
        Assert.Equal(20m, createdOperation.VatRate);
        Assert.Equal(2_583.33m, createdOperation.VatAmount);
        Assert.Equal("RUB", createdOperation.Currency);
        Assert.Equal(new DateTime(2026, 4, 21), createdOperation.Date);
        Assert.Equal(new DateTime(2026, 4, 22), createdOperation.RecognitionDate);

        var updateAction = await controller.Update(createdOperation.Id, new MoneyOperation
        {
            MoneyAccountId = nextMoneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Plan,
            AccountName = "  Основной счёт  ",
            CounterpartyName = "  ООО Василёк  ",
            ResponsibleUserId = nextResponsible.Id,
            CategoryName = "  Возврат  ",
            Amount = 9_900m,
            VatRate = 10m,
            Currency = "  USD  ",
            PaymentOrderNumber = "  445566  ",
            Date = new DateTime(2026, 4, 23),
            RecognitionDate = null,
            IsAdvancePayment = false,
            Purpose = "  Возврат аванса  ",
            PaidInvoiceNumber = "  INV-77  ",
            PaidAmount = 9_900m,
            ProjectName = "  Проект Бета  ",
            DirectionName = "  Арбитраж  ",
            SalesPointName = "  Филиал  ",
            PaymentPriority = 1,
            PaidAccountName = "  Дополнительный счёт  ",
        });

        var updatedOk = Assert.IsType<OkObjectResult>(updateAction);
        var updatedOperation = Assert.IsType<MoneyOperation>(updatedOk.Value);
        Assert.Equal(MoneyOperationDirection.Income, updatedOperation.Direction);
        Assert.Equal(MoneyOperationAccountingType.Plan, updatedOperation.AccountingType);
        Assert.Equal("ООО Василёк", updatedOperation.CounterpartyName);
        Assert.Equal(nextResponsible.Id, updatedOperation.ResponsibleUserId);
        Assert.Equal(10m, updatedOperation.VatRate);
        Assert.Equal(900m, updatedOperation.VatAmount);
        Assert.Equal("USD", updatedOperation.Currency);
        Assert.Equal(new DateTime(2026, 4, 23), updatedOperation.Date);
        Assert.Null(updatedOperation.RecognitionDate);
        Assert.NotNull(updatedOperation.UpdatedAt);

        var deleteAction = await controller.Delete(createdOperation.Id, CancellationToken.None);
        Assert.IsType<NoContentResult>(deleteAction);
        Assert.False(await db.MoneyOperations.AnyAsync());
    }

    [Fact]
    public async Task CreateMoneyOperation_ReturnsBadRequest_WhenResponsibleUserIsInactive()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Основной счёт");
        var inactiveResponsible = await CreateUserAsync(db, "inactive-money@example.test", "Неактивный", isActive: false);
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            Amount = 1_000m,
            Date = new DateTime(2026, 4, 21),
            ResponsibleUserId = inactiveResponsible.Id,
        });

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Equal("Ответственный за денежную операцию не найден или отключён.", badRequest.Value);
        Assert.False(await db.MoneyOperations.AnyAsync());
    }

    [Fact]
    public async Task DeleteMoneyOperation_ReturnsBadRequest_WhenOperationAlreadyAppliedToInvoice()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();
        var operation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            LinkedInvoiceId = invoice.Id,
            PaidInvoiceNumber = "33",
            PaidAccountName = "33",
            MatchStatus = MoneyOperationMatchStatus.Matched,
            MatchedAt = DateTime.UtcNow,
            MatchComment = "Сверено",
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Delete(operation.Id, CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(action);
        Assert.True(await db.MoneyOperations.AnyAsync(item => item.Id == operation.Id));
    }

    [Fact]
    public async Task CreateMoneyOperation_ReturnsBadRequest_WhenAmountIsNotPositive()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = -1m,
            Date = new DateTime(2026, 4, 21),
        });

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Equal("Сумма денежной операции должна быть больше нуля.", badRequest.Value);
    }

    [Fact]
    public async Task CreateMoneyOperation_ReturnsBadRequest_WhenAccountIsMissing()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 1_000m,
            Date = new DateTime(2026, 4, 21),
        });

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        // Manual writes now require a stable account of an owned company.
        Assert.Equal("Выберите денежный счёт своей компании.", badRequest.Value);
        Assert.False(await db.MoneyOperations.AnyAsync());
        Assert.False(await db.MoneyOperations.AnyAsync());
    }

    [Fact]
    public async Task GetPaged_ReturnsComputedJournalStatuses()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = 10_000m,
                Date = new DateTime(2026, 5, 1),
                MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = 5_000m,
                Date = new DateTime(2026, 5, 2),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = 2_000m,
                Date = new DateTime(2026, 5, 3),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Plan,
                Amount = 1_000m,
                Date = new DateTime(2026, 5, 4),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.GetPaged(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: null,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var statuses = page.Items.ToDictionary(item => item.Amount, item => item.JournalStatus);
        Assert.Equal(MoneyOperationJournalStatus.Error, statuses[10_000m]);
        Assert.Equal(MoneyOperationJournalStatus.Processing, statuses[5_000m]);
        Assert.Equal(MoneyOperationJournalStatus.Posted, statuses[2_000m]);
        Assert.Equal(MoneyOperationJournalStatus.Processing, statuses[1_000m]);
    }

    [Fact]
    public async Task GetPaged_ReturnsResponsibleFromLinkedInvoiceOnEditableOperation()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Синтетический банк связанного счёта",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        };
        db.MoneyAccounts.Add(moneyAccount);
        var role = new Role
        {
            Name = "Lawyer",
            Description = "Responsible user role",
            CreatedAt = DateTime.UtcNow,
        };
        var responsible = new User
        {
            Email = "anna@example.test",
            PasswordHash = "hash",
            FullName = "Анна Иванова",
            Role = role,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "INV-RESP",
            Date = new DateTime(2026, 5, 5),
            CreatedAt = DateTime.UtcNow,
        };
        var contract = new Contract
        {
            SellerCompanyId = companyId,
            Number = "ДОГ-55/26",
            Date = new DateTime(2026, 5, 1),
            Status = ContractStatus.Concluded,
            CreatedAt = DateTime.UtcNow,
        };
        db.AddRange(role, responsible, invoice, contract);
        await db.SaveChangesAsync();

        var payment = new Payment
        {
            SellerCompanyId = companyId,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            InvoiceId = invoice.Id,
            ContractId = contract.Id,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 15_000m,
            PaidAmount = 15_000m,
            Date = new DateTime(2026, 5, 6),
            PlannedDate = new DateTime(2026, 5, 6),
            PaidDate = new DateTime(2026, 5, 6),
            LastPaymentDate = new DateTime(2026, 5, 6),
            CounterpartyName = "ООО Ромашка",
            Description = "Оплата по счету",
            CreatedAt = DateTime.UtcNow,
        };
        payment.Responsibles.Add(new PaymentResponsible
        {
            UserId = responsible.Id,
        });
        var operation = new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 9_000m,
            Date = new DateTime(2026, 5, 7),
            LinkedInvoiceId = invoice.Id,
            MatchStatus = MoneyOperationMatchStatus.Matched,
            CreatedAt = DateTime.UtcNow,
        };
        var act = new Act
        {
            SellerCompanyId = companyId,
            Number = "АКТ-55/26",
            Date = new DateTime(2026, 5, 8),
            Amount = 15_000m,
            Invoice = payment,
            Status = ActStatus.Signed,
            WorkflowStatus = ActWorkflowStatus.Signed,
            CreatedAt = DateTime.UtcNow,
        };
        // Keep the original paid Payment; the invoice header is a separate document.
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            InvoiceId = invoice.Id,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = payment.Amount,
            PaidAmount = 0m,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Date = invoice.Date,
            PlannedDate = payment.PlannedDate,
            ContractId = contract.Id,
            CreatedAt = DateTime.UtcNow,
        });
        db.AddRange(payment, operation, act);
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.GetPaged(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var manualRow = Assert.Single(page.Items, item => item.Id == operation.Id);
        Assert.DoesNotContain(page.Items, item => item.RelatedPaymentId == payment.Id);
        Assert.Equal(responsible.Id, manualRow.ResponsibleUserId);
        Assert.Equal("Анна Иванова", manualRow.ResponsibleName);
        Assert.Equal(contract.Id, manualRow.LinkedContractId);
        Assert.Equal("ДОГ-55/26", manualRow.LinkedContractNumber);
        Assert.Equal(act.Id, manualRow.LinkedActId);
        Assert.Equal("АКТ-55/26", manualRow.LinkedActNumber);
        Assert.Equal(new DateTime(2026, 5, 8), manualRow.LinkedActDate);
    }

    [Fact]
    public async Task GetPaged_ReturnsAttachmentSummaryForImportedStatementOperation()
    {
        await using var db = await CreateContextAsync();
        var batch = new BankStatementImportBatch
        {
            FileName = "statement-may.csv",
            FileHash = "hash-may",
            FileSize = 128,
            Status = BankStatementImportBatchStatus.Applied,
            RowsRead = 1,
            CreatedRows = 1,
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 7_000m,
            Date = new DateTime(2026, 5, 8),
            BankStatementImportBatch = batch,
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.GetPaged(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            page: 1,
            pageSize: 20,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var row = Assert.Single(page.Items);
        Assert.Equal(1, row.AttachmentCount);
        Assert.Equal("statement-may.csv", row.AttachmentSummary);
    }

    [Fact]
    public async Task ExportCsv_ReturnsFilteredJournalRowsWithRussianLabels()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "ООО Ромашка",
                CategoryName = "Оплата услуг",
                Amount = 10_000m,
                Currency = "RUB",
                PaymentOrderNumber = "101",
                Date = new DateTime(2026, 5, 1),
                Purpose = "Оплата по счету; май",
                PaidInvoiceNumber = "INV-1",
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Касса",
                CounterpartyName = "Поставщик",
                Amount = 500m,
                Date = new DateTime(2026, 5, 1),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.ExportCsv(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("text/csv; charset=utf-8", file.ContentType);
        Assert.StartsWith("money-operations-", file.FileDownloadName);
        Assert.EndsWith(".csv", file.FileDownloadName);

        var preamble = Encoding.UTF8.GetPreamble();
        Assert.True(file.FileContents.Take(preamble.Length).SequenceEqual(preamble));
        var csv = Encoding.UTF8.GetString(file.FileContents[preamble.Length..]);

        Assert.Contains("Дата;Источник;Статус;Движение;Учет;Счет;Контрагент;Ответственный;Сумма;Ставка НДС;Сумма НДС;Валюта", csv);
        Assert.Contains("Связанный счет;Договор;Акт;Статус сверки;Комментарий сверки;Вложения", csv);
        Assert.Contains("Банк;В обработке;Приход;Факт;Основной банк;ООО Ромашка;;10000.00;;;RUB", csv);
        Assert.Contains("\"Оплата по счету; май\"", csv);
        Assert.Contains("Не сверено", csv);
        Assert.DoesNotContain("Поставщик", csv);
    }

    [Fact]
    public async Task ExportCsv_ReturnsForbidWhenPaymentExportIsDenied()
    {
        await using var db = await CreateContextAsync();
        var role = new Role
        {
            Name = $"payments-view-only-{Guid.NewGuid():N}",
            Description = "Деньги без выгрузки",
            Permissions =
            [
                new RolePermission
                {
                    Section = RolePermissionCatalog.Payments,
                    CanView = true,
                    CanExport = false,
                    ViewScope = DataVisibilityScope.All,
                },
            ],
        };
        var user = new User
        {
            Email = "money-export-denied@example.com",
            FullName = "Пользователь без выгрузки",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            Role = role,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id, isAdminClaim: false);

        var action = await controller.ExportCsv(
            from: null,
            to: null,
            source: null,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
    }

    [Fact]
    public async Task ExportCsv_ReturnsForbidWhenAdminClaimIsNotAdminInDatabase()
    {
        await using var db = await CreateContextAsync();
        var role = new Role
        {
            Name = $"money-stale-admin-{Guid.NewGuid():N}",
            Description = "Деньги без выгрузки со старым claim",
            Permissions =
            [
                new RolePermission
                {
                    Section = RolePermissionCatalog.Payments,
                    CanView = true,
                    CanExport = false,
                    ViewScope = DataVisibilityScope.All,
                },
            ],
        };
        var user = new User
        {
            Email = "money-stale-admin@example.com",
            FullName = "Старый админ claim",
            PasswordHash = "test",
            IsActive = true,
            IsApproved = true,
            Role = role,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id, isAdminClaim: true);

        var action = await controller.ExportCsv(
            from: null,
            to: null,
            source: null,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
    }

    [Fact]
    public async Task Create_ReturnsForbidWhenPaymentCreateIsDenied()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "money-create-denied@example.test", "Money Create Denied");
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Payments,
            CanView = true,
            CanCreate = false,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        var controller = CreateController(db, user.Id, isAdminClaim: false);

        var action = await controller.Create(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 1_000m,
            Date = new DateTime(2026, 5, 1),
            CreatedAt = DateTime.UtcNow,
        }, CancellationToken.None);

        Assert.IsType<ForbidResult>(action);
    }

    [Fact]
    public async Task Print_ReturnsFilteredJournalHtmlWithEscapedRowsAndTotals()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "<ООО Ромашка>",
                Amount = 10_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                Purpose = "Оплата по счету",
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Касса",
                CounterpartyName = "Поставщик",
                Amount = 500m,
                Date = new DateTime(2026, 5, 1),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.Print(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("<h1>Денежный журнал</h1>", content.Content);
        Assert.Contains("Источник: Банк", content.Content);
        Assert.Contains("<th>Ответственный</th>", content.Content);
        Assert.Contains("<th>Договор</th>", content.Content);
        Assert.Contains("<th>Акт</th>", content.Content);
        Assert.Contains("<th>Вложения</th>", content.Content);
        Assert.Contains("В обработке", content.Content);
        Assert.Contains("&lt;ООО Ромашка&gt;", content.Content);
        Assert.DoesNotContain("<ООО Ромашка>", content.Content);
        Assert.DoesNotContain("Поставщик", content.Content);
    }

    [Fact]
    public async Task ExportPdf_ReturnsFilteredJournalPdfFile()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Bank Client LLC",
                Amount = 10_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                Purpose = "Оплата по счету",
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Cash desk",
                CounterpartyName = "Cash Supplier",
                Amount = 500m,
                Date = new DateTime(2026, 5, 1),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = new MoneyOperationsController(
            db,
            NullLogger<MoneyOperationsController>.Instance,
            new FakeMoneyJournalPdfService(
                "%PDF-money-journal%"u8.ToArray(),
                html =>
                {
                    Assert.Contains("Денежный журнал", html);
                    Assert.Contains("Bank Client LLC", html);
                    Assert.DoesNotContain("Cash Supplier", html);
                }));

        controller.ControllerContext = (await CreateAuthorizedJournalControllerAsync(db)).ControllerContext;

        var action = await controller.ExportPdf(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("application/pdf", file.ContentType);
        Assert.Equal("%PDF-money-journal%"u8.ToArray(), file.FileContents);
        Assert.StartsWith("money-operations-", file.FileDownloadName);
        Assert.EndsWith(".pdf", file.FileDownloadName);
    }

    [Fact]
    public async Task ExportExcel_ReturnsFilteredJournalWorkbook()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Bank Client LLC",
                Amount = 10_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                Purpose = "Invoice payment",
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Cash desk",
                CounterpartyName = "Cash Supplier",
                Amount = 500m,
                Date = new DateTime(2026, 5, 1),
                MatchStatus = MoneyOperationMatchStatus.None,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.ExportExcel(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 31),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: null,
            ct: CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("application/vnd.ms-excel; charset=utf-8", file.ContentType);
        Assert.StartsWith("money-operations-", file.FileDownloadName);
        Assert.EndsWith(".xls", file.FileDownloadName);
        var workbook = Encoding.UTF8.GetString(file.FileContents);
        Assert.Contains("Excel.Sheet", workbook);
        Assert.Contains("Money journal", workbook);
        Assert.Contains("Bank Client LLC", workbook);
        Assert.Contains("""ss:Type="Number">10000.00""", workbook);
        Assert.DoesNotContain("Cash Supplier", workbook);
    }

    [Fact]
    public async Task CreateMoneyOperation_LinksIncomeTypeWithoutDuplicatingCategoryName()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Основной счёт");
        var incomeType = new IncomeType
        {
            Name = "Юридические услуги",
            PaymentType = PaymentType.Income,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.IncomeTypes.Add(incomeType);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            IncomeTypeId = incomeType.Id,
            CategoryName = "Ручной текст не должен победить справочник",
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 30),
        });

        var created = Assert.IsType<CreatedResult>(action);
        var operation = Assert.IsType<MoneyOperation>(created.Value);
        Assert.Equal(incomeType.Id, operation.IncomeTypeId);
        Assert.Null(operation.CategoryName);
    }

    [Fact]
    public async Task CreateMoneyOperation_ReturnsBadRequest_WhenIncomeTypeDirectionDoesNotMatch()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Основной счёт");
        var incomeType = new IncomeType
        {
            Name = "Доход от услуг",
            PaymentType = PaymentType.Income,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.IncomeTypes.Add(incomeType);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            IncomeTypeId = incomeType.Id,
            Amount = 15_000m,
            Date = new DateTime(2026, 4, 30),
        });

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Equal("Для расхода нужно выбрать статью расхода.", badRequest.Value);
        Assert.False(await db.MoneyOperations.AnyAsync());
    }

    [Fact]
    public async Task CreateMoneyOperation_ReturnsBadRequest_WhenLinkedInvoiceAlreadyPaid()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 25_000m,
            PaidAmount = 25_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            LinkedInvoiceId = invoice.Id,
        });

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Contains("полностью оплачен", Assert.IsType<string>(badRequest.Value));
        Assert.False(await db.MoneyOperations.AnyAsync());
    }

    [Fact]
    public async Task CashPayment_CanCreateCashOrder_ThenReusesExistingOrder()
    {
        await using var db = await CreateContextAsync();
        var cashSource = new PaymentSource
        {
            Name = "Наличные",
            Description = "Оплата наличными",
            ColorHex = "#111827",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var payment = new Payment
        {
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            DocumentKind = DocumentKind.Payment,
            Amount = 25_000m,
            PaidAmount = 25_000m,
            Account = "33",
            AccountDate = new DateTime(2026, 4, 3),
            Date = new DateTime(2026, 4, 20),
            PlannedDate = new DateTime(2026, 4, 20),
            PaidDate = new DateTime(2026, 4, 20),
            LastPaymentDate = new DateTime(2026, 4, 20),
            Description = "Рассрочка по счету №33 · платеж 1/8",
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            PaymentSource = cashSource,
            Client = client,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(payment);
        await db.SaveChangesAsync();

        var moneyController = await CreateAuthorizedJournalControllerAsync(db);
        var beforeAction = await moneyController.GetPaged(
            from: new DateTime(2026, 1, 1),
            to: new DateTime(2026, 12, 31),
            source: MoneyOperationSource.Cash,
            direction: null,
            accountingType: null,
            search: null);
        var beforeOk = Assert.IsType<OkObjectResult>(beforeAction.Result);
        var beforePage = Assert.IsType<MoneyOperationsPageResponse>(beforeOk.Value);
        var beforeItem = Assert.Single(beforePage.Items);
        Assert.True(beforeItem.CanCreateCashOrder);
        Assert.Null(beforeItem.CashOrderId);

        var cashController = new CashOrdersController(db)
        {
            ControllerContext = moneyController.ControllerContext,
        };
        var createAction = await cashController.CreateFromPayment(payment.Id, CancellationToken.None);
        var created = Assert.IsType<CreatedResult>(createAction);
        var order = Assert.IsType<CashOrderDto>(created.Value);
        Assert.Equal(CashOrderType.Incoming, order.Type);
        Assert.Equal(CashOrderStatus.Posted, order.Status);
        Assert.Equal(25_000m, order.Amount);
        Assert.Equal(payment.Id, order.PaymentId);
        Assert.StartsWith("ПКО-2026-", order.Number);

        var duplicateAction = await cashController.CreateFromPayment(payment.Id, CancellationToken.None);
        var duplicateOk = Assert.IsType<OkObjectResult>(duplicateAction);
        var duplicateOrder = Assert.IsType<CashOrderDto>(duplicateOk.Value);
        Assert.Equal(order.Id, duplicateOrder.Id);
        Assert.Equal(1, await db.CashOrders.CountAsync());

        var afterAction = await moneyController.GetPaged(
            from: new DateTime(2026, 1, 1),
            to: new DateTime(2026, 12, 31),
            source: MoneyOperationSource.Cash,
            direction: null,
            accountingType: null,
            search: null);
        var afterOk = Assert.IsType<OkObjectResult>(afterAction.Result);
        var afterPage = Assert.IsType<MoneyOperationsPageResponse>(afterOk.Value);
        var afterItem = Assert.Single(afterPage.Items);
        Assert.False(afterItem.CanCreateCashOrder);
        Assert.Equal(order.Id, afterItem.CashOrderId);
        Assert.Equal(order.Number, afterItem.CashOrderNumber);
        Assert.Equal(order.Date, afterItem.CashOrderDate);
    }

    [Fact]
    public async Task CompletedPayment_UsesActualPaymentDateForMoneyJournalPeriod()
    {
        await using var db = await CreateContextAsync();
        var cashSource = new PaymentSource
        {
            Name = "Наличные",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            DocumentKind = DocumentKind.Payment,
            Amount = 25_000m,
            PaidAmount = 25_000m,
            Account = "33",
            Date = new DateTime(2026, 1, 15),
            PaidDate = new DateTime(2026, 4, 29),
            LastPaymentDate = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            PaymentSource = cashSource,
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Cash,
            direction: null,
            accountingType: null,
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal(new DateTime(2026, 4, 29), item.Date);
        Assert.Equal(25_000m, item.Amount);
    }

    [Fact]
    public async Task MoneyJournal_SearchFindsCyrillicCounterpartyIgnoringFirstLetterCase()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.Add(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Расчетный счет",
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            Amount = 25_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            search: "ахмедова");

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal("Ахмедова Айтан Рафик Кызы", item.CounterpartyName);
    }

    [Fact]
    public async Task MoneyJournal_SearchFindsResponsibleContractAndStatementFile()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Синтетический банк связанного счёта",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        };
        db.MoneyAccounts.Add(moneyAccount);
        var role = new Role
        {
            Name = "Manager",
            Description = "Responsible role",
            CreatedAt = DateTime.UtcNow,
        };
        var responsible = new User
        {
            Email = "anna.search@example.test",
            PasswordHash = "hash",
            FullName = "Анна Поискова",
            Role = role,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "INV-SEARCH",
            Date = new DateTime(2026, 4, 10),
            CreatedAt = DateTime.UtcNow,
        };
        var contract = new Contract
        {
            SellerCompanyId = companyId,
            Number = "ДОГ-77/26",
            Title = "Абонентское обслуживание",
            Date = new DateTime(2026, 4, 1),
            Status = ContractStatus.Concluded,
            CreatedAt = DateTime.UtcNow,
        };
        var batch = new BankStatementImportBatch
        {
            FileName = "statement-june.csv",
            FileHash = "hash-search",
            FileSize = 512,
            Status = BankStatementImportBatchStatus.Applied,
            RowsRead = 1,
            CreatedRows = 1,
            CreatedAt = DateTime.UtcNow,
        };
        db.AddRange(role, responsible, invoice, contract, batch);
        await db.SaveChangesAsync();

        var payment = new Payment
        {
            SellerCompanyId = companyId,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            InvoiceId = invoice.Id,
            ContractId = contract.Id,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 12_000m,
            PaidAmount = 12_000m,
            Date = new DateTime(2026, 4, 15),
            PlannedDate = new DateTime(2026, 4, 15),
            PaidDate = new DateTime(2026, 4, 15),
            CounterpartyName = "ООО Ромашка",
            CreatedAt = DateTime.UtcNow,
        };
        payment.Responsibles.Add(new PaymentResponsible { UserId = responsible.Id });
        var linkedOperation = new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 12_000m,
            Date = new DateTime(2026, 4, 16),
            LinkedInvoiceId = invoice.Id,
            MatchStatus = MoneyOperationMatchStatus.Matched,
            CreatedAt = DateTime.UtcNow,
        };
        var importedOperation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 800m,
            Date = new DateTime(2026, 4, 17),
            BankStatementImportBatchId = batch.Id,
            CreatedAt = DateTime.UtcNow,
        };
        // Keep the original paid Payment; the invoice header is a separate document.
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            InvoiceId = invoice.Id,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = payment.Amount,
            PaidAmount = 0m,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Date = invoice.Date,
            PlannedDate = payment.PlannedDate,
            ContractId = contract.Id,
            CreatedAt = DateTime.UtcNow,
        });
        db.AddRange(payment, linkedOperation, importedOperation);
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var byResponsible = await SearchMoneyJournalAsync(controller, "анна");
        Assert.Equal(1, byResponsible.Total);
        Assert.All(byResponsible.Items, item => Assert.Equal("Анна Поискова", item.ResponsibleName));
        Assert.Contains(byResponsible.Items, item => item.Id == linkedOperation.Id);

        var byContract = await SearchMoneyJournalAsync(controller, "ДОГ-77");
        Assert.Equal(1, byContract.Total);
        Assert.All(byContract.Items, item => Assert.Equal("ДОГ-77/26", item.LinkedContractNumber));
        Assert.Contains(byContract.Items, item => item.Id == linkedOperation.Id);

        var byStatementFile = await SearchMoneyJournalAsync(controller, "statement-june.csv");
        var importedItem = Assert.Single(byStatementFile.Items);
        Assert.Equal(importedOperation.Id, importedItem.Id);
        Assert.Equal("statement-june.csv", importedItem.AttachmentSummary);
    }

    [Fact]
    public async Task MoneyJournal_FiltersByAccountAndCalculatesOpeningBalance()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Стартовый остаток",
                Amount = 10_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 3, 31),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Клиент",
                Amount = 5_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Резервный банк",
                CounterpartyName = "Поставщик",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var accountsAction = await controller.GetAccounts(MoneyOperationSource.Bank);
        var accountsOk = Assert.IsType<OkObjectResult>(accountsAction.Result);
        var accounts = Assert.IsAssignableFrom<IReadOnlyList<string>>(accountsOk.Value);
        Assert.Contains("Основной банк", accounts);
        Assert.Contains("Резервный банк", accounts);

        var accountSummariesAction = await controller.GetAccountSummaries(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank);
        var accountSummariesOk = Assert.IsType<OkObjectResult>(accountSummariesAction.Result);
        var accountSummaries = Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationAccountSummaryDto>>(accountSummariesOk.Value);
        var mainAccountSummary = Assert.Single(accountSummaries, item => item.AccountName == "Основной банк");
        Assert.Equal("unattributed", mainAccountSummary.CurrencyStatus);
        Assert.Null(mainAccountSummary.StartBalance);
        Assert.Null(mainAccountSummary.Income);
        Assert.Null(mainAccountSummary.EndBalance);

        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            accountName: "Основной банк",
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal("Основной банк", item.AccountName);
        Assert.Equal(10_000m, page.Summary.StartBalance);
        Assert.Equal(5_000m, page.Summary.Income);
        Assert.Equal(15_000m, page.Summary.EndBalance);
    }

    [Fact]
    public async Task GetDailyBalances_ReturnsOpeningAndClosingByAccountDay()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Opening",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 30),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Client",
                Amount = 500m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1, 10, 15, 0),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Supplier",
                Amount = 200m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1, 16, 30, 0),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                CounterpartyName = "Bank fee",
                Amount = 100m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 2),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Cashbox",
                Amount = 9_999m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Plan,
                AccountName = "Main bank",
                Amount = 9_999m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetDailyBalances(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 2),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var balances = Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationDailyBalanceDto>>(ok.Value);
        Assert.Collection(
            balances,
            first =>
            {
                Assert.Equal(new DateTime(2026, 5, 1), first.Date);
                Assert.Equal(MoneyOperationSource.Bank, first.Source);
                Assert.Equal("Main bank", first.AccountName);
                Assert.Equal(1_000m, first.OpeningBalance);
                Assert.Equal(500m, first.Income);
                Assert.Equal(200m, first.Expense);
                Assert.Equal(1_300m, first.ClosingBalance);
                Assert.Equal(1, first.IncomeCount);
                Assert.Equal(1, first.ExpenseCount);
                Assert.True(first.IsBalanced);
            },
            second =>
            {
                Assert.Equal(new DateTime(2026, 5, 2), second.Date);
                Assert.Equal(1_300m, second.OpeningBalance);
                Assert.Equal(0m, second.Income);
                Assert.Equal(100m, second.Expense);
                Assert.Equal(1_200m, second.ClosingBalance);
                Assert.Equal(0, second.IncomeCount);
                Assert.Equal(1, second.ExpenseCount);
                Assert.True(second.IsBalanced);
            });
    }

    [Fact]
    public async Task BalanceReconciliation_RequiresFullPaymentVisibility()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "restricted-reconciliation@example.test", "Restricted Reconciliation");
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = user.RoleId,
            Section = RolePermissionCatalog.Payments,
            CanView = true,
            CanEdit = true,
            ViewScope = DataVisibilityScope.Own,
        });
        db.MoneyBalanceReconciliationResults.Add(new MoneyBalanceReconciliationResult
        {
            Date = new DateTime(2026, 5, 1),
            Source = MoneyOperationSource.Bank,
            AccountName = "Main bank",
            OpeningBalance = 10_000m,
            ClosingBalance = 10_000m,
        });
        await db.SaveChangesAsync();

        var controller = CreateController(db, user.Id, isAdminClaim: false);
        var listAction = await controller.GetBalanceReconciliationResults(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 1),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");
        Assert.IsType<ForbidResult>(listAction.Result);

        var runAction = await controller.RunBalanceReconciliation(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 1),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");
        Assert.IsType<ForbidResult>(runAction.Result);

        var saved = Assert.Single(await db.MoneyBalanceReconciliationResults.AsNoTracking().ToListAsync());
        Assert.Equal(10_000m, saved.ClosingBalance);
        Assert.Equal(0, saved.IncomeCount);
    }

    [Fact]
    public async Task RunBalanceReconciliation_PersistsAndUpdatesDailyResults()
    {
        await using var db = await CreateContextAsync();
        var actor = new User
        {
            Id = 7,
            Email = "reconciliation-admin@fixture.local",
            PasswordHash = "hash",
            FullName = "Администратор тестовой сверки",
            Role = new Role { Name = "admin" },
            IsActive = true,
            IsApproved = true,
        };
        db.Users.Add(actor);
        await db.SaveChangesAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 30),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                Amount = 500m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Main bank",
                Amount = 200m,
                Currency = "RUB",
                Date = new DateTime(2026, 5, 1),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = CreateController(db, actor.Id);
        var firstAction = await controller.RunBalanceReconciliation(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 1),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");

        var firstOk = Assert.IsType<OkObjectResult>(firstAction.Result);
        var firstResult = Assert.IsType<MoneyBalanceReconciliationRunResultDto>(firstOk.Value);
        Assert.Equal(1, firstResult.Created);
        Assert.Equal(0, firstResult.Updated);
        Assert.Equal(0, firstResult.IssueCount);

        var saved = Assert.Single(await db.MoneyBalanceReconciliationResults.ToListAsync());
        Assert.Equal(new DateTime(2026, 5, 1), saved.Date);
        Assert.Equal(MoneyOperationSource.Bank, saved.Source);
        Assert.Equal("Main bank", saved.AccountName);
        Assert.Equal(1_000m, saved.OpeningBalance);
        Assert.Equal(500m, saved.Income);
        Assert.Equal(200m, saved.Expense);
        Assert.Equal(1_300m, saved.ClosingBalance);
        Assert.Equal(7, saved.CheckedByUserId);

        db.MoneyOperations.Add(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Main bank",
            Amount = 100m,
            Currency = "RUB",
            Date = new DateTime(2026, 5, 1),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var secondAction = await controller.RunBalanceReconciliation(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 1),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");

        var secondOk = Assert.IsType<OkObjectResult>(secondAction.Result);
        var secondResult = Assert.IsType<MoneyBalanceReconciliationRunResultDto>(secondOk.Value);
        Assert.Equal(0, secondResult.Created);
        Assert.Equal(1, secondResult.Updated);
        var updated = Assert.Single(await db.MoneyBalanceReconciliationResults.ToListAsync());
        Assert.Equal(600m, updated.Income);
        Assert.Equal(1_400m, updated.ClosingBalance);

        var listAction = await controller.GetBalanceReconciliationResults(
            from: new DateTime(2026, 5, 1),
            to: new DateTime(2026, 5, 1),
            source: MoneyOperationSource.Bank,
            accountName: "Main bank");
        var listOk = Assert.IsType<OkObjectResult>(listAction.Result);
        var rows = Assert.IsAssignableFrom<IReadOnlyList<MoneyBalanceReconciliationResultDto>>(listOk.Value);
        var row = Assert.Single(rows);
        Assert.Equal(updated.Id, row.Id);
        Assert.Equal(1_400m, row.ClosingBalance);
    }

    [Fact]
    public async Task MoneyBalanceReconciliationSchedulerService_RunsDailyReconciliationForDate()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.Add(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Main bank",
            Amount = 750m,
            Currency = "RUB",
            Date = new DateTime(2026, 5, 1),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var services = new ServiceCollection();
        services.AddSingleton(db);
        services.AddSingleton<ILoggerFactory>(NullLoggerFactory.Instance);
        await using var provider = services.BuildServiceProvider();
        var scheduler = new MoneyBalanceReconciliationSchedulerService(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<MoneyBalanceReconciliationSchedulerService>.Instance);

        var result = await scheduler.RunForDateAsync(new DateTime(2026, 5, 1), CancellationToken.None);

        Assert.NotNull(result);
        Assert.Equal(1, result.Created);
        var saved = Assert.Single(await db.MoneyBalanceReconciliationResults.ToListAsync());
        Assert.Equal(new DateTime(2026, 5, 1), saved.Date);
        Assert.Equal(MoneyOperationSource.Bank, saved.Source);
        Assert.Equal("Main bank", saved.AccountName);
        Assert.Equal(750m, saved.Income);
        Assert.Equal(750m, saved.ClosingBalance);
        Assert.Null(saved.CheckedByUserId);
    }

    [Fact]
    public async Task MoneyJournal_FiltersByCategoryName()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Клиент",
                CategoryName = "Юридические услуги",
                Amount = 5_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Другой клиент",
                CategoryName = "Офисные расходы",
                Amount = 2_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            categoryName: "юридические",
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal("Юридические услуги", item.CategoryName);
        Assert.Equal(5_000m, page.Summary.Income);
    }

    [Fact]
    public async Task MoneyJournal_FiltersByIncomeTypeName()
    {
        await using var db = await CreateContextAsync();
        var incomeType = new IncomeType
        {
            Name = "Юридические услуги",
            PaymentType = PaymentType.Income,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.IncomeTypes.Add(incomeType);
        await db.SaveChangesAsync();

        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Клиент",
                IncomeTypeId = incomeType.Id,
                CategoryName = null,
                Amount = 5_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Другой клиент",
                CategoryName = "Офисные расходы",
                Amount = 2_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = await CreateAuthorizedJournalControllerAsync(db);

        var action = await controller.GetPaged(
            from: null,
            to: null,
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            categoryName: "юридические",
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal(incomeType.Id, item.IncomeTypeId);
        Assert.Equal("Юридические услуги", item.CategoryName);
        Assert.Equal(5_000m, page.Summary.Income);
    }

    [Fact]
    public async Task MoneyJournal_TotalSummaryIncludesEMoneySource()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.EMoney,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "ЮMoney",
                CounterpartyName = "Онлайн клиент",
                Amount = 3_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Поставщик",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: null,
            direction: null,
            accountingType: null,
            accountName: null,
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var eMoney = Assert.Single(page.Summary.BySource, item => item.Source == MoneyOperationSource.EMoney);

        Assert.Equal(3_000m, eMoney.Income);
        Assert.Equal(3_000m, eMoney.EndBalance);
        Assert.Equal(2_000m, page.Summary.EndBalance);
    }

    [Fact]
    public async Task MoneyJournal_TotalSummaryCalculatesOpeningBalanceBySourceAndIgnoresPlan()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Стартовый остаток",
                Amount = 10_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 3, 31),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Главная касса",
                CounterpartyName = "Расход до периода",
                Amount = 2_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 3, 30),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Основной банк",
                CounterpartyName = "Клиент",
                Amount = 5_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Cash,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Главная касса",
                CounterpartyName = "Наличный клиент",
                Amount = 3_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Plan,
                AccountName = "Основной банк",
                CounterpartyName = "План не должен попасть в факт",
                Amount = 99_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 12),
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: null,
            direction: null,
            accountingType: null,
            accountName: null,
            search: null);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);

        Assert.Equal(8_000m, page.Summary.StartBalance);
        Assert.Equal(8_000m, page.Summary.Income);
        Assert.Equal(16_000m, page.Summary.EndBalance);
        Assert.Equal(2, page.Summary.IncomeCount);

        var bank = Assert.Single(page.Summary.BySource, item => item.Source == MoneyOperationSource.Bank);
        Assert.Equal(10_000m, bank.StartBalance);
        Assert.Equal(5_000m, bank.Income);
        Assert.Equal(15_000m, bank.EndBalance);

        var cash = Assert.Single(page.Summary.BySource, item => item.Source == MoneyOperationSource.Cash);
        Assert.Equal(-2_000m, cash.StartBalance);
        Assert.Equal(3_000m, cash.Income);
        Assert.Equal(1_000m, cash.EndBalance);
    }

    [Fact]
    public void MoneyJournal_PostgreSqlQueryUsesTextValuesForUnionEnums()
    {
        var options = new DbContextOptionsBuilder<PostgreSqlPaymentContext>()
            .UseNpgsql("Host=localhost;Database=payplanner_test;Username=test;Password=test")
            .Options;
        using var db = new PostgreSqlPaymentContext(options);
        var controller = CreateController(db);

        var method = typeof(MoneyOperationsController).GetMethod(
            "BuildMoneyOperationsQuery",
            BindingFlags.Instance | BindingFlags.NonPublic);
        Assert.NotNull(method);

        var query = Assert.IsAssignableFrom<IQueryable>(method.Invoke(controller, new object?[]
        {
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null, // matchingBatchIds
        }));
        var sql = query.ToQueryString();

        Assert.Contains("'Cash'", sql);
        Assert.Contains("'Bank'", sql);
        Assert.Contains("'Income'", sql);
        Assert.Contains("'Fact'", sql);
        Assert.DoesNotContain("ELSE 0", sql);
        Assert.DoesNotContain("THEN 0", sql);
    }

    [Fact]
    public async Task MoneyJournal_TotalViewCombinesManualOperationsAndCompletedPayments()
    {
        await using var db = await CreateContextAsync();
        var cashSource = new PaymentSource
        {
            Name = "\u041A\u0430\u0441\u0441\u0430",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var cardSource = new PaymentSource
        {
            Name = "\u041A\u0430\u0440\u0442\u0430",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var eMoneySource = new PaymentSource
        {
            Name = "\u042EMoney",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };

        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Bank",
                CounterpartyName = "Manual income",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Card,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Card",
                CounterpartyName = "Manual card expense",
                Amount = 300m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.EMoney,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Online wallet",
                CounterpartyName = "Manual e-money income",
                Amount = 700m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 12),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Plan,
                AccountName = "Bank",
                CounterpartyName = "Planned income",
                Amount = 999m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 13),
                CreatedAt = DateTime.UtcNow,
            });
        db.Payments.AddRange(
            new Payment
            {
                Type = PaymentType.Income,
                Status = PaymentStatus.Completed,
                Amount = 2_500m,
                PaidAmount = 2_500m,
                Account = "Cashbox",
                Date = new DateTime(2026, 4, 14),
                PaidDate = new DateTime(2026, 4, 14),
                LastPaymentDate = new DateTime(2026, 4, 14),
                CounterpartyName = "Cash client",
                PaymentSource = cashSource,
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Type = PaymentType.Expense,
                Status = PaymentStatus.Completed,
                Amount = 400m,
                PaidAmount = 400m,
                Account = "Card",
                Date = new DateTime(2026, 4, 15),
                PaidDate = new DateTime(2026, 4, 15),
                LastPaymentDate = new DateTime(2026, 4, 15),
                CounterpartyName = "Card supplier",
                PaymentSource = cardSource,
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Type = PaymentType.Income,
                Status = PaymentStatus.Completed,
                Amount = 700m,
                PaidAmount = 700m,
                Account = "Wallet",
                Date = new DateTime(2026, 4, 14),
                PaidDate = new DateTime(2026, 4, 14),
                LastPaymentDate = new DateTime(2026, 4, 14),
                CounterpartyName = "Wallet payment",
                PaymentSource = eMoneySource,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: null,
            direction: null,
            accountingType: null,
            accountName: null,
            search: null,
            page: 1,
            pageSize: 25);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        Assert.Equal(7, page.Total);
        Assert.Contains(page.Items, item => item.Source == MoneyOperationSource.Cash && item.IsReadonly && item.RelatedPaymentId.HasValue);
        Assert.Contains(page.Items, item => item.Source == MoneyOperationSource.Card && item.Direction == MoneyOperationDirection.Expense && item.IsReadonly);
        Assert.Contains(page.Items, item => item.Source == MoneyOperationSource.EMoney && !item.IsReadonly);
        Assert.Contains(page.Items, item => item.AccountingType == MoneyOperationAccountingType.Plan);

        Assert.Equal(4_900m, page.Summary.Income);
        Assert.Equal(700m, page.Summary.Expense);
        Assert.Equal(4_200m, page.Summary.EndBalance);
        Assert.Equal(4, page.Summary.IncomeCount);
        Assert.Equal(2, page.Summary.ExpenseCount);
        Assert.Equal(4, page.Summary.BySource.Count);
        Assert.Equal(2_500m, page.Summary.BySource.Single(item => item.Source == MoneyOperationSource.Cash).Income);
        Assert.Equal(1_000m, page.Summary.BySource.Single(item => item.Source == MoneyOperationSource.Bank).Income);
        Assert.Equal(700m, page.Summary.BySource.Single(item => item.Source == MoneyOperationSource.Card).Expense);
        Assert.Equal(1_400m, page.Summary.BySource.Single(item => item.Source == MoneyOperationSource.EMoney).Income);
    }

    [Fact]
    public async Task MoneyJournal_SourceFiltersSeparateCashBankCardAndEMoney()
    {
        await using var db = await CreateContextAsync();
        var cashSource = new PaymentSource
        {
            Name = "\u041D\u0430\u043B\u0438\u0447\u043D\u044B\u0435",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var cardSource = new PaymentSource
        {
            Name = "\u041A\u0430\u0440\u0442\u0430",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var eMoneySource = new PaymentSource
        {
            Name = "\u042EMoney",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };

        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Bank",
                CounterpartyName = "Bank operation",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.EMoney,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Wallet",
                CounterpartyName = "Wallet operation",
                Amount = 2_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        db.Payments.AddRange(
            new Payment
            {
                Type = PaymentType.Income,
                Status = PaymentStatus.Completed,
                Amount = 3_000m,
                PaidAmount = 3_000m,
                Account = "Cashbox",
                Date = new DateTime(2026, 4, 12),
                PaidDate = new DateTime(2026, 4, 12),
                LastPaymentDate = new DateTime(2026, 4, 12),
                CounterpartyName = "Cash client",
                PaymentSource = cashSource,
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Type = PaymentType.Expense,
                Status = PaymentStatus.Completed,
                Amount = 400m,
                PaidAmount = 400m,
                Account = "Card",
                Date = new DateTime(2026, 4, 13),
                PaidDate = new DateTime(2026, 4, 13),
                LastPaymentDate = new DateTime(2026, 4, 13),
                CounterpartyName = "Card supplier",
                PaymentSource = cardSource,
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Type = PaymentType.Income,
                Status = PaymentStatus.Completed,
                Amount = 700m,
                PaidAmount = 700m,
                Account = "Wallet",
                Date = new DateTime(2026, 4, 14),
                PaidDate = new DateTime(2026, 4, 14),
                LastPaymentDate = new DateTime(2026, 4, 14),
                CounterpartyName = "Wallet payment",
                PaymentSource = eMoneySource,
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var cashPage = await GetMoneyPageAsync(controller, MoneyOperationSource.Cash);
        var bankPage = await GetMoneyPageAsync(controller, MoneyOperationSource.Bank);
        var cardPage = await GetMoneyPageAsync(controller, MoneyOperationSource.Card);
        var eMoneyPage = await GetMoneyPageAsync(controller, MoneyOperationSource.EMoney);

        Assert.Single(cashPage.Items);
        Assert.Equal(MoneyOperationSource.Cash, cashPage.Items[0].Source);
        Assert.Equal(3_000m, cashPage.Summary.Income);

        Assert.Single(bankPage.Items);
        Assert.Equal(MoneyOperationSource.Bank, bankPage.Items[0].Source);
        Assert.Equal(1_000m, bankPage.Summary.Income);

        Assert.Single(cardPage.Items);
        Assert.Equal(MoneyOperationSource.Card, cardPage.Items[0].Source);
        Assert.Equal(400m, cardPage.Summary.Expense);

        Assert.Equal(2, eMoneyPage.Items.Count);
        Assert.All(eMoneyPage.Items, item => Assert.Equal(MoneyOperationSource.EMoney, item.Source));
        Assert.Equal(2_700m, eMoneyPage.Summary.Income);
    }

    [Fact]
    public async Task MoneyJournal_PaginationClampsPageSizeAndKeepsStableDateOrder()
    {
        await using var db = await CreateContextAsync();
        for (var day = 1; day <= 8; day++)
        {
            db.MoneyOperations.Add(new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Bank",
                CounterpartyName = $"Operation {day}",
                Amount = day * 100m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, day),
                CreatedAt = DateTime.UtcNow,
            });
        }
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            accountName: null,
            search: null,
            page: 2,
            pageSize: 1);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        Assert.Equal(8, page.Total);
        Assert.Equal(2, page.Page);
        Assert.Equal(5, page.PageSize);
        Assert.Equal(3, page.Items.Count);
        Assert.Equal(
            new[] { new DateTime(2026, 4, 3), new DateTime(2026, 4, 2), new DateTime(2026, 4, 1) },
            page.Items.Select(item => item.Date).ToArray());
    }

    [Fact]
    public async Task MoneyJournal_AccountsEndpointIncludesManualAndPaymentAccountsDistinctly()
    {
        await using var db = await CreateContextAsync();
        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Bank main",
                Amount = 1_000m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 10),
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Expense,
                AccountingType = MoneyOperationAccountingType.Fact,
                AccountName = "Bank main",
                Amount = 500m,
                Currency = "RUB",
                Date = new DateTime(2026, 4, 11),
                CreatedAt = DateTime.UtcNow,
            });
        db.Payments.Add(new Payment
        {
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 2_500m,
            PaidAmount = 2_500m,
            Account = "Bank payment account",
            Date = new DateTime(2026, 4, 12),
            PaidDate = new DateTime(2026, 4, 12),
            LastPaymentDate = new DateTime(2026, 4, 12),
            CounterpartyName = "Payment client",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var action = await controller.GetAccounts(MoneyOperationSource.Bank);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var accounts = Assert.IsAssignableFrom<IReadOnlyList<string>>(ok.Value);
        Assert.Equal(new[] { "Bank main", "Bank payment account" }, accounts);
    }

    [Theory]
    [InlineData("Основание кассира №33")]
    [InlineData(null)]
    public async Task ManualCashOperation_CreatesAndSyncsCashOrder(string? savedBasis)
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Cash, "Касса");
        var nextMoneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Cash, "Основная касса", "RUB");
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var createAction = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Касса",
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CategoryName = "Оплата наличными",
            Amount = 25_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 29),
            Purpose = "Оплата по счету №33",
        });

        var created = Assert.IsType<CreatedResult>(createAction);
        var operation = Assert.IsType<MoneyOperation>(created.Value);
        var createdOrder = await db.CashOrders.SingleAsync();
        Assert.Equal(operation.Id, createdOrder.MoneyOperationId);
        Assert.Equal(moneyAccount.Id, createdOrder.MoneyAccountId);
        Assert.Equal(companyId, createdOrder.CompanyId);
        Assert.Equal(CashOrderType.Incoming, createdOrder.Type);
        Assert.Equal(CashOrderStatus.Posted, createdOrder.Status);
        Assert.Equal(25_000m, createdOrder.Amount);
        Assert.StartsWith("ПКО-2026-", createdOrder.Number);

        var pageAction = await controller.GetPaged(
            from: new DateTime(2026, 1, 1),
            to: new DateTime(2026, 12, 31),
            source: MoneyOperationSource.Cash,
            direction: null,
            accountingType: null,
            search: null);
        var pageOk = Assert.IsType<OkObjectResult>(pageAction.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(pageOk.Value);
        var item = Assert.Single(page.Items);
        Assert.False(item.CanCreateCashOrder);
        Assert.Equal(createdOrder.Id, item.CashOrderId);
        Assert.Equal(createdOrder.Date, item.CashOrderDate);

        Assert.Equal("Прием наличных в кассу. Оплата по счету №33", createdOrder.Basis);
        var cash = new CashOrdersController(db) { ControllerContext = controller.ControllerContext };
        var edited = await db.CashOrders.AsNoTracking().SingleAsync();
        edited.Basis = savedBasis;
        Assert.IsType<OkObjectResult>(await cash.Update(edited.Id, edited, CancellationToken.None));
        db.ChangeTracker.Clear();

        var updateAction = await controller.Update(operation.Id, new MoneyOperation
        {
            MoneyAccountId = nextMoneyAccount.Id,
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основная касса",
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CategoryName = "Оплата наличными",
            Amount = 30_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 30),
            Purpose = "Уточнённое назначение",
        });
        Assert.IsType<OkObjectResult>(updateAction);

        var syncedOrder = await db.CashOrders.AsNoTracking().SingleAsync();
        Assert.Equal(createdOrder.Id, syncedOrder.Id);
        Assert.Equal(savedBasis, syncedOrder.Basis);
        Assert.Equal(30_000m, syncedOrder.Amount);
        Assert.Equal(new DateTime(2026, 4, 30), syncedOrder.Date);
        Assert.Equal("Основная касса", syncedOrder.Account);
        Assert.Equal(nextMoneyAccount.Id, syncedOrder.MoneyAccountId);
        Assert.Equal(companyId, syncedOrder.CompanyId);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ManualCashOperation_DoesNotCopyBasisAcrossCompanyOrDirection(bool changeCompany)
    {
        await using var db = await CreateContextAsync();
        var scope = await SeedAccountScopeAsync(db, admin: true);
        var controller = await CreateAuthorizedJournalControllerAsync(db);
        var first = await CreateRegisteredMoneyAccountAsync(db, scope.Company.Id, MoneyOperationSource.Cash, "Касса 1");
        var next = changeCompany
            ? await CreateRegisteredMoneyAccountAsync(db, scope.Other.Id, MoneyOperationSource.Cash, "Касса 2")
            : first;
        static MoneyOperation Operation(MoneyAccount account, MoneyOperationDirection direction) => new()
        {
            MoneyAccountId = account.Id,
            AccountName = account.Name,
            Source = MoneyOperationSource.Cash,
            Direction = direction,
            AccountingType = MoneyOperationAccountingType.Fact,
            Currency = "RUB",
            Amount = 200m,
            Date = new DateTime(2026, 4, 30),
            Purpose = "Новое назначение",
        };
        var result = Assert.IsType<CreatedResult>(await controller.Create(Operation(first, MoneyOperationDirection.Income)));
        var operation = Assert.IsType<MoneyOperation>(result.Value);
        var previous = await db.CashOrders.SingleAsync();
        previous.Basis = "Основание первого ордера";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var direction = changeCompany ? MoneyOperationDirection.Income : MoneyOperationDirection.Expense;
        Assert.IsType<OkObjectResult>(await controller.Update(operation.Id, Operation(next, direction)));

        var orders = await db.CashOrders.AsNoTracking().ToListAsync();
        var current = Assert.Single(orders, order => order.Status == CashOrderStatus.Posted);
        Assert.Equal(next.CompanyId, current.CompanyId);
        Assert.Equal(changeCompany ? "Прием наличных в кассу. Новое назначение" : "Выдача из кассы. Новое назначение", current.Basis);
        if (!changeCompany)
        {
            var cancelled = Assert.Single(orders, order => order.Status == CashOrderStatus.Cancelled);
            Assert.Equal(previous.Id, cancelled.Id);
            Assert.Equal(previous.Basis, cancelled.Basis);
        }
    }

    [Fact]
    public async Task CashOrdersPaged_SearchFindsCyrillicNameIgnoringFirstLetterCase()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            Basis = "Оплата от клиента. счет №33",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            type: null,
            status: null,
            search: "ахмедова",
            page: 1,
            pageSize: 25,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<PagedResponse<CashOrderDto>>(ok.Value);
        var order = Assert.Single(page.Items);
        Assert.Equal("ПКО-2026-0001", order.Number);
    }

    [Fact]
    public async Task CashOrdersPaged_FiltersByStatus()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "ПКО-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 29),
                Amount = 25_000m,
                Currency = "RUB",
                PayerName = "Ахмедова Айтан Рафик Кызы",
                Basis = "Оплата от клиента. счет №33",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0002",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Cancelled,
                Date = new DateTime(2026, 4, 30),
                Amount = 5_000m,
                Currency = "RUB",
                PayerName = "Ахмедова Айтан Рафик Кызы",
                Basis = "Ошибочный ордер",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            type: null,
            status: CashOrderStatus.Cancelled,
            search: null,
            page: 1,
            pageSize: 25,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<PagedResponse<CashOrderDto>>(ok.Value);
        var order = Assert.Single(page.Items);
        Assert.Equal("ПКО-2026-0002", order.Number);
        Assert.Equal(CashOrderStatus.Cancelled, order.Status);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", null)]
    [InlineData(" rub ", "rub")]
    [InlineData(" usd ", "usd")]
    public async Task CashOrder_Create_GeneratesNumberAndNormalizesDraft(string? inputCurrency, string? expectedCurrency)
    {
        await using var db = await CreateContextAsync();
        var controller = await CreateCashOrderAdminControllerAsync(db);

        var action = await controller.Create(new CashOrder
        {
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Draft,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = inputCurrency,
            Account = "  Основная касса  ",
            PayerName = "  Ахмедова Айтан Рафик Кызы  ",
            ReceiverName = "  Касса  ",
            Basis = "  Оплата по счёту №33  ",
            Appendix = "",
            Comment = "  ручной ордер  ",
        }, CancellationToken.None);

        var createdResult = Assert.IsType<CreatedResult>(action);
        var created = Assert.IsType<CashOrderDto>(createdResult.Value);
        Assert.StartsWith("ПКО-2026-", created.Number);
        Assert.Equal(CashOrderStatus.Draft, created.Status);
        Assert.Equal(expectedCurrency, created.Currency);
        Assert.Equal("Основная касса", created.Account);
        Assert.Equal("Ахмедова Айтан Рафик Кызы", created.PayerName);
        Assert.Equal("Касса", created.ReceiverName);
        Assert.Equal("Оплата по счёту №33", created.Basis);
        Assert.Null(created.Appendix);
        Assert.Equal("ручной ордер", created.Comment);

        var saved = await db.CashOrders.SingleAsync();
        Assert.Equal(created.Id, saved.Id);
        Assert.Equal(expectedCurrency, saved.Currency);
        Assert.Equal(CashOrderStatus.Draft, saved.Status);
    }

    [Fact]
    public async Task CashOrder_Post_ChangesDraftToPosted()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Draft,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            Account = "Основная касса",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            Basis = "Оплата по счёту №33",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var order = await db.CashOrders.SingleAsync();

        var action = await controller.Post(order.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var posted = Assert.IsType<CashOrderDto>(ok.Value);
        Assert.Equal(CashOrderStatus.Posted, posted.Status);
        Assert.Equal(CashOrderStatus.Posted, (await db.CashOrders.SingleAsync()).Status);
        Assert.NotNull((await db.CashOrders.SingleAsync()).UpdatedAt);
    }

    [Fact]
    public async Task CashOrder_UpdateCancelAndCopy_Workflow()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            ReceiverName = "Касса",
            Basis = "Оплата по счёту №33",
            Appendix = "Квитанция",
            Account = "Основная касса",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var source = await db.CashOrders.SingleAsync();
        var updateAction = await controller.Update(source.Id, new CashOrder
        {
            Type = CashOrderType.Incoming,
            Date = new DateTime(2026, 4, 30),
            Amount = 30_000m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            ReceiverName = "Основная касса",
            Basis = "Оплата и доплата",
            Account = "Касса",
            Appendix = "Скан заявления",
            Comment = "Проверено",
        }, CancellationToken.None);

        var updateOk = Assert.IsType<OkObjectResult>(updateAction);
        var updated = Assert.IsType<CashOrderDto>(updateOk.Value);
        Assert.Equal(30_000m, updated.Amount);
        Assert.Equal(new DateTime(2026, 4, 30), updated.Date);
        Assert.Equal("Основная касса", updated.ReceiverName);
        Assert.Equal("Скан заявления", updated.Appendix);
        Assert.Equal("Проверено", updated.Comment);

        var copyAction = await controller.Copy(source.Id, CancellationToken.None);
        var copyCreated = Assert.IsType<CreatedResult>(copyAction);
        var copied = Assert.IsType<CashOrderDto>(copyCreated.Value);
        Assert.NotEqual(source.Id, copied.Id);
        Assert.StartsWith("ПКО-", copied.Number);
        Assert.Equal(30_000m, copied.Amount);
        Assert.Equal("Основная касса", copied.ReceiverName);
        Assert.Equal("Скан заявления", copied.Appendix);
        Assert.Null(copied.PaymentId);
        Assert.Null(copied.MoneyOperationId);
        Assert.Null(copied.CancelledAt);
        Assert.Null(copied.CancelledReason);

        var cancelAction = await controller.Cancel(source.Id, new CashOrderCancelRequest { Reason = "Ошибочный документ" }, CancellationToken.None);
        var cancelOk = Assert.IsType<OkObjectResult>(cancelAction);
        var cancelled = Assert.IsType<CashOrderDto>(cancelOk.Value);
        Assert.Equal(CashOrderStatus.Cancelled, cancelled.Status);
        Assert.NotNull(cancelled.CancelledAt);
        Assert.Equal("Ошибочный документ", cancelled.CancelledReason);

        var cancelledUpdateAction = await controller.Update(source.Id, new CashOrder
        {
            Type = CashOrderType.Incoming,
            Date = new DateTime(2026, 5, 1),
            Amount = 1_000m,
        }, CancellationToken.None);
        Assert.IsType<BadRequestObjectResult>(cancelledUpdateAction);
    }

    [Fact]
    public async Task CashOrder_DownloadPdf_ReturnsPdfFile()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            Basis = "Оплата по счёту №33",
            Account = "Основная касса",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db, new FakeInvoiceDocumentPdfService("%PDF-cash%"u8.ToArray()));
        var order = await db.CashOrders.SingleAsync();

        var action = await controller.DownloadPdf(order.Id, CancellationToken.None);

        var file = Assert.IsType<FileContentResult>(action);
        Assert.Equal("application/pdf", file.ContentType);
        Assert.Equal("%PDF-cash%"u8.ToArray(), file.FileContents);
        Assert.Equal("cash-order-ПКО-2026-0001.pdf", file.FileDownloadName);
    }

    [Fact]
    public async Task CashOrder_Print_ReturnsAccountableFormWithAmountInWords()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_001.25m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            ReceiverName = "Основная касса",
            Basis = "Оплата по счёту №33",
            Account = "Основная касса",
            Appendix = "Договор и счёт",
            Comment = "Без замечаний",
            CreatedAt = DateTime.UtcNow,
            CreatedByUserName = "Кассир Тестовый",
        });
        await db.SaveChangesAsync();

        var configuration = new Microsoft.Extensions.Configuration.ConfigurationManager
        {
            ["App:OrganizationName"] = "ООО Тестовая организация",
        };
        var controller = await CreateCashOrderAdminControllerAsync(db, configuration: configuration);
        var order = await db.CashOrders.SingleAsync();

        var action = await controller.Print(order.Id, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Приходный кассовый ордер", content.Content);
        Assert.Contains("Унифицированная форма № КО-1", content.Content);
        Assert.Contains("0310002", content.Content);
        Assert.DoesNotContain("0310001", content.Content);
        Assert.Contains("Квитанция", content.Content);
        Assert.Contains("Линия отреза", content.Content);
        Assert.Contains("Форма по ОКУД", content.Content);
        Assert.Contains("@page { size: A4 portrait; margin: 0; }", content.Content);
        Assert.Contains("grid-template-columns: 101.75mm 11mm 63.25mm", content.Content);
        Assert.Contains("gap: 1mm", content.Content);
        Assert.Contains("width: 178mm", content.Content);
        Assert.Contains("margin: 27mm 0 0 16mm", content.Content);
        Assert.Contains("min-height: 132.6mm", content.Content);
        Assert.Contains("border-left: 1px dashed #111", content.Content);
        Assert.Contains("grid-template-columns: 1fr 20mm", content.Content);
        Assert.Contains("font-size: 6pt; white-space: nowrap", content.Content);
        Assert.Contains(".chief-sign { position: absolute; top: 305.05pt;", content.Content);
        Assert.Contains(".cashier-sign { position: absolute; top: 325.15pt;", content.Content);
        Assert.Contains("25001-25", content.Content);
        Assert.Contains("25</div><span>коп.", content.Content);
        Assert.Contains("двадцать пять тысяч один", content.Content);
        Assert.Contains("апреля", content.Content);
        Assert.Contains("Принято от", content.Content);
        Assert.Contains("Ахмедова Айтан Рафик Кызы", content.Content);
        Assert.Contains("ООО Тестовая организация", content.Content);
        Assert.Contains("Кассир Тестовый", content.Content);
        Assert.DoesNotContain("Основная касса", content.Content);
        Assert.Contains("Договор и счёт", content.Content);
        Assert.Contains("Главный бухгалтер", content.Content);
        Assert.Contains("Получил кассир", content.Content);
        Assert.Contains("(подпись)", content.Content);
        Assert.Contains("(расшифровка подписи)", content.Content);
        AssertPrintHtmlHasNoGeneratedTimestamp(content.Content);
    }

    [Fact]
    public async Task CashOrder_PrintOutgoing_ReturnsKo2WithoutReceipt()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "РКО-2026-0001",
            Type = CashOrderType.Outgoing,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 1500m,
            Currency = "RUB",
            PayerName = "Основная касса",
            ReceiverName = "Поставщик",
            Basis = "Выдача наличных",
            Account = "Основная касса",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var order = await db.CashOrders.SingleAsync();

        var action = await controller.Print(order.Id, CancellationToken.None);

        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Расходный кассовый ордер", content.Content);
        Assert.Contains("Унифицированная форма № КО-2", content.Content);
        Assert.Contains("0310002", content.Content);
        Assert.Contains("Выдать", content.Content);
        Assert.Contains("Поставщик", content.Content);
        Assert.Contains("1 500.00", content.Content);
        Assert.Contains("Руководитель", content.Content);
        Assert.Contains("Главный бухгалтер", content.Content);
        Assert.Contains("position: absolute; top: 5.55mm; right: -.25mm", content.Content);
        Assert.Contains("position: absolute; top: 32.5mm; left: 35.4mm", content.Content);
        Assert.Contains("position: absolute; top: 27.25mm; right: -.25mm", content.Content);
        Assert.Contains("position: absolute; top: 42.75mm; left: 0", content.Content);
        Assert.Contains(".rko-cashier { top: 142.3mm; grid-template-columns: 18.5mm 40mm 40mm; gap: 5.3mm; }", content.Content);
        Assert.Contains("font-family: \"Cash Order Arial\", Arial, sans-serif", content.Content);
        Assert.Contains(">29</div><span>»</span><div class=\"line\">апреля</div>", content.Content);
        Assert.DoesNotContain("Квитанция к", content.Content);
        AssertPrintHtmlHasNoGeneratedTimestamp(content.Content);
        AssertPrintHtmlUsesSharedDocumentStyle(content.Content);
    }

    [Fact]
    public async Task CashOrder_Print_UsesCompactLayoutForLongValuesAndKeepsCancellationOutsideFlow()
    {
        await using var db = await CreateContextAsync();
        const string longNumber = "ПКО-2026-ИСКЛЮЧИТЕЛЬНО-ДЛИННЫЙ-НОМЕР-000123";
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = longNumber,
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Cancelled,
                Date = new DateTime(2026, 12, 31),
                Amount = 999_999_999_999.99m,
                Currency = "RUB",
                PayerName = "Общество с ограниченной ответственностью Международный центр юридической поддержки и финансового сопровождения",
                Basis = "Оплата юридических услуг по договору оказания комплексной правовой помощи и представительства в нескольких судебных делах",
                Appendix = "Договор, акт выполненных работ, доверенность представителя и кассовый чек",
                CancelledAt = new DateTime(2026, 12, 31, 12, 30, 0, DateTimeKind.Utc),
                CancelledReason = "Документ создан ошибочно",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = longNumber.Replace("ПКО", "РКО", StringComparison.Ordinal),
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Cancelled,
                Date = new DateTime(2026, 12, 31),
                Amount = 888_888_888_888.88m,
                Currency = "RUB",
                ReceiverName = "Александрова-Краснопольская Екатерина Константиновна",
                Basis = "Выдача денежных средств на оплату государственной пошлины и нотариальных услуг",
                CancelledAt = new DateTime(2026, 12, 31, 12, 30, 0, DateTimeKind.Utc),
                CancelledReason = "Документ создан ошибочно",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var incoming = await db.CashOrders.SingleAsync(order => order.Type == CashOrderType.Incoming);
        var outgoing = await db.CashOrders.SingleAsync(order => order.Type == CashOrderType.Outgoing);

        var incomingContent = Assert.IsType<ContentResult>(await controller.Print(incoming.Id, CancellationToken.None));
        var outgoingContent = Assert.IsType<ContentResult>(await controller.Print(outgoing.Id, CancellationToken.None));

        Assert.Contains("<main class=\"ko1 dense-content\">", incomingContent.Content);
        Assert.Contains("class=\"value number-very-compact\"", incomingContent.Content);
        Assert.Contains("class=\"sum amount-compact\"", incomingContent.Content);
        Assert.Contains(".order > .cancelled { position: absolute;", incomingContent.Content);
        Assert.Contains("grid-template-columns: 1fr 20mm", incomingContent.Content);
        Assert.Contains("class=\"value number-very-compact\"", outgoingContent.Content);
        Assert.Contains("class=\"sum amount-compact\"", outgoingContent.Content);
        Assert.Contains(".ko2 > .cancelled { position: absolute;", outgoingContent.Content);
    }

    [Fact]
    public async Task CashOrder_Delete_RemovesDraftOnly()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "ПКО-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Draft,
                Date = new DateTime(2026, 4, 29),
                Amount = 1000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0002",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 29),
                Amount = 2000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var draft = await db.CashOrders.SingleAsync(order => order.Status == CashOrderStatus.Draft);
        var posted = await db.CashOrders.SingleAsync(order => order.Status == CashOrderStatus.Posted);

        var deleted = await controller.Delete(draft.Id, CancellationToken.None);
        var postedDelete = await controller.Delete(posted.Id, CancellationToken.None);

        Assert.IsType<NoContentResult>(deleted);
        var badRequest = Assert.IsType<BadRequestObjectResult>(postedDelete);
        Assert.Contains("черновик", Assert.IsType<string>(badRequest.Value));
        Assert.False(await db.CashOrders.AnyAsync(order => order.Id == draft.Id));
        Assert.True(await db.CashOrders.AnyAsync(order => order.Id == posted.Id));
    }

    [Fact]
    public async Task CashOrder_CashBook_ReturnsPeriodBalancesByDay()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "ПКО-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 1),
                Amount = 10_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0002",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 29),
                Amount = 25_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "РКО-2026-0001",
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 30),
                Amount = 3_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0003",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Cancelled,
                Date = new DateTime(2026, 4, 29),
                Amount = 99_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.GetCashBook(new DateTime(2026, 4, 29), new DateTime(2026, 4, 30), ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var book = Assert.IsType<CashBookResponseDto>(ok.Value);
        Assert.Equal(10_000m, book.OpeningBalance);
        Assert.Equal(25_000m, book.Income);
        Assert.Equal(3_000m, book.Expense);
        Assert.Equal(32_000m, book.ClosingBalance);
        Assert.Equal(1, book.IncomingCount);
        Assert.Equal(1, book.OutgoingCount);
        Assert.Collection(
            book.Days,
            day =>
            {
                Assert.Equal(new DateTime(2026, 4, 29), day.Date);
                Assert.Equal(10_000m, day.OpeningBalance);
                Assert.Equal(35_000m, day.ClosingBalance);
            },
            day =>
            {
                Assert.Equal(new DateTime(2026, 4, 30), day.Date);
                Assert.Equal(35_000m, day.OpeningBalance);
                Assert.Equal(32_000m, day.ClosingBalance);
            });
    }

    [Fact]
    public async Task CashOrder_CashBook_IncludesDaysWithoutOrders()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "ПКО-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 1),
                Amount = 10_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "РКО-2026-0001",
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 3),
                Amount = 3_000m,
                Currency = "RUB",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);

        var action = await controller.GetCashBook(new DateTime(2026, 4, 1), new DateTime(2026, 4, 3), ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var book = Assert.IsType<CashBookResponseDto>(ok.Value);
        Assert.Collection(
            book.Days,
            day =>
            {
                Assert.Equal(new DateTime(2026, 4, 1), day.Date);
                Assert.Equal(0m, day.OpeningBalance);
                Assert.Equal(10_000m, day.Income);
                Assert.Equal(10_000m, day.ClosingBalance);
            },
            day =>
            {
                Assert.Equal(new DateTime(2026, 4, 2), day.Date);
                Assert.Equal(10_000m, day.OpeningBalance);
                Assert.Equal(0m, day.Income);
                Assert.Equal(0m, day.Expense);
                Assert.Equal(10_000m, day.ClosingBalance);
            },
            day =>
            {
                Assert.Equal(new DateTime(2026, 4, 3), day.Date);
                Assert.Equal(10_000m, day.OpeningBalance);
                Assert.Equal(3_000m, day.Expense);
                Assert.Equal(7_000m, day.ClosingBalance);
            });
    }

    [Fact]
    public async Task CashOrder_CashBookAndRegister_FilterByAccount()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "PKO-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 1),
                Amount = 1_000m,
                Currency = "RUB",
                Account = "Cashbox A",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "PKO-2026-0002",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 2),
                Amount = 5_000m,
                Currency = "RUB",
                Account = "Cashbox B",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "RKO-2026-0001",
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 3),
                Amount = 300m,
                Currency = "RUB",
                Account = "Cashbox A",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var bookAction = await controller.GetCashBook(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            accountName: " Cashbox A ",
            ct: CancellationToken.None);
        var bookOk = Assert.IsType<OkObjectResult>(bookAction.Result);
        var book = Assert.IsType<CashBookResponseDto>(bookOk.Value);
        Assert.Equal("Cashbox A", book.AccountName);
        Assert.Equal(1_000m, book.Income);
        Assert.Equal(300m, book.Expense);
        Assert.Equal(700m, book.ClosingBalance);

        var registerAction = await controller.GetRegister(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            type: null,
            status: null,
            search: null,
            page: 1,
            pageSize: 10,
            accountName: "Cashbox A",
            ct: CancellationToken.None);
        var registerOk = Assert.IsType<OkObjectResult>(registerAction.Result);
        var register = Assert.IsType<CashOrderRegisterResponseDto>(registerOk.Value);
        Assert.Equal(2, register.Total);
        Assert.Equal(1_000m, register.IncomingAmount);
        Assert.Equal(300m, register.OutgoingAmount);
        Assert.DoesNotContain(register.Items, item => item.Account == "Cashbox B");

        var printBookAction = await controller.PrintCashBook(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            accountName: "Cashbox A",
            ct: CancellationToken.None);
        Assert.Contains("Cashbox A", Assert.IsType<ContentResult>(printBookAction).Content);

        var printRegisterAction = await controller.PrintRegister(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            type: null,
            status: null,
            search: null,
            accountName: "Cashbox A",
            ct: CancellationToken.None);
        Assert.Contains("Cashbox A", Assert.IsType<ContentResult>(printRegisterAction).Content);
    }

    [Fact]
    public async Task CashOrder_Register_ReturnsPagedRowsAndSummary()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.AddRange(
            new CashOrder
            {
                Number = "ПКО-2026-0001",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 29),
                Amount = 25_000m,
                Currency = "RUB",
                PayerName = "Ахмедова Айтан Рафик Кызы",
                Basis = "Оплата по счёту №33",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "РКО-2026-0001",
                Type = CashOrderType.Outgoing,
                Status = CashOrderStatus.Posted,
                Date = new DateTime(2026, 4, 30),
                Amount = 3_000m,
                Currency = "RUB",
                PayerName = "Касса",
                Basis = "Выдача из кассы",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0002",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Cancelled,
                Date = new DateTime(2026, 4, 30),
                Amount = 1_000m,
                Currency = "RUB",
                PayerName = "Ахмедова Айтан Рафик Кызы",
                Basis = "Ошибочный документ",
                CreatedAt = DateTime.UtcNow,
            },
            new CashOrder
            {
                Number = "ПКО-2026-0003",
                Type = CashOrderType.Incoming,
                Status = CashOrderStatus.Draft,
                Date = new DateTime(2026, 4, 28),
                Amount = 2_000m,
                Currency = "RUB",
                PayerName = "Ахмедова Айтан Рафик Кызы",
                Basis = "Черновик оплаты",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.GetRegister(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            type: null,
            status: null,
            search: "Ахмедова",
            page: 1,
            pageSize: 10,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var register = Assert.IsType<CashOrderRegisterResponseDto>(ok.Value);
        Assert.Equal(3, register.Total);
        Assert.Equal(3, register.IncomingCount);
        Assert.Equal(0, register.OutgoingCount);
        Assert.Equal(1, register.DraftCount);
        Assert.Equal(1, register.PostedCount);
        Assert.Equal(1, register.CancelledCount);
        Assert.Equal(25_000m, register.IncomingAmount);
        Assert.Equal(0m, register.OutgoingAmount);
        Assert.Equal(["ПКО-2026-0002", "ПКО-2026-0001", "ПКО-2026-0003"], register.Items.Select(item => item.Number).ToArray());
    }

    [Fact]
    public async Task CashOrder_PrintCashBook_ReturnsHtml()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.PrintCashBook(new DateTime(2026, 4, 29), new DateTime(2026, 4, 29), ct: CancellationToken.None);

        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Кассовая книга", content.Content);
        Assert.Contains("25", content.Content);
        AssertPrintHtmlHasNoGeneratedTimestamp(content.Content);
        AssertPrintHtmlUsesSharedDocumentStyle(content.Content);
    }

    [Fact]
    public async Task CashOrder_PrintRegister_ReturnsHtml()
    {
        await using var db = await CreateContextAsync();
        db.CashOrders.Add(new CashOrder
        {
            Number = "ПКО-2026-0001",
            Type = CashOrderType.Incoming,
            Status = CashOrderStatus.Posted,
            Date = new DateTime(2026, 4, 29),
            Amount = 25_000m,
            Currency = "RUB",
            PayerName = "Ахмедова Айтан Рафик Кызы",
            Basis = "Оплата по счёту №33",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = await CreateCashOrderAdminControllerAsync(db);
        var action = await controller.PrintRegister(
            from: new DateTime(2026, 4, 29),
            to: new DateTime(2026, 4, 29),
            type: null,
            status: null,
            search: null,
            ct: CancellationToken.None);

        var content = Assert.IsType<ContentResult>(action);
        Assert.Equal("text/html; charset=utf-8", content.ContentType);
        Assert.Contains("Журнал регистрации кассовых документов", content.Content);
        Assert.Contains("ПКО-2026-0001", content.Content);
        Assert.Contains("Ахмедова Айтан Рафик Кызы", content.Content);
        Assert.Contains("Черновиков", content.Content);
        Assert.Contains("thead { display: table-header-group; }", content.Content);
        Assert.Matches(@"tbody\s+tr\s*\{[^}]*break-inside:\s*avoid-page\s*!important;[^}]*page-break-inside:\s*avoid\s*!important;", content.Content);
        Assert.Matches(@"th:nth-child\(8\),\s*td:nth-child\(8\)\s*\{[^}]*width:\s*29%;", content.Content);
        AssertPrintHtmlHasNoGeneratedTimestamp(content.Content);
        AssertPrintHtmlUsesSharedDocumentStyle(content.Content);
    }

    [Fact]
    public async Task ImportBankStatement_CreatesBankFactOperationsAndSkipsDuplicates()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateBankImportControllerAsync(db));
        var file = CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n" +
            "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n" +
            "30.04.2026;-1200;Поставщик;Комиссия банка;102\n",
            "statement.csv");

        var action = await controller.ImportBankStatement(file, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(3, result.RowsRead);
        Assert.Equal(2, result.Created);
        Assert.Equal(1, result.Skipped);
        Assert.NotNull(result.BatchId);
        Assert.Equal(2, result.Operations.Count);
        Assert.All(result.Operations, operation => Assert.Equal("RUB", operation.Currency));

        var operations = await db.MoneyOperations.OrderBy(item => item.Date).ToListAsync();
        Assert.Collection(
            operations,
            income =>
            {
                Assert.Equal(MoneyOperationSource.Bank, income.Source);
                Assert.Equal(MoneyOperationDirection.Income, income.Direction);
                Assert.Equal(25_000m, income.Amount);
                Assert.Equal("Ахмедова Айтан Рафик Кызы", income.CounterpartyName);
                Assert.Equal("101", income.PaymentOrderNumber);
            },
            expense =>
            {
                Assert.Equal(MoneyOperationDirection.Expense, expense.Direction);
                Assert.Equal(1_200m, expense.Amount);
                Assert.Equal("Поставщик", expense.CounterpartyName);
            });

        var batch = await db.BankStatementImportBatches
            .Include(item => item.Rows)
            .SingleAsync(item => item.Id == result.BatchId);
        Assert.Equal("statement.csv", batch.FileName);
        Assert.Equal(BankStatementImportBatchStatus.Applied, batch.Status);
        Assert.Equal(3, batch.RowsRead);
        Assert.Equal(2, batch.CreatedRows);
        Assert.Equal(1, batch.SkippedRows);
        Assert.Equal(3, batch.Rows.Count);
        Assert.Equal(2, batch.Rows.Count(item => item.Status == BankStatementImportRowStatus.Created));
        Assert.Equal(1, batch.Rows.Count(item => item.Status == BankStatementImportRowStatus.ClarificationRequired));
        Assert.Null(batch.Rows.Single(item => item.Status == BankStatementImportRowStatus.ClarificationRequired).MoneyOperationId);
        Assert.All(operations, operation => Assert.Equal(batch.Id, operation.BankStatementImportBatchId));

        var duplicateAction = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);
        var duplicateOk = Assert.IsType<OkObjectResult>(duplicateAction.Result);
        var duplicateResult = Assert.IsType<BankStatementImportResultDto>(duplicateOk.Value);
        Assert.Equal(0, duplicateResult.Created);
        Assert.Equal(1, duplicateResult.Skipped);
    }

    [Fact]
    public async Task ImportBankStatement_ReturnsCurrencyOfForeignAccountWithoutAutoMatchingInvoice()
    {
        await using var db = await CreateContextAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var account = await db.MoneyAccounts.SingleAsync();
        account.Currency = "USD";
        var invoice = new Invoice { Number = "33", Date = new DateTime(2026, 4, 20) };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            SellerCompanyId = account.CompanyId,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 123m,
            PaidAmount = 0m,
            Date = invoice.Date
        });
        await db.SaveChangesAsync();
        var action = await controller.ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n29.04.2026;123;Синтетический клиент;Оплата по счёту №33;101\n", "statement.csv"), CancellationToken.None);
        var result = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        var created = Assert.Single(result.Operations);
        Assert.Equal("USD", created.Currency);
        Assert.Null((await db.MoneyOperations.SingleAsync()).LinkedInvoiceId);
        Assert.Equal(0m, (await db.Payments.SingleAsync()).PaidAmount);
    }

    [Fact]
    public async Task BankStatementAutoImportRun_ImportsFilesFromConfiguredFolder()
    {
        var folderPath = Path.Combine(Path.GetTempPath(), $"payplanner-auto-import-{Guid.NewGuid():N}");
        Directory.CreateDirectory(folderPath);
        try
        {
            await using var db = await CreateContextAsync();
            var role = new Role
            {
                Name = "Auto import role",
                Description = "Role for auto import test",
                CreatedAt = DateTime.UtcNow,
            };
            var user = new User
            {
                Email = "auto-import@example.test",
                PasswordHash = "hash",
                FullName = "Auto Import User",
                IsApproved = true,
                Role = role,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            };
            db.UserSettings.Add(new UserSetting
            {
                User = user,
                Key = "money.bankStatement.autoImport",
                Value = $$"""
                {"enabled":true,"folderPath":"{{folderPath.Replace("\\", "\\\\")}}","fileMask":"*.csv","lastCheckedAt":null}
                """,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
            });
            await db.SaveChangesAsync();

            await File.WriteAllTextAsync(
                Path.Combine(folderPath, "statement.csv"),
                "Дата;Сумма;Счёт;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;40702810900000000001;Client;Invoice 33;101\n",
                Encoding.UTF8);
            await File.WriteAllTextAsync(Path.Combine(folderPath, "ignore.pdf"), "ignored", Encoding.UTF8);

            var controller = await CreateBankImportControllerAsync(db, user.Id);
            var account = await db.MoneyAccounts.SingleAsync();
            account.Name = "Main bank";
            account.BankAccountNumber = "40702810900000000001";
            await db.SaveChangesAsync();

            var action = await controller.RunBankStatementAutoImport(CancellationToken.None, companyId: account.CompanyId, moneyAccountId: account.Id);

            var ok = Assert.IsType<OkObjectResult>(action.Result);
            var result = Assert.IsType<BankStatementAutoImportRunResultDto>(ok.Value);
            Assert.True(result.Enabled);
            Assert.Equal(1, result.FilesFound);
            Assert.Equal(1, result.FilesImported);
            Assert.Equal(1, result.RowsRead);
            Assert.Equal(1, result.Created);
            Assert.Empty(result.Errors);
            var file = Assert.Single(result.Files);
            Assert.Equal("statement.csv", file.FileName);
            Assert.NotNull(file.BatchId);

            var operation = await db.MoneyOperations.SingleAsync();
            Assert.Equal(MoneyOperationSource.Bank, operation.Source);
            Assert.Equal("Main bank", operation.AccountName);
            Assert.Equal(25_000m, operation.Amount);

            var savedSetting = await db.UserSettings.SingleAsync(item =>
                item.UserId == user.Id && item.Key == "money.bankStatement.autoImport");
            Assert.Contains("lastCheckedAt", savedSetting.Value);
        }
        finally
        {
            Directory.Delete(folderPath, recursive: true);
        }
    }

    [Fact]
    public async Task RollbackBankStatementImport_RemovesCreatedOperationsAndMarksRows()
    {
        await using var db = await CreateContextAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var importAction = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);
        var importOk = Assert.IsType<OkObjectResult>(importAction.Result);
        var importResult = Assert.IsType<BankStatementImportResultDto>(importOk.Value);
        Assert.NotNull(importResult.BatchId);

        var rollbackAction = await controller.RollbackBankStatementImport(importResult.BatchId.Value, CancellationToken.None);

        var rollbackOk = Assert.IsType<OkObjectResult>(rollbackAction.Result);
        var rollbackResult = Assert.IsType<BankStatementImportRollbackResultDto>(rollbackOk.Value);
        Assert.Equal(BankStatementImportBatchStatus.RolledBack, rollbackResult.Status);
        Assert.Equal(1, rollbackResult.DeletedOperations);
        Assert.Equal(0, rollbackResult.SkippedRows);
        Assert.Empty(await db.MoneyOperations.ToListAsync());

        var batch = await db.BankStatementImportBatches.Include(item => item.Rows).SingleAsync();
        Assert.Equal(BankStatementImportBatchStatus.RolledBack, batch.Status);
        Assert.Equal(1, batch.RollbackRows);
        var row = Assert.Single(batch.Rows);
        Assert.Equal(BankStatementImportRowStatus.RolledBack, row.Status);
        Assert.NotNull(row.RolledBackAt);
    }

    [Fact]
    public async Task ReprocessBankStatementImport_RecreatesRolledBackRows()
    {
        await using var db = await CreateContextAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var importAction = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);
        var importOk = Assert.IsType<OkObjectResult>(importAction.Result);
        var importResult = Assert.IsType<BankStatementImportResultDto>(importOk.Value);

        await controller.RollbackBankStatementImport(importResult.BatchId!.Value, CancellationToken.None);

        var reprocessAction = await controller.ReprocessBankStatementImport(importResult.BatchId.Value, CancellationToken.None);

        var reprocessOk = Assert.IsType<OkObjectResult>(reprocessAction.Result);
        var reprocessResult = Assert.IsType<BankStatementImportResultDto>(reprocessOk.Value);
        Assert.NotEqual(importResult.BatchId, reprocessResult.BatchId);
        Assert.Equal(1, reprocessResult.RowsRead);
        Assert.Equal(1, reprocessResult.Created);
        Assert.Equal(0, reprocessResult.Skipped);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal("Ахмедова Айтан Рафик Кызы", operation.CounterpartyName);

        var batches = await db.BankStatementImportBatches
            .Include(batch => batch.Rows)
            .OrderBy(batch => batch.Id)
            .ToListAsync();
        Assert.Equal(2, batches.Count);
        Assert.Equal(BankStatementImportBatchStatus.RolledBack, batches[0].Status);
        Assert.Equal(BankStatementImportBatchStatus.Applied, batches[1].Status);
        Assert.Equal(BankStatementImportRowStatus.Created, Assert.Single(batches[1].Rows).Status);
    }

    [Fact]
    public async Task RollbackBankStatementImport_SkipsMatchedOperations()
    {
        await using var db = await CreateContextAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var importAction = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);
        var importOk = Assert.IsType<OkObjectResult>(importAction.Result);
        var importResult = Assert.IsType<BankStatementImportResultDto>(importOk.Value);
        var operation = await db.MoneyOperations.SingleAsync();
        operation.MatchStatus = MoneyOperationMatchStatus.Matched;
        await db.SaveChangesAsync();

        var rollbackAction = await controller.RollbackBankStatementImport(importResult.BatchId!.Value, CancellationToken.None);

        var rollbackOk = Assert.IsType<OkObjectResult>(rollbackAction.Result);
        var rollbackResult = Assert.IsType<BankStatementImportRollbackResultDto>(rollbackOk.Value);
        Assert.Equal(BankStatementImportBatchStatus.RollbackBlocked, rollbackResult.Status);
        Assert.Equal(0, rollbackResult.DeletedOperations);
        Assert.Equal(1, rollbackResult.SkippedRows);
        Assert.Single(await db.MoneyOperations.ToListAsync());

        var row = await db.BankStatementImportRows.SingleAsync();
        Assert.Equal(BankStatementImportRowStatus.RollbackSkipped, row.Status);
        Assert.Contains("сверена", row.Message);
    }

    [Fact]
    public async Task ImportBankStatement_AutoMatchesSingleInvoiceByNumberInPurpose()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(invoice.Id, operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal("33", operation.PaidInvoiceNumber);
        Assert.Contains("Автоматически сверено", operation.MatchComment);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Completed, payment.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, payment.InvoiceWorkflowStatus);
        Assert.Equal(25_000m, payment.PaidAmount);
        Assert.True(payment.IsPaid);
        Assert.Contains("Деньги", payment.SystemNotes);

        var row = await db.BankStatementImportRows.SingleAsync();
        Assert.Equal(BankStatementImportRowStatus.Created, row.Status);
        Assert.Contains("Автоматически сверено", row.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImportBankStatement_KeepsLateReceiptUnallocatedEvenWhenAnotherInvoiceHasTheSameAmount(bool postgres)
    {
        await using var database = await CreateModelDatabaseAsync(postgres);
        var db = database.Db;
        var date = new DateTime(2026, 4, 29);
        var client = new Client { Name = "Синтетический плательщик", IsActive = true };
        var contract = new Contract { Number = "SYN-STORNO-IMPORT", Date = date, Status = ContractStatus.Concluded };
        db.AddRange(client, contract);
        await db.SaveChangesAsync();
        var document = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        document.ClientCase.ClientId = client.Id;
        await db.SaveChangesAsync();
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date,
            ConfirmationCaseId = document.ClientCaseId,
            ConfirmationDocumentId = document.Id,
            ConfirmationDocumentVersion = document.Version,
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        };
        var closed = Header("32", 12_000m, 4_000m);
        var open = Header("33", 8_000m, 0m);
        open.ContractId = null;
        db.AddRange(draft, closed, open);
        await db.SaveChangesAsync();
        db.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = closed.InvoiceId!.Value,
            InvoicePaymentId = closed.Id,
            TerminationProcessId = draft.Id,
            BasisDocumentId = document.Id,
            BasisDocumentVersion = document.Version,
            EffectiveDate = date,
            Reason = "Расторжение",
            ActorUserId = 1,
            PostedAtUtc = DateTime.SpecifyKind(date.AddHours(10), DateTimeKind.Utc),
            Lines = [new InvoiceAccrualReversalLine
            {
                SourcePaymentId = closed.Id, OriginalAccrualMinor = 1_200_000, RecordedPaymentsMinor = 400_000, AdjustmentMinor = -800_000,
            }],
        });
        await db.SaveChangesAsync();
        const string ownAccount = "40702810900000000001";
        const string payerAccount = "40817810000000000001";
        const string header = "Дата;Сумма;Контрагент;Назначение;Номер;Счёт плательщика;Счёт получателя\n";
        var controller = await CreateBankImportControllerAsync(db, selectedBankAccountNumber: ownAccount);

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                header +
                $"30.04.2026;8000;Синтетический плательщик;Оплата по счету №32;101;{payerAccount};{ownAccount}\n" +
                $"30.04.2026;8000;Синтетический плательщик;Поступление от клиента;102;{payerAccount};{ownAccount}\n" +
                $"30.04.2026;8000;Синтетический плательщик;Оплата по счету №33;103;{payerAccount};{ownAccount}\n" +
                $"30.04.2026;8000;Синтетический плательщик;Оплата по договору №32;104;{payerAccount};{ownAccount}\n" +
                $"29.04.2026;8000;Синтетический плательщик;Оплата по счету №32;105;{payerAccount};{ownAccount}\n",
                "late-receipt.csv"), CancellationToken.None);
        var report = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(5, report.Created);
        var operations = await db.MoneyOperations.AsNoTracking().OrderBy(item => item.PaymentOrderNumber).ToArrayAsync();
        Assert.Equal(5, operations.Length);
        Assert.All(new[] { operations[0], operations[1], operations[3], operations[4] }, late =>
        {
            Assert.Equal(8_000m, late.Amount);
            Assert.Null(late.LinkedInvoiceId);
            Assert.True(late.IsAdvancePayment);
            Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, late.MatchStatus);
            Assert.Contains("проведено сторно", late.MatchComment);
        });
        Assert.Equal(open.InvoiceId, operations[2].LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operations[2].MatchStatus);
        Assert.Equal(4_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == closed.Id)).PaidAmount);
        Assert.Equal(8_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == open.Id)).PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());
        var lateRow = await db.BankStatementImportRows.AsNoTracking().SingleAsync(item => item.MoneyOperationId == operations[0].Id);
        Assert.Equal(BankStatementImportRowStatus.Created, lateRow.Status);
        Assert.Contains("проведено сторно", lateRow.Message);
        var selection = await controller.GetInvoiceCandidates(operations[0].Id, default, search: "32");
        var visibleOptions = Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(
            Assert.IsType<OkObjectResult>(selection.Result).Value);
        Assert.DoesNotContain(visibleOptions, candidate => candidate.InvoiceId == closed.InvoiceId);

        var reviews = await db.BankLateInvoiceReceipts.AsNoTracking().OrderBy(item => item.MoneyOperationId).ToArrayAsync();
        Assert.Equal(4, reviews.Length);
        Assert.Equal(closed.InvoiceId, Assert.Single(reviews, row => row.MoneyOperationId == operations[0].Id).InvoiceId);
        Assert.Null(Assert.Single(reviews, row => row.MoneyOperationId == operations[1].Id).InvoiceId);
        Assert.Null(Assert.Single(reviews, row => row.MoneyOperationId == operations[3].Id).InvoiceId);
        Assert.Equal(closed.InvoiceId, Assert.Single(reviews, row => row.MoneyOperationId == operations[4].Id).InvoiceId);

        var actor = await db.Users.SingleAsync(item => item.Email == "bank-import-case@example.test");
        var reason = new MoneyOperationsController.RequestLateReceiptRefund("Вернуть оплату по закрытому счёту");
        Assert.IsType<ForbidResult>(await controller.RequestRefundForLateReceipt(operations[0].Id, reason, default));
        db.RolePermissions.AddRange(new[] { RolePermissionCatalog.AccrualReversals, RolePermissionCatalog.Tasks }
            .Select(section => new RolePermission
            {
                RoleId = actor.RoleId,
                Section = section,
                CanView = true,
                CanCreate = true,
                CanEdit = section == RolePermissionCatalog.Tasks,
                ViewScope = DataVisibilityScope.All,
            }));
        await db.SaveChangesAsync();
        Assert.IsType<BadRequestObjectResult>(await controller.RequestRefundForLateReceipt(operations[0].Id, new(" "), default));
        Assert.IsType<BadRequestObjectResult>(await controller.RequestRefundForLateReceipt(operations[1].Id, reason, default));
        var sameDay = Assert.IsType<BadRequestObjectResult>(await controller.RequestRefundForLateReceipt(operations[4].Id, reason, default));
        Assert.Contains("По дате выписки", Assert.IsType<string>(sameDay.Value));
        Assert.IsType<NotFoundResult>(await controller.RequestRefundForLateReceipt(operations[2].Id, reason, default));
        Assert.IsType<BadRequestObjectResult>(await controller.Ignore(operations[0].Id, default));
        Assert.IsType<BadRequestObjectResult>(await controller.LinkInvoice(operations[0].Id, new() { InvoiceId = open.InvoiceId!.Value }, default));
        Assert.IsType<BadRequestObjectResult>(await controller.Update(operations[0].Id, operations[0], default));
        Assert.Empty(await db.TaskJournalItems.ToArrayAsync());

        var first = Assert.IsType<MoneyOperationsController.LateReceiptRefundResult>(Assert.IsType<OkObjectResult>(
            await controller.RequestRefundForLateReceipt(operations[0].Id, reason, default)).Value);
        var retry = Assert.IsType<MoneyOperationsController.LateReceiptRefundResult>(Assert.IsType<OkObjectResult>(
            await controller.RequestRefundForLateReceipt(operations[0].Id, reason, default)).Value);
        Assert.False(first.AlreadyRequested);
        Assert.True(retry.AlreadyRequested);
        var task = await db.TaskJournalItems.SingleAsync();
        Assert.Equal(actor.Id, task.AssigneeUserId);
        Assert.Equal(TaskClientBillingClassification.Internal, task.ClientBillingClassification);
        var actorZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actor.Id);
        WorkingDayAssertions.DueAfter(task.CreatedAt, task.DueAt, 1, actorZone);
        Assert.Contains("счёт № 32", task.Description);
        Assert.Contains(reason.Reason!, task.Description);
        Assert.Equal(task.Id, (await db.BankLateInvoiceReceipts.SingleAsync(item => item.MoneyOperationId == operations[0].Id)).RefundTaskId);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "LATE_RECEIPT_REFUND_REQUESTED").ToArrayAsync());

        var page = await controller.GetPaged(null, null, MoneyOperationSource.Bank, null, null);
        var pageModel = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(page.Result).Value);
        var bankItem = Assert.Single(pageModel.Items, item => item.Id == operations[0].Id);
        Assert.True(bankItem.IsLateInvoiceReceipt);
        Assert.True(bankItem.HasLateReceiptInvoice);
        Assert.True(bankItem.LateReceiptRefundRequested);
        Assert.Null(bankItem.LinkedInvoiceId);

        var rollback = Assert.IsType<BankStatementImportRollbackResultDto>(Assert.IsType<OkObjectResult>(
            (await controller.RollbackBankStatementImport(report.BatchId!.Value, default)).Result).Value);
        Assert.Equal(3, rollback.DeletedOperations);
        Assert.Equal(2, rollback.SkippedRows);
        var preserved = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == operations[0].Id);
        Assert.Equal(8_000m, preserved.Amount);
        Assert.Null(preserved.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, preserved.MatchStatus);
        Assert.False(await db.MoneyOperations.AnyAsync(item => item.Direction == MoneyOperationDirection.Expense));
        Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());

        var refundReference = $"PP-REFUND-{preserved.Id}";
        Assert.Equal(refundReference, bankItem.LateReceiptRefundReference);
        Assert.Contains(refundReference, task.Description);
        Assert.NotNull((await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync(item => item.MoneyOperationId == preserved.Id)).CounterpartyAccountKey);
        var debitDate = task.CreatedAt.ToString("dd.MM.yyyy", System.Globalization.CultureInfo.InvariantCulture);

        var candidates = await ImportFileAsync("review-refund.csv",
            Debit("-7999", refundReference, "106", payerAccount),
            Debit("-8000", $"{refundReference} {refundReference}", "107", payerAccount));
        Assert.All(candidates.Operations, item => Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, item.MatchStatus));
        Assert.False(await db.BankLateInvoiceReceipts.AnyAsync(item => item.RefundBankOperationId.HasValue));
        Assert.Single(await db.TaskJournalItems.ToArrayAsync());

        var debitLine = Debit("-8000", refundReference, "108", payerAccount);
        var debitBatch = await ImportFileAsync("refund.csv", debitLine);
        var debitId = Assert.Single(debitBatch.Operations).Id;
        var debit = await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == debitId);
        Assert.Equal(MoneyOperationDirection.Expense, debit.Direction);
        Assert.Equal(8_000m, debit.Amount);
        Assert.Equal("Возврат клиенту", debit.CategoryName);
        Assert.Equal(MoneyOperationMatchStatus.Matched, debit.MatchStatus);
        Assert.Null(debit.LinkedInvoiceId);
        Assert.Equal(debitId, (await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync(item => item.MoneyOperationId == preserved.Id)).RefundBankOperationId);
        var replay = await ImportFileAsync("refund.csv", debitLine);
        Assert.Equal(debitBatch.BatchId, replay.BatchId);
        Assert.Equal(debitId, Assert.Single(replay.Operations).Id);
        Assert.Equal(3, await db.MoneyOperations.CountAsync(item => item.Direction == MoneyOperationDirection.Expense));
        var confirmation = await db.ObjectAuditEvents.SingleAsync(item => item.Action == "LATE_RECEIPT_REFUND_CONFIRMED");
        using var confirmationMetadata = System.Text.Json.JsonDocument.Parse(confirmation.MetadataJson!);
        var followUp = await db.TaskJournalItems.AsNoTracking()
            .SingleAsync(item => item.Id == confirmationMetadata.RootElement.GetProperty("FollowUpTaskId").GetInt32());
        Assert.NotEqual(task.Id, followUp.Id);
        Assert.Equal(actor.Id, followUp.AssigneeUserId);
        Assert.Equal(actor.Id, followUp.AuthorUserId);
        Assert.Equal("Подготовить итоговый акт сверки после возврата", followUp.Title);
        Assert.Equal(TaskClientBillingClassification.Internal, followUp.ClientBillingClassification);
        Assert.Equal("control", followUp.Type);
        Assert.Contains($"№ {debitId}", followUp.Description);
        Assert.Equal("""["atDue"]""", followUp.RemindersJson);
        WorkingDayAssertions.DueAfter(followUp.CreatedAt, followUp.DueAt, 1, actorZone);
        Assert.Equal(2, await db.TaskJournalItems.CountAsync());
        Assert.IsType<BadRequestObjectResult>(await controller.Ignore(debitId, default));
        var debitRollback = Assert.IsType<BankStatementImportRollbackResultDto>(Assert.IsType<OkObjectResult>(
            (await controller.RollbackBankStatementImport(debitBatch.BatchId!.Value, default)).Result).Value);
        Assert.Equal(0, debitRollback.DeletedOperations);
        Assert.Equal(1, debitRollback.SkippedRows);
        var debitDetail = Assert.IsType<MoneyOperation>(Assert.IsType<OkObjectResult>(await controller.GetById(debitId, default)).Value);
        Assert.True(debitDetail.IsLateReceiptRefundDebit);
        var updatedPage = await controller.GetPaged(null, null, MoneyOperationSource.Bank, null, null);
        var updatedItems = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(updatedPage.Result).Value).Items;
        Assert.True(Assert.Single(updatedItems, item => item.Id == preserved.Id).LateReceiptRefundConfirmed);
        Assert.True(Assert.Single(updatedItems, item => item.Id == debitId).IsLateReceiptRefundDebit);

        var companyId = (await db.MoneyAccounts.AsNoTracking().SingleAsync(item => item.Id == debit.MoneyAccountId)).CompanyId!.Value;
        var clients = new ClientsController(db, null!, new FormRequirementsService(db)) { ControllerContext = controller.ControllerContext };
        Assert.IsType<ForbidResult>((await clients.GetReconciliationLateReceipts(client.Id, companyId)).Result);
        db.RolePermissions.Add(new RolePermission
        {
            RoleId = actor.RoleId,
            Section = RolePermissionCatalog.Clients,
            CanView = true,
            CanEdit = true,
            ViewScope = DataVisibilityScope.All,
        });
        await db.SaveChangesAsync();
        var proof = await clients.GetReconciliationLateReceipts(client.Id, companyId);
        var proofPage = Assert.IsType<PagedResponse<ClientReconciliationLateReceipt>>(Assert.IsType<OkObjectResult>(proof.Result).Value);
        var verified = Assert.Single(proofPage.Items);
        Assert.Equal(preserved.Id, verified.Id);
        Assert.Equal(debitId, verified.RefundId);
        Assert.Equal(new DateOnly(2026, 4, 30), verified.ReceiptDate);
        Assert.Equal(DateOnly.FromDateTime(debit.Date), verified.RefundDate);
        Assert.Equal(8_000m, verified.Amount);
        Assert.Equal(contract.Id, verified.ContractId);
        Assert.Equal(document.ClientCaseId, verified.CaseId);

        var actDate = DateOnly.FromDateTime(date);
        var reviewed = new SaveClientReconciliationVersion(companyId, contract.Id, preserved.Id, debitId,
            actDate, verified.RefundDate!.Value, 0m, true,
            [
                new(actDate, "invoice", closed.Id, "32", "Счёт", 12_000m, 0m),
                new(actDate, "payment", closed.Id, "32", "Учтённая оплата", 0m, 4_000m),
                new(actDate, "reversal", closed.Id, "32", "Сторно", -8_000m, 0m),
                new(verified.ReceiptDate, "bankReceipt", preserved.Id, "101", "Поступление", 0m, 8_000m),
                new(verified.RefundDate.Value, "bankRefund", debitId, "108", "По выписке", 8_000m, 0m),
            ]);
        var pdf = new RecordingReconciliationPdf();
        Assert.IsType<ForbidResult>((await clients.SaveReconciliationVersion(client.Id, reviewed, pdf, default)).Result);
        db.RolePermissions.AddRange(new[] { RolePermissionCatalog.Acts, RolePermissionCatalog.Contracts }.Select(section =>
            new RolePermission { RoleId = actor.RoleId, Section = section, CanView = true, CanEdit = true, ViewScope = DataVisibilityScope.All }));
        await db.SaveChangesAsync();
        Assert.IsType<BadRequestObjectResult>((await clients.SaveReconciliationVersion(client.Id, reviewed with { Reviewed = false }, pdf, default)).Result);
        var wrongRows = reviewed.Rows.Select(row => row.SourceKind == "bankReceipt" ? row with { Credit = 7_900m }
            : row.SourceKind == "bankRefund" ? row with { Debit = 7_900m } : row).ToArray();
        Assert.IsType<ConflictObjectResult>((await clients.SaveReconciliationVersion(client.Id, reviewed with { Rows = wrongRows }, pdf, default)).Result);
        Assert.Empty(pdf.Rendered);
        var archivedResult = await clients.SaveReconciliationVersion(client.Id, reviewed, pdf, default);
        var archived = Assert.IsType<ClientReconciliationVersionDto>(Assert.IsType<OkObjectResult>(archivedResult.Result).Value);
        var identical = await clients.SaveReconciliationVersion(client.Id, reviewed, pdf, default);
        Assert.Equal(archived.Id, Assert.IsType<ClientReconciliationVersionDto>(Assert.IsType<OkObjectResult>(identical.Result).Value).Id);
        Assert.Contains("Расчёты завершены", Assert.Single(pdf.Rendered));
        await db.Clients.Where(item => item.Id == client.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Name, "Новое имя в карточке"));
        var savedVersions = await clients.GetReconciliationVersions(client.Id, companyId, contract.Id, default);
        Assert.Equal(archived.Id, Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<ClientReconciliationVersionDto>>(
            Assert.IsType<OkObjectResult>(savedVersions.Result).Value)).Id);
        var savedPdf = Assert.IsType<FileContentResult>(await clients.DownloadReconciliationVersion(client.Id, archived.Id, companyId, contract.Id, default));
        Assert.Equal(RecordingReconciliationPdf.Bytes, savedPdf.FileContents);
        Assert.Single(pdf.Rendered);
        Assert.IsType<ForbidResult>(await clients.DownloadReconciliationVersion(client.Id, archived.Id, companyId + 2000, contract.Id, default));
        Assert.Single(await db.ClientReconciliationVersions.AsNoTracking().ToArrayAsync());
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "RECONCILIATION_VERSION_SAVED").ToArrayAsync());
        await VerifyReconciliationEmailAsync(db, clients, client.Id, actor.RoleId, archived, reviewed, pdf);
        await VerifyReconciliationSignatureAsync(db, clients, client.Id, actor.Id, companyId, archived, document);

        var otherReceiptBatch = await ImportFileAsync("second-receipt.csv",
            $"01.05.2026;8200;Синтетический плательщик;Оплата по счету №32;109;{payerAccount};{ownAccount}\n");
        var otherReceiptId = Assert.Single(otherReceiptBatch.Operations).Id;
        Assert.IsType<ConflictObjectResult>((await clients.SaveReconciliationVersion(client.Id, reviewed, pdf, default)).Result);
        Assert.IsType<OkObjectResult>(await controller.RequestRefundForLateReceipt(otherReceiptId, reason, default));
        var otherReference = $"PP-REFUND-{otherReceiptId}";
        var wrongAccount = await ImportFileAsync("wrong-payee-account.csv", Debit("-8200", otherReference, "110", "40817810000000000002"));
        var wrongDebit = Assert.Single(wrongAccount.Operations);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, wrongDebit.MatchStatus);
        await db.MoneyOperations.Where(item => item.Id == wrongDebit.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Purpose, "Уточнение бухгалтера"));
        var laterAttempt = await ImportFileAsync("still-ambiguous.csv", Debit("-8200", otherReference, "113", payerAccount));
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(laterAttempt.Operations).MatchStatus);
        var freshReceipt = await ImportFileAsync("third-receipt.csv",
            $"02.05.2026;8300;Синтетический плательщик;Оплата по счету №32;114;{payerAccount};{ownAccount}\n");
        var freshReceiptId = Assert.Single(freshReceipt.Operations).Id;
        Assert.IsType<OkObjectResult>(await controller.RequestRefundForLateReceipt(freshReceiptId, reason, default));
        var freshReference = $"PP-REFUND-{freshReceiptId}";
        var duplicateAttempts = await ImportFileAsync("several-refunds.csv",
            Debit("-8300", freshReference, "111", payerAccount),
            Debit("-8300", freshReference, "112", payerAccount));
        Assert.Equal(2, duplicateAttempts.Operations.Count);
        Assert.All(duplicateAttempts.Operations, item => Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, item.MatchStatus));
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "LATE_RECEIPT_REFUND_CONFIRMED").ToArrayAsync());
        Assert.Null((await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync(item => item.MoneyOperationId == otherReceiptId)).RefundBankOperationId);
        Assert.Null((await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync(item => item.MoneyOperationId == freshReceiptId)).RefundBankOperationId);
        Assert.Equal(6, await db.TaskJournalItems.CountAsync());
        var suspendedOwnerReceipt = await ImportFileAsync("fourth-receipt.csv",
            $"03.05.2026;8400;Синтетический плательщик;Оплата по счету №32;115;{payerAccount};{ownAccount}\n");
        var suspendedOwnerReceiptId = Assert.Single(suspendedOwnerReceipt.Operations).Id;
        Assert.IsType<OkObjectResult>(await controller.RequestRefundForLateReceipt(suspendedOwnerReceiptId, reason, default));
        await db.RolePermissions.Where(permission => permission.RoleId == actor.RoleId && permission.Section == RolePermissionCatalog.Tasks)
            .ExecuteUpdateAsync(setters => setters.SetProperty(permission => permission.CanEdit, false));
        var suspendedOwnerDebit = await ImportFileAsync("refund-without-eligible-owner.csv",
            Debit("-8400", $"PP-REFUND-{suspendedOwnerReceiptId}", "116", payerAccount));
        Assert.Equal(MoneyOperationMatchStatus.Matched, Assert.Single(suspendedOwnerDebit.Operations).MatchStatus);
        var suspendedOwnerConfirmation = await db.ObjectAuditEvents.SingleAsync(
            item => item.Action == "LATE_RECEIPT_REFUND_CONFIRMED" && item.ObjectId == suspendedOwnerReceiptId);
        Assert.Contains("нет ответственного с доступом", suspendedOwnerConfirmation.Description);
        Assert.Equal(7, await db.TaskJournalItems.CountAsync());
        Assert.Equal(4_000m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == closed.Id)).PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());

        string Debit(string amount, string reference, string number, string recipient)
            => $"{debitDate};{amount};СИНТЕТИЧЕСКИЙ ПЛАТЕЛЬЩИК;Возврат клиенту по счету №32 {reference};{number};{ownAccount};{recipient}\n";

        async Task<BankStatementImportResultDto> ImportFileAsync(string fileName, params string[] lines)
            => Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>((await controller.ImportBankStatement(
                CreateFormFile(header + string.Concat(lines), fileName), default)).Result).Value);

        Payment Header(string number, decimal amount, decimal paid) => new()
        {
            Invoice = new Invoice { Number = number, Date = date },
            Client = client,
            Account = number,
            Date = date,
            ContractId = contract.Id,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = paid == 0m ? PaymentStatus.Pending : PaymentStatus.Processing,
            Amount = amount,
            PaidAmount = paid,
        };
    }

    private sealed class RecordingReconciliationPdf : IInvoiceDocumentPdfService
    {
        public static readonly byte[] Bytes = "%PDF-1.4 test fixture"u8.ToArray();
        public List<string> Rendered { get; } = [];

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Rendered.Add(html);
            return Task.FromResult(Bytes);
        }
    }

    private static async Task VerifyReconciliationEmailAsync(PaymentContext db, ClientsController clients, int clientId, int roleId,
        ClientReconciliationVersionDto archived, SaveClientReconciliationVersion reviewed, RecordingReconciliationPdf pdf)
    {
        const string oldEmail = "reconciliation-before@example.test";
        const string currentEmail = "reconciliation-client@example.test";
        var companyId = reviewed.CompanyId;
        var contractId = archived.ContractId;
        var sender = new RecordingReconciliationEmail();
        var request = new SendClientReconciliationEmail(companyId, contractId, Guid.NewGuid(), oldEmail);
        Assert.IsType<ForbidResult>((await clients.SendReconciliationEmail(clientId, archived.Id, request, sender, default)).Result);
        Assert.IsType<ForbidResult>((await clients.GetReconciliationEmailPreview(clientId, archived.Id, companyId, contractId, default)).Result);
        await db.RolePermissions.Where(item => item.RoleId == roleId && item.Section == RolePermissionCatalog.Acts)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.CanExport, true));
        Assert.IsType<BadRequestObjectResult>((await clients.GetReconciliationEmailPreview(clientId, archived.Id, companyId, contractId, default)).Result);
        var client = db.Clients.Where(item => item.Id == clientId);
        await client.ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Email, oldEmail));
        var preview = await clients.GetReconciliationEmailPreview(clientId, archived.Id, companyId, contractId, default);
        Assert.Equal(oldEmail, Assert.IsType<ClientReconciliationEmailPreviewDto>(Assert.IsType<OkObjectResult>(preview.Result).Value).Recipient);
        await client.ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Email, currentEmail));
        Assert.IsType<ConflictObjectResult>((await clients.SendReconciliationEmail(clientId, archived.Id, request, sender, default)).Result);
        Assert.Empty(sender.Calls);

        request = request with { Recipient = currentEmail };
        var unavailable = await SendAsync(archived.Id, request);
        Assert.Equal(ClientReconciliationEmailDelivery.Unavailable, unavailable.State);
        Assert.Equal(unavailable, await SendAsync(archived.Id, request));
        Assert.Single(sender.Calls);
        var retryPreview = await clients.GetReconciliationEmailPreview(clientId, archived.Id, companyId, contractId, default);
        Assert.Equal(request.AttemptId, Assert.IsType<ClientReconciliationEmailPreviewDto>(
            Assert.IsType<OkObjectResult>(retryPreview.Result).Value).PreviousAttemptId);
        var secondAttempt = request with { AttemptId = Guid.NewGuid(), PreviousAttemptId = request.AttemptId };
        Assert.Equal(ClientReconciliationEmailDelivery.Unavailable, (await SendAsync(archived.Id, secondAttempt)).State);
        Assert.IsType<ConflictObjectResult>((await clients.SendReconciliationEmail(clientId, archived.Id, request, sender, default)).Result);
        Assert.Equal(2, sender.Calls.Count);

        var accepted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        sender.Send = ct =>
        {
            entered.TrySetResult();
            return accepted.Task.WaitAsync(ct);
        };
        var retry = request with { AttemptId = Guid.NewGuid(), PreviousAttemptId = secondAttempt.AttemptId };
        var inFlight = SendAsync(archived.Id, retry);
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(15));
            Assert.Equal(ClientReconciliationEmailDelivery.Sending,
                (await SendAsync(archived.Id, retry with { AttemptId = Guid.NewGuid() })).State);
            Assert.Equal(3, sender.Calls.Count);
        }
        finally
        {
            accepted.TrySetResult(true);
        }
        var sent = await inFlight;
        Assert.Equal(ClientReconciliationEmailDelivery.Sent, sent.State);
        Assert.Equal(currentEmail, sent.Recipient);
        Assert.NotNull(sent.CheckedAtUtc);
        Assert.Equal(sent, await SendAsync(archived.Id, retry with { AttemptId = Guid.NewGuid() }));
        var attachment = sender.Calls.Last();
        Assert.Equal($"Акт-сверки-{archived.Id:N}.pdf", attachment.FileName);
        Assert.Equal("application/pdf", attachment.ContentType);
        Assert.Equal(RecordingReconciliationPdf.Bytes, attachment.Bytes);
        Assert.Single(pdf.Rendered);

        // A different saved version remains independent of the first delivery.
        var newVersion = Assert.IsType<ClientReconciliationVersionDto>(Assert.IsType<OkObjectResult>(
            (await clients.SaveReconciliationVersion(clientId, reviewed, pdf, default)).Result).Value);
        Assert.NotEqual(archived.Id, newVersion.Id);
        sender.Send = _ => throw new InvalidOperationException("SMTP response was interrupted");
        var uncertain = await SendAsync(newVersion.Id, request with { AttemptId = Guid.NewGuid() });
        Assert.Equal(ClientReconciliationEmailDelivery.Uncertain, uncertain.State);
        Assert.Equal(uncertain, await SendAsync(newVersion.Id, request with { AttemptId = Guid.NewGuid() }));
        Assert.Equal(4, sender.Calls.Count);
        Assert.Equal(4, await db.ObjectAuditEvents.CountAsync(item => item.Action == "RECONCILIATION_EMAIL_OUTCOME"));

        var refreshed = await clients.GetReconciliationVersions(clientId, companyId, contractId, default);
        var list = Assert.IsAssignableFrom<IReadOnlyList<ClientReconciliationVersionDto>>(Assert.IsType<OkObjectResult>(refreshed.Result).Value);
        Assert.Equal(sent, Assert.Single(list, item => item.Id == archived.Id).EmailDelivery);
        Assert.Equal(uncertain, Assert.Single(list, item => item.Id == newVersion.Id).EmailDelivery);

        async Task<ClientReconciliationEmailDeliveryDto> SendAsync(Guid versionId, SendClientReconciliationEmail command)
            => Assert.IsType<ClientReconciliationEmailDeliveryDto>(Assert.IsType<OkObjectResult>(
                (await clients.SendReconciliationEmail(clientId, versionId, command, sender, default)).Result).Value);
    }

    private sealed class RecordingReconciliationEmail : IEmailService
    {
        public List<(string Recipient, string FileName, string ContentType, byte[] Bytes)> Calls { get; } = [];
        public Func<CancellationToken, Task<bool>> Send { get; set; } = _ => Task.FromResult(false);

        public Task<bool> SendOperationalAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName,
            byte[] attachmentBytes, string attachmentContentType, CancellationToken cancellationToken)
        {
            Calls.Add((toEmail, attachmentFileName, attachmentContentType, attachmentBytes));
            return Send(cancellationToken);
        }

        public Task SendRegistrationPendingEmailAsync(string toEmail, string fullName) => throw new InvalidOperationException();
        public Task SendRegistrationApprovedEmailAsync(string toEmail, string fullName) => throw new InvalidOperationException();
        public Task SendRegistrationRejectedEmailAsync(string toEmail, string fullName, string? reason) => throw new InvalidOperationException();
        public Task SendAdminNewRegistrationNotificationAsync(string adminEmail, string newUserFullName, string newUserEmail) => throw new InvalidOperationException();
        public Task SendEmailWithAttachmentAsync(string toEmail, string subject, string body, string attachmentFileName,
            byte[] attachmentBytes, string attachmentContentType) => throw new InvalidOperationException();
    }

    private sealed class TaskReminderTestLogger : ILogger<TaskJournalReminderNotificationService>
    {
        public Exception? Error { get; private set; }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Error;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (IsEnabled(logLevel)) Error = exception;
        }
    }

    private static async Task VerifyReconciliationSignatureAsync(PaymentContext db, ClientsController clients, int clientId, int actorId,
        int companyId, ClientReconciliationVersionDto archived, ClientCaseDocument originalBasis)
    {
        var contractId = archived.ContractId;
        var caseId = originalBasis.ClientCaseId;
        Assert.IsType<ForbidResult>((await clients.GetReconciliationSignatureCases(clientId, archived.Id, companyId, contractId, null)).Result);
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actorId);
        var foreignBasis = await TerminationEvidenceTestData.AddDocumentAsync(db, contractId);
        var choices = await clients.GetReconciliationSignatureCases(clientId, archived.Id, companyId, contractId, null);
        Assert.Equal(caseId, Assert.Single(Assert.IsType<ContractTerminationCasesDto>(
            Assert.IsType<OkObjectResult>(choices.Result).Value).Items).Id);

        var available = MakeDocument("synthetic/present.pdf");
        var missing = MakeDocument("synthetic/missing.pdf");
        db.ClientCaseDocuments.AddRange(available, missing);
        await db.SaveChangesAsync();
        var services = new ServiceCollection();
        services.AddSingleton(db);
        services.AddSingleton<INotificationService>(new SystemJobsControllerTests.RecordingTaskReminderNotificationService());
        await using var provider = services.BuildServiceProvider();
        var logger = new TaskReminderTestLogger();
        using var reminders = new TaskJournalReminderNotificationService(provider.GetRequiredService<IServiceScopeFactory>(),
            new ConfigurationBuilder().Build(), logger);
        await RunReminderCheckAsync();
        await RunReminderCheckAsync();
        Assert.Equal(1, await db.ObjectAuditEvents.CountAsync(item => item.Action == "RECONCILIATION_SIGN_TASK"));
        var control = await db.ClientReconciliationSignatures.AsNoTracking().Include(item => item.Task).SingleAsync();
        var task = Assert.IsType<TaskJournalItem>(control.Task);
        Assert.Equal(archived.Id, control.VersionId);
        Assert.Null(control.EscalatedAtUtc);
        Assert.Equal(actorId, task.AssigneeUserId);
        Assert.Equal(TaskClientBillingClassification.Internal, task.ClientBillingClassification);
        var delivery = await db.ClientReconciliationEmailDeliveries.AsNoTracking().SingleAsync(item => item.VersionId == archived.Id);
        var assigneeZone = await CalendarTimeZoneHelper.ResolveUserTimeZoneAsync(db, actorId);
        WorkingDayAssertions.DueAfter(delivery.CheckedAtUtc!.Value, task.DueAt, 5, assigneeZone);

        var department = new DepartmentDictionaryItem { Name = "Подразделение для проверки просрочки" };
        var manager = new User
        {
            Email = "signature-manager@example.test",
            FullName = "Руководитель подразделения",
            PasswordHash = "test",
            IsEmployee = true,
            IsApproved = true,
            Role = new Role { Name = "signature-manager" },
        };
        var adminRole = await db.Roles.SingleOrDefaultAsync(item => item.Name == "admin") ?? new Role { Name = "admin" };
        var fallback = new User
        {
            Email = "signature-admin@example.test",
            FullName = "Администратор CRM",
            PasswordHash = "test",
            IsApproved = true,
            Role = adminRole,
        };
        db.AddRange(department, manager, fallback);
        await db.SaveChangesAsync();
        db.RolePermissions.AddRange(new[] { RolePermissionCatalog.Tasks, RolePermissionCatalog.Acts, RolePermissionCatalog.Accounts,
            RolePermissionCatalog.Payments, RolePermissionCatalog.Clients, RolePermissionCatalog.Contracts }.Select(section => new RolePermission
            {
                RoleId = manager.RoleId,
                Section = section,
                CanView = true,
                CanEdit = true,
                ViewScope = DataVisibilityScope.All,
            }));
        // PostgreSQL exercises the fallback when a configured manager has lost access to the company.
        if (!db.Database.IsNpgsql()) db.Add(new UserCompanyAccess { UserId = manager.Id, LegalEntityId = companyId });
        db.SystemSettings.Add(new SystemSetting
        {
            Key = ContractExpirationRecipientSettings.SettingKey,
            Value = ContractExpirationRecipientSettings.Serialize(new ContractExpirationRecipientSettings
            {
                DepartmentManagersEnabled = true,
                DepartmentManagers = [new() { DepartmentId = department.Id, ManagerUserId = manager.Id }],
            }),
        });
        await db.SaveChangesAsync();
        await db.Users.Where(user => user.Id == actorId).ExecuteUpdateAsync(setters => setters.SetProperty(user => user.DepartmentId, department.Id));
        await RunReminderCheckAsync();
        Assert.Null((await db.ClientReconciliationSignatures.AsNoTracking().SingleAsync()).EscalatedAtUtc);
        var overdueAt = DateTime.UtcNow.AddMinutes(-1);
        await db.TaskJournalItems.Where(item => item.Id == task.Id)
            .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.DueAt, overdueAt));
        await RunReminderCheckAsync(1);
        var escalated = await db.ClientReconciliationSignatures.AsNoTracking().Include(item => item.EscalationTask).SingleAsync();
        var escalationTask = Assert.IsType<TaskJournalItem>(escalated.EscalationTask);
        Assert.NotNull(escalated.EscalatedAtUtc);
        Assert.Equal(db.Database.IsNpgsql() ? fallback.Id : manager.Id, escalationTask.AssigneeUserId);
        Assert.Equal(clientId, escalationTask.ClientId);
        Assert.Equal("new", (await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id)).Status);
        await RunReminderCheckAsync(1);
        Assert.Equal(escalationTask.Id, (await db.ClientReconciliationSignatures.AsNoTracking().SingleAsync()).EscalationTaskId);
        Assert.Equal(1, await db.ObjectAuditEvents.CountAsync(item => item.Action == "RECONCILIATION_SIGN_ESCALATED"));

        var request = new RecordClientReconciliationSignature(companyId, contractId, caseId, available.Id, available.Version, true);
        Assert.IsType<BadRequestObjectResult>((await AttachAsync(archived.Id, request with { ConfirmedSigned = false })).Result);
        Assert.IsType<ConflictObjectResult>((await AttachAsync(archived.Id, request with { DocumentVersion = available.Version + 1 })).Result);
        Assert.IsType<ConflictObjectResult>((await AttachAsync(archived.Id,
            request with { DocumentId = originalBasis.Id, DocumentVersion = originalBasis.Version })).Result);
        Assert.IsType<ConflictObjectResult>((await AttachAsync(archived.Id,
            request with { CaseId = foreignBasis.ClientCaseId, DocumentId = foreignBasis.Id, DocumentVersion = foreignBasis.Version })).Result);
        Assert.IsType<ConflictObjectResult>((await AttachAsync(archived.Id, request with { DocumentId = missing.Id })).Result);

        var signed = Assert.IsType<ClientReconciliationSignatureDto>(Assert.IsType<OkObjectResult>((await AttachAsync(archived.Id, request)).Result).Value);
        Assert.Equal(available.Id, signed.DocumentId);
        Assert.Equal(available.Version, signed.DocumentVersion);
        Assert.Equal(caseId, signed.DocumentCaseId);
        Assert.NotNull(signed.RecordedAtUtc);
        Assert.NotNull(signed.EscalatedAtUtc);
        var finished = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == task.Id);
        Assert.Equal("done", finished.Status);
        Assert.Equal("Подписанный экземпляр итогового акта сверки приложен.", finished.Result);
        Assert.NotEqual(task.StatusTransitionToken, finished.StatusTransitionToken);
        var escalationFinished = await db.TaskJournalItems.AsNoTracking().SingleAsync(item => item.Id == escalationTask.Id);
        Assert.Equal("done", escalationFinished.Status);
        Assert.Equal(finished.Result, escalationFinished.Result);
        var replay = Assert.IsType<ClientReconciliationSignatureDto>(Assert.IsType<OkObjectResult>((await AttachAsync(archived.Id, request)).Result).Value);
        Assert.Equal(signed.DocumentId, replay.DocumentId);
        Assert.Equal(signed.TaskId, replay.TaskId);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "RECONCILIATION_SIGNED").ToListAsync());
        var otherArchive = await db.ClientReconciliationVersions.AsNoTracking().SingleAsync(item => item.Id != archived.Id);
        Assert.IsType<ConflictObjectResult>((await AttachAsync(otherArchive.Id, request)).Result);
        await Assert.ThrowsAnyAsync<System.Data.Common.DbException>(() =>
            db.ClientCaseDocuments.Where(item => item.Id == available.Id).ExecuteDeleteAsync());
        await RunReminderCheckAsync();

        var versions = await clients.GetReconciliationVersions(clientId, companyId, contractId, default);
        var list = Assert.IsAssignableFrom<IReadOnlyList<ClientReconciliationVersionDto>>(Assert.IsType<OkObjectResult>(versions.Result).Value);
        Assert.Equal(signed.DocumentId, Assert.Single(list, item => item.Id == archived.Id).Signature!.DocumentId);

        async Task RunReminderCheckAsync(int expected = 0)
        {
            var sent = await reminders.RunOnceAsync();
            Assert.True(sent == expected, logger.Error?.ToString() ?? $"Expected {expected} reminder notifications; sent {sent}.");
        }

        Task<ActionResult<ClientReconciliationSignatureDto>> AttachAsync(Guid versionId, RecordClientReconciliationSignature selection)
            => clients.RecordReconciliationSignature(clientId, versionId, selection, TerminationEvidenceTestData.Storage, null!, default);

        ClientCaseDocument MakeDocument(string path) => new()
        {
            ClientCaseId = caseId,
            DocumentKey = $"manual:{Guid.NewGuid():N}",
            DocumentType = "Подписанный акт сверки",
            Status = "Получен",
            OriginalFileName = "signed.pdf",
            StoredFileName = "signed.pdf",
            StoragePath = path,
            ContentType = "application/pdf",
            SizeBytes = 250,
        };
    }

    [Fact]
    public async Task CreditLateReceiptKeepsConsentAndCompanyScopeThroughBalanceApplication()
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 4, 29);
        var client = new Client { Name = "Синтетический плательщик", IsActive = true };
        var contract = new Contract { Number = "SYN-LATE-CREDIT", Date = date, Status = ContractStatus.Concluded };
        db.AddRange(client, contract);
        await db.SaveChangesAsync();
        var basis = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        basis.ClientCase.ClientId = client.Id;
        basis.ClientCase.Client = client;
        var consent = new ClientCaseDocument
        {
            ClientCaseId = basis.ClientCaseId,
            DocumentKey = "manual:consent",
            Version = 2,
            DocumentType = "Письменное согласие",
            OriginalFileName = "consent.pdf",
            StoredFileName = "consent.pdf",
            StoragePath = "synthetic/present.pdf",
            ContentType = "application/pdf",
            SizeBytes = 100,
        };
        var unavailable = new ClientCaseDocument
        {
            ClientCaseId = basis.ClientCaseId,
            DocumentKey = "manual:unavailable",
            Version = 1,
            OriginalFileName = "unavailable.pdf",
            StoredFileName = "unavailable.pdf",
            StoragePath = "synthetic/missing.pdf",
            ContentType = "application/pdf",
            SizeBytes = 100,
        };
        var foreign = await TerminationEvidenceTestData.AddDocumentAsync(db, contract.Id);
        var invoice = new Invoice { Number = "82", Date = date };
        var closed = new Payment
        {
            Invoice = invoice,
            Client = client,
            ContractId = contract.Id,
            Account = "82",
            Date = date,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 8_000m,
        };
        var draft = new ContractTerminationProcess
        {
            Id = Guid.NewGuid(),
            Version = Guid.NewGuid(),
            ContractId = contract.Id,
            TerminationDate = date,
            ConfirmationCaseId = basis.ClientCaseId,
            ConfirmationDocumentId = basis.Id,
            ConfirmationDocumentVersion = basis.Version,
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        };
        db.AddRange(closed, draft, consent, unavailable);
        await db.SaveChangesAsync();
        db.InvoiceAccrualReversals.Add(new InvoiceAccrualReversal
        {
            Id = Guid.NewGuid(),
            InvoiceId = invoice.Id,
            InvoicePaymentId = closed.Id,
            TerminationProcessId = draft.Id,
            BasisDocumentId = basis.Id,
            BasisDocumentVersion = basis.Version,
            EffectiveDate = date,
            PostedAtUtc = DateTime.SpecifyKind(date, DateTimeKind.Utc),
            ActorUserId = 1,
            Reason = "Синтетическое основание",
            Lines = [new InvoiceAccrualReversalLine { SourcePaymentId = closed.Id, OriginalAccrualMinor = 800_000, AdjustmentMinor = -800_000 }],
        });
        await db.SaveChangesAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var actor = await db.Users.SingleAsync(item => item.Email == "bank-import-case@example.test");
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, actor.Id);
        db.RolePermissions.AddRange(new[] { RolePermissionCatalog.AccrualReversals, RolePermissionCatalog.Clients, RolePermissionCatalog.Tasks }
            .Select(section => new RolePermission
            {
                RoleId = actor.RoleId,
                Section = section,
                CanView = true,
                CanCreate = true,
                ViewScope = DataVisibilityScope.All,
            }));
        await db.SaveChangesAsync();
        var bank = await db.MoneyAccounts.SingleAsync();
        var imported = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>((await controller.ImportBankStatement(
            CreateFormFile("Дата;Сумма;Контрагент;Назначение;Номер\n30.04.2026;8000;Синтетический плательщик;Оплата по счету №82;181\n",
                "credit-receipt.csv"), default)).Result).Value);
        var receiptId = Assert.Single(imported.Operations).Id;
        Assert.IsType<OkObjectResult>(await controller.GetLateReceiptCreditEvidence(receiptId, default));
        Assert.IsType<BadRequestObjectResult>(await controller.CreditLateReceipt(receiptId, new(consent.Id, consent.Version, false), default));
        Assert.IsType<BadRequestObjectResult>(await controller.CreditLateReceipt(receiptId, new(consent.Id, 1, true), default));
        Assert.IsType<BadRequestObjectResult>(await controller.CreditLateReceipt(receiptId, new(foreign.Id, foreign.Version, true), default));
        Assert.IsType<BadRequestObjectResult>(await controller.CreditLateReceipt(receiptId, new(unavailable.Id, unavailable.Version, true), default));
        Assert.Empty(await db.ClientBalanceTransactions.ToArrayAsync());

        var creditRequest = new MoneyOperationsController.LateReceiptCreditRequest(consent.Id, consent.Version, true);
        var first = Assert.IsType<MoneyOperationsController.LateReceiptCreditResult>(Assert.IsType<OkObjectResult>(
            await controller.CreditLateReceipt(receiptId, creditRequest, default)).Value);
        Assert.False(first.AlreadyCredited);
        Assert.True(Assert.IsType<MoneyOperationsController.LateReceiptCreditResult>(Assert.IsType<OkObjectResult>(
            await controller.CreditLateReceipt(receiptId, creditRequest, default)).Value).AlreadyCredited);
        Assert.IsType<ConflictObjectResult>(await controller.RequestRefundForLateReceipt(receiptId, new("Проверка"), default));
        var credit = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync();
        Assert.Equal(bank.CompanyId, credit.SellerCompanyId);
        Assert.Equal(8_000m, credit.Amount);
        Assert.Equal(ClientBalanceTransactionType.LateReceiptCredit, credit.Type);
        Assert.Equal(0m, await ClientBalanceService.GetBalanceAsync(db, client.Id));
        var receipt = await db.BankLateInvoiceReceipts.AsNoTracking().SingleAsync(item => item.MoneyOperationId == receiptId);
        Assert.Equal(credit.Id, receipt.BalanceTransactionId);
        Assert.Equal(consent.Id, receipt.ConsentDocumentId);
        Assert.Equal(consent.Version, receipt.ConsentDocumentVersion);
        var rollback = Assert.IsType<BankStatementImportRollbackResultDto>(Assert.IsType<OkObjectResult>(
            (await controller.RollbackBankStatementImport(imported.BatchId!.Value, default)).Result).Value);
        Assert.Equal(0, rollback.DeletedOperations);
        Assert.Equal(1, rollback.SkippedRows);

        var otherCompany = new LegalEntity { ShortName = "Синтетическая вторая компания" };
        db.LegalEntities.Add(otherCompany);
        await db.SaveChangesAsync();
        var companies = await db.SystemSettings.SingleAsync(item => item.Key == "legalEntities.mainCompanyIds");
        companies.Value = System.Text.Json.JsonSerializer.Serialize(new[] { bank.CompanyId!.Value, otherCompany.Id });
        db.UserCompanyAccesses.Add(new UserCompanyAccess { UserId = actor.Id, LegalEntityId = otherCompany.Id });
        var target = Target(bank.CompanyId.Value, "83");
        var foreignTarget = Target(otherCompany.Id, "84");
        db.AddRange(target, foreignTarget);
        await db.SaveChangesAsync();

        var balances = new ClientBalancesController(db) { ControllerContext = controller.ControllerContext };
        var owner = Assert.IsType<ClientBalanceSummaryDto>(Assert.IsType<OkObjectResult>(await balances.GetSummary(client.Id, default)).Value);
        Assert.Equal(8_000m, owner.Balance);
        var foreignBalance = Assert.IsType<ClientBalanceSummaryDto>(Assert.IsType<OkObjectResult>(
            await balances.GetSummary(client.Id, default, foreignTarget.Id)).Value);
        Assert.Equal(0m, foreignBalance.Balance);
        Assert.IsType<BadRequestObjectResult>(await balances.ApplyCredit(client.Id,
            new() { PaymentId = foreignTarget.Id, RequestId = Guid.NewGuid(), Amount = 4_000m }, default));
        var apply = new ApplyClientBalanceRequest { PaymentId = target.Id, RequestId = Guid.NewGuid(), Amount = 3_000m };
        var applied = Assert.IsType<BalanceApplicationResultDto>(Assert.IsType<OkObjectResult>(await balances.ApplyCredit(client.Id, apply, default)).Value);
        Assert.Equal(3_000m, applied.AppliedAmount);
        Assert.Equal(5_000m, applied.Balance);
        Assert.True(Assert.IsType<BalanceApplicationResultDto>(Assert.IsType<OkObjectResult>(
            await balances.ApplyCredit(client.Id, apply, default)).Value).IsReplay);
        var debit = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync(item => item.Direction == ClientBalanceDirection.Debit);
        Assert.Equal(bank.CompanyId, debit.SellerCompanyId);
        Assert.Equal(0m, (await db.Payments.AsNoTracking().SingleAsync(item => item.Id == closed.Id)).PaidAmount);
        Assert.Equal(8_000m, (await db.MoneyOperations.AsNoTracking().SingleAsync(item => item.Id == receiptId)).Amount);
        Assert.Single(await db.ObjectAuditEvents.Where(item => item.Action == "LATE_RECEIPT_CREDIT_POSTED").ToArrayAsync());
        var clients = new ClientsController(db, null!, new FormRequirementsService(db)) { ControllerContext = controller.ControllerContext };
        var reconciliation = await clients.GetReconciliationLateReceipts(client.Id, bank.CompanyId.Value);
        var sourceRows = Assert.IsType<PagedResponse<ClientReconciliationLateReceipt>>(Assert.IsType<OkObjectResult>(reconciliation.Result).Value);
        var sourceRow = Assert.Single(sourceRows.Items);
        Assert.Equal(receiptId, sourceRow.Id);
        Assert.Equal(credit.Id, sourceRow.BalanceTransactionId);
        Assert.Null(sourceRow.RefundId);
        Assert.Equal(new DateOnly(2026, 4, 30), sourceRow.ReceiptDate);
        var otherReconciliation = await clients.GetReconciliationLateReceipts(client.Id, otherCompany.Id);
        var foreignRows = Assert.IsType<PagedResponse<ClientReconciliationLateReceipt>>(Assert.IsType<OkObjectResult>(otherReconciliation.Result).Value);
        Assert.Empty(foreignRows.Items);

        Payment Target(int company, string number) => new()
        {
            Invoice = new Invoice { Number = number, Date = date },
            ClientId = client.Id,
            SellerCompanyId = company,
            Amount = 10_000m,
            Date = date,
            Account = number,
            Type = PaymentType.Income,
            DocumentKind = DocumentKind.Invoice,
            Status = PaymentStatus.Pending,
        };
    }

    [Fact]
    public async Task ImportBankStatement_AutoMatchesInvoiceByContractNumberInPurpose()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice
        {
            Number = "88",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        var contract = new Contract
        {
            Number = "ДОГ-88/26",
            Date = new DateTime(2026, 4, 1),
            Status = ContractStatus.Concluded,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            Contract = contract,
            Account = "88",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по договору №ДОГ-88/26;101\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(invoice.Id, operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal("88", operation.PaidInvoiceNumber);
        Assert.Contains("номеру договора", operation.MatchComment);
    }

    [Fact]
    public async Task ImportBankStatement_AutoMatchesExpenseInvoiceByNumberInPurpose()
    {
        await using var db = await CreateContextAsync();
        var supplier = new Client
        {
            Name = "Поставщик услуг",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "44",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            ExpenseClient = supplier,
            Account = "44",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Expense,
            Status = PaymentStatus.Pending,
            Amount = 15_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Поставщик услуг",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;-15000;Поставщик услуг;Оплата поставщику по счету №44;202\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationDirection.Expense, operationDto.Direction);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(invoice.Id, operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal("44", operation.PaidInvoiceNumber);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Completed, payment.Status);
        Assert.Equal(15_000m, payment.PaidAmount);

        var row = await db.BankStatementImportRows.SingleAsync();
        Assert.Equal(BankStatementImportRowStatus.Created, row.Status);
        Assert.Contains("Автоматически сверено", row.Message);
    }

    [Fact]
    public async Task ImportBankStatement_AutoMatchesInstallmentInvoice_UpdatesInstallmentAndParent()
    {
        await using var db = await CreateContextAsync();

        var baseDate = DateTime.UtcNow.Date.AddDays(10);
        var operationDate = baseDate.AddDays(5);
        var invoice = new Invoice
        {
            Number = "55",
            Date = baseDate,
            CreatedAt = DateTime.UtcNow,
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();

        var parentPayment = new Payment
        {
            InvoiceId = invoice.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 12_000m,
            PaidAmount = 0m,
            Date = baseDate,
            PlannedDate = baseDate,
            CounterpartyName = "Клиент рассрочки",
            Description = "Счет №55",
            CreatedAt = DateTime.UtcNow,
        };
        var firstInstallment = new Payment
        {
            InvoiceId = invoice.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            PaidAmount = 0m,
            Date = operationDate,
            PlannedDate = operationDate,
            CounterpartyName = "Клиент рассрочки",
            Description = "Рассрочка 1/2",
            SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker}\nПлатеж 1/2",
            CreatedAt = DateTime.UtcNow,
        };
        var secondInstallment = new Payment
        {
            InvoiceId = invoice.Id,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            PaidAmount = 0m,
            Date = operationDate.AddMonths(1),
            PlannedDate = operationDate.AddMonths(1),
            CounterpartyName = "Клиент рассрочки",
            Description = "Рассрочка 2/2",
            SystemNotes = $"{InvoiceManagedPaymentRules.InstallmentPaymentMarker}\nПлатеж 2/2",
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.AddRange(parentPayment, firstInstallment, secondInstallment);
        await db.SaveChangesAsync();

        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                $"{operationDate:dd.MM.yyyy};6000;Клиент рассрочки;Оплата по счету №55;501\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operationDto.MatchStatus);

        db.ChangeTracker.Clear();
        var refreshedParent = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == parentPayment.Id);
        var refreshedFirst = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == firstInstallment.Id);
        var refreshedSecond = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == secondInstallment.Id);

        Assert.Equal(PaymentStatus.Completed, refreshedFirst.Status);
        Assert.Equal(6_000m, refreshedFirst.PaidAmount);
        Assert.True(refreshedFirst.IsPaid);
        Assert.Equal(PaymentStatus.Pending, refreshedSecond.Status);
        Assert.Equal(6_000m, refreshedParent.PaidAmount);
        Assert.Equal(PaymentStatus.Processing, refreshedParent.Status);
        Assert.Equal(InvoiceWorkflowStatus.Draft, refreshedParent.InvoiceWorkflowStatus);
        Assert.False(refreshedParent.IsPaid);
    }

    [Fact]
    public async Task ImportBankStatement_AutoMatchesSingleInvoiceByExactAmountAndClient()
    {
        await using var db = await CreateContextAsync();
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "77",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            Client = client,
            Account = "77",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Поступление от клиента;101\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(invoice.Id, operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        Assert.Equal("77", operation.PaidInvoiceNumber);
        Assert.Contains("по сумме", operation.MatchComment);
    }

    [Fact]
    public async Task ImportBankStatement_DoesNotAutoMatchAmbiguousAmountAndClient()
    {
        await using var db = await CreateContextAsync();
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.AddRange(
            new Payment
            {
                Invoice = new Invoice { Number = "77", Date = new DateTime(2026, 4, 1), CreatedAt = DateTime.UtcNow },
                Client = client,
                Account = "77",
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
                Status = PaymentStatus.Pending,
                Amount = 25_000m,
                PaidAmount = 0m,
                Date = new DateTime(2026, 4, 1),
                CounterpartyName = "Ахмедова Айтан Рафик Кызы",
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Invoice = new Invoice { Number = "78", Date = new DateTime(2026, 4, 2), CreatedAt = DateTime.UtcNow },
                Client = client,
                Account = "78",
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
                Status = PaymentStatus.Pending,
                Amount = 25_000m,
                PaidAmount = 0m,
                Date = new DateTime(2026, 4, 2),
                CounterpartyName = "Ахмедова Айтан Рафик Кызы",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Поступление от клиента;101\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Null(operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
    }

    public static IEnumerable<object[]> BankStatementManualChoiceCases =>
        from postgres in new[] { false, true }
        from direction in new[] { PaymentType.Income, PaymentType.Expense }
        from ambiguity in new[] { "exact-remaining", "unique-name" }
        select new object[] { postgres, direction, ambiguity };

    [Theory]
    [MemberData(nameof(BankStatementManualChoiceCases))]
    public async Task ImportBankStatement_MultipleNumberMatchesWaitForExplicitManualChoice(
        bool postgres, PaymentType direction, string ambiguity)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, bankModelTemplate);
        var db = fixture.Db;
        Payment Candidate(decimal amount, string name) => new()
        {
            Invoice = new Invoice { Number = "33", Date = new DateTime(2026, 4, 29), CreatedAt = DateTime.UtcNow },
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = direction,
            Status = PaymentStatus.Pending,
            Amount = amount,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = name,
            CreatedAt = DateTime.UtcNow,
        };
        var first = Candidate(25_000m, "Выбранный контрагент");
        var second = Candidate(ambiguity == "exact-remaining" ? 30_000m : 25_000m, "Поставщик оборудования");
        db.Payments.AddRange(first, second);
        await db.SaveChangesAsync();
        var controller = await CreateBankImportControllerAsync(db);

        async Task<Dictionary<int, string>> PaymentStateAsync()
        {
            var values = await db.Payments.AsNoTracking().OrderBy(payment => payment.Id).Select(payment => new
            {
                payment.Id,
                payment.InvoiceId,
                payment.SellerCompanyId,
                payment.Type,
                payment.DocumentKind,
                payment.Amount,
                payment.PaidAmount,
                payment.Status,
                payment.IsPaid,
                payment.PaidDate,
                payment.LastPaymentDate,
                payment.PaymentDocumentDate,
                payment.PaymentOrderNumber,
                payment.SystemNotes,
                payment.InvoiceWorkflowStatus,
                UpdatedAt = EF.Property<DateTime?>(payment, "UpdatedAt"),
            }).ToArrayAsync();
            return values.ToDictionary(payment => payment.Id, payment => System.Text.Json.JsonSerializer.Serialize(payment));
        }

        var before = await PaymentStateAsync();
        var amount = direction == PaymentType.Expense ? "-25000" : "25000";
        var action = await controller.ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            $"29.04.2026;{amount};Выбранный контрагент;Оплата по счету №33;MANUAL-33\n", "statement.csv"), default);
        var result = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, Assert.Single(result.Operations).MatchStatus);
        var operation = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(direction == PaymentType.Expense ? MoneyOperationDirection.Expense : MoneyOperationDirection.Income, operation.Direction);
        Assert.Null(operation.LinkedInvoiceId);
        Assert.Null(operation.MatchedAt);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
        Assert.Equal(before.OrderBy(item => item.Key), (await PaymentStateAsync()).OrderBy(item => item.Key));
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());

        var candidateAction = await controller.GetInvoiceCandidates(operation.Id, default);
        var candidates = Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(
            Assert.IsType<OkObjectResult>(candidateAction.Result).Value);
        Assert.Equal(new[] { first.InvoiceId!.Value, second.InvoiceId!.Value }.Order(), candidates.Select(item => item.InvoiceId).Order());
        Assert.Equal(before.OrderBy(item => item.Key), (await PaymentStateAsync()).OrderBy(item => item.Key));
        Assert.Null((await db.MoneyOperations.AsNoTracking().SingleAsync()).LinkedInvoiceId);

        // Use the same ordinary update contract as the manual candidate form.
        operation.LinkedInvoiceId = second.InvoiceId;
        operation.MatchStatus = MoneyOperationMatchStatus.Matched;
        Assert.IsType<OkObjectResult>(await controller.Update(operation.Id, operation));
        var after = await PaymentStateAsync();
        Assert.Equal(before[first.Id], after[first.Id]);
        Assert.Equal(2, after.Count);
        var selected = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == second.Id);
        Assert.Equal(25_000m, selected.PaidAmount);
        Assert.Equal(ambiguity == "exact-remaining" ? PaymentStatus.Processing : PaymentStatus.Completed, selected.Status);
        var linked = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(second.InvoiceId, linked.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, linked.MatchStatus);
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());
    }

    public static IEnumerable<object[]> BankStatementUniqueChoiceCases =>
        from postgres in new[] { false, true }
        from direction in new[] { PaymentType.Income, PaymentType.Expense }
        from matching in new[] { "number", "name" }
        select new object[] { postgres, direction, matching };

    [Theory]
    [MemberData(nameof(BankStatementUniqueChoiceCases))]
    public async Task ImportBankStatement_UniqueInvoiceStillMatchesAutomatically(
        bool postgres, PaymentType direction, string matching)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, bankModelTemplate);
        var db = fixture.Db;
        Payment Candidate(string number, decimal amount, string name) => new()
        {
            Invoice = new Invoice { Number = number, Date = new DateTime(2026, 4, 29), CreatedAt = DateTime.UtcNow },
            Account = number,
            DocumentKind = DocumentKind.Invoice,
            Type = direction,
            Status = PaymentStatus.Pending,
            Amount = amount,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = name,
            CreatedAt = DateTime.UtcNow,
        };
        var wanted = Candidate("33", 25_000m, "Выбранный контрагент");
        var unrelated = Candidate("99", 30_000m, "Поставщик оборудования");
        db.Payments.AddRange(wanted, unrelated);
        await db.SaveChangesAsync();
        var controller = await CreateBankImportControllerAsync(db);
        var before = System.Text.Json.JsonSerializer.Serialize(await db.Payments.AsNoTracking()
            .Where(payment => payment.Id == unrelated.Id).Select(payment => new
            {
                payment.Amount,
                payment.PaidAmount,
                payment.Status,
                payment.IsPaid,
                payment.PaidDate,
                payment.LastPaymentDate,
                payment.SystemNotes,
                UpdatedAt = EF.Property<DateTime?>(payment, "UpdatedAt"),
                payment.InvoiceId,
            }).SingleAsync());
        var amount = direction == PaymentType.Expense ? "-25000" : "25000";
        var purpose = matching == "number" ? "Оплата по счету №33" : "Оплата услуг";
        var action = await controller.ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            $"29.04.2026;{amount};Выбранный контрагент;{purpose};UNIQUE-33\n", "statement.csv"), default);
        var result = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(MoneyOperationMatchStatus.Matched, Assert.Single(result.Operations).MatchStatus);
        var operation = await db.MoneyOperations.AsNoTracking().SingleAsync();
        Assert.Equal(wanted.InvoiceId, operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, operation.MatchStatus);
        var selected = await db.Payments.AsNoTracking().SingleAsync(payment => payment.Id == wanted.Id);
        Assert.Equal(25_000m, selected.PaidAmount);
        Assert.Equal(PaymentStatus.Completed, selected.Status);
        Assert.Equal(before, System.Text.Json.JsonSerializer.Serialize(await db.Payments.AsNoTracking()
            .Where(payment => payment.Id == unrelated.Id).Select(payment => new
            {
                payment.Amount,
                payment.PaidAmount,
                payment.Status,
                payment.IsPaid,
                payment.PaidDate,
                payment.LastPaymentDate,
                payment.SystemNotes,
                UpdatedAt = EF.Property<DateTime?>(payment, "UpdatedAt"),
                payment.InvoiceId,
            }).SingleAsync()));
        Assert.Empty(await db.ClientBalanceTransactions.AsNoTracking().ToListAsync());
    }

    [Fact]
    public async Task ImportBankStatement_LeavesAmbiguousInvoiceNumberForClarification()
    {
        await using var db = await CreateContextAsync();
        db.Payments.AddRange(
            new Payment
            {
                Invoice = new Invoice { Number = "33", Date = new DateTime(2026, 4, 1), CreatedAt = DateTime.UtcNow },
                Account = "33",
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
                Status = PaymentStatus.Pending,
                Amount = 25_000m,
                PaidAmount = 0m,
                Date = new DateTime(2026, 4, 1),
                CounterpartyName = "Первый клиент",
                CreatedAt = DateTime.UtcNow,
            },
            new Payment
            {
                Invoice = new Invoice { Number = "33", Date = new DateTime(2026, 4, 2), CreatedAt = DateTime.UtcNow },
                Account = "33",
                DocumentKind = DocumentKind.Invoice,
                Type = PaymentType.Income,
                Status = PaymentStatus.Pending,
                Amount = 25_000m,
                PaidAmount = 0m,
                Date = new DateTime(2026, 4, 2),
                CounterpartyName = "Второй клиент",
                CreatedAt = DateTime.UtcNow,
            });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;101\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Null(operation.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
    }

    [Fact]
    public async Task GetInvoiceCandidates_ReturnsScoredCandidatesForBankOperation()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            Purpose = "Оплата по счету №33",
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Client = client,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.GetInvoiceCandidates(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var candidate = Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(ok.Value));
        Assert.Equal(invoice.Id, candidate.InvoiceId);
        Assert.Equal("33", candidate.InvoiceNumber);
        Assert.Equal(25_000m, candidate.OutstandingAmount);
        Assert.True(candidate.Score >= 160);
        Assert.Contains("номер счёта", candidate.MatchReason);
    }

    [Fact]
    public async Task GetInvoiceCandidates_ReturnsCandidateMatchedByContractNumber()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            Purpose = "Оплата по договору №ДОГ-88/26",
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "88",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var contract = new Contract
        {
            SellerCompanyId = companyId,
            Number = "ДОГ-88/26",
            Date = new DateTime(2026, 4, 1),
            Status = ContractStatus.Concluded,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Contract = contract,
            Account = "88",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.GetInvoiceCandidates(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var candidate = Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(ok.Value));
        Assert.Equal(invoice.Id, candidate.InvoiceId);
        Assert.Equal("88", candidate.InvoiceNumber);
        Assert.Contains("номер договора", candidate.MatchReason);
    }

    [Fact]
    public async Task GetInvoiceCandidates_ReturnsExpenseCandidatesForBankOperation()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var supplier = new Client
        {
            Name = "Поставщик услуг",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Expense,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 15_000m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Поставщик услуг",
            Purpose = "Оплата поставщику по счету №44",
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "44",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            ExpenseClient = supplier,
            Account = "44",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Expense,
            Status = PaymentStatus.Pending,
            Amount = 15_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CounterpartyName = "Поставщик услуг",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.GetInvoiceCandidates(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var candidate = Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(ok.Value));
        Assert.Equal(invoice.Id, candidate.InvoiceId);
        Assert.Equal("44", candidate.InvoiceNumber);
        Assert.Equal(15_000m, candidate.OutstandingAmount);
        Assert.Equal("Поставщик услуг", candidate.ClientName);
        Assert.Contains("номер счёта", candidate.MatchReason);
        Assert.Contains("похожий поставщик", candidate.MatchReason);
    }

    [Fact]
    public async Task GetInvoiceCandidates_ReturnsCandidatesForEMoneyIncomeOperation()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.EMoney, "Синтетический счёт разнесения");
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.EMoney,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 7_500m,
            Date = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            Purpose = "ЮMoney, оплата по счету №44",
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = new Invoice { Number = "44", Date = new DateTime(2026, 4, 20), CreatedAt = DateTime.UtcNow },
            Account = "44",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 7_500m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.GetInvoiceCandidates(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var candidate = Assert.Single(Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(ok.Value));
        Assert.Equal("44", candidate.InvoiceNumber);
        Assert.Equal(7_500m, candidate.OutstandingAmount);
    }

    [Fact]
    public async Task GetInvoiceCandidates_ExcludesFullyPaidInvoices()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            Purpose = "Оплата по счету №33",
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = new Invoice { Number = "33", Date = new DateTime(2026, 4, 20), CreatedAt = DateTime.UtcNow },
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 25_000m,
            PaidAmount = 25_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.GetInvoiceCandidates(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        Assert.Empty(Assert.IsAssignableFrom<IReadOnlyList<MoneyOperationInvoiceCandidateDto>>(ok.Value));
    }

    [Fact]
    public async Task IgnoreMoneyOperation_ClearsInvoiceLinkAndMarksAsIgnored()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();
        var operation = new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            LinkedInvoiceId = invoice.Id,
            PaidInvoiceNumber = "33",
            PaidAccountName = "33",
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            MatchedAt = null,
            MatchComment = "Связано ошибочно",
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Ignore(operation.Id, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var result = Assert.IsType<MoneyOperation>(ok.Value);
        Assert.Equal(MoneyOperationMatchStatus.Ignored, result.MatchStatus);
        Assert.Null(result.LinkedInvoiceId);
        Assert.Null(result.PaidInvoiceNumber);
        Assert.Null(result.PaidAccountName);
        Assert.Null(result.MatchedAt);
        Assert.NotNull(result.UpdatedAt);
        Assert.Equal(MoneyOperationMatchStatus.Ignored, (await db.MoneyOperations.SingleAsync()).MatchStatus);
    }

    [Fact]
    public async Task IgnoreMoneyOperation_ReturnsBadRequest_WhenOperationAlreadyAppliedToInvoice()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        db.Invoices.Add(invoice);
        await db.SaveChangesAsync();
        var operation = new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            LinkedInvoiceId = invoice.Id,
            PaidInvoiceNumber = "33",
            PaidAccountName = "33",
            MatchStatus = MoneyOperationMatchStatus.Matched,
            MatchedAt = DateTime.UtcNow,
            MatchComment = "Сверено",
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.Ignore(operation.Id, CancellationToken.None);

        Assert.IsType<BadRequestObjectResult>(action);
        var saved = await db.MoneyOperations.SingleAsync();
        Assert.Equal(invoice.Id, saved.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, saved.MatchStatus);
    }

    [Fact]
    public async Task LinkInvoice_RejectsOperationAmountGreaterThanInvoiceOutstandingAmount()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 10_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id },
            CancellationToken.None);

        var badRequest = Assert.IsType<BadRequestObjectResult>(action);
        Assert.Contains("Остаток", Assert.IsType<string>(badRequest.Value));
        var unchanged = await db.MoneyOperations.SingleAsync();
        Assert.Null(unchanged.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, unchanged.MatchStatus);
    }

    [Fact]
    public async Task LinkInvoice_WithOverpayment_ClosesInvoiceAndCreditsClientBalance()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 17_000m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Client = client,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 10_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var result = Assert.IsType<MoneyOperation>(ok.Value);
        Assert.Equal(invoice.Id, result.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, result.MatchStatus);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Completed, payment.Status);
        Assert.Equal(25_000m, payment.PaidAmount);
        Assert.True(payment.IsPaid);

        var balanceTransaction = await db.ClientBalanceTransactions.SingleAsync();
        Assert.Equal(client.Id, balanceTransaction.ClientId);
        Assert.Equal(invoice.Id, balanceTransaction.InvoiceId);
        Assert.Equal(payment.Id, balanceTransaction.PaymentId);
        Assert.Equal(2_000m, balanceTransaction.Amount);
        Assert.Equal(ClientBalanceTransactionType.Overpayment, balanceTransaction.Type);
        Assert.Equal(ClientBalanceDirection.Credit, balanceTransaction.Direction);
        Assert.Equal($"money-operation-overpayment:{operation.Id}", balanceTransaction.ExternalKey);
    }

    [Fact]
    public async Task LinkInvoice_PreservesClientSignatureRequirement_WhenPaymentClosesInvoice()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "SIG-33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "SIG-33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            InvoiceWorkflowStatus = InvoiceWorkflowStatus.RequiresClientSignature,
            Amount = 25_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id },
            CancellationToken.None);

        Assert.IsType<OkObjectResult>(action);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Completed, payment.Status);
        Assert.Equal(25_000m, payment.PaidAmount);
        Assert.True(payment.IsPaid);
        Assert.Equal(InvoiceWorkflowStatus.RequiresClientSignature, payment.InvoiceWorkflowStatus);
    }

    [Fact]
    public async Task ApplyClientBalanceCreditAfterMoneyOperationOverpayment_DoesNotCreateNewMoneyOperation()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var client = new Client
        {
            Name = "Ахмедова Айтан Рафик Кызы",
            CreatedAt = DateTime.UtcNow,
        };
        var firstInvoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var secondInvoice = new Invoice
        {
            Number = "34",
            Date = new DateTime(2026, 4, 21),
            CreatedAt = DateTime.UtcNow,
        };
        var firstPayment = new Payment
        {
            SellerCompanyId = companyId,
            Client = client,
            Invoice = firstInvoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 15_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var secondPayment = new Payment
        {
            SellerCompanyId = companyId,
            Client = client,
            Invoice = secondInvoice,
            Account = "34",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 10_000m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 21),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 17_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.AddRange(firstPayment, secondPayment);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var linkAction = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = firstInvoice.Id },
            CancellationToken.None);
        Assert.IsType<OkObjectResult>(linkAction);

        var applyResult = await ClientBalanceService.ApplyCreditAsync(
            db,
            client.Id,
            secondPayment.Id,
            1_500m,
            new DateTime(2026, 4, 30, 10, 0, 0, DateTimeKind.Utc),
            httpContext: null,
            CancellationToken.None);
        await db.SaveChangesAsync();

        Assert.True(applyResult.Success);
        Assert.Equal(1_500m, applyResult.AppliedAmount);
        Assert.Equal(1, await db.MoneyOperations.CountAsync());
        Assert.Equal(500m, await ClientBalanceService.GetBalanceAsync(db, client.Id));

        var refreshedSecondPayment = await db.Payments.SingleAsync(item => item.Id == secondPayment.Id);
        Assert.Equal(1_500m, refreshedSecondPayment.PaidAmount);
        Assert.Equal(PaymentStatus.Overdue, refreshedSecondPayment.Status);
        Assert.Contains("Зачтено с баланса контрагента", refreshedSecondPayment.SystemNotes);

        var balanceTransactions = await db.ClientBalanceTransactions
            .OrderBy(item => item.Id)
            .ToListAsync();
        Assert.Equal(2, balanceTransactions.Count);
        Assert.Equal(ClientBalanceTransactionType.Overpayment, balanceTransactions[0].Type);
        Assert.Equal(ClientBalanceDirection.Credit, balanceTransactions[0].Direction);
        Assert.Equal(ClientBalanceTransactionType.CreditApplied, balanceTransactions[1].Type);
        Assert.Equal(ClientBalanceDirection.Debit, balanceTransactions[1].Direction);
    }

    [Fact]
    public async Task LinkInvoice_MarksBankOperationAsMatched_WhenAmountFitsOutstanding()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 15_000m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 10_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest
            {
                InvoiceId = invoice.Id,
                Comment = "Проверено оператором",
            },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var result = Assert.IsType<MoneyOperation>(ok.Value);
        Assert.Equal(invoice.Id, result.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, result.MatchStatus);
        Assert.Equal("Проверено оператором", result.MatchComment);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Completed, payment.Status);
        Assert.Equal(25_000m, payment.PaidAmount);
        Assert.True(payment.IsPaid);
        Assert.Contains("Деньги", payment.SystemNotes);
    }

    [Fact]
    public async Task LinkInvoice_AppliesPartialMoneyOperationToInvoicePayment()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 5_000m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            PaidAmount = 10_000m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        Assert.IsType<MoneyOperation>(ok.Value);

        var payment = await db.Payments.SingleAsync();
        Assert.Equal(PaymentStatus.Processing, payment.Status);
        Assert.Equal(15_000m, payment.PaidAmount);
        Assert.False(payment.IsPaid);
        Assert.Equal(new DateTime(2026, 4, 29), payment.LastPaymentDate);
    }

    [Fact]
    public async Task LinkInvoice_MarksEMoneyOperationAsMatched_WhenAmountFitsOutstanding()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.EMoney, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "44",
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.EMoney,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 7_500m,
            Date = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyOperations.Add(operation);
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = "44",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 7_500m,
            PaidAmount = 0m,
            Date = new DateTime(2026, 4, 20),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var action = await controller.LinkInvoice(
            operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id },
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action);
        var result = Assert.IsType<MoneyOperation>(ok.Value);
        Assert.Equal(invoice.Id, result.LinkedInvoiceId);
        Assert.Equal(MoneyOperationMatchStatus.Matched, result.MatchStatus);
        Assert.Equal("44", result.PaidInvoiceNumber);
        Assert.Contains("Денежная операция", result.MatchComment);
    }

    [Fact]
    public async Task ImportBankStatement_ReadsWindows1251AndIncomeExpenseColumns()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateBankImportControllerAsync(db));
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding(1251).GetBytes(
            "Дата операции;Поступило;Списано;Плательщик;Назначение платежа;Документ\n" +
            "29.04.2026;25 000,50;;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;201\n" +
            "30.04.2026;;1 200,25;Банк;Комиссия;202\n");

        var action = await controller.ImportBankStatement(CreateFormFile(bytes, "statement.txt"), CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(2, result.Created);

        var operations = await db.MoneyOperations.OrderBy(item => item.Date).ToListAsync();
        Assert.Collection(
            operations,
            income =>
            {
                Assert.Equal(MoneyOperationDirection.Income, income.Direction);
                Assert.Equal(25_000.50m, income.Amount);
                Assert.Equal("Ахмедова Айтан Рафик Кызы", income.CounterpartyName);
            },
            expense =>
            {
                Assert.Equal(MoneyOperationDirection.Expense, expense.Direction);
                Assert.Equal(1_200.25m, expense.Amount);
                Assert.Equal("Банк", expense.CounterpartyName);
            });
    }

    [Fact]
    public async Task ImportBankStatement_ReadsClientBankExchangeTxtAndOneCExtension()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateBankImportControllerAsync(db, selectedBankAccountNumber: "40702810900000000001"));
        var content =
            "1CClientBankExchange\n" +
            "ВерсияФормата=1.03\n" +
            "РасчСчет=40702810900000000001\n" +
            "СекцияДокумент=Платежное поручение\n" +
            "Номер=401\n" +
            "Дата=29.04.2026\n" +
            "Сумма=25000\n" +
            "Плательщик=Ахмедова Айтан Рафик Кызы\n" +
            "ПлательщикСчет=40817810000000000001\n" +
            "Получатель=ООО ЭлПит\n" +
            "ПолучательСчет=40702810900000000001\n" +
            "НазначениеПлатежа=Оплата по счету №33\n" +
            "КонецДокумента\n" +
            "СекцияДокумент=Платежное поручение\n" +
            "Номер=402\n" +
            "Дата=30.04.2026\n" +
            "Сумма=1200\n" +
            "Плательщик=ООО ЭлПит\n" +
            "ПлательщикСчет=40702810900000000001\n" +
            "Получатель=Банк\n" +
            "ПолучательСчет=30101810000000000001\n" +
            "НазначениеПлатежа=Комиссия банка\n" +
            "КонецДокумента\n" +
            "КонецФайла\n";

        var action = await controller.ImportBankStatement(CreateFormFile(content, "1c-bank.txt"), CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(2, result.RowsRead);
        Assert.Equal(2, result.Created);

        var operations = await db.MoneyOperations.OrderBy(item => item.Date).ToListAsync();
        Assert.Collection(
            operations,
            income =>
            {
                Assert.Equal(MoneyOperationDirection.Income, income.Direction);
                Assert.Equal(25_000m, income.Amount);
                Assert.Equal("Ахмедова Айтан Рафик Кызы", income.CounterpartyName);
                Assert.Equal("401", income.PaymentOrderNumber);
                Assert.Equal("40702810900000000001", income.AccountName);
            },
            expense =>
            {
                Assert.Equal(MoneyOperationDirection.Expense, expense.Direction);
                Assert.Equal(1_200m, expense.Amount);
                Assert.Equal("Банк", expense.CounterpartyName);
                Assert.Equal("402", expense.PaymentOrderNumber);
            });

        var oneCExtensionAction = await controller.ImportBankStatement(
            CreateFormFile(
                content
                    .Replace("Номер=401", "Номер=403", StringComparison.Ordinal)
                    .Replace("Номер=402", "Номер=404", StringComparison.Ordinal),
                "client-bank.1c"),
            CancellationToken.None);
        var oneCExtensionOk = Assert.IsType<OkObjectResult>(oneCExtensionAction.Result);
        var oneCExtensionResult = Assert.IsType<BankStatementImportResultDto>(oneCExtensionOk.Value);
        Assert.Equal(2, oneCExtensionResult.RowsRead);
        Assert.Equal(2, oneCExtensionResult.Created);
    }

    [Fact]
    public async Task ImportBankStatement_SkipsExistingCompletedBankPayments()
    {
        await using var db = await CreateContextAsync();
        db.Payments.Add(new Payment
        {
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 25_000m,
            PaidAmount = 25_000m,
            Date = new DateTime(2026, 4, 29),
            PlannedDate = new DateTime(2026, 4, 29),
            PaidDate = new DateTime(2026, 4, 29),
            LastPaymentDate = new DateTime(2026, 4, 29),
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            PaymentOrderNumber = "301",
            Description = "Оплата по счету №33",
        });
        await db.SaveChangesAsync();

        var controller = (await CreateBankImportControllerAsync(db));
        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;Ахмедова Айтан Рафик Кызы;Оплата по счету №33;301\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(0, result.Created);
        Assert.Equal(1, result.Skipped);
        Assert.Empty(await db.MoneyOperations.ToListAsync());
    }

    [Fact]
    public async Task UpdateMoneyOperation_WithLinkedInvoice_MarksOperationAsMatched()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var invoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        var operation = new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            CounterpartyName = "Ахмедова Айтан Рафик Кызы",
            Amount = 25_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 29),
            RecognitionDate = new DateTime(2026, 4, 29),
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
            CreatedAt = DateTime.UtcNow,
        };
        db.Invoices.Add(invoice);
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();

        // An authorized invoice document is required before accepting its link.
        db.Payments.Add(new Payment
        {
            SellerCompanyId = companyId,
            InvoiceId = invoice.Id,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = operation.Amount,
            Account = invoice.Number,
            AccountDate = invoice.Date,
            Date = invoice.Date,
            PlannedDate = invoice.Date,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));
        var updateAction = await controller.Update(operation.Id, new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = operation.Source,
            Direction = operation.Direction,
            AccountingType = operation.AccountingType,
            AccountName = operation.AccountName,
            CounterpartyName = operation.CounterpartyName,
            Amount = operation.Amount,
            Currency = operation.Currency,
            Date = operation.Date,
            RecognitionDate = operation.RecognitionDate,
            LinkedInvoiceId = invoice.Id,
            MatchComment = "Оплата по выписке",
        });

        var ok = Assert.IsType<OkObjectResult>(updateAction);
        var updated = Assert.IsType<MoneyOperation>(ok.Value);
        Assert.Equal(invoice.Id, updated.LinkedInvoiceId);
        Assert.Equal("33", updated.PaidInvoiceNumber);
        Assert.Equal("33", updated.PaidAccountName);
        Assert.Equal(MoneyOperationMatchStatus.Matched, updated.MatchStatus);
        Assert.NotNull(updated.MatchedAt);

        var page = await GetMoneyPageAsync(controller, MoneyOperationSource.Bank);
        var item = Assert.Single(page.Items);
        Assert.Equal(invoice.Id, item.LinkedInvoiceId);
        Assert.Equal("33", item.LinkedInvoiceNumber);
        Assert.Equal(MoneyOperationMatchStatus.Matched, item.MatchStatus);
        Assert.Equal("Оплата по выписке", item.MatchComment);
    }

    [Fact]
    public async Task GetPaged_WithLinkedInvoiceId_ReturnsOnlyEditableInvoiceMoneyOperations()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var actor = await CreateUserAsync(db, "synthetic-invoice-filter-admin@fixture.local", "Администратор журнала", roleName: "admin");
        var moneyAccount = new MoneyAccount { Name = "Банк старого сценария", CompanyId = companyId, Source = MoneyOperationSource.Bank, Currency = "RUB" };
        db.MoneyAccounts.Add(moneyAccount);
        await db.SaveChangesAsync();
        var targetInvoice = new Invoice
        {
            Number = "33",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        };
        var otherInvoice = new Invoice
        {
            Number = "34",
            Date = new DateTime(2026, 4, 30),
            CreatedAt = DateTime.UtcNow,
        };

        db.Invoices.AddRange(targetInvoice, otherInvoice);
        await db.SaveChangesAsync();

        db.MoneyOperations.AddRange(
            new MoneyOperation
            {
                MoneyAccountId = moneyAccount.Id,
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = 25_000m,
                Date = new DateTime(2026, 4, 29),
                Purpose = "Оплата по счёту №33",
                LinkedInvoiceId = targetInvoice.Id,
                MatchStatus = MoneyOperationMatchStatus.Matched,
                CreatedAt = DateTime.UtcNow,
            },
            new MoneyOperation
            {
                MoneyAccountId = moneyAccount.Id,
                Source = MoneyOperationSource.Bank,
                Direction = MoneyOperationDirection.Income,
                AccountingType = MoneyOperationAccountingType.Fact,
                Amount = 10_000m,
                Date = new DateTime(2026, 4, 30),
                Purpose = "Оплата по счёту №34",
                LinkedInvoiceId = otherInvoice.Id,
                MatchStatus = MoneyOperationMatchStatus.Matched,
                CreatedAt = DateTime.UtcNow,
            });

        var representativeInvoicePayment = new Payment
        {
            SellerCompanyId = companyId,
            InvoiceId = targetInvoice.Id,
            Account = "33",
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 100_000m,
            PaidAmount = 100_000m,
            Date = new DateTime(2026, 4, 29),
            PaidDate = new DateTime(2026, 4, 29),
            Description = "Служебная запись счёта №33",
            CreatedAt = DateTime.UtcNow,
        };
        var actualLinkedPayment = new Payment
        {
            SellerCompanyId = companyId,
            InvoiceId = targetInvoice.Id,
            Account = "33",
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Completed,
            Amount = 5_000m,
            PaidAmount = 5_000m,
            Date = new DateTime(2026, 4, 29),
            PaidDate = new DateTime(2026, 4, 29),
            Description = "Наличный платёж по счёту №33",
            CreatedAt = DateTime.UtcNow,
        };
        db.Payments.AddRange(representativeInvoicePayment, actualLinkedPayment);
        await db.SaveChangesAsync();

        var controller = CreateController(db, actor.Id);

        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: null,
            direction: null,
            accountingType: null,
            accountName: null,
            linkedInvoiceId: targetInvoice.Id,
            search: null,
            page: 1,
            pageSize: 25);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);

        Assert.Equal(1, page.Total);
        Assert.All(page.Items, item => Assert.Equal(targetInvoice.Id, item.LinkedInvoiceId));
        Assert.DoesNotContain(page.Items, item => item.RelatedPaymentId == actualLinkedPayment.Id);
        Assert.DoesNotContain(page.Items, item => item.RelatedPaymentId == representativeInvoicePayment.Id);
        Assert.DoesNotContain(page.Items, item => item.Amount == 100_000m);
        Assert.DoesNotContain(page.Items, item => item.Amount == 5_000m);
        Assert.Contains(page.Items, item => !item.IsReadonly && item.Purpose == "Оплата по счёту №33");
        Assert.DoesNotContain(page.Items, item => item.LinkedInvoiceId == otherInvoice.Id);
    }

    [Fact]
    public async Task ImportBankStatement_CreatesOperationsAsClarificationRequired()
    {
        await using var db = await CreateContextAsync();
        db.MoneyAccounts.Add(new MoneyAccount
        {
            Name = "Основной банк",
            Source = MoneyOperationSource.Bank,
            BankAccountNumber = "40702810900000000001",
            Currency = "RUB",
            IsDefault = true,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Сумма;Счёт;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;40702810900000000001;Ахмедова Айтан Рафик Кызы;Оплата по счёту №33;301\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        var operationDto = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operationDto.MatchStatus);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
        Assert.NotNull(operation.MoneyAccountId);
        Assert.Equal("Основной банк", operation.AccountName);

        var page = await GetMoneyPageAsync(controller, MoneyOperationSource.Bank);
        var item = Assert.Single(page.Items);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, item.MatchStatus);
    }

    [Fact]
    public async Task ImportBankStatement_AutoDetectsIncomeTypeFromPurpose()
    {
        await using var db = await CreateContextAsync();
        var incomeType = new IncomeType
        {
            Name = "Юридические услуги",
            PaymentType = PaymentType.Income,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var expenseType = new IncomeType
        {
            Name = "Банковская комиссия",
            PaymentType = PaymentType.Expense,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.IncomeTypes.AddRange(incomeType, expenseType);
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Поступило;Списано;Контрагент;Назначение;Номер\n" +
                "29.04.2026;25000;;ООО Ромашка;Оплата за юридические услуги по договору;401\n" +
                "30.04.2026;;1200;Банк;Банковская комиссия за обслуживание счета;402\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(2, result.Created);

        var operations = await db.MoneyOperations.OrderBy(item => item.Date).ToListAsync();
        Assert.Collection(
            operations,
            income =>
            {
                Assert.Equal(incomeType.Id, income.IncomeTypeId);
                Assert.Null(income.CategoryName);
            },
            expense =>
            {
                Assert.Equal(expenseType.Id, expense.IncomeTypeId);
                Assert.Null(expense.CategoryName);
            });

        var page = await GetMoneyPageAsync(controller, MoneyOperationSource.Bank);
        Assert.Contains(page.Items, item => item.CategoryName == "Юридические услуги");
        Assert.Contains(page.Items, item => item.CategoryName == "Банковская комиссия");
    }

    [Fact]
    public async Task ImportBankStatement_InfersCategoriesFromRealBankPurposes()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Поступило;Списано;Контрагент;Назначение;Номер\n" +
                "29.04.2026;12500;;ООО Клиент;Оплата по счету №15 за услуги по договору;501\n" +
                "29.04.2026;;590;АО Банк;Комиссия за РКО и обслуживание счета;502\n" +
                "30.04.2026;;8500;ИФНС №10;Уплата налога УСН за 1 квартал;503\n" +
                "30.04.2026;;40000;Иванов И.И.;Заработная плата за апрель по ведомости;504\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(4, result.Created);

        var operations = await db.MoneyOperations
            .OrderBy(item => item.PaymentOrderNumber)
            .ToDictionaryAsync(item => item.PaymentOrderNumber!);

        Assert.Equal("Оплата от клиентов", operations["501"].CategoryName);
        Assert.Equal("Банковская комиссия", operations["502"].CategoryName);
        Assert.Equal("Налоги и сборы", operations["503"].CategoryName);
        Assert.Equal("Зарплата", operations["504"].CategoryName);
        Assert.All(operations.Values, operation => Assert.Null(operation.IncomeTypeId));
    }

    [Fact]
    public async Task ImportBankStatement_UsesPurposeRulesToMatchIncomeType()
    {
        await using var db = await CreateContextAsync();
        var bankCommissionType = new IncomeType
        {
            Name = "Банковская комиссия",
            PaymentType = PaymentType.Expense,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.IncomeTypes.Add(bankCommissionType);
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Поступило;Списано;Контрагент;Назначение;Номер\n" +
                "29.04.2026;;590;АО Банк;Комиссия за РКО и обслуживание счета;601\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(1, result.Created);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(bankCommissionType.Id, operation.IncomeTypeId);
        Assert.Null(operation.CategoryName);
    }

    [Fact]
    public async Task ImportBankStatement_UsesManualUserRulesForCategoryAndIncomeType()
    {
        await using var db = await CreateContextAsync();
        var role = new Role
        {
            Name = "Bank rules role",
            Description = "Role for bank rules test",
            CreatedAt = DateTime.UtcNow,
        };
        var user = new User
        {
            Email = "bank-rules@example.test",
            PasswordHash = "hash",
            FullName = "Настройщик банка",
            Role = role,
            IsActive = true,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        var hostingType = new IncomeType
        {
            Name = "Облачная инфраструктура",
            PaymentType = PaymentType.Expense,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.Roles.Add(role);
        db.Users.Add(user);
        db.IncomeTypes.Add(hostingType);
        await db.SaveChangesAsync();
        db.UserSettings.Add(new UserSetting
        {
            UserId = user.Id,
            Key = "money.bankStatement.categoryRules",
            Value = $$"""
            {"rules":[{"enabled":true,"categoryName":"Облачная инфраструктура","paymentType":"Expense","keywords":"хостинг; cloud; vps","incomeTypeId":{{hostingType.Id}}}]}
            """,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db, user.Id));

        var action = await controller.ImportBankStatement(
            CreateFormFile(
                "Дата;Поступило;Списано;Контрагент;Назначение;Номер\n" +
                "29.04.2026;;3900;ООО Датацентр;Оплата cloud VPS и хостинг за май;701\n",
                "statement.csv"),
            CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(1, result.Created);

        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal(hostingType.Id, operation.IncomeTypeId);
        Assert.Null(operation.CategoryName);
    }

    [Fact]
    public async Task MoneyAccount_CreateOperation_BindsAccountAndFiltersById()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var account = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основной банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = true,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var otherAccount = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Резервный банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = false,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyAccounts.AddRange(account, otherAccount);
        await db.SaveChangesAsync();

        var controller = (await CreateAuthorizedJournalControllerAsync(db));
        var createAction = await controller.Create(new MoneyOperation
        {
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            MoneyAccountId = account.Id,
            AccountName = "Будет заменено",
            Amount = 25_000m,
            Currency = "",
            Date = new DateTime(2026, 4, 29),
            Purpose = "Оплата по счету №33",
        });

        var created = Assert.IsType<CreatedResult>(createAction);
        var operation = Assert.IsType<MoneyOperation>(created.Value);
        Assert.Equal(MoneyOperationSource.Bank, operation.Source);
        Assert.Equal(account.Id, operation.MoneyAccountId);
        Assert.Equal("Основной банк", operation.AccountName);
        Assert.Equal("RUB", operation.Currency);

        db.MoneyOperations.Add(new MoneyOperation
        {
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            MoneyAccountId = otherAccount.Id,
            AccountName = otherAccount.Name,
            Amount = 1_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 4, 29),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var pageAction = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: account.Id,
            accountName: null,
            search: null,
            page: 1,
            pageSize: 25);

        var ok = Assert.IsType<OkObjectResult>(pageAction.Result);
        var page = Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
        var item = Assert.Single(page.Items);
        Assert.Equal(account.Id, item.MoneyAccountId);
        Assert.Equal("Основной банк", item.MoneyAccountName);
    }

    [Fact]
    public async Task CreateBankIncomeWithoutInvoice_MarksOperationAsAdvanceRequiringClarification()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Основной счёт");
        var controller = (await CreateAuthorizedJournalControllerAsync(db));

        var createAction = await controller.Create(new MoneyOperation
        {
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            AccountName = "Основной счёт",
            Amount = 7_100m,
            Date = new DateTime(2026, 3, 2),
            CounterpartyName = "Винокуров Валерий Витальевич",
            Purpose = "Поступление без счета",
        });

        var created = Assert.IsType<CreatedResult>(createAction);
        var operation = Assert.IsType<MoneyOperation>(created.Value);
        Assert.True(operation.IsAdvancePayment);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
        Assert.Contains("не связано со счетом", operation.MatchComment);

        var saved = await db.MoneyOperations.SingleAsync();
        Assert.True(saved.IsAdvancePayment);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, saved.MatchStatus);
    }

    [Fact]
    public async Task ImportBankStatement_UnmatchedIncomeIsMarkedAsAdvanceRequiringClarification()
    {
        await using var db = await CreateContextAsync();
        var controller = (await CreateBankImportControllerAsync(db));
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        var bytes = Encoding.GetEncoding(1251).GetBytes(
            "Дата операции;Поступило;Списано;Плательщик;Назначение платежа;Документ\n" +
            "02.03.2026;7100;;Винокуров Валерий Витальевич;Поступление без счета;701\n");

        var action = await controller.ImportBankStatement(CreateFormFile(bytes, "advance-statement.txt"), CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(1, result.Created);
        var createdOperation = Assert.Single(result.Operations);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, createdOperation.MatchStatus);

        var saved = await db.MoneyOperations.SingleAsync();
        Assert.True(saved.IsAdvancePayment);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, saved.MatchStatus);
        Assert.Contains("не связано со счетом", saved.MatchComment);
    }

    [Fact]
    public async Task MoneyAccountsController_CreatesSingleDefaultPerSource()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var admin = await CreateUserAsync(db, "money-accounts-admin@example.test", "Администратор счетов", roleName: "admin");
        var controller = CreateMoneyAccountsController(db, admin.Id);

        var firstAction = await controller.Create(new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основной счет",
            Source = MoneyOperationSource.Bank,
            Currency = "rub",
            IsActive = true,
        }, CancellationToken.None);
        var firstCreated = Assert.IsType<CreatedAtActionResult>(firstAction.Result);
        var first = Assert.IsType<MoneyAccount>(firstCreated.Value);
        Assert.True(first.IsDefault);
        Assert.Equal("RUB", first.Currency);

        var secondAction = await controller.Create(new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Дополнительный счет",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = true,
            IsActive = true,
        }, CancellationToken.None);
        var secondCreated = Assert.IsType<CreatedAtActionResult>(secondAction.Result);
        var second = Assert.IsType<MoneyAccount>(secondCreated.Value);

        Assert.True(second.IsDefault);
        Assert.False(await db.MoneyAccounts.Where(item => item.Id == first.Id).Select(item => item.IsDefault).SingleAsync());
        Assert.True(await db.MoneyAccounts.Where(item => item.Id == second.Id).Select(item => item.IsDefault).SingleAsync());
    }

    [Fact]
    public async Task MoneyAccountsController_UpdateInactiveDefault_PromotesFallbackDefault()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var admin = await CreateUserAsync(db, "money-accounts-update-admin@example.test", "Администратор счетов", roleName: "admin");
        var primary = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основной банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = true,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var reserve = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Резервный банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = false,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyAccounts.AddRange(primary, reserve);
        await db.SaveChangesAsync();

        var controller = CreateMoneyAccountsController(db, admin.Id);
        var action = await controller.Update(primary.Id, new MoneyAccount
        {
            CompanyId = companyId,
            Name = primary.Name,
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsDefault = true,
            IsActive = false,
        }, CancellationToken.None);

        Assert.IsType<OkObjectResult>(action.Result);
        Assert.False(await db.MoneyAccounts.Where(item => item.Id == primary.Id).Select(item => item.IsDefault).SingleAsync());
        Assert.False(await db.MoneyAccounts.Where(item => item.Id == primary.Id).Select(item => item.IsActive).SingleAsync());
        Assert.True(await db.MoneyAccounts.Where(item => item.Id == reserve.Id).Select(item => item.IsDefault).SingleAsync());
    }

    [Fact]
    public async Task MoneyAccountsController_DeleteUsedDefault_PromotesFallbackDefault()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var admin = await CreateUserAsync(db, "money-accounts-delete-admin@example.test", "Администратор счетов", roleName: "admin");
        var primary = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основная касса",
            Source = MoneyOperationSource.Cash,
            Currency = "RUB",
            IsDefault = true,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        var reserve = new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Резервная касса",
            Source = MoneyOperationSource.Cash,
            Currency = "RUB",
            IsDefault = false,
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.MoneyAccounts.AddRange(primary, reserve);
        await db.SaveChangesAsync();
        db.MoneyOperations.Add(new MoneyOperation
        {
            Source = MoneyOperationSource.Cash,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            MoneyAccountId = primary.Id,
            AccountName = primary.Name,
            Amount = 1_000m,
            Currency = "RUB",
            Date = new DateTime(2026, 5, 1),
            CreatedAt = DateTime.UtcNow,
        });
        await db.SaveChangesAsync();

        var controller = CreateMoneyAccountsController(db, admin.Id);
        var action = await controller.Delete(primary.Id, CancellationToken.None);

        Assert.IsType<NoContentResult>(action);
        Assert.False(await db.MoneyAccounts.Where(item => item.Id == primary.Id).Select(item => item.IsDefault).SingleAsync());
        Assert.False(await db.MoneyAccounts.Where(item => item.Id == primary.Id).Select(item => item.IsActive).SingleAsync());
        Assert.True(await db.MoneyAccounts.Where(item => item.Id == reserve.Id).Select(item => item.IsDefault).SingleAsync());
    }

    [Fact]
    public async Task MoneyAccountsController_Create_ForbidsAdminClaimWhenDatabaseRoleIsNotAdmin()
    {
        await using var db = await CreateContextAsync();
        var user = await CreateUserAsync(db, "money-accounts-forbid@example.test", "Не администратор");
        var controller = CreateMoneyAccountsController(db, user.Id, isAdminClaim: true);

        var action = await controller.Create(new MoneyAccount
        {
            Name = "Скрытый счет",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        }, CancellationToken.None);

        Assert.IsType<ForbidResult>(action.Result);
        Assert.Empty(await db.MoneyAccounts.ToListAsync());
    }

    [Fact]
    public async Task MoneyAccountsController_Create_AllowsUserWithAdminRoleInDatabase()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var admin = await CreateUserAsync(db, "money-accounts-allow@example.test", "Администратор", roleName: "admin");
        var controller = CreateMoneyAccountsController(db, admin.Id, isAdminClaim: false);

        var action = await controller.Create(new MoneyAccount
        {
            CompanyId = companyId,
            Name = "Основной банк",
            Source = MoneyOperationSource.Bank,
            Currency = "RUB",
            IsActive = true,
        }, CancellationToken.None);

        Assert.IsType<CreatedAtActionResult>(action.Result);
        Assert.Equal(1, await db.MoneyAccounts.CountAsync());
    }

    [Theory]
    [InlineData(PaymentType.Income, "10000", "20000")]
    [InlineData(PaymentType.Expense, "-10000", "-20000")]
    public async Task ImportBankStatement_DoesNotAllocateBatchAboveInvoiceRemainder(
        PaymentType type, string firstAmount, string secondAmount)
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice { Number = "913", Date = new DateTime(2026, 10, 12) };
        var payment = new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = type,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            Date = invoice.Date,
            CounterpartyName = "Синтетический контрагент",
        };
        db.Payments.Add(payment);
        await db.SaveChangesAsync();
        var controller = (await CreateBankImportControllerAsync(db));
        var action = await controller.ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            $"12.10.2026;{firstAmount};Синтетический контрагент;Оплата по счету №913;A1\n" +
            $"12.10.2026;{secondAmount};Синтетический контрагент;Оплата по счету №913;A2\n",
            "batch-remainder.csv"), CancellationToken.None);
        var result = Assert.IsType<BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(action.Result).Value);
        Assert.Equal(2, result.Created);
        var operations = await db.MoneyOperations.OrderBy(item => item.Id).ToListAsync();
        Assert.Equal(MoneyOperationMatchStatus.Matched, operations[0].MatchStatus);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operations[1].MatchStatus);
        Assert.Null(operations[1].LinkedInvoiceId);
        Assert.Equal(10_000m, (await db.Payments.SingleAsync()).PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.ToListAsync());
    }

    [Fact]
    public async Task ImportBankStatement_AllocatesSeveralPartialRowsWithinInvoiceRemainder()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice { Number = "914", Date = new DateTime(2026, 10, 12) };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Processing,
            Amount = 25_000m,
            PaidAmount = 5_000m,
            Date = invoice.Date,
            CounterpartyName = "Синтетический контрагент",
        });
        await db.SaveChangesAsync();
        var action = await (await CreateBankImportControllerAsync(db)).ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            "12.10.2026;8000;Синтетический контрагент;Оплата по счету №914;B1\n" +
            "12.10.2026;12000;Синтетический контрагент;Оплата по счету №914;B2\n" +
            "12.10.2026;100;Синтетический контрагент;Оплата по счету №914;B3\n",
            "partial-rows.csv"), CancellationToken.None);
        Assert.IsType<OkObjectResult>(action.Result);
        var operations = await db.MoneyOperations.OrderBy(item => item.Id).ToListAsync();
        Assert.All(operations.Take(2), item => Assert.Equal(MoneyOperationMatchStatus.Matched, item.MatchStatus));
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operations[2].MatchStatus);
        Assert.Equal(25_000m, (await db.Payments.SingleAsync()).PaidAmount);
    }

    [Theory]
    [InlineData(PaymentType.Income, "10000")]
    [InlineData(PaymentType.Expense, "-10000")]
    public async Task ImportBankStatement_AllocatesOneOperationAcrossInvoiceInstallments(PaymentType type, string amount)
    {
        await using var db = await CreateContextAsync();
        var date = new DateTime(2026, 10, 12);
        var invoice = new Invoice { Number = "915", Date = date };
        var parent = new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = type,
            Status = PaymentStatus.Pending,
            Amount = 12_000m,
            Date = date,
        };
        var first = new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Payment,
            Type = type,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            Date = date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var second = new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Payment,
            Type = type,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            Date = date.AddMonths(1),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        db.Payments.AddRange(parent, first, second);
        await db.SaveChangesAsync();
        var action = await (await CreateBankImportControllerAsync(db)).ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер\n" +
            $"12.10.2026;{amount};Синтетический контрагент;Оплата по счету №915;C1\n",
            "installments.csv"), CancellationToken.None);
        Assert.IsType<OkObjectResult>(action.Result);
        db.ChangeTracker.Clear();
        Assert.Equal(6_000m, (await db.Payments.SingleAsync(item => item.Id == first.Id)).PaidAmount);
        Assert.Equal(4_000m, (await db.Payments.SingleAsync(item => item.Id == second.Id)).PaidAmount);
        Assert.Equal(10_000m, (await db.Payments.SingleAsync(item => item.Id == parent.Id)).PaidAmount);
        Assert.Empty(await db.ClientBalanceTransactions.ToListAsync());
        Assert.Equal(MoneyOperationMatchStatus.Matched, (await db.MoneyOperations.SingleAsync()).MatchStatus);
    }

    [Fact]
    public async Task ImportBankStatement_DoesNotAutomaticallyAllocateForeignCurrencyAccount()
    {
        await using var db = await CreateContextAsync();
        var invoice = new Invoice { Number = "916", Date = new DateTime(2026, 10, 12) };
        db.Payments.Add(new Payment
        {
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 1_000m,
            Date = invoice.Date,
        });
        db.MoneyAccounts.Add(new MoneyAccount
        {
            Name = "Валютный тестовый",
            Source = MoneyOperationSource.Bank,
            BankAccountNumber = "40702810900000000002",
            Currency = "USD",
            IsActive = true,
        });
        await db.SaveChangesAsync();
        var action = await (await CreateBankImportControllerAsync(db)).ImportBankStatement(CreateFormFile(
            "Дата;Сумма;Контрагент;Назначение;Номер;Счет\n" +
            "12.10.2026;1000;Синтетический контрагент;Оплата по счету №916;D1;40702810900000000002\n",
            "foreign-currency.csv"), CancellationToken.None);
        var ok = Assert.IsType<OkObjectResult>(action.Result);
        var result = Assert.IsType<BankStatementImportResultDto>(ok.Value);
        Assert.Equal(1, result.Created);
        Assert.Empty(result.Errors);
        var operation = await db.MoneyOperations.SingleAsync();
        Assert.Equal("USD", operation.Currency);
        Assert.Equal(1_000m, operation.Amount);
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, operation.MatchStatus);
        Assert.Null(operation.LinkedInvoiceId);
        Assert.Equal(0m, (await db.Payments.SingleAsync()).PaidAmount);
    }

    [Fact]
    public async Task LinkInvoice_RepeatedPartialAllocationDoesNotPayTwiceOrRebind()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var date = new DateTime(2026, 10, 12);
        var invoice = new Invoice { Number = "917", Date = date };
        var otherInvoice = new Invoice { Number = "918", Date = date };
        db.Payments.AddRange(new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            Date = date,
        }, new Payment
        {
            SellerCompanyId = companyId,
            Invoice = otherInvoice,
            Account = otherInvoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 25_000m,
            Date = date,
        });
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 1_000m,
            Date = date,
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
        };
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        var controller = (await CreateAuthorizedJournalControllerAsync(db));
        Assert.IsType<OkObjectResult>(await controller.LinkInvoice(operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id }, CancellationToken.None));
        db.ChangeTracker.Clear();
        Assert.IsType<OkObjectResult>(await controller.LinkInvoice(operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id }, CancellationToken.None));
        Assert.IsType<BadRequestObjectResult>(await controller.LinkInvoice(operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = otherInvoice.Id }, CancellationToken.None));
        Assert.Equal(1_000m, (await db.Payments.SingleAsync(item => item.InvoiceId == invoice.Id)).PaidAmount);
        Assert.Equal(0m, (await db.Payments.SingleAsync(item => item.InvoiceId == otherInvoice.Id)).PaidAmount);
        Assert.Equal(invoice.Id, (await db.MoneyOperations.SingleAsync()).LinkedInvoiceId);
    }

    [Fact]
    public async Task LinkInvoice_InstallmentOverpaymentCreditsOnlyRemainderAfterAllInstallments()
    {
        await using var db = await CreateContextAsync();
        var companyId = await RegisterAccountCompanyAsync(db);
        var moneyAccount = await CreateRegisteredMoneyAccountAsync(db, companyId, MoneyOperationSource.Bank, "Синтетический счёт разнесения");
        var date = new DateTime(2026, 10, 12);
        var invoice = new Invoice { Number = "919", Date = date };
        var client = new Client { Name = "Синтетический клиент рассрочки", IsActive = true };
        var parent = new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Client = client,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Invoice,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 12_000m,
            Date = date,
        };
        var first = new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Client = client,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            Date = date,
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var second = new Payment
        {
            SellerCompanyId = companyId,
            Invoice = invoice,
            Client = client,
            Account = invoice.Number,
            DocumentKind = DocumentKind.Payment,
            Type = PaymentType.Income,
            Status = PaymentStatus.Pending,
            Amount = 6_000m,
            Date = date.AddMonths(1),
            SystemNotes = InvoiceManagedPaymentRules.InstallmentPaymentMarker,
        };
        var operation = new MoneyOperation
        {
            Currency = "RUB",
            MoneyAccountId = moneyAccount.Id,
            Source = MoneyOperationSource.Bank,
            Direction = MoneyOperationDirection.Income,
            AccountingType = MoneyOperationAccountingType.Fact,
            Amount = 15_000m,
            Date = date,
            MatchStatus = MoneyOperationMatchStatus.ClarificationRequired,
        };
        db.Payments.AddRange(parent, first, second);
        db.MoneyOperations.Add(operation);
        await db.SaveChangesAsync();
        Assert.IsType<OkObjectResult>(await (await CreateAuthorizedJournalControllerAsync(db)).LinkInvoice(operation.Id,
            new MoneyOperationsController.LinkMoneyOperationInvoiceRequest { InvoiceId = invoice.Id }, CancellationToken.None));
        db.ChangeTracker.Clear();
        Assert.Equal(6_000m, (await db.Payments.SingleAsync(item => item.Id == first.Id)).PaidAmount);
        Assert.Equal(6_000m, (await db.Payments.SingleAsync(item => item.Id == second.Id)).PaidAmount);
        Assert.Equal(12_000m, (await db.Payments.SingleAsync(item => item.Id == parent.Id)).PaidAmount);
        Assert.Equal(3_000m, (await db.ClientBalanceTransactions.SingleAsync()).Amount);
    }

    private static Task<PaymentContext> CreateContextAsync()
        => SqliteTestContextFactory.CreateAsync();

    private static async Task<User> CreateUserAsync(
        PaymentContext db,
        string email,
        string fullName,
        bool isActive = true,
        string roleName = "money-user")
    {
        var role = await db.Roles.FirstOrDefaultAsync(item => item.Name == roleName);
        if (role is null)
        {
            role = new Role
            {
                Name = roleName,
                Description = $"{roleName} test role",
                CreatedAt = DateTime.UtcNow,
            };
            db.Roles.Add(role);
            await db.SaveChangesAsync();
        }

        var user = new User
        {
            Email = email,
            PasswordHash = "hash",
            FullName = fullName,
            RoleId = role.Id,
            IsActive = isActive,
            IsApproved = true,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow,
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static MoneyAccountsController CreateMoneyAccountsController(
        PaymentContext db,
        int userId,
        bool isAdminClaim = true)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString()),
        };
        if (isAdminClaim)
        {
            claims.Add(new Claim(ClaimTypes.Role, "admin"));
        }

        return new MoneyAccountsController(db)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth")),
                },
            },
        };
    }

    private static async Task<MoneyAccount> CreateRegisteredMoneyAccountAsync(
        PaymentContext db, int companyId, MoneyOperationSource source, string name, string currency = "RUB")
    {
        var account = new MoneyAccount
        {
            CompanyId = companyId,
            Source = source,
            Name = name,
            Currency = currency,
            IsActive = true,
        };
        db.MoneyAccounts.Add(account);
        await db.SaveChangesAsync();
        return account;
    }

    private static async Task<MoneyOperationsController> CreateAuthorizedJournalControllerAsync(PaymentContext db)
    {
        // Opt in from money workflow tests without a role-boundary assertion.
        // Anonymous/role-boundary tests continue to use CreateController explicitly.
        var actor = await CreateUserAsync(db, "journal-admin@fixture.local", "Администратор тестового журнала", roleName: "admin");
        return CreateController(db, actor.Id);
    }

    private static MoneyOperationsController CreateController(PaymentContext db, int? userId = null, bool isAdminClaim = true)
    {
        var controller = new MoneyOperationsController(db, NullLogger<MoneyOperationsController>.Instance);
        if (userId.HasValue)
        {
            var claims = new List<Claim>
            {
                new(ClaimTypes.NameIdentifier, userId.Value.ToString()),
            };
            if (isAdminClaim)
            {
                claims.Add(new Claim(ClaimTypes.Role, "admin"));
            }

            controller.ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth")),
                },
            };
            // Existing journal behavior tests represent the current client contract.
            controller.Request.Headers["X-PayPlanner-Currency-Contract"] = "1";
        }

        return controller;
    }

    private static (string TimeZoneId, DateTime ProfileToday) ResolveTimeZoneWithDifferentLocalDate()
    {
        var nowUtc = DateTime.UtcNow;
        var utcToday = nowUtc.Date;
        foreach (var timeZoneId in new[]
        {
            "Pacific/Kiritimati",
            "Line Islands Standard Time",
            "Pacific/Pago_Pago",
            "Samoa Standard Time",
        })
        {
            var timeZone = CalendarTimeZoneHelper.ResolveTimeZone(timeZoneId);
            var profileToday = CalendarTimeZoneHelper.ToUserLocal(nowUtc, timeZone).Date;
            if (profileToday != utcToday)
            {
                return (timeZone.Id, profileToday);
            }
        }

        throw new InvalidOperationException("No test timezone with a local date different from UTC was found.");
    }

    private static async Task<MoneyOperationsPageResponse> GetMoneyPageAsync(
        MoneyOperationsController controller,
        MoneyOperationSource source)
    {
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: source,
            direction: null,
            accountingType: null,
            accountName: null,
            search: null,
            page: 1,
            pageSize: 25);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        return Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
    }

    private static async Task<MoneyOperationsPageResponse> SearchMoneyJournalAsync(
        MoneyOperationsController controller,
        string search)
    {
        var action = await controller.GetPaged(
            from: new DateTime(2026, 4, 1),
            to: new DateTime(2026, 4, 30),
            source: MoneyOperationSource.Bank,
            direction: null,
            accountingType: null,
            moneyAccountId: null,
            accountName: null,
            categoryName: null,
            linkedInvoiceId: null,
            search: search,
            page: 1,
            pageSize: 25,
            ct: CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(action.Result);
        return Assert.IsType<MoneyOperationsPageResponse>(ok.Value);
    }

    private static IFormFile CreateFormFile(string content, string fileName)
    {
        var bytes = Encoding.UTF8.GetBytes(content);
        return CreateFormFile(bytes, fileName);
    }

    private static IFormFile CreateFormFile(byte[] bytes, string fileName)
    {
        var stream = new MemoryStream(bytes);
        return new FormFile(stream, 0, bytes.Length, "file", fileName)
        {
            Headers = new HeaderDictionary(),
            ContentType = "text/csv",
        };
    }

    private static void AssertPrintHtmlHasNoGeneratedTimestamp(string? html)
    {
        Assert.NotNull(html);
        Assert.DoesNotContain("Дата печати", html);
        Assert.DoesNotContain("Сформировано:", html);
        Assert.DoesNotContain("Generated", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("DateTime", html);
        Assert.DoesNotContain("new Date", html, StringComparison.OrdinalIgnoreCase);
    }

    private static void AssertPrintHtmlUsesSharedDocumentStyle(string? html)
    {
        Assert.NotNull(html);
        Assert.Contains("* { box-sizing: border-box; }", html);
        Assert.True(
            html.Contains("font-family: Arial, \"DejaVu Sans\", sans-serif;", StringComparison.Ordinal) ||
            html.Contains("font-family: \"DejaVu Sans Condensed\", sans-serif;", StringComparison.Ordinal) ||
            html.Contains("font-family: \"Cash Order Arial\", Arial, sans-serif;", StringComparison.Ordinal),
            "Print HTML should use one of the supported document font stacks.");
        Assert.Contains("-webkit-print-color-adjust: exact !important;", html);
        Assert.Contains("print-color-adjust: exact !important;", html);
    }

    private sealed class FakeMoneyJournalPdfService : IInvoiceDocumentPdfService
    {
        private readonly byte[] _bytes;
        private readonly Action<string> _assertHtml;

        public FakeMoneyJournalPdfService(byte[] bytes, Action<string> assertHtml)
        {
            _bytes = bytes;
            _assertHtml = assertHtml;
        }

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            _assertHtml(html);
            return Task.FromResult(_bytes);
        }
    }

    private sealed class FakeInvoiceDocumentPdfService : IInvoiceDocumentPdfService
    {
        private readonly byte[] _bytes;

        public FakeInvoiceDocumentPdfService(byte[] bytes)
        {
            _bytes = bytes;
        }

        public Task<byte[]> RenderAsync(string html, CancellationToken ct = default)
        {
            Assert.Contains("ПКО-2026-0001", html);
            Assert.Contains("Ахмедова Айтан Рафик Кызы", html);
            return Task.FromResult(_bytes);
        }
    }
}
