import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { apiService } from '../../services/api';
import { TaxRegisterJournal } from './TaxRegisterJournal';

vi.mock('../../services/api', () => ({
  apiService: { getTaxRegisterJournal: vi.fn(), getTaskJournalAssignees: vi.fn() },
}));

it('exposes the expanded and collapsed journal states without adding reads', async () => {
  const user = userEvent.setup();
  const readJournal = vi.mocked(apiService.getTaxRegisterJournal);
  readJournal.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
  render(<TaxRegisterJournal companyId={1} refreshToken={0} isCurrentOwner={() => true} />);

  const expand = screen.getByRole('button', { name: 'Журнал событий', expanded: false });
  expect(screen.queryByTestId('tax-register-journal-list')).toBeNull();
  expect(readJournal).not.toHaveBeenCalled();

  await user.click(expand);
  const collapse = screen.getByRole('button', { name: 'Скрыть журнал событий', expanded: true });
  expect(await screen.findByText('Событий нет.')).toBeTruthy();
  expect(readJournal).toHaveBeenCalledTimes(1);

  await user.click(collapse);
  expect(screen.getByRole('button', { name: 'Журнал событий', expanded: false })).toBeTruthy();
  expect(screen.queryByTestId('tax-register-journal-list')).toBeNull();
  expect(readJournal).toHaveBeenCalledTimes(1);
});
