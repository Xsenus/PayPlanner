import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalWorkOrderApprovalHistory, ExternalWorkOrderApprovalPreview as ApprovalPreview } from '../../types';
import { ExternalWorkOrderApprovalHistoryPanel, ExternalWorkOrderApprovalPreview } from './ExternalWorkOrderApprovalReview';

const api = vi.hoisted(() => ({
  getExternalWorkOrderApprovalHistory: vi.fn(),
  previewExternalWorkOrderApproval: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: api }));

const recipient = { recipientName: 'Тестовый получатель', recipientEmail: 'recipient@example.test', recipientType: 'client' as const };
const scope = { caseId: 15, captureOwner: () => ({ isCurrent: () => true }), formatDate: (value?: string | null) => value ?? '' };
const preview: ApprovalPreview = {
  ...recipient,
  previewKey: 'synthetic-preview',
  snapshot: { version: 2, organizationName: '', clientName: '', caseTitle: '', caseNumber: '', title: 'Тестовый наряд', currency: 'RUB', totalAmount: 1500, items: [] },
};
const version = (id: number) => ({
  ...recipient, publicId: 'snapshot-' + id, version: id, status: 'pending',
  createdAt: '2026-11-20T10:00:00Z', expiresAt: '2026-11-23T10:00:00Z',
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const timeout = () => act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

describe('external work-order approval reads', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('retries a timed-out preview and ignores an older response', async () => {
    const old = deferred<ApprovalPreview>();
    const onSend = vi.fn();
    api.previewExternalWorkOrderApproval.mockReturnValueOnce(old.promise).mockResolvedValueOnce(preview);
    render(<ExternalWorkOrderApprovalPreview {...scope} request={recipient} onSend={onSend}
      disabled={false} saving={false} hasPreviousVersion={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));

    await timeout();
    expect(screen.getByRole('alert').textContent).toContain('Предпросмотр заказ-наряда занял слишком много времени');
    expect(api.previewExternalWorkOrderApproval.mock.calls[0][2].aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Отправить' }).matches(':disabled')).toBe(true);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' })); });
    await act(async () => { old.resolve({ ...preview, snapshot: { ...preview.snapshot, title: 'Устаревший наряд' } }); });
    expect(screen.getByText(/Тестовый наряд/)).toBeTruthy();
    expect(screen.queryByText(/Устаревший наряд/)).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('preserves displayed versions and retries the same older history page', async () => {
    const old = deferred<ExternalWorkOrderApprovalHistory>();
    api.getExternalWorkOrderApprovalHistory
      .mockResolvedValueOnce({ items: [version(3)], nextBeforeVersion: 3 })
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ items: [version(2)], nextBeforeVersion: null });
    render(<ExternalWorkOrderApprovalHistoryPanel {...scope} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'История версий' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Ещё версии' }));

    await timeout();
    expect(screen.getByRole('alert').textContent).toContain('Загрузка истории согласования заняла слишком много времени');
    expect(api.getExternalWorkOrderApprovalHistory.mock.calls[1][2].aborted).toBe(true);
    expect(screen.getByText('Версия 3 · Отправлено')).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить' })); });
    expect(api.getExternalWorkOrderApprovalHistory).toHaveBeenNthCalledWith(3, 15, 3, expect.any(AbortSignal));
    await act(async () => { old.resolve({ items: [version(1)], nextBeforeVersion: null }); });
    expect(screen.getByText('Версия 2 · Отправлено')).toBeTruthy();
    expect(screen.queryByText('Версия 1 · Отправлено')).toBeNull();
  });
});
