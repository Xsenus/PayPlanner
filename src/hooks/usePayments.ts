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
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [pending, setPending] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeKey = useRef<string | null>(null);
  const enabled = opts?.enabled !== false;

  const paramsKey = JSON.stringify({
    enabled,
    from: from ?? '',
    to: to ?? '',
    clientId: opts?.clientId ?? null,
    caseId: opts?.caseId ?? null,
    excludeInstallmentParents: opts?.excludeInstallmentParents ?? null,
    sortBy: opts?.sortBy ?? 'date',
    sortDir: opts?.sortDir ?? 'asc',
  });

  const refresh = useCallback(
    async () => {
      if (activeKey.current !== paramsKey || abortRef.current) return;
      const ac = new AbortController();
      abortRef.current = ac;
      setPending(true);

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

        if (ac.signal.aborted) return;
        if (!Array.isArray(res)) throw new Error('Не удалось загрузить платежи.');
        setFailure(null);
        setPage(previous => previous?.key === paramsKey && sameCalendarRows(previous.rows, res)
          ? previous
          : { key: paramsKey, rows: res });
      } catch (e: unknown) {
        if (!ac.signal.aborted) {
          setFailure({ key: paramsKey, message: e instanceof Error && e.message ? e.message : 'Не удалось загрузить платежи.' });
        }
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null;
          setPending(false);
        }
      }
    },
    [paramsKey, from, to, opts?.clientId, opts?.caseId, opts?.excludeInstallmentParents, opts?.sortBy, opts?.sortDir],
  );

  useEffect(() => {
    // An A → B → A switch must wait for fresh data even when B never settled.
    setPage(null);
    setFailure(null);
    if (!enabled) {
      setPending(false);
      return;
    }

    activeKey.current = paramsKey;
    void refresh();

    return () => {
      activeKey.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [enabled, paramsKey, refresh]);

  useEffect(() => {
    const interval = opts?.pollInterval ?? 0;
    if (!enabled || interval <= 0) return;
    const timer = window.setInterval(() => void refresh(), interval);
    return () => window.clearInterval(timer);
  }, [enabled, opts?.pollInterval, refresh]);

  const createPayment = useCallback(async (p: PaymentPayload, context?: PaymentCreateContext) => apiService.createPayment(p, context), []);
  const updatePayment = useCallback(
    async (payload: { id: number } & PaymentPayload) => apiService.updatePayment(payload.id, payload),
    [],
  );
  const deletePayment = useCallback(async (id: number) => apiService.deletePayment(id), []);

  // A successful empty page stays visible on polls. An unanswered query has no page yet.
  const current = enabled && page?.key === paramsKey ? page : null;
  const payments = current?.rows ?? emptyPayments;
  // Retry an initial failure as loading, but keep the warning beside stale results.
  const error = enabled && (!pending || current !== null) && failure?.key === paramsKey ? failure.message : null;
  const loading = enabled && !current && error === null;
  const refreshing = pending && current !== null;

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
