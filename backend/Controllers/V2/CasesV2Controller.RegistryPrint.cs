using System.Text;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private const int RegistryPdfTableRows = 200;
    private const string RegistryPrintTableEnd = "</tbody></table>";
    private const string RegistryPrintHtmlEnd = "</body></html>";

    private static async Task WriteRegistryPrintHtmlAsync(IAsyncEnumerable<ClientCase> cases,
        DataVisibilityAccess? paymentsVisibility, DateTime generatedAtLocal, TimeZoneInfo timeZone,
        Stream output, CancellationToken ct, bool showGeneratedAt, bool splitTables = false, IReadOnlyList<RegistryPrintColumn>? columns = null)
    {
        var canViewFinance = paymentsVisibility is not null;
        var includeFinanceSummary = canViewFinance && (columns is null || columns.Any(column => column.Total is not null));
        var configuredTableStart = columns is null ? null : BuildConfiguredPrintTableStart(columns);
        var totals = new RegistryReportTotals();
        await using var body = CreateRegistryExportTempFile("htmlrows");
        await using (var rows = new StreamWriter(body, new UTF8Encoding(false), bufferSize: 8192, leaveOpen: true))
        {
            await foreach (var item in cases.WithCancellation(ct))
            {
                if (splitTables && totals.Count > 0 && totals.Count % RegistryPdfTableRows == 0)
                {
                    var table = configuredTableStart ?? BuildRegistryPrintTableStart(canViewFinance, paymentsVisibility is { SeesAll: false });
                    await rows.WriteLineAsync(RegistryPrintTableEnd.AsMemory(), ct);
                    await rows.WriteLineAsync(table.AsMemory(), ct);
                }
                var row = columns is null ? BuildRegistryPrintRow(item, timeZone, canViewFinance) : BuildConfiguredPrintRow(item, timeZone, columns);
                await rows.WriteLineAsync(row.AsMemory(), ct);
                totals.Add(item, includeFinanceSummary);
            }
            await rows.FlushAsync(ct);
        }

        var hasPartialFinance = includeFinanceSummary && totals.Count > 0 && paymentsVisibility is { SeesAll: false };
        await using var document = new StreamWriter(output, new UTF8Encoding(false), bufferSize: 8192, leaveOpen: true);
        var header = BuildRegistryPrintHeader(totals, generatedAtLocal, includeFinanceSummary, hasPartialFinance, splitTables, columns, showGeneratedAt);
        await document.WriteLineAsync(header.AsMemory(), ct);
        await document.WriteLineAsync((configuredTableStart ?? BuildRegistryPrintTableStart(canViewFinance, hasPartialFinance)).AsMemory(), ct);
        await document.FlushAsync(ct);
        body.Position = 0;
        await body.CopyToAsync(output, ct);
        await document.WriteLineAsync(RegistryPrintTableEnd.AsMemory(), ct);
        await document.WriteAsync(RegistryPrintHtmlEnd.AsMemory(), ct);
        await document.FlushAsync(ct);
    }

    private static string BuildRegistryPrintHeader(RegistryReportTotals totals, DateTime generatedAtLocal,
        bool canViewFinance, bool hasPartialFinance, bool splitTables, IReadOnlyList<RegistryPrintColumn>? columns, bool showGeneratedAt)
    {
        var generatedAt = FormatUserGeneratedAt(generatedAtLocal);
        var contentPolicy = splitTables
            ? """<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">"""
            : string.Empty;
        (string Label, decimal Value)[] amounts = !canViewFinance
            ? []
            : columns is not null
                ? columns.Where(column => column.Total is not null).Select(column => (column.Label, column.Total!(totals))).ToArray()
                : [
                    ("Гонорар", totals.Fee),
                    (hasPartialFinance ? "Счета (доступные)" : "Счета", totals.Billed),
                    (hasPartialFinance ? "Оплачено (доступные платежи)" : "Оплачено", totals.Paid),
                    (hasPartialFinance ? "Долг (расчёт по доступным платежам)" : "Долг", totals.Debt),
                ];
        var summaryColumns = 1 + amounts.Length;
        var financeSummary = string.Concat(amounts.Select(amount =>
            $"<div><span>{Html(amount.Label)}</span><strong>{Html(FormatMoney(amount.Value))}</strong></div>"));
        return $$"""
            <!doctype html>
            <html lang="ru">
            <head>
              <meta charset="utf-8">
              {{contentPolicy}}
              <title>Реестр дел</title>
              <style>
                body { font-family: Arial, sans-serif; color: #0f172a; margin: 24px; }
                h1 { margin: 0 0 6px; font-size: 24px; }
                .meta { color: #64748b; margin-bottom: 18px; font-size: 12px; }
                .summary { display: grid; grid-template-columns: repeat({{summaryColumns}}, minmax(120px, 1fr)); gap: 8px; margin-bottom: 18px; }
                .summary div { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; }
                .summary span { display: block; color: #64748b; font-size: 11px; text-transform: uppercase; }
                .summary strong { font-size: 15px; }
                table { border-collapse: collapse; width: 100%; font-size: 11px; }
                th, td { border: 1px solid #cbd5e1; padding: 6px 7px; vertical-align: top; }
                th { background: #f1f5f9; text-align: left; }
                .muted { color: #64748b; margin-top: 3px; }
                .num { white-space: nowrap; text-align: right; }
                @media print {
                  body { margin: 10mm; }
                  .summary { grid-template-columns: repeat({{summaryColumns}}, 1fr); }
                  tbody tr { break-inside: avoid; }
                }
              </style>
            </head>
            <body>
              <h1>Реестр дел</h1>
              {{(showGeneratedAt ? $"<div class=\"meta\">Сформировано: {Html(generatedAt)}.</div>" : string.Empty)}}
              {{(hasPartialFinance ? "<div class=\"meta\">Финансовые суммы рассчитаны только по доступным платежам и могут быть неполными.</div>" : string.Empty)}}
              <section class="summary">
                <div><span>Дел</span><strong>{{totals.Count}}</strong></div>
                {{financeSummary}}
              </section>
            """;
    }

    private static string BuildRegistryPrintTableStart(bool canViewFinance, bool hasPartialFinance)
    {
        var financeHeaders = canViewFinance
            ? $"""
                    <th>Гонорар</th>
                    <th>{(hasPartialFinance ? "Счета (доступные)" : "Счета")}</th>
                    <th>{(hasPartialFinance ? "Оплачено (доступные платежи)" : "Оплачено")}</th>
                    <th>{(hasPartialFinance ? "Долг (расчёт по доступным платежам)" : "Долг")}</th>
              """
            : string.Empty;

        return $$"""
              <table>
                <thead>
                  <tr>
                    <th>№ дела</th>
                    <th>Название / клиент</th>
                    <th>Ответственный</th>
                    <th>Статус</th>
                    <th>Тип</th>
                    <th>Этап</th>
                    <th>Срок</th>
                    {{financeHeaders}}
                    <th>Задачи</th>
                    <th>Последняя активность</th>
                    <th>Следующий автоконтроль</th>
                    <th>Причина исключения</th>
                  </tr>
                </thead>
                <tbody>
            """;
    }

    private static string BuildRegistryPrintRow(ClientCase item, TimeZoneInfo timeZone, bool canViewFinance)
        => $"""
            <tr>
              <td>{Html(item.CaseNumber)}</td>
              <td>
                <strong>{Html(item.Title)}</strong>
                <div class="muted">{Html(GetOwnerName(item))}</div>
                {(item.RegistryContractNumbers is { Length: > 0 } numbers
                    ? $"""<div class="muted">Договоры: {Html(string.Join(", ", numbers))}</div>"""
                    : string.Empty)}
              </td>
              <td>{Html(GetResponsibleName(item))}</td>
              <td>{Html(GetCaseStatusLabel(item.Status))}</td>
              <td>{Html(item.CaseType)}</td>
              <td>{Html(item.Stage)}</td>
              <td>{Html(FormatRuDate(item.DueDate))}</td>
              {(canViewFinance ? $"""
              <td class="num">{Html(FormatMoney(item.FeeAmount))}</td>
              <td class="num">{Html(FormatMoney(item.IncomeTotal))}</td>
              <td class="num">{Html(FormatMoney(item.IncomePaid))}</td>
              <td class="num">{Html(FormatMoney(item.IncomeOutstanding))}</td>
              """ : string.Empty)}
              <td>{Html(FormatTaskSummaryValue(item, item.OpenTaskCount))} / {Html(FormatTaskSummaryValue(item, item.OverdueTaskCount))}</td>
              <td>{Html(FormatRuDateTime(GetLatestCaseActivityAt(item), timeZone))}</td>
              <td>{Html(FormatRuDateTime(item.NextInactivityControlAt, timeZone))}</td>
              <td>{Html(item.InactivityControlExclusionReason)}</td>
            </tr>
            """;
}
