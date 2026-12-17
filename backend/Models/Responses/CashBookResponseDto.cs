namespace PayPlanner.Api.Models.Responses;

public sealed class CashBookResponseDto
{
    public DateTime From { get; init; }
    public DateTime To { get; init; }
    public string? AccountName { get; init; }
    public int? MoneyAccountId { get; init; }
    public string CurrencyStatus { get; init; } = "empty";
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.Never)]
    public string? Currency { get; init; }
    public decimal OpeningBalance { get; init; }
    public decimal Income { get; init; }
    public decimal Expense { get; init; }
    public decimal ClosingBalance { get; init; }
    public int IncomingCount { get; init; }
    public int OutgoingCount { get; init; }
    public List<CashBookDayDto> Days { get; init; } = [];
    public CashBookVatSummaryDto? VatSummary { get; init; }
}

public sealed class CashBookVatSummaryDto
{
    public List<CashBookVatRateDto> Rates { get; init; } = [];
    public int WithoutRateCount { get; init; }
    public int UnconfirmedCount { get; init; }

    internal const string Title = "НДС по ставкам за период (справочно)";
    internal string Note => $"Ордеров без НДС или без указанной ставки — {WithoutRateCount}. Ордеров без подтверждения данных — {UnconfirmedCount}.";
}

public sealed class CashBookVatRateDto
{
    public decimal Rate { get; init; }
    public int IncomingCount { get; internal set; }
    public int OutgoingCount { get; internal set; }
    public decimal IncomeVat { get; internal set; }
    public decimal ExpenseVat { get; internal set; }

    internal string Label => Rate.ToString("0.##", System.Globalization.CultureInfo.GetCultureInfo("ru-RU")) + "%";
}

public sealed class CashBookDayDto
{
    public DateTime Date { get; init; }
    public decimal OpeningBalance { get; init; }
    public decimal Income { get; init; }
    public decimal Expense { get; init; }
    public decimal ClosingBalance { get; init; }
    public int IncomingCount { get; init; }
    public int OutgoingCount { get; init; }
}
