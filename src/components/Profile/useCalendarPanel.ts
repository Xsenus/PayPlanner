import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import {
  ApiHttpFailure,
  type CalendarPendingChangeDto,
  type GoogleCalendarStatusDto,
  type GoogleCalendarSyncNowResultDto,
  type GoogleCalendarStartAuthResponseDto,
  type GoogleCalendarAuthStatusDto,
  type UpdateGoogleCalendarSettingsRequest,
  type UpdateYandexCalendarSettingsRequest,
  type YandexCalendarAuthStatusDto,
  type YandexCalendarStartAuthResponseDto,
  type YandexCalendarStatusDto,
  type YandexCalendarSyncNowResultDto,
} from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import { calendarRequestError, calendarSyncError, calendarSyncOutcome } from './calendarPanelDiagnostics';

export interface CalendarPanelProps {
  scope: string;
  canView: boolean;
  canEdit: boolean;
  canUseEmployeeCalendarMode?: boolean;
}

type Settings = UpdateGoogleCalendarSettingsRequest | UpdateYandexCalendarSettingsRequest;
type Status = GoogleCalendarStatusDto | YandexCalendarStatusDto;
type Activity = 'loading' | 'refreshing' | 'connecting' | 'saving' | 'syncing' | 'disconnecting' | 'reviewing';

export interface CalendarPanelProvider<S extends Status> {
  name: string;
  genitive: string;
  popupName: string;
  refreshUnconfirmedReview?: boolean;
  getStatus(): Promise<S>;
  startAuth(): Promise<GoogleCalendarStartAuthResponseDto | YandexCalendarStartAuthResponseDto>;
  pollAuth(state: string): Promise<GoogleCalendarAuthStatusDto | YandexCalendarAuthStatusDto>;
  save(settings: Settings): Promise<S>;
  sync(): Promise<(GoogleCalendarSyncNowResultDto | YandexCalendarSyncNowResultDto) & { status: S }>;
  disconnect(): Promise<S>;
  resolve(id: number, accept: boolean, crmVersion: string): Promise<S>;
}

// A different profile, permission set or login must start with an empty panel.
export function calendarPanelKey({ scope, canView, canEdit, canUseEmployeeCalendarMode }: CalendarPanelProps) {
  if (!canView || !scope) return null;
  const session = captureAuthSessionIdentity();
  return session.authenticated ? JSON.stringify([scope, session, canEdit, canUseEmployeeCalendarMode]) : null;
}

function waitForPoll(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const stop = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve();
    };
    const timer = window.setTimeout(stop, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

type CurrentAction = { current: () => boolean; signal: AbortSignal };

export function useCalendarPanel<S extends Status>(provider: CalendarPanelProvider<S>, canEdit: boolean) {
  const toast = useToast();
  const { confirm } = useDialog();
  const [session] = useState(captureAuthSessionIdentity);
  const [reviewStale, setReviewStale] = useState(false);
  const [status, setStatus] = useState<S | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity | null>('loading');
  const [form, setForm] = useState<Settings>({
    isEnabled: true, syncEnabled: true, calendarMode: 'personal',
    conflictResolutionMode: 'latestWins', syncFromDate: null,
  });
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const readStatus = useCallback(async ({ current }: CurrentAction) => {
    setActivity('loading');
    setStatus(null);
    try {
      const next = await provider.getStatus();
      if (!current()) return;
      setStatus(next);
      setLoadError(null);
      const connection = next.connection;
      if (connection) {
        setForm({
          isEnabled: connection.isEnabled,
          syncEnabled: connection.syncEnabled,
          calendarMode: connection.calendarMode,
          conflictResolutionMode: connection.conflictResolutionMode,
          syncFromDate: connection.syncFromDate?.slice(0, 10) || null,
        });
      }
      return next;
    } catch (error) {
      if (current()) setLoadError(calendarRequestError(error, `Не удалось загрузить статус ${provider.genitive}.`));
    }
  }, [provider]);

  // Serialize every status writer, including the time spent awaiting a confirmation.
  const run = useCallback(async (kind: Activity, fallback: string, work: (action: CurrentAction) => Promise<unknown>) => {
    if (!mounted.current || active.current || (kind !== 'loading' && !canEdit) || !isAuthSessionIdentityCurrent(session)) return;
    const controller = new AbortController();
    active.current = controller;
    setActivity(kind);
    const current = () => !controller.signal.aborted && isAuthSessionIdentityCurrent(session);
    const action = { current, signal: controller.signal };
    try {
      await work(action);
    } catch (error) {
      if (!current()) return;
      const code = error instanceof ApiHttpFailure ? error.status : undefined;
      if (code === 401 || code === 403) {
        setStatus(null);
        setLoadError(calendarRequestError(error, fallback));
      } else if (kind === 'reviewing' && (code === 404 || code === 409)) {
        // The task may no longer be visible. Never offer the old proposal again.
        const details = error instanceof ApiHttpFailure ? error.details : undefined;
        toast.error(code === 409 && details && typeof details === 'object'
          && 'code' in details && details.code === 'calendarTaskPolicy'
          ? 'Изменение не применено. Проверьте срок, статус и согласование в карточке задачи.'
          : 'Событие или задача изменились. Проверьте изменения снова.');
        await readStatus(action);
        return;
      }
      toast.error(calendarRequestError(error, fallback));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setActivity(null);
      }
    }
  }, [canEdit, readStatus, session, toast]);

  const refreshStatus = useCallback(() => run('loading', '', readStatus), [readStatus, run]);
  useEffect(() => { void refreshStatus(); }, [refreshStatus]);

  // A lost reply can follow a committed decision. Read once and keep the
  // settings draft. A rejected session or task must retire the old proposal.
  const refreshDecisions = async ({ current }: CurrentAction) => {
    try {
      const fresh = await provider.getStatus();
      if (!current()) return;
      setStatus(fresh);
      setReviewStale(false);
      setLoadError(null);
      return fresh;
    } catch (error) {
      if (!current()) return;
      if (error instanceof ApiHttpFailure && [401, 403, 404, 409].includes(error.status)) {
        setStatus(null);
        setReviewStale(false);
        setLoadError(calendarRequestError(error, 'Не удалось проверить доступ к календарю.'));
        return;
      }
      setReviewStale(true);
      throw error;
    }
  };
  const handleRefresh = () => reviewStale
    ? run('refreshing', 'Не удалось обновить статус календаря.', refreshDecisions)
    : refreshStatus();

  const handleConnect = () => run('connecting', `Не удалось подключить ${provider.name}.`, async action => {
    const started = await provider.startAuth();
    if (!action.current()) return;
    const popup = window.open(started.authUrl, provider.popupName, 'popup=yes,width=560,height=720');
    if (!popup) {
      window.location.assign(started.authUrl);
      return;
    }
    const close = () => { if (!popup.closed) popup.close(); };
    action.signal.addEventListener('abort', close, { once: true });
    try {
      while (action.current()) {
        await waitForPoll(started.pollIntervalMs || 2000, action.signal);
        if (!action.current()) return;
        const auth = await provider.pollAuth(started.state);
        if (!action.current()) return;
        if (!auth.completed) continue;
        if (auth.status === 'completed') {
          const next = await readStatus(action);
          if (action.current() && next?.connection) toast.success(`${provider.name} подключён.`);
        } else {
          toast.error(auth.status === 'expired'
            ? 'Срок подтверждения истёк. Начните подключение заново.'
            : `Не удалось завершить подключение ${provider.genitive}.`);
        }
        return;
      }
    } finally {
      action.signal.removeEventListener('abort', close);
      if (!action.signal.aborted) close();
    }
  });

  const handleSave = () => run('saving', `Не удалось сохранить настройки ${provider.genitive}.`, async ({ current }) => {
    const next = await provider.save(form);
    if (!current()) return;
    setStatus(next);
    // Google may enforce a different conflict rule through the administrator policy.
    if ('googleOAuthReady' in next && next.connection && next.connection.conflictResolutionMode !== form.conflictResolutionMode) {
      setForm({ ...form, conflictResolutionMode: next.connection.conflictResolutionMode });
      toast.error('Выбранное правило конфликтов не применено. В форме показано действующее правило.');
      return;
    }
    toast.success(`Настройки ${provider.genitive} сохранены.`);
  });

  const handleSync = () => run('syncing', calendarSyncError, async ({ current }) => {
    const result = await provider.sync();
    if (!current()) return;
    setStatus(result.status);
    const outcome = calendarSyncOutcome(result);
    if (outcome.success) toast.success(outcome.message);
    else toast.error(outcome.message);
  });

  const handleDisconnect = () => run('disconnecting',
    `Не удалось отключить ${provider.name}. Проверьте доступ к календарю и обновите статус.`,
    async ({ current, signal }) => {
      const approved = await confirm({
        signal, title: `Отключить ${provider.name}?`,
        description: `CRM сначала удалит из ${provider.genitive} календари и события, созданные PayPlanner. Если очистка не пройдёт, подключение останется активным.`,
        confirmLabel: 'Отключить', cancelLabel: 'Отмена', variant: 'danger',
      });
      if (!approved || !current()) return;
      const next = await provider.disconnect();
      if (!current()) return;
      setStatus(next);
      toast.success(`${provider.name} отключён.`);
    });

  const handleReview = (change: CalendarPendingChangeDto, accept: boolean) =>
    run('reviewing', 'Не удалось сохранить решение по событию.', async ({ current, signal }) => {
      if (reviewStale || !status?.connection?.isEnabled || !status.connection.syncEnabled
          || !status.pendingChanges?.some(proposal => proposal === change)) return;
      if (change.deleted && accept && !await confirm({
        signal, title: 'Подтвердить удаление события?',
        description: 'Задача останется в CRM. Синхронизация этого события будет отключена.',
        confirmLabel: 'Подтвердить', cancelLabel: 'Отмена',
      })) return;
      if (!current()) return;
      let next: S;
      try {
        next = await provider.resolve(change.id, accept, change.crmVersion);
      } catch (error) {
        if (!current()) return;
        const http = error instanceof ApiHttpFailure ? error : null;
        const unavailable = http?.status === 503 && http.code === 'YandexCalendarReviewUnavailable';
        if (!provider.refreshUnconfirmedReview || (http && http.status !== 408 && http.status < 500)) throw error;

        let fresh: S | undefined;
        try {
          fresh = await refreshDecisions({ current, signal });
          if (!fresh) return;
        } catch {
          if (!current()) return;
        }
        if (!current()) return;
        if (unavailable) {
          toast.error('Проверка изменения временно недоступна. Проверьте список перед повторным решением.');
        } else if (!fresh) {
          toast.info('Не удалось подтвердить результат и обновить список. Проверьте задачу в CRM перед повторным решением.');
        } else {
          toast.info(fresh.pendingChanges?.some(item => item.id === change.id)
            ? 'Не удалось подтвердить результат. Изменение ещё в списке. Проверьте его перед повторным решением.'
            : 'Не удалось подтвердить результат. Список обновлён. Проверьте задачу в CRM.');
        }
        return;
      }
      if (!current()) return;
      setStatus(next);
      toast.success(accept ? 'Решение сохранено.' : 'Сохранена версия CRM.');
    });

  return {
    current: isAuthSessionIdentityCurrent(session), status, form, setForm, loadError, refreshStatus: handleRefresh, reviewStale,
    handleConnect, handleSave, handleSync, handleDisconnect, handleReview,
    busy: activity !== null, loading: activity === 'loading', connecting: activity === 'connecting',
    saving: activity === 'saving', syncing: activity === 'syncing', disconnecting: activity === 'disconnecting',
  };
}
