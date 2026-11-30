import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { ApiHttpFailure, apiService } from '../../services/api';
import type { ContractTerminationCheck } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';

export type ContractTerminationDraft = {
  date: string;
  terms: string;
  reason: string;
  financialTerms: string;
};

type Props = {
  contractId: number;
  number: string;
  draft: ContractTerminationDraft;
  requiresReason: boolean;
  canViewInvoices: boolean;
  owner: DocumentDeliveryRead;
  onChange: (draft: ContractTerminationDraft) => void;
  onClose: () => void;
  onSubmit: (draft: ContractTerminationDraft, expectedVersion: string) => Promise<void>;
};

const checkInvoices = async (id: number, signal: AbortSignal) => {
  const data = await apiService.getContractTerminationCheck(id, signal);
  if (!data || typeof data.hasUnpaidInvoices !== 'boolean' || typeof data.version !== 'string'
    || !data.version.trim() || data.version.length > 1024) {
    throw new Error('CRM вернула неполные сведения о счетах договора.');
  }
  const { unpaidInvoiceCount: count, unpaidInvoiceAmount: amount } = data;
  if (count == null && amount == null) return data;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
    || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0
    || data.hasUnpaidInvoices !== (count > 0) || data.hasUnpaidInvoices !== (amount > 0)) {
    throw new Error('CRM вернула неполные сведения о счетах договора.');
  }
  return data;
};

export function ContractTerminationDialog({ contractId, number, draft, requiresReason, canViewInvoices, owner, onChange, onClose, onSubmit }: Props) {
  const { confirm } = useDialog();
  const headingId = useId();
  const container = useRef<HTMLDivElement>(null);
  const submission = useRef<AbortController | null>(null);
  const [summary, setSummary] = useState<ContractTerminationCheck | null>(null);
  const [checkError, setCheckError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [reviewChanged, setReviewChanged] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const close = () => { if (!submission.current) onClose(); };
  const trapFocus = useModalFocusTrap(container, true, close);

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void checkInvoices(contractId, controller.signal).then(result => {
      if (isCurrent()) setSummary(result);
    }).catch(error => {
      if (isCurrent()) setCheckError(canViewInvoices
        ? extractDisplayErrorMessage(error, 'Не удалось проверить счета договора.') : 'Не удалось проверить счета договора.');
    });
    return () => controller.abort();
  }, [canViewInvoices, checkAttempt, contractId, owner]);
  useEffect(() => () => submission.current?.abort(), []);

  const validDraft = draft.date && draft.terms.trim() && (!requiresReason || draft.reason.trim())
    && (!summary?.hasUnpaidInvoices || draft.financialTerms.trim());

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submission.current || !owner.isCurrent() || !summary || !validDraft) return;
    const controller = new AbortController();
    submission.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    const input = {
      date: draft.date, terms: draft.terms.trim(), reason: draft.reason.trim(), financialTerms: draft.financialTerms.trim(),
    };
    setBusy(true);
    setSubmitError('');
    try {
      if (!await confirm({
        title: 'Оформить расторжение договора?',
        description: `Договор №${number} будет расторгнут с ${toRuDate(input.date)}. Условия сохранятся в карточке договора.`,
        confirmLabel: 'Оформить расторжение',
        cancelLabel: 'Вернуться к условиям',
        variant: 'danger',
      }) || !isCurrent()) return;

      await onSubmit(input, summary.version);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiHttpFailure && error.status === 409) {
        setSummary(null);
        setReviewChanged(true);
        setCheckAttempt(value => value + 1);
      } else {
        setSubmitError(canViewInvoices
          ? extractDisplayErrorMessage(error, 'Не удалось оформить расторжение.')
          : 'Не удалось оформить расторжение. Проверьте условия и попробуйте ещё раз.');
      }
    } finally {
      if (submission.current === controller) submission.current = null;
      if (isCurrent()) setBusy(false);
    }
  };

  const shownAmount = canViewInvoices ? summary?.unpaidInvoiceAmount : null;
  const inputClass = 'rounded-lg border border-slate-300 px-3 py-2 text-slate-900';
  return createPortal(
    <div className="fixed inset-0 z-[2300] grid place-items-center bg-slate-950/50 p-3">
      <div ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={headingId}
        onKeyDown={trapFocus} className="max-h-full w-full max-w-2xl overflow-auto rounded-xl bg-white p-4 shadow-xl">
        <h2 id={headingId} className="text-lg font-semibold">Расторжение договора № {number}</h2>
        <form onSubmit={event => void submit(event)} className="mt-3 space-y-3">
          <fieldset disabled={busy} className="space-y-3">
            <label className="grid gap-1 text-sm">Дата расторжения
              <input type="date" required value={draft.date}
                onChange={event => onChange({ ...draft, date: event.target.value })} className={inputClass} />
            </label>
            <label className="grid gap-1 text-sm">Условия расторжения
              <textarea required maxLength={2000} rows={2} value={draft.terms}
                onChange={event => onChange({ ...draft, terms: event.target.value })} className={inputClass} />
            </label>
            <label className="grid gap-1 text-sm">{requiresReason ? 'Причина расторжения' : 'Причина расторжения (необязательно)'}
              <textarea required={requiresReason} maxLength={1000} rows={2} value={draft.reason}
                onChange={event => onChange({ ...draft, reason: event.target.value })} className={inputClass} />
            </label>
            {summary ? (
              <p className={`rounded-lg p-3 text-sm ${summary.hasUnpaidInvoices ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
                {!summary.hasUnpaidInvoices ? 'По договору нет счетов с неоплаченным остатком.'
                  : shownAmount != null ? `Счетов с неоплаченным остатком: ${summary.unpaidInvoiceCount}. Остаток: ${formatCurrencySmart(shownAmount).full}.`
                    : 'По договору есть неоплаченные счета. Заполните финансовые условия.'}
              </p>
            ) : checkError ? (
              <div className="space-y-1 text-sm">
                <p role="alert" className="text-red-700">{checkError}</p>
                <button type="button" className="font-medium text-blue-700 underline" onClick={() => {
                  setCheckError('');
                  setCheckAttempt(value => value + 1);
                }}>Проверить счета ещё раз</button>
              </div>
            ) : <p role="status" className="text-sm text-slate-600">Проверяем счета договора…</p>}
            {reviewChanged ? <p role="alert" className="text-sm text-amber-800">Сверьте обновлённые сведения по договору и подтвердите расторжение ещё раз.</p> : null}
            <label className="grid gap-1 text-sm">{summary?.hasUnpaidInvoices ? 'Финансовые условия' : 'Финансовые условия (необязательно)'}
              <textarea required={summary?.hasUnpaidInvoices} maxLength={2000} rows={2} value={draft.financialTerms}
                onChange={event => onChange({ ...draft, financialTerms: event.target.value })} className={inputClass} />
            </label>
            <p className="text-sm text-slate-600">Финансовые условия сохраняются в договоре. Оплаты и остатки по счетам оформляются отдельно. Отложенные поля можно открыть снова в этой карточке.</p>
          </fieldset>
          {submitError ? <p role="alert" className="text-sm text-red-700">{submitError}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={close} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">Отложить</button>
            <button type="submit" disabled={busy || !summary || !validDraft} className="rounded-lg bg-orange-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {busy ? 'Проверяем расторжение…' : 'Оформить расторжение'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
