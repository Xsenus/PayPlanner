using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using PayPlanner.Api.Controllers;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class MoneyInvoiceAllocationBoundaryTests
{
    [Theory]
    [InlineData("credit")]
    [InlineData("refund")]
    public async Task CompensationHistoryCannotReceiveANewBankAllocation(string reason)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db);
        if (reason == "credit") db.ClientBalanceTransactions.Add(new() { ClientId = f.Payment.OwnerId, PaymentId = f.Payment.HeaderId, InvoiceId = f.Payment.InvoiceId, Amount = 100m, Direction = ClientBalanceDirection.Credit, Type = ClientBalanceTransactionType.AdvanceFromCancelledInvoice });
        else db.MoneyOperations.Add(new() { LinkedInvoiceId = f.Payment.InvoiceId, Direction = MoneyOperationDirection.Expense, MatchComment = "Возврат оплаты при аннулировании счёта.", Amount = 100m, Date = DateTime.UtcNow.Date });
        await db.SaveChangesAsync(); var before = await SnapshotAsync(db);
        var error = Assert.IsType<BadRequestObjectResult>(await LinkAsync(db, f)); Assert.Contains("компенсац", error.Value?.ToString(), StringComparison.OrdinalIgnoreCase); Assert.Equal(before, await SnapshotAsync(db));
    }
    [Fact]
    public async Task EarlierOverpaymentIsNeverRewrittenByAllocation()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db, amount: 150m);
        db.ClientBalanceTransactions.Add(new() { ClientId = f.Payment.OwnerId, PaymentId = f.Payment.ChildId, InvoiceId = f.Payment.InvoiceId, ExternalKey = $"money-operation-overpayment:{f.OperationId}", Amount = 7m, Direction = ClientBalanceDirection.Credit, Type = ClientBalanceTransactionType.Overpayment, Description = "Earlier synthetic overpayment" }); await db.SaveChangesAsync(); var before = await SnapshotAsync(db);
        var error = Assert.IsType<BadRequestObjectResult>(await LinkAsync(db, f)); Assert.Contains("переплат", error.Value?.ToString(), StringComparison.OrdinalIgnoreCase); Assert.Equal(before, await SnapshotAsync(db));
    }
    [Fact]
    public async Task AllocationRequiresTheCallersTransaction()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db); var before = await SnapshotAsync(db); var operation = await db.MoneyOperations.SingleAsync(row => row.Id == f.OperationId);
        await Assert.ThrowsAnyAsync<InvalidOperationException>(() => MoneyOperationInvoiceAllocationService.ApplyAsync(db, operation, f.Payment.InvoiceId)); Assert.Equal(before, await SnapshotAsync(db)); Assert.False(db.ChangeTracker.HasChanges());
    }
    internal sealed record Fixture(InvoiceReconciliationBoundaryTests.Fixture Payment, int CompanyId, int AccountId, int OperationId);
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ValidManualLinkAllocatesTheSavedOperation(bool legal)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db, legal); var result = await LinkAsync(db, f); Assert.True(result is OkObjectResult, (result as ObjectResult)?.Value?.ToString());
        Assert.Equal(25m, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == f.Payment.ChildId)).PaidAmount); Assert.Equal(25m, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == f.Payment.HeaderId)).PaidAmount);
        var allocation = await db.MoneyOperationInvoiceAllocations.AsNoTracking().SingleAsync();
        Assert.Equal(f.OperationId, allocation.MoneyOperationId);
        Assert.Equal(f.Payment.ChildId, allocation.PaymentId);
        Assert.Equal(f.Payment.InvoiceId, allocation.InvoiceId);
        Assert.Equal(f.CompanyId, allocation.CompanyId);
        Assert.Equal(f.Payment.ActorId, allocation.ActorUserId);
        Assert.Equal(2500L, allocation.AmountInKopecks);
        Assert.Equal("RUB", allocation.Currency);
        Assert.Null(allocation.ReversalSnapshotJson);
    }
    [Theory]
    [InlineData("create", false)]
    [InlineData("create", true)]
    [InlineData("update", false)]
    [InlineData("update", true)]
    public async Task OtherManualEntryPointsAllocateTheSameCompleteGraph(string endpoint, bool legal)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db, legal); var response = await WriteAsync(db, f, endpoint); Assert.True(response is CreatedResult or OkObjectResult, (response as ObjectResult)?.Value?.ToString());
        Assert.All(await db.Payments.AsNoTracking().Where(p => p.InvoiceId == f.Payment.InvoiceId).ToArrayAsync(), p => Assert.Equal(25m, p.PaidAmount));
        Assert.Equal(endpoint == "create" ? 2 : 1, await db.MoneyOperations.CountAsync()); Assert.Single(await db.MoneyOperations.Where(o => o.LinkedInvoiceId == f.Payment.InvoiceId).ToArrayAsync());
        var linked = await db.MoneyOperations.AsNoTracking().SingleAsync(o => o.LinkedInvoiceId == f.Payment.InvoiceId);
        Assert.Equal(linked.Id, (await db.MoneyOperationInvoiceAllocations.AsNoTracking().SingleAsync()).MoneyOperationId);
    }
    [Theory]
    [InlineData("link")]
    [InlineData("create")]
    [InlineData("update")]
    public async Task MissingInvoiceEditPermissionCannotChangePaymentsOrTheOperation(string endpoint)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db); (await db.RolePermissions.SingleAsync(p => p.Section == "accounts")).CanEdit = false; await db.SaveChangesAsync(); var before = await SnapshotAsync(db);
        var response = await WriteAsync(db, f, endpoint); Assert.True(response is ForbidResult or BadRequestObjectResult); Assert.Equal(before, await SnapshotAsync(db));
    }
    [Theory]
    [InlineData("link")]
    [InlineData("create")]
    [InlineData("update")]
    public async Task CreditMinimumFailureRollsBackTheWholeManualRequest(string endpoint)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db); InvoiceReconciliationBoundaryTests.AddDebit(db, f.Payment, f.Payment.ChildId, 40m); await db.SaveChangesAsync(); var before = await SnapshotAsync(db); var audit = await db.ObjectAuditEvents.CountAsync();
        var error = Assert.IsType<BadRequestObjectResult>(await WriteAsync(db, f, endpoint)); Assert.Contains("зач", error.Value?.ToString(), StringComparison.OrdinalIgnoreCase); Assert.Equal(before, await SnapshotAsync(db)); Assert.Equal(audit, await db.ObjectAuditEvents.CountAsync());
    }
    [Fact]
    public async Task RepeatingAKnownLinkedOperationDoesNotApplyItAgain()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db); Assert.IsType<OkObjectResult>(await LinkAsync(db, f)); var before = await SnapshotAsync(db); var audit = await db.ObjectAuditEvents.CountAsync();
        Assert.IsType<OkObjectResult>(await LinkAsync(db, f)); Assert.Equal(before, await SnapshotAsync(db)); Assert.Equal(audit, await db.ObjectAuditEvents.CountAsync());
    }
    [Fact]
    public async Task NormalClientOverpaymentIsCreatedOnceAndKeepsItsOriginalAmount()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db, amount: 150m); Assert.IsType<OkObjectResult>(await LinkAsync(db, f)); var credit = await db.ClientBalanceTransactions.AsNoTracking().SingleAsync(row => row.ExternalKey == $"money-operation-overpayment:{f.OperationId}"); Assert.Equal(50m, credit.Amount); Assert.Equal(f.Payment.ChildId, credit.PaymentId);
        var before = await SnapshotAsync(db); Assert.IsType<OkObjectResult>(await LinkAsync(db, f)); Assert.Equal(before, await SnapshotAsync(db));
        Assert.Equal(10000L, (await db.MoneyOperationInvoiceAllocations.AsNoTracking().SingleAsync()).AmountInKopecks);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FileImportAndReplayShareTheProtectedAllocation(bool reject)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db); var invoice = await db.Invoices.SingleAsync(i => i.Id == f.Payment.InvoiceId); invoice.Number = "751"; (await db.Payments.SingleAsync(p => p.Id == f.Payment.HeaderId)).Account = "751";
        if (reject) InvoiceReconciliationBoundaryTests.AddDebit(db, f.Payment, f.Payment.ChildId, 40m); await db.SaveChangesAsync(); var before = await SnapshotAsync(db);
        var text = "Дата;Сумма;Контрагент;Назначение;Номер документа\n" + DateTime.UtcNow.ToString("dd.MM.yyyy", System.Globalization.CultureInfo.InvariantCulture) + ";25;Synthetic payer;Оплата по счёту №751;SYN-751\n";
        var bytes = System.Text.Encoding.UTF8.GetBytes(text);
        async Task<ActionResult<PayPlanner.Api.Models.Responses.BankStatementImportResultDto>> Import()
        {
            using var input = new System.IO.MemoryStream(bytes); var file = new FormFile(input, 0, bytes.Length, "file", "synthetic.csv");
            return await Controller(db, f.Payment.ActorId).ImportBankStatement(file, default, f.CompanyId, f.AccountId);
        }
        if (reject)
        {
            var error = Assert.IsType<BadRequestObjectResult>((await Import()).Result); Assert.Contains("зач", error.Value?.ToString(), StringComparison.OrdinalIgnoreCase); Assert.Equal(before, await SnapshotAsync(db)); Assert.Empty(await db.BankStatementImportBatches.ToArrayAsync()); Assert.Empty(await db.BankStatementImportRows.ToArrayAsync());
        }
        else
        {
            var result = Assert.IsType<PayPlanner.Api.Models.Responses.BankStatementImportResultDto>(Assert.IsType<OkObjectResult>((await Import()).Result).Value); Assert.Equal(1, result.Created); Assert.Equal(MoneyOperationMatchStatus.Matched, Assert.Single(result.Operations).MatchStatus); Assert.Equal(25m, (await db.Payments.AsNoTracking().SingleAsync(p => p.Id == f.Payment.ChildId)).PaidAmount);
            var applied = await SnapshotAsync(db); await Import(); Assert.Equal(applied, await SnapshotAsync(db)); Assert.Equal(2, await db.MoneyOperations.CountAsync()); Assert.Single(await db.BankStatementImportBatches.ToArrayAsync());
        }
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ManualInvoiceMutationDoesNotAdoptForeignPendingWork(bool transaction)
    {
        await using var db = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(db);
        if (transaction) { await using var lease = await db.Database.BeginTransactionAsync(); Assert.IsType<ConflictObjectResult>(await LinkAsync(db, f)); Assert.Same(lease, db.Database.CurrentTransaction); await lease.RollbackAsync(); }
        else { var user = await db.Users.SingleAsync(); user.FullName = "Unrelated pending user edit"; Assert.IsType<ConflictObjectResult>(await LinkAsync(db, f)); Assert.Equal(Microsoft.EntityFrameworkCore.EntityState.Modified, db.Entry(user).State); }
    }
    [Fact]
    public async Task DistributionAllocatesExactSharesAndRollsBackWhenALaterInvoiceChanges()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        await VerifyDistributionAsync(db);
    }

    internal static async Task VerifyDistributionAsync(PaymentContext db)
    {
        var fixture = await SeedAsync(db, amount: 100m);
        var second = await InvoiceReconciliationBoundaryTests.AddGraphAsync(db, fixture.Payment);
        foreach (var payment in await db.Payments.Where(row => row.InvoiceId == second.InvoiceId).ToArrayAsync())
            payment.SellerCompanyId = fixture.CompanyId;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var baseline = await SnapshotAsync(db);

        var shares = new MoneyOperationInvoiceAllocationService.InvoiceShare[]
        {
            new(second.InvoiceId, 60m, 75m),
            new(fixture.Payment.InvoiceId, 40m, 100m),
        };
        var stale = shares.ToArray();
        stale[0] = stale[0] with { ExpectedOutstanding = 80m };
        async Task ApplyAsync(MoneyOperationInvoiceAllocationService.InvoiceShare[] requested)
        {
            var operation = await db.MoneyOperations.SingleAsync(row => row.Id == fixture.OperationId);
            await MoneyOperationInvoiceAllocationService.ApplyDistributionAsync(db, operation, requested,
                fixture.Payment.ActorId, default);
        }

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await Assert.ThrowsAsync<MoneyInvoiceAllocationException>(() => ApplyAsync(
                [shares[0] with { Amount = 59.99m }, shares[1]]));
            await Assert.ThrowsAsync<MoneyInvoiceAllocationException>(() => ApplyAsync(
                [shares[0] with { InvoiceId = shares[1].InvoiceId }, shares[1]]));
            Assert.Equal(baseline, await SnapshotAsync(db));
            await Assert.ThrowsAsync<MoneyInvoiceOutstandingChangedException>(() => ApplyAsync(stale));
            Assert.Single(await db.MoneyOperationInvoiceAllocations.AsNoTracking().ToArrayAsync());
            await transaction.RollbackAsync();
        }
        db.ChangeTracker.Clear();
        Assert.Equal(baseline, await SnapshotAsync(db));

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await ApplyAsync(shares);
            await transaction.CommitAsync();
        }
        var allocations = await db.MoneyOperationInvoiceAllocations.AsNoTracking().ToDictionaryAsync(row => row.PaymentId);
        Assert.Equal(2, allocations.Count);
        Assert.Equal(4000L, allocations[fixture.Payment.ChildId].AmountInKopecks);
        Assert.Equal(6000L, allocations[second.ChildId].AmountInKopecks);
        using var firstSnapshot = JsonDocument.Parse(Assert.IsType<string>(allocations[fixture.Payment.ChildId].ReversalSnapshotJson));
        using var secondSnapshot = JsonDocument.Parse(Assert.IsType<string>(allocations[second.ChildId].ReversalSnapshotJson));
        foreach (var (snapshot, childId, before, after) in new[]
        {
            (firstSnapshot, fixture.Payment.ChildId, 0m, 40m),
            (secondSnapshot, second.ChildId, 25m, 85m),
        })
        {
            Assert.Equal(1, snapshot.RootElement.GetProperty("Version").GetInt32());
            var oldPayments = snapshot.RootElement.GetProperty("Before").EnumerateArray().ToArray();
            var newPayments = snapshot.RootElement.GetProperty("After").EnumerateArray().ToArray();
            Assert.Equal(2, oldPayments.Length);
            Assert.Equal(2, newPayments.Length);
            Assert.Equal(before, oldPayments.Single(row => row.GetProperty("PaymentId").GetInt32() == childId).GetProperty("PaidAmount").GetDecimal());
            Assert.Equal(after, newPayments.Single(row => row.GetProperty("PaymentId").GetInt32() == childId).GetProperty("PaidAmount").GetDecimal());
        }
        Assert.Equal(40m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == fixture.Payment.ChildId)).PaidAmount);
        Assert.Equal(85m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == second.ChildId)).PaidAmount);
        Assert.False(await db.ClientBalanceTransactions.AnyAsync(row => row.Type == ClientBalanceTransactionType.Overpayment));

        db.ChangeTracker.Clear();
        var committed = await SnapshotAsync(db);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await Assert.ThrowsAsync<MoneyInvoiceAllocationException>(() => ApplyAsync(shares));
            await transaction.RollbackAsync();
        }
        Assert.Equal(committed, await SnapshotAsync(db));

        var operation = await db.MoneyOperations.SingleAsync(row => row.Id == fixture.OperationId);
        operation.LinkedInvoiceId = fixture.Payment.InvoiceId;
        operation.MatchStatus = MoneyOperationMatchStatus.Matched;
        await db.SaveChangesAsync();
        var secondPayment = await db.Payments.SingleAsync(row => row.Id == second.ChildId);
        secondPayment.PaidAmount = 86m;
        await db.SaveChangesAsync();
        var changed = await SnapshotAsync(db);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await Assert.ThrowsAsync<MoneyInvoiceAllocationException>(() =>
                MoneyOperationInvoiceAllocationService.RestoreDistributedPaymentsAsync(db, operation, default));
            Assert.Equal(changed, await SnapshotAsync(db));
            await transaction.RollbackAsync();
        }

        secondPayment.PaidAmount = 85m;
        secondPayment.Notes = "Комментарий после сверки";
        await db.SaveChangesAsync();
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await MoneyOperationInvoiceAllocationService.RestoreDistributedPaymentsAsync(db, operation, default);
            Assert.Equal(0m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == fixture.Payment.ChildId)).PaidAmount);
            var restored = await db.Payments.AsNoTracking().SingleAsync(row => row.Id == second.ChildId);
            Assert.Equal(25m, restored.PaidAmount);
            Assert.Equal("Комментарий после сверки", restored.Notes);
            Assert.Equal(2, await db.MoneyOperationInvoiceAllocations.CountAsync());
            // The public operation must record the reversal before it can commit.
            await transaction.RollbackAsync();
        }
        db.ChangeTracker.Clear();
        Assert.Equal(85m, (await db.Payments.AsNoTracking().SingleAsync(row => row.Id == second.ChildId)).PaidAmount);
    }

    [Fact]
    public async Task DistributionRouteReplaysSavedSharesAndChecksEveryInvoice()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        await VerifyDistributionRouteAsync(db);
    }

    [Fact]
    public async Task DistributionReversalRestoresPaymentsAndCanBeRetriedAfterRedistribution()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        await VerifyDistributionReversalAsync(db);
    }

    internal static async Task VerifyDistributionReversalAsync(PaymentContext db)
    {
        var (fixture, second, distribution) = await SeedDistributionAsync(db);
        (await db.RolePermissions.SingleAsync(row => row.Section == "payments")).CanDelete = true;
        await db.SaveChangesAsync();

        Task<MoneyOperation> Operation() => db.MoneyOperations.AsNoTracking().SingleAsync(row => row.Id == fixture.OperationId);
        MoneyOperationsController CurrentController() => Controller(db, fixture.Payment.ActorId);
        Task<IActionResult> Reverse(MoneyOperationsController.InvoiceReversalRequest input)
            => CurrentController().ReverseInvoiceDistribution(fixture.OperationId, input, default);
        var original = await Operation();
        Assert.IsType<OkObjectResult>(await CurrentController().DistributeInvoices(fixture.OperationId, distribution, default));
        var distributed = await Operation();
        var request = new MoneyOperationsController.InvoiceReversalRequest(Guid.NewGuid(), distributed.UpdatedAt, "Ошибка в выборе счетов");
        Assert.IsType<ConflictObjectResult>(await Reverse(request with { ExpectedUpdatedAt = distributed.UpdatedAt!.Value.AddMinutes(-1) }));

        var accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "own";
        foreach (var payment in await db.Payments.Where(row => row.InvoiceId == fixture.Payment.InvoiceId).ToArrayAsync())
            payment.Responsibles.Add(new PaymentResponsible { UserId = fixture.Payment.ActorId });
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>(await Reverse(request));
        Assert.Empty(await db.MoneyOperationInvoiceReversals.AsNoTracking().ToArrayAsync());
        Assert.Equal(2, await db.MoneyOperationInvoiceAllocations.CountAsync());

        accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "all";
        await db.SaveChangesAsync();
        var result = Assert.IsType<MoneyOperationsController.InvoiceReversalResult>(Assert.IsType<OkObjectResult>(await Reverse(request)).Value);
        Assert.Equal(request.RequestId, result.RequestId);
        var reversed = await Operation();
        Assert.Equal(MoneyOperationMatchStatus.ClarificationRequired, reversed.MatchStatus);
        Assert.Null(reversed.LinkedInvoiceId);
        Assert.Null(reversed.MatchedAt);
        Assert.Equal(original.Amount, reversed.Amount);
        Assert.Equal(original.Date, reversed.Date);
        Assert.Equal(original.Currency, reversed.Currency);
        Assert.Equal(original.MoneyAccountId, reversed.MoneyAccountId);
        Assert.IsType<BadRequestObjectResult>(await CurrentController().Delete(fixture.OperationId, default));
        var restoredPayments = await db.Payments.AsNoTracking().Where(row => row.Id == fixture.Payment.ChildId || row.Id == second.ChildId)
            .OrderBy(row => row.Id).Select(row => row.PaidAmount).ToArrayAsync();
        Assert.Equal(new[] { 0m, 25m }, restoredPayments);
        Assert.Empty(await db.MoneyOperationInvoiceAllocations.AsNoTracking().ToArrayAsync());
        Assert.IsType<NotFoundResult>(await CurrentController().GetInvoiceAllocations(fixture.OperationId, default));
        var journal = await CurrentController().GetPaged(null, null, null, null, null, linkedInvoiceId: second.InvoiceId);
        var journalPage = Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(journal.Result).Value);
        Assert.DoesNotContain(journalPage.Items, item => item.Id == fixture.OperationId && !item.IsReadonly);
        var receipt = await db.MoneyOperationInvoiceReversals.AsNoTracking().SingleAsync();
        Assert.Equal(fixture.Payment.ActorId, receipt.ActorUserId);
        Assert.Equal(request.Reason, receipt.Reason);
        var archived = JsonSerializer.Deserialize<MoneyOperationInvoiceAllocation[]>(receipt.AllocationsJson);
        Assert.Equal(new long[] { 4000, 6000 }, archived!.Select(row => row.AmountInKopecks));
        var history = Assert.IsType<MoneyOperationsController.InvoiceReversalHistory>(Assert.IsType<OkObjectResult>(
            await CurrentController().GetInvoiceReversals(fixture.OperationId, default)).Value);
        var historyEntry = Assert.Single(history.Items);
        Assert.Equal(request.RequestId, historyEntry.RequestId);
        Assert.Equal(request.Reason, historyEntry.Reason);
        Assert.Equal(new[] { 40m, 60m }, historyEntry.Shares.Select(share => share.Amount));

        accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "own";
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>(await Reverse(request));
        history = Assert.IsType<MoneyOperationsController.InvoiceReversalHistory>(Assert.IsType<OkObjectResult>(
            await CurrentController().GetInvoiceReversals(fixture.OperationId, default)).Value);
        Assert.Empty(history.Items);
        accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "all";
        await db.SaveChangesAsync();

        Assert.Equal(result, Assert.IsType<OkObjectResult>(await Reverse(request)).Value);
        Assert.IsType<ConflictObjectResult>(await Reverse(request with { Reason = "Другая причина" }));
        Assert.IsType<ConflictObjectResult>(await Reverse(request with { RequestId = Guid.NewGuid() }));

        async Task RejectStaleRequests()
        {
            var before = await SnapshotAsync(db);
            var response = Assert.IsType<ConflictObjectResult>(await CurrentController().DistributeInvoices(fixture.OperationId, distribution, default));
            Assert.Contains("Распределение было отменено", Assert.IsType<string>(response.Value));
            Assert.IsType<ConflictObjectResult>(await CurrentController().DistributeInvoices(fixture.OperationId,
                distribution with { ExpectedUpdatedAt = distributed.UpdatedAt }, default));
            Assert.IsType<ConflictObjectResult>(await CurrentController().LinkInvoice(fixture.OperationId,
                new() { InvoiceId = fixture.Payment.InvoiceId, ExpectedUpdatedAt = distributed.UpdatedAt }, default));
            Assert.IsType<ConflictObjectResult>(await LinkAsync(db, fixture));
            var legacyUpdate = await Operation();
            legacyUpdate.LinkedInvoiceId = legacyUpdate.LinkedInvoiceId.HasValue ? second.InvoiceId : fixture.Payment.InvoiceId;
            legacyUpdate.MatchStatus = MoneyOperationMatchStatus.Matched;
            Assert.IsType<ConflictObjectResult>(await CurrentController().Update(fixture.OperationId, legacyUpdate));
            Assert.Equal(before, await SnapshotAsync(db));
        }

        await RejectStaleRequests();
        var redistribution = distribution with { ExpectedUpdatedAt = reversed.UpdatedAt };
        Assert.IsType<OkObjectResult>(await CurrentController().DistributeInvoices(fixture.OperationId, redistribution, default));
        await RejectStaleRequests();
        Assert.IsType<OkObjectResult>(await CurrentController().DistributeInvoices(fixture.OperationId, redistribution, default));
        var latest = await SnapshotAsync(db);
        Assert.Equal(result, Assert.IsType<OkObjectResult>(await Reverse(request)).Value);
        Assert.Equal(latest, await SnapshotAsync(db));
        Assert.Equal(1, await db.MoneyOperationInvoiceReversals.CountAsync());

        var newVersion = (await Operation()).UpdatedAt;
        Assert.IsType<OkObjectResult>(await Reverse(new(Guid.NewGuid(), newVersion, "Сверка с одним счётом")));
        var ready = await Operation();
        Assert.IsType<OkObjectResult>(await CurrentController().LinkInvoice(fixture.OperationId,
            new() { InvoiceId = fixture.Payment.InvoiceId, ExpectedUpdatedAt = ready.UpdatedAt }, default));
        var single = Assert.Single(await db.MoneyOperationInvoiceAllocations.AsNoTracking().ToArrayAsync());
        Assert.Equal(fixture.Payment.InvoiceId, single.InvoiceId);
        Assert.Equal(10000L, single.AmountInKopecks);
    }

    internal static async Task<(Fixture Operation, InvoiceReconciliationBoundaryTests.Fixture Second,
        MoneyOperationsController.InvoiceDistributionRequest Request)> SeedDistributionAsync(PaymentContext db)
    {
        var fixture = await SeedAsync(db, amount: 100m);
        var second = await InvoiceReconciliationBoundaryTests.AddGraphAsync(db, fixture.Payment);
        foreach (var payment in await db.Payments.Where(row => row.InvoiceId == second.InvoiceId).ToArrayAsync())
            payment.SellerCompanyId = fixture.CompanyId;
        await db.SaveChangesAsync();
        return (fixture, second, new(null,
            [new(fixture.Payment.InvoiceId, 40m, 100m), new(second.InvoiceId, 60m, 75m)]));
    }

    internal static async Task VerifyDistributionRouteAsync(PaymentContext db)
    {
        var f = await SeedAsync(db, amount: 100m);
        var second = await InvoiceReconciliationBoundaryTests.AddGraphAsync(db, f.Payment);
        var otherPayments = await db.Payments.Where(payment => payment.InvoiceId == second.InvoiceId).ToArrayAsync();
        foreach (var payment in otherPayments) payment.SellerCompanyId = f.CompanyId;
        await db.SaveChangesAsync();

        var request = new MoneyOperationsController.InvoiceDistributionRequest(null,
            [new(second.InvoiceId, 60m, 75m), new(f.Payment.InvoiceId, 40m, 100m)]);
        Task<IActionResult> Submit(MoneyOperationsController.InvoiceDistributionRequest input)
            => Controller(db, f.Payment.ActorId).DistributeInvoices(f.OperationId, input, default);
        var baseline = await SnapshotAsync(db);

        var accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "own";
        foreach (var payment in await db.Payments.Where(row => row.InvoiceId == f.Payment.InvoiceId).ToArrayAsync())
            payment.Responsibles.Add(new PaymentResponsible { UserId = f.Payment.ActorId });
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>(await Submit(request));
        Assert.Equal(baseline, await SnapshotAsync(db));

        accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "all";
        await db.SaveChangesAsync();
        Assert.IsType<ConflictObjectResult>(await Submit(request with { ExpectedUpdatedAt = DateTime.UtcNow }));
        var stale = Assert.IsType<ObjectResult>(await Submit(request with
        {
            Shares = [new(second.InvoiceId, 60m, 80m), new(f.Payment.InvoiceId, 40m, 100m)],
        }));
        Assert.Equal(StatusCodes.Status412PreconditionFailed, stale.StatusCode);
        Assert.Equal(baseline, await SnapshotAsync(db));

        var result = Assert.IsType<MoneyOperationsController.InvoiceDistributionResult>(
            Assert.IsType<OkObjectResult>(await Submit(request)).Value);
        Assert.Equal(f.OperationId, result.OperationId);
        Assert.Equal(new[] { 40m, 60m }, result.Shares.Select(share => share.Amount));
        var committed = await SnapshotAsync(db);
        Assert.IsType<OkObjectResult>(await Submit(request with { Shares = request.Shares!.Reverse().ToArray() }));
        Assert.IsType<ConflictObjectResult>(await Submit(request with
        {
            Shares = [new(second.InvoiceId, 55m, 75m), new(f.Payment.InvoiceId, 45m, 100m)],
        }));
        Assert.Equal(committed, await SnapshotAsync(db));

        var history = Assert.IsType<MoneyOperationInvoiceAllocationHistoryDto>(Assert.IsType<OkObjectResult>(
            await Controller(db, f.Payment.ActorId).GetInvoiceAllocations(f.OperationId, default)).Value);
        Assert.Equal(new[] { f.Payment.InvoiceId, second.InvoiceId }, history.Items.Select(item => item.InvoiceId));
        Assert.Equal(new[] { 40m, 60m }, history.Items.Select(item => item.Amount));

        async Task<MoneyOperationsPageResponse> Journal(int? invoiceId = null)
        {
            var controller = Controller(db, f.Payment.ActorId);
            var response = await controller.GetPaged(null, null, null, null, null, linkedInvoiceId: invoiceId);
            return Assert.IsType<MoneyOperationsPageResponse>(Assert.IsType<OkObjectResult>(response.Result).Value);
        }

        var totalJournal = await Journal();
        var firstJournal = await Journal(f.Payment.InvoiceId);
        var secondJournal = await Journal(second.InvoiceId);
        var movement = Assert.Single(totalJournal.Items);
        Assert.Equal(f.OperationId, movement.Id);
        Assert.Equal(100m, movement.Amount);
        Assert.Equal(100m, totalJournal.Summary.Income);
        Assert.Equal(40m, Assert.Single(firstJournal.Items).Amount);
        var secondMovement = Assert.Single(secondJournal.Items);
        Assert.Equal(f.OperationId, secondMovement.Id);
        Assert.Equal(second.InvoiceId, secondMovement.LinkedInvoiceId);
        Assert.Equal(60m, secondMovement.Amount);
        Assert.Equal(60m, secondJournal.Summary.Income);

        var clientCase = new ClientCase { ClientId = f.Payment.OwnerId, Title = "Дело для второй доли", Status = ClientCaseStatus.Open };
        var firstCase = new ClientCase { ClientId = f.Payment.OwnerId, Title = "Дело для первой доли", Status = ClientCaseStatus.Open };
        var contract = new Contract { Number = "Договор второй доли", Date = DateTime.UtcNow.Date, SellerCompanyId = f.CompanyId };
        db.AddRange(clientCase, firstCase, contract);
        await db.SaveChangesAsync();
        var secondHeader = await db.Payments.SingleAsync(payment => payment.Id == second.HeaderId);
        secondHeader.ClientCaseId = clientCase.Id;
        secondHeader.ContractId = contract.Id;
        var firstHeader = await db.Payments.SingleAsync(payment => payment.Id == f.Payment.HeaderId);
        firstHeader.ClientCaseId = firstCase.Id;
        var user = await db.Users.SingleAsync(item => item.Id == f.Payment.ActorId);
        db.RolePermissions.AddRange(new[] { "reports", "acts", "contracts" }
            .Select(section => new RolePermission { RoleId = user.RoleId, Section = section, CanView = true, ViewScope = "all" }));
        db.Acts.Add(new Act { Number = "Акт второй доли", Date = contract.Date, InvoiceId = secondHeader.Id, SellerCompanyId = f.CompanyId });
        var distributedOperation = await db.MoneyOperations.SingleAsync(row => row.Id == f.OperationId);
        distributedOperation.AccountName = "Денежный счёт распределения";
        distributedOperation.CounterpartyName = "Получатель распределённой операции";
        await db.SaveChangesAsync();

        var date = (await db.MoneyOperations.AsNoTracking().SingleAsync()).Date;
        ReportsController Reports() => new(db, NullLogger<ReportsController>.Instance)
        {
            ControllerContext = Controller(db, f.Payment.ActorId).ControllerContext,
        };
        async Task<CashFlowReportDto> CashFlow(int? caseId = null, int? contractId = null)
        {
            var response = await Reports().CashFlow(date, date, null, null, null, null, caseId, contractId, null, default);
            return Assert.IsType<CashFlowReportDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        }
        Assert.Equal(100m, (await CashFlow()).Income);
        Assert.Equal(60m, (await CashFlow(caseId: clientCase.Id)).Income);
        Assert.Equal(60m, (await CashFlow(contractId: contract.Id)).Income);
        var both = await CashFlow(clientCase.Id, contract.Id);
        Assert.Equal(60m, both.Income);
        Assert.Equal(1, both.IncomeCount);
        Assert.Equal(40m, (await CashFlow(caseId: firstCase.Id)).Income);
        Assert.Equal(0m, (await CashFlow(firstCase.Id, contract.Id)).Income);
        var planFact = await Reports().PlanFact(date, date, null, null, null, null, clientCase.Id, contract.Id, null, default);
        Assert.Equal(60m, Assert.IsType<PlanFactReportDto>(Assert.IsType<OkObjectResult>(planFact.Result).Value).FactIncome);

        async Task<PaidInvoiceReportDto> PaidInvoices(int? caseId = null, int? contractId = null)
        {
            var response = await Reports().PaidInvoices(date, date, null, null, null, null, caseId, contractId, null, default);
            return Assert.IsType<PaidInvoiceReportDto>(Assert.IsType<OkObjectResult>(response.Result).Value);
        }

        var firstNumber = await db.Invoices.Where(row => row.Id == f.Payment.InvoiceId).Select(row => row.Number).SingleAsync();
        var secondNumber = await db.Invoices.Where(row => row.Id == second.InvoiceId).Select(row => row.Number).SingleAsync();
        var paidInvoices = await PaidInvoices();
        Assert.Equal(100m, paidInvoices.IncomeTotal);
        Assert.Equal(100m, paidInvoices.PaidAmountTotal);
        Assert.Collection(paidInvoices.Invoices,
            item =>
            {
                Assert.Equal(secondNumber, item.PaidInvoiceNumber);
                Assert.Equal(60m, item.PaidAmountTotal);
                Assert.Equal(1, item.IncomeCount);
            },
            item =>
            {
                Assert.Equal(firstNumber, item.PaidInvoiceNumber);
                Assert.Equal(40m, item.PaidAmountTotal);
                Assert.Equal(1, item.IncomeCount);
            });
        Assert.Equal(60m, (await PaidInvoices(clientCase.Id, contract.Id)).PaidAmountTotal);
        Assert.Empty((await PaidInvoices(firstCase.Id, contract.Id)).Invoices);

        async Task<(int Invoices, int Acts, int Contracts)> DocumentCounts(
            MoneyOperationSource? source, string? accountName = null, string? counterpartyName = null)
        {
            var from = date.AddDays(-60);
            var to = date.AddDays(1);
            var invoices = await Reports().InvoiceStatuses(from, to, default, source, accountName, counterpartyName, caseId: clientCase.Id);
            var acts = await Reports().ActStatuses(from, to, default, source, accountName, counterpartyName);
            var contracts = await Reports().ContractStatuses(from, to, default, source, accountName, counterpartyName);
            return (
                Assert.IsType<InvoiceStatusReportDto>(Assert.IsType<OkObjectResult>(invoices.Result).Value).InvoiceCount,
                Assert.IsType<ActStatusReportDto>(Assert.IsType<OkObjectResult>(acts.Result).Value).ActCount,
                Assert.IsType<ContractStatusReportDto>(Assert.IsType<OkObjectResult>(contracts.Result).Value).ContractCount);
        }
        Assert.Equal((1, 1, 1), await DocumentCounts(MoneyOperationSource.Bank));
        Assert.Equal((1, 1, 1), await DocumentCounts(MoneyOperationSource.Bank, "Денежный счёт распределения"));
        Assert.Equal((1, 1, 1), await DocumentCounts(null, counterpartyName: "Получатель"));
        Assert.Equal((0, 0, 0), await DocumentCounts(null, counterpartyName: "Другой контрагент"));
        Assert.Equal((0, 0, 0), await DocumentCounts(MoneyOperationSource.Cash));
        Assert.Equal((0, 0, 0), await DocumentCounts(MoneyOperationSource.Bank, "Другой денежный счёт"));
        var moneyPermission = await db.RolePermissions.SingleAsync(row => row.Section == "payments");
        moneyPermission.CanView = false;
        await db.SaveChangesAsync();
        Assert.Equal((0, 0, 0), await DocumentCounts(MoneyOperationSource.Bank));
        Assert.Equal((1, 1, 1), await DocumentCounts(null));
        moneyPermission.CanView = true;
        await db.SaveChangesAsync();

        accounts = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        accounts.ViewScope = "own";
        await db.SaveChangesAsync();
        Assert.IsType<ForbidResult>(await Submit(request));
        Assert.IsType<NotFoundResult>(await Controller(db, f.Payment.ActorId).GetInvoiceAllocations(f.OperationId, default));
        Assert.Empty((await Journal(second.InvoiceId)).Items);
        Assert.Equal(40m, Assert.Single((await Journal(f.Payment.InvoiceId)).Items).Amount);
        var visiblePaidInvoices = await PaidInvoices();
        Assert.Equal(40m, visiblePaidInvoices.IncomeTotal);
        Assert.Equal(firstNumber, Assert.Single(visiblePaidInvoices.Invoices).PaidInvoiceNumber);
    }

    [Fact]
    public async Task AllocationHistoryRequiresInvoiceVisibilityAndSeparatesOverpayment()
    {
        await using var db = await SqliteTestContextFactory.CreateAsync();
        var f = await SeedAsync(db, amount: 150m);
        Assert.IsType<OkObjectResult>(await LinkAsync(db, f));
        async Task<IActionResult> Read() => await Controller(db, f.Payment.ActorId).GetInvoiceAllocations(f.OperationId, default);

        var history = Assert.IsType<MoneyOperationInvoiceAllocationHistoryDto>(Assert.IsType<OkObjectResult>(await Read()).Value);
        var item = Assert.Single(history.Items);
        Assert.Equal(f.Payment.InvoiceId, history.InvoiceId);
        Assert.Equal(f.Payment.ChildId, item.PaymentId);
        Assert.Equal(100m, item.Amount);
        Assert.Equal("RUB", item.Currency);
        Assert.Equal(DateTimeKind.Utc, item.CreatedAtUtc.Kind);
        Assert.Equal(50m, history.Overpayment);

        var permission = await db.RolePermissions.SingleAsync(row => row.Section == "accounts");
        permission.CanView = false;
        await db.SaveChangesAsync();
        Assert.IsType<NotFoundResult>(await Read());
    }

    [Fact]
    public async Task FileImportReleasesCompletedPaymentGraphsBetweenRows()
    {
        await using var seed = await SqliteTestContextFactory.CreateAsync(); var f = await SeedAsync(seed); var graphs = new List<InvoiceReconciliationBoundaryTests.Fixture> { f.Payment };
        for (var i = 1; i < 8; i++) graphs.Add(await InvoiceReconciliationBoundaryTests.AddGraphAsync(seed, f.Payment));
        var rows = new List<string> { "Дата;Сумма;Контрагент;Назначение;Номер документа" }; var date = DateTime.UtcNow.ToString("dd.MM.yyyy", System.Globalization.CultureInfo.InvariantCulture);
        for (var i = 0; i < graphs.Count; i++)
        {
            var graph = graphs[i]; var number = (751 + i).ToString(System.Globalization.CultureInfo.InvariantCulture); (await seed.Invoices.SingleAsync(v => v.Id == graph.InvoiceId)).Number = number;
            foreach (var p in await seed.Payments.Where(p => p.InvoiceId == graph.InvoiceId).ToArrayAsync()) { p.SellerCompanyId = f.CompanyId; p.PaidAmount = 0m; p.Status = PaymentStatus.Pending; p.IsPaid = false; }
            rows.Add($"{date};25;Synthetic payer;Оплата по счёту №{number};SYN-{number}");
        }
        await seed.SaveChangesAsync(); var probe = new PaymentTrackingProbe(); await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>().UseSqlite(seed.Database.GetDbConnection()).AddInterceptors(probe).Options);
        var bytes = System.Text.Encoding.UTF8.GetBytes(string.Join('\n', rows)); using var stream = new System.IO.MemoryStream(bytes);
        var response = await Controller(db, f.Payment.ActorId).ImportBankStatement(new FormFile(stream, 0, bytes.Length, "file", "synthetic-memory.csv"), default, f.CompanyId, f.AccountId);
        var result = Assert.IsType<PayPlanner.Api.Models.Responses.BankStatementImportResultDto>(Assert.IsType<OkObjectResult>(response.Result).Value); Assert.Equal(8, result.Created); Assert.All(result.Operations, op => Assert.Equal(MoneyOperationMatchStatus.Matched, op.MatchStatus));
        Assert.Equal(8, probe.Counts.Count); Assert.All(probe.Counts, count => Assert.Equal(2, count)); Assert.Empty(db.ChangeTracker.Entries<Payment>());
        Assert.Empty(db.ChangeTracker.Entries<MoneyOperationInvoiceAllocation>());
        var allocations = await db.MoneyOperationInvoiceAllocations.AsNoTracking().OrderBy(row => row.MoneyOperationId).ToArrayAsync();
        Assert.Equal(result.Operations.Select(operation => operation.Id).Order(), allocations.Select(row => row.MoneyOperationId));
        Assert.All(allocations, row =>
        {
            Assert.Equal(f.Payment.ActorId, row.ActorUserId);
            Assert.Equal(2500L, row.AmountInKopecks);
        });
    }
    private sealed class PaymentTrackingProbe : SaveChangesInterceptor
    {
        public List<int> Counts { get; } = [];
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
        { if (eventData.Context!.ChangeTracker.Entries<Payment>().Any(entry => entry.State == EntityState.Modified)) Counts.Add(eventData.Context.ChangeTracker.Entries<Payment>().Count()); return ValueTask.FromResult(result); }
    }
    internal static Task<IActionResult> WriteAsync(PaymentContext db, Fixture f, string endpoint)
    {
        if (endpoint == "link") return LinkAsync(db, f);
        var model = new MoneyOperation { MoneyAccountId = f.AccountId, Source = MoneyOperationSource.Bank, Direction = MoneyOperationDirection.Income, AccountingType = MoneyOperationAccountingType.Fact, Amount = 25m, Currency = "RUB", Date = DateTime.UtcNow.Date, ResponsibleUserId = f.Payment.ActorId, LinkedInvoiceId = f.Payment.InvoiceId, MatchStatus = MoneyOperationMatchStatus.Matched };
        var controller = Controller(db, f.Payment.ActorId); return endpoint == "create" ? controller.Create(model) : controller.Update(f.OperationId, model);
    }
    internal static async Task<Fixture> SeedAsync(PaymentContext db, bool legal = false, decimal amount = 25m)
    {
        var payment = await InvoiceReconciliationBoundaryTests.SeedAsync(db, legal, 0m, 0m); var user = await db.Users.SingleAsync(u => u.Id == payment.ActorId);
        db.RolePermissions.Add(new() { RoleId = user.RoleId, Section = "accounts", CanView = true, CanEdit = true, CanCreate = true, ViewScope = "all" });
        var company = new LegalEntity { ShortName = "Synthetic own bank company", FullName = "Synthetic own bank company", ProfileStatus = CompanyProfileStatuses.Active }; db.LegalEntities.Add(company); await db.SaveChangesAsync();
        db.SystemSettings.Add(new() { Key = "legalEntities.mainCompanyIds", Value = JsonSerializer.Serialize(new[] { company.Id }) }); db.UserCompanyAccesses.Add(new() { UserId = user.Id, LegalEntityId = company.Id });
        foreach (var row in await db.Payments.Where(p => p.InvoiceId == payment.InvoiceId).ToArrayAsync()) row.SellerCompanyId = company.Id;
        var account = new MoneyAccount { CompanyId = company.Id, Source = MoneyOperationSource.Bank, Name = "Synthetic bank account", Currency = "RUB", IsActive = true }; db.MoneyAccounts.Add(account); await db.SaveChangesAsync();
        var operation = new MoneyOperation { MoneyAccountId = account.Id, Source = MoneyOperationSource.Bank, Direction = MoneyOperationDirection.Income, AccountingType = MoneyOperationAccountingType.Fact, Amount = amount, Currency = "RUB", Date = DateTime.UtcNow.Date, ResponsibleUserId = user.Id, MatchStatus = MoneyOperationMatchStatus.ClarificationRequired }; db.MoneyOperations.Add(operation); await db.SaveChangesAsync(); return new(payment, company.Id, account.Id, operation.Id);
    }
    internal static MoneyOperationsController Controller(PaymentContext db, int actorId)
        => new(db, NullLogger<MoneyOperationsController>.Instance) { ControllerContext = new() { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, actorId.ToString())], "Synthetic")) } } };
    internal static Task<IActionResult> LinkAsync(PaymentContext db, Fixture f) => Controller(db, f.Payment.ActorId).LinkInvoice(f.OperationId, new() { InvoiceId = f.Payment.InvoiceId }, default);
    internal static async Task<string> SnapshotAsync(PaymentContext db) => JsonSerializer.Serialize(new
    {
        Financial = await PaymentAdvanceHistoryBoundaryTests.SnapshotAsync(db),
        Operations = await db.MoneyOperations.AsNoTracking().OrderBy(o => o.Id).Select(o => new { o.Id, o.Amount, o.MoneyAccountId, o.LinkedInvoiceId, o.MatchStatus, o.PaidInvoiceNumber, o.MatchComment }).ToArrayAsync(),
        Allocations = await db.MoneyOperationInvoiceAllocations.AsNoTracking().OrderBy(row => row.MoneyOperationId).ThenBy(row => row.PaymentId).ToArrayAsync(),
    });
}
