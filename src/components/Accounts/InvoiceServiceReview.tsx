import { useId, useLayoutEffect, useRef, useState } from 'react';
import { apiService, type InvoiceServiceChangeDto } from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import type { Invoice, ServiceDictionaryItem } from '../../types';
import { createClientRequestId } from '../../utils/clientRequestId';
import { formatCurrencySmart } from '../../utils/formatters';
import { SystemSelect } from '../ui/SystemSelect';

type Decision = 'approve' | 'reject' | 'withdraw';
const statuses = {
  pending: 'На согласовании', approved: 'Замена согласована', rejected: 'Заявка отклонена', withdrawn: 'Заявка отозвана',
};
const field = 'mt-1 block min-h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900';
const button = 'min-h-9 rounded-md border border-slate-300 bg-white px-3 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50';
const primary = 'min-h-9 rounded-md bg-blue-700 px-3 font-medium text-white hover:bg-blue-800 disabled:opacity-50';

interface Props {
  invoice: Invoice;
  services: ServiceDictionaryItem[];
  disabled: boolean;
  onApproved: () => Promise<void> | void;
}

export function InvoiceServiceReview({ invoice, services, disabled, onApproved }: Props) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [lineId, setLineId] = useState(0);
  const [data, setData] = useState<InvoiceServiceChangeDto | null>(null);
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<'read' | 'write' | null>(null);
  const [error, setError] = useState('');
  const current = useRef<AbortController | null>(null);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const [session] = useState(captureAuthSessionIdentity);
  const lines = invoice.lineItems ?? [];
  const linked = new Set((invoice.acts ?? []).flatMap(act => (act.lineItems ?? [])
    .filter(row => row.invoiceLineItemId && row.sourceKey === `db:${row.invoiceLineItemId}`)
    .map(row => row.invoiceLineItemId)));
  const counts = new Map<number, number>();
  for (const line of lines) if (line.id) counts.set(line.id, (counts.get(line.id) ?? 0) + 1);
  const choices = lines.flatMap((item, index) => item.id && linked.has(item.id) && item.sourceKey === `db:${item.id}`
    && counts.get(item.id) === 1 ? [{ id: item.id, number: index + 1, name: item.name }] : []);
  const request = data?.request;
  const pending = request?.status === 'pending';
  const available = services.filter(service => service.isActive && service.unit === data?.unit);
  const target = available.find(service => String(service.id) === selected);
  const targetName = selected ? target?.name ?? '' : name.trim();
  const canRequest = targetName.length > 0 && reason.trim().length > 0
    && (targetName !== data?.name || (target?.id ?? null) !== data?.serviceId);
  const blocked = disabled || busy !== null;

  useLayoutEffect(() => () => current.current?.abort(), []);
  if (!choices.length || !isAuthSessionIdentityCurrent(session)) return null;

  function reset() {
    current.current?.abort();
    setName(''); setSelected(''); setReason(''); setComment(''); setData(null); setError(''); setBusy(null);
  }

  async function preview(id: number) {
    if (disabled || busy === 'write' || !isAuthSessionIdentityCurrent(session)) return;
    reset();
    setLineId(id);
    if (!id) return;
    const read = new AbortController();
    current.current = read;
    setBusy('read');
    try {
      const result = await apiService.getServiceChange(invoice.id, id, read.signal);
      if (read.signal.aborted || !isAuthSessionIdentityCurrent(session)) return;
      if (result.invoicePaymentId !== invoice.id || result.lineId !== id) throw new Error();
      setData(result);
    } catch {
      if (!read.signal.aborted && isAuthSessionIdentityCurrent(session))
        setError('Не удалось сверить услугу и все связанные акты. Проверьте доступ и обновите данные.');
    } finally {
      if (!read.signal.aborted && isAuthSessionIdentityCurrent(session)) setBusy(null);
    }
  }

  async function submit(decision?: Decision) {
    if (!data || blocked || !isAuthSessionIdentityCurrent(session) || data.lineId !== lineId
      || data.invoicePaymentId !== invoice.id || (decision ? !pending : pending || !data.eligible || !canRequest)) return;
    const write = new AbortController();
    current.current?.abort();
    current.current = write;
    setBusy('write'); setError('');
    try {
      let result: InvoiceServiceChangeDto;
      if (decision && request) {
        result = await apiService.decideServiceChange(invoice.id, lineId, request.id, decision, comment.trim() || null);
      } else {
        const input = { sourceVersion: data.sourceVersion, targetName, targetServiceId: target?.id ?? null, reason: reason.trim() };
        const key = JSON.stringify([invoice.id, lineId, input]);
        if (retry.current?.key !== key) retry.current = { key, id: createClientRequestId() };
        result = await apiService.proposeServiceChange(invoice.id, lineId, { ...input, requestId: retry.current.id });
      }
      if (write.signal.aborted || !isAuthSessionIdentityCurrent(session)) return;
      if (result.lineId !== lineId || result.invoicePaymentId !== invoice.id
        || result.request?.id !== (decision ? request?.id : retry.current?.id)) throw new Error();
      retry.current = null;
      setData(result); setName(''); setSelected(''); setReason(''); setComment('');
      if (result.request?.status === 'approved') {
        try { await onApproved(); } catch {
          if (!write.signal.aborted && isAuthSessionIdentityCurrent(session))
            setError('Замена согласована. Откройте счёт заново, чтобы увидеть обновлённые позиции.');
        }
      }
    } catch {
      if (!write.signal.aborted && isAuthSessionIdentityCurrent(session))
        setError('Не удалось подтвердить результат. Обновите данные перед повторной отправкой.');
    } finally {
      if (!write.signal.aborted && isAuthSessionIdentityCurrent(session)) setBusy(null);
    }
  }

  return (
    <section className="mb-3 min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800 [overflow-wrap:anywhere]">
      <button type="button" aria-expanded={open} aria-controls={panel} disabled={busy === 'write'}
        className="min-h-8 text-left font-medium text-blue-700 hover:underline"
        onClick={() => { reset(); setLineId(0); setOpen(!open); }}>
        {open ? 'Свернуть замену услуги' : 'Замена услуги в счёте и актах'}
      </button>
      {open && (
        <div id={panel} className="mt-2 space-y-3">
          <p>Выберите сохранённую позицию. После согласования изменится услуга во всех связанных черновиках. Количество, цена и НДС сохранятся.</p>
          {disabled && <p role="status">Дождитесь загрузки и завершите редактирование счёта.</p>}
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-auto">Позиция счёта
              <SystemSelect aria-label="Позиция счёта" className={field} value={lineId || ''}
                disabled={disabled || busy === 'write'} onChange={event => void preview(Number(event.target.value))}>
                <option value="">Выберите позицию</option>
                {choices.map(item => <option key={item.id} value={item.id}>{item.number}. {item.name}</option>)}
              </SystemSelect>
            </label>
            {lineId > 0 && <button type="button" className={button} disabled={blocked} onClick={() => void preview(lineId)}>Обновить данные</button>}
          </div>
          {busy && <p role="status">{busy === 'read' ? 'Сверяем акты…' : 'Сохраняем решение…'}</p>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          {data && (
            <>
              <div className="rounded-md border border-slate-200 bg-white p-3">
                <p className="font-semibold">{data.name} · {data.quantity} {data.unit} × {formatCurrencySmart(data.price).full}</p>
                <ul className="mt-1 max-h-36 overflow-y-auto">
                  {data.allocations.map(row => <li key={row.actId}>Акт № {row.number || row.actId} · {row.quantity} {data.unit}</li>)}
                </ul>
              </div>
              {request && (
                <div role="status" className="space-y-1">
                  <p className="font-semibold">{statuses[request.status]}</p>
                  <p>{request.sourceName} → {request.targetName}{request.targetServiceId ? ` · услуга № ${request.targetServiceId}` : ' · ручной ввод'}</p>
                  <p>{request.reason}</p>
                  {request.decisionComment && <p>{request.decisionComment}</p>}
                  {request.waitingForReviewer && <p>Нет независимого согласующего. Заявка ожидает назначения сотрудника в настройках.</p>}
                  {request.outdated && <p>Условия изменились. Отклоните или отзовите заявку и сверьте документы заново.</p>}
                </div>
              )}
              {!data.eligible && <p>Замена доступна только для совпадающих позиций в черновиках без оплаты. Проверьте документы и связи позиций.</p>}
              {pending && request.canWithdraw && (
                <button type="button" className={button} disabled={blocked} onClick={() => void submit('withdraw')}>Отозвать заявку</button>
              )}
              {pending && request.canReview && (
                <>
                  <label className="block">Комментарий к решению
                    <textarea className={field} maxLength={1000} value={comment} disabled={blocked} onChange={event => setComment(event.target.value)} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={primary} disabled={blocked || request.outdated || !data.eligible}
                      onClick={() => void submit('approve')}>Согласовать замену</button>
                    <button type="button" className={button} disabled={blocked || !comment.trim()}
                      onClick={() => void submit('reject')}>Отклонить с комментарием</button>
                  </div>
                </>
              )}
              {!pending && data.eligible && (
                <>
                  <label className="block">Новая услуга
                    <SystemSelect aria-label="Новая услуга" className={field} disabled={blocked} value={selected}
                      onChange={event => setSelected(event.target.value)}>
                      <option value="">Ввести вручную</option>
                      {available.map(service => <option key={service.id} value={service.id}>{service.name} · № {service.id}</option>)}
                    </SystemSelect>
                  </label>
                  {!selected && <label className="block">Новое название
                    <input className={field} maxLength={2000} disabled={blocked} value={name} onChange={event => setName(event.target.value)} />
                  </label>}
                  <label className="block">Причина замены
                    <textarea className={field} maxLength={1000} value={reason} disabled={blocked} onChange={event => setReason(event.target.value)} />
                  </label>
                  <button type="button" className={primary} disabled={blocked || !canRequest}
                    onClick={() => void submit()}>Передать на согласование</button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
