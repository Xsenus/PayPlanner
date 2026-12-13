import type { ContractorBalanceItem } from '../services/authService';

export function formatContractorPaymentStatus(status?: string | null) {
  switch (status) {
    case 'Completed':
      return 'Оплачено';
    case 'Pending':
      return 'Ожидает оплаты';
    case 'Overdue':
      return 'Просрочено';
    case 'Processing':
      return 'В работе';
    case 'Cancelled':
      return 'Отменено';
    case 'WaitingForResult':
      return 'После завершения задачи';
    default:
      return status || 'Без статуса';
  }
}

export function contractorPaymentStatusClassName(status?: string | null) {
  switch (status) {
    case 'Completed':
      return 'bg-emerald-100 text-emerald-700';
    case 'Cancelled':
      return 'bg-slate-200 text-slate-700';
    case 'Overdue':
      return 'bg-rose-100 text-rose-700';
    case 'WaitingForResult':
      return 'bg-violet-100 text-violet-700';
    default:
      return 'bg-amber-100 text-amber-700';
  }
}

let dateFormatter: Intl.DateTimeFormat | undefined;

export function formatOptionalDate(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  dateFormatter ??= new Intl.DateTimeFormat('ru-RU');
  return dateFormatter.format(date);
}

export function formatMissingContractorPaymentHint(status?: string | null) {
  return status === 'WaitingForResult'
    ? 'Платеж появится в календаре после завершения задачи'
    : 'Платеж еще не создан';
}

export function formatContractorPaymentDetails(item: Pick<ContractorBalanceItem,
  | 'paymentDate' | 'paymentAccountDate' | 'paymentDocumentDate'
  | 'paymentSourceName' | 'paymentAccount' | 'paymentOrderNumber'
>) {
  const details: string[] = [];
  const paymentDate = formatOptionalDate(item.paymentDate);
  const accountDate = formatOptionalDate(item.paymentAccountDate);
  const documentDate = formatOptionalDate(item.paymentDocumentDate);

  if (paymentDate) {
    details.push(`дата платежа ${paymentDate}`);
  }

  if (item.paymentSourceName?.trim()) {
    details.push(`источник ${item.paymentSourceName.trim()}`);
  }

  if (item.paymentAccount?.trim()) {
    details.push(`счет ${item.paymentAccount.trim()}${accountDate ? ` от ${accountDate}` : ''}`);
  } else if (accountDate) {
    details.push(`дата счета ${accountDate}`);
  }

  if (item.paymentOrderNumber?.trim()) {
    details.push(`документ ${item.paymentOrderNumber.trim()}${documentDate ? ` от ${documentDate}` : ''}`);
  } else if (documentDate) {
    details.push(`дата документа ${documentDate}`);
  }

  return details;
}
