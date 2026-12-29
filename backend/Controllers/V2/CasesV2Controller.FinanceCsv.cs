using System.Globalization;
using System.Text;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Invoices;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    private static byte[] BuildCaseFinanceCsv(ClientCaseFinanceDetailDto detail, CancellationToken ct)
    {
        using var output = new MemoryStream();
        using var writer = new StreamWriter(output, new UTF8Encoding(true)) { NewLine = "\r\n" };

        void WriteLine(params string?[] fields)
        {
            ct.ThrowIfCancellationRequested();
            writer.WriteLine(string.Join(';', fields.Select(CsvCell)));
        }

        static string? Money(decimal? value) => value?.ToString("0.00", CultureInfo.GetCultureInfo("ru-RU"));

        void Row(string section, string label, string? direction = null, string? number = null,
            DateTime? date = null, DateTime? plannedDate = null, DateTime? paidDate = null,
            decimal? amount = null, decimal? paid = null, decimal? outstanding = null, int? count = null,
            string? status = null, string? contract = null, string? invoice = null, string? name = null,
            string? counterparty = null, string? description = null, decimal? planned = null, decimal? overdue = null,
            string? currency = "RUB")
        {
            WriteLine(section, label, direction, FinanceCsvText(number),
                FormatRuDate(date), FormatRuDate(plannedDate), FormatRuDate(paidDate),
                Money(amount), Money(paid), Money(outstanding), count?.ToString(CultureInfo.InvariantCulture),
                FinanceCsvText(status), FinanceCsvText(contract), FinanceCsvText(invoice), FinanceCsvText(name),
                FinanceCsvText(counterparty), FinanceCsvText(description), Money(planned), Money(overdue),
                amount.HasValue || paid.HasValue || outstanding.HasValue ? FinanceCsvText(currency) : null);
        }

        WriteLine("Раздел", "Документ / показатель", "Направление", "Номер", "Дата документа", "Плановая дата",
            "Дата оплаты", "Сумма", "Оплачено", "Остаток", "Количество", "Статус", "№ договора", "№ счёта",
            "Наименование / источник / категория", "Контрагент", "Описание", "Ожидается", "Просрочено", "Валюта");
        Row("Дело", "Название", name: detail.CaseTitle, counterparty: detail.OwnerName);
        if (!detail.HasCompletePaymentVisibility)
            Row("Дело", "Суммы рассчитаны по доступным платежам");

        var totals = detail.Totals;
        if (detail.Filters is { HasSelection: true } filters)
        {
            var field = filters.DateField switch
            {
                "planned" => "Плановая дата",
                "paid" => "Дата оплаты",
                _ => "Дата документа",
            };
            if (filters.DateFrom is not null) Row("Отбор", field, name: $"С {filters.DateFrom}");
            if (filters.DateTo is not null) Row("Отбор", field, name: $"По {filters.DateTo}");
            if (!string.IsNullOrWhiteSpace(filters.Search)) Row("Отбор", "Применён поиск");
        }
        else
        {
            Row("Итоги", "Гонорар", amount: totals.FeeAmount);
            Row("Итоги", "Долг по делу", outstanding: totals.OutstandingBalance);
        }

        if (detail.Filters?.Section is null or "payments")
        {
            // Счета и договоры ниже — справочные строки. Сводка учитывает только платежи и начисления.
            Row("Итоги", "Доходы", amount: totals.IncomeTotal, paid: totals.IncomePaid,
                outstanding: totals.IncomeOutstanding, count: totals.IncomeCount,
                planned: totals.IncomePlanned, overdue: totals.IncomeOverdue);
            Row("Итоги", "Расходы", amount: totals.ExpenseTotal, paid: totals.ExpensePaid,
                outstanding: totals.ExpenseOutstanding, count: totals.ExpenseCount,
                planned: totals.ExpensePlanned, overdue: totals.ExpenseOverdue);
            Row("Итоги", "Маржа", amount: totals.PlannedMargin, paid: totals.PaidMargin);

            var calendar = detail.Calendar;
            Row("Календарь", "Всего", amount: calendar.PlanTotal, paid: calendar.PaidTotal,
                outstanding: calendar.OutstandingTotal, count: calendar.PaymentCount, overdue: calendar.OverdueTotal);
            Row("Календарь", "Следующая дата", plannedDate: calendar.NextPaymentDate);
            Row("Календарь", "Плановые", count: calendar.PlannedCount);
            Row("Календарь", "Просроченные", count: calendar.OverdueCount);
            Row("Календарь", "Оплаченные", count: calendar.PaidCount);
            Row("Календарь", "Отменённые", count: calendar.CancelledCount);
        }

        foreach (var operation in detail.Operations)
        {
            Row("Денежные операции", "Операция", operation.Direction, number: operation.Number, date: operation.Date,
                amount: operation.Amount, name: operation.Category, counterparty: operation.CounterpartyName,
                description: operation.Description, currency: operation.Currency);
        }
        foreach (var act in detail.Acts)
        {
            Row("Акты", "Акт", number: act.Number, date: act.Date, amount: act.Amount,
                status: act.Status, name: act.Title);
        }
        foreach (var power in detail.Powers)
        {
            Row("Доверенности", "Доверенность", date: power.Date, status: power.Status, name: power.FileName);
        }
        foreach (var contract in detail.Contracts)
        {
            Row("Договоры", "Договор", number: contract.Number, date: contract.Date,
                amount: contract.Amount, status: contract.Status, name: contract.Title);
        }
        foreach (var invoice in detail.Invoices)
        {
            Row("Счета", "Счёт", number: invoice.Number, date: invoice.Date,
                amount: invoice.Amount, paid: invoice.PaidAmount, outstanding: invoice.OutstandingAmount,
                status: FinanceStatusLabel(invoice.Status), contract: invoice.ContractNumber,
                counterparty: invoice.CounterpartyName);
        }
        foreach (var payment in detail.Payments)
        {
            var kind = payment.DocumentKind switch
            {
                nameof(DocumentKind.Invoice) => "Счёт",
                nameof(DocumentKind.Accrual) => "Начисление",
                nameof(DocumentKind.Payment) => "Оплата",
                _ => "Документ",
            };
            var direction = payment.Type switch
            {
                nameof(PaymentType.Income) => "Доход",
                nameof(PaymentType.Expense) => "Расход",
                _ => "Не указано",
            };
            Row("Платежи", kind, direction, number: payment.PaymentOrderNumber, date: payment.Date,
                plannedDate: payment.PlannedDate, paidDate: payment.PaidDate,
                amount: payment.Amount, paid: payment.PaidAmount, outstanding: payment.OutstandingAmount,
                status: FinanceStatusLabel(payment.Status), contract: payment.ContractNumber,
                invoice: payment.InvoiceNumber, name: payment.PaymentSourceName,
                counterparty: payment.CounterpartyName, description: payment.Description);
        }

        writer.Flush();
        return output.ToArray();
    }

    private static string FinanceStatusLabel(string status) => status switch
    {
        nameof(PaymentStatus.Pending) => "Ожидает",
        nameof(PaymentStatus.Completed) => "Оплачен",
        nameof(PaymentStatus.Overdue) => "Просрочен",
        nameof(PaymentStatus.Processing) => "В обработке",
        nameof(PaymentStatus.Cancelled) => "Отменён",
        PostedInvoiceAccrualReversal.ClosedStatus => "Закрыт сторно",
        _ => "Не указан",
    };

    private static string? FinanceCsvText(string? value)
    {
        if (string.IsNullOrEmpty(value)) return value;

        // Кавычки CSV не мешают Excel выполнить формулу. Защищаем только текст, чтобы сохранить отрицательные суммы.
        var start = 0;
        while (start < value.Length && (char.IsWhiteSpace(value[start]) || value[start] == '\uFEFF')) start++;
        var protect = value[0] is '\t' or '\r' or '\n'
            || start < value.Length && value[start] is '=' or '+' or '-' or '@';
        var text = value.ReplaceLineEndings(" ");
        return protect ? "'" + text : text;
    }
}
