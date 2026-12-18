using System.Globalization;
using System.Text;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    // Leave room for the report summary and column headings within the .xls worksheet limit.
    private const int RegistryExcelWorksheetRows = 65_000;

    private static async Task WriteRegistryExcelAsync(IAsyncEnumerable<ClientCase> cases,
        DataVisibilityAccess? paymentsVisibility, DateTime generatedAtLocal, TimeZoneInfo timeZone,
        Stream output, CancellationToken ct, bool includeContracts, bool showGeneratedAt)
    {
        var canViewFinance = paymentsVisibility is not null;
        var totals = new RegistryReportTotals();
        var markup = new StringBuilder();
        await using var body = CreateRegistryExportTempFile("rows");
        await using (var rows = new StreamWriter(body, new UTF8Encoding(false), bufferSize: 8192, leaveOpen: true))
        {
            await foreach (var item in cases.WithCancellation(ct))
            {
                if (totals.Count > 0 && totals.Count % RegistryExcelWorksheetRows == 0)
                {
                    AppendRegistryExcelWorksheetEnd(markup);
                    var sheetNumber = totals.Count / RegistryExcelWorksheetRows + 1;
                    AppendRegistryExcelWorksheetStart(markup, $"Реестр дел {sheetNumber.ToString(CultureInfo.InvariantCulture)}");
                    AppendExcelRow(markup, BuildRegistryTableColumns(canViewFinance, paymentsVisibility is { SeesAll: false }, includeContracts));
                }

                AppendExcelRow(markup, BuildRegistryTableRow(item, timeZone, canViewFinance, includeContracts));
                await rows.WriteAsync(markup.ToString().AsMemory(), ct);
                markup.Clear();
                totals.Add(item, canViewFinance);
            }
            await rows.FlushAsync(ct);
        }

        // The original workbook places totals before the data. Build that section after reading every row.
        var hasPartialFinance = totals.Count > 0 && paymentsVisibility is { SeesAll: false };
        markup
            .AppendLine("""<?xml version="1.0" encoding="utf-8"?>""")
            .AppendLine("""<?mso-application progid="Excel.Sheet"?>""")
            .AppendLine("""<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">""");
        AppendRegistryExcelWorksheetStart(markup, "Реестр дел");
        AppendExcelRow(markup, ["Реестр дел"]);
        if (showGeneratedAt) AppendExcelRow(markup, ["Сформировано", FormatUserGeneratedAt(generatedAtLocal)]);
        if (hasPartialFinance)
        {
            AppendExcelRow(markup, ["Доступ к платежам", "Финансовые суммы рассчитаны только по доступным платежам и могут быть неполными."]);
        }
        AppendExcelRow(markup, []);
        AppendExcelRow(markup, ["Дел", totals.Count.ToString(CultureInfo.InvariantCulture)]);
        if (canViewFinance)
        {
            AppendExcelRow(markup, ["Гонорар", FormatMoney(totals.Fee)]);
            AppendExcelRow(markup, [hasPartialFinance ? "Счета (доступные)" : "Счета", FormatMoney(totals.Billed)]);
            AppendExcelRow(markup, [hasPartialFinance ? "Оплачено (доступные платежи)" : "Оплачено", FormatMoney(totals.Paid)]);
            AppendExcelRow(markup, [hasPartialFinance ? "Долг (расчёт по доступным платежам)" : "Долг", FormatMoney(totals.Debt)]);
        }
        AppendExcelRow(markup, []);
        AppendExcelRow(markup, BuildRegistryTableColumns(canViewFinance, hasPartialFinance, includeContracts));

        await using var workbook = new StreamWriter(output, Encoding.UTF8, bufferSize: 8192, leaveOpen: true);
        await workbook.WriteAsync(markup.ToString().AsMemory(), ct);
        await workbook.FlushAsync(ct);
        body.Position = 0;
        await body.CopyToAsync(output, ct);

        markup.Clear();
        AppendRegistryExcelWorksheetEnd(markup);
        markup.AppendLine("</Workbook>");
        await workbook.WriteAsync(markup.ToString().AsMemory(), ct);
        await workbook.FlushAsync(ct);
    }

    private static void AppendRegistryExcelWorksheetStart(StringBuilder builder, string name)
    {
        builder.Append("  <Worksheet ss:Name=\"").Append(Html(name)).AppendLine("\">")
            .AppendLine("    <Table>");
    }

    private static void AppendRegistryExcelWorksheetEnd(StringBuilder builder)
        => builder.AppendLine("    </Table>").AppendLine("  </Worksheet>");

    private static void AppendExcelRow(StringBuilder builder, IEnumerable<string?> values)
    {
        builder.Append("      <Row>");
        foreach (var value in values)
        {
            builder.Append("<Cell><Data ss:Type=\"String\">")
                .Append(Html(value))
                .Append("</Data></Cell>");
        }
        builder.AppendLine("</Row>");
    }
}
