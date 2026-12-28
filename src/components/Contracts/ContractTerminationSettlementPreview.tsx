import { useEffect, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { ApiHttpFailure, apiService } from '../../services/api';
import type { ActWorkflowStatus, ContractTerminationSettlementPreview as SettlementPreview } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';

const labels: Record<ActWorkflowStatus, string> = {
  Draft: 'Черновик',
  NotSigned: 'Не подписан',
  RequiresClientSignature: 'Требуется подпись клиента',
  OnApproval: 'На согласовании',
  Approved: 'Согласован',
  ApprovalRejected: 'Отказ в согласовании',
  NeedsCorrection: 'Требует исправления',
  OnSigning: 'На подписании',
  Signed: 'Подписан клиентом',
  Cancelled: 'Аннулирован',
};

const money = (amount: number) => formatCurrencySmart(amount).full;

type Props = {
  contractId: number;
  paymentId: number;
  reviewedVersion: string;
  owner: DocumentDeliveryRead;
  onRefresh: () => void;
  onClose: () => void;
  onPost?: (paymentId: number, version: string) => void;
};

export function ContractTerminationSettlementPreview({ contractId, paymentId, reviewedVersion, owner, onRefresh, onClose, onPost }: Props) {
  const [result, setResult] = useState<{ version: string; preview?: SettlementPreview; error?: string; stale?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [confirmedVersion, setConfirmedVersion] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationSettlementPreview(contractId, paymentId, reviewedVersion, controller.signal).then(preview => {
      if (isCurrent()) setResult({ version: reviewedVersion, preview });
    }).catch(error => {
      if (!isCurrent()) return;
      setResult({
        version: reviewedVersion,
        error: extractDisplayErrorMessage(error, 'Не удалось проверить документы и рассчитать сторно.'),
        stale: error instanceof ApiHttpFailure && error.status === 409,
      });
    });
    return () => controller.abort();
  }, [attempt, contractId, owner, paymentId, reviewedVersion]);

  const current = result?.version === reviewedVersion ? result : undefined;
  const preview = current?.preview;
  const calculation = preview?.calculation;
  return (
    <section aria-label="Документы и расчёт сторно" className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Документы и расчёт сторно</h4>
        <button type="button" className="rounded border border-slate-300 px-2 py-1" onClick={onClose}>Свернуть расчёт</button>
      </div>
      {!current ? <p role="status" className="text-slate-600">Проверяем документы и оплаты…</p> : null}
      {current?.error ? (
        <div className="space-y-1">
          <p role="alert" className="text-red-800">{current.error}</p>
          <button type="button" className="font-medium text-blue-700 underline" onClick={current.stale ? onRefresh : () => {
            setResult(undefined);
            setAttempt(value => value + 1);
          }}>
            {current.stale ? 'Обновить счета' : 'Проверить документы ещё раз'}
          </button>
        </div>
      ) : null}
      {preview ? (
        <>
          {preview.acts?.length ? (
            <ul aria-label="Акты" className="divide-y divide-slate-200">
              {preview.acts.map(act => (
                <li key={act.id} className="space-y-1 py-2">
                  <p className="font-medium">{act.isCorrection ? 'Корректировочный акт' : 'Акт'} № {act.number} от {toRuDate(act.date)}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-700">
                    <span>{money(act.amount)}</span><span>{labels[act.workflowStatus]}</span>
                    {!act.linkedToInvoice ? <span>По договору, без привязки к счёту</span> : null}
                    {act.requiresDocumentReview ? <span className="text-amber-800">Требует сверки</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="text-slate-600">{preview.acts == null ? 'Требуется доступ к разделу «Акты».' : 'В доступных записях связанных актов нет.'}</p>}
          {preview.actsNeedReview ? (
            <p className="text-amber-800">
              Перед проведением сторно по счёту требуется сверка закрывающих документов. Готовность договора к расторжению проверяется отдельно.
            </p>
          ) : null}
          <p className="text-slate-600">УПД и счета-фактуры сверяются отдельно.</p>
          {calculation ? (
            <>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded bg-slate-50 p-2">
                <div><dt>Сумма счёта</dt><dd className="font-medium">{money(calculation.invoiceAmount)}</dd></div>
                <div><dt>Текущие начисления</dt><dd className="font-medium">{money(calculation.currentAccrual)}</dd></div>
                <div><dt>Возможное сторно</dt><dd className="font-medium">{money(calculation.adjustment)}</dd></div>
                <div><dt>Начисления после сторно</dt><dd className="font-medium">{money(calculation.adjustedAccrual)}</dd></div>
                <div><dt>Учтено оплат</dt><dd className="font-medium">{money(calculation.recordedPayments)}</dd></div>
                <div><dt>Остаток после сторно</dt><dd className="font-medium">{money(calculation.balance)}</dd></div>
              </dl>
              {calculation.items.length ? <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Неоплаченные остатки взносов</caption>
                  <thead><tr><th scope="col">Дата взноса</th><th scope="col">Сумма взноса</th><th scope="col">Учтено оплат</th><th scope="col">Сторно</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {calculation.items.map(item => (
                      <tr key={item.paymentId}>
                        <th scope="row" className="whitespace-nowrap py-1 pr-2 font-normal">{toRuDate(item.dueDate)}</th>
                        <td className="whitespace-nowrap pr-2">{money(item.scheduledAmount)}</td>
                        <td className="whitespace-nowrap pr-2">{money(item.recordedPayments)}</td>
                        <td className="whitespace-nowrap">{money(item.adjustment)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div> : <p className="text-slate-600">Расчёт по счёту без рассрочки.</p>}
            </>
          ) : <p className="text-slate-600">{preview.calculationIssue}</p>}
          {preview.postingIssue ? <p className="text-amber-800">{preview.postingIssue}</p> : null}
          {preview.postingVersion && onPost ? (
            <div className="space-y-2">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={confirmedVersion === preview.postingVersion}
                  onChange={event => setConfirmedVersion(event.target.checked ? preview.postingVersion! : undefined)} />
                <span>Проверил, что по счёту нет актов, УПД и счетов-фактур вне CRM.</span>
              </label>
              <button type="button" className="rounded border border-slate-300 px-2 py-1 font-medium disabled:opacity-50"
                disabled={confirmedVersion !== preview.postingVersion}
                onClick={() => onPost(paymentId, preview.postingVersion!)}>Провести сторно</button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
