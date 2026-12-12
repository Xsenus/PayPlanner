import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpFailure } from '../../services/api';
import { PendingChatSends } from './PendingChatSends';

const api = vi.hoisted(() => ({ getPendingSends: vi.fn(), getSendStatus: vi.fn(), resumeSend: vi.fn() }));
vi.mock('../../services/internalChatApi', () => ({ internalChatApi: api }));
const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
const second = '6edb5c44-84dc-41aa-bde8-e14bdc1c7238';
const item = { attemptId: 'saved-attempt', clientRequestId: key, createdAt: '2026-10-03T10:00:00Z', fileCount: 2, totalSizeBytes: 6 };
const waiting = { clientRequestId: key, status: 'waiting' as const, automaticRecovery: true, description: 'Подготавливаются копии файлов.' };
const message = { id: 23, threadId: 12, authorUserId: 7, text: 'Первый текст' };

describe('PendingChatSends', () => {
  beforeEach(() => {
    Object.values(api).forEach((mock) => mock.mockReset());
    api.getPendingSends.mockResolvedValue({ status: 'pending', items: [item] });
    api.getSendStatus.mockResolvedValue(waiting);
    api.resumeSend.mockResolvedValue({ ...waiting, status: 'published', message });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('retries reading the same send after a status request fails', async () => {
    api.getSendStatus.mockRejectedValueOnce(new Error('Временная ошибка чтения статуса'));
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={null} onPublished={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить отправку' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Временная ошибка чтения статуса');

    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    await screen.findByRole('status');
    expect(api.getSendStatus).toHaveBeenCalledTimes(2);
    expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(api.getPendingSends).toHaveBeenCalledTimes(1);
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('removes an unverified send after a 404 while keeping other pending sends available', async () => {
    const other = { ...item, attemptId: 'other-attempt', clientRequestId: second };
    api.getPendingSends.mockResolvedValue({ status: 'pending', items: [item, other] });
    api.getSendStatus.mockRejectedValueOnce(new ApiHttpFailure(404, 'Отправка не найдена.'));
    const onPublished = vi.fn();
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={onPublished} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Обновить состояние' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Отправка не найдена.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Продолжить отправку' })).toBeNull();
    expect(screen.getByText('Незавершённые отправки: 1')).toBeTruthy();
    expect(screen.queryByText('Доступ к отправкам закрыт.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    expect((await screen.findByRole('status')).textContent).toContain(waiting.description);
    expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(api.resumeSend).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it.each([401, 403])('hides saved sends when an exact status read returns %i', async (status) => {
    const onPublished = vi.fn();
    api.getSendStatus.mockRejectedValueOnce(new ApiHttpFailure(status, 'Доступ к отправкам закрыт.'));
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={onPublished} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить отправку' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Доступ к отправкам закрыт.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Незавершённые отправки: 1')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Продолжить отправку' })).toBeNull();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it('ignores a late published status when discovery has denied access', async () => {
    let finishStatus!: (result: object) => void;
    let denyDiscovery!: (error: Error) => void;
    api.getSendStatus.mockImplementationOnce(() => new Promise((resolve) => { finishStatus = resolve; }));
    api.getPendingSends.mockImplementationOnce(() => new Promise((_resolve, reject) => { denyDiscovery = reject; }));
    const onPublished = vi.fn();
    await act(async () => {
      render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    });

    await act(async () => { denyDiscovery(new ApiHttpFailure(403, 'Доступ к отправкам закрыт.')); });
    expect((await screen.findByRole('alert')).textContent).toContain('Доступ к отправкам закрыт.');
    expect((api.getSendStatus.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
    await act(async () => { finishStatus({ ...waiting, status: 'published', message }); });
    expect(onPublished).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('hides the previous status if continuation cannot be checked after access changes', async () => {
    api.resumeSend.mockRejectedValueOnce(new ApiHttpFailure(502, 'Bad gateway'));
    api.getSendStatus.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ к отправкам закрыт.'));
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить отправку' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Доступ к отправкам закрыт.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Продолжить отправку' })).toBeNull();
    expect(api.resumeSend).toHaveBeenCalledTimes(1);
  });

  it('leaves continuation unavailable when a lost response is followed by a missing receipt', async () => {
    api.resumeSend.mockRejectedValueOnce(new TypeError('Connection closed'));
    api.getSendStatus.mockRejectedValueOnce(new ApiHttpFailure(404, 'Отправка не найдена.'))
      .mockResolvedValueOnce({ ...waiting, status: 'published', message });
    const onPublished = vi.fn();
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={onPublished} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить отправку' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Отправка не найдена.');
    expect(screen.queryByRole('button', { name: 'Продолжить отправку' })).toBeNull();
    expect(onPublished).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }));
    await waitFor(() => expect(onPublished).toHaveBeenCalledExactlyOnceWith(key, message));
    expect(api.resumeSend).toHaveBeenCalledTimes(1);
  });

  it('rechecks the saved key after access returns and ignores the old list and pushed status', async () => {
    let finishOldList!: (result: object) => void;
    const onPublished = vi.fn();
    api.getPendingSends.mockImplementationOnce(() => new Promise((resolve) => { finishOldList = resolve; }))
      .mockResolvedValueOnce({ status: 'pending', items: [] });
    api.getSendStatus.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ к отправкам закрыт.'));
    const view = render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);

    await screen.findByRole('alert');
    expect((api.getPendingSends.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    view.rerender(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={waiting} onPublished={onPublished} />);
    await act(async () => { finishOldList({ status: 'pending', items: [item] }); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Незавершённые отправки: 1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить список отправок' }));
    expect((await screen.findByRole('status')).textContent).toContain(waiting.description);
    expect(api.getSendStatus).toHaveBeenCalledTimes(2);
    expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.resumeSend).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it('unblocks a reopened send after a hung status read and ignores the late response', async () => {
    vi.useFakeTimers();
    let finish!: (value: object) => void;
    api.getSendStatus.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const onPublished = vi.fn();
    await act(async () => {
      render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    });
    const signal = api.getSendStatus.mock.calls[0][2] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('слишком много времени');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' })); });
    expect(api.getSendStatus).toHaveBeenCalledTimes(2);
    expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(screen.getByRole('status').textContent).toContain(waiting.description);
    await act(async () => { finish({ ...waiting, status: 'published', message }); });
    expect(onPublished).not.toHaveBeenCalled();
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('retries the same list page after a timeout even with another send status visible', async () => {
    vi.useFakeTimers();
    const nextAttempt = { ...item, attemptId: 'older-attempt', clientRequestId: second };
    api.getPendingSends.mockResolvedValueOnce({ status: 'pending', items: [item], nextAfterAttemptId: item.attemptId })
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ status: 'pending', items: [nextAttempt] });
    await act(async () => {
      render(<PendingChatSends threadId={12} actorId={7} initialKey={null}
        incoming={{ ...waiting, automaticRecovery: false }} onPublished={vi.fn()} />);
    });
    await act(async () => { fireEvent.click(screen.getByText('Показать ещё')); });
    const { signal } = api.getPendingSends.mock.calls[1][1];
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole('status').textContent).toContain(waiting.description);
    expect(screen.getByText('Незавершённые отправки: 1')).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Обновить список отправок' })); });
    expect(api.getPendingSends).toHaveBeenCalledTimes(3);
    expect(api.getPendingSends.mock.calls[2][1].afterAttemptId).toBe(item.attemptId);
    expect(screen.getByText('Незавершённые отправки: 2')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.getSendStatus).not.toHaveBeenCalled();
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('discovers bounded metadata and checks only the selected send', async () => {
    api.getPendingSends.mockResolvedValueOnce({ status: 'pending', items: [item], nextAfterAttemptId: item.attemptId })
      .mockResolvedValueOnce({ status: 'pending', items: [{ ...item, attemptId: 'older-attempt', clientRequestId: second }] });
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={null} onPublished={vi.fn()} />);
    expect(await screen.findByText('Незавершённые отправки: 1')).toBeTruthy();
    expect(api.getPendingSends).toHaveBeenCalledWith(12, expect.objectContaining({ limit: 20, signal: expect.any(AbortSignal) }));
    expect(api.getSendStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Показать ещё'));
    await screen.findByText('Незавершённые отправки: 2');
    expect(api.getPendingSends.mock.calls[1][1].afterAttemptId).toBe(item.attemptId);
    expect(api.getSendStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText('Проверить отправку')[0]);
    expect((await screen.findByRole('status')).textContent).toContain(waiting.description);
    expect(api.getSendStatus).toHaveBeenCalledTimes(1);
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('resumes the saved send without files and acknowledges publication once', async () => {
    const onPublished = vi.fn();
    render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    await screen.findByRole('status');
    fireEvent.click(screen.getByText('Продолжить отправку'));
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(key, message));
    expect(onPublished).toHaveBeenCalledTimes(1);
    expect(api.resumeSend).toHaveBeenCalledWith(12, key, expect.any(AbortSignal));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Незавершённые отправки: 1')).toBeNull();
  });

  it('checks the same send after continuation times out and ignores the late POST result', async () => {
    vi.useFakeTimers();
    let finish!: (result: object) => void;
    const paused = { ...waiting, status: 'paused', automaticRecovery: false };
    api.resumeSend.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    api.getSendStatus.mockResolvedValueOnce(paused)
      .mockResolvedValueOnce({ ...waiting, status: 'published', message });
    const onPublished = vi.fn();
    await act(async () => {
      render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Продолжить отправку' })); });
    const signal = api.resumeSend.mock.calls[0][2] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(14999); });
    expect(signal.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });

    expect(signal.aborted).toBe(true);
    expect(api.getSendStatus).toHaveBeenCalledTimes(2);
    expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(api.resumeSend).toHaveBeenCalledTimes(1);
    expect(onPublished).toHaveBeenCalledExactlyOnceWith(key, message);
    await act(async () => { finish({ ...waiting, status: 'published', message }); });
    expect(onPublished).toHaveBeenCalledTimes(1);
  });

  it.each([new TypeError('Connection closed'), new ApiHttpFailure(502, 'Bad gateway')])(
    'requires a fresh status after an uncertain continuation (%s)', async (failure) => {
      const paused = { ...waiting, status: 'paused', automaticRecovery: false };
      api.resumeSend.mockRejectedValueOnce(failure);
      api.getSendStatus.mockResolvedValueOnce(paused).mockRejectedValueOnce(new Error('Status unavailable'))
        .mockResolvedValueOnce(paused);
      const onPublished = vi.fn();
      render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Продолжить отправку' }));

      expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подтвердить продолжение отправки');
      expect(screen.queryByRole('button', { name: 'Продолжить отправку' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Обновить состояние' }));

      expect(await screen.findByRole('button', { name: 'Продолжить отправку' })).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(api.getSendStatus).toHaveBeenCalledTimes(3);
      expect(api.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
      expect(api.resumeSend).toHaveBeenCalledTimes(1);
      expect(onPublished).not.toHaveBeenCalled();
    },
  );

  it('resolves a lost published response after reopening, even when discovery has no pending rows', async () => {
    api.getPendingSends.mockResolvedValue({ status: 'pending', items: [] });
    api.getSendStatus.mockResolvedValue({ ...waiting, status: 'published', message });
    const onPublished = vi.fn();
    render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(key, message));
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('rejects mismatched identity or published scope without acknowledging a draft', async () => {
    const onPublished = vi.fn();
    render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={onPublished} />);
    await screen.findByRole('status');
    api.getSendStatus.mockResolvedValueOnce({ ...waiting, clientRequestId: second, status: 'published', message });
    fireEvent.click(screen.getByText('Обновить состояние'));
    expect((await screen.findByRole('alert')).textContent).toContain('идентификатор');
    expect(onPublished).not.toHaveBeenCalled();
    api.resumeSend.mockResolvedValueOnce({ ...waiting, status: 'published', message: { ...message, authorUserId: 8 } });
    fireEvent.click(screen.getByText('Продолжить отправку'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('сообщение'));
    expect(onPublished).not.toHaveBeenCalled();
  });

  it('keeps missing-input and terminal attempts visible without automatic writes', async () => {
    const view = render(<PendingChatSends threadId={12} actorId={7} initialKey={null}
      incoming={{ ...waiting, status: 'needsInput', automaticRecovery: false, description: 'Нужны исходные файлы.' }} onPublished={vi.fn()} />);
    expect(await screen.findByText('Выберите исходные файлы снова и отправьте прежний текст сообщения.')).toBeTruthy();
    expect(screen.queryByText('Продолжить отправку')).toBeNull();
    view.rerender(<PendingChatSends threadId={12} actorId={7} initialKey={null}
      incoming={{ ...waiting, status: 'deleted', automaticRecovery: false, description: 'Сообщение удалено.' }} onPublished={vi.fn()} />);
    expect(await screen.findByText('Сообщение удалено.')).toBeTruthy();
    expect(screen.queryByText('Продолжить отправку')).toBeNull();
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('polls only a visible selected automatic send, with no automatic continuation', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.useFakeTimers();
    await act(async () => { render(<PendingChatSends threadId={12} actorId={7} initialKey={null} incoming={waiting} onPublished={vi.fn()} />); });
    expect(screen.getByRole('status')).toBeTruthy();
    expect(api.getSendStatus).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.getSendStatus).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(api.getSendStatus).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(api.getSendStatus).toHaveBeenCalledTimes(2);
    expect(api.resumeSend).not.toHaveBeenCalled();
  });

  it('cancels discovery and status requests on unmount and ignores their late results', async () => {
    let finish!: (value: object) => void;
    api.getSendStatus.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const onPublished = vi.fn();
    const view = render(<PendingChatSends threadId={12} actorId={7} initialKey={key} incoming={null} onPublished={onPublished} />);
    await waitFor(() => expect(api.getSendStatus).toHaveBeenCalled());
    const signal = api.getSendStatus.mock.calls[0][2] as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { finish({ ...waiting, status: 'published', message }); });
    expect(onPublished).not.toHaveBeenCalled();
  });
});
