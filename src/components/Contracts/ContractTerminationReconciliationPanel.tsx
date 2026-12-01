import { useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { ApiHttpFailure, apiService } from '../../services/api';
import type { ContractTerminationReconciliation, ContractTerminationReconciliationRow } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';

const rowLabels: Record<ContractTerminationReconciliationRow['kind'], string> = {
  invoice: 'Счёт',
  act: 'Начисление по акту',
  linkedAct: 'Акт учтён в счёте',
  accrual: 'Начисление',
  adjustment: 'Изменение начисления',
  receipt: 'Поступление по счёту',
  payment: 'Оплата',
  lateReceipt: 'Поступление после сторно',
  refund: 'Возврат по выписке',
  creditTransfer: 'Перенос на баланс клиента',
  creditApplied: 'Оплата с баланса клиента',
};

type Props = { contractId: number; date: string; owner: DocumentDeliveryRead };
const money = (amount: number) => formatCurrencySmart(amount).full;

export function ContractTerminationReconciliationPanel({ contractId, date, owner }: Props) {
  const request = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<ContractTerminationReconciliation | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  const calculate = async () => {
    if (request.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    request.current = controller;
    setPreview(null);
    setError('');
    setBusy(true);
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    try {
      const result = await apiService.getContractTerminationReconciliation(contractId, date, controller.signal);
      if (isCurrent()) setPreview(result);
    } catch (failure) {
      if (isCurrent()) setError(failure instanceof ApiHttpFailure && failure.status === 403
        ? 'Для акта нужен полный доступ к счетам, актам и платежам этой компании.'
        : extractDisplayErrorMessage(failure, 'Не удалось рассчитать акт сверки.'));
    } finally {
      request.current = null;
      if (isCurrent()) setBusy(false);
    }
  };

  const amounts = preview ? [
    ['Сальдо на начало периода', preview.openingBalance],
    ['Начислено', preview.charged],
    ['Изменение начислений', preview.adjustments],
    ['Оплачено и зачтено', preview.paid],
    ['Возвращено или перенесено на баланс', preview.returnedOrCredited],
  ] as const : [];

  return (
    <section className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm" aria-label="Предварительный акт сверки">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Предварительный акт сверки</h3>
        <button type="button" disabled={busy} className="font-medium text-blue-700 underline disabled:opacity-50"
          onClick={() => void calculate()}>
          {busy ? 'Рассчитываем…' : preview ? 'Пересчитать акт сверки' : 'Рассчитать акт сверки'}
        </button>
      </div>
      {error ? <p role="alert" className="text-red-700">{error}</p> : null}
      {preview ? (
        <>
          <p>{preview.companyName} и {preview.counterpartyName}</p>
          <p className="text-slate-600">Период с {toRuDate(preview.from)} по {toRuDate(preview.through)}</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            {amounts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-slate-600">{label}</dt>
                <dd className="text-right tabular-nums">{money(value)}</dd>
              </div>
            ))}
            <dt className="font-semibold">
              {preview.balance > 0 ? 'Задолженность клиента' : preview.balance < 0 ? 'Переплата клиента' : 'Конечное сальдо'}
            </dt>
            <dd className="text-right font-semibold tabular-nums">{money(Math.abs(preview.balance))}</dd>
          </dl>
          {preview.rows.length > 0 ? (
            <div className="max-h-64 overflow-auto rounded border border-slate-100">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-100">
                  <tr>
                    <th scope="col" className="px-2 py-1">Дата</th>
                    <th scope="col" className="px-2 py-1">Документ</th>
                    <th scope="col" className="px-2 py-1 text-right">Сумма</th>
                    <th scope="col" className="px-2 py-1 text-right">Дебет</th>
                    <th scope="col" className="px-2 py-1 text-right">Кредит</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.rows.map((row, index) => (
                    <tr key={`${row.kind}:${row.sourceId}:${index}`}>
                      <td className="whitespace-nowrap px-2 py-1">{toRuDate(row.date)}</td>
                      <td className="px-2 py-1">{rowLabels[row.kind]}{row.number ? ` №${row.number}` : ''}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{money(row.amount)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{row.debit ? money(row.debit) : '—'}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{row.credit ? money(row.credit) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-slate-600">За выбранный период операций нет.</p>}
        </>
      ) : null}
    </section>
  );
}
