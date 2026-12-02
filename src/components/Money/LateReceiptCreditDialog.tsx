import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService } from '../../services/api';
import type { MoneyOperation } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { SystemSelect } from '../ui/SystemSelect';

type Evidence = Awaited<ReturnType<typeof apiService.getLateReceiptCreditEvidence>>;

export function LateReceiptCreditDialog({
  receipt, onCancel, onCredited,
}: {
  receipt: MoneyOperation;
  onCancel: () => void;
  onCredited: (alreadyCredited: boolean) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const readRef = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [documentId, setDocumentId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const cancel = () => { if (!submitting.current) onCancel(); };
  const onKeyDown = useModalFocusTrap(formRef, true, cancel);
  const selectedDocument = evidence?.documents.find(item => String(item.id) === documentId);

  useEffect(() => {
    const read = new AbortController();
    readRef.current = read;
    void apiService.getLateReceiptCreditEvidence(receipt.id, read.signal)
      .then(result => { if (!read.signal.aborted) setEvidence(result); })
      .catch(failure => {
        if (!read.signal.aborted) setError(extractDisplayErrorMessage(failure, 'Не удалось получить документы дела.'));
      });
    return () => { read.abort(); readRef.current = null; };
  }, [receipt.id]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const read = readRef.current;
    if (!selectedDocument || !confirmed || submitting.current || !read || read.signal.aborted) return;
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      const result = await apiService.creditLateReceipt(receipt.id, {
        consentDocumentId: selectedDocument.id, consentVersion: selectedDocument.version, confirmedConsent: true,
      });
      if (!read.signal.aborted) onCredited(result.alreadyCredited);
    } catch (failure) {
      if (!read.signal.aborted) setError(extractDisplayErrorMessage(failure, 'Не удалось зачислить поступление.'));
    } finally {
      submitting.current = false;
      if (!read.signal.aborted) setSaving(false);
    }
  };

  const download = async () => {
    const read = readRef.current;
    if (!selectedDocument || !evidence || !read || read.signal.aborted) return;
    try {
      const result = await apiService.downloadCaseDocument(evidence.caseId, selectedDocument.id, { signal: read.signal });
      if (!read.signal.aborted) downloadBlob(result.blob, result.fileName || selectedDocument.fileName);
    } catch (failure) {
      if (!read.signal.aborted) setError(extractDisplayErrorMessage(failure, 'Не удалось открыть документ.'));
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[2200] flex items-center justify-center bg-slate-900/40 p-4">
      <form ref={formRef} role="dialog" aria-modal="true" aria-label="Зачислить на баланс"
        onSubmit={submit} onKeyDown={onKeyDown} className="w-full max-w-lg space-y-3 rounded-xl bg-white p-4 shadow-xl">
        <h2 className="text-lg font-semibold">Зачислить на баланс</h2>
        <p className="text-sm text-slate-600">
          Поступление № {receipt.id} на {receipt.amount.toLocaleString('ru-RU', { style: 'currency', currency: 'RUB' })}.
          Сумму можно будет использовать в счетах той же компании.
        </p>
        {!evidence && !error && <p role="status" className="text-sm">Загружаются документы дела…</p>}
        {evidence && evidence.documents.length === 0 && <p className="text-sm">Добавьте письменное согласие в документы дела № {evidence.caseId}.</p>}
        {!!evidence?.documents.length && (
          <>
            <SystemSelect aria-label="Документ согласия" value={documentId} disabled={saving}
              onChange={event => { setDocumentId(event.target.value); setConfirmed(false); }}>
              <option value="">Выберите документ согласия</option>
              {evidence.documents.map(item => <option key={item.id} value={item.id}>{item.fileName} (версия {item.version})</option>)}
            </SystemSelect>
            {selectedDocument && (
              <button type="button" onClick={() => void download()} className="block text-sm text-blue-700 hover:underline">
                Скачать выбранный документ
              </button>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirmed} disabled={!selectedDocument || saving} onChange={event => setConfirmed(event.target.checked)} />
              Клиент письменно согласился зачислить эту сумму на баланс.
            </label>
          </>
        )}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={cancel} disabled={saving} className="rounded-md border px-3 py-2 text-sm">Отмена</button>
          <button type="submit" disabled={!selectedDocument || !confirmed || saving}
            className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50">Зачислить</button>
        </div>
      </form>
    </div>, document.body,
  );
}
