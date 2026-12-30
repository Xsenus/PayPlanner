using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Extensions;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;
using PayPlanner.Api.Services.Acts;

namespace PayPlanner.Api.Controllers;

public sealed class ActRegistryExportRequest
{
    public string Scope { get; init; } = string.Empty;
    public string? PageIds { get; init; }
    public int Page { get; init; } = 1;
    public int PageSize { get; init; } = 20;
    public DateTime? From { get; init; }
    public DateTime? To { get; init; }
    public ActStatus? Status { get; init; }
    public PaymentType? Type { get; init; }
    public int? ClientId { get; init; }
    public string? ClientIds { get; init; }
    public int? ResponsibleId { get; init; }
    public string? Search { get; init; }
    public string? SortBy { get; init; }
    public string? SortDir { get; init; }
    public int? LegalEntityId { get; init; }
    public int? CaseId { get; init; }
    public string? WorkflowStatus { get; init; }
    public int? ContractId { get; init; }
    public int? InvoiceId { get; init; }
    public int? PaymentId { get; init; }
}

public partial class ActsController
{
    private const int MaxActRegistryRows = 5000;

    private IQueryable<Act> FilterActRegistry(
        DataVisibilityAccess visibility, DateTime? from, DateTime? to, ActStatus? status, PaymentType? type,
        int? clientId, int? responsibleId, string? search, int? legalEntityId, int? caseId,
        string? normalizedWorkflowStatus, string? clientIds, int? contractId, int? invoiceId, int? paymentId)
    {
        var query = _db.Acts.AsNoTracking()
            .ApplyActVisibility(visibility)
            .ApplyActFilters(from, to, status, type, clientId, responsibleId, search);

        if (legalEntityId.HasValue)
        {
            query = query.Where(act => act.LegalEntityId == legalEntityId.Value);
        }

        if (caseId.HasValue)
        {
            query = query.Where(act =>
                act.InvoiceId.HasValue
                && _db.Payments.Any(invoice =>
                    invoice.Id == act.InvoiceId.Value
                    && (invoice.ClientCaseId == caseId.Value
                        || invoice.InvoiceClientCases.Any(link => link.ClientCaseId == caseId.Value))));
        }

        if (normalizedWorkflowStatus is not null)
        {
            query = query.Where(act => act.WorkflowStatus == normalizedWorkflowStatus);
        }

        var clientIdList = ParseIntList(clientIds);
        if (!string.IsNullOrWhiteSpace(clientIds) && clientIdList.Count == 0) return query.Where(_ => false);
        if (clientIdList.Count > 0)
        {
            query = query.Where(act => act.ClientId.HasValue && clientIdList.Contains(act.ClientId.Value));
        }

        if (contractId.HasValue)
        {
            query = query.Where(act =>
                _db.ContractActs.Any(link => link.ContractId == contractId.Value && link.ActId == act.Id)
                || (act.InvoiceId.HasValue && (
                    _db.ContractInvoices.Any(link => link.ContractId == contractId.Value && link.InvoiceId == act.InvoiceId.Value)
                    || _db.Payments.Any(payment => payment.Id == act.InvoiceId.Value && payment.ContractId == contractId.Value))));
        }

        if (invoiceId.HasValue)
        {
            query = query.Where(act =>
                act.InvoiceId == invoiceId.Value
                || (!act.InvoiceId.HasValue
                    && act.InvoiceNumber != null
                    && _db.Payments.Any(invoice =>
                        invoice.Id == invoiceId.Value
                        && invoice.Account == act.InvoiceNumber)));
        }

        if (paymentId.HasValue)
        {
            query = query.Where(act =>
                act.InvoiceId.HasValue
                && _db.Payments.Any(payment =>
                    payment.Id == paymentId.Value
                    && (
                        payment.Id == act.InvoiceId.Value
                        || (payment.InvoiceId.HasValue
                            && _db.Payments.Any(invoice =>
                                invoice.Id == act.InvoiceId.Value
                                && invoice.InvoiceId == payment.InvoiceId.Value)))));
        }
        return query;
    }

    private static int[]? ParseActPageIds(string? value, int pageSize)
    {
        if (string.IsNullOrWhiteSpace(value) || value.Length > 2200) return null;
        var parts = value.Split(',', StringSplitOptions.TrimEntries);
        if (parts.Length > pageSize) return null;
        var ids = new int[parts.Length];
        for (var i = 0; i < parts.Length; i++)
            if (!int.TryParse(parts[i], NumberStyles.None, CultureInfo.InvariantCulture, out ids[i]) || ids[i] <= 0)
                return null;
        return ids.Distinct().Count() == ids.Length ? ids : null;
    }

    [HttpGet("export.csv")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ExportCsv([FromQuery] ActRegistryExportRequest request, CancellationToken ct)
    {
        var access = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (access?.Permission is not { CanView: true, CanExport: true }) return Forbid();

        var workflow = NormalizeActWorkflowStatusOrNull(request.WorkflowStatus);
        if (!string.IsNullOrWhiteSpace(request.WorkflowStatus) && workflow is null)
            return BadRequest(new { message = "Неизвестное состояние акта." });

        var page = request.Scope == "page";
        var offset = ((long)request.Page - 1) * request.PageSize;
        var pageIds = page ? ParseActPageIds(request.PageIds, request.PageSize) : null;
        if (page ? pageIds is null || request.PageSize is < 1 or > 200 || offset is < 0 or > int.MaxValue
                 : request.Scope != "filtered" || !string.IsNullOrWhiteSpace(request.PageIds))
            return BadRequest(new { message = "Уточните страницу или выберите выгрузку по фильтру." });

        IQueryable<Act> SelectRows(DataVisibilityAccess visibility)
        {
            var filtered = FilterActRegistry(visibility, request.From, request.To, request.Status, request.Type,
                request.ClientId, request.ResponsibleId, request.Search, request.LegalEntityId, request.CaseId,
                workflow, request.ClientIds, request.ContractId, request.InvoiceId, request.PaymentId)
                .ApplyActSort(request.SortBy, request.SortDir);
            return page ? filtered.Skip((int)offset).Take(request.PageSize) : filtered.Take(MaxActRegistryRows + 1);
        }

        var rows = await SelectRows(access.Visibility).Select(row => new
        {
            row.Id,
            row.Number,
            row.Date,
            row.Title,
            row.InvoiceNumber,
            row.Amount,
            row.Status,
            row.WorkflowStatus,
            Client = row.Client != null ? row.Client.Name : null,
            Company = row.LegalEntity != null ? row.LegalEntity.ShortName : null,
            Responsible = row.Responsible != null ? row.Responsible.FullName : null,
        }).ToListAsync(ct);

        if (rows.Count > MaxActRegistryRows)
            return BadRequest(new { message = "Уточните фильтры, чтобы выгрузить не более 5000 актов." });
        var ids = rows.Select(row => row.Id).ToArray();
        if (pageIds is not null && !ids.SequenceEqual(pageIds)) return RegistryChanged();
        if (rows.Count == 0) return NoContent();

        var csv = new StringBuilder("\uFEFFID;Номер акта;Дата;Наименование;Клиент;Юрлицо;Номер счёта;Сумма акта;Статус;Состояние;Ответственный\r\n");
        foreach (var row in rows)
        {
            ct.ThrowIfCancellationRequested();
            csv.AppendJoin(';',
                row.Id.ToString(CultureInfo.InvariantCulture),
                RegistryCell(row.Number),
                ActDomainService.NormalizeLocalDate(row.Date).ToString("dd.MM.yyyy", CultureInfo.InvariantCulture),
                RegistryCell(row.Title), RegistryCell(row.Client), RegistryCell(row.Company), RegistryCell(row.InvoiceNumber),
                row.Amount.ToString("0.00##########################", CultureInfo.InvariantCulture).Replace('.', ','),
                RegistryCell(FormatActStatus(row.Status)), RegistryCell(FormatActWorkflowStatus(row.WorkflowStatus)),
                RegistryCell(row.Responsible));
            csv.Append("\r\n");
        }

        // Re-read permissions and row ownership after building the file. A narrower scope must discard it.
        var current = await _db.ResolveSectionAccessAsync(User, RolePermissionCatalog.Acts, ct, requireApprovedUser: true);
        if (current?.Permission is not { CanView: true, CanExport: true }
            || current.Visibility.UserId != access.Visibility.UserId
            || (!current.Visibility.SeesAll && (access.Visibility.SeesAll
                || access.Visibility.VisibleUserIds.Except(current.Visibility.VisibleUserIds).Any()))) return Forbid();

        var latest = await SelectRows(current.Visibility).Select(row => row.Id).ToArrayAsync(ct);
        if (!ids.SequenceEqual(latest)) return RegistryChanged();
        return File(Encoding.UTF8.GetBytes(csv.ToString()), "text/csv; charset=utf-8", $"acts-{DateTime.UtcNow:yyyyMMdd-HHmmss}.csv");

        ConflictObjectResult RegistryChanged() => Conflict(new { message = "Состав реестра изменился. Обновите журнал и повторите выгрузку." });
    }

    private static string RegistryCell(string? value)
    {
        var cell = (value ?? string.Empty).Replace("\r\n", " ").Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ');
        if (cell.TrimStart() is ['=' or '+' or '-' or '@', ..]) cell = "'" + cell;
        return "\"" + cell.Replace("\"", "\"\"") + "\"";
    }
}
