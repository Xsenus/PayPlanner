import { useCallback, useEffect, useRef, useState } from 'react';
import { apiService } from '../services/api';
import type { PaymentCreateContext } from '../services/paymentCreateAttempts';
import type { Payment, PaymentPayload } from '../types';

type UsePaymentsOptions = {
  enabled?: boolean;
  pollInterval?: number;
  clientId?: number;
  caseId?: number;
  excludeInstallmentParents?: boolean;
  sortBy?: 'date' | 'plannedDate' | 'client' | 'description' | 'type' | 'status' | 'category' | 'amount' | 'paidDate' | 'createdAt';
  sortDir?: 'asc' | 'desc';
};

type Mode = 'initial' | 'background';

const emptyPayments: Payment[] = [];

// Keep the previous list on an unchanged poll. Search fields can change without
// changing the amount, status or payment timestamp (e.g. a renamed client).
function sameCalendarRows(previous: Payment[], next: Payment[]) {
  return previous.length === next.length && previous.every((p, i) => {
    const row = next[i];
    return p.id === row.id && p.amount === row.amount && p.paidAmount === row.paidAmount
      && p.outstandingAmount === row.outstandingAmount && p.status === row.status && p.type === row.type
      && p.date === row.date && p.plannedDate === row.plannedDate && p.invoiceId === row.invoiceId
      && p.account === row.account && p.accountDate === row.accountDate && p.documentKind === row.documentKind
      && p.description === row.description && p.notes === row.notes && p.client?.name === row.client?.name
      && p.dealType?.name === row.dealType?.name && p.incomeType?.name === row.incomeType?.name
      && p.paymentSource?.name === row.paymentSource?.name && p.updatedAt === row.updatedAt;
  });
}

export function usePayments(from?: string, to?: string, opts?: UsePaymentsOptions) {
  const [page, setPage] = useState<{ key: string; rows: Payment[] } | null>(null);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const inflightRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const requestIdRef = useRef(0);

  const paramsKey = JSON.stringify({
    enabled: opts?.enabled ?? true,
    from: from ?? '',
    to: to ?? '',
    clientId: opts?.clientId ?? null,
    caseId: opts?.caseId ?? null,
    excludeInstallmentParents: opts?.excludeInstallmentParents ?? false,
    sortBy: opts?.sortBy ?? 'date',
    sortDir: opts?.sortDir ?? 'asc',
  });

  const fetchOnce = useCallback(
    async (mode?: Mode) => {
      if (inflightRef.current) {
        if (abortRef.current?.signal.aborted) {
          inflightRef.current = false;
        } else {
          return;
        }
      }

      const effectiveMode: Mode = mode ?? (hasLoadedRef.current ? 'background' : 'initial');
      const previousController = abortRef.current;
      const ac = new AbortController();
      abortRef.current = ac;
      previousController?.abort();

      inflightRef.current = true;
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;

      setError(null);
      if (effectiveMode === 'initial') setLoadingInitial(true);
      else setRefreshing(true);

      try {
        const res = await apiService.getPayments(
          {
            from,
            to,
            clientId: opts?.clientId,
            caseId: opts?.caseId,
            excludeInstallmentParents: opts?.excludeInstallmentParents,
            sortBy: opts?.sortBy,
            sortDir: opts?.sortDir,
          },
          { signal: ac.signal },
        );

        if (!ac.signal.aborted) {
          const next = res ?? [];
          setPage(previous => previous?.key === paramsKey && sameCalendarRows(previous.rows, next)
            ? previous
            : { key: paramsKey, rows: next });
          hasLoadedRef.current = true;
        }
      } catch (e: unknown) {
        if (!ac.signal.aborted) {
          setError(e instanceof Error ? e.message : 'Failed to fetch payments');
        }
      } finally {
        if (!ac.signal.aborted) {
          if (effectiveMode === 'initial') setLoadingInitial(false);
          else setRefreshing(false);
        }

        if (requestIdRef.current === requestId && abortRef.current === ac) {
          inflightRef.current = false;
        }
      }
    },
    [paramsKey, from, to, opts?.clientId, opts?.caseId, opts?.excludeInstallmentParents, opts?.sortBy, opts?.sortDir],
  );

  useEffect(() => {
    hasLoadedRef.current = false;

    abortRef.current?.abort();
    // An A → B → A switch must wait for fresh data even when B never settled.
    setPage(null);
    if (opts?.enabled === false) {
      setError(null);
      setLoadingInitial(false);
      setRefreshing(false);
      return;
    }

    void fetchOnce('initial');

    return () => {
      abortRef.current?.abort();
    };
  }, [fetchOnce, opts?.enabled, paramsKey]);

  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const iv = opts?.enabled === false ? 0 : opts?.pollInterval ?? 0;
    if (iv > 0) {
      timerRef.current = window.setInterval(() => {
        void fetchOnce('background');
      }, iv);
    }
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [fetchOnce, opts?.enabled, opts?.pollInterval, paramsKey]);

  const refresh = useCallback(async () => {
    await fetchOnce('background');
  }, [fetchOnce]);

  const createPayment = useCallback(async (p: PaymentPayload, context?: PaymentCreateContext) => apiService.createPayment(p, context), []);
  const updatePayment = useCallback(
    async (payload: { id: number } & PaymentPayload) => apiService.updatePayment(payload.id, payload),
    [],
  );
  const deletePayment = useCallback(async (id: number) => apiService.deletePayment(id), []);

  const payments = page?.key === paramsKey ? page.rows : emptyPayments;
  const loading = loadingInitial && payments.length === 0;

  return {
    payments,
    loading,
    error,
    refresh,
    createPayment,
    updatePayment,
    deletePayment,
    refreshing,
  };
}
