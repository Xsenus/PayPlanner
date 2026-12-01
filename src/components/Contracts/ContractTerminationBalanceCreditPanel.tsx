import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationBalanceCredit, ContractTerminationConfirmation, RequestContractTerminationBalanceCredit } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';

type Props = {
  contractId: number;
  owner: DocumentDeliveryRead;
  revision?: string;
  disabled?: boolean;
  onPrepare?: (request: Omit<RequestContractTerminationBalanceCredit, 'draftId' | 'draftVersion'>) => void;
};

const action = 'font-medium text-blue-700 underline disabled:opacity-50';

export function ContractTerminationBalanceCreditPanel({ contractId, owner, revision, disabled, onPrepare }: Props) {
  const [state, setState] = useState<ContractTerminationBalanceCredit>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choosingProof, setChoosingProof] = useState(false);
  const [consent, setConsent] = useState<ContractTerminationConfirmation>();
  const [confirmed, setConfirmed] = useState(false);
  const [assigneeId, setAssigneeId] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationCases(contractId, search, page, signal, { linkedForWorkDispute: true }), [contractId]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    void apiService.getContractTerminationBalanceCredit(contractId, controller.signal).then(result => {
      if (!current()) return;
      setState(result);
      setError('');
      setConsent(result.receipt?.consent ?? undefined);
      setAssigneeId(result.receipt?.assigneeId ?? 0);
      setConfirmed(false);
    }).catch(failure => {
      if (!current()) return;
      setState(undefined);
      setError(extractDisplayErrorMessage(failure, 'Не удалось загрузить зачисление переплаты.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, owner, revision]);
  useEffect(() => () => download.current?.abort(), [contractId, owner]);

  const downloadFinal = async () => {
    if (download.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    setError('');
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    try {
      const file = await apiService.downloadContractTerminationBalanceCreditReconciliation(contractId, controller.signal);
      if (current()) downloadBlob(file, 'Итоговый-акт-сверки.pdf');
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось скачать итоговый акт.'));
    } finally {
      if (download.current === controller) download.current = null;
      if (current()) setDownloading(false);
    }
  };

  const offer = state?.offer;
  const receipt = state?.receipt;
  const allowedAssignee = offer?.accountants.some(item => item.id === assigneeId);
  return (
    <section className="space-y-2 border-t border-slate-200 pt-2" aria-label="Зачисление переплаты на баланс">
      {error ? <p role="alert">{error}</p> : null}
      {state ? <p role="status">{state.message}</p> : !error ? <p role="status">Проверяем переплату…</p> : null}
      {receipt?.balanceTransactionId ? <>
        <p>{formatCurrencySmart(receipt.amount).full}</p>
        {receipt.consent ? <p>Согласие клиента · {receipt.consent.fileName}</p> : null}
        {receipt.followUpTaskId ? <p><a href={'/tasks/' + receipt.followUpTaskId} target="_blank" rel="noreferrer" className={action}>
          Задача по итоговому акту
        </a></p> : null}
        <button type="button" className={action} disabled={disabled || downloading}
          onClick={() => void downloadFinal()}>Скачать итоговый акт сверки</button>
      </> : null}
      {offer && onPrepare ? <fieldset disabled={disabled} className="grid gap-2">
        <legend>К зачислению {formatCurrencySmart(offer.amount).full}</legend>
        <label className="grid gap-1">Ответственный за итоговый акт
          <select className="rounded border border-slate-300 px-2 py-1" value={assigneeId || ''}
            onChange={event => setAssigneeId(Number(event.target.value))}>
            <option value="">Выберите бухгалтера</option>
            {offer.accountants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {consent ? <p>{consent.fileName}</p> : null}
        <button type="button" className={action + ' justify-self-start'}
          onClick={() => setChoosingProof(value => !value)}>Выбрать письменное согласие клиента</button>
        {choosingProof ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
          onSelect={item => { setConsent(item); setConfirmed(false); setChoosingProof(false); }}
          onClose={() => setChoosingProof(false)} /> : null}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={confirmed} disabled={!consent}
            onChange={event => setConfirmed(event.target.checked)} />
          Клиент письменно согласовал зачисление этой суммы на баланс
        </label>
        <button type="button" className={action + ' justify-self-start'} disabled={!consent || !confirmed || !allowedAssignee}
          onClick={() => {
            if (!consent || !confirmed || !allowedAssignee) return;
            onPrepare({
              reconciliationVersionId: offer.reconciliationVersionId,
              signatureExceptionId: offer.signatureExceptionId,
              version: offer.version,
              consentDocumentId: consent.id,
              consentDocumentVersion: consent.version,
              assigneeId,
              confirmedConsent: confirmed,
            });
          }}>Сохранить зачисление при закрытии договора</button>
      </fieldset> : null}
      {error && !state ? <button type="button" className={action} disabled={disabled}
        onClick={() => { setError(''); setAttempt(value => value + 1); }}>Повторить загрузку</button> : null}
    </section>
  );
}
