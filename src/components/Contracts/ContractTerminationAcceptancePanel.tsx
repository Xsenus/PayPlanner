import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationReconciliationAcceptance, SavedContractTerminationDraft } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { toRuDate } from '../../utils/dateUtils';
import { ReconciliationRows } from './ContractTerminationReconciliationRows';

type Props = {
  contractId: number;
  versionId: string;
  draft: SavedContractTerminationDraft;
  canRequest: boolean;
  onChanged: () => void;
};

const balance = (amount: number) => formatCurrencySmart(amount).full;

export function ContractTerminationAcceptancePanel({ contractId, versionId, draft, canRequest, onChanged }: Props) {
  const { begin, capture, busy } = useDocumentDeliveryOwner(`termination-acceptance:${contractId}:${draft.id}:${draft.version}:${versionId}`);
  const [current, setCurrent] = useState<ContractTerminationReconciliationAcceptance | null>();
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationReconciliationAcceptance(contractId, draft.id, versionId, controller.signal)
      .then(result => { if (isCurrent()) { setCurrent(result.current); setError(''); } })
      .catch(failure => {
        if (isCurrent()) setError(extractDisplayErrorMessage(failure, 'Не удалось открыть согласование акта сверки.'));
      });
    return () => controller.abort();
  }, [capture, contractId, draft.id, reload, versionId]);

  const submit = async (kind: string, action: () => Promise<ContractTerminationReconciliationAcceptance>) => {
    const operation = begin(kind);
    if (!operation) return;
    setError('');
    try {
      const updated = await action();
      if (!operation.isCurrent()) return;
      setCurrent(updated);
      setEditing(false);
      setComment('');
      onChanged();
    } catch (failure) {
      if (operation.isCurrent()) setError(extractDisplayErrorMessage(failure, 'Не удалось сохранить решение по акту сверки.'));
    } finally {
      operation.finish();
    }
  };

  const requestApproval = () => {
    if (!canRequest || current === undefined || !reason.trim()) return;
    return submit('request', () => apiService.requestContractTerminationReconciliationAcceptance(contractId, versionId, {
      draftId: draft.id, draftVersion: draft.version, previousId: current?.id ?? null, reason: reason.trim(),
    }));
  };

  const decide = (approve: boolean) => {
    if (!current?.canDecide || !canRequest || (!approve && !comment.trim())) return;
    return submit('decision', () => apiService.decideContractTerminationReconciliationAcceptance(contractId, versionId, {
      draftId: draft.id, draftVersion: draft.version, acceptanceId: current.id, approve, comment: comment.trim() || undefined,
    }));
  };

  return (
    <section aria-label="Согласование позиции клиента" className="basis-full space-y-3 rounded border border-slate-200 p-3">
      {error ? (
        <div className="space-y-1">
          <p role="alert" className="text-red-700">{error}</p>
          <button type="button" className="text-blue-700 underline" disabled={busy} onClick={() => setReload(value => value + 1)}>
            Обновить согласование
          </button>
        </div>
      ) : null}
      {current === undefined && !error ? <p role="status">Загружаем согласование…</p> : null}
      {current ? (
        <>
          <p role="status" className="font-medium">{current.decision === 'approved' ? 'Пересчёт согласован'
            : current.decision === 'returned' ? 'Возвращён на уточнение' : 'Ожидает решения руководителя'}</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <dt>Сальдо в спорном акте</dt>
            <dd className="text-right tabular-nums">{balance(current.archivedBalance)}</dd>
            <dt>Сальдо по текущим документам</dt>
            <dd className="text-right font-medium tabular-nums">{balance(current.proposedBalance)}</dd>
          </dl>
          <p className="whitespace-pre-wrap break-words text-sm">{current.reason}</p>
          {current.decisionComment ? <p className="whitespace-pre-wrap break-words text-sm">{current.decisionComment}</p> : null}
          <details>
            <summary className="cursor-pointer text-blue-700">Строки для согласования</summary>
            <p className="py-1 text-slate-600">С {toRuDate(current.snapshot.from)} по {toRuDate(current.snapshot.through)}</p>
            <ReconciliationRows rows={current.snapshot.rows} />
          </details>
          {current.canDecide && canRequest ? (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span>Комментарий руководителя</span>
                <textarea className="w-full rounded border border-slate-300 px-2 py-1" rows={2} maxLength={2000}
                  value={comment} disabled={busy} onChange={event => setComment(event.target.value)} />
              </label>
              <div className="flex flex-wrap gap-3">
                <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50" disabled={busy}
                  onClick={() => void decide(true)}>Подтвердить пересчёт</button>
                <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={busy || !comment.trim()}
                  onClick={() => void decide(false)}>Вернуть на уточнение</button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {current === null && !canRequest ? <p>Запросов на согласование не было.</p> : null}
      {canRequest && (current === null || editing) ? (
        <div className="space-y-2">
          <label className="block space-y-1">
            <span>Что изменилось по замечаниям клиента</span>
            <textarea className="w-full rounded border border-slate-300 px-2 py-1" rows={3} maxLength={2000}
              value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
          </label>
          <p className="text-slate-600">CRM рассчитает сальдо по сохранённым счетам, актам и оплатам.</p>
          <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50"
            disabled={busy || !reason.trim()} onClick={() => void requestApproval()}>Рассчитать и передать руководителю</button>
        </div>
      ) : current && canRequest ? (
        <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={busy}
          onClick={() => { setReason(current.reason); setEditing(true); }}>Подготовить новый запрос</button>
      ) : null}
    </section>
  );
}
