using System.Data;
using System.Data.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Services.Payments;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class BankImportLeaseTests
{
    [Theory]
    [InlineData(true, 15, 5)]
    [InlineData(true, 2, 2)]
    [InlineData(true, 0, 5)]
    [InlineData(false, 15, 1)]
    public async Task OnlyBankImportsUseTheBoundedWriterWaitAndRestoreTheConnection(bool bank, int timeout, int expected)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:") { DefaultTimeout = timeout };
        await connection.OpenAsync();
        var observer = new WriterObserver();
        await using var db = new PaymentContext(new DbContextOptionsBuilder<PaymentContext>()
            .UseSqlite(connection).AddInterceptors(observer).Options);
        await using (var lease = bank
            ? await BalanceApplicationLease.BeginWithTrackedReadsAsync(db, null, default)
            : await BalanceApplicationLease.BeginSystemAsync(db, default))
        {
            Assert.Equal(expected, observer.AcquisitionTimeout);
            Assert.Equal(timeout, connection.DefaultTimeout);
            Assert.NotNull(db.Database.CurrentTransaction);
        }
        Assert.Equal(timeout, connection.DefaultTimeout);
        Assert.Null(db.Database.CurrentTransaction);
        Assert.Equal(ConnectionState.Open, connection.State);
    }

    private sealed class WriterObserver : DbTransactionInterceptor
    {
        public int? AcquisitionTimeout { get; private set; }

        public override ValueTask<DbTransaction> TransactionUsedAsync(DbConnection connection, TransactionEventData eventData,
            DbTransaction result, CancellationToken cancellationToken = default)
        {
            Assert.Null(AcquisitionTimeout);
            Assert.Equal(IsolationLevel.Serializable, result.IsolationLevel);
            AcquisitionTimeout = Assert.IsType<SqliteConnection>(connection).DefaultTimeout;
            return ValueTask.FromResult(result);
        }
    }
}
