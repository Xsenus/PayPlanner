using System.Globalization;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public sealed class CaseFinanceFilters
    {
        public string? DateFrom { get; set; }
        public string? DateTo { get; set; }
        public string? DateField { get; set; }
        public string? Search { get; set; }
        public string? Section { get; set; }
        public string? Order { get; set; }

        internal bool HasSelection => DateFrom != null || DateTo != null || Search != null || Section != null;
    }

    // Даты финансовых документов — календарные дни, без пересчёта в часовой пояс браузера.
    private sealed record CaseFinanceSelection(CaseFinanceFilters? Filters, DateOnly? From, DateOnly? To)
    {
        private readonly string? _search = NormalizeSearch(Filters?.Search);

        private static string? NormalizeSearch(string? value) => value?.Replace('ё', 'е').Replace('Ё', 'Е');

        public static bool TryCreate(CaseFinanceFilters? input, out CaseFinanceSelection selection)
        {
            selection = new(null, null, null);
            if (input is null) return true;

            var from = NormalizeOptional(input.DateFrom);
            var to = NormalizeOptional(input.DateTo);
            var field = NormalizeOptional(input.DateField);
            var search = NormalizeOptional(input.Search);
            var section = NormalizeOptional(input.Section);
            var order = NormalizeOptional(input.Order);
            var fromDate = ParseDate(from);
            var toDate = ParseDate(to);
            if (from != null && fromDate is null || to != null && toDate is null || fromDate > toDate
                || field is not (null or "document" or "planned" or "paid")
                || section is not (null or "contracts" or "invoices" or "payments" or "acts" or "powers" or "operations")
                || order is not (null or "asc" or "desc")
                || search is { Length: > 200 } || search?.Any(char.IsControl) == true)
                return false;

            if (from is null && to is null && search is null && section is null && order != "asc") return true;
            selection = new(new CaseFinanceFilters
            {
                DateFrom = from,
                DateTo = to,
                DateField = from is null && to is null ? null
                    : section is null or "payments" ? field ?? "document" : "document",
                Search = search,
                Order = order == "asc" ? order : null,
                Section = section,
            }, fromDate, toDate);
            return true;
        }

        private static DateOnly? ParseDate(string? value)
            => DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
                ? date : null;

        private bool WithinPeriod(DateTime? date)
        {
            if (From is null && To is null) return true;
            if (!date.HasValue || date.Value == default) return false;
            var day = DateOnly.FromDateTime(date.Value);
            return !(day < From || day > To);
        }

        private bool Matches(params string?[] fields)
            => _search is null || fields.Any(value => NormalizeSearch(value)?.Contains(_search, StringComparison.OrdinalIgnoreCase) == true);

        public bool IncludesDocument(DateTime? date, params string?[] fields)
            => WithinPeriod(date) && Matches(fields);

        public bool Includes(ClientCaseFinanceContractDto row)
            => Filters?.Section is null or "contracts" && WithinPeriod(row.Date) && (_search is null || Matches(row.Number, row.Title, row.Status));

        public bool Includes(ClientCaseFinanceInvoiceDto row)
            => Filters?.Section is null or "invoices" && WithinPeriod(row.Date) && (_search is null || Matches(row.Number, row.CounterpartyName, row.ContractNumber,
                FinanceStatusLabel(row.Status)));

        public bool Includes(ClientCaseFinancePaymentDto row)
            => Filters?.Section is null or "payments" && WithinPeriod(Filters?.DateField switch
            {
                "paid" => row.PaidDate,
                "planned" => row.PlannedDate,
                _ => row.Date,
            }) && (_search is null || Matches(row.Description, row.CounterpartyName, row.InvoiceNumber,
                row.ContractNumber, row.PaymentOrderNumber, row.PaymentSourceName, FinanceStatusLabel(row.Status),
                row.Type switch { "Income" => "Доход", "Expense" => "Расход", _ => null }));
    }

    private static bool CanExportFinanceDocuments(ClientCaseFinanceDetailDto detail,
        SectionAccessContext? contracts, SectionAccessContext? accounts)
    {
        // Права на связанные реквизиты нужны и при выгрузке одних платежей.
        var usesContracts = detail.Filters?.Section == "contracts" || detail.Contracts.Count > 0
            || detail.Invoices.Any(row => row.ContractId.HasValue) || detail.Payments.Any(row => row.ContractId.HasValue);
        var usesInvoices = detail.Filters?.Section == "invoices" || detail.Invoices.Count > 0
            || detail.Payments.Any(row => row.InvoiceNumber != null || row.InvoiceId.HasValue);
        return (!usesContracts || contracts?.Permission is { CanView: true, CanExport: true })
            && (!usesInvoices || accounts?.Permission is { CanView: true, CanExport: true });
    }

    private static string FinanceDescription(string? description)
    {
        if (string.IsNullOrWhiteSpace(description)) return string.Empty;
        var marker = description.IndexOf("[pp:", StringComparison.OrdinalIgnoreCase);
        var text = (marker < 0 ? description : description[..marker]).Trim().TrimStart('\uFEFF').TrimStart();
        // У старых документов описание могло состоять из сериализованных позиций счёта.
        return text.StartsWith('{') || text.StartsWith('[') && text.AsSpan(1).TrimStart().StartsWith("{", StringComparison.Ordinal) ? string.Empty : text;
    }
}
