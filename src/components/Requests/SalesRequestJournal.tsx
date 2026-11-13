import { useEffect, useState } from 'react';

import { apiService } from '../../services/api';
import type { SalesRequestJournalPage } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

const pageSize = 50;
const initialFilters = { requestNumber: '', kind: '', from: '', to: '' };

export function SalesRequestJournal({ labels, statusName, userName, onOpenRequest, contactReport }: {
  labels: Record<string, string>;
  statusName: (id: number) => string;
  userName: (id: number) => string;
  onOpenRequest: (id: number) => void;
  contactReport?: { from: string; to: string; onReturn: () => void; onClear: () => void };
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [query, setQuery] = useState({ ...initialFilters, page: 1 });
  const [result, setResult] = useState<{ query: typeof query; data?: SalesRequestJournalPage; error?: string }>();
  const current = result?.query === query ? result : null;
  const invalidPeriod = Boolean(filters.from && filters.to && filters.from > filters.to);
  const requestNumber = filters.requestNumber.trim();
  const invalidRequestNumber = requestNumber !== ''
    && (!/^\d+$/.test(requestNumber) || Number(requestNumber) < 1 || Number(requestNumber) > 2_147_483_647);
  const requestCreatedFrom = contactReport?.from;
  const requestCreatedTo = contactReport?.to;

  useEffect(() => {
    const controller = new AbortController();
    void apiService.getSalesRequestJournal({
      requestId: query.requestNumber ? Number(query.requestNumber) : undefined,
      kind: requestCreatedFrom ? 'ClientContactRecorded' : query.kind || undefined,
      from: query.from || undefined, to: query.to || undefined, page: query.page, pageSize,
      ...(requestCreatedFrom && { requestCreatedFrom, requestCreatedTo }),
    }, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (query.page > lastPage) {
        setQuery(previous => previous === query ? { ...previous, page: lastPage } : previous);
      } else {
        setResult({ query, data });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ query, error: extractDisplayErrorMessage(error, 'Не удалось загрузить журнал заявок.') });
    });
    return () => controller.abort();
  }, [query, requestCreatedFrom, requestCreatedTo]);

  const data = current?.data;
  const journalTimeZone = data?.timeZoneId ?? 'UTC';
  const pages = data ? Math.ceil(data.total / data.pageSize) : 0;

  return <section aria-label="Журнал заявок" className="space-y-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
    {contactReport && <div className="flex flex-wrap items-center gap-2">
      <p>Контакты по заявкам, созданным с {contactReport.from.split('-').reverse().join('.')} по {contactReport.to.split('-').reverse().join('.')} (UTC).</p>
      <button type="button" className="text-blue-700 underline" onClick={contactReport.onReturn}>Вернуться к отчёту</button>
      <button type="button" className="text-blue-700 underline" onClick={contactReport.onClear}>Открыть общий журнал</button>
    </div>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      if (!invalidPeriod && !invalidRequestNumber) setQuery({ ...filters, requestNumber, page: 1 });
    }}>
      <label className="grid gap-1">Номер заявки
        <input type="text" inputMode="numeric" value={filters.requestNumber} aria-invalid={invalidRequestNumber}
          onChange={event => setFilters(previous => ({ ...previous, requestNumber: event.target.value }))}
          className="w-32 rounded border border-slate-300 px-2 py-1" />
      </label>
      {!contactReport && <label className="grid gap-1">Событие
        <select value={filters.kind} onChange={event => setFilters(previous => ({ ...previous, kind: event.target.value }))}
          className="rounded border border-slate-300 px-2 py-1">
          <option value="">Все события</option>
          {Object.entries(labels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
      </label>}
      <label className="grid gap-1">С даты
        <input type="date" max="9999-12-30" value={filters.from} onChange={event => setFilters(previous => ({ ...previous, from: event.target.value }))}
          className="rounded border border-slate-300 px-2 py-1" />
      </label>
      <label className="grid gap-1">По дату
        <input type="date" max="9999-12-30" value={filters.to} onChange={event => setFilters(previous => ({ ...previous, to: event.target.value }))}
          className="rounded border border-slate-300 px-2 py-1" />
      </label>
      <button type="submit" disabled={invalidPeriod || invalidRequestNumber}
        className="rounded border border-slate-300 px-2 py-1 disabled:opacity-50">Применить фильтры журнала</button>
      <button type="button" className="rounded border border-slate-300 px-2 py-1" onClick={() => {
        setFilters(initialFilters);
        setQuery({ ...initialFilters, page: 1 });
      }}>Сбросить фильтры журнала</button>
    </form>
    {data && <p className="text-slate-500">Часовой пояс журнала: {journalTimeZone}</p>}
    {invalidPeriod && <p className="text-rose-700">Дата окончания должна быть не раньше даты начала.</p>}
    {invalidRequestNumber && <p className="text-rose-700">Введите номер заявки цифрами, от 1 до 2147483647.</p>}
    {!current && <p role="status">Загрузка журнала…</p>}
    {current?.error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-rose-700">{current.error}</p>
      <button type="button" className="underline" onClick={() => setQuery(previous => ({ ...previous }))}>Повторить загрузку журнала</button>
    </div>}
    {data && (data.items.length === 0 ? <p>Событий нет.</p> : <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead><tr><th scope="col">Время</th><th scope="col">Заявка</th><th scope="col">Событие</th><th scope="col">Этап</th><th scope="col">Инициатор</th><th scope="col">Комментарий</th></tr></thead>
        <tbody>{data.items.map(item => <tr key={item.id} className="align-top">
          <td className="whitespace-nowrap pr-2">{formatDateTimeInTimeZone(item.createdAt, journalTimeZone)}</td>
          <td className="pr-2"><button type="button" className="whitespace-nowrap text-blue-700 underline"
            onClick={() => onOpenRequest(item.salesRequestId)}>Заявка №{item.salesRequestId}</button></td>
          <td className="pr-2">{labels[item.kind] ?? item.kind}</td>
          <td className="pr-2">{[item.fromStatusId, item.toStatusId].flatMap(id => id == null ? [] : [statusName(id)]).join(' → ') || '—'}</td>
          <td className="pr-2">{item.userId == null ? '—' : userName(item.userId)}</td>
          <td className="whitespace-pre-wrap break-words">{item.comment || '—'}</td>
        </tr>)}</tbody>
      </table>
    </div>)}
    {pages > 1 && <nav aria-label="Страницы журнала заявок" className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={query.page <= 1} onClick={() => setQuery(previous => ({ ...previous, page: previous.page - 1 }))}>Предыдущая страница</button>
      <span>Страница {query.page} из {pages}</span>
      <button type="button" disabled={query.page >= pages} onClick={() => setQuery(previous => ({ ...previous, page: previous.page + 1 }))}>Следующая страница</button>
    </nav>}
  </section>;
}
