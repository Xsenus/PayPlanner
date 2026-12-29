import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, Gavel, X } from 'lucide-react';

import { apiService } from '../../services/api';
import type { CourtTomorrowHearing } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useRolePermissions, useRolePermissionsLoaded } from '../../hooks/useRolePermissions';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useNestedCaseOperationOwner, type CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { isHttpErrorStatus } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone, getZonedParts } from '../../utils/timeZoneDate';

interface Props {
  userId: number;
  enabled: boolean;
  onOpenCase: (caseId: number) => void;
  onOpenCalendar: () => void;
  calendarAvailable?: boolean;
  onDone?: () => void;
}

function tomorrowKey(timeZoneId: string) {
  const local = getZonedParts(new Date(), timeZoneId);
  if (!local) return '';
  const tomorrow = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
  return tomorrow.toISOString().slice(0, 10);
}

type Page = Awaited<ReturnType<typeof apiService.getTomorrowCourtHearingsPage>>;
type View = { path: string[]; date: string } & (
  | { state: 'ready'; items: CourtTomorrowHearing[]; nextCursor: string | null }
  | { state: 'loading' | 'failed' | 'expired' }
);

const storageKey = (userId: number, date: string) => `pp.court.tomorrow-hearings.${userId}.${date}`;

function alreadySeen(userId: number, date: string) {
  try { return window.localStorage.getItem(storageKey(userId, date)) === 'seen'; }
  catch { return false; }
}

function validPage(page: Page, path: string[], date?: string) {
  return typeof page?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(page.date)
    && Number.isFinite(Date.parse(page.date)) && new Date(page.date).toISOString().slice(0, 10) === page.date
    && (!date || page.date === date)
    && Array.isArray(page.items) && page.items.length <= 5
    && (page.items.length > 0 || (!path.length && page.nextCursor === null))
    && page.items.every(row => Number.isSafeInteger(row?.caseId) && row.caseId > 0
      && typeof row.caseTitle === 'string' && typeof row.hearingAt === 'string' && Number.isFinite(Date.parse(row.hearingAt))
      && typeof row.allDay === 'boolean' && typeof row.documentsPrepared === 'boolean'
      && typeof row.materialsReviewed === 'boolean' && typeof row.positionReviewed === 'boolean')
    && (page.nextCursor === null || (typeof page.nextCursor === 'string' && page.nextCursor.length <= 512
      && page.nextCursor.trim() !== '' && !path.includes(page.nextCursor)));
}

export function TomorrowCourtHearingsDialog(props: Props) {
  const timeZoneId = useUserTimeZone();
  const { user, loading } = useAuth();
  const { cases } = useRolePermissions(user?.role?.id);
  const loaded = useRolePermissionsLoaded(user?.role?.id);
  const dateKey = useMemo(() => tomorrowKey(timeZoneId), [timeZoneId]);
  const owner = useNestedCaseOperationOwner(
    JSON.stringify(['tomorrow-hearings', props.userId, dateKey, timeZoneId, cases.viewScope]), undefined,
    props.enabled && !loading && loaded && cases.canView && user?.id === props.userId
      && Number.isSafeInteger(props.userId) && props.userId > 0 && Boolean(dateKey),
  );
  return owner.active ? <HearingPages key={owner.scope} {...props} capture={owner.capture} dateKey={dateKey} timeZoneId={timeZoneId} /> : null;
}

function HearingPages({ userId, onOpenCase, onOpenCalendar, calendarAvailable = true, onDone, capture, timeZoneId, dateKey }:
  Props & Pick<CaseOperationParent, 'capture'> & { timeZoneId: string; dateKey: string }) {
  const [view, setView] = useState<View | null>(null);
  const panel = useRef<HTMLElement>(null);
  const request = useRef<AbortController | null>(null);
  const closed = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;

  const close = useCallback(() => {
    closed.current = true;
    request.current?.abort();
    request.current = null;
    setView(null);
  }, []);

  const finish = useCallback((seenDate?: string) => {
    if (closed.current) return false;
    close();
    if (!capture()) return false;
    if (seenDate) {
      try { window.localStorage.setItem(storageKey(userId, seenDate), 'seen'); }
      catch { /* The reminder may appear again if storage is disabled. */ }
    }
    done.current?.();
    return true;
  }, [capture, close, userId]);

  // Only retain the cursor path. Going back rechecks visibility on the server.
  const load = useCallback(async (path: string[], date?: string) => {
    const owner = capture();
    if (request.current || closed.current) return;
    if (!owner) { setView(null); return; }
    const controller = new AbortController();
    request.current = controller;
    const current = () => {
      if (request.current !== controller) return false;
      if (owner.isCurrent()) return true;
      close();
      return false;
    };
    setView(previous => previous && { state: 'loading', path, date: previous.date });
    try {
      const page = await awaitAbortableRequest(controller, signal =>
        apiService.getTomorrowCourtHearingsPage({ cursor: path.at(-1), signal }), 15_000, 'Не удалось получить заседания.');
      if (!current()) return;
      if (!validPage(page, path, date)) {
        if (date) setView({ state: 'expired', path, date });
        else finish();
      } else if (!page.items.length || alreadySeen(userId, page.date)) {
        finish();
      } else {
        setView({ state: 'ready', path, date: page.date, items: page.items, nextCursor: page.nextCursor });
      }
    } catch (error) {
      if (!current()) return;
      const matches = (status: number) => (error as { status?: number } | null)?.status === status || isHttpErrorStatus(error, status);
      // An unavailable startup reminder must not hold up the next one.
      if (!date || matches(401) || matches(403)) finish();
      else setView({ state: [400, 409, 410].some(matches) ? 'expired' : 'failed', path, date });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [capture, close, finish, userId]);

  useEffect(() => {
    const checkSession = () => { if (!capture()) close(); };
    window.addEventListener('storage', checkSession);
    if (alreadySeen(userId, dateKey)) finish();
    else void load([]);
    return () => {
      window.removeEventListener('storage', checkSession);
      request.current?.abort();
      request.current = null;
    };
  }, [capture, close, dateKey, finish, load, userId]);

  const dismiss = () => finish(view?.state === 'ready' && !view.nextCursor && !request.current ? view.date : undefined);
  const keyDown = useModalFocusTrap(panel, !!view, dismiss);
  if (!view) return null;
  const ready = view.state === 'ready' ? view : null;

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/55 p-3" role="presentation">
      <section ref={panel} onKeyDown={keyDown} role="dialog" aria-modal="true" aria-labelledby="tomorrow-court-title" className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-blue-100 bg-blue-50 p-4">
          <div className="flex items-center gap-2">
            <Gavel className="h-5 w-5 text-blue-700" />
            <div>
              <h2 id="tomorrow-court-title" className="text-lg font-bold text-slate-900">Заседания завтра</h2>
              <p aria-live="polite" className="text-xs text-slate-600">{view.date.split('-').reverse().join('.')} · Страница {view.path.length + 1}</p>
            </div>
          </div>
          <button type="button" onClick={dismiss} aria-label="Закрыть" className="rounded-lg p-1.5 text-slate-500 hover:bg-white"><X className="h-5 w-5" /></button>
        </div>
        <div key={view.path.length} className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto">
          {view.state === 'loading' && <p role="status" className="p-4 text-sm text-slate-600">Загружаем заседания…</p>}
          {(view.state === 'failed' || view.state === 'expired') && (
            <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-sm text-amber-900">
              <span>{view.state === 'expired' ? 'Список заседаний нужно обновить.' : 'Не удалось загрузить заседания.'}</span>
              <button type="button" className="font-semibold underline" onClick={() => void (view.state === 'expired' ? load([]) : load(view.path, view.date))}>
                {view.state === 'expired' ? 'С начала' : 'Повторить'}
              </button>
            </div>
          )}
          {ready?.items.map((hearing, index) => (
            <div key={`${hearing.caseId}-${hearing.hearingAt}-${index}`} className="grid gap-2 p-3 sm:grid-cols-[105px_minmax(0,1fr)_auto] sm:items-center">
              <div className="text-sm font-bold text-blue-700">{hearing.allDay ? 'Весь день' : formatDateTimeInTimeZone(hearing.hearingAt, timeZoneId).slice(-5)}</div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-slate-900">{hearing.caseTitle}</div>
                <div className="text-xs text-slate-600">{hearing.courtName || 'Суд не указан'}{hearing.judgeName ? ` · ${hearing.judgeName}` : ' · судья не указан'}{hearing.courtroom ? ` · зал ${hearing.courtroom}` : ''}</div>
                <div className={`text-xs font-semibold ${hearing.documentsPrepared ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {hearing.documentsPrepared ? 'Контрольная задача подготовки завершена' : 'Контрольная задача подготовки не завершена.'}
                </div>
                <div className={`text-xs font-semibold ${hearing.materialsReviewed ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {hearing.materialsReviewed ? 'Материалы к этому заседанию проверены' : 'Материалы не подтверждены в чек-листе дела.'}
                </div>
                <div className={`text-xs font-semibold ${hearing.positionReviewed ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {hearing.positionReviewed ? 'Позиция по делу проверена' : 'Позиция по делу не проверена — откройте дело и подтвердите её после проверки.'}
                </div>
              </div>
              <button type="button" onClick={() => { if (!request.current && dismiss() && capture()) onOpenCase(hearing.caseId); }} className="inline-flex items-center justify-center gap-1 rounded-lg border border-blue-200 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50">К делу <ArrowRight className="h-3.5 w-3.5" /></button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 p-3">
          {(view.path.length > 0 || ready?.nextCursor) && (
            <nav aria-label="Страницы заседаний" className="mr-auto flex gap-2 text-sm">
              <button type="button" disabled={!ready || !view.path.length} className="rounded-lg border px-3 py-2 disabled:opacity-50"
                onClick={event => { if (event.detail < 2) void load(view.path.slice(0, -1), view.date); }}>Назад</button>
              <button type="button" disabled={!ready?.nextCursor} className="rounded-lg border px-3 py-2 disabled:opacity-50"
                onClick={event => { if (event.detail < 2 && ready?.nextCursor) void load([...view.path, ready.nextCursor], view.date); }}>Вперёд</button>
            </nav>
          )}
          <button type="button" onClick={dismiss} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">Позже</button>
          <button type="button" onClick={() => { if (dismiss() && capture()) onOpenCalendar(); }} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700"><CalendarDays className="h-4 w-4" /> {calendarAvailable ? 'В календарь дел' : 'К судебным делам'}</button>
        </div>
      </section>
    </div>
  );
}
