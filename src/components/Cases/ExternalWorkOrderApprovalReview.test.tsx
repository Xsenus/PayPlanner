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
  snapshot: {
    version: 2, organizationName: '', clientName: '', caseTitle: '', caseNumber: '', title: 'Тестовый наряд', currency: 'RUB', totalAmount: 1500,
    items: [{ serviceName: 'Проверка', quantity: 1, unitPrice: 1500, totalAmount: 1500 }],
  },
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

  it.each([
    ['another name', { recipientName: 'Другой получатель' }],
    ['another email', { recipientEmail: 'another@example.test' }],
    ['another type', { recipientType: 'representative' }],
    ['blank confirmation', { previewKey: ' ' }],
    ['missing snapshot', { snapshot: null }],
    ['old version', { snapshot: { ...preview.snapshot, version: 1 } }],
    ['fractional version', { snapshot: { ...preview.snapshot, version: 2.5 } }],
    ['missing items', { snapshot: { ...preview.snapshot, items: [] } }],
    ['unexpected attachment', { snapshot: { ...preview.snapshot, attachments: [{ fileName: 'other.pdf' }] } }],
  ] as const)('APR-01 rejects %s before presenting a preview or enabling sending', async (_, invalid) => {
    const onSend = vi.fn();
    api.previewExternalWorkOrderApproval.mockResolvedValueOnce({ ...preview, ...invalid });
    render(<ExternalWorkOrderApprovalPreview {...scope} request={recipient} onSend={onSend}
      disabled={false} saving={false} hasPreviousVersion previousVersion={1} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' })); });
    expect(screen.getByRole('alert').textContent).toContain('Не удалось подтвердить версию');
    expect(screen.queryByRole('region', { name: 'Предпросмотр отправляемой версии' })).toBeNull();
    const send = screen.getByRole('button', { name: 'Отправить новую версию' });
    expect(send).toHaveProperty('disabled', true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('APR-01 accepts normalized contact data and files in server order, rejecting a substituted file', async () => {
    const request = { ...recipient, recipientName: ' Тестовый получатель ', recipientEmail: ' Recipient@EXAMPLE.test ', documentIds: [7, 8] };
    const documents = [7, 8].map(id => ({ id, originalFileName: `file-${id}.pdf`, sizeBytes: 2048, contentType: 'application/pdf' }));
    const attachments = documents.map(file => ({
      publicId: 'preview-' + file.id, fileName: file.originalFileName, sizeBytes: file.sizeBytes, contentType: file.contentType,
    })).reverse();
    api.previewExternalWorkOrderApproval
      .mockResolvedValueOnce({ ...preview, snapshot: { ...preview.snapshot, attachments: [attachments[0], { ...attachments[1], sizeBytes: 42 }] } })
      .mockResolvedValueOnce({ ...preview, snapshot: { ...preview.snapshot, attachments } });
    render(<ExternalWorkOrderApprovalPreview {...scope} request={request} documents={documents} onSend={vi.fn()}
      disabled={false} saving={false} hasPreviousVersion={false} />);
    const open = screen.getByRole('button', { name: 'Предпросмотр' });
    await act(async () => { fireEvent.click(open); });
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => { fireEvent.click(open); });
    expect(screen.getByText(/Версия 2 · Тестовый наряд/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Отправить' })).toHaveProperty('disabled', false);
  });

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

  it.each([
    { items: [version(3)], nextBeforeVersion: null },
    { items: [version(1), version(2)], nextBeforeVersion: null },
    { items: [version(2)], nextBeforeVersion: 3 },
    { items: [{ ...version(2), publicId: 'SNAPSHOT-3' }], nextBeforeVersion: null },
    { items: [{ ...version(2), decision: 'approved' }], nextBeforeVersion: null },
    { items: [], nextBeforeVersion: 2 },
  ])('does not append an inconsistent page %j', async page => {
    api.getExternalWorkOrderApprovalHistory
      .mockResolvedValueOnce({ items: [version(3)], nextBeforeVersion: 3 })
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce({ items: [version(2)], nextBeforeVersion: null });
    render(<ExternalWorkOrderApprovalHistoryPanel {...scope} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'История версий' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ещё версии' })); });
    expect(screen.getByRole('alert').textContent).toContain('порядок версий');
    expect(screen.getAllByText('Версия 3 · Отправлено')).toHaveLength(1);
    expect(screen.queryByText('Версия 2 · Отправлено')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить' })); });
    expect(api.getExternalWorkOrderApprovalHistory).toHaveBeenNthCalledWith(3, 15, 3, expect.any(AbortSignal));
    expect(screen.getByText('Версия 2 · Отправлено')).toBeTruthy();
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
