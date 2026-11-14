using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/storage/legacy-replicas")]
[Authorize(Policy = "Admin")]
public sealed class LegacyStorageMigrationController(ILegacyStorageReplicaMigrationService migration,
    IOptionsMonitor<StorageOrchestrationOptions> options, ILegacyStorageCatalogBackfillService backfill) : ControllerBase
{
    public sealed record CaseDocumentS3CopyRequest(Guid RunId, string? Preview = null);
    public sealed record CaseDocumentRegistrationRequest(string? Preview = null);

    [HttpPost("case-documents/{documentId:int}/registration")]
    public async Task<ActionResult> RegisterCaseDocument(int documentId, [FromBody] CaseDocumentRegistrationRequest request, CancellationToken ct)
    {
        if (documentId <= 0 || !IsValidPreview(request.Preview)) return BadRequest();
        var settings = options.CurrentValue;
        if (!settings.Enabled || !settings.ProductReadEnabledClasses.Contains("case-document", StringComparer.Ordinal))
            return Conflict(new { message = "Регистрация документов дела в каталоге выключена." });

        LegacyStorageBackfillReport report;
        try
        {
            report = await backfill.RunAsync(new(LegacyStorageSources.CaseDocuments, AfterId: documentId - 1,
                BatchSize: 1, Apply: request.Preview is not null, EndId: documentId)
            {
                CaseDocumentRegistrationId = documentId,
                CaseDocumentRegistrationPreview = request.Preview,
            }, ct);
        }
        catch (Exception ex) when (StorageCapacityAdmission.IsConcurrentBudgetWrite(ex) ||
            ex is DbUpdateException { InnerException: Npgsql.PostgresException { SqlState: "23505" }
                or Microsoft.Data.Sqlite.SqliteException { SqliteExtendedErrorCode: 1555 or 2067 } })
        {
            return Conflict(new { message = "Каталог изменился во время регистрации. Подготовьте проверку заново." });
        }
        var status = report.RegistrationConflict ? "sourceConflict" : report.Items.SingleOrDefault()?.Status switch
        {
            "ready" => "ready",
            "alreadyRegistered" or "registered" => "registered",
            _ => "sourceConflict",
        };
        return Ok(new { documentId, status, preview = status == "ready" ? report.RegistrationPreview : null });
    }

    [HttpPost("case-documents/{documentId:int}/s3")]
    public async Task<ActionResult> QueueCaseDocumentS3Copy(int documentId, [FromBody] CaseDocumentS3CopyRequest request, CancellationToken ct)
    {
        if (documentId <= 0 || request.RunId == Guid.Empty || !IsValidPreview(request.Preview))
            return BadRequest();
        var settings = options.CurrentValue;
        if (!settings.Enabled || !settings.WorkerEnabled
            || !settings.ProductReadEnabledClasses.Contains("case-document", StringComparer.Ordinal))
            return Conflict(new { message = "Копирование документов дела в S3 выключено." });

        var apply = request.Preview is not null;
        var report = await migration.RunAsync(new(LegacyStorageSources.CaseDocuments, request.RunId,
            AfterId: documentId - 1, BatchSize: 1, Apply: apply, ExpectedPolicyFingerprint: request.Preview, EndId: documentId)
            { CaseDocumentS3Id = documentId }, ct);
        var status = report.Errors.Count > 0
            ? report.Capacity?.CanSchedule == false ? "capacityUnavailable" : "requiresReview"
            : report.Items.SingleOrDefault()?.Status ?? "sourceConflict";
        return Ok(new
        {
            documentId,
            request.RunId,
            status,
            preview = status == "planned" ? report.PolicyFingerprint : null,
        });
    }

    private static bool IsValidPreview(string? preview)
        => preview is null || (preview.Length == 64 && preview.All(Uri.IsHexDigit));

    [HttpPost]
    public async Task<ActionResult<LegacyStorageReplicaMigrationReport>> Run(
        [FromBody] LegacyStorageReplicaMigrationRequest request, CancellationToken ct)
    {
        try { return Ok(await migration.RunAsync(request, ct)); }
        catch (ArgumentException exception) { return BadRequest(new { message = exception.Message }); }
    }
}
