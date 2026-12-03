import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService } from '../../services/api';
import { downloadBlob } from '../../utils/downloadBlob';
import { TablePagination } from '../ui/TablePagination';
import type { MoneyOperationDirection, MoneyOperationSource } from '../../types';

import { balancePartLabels, type BalancePart } from './moneyBalancePeriod';

type BaseScope = {
  from: string;
  to: string;
  moneyAccountId?: number;
  accountName?: string;
  currency?: string;
};

type MoneyScope = BaseScope & {
  kind: 'money';
  companyId?: number;
  source?: MoneyOperationSource;
};

type CashScope = BaseScope & { kind: 'cash' };
type Scope = MoneyScope | CashScope;

type BreakdownRow = {
  id: number;
  date: string;
  label?: string | null;
  description?: string | null;
  amount: number;
  currency?: string | null;
  expense: boolean;
};

const pageSizes = [10, 25, 50];

function precedingDay(date: string) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

function getBreakdownDates(scope: Scope, part: BalancePart) {
  return {
    from: part === 'income' || part === 'expense' ? scope.from : undefined,
    to: part === 'opening' ? precedingDay(scope.from) : scope.to,
  };
}

function getMoneyFilters(scope: MoneyScope, part: BalancePart) {
  const direction: MoneyOperationDirection | undefined = part === 'income' ? 'Income' : part === 'expense' ? 'Expense' : undefined;
  return {
    ...getBreakdownDates(scope, part),
    source: scope.source,
    companyId: scope.companyId,
    moneyAccountId: scope.moneyAccountId,
    accountName: scope.accountName,
    currency: scope.currency,
    direction,
    balanceScope: true,
  };
}

async function readBreakdown(scope: Scope, part: BalancePart, page: number, pageSize: number, signal: AbortSignal) {
  if (scope.kind === 'cash') {
    const result = await apiService.getCashOrdersPaged({
      ...getBreakdownDates(scope, part),
      moneyAccountId: scope.moneyAccountId,
      accountName: scope.moneyAccountId ? undefined : scope.accountName,
      type: part === 'income' ? 'Incoming' : part === 'expense' ? 'Outgoing' : undefined,
      status: 'Posted',
      page,
      pageSize,
    }, { signal });
    if (result.items.some((row) => row.status !== 'Posted'
      || (scope.moneyAccountId != null && row.hasLinkedCashAccount !== true)
      || (scope.currency && row.currency?.trim().toUpperCase() !== scope.currency))) {
      throw new Error('Строки не совпали с условиями кассовой книги. Обновите отчёт.');
    }
    const rows: BreakdownRow[] = result.items.map((row) => ({
      id: row.id,
      date: row.date,
      label: row.number,
      description: row.basis || row.payerName || row.receiverName,
      amount: row.amount,
      currency: row.currency,
      expense: row.type === 'Outgoing',
    }));
    return { total: result.total, rows };
  }

  const result = await apiService.getMoneyOperationsPaged({
    ...getMoneyFilters(scope, part),
    rowsOnly: true,
    page,
    pageSize,
  }, { signal });
  const rows: BreakdownRow[] = result.items.map((row) => ({
    id: row.id,
    date: row.date,
    label: row.cashOrderNumber || row.paymentOrderNumber || row.moneyAccountName || row.accountName,
    description: row.purpose || row.counterpartyName,
    amount: row.amount,
    currency: row.currency,
    expense: row.direction === 'Expense',
  }));
  return { total: result.total, rows };
}

function printDate(value: string) {
  return value.slice(0, 10).split('-').reverse().join('.');
}

const formatAmount = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function BalanceBreakdownModal({ scope, part, canExport, onClose }: {
  scope: Scope;
  part: BalancePart;
  canExport?: boolean;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<{ total: number; rows: BreakdownRow[] }>();
  const [error, setError] = useState<string>();
  const [exportError, setExportError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onKeyDown = useModalFocusTrap(dialogRef, true, onClose);
  const title = balancePartLabels[part] + ' · ' + (scope.kind === 'cash' ? 'проведённые ордера' : 'денежные операции');

  useEffect(() => {
    const controller = new AbortController();
    void readBreakdown(scope, part, page, pageSize, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setResult(data);
      setLoading(false);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить расшифровку.');
      setLoading(false);
    });
    return () => controller.abort();
  }, [scope, part, page, pageSize, refresh]);

  useEffect(() => () => exportRequest.current?.abort(), []);

  const download = async () => {
    if (scope.kind !== 'money') return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExportError(undefined);
    setExporting(true);
    try {
      const { blob, fileName } = await apiService.exportMoneyOperationsCsv(getMoneyFilters(scope, part), { signal: controller.signal });
      if (!controller.signal.aborted) downloadBlob(blob, fileName);
    } catch {
      if (!controller.signal.aborted) setExportError('Не удалось выгрузить расшифровку.');
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  };

  const goToPage = (nextPage: number) => {
    setPage(nextPage);
    setError(undefined);
    setLoading(true);
  };

  return createPortal(
    <div className="fixed inset-0 z-[2200] flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown} tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            <p className="text-xs text-slate-600">
              {part === 'opening' ? 'До ' + printDate(scope.from) + ' · не включая этот день'
                : part === 'closing' ? 'По ' + printDate(scope.to) + ' включительно'
                  : printDate(scope.from) + ' — ' + printDate(scope.to)}
              {scope.currency ? ' · ' + scope.currency : ''}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            {canExport && scope.kind === 'money' && (
              <button type="button" onClick={() => void download()} disabled={exporting || loading || !!error || !result?.total}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> CSV
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Закрыть расшифровку" className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        {exportError && <div role="alert" className="px-3 py-2 text-sm text-rose-700">{exportError}</div>}
        <div className="overflow-auto">
          {loading ? <p role="status" className="p-3 text-sm text-slate-500">Загружаем операции…</p>
            : error ? (
              <div className="p-3 text-sm text-rose-700" role="alert">
                {error}{' '}
                <button type="button" className="underline" onClick={() => { setError(undefined); setLoading(true); setRefresh((value) => value + 1); }}>
                  Повторить
                </button>
              </div>
            ) : !result?.rows.length ? <p className="p-3 text-sm text-slate-500">Операций для этого итога нет.</p>
              : (
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead className="bg-slate-50 text-slate-600"><tr>
                    <th className="p-2 font-medium">Дата</th>
                    <th className="p-2 font-medium">{scope.kind === 'cash' ? 'Ордер' : 'Документ / счёт'}</th>
                    <th className="p-2 font-medium">Назначение</th>
                    <th className="p-2 text-right font-medium">Движение</th>
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {result.rows.map((row) => (
                      <tr key={row.id}>
                        <td className="whitespace-nowrap p-2">{printDate(row.date)}</td>
                        <td className="p-2">{row.label || '—'}</td>
                        <td className="p-2">{row.description || '—'}</td>
                        <td className="whitespace-nowrap p-2 text-right tabular-nums">
                          {row.expense ? '−' : '+'}{formatAmount.format(row.amount)} {row.currency || '· валюта не указана'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
        </div>
        {!loading && !error && !!result?.total && (
          <TablePagination page={page} pageSize={pageSize} pageSizeOptions={pageSizes} totalItems={result.total}
            totalPages={Math.ceil(result.total / pageSize)} onPageChange={goToPage}
            onPageSizeChange={(size) => { setPageSize(size); goToPage(1); }} />
        )}
      </div>
    </div>, document.body,
  );
}

export function BalanceAmountButton({ amount, label, onOpen, className = '' }: {
  amount: string;
  label: string;
  onOpen?: () => void;
  className?: string;
}) {
  if (!onOpen) return <span className={className}>{amount}</span>;
  return (
    <button type="button" onClick={onOpen} aria-label={'Показать операции · ' + label + ' · ' + amount}
      title="Показать операции" className={className + ' rounded-sm underline decoration-slate-300 underline-offset-4 hover:decoration-current focus-visible:outline focus-visible:outline-blue-500'}>
      {amount}
    </button>
  );
}
