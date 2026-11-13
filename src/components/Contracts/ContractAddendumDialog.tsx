import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService, type ContractAttachmentDto } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

export function ContractAddendumDialog({ contractId, contractNumber, initialDate, owner, onClose, onSaved }: {
  contractId: number;
  contractNumber: string;
  initialDate: string;
  owner: DocumentDeliveryRead;
  onClose: () => void;
  onSaved: (attachment: ContractAttachmentDto) => void;
}) {
  const heading = useId();
  const container = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const attempt = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(initialDate);
  const [terms, setTerms] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!pending.current) onClose(); };
  const onKeyDown = useModalFocusTrap(container, true, close);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending.current || !owner.isCurrent() || !number.trim() || !date || !terms.trim()) return;
    const data = { number: number.trim(), date, terms: terms.trim() };
    const fingerprint = JSON.stringify(data);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, requestId: createClientRequestId() };
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await apiService.createContractAddendum(contractId, { ...data, requestId: attempt.current.requestId });
      if (!owner.isCurrent()) return;
      if (!(saved.id > 0) || !(saved.sizeBytes > 0) || !saved.fileName?.trim()) {
        throw new Error('CRM не подтвердила сохранение проекта.');
      }
      onSaved(saved);
    } catch (cause) {
      if (owner.isCurrent()) setError(extractDisplayErrorMessage(cause, 'Не удалось сохранить проект дополнительного соглашения.'));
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
              <input className={inputClass} required maxLength={50} value={number} onChange={event => setNumber(event.target.value)} />
            </label>
            <label className="grid gap-1 text-sm">Дата соглашения
              <input className={inputClass} required type="date" value={date} onChange={event => setDate(event.target.value)} />
            </label>
            <label className="grid gap-1 text-sm sm:col-span-2">Условия соглашения
              <textarea className={inputClass} required maxLength={10000} rows={6} value={terms} onChange={event => setTerms(event.target.value)} />
            </label>
          </fieldset>
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={close} className="rounded border px-3 py-2 disabled:opacity-60">Отмена</button>
            <button type="submit" disabled={busy || !number.trim() || !date || !terms.trim()}
              className="rounded bg-indigo-600 px-3 py-2 text-white disabled:opacity-60">{busy ? 'Сохранение…' : 'Сохранить проект'}</button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
