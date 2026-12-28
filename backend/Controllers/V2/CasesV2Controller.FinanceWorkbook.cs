using System.Globalization;
using System.IO.Compression;
using System.Security;
using System.Text;
using System.Xml;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private static void WriteFinanceWorkbook(Stream output, int caseId, FinanceRegistryQuery query,
        FinanceRegistryPage registry, IReadOnlyList<FinanceRegistryDiscrepancy> differences, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true);
        FinanceSheet.WritePackage(zip);
        var company = query.CompanyId is int sellerId
            ? registry.Companies.FirstOrDefault(c => c.CompanyId == sellerId)?.CompanyName ?? "По выбранной компании нет данных"
            : "Все компании";
        var period = (query.From, query.To) switch
        {
            (null or "", null or "") => "Весь период",
            (null or "", _) => $"По {Day(query.To!)}",
            (_, null or "") => $"С {Day(query.From!)}",
            _ => $"С {Day(query.From!)} по {Day(query.To!)}",
        };
        var order = query.Sort switch
        {
            "dateAsc" => "Сначала старые",
            "amountAsc" => "Сначала мелкие",
            "amountDesc" => "Сначала крупные",
            _ => "Сначала новые",
        };
        var search = string.IsNullOrWhiteSpace(query.Search) ? "Без поиска" : $"Поиск «{query.Search.Trim()}»";

        WriteSheet(1, "Реестр финансовых документов", $"Записей — {registry.Items.Count}",
            "Суммы документов указаны в исходной валюте. Расчёт в рублях приведён на листе «Сверка».",
            [("Дата", 15), ("Компания", 28), ("Вид", 19), ("Номер", 21), ("Направление", 19),
                ("Описание", 48), ("Статус", 24), ("Сумма", 19), ("Оплачено", 19), ("Остаток", 19),
                ("Валюта", 13), ("ID документа", 18), ("Ключ записи", 26)],
            sheet =>
            {
                foreach (var row in registry.Items)
                    sheet.Row(row.Date, row.CompanyName, Kind(row.Kind), row.Number, new WorkbookDirection(row.Direction),
                        row.Title, row.Status, row.Amount, row.Paid, row.Outstanding, row.Currency, row.DocumentId, row.Key);
            });

        WriteSheet(2, "Сверка по компаниям", "Рубли",
            "Разница равна оплатам по документам за вычетом операций. Расхождения могут компенсировать друг друга.",
            [("Компания", 32), ("Направление", 20), ("Начислено", 20), ("Оплачено", 20), ("Остаток", 20),
                ("По операциям", 20), ("Разница", 20), ("Расхождений", 19)],
            sheet =>
            {
                foreach (var seller in registry.Totals)
                {
                    WriteSide(seller.CompanyName, "Income", seller.Income);
                    WriteSide(seller.CompanyName, "Expense", seller.Expense);
                }

                void WriteSide(string name, string direction, FinanceReconciliation side)
                    => sheet.Row(name, new WorkbookDirection(direction), side.Accrued, side.Paid, side.Outstanding, side.Actual,
                        new WorkbookDelta(side.Difference), side.DiscrepancyCount);
            });

        WriteSheet(3, "Расхождения", differences.Count == 0 ? "Расхождений нет" : $"Расхождений — {differences.Count}",
            "Итоги в рублях показаны в первой строке каждой группы. Найдите исходную запись по ключу на листе «Реестр».",
            [("Компания", 28), ("Направление", 19), ("Основание", 32), ("Оплачено", 19), ("По операциям", 20),
                ("Разница", 19), ("Вид", 19), ("Дата", 15), ("Номер", 21), ("Описание", 45),
                ("Оплата по строке", 23), ("Операция по строке", 25), ("Ключ записи", 26), ("Ключ группы", 34)],
            sheet =>
            {
                foreach (var group in differences)
                {
                    // Keep the identifiers on every contributor for filtering, but the totals additive.
                    var first = true;
                    foreach (var row in group.Items)
                    {
                        sheet.Row(group.CompanyName, new WorkbookDirection(group.Direction), group.Label,
                            first ? group.Paid : null, first ? group.Actual : null, first ? new WorkbookDelta(group.Difference) : null,
                            Kind(row.Kind), row.Date, row.Number, row.Title, row.Paid, row.Kind == "operation" ? row.Amount : null,
                            row.Key, group.Key);
                        first = false;
                    }
                }
            });

        void WriteSheet(int index, string title, string summary, string note, (string Caption, int Width)[] columns,
            Action<FinanceSheet> writeData)
        {
            ct.ThrowIfCancellationRequested();
            using var writer = FinanceSheet.Open(zip, $"xl/worksheets/sheet{index}.xml");
            var sheet = new FinanceSheet(writer, ct);
            sheet.Begin(columns, $"{title}   ·   Дело №{caseId}   ·   {summary}",
                $"{company}   ·   {period}   ·   {Kind(query.Kind)}", $"{search}   ·   {order}",
                registry.Limited ? $"Сверка может быть неполной. {note}" : note, registry.Limited);
            writeData(sheet);
            sheet.End(columns.Length);
        }

        static string Day(string value) => DateOnly.ParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture)
            .ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);

        static string Kind(string? kind) => kind switch
        {
            "invoice" => "Счёт",
            "payment" => "Платёж",
            "accrual" => "Начисление",
            "operation" => "Операция",
            "contract" => "Договор",
            "act" => "Акт",
            "powerOfAttorney" => "Доверенность",
            _ => "Все записи",
        };
    }

    private readonly record struct WorkbookDirection(string? Code);
    private readonly record struct WorkbookDelta(decimal Value);

    // Stream each worksheet into its own ZIP entry. Only values produced by the server can become
    // numbers. User-entered text, including numbers with leading zeros, is always an inline string.
    private sealed class FinanceSheet(TextWriter writer, CancellationToken ct)
    {
        private const int HeadingRow = 5;
        private const int LastRow = 1_048_576;
        private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        private int _row;

        // Order corresponds to cellXfs in styles.xml.
        private enum Style { Default, Title, Context, Warning, Heading, Text, Date, Amount, Delta, Income, Expense }

        public void Begin((string Caption, int Width)[] columns, string title, string scope, string filters,
            string note, bool limited)
        {
            writer.Write("""
                <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <sheetViews><sheetView workbookViewId="0" showGridLines="0" zoomScale="90">
                    <pane ySplit="5" topLeftCell="A6" activePane="bottomLeft" state="frozen"/>
                  </sheetView></sheetViews>
                  <sheetFormatPr defaultRowHeight="21"/>
                  <cols>
                """);
            for (var c = 1; c <= columns.Length; c++)
                writer.Write($"<col min=\"{c}\" max=\"{c}\" width=\"{columns[c - 1].Width}\" customWidth=\"1\"/>");
            writer.Write("</cols><sheetData>");
            WriteRow(Style.Title, 32, [title]);
            WriteRow(Style.Context, 25, [scope]);
            WriteRow(Style.Context, 25, [filters]);
            WriteRow(limited ? Style.Warning : Style.Context, 32, [note]);
            WriteRow(Style.Heading, 28, columns.Select(column => (object?)column.Caption).ToArray());
        }

        public void End(int columnCount)
        {
            var last = (char)('A' + columnCount - 1);
            writer.Write($"</sheetData><autoFilter ref=\"A{HeadingRow}:{last}{_row}\"/><mergeCells count=\"{HeadingRow - 1}\">");
            for (var i = 1; i < HeadingRow; i++)
                writer.Write($"<mergeCell ref=\"A{i}:{last}{i}\"/>");
            writer.Write("</mergeCells></worksheet>");
        }

        public void Row(params object?[] values) => WriteRow(Style.Text, 0, values);

        private void WriteRow(Style style, int height, object?[] values)
        {
            ct.ThrowIfCancellationRequested();
            if (++_row > LastRow) throw new InvalidDataException("Слишком много строк для одного листа Excel.");
            var size = height > 0 ? $" ht=\"{height}\" customHeight=\"1\"" : "";
            writer.Write($"<row r=\"{_row}\"{size}>");
            for (var i = 0; i < values.Length; i++)
            {
                var cell = $"{(char)('A' + i)}{_row}";
                switch (values[i])
                {
                    case string text: Text(cell, text, style); break;
                    case int count: Number(cell, count, Style.Default); break;
                    case decimal amount: Number(cell, amount, Style.Amount); break;
                    case WorkbookDelta delta:
                        Number(cell, delta.Value, delta.Value == 0m ? Style.Amount : Style.Delta);
                        break;
                    case WorkbookDirection { Code: "Income" }: Text(cell, "Доход", Style.Income); break;
                    case WorkbookDirection { Code: "Expense" }: Text(cell, "Расход", Style.Expense); break;
                    case DateOnly day:
                        // Excel's 1900 calendar includes an extra day after February.
                        if (day.Year < 1900) Text(cell, day.ToString("dd.MM.yyyy", Inv), Style.Text);
                        else Number(cell, day.DayNumber - new DateOnly(1899, 12, 31).DayNumber
                            + (day >= new DateOnly(1900, 3, 1) ? 1 : 0), Style.Date);
                        break;
                }
            }
            writer.Write("</row>");
        }

        private void Number(string cell, decimal value, Style style)
            => writer.Write($"<c r=\"{cell}\" s=\"{(int)style}\"><v>{value.ToString(Inv)}</v></c>");

        private void Text(string cell, string text, Style style)
        {
            if (text.Length > 32_767) throw new InvalidDataException("Слишком длинное значение для ячейки Excel.");
            var clean = new StringBuilder(text.Length);
            for (var i = 0; i < text.Length; i++)
            {
                if (char.IsSurrogatePair(text, i)) clean.Append(text[i]).Append(text[++i]);
                else if (XmlConvert.IsXmlChar(text[i])) clean.Append(text[i]);
            }
            writer.Write($"<c r=\"{cell}\" s=\"{(int)style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">");
            writer.Write(SecurityElement.Escape(clean.ToString()));
            writer.Write("</t></is></c>");
        }

        public static StreamWriter Open(ZipArchive zip, string path)
            => new(zip.CreateEntry(path, CompressionLevel.Fastest).Open(), new UTF8Encoding(false), 16 * 1024);

        public static void WritePackage(ZipArchive zip)
        {
            Add("[Content_Types].xml", """
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Default Extension="xml" ContentType="application/xml"/>
                  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
                  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                </Types>
                """);
            Add("_rels/.rels", """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
                </Relationships>
                """);
            Add("xl/workbook.xml", """
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  <bookViews><workbookView/></bookViews>
                  <sheets>
                    <sheet name="Реестр" sheetId="1" r:id="rId1"/>
                    <sheet name="Сверка" sheetId="2" r:id="rId2"/>
                    <sheet name="Расхождения" sheetId="3" r:id="rId3"/>
                  </sheets>
                </workbook>
                """);
            Add("xl/_rels/workbook.xml.rels", """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
                  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
                  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
                  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
                </Relationships>
                """);
            Add("xl/styles.xml", """
                <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                  <numFmts count="2">
                    <numFmt numFmtId="164" formatCode="dd.mm.yyyy"/>
                    <numFmt numFmtId="165" formatCode="+#,##0.00;-#,##0.00;0.00"/>
                  </numFmts>
                  <fonts count="6">
                    <font><sz val="11"/><color rgb="FF17324B"/><name val="Calibri"/></font>
                    <font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
                    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
                    <font><b/><sz val="11"/><color rgb="FF975100"/><name val="Calibri"/></font>
                    <font><b/><sz val="11"/><color rgb="FF047857"/><name val="Calibri"/></font>
                    <font><b/><sz val="11"/><color rgb="FFBE123C"/><name val="Calibri"/></font>
                  </fonts>
                  <fills count="6">
                    <fill><patternFill patternType="none"/></fill>
                    <fill><patternFill patternType="gray125"/></fill>
                    <fill><patternFill patternType="solid"><fgColor rgb="FF17324B"/></patternFill></fill>
                    <fill><patternFill patternType="solid"><fgColor rgb="FFF0F6FA"/></patternFill></fill>
                    <fill><patternFill patternType="solid"><fgColor rgb="FFFFF1D5"/></patternFill></fill>
                    <fill><patternFill patternType="solid"><fgColor rgb="FF0F6677"/></patternFill></fill>
                  </fills>
                  <borders count="2">
                    <border><left/><right/><top/><bottom/><diagonal/></border>
                    <border><left/><right/><top/><bottom style="thin"><color rgb="FFE1EAF1"/></bottom><diagonal/></border>
                  </borders>
                  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
                  <cellXfs count="11">
                    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
                    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>
                    <xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1" indent="1"/></xf>
                    <xf numFmtId="0" fontId="3" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1" indent="1"/></xf>
                    <xf numFmtId="0" fontId="2" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf>
                    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
                    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
                    <xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
                    <xf numFmtId="165" fontId="3" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
                    <xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
                    <xf numFmtId="0" fontId="5" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
                  </cellXfs>
                  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
                </styleSheet>
                """);

            void Add(string path, string value)
            {
                using var part = Open(zip, path);
                part.Write(value);
            }
        }
    }
}
