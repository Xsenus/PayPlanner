import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import type { CourtSchedulerStatus } from '../../types/courtMonitoring';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

const labels: Record<CourtSchedulerStatus['state'], string> = {
  'background-off': 'Фоновые службы отключены на сервере',
  disabled: 'Планировщик выключен в настройках',
  'feature-off': 'Внешняя синхронизация судов отключена на сервере',
  running: 'Планировщик обрабатывает пакет',
  unavailable: 'Запуск планировщика не подтверждён',
  failed: 'Последний запуск планировщика завершился ошибкой',
  'no-admin': 'Для фоновой проверки нужен активный администратор',
  scheduled: 'Планировщик включён',
};

export function CourtSchedulerStatusLine({ scheduler }: { scheduler: CourtSchedulerStatus }) {
  const timeZone = useUserTimeZone();
  const { state, intervalMinutes, batchSize, nextBatchAt, runningSince } = scheduler;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-600">
      <span className={state === 'running' || state === 'scheduled' ? 'font-medium text-emerald-800' : 'font-medium text-amber-800'}>
        {labels[state]}
        {runningSince ? ` с ${formatDateTimeInTimeZone(runningSince, timeZone)}` : ''}
      </span>
      <span>Интервал {intervalMinutes} мин · до {batchSize} дел за запуск</span>
      {nextBatchAt ? <span>Следующий пакет примерно {formatDateTimeInTimeZone(nextBatchAt, timeZone)}</span> : null}
    </div>
  );
}
