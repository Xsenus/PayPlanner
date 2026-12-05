using System.Data;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using PayPlanner.Api.Data;

namespace PayPlanner.Api.Services;

internal sealed class ExternalWorkOrderApprovalTransaction(IDbContextTransaction transaction) : IAsyncDisposable
{
    private bool _disposed;

    public static Task<ExternalWorkOrderApprovalTransaction> BeginForCaseAsync(
        PaymentContext db, int caseId, CancellationToken ct, bool clearTracker = true)
        => BeginAsync(db, $"SELECT \"Id\" FROM \"ClientCaseWorkOrders\" WHERE \"ClientCaseId\" = {caseId} FOR UPDATE", ct, clearTracker);

    public static Task<ExternalWorkOrderApprovalTransaction> BeginForOrderAsync(
        PaymentContext db, int orderId, CancellationToken ct)
        => BeginAsync(db, $"SELECT \"Id\" FROM \"ClientCaseWorkOrders\" WHERE \"Id\" = {orderId} FOR UPDATE", ct);

    public static async Task LockForCaseMutationAsync(PaymentContext db, int caseId, CancellationToken ct)
    {
        if (db.Database.IsNpgsql())
        {
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT \"Id\" FROM \"ClientCaseWorkOrders\" WHERE \"ClientCaseId\" = {caseId} FOR UPDATE NOWAIT", ct);
        }
    }

    private static async Task<ExternalWorkOrderApprovalTransaction> BeginAsync(
        PaymentContext db, FormattableString lockOrder, CancellationToken ct, bool clearTracker = true)
    {
        if (db.Database.CurrentTransaction is not null || db.ChangeTracker.HasChanges())
            throw new InvalidOperationException("External approvals require a clean context and their own transaction.");

        IDbContextTransaction? tx = null;
        try
        {
            if (db.Database.IsNpgsql())
            {
                tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
                await db.Database.ExecuteSqlInterpolatedAsync(lockOrder, ct);
            }
            else if (db.Database.IsSqlite())
            {
                // Microsoft.Data.Sqlite starts a Serializable transaction with BEGIN IMMEDIATE.
                tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            }
            else throw new NotSupportedException("External approvals support SQLite and PostgreSQL only.");

            if (clearTracker) db.ChangeTracker.Clear();
            return new ExternalWorkOrderApprovalTransaction(tx);
        }
        catch (Exception error)
        {
            if (tx is not null) await tx.DisposeAsync();
            if (error is SqliteException { SqliteErrorCode: 5 or 6 }
                or PostgresException { SqlState: PostgresErrorCodes.LockNotAvailable or PostgresErrorCodes.DeadlockDetected })
            {
                throw new ExternalWorkOrderApprovalException(
                    "approval_busy", "Согласование обновляется. Повторите запрос.");
            }
            throw;
        }
    }

    public async Task CommitAsync(CancellationToken ct)
    {
        await transaction.CommitAsync(ct);
        await DisposeAsync();
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;
        await transaction.DisposeAsync();
    }
}
