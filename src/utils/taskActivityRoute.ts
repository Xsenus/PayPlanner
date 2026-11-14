import { parseInstant } from './timeZoneDate';

export function taskActivityHref(taskId: number, timestamp?: string | null) {
  const time = timestamp ? parseInstant(timestamp).getTime() : NaN;
  return `/tasks/${taskId}#task-activity-${taskId}${Number.isSafeInteger(time) && time > 0 ? `@${time}` : ''}`;
}

export function readTaskActivityRoute(hash: string, taskId: number) {
  const prefix = `#task-activity-${taskId}`;
  if (hash === prefix) return {};
  if (!hash.startsWith(`${prefix}@`)) return null;
  const value = hash.slice(prefix.length + 1);
  const time = Number(value);
  return /^\d{1,16}$/.test(value) && time > 0 && Number.isFinite(new Date(time).getTime()) ? { time } : null;
}
