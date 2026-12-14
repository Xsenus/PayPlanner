import { useCallback, useState } from 'react';
import { Download, Laptop, ShieldAlert } from 'lucide-react';
import { apiService } from '../../services/api';
import type {
  SecurityDevice, SecurityEvent, SecurityMe, SecurityPage, SecurityQuery, SecuritySession, SecurityUser,
} from '../../types/securityCenter';
import { date, eventName, eventNames, exportEvents } from './securityEvents';
import { fromTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { TablePagination } from '../ui/TablePagination';
import { card, danger, ErrorBox, field, hint, input, primary, Progress, secondary, Toggle } from './securityUi';
import { useSecurityRead, type Perform } from './securityData';

export type HistoryTab = 'events' | 'sessions' | 'devices';
export type HistoryTarget = Pick<SecurityQuery, 'userId' | 'deviceId' | 'sessionId' | 'alertsOnly' | 'kind'>;
type Filters = HistoryTarget & { activeOnly?: boolean; start?: string; end?: string };
type Props = {
  admin: boolean; me: SecurityMe; users?: SecurityUser[]; tab: HistoryTab; target: HistoryTarget; timeZoneId: string; revision: number;
  busy: boolean; perform: Perform; onHistory: (target: HistoryTarget) => void; onChanged: () => void;
};

function toQuery(filters: Filters, admin: boolean, me: SecurityMe, timeZoneId: string): SecurityQuery {
  const { start, end, ...other } = filters;
  const next = end ? new Date(Date.parse(end + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10) : undefined;
  return {
    ...other, userId: admin ? filters.userId : me.userId,
    from: start ? fromTimeZoneDateTimeInput(start + 'T00:00', timeZoneId) : undefined,
    to: next ? fromTimeZoneDateTimeInput(next + 'T00:00', timeZoneId) : undefined,
    page: 1, pageSize: 30,
  };
}

function validPage<T extends SecurityEvent | SecuritySession | SecurityDevice>(page: SecurityPage<T>, query: SecurityQuery) {
  return Number.isSafeInteger(page?.total) && page.total >= 0 && Array.isArray(page.items)
    && page.items.length <= Math.min(page.total, query.pageSize)
    && page.items.every(item => item && item.id && (!query.userId || item.userId === query.userId));
}

function EventRow({ item, admin, timeZoneId, busy, perform, refresh, onHistory }: {
  item: SecurityEvent; refresh: () => void;
} & Pick<Props, 'admin' | 'timeZoneId' | 'busy' | 'perform' | 'onHistory'>) {
  const [review, setReview] = useState(false);
  const [comment, setComment] = useState('');
  const [mute, setMute] = useState(false);
  return <li className="space-y-1.5 py-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <span className={hint}>{date(item.at, timeZoneId)}</span>
      <span className="font-semibold text-slate-900">{eventName(item.kind)}</span>
      {item.alert && <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900">
        <ShieldAlert aria-hidden className="h-3.5 w-3.5" />{item.reviewedAt ? 'Проверено' : 'Требует проверки'}
      </span>}
      {admin && <span className="font-medium text-slate-700">{item.userName || 'Пользователь не определён'}</span>}
    </div>
    <p className={hint}>{[item.deviceName, item.browser, item.ip].filter(Boolean).join(' · ')}</p>
    {item.detail && <p className="text-slate-700">{item.detail}</p>}
    {admin && item.reviewedAt && <p className={hint}>Проверено {date(item.reviewedAt, timeZoneId)} · {item.reviewedBy}{item.comment && ' · ' + item.comment}</p>}
    <div className="flex flex-wrap gap-3 text-xs font-semibold text-blue-700">
      {item.sessionId && <button type="button" className="hover:underline" disabled={busy}
        onClick={() => onHistory({ userId: item.userId ?? undefined, sessionId: item.sessionId! })}>События сеанса</button>}
      {admin && item.alert && !item.reviewedAt && !review && <button type="button" className="hover:underline" disabled={busy}
        onClick={() => setReview(true)}>Проверить событие</button>}
      {admin && item.alert && item.muted && item.userId && item.deviceId &&
        <button type="button" className="hover:underline" disabled={busy} onClick={() => void perform({
          confirmation: { title: 'Возобновить уведомления?', confirmLabel: 'Возобновить',
            description: 'Оповещения об этом виде события для сотрудника на этом устройстве снова будут приходить. Проверка будет записана на ваше имя.' },
          run: () => apiService.securityCenter.review(item.id, item.comment ?? '', false),
          accept: refresh, message: 'Уведомления возобновлены.', failure: 'Не удалось возобновить уведомления.',
        })}>Возобновить уведомления</button>}
    </div>
    {admin && review && <form className="space-y-2 rounded-lg bg-slate-50 p-3" onSubmit={event => {
      event.preventDefault();
      void perform({
        run: () => apiService.securityCenter.review(item.id, comment.trim(), mute),
        accept: refresh, message: 'Событие проверено.', failure: 'Не удалось сохранить отметку о проверке.',
        confirmation: mute ? { title: 'Отключить уведомления?', description: 'Оповещения об этом виде события для выбранного сотрудника на этом устройстве перестанут приходить.', confirmLabel: 'Отключить' } : undefined,
      });
    }}>
      <label className={field}>Комментарий к проверке
        <textarea disabled={busy} maxLength={400} rows={2} className={input} value={comment} onChange={e => setComment(e.target.value)} />
      </label>
      {item.deviceId && item.userId && <Toggle checked={mute} disabled={busy} onChange={setMute}>Не уведомлять об этом виде события для сотрудника на этом устройстве</Toggle>}
      <div className="flex gap-2">
        <button className={primary} disabled={busy} type="submit">Отметить проверенным</button>
        <button className={secondary} disabled={busy} type="button" onClick={() => { setReview(false); setMute(false); }}>Отмена</button>
      </div>
    </form>}
  </li>;
}

function DeviceRow({ item, admin, me, timeZoneId, busy, perform, refresh, onHistory }: {
  item: SecurityDevice; refresh: () => void;
} & Pick<Props, 'admin' | 'me' | 'timeZoneId' | 'busy' | 'perform' | 'onHistory'>) {
  const current = item.userId === me.userId && item.id === me.currentDeviceId;
  const [draft, setDraft] = useState<SecurityDevice | null>(null);
  const canBlock = admin && !current;
  return <li className="space-y-2 py-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <Laptop aria-hidden className="h-4 w-4 text-blue-700" />
      <strong className="text-slate-900">{item.name || 'Без названия'}</strong>
      {current && <span className="text-blue-700">Текущее устройство</span>}
      {admin && <span className="text-slate-600">{item.userName}</span>}
      <span className={item.blocked ? 'text-rose-700' : item.trusted ? 'text-emerald-700' : 'text-slate-600'}>
        {item.blocked ? 'Заблокировано' : item.trusted ? 'Доверенное' : 'Без доверия'}
      </span>
    </div>
    <p className={hint}>{item.browser} · {item.ip || 'IP не указан'} · Первый вход {date(item.firstSeenAt, timeZoneId)} · Активность {date(item.lastSeenAt, timeZoneId)}</p>
    {draft ? <form className="space-y-2 rounded-lg bg-slate-50 p-3" onSubmit={e => {
      e.preventDefault();
      if (!draft.name.trim() || (!canBlock && draft.blocked !== item.blocked)) return;
      void perform({
        run: () => apiService.securityCenter.saveDevice(item.id, { ...draft, userId: item.userId, name: draft.name.trim() }),
        accept: refresh, message: 'Устройство обновлено.',
        failure: 'Не удалось изменить устройство. Проверьте ограничения и время входа.',
        confirmation: draft.blocked && !item.blocked ? {
          title: 'Заблокировать устройство?', description: `${item.userName} не сможет входить с устройства «${item.name}».`, confirmLabel: 'Заблокировать',
        } : undefined,
      });
    }}>
      <label className={field + ' max-w-md'}>Название устройства
        <input className={input} maxLength={80} disabled={busy} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <Toggle disabled={busy || draft.blocked || (current && (me.trustedOnly || me.enforcedTrustedOnly))}
        checked={draft.trusted} onChange={trusted => setDraft({ ...draft, trusted })}>Доверенное устройство</Toggle>
      {canBlock && <Toggle disabled={busy} checked={draft.blocked}
        onChange={blocked => setDraft({ ...draft, blocked, trusted: blocked ? false : draft.trusted })}>Заблокировать для этого сотрудника</Toggle>}
      <p className={hint}>Доверие и блокировку можно изменить в течение 15 минут после входа.</p>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy || !draft.name.trim()} type="submit">Сохранить устройство</button>
        <button className={secondary} disabled={busy} type="button" onClick={() => setDraft(null)}>Отмена</button>
      </div>
    </form> : <div className="flex flex-wrap gap-2">
      {(admin || !item.blocked) && <button className={secondary} disabled={busy} type="button" onClick={() => setDraft(item)}>Изменить устройство</button>}
      <button className={secondary} disabled={busy} type="button" onClick={() => onHistory({ deviceId: item.id, userId: item.userId })}>История устройства</button>
    </div>}
  </li>;
}

function SessionRow({ item, admin, me, timeZoneId, busy, perform, refresh, onHistory }: {
  item: SecuritySession; refresh: () => void;
} & Pick<Props, 'admin' | 'me' | 'timeZoneId' | 'busy' | 'perform' | 'onHistory'>) {
  const current = item.userId === me.userId && item.id === me.currentSessionId;
  return <li className="space-y-2 py-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-slate-900">{item.deviceName || 'Без названия'}</strong>
      {admin && <span className="text-slate-700">{item.userName}</span>}
      <span className={item.active ? 'text-emerald-700' : 'text-slate-500'}>{current ? 'Текущий сеанс' : item.active ? 'Активен' : 'Завершён'}</span>
    </div>
    <p className={hint}>{item.browser} · {item.ip || 'IP не указан'} · Вход {date(item.startedAt, timeZoneId)} · Активность {date(item.lastSeenAt, timeZoneId)}
      {item.endedAt && ' · Завершение ' + date(item.endedAt, timeZoneId)}
    </p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={secondary} disabled={busy} onClick={() => onHistory({ sessionId: item.id, userId: item.userId })}>История сеанса</button>
      {admin && <button type="button" className={secondary} disabled={busy}
        onClick={() => onHistory({ sessionId: item.id, userId: item.userId, kind: 'activity' })}>Действия</button>}
      {item.active && <button type="button" className={danger} disabled={busy} onClick={() => void perform({
        confirmation: { title: 'Завершить сеанс?', description: current ? 'Вы выйдете из системы на этом устройстве.' : `${item.userName} · ${item.deviceName}`, confirmLabel: 'Завершить' },
        run: () => apiService.securityCenter.revoke(item.id),
        accept: () => current ? window.dispatchEvent(new Event('payplanner:auth-session-expired')) : refresh(),
        failure: 'Не удалось завершить сеанс.', message: 'Сеанс завершён.',
      })}>{current ? 'Завершить текущий сеанс' : 'Завершить сеанс'}</button>}
    </div>
  </li>;
}

export function SecurityHistory(props: Props) {
  const { me, admin, users, tab, timeZoneId, busy, target, onChanged } = props;
  const [filters, setFilters] = useState<Filters>(target);
  const [query, setQuery] = useState(() => toQuery(target, admin, me, timeZoneId));
  const [invalid, setInvalid] = useState(false);
  const load = useCallback(async (signal: AbortSignal) => {
    if (tab === 'events') {
      const result = await apiService.securityCenter.events(query, signal);
      if (!validPage(result, query) || !result.items.every(row => Number.isSafeInteger(row.id) && typeof row.kind === 'string'
        && (!query.sessionId || row.sessionId === query.sessionId) && (!query.deviceId || row.deviceId === query.deviceId)))
        throw new Error();
      return { tab, ...result } as const;
    }
    if (tab === 'sessions') {
      const result = await apiService.securityCenter.sessions(query, signal);
      if (!validPage(result, query) || !result.items.every(row => typeof row.id === 'string' && Number.isSafeInteger(row.userId)
        && typeof row.active === 'boolean')) throw new Error();
      return { tab, ...result } as const;
    }
    const result = await apiService.securityCenter.devices(query, signal);
    if (!validPage(result, query) || !result.items.every(row => typeof row.id === 'string' && Number.isSafeInteger(row.userId)
      && typeof row.name === 'string' && typeof row.trusted === 'boolean' && typeof row.blocked === 'boolean')) throw new Error();
    return { tab, ...result } as const;
  }, [query, tab]);
  const { data, error, refresh } = useSecurityRead(JSON.stringify([tab, query, props.revision]), load);
  const reload = onChanged;
  const apply = (next: Filters) => {
    if (next.start && next.end && next.start > next.end) { setInvalid(true); return; }
    setInvalid(false);
    setQuery({ ...toQuery(next, admin, me, timeZoneId), pageSize: query.pageSize });
    refresh();
  };
  const rows = { ...props, refresh: reload };

  return <div className={card}>
    <form onSubmit={event => { event.preventDefault(); apply(filters); }}>
      <fieldset disabled={busy} className="grid min-w-0 items-end gap-2 border-b border-slate-200 pb-3 sm:grid-cols-2 xl:grid-cols-3">
        {admin && <label className={field}>Сотрудник
          <SystemSelect aria-label="Сотрудник" className={input} value={filters.userId ?? ''}
            onChange={e => setFilters({ ...filters, userId: Number(e.target.value) || undefined })}>
            <option value="">Все сотрудники</option>
            {filters.userId && !users?.some(user => user.id === filters.userId) && <option value={filters.userId}>№ {filters.userId}</option>}
            {users?.map(user => <option key={user.id} value={user.id}>{user.name} · № {user.id}</option>)}
          </SystemSelect>
        </label>}
        {tab === 'events' && <label className={field}>Событие
          <SystemSelect aria-label="Событие" className={input} value={filters.kind ?? ''}
            onChange={e => setFilters({ ...filters, kind: e.target.value || undefined,
              alertsOnly: e.target.value === 'activity' ? undefined : filters.alertsOnly })}>
            <option value="">Все виды</option>
            {Object.entries(eventNames).filter(([kind]) => (admin && filters.sessionId) || kind !== 'activity')
              .map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </SystemSelect>
        </label>}
        <label className={field}>С даты
          <SystemDateInput aria-label="С даты" className={input} value={filters.start ?? ''} type="date"
            onChange={event => setFilters({ ...filters, start: event.target.value })} />
        </label>
        <label className={field}>По дату включительно
          <SystemDateInput aria-label="По дату включительно" className={input} value={filters.end ?? ''} type="date"
            onChange={event => setFilters({ ...filters, end: event.target.value })} />
        </label>
        {tab === 'events' && <>
          <label className={field}>ID сеанса
            <input className={input} value={filters.sessionId ?? ''} maxLength={32}
              onChange={e => {
                const sessionId = e.target.value.trim() || undefined;
                setFilters({ ...filters, sessionId, kind: !sessionId && filters.kind === 'activity' ? undefined : filters.kind });
              }} />
          </label>
          <label className={field}>ID устройства
            <input className={input} value={filters.deviceId ?? ''} maxLength={64}
              onChange={e => setFilters({ ...filters, deviceId: e.target.value.trim() || undefined })} />
          </label>
        </>}
        {tab === 'events' && filters.kind !== 'activity' && <Toggle checked={!!filters.alertsOnly}
          onChange={alertsOnly => setFilters({ ...filters, alertsOnly })}>Только тревожные события</Toggle>}
        {tab === 'sessions' && <Toggle checked={!!filters.activeOnly}
          onChange={activeOnly => setFilters({ ...filters, activeOnly })}>Только активные сеансы</Toggle>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primary}>Показать</button>
          <button type="button" className={secondary} onClick={() => { setFilters({}); apply({}); }}>Сбросить</button>
        </div>
      </fieldset>
    </form>
    {invalid && <ErrorBox>Конечная дата не может быть раньше начальной.</ErrorBox>}
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <span className={hint}>{tab === 'devices' ? 'По последней активности' : tab === 'sessions' ? 'По времени входа' : 'По времени события'} · {timeZoneId}</span>
      {admin && data?.tab === 'events' && data.items.length > 0 && <button type="button" className={secondary}
        disabled={busy} onClick={() => exportEvents(data.items, timeZoneId)}>
        <Download aria-hidden className="h-4 w-4" /> Страница в CSV
      </button>}
    </div>
    {error ? <ErrorBox retry={refresh}>{error}</ErrorBox>
      : !data ? <Progress label="Загрузка записей…" /> : <>
        {data.items.length === 0 && <p className="py-4 text-sm text-slate-600">По выбранным условиям записей нет.</p>}
        <ul className="divide-y divide-slate-200">
          {data.tab === 'events' && data.items.map(item => <EventRow {...rows} item={item} key={item.id} />)}
          {data.tab === 'sessions' && data.items.map(item => <SessionRow {...rows} item={item} key={item.id} />)}
          {data.tab === 'devices' && data.items.map(item => <DeviceRow {...rows} item={item} key={item.userId + ':' + item.id} />)}
        </ul>
        <fieldset disabled={busy} className="min-w-0">
          <TablePagination page={query.page} totalItems={data.total} totalPages={Math.ceil(data.total / query.pageSize)}
            pageSize={query.pageSize} pageSizeOptions={[15, 30, 50]}
            onPageChange={page => setQuery({ ...query, page })}
            onPageSizeChange={pageSize => setQuery({ ...query, pageSize, page: 1 })} />
        </fieldset>
      </>}
  </div>;
}
