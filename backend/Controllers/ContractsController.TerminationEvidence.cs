using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Invoices;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const string InvalidTerminationConfirmation =
        "Документ подтверждения недоступен. Выберите письмо или подписанное соглашение из дела по этому договору.";

    private IQueryable<ClientCase> EligibleTerminationCases(int contractId, DataVisibilityAccess visibility)
        => _db.ClientCases.AsNoTracking().ApplyClientCaseVisibility(visibility)
            .Where(item => item.ClientCaseContracts.Any(link => link.ContractId == contractId)
                || (item.ClientId.HasValue && _db.ClientContracts.Any(link => link.ContractId == contractId && link.ClientId == item.ClientId))
                || (item.LegalEntityId.HasValue && _db.LegalEntityContracts.Any(link => link.ContractId == contractId && link.LegalEntityId == item.LegalEntityId)));

    private sealed record TerminationEvidence(int Id, int CaseId, string CaseTitle, string FileName,
        int Version, string StoragePath, string ContentType, long SizeBytes)
    {
        internal ContractTerminationConfirmationDto ToDto() => new(Id, CaseId, CaseTitle, FileName, Version);
    }

    private async Task<TerminationEvidence?> ReadTerminationEvidenceAsync(int contractId, int? documentId, CancellationToken ct)
    {
        if (documentId is not > 0) return null;
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Cases, ct);
        if (access?.Permission?.CanView != true) return null;
        var cases = EligibleTerminationCases(contractId, access.Visibility);
        return await (
            from document in _db.ClientCaseDocuments.AsNoTracking()
            join item in cases on document.ClientCaseId equals item.Id
            where document.Id == documentId.Value && document.SizeBytes > 0
            select new TerminationEvidence(document.Id, item.Id, item.Title, document.OriginalFileName,
                document.Version, document.StoragePath, document.ContentType, document.SizeBytes))
            .SingleOrDefaultAsync(ct);
    }

    private async Task<TerminationEvidence?> ReadAvailableTerminationEvidenceAsync(int contractId, int? documentId, CancellationToken ct)
    {
        var evidence = await ReadTerminationEvidenceAsync(contractId, documentId, ct);
        if (evidence is null) return null;
        // Object storage can take time. Verify readability before taking database leases,
        // then recheck the authorized version under the case/document locks before writing.
        if (_productStorageReader is not null)
        {
            var result = await _productStorageReader.OpenReadAsync(LegacyStorageSources.CaseDocuments,
                evidence.Id, evidence.FileName, evidence.ContentType, ct);
            await using var file = result.File;
            if (result.Status != ProductStorageReadStatus.Legacy)
                return result.Status == ProductStorageReadStatus.Available && file is not null ? evidence : null;
        }

        try
        {
            return _caseDocumentStorage?.Exists(evidence.StoragePath) == true ? evidence : null;
        }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException or NotSupportedException)
        {
            return null;
        }
    }

    private async Task<bool> PinTerminationEvidenceAsync(
        FinancialSourceLease lease, int contractId, TerminationEvidence evidence, CancellationToken ct)
    {
        await lease.AcquireTerminationEvidenceAsync(evidence.CaseId, evidence.Id, ct);
        return await ReadTerminationEvidenceAsync(contractId, evidence.Id, ct) == evidence;
    }

    private static void WriteTerminationEvidence(ContractTerminationProcess process, TerminationEvidence? evidence)
    {
        process.ConfirmationCaseId = evidence?.CaseId;
        process.ConfirmationDocumentId = evidence?.Id;
        process.ConfirmationDocumentVersion = evidence?.Version;
    }
}
