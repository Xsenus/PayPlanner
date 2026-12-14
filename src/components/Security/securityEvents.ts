import type { SecurityEvent } from '../../types/securityCenter';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

export const eventNames: Record<string, string> = {
  login: 'Вход', failed: 'Неудачный вход', logout: 'Выход', refresh: 'Обновление сеанса',
  expired: 'Истечение сеанса', revoked: 'Принудительное завершение', newDevice: 'Новое устройство',
  switch: 'Смена пользователя', concurrent: 'Одновременные сеансы', outsideHours: 'Вход вне рабочего времени',
  denied: 'Отказ в доступе', policy: 'Изменение правил', totp: 'Двухфакторная защита',
  device: 'Изменение устройства', reviewed: 'Проверка события', activity: 'Действие пользователя',
};
export const eventName = (kind: string) => Object.hasOwn(eventNames, kind) ? eventNames[kind] : 'Другое событие';
export const date = (value: string, timeZoneId: string) => formatDateTimeInTimeZone(value, timeZoneId) || '—';

function csvCell(value?: string | null) {
  const text = value ?? '';
  const safe = /^\s*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function eventPageCsv(events: SecurityEvent[], timeZoneId: string) {
  return '\ufeff' + [
    ['Время (' + timeZoneId + ')', 'Событие', 'Пользователь', 'Устройство', 'IP', 'Браузер', 'Описание', 'Проверил', 'Комментарий'],
    ...events.map(row => [date(row.at, timeZoneId), eventName(row.kind), row.userName, row.deviceName, row.ip, row.browser, row.detail, row.reviewedBy, row.comment]),
  ].map(line => line.map(csvCell).join(';')).join('\r\n');
}

export function exportEvents(events: SecurityEvent[], timeZoneId: string) {
  const url = URL.createObjectURL(new Blob([eventPageCsv(events, timeZoneId)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'security-events.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
