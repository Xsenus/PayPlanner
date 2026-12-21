import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarCheck2, X } from 'lucide-react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useNestedCaseOperationOwner, type CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService } from '../../services/api';
import type { HearingTaskReview, HearingTaskRow } from '../../types/courtTaskRules';
import { formatDateInTimeZone, formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { awaitOwnedUiResult } from '../../utils/StaleUiOperationError';

function sourceLabel(key: string) {
  const source = key.replace(/^attendance-/, '');
  const event = /^court-event-(\d+)$/.exec(source);
  if (event) return 'Событие №' + event[1];
  if (source === 'hearing') return 'Дата из карточки дела';
  const deadline = /^entity-(\d+)$/.exec(source);
  return deadline ? 'Срок №' + deadline[1] : '';
}

interface Props {
  caseId: number;
  timeZoneId: string;
  actionOwner?: CaseOperationParent;
  canWrite: boolean;
  canView: boolean;
  revision: string;
  autoOpen: boolean;
  onReviewed: (suggestHigherCourt: boolean) => void;
  onOpenTask?: (taskId: number) => void;
}

const statusText = { missing: 'Не выбрана', existing: 'Есть задача', mismatch: 'Другой срок у задачи', cancelled: 'Отменена', done: 'Выполнена' };
const courtNames: Record<string, string> = { first: 'Первая инстанция', appeal: 'Апелляция', cassation: 'Кассация' };
const canResolve = (row: HearingTaskRow) => row.status === 'missing' || (row.status === 'existing' && row.candidates.length > 0);
const pending = (row: HearingTaskRow) => row.status === 'mismatch' || canResolve(row);
function checked(data: HearingTaskReview, id: number) {
  if (data?.caseId !== id || !Array.isArray(data.items) || typeof data.suggestHigherCourt !== 'boolean'
    || typeof data.showHearingWizard !== 'boolean' || data.items.some(item =>
      !item.key || !Array.isArray(item.candidates) || !Number.isFinite(Date.parse(item.hearingAt))
      || !Number.isFinite(Date.parse(item.dueAt)) || !Object.prototype.hasOwnProperty.call(statusText, item.status))) {
    throw new Error('Не удалось подтвердить задачи этого дела. Обновите список.');
  }
  return data;
}

export function HearingTaskWizard(props: Props) {
  const { caseId, actionOwner, timeZoneId, canView, canWrite, revision, autoOpen, onOpenTask } = props;
  const owner = useNestedCaseOperationOwner(JSON.stringify(['hearing-review', caseId, canWrite, canView, revision]), actionOwner);
  const { capture, scope } = owner;
  const prompt = useRef(autoOpen);
  prompt.current = autoOpen;
  const callback = useRef(props.onReviewed);
  callback.current = props.onReviewed;
  const [review, setReview] = useState<{ scope: string; data: HearingTaskReview } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState(false);
  const [notice, setNotice] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [loading, setLoading] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const data = review?.scope === scope && owner.active && canView ? review.data : null;
  const open = shown && !!data;
  const close = () => { if (!owner.busy) setShown(false); };
  const keyDown = useModalFocusTrap(panel, open, close);

  useEffect(() => {
    const token = capture();
    if (!token) return;
    const controller = new AbortController();
    const current = () => token.isCurrent() && !controller.signal.aborted;
    setLoading(true); setError(''); setNotice('');
    const read = async () => {
      try {
        const result = checked(await apiService.getHearingTaskReview(caseId, controller.signal), caseId);
        if (!current()) return;
        setReview({ scope, data: result }); setUncertain(false);
        callback.current(result.suggestHigherCourt);
        if (prompt.current && canWrite && result.showHearingWizard && result.items.some(pending)) setShown(true);
      } catch (e) {
        if (current()) {
          setReview(null); setShown(false);
          setError(extractDisplayErrorMessage(e, 'Не удалось проверить задачи заседаний.'));
        }
      } finally {
        if (current()) setLoading(false);
      }
    };
    void read();
    return () => controller.abort();
  }, [capture, scope, caseId, canWrite, attempt]);

  if (!owner.active || !canView) return null;
  const decide = async (row: HearingTaskRow, candidate?: HearingTaskRow['candidates'][number]) => {
    if (!canWrite || !data?.items.includes(row) || !canResolve(row) || loading || uncertain
      || (candidate ? !row.candidates.includes(candidate) : !row.canCreate)) return;
    const op = owner.begin('hearing-review:resolve');
    if (!op) return;
    setError(''); setNotice('');
    try {
      const result = checked(await awaitOwnedUiResult(() => apiService.resolveHearingTask(caseId, {
        key: row.key, hearingAt: row.hearingAt, dueAt: row.dueAt,
        ...(candidate ? { taskId: candidate.id, taskVersion: candidate.version } : {}),
      }), op.isCurrent), caseId);
      setReview({ scope, data: result });
      setNotice(candidate ? 'Выбранная задача связана с заседанием.' : 'Задача по заседанию подтверждена.');
    } catch (e) {
      if (op.isCurrent()) {
        setUncertain(true);
        setError(extractDisplayErrorMessage(e, 'Операция не подтверждена. Обновите список перед повтором.'));
      }
    } finally { op.finish(); }
  };
  const disabled = owner.busy || loading || uncertain;
  const count = data?.items.filter(pending).length ?? 0;
  const warning = error && <p role="alert" className="text-sm text-red-700">{error}{' '}
    <button type="button" disabled={owner.busy || loading} className="underline" onClick={() => setAttempt(n => n + 1)}>Обновить список</button>
  </p>;
  if (!data || !data.items.length) return warning || null;
  const clock = (date: string, allDay: boolean) => allDay ? formatDateInTimeZone(date, 'UTC') : formatDateTimeInTimeZone(date, timeZoneId);
  return <>
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <button type="button" disabled={owner.busy || loading} onClick={() => setShown(true)}
        className="inline-flex items-center gap-2 font-semibold text-blue-700 disabled:opacity-60">
        <CalendarCheck2 className="h-4 w-4" />Задачи заседаний
        {count > 0 && <span className="rounded-full bg-red-600 px-2 text-white">{count}</span>}
      </button>
      <span className="text-slate-600">{count ? 'Проверьте задачи на участие и подготовку' : 'Нет задач для разбора'}</span>
      {!open && warning}
    </div>
    {open && createPortal(<div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-900/40 p-4">
      <div ref={panel} role="dialog" aria-modal="true" aria-label="Задачи заседаний" onKeyDown={keyDown}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white text-sm text-slate-900 shadow-xl">
        <header className="flex items-center justify-between border-b p-4">
          <h3 className="text-base font-semibold">Задачи заседаний</h3>
          <button type="button" onClick={close} disabled={owner.busy} aria-label="Закрыть задачи заседаний"><X className="h-5 w-5" /></button>
        </header>
        <div className="space-y-3 overflow-y-auto p-4">
          {canWrite && data.items.some(canResolve) && <p>Уже есть задача? Сверьте дату и выберите её из списка. Создавайте новую только для отдельной работы.</p>}
          {data.items.map(row => <article key={row.key} aria-label={[row.kind === 'attendance' ? 'Участие' : 'Подготовка', sourceLabel(row.key)].filter(Boolean).join(' · ')} className="rounded-xl border border-slate-200 p-3">
            <h4 className="font-semibold">{row.kind === 'attendance' ? 'Участие' : 'Подготовка'} · {clock(row.hearingAt, row.allDay)}</h4>
            <p className="break-words text-xs text-slate-600">{[sourceLabel(row.key), row.sourceTitle, row.courtCaseNumber, courtNames[row.courtInstance ?? '']].filter(Boolean).join(' · ')}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              <span>{row.status === 'mismatch' ? 'Срок по заседанию' : 'Срок'} {clock(row.dueAt, row.allDay)}</span>
              {row.taskId && onOpenTask ? <button type="button" className="text-blue-700 underline" disabled={owner.busy}
                onClick={() => { if (owner.capture() && !owner.busy) { close(); onOpenTask(row.taskId!); } }}>
                {statusText[row.status]} №{row.taskId}</button> : <span>{statusText[row.status]}</span>}
            </div>
            {row.status === 'mismatch' && <p className="mt-2 text-amber-800">
              Срок задачи отличается от срока по заседанию. Проверьте его в журнале задач. Новая задача автоматически не создаётся.
            </p>}
            {canWrite && canResolve(row) && <>
              {row.candidates.map(candidate => <div key={candidate.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-2">
                <div className="min-w-0 break-words">№{candidate.id} · {candidate.title}
                  <p className="text-xs text-slate-600">{formatDateTimeInTimeZone(candidate.dueAt, timeZoneId)}</p></div>
                <button type="button" disabled={disabled} onClick={() => void decide(row, candidate)}
                  className="rounded-lg border border-blue-300 px-3 py-1.5 text-blue-800 disabled:opacity-50">Связать №{candidate.id}</button>
              </div>)}
              {row.canCreate && <button type="button" disabled={disabled} onClick={() => void decide(row)}
                className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-white disabled:opacity-50">Создать задачу</button>}
            </>}
          </article>)}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
          {warning || <span role="status">{loading ? 'Проверяем список…' : notice}</span>}
          <button type="button" onClick={close} disabled={owner.busy} className="rounded-lg border px-3 py-1.5">Закрыть</button>
        </footer>
      </div>
    </div>, document.body)}
  </>;
}
