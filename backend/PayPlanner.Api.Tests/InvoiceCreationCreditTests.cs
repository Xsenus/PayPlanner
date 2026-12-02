using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;
using RecordingMail = PayPlanner.Api.Tests.ContractTerminationReconciliationEmailTests.RecordingMail;

namespace PayPlanner.Api.Tests;

public sealed class InvoiceCreationCreditTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false, false)]
    [InlineData(true, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, true, true)]
    public async Task AppliesConfirmedAmountOnceAndReturnsScopedCreditOnCancellation(bool postgres, bool organization, bool installments)
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(postgres, template);
        var db = fixture.Db;
        var (request, company, other) = await SeedAsync(db, organization);
        var controller = Controller(db, Actor);
        Assert.Equal(40_000m, (await Quote()).GetProperty("balance").GetDecimal());
        Assert.Equal(100_000m, (await Quote(other.Id)).GetProperty("balance").GetDecimal());
        var mismatchedRequest = request.CreationCredit! with { SellerCompanyId = other.Id };
        request.CreationCredit = mismatchedRequest;
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.CreationCredit = mismatchedRequest with { SellerCompanyId = company.Id, Amount = 40_000.01m };
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.CreationCredit = request.CreationCredit with { Amount = installments ? 40_000m : 12_345.67m };
        Assert.Empty(await db.Invoices.ToArrayAsync());
        Assert.Empty(await db.BalanceApplicationReceipts.ToArrayAsync());
        if (installments)
        {
            request.InstallmentPlan = new()
            {
                Total = 50_000m,
                ToPay = 50_000m,
                Months = 2,
                StartDate = request.Date,
                Items =
                [
                    new() { Sequence = 1, Date = request.Date.AddDays(10), Payment = 25_000m, Principal = 25_000m },
                    new() { Sequence = 1, Date = request.Date.AddDays(30), Payment = 25_000m, Principal = 25_000m },
                ],
            };
            Assert.IsType<BadRequestObjectResult>((await controller.Create(request, default)).Result);
            Assert.Empty(await db.Invoices.ToArrayAsync());
            Assert.Empty(await db.Payments.ToArrayAsync());
            request.InstallmentPlan.Items[1].Sequence = 2;
        }

        var saved = Saved(await controller.Create(request, default));
        Assert.Equal(company.Id, saved.SellerCompanyId);
        Assert.Equal(50_000m, saved.Amount);
        Assert.Equal(request.CreationCredit.Amount, saved.PaidAmount);
        Assert.Equal(saved.Amount - request.CreationCredit.Amount, saved.OutstandingAmount);
        Assert.Equal(saved.Id, Saved(await controller.Create(request, default)).Id);
        request.Description = "Изменённый повтор";
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        Assert.Single(await db.Invoices.ToArrayAsync());
        var entries = await db.ClientBalanceTransactions.AsNoTracking().Where(item => item.Direction == ClientBalanceDirection.Debit)
            .OrderBy(item => item.PaymentId).ToArrayAsync();
        Assert.All(entries, row => Assert.Equal(company.Id, row.SellerCompanyId));
        Assert.Equal(installments ? new[] { 25_000m, 15_000m } : new[] { 12_345.67m }, entries.Select(item => item.Amount));
        Assert.Equal(40_000m - request.CreationCredit.Amount, (await Quote()).GetProperty("balance").GetDecimal());
        Assert.Equal(100_000m, (await Quote(other.Id)).GetProperty("balance").GetDecimal());
        if (installments)
        {
            var scheduled = await db.Payments.AsNoTracking().Where(item => item.InvoiceId == saved.InvoiceEntityId && item.Id != saved.Id)
                .OrderBy(item => item.PlannedDate).ToArrayAsync();
            Assert.Equal(new[] { 25_000m, 15_000m }, scheduled.Select(item => item.PaidAmount));
            Assert.Equal(request.InstallmentPlan!.Items.Select(item => item.Date.Date), scheduled.Select(item => item.PlannedDate.Date));
            Assert.Equal(PaymentStatus.Completed, scheduled[0].Status);
            Assert.Equal(scheduled[0].PaidDate, scheduled[0].Date);
            Assert.Null(scheduled[1].PaidDate);
        }
        Assert.IsType<BadRequestObjectResult>((await controller.SetSeller(saved.Id, new() { CompanyId = other.Id }, default)).Result);
        var cancel = new CancelInvoiceRequest { Reason = "Синтетическое аннулирование", ReceivedMoneyAction = InvoiceCancellationMoneyAction.Refund };
        if (!installments)
        {
            await db.Payments.Where(item => item.Id == saved.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.PaidAmount, saved.PaidAmount + 800m));
        }
        var cancelled = await controller.Cancel(saved.Id, cancel, default);
        Assert.True(cancelled.Result is OkObjectResult, cancelled.Result is ObjectResult error ? JsonSerializer.Serialize(error.Value) : cancelled.Result?.GetType().Name);
        Assert.Equal(PaymentStatus.Cancelled, Assert.IsType<InvoiceDto>(((OkObjectResult)cancelled.Result!).Value).Status);
        var restoration = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync(item => item.Type == ClientBalanceTransactionType.AdvanceFromCancelledInvoice);
        Assert.Equal(company.Id, restoration.SellerCompanyId);
        Assert.Equal(request.CreationCredit.Amount, restoration.Amount);
        Assert.Equal(40_000m, (await Quote()).GetProperty("balance").GetDecimal());
        if (installments) Assert.Empty(await db.MoneyOperations.ToArrayAsync());
        else Assert.Equal(800m, (await db.MoneyOperations.AsNoTracking().SingleAsync()).Amount);
        Assert.IsType<OkObjectResult>((await controller.Cancel(saved.Id, cancel, default)).Result);
        Assert.Single(await db.BalanceApplicationReceipts.ToArrayAsync());

        async Task<JsonElement> Quote(int? sellerId = null)
        {
            var result = Assert.IsType<OkObjectResult>(
                await controller.GetCreationCredit(request.ClientId, request.LegalEntityId, sellerId, null, default));
            return JsonSerializer.SerializeToElement(result.Value);
        }
    }

    [Fact]
    public async Task ScopedEmployeeCanFullyPayInvoiceButCannotUseAnotherCompany()
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(false, template);
        var db = fixture.Db;
        var (request, company, other) = await SeedAsync(db, false);
        var role = new Role { Name = "invoice-creation-credit" };
        foreach (var section in new[] { RolePermissionCatalog.Accounts, RolePermissionCatalog.Payments, RolePermissionCatalog.Clients })
            role.Permissions.Add(new() { Section = section, CanView = true, CanCreate = true, CanEdit = true, ViewScope = DataVisibilityScope.All });
        var staff = new User
        {
            Email = "credit-editor@example.test",
            FullName = "Сотрудник",
            PasswordHash = "unused",
            IsActive = true,
            IsApproved = true,
            IsEmployee = true,
            Role = role
        };
        db.Add(staff);
        await db.SaveChangesAsync();
        db.Add(new UserCompanyAccess { UserId = staff.Id, LegalEntityId = company.Id });
        await db.SaveChangesAsync();
        var controller = Controller(db, staff.Id);
        var hidden = Assert.IsType<OkObjectResult>(await controller.GetCreationCredit(request.ClientId, null, other.Id, null, default));
        Assert.Equal(0m, JsonSerializer.SerializeToElement(hidden.Value).GetProperty("balance").GetDecimal());
        request.SellerCompanyId = other.Id;
        request.CreationCredit = request.CreationCredit! with { SellerCompanyId = other.Id };
        Assert.IsType<ConflictObjectResult>((await controller.Create(request, default)).Result);
        request.SellerCompanyId = company.Id;
        request.Amount = 29_000m;
        request.CreationCredit = request.CreationCredit with { SellerCompanyId = company.Id, Amount = request.Amount };
        var invoice = Saved(await controller.Create(request, default));
        Assert.Equal(PaymentStatus.Completed, invoice.Status);
        Assert.Equal(0m, invoice.OutstandingAmount);
        Assert.Equal(29_000m, invoice.PaidAmount);
    }

    [Fact]
    public async Task MovingPaymentOnCancellationKeepsCompanyCreditAndCashSeparate()
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(false, template);
        var db = fixture.Db;
        var (request, company, other) = await SeedAsync(db, false);
        var controller = Controller(db, Actor);
        var source = Saved(await controller.Create(request, default));
        await db.Payments.Where(item => item.Id == source.Id).ExecuteUpdateAsync(set => set.SetProperty(item => item.PaidAmount, source.PaidAmount + 800m));
        var foreign = await TargetAsync(other.Id, "SYN-CREDIT-FOREIGN");
        var target = await TargetAsync(company.Id, "SYN-CREDIT-TARGET");
        var cancel = new CancelInvoiceRequest
        {
            Reason = "Синтетический перенос оплаты",
            ReceivedMoneyAction = InvoiceCancellationMoneyAction.Reallocate,
            TargetPaymentId = foreign.Id,
        };
        Assert.IsType<BadRequestObjectResult>((await controller.Cancel(source.Id, cancel, default)).Result);
        Assert.Equal(30_800m, await db.Payments.Where(item => item.Id == source.Id).Select(item => item.PaidAmount).SingleAsync());
        cancel.TargetPaymentId = target.Id;
        var result = await controller.Cancel(source.Id, cancel, default);
        Assert.True(result.Result is OkObjectResult, result.Result is ObjectResult error ? JsonSerializer.Serialize(error.Value) : result.Result?.GetType().Name);
        Assert.Equal(30_800m, await db.Payments.Where(item => item.Id == target.Id).Select(item => item.PaidAmount).SingleAsync());
        var debits = await db.ClientBalanceTransactions.AsNoTracking()
            .Where(item => item.PaymentId == target.Id && item.Direction == ClientBalanceDirection.Debit).ToArrayAsync();
        Assert.Equal(30_000m, Assert.Single(debits, item => item.SellerCompanyId == company.Id).Amount);
        Assert.Equal(800m, Assert.Single(debits, item => item.SellerCompanyId == null).Amount);

        async Task<InvoiceDto> TargetAsync(int seller, string number)
            => Saved(await controller.Create(new UpsertInvoiceRequest
            {
                Number = number,
                Amount = 50_000m,
                Date = request.Date,
                ClientId = request.ClientId,
                SellerCompanyId = seller,
            }, default));
    }

    [Fact]
    public async Task PostgresCompetingInvoicesCannotSpendTheSameBalance()
    {
        await using var fixture = await BankImportProvenanceModelTests.ModelDatabase.CreateFromModelTemplateAsync(true, template);
        var (request, _, _) = await SeedAsync(fixture.Db, false);
        var connection = fixture.Db.Database.GetConnectionString();
        await using var first = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(connection).Options);
        await using var second = new PostgreSqlPaymentContext(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(connection).Options);
        var other = JsonSerializer.Deserialize<UpsertInvoiceRequest>(JsonSerializer.Serialize(request))!;
        other.Number = "SYN-CREDIT-CONCURRENT";
        other.CreationCredit = other.CreationCredit! with { RequestId = Guid.NewGuid() };
        var actions = await Task.WhenAll(Controller(first, Actor).Create(request, default), Controller(second, Actor).Create(other, default));
        Assert.Single(actions, item => item.Result is CreatedResult);
        Assert.Single(actions, item => item.Result is ConflictObjectResult);
        Assert.Single(await fixture.Db.Invoices.ToArrayAsync());
        Assert.Equal(30_000m, await fixture.Db.ClientBalanceTransactions.Where(item => item.Direction == ClientBalanceDirection.Debit).SumAsync(item => item.Amount));
    }

    private const int Actor = 740;

    private static async Task<(UpsertInvoiceRequest Request, LegalEntity Company, LegalEntity OtherCompany)> SeedAsync(PaymentContext db, bool organization)
    {
        await TerminationEvidenceTestData.EnableCaseAccessAsync(db, Actor);
        var company = new LegalEntity { ShortName = "Синтетическая компания" };
        var other = new LegalEntity { ShortName = "Другой продавец" };
        var person = new Client { Name = "Клиент зачёта" };
        var entity = new LegalEntity { ShortName = "Организация зачёта" };
        db.AddRange(company, other, person, entity);
        await db.SaveChangesAsync();
        db.SystemSettings.AddRange(
            new SystemSetting { Key = "legalEntities.mainCompanyIds", Value = JsonSerializer.Serialize(new[] { company.Id, other.Id }) },
            new SystemSetting { Key = "legalEntities.defaultMainCompanyId", Value = company.Id.ToString() });
        var request = new UpsertInvoiceRequest
        {
            Number = "SYN-CREDIT",
            Date = new DateTime(2026, 8, 10),
            Amount = 50_000m,
            Type = PaymentType.Income,
            ClientId = organization ? null : person.Id,
            LegalEntityId = organization ? entity.Id : null,
            CreationCredit = new(Guid.NewGuid(), company.Id, 30_000m),
        };
        foreach (var (companyId, balance) in new (int?, decimal)[] { (company.Id, 40_000m), (other.Id, 100_000m), (null, 200_000m) })
        {
            db.ClientBalanceTransactions.Add(new()
            {
                ClientId = request.ClientId,
                LegalEntityId = request.LegalEntityId,
                SellerCompanyId = companyId,
                Amount = balance,
                Direction = ClientBalanceDirection.Credit,
                Type = companyId.HasValue ? ClientBalanceTransactionType.TerminationCredit : ClientBalanceTransactionType.UnallocatedAdvance,
                Description = "Синтетическая переплата",
                CreatedAt = DateTime.UnixEpoch,
            });
        }
        await db.SaveChangesAsync();
        return (request, company, other);
    }

    private static InvoiceDto Saved(ActionResult<InvoiceDto> result)
    {
        Assert.True(result.Result is CreatedResult, result.Result is ObjectResult error ? JsonSerializer.Serialize(error.Value) : result.Result?.GetType().Name);
        return Assert.IsType<InvoiceDto>(((CreatedResult)result.Result!).Value);
    }

    private static InvoicesController Controller(PaymentContext db, int actor) => new(db, new RecordingMail(), new FormRequirementsService(db))
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actor.ToString())], "test")),
            },
        },
    };
}
