using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class PaymentRefundPostgresTests(PostgreSqlModelTemplate template) : IClassFixture<PostgreSqlModelTemplate>
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task RefundOwnership_PaymentSaveDoesNotTouchAnotherPaymentsRefund(bool invoiceManaged, bool requestRefund)
    {
        await using var database = await template.CreateDatabaseAsync();
        await using var db = Open(database.ConnectionString);
        await PaymentsControllerTests.AssertRefundOwnershipAsync(db, invoiceManaged, requestRefund);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RefundOwnership_CashRefundAndOrderSurviveOrdinaryRepeatSave(bool invoiceManaged)
    {
        await using var database = await template.CreateDatabaseAsync();
        await using var db = Open(database.ConnectionString);
        await PaymentsControllerTests.AssertRefundRepeatSaveAsync(db, invoiceManaged);
    }

    [Fact]
    public async Task RefundOwnership_AdvanceRefundDoesNotRewriteAnotherPaymentsRefund()
    {
        await using var database = await template.CreateDatabaseAsync();
        await using var db = Open(database.ConnectionString);
        await PaymentsControllerTests.AssertAdvanceRefundOwnershipAsync(db);
    }

    private static PostgreSqlPaymentContext Open(string connectionString)
        => new(new DbContextOptionsBuilder<PostgreSqlPaymentContext>().UseNpgsql(connectionString).Options);
}
