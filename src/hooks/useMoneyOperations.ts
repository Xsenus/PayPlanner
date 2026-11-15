import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiService } from '../services/api';
import type {
  MoneyOperation,
  MoneyExpenseSlice,
  MoneyOperationAccountingType,
  MoneyOperationDirection,
  MoneyOperationsSummary,
  MoneyOperationSource,
} from '../types';

export interface MoneyOperationsFilters {
  from?: string;
  to?: string;
  source?: MoneyOperationSource;
  direction?: MoneyOperationDirection;
  accountingType?: MoneyOperationAccountingType;
  moneyAccountId?: number;
  accountName?: string;
  categoryName?: string;
  expenseSlice?: MoneyExpenseSlice;
  turnoverCurrency?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

const EMPTY_OPERATIONS: MoneyOperation[] = [];

const EMPTY_SUMMARY: MoneyOperationsSummary = {
  startBalance: 0,
  income: 0,
  expense: 0,
  endBalance: 0,
  incomeCount: 0,
  expenseCount: 0,
  bySource: [],
};

export function useMoneyOperations(filters: MoneyOperationsFilters) {
  const [items, setItems] = useState<MoneyOperation[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<MoneyOperationsSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(false);
  const requestIdRef = useRef(0);
  const activeRequestControllerRef = useRef<AbortController | null>(null);

  const stableFilters = useMemo(
    () => ({
      from: filters.from,
      to: filters.to,
      source: filters.source,
      direction: filters.direction,
      accountingType: filters.accountingType,
      moneyAccountId: filters.moneyAccountId,
      accountName: filters.accountName,
      categoryName: filters.categoryName,
      ...filters.expenseSlice,
      turnoverCurrency: filters.turnoverCurrency,
      search: filters.search,
      page: filters.page,
      pageSize: filters.pageSize,
    }),
    [
      filters.accountName,
      filters.accountingType,
      filters.categoryName,
      filters.direction,
      filters.expenseSlice,
      filters.from,
      filters.moneyAccountId,
      filters.page,
      filters.pageSize,
      filters.search,
      filters.source,
      filters.to,
      filters.turnoverCurrency,
    ],
  );
  const [confirmedFilters, setConfirmedFilters] = useState<typeof stableFilters | null>(null);
  const [failedRead, setFailedRead] = useState<{ filters: typeof stableFilters; message: string } | null>(null);

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    activeRequestControllerRef.current?.abort();
    const controller = new AbortController();
    activeRequestControllerRef.current = controller;
    setLoading(true);
    setFailedRead(null);
    setConfirmedFilters(previous => previous === stableFilters ? previous : null);

    try {
      const data = await apiService.getMoneyOperationsPaged(
        stableFilters,
        { signal: controller.signal },
      );
      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }

      setItems(data.items);
      setTotal(data.total);
      setSummary(data.summary ?? EMPTY_SUMMARY);
      setConfirmedFilters(stableFilters);
    } catch (err) {
      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }

      const message = err instanceof Error ? err.message : 'Не удалось загрузить операции.';
      setFailedRead({ filters: stableFilters, message });
      setConfirmedFilters(null);
      setItems([]);
      setTotal(0);
      setSummary(EMPTY_SUMMARY);
    } finally {
      if (activeRequestControllerRef.current === controller) {
        activeRequestControllerRef.current = null;
      }
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [stableFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => () => {
    activeRequestControllerRef.current?.abort();
    activeRequestControllerRef.current = null;
    requestIdRef.current += 1;
  }, []);

  const matchesFilters = confirmedFilters === stableFilters;
  const error = failedRead?.filters === stableFilters ? failedRead.message : null;
  return {
    items: matchesFilters ? items : EMPTY_OPERATIONS,
    total: matchesFilters ? total : 0,
    totalConfirmed: matchesFilters && !loading,
    summary: matchesFilters ? summary : EMPTY_SUMMARY,
    loading: loading || (!matchesFilters && error === null),
    error,
    reload: load,
    setItems,
  };
}
