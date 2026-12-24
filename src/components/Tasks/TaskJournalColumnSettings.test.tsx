import type { ComponentProps } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { TASK_JOURNAL_TABLE_COLUMNS } from '../../utils/taskJournalColumns';
import { TaskJournalColumnSettings } from './TaskJournalColumnSettings';

const makeSettings = () => {
  const keys = TASK_JOURNAL_TABLE_COLUMNS.map((column) => column.key);
  return {
    visibleColumns: [...keys],
    setVisibleColumns: vi.fn(),
    columnOrder: [...keys],
    setColumnOrder: vi.fn(),
    columnWidths: {},
    setColumnWidths: vi.fn(),
    orderedVisibleColumns: [...keys],
    pageSize: 25,
    setPageSize: vi.fn(),
    settingsLoaded: true,
    draggingColumn: null,
    toggleColumn: vi.fn(),
    moveColumn: vi.fn(),
    reorderColumns: vi.fn(),
    handleColumnDragStart: vi.fn(),
    handleColumnDragOver: vi.fn(),
    handleColumnDrop: vi.fn(),
    handleColumnDragEnd: vi.fn(),
    handleResizeStart: vi.fn(),
    getColumnWidth: vi.fn(() => 200),
    getTableWidth: vi.fn(() => 1800),
    resetTableSettings: vi.fn(),
  } satisfies ComponentProps<typeof TaskJournalColumnSettings>['settings'];
};

it('keeps independent empty disclosure targets mounted without changing column settings', async () => {
  const user = userEvent.setup();
  const first = makeSettings();
  const second = makeSettings();
  const onSortSelect = vi.fn();
  render(<>
    <TaskJournalColumnSettings settings={first} sortBy="dueAt" sortDir="asc" onSortSelect={onSortSelect} />
    <TaskJournalColumnSettings settings={second} sortBy="title" sortDir="desc" onSortSelect={onSortSelect} />
  </>);

  const [a, b] = screen.getAllByRole('region', { name: 'Колонки журнала задач' });
  const buttonA = within(a).getByRole('button', { name: 'Колонки' });
  const buttonB = within(b).getByRole('button', { name: 'Колонки' });
  const idA = buttonA.getAttribute('aria-controls')!;
  const idB = buttonB.getAttribute('aria-controls')!;
  expect(idA).toBeTruthy();
  expect(idB).toBeTruthy();
  expect(idA).not.toBe(idB);
  const targetA = document.getElementById(idA)!;
  const targetB = document.getElementById(idB)!;
  expect(targetA).not.toBeNull();
  expect(targetB).not.toBeNull();

  const expectClosed = (button: HTMLElement, target: HTMLElement, region: HTMLElement) => {
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBe(target);
    expect(target.hidden).toBe(true);
    expect(target.childElementCount).toBe(0);
    expect(within(region).queryByRole('checkbox', { name: 'Показать колонку Результат' })).toBeNull();
  };
  expectClosed(buttonA, targetA, a);
  expectClosed(buttonB, targetB, b);

  buttonA.focus();
  await user.keyboard('{Enter}');
  expect(buttonA.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(idA)).toBe(targetA);
  expect(targetA.hidden).toBe(false);
  expect((within(targetA).getByRole('checkbox', { name: 'Показать колонку Результат' }) as HTMLInputElement).checked).toBe(true);
  expectClosed(buttonB, targetB, b);
  expect(document.activeElement).toBe(buttonA);

  await user.keyboard(' ');
  expectClosed(buttonA, targetA, a);
  await user.click(buttonB);
  expect(buttonB.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(idB)).toBe(targetB);
  expect(targetB.hidden).toBe(false);
  expectClosed(buttonA, targetA, a);
  await user.click(buttonB);
  expectClosed(buttonB, targetB, b);
  expect((within(a).getByRole('combobox', { name: 'Сортировка журнала задач' }) as HTMLSelectElement).value).toBe('dueAt:asc');
  expect((within(b).getByRole('combobox', { name: 'Сортировка журнала задач' }) as HTMLSelectElement).value).toBe('title:desc');

  for (const settings of [first, second]) {
    expect(settings.toggleColumn).not.toHaveBeenCalled();
    expect(settings.moveColumn).not.toHaveBeenCalled();
    expect(settings.resetTableSettings).not.toHaveBeenCalled();
    expect(settings.setVisibleColumns).not.toHaveBeenCalled();
    expect(settings.setColumnOrder).not.toHaveBeenCalled();
  }
  expect(onSortSelect).not.toHaveBeenCalled();
});
