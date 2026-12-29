import { useState } from 'react';

import type { SalesRequestDetail } from '../../types';
import { formatDateTimeInTimeZone, parseInstant, toTimeZoneDateKey } from '../../utils/timeZoneDate';

const STATUS_LABELS: Record<string, string> = {
  new: 'Новая', inProgress: 'В работе', waiting: 'Ожидает', onApproval: 'На согласовании',
  approved: 'Согласовано', revision: 'На доработке', overdueApproval: 'Согласование просрочено',
  done: 'Завершена', cancelled: 'Отменена',
};
const closed = (status: string) => ['done', 'cancelled'].includes(status.trim().toLowerCase());

interface Props {
  tasks: SalesRequestDetail['tasks'];
  currentUserId: number | null;
  canOpenTasks: boolean;
  showSuccessHint: boolean;
  now: number;
  timeZoneId: string;
}

export function SalesRequestTasks({ tasks, currentUserId, canOpenTasks, showSuccessHint, now, timeZoneId }: Props) {
  const [filter, setFilter] = useState('all');
  const active = tasks.filter((item) => !closed(item.status));
  const canOpen = (task: typeof tasks[number]) =>
    canOpenTasks && task.canOpen === true && Number.isSafeInteger(task.id) && task.id > 0;
  const mine = canOpenTasks && currentUserId !== null && Number.isSafeInteger(currentUserId) && currentUserId > 0
    ? active.filter(task => task.assigneeUserId === currentUserId && canOpen(task)).length
    : null;

  const myNew = currentUserId ? active.filter((item) => canOpen(item) && item.assigneeUserId === currentUserId && item.status === 'new') : [];
  const shown = filter === 'active' ? active : filter === 'closed' ? tasks.filter((item) => closed(item.status))
    : filter === 'mine' ? myNew : tasks;
  const options = [
    { id: 'all', label: 'Все', count: tasks.length },
    { id: 'active', label: 'Открытые', count: active.length },
    { id: 'closed', label: 'Закрытые', count: tasks.length - active.length },
    ...(mine !== null ? [{ id: 'mine', label: 'Мои новые', count: myNew.length }] : []),
  ];

  const today = toTimeZoneDateKey(new Date(now), timeZoneId);
  function renderGroup(label: string, rows: typeof tasks, isActive: boolean) {
    if (!rows.length) return null;
    return (
      <div>
        <h4 className="font-medium text-slate-700">{label} ({rows.length})</h4>
        <ul aria-label={label} className="space-y-1">
          {rows.map(task => {
            const due = parseInstant(task.dueAt);
            const deadline = formatDateTimeInTimeZone(due, timeZoneId);
            const overdue = isActive && due.getTime() < now;
            const dueToday = isActive && toTimeZoneDateKey(due, timeZoneId) === today;
            return (
              <li key={task.id} className="break-words">
                {canOpen(task) ? (
                  <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline hover:text-blue-900">{task.title}</a>
                ) : task.title} · {task.assigneeName} · <span>{STATUS_LABELS[task.status] ?? task.status}</span>
                {deadline && <> · <time dateTime={due.toISOString()} className={overdue ? 'text-rose-700' : dueToday ? 'text-amber-700' : 'text-slate-600'}>
                  {overdue ? 'Просрочена · ' : dueToday ? 'Сегодня · ' : ''}до {deadline}
                </time></>}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <section className="mt-3 space-y-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-slate-700">Задачи по заявке</h3>
        {tasks.length > 0 ? (
          <div role="group" aria-label="Показать задачи заявки" className="flex flex-wrap gap-1">
            {options.map((item) => (
              <button key={item.id} type="button" aria-pressed={filter === item.id}
                className="rounded-md px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 aria-pressed:bg-blue-100 aria-pressed:text-blue-900"
                onClick={() => setFilter(item.id)}>{item.label} ({item.count})</button>
            ))}
          </div>
        ) : null}
      </div>
      {showSuccessHint && active.length > 0 ? (
        <p className="text-xs text-amber-800">Для успешного завершения заявки нужно выполнить или отменить все открытые задачи.</p>
      ) : null}
      <div className="max-h-64 space-y-2 overflow-y-auto" data-testid="sales-request-tasks">
        {mine !== null && <p className="font-medium text-blue-800">Мои активные ({mine})</p>}
        {renderGroup('Активные', shown.filter(task => !closed(task.status)), true)}
        {renderGroup('Закрытые', shown.filter(task => closed(task.status)), false)}
        {shown.length === 0 ? <p className="text-slate-500">{tasks.length ? 'Нет задач по этому фильтру.' : 'Задач нет.'}</p> : null}
      </div>
    </section>
  );
}
