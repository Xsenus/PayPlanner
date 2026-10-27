import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskTimerPanel } from './TaskTimerPanel';

const api = vi.hoisted(() => ({ getCurrentTaskTimer: vi.fn(), getTaskTimerHistory: vi.fn(), getTaskTimerCorrections: vi.fn(), startTaskTimer: vi.fn(), stopTaskTimer: vi.fn(), correctTaskTimer: vi.fn() }));
vi.mock('../../services/api', () => ({ apiService: api }));
const running = { id: 'c89554b9-91b2-44e8-a8db-666ecdddcfa1', taskId: 101, startedAtUtc: '2026-10-27T10:00:00Z', stoppedAtUtc: null, correctedSeconds: null, revision: 0 };

describe('TaskTimerPanel', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    api.getCurrentTaskTimer.mockResolvedValue(null);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('updates the approximate elapsed time without polling and stops the clock on unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T10:00:30Z'));
    api.getCurrentTaskTimer.mockResolvedValue(running);
    const view = render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Прошло примерно: 0 мин 30 с')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText('Прошло примерно: 0 мин 32 с')).toBeTruthy();
    expect(api.getCurrentTaskTimer).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts and stops the current employee timer', async () => {
    api.startTaskTimer.mockResolvedValue(running);
    api.stopTaskTimer.mockResolvedValue({ ...running, stoppedAtUtc: '2026-10-27T10:10:00Z' });
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Запустить таймер' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    await screen.findByText('Таймер этой задачи запущен.');
    expect(api.startTaskTimer).toHaveBeenCalledWith(101, expect.any(String));
    fireEvent.click(screen.getByRole('button', { name: 'Остановить таймер' }));
    await screen.findByText('Таймер не запущен.');
    expect(api.stopTaskTimer).toHaveBeenCalledWith(running.id);
  });

  it('retains and reuses the same request after an uncertain response and reopening', async () => {
    api.startTaskTimer.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(running);
    const view = render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Запустить таймер' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    await screen.findByRole('alert');
    const first = api.startTaskTimer.mock.calls[0][1];
    view.unmount();
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Запустить таймер' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    await screen.findByText('Таймер этой задачи запущен.');
    expect(api.startTaskTimer.mock.calls[1][1]).toBe(first);
  });

  it('acknowledges a recovered start so the next timer receives a fresh request ID', async () => {
    api.startTaskTimer.mockRejectedValueOnce(new Error('network')).mockImplementationOnce(async (_taskId, id) => ({ ...running, id }));
    api.stopTaskTimer.mockResolvedValue({ ...running, stoppedAtUtc: '2026-10-27T10:10:00Z' });
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Запустить таймер' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    await screen.findByRole('alert');
    const first = api.startTaskTimer.mock.calls[0][1];
    api.getCurrentTaskTimer.mockResolvedValueOnce({ ...running, id: first });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить состояние' }));
    await screen.findByText('Таймер этой задачи запущен.');
    fireEvent.click(screen.getByRole('button', { name: 'Остановить таймер' }));
    await screen.findByText('Таймер не запущен.');
    fireEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    await screen.findByText('Таймер этой задачи запущен.');
    expect(api.startTaskTimer.mock.calls[1][1]).not.toBe(first);
  });

  it('allows stopping another task without revealing its identity', async () => {
    api.getCurrentTaskTimer.mockResolvedValue({ ...running, taskId: null });
    render(<TaskTimerPanel taskId={101} userId={4} canStart={false} />);
    await screen.findByText('У вас уже запущен таймер другой задачи.');
    expect(screen.getByRole('button', { name: 'Остановить таймер' })).not.toHaveProperty('disabled', true);
  });

  it('does not offer a start when the current state cannot be read', async () => {
    api.getCurrentTaskTimer.mockRejectedValue(new Error('network'));
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Запустить таймер' })).toHaveProperty('disabled', true);
  });

  it('loads personal history only on request and reports a truncated list', async () => {
    const cursor = { beforeStartedAtUtc: running.startedAtUtc, beforeId: running.id };
    api.getTaskTimerHistory.mockResolvedValueOnce({ items: [{ ...running, stoppedAtUtc: '2026-10-27T10:37:00Z' }], hasMore: true, nextCursor: cursor })
      .mockResolvedValueOnce({ items: [{ ...running, stoppedAtUtc: '2026-10-27T10:37:00Z' }], hasMore: false, nextCursor: null });
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Моя история времени' })).not.toHaveProperty('disabled', true));
    expect(api.getTaskTimerHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Моя история времени' }));
    expect((await screen.findByText(/Завершённые интервалы \(загруженные\)/)).textContent).toContain('37 мин');
    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние записи' }));
    await waitFor(() => expect(api.getTaskTimerHistory).toHaveBeenLastCalledWith(101, cursor));
    expect((await screen.findAllByText(/37 мин/))).toHaveLength(2);
  });

  it('corrects a stopped interval with a reason and current revision', async () => {
    const stopped = { ...running, stoppedAtUtc: '2026-10-27T10:37:00Z' };
    api.getTaskTimerHistory.mockResolvedValue({ items: [stopped], hasMore: false, nextCursor: null });
    api.correctTaskTimer.mockResolvedValue({ ...stopped, correctedSeconds: 1200, revision: 1 });
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Моя история времени' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Моя история времени' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Исправить длительность' }));
    fireEvent.change(screen.getByLabelText('Длительность, целых минут'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Перерыв' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить исправление' }));
    expect(await screen.findByText(/20 мин \(исправлено\)/)).toBeTruthy();
    expect(screen.getByText('Завершённые интервалы: 20 мин')).toBeTruthy();
    expect(api.correctTaskTimer).toHaveBeenCalledWith(101, running.id, 0, 1200, 'Перерыв');
  });

  it('shows correction reasons on demand and loads older changes without rounding identifiers', async () => {
    api.getTaskTimerHistory.mockResolvedValue({ items: [{ ...running, stoppedAtUtc: '2026-10-27T10:37:00Z' }], hasMore: false, nextCursor: null });
    api.getTaskTimerCorrections.mockResolvedValueOnce({ items: [{ id: '9007199254740995', previousSeconds: null, newSeconds: 1200, reason: 'Перерыв', createdAtUtc: running.startedAtUtc }], nextBeforeId: '9007199254740995' })
      .mockResolvedValueOnce({ items: [{ id: '9007199254740994', previousSeconds: null, newSeconds: 900, reason: 'Уточнение', createdAtUtc: running.startedAtUtc }], nextBeforeId: null });
    render(<TaskTimerPanel taskId={101} userId={4} canStart />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Моя история времени' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Моя история времени' }));
    fireEvent.click(await screen.findByRole('button', { name: 'История исправлений' }));
    await screen.findByText(/Перерыв/);
    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние исправления' }));
    await screen.findByText(/Уточнение/);
    expect(api.getTaskTimerCorrections).toHaveBeenLastCalledWith(101, running.id, '9007199254740995');
  });
});
