import { useEffect, useState } from 'react';

import { apiService } from '../../services/api';
import type { SalesRequestPage, SalesRequestStatusItem } from '../../types';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';
import { formatDateInTimeZone, formatDateTimeInTimeZone, parseInstant } from '../../utils/timeZoneDate';
import { money, SOURCE_LABELS, TYPE_LABELS } from './salesRequestLabels';

const PAGE_SIZE = 50;
const initialFilters = { statusId: '', source: '', responsibleUserId: '', q: '', scope: 'open', page: 1 };
const field = 'max-w-full rounded-lg border border-slate-300 px-2 py-1';
interface Props {
  reload: number;
  onDenied: () => void;
  excluded: number[];
  statusById: Map<number, SalesRequestStatusItem>;
  assignees: TaskJournalAssignee[];
  userName: (id: number) => string;
  onOpen: (id: number) => void;
  timeZoneId: string;
  currentUserId: number | null;
  now: number;
}

export function SalesRequestList({ reload, onDenied, excluded, statusById, assignees, userName, onOpen, timeZoneId, currentUserId, now }: Props) {
  const [filters, setFilters] = useState(initialFilters);
  const [query, setQuery] = useState('');
  const [page, setResult] = useState<SalesRequestPage | null>(null);
  const items = page?.items.filter(item => !excluded.includes(item.id)) ?? [];
  const result = page && { ...page, items, total: page.total - page.items.length + items.length };
  const [error, setError] = useState('');
  const searching = query.trim() !== filters.q;
  const mine = currentUserId !== null && filters.responsibleUserId === String(currentUserId);

  useEffect(() => {
    if (!searching) return;
    const handle = window.setTimeout(() => setFilters((prev) => ({ ...prev, q: query.trim(), page: 1 })), 250);
    return () => window.clearTimeout(handle);
  }, [query, searching]);

  useEffect(() => {
    let active = true;
    setResult(null);
    setError('');
    if (searching) return;
    void apiService.getSalesRequests({
      statusId: filters.statusId ? Number(filters.statusId) : undefined,
      source: filters.source || undefined,
      responsibleUserId: filters.responsibleUserId ? Number(filters.responsibleUserId) : undefined,
      q: filters.q || undefined,
      closed: filters.scope === 'all' ? undefined : filters.scope === 'closed',
      pageSize: PAGE_SIZE,
      page: filters.page,
    }).then((data) => {
      if (!active) return;
      const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
      if (filters.page > lastPage) {
        setFilters({ ...filters, page: lastPage });
        return;
      }
      setResult(data);
    }).catch((cause) => {
      if (!active) return;
      if ([401, 403, 404].some(code => cause?.status === code || isHttpErrorStatus(cause, code))) return onDenied();
      setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить заявки.'));
    });
    return () => { active = false; };
  }, [filters, onDenied, reload, searching]);

  const update = (values: Partial<typeof initialFilters>) => setFilters({ ...filters, ...values, page: 1 });
  const changeStatus = (statusId: string) => {
    const status = statusById.get(Number(statusId));
    update({ statusId, scope: !status || filters.scope === 'all' ? filters.scope : status.finalKind === 'None' ? 'open' : 'closed' });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select aria-label="Показать заявки" value={filters.scope} onChange={(event) => update({ scope: event.target.value, statusId: '' })} className={field}>
          <option value="open">В работе</option>
          <option value="closed">Закрытые</option>
          <option value="all">Все заявки</option>
        </select>
        <select aria-label="Статус" value={filters.statusId} onChange={(event) => changeStatus(event.target.value)} className={field}>
          <option value="">Все статусы</option>
          {Array.from(statusById.values(), (item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
        <select aria-label="Источник" value={filters.source} onChange={(event) => update({ source: event.target.value })} className={field}>
          <option value="">Все источники</option>
          {Object.entries(SOURCE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="Ответственный" value={filters.responsibleUserId} onChange={(event) => update({ responsibleUserId: event.target.value })} className={field}>
          <option value="">Все ответственные</option>
          {currentUserId && !assignees.some((item) => item.id === currentUserId) ? <option value={currentUserId}>Я</option> : null}
          {assignees.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {currentUserId ? (
          <button type="button" aria-pressed={mine} className="rounded-lg border border-slate-300 px-2 py-1 aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
            onClick={() => update({ responsibleUserId: mine ? '' : String(currentUserId) })}>Мои заявки</button>
        ) : null}
        <input type="search" aria-label="Поиск" placeholder="Клиент, телефон, суть" value={query} onChange={(event) => setQuery(event.target.value)} className={field + ' w-56'} />
        <button type="button" className="text-blue-700 underline" onClick={() => { setQuery(''); setFilters(initialFilters); }}>Сбросить фильтры</button>
        {result ? <span className="text-slate-500">Всего: {result.total}</span> : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-rose-700">
          {error} <button type="button" className="text-blue-700 underline" onClick={() => setFilters({ ...filters })}>Повторить загрузку заявок</button>
        </p>
      ) : !result ? <p role="status" className="py-3 text-sm text-slate-500">Загружаем заявки…</p>
        : !result.items.length ? <p className="py-3 text-sm text-slate-500">Заявок нет.</p> : (
          <div className="overflow-x-auto">
            <table aria-label="Список заявок" className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-2 py-1 font-semibold">№</th>
                  <th className="px-2 py-1 font-semibold">Дата</th>
                  <th className="px-2 py-1 font-semibold">Клиент и суть</th>
                  <th className="px-2 py-1 font-semibold">Источник и тип</th>
                  <th className="px-2 py-1 font-semibold">Статус и срок</th>
                  <th className="px-2 py-1 font-semibold">Ответственный</th>
                  <th className="px-2 py-1 text-right font-semibold">Сумма, ₽</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.items.map((item) => {
                  const overdue = item.slaDueAt && parseInstant(item.slaDueAt).getTime() < now;
                  return (
                    <tr key={item.id} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpen(item.id)}>
                      <td className="px-2 py-1"><button type="button" className="text-blue-700 underline" aria-label={`Открыть заявку №${item.id}`}>{item.id}</button></td>
                      <td className="px-2 py-1">{formatDateInTimeZone(item.createdAt, timeZoneId)}</td>
                      <td className="max-w-xs px-2 py-1 [overflow-wrap:anywhere]">
                        {item.clientName}<span className="ml-1 text-xs text-slate-600">{item.clientPhone}</span>
                        <span className="block truncate text-xs text-slate-600" title={item.summary}>{item.summary}</span>
                      </td>
                      <td className="px-2 py-1">
                        {SOURCE_LABELS[item.source] ?? item.source}
                        <span className="block text-xs text-slate-600">{TYPE_LABELS[item.type] ?? item.type}</span>
                      </td>
                      <td className="px-2 py-1">
                        {statusById.get(item.statusId)?.title ?? item.statusId}
                        {item.slaDueAt ? <span className={`block text-xs ${overdue ? 'text-rose-700' : 'text-slate-600'}`}>
                          {overdue ? 'просрочено' : 'до'} {formatDateTimeInTimeZone(item.slaDueAt, timeZoneId)}
                        </span> : null}
                      </td>
                      <td className="px-2 py-1">{userName(item.responsibleUserId)}</td>
                      <td className="px-2 py-1 text-right">{item.amount == null ? '—' : money(item.amount)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      {result && result.total > PAGE_SIZE ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" disabled={filters.page === 1} onClick={() => setFilters({ ...filters, page: filters.page - 1 })}>Предыдущие заявки</button>
          <span>Страница {filters.page} из {Math.ceil(result.total / PAGE_SIZE)}</span>
          <button type="button" disabled={filters.page * PAGE_SIZE >= result.total} onClick={() => setFilters({ ...filters, page: filters.page + 1 })}>Следующие заявки</button>
        </div>
      ) : null}
    </>
  );
}
