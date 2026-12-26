import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { SalesRequestStatusItem } from '../../types';
import { SalesRequestFunnelSettings } from './SalesRequestFunnelSettings';

const mocks = vi.hoisted(() => ({
  saveStatus: vi.fn(),
  replaceRules: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: {
  saveSalesRequestStatus: mocks.saveStatus,
  replaceSalesRequestRules: mocks.replaceRules,
} }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ error: mocks.error }) }));

const statuses: SalesRequestStatusItem[] = [
  { id: 11, key: 'first', title: 'Первый этап', sortOrder: 1, finalKind: 'None', slaMinutes: 45,
    rules: [{ id: 101, title: 'Первое учебное правило', dueInMinutes: 30 }] },
  { id: 22, key: 'second', title: 'Второй этап', sortOrder: 2, finalKind: 'None', slaMinutes: 90,
    rules: [{ id: 202, title: 'Второе учебное правило', dueInMinutes: 60 }] },
];

it('announces exactly the opened stage and closes it without changing settings', async () => {
  const user = userEvent.setup();
  const onChanged = vi.fn();
  render(<SalesRequestFunnelSettings statuses={statuses} assignees={[]} onChanged={onChanged} />);

  const first = screen.getByRole('button', { name: /^Первый этап/, expanded: false });
  const second = screen.getByRole('button', { name: /^Второй этап/, expanded: false });
  const rule = () => screen.getByLabelText<HTMLInputElement>('Текст задачи правила');
  expect(screen.queryByLabelText('Текст задачи правила')).toBeNull();

  first.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: /^Первый этап/, expanded: true })).toBe(first);
  expect(screen.getByRole('button', { name: /^Второй этап/, expanded: false })).toBe(second);
  expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
  expect(rule().value).toBe('Первое учебное правило');

  await user.click(second);
  expect(screen.getByRole('button', { name: /^Первый этап/, expanded: false })).toBe(first);
  expect(screen.getByRole('button', { name: /^Второй этап/, expanded: true })).toBe(second);
  expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
  expect(rule().value).toBe('Второе учебное правило');

  await user.keyboard(' ');
  expect(screen.getByRole('button', { name: /^Первый этап/, expanded: false })).toBe(first);
  expect(screen.getByRole('button', { name: /^Второй этап/, expanded: false })).toBe(second);
  expect(screen.queryByRole('button', { expanded: true })).toBeNull();
  expect(screen.queryByLabelText('Текст задачи правила')).toBeNull();

  await user.click(first);
  expect(screen.getByRole('button', { name: /^Первый этап/, expanded: true })).toBe(first);
  expect(screen.getByRole('button', { name: /^Второй этап/, expanded: false })).toBe(second);
  expect(rule().value).toBe('Первое учебное правило');
  expect(screen.getByLabelText<HTMLInputElement>('SLA в минутах').value).toBe('45');
  expect(mocks.saveStatus).not.toHaveBeenCalled();
  expect(mocks.replaceRules).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
});
