import {
  ApiHttpFailure,
  type GoogleCalendarSyncLogDto,
  type GoogleCalendarSyncNowResultDto,
  type YandexCalendarSyncLogDto,
  type YandexCalendarSyncNowResultDto,
} from '../../services/api';

export const calendarSyncError = 'Не удалось синхронизировать календарь. Проверьте подключение и доступ к календарю.';

// Older servers can include provider responses, URLs or exception text in these fields.
// Keep the profile independent of the wording and contents of those responses.
export function calendarRequestError(error: unknown, fallback: string) {
  if (error instanceof ApiHttpFailure) {
    if (error.status === 401) return 'Сессия истекла. Войдите снова.';
    if (error.status === 403) return 'Недостаточно прав для выполнения действия.';
    if (error.status === 429) return 'Слишком много запросов. Обновите статус и повторите попытку позже.';
  }
  return fallback;
}

export function calendarSyncOutcome(result: GoogleCalendarSyncNowResultDto | YandexCalendarSyncNowResultDto) {
  const { connection, isAvailable } = result.status;
  if (!isAvailable || !connection?.isEnabled || !connection.syncEnabled) {
    return { success: false, message: 'Синхронизация отключена. Проверьте настройки подключения.' };
  }
  if (result.errorCount !== 0 || connection.lastError) {
    return { success: false, message: 'Синхронизация завершена с ошибками.' };
  }
  return { success: true, message: 'Синхронизация выполнена.' };
}

const operationLabels = new Map([
  ['create-event', 'Создание события'],
  ['update-event', 'Обновление события'],
  ['delete-event', 'Удаление события'],
  ['create-task', 'Создание задачи в CRM'],
  ['update-task', 'Обновление задачи в CRM'],
  ['deadline-request', 'Согласование срока'],
  ['review-external-change', 'Согласование изменений события'],
  ['detach', 'Отвязка события'],
  ['skip', 'Обработка изменений по правилу конфликтов'],
  ['upsert', 'Создание или обновление события'],
  ['import', 'Чтение изменений календаря'],
  ['ensure-calendars', 'Подготовка подключения'],
  ['connection-recovered', 'Восстановление синхронизации'],
  ['create-calendar', 'Создание календаря сотрудника'],
  ['delete-calendar', 'Удаление календаря сотрудника'],
  ['delete-calendar-missing', 'Проверка удалённого календаря'],
  ['cleanup-user-calendars', 'Очистка календарей сотрудника'],
  ['duplicate-cleanup', 'Удаление повторяющихся событий'],
  ['settings-updated', 'Изменение настроек'],
  ['disable-sync', 'Отключение синхронизации'],
  ['sync-now', 'Ручной запуск синхронизации'],
  ['oauth-connected', 'Подключение календаря'],
]);

const statusLabels = new Map([
  ['success', 'Успешно'],
  ['error', 'Ошибка'],
  ['failed', 'Ошибка'],
  ['warning', 'Внимание'],
  ['skip', 'Пропущено'],
  ['skipped', 'Пропущено'],
  ['pending', 'На подтверждении'],
  ['superseded', 'Обновлено'],
  ['accepted', 'Подтверждено'],
  ['rejected', 'Отклонено'],
  ['unknown-outcome', 'Результат не подтверждён'],
]);

export function calendarPanelLog(log: GoogleCalendarSyncLogDto | YandexCalendarSyncLogDto) {
  const status = log.status === 'success' && log.operation === 'skip' ? 'skip' : log.status;
  const failed = status === 'error' || status === 'failed';
  const operation = operationLabels.get(log.operation) ?? 'Синхронизация календаря';
  return {
    id: log.id,
    createdAt: log.createdAt,
    label: statusLabels.get(status) ?? 'Статус неизвестен',
    color: failed ? 'text-rose-600' : status === 'success' ? 'text-emerald-600' : 'text-slate-600',
    operation,
    error: failed ? 'Не удалось выполнить операцию. Проверьте доступ к календарю.' : null,
  };
}
