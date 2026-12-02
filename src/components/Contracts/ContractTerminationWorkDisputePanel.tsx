import { useCallback, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type {
  ContractTerminationCase, ContractTerminationConfirmation, ContractTerminationWorkDispute,
  ContractTerminationWorkDisputeAction, ContractTerminationWorkDisputeMutation,
} from '../../types';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';

type Props = {
  contractId: number;
  draftId: string;
  draftVersion: string;
  dispute?: ContractTerminationWorkDispute | null;
  canReview: boolean;
  owner: DocumentDeliveryRead;
  disabled: boolean;
  onRefresh: () => void;
  submit: (message: string, action: (signal: AbortSignal) => Promise<ContractTerminationWorkDisputeMutation>) => Promise<void>;
};

const linkStyle = 'font-medium text-blue-700 underline disabled:opacity-50';
const fieldStyle = 'rounded border border-slate-300 px-2 py-1 text-sm';
const deliveryStatuses = {
  Sending: 'Письмо отправляется.',
  Sent: 'Письмо с детализацией отправлено. Дождитесь ответа клиента.',
  Unavailable: 'Письмо не отправлено. После проверки почты можно открыть предпросмотр заново.',
  Uncertain: 'Отправка не подтверждена. Проверьте почту перед дальнейшей перепиской.',
};

export function ContractTerminationWorkDisputePanel({
  contractId, draftId, draftVersion, dispute, canReview, owner, disabled, onRefresh, submit,
}: Props) {
  const [opening, setOpening] = useState(false);
  const [action, setAction] = useState<ContractTerminationWorkDisputeAction>('details');
  const [details, setDetails] = useState('');
  const [choosingCase, setChoosingCase] = useState(false);
  const [selectedCase, setSelectedCase] = useState<ContractTerminationCase>();
  const [showLetter, setShowLetter] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [choosingProof, setChoosingProof] = useState(false);
  const [proof, setProof] = useState<ContractTerminationConfirmation>();
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const caseFilter = choosingProof ? dispute?.caseId : undefined;
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getContractTerminationCases(contractId, search, page, signal, {
      linkedForWorkDispute: true, workDisputeCaseId: caseFilter,
    }), [caseFilter, contractId]);
  const active = dispute && !dispute.resolvedAtUtc ? dispute : undefined;

  if (active) {
    const letter = active.letter;
    return (
      <div className="space-y-2 rounded border border-amber-200 p-2" aria-label="Разногласия по объёму работ">
        <p className="font-semibold text-amber-900">Расторжение приостановлено до урегулирования спора.</p>
        <p className="whitespace-pre-wrap">{active.details}</p>
        <p>{active.caseTitle} · <a href={'/tasks/' + active.taskId} target="_blank" rel="noreferrer" className={linkStyle}>
          Задача №{active.taskId}
        </a></p>
        {active.deliveryState ? <p role="status">{deliveryStatuses[active.deliveryState]}</p> : null}
        {active.action === 'details' && !letter && (!active.deliveryState || active.deliveryState === 'Unavailable'
          || active.deliveryState === 'Sending') ? <div className="space-y-1">
          {!active.deliveryState ? <p>Предпросмотр появится, когда подтверждён расчёт и в карточке контрагента указан email.</p> : null}
          <button type="button" className={linkStyle} disabled={disabled} onClick={onRefresh}>Обновить переписку</button>
        </div> : null}
        {letter ? <div className="space-y-1">
          <button type="button" className={linkStyle} disabled={disabled} aria-expanded={showLetter}
            onClick={() => setShowLetter(value => !value)}>{showLetter ? 'Скрыть письмо' : 'Посмотреть письмо клиенту'}</button>
          {showLetter ? <div className="space-y-1 rounded border border-slate-200 p-2">
            <p>Получатель {letter.recipient}</p>
            <p className="font-medium">{letter.subject}</p>
            <p className="max-h-48 overflow-auto whitespace-pre-wrap">{letter.body}</p>
            <button type="button" className={linkStyle} disabled={disabled}
              onClick={() => void submit('Не удалось отправить детализацию.', signal =>
                apiService.sendContractTerminationWorkDetails(contractId,
                  { draftId, draftVersion, caseId: active.caseId, disputeId: active.id, version: letter.version }, signal))}>
              Отправить детализацию клиенту
            </button>
          </div> : null}
        </div> : null}
        <button type="button" className={linkStyle} disabled={disabled || !canReview} aria-expanded={resolving}
          onClick={() => setResolving(value => !value)}>{resolving ? 'Скрыть решение' : 'Зафиксировать решение'}</button>
        {resolving ? <fieldset disabled={disabled || !canReview} className="space-y-2">
          <label className="grid gap-1">Что согласовали с клиентом
            <textarea className={fieldStyle} rows={2} maxLength={2000} value={note}
              onChange={event => { setNote(event.target.value); setConfirmed(false); }} />
          </label>
          {proof ? <p>{proof.fileName}</p> : null}
          <button type="button" className={linkStyle} onClick={() => setChoosingProof(value => !value)}>
            Выбрать подтверждение клиента
          </button>
          {choosingProof ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} workDisputeProof readCases={readCases}
            onSelect={item => { setProof(item); setConfirmed(false); setChoosingProof(false); }} onClose={() => setChoosingProof(false)} /> : null}
          <label className="flex items-center gap-2">
            <SystemCheckbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            Клиент согласовал актуальный расчёт
          </label>
          <button type="button" className={linkStyle} disabled={!note.trim() || !proof || !confirmed}
            onClick={() => {
              if (!proof) return;
              void submit('Не удалось сохранить решение.', signal =>
                apiService.resolveContractTerminationWorkDispute(contractId, {
                  draftId, draftVersion, disputeId: active.id, documentId: proof.id, documentVersion: proof.version,
                  note: note.trim(), confirmed,
                }, signal));
            }}>Возобновить расторжение</button>
        </fieldset> : null}
      </div>
    );
  }

  return (
    <div className="space-y-2 border-t border-slate-200 pt-2">
      {dispute?.resolvedAtUtc ? <div>
        <p className="font-medium">Спор урегулирован</p>
        <p className="whitespace-pre-wrap">{dispute.resolutionNote}</p>
        {dispute.evidence ? <p>{dispute.evidence.fileName}</p> : null}
      </div> : null}
      {canReview ? <button type="button" className={linkStyle} disabled={disabled} aria-expanded={opening}
        onClick={() => setOpening(value => !value)}>{opening ? 'Скрыть форму' : 'Клиент оспаривает объём работ'}</button> : null}
      {opening && canReview ? <fieldset disabled={disabled} className="space-y-2">
        <label className="grid gap-1">Какие работы оспаривает клиент
          <textarea className={fieldStyle} rows={2} maxLength={2000} value={details} onChange={event => setDetails(event.target.value)} />
        </label>
        <label className="grid gap-1">Как урегулировать спор
          <select className={fieldStyle} value={action} onChange={event => setAction(event.target.value as ContractTerminationWorkDisputeAction)}>
            <option value="details">Подготовить письмо с детализацией</option>
            <option value="meeting">Создать задачу на созвон или встречу</option>
            <option value="manager">Передать руководителю</option>
          </select>
        </label>
        {selectedCase ? <p>{selectedCase.title}</p> : null}
        <button type="button" className={linkStyle} onClick={() => setChoosingCase(value => !value)}>Выбрать дело для спора</button>
        {choosingCase ? <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases}
          onSelectCase={item => { setSelectedCase(item); setChoosingCase(false); }} onClose={() => setChoosingCase(false)} /> : null}
        <button type="button" className={linkStyle} disabled={!details.trim() || !selectedCase}
          onClick={() => {
            if (!selectedCase) return;
            void submit('Не удалось зафиксировать спор.', signal => apiService.recordContractTerminationWorkDispute(contractId, {
              draftId, draftVersion, caseId: selectedCase.id, action, details: details.trim(),
            }, signal));
          }}>Зафиксировать спор</button>
      </fieldset> : null}
    </div>
  );
}
