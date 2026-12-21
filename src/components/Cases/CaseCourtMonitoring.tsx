import { useCallback, useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';

import { useDictionarySnapshot } from '../../hooks/useDictionarySnapshot';
import { useNestedCaseOperationOwner, type CaseOperationParent, type NestedCaseOperationOwner } from '../../hooks/useNestedCaseOperationOwner';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type { ClientCase } from '../../types';
import type { CourtMonitoringStatus } from '../../types/courtMonitoring';
import { awaitOwnedUiResult } from '../../utils/StaleUiOperationError';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { CourtSchedulerStatusLine } from './CourtSchedulerStatusLine';

interface Props {
  caseItem: Pick<ClientCase, 'id' | 'status' | 'courtUrl' | 'courtSyncMonitoringEnabled'>;
  canEdit: boolean;
  disabled?: boolean;
  revision: string;
  actionOwner?: CaseOperationParent;
  onChanged: (enabled: boolean) => void;
}

const sourceLabels: Record<CourtMonitoringStatus['sourceState'], string> = {
  'not-open': 'Проверяются только открытые дела.',
  pretrial: 'Досудебные дела не проверяются автоматически.',
  unbound: 'Укажите ссылку на карточку суда в реквизитах дела.',
  unsupported: 'По этой ссылке доступна только ручная проверка.',
  ready: '',
};

export function CaseCourtMonitoring(props: Props) {
  const { caseItem, canEdit, revision, actionOwner } = props;
  const owner = useNestedCaseOperationOwner(JSON.stringify([
    'court-monitoring', caseItem.id, caseItem.courtUrl, caseItem.status, canEdit, revision,
  ]), actionOwner);
  return owner.active ? <OwnedMonitoring key={owner.scope} {...props} owner={owner} /> : null;
}

function OwnedMonitoring({ caseItem, canEdit, disabled, owner, onChanged }: Props & { owner: NestedCaseOperationOwner }) {
  const timeZone = useUserTimeZone();
  const caseId = caseItem.id;
  const { capture } = owner;
  const load = useCallback(async (signal: AbortSignal) => {
    const read = capture();
    const result = await awaitOwnedUiResult(() => apiService.getCourtMonitoringStatus(caseId, signal),
      () => !signal.aborted && read?.isCurrent() === true);
    if (result?.caseId !== caseId || typeof result.monitoringEnabled !== 'boolean'
      || typeof result.hasError !== 'boolean' || !result.scheduler) {
      throw new Error('Не удалось подтвердить состояние проверки этого дела.');
    }
    return result;
  }, [capture, caseId]);
  const snapshot = useDictionarySnapshot<CourtMonitoringStatus | null>(load, null, { ownerScope: owner.scope }, false);
  const status = snapshot.value;
  const confirmationPending = useRef(false);
  useEffect(() => {
    if (!confirmationPending.current || !status || snapshot.loading || snapshot.error || !capture()) return;
    confirmationPending.current = false;
    onChanged(status.monitoringEnabled);
  }, [capture, onChanged, snapshot.error, snapshot.loading, status]);
  const canManage = canEdit && status?.canManage === true && Boolean(caseItem.courtUrl?.trim());
  const save = async (enabled: boolean) => {
    if (!status || !canManage || disabled || snapshot.loading || snapshot.error || status.monitoringEnabled === enabled) return;
    const operation = owner.begin('court:monitoring');
    if (!operation) return;
    try {
      const result = await awaitOwnedUiResult(
        () => apiService.setCourtSyncMonitoring(caseId, enabled, caseItem.courtUrl!), operation.isCurrent);
      if (result?.caseId !== caseId || result.monitoringEnabled !== enabled) throw new Error();
      // PATCH may be a no-op after another tab changed the switch. Only a
      // fresh status can confirm the current flag, permissions and source error.
      confirmationPending.current = true;
      snapshot.updateValue(() => null);
      await snapshot.refresh();
    } catch {
      if (operation.isCurrent()) snapshot.updateValue(() => null, 'Не удалось подтвердить изменение.');
    } finally {
      operation.finish();
    }
  };
  const date = (value: string | null) => value ? formatDateTimeInTimeZone(value, timeZone) : 'нет данных';
  const failed = snapshot.error !== null;
  return (
    <section aria-label="Автообновление судебного дела" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-900">Автообновление дела</h3>
          {status && !failed ? (
            <>
              {canManage ? <SystemCheckbox role="switch" aria-label="Автообновление этого дела"
                checked={status.monitoringEnabled} disabled={disabled || owner.busy || snapshot.loading}
                onChange={event => void save(event.target.checked)} /> : null}
              <span className="font-medium">{owner.kind === 'court:monitoring' ? 'Сохраняем…' : status.monitoringEnabled ? 'Включено для дела' : 'На паузе'}</span>
            </>
          ) : null}
        </div>
        <button type="button" aria-label="Обновить статус автообновления" disabled={snapshot.loading || owner.busy}
          onClick={() => void snapshot.refresh()} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
          <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${snapshot.loading ? 'animate-spin' : ''}`} />
          {snapshot.loading ? 'Загружаем…' : 'Обновить статус'}
        </button>
      </div>
      {failed ? <p role="alert" className="text-amber-800">Не удалось подтвердить состояние автообновления. Обновите статус.</p> : status ? (
        <>
          {sourceLabels[status.sourceState] ? <p className="text-amber-800">{sourceLabels[status.sourceState]}</p> : null}
          <CourtSchedulerStatusLine scheduler={status.scheduler} />
          {status.monitoringEnabled && status.sourceState === 'ready' && status.scheduler.nextBatchAt ? (
            <p>Дела проверяются по очереди. Это дело может попасть в один из следующих пакетов.</p>
          ) : null}
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span>Последняя попытка · {date(status.lastAttemptAt)}</span>
            <span>Успешная проверка · {date(status.lastSuccessAt)}</span>
            <span>Мои уведомления за 24 ч · {status.myNotifications24Hours}, из них об ошибках · {status.myErrorNotifications24Hours}</span>
          </div>
          {status.hasError ? <p className="text-rose-800">Ошибка проверки источника{status.failureStartedAt ? ` с ${date(status.failureStartedAt)}` : ''}. Проверьте ссылку на дело и повторите проверку.</p> : null}
        </>
      ) : null}
    </section>
  );
}
