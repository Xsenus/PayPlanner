import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationConfirmation, ContractTerminationRefund, RequestContractTerminationRefund } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';
import { ContractTerminationFinalActActions } from './ContractTerminationFinalActActions';
import { ContractTerminationOffsetPicker } from './ContractTerminationOffsetPicker';
import { ContractTerminationRefundOrderForm } from './ContractTerminationRefundOrderForm';

type Props = {
  contractId: number;
  owner: DocumentDeliveryRead;
  revision?: string;
  disabled?: boolean;
  canSendFinalAct?: boolean;
  canReadFinalSignature?: boolean;
  canRecordFinalSignature?: boolean;
  mode?: 'refund' | 'split';
  onRequest?: (request: Omit<RequestContractTerminationRefund, 'draftId' | 'draftVersion'>) => void;
};

const field = 'min-w-0 rounded border border-slate-300 px-2 py-1';
const action = 'font-medium text-blue-700 underline disabled:opacity-50';
const money = (value: number) => formatCurrencySmart(value).full;

function splitAmountInKopecks(input: string) {
  const value = input.replace(/\s/g, '');
  if (!/^\d+([.,]\d{1,2})?$/.test(value)) return 0;
  const kopecks = Math.round(Number(value.replace(',', '.')) * 100);
  return Number.isSafeInteger(kopecks) ? kopecks : 0;
}

export function ContractTerminationRefundPanel(props: Props) {
  return <RefundForm key={JSON.stringify([props.contractId, props.revision])} {...props} />;
}

function RefundForm({
  contractId, owner, revision, disabled, canSendFinalAct, canReadFinalSignature, canRecordFinalSignature, mode = 'refund', onRequest,
}: Props) {
  const [refund, setRefund] = useState<ContractTerminationRefund>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choosingProof, setChoosingProof] = useState(false);
  const detailsAction = useRef<AbortController | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  useEffect(() => {
    setSavingDetails(false);
    setProof(undefined);
    setChoosingProof(false);
    return () => {
      detailsAction.current?.abort();
      detailsAction.current = null;
    };
  }, [contractId, revision, owner]);
  const [proof, setProof] = useState<ContractTerminationConfirmation>();
  const [moneyAccountId, setMoneyAccountId] = useState(0);
  const [assigneeId, setAssigneeId] = useState(0);
  const [recipientName, setRecipientName] = useState('');
  const [recipientAccount, setRecipientAccount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [replaceBalanceCredit, setReplaceBalanceCredit] = useState(false);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [remainderMode, setRemainderMode] = useState<'balance' | 'offset'>('balance');
  const [consent, setConsent] = useState<ContractTerminationConfirmation>();
  const [choosingConsent, setChoosingConsent] = useState(false);
  const [confirmedConsent, setConfirmedConsent] = useState(false);
  const [targetPaymentId, setTargetPaymentId] = useState(0);
  const [offsetQuery, setOffsetQuery] = useState<{ splitRefundAmount: number; targetSearch: string }>();
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationCases(contractId, search, page, signal, { linkedForWorkDispute: true }), [contractId]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    const request = offsetQuery
      ? apiService.getContractTerminationRefund(contractId, controller.signal, offsetQuery)
      : apiService.getContractTerminationRefund(contractId, controller.signal);
    void request.then(result => {
      if (!current()) return;
      setRefund(result);
      setError('');
      setReplaceBalanceCredit(false);
      if (result.receipt) setRecipientAccount('');
    }).catch(failure => {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось загрузить возврат.'));
    }).finally(() => {
      if (current()) setLoadingTargets(false);
    });
    return () => controller.abort();
  }, [attempt, contractId, offsetQuery, owner, revision]);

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
  const isSplit = mode === 'split';
  const refundKopecks = splitAmountInKopecks(refundAmountInput);
  const remainderKopecks = Math.round((offer?.amount ?? 0) * 100) - refundKopecks;
  const validSplit = refundKopecks > 0 && remainderKopecks > 0;
  const refundAmount = refundKopecks / 100;
  const targetsAreCurrent = offsetQuery?.splitRefundAmount === refundAmount;
  const targets = targetsAreCurrent ? offer?.offsetTargets ?? [] : [];
  const target = targets.find(item => item.invoicePaymentId === targetPaymentId);
  const split = isSplit && validSplit && consent && confirmedConsent && !loadingTargets && (remainderMode === 'balance' || target)
    ? {
      refundAmount,
      consentDocumentId: consent.id,
      consentDocumentVersion: consent.version,
      confirmedConsent,
      ...(remainderMode === 'offset' && target ? { targetContractId: target.contractId, targetInvoicePaymentId: target.invoicePaymentId } : {}),
    } : null;
  const details = refund?.detailsRequest;
  const selectedProof = details ? details.confirmation : proof;
  const editDetails = async (confirm: boolean) => {
    if (!owner.isCurrent() || disabled || !offer || detailsAction.current || loadingTargets) return;
    if (confirm && (!proof || !details?.canConfirm || proof.caseId !== details.caseId)) return;
    const controller = new AbortController();
    detailsAction.current = controller;
    const current = () => !controller.signal.aborted && owner.isCurrent() && detailsAction.current === controller;
    setSavingDetails(true);
    try {
      const result = confirm && details && proof
        ? await apiService.confirmRefundDetails(contractId, {
          version: offer.version, taskId: details.taskId, documentId: proof.id, documentVersion: proof.version,
        }, controller.signal)
        : await apiService.requestRefundDetails(contractId, offer.version, controller.signal);
      if (!current()) return;
      setRefund(value => value?.offer?.version === offer.version ? { ...value, detailsRequest: result } : value);
      setProof(undefined);
      setChoosingProof(false);
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось проверить запрос реквизитов. Обновите состояние возврата.'));
    } finally {
      if (current()) {
        detailsAction.current = null;
        setSavingDetails(false);
      }
    }
  };
  const canRequest = Boolean(offer && selectedProof && !savingDetails && offer.bankAccounts.some(item => item.id === moneyAccountId)
    && offer.accountants.some(item => item.id === assigneeId) && recipientName.trim().length >= 4
    && /^[0-9]{20}$/.test(recipientAccount.replace(/\s/g, '')) && (!dueDate || dueDate >= offer.earliestDueDate)
    && (!offer.hasBalanceCredit || replaceBalanceCredit) && (!isSplit || split));
  return (
    <section className="space-y-2 border-t border-slate-200 pt-2" aria-label="Возврат переплаты">
      {error ? <p role="alert">{error}</p> : null}
      {refund ? <p role="status">{refund.message}</p> : !error ? <p role="status">Проверяем переплату…</p> : null}
      {receipt ? <>
        <p>Возврат {money(receipt.amount)} · срок {toRuDate(receipt.dueAtUtc)} · счёт получателя •••• {receipt.recipientAccountTail}</p>
        {receipt.remainderAmount != null ? <p>
          {receipt.remainderIsOffset ? 'Зачёт по другому договору' : 'На баланс клиента'} {money(receipt.remainderAmount)}
          {receipt.remainderPosted ? ' · проведено' : ' · при закрытии договора'}
        </p> : null}
        <a href={'/tasks/' + receipt.taskId} target="_blank" rel="noreferrer" className={action}>Задача возврата №{receipt.taskId}</a>
        {receipt.paymentOrder && <ContractTerminationRefundOrderForm key={receipt.paymentOrder.taskId}
          contractId={contractId} order={receipt.paymentOrder} disabled={disabled} owner={owner}
          debitConfirmed={receipt.debitOperationId != null} onSaved={paymentOrder => setRefund(current =>
            current?.receipt?.paymentOrder?.taskId === paymentOrder.taskId
              ? { ...current, receipt: { ...current.receipt, paymentOrder } }
              : current)} />}
        <p className="select-all whitespace-pre-wrap">Назначение платежа. {receipt.purpose}</p>
        {receipt.finalBalance != null ? <p>Сальдо после возврата {money(receipt.finalBalance)} на {toRuDate(receipt.finalDate)}.</p> : null}
        {receipt.followUpTaskId ? <p>
          <a href={'/tasks/' + receipt.followUpTaskId} target="_blank" rel="noreferrer" className={action}>Задача по итоговому акту</a>
        </p> : null}
        {receipt.debitOperationId != null && (receipt.remainderAmount == null || receipt.remainderPosted && receipt.finalBalance != null)
          ? <>
            <button type="button" className={action} disabled={disabled || downloading}
              onClick={() => void downloadFinal()}>Скачать итоговый акт сверки</button>
            {canReadFinalSignature && receipt.finalBalance === 0 && <ContractTerminationFinalActActions
              contractId={contractId} owner={owner} disabled={disabled} canSend={canSendFinalAct} canRecord={canRecordFinalSignature} />}
          </> : null}
      </> : null}
      {offer && onRequest ? <fieldset disabled={disabled || savingDetails || Boolean(error)} className="grid gap-2">
        <legend>{isSplit ? 'Переплата' : 'К возврату'} {money(offer.amount)}</legend>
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
        {!details && !offer.hasBalanceCredit && !proof ? <div>
          <button type="button" className={action} disabled={loadingTargets}
            onClick={() => void editDetails(false)}>Создать задачу на получение реквизитов</button>
          <p className="text-sm text-slate-600">CRM назначит задачу сотруднику. Письмо клиенту нужно отправить самостоятельно.</p>
        </div> : null}
        {details ? <div className="rounded border border-slate-200 bg-slate-50 p-3">
          <p>Запрос реквизитов № {details.taskId} · дело № {details.caseId} · {details.assignee} · срок {toRuDate(details.dueAtUtc)}</p>
          {details.confirmation ? <p>Реквизиты подтверждены документом «{details.confirmation.fileName}».</p> : <>
            <p className="my-2">{details.letter}</p>
            {details.suggestBalanceCredit ? <p>Прошло пять дней. Зачисление на баланс возможно только с письменного согласия клиента.</p> : null}
            {!details.canConfirm ? <p>Подтвердить документ может исполнитель задачи.</p> : null}
            <button type="button" className={action} onClick={() => {
              setRefund(undefined); setProof(undefined); setAttempt(value => value + 1);
            }}>Проверить подтверждение</button>
          </>}
        </div> : null}
        {proof && !details?.confirmation ? <p>{proof.fileName}</p> : null}
        {!details || details.canConfirm ? <button type="button" className={action + ' justify-self-start'}
          onClick={() => setChoosingProof(value => !value)}>Выбрать документ с реквизитами</button> : null}
        {details?.canConfirm && proof && proof.caseId !== details.caseId
          ? <p role="alert">Выберите документ из дела № {details.caseId}, указанного в задаче.</p> : null}
        {details?.canConfirm && proof && proof.caseId === details.caseId ? <button type="button" className={action + ' justify-self-start'}
          disabled={loadingTargets} onClick={() => void editDetails(true)}>Подтвердить реквизиты по документу</button> : null}
        {choosingProof && (!details || details.canConfirm) ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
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
        {isSplit ? <>
          <label className="grid gap-1">Сумма возврата
            <input className={field} inputMode="decimal" value={refundAmountInput} maxLength={25}
              onChange={event => { setRefundAmountInput(event.target.value); setTargetPaymentId(0); setConfirmedConsent(false); }} />
          </label>
          {refundAmountInput && !validSplit ? <p>Сумма возврата должна быть больше нуля и меньше всей переплаты.</p> : null}
          {validSplit ? <p>Остаток {money(remainderKopecks / 100)}</p> : null}
          <label className="grid gap-1">Что сделать с остатком
            <select className={field} value={remainderMode} onChange={event => {
              setRemainderMode(event.target.value === 'offset' ? 'offset' : 'balance');
              setConfirmedConsent(false);
            }}>
              <option value="balance">Зачислить на баланс клиента</option>
              <option value="offset">Зачесть по другому договору</option>
            </select>
          </label>
          {remainderMode === 'offset' ? <ContractTerminationOffsetPicker targets={targets} selectedId={target?.invoicePaymentId}
            query={targetsAreCurrent ? offsetQuery?.targetSearch : undefined} loading={loadingTargets} disabled={!validSplit}
            hasMore={targetsAreCurrent && offer.hasMoreTargets}
            onSearch={term => { setLoadingTargets(true); setOffsetQuery({ splitRefundAmount: refundAmount, targetSearch: term }); }}
            onSelect={id => { setTargetPaymentId(id); setConfirmedConsent(false); }} /> : null}
          {consent ? <p>{consent.fileName}</p> : null}
          <button type="button" className={action + ' justify-self-start'}
            onClick={() => setChoosingConsent(value => !value)}>Выбрать письменное согласие на остаток</button>
          {choosingConsent ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
            onSelect={item => { setConsent(item); setChoosingConsent(false); setConfirmedConsent(false); }}
            onClose={() => setChoosingConsent(false)} /> : null}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={confirmedConsent} disabled={!consent || !validSplit || remainderMode === 'offset' && !target}
              onChange={event => setConfirmedConsent(event.target.checked)} />
            Клиент письменно согласовал выбранное распоряжение остатком
          </label>
        </> : null}
        <button type="button" className={action + ' justify-self-start'} disabled={!canRequest} onClick={() => {
          if (!selectedProof || !canRequest) return;
          onRequest({
            reconciliationVersionId: offer.reconciliationVersionId,
            signatureExceptionId: offer.signatureExceptionId,
            version: offer.version,
            moneyAccountId,
            assigneeId,
            detailsDocumentId: selectedProof.id,
            detailsDocumentVersion: selectedProof.version,
            recipientName: recipientName.trim(),
            recipientAccount,
            dueDate: dueDate || undefined,
            ...(offer.hasBalanceCredit ? { replaceBalanceCredit } : {}),
            ...(split ? { split } : {}),
          });
        }}>{isSplit ? 'Сохранить разделение переплаты' : 'Назначить возврат бухгалтеру'}</button>
      </fieldset> : null}
      {error || receipt && receipt.finalBalance == null ? <button type="button" className={action} disabled={disabled}
        onClick={() => { setError(''); setRefund(undefined); setAttempt(value => value + 1); }}>Обновить состояние возврата</button> : null}
    </section>
  );
}
