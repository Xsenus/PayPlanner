using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Storage;
using PayPlanner.Api.Services.Banking;
using PayPlanner.Api.Services.Cases;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public sealed record CaseFinanceActDto(int Id, string Number, DateTime Date, string? Title, decimal Amount, string Status);
    public sealed record CaseFinancePowerDto(int Id, string FileName, DateTime Date, string Status);

    private async Task<bool> AddFinanceDocumentsAsync(ClientCaseFinanceDetailDto detail, CaseFinanceSelection selection,
        bool hasPowerDocuments, DataVisibilityAccess paymentsVisibility, Lazy<Task<SectionAccessContext?>> accountAccess,
        TimeZoneInfo timeZone, int[] allowedCompanies, CancellationToken ct)
    {
        var ascending = selection.Filters?.Order == "asc";
        if (hasPowerDocuments && selection.Filters?.Section is null or "powers")
            detail.Powers = await ReadFinancePowersAsync(detail.CaseId, selection, ascending, timeZone, ct);

        if (selection.Filters?.Section is not (null or "acts")) return true;
        var acts = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct);
        if (acts?.Permission is not { CanView: true }) return selection.Filters?.Section != "acts";

        // Квитанция создаётся вместе с актом. При управляемом хранении одной попытки
        // недостаточно: финансовая запись появляется только в транзакции публикации.
        var caseId = detail.CaseId;
        var linkedIds = _db.ActCreateReceipts
            .Where(row => row.Operation == "work-order" && row.CaseId == caseId)
            .Select(row => row.ActId)
            .Concat(_db.GeneratedFinancialDocumentAttempts
                .Where(row => row.ClientCaseId == caseId && row.Kind == "act" && row.PublishedDocumentId > 0)
                .Select(row => row.EntityId));

        var accounts = await accountAccess.Value;
        if (accounts?.Permission is { CanView: true })
        {
            var invoices = CaseFinanceAccruals.ScopeCompanies(_db, _db.Payments.ApplyPaymentVisibility(paymentsVisibility), allowedCompanies)
                .ApplyPaymentVisibility(accounts.Visibility).ApplyUnambiguousInvoiceLinks()
                .Where(row => row.DocumentKind == DocumentKind.Invoice
                    && (row.ClientCaseId == caseId || row.InvoiceClientCases.Any(link => link.ClientCaseId == caseId)))
                .Select(row => row.Id);
            // Только явный внешний ключ. Не используем совпадение номера у другого продавца или дела.
            var invoiceActs = _db.Acts.Where(row => row.InvoiceId.HasValue && invoices.Contains(row.InvoiceId.Value))
                .ApplyInvoiceActOwnership(_db.Payments).Select(row => row.Id);
            linkedIds = linkedIds.Concat(invoiceActs);
        }

        var visibleActs = _db.Acts.AsNoTracking().ApplyActVisibility(acts.Visibility);
        var known = BankStatementImportAccess.ScopeKnownDocumentCompanies(_db, visibleActs, allowedCompanies);
        var query = visibleActs.Where(row => linkedIds.Contains(row.Id)
            && ((row.SellerCompanyId == null && row.SellerBranchId == null) || known.Any(companyAct => companyAct.Id == row.Id)));
        var ordered = ascending ? query.OrderBy(row => row.Date).ThenBy(row => row.Id)
            : query.OrderByDescending(row => row.Date).ThenByDescending(row => row.Id);
        var visible = await ordered.Select(row => new { row.Id, row.Number, row.Date, row.Title, row.Amount, row.Status })
            .ToListAsync(ct);
        detail.Acts = visible.Select(row => new CaseFinanceActDto(row.Id, row.Number, row.Date, row.Title,
                row.Amount, row.Status switch
                {
                    ActStatus.Created => "Создан",
                    ActStatus.Transferred => "Передан",
                    ActStatus.Signed => "Подписан",
                    ActStatus.Terminated => "Отменён",
                    _ => "Не указан",
                }))
            .Where(row => selection.IncludesDocument(row.Date, row.Number, row.Title, row.Status))
            .ToList();
        return acts.Permission.CanExport || selection.Filters?.Section != "acts" && detail.Acts.Count == 0;
    }

    private async Task<IReadOnlyList<CaseFinancePowerDto>> ReadFinancePowersAsync(int caseId,
        CaseFinanceSelection selection, bool ascending, TimeZoneInfo timeZone, CancellationToken ct)
    {
        // Новая версия могла сменить тип или стать недоступной. В обоих случаях
        // не показываем старую, даже если она подходит по дате и имени файла.
        var query = _db.ClientCaseDocuments.AsNoTracking()
            .Where(row => row.ClientCaseId == caseId && row.DocumentType == "Доверенность")
            .Where(row => row.DocumentKey == "" || !_db.ClientCaseDocuments.Any(other =>
                other.ClientCaseId == caseId && other.DocumentKey.ToUpper() == row.DocumentKey.ToUpper()
                && (other.Version > row.Version || other.Version == row.Version && other.Id > row.Id)))
            .Where(row => !_db.StorageProductBindings.Any(binding => binding.Source == LegacyStorageSources.CaseDocuments
                && binding.SourceId == row.Id && (binding.StorageObject.IsDeleted || binding.StorageObject.Tombstones.Any())));
        var ordered = ascending ? query.OrderBy(row => row.UploadedAt).ThenBy(row => row.Id)
            : query.OrderByDescending(row => row.UploadedAt).ThenByDescending(row => row.Id);
        var documents = await ordered.Select(row => new ClientCaseDocument
        {
            Id = row.Id,
            OriginalFileName = row.OriginalFileName,
            Status = row.Status,
            UploadedAt = row.UploadedAt,
            StoragePath = row.StoragePath,
        }).ToListAsync(ct);

        var result = new List<CaseFinancePowerDto>();
        foreach (var document in documents)
        {
            ct.ThrowIfCancellationRequested();
            var date = CalendarTimeZoneHelper.ToUserLocal(document.UploadedAt, timeZone).Date;
            // Как и в GetDocuments, проверяем наличие локального файла без открытия удалённого содержимого.
            if (selection.IncludesDocument(date, document.OriginalFileName, document.Status)
                && IsCaseDocumentAvailable(document))
                result.Add(new CaseFinancePowerDto(document.Id, document.OriginalFileName, date, document.Status));
        }
        return result;
    }
}
