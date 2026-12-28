import type { ClientCaseFinanceDetail, ClientCaseFinancePayment } from '../../types';
import { type CaseFinanceFilters, filterCaseFinance, sortCasePayments } from '../../utils/caseFinanceFilters';

// Same bound as the payment journal. Never silently truncate a selection.
export const paymentExportLimit = 5000;

// Reapply the view's filters and stable order to the freshly authorized rows.
// A different case, permission scope or payment invalidates the whole download.
export function confirmedPaymentSelection(
  previous: ClientCaseFinanceDetail,
  current: ClientCaseFinanceDetail,
  selected: ClientCaseFinancePayment[],
  filters: CaseFinanceFilters,
  order: string,
) {
  if (current.caseId !== previous.caseId || current.canExportPayments !== true
    || previous.hasCompletePaymentVisibility !== current.hasCompletePaymentVisibility) return null;
  const fresh = sortCasePayments(filterCaseFinance(current, filters).payments, order);
  if (!fresh.length || fresh.length > paymentExportLimit || fresh.length !== selected.length) return null;
  return JSON.stringify(fresh) === JSON.stringify(selected) ? fresh : null;
}
