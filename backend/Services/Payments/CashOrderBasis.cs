using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services.Payments;

internal static class CashOrderBasis
{
    public static string ForPayment(Payment payment)
    {
        var account = string.IsNullOrWhiteSpace(payment.Account) ? null : $"счет №{payment.Account.Trim()}";
        var description = payment.Description?.Trim();
        var action = payment.Type == PaymentType.Expense ? "Выдача наличных" : "Оплата от клиента";
        return string.Join(". ", new[] { action, account, description }.Where(item => !string.IsNullOrWhiteSpace(item)));
    }

    public static string ForOperation(MoneyOperation operation)
    {
        var source = operation.Direction == MoneyOperationDirection.Expense
            ? "Выдача из кассы"
            : "Прием наличных в кассу";
        return string.Join(". ", new[] { source, operation.Purpose, operation.PaidInvoiceNumber }.Where(item => !string.IsNullOrWhiteSpace(item)));
    }

    // A saved basis, including an explicit blank, belongs to this order and its original parties.
    // Use the pre-edit payment because intermediate balance/refund saves can reset EF's original values.
    public static bool CanKeep(CashOrder order, CashOrderType type, Payment payment, Payment? original)
        => order.Type == type && order.PaymentId == payment.Id && order.InvoiceId == payment.InvoiceId
            && order.ClientId == (payment.Type == PaymentType.Expense ? payment.ExpenseClientId : payment.ClientId)
            && (original is null || (PaymentBalanceHistoryRules.Binding.From(original) == PaymentBalanceHistoryRules.Binding.From(payment)
                && original.SellerCompanyId == payment.SellerCompanyId && original.SellerBranchId == payment.SellerBranchId));
}
