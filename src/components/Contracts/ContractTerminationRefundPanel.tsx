import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationConfirmation, ContractTerminationRefund, RequestContractTerminationRefund } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';

type Props = {
  contractId: number;
  owner: DocumentDeliveryRead;
  revision?: string;
  disabled?: boolean;
  onRequest?: (request: Omit<RequestContractTerminationRefund, 'draftId' | 'draftVersion'>) => void;
};

const field = 'min-w-0 rounded border border-slate-300 px-2 py-1';
const action = 'font-medium text-blue-700 underline disabled:opacity-50';
const money = (value: number) => formatCurrencySmart(value).full;

export function ContractTerminationRefundPanel({ contractId, owner, revision, disabled, onRequest }: Props) {
  const [refund, setRefund] = useState<ContractTerminationRefund>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choosingProof, setChoosingProof] = useState(false);
  const [proof, setProof] = useState<ContractTerminationConfirmation>();
  const [moneyAccountId, setMoneyAccountId] = useState(0);
  const [assigneeId, setAssigneeId] = useState(0);
  const [recipientName, setRecipientName] = useState('');
  const [recipientAccount, setRecipientAccount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [replaceBalanceCredit, setReplaceBalanceCredit] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationCases(contractId, search, page, signal, { linkedForWorkDispute: true }), [contractId]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    void apiService.getContractTerminationRefund(contractId, controller.signal).then(result => {
      if (!current()) return;
      setRefund(result);
      setError('');
      setReplaceBalanceCredit(false);
      if (result.receipt) setRecipientAccount('');
    }).catch(failure => {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось загрузить возврат.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, owner, revision]);

  useEffect(() => () => download.current?.abort(), [contractId, owner]);

  const downloadFinal = async () => {
    if (download.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    try {
      const file = await apiService.downloadContractTerminationRefundReconciliation(contractId, controller.signal);
      if (current()) downloadBlob(file, 'Итоговый-акт-сверки.pdf');
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось скачать итоговый акт.'));
    } finally {
      if (download.current === controller) download.current = null;
      if (current()) setDownloading(false);
    }
  };

  const offer = refund?.offer;
  const receipt = refund?.receipt;
  const canRequest = Boolean(offer && proof && offer.bankAccounts.some(item => item.id === moneyAccountId)
    && offer.accountants.some(item => item.id === assigneeId) && recipientName.trim().length >= 4
    && /^[0-9]{20}$/.test(recipientAccount.replace(/\s/g, '')) && (!dueDate || dueDate >= offer.earliestDueDate)
    && (!offer.hasBalanceCredit || replaceBalanceCredit));
  return (
    <section className="space-y-2 border-t border-slate-200 pt-2" aria-label="Возврат переплаты">
      {error ? <p role="alert">{error}</p> : null}
      {refund ? <p role="status">{refund.message}</p> : !error ? <p role="status">Проверяем переплату…</p> : null}
      {receipt ? <>
        <p>{money(receipt.amount)} · срок {toRuDate(receipt.dueAtUtc)} · счёт получателя •••• {receipt.recipientAccountTail}</p>
        <a href={'/tasks/' + receipt.taskId} target="_blank" rel="noreferrer" className={action}>Задача возврата №{receipt.taskId}</a>
        <p className="select-all whitespace-pre-wrap">Назначение платежа. {receipt.purpose}</p>
        {receipt.finalBalance != null ? <p>Сальдо после возврата {money(receipt.finalBalance)} на {toRuDate(receipt.finalDate)}.</p> : null}
        {receipt.followUpTaskId ? <p>
          <a href={'/tasks/' + receipt.followUpTaskId} target="_blank" rel="noreferrer" className={action}>Задача по итоговому акту</a>
        </p> : null}
        {receipt.debitOperationId != null ? <button type="button" className={action} disabled={disabled || downloading}
          onClick={() => void downloadFinal()}>Скачать итоговый акт сверки</button> : null}
      </> : null}
      {offer && onRequest ? <fieldset disabled={disabled || Boolean(error)} className="grid gap-2">
        <legend>К возврату {money(offer.amount)}</legend>
        {offer.hasBalanceCredit ? <p>В черновике уже выбрано зачисление на баланс или зачёт по другому договору.</p> : null}
        <label className="grid gap-1">Счёт компании для списания
          <select className={field} value={moneyAccountId || ''} onChange={event => setMoneyAccountId(Number(event.target.value))}>
            <option value="">Выберите счёт</option>
            {offer.bankAccounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1">Ответственный бухгалтер
          <select className={field} value={assigneeId || ''} onChange={event => setAssigneeId(Number(event.target.value))}>
            <option value="">Выберите сотрудника</option>
            {offer.accountants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {proof ? <p>{proof.fileName}</p> : null}
        <button type="button" className={action + ' justify-self-start'}
          onClick={() => setChoosingProof(value => !value)}>Выбрать документ с реквизитами</button>
        {choosingProof ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
          onSelect={item => { setProof(item); setChoosingProof(false); }} onClose={() => setChoosingProof(false)} /> : null}
        <label className="grid gap-1">Получатель по документу
          <input className={field} maxLength={160} value={recipientName} onChange={event => setRecipientName(event.target.value)} />
        </label>
        <label className="grid gap-1">Расчётный счёт получателя
          <input className={field} inputMode="numeric" autoComplete="off" maxLength={40} value={recipientAccount}
            onChange={event => setRecipientAccount(event.target.value)} />
        </label>
        <label className="grid gap-1">Срок возврата
          <input className={field} type="date" min={offer.earliestDueDate} value={dueDate} onChange={event => setDueDate(event.target.value)} />
          <span className="text-slate-600">По умолчанию 10 рабочих дней.</span>
        </label>
        {offer.hasBalanceCredit ? <label className="flex items-center gap-2">
          <input type="checkbox" checked={replaceBalanceCredit}
            onChange={event => setReplaceBalanceCredit(event.target.checked)} />
          Заменить сохранённое распоряжение денежным возвратом
        </label> : null}
        <button type="button" className={action + ' justify-self-start'} disabled={!canRequest} onClick={() => {
          if (!proof || !canRequest) return;
          onRequest({
            reconciliationVersionId: offer.reconciliationVersionId,
            signatureExceptionId: offer.signatureExceptionId,
            version: offer.version,
            moneyAccountId,
            assigneeId,
            detailsDocumentId: proof.id,
            detailsDocumentVersion: proof.version,
            recipientName: recipientName.trim(),
            recipientAccount,
            dueDate: dueDate || undefined,
            ...(offer.hasBalanceCredit ? { replaceBalanceCredit } : {}),
          });
        }}>Назначить возврат бухгалтеру</button>
      </fieldset> : null}
      {error || receipt && receipt.finalBalance == null ? <button type="button" className={action} disabled={disabled}
        onClick={() => { setError(''); setRefund(undefined); setAttempt(value => value + 1); }}>Обновить состояние возврата</button> : null}
    </section>
  );
}
