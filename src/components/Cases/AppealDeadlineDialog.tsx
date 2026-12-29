import { useEffect, useState } from 'react';
import { ArrowRight, Bell, FilePlus2, Scale, X } from 'lucide-react';

import { apiService } from '../../services/api';
import type { ExpiringCaseAppeal } from '../../types';
import { useAuth } from '../../contexts/AuthContext';
import { useNestedCaseOperationOwner, type NestedCaseOperationOwner } from '../../hooks/useNestedCaseOperationOwner';
import { useRolePermissions, useRolePermissionsLoaded } from '../../hooks/useRolePermissions';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { getZonedParts } from '../../utils/timeZoneDate';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';

interface Props {
  userId: number;
  enabled: boolean;
  onOpenCase: (caseId: number) => void;
  onOpenTask?: (taskId: number) => void;
}

function formatCourtDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

function localDateKey(timeZoneId: string) {
  const parts = getZonedParts(new Date(), timeZoneId);
  return parts ? `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}` : '';
}

function seenKey(userId: number, dateKey: string, appeal: ExpiringCaseAppeal) {
  return `pp.court.appeal.${userId}.${dateKey}.${appeal.caseId}.${appeal.courtDecisionAt.slice(0, 10)}.${appeal.appealDeadlineAt.slice(0, 10)}`;
}

export function AppealDeadlineDialog(props: Props) {
  return props.enabled ? <CurrentAppealDialog {...props} /> : null;
}

function CurrentAppealDialog(props: Props) {
  const { user, loading } = useAuth();
  const { cases, tasks } = useRolePermissions(user?.role?.id);
  const loaded = useRolePermissionsLoaded(user?.role?.id);
  const dateKey = localDateKey(useUserTimeZone());
  const onOpenTask = tasks.canView ? props.onOpenTask : undefined;
  const enabled = !loading && user?.id === props.userId && loaded && cases.canView && cases.canEdit && !!dateKey;
  const owner = useNestedCaseOperationOwner(
    JSON.stringify(['appeal-reminder', props.userId, dateKey, cases.viewScope, !!onOpenTask, tasks.viewScope]),
    undefined, enabled,
  );
  return owner.active
    ? <OwnedAppealDialog key={owner.scope} {...props} onOpenTask={onOpenTask} dateKey={dateKey} owner={owner} />
    : null;
}

function OwnedAppealDialog({ userId, dateKey, onOpenCase, onOpenTask, owner }: Props & {
  dateKey: string;
  owner: NestedCaseOperationOwner;
}) {
  const { capture } = owner;
  const [appeals, setAppeals] = useState<ExpiringCaseAppeal[]>([]);
  const [createdTasks, setCreatedTasks] = useState<Record<number, number>>({});
  const [remindedCases, setRemindedCases] = useState<number[]>([]);
  const [issues, setIssues] = useState<Record<number, { message: string; stale: boolean } | undefined>>({});
  const [accessError, setAccessError] = useState<string | null>(null);

  useEffect(() => {
    const read = capture();
    if (!read) return;
    const controller = new AbortController();
    void apiService.getExpiringCaseAppeals({ signal: controller.signal })
      .then((rows) => {
        if (controller.signal.aborted || !read.isCurrent()) return;
        const unseen = rows.filter((appeal) => {
          try {
            return window.localStorage.getItem(seenKey(userId, dateKey, appeal)) !== 'seen';
          } catch {
            return true;
          }
        });
        setAppeals(unseen);
      })
      .catch(() => {
        // An optional startup reminder must not prevent the CRM from opening.
      });
    return () => controller.abort();
  }, [capture, dateKey, userId]);

  const dismiss = () => {
    if (!capture()) return false;
    for (const appeal of appeals) {
      try {
        window.localStorage.setItem(seenKey(userId, dateKey, appeal), 'seen');
      } catch {
        // The dialog still closes if browser storage is unavailable.
      }
    }
    setAppeals([]);
    setAccessError(null);
    owner.invalidate();
    return true;
  };

  const act = async (appeal: ExpiringCaseAppeal, action: 'create' | 'remind') => {
    const { caseId, courtDecisionAt, appealDeadlineAt } = appeal;
    if (createdTasks[caseId] || issues[caseId]?.stale || (action === 'remind' && remindedCases.includes(caseId))) return;
    const operation = owner.begin(action);
    if (!operation) return;
    const report = (message: string, stale = false) =>
      setIssues(current => ({ ...current, [caseId]: { message, stale } }));
    setIssues(current => ({ ...current, [caseId]: undefined }));
    try {
      if (action === 'remind') {
        const result = await apiService.remindCaseAppealAssignee(caseId, { courtDecisionAt, appealDeadlineAt });
        if (!operation.isCurrent()) return;
        if (result?.sent === false) {
          report('Новое напоминание не отправлено. Проверьте, получал ли исполнитель напоминание сегодня.');
          return;
        }
        if (result?.sent !== true || !Number.isSafeInteger(result.recipientUserId)
          || result.recipientUserId <= 0 || result.recipientUserId === userId) {
          report('Не удалось подтвердить отправку напоминания. Проверьте результат перед повтором.');
          return;
        }
        setRemindedCases(current => [...current, caseId]);
      } else {
        const result = await apiService.createCaseAppealTask(caseId, { courtDecisionAt, appealDeadlineAt });
        if (!operation.isCurrent()) return;
        const taskId = result?.taskId;
        if (result?.caseId !== caseId || result.choice !== 'appeal' || !Number.isSafeInteger(result.id) || result.id <= 0
          || !taskId || !Number.isSafeInteger(taskId) || taskId <= 0) {
          report('Не удалось подтвердить создание задачи. Проверьте карточку дела.', true);
          return;
        }
        setCreatedTasks(current => ({ ...current, [caseId]: taskId }));
      }
    } catch (cause) {
      if (!operation.isCurrent()) return;
      const status = cause && typeof cause === 'object' && 'status' in cause ? cause.status : null;
      const matches = (code: number) => typeof status === 'number' ? status === code : isHttpErrorStatus(cause, code);
      if (matches(401) || matches(403)) {
        setAppeals([]);
        setAccessError('Доступ к делам изменился. Обновите страницу.');
      } else if (matches(404)) {
        setAppeals(current => current.filter(item => item.caseId !== caseId));
        setAccessError('Дело больше недоступно. Обновите страницу.');
      } else {
        const stale = matches(409);
        const fallback = stale ? 'Данные изменились. Проверьте карточку дела.'
          : action === 'create' ? 'Не удалось подтвердить создание задачи. Проверьте карточку дела.'
          : 'Не удалось подтвердить отправку напоминания. Проверьте результат перед повтором.';
        report(extractDisplayErrorMessage(cause, fallback), stale);
      }
    } finally {
      operation.finish();
    }
  };

  if (!appeals.length && !accessError) return null;

  return (
    <div className="fixed inset-0 z-[86] flex items-center justify-center bg-slate-950/55 p-3" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="appeal-deadline-title" className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-amber-100 bg-amber-50 p-4">
          <div className="flex items-start gap-2">
            <Scale className="mt-0.5 h-5 w-5 text-amber-700" />
            <div>
              <h2 id="appeal-deadline-title" className="text-lg font-bold text-slate-900">Срок обжалования истекает</h2>
              <p className="text-xs text-slate-700">По этим делам осталось не более трёх дней. Проверьте решение и следующий шаг.</p>
            </div>
          </div>
          <button type="button" onClick={dismiss} aria-label="Закрыть" className="rounded-lg p-1.5 text-slate-600 hover:bg-white"><X className="h-5 w-5" /></button>
        </div>
        <div className="max-h-[65vh] space-y-3 overflow-y-auto p-3">
          {appeals.map((appeal) => {
            const taskId = createdTasks[appeal.caseId];
            const issue = issues[appeal.caseId];
            const busy = owner.busy || issue?.stale;
            return (
              <article key={`${appeal.caseId}-${appeal.courtDecisionAt}`} className="rounded-xl border border-amber-200 bg-amber-50/40 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{appeal.caseNumber ? `№${appeal.caseNumber} · ` : ''}{appeal.caseTitle}</div>
                    <div className="mt-1 text-xs text-slate-700">Решение: {formatCourtDate(appeal.courtDecisionAt)} · Срок обжалования: <span className="font-semibold text-amber-800">{formatCourtDate(appeal.appealDeadlineAt)}</span></div>
                  </div>
                  <button type="button" onClick={() => { if (dismiss()) onOpenCase(appeal.caseId); }} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline">К делу <ArrowRight className="h-3.5 w-3.5" /></button>
                </div>
                <p className="mt-2 text-xs text-slate-700">{appeal.decisionSummary || 'Результат судебного решения уточните в карточке дела.'}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {taskId ? (
                    <>
                      <span className="text-xs font-semibold text-emerald-700">Задача на жалобу создана.</span>
                      {onOpenTask && <button type="button" onClick={() => { if (dismiss()) onOpenTask(taskId); }} className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">К задаче</button>}
                    </>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => void act(appeal, 'create')} className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"><FilePlus2 className="h-3.5 w-3.5" /> Создать задачу на обжалование</button>
                  )}
                  <button type="button" disabled={busy || remindedCases.includes(appeal.caseId) || Boolean(taskId)} onClick={() => void act(appeal, 'remind')} className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50 disabled:opacity-50"><Bell className="h-3.5 w-3.5" /> {remindedCases.includes(appeal.caseId) ? 'Напоминание отправлено' : 'Напомнить исполнителю'}</button>
                </div>
                {issue && <p role="alert" className="mt-2 rounded-lg bg-rose-50 p-2 text-xs text-rose-700">{issue.message}</p>}
              </article>
            );
          })}
          {accessError && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-xs text-rose-700">{accessError}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 p-3">
          <p className="max-w-md text-xs text-slate-600">Решение «не обжаловать» пока фиксируется только после согласования порядка утверждения. Дату судебного акта и срок проверьте в деле.</p>
          <button type="button" onClick={dismiss} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Позже</button>
        </div>
      </section>
    </div>
  );
}
