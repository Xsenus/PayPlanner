import { useEffect, useId, useRef, useState } from 'react';
import { apiService, type PaymentServiceRequest, type PaymentServiceReviewDto } from '../../services/api';
import type { ApprovedPaymentService } from '../../types';
import { createClientRequestId } from '../../utils/clientRequestId';
import { formatReportDateTime } from '../../utils/reportDateFormatting';
import { SystemSelect } from '../ui/SystemSelect';
import { PrintApprovedCorrection } from './PaymentCorrectionPrint';

const labels = {
  pending: 'На согласовании', approved: 'Согласовано', rejected: 'Отклонено', withdrawn: 'Отозвано',
};
type Decision = Exclude<PaymentServiceRequest['status'], 'pending'>;
const secondary = 'min-h-9 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
const primary = 'min-h-9 rounded-md bg-blue-700 px-3 text-sm font-medium text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
const field = 'mt-1 block min-h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500';

interface Props {
  paymentId: number;
  applied?: ApprovedPaymentService | null;
  canEdit: boolean;
  canPrint: boolean;
  timeZoneId?: string | null;
  onApplied: (change: ApprovedPaymentService | null) => void;
}

export function PaymentServiceReview({ paymentId, applied, canEdit, canPrint, timeZoneId, onApplied }: Props) {
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  const posting = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [data, setData] = useState<PaymentServiceReviewDto | null>(null);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const pending = data?.history.find(row => row.status === 'pending');
  const target = data?.options.find(option => String(option.id) === selected);
  const time = (date: string) => formatReportDateTime(date, timeZoneId || 'UTC') + (timeZoneId ? '' : ' UTC');

  useEffect(() => () => active.current?.abort(), [paymentId, canEdit]);

  async function load(query = '', skip = 0, older = false) {
    if (posting.current || !canEdit) return;
    active.current?.abort();
    const read = new AbortController();
    active.current = read;
    setBusy(true);
    setNotice('');
    const before = older ? data?.history[data.history.length - 1]?.revision : undefined;
    try {
      const next = await apiService.getPaymentServiceReview(paymentId, query, read.signal, skip, before);
      if (read.signal.aborted) return;
      if (next.paymentId !== paymentId || (next.applied && next.applied.paymentId !== paymentId)
        || (older && data?.version !== next.version)) throw new Error('Unexpected payment version');
      if (older && data) {
        setData({ ...data, history: [...data.history, ...next.history], moreHistory: next.moreHistory });
      } else {
        if (next.version !== data?.version) setReason('');
        setComment('');
        setSelected('');
        setOffset(skip);
        setData(next);
        if ((next.applied?.revision ?? 0) !== (applied?.revision ?? 0)) onApplied(next.applied);
      }
    } catch {
      if (read.signal.aborted) return;
      setData(null);
      setNotice('Не удалось загрузить заявку. Обновите данные и проверьте права на платёж и счёт.');
    } finally {
      if (!read.signal.aborted) setBusy(false);
    }
  }

  function toggle() {
    if (posting.current) return;
    setOpen(!open);
    setReason('');
    setComment('');
    setSearch('');
    setNotice('');
    setData(null);
    if (!open) void load();
    else {
      active.current?.abort();
      setBusy(false);
      trigger.current?.focus();
    }
  }

  async function save(decision?: Decision) {
    const read = active.current;
    if (!data || busy || !canEdit || posting.current || !read || read.signal.aborted) return;
    posting.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (decision && pending) {
        await apiService.decidePaymentService(paymentId, pending.id, decision, comment.trim() || null);
      } else if (!decision && !pending && target && reason.trim()) {
        const values = { version: data.version, targetServiceId: target.id, targetName: target.name, reason: reason.trim() };
        const key = JSON.stringify(values);
        if (retry.current?.key !== key) retry.current = { key, id: createClientRequestId() };
        await apiService.proposePaymentService(paymentId, { ...values, requestId: retry.current.id });
      } else return;
      if (read.signal.aborted) return;
      retry.current = null;
      setReason('');
      setComment('');
      setSearch('');
      posting.current = false;
      await load();
    } catch {
      if (!read.signal.aborted) setNotice('Результат не подтверждён. Обновите заявку перед повторной отправкой.');
    } finally {
      posting.current = false;
      if (!read.signal.aborted) setBusy(false);
    }
  }

  function historyRow(row: PaymentServiceRequest) {
    return (
      <div key={row.id} className="space-y-1 border-t border-slate-200 pt-2">
        <p className="font-medium text-slate-900">{labels[row.status]} · № {row.revision}</p>
        <p>{row.fromName || 'Не указана'} → {row.targetName}</p>
        <p className="text-xs text-slate-600">Подано {time(row.requestedAt)}{row.decidedAt && ` · Решение ${time(row.decidedAt)}`}</p>
        <p className="whitespace-pre-wrap">Причина — {row.reason}</p>
        {row.decisionComment && <p className="whitespace-pre-wrap">Комментарий — {row.decisionComment}</p>}
      </div>
    );
  }

  return (
    <div className="mt-2 min-w-0 space-y-2 text-left text-sm text-slate-700 [overflow-wrap:anywhere]">
      {applied && (
        <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-2 text-emerald-950">
          <p className="font-semibold">Услуга после согласования — {applied.name}</p>
          <p className="text-xs">Решение № {applied.revision} · {time(applied.decidedAt)}</p>
          {canPrint && <PrintApprovedCorrection paymentId={paymentId} decision={applied} timeZoneId={timeZoneId} />}
        </div>
      )}
      {canEdit && (
        <button type="button" ref={trigger} aria-expanded={open} aria-controls={panel}
          className="min-h-9 rounded text-left font-medium text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-500"
          onClick={toggle} disabled={busy}>
          {open ? 'Свернуть замену услуги' : 'Замена услуги платежа'}
        </button>
      )}
      {canEdit && open && (
        <div id={panel} aria-busy={busy} className="min-w-0 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs text-slate-600">После согласования новая услуга появится в карточке и выгрузках. Исходная запись и сумма платежа сохранятся.</p>
          {notice && <p role="alert" className="text-rose-800">{notice}</p>}
          {busy && <span role="status">Обновляем заявку…</span>}
          {data && (
            <>
              <p>В исходном платеже — <strong>{data.originalName || 'Не указана'}</strong></p>
              {pending ? (
                <>
                  {historyRow(pending)}
                  {pending.waitingForReviewer && <p className="text-amber-900">Заявка ждёт назначения независимого согласующего.</p>}
                  {pending.outdated && <p className="text-amber-900">Данные изменились. Эту заявку нельзя согласовать. Автор может отозвать её и подать новую.</p>}
                  {pending.canReview && (
                    <>
                      <label className="block">Комментарий к замене услуги
                        <textarea className={field} rows={2} maxLength={1000} value={comment} disabled={busy}
                          onChange={event => setComment(event.target.value)} />
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={primary} disabled={busy || pending.outdated}
                          onClick={() => void save('approved')}>Согласовать услугу</button>
                        <button type="button" className={secondary} disabled={busy || !comment.trim()}
                          onClick={() => void save('rejected')}>Отклонить с комментарием</button>
                      </div>
                    </>
                  )}
                  {pending.canWithdraw && <button type="button" className={secondary} disabled={busy}
                    onClick={() => void save('withdrawn')}>Отозвать замену услуги</button>}
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-0 flex-1">Название услуги
                      <input type="search" className={field} value={search} maxLength={200} disabled={busy}
                        onChange={event => { setSearch(event.target.value); setSelected(''); }}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            event.stopPropagation();
                            void load(search);
                          }
                        }} />
                    </label>
                    <button type="button" className={secondary} disabled={busy} onClick={() => void load(search)}>Найти услугу</button>
                  </div>
                  <label className="block">Новая услуга
                    <SystemSelect aria-label="Новая услуга" className={field} value={selected} disabled={busy || !data.options.length}
                      onChange={event => setSelected(event.target.value)}>
                      <option value="">{data.options.length ? 'Выберите услугу' : 'Нет доступных услуг'}</option>
                      {data.options.map(item => <option key={item.id} value={String(item.id)}>{item.name} · {item.unit} · № {item.id}</option>)}
                    </SystemSelect>
                  </label>
                  {(data.moreOptions || offset > 0) && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={secondary} disabled={busy || !offset}
                        onClick={() => void load(search, Math.max(0, offset - 25))}>Предыдущие услуги</button>
                      <button type="button" className={secondary} disabled={busy || !data.moreOptions}
                        onClick={() => void load(search, offset + data.options.length)}>Следующие услуги</button>
                    </div>
                  )}
                  {target && (
                    <>
                      <label className="block">Причина замены услуги
                        <textarea className={field} rows={2} maxLength={1000} value={reason} disabled={busy}
                          onChange={event => setReason(event.target.value)} />
                      </label>
                      <button type="button" className={primary} disabled={busy || !reason.trim()} onClick={() => void save()}>
                        Отправить замену услуги на согласование
                      </button>
                    </>
                  )}
                </>
              )}
              {data.history.some(row => row.status !== 'pending') && (
                <details className="space-y-2">
                  <summary className="cursor-pointer py-1 font-medium">История замены услуги</summary>
                  {data.history.filter(row => row.status !== 'pending').map(historyRow)}
                  {data.moreHistory && <button type="button" disabled={busy} className={secondary}
                    onClick={() => void load(search, offset, true)}>Предыдущие решения</button>}
                </details>
              )}
            </>
          )}
          <button type="button" className="min-h-9 text-blue-700 hover:underline" disabled={busy}
            onClick={() => void load(search)}>Обновить заявку по услуге</button>
        </div>
      )}
    </div>
  );
}
