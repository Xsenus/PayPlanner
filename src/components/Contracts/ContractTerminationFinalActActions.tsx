import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationFinalActSignature } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { SignedReconciliationEvidenceEditor } from '../Clients/ReconciliationSignatureEditor';
import { ContractTerminationFinalActEmail } from './ContractTerminationFinalActEmail';

const action = 'font-medium text-blue-700 underline disabled:opacity-50';

export function ContractTerminationFinalActActions({ contractId, owner, canSend, canRecord, disabled }: {
  contractId: number;
  owner: DocumentDeliveryRead;
  canSend?: boolean;
  canRecord?: boolean;
  disabled?: boolean;
}) {
  const [signature, setSignature] = useState<ContractTerminationFinalActSignature>();
  const [editing, setEditing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const download = useRef<AbortController | null>(null);
  const [downloading, setDownloading] = useState(false);
  const reviewVersion = signature?.reviewVersion;
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationFinalActSignatureCases(contractId, reviewVersion!, search, page, signal),
  [contractId, reviewVersion]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    void apiService.getContractTerminationFinalActSignature(contractId, controller.signal).then(value => {
      if (current()) { setSignature(value); setError(''); }
    }).catch(failure => {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось проверить статус итогового акта.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, owner]);
  useEffect(() => () => download.current?.abort(), [contractId, owner]);

  const downloadSigned = async () => {
    const proof = signature?.document;
    if (!proof || download.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    download.current = controller;
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    setDownloading(true);
    setError('');
    try {
      const file = await apiService.downloadCaseDocument(proof.caseId, proof.id, { signal: controller.signal });
      if (current()) downloadBlob(file.blob, file.fileName || proof.fileName);
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось скачать подписанный акт.'));
    } finally {
      if (download.current === controller) download.current = null;
      if (current()) setDownloading(false);
    }
  };

  return <section className="space-y-2" aria-label="Подпись итогового акта">
    {error && <div className="space-y-1">
      <p role="alert">{error}</p>
      <button type="button" className={action} disabled={disabled || editing} onClick={() => setAttempt(value => value + 1)}>Обновить статус акта</button>
    </div>}
    {signature?.signedAtUtc ? <>
      <p role="status">Подписанный итоговый акт приложен {toRuDate(signature.signedAtUtc)}.</p>
      {signature.document && <button type="button" className={action} disabled={disabled || downloading}
        onClick={() => void downloadSigned()}>Скачать подписанный итоговый акт</button>}
      {signature.reviewTaskId ? <p><a href={'/tasks/' + signature.reviewTaskId} className={action}>Задача руководителю по итоговому акту</a></p>
        : signature.managerAssigned ? <p>Акт передан руководителю.</p>
          : canRecord && <p>Проверьте настройку руководителя подразделения для контроля акта.</p>}
    </> : <>
      {canSend && !editing && <ContractTerminationFinalActEmail contractId={contractId} owner={owner} disabled={disabled} />}
      {canRecord && reviewVersion && (editing ? <>
        <p>Итоговый акт за период с {toRuDate(signature?.periodFrom)} по {toRuDate(signature?.periodTo)}.</p>
        <SignedReconciliationEvidenceEditor contractId={contractId}
          scope={`termination-final-signature:${contractId}:${reviewVersion}`} readCases={readCases}
          saveSignature={proof => apiService.recordContractTerminationFinalActSignature(contractId, reviewVersion, proof)}
          onSaved={value => { if (owner.isCurrent()) { setSignature(value); setEditing(false); } }}
          onClose={() => { setEditing(false); setAttempt(value => value + 1); }} />
      </> : <button type="button" className={action} disabled={disabled} onClick={() => setEditing(true)}>
        Приложить подписанный итоговый акт
      </button>)}
      {!canRecord && signature && <p role="status">Подписанный итоговый акт пока не приложен.</p>}
    </>}
  </section>;
}
