import { useState } from 'react';

import type { SalesRequestDetail } from '../../types';
import { formatDateTimeInTimeZone, parseInstant } from '../../utils/timeZoneDate';

const STATUS_LABELS: Record<string, string> = {
  new: 'Новая', inProgress: 'В работе', waiting: 'Ожидает', onApproval: 'На согласовании',
  approved: 'Согласовано', revision: 'На доработке', overdueApproval: 'Согласование просрочено',
  done: 'Завершена', cancelled: 'Отменена',
};
const closed = (status: string) => status === 'done' || status === 'cancelled';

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
  const myNew = currentUserId ? active.filter((item) => item.assigneeUserId === currentUserId && item.status === 'new') : [];
  const shown = filter === 'active' ? active : filter === 'closed' ? tasks.filter((item) => closed(item.status))
    : filter === 'mine' ? myNew : tasks;
  const options = [
    { id: 'all', label: 'Все', count: tasks.length },
    { id: 'active', label: 'Открытые', count: active.length },
    { id: 'closed', label: 'Закрытые', count: tasks.length - active.length },
    ...(currentUserId ? [{ id: 'mine', label: 'Мои новые', count: myNew.length }] : []),
  ];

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
      <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto" data-testid="sales-request-tasks">
        {shown.map((task) => {
          const overdue = !closed(task.status) && parseInstant(task.dueAt).getTime() < now;
          return (
            <li key={task.id} className="flex flex-wrap items-baseline gap-x-2 py-1 [overflow-wrap:anywhere]">
              {canOpenTasks && Number.isSafeInteger(task.id) && task.id > 0 ? (
                <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline hover:text-blue-900">{task.title}</a>
              ) : task.title}
              <span className="text-xs text-slate-600">{STATUS_LABELS[task.status] ?? task.status} · {task.assigneeName}</span>
              <span className={`text-xs ${overdue ? 'font-medium text-rose-700' : 'text-slate-600'}`}>
                {overdue ? 'Просрочена · ' : ''}до {formatDateTimeInTimeZone(task.dueAt, timeZoneId)}
              </span>
            </li>
          );
        })}
        {shown.length === 0 ? <li className="text-slate-500">{tasks.length ? 'Нет задач по этому фильтру.' : 'Задач нет.'}</li> : null}
      </ul>
    </section>
  );
}
