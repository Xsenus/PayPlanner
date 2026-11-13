import { useEffect, useState } from 'react';

import { apiService } from '../../services/api';
import type { SalesRequestReport, SalesRequestSource } from '../../types';
import { todayYMD } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type Period = { from: string; to: string };

const formatAmount = (amount: number) => amount.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const formatDay = (day: string) => day.split('-').reverse().join('.');

function formatCycle(minutes: number) {
  const rounded = Math.round(minutes);
  if (rounded === 0 && minutes > 0) return 'Меньше минуты';
  const days = Math.floor(rounded / 1440);
  const hours = Math.floor(rounded / 60) % 24;
  const remainder = rounded % 60;
  return [days ? `${days} дн.` : '', hours ? `${hours} ч` : '', remainder || rounded === 0 ? `${remainder} мин` : '']
    .filter(Boolean).join(' ');
}

function currentMonth(): Period {
  const to = todayYMD();
  return { from: `${to.slice(0, 7)}-01`, to };
}

export function SalesRequestReportPanel({ sourceLabels, initialPeriod, onShowContacts }: {
  sourceLabels: Record<SalesRequestSource, string>;
  initialPeriod?: Period;
  onShowContacts: (period: Period) => void;
}) {
  const [period, setPeriod] = useState(() => initialPeriod ?? currentMonth());
  const [query, setQuery] = useState(period);
  const [result, setResult] = useState<{ query: Period; data?: SalesRequestReport; error?: string }>();
  const duration = Date.parse(period.to) - Date.parse(period.from);
  const validPeriod = Number.isFinite(duration) && duration >= 0 && duration <= 732 * 86_400_000;
  const current = result?.query === query ? result : null;
  const report = current?.data;

  useEffect(() => {
    const controller = new AbortController();
    void apiService.getSalesRequestReport(query.from, query.to, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setResult({ query, data });
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setResult({ query, error: extractDisplayErrorMessage(error, 'Не удалось построить отчёт.') });
        }
      });
    return () => controller.abort();
  }, [query]);

  return (
    <section aria-label="Отчёт по заявкам" className="space-y-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700" data-testid="sales-requests-report">
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        if (validPeriod) setQuery({ ...period });
      }}>
        <label className="grid gap-1">Начало периода
          <input type="date" required min="0001-01-01" max="9999-12-30" value={period.from}
            onChange={event => setPeriod(previous => ({ ...previous, from: event.target.value }))}
            className="rounded border border-slate-300 px-2 py-1" />
        </label>
        <label className="grid gap-1">Конец периода
          <input type="date" required min="0001-01-01" max="9999-12-30" value={period.to}
            onChange={event => setPeriod(previous => ({ ...previous, to: event.target.value }))}
            className="rounded border border-slate-300 px-2 py-1" />
        </label>
        <button type="submit" disabled={!validPeriod} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-50">Построить отчёт</button>
      </form>
      {!validPeriod && <p className="text-rose-700">Укажите даты по порядку. Период не может быть длиннее двух лет.</p>}
      {!current && <p role="status">Загрузка отчёта…</p>}
      {current?.error && <p role="alert" className="text-rose-700">{current.error}</p>}
      {report && <>
        <h2 className="font-semibold">Заявки, созданные с {formatDay(query.from)} по {formatDay(query.to)}</h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div><dt>Всего</dt><dd>{report.total}</dd></div>
          <div><dt>Закрыто с результатом</dt><dd>{report.succeeded}</dd></div>
          <div><dt>Закрыто без результата</dt><dd>{report.failed}</dd></div>
          <div><dt>В работе</dt><dd>{report.inProgress}</dd></div>
          <div><dt>Конверсия</dt><dd>{report.conversionPercent}%</dd></div>
          <div><dt>Сумма заявок с результатом</dt><dd>{formatAmount(report.wonAmount)}</dd></div>
          <div><dt>Сумма заявок без результата</dt><dd>{formatAmount(report.lostAmount)}</dd></div>
        </dl>
        {report.total === 0 && <p>За выбранный период заявок нет.</p>}
        {report.contacts && report.total > 0 && <section aria-label="Контакты с клиентами">
          <h3 className="font-semibold">Контакты с клиентами</h3>
          <p className="text-slate-500">За всё время по заявкам, созданным в выбранный период.</p>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div><dt>Записано контактов</dt><dd>{report.contacts.recordedCount}</dd></div>
            <div><dt>Заявок с контактом</dt><dd>{report.contacts.contactedRequestCount}</dd></div>
            <div><dt>Заявок с повторным контактом</dt><dd>{report.contacts.repeatContactRequestCount}</dd></div>
          </dl>
          {report.contacts.recordedCount > 0 && <button type="button" className="text-blue-700 underline"
            onClick={() => onShowContacts(query)}>Открыть записи о контактах</button>}
        </section>}
        {(report.successCycle || report.failureCycle) && <div>
          <h3 className="font-semibold">Среднее время от создания до закрытия</h3>
          <dl className="grid grid-cols-2 gap-2">
            {[
              { label: 'С результатом', cycle: report.successCycle },
              { label: 'Без результата', cycle: report.failureCycle },
            ].map(({ label, cycle }) => <div key={label}>
              <dt>{label}</dt>
              <dd>{cycle ? <>{formatCycle(cycle.averageMinutes)} <span className="text-slate-500">(заявок: {cycle.measuredCount})</span></> : 'Нет данных'}</dd>
            </div>)}
          </dl>
        </div>}
        {report.bySource.length > 0 && <div className="overflow-x-auto">
          <table className="w-full text-left">
            <caption className="text-left font-semibold">Источники заявок</caption>
            <thead><tr><th scope="col">Источник</th><th scope="col">Всего</th><th scope="col">С результатом</th><th scope="col">Конверсия</th></tr></thead>
            <tbody>{report.bySource.map(item => <tr key={item.source}>
              <th scope="row" className="font-normal">{sourceLabels[item.source as SalesRequestSource] ?? item.source}</th>
              <td>{item.total}</td><td>{item.succeeded}</td><td>{item.conversionPercent}%</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {report.lossByStage.length > 0 && <div className="overflow-x-auto">
          <table className="w-full text-left">
            <caption className="text-left font-semibold">Закрытие без результата по этапам</caption>
            <thead><tr><th scope="col">Этап</th><th scope="col">Заявок</th><th scope="col">Сумма заявок</th></tr></thead>
            <tbody>{report.lossByStage.map(item => <tr key={item.stage}>
              <th scope="row" className="font-normal">{item.stage}</th><td>{item.count}</td><td>{formatAmount(item.lostAmount)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {report.byCloser && report.byCloser.length > 0 && <div className="overflow-x-auto">
          <table className="w-full text-left">
            <caption className="text-left font-semibold">Кто закрыл заявки</caption>
            <thead><tr><th scope="col">Сотрудник</th><th scope="col">Всего</th><th scope="col">С результатом</th><th scope="col">Без результата</th></tr></thead>
            <tbody>{report.byCloser.map(item => <tr key={item.userId ?? 'unknown'}>
              <th scope="row" className="font-normal">{item.name?.trim() || (item.userId ? `Сотрудник №${item.userId}` : 'Не указан')}</th>
              <td>{item.succeeded + item.failed}</td><td>{item.succeeded}</td><td>{item.failed}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
    </section>
  );
}
