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
  mode?: 'balance' | 'offset';
  onPrepare?: (request: Omit<RequestContractTerminationBalanceCredit, 'draftId' | 'draftVersion'>) => void;
};

const action = 'font-medium text-blue-700 underline disabled:opacity-50';

export function ContractTerminationBalanceCreditPanel({ contractId, owner, revision, disabled, mode = 'balance', onPrepare }: Props) {
  const [state, setState] = useState<ContractTerminationBalanceCredit>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choosingProof, setChoosingProof] = useState(false);
  const [consent, setConsent] = useState<ContractTerminationConfirmation>();
  const [confirmed, setConfirmed] = useState(false);
  const [assigneeId, setAssigneeId] = useState(0);
  const [targetInvoicePaymentId, setTargetInvoicePaymentId] = useState(0);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationCases(contractId, search, page, signal, { linkedForWorkDispute: true }), [contractId]);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    const request = mode === 'offset'
      ? apiService.getContractTerminationBalanceCredit(contractId, controller.signal, query)
      : apiService.getContractTerminationBalanceCredit(contractId, controller.signal);
    void request.then(result => {
      if (!current()) return;
      setState(result);
      setError('');
      setConsent(previous => previous ?? result.receipt?.consent ?? undefined);
      setAssigneeId(previous => previous || (result.receipt?.assigneeId ?? 0));
      setTargetInvoicePaymentId(previous => previous || (result.receipt?.targetInvoicePaymentId ?? 0));
    }).catch(failure => {
      if (!current()) return;
      setState(undefined);
      setError(extractDisplayErrorMessage(failure, 'Не удалось загрузить зачисление переплаты.'));
    }).finally(() => {
      if (current()) setLoading(false);
    });
    return () => controller.abort();
  }, [attempt, contractId, mode, owner, query, revision]);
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
  const isOffset = mode === 'offset';
  const target = offer?.offsetTargets?.find(item => item.invoicePaymentId === targetInvoicePaymentId);
  const allowedAssignee = offer?.accountants.some(item => item.id === assigneeId);
  const canPrepare = Boolean(!loading && consent && confirmed && allowedAssignee && (!isOffset || target));
  return (
    <section className="space-y-2 border-t border-slate-200 pt-2"
      aria-label={isOffset ? 'Зачёт переплаты по другому договору' : 'Распоряжение переплатой'}>
      {error ? <p role="alert">{error}</p> : null}
      {state ? <p role="status">{state.message}</p> : !error ? <p role="status">Проверяем переплату…</p> : null}
      {receipt?.balanceTransactionId ? <>
        <p>{formatCurrencySmart(receipt.amount).full}</p>
        {receipt.targetContractId ? <p>Переплата зачтена по выбранному счёту.</p> : null}
        {receipt.consent ? <p>Согласие клиента · {receipt.consent.fileName}</p> : null}
        {receipt.followUpTaskId ? <p><a href={'/tasks/' + receipt.followUpTaskId} target="_blank" rel="noreferrer" className={action}>
          Задача по итоговому акту
        </a></p> : null}
        <button type="button" className={action} disabled={disabled || downloading}
          onClick={() => void downloadFinal()}>Скачать итоговый акт сверки</button>
      </> : null}
      {offer && onPrepare ? <fieldset disabled={disabled} className="grid gap-2">
        <legend>{isOffset ? 'К зачёту' : 'К зачислению'} {formatCurrencySmart(offer.amount).full}</legend>
        {isOffset ? <>
          <label className="grid gap-1">Номер договора или счёта
            <input className="rounded border border-slate-300 px-2 py-1" value={search} maxLength={120}
              onChange={event => setSearch(event.target.value)} onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (loading || query === search.trim()) return;
                setLoading(true);
                setQuery(search.trim());
              }} />
          </label>
          <button type="button" className={action + ' justify-self-start'} disabled={loading || query === search.trim()}
            onClick={() => { setLoading(true); setQuery(search.trim()); }}>Найти договор или счёт</button>
          <label className="grid gap-1">Счёт по другому договору
            <select className="rounded border border-slate-300 px-2 py-1" value={target?.invoicePaymentId ?? ''}
              disabled={loading} onChange={event => { setTargetInvoicePaymentId(Number(event.target.value)); setConfirmed(false); }}>
              <option value="">Выберите счёт</option>
              {offer.offsetTargets?.map(item => <option key={item.invoicePaymentId} value={item.invoicePaymentId}>
                Договор № {item.contractNumber}, счёт № {item.invoiceNumber}, остаток {formatCurrencySmart(item.outstanding).full}
              </option>)}
            </select>
          </label>
          {loading ? <p role="status">Ищем счета…</p> : !offer.offsetTargets?.length ? <p>Подходящих счетов пока нет.</p> : null}
          {offer.hasMoreTargets ? <p>Уточните номер, чтобы найти счёт в длинном списке.</p> : null}
        </> : null}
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
          <input type="checkbox" checked={confirmed} disabled={!consent || isOffset && !target}
            onChange={event => setConfirmed(event.target.checked)} />
          {isOffset ? 'Клиент письменно согласовал зачёт этой суммы по выбранному договору'
            : 'Клиент письменно согласовал зачисление этой суммы на баланс'}
        </label>
        <button type="button" className={action + ' justify-self-start'} disabled={!canPrepare}
          onClick={() => {
            if (!consent || !canPrepare) return;
            onPrepare({
              reconciliationVersionId: offer.reconciliationVersionId,
              signatureExceptionId: offer.signatureExceptionId,
              version: offer.version,
              consentDocumentId: consent.id,
              consentDocumentVersion: consent.version,
              assigneeId,
              confirmedConsent: confirmed,
              ...(isOffset && target ? { targetContractId: target.contractId, targetInvoicePaymentId: target.invoicePaymentId } : {}),
            });
          }}>{isOffset ? 'Сохранить зачёт при закрытии договора' : 'Сохранить зачисление при закрытии договора'}</button>
      </fieldset> : null}
      {error && !state ? <button type="button" className={action} disabled={disabled}
        onClick={() => { setError(''); setAttempt(value => value + 1); }}>Повторить загрузку</button> : null}
    </section>
  );
}
