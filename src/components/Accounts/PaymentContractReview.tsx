import { useEffect, useId, useRef, useState } from 'react';
import { apiService, type InvoiceDocumentLink, type PaymentContractRequest, type PaymentContractReviewDto } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatReportDateTime } from '../../utils/reportDateFormatting';
import { SystemSelect } from '../ui/SystemSelect';

type Decision = Exclude<PaymentContractRequest['status'], 'pending'>;
const statusText = {
  pending: 'На согласовании', rejected: 'Заявка отклонена', approved: 'Замена согласована', withdrawn: 'Заявка отозвана',
};
const secondary = 'min-h-9 rounded-md border border-slate-300 bg-white px-3 font-medium text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
const primary = 'min-h-9 rounded-md bg-blue-700 px-3 font-medium text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
const field = 'mt-1 block min-h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500';

interface Props {
  invoiceId: number;
  paymentId: number;
  timeZoneId?: string | null;
  onApproved: (decision: NonNullable<InvoiceDocumentLink['approvedContractChange']>) => void;
}

export function PaymentContractReview({ invoiceId, paymentId, timeZoneId, onApproved }: Props) {
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const read = useRef<AbortController | null>(null);
  const posting = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [notice, setNotice] = useState('');
  const [data, setData] = useState<PaymentContractReviewDto | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const latest = data?.latest;
  const target = data?.options.find(option => String(option.id) === selected);
  const canPropose = !latest || latest.status === 'rejected' || latest.status === 'withdrawn';

  useEffect(() => () => read.current?.abort(), []);

  async function refresh(query: string) {
    if (posting.current) return;
    read.current?.abort();
    const current = new AbortController();
    read.current = current;
    setBusy('read');
    setNotice('');
    setSelected('');
    setComment('');
    try {
      const result = await apiService.getPaymentContractReview(invoiceId, paymentId, query, current.signal);
      if (current.signal.aborted) return;
      if (data && result.sourceVersion !== data.sourceVersion) setReason('');
      const approved = result.latest;
      if (approved?.status === 'approved' && approved.decidedAt) {
        onApproved({ fromNumber: approved.fromNumber, toNumber: approved.toNumber, decidedAt: approved.decidedAt, outdated: approved.outdated });
      }
      setData(result);
    } catch {
      if (current.signal.aborted) return;
      setData(null);
      setNotice('Не удалось открыть заявку. Проверьте доступ к счёту, платежу и договорам.');
    } finally {
      if (!current.signal.aborted) setBusy(null);
    }
  }

  function toggle() {
    if (posting.current) return;
    if (!open) {
      setOpen(true);
      void refresh('');
      return;
    }
    read.current?.abort();
    setOpen(false);
    setData(null);
    setReason('');
    setSearch('');
    retry.current = null;
  }

  async function save(decision?: Decision) {
    if (!data || busy || posting.current || (!decision && (!target || !reason.trim()))) return;
    const current = read.current;
    posting.current = true;
    setBusy('save');
    setNotice('');
    try {
      let saved: PaymentContractRequest;
      if (decision && latest?.status === 'pending') {
        saved = await apiService.decidePaymentContract(invoiceId, paymentId, latest.id, decision, comment.trim() || null);
      } else if (!decision && target && canPropose) {
        const values = { sourceVersion: data.sourceVersion, targetContractId: target.id, targetVersion: target.version, reason: reason.trim() };
        const key = JSON.stringify(values);
        if (retry.current?.key !== key) retry.current = { key, id: createClientRequestId() };
        saved = await apiService.proposePaymentContract(invoiceId, paymentId, { ...values, requestId: retry.current.id });
      } else return;
      if (current?.signal.aborted) return;
      retry.current = null;
      if (saved.status === 'approved' && saved.decidedAt) {
        onApproved({ fromNumber: saved.fromNumber, toNumber: saved.toNumber, decidedAt: saved.decidedAt, outdated: saved.outdated });
      }
      setData({ ...data, latest: saved, options: [], moreOptions: false });
      setSelected('');
      setReason('');
      setSearch('');
      setComment('');
      trigger.current?.focus();
    } catch {
      if (!current?.signal.aborted) setNotice('Не удалось подтвердить результат. Обновите данные и проверьте статус заявки.');
    } finally {
      posting.current = false;
      if (!current?.signal.aborted) setBusy(null);
    }
  }

  return (
    <div className="min-w-0">
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={panel} aria-disabled={busy === 'save'}
        onClick={toggle} className="min-h-9 rounded text-left font-medium text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-500">
        {open ? 'Свернуть заявку' : 'Замена договора платежа'}
      </button>
      {open && (
        <div id={panel} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" aria-busy={!!busy}>
          <p className="text-xs text-slate-600">Согласование фиксирует решение. Платёж, суммы и отчёты остаются без изменений.</p>
          {busy && <p role="status">{busy === 'read' ? 'Загружаем данные…' : 'Сохраняем заявку…'}</p>}
          {notice && <p role="alert" className="text-rose-800">{notice}</p>}
          {data && (
            <>
              <p className="font-medium text-slate-900">
                {formatCurrencySmart(data.paidAmount).full} · {data.fromNumber ? `Договор № ${data.fromNumber}` : 'Без договора'}
              </p>
              {latest && (
                <div role="status" className="space-y-1">
                  <p className="font-semibold text-slate-900">
                    {latest.outdated && latest.status === 'approved' ? 'История согласования' : statusText[latest.status]}
                  </p>
                  <p>{latest.fromNumber ? `№ ${latest.fromNumber}` : 'Без договора'} → № {latest.toNumber}</p>
                  <p className="text-xs text-slate-600">
                    Заявка от <time dateTime={latest.requestedAt}>{formatReportDateTime(latest.requestedAt, timeZoneId ?? 'UTC')}</time>{!timeZoneId && ' UTC'}
                    {latest.decidedAt && <> · Решение от <time dateTime={latest.decidedAt}>{formatReportDateTime(latest.decidedAt, timeZoneId ?? 'UTC')}</time>{!timeZoneId && ' UTC'}</>}
                  </p>
                  <p className="whitespace-pre-wrap">Причина — {latest.reason}</p>
                  {latest.decisionComment && <p className="whitespace-pre-wrap">Комментарий — {latest.decisionComment}</p>}
                  {latest.waitingForReviewer && <p className="text-amber-900">Нет независимого согласующего. Заявка ждёт назначения.</p>}
                  {latest.outdated && <p className="text-amber-900">{latest.status === 'pending'
                    ? 'Данные изменились. Для согласования нужна новая заявка.'
                    : 'После отправки заявки данные изменились. Сверьте документы.'}</p>}
                </div>
              )}
              {canPropose && (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-0 flex-1">Номер договора
                      <input type="search" maxLength={100} className={field} value={search} disabled={!!busy}
                        onChange={event => { setSearch(event.target.value); setSelected(''); }}
                        onKeyDown={event => {
                          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                          event.preventDefault();
                          event.stopPropagation();
                          void refresh(search);
                        }} />
                    </label>
                    <button type="button" className={secondary} disabled={!!busy} onClick={() => void refresh(search)}>Найти</button>
                  </div>
                  {data.options.length > 0 ? (
                    <label className="block">Новый договор
                      <SystemSelect aria-label="Новый договор" className={field} value={selected} disabled={!!busy}
                        onChange={event => setSelected(event.target.value)}>
                        <option value="">Выберите договор</option>
                        {data.options.map(option => (
                          <option key={option.id} value={option.id}>№ {option.number} от {option.date.slice(0, 10).split('-').reverse().join('.')}</option>
                        ))}
                      </SystemSelect>
                    </label>
                  ) : <p className="text-xs text-slate-600">Укажите номер или нажмите «Найти» для загрузки доступных договоров.</p>}
                  {data.moreOptions && <p className="text-xs text-slate-600">Показаны первые 25 договоров. Уточните номер.</p>}
                  {target && (
                    <>
                      <label className="block">Причина замены
                        <textarea className={field} rows={2} maxLength={1000} value={reason} disabled={!!busy}
                          onChange={event => setReason(event.target.value)} />
                      </label>
                      <button type="button" className={primary} disabled={!!busy || !reason.trim()} onClick={() => void save()}>
                        Передать на согласование
                      </button>
                    </>
                  )}
                </>
              )}
              {latest?.status === 'pending' && latest.canReview && (
                <>
                  <label className="block">Комментарий для автора
                    <textarea className={field} rows={2} maxLength={1000} value={comment} disabled={!!busy}
                      onChange={event => setComment(event.target.value)} placeholder="Обязателен при отклонении" />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={primary} disabled={!!busy || latest.outdated}
                      onClick={() => void save('approved')}>Согласовать</button>
                    <button type="button" className={secondary} disabled={!!busy || !comment.trim()}
                      onClick={() => void save('rejected')}>Отклонить</button>
                  </div>
                </>
              )}
              {latest?.status === 'pending' && latest.canWithdraw && (
                <button type="button" className={secondary} disabled={!!busy} onClick={() => void save('withdrawn')}>Отозвать заявку</button>
              )}
            </>
          )}
          <button type="button" className="block min-h-9 text-blue-700 hover:underline disabled:opacity-50"
            disabled={!!busy} onClick={() => void refresh(search)}>Обновить данные заявки</button>
        </div>
      )}
    </div>
  );
}
