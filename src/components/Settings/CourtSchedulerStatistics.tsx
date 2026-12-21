import { useDictionarySnapshot } from '../../hooks/useDictionarySnapshot';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type { CourtSchedulerOverview } from '../../types/courtMonitoring';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { CourtSchedulerStatusLine } from '../Cases/CourtSchedulerStatusLine';

async function loadOverview(signal: AbortSignal) {
  return apiService.getCourtSchedulerOverview(signal);
}

export function CourtSchedulerStatistics() {
  const timeZone = useUserTimeZone();
  const { value, loading, error } = useDictionarySnapshot<CourtSchedulerOverview | null>(loadOverview, null, undefined, false);
  if (loading) return <p className="mt-3 text-xs text-slate-500">Загружаем состояние планировщика…</p>;
  if (error || !value?.scheduler) return <p className="mt-3 text-xs text-amber-800">Состояние планировщика недоступно. Обновите настройки.</p>;

  const { scheduler, totals } = value;
  const batch = totals?.lastBatch;
  return (
    <section aria-label="Статистика судебной синхронизации" className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
      <CourtSchedulerStatusLine scheduler={scheduler} />
      <p>Планировщик берёт дела по очереди. Интервал отсчитывается с конца пакета. Новые настройки применятся при очередном запуске.</p>
      {totals ? (
        <dl className="grid gap-3 border-t border-slate-200 pt-2 sm:grid-cols-2">
          <div>
            <dt className="font-semibold text-slate-900">Открытые дела со ссылкой</dt>
            <dd>Мониторинг включён · {totals.monitoringEnabled} · На паузе · {totals.paused}</dd>
            <dd className={totals.sourceErrors ? 'text-rose-800' : ''}>С ошибкой · {totals.sourceErrors}, из них более суток · {totals.stalled}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-900">Последний фоновый пакет</dt>
            {batch ? (
              <>
                <dd>{formatDateTimeInTimeZone(batch.startedAt, timeZone)} · Успешно · {batch.successful} · Ошибок источника · {batch.sourceErrors} · Пропущено · {batch.skipped}</dd>
                {batch.linkedSuccessful + batch.linkedFailed > 0 ? (
                  <dd>Дополнительные инстанции · успешно {batch.linkedSuccessful}, с ошибкой {batch.linkedFailed}</dd>
                ) : null}
              </>
            ) : <dd>После запуска сервера данных о проверках нет.</dd>}
          </div>
          <div>
            <dt className="font-semibold text-slate-900">Судебные уведомления в CRM за 24 ч</dt>
            <dd>Создано · {totals.notifications24Hours}, из них об ошибках · {totals.errorNotifications24Hours}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-900">Очередь судебных уведомлений</dt>
            <dd className={totals.blockedNotifications ? 'text-rose-800' : ''}>Ожидают обработки · {totals.pendingNotifications} · Заблокировано · {totals.blockedNotifications}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}
