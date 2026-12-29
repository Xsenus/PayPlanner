import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type CalendarSyncQueueEntryDto, type CalendarSyncQueuePageDto } from '../../services/api';
import { isHttpErrorStatus } from '../../utils/errorUtils';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { ConfirmDialog } from '../ui/ConfirmDialog';

const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const pageSize = 20;

function providerName(provider: CalendarSyncQueueEntryDto['provider']) {
  if (provider === 'google-calendar') return 'Google Calendar';
  if (provider === 'yandex-calendar') return 'Яндекс Календарь';
  return null;
}

function canRetry(item: CalendarSyncQueueEntryDto) {
  return item.status === 'failed' && item.canRetry === true && providerName(item.provider) !== null;
}

function hasStatus(error: unknown, code: number) {
  return (error as { status?: number } | null)?.status === code || isHttpErrorStatus(error, code);
}

type Props = { formatDate: (value: string) => string; onDenied: () => void };

export function CalendarSyncQueue({ formatDate, onDenied }: Props) {
  const { begin, busy, capture, invalidate } = useDocumentDeliveryOwner('calendar-sync-queue');
  const [page, setPage] = useState<CalendarSyncQueuePageDto | null>(null);
  const [selected, setSelected] = useState<CalendarSyncQueueEntryDto | null>(null);
  const [error, setError] = useState('');
  const [queued, setQueued] = useState(false);

  useEffect(() => {
    const roleChanged = (event: Event) => {
      if ((event as CustomEvent<UserNotificationsChangedDetail>).detail?.reason !== 'user-role-changed') return;
      invalidate();
      onDenied();
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, roleChanged);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, roleChanged);
  }, [invalidate, onDenied]);

  // A single owner covers the POST and its follow-up read. Never repeat the POST on a failed read.
  const load = async (beforeId?: string, retry?: CalendarSyncQueueEntryDto) => {
    if (retry && (retry !== selected || !page?.items.includes(retry) || !canRetry(retry))) return;
    if (!capture()) return onDenied();
    const owner = begin(retry ? 'retry' : 'load');
    if (!owner) return;
    setSelected(null);
    setQueued(false);
    setError('');
    setPage(null);
    let submitting = Boolean(retry);
    try {
      if (retry) {
        await apiService.retryCalendarSyncRequest(retry.id);
        if (!owner.isCurrent()) return;
        submitting = false;
        setQueued(true);
      }
      const result = await apiService.getCalendarSyncQueue(beforeId);
      if (!owner.isCurrent()) return;
      if (!Array.isArray(result.items) || result.items.length > pageSize
        || !Number.isSafeInteger(result.pending) || result.pending < 0
        || result.items.some(item => typeof item.id !== 'string' || !item.id)
        || (result.nextBeforeId != null && (!result.nextBeforeId || result.nextBeforeId === beforeId))) {
        throw new Error('Некорректная страница очереди.');
      }
      setPage(result);
    } catch (reason) {
      if (!owner.isCurrent()) return;
      if (hasStatus(reason, 401) || hasStatus(reason, 403)) return onDenied();
      if (!submitting) setError('Не удалось загрузить очередь. Повторите загрузку.');
      else if (hasStatus(reason, 404) || hasStatus(reason, 409)) setError('Запись изменилась или недоступна. Обновите очередь.');
      else setError('Постановка в очередь не подтверждена. Обновите очередь перед повторной попыткой.');
    } finally {
      owner.finish();
    }
  };

  const disabled = busy || selected !== null;
  const cursor = page?.nextBeforeId;
  return (
    <section aria-label="Очередь синхронизации" aria-busy={busy} className="mt-5 space-y-3 rounded-2xl border border-gray-200 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h5 className="font-semibold text-gray-900">Очередь синхронизации</h5>
          <p className="mt-1 text-xs text-gray-600">Проверьте, почему остановилась передача задач во внешние календари.</p>
        </div>
        <button type="button" className={buttonClass} disabled={disabled} onClick={() => void load()}>
          {page || error || busy ? 'Обновить очередь' : 'Показать очередь'}
        </button>
      </div>
      {queued && <p role="status" className="text-emerald-800">Повтор поставлен в очередь. Результат синхронизации проверьте в журнале.</p>}
      {busy && <p role="status" className="text-gray-600">Обновляем очередь…</p>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {page && (
        <>
          <p className="font-medium">В ожидании или в работе — {page.pending}</p>
          {page.items.length === 0 ? <p role="status">Остановленных попыток нет.</p> : (
            <ul className="max-h-96 divide-y divide-gray-200 overflow-auto" aria-label="Остановленные попытки">
              {page.items.map(item => (
                <li key={item.id} className="flex flex-wrap items-center gap-2 py-2">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="font-medium">Задача №{item.taskId} · {providerName(item.provider) ?? 'Календарь не определён'}</p>
                    <p className="text-xs text-gray-600">{formatDate(item.updatedAt)} · Попыток — {item.attemptCount}</p>
                    <p className="mt-1 text-xs font-semibold text-amber-800">
                      {item.status === 'failed' ? 'Передача остановлена' : 'Результат не подтверждён'}
                    </p>
                    <p className="break-words text-xs text-gray-700">{item.message}</p>
                  </div>
                  {canRetry(item) && (
                    <button type="button" className={buttonClass} disabled={disabled}
                      aria-label={`Повторить синхронизацию задачи №${item.taskId} с ${providerName(item.provider)}`}
                      onClick={() => setSelected(item)}>
                      Повторить
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <button type="button" className={buttonClass} disabled={disabled} onClick={() => void load(cursor)}>
              Показать ещё
            </button>
          )}
        </>
      )}
      <ConfirmDialog
        open={selected !== null}
        title="Повторить синхронизацию?"
        description={selected
          ? `Актуальное состояние задачи №${selected.taskId} будет повторно отправлено только в ${providerName(selected.provider)} для доступных подключений. Поставить задачу в очередь?`
          : undefined}
        confirmLabel="Поставить в очередь"
        onCancel={() => setSelected(null)}
        onConfirm={() => { if (selected) void load(undefined, selected); }}
      />
    </section>
  );
}
