import type { CaseFinanceFilters } from '../../types';

export function appliedFinanceFilters(draft: CaseFinanceFilters): CaseFinanceFilters | undefined {
  const { dateFrom, dateTo, dateField, section, order } = draft;
  const search = draft.search?.trim();
  if (!dateFrom && !dateTo && !search && !section && order !== 'asc') return undefined;
  return {
    ...(dateFrom && { dateFrom }),
    ...(dateTo && { dateTo }),
    ...(dateFrom || dateTo ? { dateField: section && section !== 'payments' ? 'document' : dateField ?? 'document' } : {}),
    ...(search && { search }),
    ...(section && { section }),
    ...(order === 'asc' && { order }),
  };
}

// An old server can return an unfiltered success. Never present it as a match.
export function sameFinanceFilters(left?: CaseFinanceFilters | null, right?: CaseFinanceFilters | null) {
  return (left?.dateFrom ?? '') === (right?.dateFrom ?? '')
    && (left?.dateTo ?? '') === (right?.dateTo ?? '')
    && (left?.dateField ?? 'document') === (right?.dateField ?? 'document')
    && (left?.search ?? '') === (right?.search ?? '')
    && (left?.section ?? '') === (right?.section ?? '')
    && (left?.order ?? 'desc') === (right?.order ?? 'desc');
}
