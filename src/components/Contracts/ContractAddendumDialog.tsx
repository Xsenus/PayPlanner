import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { ApiHttpFailure, apiService, type ContractAttachmentDto } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type AddendumSubmission = Parameters<typeof apiService.createContractAddendum>[1];
export type UnconfirmedAddendum = { submission: AddendumSubmission; error: string };

const rejectedStatuses = new Set([400, 401, 403, 404, 409, 422]);

export function ContractAddendumDialog({ contractId, contractNumber, initialDate, owner, recovery, onUnconfirmed, onClose, onSaved }: {
  contractId: number;
  contractNumber: string;
  initialDate: string;
  owner: DocumentDeliveryRead;
  recovery?: UnconfirmedAddendum;
  onUnconfirmed: (recovery: UnconfirmedAddendum) => void;
  onClose: () => void;
  onSaved: (attachment: ContractAttachmentDto) => void;
}) {
  const heading = useId();
  const container = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [number, setNumber] = useState(recovery?.submission.number ?? '');
  const [date, setDate] = useState(recovery?.submission.date ?? initialDate);
  const [terms, setTerms] = useState(recovery?.submission.terms ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!pending.current) onClose(); };
  const onKeyDown = useModalFocusTrap(container, true, close);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending.current || !owner.isCurrent() || !number.trim() || !date || !terms.trim()) return;
    const submission = recovery?.submission ?? {
      number: number.trim(), date, terms: terms.trim(), requestId: createClientRequestId(),
    };
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await apiService.createContractAddendum(contractId, submission);
      if (!owner.isCurrent()) return;
      if (!(saved?.id > 0) || !(saved.sizeBytes > 0) || !saved.fileName?.trim()) {
        throw new Error('CRM не подтвердила сохранение проекта.');
      }
      onSaved(saved);
    } catch (cause) {
      if (!owner.isCurrent()) return;
      const message = extractDisplayErrorMessage(cause, 'Не удалось сохранить проект дополнительного соглашения.');
      if (!recovery && cause instanceof ApiHttpFailure && rejectedStatuses.has(cause.status)) {
        setError(message);
      } else {
        onUnconfirmed({ submission, error: message });
      }
    } finally {
      pending.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  };

  const inputClass = 'w-full rounded border border-slate-300 px-3 py-2';
  return createPortal(
    <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/50 p-4">
      <div ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={heading} onKeyDown={onKeyDown}
        className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <h2 id={heading} className="text-lg font-semibold">Дополнительное соглашение</h2>
        <p className="mt-1 text-sm text-slate-600">К договору № {contractNumber}. Проект Word сохранится во вложениях. Условия действующего договора останутся прежними.</p>
        <form className="mt-3 space-y-3" onSubmit={event => void submit(event)}>
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">Номер соглашения
              <input className={inputClass} required readOnly={Boolean(recovery)} maxLength={50} value={recovery?.submission.number ?? number} onChange={event => setNumber(event.target.value)} />
            </label>
            <label className="grid gap-1 text-sm">Дата соглашения
              <input className={inputClass} required readOnly={Boolean(recovery)} type="date" value={recovery?.submission.date ?? date} onChange={event => setDate(event.target.value)} />
            </label>
            <label className="grid gap-1 text-sm sm:col-span-2">Условия соглашения
              <textarea className={inputClass} required readOnly={Boolean(recovery)} maxLength={10000} rows={6} value={recovery?.submission.terms ?? terms} onChange={event => setTerms(event.target.value)} />
            </label>
          </fieldset>
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          {recovery && !busy && (
            <p role="alert" className="text-sm text-amber-800">
              Сохранение проекта пока не подтверждено. {recovery.error} Чтобы получить итог, повторите сохранение исходного проекта.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={close} className="rounded border px-3 py-2 disabled:opacity-60">{recovery ? 'Закрыть' : 'Отмена'}</button>
            <button type="submit" disabled={busy || !number.trim() || !date || !terms.trim()}
              className="rounded bg-indigo-600 px-3 py-2 text-white disabled:opacity-60">
              {busy ? 'Сохранение…' : recovery ? 'Повторить сохранение' : 'Сохранить проект'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
