import { apiService, type TaskJournalListParams } from './api';
import type { TaskJournalItem } from '../utils/taskJournalStore';

// Repeated query parameters reach URL limits before the server's 500-ID limit.
const ASSIGNEES_PER_QUERY = 150;
const TASKS_PER_PAGE = 200;
type AssigneeFilter = Pick<TaskJournalListParams, 'assigneeUserId' | 'assigneeUserIds'>;

function scheduleFilters(keys: readonly string[]): AssigneeFilter[] {
  let hasLegacyName = false;
  const unique = new Set<number>();
  for (const key of keys) {
    if (key.startsWith('name:') && key.slice(5).trim()) {
      hasLegacyName = true;
      continue;
    }
    const id = /^user:\d+$/.test(key) ? Number(key.slice(5)) : NaN;
    if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
      throw new Error('Не удалось определить исполнителей. Проверьте выбор и повторите загрузку.');
    }
    unique.add(id);
  }
  // Legacy names can only be matched locally within the caller's visible week.
  if (hasLegacyName) return [{}];
  const ids = [...unique];
  const filters: AssigneeFilter[] = [];
  for (let start = 0; start < ids.length; start += ASSIGNEES_PER_QUERY) {
    const group = ids.slice(start, start + ASSIGNEES_PER_QUERY);
    filters.push(group.length === 1 ? { assigneeUserId: group[0] } : { assigneeUserIds: group });
  }
  return filters;
}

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
  const result = new Map<number, TaskJournalItem>();

  for (const filter of scheduleFilters(assigneeKeys)) {
    let page = 1;
    let total: number | undefined;
    // A shared task can occur in several groups, but only once per group.
    const seen = new Set<number>();
    while (true) {
      signal.throwIfAborted();
      const params: TaskJournalListParams = {
        status: 'active', from, to, ...filter, calendarView, includeOngoing: true,
        page, pageSize: TASKS_PER_PAGE, sortBy: 'dueAt', sortDir: 'asc',
      };
      const response = await apiService.getTaskJournalItems(params, { signal });
      signal.throwIfAborted();
      if (!Array.isArray(response?.items) || response.items.length > TASKS_PER_PAGE
          || (response.page !== undefined && response.page !== page)
          || !Number.isSafeInteger(response.total) || response.total < 0 || (total !== undefined && response.total !== total)) {
        throw new Error('Расписание изменилось во время загрузки. Повторите загрузку.');
      }
      total = response.total;
      for (const task of response.items) {
        const existing = result.get(task?.id);
        if (!Number.isSafeInteger(task?.id) || task.id <= 0 || seen.has(task.id) || seen.size >= total
            || (existing && (existing.updatedAt !== task.updatedAt || existing.dueAt !== task.dueAt
              || existing.plannedDurationMinutes !== task.plannedDurationMinutes))) {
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
