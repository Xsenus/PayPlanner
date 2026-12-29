import type { TaskJournalAssignee } from '../../utils/taskJournalStore';

export type CalendarSelection = {
  all: boolean;
  userIds: number[];
  roleIds: number[];
  departmentIds: number[];
  departmentNames: string[];
};

export function normalizeCalendarSelection(value?: Partial<CalendarSelection> | null): CalendarSelection {
  const ids = (items: unknown) => Array.isArray(items)
    ? Array.from(new Set(items.filter((id): id is number => Number.isSafeInteger(id) && id > 0)))
    : [];
  return {
    all: value?.all !== false,
    userIds: ids(value?.userIds),
    roleIds: ids(value?.roleIds),
    departmentIds: ids(value?.departmentIds),
    departmentNames: Array.isArray(value?.departmentNames)
      ? Array.from(new Set(value.departmentNames.filter((name): name is string => typeof name === 'string' && Boolean(name.trim())).map((name) => name.trim().toLocaleLowerCase('ru'))))
      : [],
  };
}

export function resolveCalendarSelection(selection: CalendarSelection, assignees: TaskJournalAssignee[]): number[] {
  const users = new Set(selection.userIds);
  const roles = new Set(selection.roleIds);
  const departments = new Set(selection.departmentIds);
  const departmentNames = new Set(selection.departmentNames);
  return assignees.filter((assignee) => selection.all || users.has(assignee.id)
    || (assignee.roleId != null && roles.has(assignee.roleId))
    || (assignee.departmentId != null && departments.has(assignee.departmentId))
    || (!assignee.departmentId && departmentNames.has(assignee.department?.trim().toLocaleLowerCase('ru') || '')))
    .map((assignee) => assignee.id);
}

const employeeNameKey = (name: string) => name.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru').normalize('NFC');

export function labelCalendarEmployees<T extends { name: string }>(assignees: readonly T[], getUserId: (employee: T) => number | null) {
  const qualifiedEmployeeLabel = (employee: T) => {
    const id = getUserId(employee);
    return `${employee.name} (${id ? `№${id}` : 'без учётной записи'})`;
  };
  const byName = new Map<string, T[]>();
  for (const employee of assignees) {
    const key = employeeNameKey(employee.name);
    const group = byName.get(key);
    if (group) group.push(employee);
    else byName.set(key, [employee]);
  }

  const qualified = new Set<T>();
  const queue: T[] = [];
  const add = (employee: T) => {
    if (qualified.has(employee)) return;
    qualified.add(employee);
    queue.push(employee);
  };

  for (const group of byName.values()) {
    if (group.length > 1) group.forEach(add);
  }

  // A literal name can match another employee's generated label. Qualify that
  // name too, following any further collisions; each employee is queued once.
  for (let index = 0; index < queue.length; index += 1) {
    const labelKey = employeeNameKey(qualifiedEmployeeLabel(queue[index]));
    byName.get(labelKey)?.forEach(add);
  }
  return assignees.map(employee => ({
    ...employee, label: qualified.has(employee) ? qualifiedEmployeeLabel(employee) : employee.name,
  }));
}
