using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

[ApiController]
[Route("api/storage/legacy-replicas")]
[Authorize(Policy = "Admin")]
public sealed class LegacyStorageMigrationController(ILegacyStorageReplicaMigrationService migration,
    IOptionsMonitor<StorageOrchestrationOptions> options) : ControllerBase
{
    public sealed record CaseDocumentS3CopyRequest(Guid RunId, string? Preview = null);

    [HttpPost("case-documents/{documentId:int}/s3")]
    public async Task<ActionResult> QueueCaseDocumentS3Copy(int documentId, [FromBody] CaseDocumentS3CopyRequest request, CancellationToken ct)
    {
        if (documentId <= 0 || request.RunId == Guid.Empty
            || (request.Preview is string preview && (preview.Length != 64 || !preview.All(Uri.IsHexDigit))))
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

    [HttpPost]
    public async Task<ActionResult<LegacyStorageReplicaMigrationReport>> Run(
        [FromBody] LegacyStorageReplicaMigrationRequest request, CancellationToken ct)
    {
        try { return Ok(await migration.RunAsync(request, ct)); }
        catch (ArgumentException exception) { return BadRequest(new { message = exception.Message }); }
    }
}
