import { useEffect, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationCase, ContractTerminationConfirmationPreview } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';

type Props = {
  contractId: number;
  date: string;
  owner: DocumentDeliveryRead;
  busy: boolean;
  onSend: (preview: ContractTerminationConfirmationPreview) => void;
  onClose: () => void;
};

export function ContractTerminationRequestPanel({ contractId, date, owner, busy, onSend, onClose }: Props) {
  const [selected, setSelected] = useState<ContractTerminationCase>();
  const [preview, setPreview] = useState<{ date: string; letter: ContractTerminationConfirmationPreview }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const caseId = selected?.id;

  useEffect(() => {
    if (!caseId || !date) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationConfirmationPreview(contractId, caseId, date, controller.signal).then(letter => {
      if (current()) setPreview({ date, letter });
    }).catch(error => {
      if (current()) setError(extractDisplayErrorMessage(error, 'Не удалось подготовить письмо.'));
    });
    return () => controller.abort();
  }, [attempt, caseId, contractId, date, owner]);

  if (!selected) return <ContractTerminationEvidencePicker contractId={contractId} owner={owner}
    onSelectCase={item => { setSelected(item); setError(''); setPreview(undefined); }} onClose={onClose} />;

  const letter = preview?.date === date && preview.letter.caseId === selected.id ? preview.letter : undefined;
  return (
    <div className="space-y-2 border-t border-slate-200 pt-2">
      <p>Дело «{selected.title}»</p>
      {letter ? (
        <div className="space-y-1 rounded border border-slate-200 bg-slate-50 p-2">
          <p><span className="font-medium">Кому</span> {letter.recipient}</p>
          <p><span className="font-medium">Тема</span> {letter.subject}</p>
          <p className="whitespace-pre-line break-words">{letter.body}</p>
        </div>
      ) : !error && date ? <p role="status">Подготавливаем письмо…</p> : null}
      {!date ? <p>Укажите дату расторжения.</p> : null}
      {error ? (
        <div>
          <p role="alert" className="text-red-700">{error}</p>
          <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>Обновить письмо</button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="rounded-lg bg-blue-700 px-3 py-1.5 font-medium text-white disabled:opacity-50"
          disabled={!letter || busy} onClick={() => { if (letter && owner.isCurrent()) onSend(letter); }}>
          {busy ? 'Отправляем…' : 'Отправить письмо и поставить на паузу'}
        </button>
        <button type="button" disabled={busy} onClick={() => setSelected(undefined)}>Выбрать другое дело</button>
        <button type="button" disabled={busy} onClick={onClose}>Закрыть запрос</button>
      </div>
    </div>
  );
}
