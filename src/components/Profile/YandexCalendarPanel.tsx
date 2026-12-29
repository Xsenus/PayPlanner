import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarCheck, Loader2, Play, RefreshCw, Save, Unlink2 } from 'lucide-react';
import {
  ApiHttpFailure,
  apiService,
  type YandexCalendarPendingChangeDto,
  type UpdateYandexCalendarSettingsRequest,
  type YandexCalendarStatusDto,
} from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type Props = {
  canUseEmployeeCalendarMode?: boolean;
};

const formatDateTime = (value?: string | null) => {
  if (!value) return 'нет данных';

  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
};

const toDateInputValue = (value?: string | null) => (value ? value.slice(0, 10) : '');

export function YandexCalendarPanel({ canUseEmployeeCalendarMode = false }: Props) {
  const toast = useToast();
  const { confirm } = useDialog();
  const popupRef = useRef<Window | null>(null);
  const [status, setStatus] = useState<YandexCalendarStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reviewStale, setReviewStale] = useState(false);
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [form, setForm] = useState<UpdateYandexCalendarSettingsRequest>({
    isEnabled: true,
    syncEnabled: true,
    calendarMode: 'personal',
    conflictResolutionMode: 'latestWins',
    syncFromDate: null,
  });

  const loadStatus = useCallback(async (keepForm = false) => {
    const next = await apiService.getYandexCalendarStatus();
    setStatus(next);
    setReviewStale(false);
    if (!keepForm && next.connection) {
      setForm({
        isEnabled: next.connection.isEnabled,
        syncEnabled: next.connection.syncEnabled,
        calendarMode: next.connection.calendarMode,
        conflictResolutionMode: next.connection.conflictResolutionMode,
        syncFromDate: toDateInputValue(next.connection.syncFromDate) || null,
      });
    }
    return next;
  }, []);

  useEffect(() => {
    setLoading(true);
    void loadStatus()
      .catch((error) => toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить статус Яндекс.Календаря.')))
      .finally(() => setLoading(false));
  }, [loadStatus, toast]);

  useEffect(() => () => {
    if (popupRef.current && !popupRef.current.closed) {
      popupRef.current.close();
    }
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadStatus(reviewStale);
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось обновить статус Яндекс.Календаря.'));
    } finally {
      setRefreshing(false);
    }
  };

  const handleConnect = async () => {
    setConnecting(true);
    try {
      const started = await apiService.startYandexCalendarAuth('/?ppTab=profile');
      popupRef.current = window.open(started.authUrl, 'pp-yandex-calendar-link', 'popup=yes,width=560,height=720');
      if (!popupRef.current) {
        window.location.assign(started.authUrl);
        return;
      }

      const interval = window.setInterval(async () => {
        try {
          const authStatus = await apiService.getYandexCalendarAuthStatus(started.state);
          if (!authStatus.completed) return;

          window.clearInterval(interval);
          if (popupRef.current && !popupRef.current.closed) {
            popupRef.current.close();
          }
          popupRef.current = null;
          setConnecting(false);

          if (authStatus.status === 'completed') {
            await loadStatus();
            toast.success('Яндекс.Календарь подключен.');
            return;
          }

          toast.error(authStatus.detail || 'Не удалось завершить подключение Яндекс.Календаря.');
        } catch (error) {
          window.clearInterval(interval);
          setConnecting(false);
          toast.error(extractDisplayErrorMessage(error, 'Не удалось проверить подключение Яндекс.Календаря.'));
        }
      }, started.pollIntervalMs || 2000);
    } catch (error) {
      setConnecting(false);
      toast.error(extractDisplayErrorMessage(error, 'Не удалось начать подключение Яндекс.Календаря.'));
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const next = await apiService.updateYandexCalendarSettings(form);
      setStatus(next);
      toast.success('Настройки Яндекс.Календаря сохранены.');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить настройки Яндекс.Календаря.'));
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const result = await apiService.syncYandexCalendarNow();
      setStatus(result.status);
      if (result.errorCount > 0) {
        toast.error(result.message);
      } else {
        toast.success(result.message);
      }
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось выполнить синхронизацию Яндекс.Календаря.'));
    } finally {
      setSyncing(false);
    }
  };

  const handleReview = async (change: YandexCalendarPendingChangeDto, accept: boolean) => {
    setResolvingId(change.id);
    try {
      if (change.deleted && accept && !await confirm({
        title: 'Подтвердить удаление события?',
        description: 'Задача останется в CRM. Синхронизация этого события будет отключена.',
        confirmLabel: 'Подтвердить',
        cancelLabel: 'Отмена',
      })) return;

      setStatus(await apiService.resolveYandexCalendarChange(change.id, accept, change.crmVersion));
      toast.success(accept ? 'Решение сохранено.' : 'Сохранена версия CRM.');
    } catch (error) {
      const http = error instanceof ApiHttpFailure ? error : null;
      const unavailable = http?.status === 503 && http.code === 'YandexCalendarReviewUnavailable';
      const uncertain = !http || http.status === 408 || (http.status >= 500 && !unavailable);
      if (uncertain || unavailable || http?.status === 409 || http?.status === 404) {
        // The decision may already have committed. Only read the list, never replay the POST.
        try {
          const fresh = await apiService.getYandexCalendarStatus();
          setStatus(fresh);
          if (uncertain) {
            toast.info(fresh.pendingChanges?.some(item => item.id === change.id)
              ? 'Не удалось подтвердить результат. Изменение ещё в списке. Проверьте его перед повторным решением.'
              : 'Не удалось подтвердить результат. Список обновлён. Проверьте задачу в CRM.');
            return;
          }
        } catch {
          setReviewStale(true);
          if (uncertain) {
            toast.info('Не удалось подтвердить результат и обновить список. Проверьте задачу в CRM перед повторным решением.');
            return;
          }
        }
      }
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить решение по событию.'));
    } finally {
      setResolvingId(null);
    }
  };

  const handleDisconnect = async () => {
    const approved = await confirm({
      title: 'Отключить Яндекс.Календарь?',
      description: 'CRM сначала удалит созданные PayPlanner календари и события в Яндекс.Календаре. Если очистка не пройдёт, подключение останется активным.',
      confirmLabel: 'Отключить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved) return;

    setDisconnecting(true);
    try {
      const next = await apiService.disconnectYandexCalendar();
      setStatus(next);
      toast.success('Яндекс.Календарь отключен.');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось отключить Яндекс.Календарь.'));
    } finally {
      setDisconnecting(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Загружаем Яндекс.Календарь...
        </div>
      </div>
    );
  }

  if (status?.isAvailable === false) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
            <CalendarCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="text-lg font-semibold text-slate-900">Яндекс.Календарь</div>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              Интеграция отключена администратором и сейчас недоступна для подключения.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const connection = status?.connection;
  const busy = refreshing || connecting || saving || syncing || disconnecting || resolvingId !== null;
  const manualFullSyncAvailableAt = connection?.manualFullSyncAvailableAt ?? null;
  const manualFullSyncBlocked = Boolean(
    manualFullSyncAvailableAt && new Date(manualFullSyncAvailableAt).getTime() > Date.now(),
  );
  const manualFullSyncTitle = manualFullSyncBlocked
    ? `Повторную полную синхронизацию можно запустить после ${formatDateTime(manualFullSyncAvailableAt)}`
    : 'Синхронизировать сейчас';

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <CalendarCheck className="h-5 w-5 text-amber-500" />
            Яндекс.Календарь
          </div>
          <div className="mt-1 text-sm text-slate-500">
            Задачи CRM синхронизируются с Яндекс.Календарем текущего пользователя. Изменения из Google, Яндекса и CRM приводятся к одному состоянию через задачи CRM.
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleRefresh()}
          disabled={busy}
          className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-300 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          title="Обновить статус"
          aria-label="Обновить статус"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {!status?.yandexOAuthReady ? (
        <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          OAuth Яндекса пока не настроен администратором. Callback URL: <span className="font-mono">{status?.callbackUrl}</span>
        </div>
      ) : null}

      {!connection ? (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4">
          <div>
            <div className="font-semibold text-slate-900">Календарь не подключен</div>
            <div className="mt-1 text-sm text-slate-500">Подключите аккаунт Яндекса и разрешите доступ к календарю.</div>
          </div>
          <button
            type="button"
            onClick={() => void handleConnect()}
            disabled={!status?.yandexOAuthReady || busy}
            className="inline-flex items-center gap-2 rounded-2xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarCheck className="h-4 w-4" />}
            Подключить
          </button>
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Аккаунт</div>
              <div className="mt-1 truncate text-sm font-semibold text-slate-900">{connection.yandexEmail || connection.displayName || 'Яндекс'}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Последняя синхронизация</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">{formatDateTime(connection.lastIncrementalSyncAt)}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Календари</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">{connection.calendars.length}</div>
            </div>
          </div>

          {connection.lastError ? (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{connection.lastError}</div>
          ) : null}

          {manualFullSyncBlocked ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Повторная полная синхронизация будет доступна после {formatDateTime(manualFullSyncAvailableAt)}. Фоновая синхронизация продолжает работать.
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <label className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
              <span className="font-semibold text-slate-700">Подключение</span>
              <SystemSelect
                value={form.isEnabled ? 'enabled' : 'disabled'}
                onChange={(event) => setForm((current) => ({ ...current, isEnabled: event.target.value === 'enabled' }))}
                className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2"
              >
                <option value="enabled">Включено</option>
                <option value="disabled">Отключено</option>
              </SystemSelect>
            </label>
            <label className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
              <span className="font-semibold text-slate-700">Синхронизация</span>
              <SystemSelect
                aria-label="Синхронизация"
                value={form.syncEnabled ? 'enabled' : 'disabled'}
                onChange={(event) => setForm((current) => ({ ...current, syncEnabled: event.target.value === 'enabled' }))}
                className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2"
              >
                <option value="enabled">Включена</option>
                <option value="disabled">Остановлена</option>
              </SystemSelect>
            </label>
            {canUseEmployeeCalendarMode ? (
              <label className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
                <span className="font-semibold text-slate-700">Режим календарей</span>
                <SystemSelect
                  value={form.calendarMode}
                  onChange={(event) => setForm((current) => ({ ...current, calendarMode: event.target.value }))}
                  className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2"
                >
                  <option value="adminByAssignee">Отдельные календари сотрудников</option>
                  <option value="personal">Один календарь задач</option>
                </SystemSelect>
              </label>
            ) : null}
            <label className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
              <span className="font-semibold text-slate-700">Синхронизировать задачи с даты</span>
              <SystemDateInput
                type="date"
                value={form.syncFromDate ?? ''}
                onChange={(event) => setForm((current) => ({ ...current, syncFromDate: event.target.value || null }))}
                className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2"
              />
              <span className="mt-1 block text-xs text-slate-500">Пустое поле оставляет стандартный диапазон синхронизации.</span>
            </label>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              disabled={busy}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-rose-200 text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60"
              title="Отключить Яндекс.Календарь"
              aria-label="Отключить Яндекс.Календарь"
            >
              {disconnecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unlink2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={busy || manualFullSyncBlocked}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-blue-200 text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
              title={manualFullSyncTitle}
              aria-label={manualFullSyncTitle}
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-blue-600 text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              title="Сохранить настройки"
              aria-label="Сохранить настройки"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            </button>
          </div>

          {connection.calendars.length > 0 ? (
            <div className="overflow-hidden rounded-2xl border border-slate-200">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900">Календари</div>
              <div className="divide-y divide-slate-100">
                {connection.calendars.map((calendar) => (
                  <div key={calendar.id} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,1fr)_180px]">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-800">{calendar.name}</div>
                      <div className="truncate text-xs text-slate-500">{calendar.yandexCalendarId}</div>
                    </div>
                    <div className="text-xs text-slate-500">{formatDateTime(calendar.lastSyncedAt)}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {!!status?.pendingChanges?.length && (
            <section aria-label="Изменения на подтверждение" className="rounded-xl border border-slate-200">
              <h4 className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold">Изменения на подтверждение</h4>
              {reviewStale && (
                <p role="status" className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Список мог измениться. Обновите статус перед следующим решением.
                </p>
              )}
              <div className="divide-y divide-slate-200">
                {status.pendingChanges.map((change) => (
                  <div key={change.id} className="space-y-2 p-3 text-sm">
                    <div className="font-semibold">{change.crmTitle} · №{change.taskId}</div>
                    <div className="text-xs text-slate-600">Яндекс.Календарь{change.calendarName ? ` · ${change.calendarName}` : ''}</div>
                    {change.deleted ? (
                      <p>Событие удалено в Яндекс.Календаре. Задача останется в CRM.</p>
                    ) : (
                      <dl className="grid gap-2 sm:grid-cols-2">
                        <div className="min-w-0 space-y-1 break-words rounded bg-slate-50 p-2">
                          <dt className="font-semibold">Версия CRM</dt>
                          <dd>{change.crmTitle}</dd>
                          {change.descriptionChanged && <dd className="whitespace-pre-wrap">{change.crmDescription || 'Без описания'}</dd>}
                          <dd>{formatDateTime(change.crmStartAt)} · {change.crmDurationMinutes} мин</dd>
                        </div>
                        <div className="min-w-0 space-y-1 break-words rounded bg-slate-50 p-2">
                          <dt className="font-semibold">Версия Яндекс.Календаря</dt>
                          <dd>{change.title ?? change.crmTitle}</dd>
                          {change.descriptionChanged && <dd className="whitespace-pre-wrap">{change.description || 'Без описания'}</dd>}
                          <dd>{formatDateTime(change.startAt ?? change.crmStartAt)} · {change.durationMinutes ?? change.crmDurationMinutes} мин</dd>
                        </div>
                      </dl>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy || reviewStale}
                        onClick={() => void handleReview(change, true)}
                        className="rounded-lg bg-sky-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                        {change.deleted ? 'Подтвердить удаление события' : 'Принять изменения'}
                      </button>
                      <button type="button" disabled={busy || reviewStale}
                        onClick={() => void handleReview(change, false)}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold disabled:opacity-50">
                        {change.deleted ? 'Восстановить событие' : 'Оставить версию CRM'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {status?.recentLogs.length ? (
            <div className="overflow-hidden rounded-2xl border border-slate-200">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900">Последние события</div>
              <div className="divide-y divide-slate-100">
                {status.recentLogs.slice(0, 8).map((log) => (
                  <div key={log.id} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[150px_minmax(0,1fr)_120px]">
                    <div className="text-xs text-slate-500">{formatDateTime(log.createdAt)}</div>
                    <div className="min-w-0 truncate text-slate-800">{log.message}</div>
                    <div className={log.status === 'error' ? 'text-rose-600' : 'text-slate-600'}>
                      {({ error: 'Ошибка', pending: 'На подтверждении', superseded: 'Обновлено',
                        accepted: 'Подтверждено', rejected: 'Отклонено', skip: 'Пропущено' } as Record<string, string>)[log.status] ?? 'Успешно'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
