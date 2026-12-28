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

it('filters the overview by type without hiding universal rules or changing the saved stages', async () => {
  const user = userEvent.setup();
  const stages: SalesRequestStatusItem[] = [statuses[0], { ...statuses[1], rules: [
    { ...statuses[1].rules[0], requestType: 'Fixed' },
  ] }];
  render(<SalesRequestFunnelSettings statuses={stages} assignees={[]} onChanged={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Общий список правил' }));
  const table = screen.getByRole('table', { name: 'Сохранённые правила воронки' });
  expect(table.textContent).toContain('Второе учебное правило');
  await user.selectOptions(screen.getByLabelText('Правила для типа заявки'), 'New');
  expect(table.textContent).toContain('Первое учебное правило');
  expect(table.textContent).not.toContain('Второе учебное правило');
  await user.selectOptions(screen.getByLabelText('Правила для типа заявки'), 'Fixed');
  expect(table.textContent).toContain('Второе учебное правило');
});

it('copies only to a draft, resets the named assignee and preserves rule conditions on save', async () => {
  const user = userEvent.setup();
  const stages: SalesRequestStatusItem[] = [statuses[0], { ...statuses[1], rules: [
    { ...statuses[1].rules[0], requestType: 'Fixed', amountGreaterThan: 100, source: 'Site', assigneeUserId: 23 },
  ] }];
  const changed = vi.fn();
  mocks.replaceRules.mockClear();
  render(<SalesRequestFunnelSettings statuses={stages} assignees={[]} onChanged={changed} />);
  await user.click(screen.getByRole('button', { name: /^Первый этап/ }));
  await user.selectOptions(screen.getByLabelText('Шаблон правил из этапа'), '22');
  await user.click(screen.getByRole('button', { name: 'Добавить из шаблона' }));
  expect(mocks.replaceRules).not.toHaveBeenCalled();
  expect(screen.getAllByLabelText('Текст задачи правила')).toHaveLength(2);
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить правила' });
  const minutes = screen.getAllByLabelText('Срок в минутах')[1];
  await user.clear(minutes);
  await user.type(minutes, '0');
  expect(save.disabled).toBe(true);
  await user.clear(minutes);
  await user.type(minutes, '60');
  await user.click(save);
  expect(mocks.replaceRules).toHaveBeenCalledExactlyOnceWith(11, [
    expect.objectContaining({ title: 'Первое учебное правило' }),
    { title: 'Второе учебное правило', dueInMinutes: 60, amountGreaterThan: 100, source: 'Site', requestType: 'Fixed', assigneeUserId: null },
  ]);
  expect(changed).toHaveBeenCalledOnce();
});

it('excludes indirect cycles and final stages from automatic transitions', async () => {
  const user = userEvent.setup();
  const stages: SalesRequestStatusItem[] = [
    statuses[0], { ...statuses[1], autoAdvanceToStatusId: 11 },
    { ...statuses[0], id: 33, title: 'Третий этап', autoAdvanceToStatusId: 22 },
    { ...statuses[0], id: 44, title: 'Финал', finalKind: 'Success' },
    { ...statuses[0], id: 55, title: 'Разрешено' },
  ];
  render(<SalesRequestFunnelSettings statuses={stages} assignees={[]} onChanged={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: /^Первый этап/ }));
  const select = screen.getByLabelText<HTMLSelectElement>('Автопереход');
  expect(Array.from(select.options, item => item.value)).toEqual(['', '55']);
});
