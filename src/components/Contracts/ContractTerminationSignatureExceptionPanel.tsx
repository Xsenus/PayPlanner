import { useCallback, useEffect, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationConfirmation, ContractTerminationReconciliationSignatureException, SavedContractTerminationDraft } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeWithSecondsInTimeZone } from '../../utils/timeZoneDate';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';

type Props = {
  contractId: number;
  versionId: string;
  draft: SavedContractTerminationDraft;
  owner: DocumentDeliveryRead;
  canEdit: boolean;
  onChanged: () => void;
};

export function ContractTerminationSignatureExceptionPanel({ contractId, versionId, draft, owner, canEdit, onChanged }: Props) {
  const { begin, busy } = useDocumentDeliveryOwner(`termination-signature-exception:${contractId}:${draft.id}:${draft.version}:${versionId}`);
  const [state, setState] = useState<ContractTerminationReconciliationSignatureException>();
  const [proof, setProof] = useState<ContractTerminationConfirmation>();
  const [choosing, setChoosing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationReconciliationSignatureCases(contractId, draft.id, versionId, search, page, signal),
  [contractId, draft.id, versionId]);

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationReconciliationSignatureException(contractId, draft.id, versionId, controller.signal)
      .then(result => { if (isCurrent()) { setState(result); setError(''); } })
      .catch(failure => {
        if (isCurrent()) setError(extractDisplayErrorMessage(failure, 'Не удалось проверить решение руководителя.'));
      });
    return () => controller.abort();
  }, [attempt, contractId, draft.id, owner, versionId]);

  const approve = async () => {
    if (!canEdit || !state?.canApprove || !proof || choosing || !confirmed || !owner.isCurrent()) return;
    const operation = begin('approve');
    if (!operation) return;
    setError('');
    try {
      const updated = await apiService.approveContractTerminationReconciliationSignatureException(contractId, versionId, {
        draftId: draft.id, draftVersion: draft.version, caseId: proof.caseId, documentId: proof.id,
        documentVersion: proof.version, confirmedNoReply: confirmed,
      });
      if (!operation.isCurrent() || !owner.isCurrent()) return;
      setState(updated);
      onChanged();
    } catch (failure) {
      if (operation.isCurrent() && owner.isCurrent()) setError(extractDisplayErrorMessage(failure, 'Не удалось сохранить решение.'));
    } finally {
      operation.finish();
    }
  };

  const download = async () => {
    if (!state?.approvalId || !state.correspondence || !owner.isCurrent()) return;
    const operation = begin('download');
    if (!operation) return;
    setError('');
    try {
      const current = await apiService.getContractTerminationReconciliationSignatureException(contractId, draft.id, versionId);
      const file = current.approvalId === state.approvalId ? current.correspondence : null;
      if (!file) throw new Error('Файл переписки недоступен.');
      if (!operation.isCurrent() || !owner.isCurrent()) return;
      const result = await apiService.downloadCaseDocument(file.caseId, file.id);
      if (operation.isCurrent() && owner.isCurrent()) downloadBlob(result.blob, result.fileName || file.fileName);
    } catch (failure) {
      if (operation.isCurrent() && owner.isCurrent()) setError(extractDisplayErrorMessage(failure, 'Не удалось скачать переписку.'));
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-label="Решение при отсутствии ответа клиента" className="basis-full space-y-2 rounded border border-slate-200 p-2">
      {state?.approvalId ? (
        <>
          <p role="status">Решение руководителя сохранено.</p>
          {state.correspondence ? <button type="button" className="text-blue-700 underline" disabled={busy}
            onClick={() => void download()}>Скачать переписку</button> : <p>Переписка недоступна.</p>}
        </>
      ) : state?.canApprove && canEdit ? (
        <>
          <p>Приложите PDF или скан полной переписки по этому акту.</p>
          {proof ? <p>{proof.fileName}</p> : null}
          <button type="button" className="text-blue-700 underline" disabled={busy || choosing}
            onClick={() => setChoosing(true)}>Выбрать файл переписки</button>
          {choosing ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
            reconciliationCorrespondence onClose={() => setChoosing(false)}
            onSelect={file => { setProof(file); setConfirmed(false); setChoosing(false); }} /> : null}
          <label className="flex items-start gap-2">
            <SystemCheckbox disabled={busy || choosing} checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)} />
            Клиент не ответил, полная переписка приложена.
          </label>
          <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50"
            disabled={busy || choosing || !confirmed || !proof} onClick={() => void approve()}>
            Разрешить закрытие без подписи акта
          </button>
        </>
      ) : state ? (
        <p>{state.eligibleAfterUtc
          ? `Решение может принять руководитель после ${formatDateTimeWithSecondsInTimeZone(state.eligibleAfterUtc)}, если клиент не ответит.`
          : 'По этой версии акта оформить решение нельзя.'}</p>
      ) : !error ? <p role="status">Проверяем срок ответа клиента…</p> : null}
      {error ? <div>
        <p role="alert" className="text-red-700">{error}</p>
        <button type="button" className="text-blue-700 underline" disabled={busy}
          onClick={() => { setError(''); setState(undefined); setAttempt(value => value + 1); }}>Обновить статус решения</button>
      </div> : null}
    </section>
  );
}
