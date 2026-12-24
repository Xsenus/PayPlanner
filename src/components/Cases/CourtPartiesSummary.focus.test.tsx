import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ClientCaseCourtParty } from '../../types';
import { CourtPartiesSummary } from './CourtPartiesSummary';

const parties = Array.from({ length: 37 }, (_, i): ClientCaseCourtParty => ({
  id: i + 1,
  clientCaseId: 15,
  displayName: `Учебный участник ${i + 1}`,
  side: 'respondent',
  sideLabel: 'Ответчик',
  processRole: 'Ответчик',
  isArchived: false,
  createdAt: '2026-10-28T09:00:00Z',
}));

const listCount = () => within(screen.getByRole('list', { name: 'Список участников процесса' })).getAllByRole('listitem').length;

it('hands focus to the remaining pagination button only when the focused control disappears', async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();
  render(<CourtPartiesSummary parties={parties} loading={false} error={null} onRetry={onRetry} />);
  const more = screen.getByRole('button', { name: 'Показать ещё 20' });
  more.focus();
  expect(listCount()).toBe(6);
  await user.keyboard('{Enter}');
  expect(listCount()).toBe(26);
  expect(screen.getByRole('button', { name: 'Показать ещё 11' })).toBe(more);
  expect(document.activeElement).toBe(more);

  await user.click(more);
  expect(listCount()).toBe(37);
  expect(more.isConnected).toBe(false);
  const collapse = screen.getByRole('button', { name: 'Свернуть список' });
  expect(document.activeElement).toBe(collapse);
  await user.keyboard('{Enter}');
  expect(listCount()).toBe(6);
  expect(collapse.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Показать ещё 20' }));
  expect(onRetry).not.toHaveBeenCalled();
});

it('does not steal focus from an external control during an unfocused programmatic disclosure', () => {
  const onRetry = vi.fn();
  render(<>
    <button type="button">Внешний контроль</button>
    <CourtPartiesSummary parties={parties.slice(0, 7)} loading={false} error={null} onRetry={onRetry} />
  </>);
  const external = screen.getByRole('button', { name: 'Внешний контроль' });
  external.focus();
  fireEvent.click(screen.getByRole('button', { name: 'Показать ещё 1' }));
  expect(listCount()).toBe(7);
  expect(document.activeElement).toBe(external);
  fireEvent.click(screen.getByRole('button', { name: 'Свернуть список' }));
  expect(listCount()).toBe(6);
  expect(document.activeElement).toBe(external);
  expect(onRetry).not.toHaveBeenCalled();
});

it('does not reuse a completed focus request when a later read changes the list', async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();
  const viewFor = (rows: ClientCaseCourtParty[], loading = false, error: string | null = null) => <>
    <button type="button">Внешний контроль</button>
    <CourtPartiesSummary parties={rows} loading={loading} error={error} onRetry={onRetry} />
  </>;
  const view = render(viewFor(parties));
  const more = screen.getByRole('button', { name: 'Показать ещё 20' });
  more.focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(more);
  view.rerender(viewFor(parties.slice(0, 20)));
  expect(listCount()).toBe(20);
  expect(more.isConnected).toBe(false);
  expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Свернуть список' }));

  const external = screen.getByRole('button', { name: 'Внешний контроль' });
  external.focus();
  view.rerender(viewFor(parties, true));
  expect(screen.getByRole('status')).toBeTruthy();
  expect(document.activeElement).toBe(external);
  view.rerender(viewFor(parties, false, 'Учебная ошибка'));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(document.activeElement).toBe(external);
  view.rerender(viewFor(parties.slice(0, 5)));
  expect(listCount()).toBe(5);
  expect(document.activeElement).toBe(external);
  expect(onRetry).not.toHaveBeenCalled();
});

it('does not request a handoff for an intermediate click when the parent shrinks the list in the same event', async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();

  function ShrinkingList() {
    const [rows, setRows] = useState(parties);
    return <div onClick={() => setRows(parties.slice(0, 20))}>
      <CourtPartiesSummary parties={rows} loading={false} error={null} onRetry={onRetry} />
    </div>;
  }

  render(<ShrinkingList />);
  const more = screen.getByRole('button', { name: 'Показать ещё 20' });
  more.focus();
  await user.keyboard('{Enter}');
  expect(listCount()).toBe(20);
  expect(more.isConnected).toBe(false);
  expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Свернуть список' }));
  expect(onRetry).not.toHaveBeenCalled();
});
