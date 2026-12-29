import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiService } from '../services/api';
import type { ClientRole, SummaryStats, PeriodKey, SummaryStatus } from '../types';

export function useSummaryStats(params: {
  clientId?: number;
  caseId?: number;
  contractId?: number;
  invoiceId?: number;
  actId?: number;
  filterScope?: 'calendar' | 'payments';
  from?: string;
  to?: string;
  period?: PeriodKey;
  type?: 'Income' | 'Expense';
  status?: SummaryStatus;
  partialOnly?: boolean;
  clientRole?: ClientRole;
  q?: string;
  reloadToken?: number;
}) {
  const {
    clientId, caseId, contractId, invoiceId, actId, filterScope,
    from, to, period, type, status, partialOnly, clientRole, q, reloadToken,
  } = params;

  const query = useMemo(() => ({
    clientId, caseId, contractId, invoiceId, actId, filterScope, from, to, period, type, status, partialOnly, clientRole, q,
    r: typeof reloadToken === 'number' ? reloadToken : undefined,
  }), [clientId, caseId, contractId, invoiceId, actId, filterScope, from, to, period, type, status, partialOnly, clientRole, q, reloadToken]);
  const [result, setResult] = useState<{
    query: typeof query;
    data: SummaryStats | null;
    error: string | null;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fetch = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setResult(null);
    try {
      const res = await apiService.getSummaryStats(query, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult({ query, data: res ?? null, error: null });
    } catch (e: unknown) {
      if (controller.signal.aborted) return;
      setResult({ query, data: null, error: e instanceof Error ? e.message : 'Failed to fetch summary' });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }, [query]);

  useEffect(() => {
    void fetch();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetch]);

  // Hide the previous selection on the first render, before the new effect runs.
  const current = result?.query === query ? result : null;
  return { data: current?.data ?? null, loading: !current, error: current?.error ?? null, refresh: fetch };
}
