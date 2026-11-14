import { useEffect, useMemo, useRef, useState } from 'react';
import { apiService } from '../../services/api';
import type { MoneyOperationInvoiceAllocationHistory } from '../../types';
import { createClientRequestId } from '../../utils/clientRequestId';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { exactMoneyCents } from '../../utils/lineItemMoney';
import { moneyBalanceCurrencyLabel } from '../../utils/moneyBalanceIdentity';
import { formatMoneyOperationDate as formatDate } from './moneyOperationFormatters';

const formatMoney = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format;
const formatWholeAmount = new Intl.NumberFormat('ru-RU').format;

function getInvoiceLabels(items: MoneyOperationInvoiceAllocationHistory['items']) {
  const numbersById = new Map<number, string>();
  for (const { invoiceId, invoiceNumber } of items) {
    if (typeof invoiceId === 'number' && Number.isSafeInteger(invoiceId) && invoiceId > 0 && !numbersById.get(invoiceId)) {
      numbersById.set(invoiceId, invoiceNumber?.trim() || '');
    }
  }
  const numberCounts = new Map<string, number>();
  for (const number of numbersById.values()) {
    const normalized = number.toLowerCase();
    numberCounts.set(normalized, (numberCounts.get(normalized) ?? 0) + 1);
  }
  return new Map([...numbersById].map(([id, number]) => [
    id, !number ? `№${id}` : (numberCounts.get(number.toLowerCase()) ?? 0) > 1 ? `${number} · ID ${id}` : number,
  ]));
}

function summarizeAllocations(items: MoneyOperationInvoiceAllocationHistory['items']) {
  const totals = new Map<string, { invoiceId: number; currency: string; cents: bigint }>();
  for (const item of items) {
    const { invoiceId } = item;
    const currency = item.currency?.trim().toUpperCase();
    const cents = exactMoneyCents(item.amount);
    if (typeof invoiceId !== 'number' || !Number.isSafeInteger(invoiceId) || invoiceId <= 0
      || !currency || !/^[A-Z]{3}$/.test(currency) || cents === null || cents <= 0n) return [];

    const key = `${invoiceId}:${currency}`;
    const total = totals.get(key);
    if (total) {
      total.cents += cents;
    } else {
      totals.set(key, { invoiceId, currency, cents });
    }
  }
  return [...totals.values()];
}

export function InvoiceAllocationHistory({ operationId, invoiceId, timeZoneId, reverseAllowed = false, reversalDisabled = false,
  onReverse, onOpenInvoice, getInvoiceHref }: {
  operationId: number;
  invoiceId: number;
  timeZoneId?: string | null;
  reverseAllowed?: boolean;
  reversalDisabled?: boolean;
  onReverse?: (reason: string, requestId: string) => Promise<void>;
  onOpenInvoice?: (invoiceId: number) => void;
  getInvoiceHref?: (invoiceId: number) => string;
}) {
  const [retry, setRetry] = useState(0);
  const requestKey = useMemo(() => ({ operationId, invoiceId, retry }), [operationId, invoiceId, retry]);
  const [result, setResult] = useState<{
    key: typeof requestKey;
    history: MoneyOperationInvoiceAllocationHistory | null;
  } | null>(null);
  const currentResult = result?.key === requestKey ? result : null;
  const history = currentResult?.history ?? null;
  const invoiceLabels = useMemo(() => getInvoiceLabels(history?.items ?? []), [history]);
  const invoiceTotals = history && history.items.length > 1 ? summarizeAllocations(history.items) : [];
  const failed = currentResult !== null && history === null;
  const [reason, setReason] = useState<string | null>(null);
  const [reversalError, setReversalError] = useState<string | null>(null);
  const attempt = useRef<{ reason: string; requestId: string } | null>(null);
  const pending = useRef(false);
  const invoicesWithAction = new Set<number>();

  useEffect(() => {
    const request = new AbortController();
    apiService.getMoneyOperationInvoiceAllocations(requestKey.operationId, request.signal)
      .then(result => {
        if (request.signal.aborted) return;
        const history = result?.invoiceId === requestKey.invoiceId && Array.isArray(result.items) ? result : null;
        setResult({ key: requestKey, history });
      })
      .catch(() => {
        if (!request.signal.aborted) setResult({ key: requestKey, history: null });
      });
    return () => request.abort();
  }, [requestKey]);

  const submitReversal = async () => {
    const submittedReason = reason?.trim();
    if (!onReverse || !submittedReason || reversalDisabled || pending.current) return;
    pending.current = true;
    setReversalError(null);
    try {
      if (attempt.current?.reason !== submittedReason)
        attempt.current = { reason: submittedReason, requestId: createClientRequestId() };
      await onReverse(submittedReason, attempt.current.requestId);
    } catch (err) {
      setReversalError(extractDisplayErrorMessage(err, 'Не удалось отменить распределение.'));
    } finally {
      pending.current = false;
    }
  };

  return (
    <section aria-label="История распределения" className="mt-3 rounded-lg border border-blue-100 bg-white p-3 text-sm text-slate-700">
      <h3 className="font-semibold text-slate-900">История распределения</h3>
      {failed && (
        <div className="mt-1 space-y-1">
          <p role="status">История распределения недоступна.</p>
          <button type="button" onClick={() => setRetry(value => value + 1)}
            className="font-medium text-indigo-700 hover:underline">
            Повторить загрузку истории
          </button>
        </div>
      )}
      {!failed && !history && <p role="status" className="mt-1">Загружаем историю распределения…</p>}
      {history?.items.length === 0 && <p className="mt-1">По этой операции нет сохранённой разбивки по платежам.</p>}
      {history && history.items.length > 0 && (
        <>
          {invoiceTotals.length > 0 && (
            <dl aria-label="Зачтено по счетам" className="mt-2 space-y-1 rounded-md bg-slate-50 p-2">
              {invoiceTotals.map(({ invoiceId, currency, cents }) => (
                <div key={`${invoiceId}:${currency}`} className="flex flex-wrap justify-between gap-x-4">
                  <dt>Счёт {invoiceLabels.get(invoiceId)}</dt>
                  <dd className="font-medium tabular-nums">{`${formatWholeAmount(cents / 100n)},${String(cents % 100n).padStart(2, '0')} ${moneyBalanceCurrencyLabel(currency)}`}</dd>
                </div>
              ))}
            </dl>
          )}
          <ul className="mt-2 max-h-56 divide-y divide-slate-100 overflow-auto">
            {history.items.map(item => {
              const id = item.invoiceId;
              const actionId = typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && !invoicesWithAction.has(id)
                ? id : undefined;
              const invoiceHref = actionId !== undefined ? getInvoiceHref?.(actionId) : undefined;
              const openInvoice = actionId !== undefined && onOpenInvoice ? () => onOpenInvoice(actionId) : undefined;
              if (actionId !== undefined && (invoiceHref || openInvoice)) invoicesWithAction.add(actionId);
              const invoiceLabel = (id !== undefined ? invoiceLabels.get(id) : undefined) ?? item.invoiceNumber?.trim();
              return (
                <li key={item.paymentId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                  <span>{invoiceLabel && <>Счёт {invoiceLabel} · </>}Платёж №{item.paymentId} · по плану {formatDate(item.plannedDate)}</span>
                  <span>Зачтено {formatDate(item.createdAtUtc, timeZoneId)}</span>
                  <span className="font-medium">{formatMoney(item.amount)} {moneyBalanceCurrencyLabel(item.currency)}</span>
                  {invoiceHref ? (
                    <a href={invoiceHref} target="_blank" rel="noopener noreferrer"
                      className="font-medium text-indigo-700 hover:underline">
                      Открыть счёт {invoiceLabel} <span className="sr-only">в новой вкладке</span>
                    </a>
                  ) : openInvoice && (
                    <button type="button" onClick={openInvoice} className="font-medium text-indigo-700 hover:underline">
                      Открыть счёт {invoiceLabel}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {history.overpayment != null && history.overpayment > 0 && (
            <p className="mt-2 font-medium">Зачислено на баланс клиента как переплата {formatMoney(history.overpayment)} ₽</p>
          )}
        </>
      )}
      {onOpenInvoice && (failed || history) && !invoicesWithAction.has(invoiceId) && (
        <button type="button" className="mt-2 font-medium text-indigo-700 hover:underline" onClick={() => onOpenInvoice(invoiceId)}>
          Открыть связанный счёт
        </button>
      )}
      {history?.canReverse && reverseAllowed && onReverse && (reason === null ? (
        <button type="button" disabled={reversalDisabled} onClick={() => setReason('')}
          className="mt-3 rounded-lg border border-red-200 px-3 py-2 font-medium text-red-700 disabled:opacity-60">
          Отменить распределение
        </button>
      ) : (
        <div className="mt-3 space-y-2 rounded-lg border border-red-200 bg-red-50 p-3">
          <p>Суммы оплаты по этим счетам вернутся к состоянию до распределения. Банковскую операцию можно будет сверить заново.</p>
          <label className="block">
            Причина отмены распределения
            <textarea value={reason} maxLength={500} disabled={reversalDisabled} onChange={event => setReason(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-200 bg-white p-2" rows={2} />
          </label>
          {reversalError && <p role="alert" className="text-red-700">{reversalError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={reversalDisabled || !reason.trim()} onClick={submitReversal}
              className="rounded-lg bg-red-700 px-3 py-2 font-medium text-white disabled:opacity-60">
              Подтвердить отмену
            </button>
            <button type="button" disabled={reversalDisabled} onClick={() => { setReason(null); setReversalError(null); }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2">Назад</button>
          </div>
        </div>
      ))}
    </section>
  );
}
