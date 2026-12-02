using System.Globalization;
using System.Net;
using System.Text;
using PayPlanner.Api.Models.Requests;
using PayPlanner.Api.Models.Responses;

namespace PayPlanner.Api.Services.Clients;

internal static class ReviewedReconciliationAct
{
    public const int MaxRows = 500;
    public const int MaxPdfBytes = 4 * 1024 * 1024;
    private static readonly CultureInfo Russian = CultureInfo.GetCultureInfo("ru-RU");
    private static readonly Dictionary<string, string> Titles = new(StringComparer.Ordinal)
    {
        ["invoice"] = "Счёт",
        ["act"] = "Акт",
        ["payment"] = "Платёж",
        ["balance"] = "Операция баланса",
        ["accrualReconciliation"] = "Уточнение начислений",
        ["reversal"] = "Сторно начислений",
        ["bankReceipt"] = "Поступление после сторно",
        ["bankRefund"] = "Возврат после сторно",
        ["offsetPayment"] = "Зачёт по другому договору",
    };

    private static bool IsMoney(decimal value)
        => value >= -999_999_999_999m && value <= 999_999_999_999m && decimal.Round(value, 2) == value;

    public static bool IsValid(SaveClientReconciliationVersion request)
    {
        if (!request.Reviewed || request.CompanyId <= 0 || request.ContractId <= 0 || request.ReceiptId <= 0 || request.RefundId <= 0
            || request.PeriodFrom == default || request.PeriodFrom > request.PeriodTo || !IsMoney(request.OpeningBalance)
            || request.Rows is not { Count: > 1 and <= MaxRows }) return false;

        var unique = new HashSet<(string, int)>();
        var balance = request.OpeningBalance;
        var previousDate = request.PeriodFrom;
        foreach (var row in request.Rows)
        {
            if (row is null || row.Date < previousDate || row.Date > request.PeriodTo || row.SourceId <= 0
                || row.SourceKind is null || !Titles.ContainsKey(row.SourceKind) || !unique.Add((row.SourceKind, row.SourceId))
                || row.DocumentNumber is not { Length: <= 240 } || row.Description is not { Length: <= 1500 }
                || !IsMoney(row.Debit) || !IsMoney(row.Credit) || (row.Debit != 0m && row.Credit != 0m)) return false;
            balance += row.Debit - row.Credit;
            previousDate = row.Date;
        }
        return balance == 0m;
    }

    public static string Render(SaveClientReconciliationVersion request, string issuer, string client, string contract)
    {
        var html = new StringBuilder();
        html.Append("""
            <!doctype html><html lang="ru"><meta charset="utf-8"><title>Итоговый акт сверки</title>
            <style>
            @page { size: A4; margin: 14mm; }
            body { font: 11pt Arial,sans-serif; color: #182134; }
            h1 { font-size: 16pt; } table { border-collapse: collapse; width: 100%; }
            th,td { border: 1px solid #9da8b8; padding: 5px; overflow-wrap: anywhere; }
            th { background: #edf1f6; text-align: left; } .date,.money { white-space: nowrap; }
            .money { text-align: right; } tr,.signature { break-inside: avoid; } .signature { margin-top: 24px; }
            </style><h1>Итоговый акт сверки взаимных расчётов</h1>
            """);
        html.Append($"<p>{Encode(issuer)} и {Encode(client)}<br>Договор № {Encode(contract)}<br>");
        html.Append($"Период с {Date(request.PeriodFrom)} по {Date(request.PeriodTo)}. Валюта расчётов: рубли.</p>");
        html.Append($"<p>Начальное сальдо: {Money(request.OpeningBalance)}</p>");
        html.Append("<table><thead><tr><th>Дата</th><th>Документ и операция</th><th>Дебет</th><th>Кредит</th><th>Сальдо</th></tr></thead><tbody>");
        var balance = request.OpeningBalance;
        foreach (var row in request.Rows)
        {
            balance += row.Debit - row.Credit;
            html.Append($"<tr><td class=date>{Date(row.Date)}</td><td>{Titles[row.SourceKind]} {Encode(row.DocumentNumber)}<br>{Encode(row.Description)}</td>");
            html.Append($"<td class=money>{Money(row.Debit)}</td><td class=money>{Money(row.Credit)}</td><td class=money>{Money(balance)}</td></tr>");
        }
        html.Append("</tbody></table>");
        html.Append($"<p>Дебет за период: {Money(request.Rows.Sum(row => row.Debit))}. Кредит за период: {Money(request.Rows.Sum(row => row.Credit))}.</p>");
        html.Append($"<p>Конечное сальдо по акту: {Money(balance)}. Расчёты завершены.</p>");
        html.Append($"<div class=signature><p>{Encode(issuer)} ____________________</p><p>{Encode(client)} ____________________</p></div></html>");
        return html.ToString();
    }

    public static string RenderTermination(ContractTerminationReconciliationDto act, string contract, bool final = false)
    {
        var html = new StringBuilder("""
            <!doctype html><html lang="ru"><meta charset="utf-8"><title>Акт сверки при расторжении</title>
            <style>
            @page { size: A4; margin: 14mm; }
            body { font: 11pt Arial,sans-serif; color: #182134; }
            h1 { font-size: 16pt; } table { border-collapse: collapse; width: 100%; }
            th,td { border: 1px solid #9da8b8; padding: 5px; overflow-wrap: anywhere; }
            th { background: #edf1f6; text-align: left; } .date,.money { white-space: nowrap; }
            .money { text-align: right; } tr,.signature { break-inside: avoid; } .signature { margin-top: 24px; }
            </style><h1>Акт сверки взаимных расчётов при расторжении договора</h1>
            """);
        if (final) html.Append(act.Balance == 0m ? "<p>Расчёты завершены</p>" : "<p>Итоговая сверка после распоряжения переплатой</p>");
        html.Append($"<p>{Encode(act.CompanyName)} и {Encode(act.CounterpartyName)}<br>Договор № {Encode(contract)}<br>");
        html.Append($"Период с {Date(act.From)} по {Date(act.Through)}. Валюта расчётов: рубли.</p>");
        html.Append($"<p>Начальное сальдо: {Money(act.OpeningBalance)}</p>");
        html.Append("<table><thead><tr><th>Дата</th><th>Документ и операция</th><th>Сумма</th><th>Дебет</th><th>Кредит</th><th>Сальдо</th></tr></thead><tbody>");
        var balance = act.OpeningBalance;
        foreach (var row in act.Rows)
        {
            balance += row.Debit - row.Credit;
            var label = row.Kind switch
            {
                "invoice" => "Счёт",
                "act" => "Начисление по акту",
                "linkedAct" => "Акт учтён в счёте",
                "accrual" => "Начисление",
                "adjustment" => "Изменение начисления",
                "receipt" => "Поступление по счёту",
                "payment" => "Оплата",
                "lateReceipt" => "Поступление после сторно",
                "refund" => "Возврат по выписке",
                "creditTransfer" => "Перенос на баланс клиента",
                "offsetTransfer" => "Зачёт переплаты по другому договору",
                "creditApplied" => "Оплата с баланса клиента",
                "offsetApplied" => "Зачёт переплаты по другому договору",
                _ => throw new InvalidOperationException("Unknown termination reconciliation entry."),
            };
            var number = string.IsNullOrWhiteSpace(row.Number) ? string.Empty : $" № {Encode(row.Number)}";
            html.Append($"<tr><td class=date>{Date(row.Date)}</td><td>{label}{number}</td><td class=money>{Money(row.Amount)}</td>");
            html.Append($"<td class=money>{Money(row.Debit)}</td><td class=money>{Money(row.Credit)}</td><td class=money>{Money(balance)}</td></tr>");
        }
        html.Append("</tbody></table>");
        html.Append($"<p>Начислено: {Money(act.Charged)}. Изменение начислений: {Money(act.Adjustments)}.<br>");
        html.Append($"Оплачено и зачтено: {Money(act.Paid)}. Возвращено или перенесено на баланс: {Money(act.ReturnedOrCredited)}.</p>");
        var result = act.Balance > 0 ? "Задолженность клиента" : act.Balance < 0 ? "Переплата клиента" : "Конечное сальдо";
        html.Append($"<p>{result} на {Date(act.Through)}: {Money(Math.Abs(act.Balance))}.</p>");
        html.Append($"<div class=signature><p>{Encode(act.CompanyName)} ____________________</p><p>{Encode(act.CounterpartyName)} ____________________</p></div></html>");
        return html.ToString();
    }

    private static string Encode(string value) => WebUtility.HtmlEncode(value);
    private static string Date(DateOnly value) => value.ToString("dd.MM.yyyy", Russian);
    private static string Money(decimal value) => value.ToString("N2", Russian);
}
