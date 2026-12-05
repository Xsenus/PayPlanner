using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Storage;
using Xunit;

namespace PayPlanner.Api.Tests;

internal sealed class SignatureSnapshotRegistrationBoundary(string behavior) : DbCommandInterceptor
{
    internal string? StorageRoot { get; set; }
    internal int Attempts { get; private set; }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
        CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (FindRegistration(command) is not { } json) return ValueTask.FromResult(result);
        Attempts++;
        Assert.Null(command.Transaction);
        var root = Assert.IsType<string>(StorageRoot);
        var directory = Assert.Single(Directory.EnumerateDirectories(root), path => Guid.TryParseExact(Path.GetFileName(path), "N", out _));
        Assert.Single(Directory.EnumerateFiles(root, ".*.tmp", SearchOption.TopDirectoryOnly));
        Assert.Empty(Directory.EnumerateFileSystemEntries(directory));
        AssertRegistration(json, directory);
        return ValueTask.FromResult(behavior == "unconfirmed" ? InterceptionResult<int>.SuppressWithResult(0) : result);
    }

    public override ValueTask<int> NonQueryExecutedAsync(DbCommand command,
        CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        if (behavior == "lost-ack" && result == 1 && FindRegistration(command) is not null)
            throw new IOException("Synthetic lost acknowledgement for the committed PDF registration.");
        return ValueTask.FromResult(result);
    }

    private static string? FindRegistration(DbCommand command)
        => command.CommandText.Contains("UPDATE \"StorageCapacityReservations\"", StringComparison.Ordinal)
            && command.CommandText.Split("WHERE", 2, StringSplitOptions.None)[0].Contains("\"ProductContextJson\" =", StringComparison.Ordinal)
            ? command.Parameters.Cast<DbParameter>().Select(p => p.Value).OfType<string>()
                .FirstOrDefault(s => s.Contains("\"SignatureSnapshot\":", StringComparison.Ordinal)) : null;

    private static void AssertRegistration(string json, string directory)
    {
        using var document = JsonDocument.Parse(json);
        Assert.Equal(2, document.RootElement.GetProperty("Version").GetInt32());
        var registration = document.RootElement.GetProperty("SignatureSnapshot");
        Assert.Matches("^[0-9a-f]{64}$", registration.GetProperty("AttemptHash").GetString()!);
        Assert.Equal(StorageStageRootIdentity.Observe(directory), registration.GetProperty("DirectoryIdentity").GetString());
        Assert.DoesNotContain("@", json, StringComparison.Ordinal);
    }

    internal static async Task AssertPersistedAsync(PaymentContext db, ElectronicSignatureEnvelope envelope, byte[] expected)
    {
        var row = await db.StorageCapacityReservations.AsNoTracking().SingleAsync(r => r.ObjectId == envelope.PublicId);
        Assert.Equal(StorageCapacityReservationStatuses.Released, row.Status);
        Assert.NotNull(row.ReleasedAt);
        AssertRegistration(Assert.IsType<string>(row.ProductContextJson), Path.GetDirectoryName(envelope.SnapshotPath)!);
        Assert.True(StorageStageFileReceipt.TryParse(row.StageFileReceiptJson, out var receipt));
        Assert.Equal(envelope.ChecksumSha256, receipt!.PlannedSha256);
        await using var file = File.OpenRead(envelope.SnapshotPath);
        Assert.Equal(receipt.FileIdentity, StorageStageFileIdentity.Observe(file.SafeFileHandle));
        using var bytes = new MemoryStream();
        await file.CopyToAsync(bytes);
        Assert.Equal(expected, bytes.ToArray());
    }
}
