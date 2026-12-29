import { describe, expect, it } from 'vitest';
import { isTaskJournalActive, isTaskOverdue, type TaskJournalStatus } from './taskJournalStore';

describe('task lifecycle visibility', () => {
  it.each([
    ['inProgress', '2026-12-22T10:59:59', true],
    ['waiting', '2026-12-22T14:00:00+03:00', false],
    ['onApproval', '2026-12-22T10:59:59Z', true],
    ['overdueApproval', '2026-12-22T11:01:00Z', false],
    ['done', '2026-12-22T10:59:59Z', false],
    ['cancelled', '2026-12-22T10:59:59Z', false],
    ['inProgress', 'bad date', false],
    ['new', '', false],
  ] as const)('checks the execution deadline for %s at %s', (status, dueAt, expected) => {
    expect(isTaskOverdue({ status, dueAt }, new Date('2026-12-22T11:00:00Z'))).toBe(expected);
  });

  it.each([
    ['done', false], ['cancelled', false], [' CANCELLED ', false], [' Done ', false],
    ['new', true], ['inProgress', true], ['waiting', true], ['onApproval', true],
    ['unknown', true], ['', true],
  ])('preserves active tasks and recognises closed status %s', (status, active) => {
    expect(isTaskJournalActive(status as TaskJournalStatus)).toBe(active);
  });
});
