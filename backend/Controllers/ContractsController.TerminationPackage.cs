using System.Globalization;
using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Models.Responses;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Acts;
using PayPlanner.Api.Services.Companies;
using PayPlanner.Api.Services.Contracts;
using PayPlanner.Api.Services.Storage;

namespace PayPlanner.Api.Controllers;

public partial class ContractsController
{
    private const long TerminationPackageByteLimit = 32 * 1024 * 1024;
    private const int TerminationPackageActLimit = 100;
    private const string TerminationPackageMissing = "Не удалось найти документы, зафиксированные при закрытии договора.";
    private const string TerminationPackageSourceChanged = "Один из документов комплекта недоступен или отличается от записи при расторжении.";
    private const string TerminationPackageTooLarge = "Документы договора превышают размер комплекта. Скачайте их по отдельности.";

    private sealed record TerminationPackageSnapshot(Guid[]? Reversals, TerminationPackageInvoice[]? Invoices);
    private sealed record TerminationPackageInvoice(TerminationPackagePayment Representative, TerminationPackagePayment[] Payments);
    private sealed record TerminationPackagePayment(int Id);
    private sealed record TerminationPackageBasis(ContractTerminationProcess Draft, TerminationClosingRecord Receipt, TerminationReadinessProof? Preview);
    private sealed record TerminationPackageFinalAct(byte[]? SentPdf, TerminationEvidence? SignedFile);

    internal static bool MatchesTerminationAct(Act act, ContractTerminationReconciliationRowDto row)
        => row.ReferencesAct && row.SourceId == act.Id && row.Number == act.Number && row.Amount == act.Amount
            && (row.ActDocumentDate ?? row.Date) == DateOnly.FromDateTime(act.Date);

    [HttpGet("{id:int}/termination-package")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> DownloadTerminationPackage(int id, CancellationToken ct,
        [FromQuery] Guid? draftId = null, [FromQuery] Guid? draftVersion = null)
    {
        if (!ModelState.IsValid) return ValidationProblem(ModelState);
        if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanExport, ct) is { } denied)
            return denied;
        var contract = await LoadContractForDocumentAsync(id, ct);
        if (contract is null) return NotFound();
        var financial = await ResolveTerminationReconciliationAccessAsync(ct);
        var cases = await ReadTerminationSignatureCaseAccessAsync(write: false, ct);
        var acts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (financial is null || cases is null || acts?.Permission?.CanExport != true) return Forbid();

        var basis = await ReadTerminationPackageBasisAsync(contract, draftId, draftVersion, cases, ct);
        if (basis.Result is { } blocked) return blocked;
        var (draft, receipt, preview) = basis.Value!;
        var date = receipt.Date;

        var version = await _db.ContractTerminationReconciliationVersions.AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == receipt.ReconciliationVersionId && item.ProcessId == draft.Id
                && item.PeriodTo == date && item.ContentSha256 == receipt.ContentSha256
                && financial.AllowedCompanyIds.Contains(item.CompanyId), ct);
        if (version is null) return Conflict(new { message = TerminationPackageMissing });
        var reconciliation = DecodeTerminationReconciliationSnapshot(version.SnapshotJson, version.ContentSha256);
        if (reconciliation is null || version.Pdf.Length == 0
            || reconciliation.ClientId != version.ClientId || reconciliation.LegalEntityId != version.LegalEntityId
            || reconciliation.CompanyId != version.CompanyId || reconciliation.ContractNumber != contract.Number
            || contract.SellerCompanyId.HasValue && contract.SellerCompanyId != version.CompanyId
            || contract.SellerBranchId != reconciliation.BranchId)
            return Conflict(new { message = TerminationPackageSourceChanged });
        var (party, partyError) = await ResolveTerminationReconciliationPartyAsync(contract, ct);
        if (partyError is not null) return partyError;
        if (party?.ClientId != version.ClientId || party?.LegalEntityId != version.LegalEntityId)
            return Conflict(new { message = TerminationPackageSourceChanged });

        var target = new TerminationSignatureTarget(version.ClientId, version.LegalEntityId, draft.ConfirmationCaseId,
            draft.Version, draft.CompletedAtUtc);
        var proof = await FindArchivedTerminationPackageProofAsync(id, version.Id, receipt.SignatureExceptionId, target, cases, ct);
        var confirmation = await ReadTerminationEvidenceAsync(id, draft.ConfirmationDocumentId, ct);
        if (proof is null || proof.Id != receipt.DocumentId || proof.CaseId != receipt.CaseId || proof.Version != receipt.DocumentVersion
            || confirmation is null || confirmation.CaseId != draft.ConfirmationCaseId || confirmation.Version != draft.ConfirmationDocumentVersion)
            return Conflict(new { message = TerminationPackageSourceChanged });

        var snapshot = ReadTerminationPackageJson<TerminationPackageSnapshot>(draft.SourceSnapshotJson);
        if (snapshot?.Reversals is not { } reversalIds || snapshot.Invoices is not { } invoices
            || invoices.Any(invoice => invoice?.Representative is null || invoice.Payments is null))
            return Conflict(new { message = TerminationPackageMissing });
        var invoicePaymentIds = invoices.SelectMany(invoice => invoice.Payments.Select(payment => payment.Id)
            .Append(invoice.Representative.Id)).ToHashSet();
        var rows = reconciliation.Preview.Rows;
        var actRows = rows.Where(row => row.ReferencesAct).ToArray();
        if (actRows.Length == 0 && reconciliation.Preview.Charged + reconciliation.Preview.Adjustments > 0m)
            return Conflict(new { message = "В сохранённом акте сверки нет акта оказанных услуг. Проверьте документы, которыми закрывали расчёт." });
        var actIds = TerminationPackageActIds(actRows);
        if (actIds is null || proof.SizeBytes > TerminationPackageByteLimit || confirmation.SizeBytes > TerminationPackageByteLimit
            || proof.SizeBytes + confirmation.SizeBytes + version.Pdf.Length > TerminationPackageByteLimit)
            return Conflict(new { message = TerminationPackageTooLarge });
        TerminationPackageFinalAct? finalAct = null;
        var remaining = TerminationPackageByteLimit - proof.SizeBytes - confirmation.SizeBytes;
        if (preview is null)
        {
            var final = await ReadTerminationPackageFinalActAsync(id, version, cases, ct);
            if (final.Result is { } error) return error;
            finalAct = final.Value!;
            var signedSize = finalAct.SignedFile?.SizeBytes ?? 0;
            if (signedSize > remaining - version.Pdf.Length - (finalAct.SentPdf?.Length ?? 0))
                return Conflict(new { message = TerminationPackageTooLarge });
            remaining -= signedSize;
        }

        var actDocuments = await ActDocumentPrint.IncludeDetails(_db.Acts.AsNoTracking().ApplyActVisibility(acts.Visibility)
                .Where(act => actIds.Contains(act.Id))).AsSplitQuery().OrderBy(act => act.Id).ToArrayAsync(ct);
        if (actDocuments.Length != actIds.Length || actDocuments.Any(act =>
            actRows.Any(row => row.SourceId == act.Id && !MatchesTerminationAct(act, row))
            || act.SellerCompanyId.HasValue && act.SellerCompanyId != version.CompanyId
            || act.SellerBranchId.HasValue && act.SellerBranchId != reconciliation.BranchId
            || act.ClientId.HasValue && act.ClientId != version.ClientId
            || act.LegalEntityId.HasValue && act.LegalEntityId != version.LegalEntityId
            || act.InvoiceId.HasValue && (!invoicePaymentIds.Contains(act.InvoiceId.Value)
                || act.Invoice is not { Type: PaymentType.Income } invoice
                || invoice.ClientId.HasValue && invoice.ClientId != version.ClientId
                || invoice.LegalEntityId.HasValue && invoice.LegalEntityId != version.LegalEntityId
                || invoice.SellerCompanyId.HasValue && invoice.SellerCompanyId != version.CompanyId
                || invoice.SellerBranchId.HasValue && invoice.SellerBranchId != reconciliation.BranchId)))
            return Conflict(new { message = TerminationPackageSourceChanged });

        var reversals = await _db.InvoiceAccrualReversalLines.AsNoTracking()
            .Where(line => reversalIds.Contains(line.ReversalId) && line.Reversal.TerminationProcessId == draft.Id)
            .OrderBy(line => line.Reversal.EffectiveDate).ThenBy(line => line.SourcePaymentId)
            .Select(line => new TerminationRegisterRow(line.ReversalId, line.Reversal.InvoicePaymentId, line.SourcePaymentId,
                line.Reversal.EffectiveDate, line.AdjustmentMinor, line.Reversal.Reason))
            .ToArrayAsync(ct);
        if (reversals.Select(row => row.Id).Distinct().Count() != reversalIds.Length)
            return Conflict(new { message = TerminationPackageSourceChanged });
        var company = await _db.LegalEntities.AsNoTracking().Include(item => item.Addresses)
            .SingleOrDefaultAsync(item => item.Id == version.CompanyId, ct);
        if (company is null) return Conflict(new { message = TerminationPackageSourceChanged });

        try
        {
            using var output = new MemoryStream();
            using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true, Encoding.UTF8))
            {
                var seller = await ResolveContractSellerAsync(contract, company, freeze: false, ct);
                await AddPdf(preview is null ? "01-Соглашение.pdf" : "01-Проект-соглашения.pdf",
                    await RenderContractPdfAsync(ContractDocumentTemplateEngine.RenderTerminationAgreementHtml(
                        contract, seller, draft.TerminationDate, draft.Reason, draft.Terms, draft.FinancialTerms, isDraft: preview is not null), ct));
                await AddPdf("02-Акт-сверки.pdf", version.Pdf);
                var proofName = receipt.SignatureExceptionId.HasValue ? "03-Переписка-по-акту" : "03-Подписанный-акт-сверки";
                await CopyTerminationPackageEvidenceAsync(archive, proofName, proof, ct);
                await CopyTerminationPackageEvidenceAsync(archive, "04-Письменное-подтверждение", confirmation, ct);
                await AddPdf("05-Реестр-сторно-и-корректировок.pdf", await RenderContractPdfAsync(
                    RenderTerminationRegister(contract.Number, date, reversals, actDocuments, rows), ct));
                if (finalAct?.SentPdf is { } sentPdf)
                    await AddPdf("06-Итоговый-акт-сверки.pdf", sentPdf);
                if (finalAct?.SignedFile is { } signedFile)
                    await CopyTerminationPackageEvidenceAsync(archive, "07-Подписанный-итоговый-акт-сверки", signedFile, ct);

                if (actDocuments.Length != 0)
                {
                    var settings = await ActDocumentPrint.ReadSettingsAsync(_db, ct);
                    var template = ActDocumentPrint.SelectTemplate(settings);
                    foreach (var act in actDocuments)
                    {
                        var actSeller = await _documentSeller.ResolveAsync(act, company, freeze: false, ct);
                        var options = await _documentSeller.ReadImagePrintDefaultsAsync(act, ct);
                        var lines = act.LineItems.OrderBy(line => line.SortOrder).ThenBy(line => line.Id).ToArray();
                        var html = options is null
                            ? ActDocumentTemplateEngine.RenderHtml(template.Html, act, lines, actSeller, settings.PrintWithSignatureAndSealByDefault)
                            : ActDocumentTemplateEngine.RenderHtml(template.Html, act, lines, actSeller, options);
                        await AddPdf($"Акты/Акт-{act.Id}.pdf", await RenderContractPdfAsync(html, ct));
                    }
                }

                async Task AddPdf(string name, byte[] pdf)
                {
                    if (pdf.Length == 0) throw new IOException("Empty PDF.");
                    if (pdf.Length > remaining) throw new TerminationPackageSizeException();
                    remaining -= pdf.Length;
                    await using var entry = archive.CreateEntry(name, CompressionLevel.Fastest).Open();
                    await entry.WriteAsync(pdf, ct);
                }
            }
            if (preview is not null)
            {
                var stillReady = await ReadCurrentTerminationReadinessAsync(id, draft.Id, draft.Version, date, cases, ct);
                if (stillReady.Value != preview) return Conflict(new { message = TerminationPackageSourceChanged });
            }
            var suffix = preview is null ? string.Empty : "-draft";
            return File(output.ToArray(), "application/zip", $"contract-termination-{SanitizeFilePart(contract.Number)}{suffix}.zip");
        }
        catch (TerminationPackageSizeException)
        {
            return Conflict(new { message = TerminationPackageTooLarge });
        }
        catch (SellerSelectionException error)
        {
            return Conflict(new { message = error.Message });
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or UnauthorizedAccessException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { message = "Не удалось получить все документы комплекта. Повторите скачивание позже." });
        }
    }

    private async Task<ActionResult<TerminationPackageFinalAct>> ReadTerminationPackageFinalActAsync(int contractId,
        ContractTerminationReconciliationVersion closingVersion, DataVisibilityAccess cases, CancellationToken ct)
    {
        var signature = await _db.ContractTerminationFinalActSignatures.AsNoTracking()
            .SingleOrDefaultAsync(item => item.ProcessId == closingVersion.ProcessId, ct);
        TerminationEvidence? signedFile = null;
        if (signature is not null)
        {
            if (signature.CompanyId != closingVersion.CompanyId || signature.ClientId != closingVersion.ClientId
                || signature.LegalEntityId != closingVersion.LegalEntityId)
                return Conflict(new { message = TerminationPackageSourceChanged });
            signedFile = await ReadArchivedFinalSignatureEvidenceAsync(contractId, signature, cases, ct);
            if (signedFile is null) return Conflict(new { message = TerminationPackageSourceChanged });
        }
        var delivery = await _db.ContractTerminationFinalActDeliveries.AsNoTracking()
            .Where(item => item.ProcessId == closingVersion.ProcessId && item.State == ContractTerminationReconciliationEmail.Sent)
            .Select(item => new { item.ContentSha256, item.Pdf }).SingleOrDefaultAsync(ct);
        if (delivery is not null && (!delivery.Pdf.AsSpan().StartsWith("%PDF-"u8)
            || signature is not null && delivery.ContentSha256 != signature.ContentSha256))
            return Conflict(new { message = TerminationPackageSourceChanged });
        return new TerminationPackageFinalAct(delivery?.Pdf, signedFile);
    }

    private async Task<ActionResult<TerminationPackageBasis>> ReadTerminationPackageBasisAsync(Contract contract, Guid? draftId,
        Guid? draftVersion, DataVisibilityAccess cases, CancellationToken ct)
    {
        if (draftId.HasValue || draftVersion.HasValue)
        {
            if (draftId is not Guid requestedId || draftVersion is not Guid requestedVersion) return BadRequest();
            if (await RequireSectionPermissionAsync(RolePermissionCatalog.Contracts, permission => permission.CanEdit, ct) is { } denied)
                return denied;
            var active = await ActiveTerminationDrafts(contract.Id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (active is null || !MatchesTerminationDraft(active, requestedId, requestedVersion))
                return Conflict(new { message = TerminationDraftChanged });
            if (active.TerminationDate is not DateTime savedDate || string.IsNullOrWhiteSpace(active.Terms))
                return Conflict(new { message = "Сохраните дату и условия расторжения в черновике." });
            if (active.ConfirmationDocumentId is null)
                return Conflict(new { message = "Приложите письменное подтверждение клиента о расторжении." });
            var date = DateOnly.FromDateTime(savedDate);
            var current = await ReadCurrentTerminationReadinessAsync(contract.Id, requestedId, requestedVersion, date, cases, ct);
            if (current.Result is { } error) return error;
            var preview = current.Value!;
            var proof = preview.Proof;
            return new TerminationPackageBasis(active, new TerminationClosingRecord(active.Id, preview.VersionId, date, preview.Fingerprint,
                preview.SignatureExceptionId, proof.Id, proof.Version, proof.CaseId), preview);
        }
        if (contract.Status != ContractStatus.Terminated || contract.TerminationDate is not DateTime terminatedOn)
            return Conflict(new { message = "Откройте сохранённый черновик расторжения, чтобы сформировать комплект." });
        var metadata = await _db.ObjectAuditEvents.AsNoTracking()
            .Where(item => item.ObjectType == "contract" && item.ObjectId == contract.Id
                && (item.Action == TerminationClosedWithAct || item.Action == TerminationClosedWithSignatureException))
            .OrderByDescending(item => item.Id).Select(item => item.MetadataJson).FirstOrDefaultAsync(ct);
        var receipt = ReadTerminationPackageJson<TerminationClosingRecord>(metadata);
        if (receipt is null || receipt.Date != DateOnly.FromDateTime(terminatedOn))
            return Conflict(new { message = TerminationPackageMissing });
        var draft = await _db.ContractTerminationProcesses.AsNoTracking().SingleOrDefaultAsync(item =>
            item.Id == receipt.DraftId && item.ContractId == contract.Id && item.CompletedAtUtc != null, ct);
        if (draft?.TerminationDate is not DateTime recordedDate || DateOnly.FromDateTime(recordedDate) != receipt.Date
            || string.IsNullOrWhiteSpace(draft.Terms) || draft.Terms != contract.TerminationTerms
            || draft.FinancialTerms != contract.TerminationFinancialTerms || draft.Reason != contract.TerminationReason)
            return Conflict(new { message = TerminationPackageSourceChanged });
        return new TerminationPackageBasis(draft, receipt, null);
    }

    private async Task<TerminationEvidence?> FindArchivedTerminationPackageProofAsync(int id, Guid versionId, Guid? approvalId,
        TerminationSignatureTarget target, DataVisibilityAccess access, CancellationToken ct)
    {
        if (!approvalId.HasValue) return await ReadRecordedTerminationSignedEvidenceAsync(id, versionId, target, access, ct);
        var approval = await _db.ContractTerminationReconciliationSignatureExceptions.AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == approvalId && item.VersionId == versionId, ct);
        return approval is null ? null : await ReadSignatureExceptionEvidenceAsync(id, target, access, approval, ct);
    }

    private async Task CopyTerminationPackageEvidenceAsync(ZipArchive archive, string name, TerminationEvidence proof, CancellationToken ct)
    {
        if (_productStorageReader is not null)
        {
            var result = await _productStorageReader.OpenReadAsync(LegacyStorageSources.CaseDocuments,
                proof.Id, proof.FileName, proof.ContentType, ct);
            await using var stored = result.File;
            if (result.Status != ProductStorageReadStatus.Legacy)
            {
                if (result.Status != ProductStorageReadStatus.Available || stored is null) throw new IOException("Case document unavailable.");
                await CopyToEntry(stored.Content);
                return;
            }
        }
        if (_caseDocumentStorage?.Exists(proof.StoragePath) != true) throw new IOException("Case document missing.");
        await using var local = new FileStream(_caseDocumentStorage.ResolvePath(proof.StoragePath), FileMode.Open,
            FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        await CopyToEntry(local);

        async Task CopyToEntry(Stream source)
        {
            var extension = proof.ContentType.ToLowerInvariant() switch
            {
                "application/pdf" => ".pdf",
                "image/png" => ".png",
                "image/jpeg" => ".jpg",
                "image/tiff" => ".tiff",
                "message/rfc822" => ".eml",
                "text/plain" => ".txt",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => ".docx",
                _ => ".bin",
            };
            await using var entry = archive.CreateEntry(name + extension, CompressionLevel.Fastest).Open();
            var buffer = new byte[64 * 1024];
            long bytes = 0;
            int count;
            while ((count = await source.ReadAsync(buffer, ct)) != 0)
            {
                bytes += count;
                if (bytes > proof.SizeBytes) throw new IOException("Case document length changed.");
                await entry.WriteAsync(buffer.AsMemory(0, count), ct);
            }
            if (bytes != proof.SizeBytes) throw new IOException("Case document length changed.");
        }
    }

    internal static int[]? TerminationPackageActIds(IEnumerable<ContractTerminationReconciliationRowDto> actRows)
    {
        // Each PDF is rendered once. Keep all dated references for the evidence checks.
        var ids = actRows.Select(row => row.SourceId).Distinct().Take(TerminationPackageActLimit + 1).ToArray();
        return ids.Length > TerminationPackageActLimit ? null : ids;
    }

    private static T? ReadTerminationPackageJson<T>(string? json) where T : class
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonSerializer.Deserialize<T>(json); }
        catch (JsonException) { return null; }
    }

    private sealed class TerminationPackageSizeException : Exception;
    private sealed record TerminationRegisterRow(Guid Id, int InvoicePaymentId, int SourcePaymentId, DateTime Date, long AmountMinor, string Reason);

    private static string RenderTerminationRegister(string number, DateOnly date, IEnumerable<TerminationRegisterRow> postings,
        IEnumerable<Act> acts, IReadOnlyList<ContractTerminationReconciliationRowDto> reconciliation)
    {
        var culture = CultureInfo.GetCultureInfo("ru-RU");
        var numbers = reconciliation.Where(row => row.Kind == "invoice").ToDictionary(row => row.SourceId, row => row.Number);
        var actNumbers = reconciliation.Where(row => row.ReferencesAct)
            .GroupBy(row => row.SourceId).ToDictionary(group => group.Key, group => group.First().Number);
        var rows = new StringBuilder();
        foreach (var posting in postings)
        {
            var invoice = numbers.GetValueOrDefault(posting.InvoicePaymentId) is { Length: > 0 } invoiceNumber
                ? $"счёт №{invoiceNumber}" : $"запись счёта {posting.InvoicePaymentId}";
            Add(posting.Date.ToString("dd.MM.yyyy", culture), $"Сторно, {invoice}, позиция {posting.SourcePaymentId}",
                posting.AmountMinor / 100m, posting.Reason);
        }
        foreach (var act in acts.Where(item => item.OriginalActId.HasValue))
        {
            var original = actNumbers.GetValueOrDefault(act.OriginalActId!.Value) is { Length: > 0 } originalNumber
                ? $"исходный акт №{originalNumber}" : $"запись исходного акта {act.OriginalActId}";
            Add(act.Date.ToString("dd.MM.yyyy", culture), $"Корректировочный акт №{act.Number}, {original}",
                act.Amount, "Сумма корректировочного акта");
        }
        if (rows.Length == 0) rows.Append("<tr><td colspan=\"4\">Сторно и корректировок в комплекте нет.</td></tr>");
        return $$"""
            <!doctype html>
            <html lang="ru"><head><meta charset="utf-8"><title>Реестр сторно и корректировок</title>
            <style>
            body { font: 13px sans-serif; } table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #aaa; padding: 6px; } tr { break-inside: avoid; }
            </style></head><body><h1>Реестр сторно и корректировок</h1>
            <p>Договор №{{WebUtility.HtmlEncode(number)}} на {{date.ToString("dd.MM.yyyy", culture)}}</p>
            <table><thead><tr><th>Дата</th><th>Документ</th><th>Сумма, ₽</th><th>Основание</th></tr></thead><tbody>
            {{rows}}
            </tbody></table></body></html>
            """;

        void Add(string when, string document, decimal amount, string reason)
            => rows.Append("<tr><td>").Append(WebUtility.HtmlEncode(when)).Append("</td><td>")
                .Append(WebUtility.HtmlEncode(document)).Append("</td><td>").Append(amount.ToString("N2", culture))
                .Append("</td><td>").Append(WebUtility.HtmlEncode(reason)).Append("</td></tr>");
    }
}
