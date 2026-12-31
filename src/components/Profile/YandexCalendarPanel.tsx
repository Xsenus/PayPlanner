import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { CalendarCheck, Loader2, Play, RefreshCw, Save, Unlink2 } from 'lucide-react';
import { apiService, type YandexCalendarStatusDto } from '../../services/api';
import { CalendarChangeReviews } from './CalendarChangeReviews';
import { calendarPanelLog, calendarSyncError } from './calendarPanelDiagnostics';
import { calendarPanelKey, useCalendarPanel, type CalendarPanelProps, type CalendarPanelProvider } from './useCalendarPanel';

const provider: CalendarPanelProvider<YandexCalendarStatusDto> = {
  name: 'Яндекс.Календарь',
  refreshUnconfirmedReview: true,
  genitive: 'Яндекс.Календаря',
  popupName: 'pp-yandex-calendar-link',
  getStatus: () => apiService.getYandexCalendarStatus(),
  startAuth: () => apiService.startYandexCalendarAuth('/?ppTab=profile'),
  pollAuth: state => apiService.getYandexCalendarAuthStatus(state),
  save: settings => apiService.updateYandexCalendarSettings(settings),
  sync: () => apiService.syncYandexCalendarNow(),
  disconnect: () => apiService.disconnectYandexCalendar(),
  resolve: (id, accept, version) => apiService.resolveYandexCalendarChange(id, accept, version),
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

export function YandexCalendarPanel(props: CalendarPanelProps) {
  const key = calendarPanelKey(props);
  return key ? <YandexCalendarView key={key} {...props} /> : null;
}

function YandexCalendarView({ canEdit, canUseEmployeeCalendarMode = false }: CalendarPanelProps) {
  const {
    current, status, form, setForm, loadError, refreshStatus, reviewStale, busy, loading, connecting, saving, syncing, disconnecting,
    handleConnect, handleSave, handleSync, handleDisconnect, handleReview,
  } = useCalendarPanel(provider, canEdit);
  if (!current) return null;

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

  if (loadError) {
    return (
      <div role="alert" className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
        <p>{loadError}</p>
        <button type="button" onClick={() => void refreshStatus()} className="font-semibold underline">
          Обновить статус Яндекс.Календаря
        </button>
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
  const readOnly = !canEdit || busy || reviewStale;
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
          onClick={() => void refreshStatus()}
          disabled={busy}
          className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-300 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          title="Обновить статус"
          aria-label="Обновить статус"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {!canEdit && <p className="text-sm text-slate-600">Только просмотр. Для изменений нужны права редактирования календаря.</p>}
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
            disabled={!status?.yandexOAuthReady || readOnly}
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
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Последняя отметка синхронизации</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">{formatDateTime(connection.lastIncrementalSyncAt)}</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Календари</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">{connection.calendars.length}</div>
            </div>
          </div>

          {connection.lastError ? (
            <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{calendarSyncError}</div>
          ) : null}

          {manualFullSyncBlocked ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Повторная полная синхронизация будет доступна после {formatDateTime(manualFullSyncAvailableAt)}.
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <label className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
              <span className="font-semibold text-slate-700">Подключение</span>
              <SystemSelect
                disabled={readOnly}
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
                disabled={readOnly}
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
                  disabled={readOnly}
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
                disabled={readOnly}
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
              disabled={readOnly}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-rose-200 text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60"
              title="Отключить Яндекс.Календарь"
              aria-label="Отключить Яндекс.Календарь"
            >
              {disconnecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unlink2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={readOnly || manualFullSyncBlocked}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-blue-200 text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
              title={manualFullSyncTitle}
              aria-label={manualFullSyncTitle}
            >
              {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={readOnly}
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
                    <div className="text-xs text-slate-500">
                      {formatDateTime(calendar.lastSyncedAt)}
                      {calendar.lastError && <p className="text-rose-700">Ошибка синхронизации. Проверьте доступ к этому календарю.</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {reviewStale && (
            <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Список мог измениться. Обновите статус перед следующим решением.
            </p>
          )}
          {connection.isEnabled && connection.syncEnabled && !!status?.pendingChanges?.length && (
            <CalendarChangeReviews provider="yandex" changes={status.pendingChanges} readOnly={readOnly}
              formatDateTime={formatDateTime} onReview={handleReview} />
          )}

          {status?.recentLogs.length ? (
            <div className="overflow-hidden rounded-2xl border border-slate-200">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900">Последние события</div>
              <div className="divide-y divide-slate-100">
                {status.recentLogs.slice(0, 8).map(calendarPanelLog).map((log) => (
                  <div key={log.id} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[150px_minmax(0,1fr)_120px]">
                    <div className="text-xs text-slate-500">{formatDateTime(log.createdAt)}</div>
                    <div className="min-w-0 break-words text-slate-800">
                      {log.operation}
                      {log.error && <p className="text-xs text-rose-700">{log.error}</p>}
                    </div>
                    <div className={log.color}>{log.label}</div>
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
