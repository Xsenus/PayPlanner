import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpFailure } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { Acts } from './Acts';

const state = vi.hoisted(() => ({
  actor: 7, canView: true, canExport: true,
  list: vi.fn(), summary: vi.fn(), csv: vi.fn(), download: vi.fn(), error: vi.fn(),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: state.actor, role: { id: 1 } } }) }));
vi.mock('../../hooks/useRolePermissions', () => ({ useRolePermissions: () => ({
  acts: { canView: state.canView, canExport: state.canExport }, accounts: {}, clients: {},
}) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ error: state.error }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({}) }));
vi.mock('../../hooks/useTranslation', () => ({ useTranslation: () => ({ t: () => undefined }) }));
vi.mock('../../hooks/useDocumentStatusSettings', () => ({ useDocumentStatusSettings: () => [] }));
vi.mock('../../hooks/usePersistedTableSettings', () => ({ usePersistedTableSettings: () => ({
  columnOrder: ['number'], orderedVisibleColumns: ['number'], visibleColumns: ['number'],
  pageSize: 20, getColumnWidth: () => 160, getTableWidth: () => 160,
}) }));
vi.mock('../../services/api', () => ({
  ApiHttpFailure: class extends Error {
    constructor(readonly status: number, message: string) { super(message); }
  },
  apiService: { getActs: state.list, getActsSummary: state.summary, exportActsCsv: state.csv },
}));
vi.mock('../../utils/downloadBlob', () => ({ downloadBlob: state.download }));
vi.mock('../DateRange/DatePeriodPicker', () => ({ DatePeriodPicker: () => null }));
vi.mock('./ActModal', () => ({ ActModal: () => null }));

const pageButton = 'Текущая страница';
const allButton = 'Все по фильтру';
const file = { blob: new Blob(['Акт'], { type: 'text/csv' }), fileName: 'acts.csv' };
const button = (name: string) => screen.getByRole('button', { name });
const ready = () => screen.findByRole('group', { name: 'Экспорт актов в CSV' });
const unavailable = () => expect(screen.queryByRole('group', { name: 'Экспорт актов в CSV' })).toBeNull();
const rows = (total = 2, page = 1) => {
  const offset = (page - 1) * 20;
  const items = Array.from({ length: Math.min(20, total - offset) }, (_, index) => ({
    id: 990 - offset - index, number: 'A-' + (offset + index), status: 'Signed', workflowStatus: 'Signed',
    type: 'Expense', amount: 100, date: '2026-12-01',
  }));
  return { items, total, page, pageSize: 20 };
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

describe('DOC-10 act CSV', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  beforeEach(() => {
    sessionStorage.clear();
    session = documentCopyTestSession();
    state.actor = 7;
    state.canExport = state.canView = true;
    state.list.mockReset().mockResolvedValue(rows());
    state.summary.mockReset().mockResolvedValue({});
    state.csv.mockReset().mockResolvedValue(file);
    state.download.mockReset();
    state.error.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    session.restore();
    sessionStorage.clear();
    for (const actor of [7, 8]) localStorage.removeItem('pp.acts.' + actor + '.period');
  });

  it('uses the same filters and sort on the last page of 51 acts, with ordered IDs only for page export', async () => {
    const dates = { from: '2026-12-01', to: '2026-12-31' };
    localStorage.setItem('pp.acts.7.period', JSON.stringify({ mode: 'custom', ...dates }));
    sessionStorage.setItem('pp.acts.7.viewState.All.v1', JSON.stringify({
      typeFilter: 'Expense', statusFilter: 'Signed', workflowStatusFilter: 'Signed',
      search: '  Акт  ', sortState: { key: 'amount', direction: 'asc' }, page: 2,
    }));
    state.list.mockImplementation(async ({ page }: { page: number }) => rows(51, page));
    render(<Acts />);
    await ready();
    fireEvent.click(screen.getByTestId('pagination-next'));
    await screen.findByText('A-50');
    await ready();
    const query = { ...dates, type: 'Expense', status: 'Signed', workflowStatus: 'Signed', search: 'Акт',
      sortBy: 'amount', sortDir: 'asc', page: 3, pageSize: 20 };
    expect(state.list.mock.calls.at(-1)?.[0]).toMatchObject(query);
    fireEvent.click(button(pageButton));
    await waitFor(() => expect(state.download).toHaveBeenCalledWith(file.blob, file.fileName));
    expect(state.csv).toHaveBeenCalledExactlyOnceWith({
      ...query, scope: 'page', pageIds: '950,949,948,947,946,945,944,943,942,941,940',
    }, { signal: expect.any(AbortSignal) });
    fireEvent.click(button(allButton));
    await waitFor(() => expect(state.download).toHaveBeenCalledTimes(2));
    expect(state.csv.mock.calls[1][0]).toEqual({ ...query, scope: 'filtered' });
    expect(state.csv.mock.calls[1][0]).not.toHaveProperty('pageIds');
  });

  it.each([5000, 5001])('checks the filtered limit at %i while keeping the page available', async total => {
    state.list.mockResolvedValue(rows(total));
    render(<Acts />);
    await ready();
    expect(button(allButton).hasAttribute('disabled')).toBe(total > 5000);
    if (total > 5000) expect(screen.getByText(/не более 5000 актов/)).toBeTruthy();
    fireEvent.click(button(allButton));
    if (total > 5000) fireEvent.click(button(pageButton));
    await waitFor(() => expect(state.download).toHaveBeenCalledOnce());
    expect(state.csv).toHaveBeenCalledOnce();
    expect(state.csv.mock.calls[0][0].scope).toBe(total > 5000 ? 'page' : 'filtered');
  });

  it('withholds both actions during typing, reads and failed refreshes', async () => {
    render(<Acts />);
    await ready();
    const pending = deferred<ReturnType<typeof rows>>();
    state.list.mockReturnValueOnce(pending.promise);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'договор' } });
    unavailable();
    await waitFor(() => expect(state.list.mock.calls.at(-1)?.[0].search).toBe('договор'));
    unavailable();
    await act(async () => { pending.resolve(rows()); });
    await ready();
    state.list.mockRejectedValueOnce(new Error('Не удалось обновить акты.'));
    fireEvent.click(button('Обновить'));
    await waitFor(() => expect(state.error).toHaveBeenCalled());
    unavailable();
    expect(state.csv).not.toHaveBeenCalled();
  });

  it('requires read and export rights and a complete list of unique act IDs', async () => {
    state.canView = false;
    const view = render(<Acts />);
    unavailable();
    expect(state.list).not.toHaveBeenCalled();
    state.canView = true;
    state.canExport = false;
    view.rerender(<Acts />);
    await screen.findByText('A-0');
    unavailable();
    const invalid = rows();
    invalid.items[1].id = invalid.items[0].id;
    state.list.mockResolvedValueOnce(invalid);
    state.canExport = true;
    view.rerender(<Acts />);
    await screen.findByText('A-1');
    unavailable();
    expect(state.csv).not.toHaveBeenCalled();
  });

  it.each(['view', 'export', 'actor', 'login', 'filter', 'unmount'])('ignores late downloads after a change of %s', async change => {
    const pending = deferred<typeof file>();
    state.csv.mockReturnValueOnce(pending.promise);
    const view = render(<Acts />);
    await ready();
    fireEvent.click(button(pageButton));
    fireEvent.click(button(allButton));
    expect(state.csv).toHaveBeenCalledOnce();
    const signal = state.csv.mock.calls[0][1].signal as AbortSignal;
    if (change === 'login') session.replace();
    else if (change === 'unmount') view.unmount();
    else if (change === 'filter') fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'новый' } });
    else {
      if (change === 'view') state.canView = false;
      if (change === 'export') state.canExport = false;
      if (change === 'actor') state.actor = 8;
      view.rerender(<Acts />);
    }
    await act(async () => { pending.resolve(file); });
    if (change !== 'login') expect(signal.aborted).toBe(true);
    if (change === 'view' || change === 'export') unavailable();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.error).not.toHaveBeenCalled();
  });

  it.each([204, 403, 409])('requires a fresh page after HTTP %i and only retries on a new click', async status => {
    const message = 'Выгрузка недоступна. Обновите журнал.';
    state.csv.mockRejectedValueOnce(new ApiHttpFailure(status, message));
    render(<Acts />);
    await ready();
    fireEvent.click(button(pageButton));
    await waitFor(() => expect(state.error).toHaveBeenCalledWith(message));
    expect(state.download).not.toHaveBeenCalled();
    expect(state.csv).toHaveBeenCalledOnce();
    unavailable();
    fireEvent.click(button('Обновить'));
    await ready();
    fireEvent.click(button(pageButton));
    await waitFor(() => expect(state.download).toHaveBeenCalledOnce());
  });

  it('allows retry after timeout without downloading a late result', async () => {
    const pending = deferred<typeof file>();
    state.csv.mockReturnValueOnce(pending.promise);
    render(<Acts />);
    await ready();
    vi.useFakeTimers();
    fireEvent.click(button(allButton));
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(state.csv.mock.calls[0][1].signal.aborted).toBe(true);
    expect(state.error).toHaveBeenCalledWith(expect.stringContaining('слишком много времени'));
    await act(async () => { fireEvent.click(button(pageButton)); });
    await act(async () => { pending.resolve(file); });
    expect(state.csv).toHaveBeenCalledTimes(2);
    expect(state.download).toHaveBeenCalledOnce();
  });
});
