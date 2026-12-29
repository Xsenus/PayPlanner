import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from '../services/api';
import { usePersistedTableSettings } from './usePersistedTableSettings';

vi.mock('../services/api', () => ({
  apiService: {
    getUserSetting: vi.fn(),
    initializeUserSetting: vi.fn(),
    upsertUserSetting: vi.fn(),
  },
}));

type TestColumnKey = 'number' | 'title' | 'date' | 'hidden';

function TableSettingsProbe({ userId = 0, enabled = true, persistLocally = true, settingsKey }: {
  userId?: number; enabled?: boolean; persistLocally?: boolean; settingsKey?: string;
}) {
  const {
    visibleColumns, orderedVisibleColumns, getColumnWidth, getTableWidth, handleResizeStart,
    toggleColumn, moveColumn, pageSize, setPageSize, resetTableSettings,
  } = usePersistedTableSettings<TestColumnKey>({
    enabled,
    persistLocally,
    storageKey: userId ? `pp.test_table_settings.${userId}` : 'pp.test_table_settings',
    settingsKey: settingsKey ?? (userId ? `test_table_settings.${userId}` : 'test_table_settings'),
    columns: [
      { key: 'number', defaultVisible: true, defaultWidth: 120 },
      { key: 'title', defaultVisible: true, defaultWidth: 220 },
      { key: 'date', defaultVisible: true, defaultWidth: 160 },
      { key: 'hidden', defaultVisible: false, defaultWidth: 90 },
    ],
    defaultPageSize: 10,
  });

  return (
    <>
      <div data-testid="visible-columns">{visibleColumns.join(',')}</div>
      <div data-testid="ordered-visible-columns">{orderedVisibleColumns.join(',')}</div>
      <div data-testid="title-width">{getColumnWidth('title')}</div>
      <div data-testid="table-width">{getTableWidth(52)}</div>
      <div data-testid="page-size">{pageSize}</div>
      <button data-testid="larger-page" onClick={() => setPageSize(50)} />
      <button data-testid="reset" onClick={resetTableSettings} />
      <button data-testid="hide-number" onClick={() => toggleColumn('number')} />
      <button data-testid="hide-title" onClick={() => toggleColumn('title')} />
      <button data-testid="hide-date" onClick={() => toggleColumn('date')} />
      <button data-testid="move-date-up" onClick={() => moveColumn('date', 'up')} />
      <div data-testid="resize-title" onMouseDown={(event) => handleResizeStart('title', event)} />
    </>
  );
}

describe('usePersistedTableSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(apiService.getUserSetting).mockResolvedValue(null);
    vi.mocked(apiService.initializeUserSetting).mockImplementation(async (key, value) => ({ key, value }));
    vi.mocked(apiService.upsertUserSetting).mockResolvedValue({
      key: 'test_table_settings',
      value: '{}',
    });
  });

  describe('VIS-01 personal column settings', () => {
    const key = 'test_table_settings';
    const storageKey = 'pp.test_table_settings';
    const order = ['number', 'title', 'date', 'hidden'];
    const response = (settings: object) => ({ key, value: JSON.stringify(settings) });
    const flush = async (ms = 0) => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    };
    function deferRead() {
      let finish!: (result: Awaited<ReturnType<typeof apiService.getUserSetting>>) => void;
      vi.mocked(apiService.getUserSetting).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      return finish;
    }

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it.each(['network error', 'invalid JSON'])('keeps the local view without overwriting the server after %s', async failure => {
      localStorage.setItem(storageKey, JSON.stringify({ visibleColumns: ['date'], columnOrder: order, pageSize: 30 }));
      if (failure === 'network error') vi.mocked(apiService.getUserSetting).mockRejectedValueOnce(new Error('Failed to fetch'));
      else vi.mocked(apiService.getUserSetting).mockResolvedValueOnce({ key, value: '{"visibleColumns":[' });

      render(<TableSettingsProbe />);
      await flush();
      await flush(700);
      expect(apiService.getUserSetting).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('date');
      expect(JSON.parse(localStorage.getItem(storageKey)!)).toMatchObject({ visibleColumns: ['date'], pageSize: 30 });
      expect(apiService.upsertUserSetting).not.toHaveBeenCalled();
    });

    it('keeps edits made during the initial read and saves the edited layout only after that read succeeds', async () => {
      const finish = deferRead();
      render(<TableSettingsProbe />);
      fireEvent.click(screen.getByTestId('hide-number'));
      fireEvent.click(screen.getByTestId('move-date-up'));
      fireEvent.mouseDown(screen.getByTestId('resize-title'), { clientX: 120 });
      fireEvent.mouseMove(window, { clientX: 180 });
      fireEvent.mouseUp(window);
      fireEvent.click(screen.getByTestId('larger-page'));
      await flush(700);
      expect(apiService.upsertUserSetting).not.toHaveBeenCalled();
      const edited = JSON.parse(localStorage.getItem(storageKey)!);
      expect(edited).toMatchObject({
        visibleColumns: ['title', 'date'], columnOrder: ['number', 'date', 'title', 'hidden'],
        columnWidths: { title: 280 }, pageSize: 50,
      });

      await act(async () => { finish(response({
        visibleColumns: ['number', 'title', 'date'], columnOrder: order, columnWidths: { title: 180, date: 305 }, pageSize: 15,
      })); });
      await flush(700);
      expect.soft(screen.getByTestId('ordered-visible-columns').textContent).toBe('date,title');
      const merged = { ...edited, columnWidths: { ...edited.columnWidths, date: 305 } };
      expect.soft(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(merged);
      expect(apiService.upsertUserSetting).toHaveBeenCalledTimes(1);
      expect(JSON.parse(vi.mocked(apiService.upsertUserSetting).mock.calls[0][1])).toEqual(merged);
    });

    it('applies a deliberate reset even if the server returns a saved width afterwards', async () => {
      const finish = deferRead();
      render(<TableSettingsProbe />);
      fireEvent.click(screen.getByTestId('reset'));
      await act(async () => finish(response({ columnWidths: { date: 305 }, pageSize: 50 })));
      await flush(700);
      expect(JSON.parse(vi.mocked(apiService.upsertUserSetting).mock.calls[0][1])).toMatchObject({
        columnWidths: { date: 160 }, pageSize: 10,
      });
    });

    it('isolates both local caches and a late response when only the employee storage key changes', async () => {
      const first = { visibleColumns: ['title'], columnOrder: order, columnWidths: { title: 260 }, pageSize: 15 };
      const second = { visibleColumns: ['date'], columnOrder: order, columnWidths: { title: 340 }, pageSize: 40 };
      localStorage.setItem(`${storageKey}.1`, JSON.stringify(first));
      localStorage.setItem(`${storageKey}.2`, JSON.stringify(second));
      const finishFirst = deferRead();
      const finishSecond = deferRead();
      const view = render(<TableSettingsProbe userId={1} settingsKey={key} />);
      expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('title');

      const writes = vi.spyOn(Storage.prototype, 'setItem');
      try {
        view.rerender(<TableSettingsProbe userId={2} settingsKey={key} />);
        expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('date');
        await act(async () => { finishSecond(null); });
        await act(async () => { finishFirst(response({ visibleColumns: ['number'], columnOrder: order })); });
        await flush(700);
        expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('date');
        expect(JSON.parse(localStorage.getItem(`${storageKey}.1`)!)).toMatchObject(first);
        expect(JSON.parse(localStorage.getItem(`${storageKey}.2`)!)).toMatchObject(second);
        expect(apiService.upsertUserSetting).not.toHaveBeenCalled();
        expect(apiService.initializeUserSetting).toHaveBeenCalledTimes(1);
        expect(JSON.parse(vi.mocked(apiService.initializeUserSetting).mock.calls[0][1])).toMatchObject(second);
        // Even a transient cross-account write is visible to other tabs.
        for (const [target, value] of writes.mock.calls) {
          if (target === `${storageKey}.2`) expect(JSON.parse(value)).toMatchObject(second);
        }
      } finally {
        writes.mockRestore();
      }
    });

    it('loads the saved layout and persists an explicit reset of all personal options', async () => {
      vi.mocked(apiService.getUserSetting).mockResolvedValueOnce(response({
        visibleColumns: ['date', 'title'], columnOrder: ['date', 'title', 'number', 'hidden'],
        columnWidths: { title: 340 }, pageSize: 40,
      }));
      render(<TableSettingsProbe />);
      await flush();
      expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('date,title');
      expect(screen.getByTestId('title-width').textContent).toBe('340');
      expect(screen.getByTestId('page-size').textContent).toBe('40');
      fireEvent.click(screen.getByTestId('reset'));
      await flush(700);
      expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('number,title,date');
      const defaults = JSON.parse(localStorage.getItem(storageKey)!);
      expect(defaults).toMatchObject({
        visibleColumns: ['number', 'title', 'date'], columnOrder: order, columnWidths: { title: 220 }, pageSize: 10,
      });
      expect(apiService.upsertUserSetting).toHaveBeenCalledTimes(1);
      expect(JSON.parse(vi.mocked(apiService.upsertUserSetting).mock.calls[0][1])).toEqual(defaults);
    });
  });

  it('keeps local-only persistence when server synchronization is disabled', () => {
    render(<TableSettingsProbe enabled={false} />);
    fireEvent.click(screen.getByTestId('hide-title'));
    expect(JSON.parse(localStorage.getItem('pp.test_table_settings') ?? '{}').visibleColumns).toEqual(['number', 'date']);
    expect(apiService.getUserSetting).not.toHaveBeenCalled();
    expect(apiService.upsertUserSetting).not.toHaveBeenCalled();
  });

  it('can persist to the server without reading or replacing the local cache', async () => {
    const cached = JSON.stringify({ visibleColumns: ['title'] });
    localStorage.setItem('pp.test_table_settings', cached);
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'test_table_settings', value: JSON.stringify({ visibleColumns: ['number', 'title', 'date'], pageSize: 20 }) });
    render(<TableSettingsProbe persistLocally={false} />);
    await waitFor(() => expect(apiService.getUserSetting).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('hide-title'));
    await waitFor(() => expect(apiService.upsertUserSetting).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem('pp.test_table_settings')).toBe(cached);
    expect(JSON.parse(vi.mocked(apiService.upsertUserSetting).mock.calls[0][1]).visibleColumns).toEqual(['number', 'date']);
  });

  it('adds newly introduced default-visible columns to saved settings', () => {
    localStorage.setItem(
      'pp.test_table_settings',
      JSON.stringify({
        visibleColumns: ['number', 'date'],
        columnOrder: ['number', 'date', 'hidden'],
        columnWidths: {},
        pageSize: 10,
      }),
    );

    render(<TableSettingsProbe />);

    expect(screen.getByTestId('visible-columns').textContent).toBe('number,date,title');
    expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('number,date,title');
  });

  it('recalculates total table width when a column is resized', () => {
    render(<TableSettingsProbe />);

    expect(screen.getByTestId('title-width').textContent).toBe('220');
    expect(screen.getByTestId('table-width').textContent).toBe('552');

    fireEvent.mouseDown(screen.getByTestId('resize-title'), { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 160 });
    fireEvent.mouseUp(window);

    expect(screen.getByTestId('title-width').textContent).toBe('280');
    expect(screen.getByTestId('table-width').textContent).toBe('612');
  });

  it('PAY-6: restores saved visibility, order and width from the server after a refresh', async () => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({
      key: 'test_table_settings',
      value: JSON.stringify({
        visibleColumns: ['date', 'number'],
        columnOrder: ['date', 'number', 'title', 'hidden'],
        columnWidths: { date: 300, unknown: 500 },
        pageSize: 10,
      }),
    });

    render(<TableSettingsProbe />);

    await waitFor(() => expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('date,number'));
    expect(screen.getByTestId('visible-columns').textContent).toBe('date,number');
    expect(JSON.parse(localStorage.getItem('pp.test_table_settings') ?? '{}').columnWidths).not.toHaveProperty('unknown');
  });

  it('PAY-6: keeps settings of different accounts separate', () => {
    localStorage.setItem('pp.test_table_settings.1', JSON.stringify({
      visibleColumns: ['number'],
      columnOrder: ['number', 'title', 'date', 'hidden'],
      columnWidths: {},
      pageSize: 10,
    }));

    const first = render(<TableSettingsProbe userId={1} />);
    expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('number');
    first.unmount();

    render(<TableSettingsProbe userId={2} />);
    expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('number,title,date');
  });

  it('PAY-6: never hides the last visible column and persists a changed order', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<TableSettingsProbe userId={3} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      fireEvent.click(screen.getByTestId('hide-number'));
      fireEvent.click(screen.getByTestId('hide-title'));
      fireEvent.click(screen.getByTestId('hide-date'));
      expect(screen.getByTestId('visible-columns').textContent).toBe('date');

      fireEvent.click(screen.getByTestId('hide-number'));
      fireEvent.click(screen.getByTestId('move-date-up'));
      expect(screen.getByTestId('ordered-visible-columns').textContent).toBe('number,date');

      await act(async () => { await vi.advanceTimersByTimeAsync(700); });
      const saved = JSON.parse(vi.mocked(apiService.upsertUserSetting).mock.calls.at(-1)?.[1] ?? '{}');
      expect(saved.visibleColumns).toEqual(expect.arrayContaining(['date', 'number']));
      expect(saved.columnOrder.slice(0, 3)).toEqual(['number', 'date', 'title']);
    } finally {
      vi.useRealTimers();
    }
  });
});
