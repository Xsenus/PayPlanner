using PayPlanner.Api.Models;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private sealed record RegistryPrintColumn(string Label, Func<ClientCase, TimeZoneInfo, string?> Value,
        Func<RegistryReportTotals, decimal>? Total = null);

    private static IReadOnlyList<RegistryPrintColumn>? ResolveRegistryPrintColumns(string[]? keys,
        RegistryFinanceAccess finance, bool includeContracts)
    {
        if (keys is not { Length: > 0 }) return null;

        var result = new List<RegistryPrintColumn>();
        foreach (var key in keys.Distinct(StringComparer.Ordinal))
        {
            var column = key switch
            {
                "caseNumber" => new RegistryPrintColumn("№ дела", (item, _) => item.CaseNumber),
                "title" => new RegistryPrintColumn("Название", (item, _) => item.Title),
                "client" => new RegistryPrintColumn("Клиент/юр. лицо", (item, _) => GetOwnerName(item)),
                "responsible" => new RegistryPrintColumn("Ответственный", (item, _) => GetResponsibleName(item)),
                "status" => new RegistryPrintColumn("Статус", (item, _) => GetCaseStatusLabel(item.Status)),
                "caseType" => new RegistryPrintColumn("Тип", (item, _) => item.CaseType),
                "stage" => new RegistryPrintColumn("Этап", (item, _) => item.Stage),
                "createdAt" => new RegistryPrintColumn("Создано", (item, _) => FormatRuDate(item.CreatedAt)),
                "updatedAt" => new RegistryPrintColumn("Обновлено", (item, zone) => FormatRuDateTime(item.AuditUpdatedAt, zone)),
                "startDate" => new RegistryPrintColumn("Начало", (item, _) => FormatRuDate(item.StartDate)),
                "dueDate" => new RegistryPrintColumn("Срок", (item, _) => FormatRuDate(item.DueDate)),
                "lastViewedAt" => new RegistryPrintColumn("Просмотр ответственным",
                    (item, zone) => FormatRuDateTime(item.LastViewedByResponsibleAt ?? item.LastViewedAt, zone)),
                "priority" => new RegistryPrintColumn("Приоритет", (item, _) => GetPriorityLabel(item.Priority)),
                "court" => new RegistryPrintColumn("Суд", (item, _) => item.CourtName),
                "courtCaseNumber" => new RegistryPrintColumn("№ в суде", (item, _) => item.CourtCaseNumber),
                "contractNumber" when includeContracts => new RegistryPrintColumn("Договоры",
                    (item, _) => string.Join(", ", item.RegistryContractNumbers ?? [])),
                "nextHearingAt" => new RegistryPrintColumn("Заседание", (item, zone) => FormatRuDateTime(item.NextHearingAt, zone)),
                "overdueTaskCount" => new RegistryPrintColumn("Просрочено", (item, _) => FormatTaskSummaryValue(item, item.OverdueTaskCount)),
                "progress" => new RegistryPrintColumn("Прогресс", (item, _) => FormatTaskSummaryValue(item, item.TaskProgressPercent, percent: true)),
                "activity" => new RegistryPrintColumn("Автоконтроль", (item, zone) => item.InactivityRemindersEnabled
                    ? FormatRuDateTime(item.NextInactivityControlAt, zone) : item.InactivityRemindersDisabledReason),
                "feeAmount" when finance != RegistryFinanceAccess.None => new RegistryPrintColumn("Гонорар",
                    (item, _) => FormatMoney(item.FeeAmount), totals => totals.Fee),
                "incomeTotal" when finance != RegistryFinanceAccess.None => new RegistryPrintColumn(
                    finance == RegistryFinanceAccess.Complete ? "Счета" : "Счета (доступные)", (item, _) => FormatMoney(item.IncomeTotal), totals => totals.Billed),
                "incomePaid" when finance != RegistryFinanceAccess.None => new RegistryPrintColumn(
                    finance == RegistryFinanceAccess.Complete ? "Оплачено" : "Оплачено (доступные платежи)",
                    (item, _) => FormatMoney(item.IncomePaid), totals => totals.Paid),
                "incomeOutstanding" when finance != RegistryFinanceAccess.None => new RegistryPrintColumn(
                    finance == RegistryFinanceAccess.Complete ? "Долг" : "Долг (расчёт по доступным платежам)",
                    (item, _) => FormatMoney(item.IncomeOutstanding), totals => totals.Debt),
                _ => null,
            };
            if (column is not null) result.Add(column);
        }

        return result.Count > 0 ? result : [new RegistryPrintColumn("№ дела", (item, _) => item.CaseNumber)];
    }

    private static string BuildConfiguredPrintTableStart(IReadOnlyList<RegistryPrintColumn> columns)
        => "<table><thead><tr>" + string.Concat(columns.Select(column => $"<th>{Html(column.Label)}</th>")) + "</tr></thead><tbody>";

    private static string BuildConfiguredPrintRow(ClientCase item, TimeZoneInfo zone, IReadOnlyList<RegistryPrintColumn> columns)
        => "<tr>" + string.Concat(columns.Select(column => $"<td>{Html(column.Value(item, zone))}</td>")) + "</tr>";
}
