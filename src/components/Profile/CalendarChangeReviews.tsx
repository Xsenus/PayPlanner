import type { CalendarPendingChangeDto, GoogleCalendarPendingChangeDto } from '../../services/api';
import { taskStatusOptions } from '../../utils/taskStatusClass';

type Props = {
  readOnly: boolean;
  formatDateTime: (value: string) => string;
  onReview: (change: CalendarPendingChangeDto, accept: boolean) => Promise<void>;
} & (
  | { provider: 'google'; changes: GoogleCalendarPendingChangeDto[] }
  | { provider: 'yandex'; changes: CalendarPendingChangeDto[] }
);

function statusLabel(value: string) {
  return taskStatusOptions.find(option => option.value === value)?.label ?? 'Неизвестный статус';
}

export function CalendarChangeReviews({ provider, changes, readOnly, formatDateTime, onReview }: Props) {
  const google = provider === 'google';
  const name = google ? 'Google Calendar' : 'Яндекс.Календарь';
  return (
    <section aria-label={google ? 'Изменения на подтверждение в Google Calendar' : 'Изменения на подтверждение'}
      className="rounded-xl border border-slate-200">
      <h4 className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold">Изменения на подтверждение</h4>
      <div className="divide-y divide-slate-200">
        {changes.map((change: CalendarPendingChangeDto | GoogleCalendarPendingChangeDto) => {
          const statuses = google && 'crmStatus' in change && change.status != null && change.status !== change.crmStatus
            ? { crm: statusLabel(change.crmStatus), proposed: statusLabel(change.status) }
            : null;
          const showDescription = !google && change.descriptionChanged;
          return (
            <div key={change.id} className="space-y-2 p-3 text-sm">
              <div className="break-words font-semibold">{change.crmTitle} · №{change.taskId}</div>
              <div className="break-words text-xs text-slate-600">{name}{change.calendarName ? ` · ${change.calendarName}` : ''}</div>
              {change.deleted ? (
                <p>{google
                  ? 'Событие удалено в Google Calendar. Подтверждение отключит синхронизацию события. Задача останется в CRM.'
                  : 'Событие удалено в Яндекс.Календаре. Задача останется в CRM.'}</p>
              ) : (
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1 break-words rounded bg-slate-50 p-2">
                    <dt className="font-semibold">Версия CRM</dt>
                    <dd>{change.crmTitle}</dd>
                    {showDescription && <dd className="whitespace-pre-wrap">{change.crmDescription || 'Без описания'}</dd>}
                    {statuses && <dd>Статус <strong>{statuses.crm}</strong></dd>}
                    <dd>{formatDateTime(change.crmStartAt)} · {change.crmDurationMinutes} мин</dd>
                  </div>
                  <div className="min-w-0 space-y-1 break-words rounded bg-slate-50 p-2">
                    <dt className="font-semibold">{google ? 'Версия Google Calendar' : 'Версия Яндекс.Календаря'}</dt>
                    <dd>{change.title ?? change.crmTitle}</dd>
                    {showDescription && <dd className="whitespace-pre-wrap">{change.description || 'Без описания'}</dd>}
                    {statuses && <dd>Статус <strong>{statuses.proposed}</strong></dd>}
                    <dd>{formatDateTime(change.startAt ?? change.crmStartAt)} · {change.durationMinutes ?? change.crmDurationMinutes} мин</dd>
                  </div>
                </dl>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={readOnly}
                  onClick={() => void onReview(change, true)}
                  className="rounded-lg bg-sky-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
                  {change.deleted ? 'Подтвердить удаление события' : 'Принять изменения'}
                </button>
                <button type="button" disabled={readOnly}
                  onClick={() => void onReview(change, false)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold disabled:opacity-50">
                  {change.deleted ? 'Восстановить событие' : 'Оставить версию CRM'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
