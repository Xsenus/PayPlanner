using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Storage;

public sealed partial class StorageStageCapacityService
{
    private sealed record SignatureSnapshotRegistration(string AttemptHash, string DirectoryIdentity);

    internal sealed record RegisteredSignatureSnapshot(StorageStageCapacityTicket Ticket, StorageStageFileReceipt File,
        string AttemptHash, string DirectoryIdentity, string ReceiptJson);

    internal sealed class SignatureSnapshotConflictException(Exception cause)
        : InvalidOperationException("Эта подготовка PDF уже выполняется. Повторите запрос после её завершения.", cause);

    private static bool ValidPhysicalReceiptShape(StorageCapacityReservation row, JsonElement document, int properties, PhysicalSizeReceipt receipt)
    {
        if (receipt.Version == 1) return properties == 4 && !document.TryGetProperty("SignatureSnapshot", out _);
        if (receipt.Version != 2 || properties != 5 || row.Status != StorageCapacityReservationStatuses.Released
            || row.ReleasedAt is null || row.ResourceKey != StorageCapacityAdmission.ResourceKey("legacy-local", "esign-current")
            || receipt.SignatureSnapshot is not { } registration || !IsValidSignatureRegistration(registration)
            || !document.TryGetProperty("SignatureSnapshot", out var snapshot) || snapshot.ValueKind != JsonValueKind.Object) return false;
        var names = snapshot.EnumerateObject().Select(p => p.Name).ToArray();
        return names.Length == 2 && names.Contains("AttemptHash", StringComparer.Ordinal) && names.Contains("DirectoryIdentity", StringComparer.Ordinal);
    }

    private static bool IsValidSignatureRegistration(SignatureSnapshotRegistration registration)
        => registration.AttemptHash is { Length: 64 } && registration.AttemptHash.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f')
            && registration.DirectoryIdentity is { Length: > 0 and <= 128 } directory
            && (directory.StartsWith("windows-stage-root-v1:", StringComparison.Ordinal)
                || directory.StartsWith("linux-stage-root-v1:", StringComparison.Ordinal))
            && !directory.Any(char.IsControl);

    private static IQueryable<StorageCapacityReservation> SignatureStage(PaymentContext db, StorageStageCapacityTicket ticket, string expectedFile)
        => db.StorageCapacityReservations.Where(row => row.IdempotencyKey == ticket.Key && row.ResourceKey == ticket.ResourceKey
            && row.ObjectId == ticket.ObjectId && row.BindingHash == ticket.BindingHash && row.GroupId == ticket.GroupId
            && row.Bytes == ticket.SizeBytes && row.LocalLocator == ticket.RelativePath && row.StageRootIdentity == ticket.RootIdentity
            && row.StageWriterMarkerIdentity == ticket.WriterMarkerIdentity && row.StageFileReceiptJson == expectedFile
            && row.Status == StorageCapacityReservationStatuses.Released && row.ReleasedAt != null && !row.StageWriterAdmissionPending);

    internal static async Task<RegisteredSignatureSnapshot?> FindRegisteredSignatureSnapshotAsync(PaymentContext db, string root,
        string attemptHash, long expectedBytes, string expectedSha256, CancellationToken ct)
    {
        var row = await db.StorageCapacityReservations.AsNoTracking()
            .SingleOrDefaultAsync(item => item.SignatureSnapshotAttemptHash == attemptHash, ct);
        if (row is null) return null;
        if (!IsSignatureTemporaryStage(row.IdempotencyKey, row.ResourceKey, row.LocalLocator) || row.ObjectId == Guid.Empty
            || row.StageWriterAdmissionPending || string.IsNullOrEmpty(row.StageWriterMarkerIdentity)
            || string.IsNullOrEmpty(row.StageRootIdentity) || string.IsNullOrEmpty(row.GroupId)
            || !TryReadPhysicalSizeReceipt(row, out var size) || size?.SignatureSnapshot is not { } registration
            || registration.AttemptHash != attemptHash || row.Bytes != expectedBytes
            || !StorageStageFileReceipt.TryParse(row.StageFileReceiptJson, out var file) || file is null
            || file.Serialize() != row.StageFileReceiptJson || file.ObjectId != row.ObjectId
            || file.AdmissionBindingHash != size.InitialBindingHash || file.UpperBound != size.UpperBound
            || file.PlannedBytes != expectedBytes || file.PlannedSha256 != expectedSha256)
            throw new InvalidOperationException("Не удалось подтвердить сохранённую запись подготовки PDF подписи.");

        var ticket = new StorageStageCapacityTicket(row.IdempotencyKey, row.BindingHash, row.ResourceKey, row.GroupId,
            row.LocalLocator, Path.Combine(root, row.LocalLocator), row.Bytes, row.ObjectId)
        { RootIdentity = row.StageRootIdentity, WriterMarkerIdentity = row.StageWriterMarkerIdentity };
        return new(ticket, file, attemptHash, registration.DirectoryIdentity, row.ProductContextJson!);
    }

    internal static async Task<RegisteredSignatureSnapshot> RegisterSignatureSnapshotAsync(PaymentContext db, StorageStageCapacityTicket ticket,
        StorageStageFileReceipt file, string attemptHash, string directoryIdentity, CancellationToken ct)
    {
        var registration = new SignatureSnapshotRegistration(attemptHash, directoryIdentity);
        if (db.Database.CurrentTransaction is not null || System.Transactions.Transaction.Current is not null
            || !IsValidSignatureRegistration(registration)
            || !IsSignatureTemporaryStage(ticket.Key, ticket.ResourceKey, ticket.RelativePath)
            || string.IsNullOrEmpty(ticket.RootIdentity) || string.IsNullOrEmpty(ticket.WriterMarkerIdentity)
            || file.ObjectId != ticket.ObjectId || file.PlannedBytes != ticket.SizeBytes || ticket.SizeBytes <= 0
            || ticket.BindingHash != PhysicalSizeBinding(file.AdmissionBindingHash, file.PlannedBytes))
            throw new InvalidOperationException("Временный PDF отсутствует в реестре подготовки подписи.");

        var rows = SignatureStage(db, ticket, file.Serialize());
        var size = new PhysicalSizeReceipt(1, file.UpperBound, file.PlannedBytes, file.AdmissionBindingHash);
        var sizeJson = JsonSerializer.Serialize(size);
        var registeredJson = JsonSerializer.Serialize(size with { Version = 2, SignatureSnapshot = registration });
        if (registeredJson.Length > 512) throw new InvalidOperationException("Запись подготовки подписи слишком длинная.");
        var registered = new RegisteredSignatureSnapshot(ticket, file, attemptHash, directoryIdentity, registeredJson);

        var now = DateTime.UtcNow;
        try
        {
            if (await rows.Where(item => item.ProductContextJson == sizeJson && item.SignatureSnapshotAttemptHash == null)
                .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.ProductContextJson, registeredJson)
                    .SetProperty(item => item.SignatureSnapshotAttemptHash, attemptHash)
                    .SetProperty(item => item.UpdatedAt, now), ct) == 1)
                return registered;
        }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            if (await IsSignatureSnapshotRegisteredAsync(db, registered, ct)) return registered;
            if (IsSignatureSnapshotAttemptCollision(error)) throw new SignatureSnapshotConflictException(error);
            throw;
        }
        if (await IsSignatureSnapshotRegisteredAsync(db, registered, ct)) return registered;
        throw new InvalidOperationException("Не удалось подтвердить регистрацию исходного PDF перед переносом.");
    }

    private static bool IsSignatureSnapshotAttemptCollision(Exception error)
        => error is PostgresException
        {
            SqlState: PostgresErrorCodes.UniqueViolation,
            ConstraintName: "IX_StorageCapacityReservations_SignatureSnapshotAttempt"
        }
            || error is SqliteException { SqliteExtendedErrorCode: 2067 } sqlite
                && sqlite.Message.Contains("StorageCapacityReservations.SignatureSnapshotAttemptHash", StringComparison.Ordinal);

    private static IQueryable<StorageCapacityReservation> RegisteredStage(PaymentContext db, RegisteredSignatureSnapshot snapshot)
        => SignatureStage(db, snapshot.Ticket, snapshot.File.Serialize())
            .Where(row => row.ProductContextJson == snapshot.ReceiptJson && row.SignatureSnapshotAttemptHash == snapshot.AttemptHash);

    internal static Task<bool> IsSignatureSnapshotRegisteredAsync(PaymentContext db, RegisteredSignatureSnapshot snapshot, CancellationToken ct)
        => RegisteredStage(db, snapshot).AsNoTracking().AnyAsync(ct);

    internal static async Task<int> RetireSignatureSnapshotAsync(PaymentContext db, RegisteredSignatureSnapshot snapshot, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await HoldSignatureSnapshotForPublicationAsync(db, snapshot, ct) != 1) return 0;

        var retired = await RegisteredStage(db, snapshot)
            .Where(row => !db.ElectronicSignatureEnvelopes.Any(envelope => envelope.PublicId == row.ObjectId))
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.SignatureSnapshotAttemptHash, (string?)null)
                .SetProperty(row => row.UpdatedAt, DateTime.UtcNow), ct);
        await transaction.CommitAsync(ct);
        return retired;
    }

    // When the already published native PDF is being read by two managed attempts,
    // the database row serializes envelope publication and rollback cleanup.
    internal static Task<int> HoldSignatureSnapshotForPublicationAsync(PaymentContext db,
        RegisteredSignatureSnapshot snapshot, CancellationToken ct)
        => RegisteredStage(db, snapshot).ExecuteUpdateAsync(setters => setters
            .SetProperty(row => row.SignatureSnapshotAttemptHash, row => row.SignatureSnapshotAttemptHash), ct);

    internal static Task<bool> HasSignatureSnapshotForSizeAsync(PaymentContext db, long? size, CancellationToken ct)
        => db.StorageCapacityReservations.AsNoTracking().AnyAsync(row => row.SignatureSnapshotAttemptHash != null
            && (size == null || row.Bytes == size), ct);
}
