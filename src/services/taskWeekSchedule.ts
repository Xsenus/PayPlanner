import { apiService, type TaskJournalListParams } from './api';
import type { TaskJournalItem } from '../utils/taskJournalStore';

/** Loads the requested schedule interval independently of journal filters and pagination. */
export async function loadTaskWeekSchedule({
  from,
  to,
  assigneeKeys,
  calendarView,
  signal,
}: {
  from: string;
  to: string;
  assigneeKeys: readonly string[];
  calendarView: boolean;
  signal: AbortSignal;
}): Promise<TaskJournalItem[]> {
  if (assigneeKeys.length === 0) return [];

  // Legacy participants can have a name without a user account. The server still
  // enforces visibility; the dialog matches these participants by name afterward.
  const userIds = assigneeKeys.some((key) => key.startsWith('name:'))
    ? [undefined]
    : [...new Set(assigneeKeys.filter((key) => key.startsWith('user:')).map((key) => Number(key.slice(5))))]
      .filter((id) => Number.isInteger(id) && id > 0);
  const result = new Map<number, TaskJournalItem>();

  for (const assigneeUserId of userIds) {
    let page = 1;
    let total: number | undefined;
    // A shared task can belong to multiple assignees, but not multiple pages for one assignee.
    const seen = new Set<number>();
    while (true) {
      signal.throwIfAborted();
      const params: TaskJournalListParams = {
        status: 'active', from, to, assigneeUserId, calendarView, includeOngoing: true,
        page, pageSize: 200, sortBy: 'dueAt', sortDir: 'asc',
      };
      const response = await apiService.getTaskJournalItems(params, { signal });
      signal.throwIfAborted();
      if (!Number.isSafeInteger(response.total) || response.total < 0 || (total !== undefined && response.total !== total)) {
        throw new Error('Расписание изменилось во время загрузки. Повторите загрузку.');
      }
      total = response.total;
      for (const task of response.items) {
        if (seen.has(task.id) || seen.size >= total) {
          throw new Error('Расписание изменилось во время загрузки. Повторите загрузку.');
        }
        seen.add(task.id);
        result.set(task.id, task);
      }
      if (seen.size === total) break;
      if (response.items.length === 0) {
        throw new Error('Не удалось загрузить расписание полностью. Повторите загрузку.');
      }
      page += 1;
    }
  }

  return [...result.values()];
}
