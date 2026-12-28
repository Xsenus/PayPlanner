import { useEffect, useState } from 'react';

import { apiService } from '../../services/api';
import type { SalesRequestReport, SalesRequestSource, SalesRequestStatusItem } from '../../types';
import { formatLocalYMD } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { EVENT_LABELS, money, SOURCE_LABELS } from './salesRequestLabels';

interface Props {
  statusById: Map<number, SalesRequestStatusItem>;
  userName: (id: number) => string;
  onOpen: (id: number) => void;
  timeZoneId: string;
}

type Journal = Awaited<ReturnType<typeof apiService.getSalesRequestJournal>>;
const control = 'max-w-full rounded-lg border border-slate-300 px-2 py-1 disabled:opacity-50';
const panel = 'space-y-2 rounded-xl border border-slate-200 bg-white p-3';
const modeButton = control + ' aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800';
const periodError = 'Дата окончания не может быть раньше даты начала.';
const PAGE_SIZE = 25;

function Report() {
  const [period, setPeriod] = useState(() => {
    const today = new Date();
    return { from: formatLocalYMD(new Date(today.getFullYear(), today.getMonth(), 1)), to: formatLocalYMD(today) };
  });
  const [data, setData] = useState<SalesRequestReport | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const { from, to } = period;
    setData(null);
    setError('');
    if (!from || !to || from > to) return;
    let active = true;
    void apiService.getSalesRequestReport(from, to)
      .then((result) => { if (active) setData(result); })
      .catch((cause) => { if (active) setError(extractDisplayErrorMessage(cause, 'Не удалось построить отчёт.')); });
    return () => { active = false; };
  }, [period]);

  return (
    <section className={panel} aria-label="Отчёт по заявкам" data-testid="sales-requests-report">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Заявки по дате создания (UTC)</h2>
        <label>с <input type="date" aria-label="Начало отчёта" className={control} value={period.from}
          onChange={(event) => setPeriod({ ...period, from: event.target.value })} /></label>
        <label>по <input type="date" aria-label="Конец отчёта" className={control} value={period.to}
          onChange={(event) => setPeriod({ ...period, to: event.target.value })} /></label>
        <button type="button" className={control} onClick={() => setPeriod({ ...period })}>Обновить отчёт</button>
      </div>
      {!period.from || !period.to ? <p role="status">Укажите обе даты.</p>
        : period.from > period.to || error ? <p role="alert" className="text-rose-700">{error || periodError}</p>
          : !data ? <p role="status">Строим отчёт…</p> : (
            <>
              <p>Всего {data.total} · в работе {data.inProgress} · успешно {data.succeeded} · брошено или отказ {data.failed} · конверсия {data.conversionPercent}%</p>
              <p>Сумма успешных заявок {money(data.wonAmount)} ₽ · потерянных {money(data.lostAmount)} ₽</p>
              <p className="text-xs text-slate-600">Суммы взяты из карточек заявок. Фактические поступления могут отличаться.</p>
              <div className="grid gap-3 lg:grid-cols-2">
                {data.bySource.length ? (
                  <div className="overflow-x-auto">
                    <table aria-label="Конверсия по источникам" className="w-full text-right">
                      <thead className="bg-slate-50 text-slate-600"><tr>
                        <th className="p-1 text-left">Источник</th><th className="p-1">Заявок</th><th className="p-1">Успешно</th><th className="p-1">Конверсия</th>
                      </tr></thead>
                      <tbody>{data.bySource.map((item) => (
                        <tr key={item.source}>
                          <td className="p-1 text-left">{SOURCE_LABELS[item.source as SalesRequestSource] ?? item.source}</td>
                          <td className="p-1">{item.total}</td><td className="p-1">{item.succeeded}</td><td className="p-1">{item.conversionPercent}%</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : null}
                {data.lossByStage.length ? (
                  <div className="overflow-x-auto">
                    <table aria-label="Потери по этапам" className="w-full text-right">
                      <thead className="bg-slate-50 text-slate-600"><tr>
                        <th className="p-1 text-left">Этап отказа</th><th className="p-1">Заявок</th><th className="p-1">Сумма, ₽</th>
                      </tr></thead>
                      <tbody>{data.lossByStage.map((item) => (
                        <tr key={item.stage}><td className="p-1 text-left">{item.stage}</td><td className="p-1">{item.count}</td><td className="p-1">{money(item.lostAmount)}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            </>
          )}
    </section>
  );
}

function EventJournal({ statusById, userName, onOpen, timeZoneId }: Props) {
  const [filters, setFilters] = useState({ kind: '', from: '', to: '', page: 1 });
  const [result, setResult] = useState<Journal | null>(null);
  const [error, setError] = useState('');
  const invalid = filters.from && filters.to && filters.from > filters.to;
  const status = (id: number) => statusById.get(id)?.title ?? `№${id}`;

  useEffect(() => {
    setResult(null);
    setError('');
    if (invalid) return;
    let active = true;
    void apiService.getSalesRequestJournal({
      kind: filters.kind || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
      page: filters.page,
      pageSize: PAGE_SIZE,
    }).then((page) => {
      if (!active) return;
      const lastPage = Math.max(1, Math.ceil(page.total / PAGE_SIZE));
      if (filters.page > lastPage) setFilters({ ...filters, page: lastPage });
      else setResult(page);
    }).catch((cause) => {
      if (active) setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить журнал заявок.'));
    });
    return () => { active = false; };
  }, [filters, invalid]);

  return (
    <section className={panel} aria-label="Журнал заявок">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">События по дате (UTC)</h2>
        <label>с <input type="date" aria-label="Начало журнала" className={control} value={filters.from}
          onChange={(event) => setFilters({ ...filters, from: event.target.value, page: 1 })} /></label>
        <label>по <input type="date" aria-label="Конец журнала" className={control} value={filters.to}
          onChange={(event) => setFilters({ ...filters, to: event.target.value, page: 1 })} /></label>
        <select aria-label="Событие заявки" className={control} value={filters.kind}
          onChange={(event) => setFilters({ ...filters, kind: event.target.value, page: 1 })}>
          <option value="">Все события</option>
          {Object.entries(EVENT_LABELS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
        <button type="button" className={control} onClick={() => setFilters({ ...filters })}>Обновить журнал</button>
        {result ? <span className="text-slate-600">Событий: {result.total}</span> : null}
      </div>
      {invalid || error ? <p role="alert" className="text-rose-700">{error || periodError}</p>
        : !result ? <p role="status">Загружаем события…</p>
          : !result.items.length ? <p className="text-slate-600">Событий нет.</p> : (
            <div className="max-h-80 overflow-auto">
              <table aria-label="События заявок" className="w-full text-left">
                <thead className="sticky top-0 bg-slate-50 text-slate-600">
                  <tr><th className="p-1">Время ({timeZoneId})</th><th className="p-1">Заявка</th><th className="p-1">Событие</th><th className="p-1">Этап</th><th className="p-1">Инициатор</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.items.map((item) => (
                    <tr key={item.id}>
                      <td className="p-1">{formatDateTimeInTimeZone(item.createdAt, timeZoneId)}</td>
                      <td className="p-1">
                        <button type="button" className="text-blue-700 underline" onClick={() => onOpen(item.salesRequestId)}>№{item.salesRequestId}</button>
                      </td>
                      <td className="max-w-sm p-1 [overflow-wrap:anywhere]">
                        {EVENT_LABELS[item.kind] ?? item.kind}
                        {item.comment ? <p className="text-xs text-slate-600">{item.comment}</p> : null}
                      </td>
                      <td className="p-1">
                        {item.fromStatusId ? status(item.fromStatusId) : null}
                        {item.fromStatusId && item.toStatusId ? ' → ' : null}
                        {item.toStatusId ? status(item.toStatusId) : null}
                        {!item.fromStatusId && !item.toStatusId ? '—' : null}
                      </td>
                      <td className="p-1">{item.userId ? userName(item.userId) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {result && result.total > PAGE_SIZE ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={control} disabled={filters.page === 1} onClick={() => setFilters({ ...filters, page: filters.page - 1 })}>Предыдущие события</button>
          <span>Страница {filters.page} из {Math.ceil(result.total / PAGE_SIZE)}</span>
          <button type="button" className={control} disabled={filters.page * PAGE_SIZE >= result.total} onClick={() => setFilters({ ...filters, page: filters.page + 1 })}>Следующие события</button>
        </div>
      ) : null}
    </section>
  );
}

export function SalesRequestAnalytics(props: Props) {
  const [mode, setMode] = useState<'report' | 'journal' | null>(null);
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={mode === 'report'} className={modeButton} onClick={() => setMode(mode === 'report' ? null : 'report')}>Отчёт за месяц</button>
        <button type="button" aria-pressed={mode === 'journal'} className={modeButton} onClick={() => setMode(mode === 'journal' ? null : 'journal')}>Журнал заявок</button>
      </div>
      {mode === 'report' ? <Report /> : mode === 'journal' ? <EventJournal {...props} /> : null}
    </div>
  );
}
