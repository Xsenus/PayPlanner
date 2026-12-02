import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActNumberPreview } from './ActNumberPreview';
import { apiService } from '../../services/api';
vi.mock('../../services/api', () => ({ apiService: { getActNextNumber: vi.fn() } }));
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  localStorage.setItem('pp_token', `synthetic.${btoa(JSON.stringify({ sub: '7' }))}.signature`);
  localStorage.setItem('pp.auth-session-epoch.v1', 'preview-session');
  vi.mocked(apiService.getActNextNumber).mockReset();
});
afterEach(() => { localStorage.clear(); });
it('shows a readonly provisional number for the selected act year', async () => {
  vi.mocked(apiService.getActNextNumber).mockResolvedValue({ year: 2027, nextNumber: '1' });
  render(<ActNumberPreview date="2027-01-01" ownerScope="actor-source" />);
  await waitFor(() => expect(screen.getByLabelText('Номер акта')).toHaveProperty('value', '1'));
  expect(screen.getByLabelText('Номер акта')).toHaveProperty('readOnly', true);
  expect(screen.getByText(/Предварительный номер/)).toBeTruthy();
  expect(apiService.getActNextNumber).toHaveBeenCalledWith('2027-01-01');
});
it('keeps the assignment placeholder while loading and after a preview failure', async () => {
  vi.mocked(apiService.getActNextNumber).mockRejectedValue(new Error('Unavailable'));
  render(<ActNumberPreview date="2027-01-01" ownerScope="actor-source" />);
  await act(async () => undefined);
  expect(screen.getByLabelText('Номер акта')).toHaveProperty('value', 'Присваивается при сохранении');
});
it.each(['date', 'owner', 'session'])('suppresses a late preview after %s changes', async (kind) => {
  const old = deferred<{ year: number; nextNumber: string }>();
  vi.mocked(apiService.getActNextNumber).mockReturnValueOnce(old.promise).mockResolvedValue({ year: 2028, nextNumber: '2' });
  const view = render(<ActNumberPreview date="2027-01-01" ownerScope="old" />);
  if (kind === 'session') localStorage.setItem('pp.auth-session-epoch.v1', 'replacement');
  else view.rerender(<ActNumberPreview date={kind === 'date' ? '2028-01-01' : '2027-01-01'} ownerScope="new" />);
  await act(async () => { old.resolve({ year: 2027, nextNumber: 'OLD' }); });
  expect((screen.getByLabelText('Номер акта') as HTMLInputElement).value).not.toBe('OLD');
});
it('does not request a number while the form is closed', () => {
  render(<ActNumberPreview date="2027-01-01" ownerScope="closed" enabled={false} />);
  expect(apiService.getActNextNumber).not.toHaveBeenCalled();
});
