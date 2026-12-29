import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ApiHttpFailure } from '../../services/api';
import { apiServiceMock, resetApiServiceMock } from '../../test/apiMock';
import { ExternalWorkOrderApprovalPage } from './ExternalWorkOrderApprovalPage';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiService: (await import('../../test/apiMock')).apiServiceMock,
}));

const PUBLIC_ID = '11111111-1111-4111-8111-111111111111';
const TOKEN_KEY = `pp:external-work-order:${PUBLIC_ID}`;
const ATTACHMENT_ID = '22222222-2222-4222-8222-222222222222';

async function approve() {
  fireEvent.change(await screen.findByLabelText('Код из письма'), { target: { value: '123456' } });
  fireEvent.click(screen.getByLabelText(/Я проверил/));
  fireEvent.click(screen.getByRole('button', { name: 'Согласовать' }));
}

describe('ExternalWorkOrderApprovalPage', () => {
  beforeEach(() => {
    resetApiServiceMock(
      'openPublicWorkOrderApproval',
      'decidePublicWorkOrderApproval',
      'createPublicWorkOrderAttachmentGrant',
      'downloadPublicWorkOrderAttachment',
    );
    sessionStorage.clear();
    window.history.replaceState(null, '', `/external/work-order-approval/${PUBLIC_ID}#token=safe-token`);
    apiServiceMock.openPublicWorkOrderApproval.mockResolvedValue({
      publicId: PUBLIC_ID,
      status: 'opened',
      expiresAt: '2026-08-03T10:00:00Z',
      recipientHint: 'c***t@example.test',
      snapshot: {
        organizationName: 'ЭлитПраво',
        clientName: 'Иван Иванов',
        caseTitle: 'Тестовое дело',
        caseNumber: 'A-1',
        version: 2,
        title: 'Заказ-наряд',
        currency: 'RUB',
        totalAmount: 15000,
        items: [{
          serviceName: 'Подготовка заявления',
          description: 'Описание',
          dueDate: null,
          quantity: 1,
          unitPrice: 15000,
          totalAmount: 15000,
        }],
        attachments: [{
          publicId: ATTACHMENT_ID,
          fileName: 'Расчёт.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
        }],
      },
    });
    apiServiceMock.decidePublicWorkOrderApproval.mockResolvedValue({
      publicId: PUBLIC_ID, version: 2,
      status: 'approved',
      decision: 'approved',
      comment: '',
      decisionAt: '2026-07-31T05:00:00Z',
    });
    apiServiceMock.createPublicWorkOrderAttachmentGrant.mockResolvedValue({
      grantToken: 'short-lived-grant',
      expiresAt: '2026-07-31T05:05:00Z',
    });
    apiServiceMock.downloadPublicWorkOrderAttachment.mockResolvedValue(new Blob(['pdf']));
  });

  it('retries a stalled link opening without applying its late response or sending a decision', async () => {
    const opening = apiServiceMock.openPublicWorkOrderApproval;
    const snapshot = await opening();
    opening.mockClear();
    let finishLate!: (value: typeof snapshot) => void;
    opening.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    vi.useFakeTimers();
    try {
      render(<ExternalWorkOrderApprovalPage />);

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(screen.getByRole('heading', { name: 'Не удалось проверить ссылку' })).toBeTruthy();
      expect(screen.getByText('Проверка ссылки заняла слишком много времени.')).toBeTruthy();
      expect((opening.mock.calls[0][2] as AbortSignal).aborted).toBe(true);
      expect(sessionStorage.getItem(TOKEN_KEY)).toBe('safe-token');

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить' })); });
      expect(opening).toHaveBeenCalledTimes(2);
      expect(opening).toHaveBeenLastCalledWith(PUBLIC_ID, 'safe-token', expect.any(AbortSignal));
      expect(window.location.hash).toBe('');
      expect(screen.getByText('Заказ-наряд')).toBeTruthy();

      await act(async () => { finishLate({ ...snapshot, status: 'rejected', decision: 'rejected' }); });
      expect(screen.queryByText('Заказ-наряд отклонён')).toBeNull();
      expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts an initial link check when the page closes', async () => {
    apiServiceMock.openPublicWorkOrderApproval.mockImplementationOnce(() => new Promise(() => {}));
    const { unmount } = render(<ExternalWorkOrderApprovalPage />);
    const signal = apiServiceMock.openPublicWorkOrderApproval.mock.calls[0][2] as AbortSignal;
    unmount();

    expect(signal.aborted).toBe(true);
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('stops offering a retry when the server rejects the link', async () => {
    const unavailable = new ApiHttpFailure(404, 'HTTP 404 - Ссылка больше недоступна.');
    apiServiceMock.openPublicWorkOrderApproval
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(unavailable);

    render(<ExternalWorkOrderApprovalPage />);

    const retry = await screen.findByRole('button', { name: 'Повторить' });
    expect(screen.getByRole('heading', { name: 'Не удалось проверить ссылку' })).toBeTruthy();
    fireEvent.click(retry);
    expect(await screen.findByText('Ссылка больше недоступна.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Заказ-наряд недоступен' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it.each([408, 429, 503])('describes an HTTP %i opening failure as retryable, not an unavailable order', async (status) => {
    apiServiceMock.openPublicWorkOrderApproval.mockRejectedValueOnce(new ApiHttpFailure(status, 'Временная ошибка проверки.'));
    render(<ExternalWorkOrderApprovalPage />);

    expect(await screen.findByRole('button', { name: 'Повторить' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Не удалось проверить ссылку' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Заказ-наряд недоступен' })).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe('safe-token');
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('keeps a different version response retryable without displaying its content', async () => {
    const opening = apiServiceMock.openPublicWorkOrderApproval;
    const snapshot = await opening();
    opening.mockClear();
    opening.mockResolvedValueOnce({ ...snapshot, publicId: ATTACHMENT_ID });
    render(<ExternalWorkOrderApprovalPage />);

    expect(await screen.findByRole('button', { name: 'Повторить' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Не удалось проверить ссылку' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Получен ответ по другой версии заказ-наряда.');
    expect(screen.queryByText('Тестовое дело')).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('does not offer a retry for an explicit forbidden link', async () => {
    apiServiceMock.openPublicWorkOrderApproval.mockRejectedValueOnce(new ApiHttpFailure(403, 'Ссылка недоступна.'));
    render(<ExternalWorkOrderApprovalPage />);

    expect(await screen.findByRole('heading', { name: 'Заказ-наряд недоступен' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('removes token from URL and records explicit OTP confirmation', async () => {
    render(<ExternalWorkOrderApprovalPage />);

    expect(await screen.findByText('Заказ-наряд')).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledWith(PUBLIC_ID, 'safe-token', expect.any(AbortSignal));

    fireEvent.change(screen.getByLabelText('Код из письма'), { target: { value: '123456' } });
    fireEvent.click(screen.getByLabelText(/Я проверил/));
    fireEvent.click(screen.getByRole('button', { name: 'Согласовать' }));

    await waitFor(() => {
      expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledWith(PUBLIC_ID, {
        token: 'safe-token',
        otp: '123456',
        decision: 'approved',
        comment: '',
      }, expect.any(AbortSignal));
    });
    expect(await screen.findByText('Заказ-наряд согласован')).toBeTruthy();
  });

  it('records a refusal separately from a request for changes', async () => {
    apiServiceMock.decidePublicWorkOrderApproval.mockResolvedValue({
      publicId: PUBLIC_ID, version: 2,
      status: 'rejected',
      decision: 'rejected',
      decisionAt: '2026-07-31T05:00:00Z',
    });
    render(<ExternalWorkOrderApprovalPage />);

    fireEvent.change(await screen.findByLabelText('Код из письма'), { target: { value: '123456' } });
    fireEvent.click(screen.getByLabelText(/Я проверил/));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть с замечаниями' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Опишите, что нужно исправить.');
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));
    expect(await screen.findByText('Заказ-наряд отклонён')).toBeTruthy();
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledExactlyOnceWith(PUBLIC_ID, {
      token: 'safe-token',
      otp: '123456',
      decision: 'rejected',
      comment: '',
    }, expect.any(AbortSignal));
    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
  });

  it.each([
    [new TypeError('Failed to fetch'), 'approved', 'Заказ-наряд согласован'],
    [new ApiHttpFailure(408, 'Время ожидания истекло.'), 'approved', 'Заказ-наряд согласован'],
    [new ApiHttpFailure(409, 'HTTP 409 - Уже принято решение.'), 'rejected', 'Заказ-наряд отклонён'],
  ] as const)('shows the saved decision after %s', async (error, decision, title) => {
    apiServiceMock.decidePublicWorkOrderApproval.mockRejectedValueOnce(error);
    render(<ExternalWorkOrderApprovalPage />);
    await screen.findByText('Заказ-наряд');
    const opened = await apiServiceMock.openPublicWorkOrderApproval.mock.results[0].value;
    apiServiceMock.openPublicWorkOrderApproval.mockResolvedValueOnce({
      ...opened,
      status: decision,
      decision,
      decisionComment: 'Сохранённое решение',
      decisionAt: '2026-07-31T05:00:00Z',
    });

    await approve();

    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText('Сохранённое решение')).toBeTruthy();
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it.each([
    { status: 'approved', decision: 'rejected' },
    { status: 'approved', decision: null },
    { status: 'opened', decision: 'approved' },
    { status: 'pending', decisionComment: 'От прежнего решения' },
    { status: 'unrecognized' },
  ])('does not publish an inconsistent state on opening $status / $decision', async invalid => {
    const opening = apiServiceMock.openPublicWorkOrderApproval;
    const current = await opening();
    opening.mockResolvedValueOnce({ ...current, ...invalid });
    render(<ExternalWorkOrderApprovalPage />);
    expect(await screen.findByRole('heading', { name: 'Не удалось проверить ссылку' })).toBeTruthy();
    expect(screen.queryByText('Заказ-наряд согласован')).toBeNull();
    expect(screen.queryByText('Тестовое дело')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Заказ-наряд')).toBeTruthy();
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it.each([
    { version: 0 }, { version: 1.5 }, { currency: 'invalid' }, { items: [] },
    { totalAmount: Number.NaN }, { attachments: [{ publicId: ATTACHMENT_ID }] },
  ])('does not offer a decision on an incomplete snapshot %j', async invalid => {
    const opening = apiServiceMock.openPublicWorkOrderApproval;
    const current = await opening();
    opening.mockResolvedValueOnce({ ...current, snapshot: { ...current.snapshot, ...invalid } });
    render(<ExternalWorkOrderApprovalPage />);
    expect(await screen.findByRole('button', { name: 'Повторить' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).not.toHaveBeenCalled();
  });

  it.each([
    { publicId: ATTACHMENT_ID, version: 2 },
    { publicId: PUBLIC_ID, version: 1 },
    { publicId: PUBLIC_ID, version: undefined },
  ])('reads back an unconfirmed decision receipt %j without resubmitting', async mismatch => {
    apiServiceMock.decidePublicWorkOrderApproval.mockResolvedValueOnce({ ...mismatch, status: 'approved', decision: 'approved' });
    render(<ExternalWorkOrderApprovalPage />);
    await approve();
    expect(await screen.findByText('Решение пока не сохранено. Можно повторить отправку.')).toBeTruthy();
    expect(screen.queryByText('Заказ-наряд согласован')).toBeNull();
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(2);
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
  });

  it.each(['version', 'amount', 'items', 'attachment', 'recipient', 'decision'] as const)(
    'keeps a changed %s out of the decision check until the original version is confirmed', async field => {
      apiServiceMock.decidePublicWorkOrderApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      render(<ExternalWorkOrderApprovalPage />);
      await screen.findByText('Заказ-наряд');
      const opening = apiServiceMock.openPublicWorkOrderApproval;
      const opened = await opening.mock.results[0].value;
      const saved = { ...opened, status: 'approved', decision: 'approved' };
      const latest = structuredClone(saved);
      if (field === 'version') latest.snapshot.version++;
      if (field === 'amount') latest.snapshot.totalAmount = 123;
      if (field === 'items') latest.snapshot.items[0].serviceName = 'Другая строка';
      if (field === 'attachment') latest.snapshot.attachments[0].fileName = 'Другое.pdf';
      if (field === 'recipient') latest.recipientHint = 'o***r@example.test';
      if (field === 'decision') latest.status = 'opened';
      opening.mockResolvedValueOnce(latest).mockResolvedValueOnce(saved);
      await approve();
      const retry = await screen.findByRole('button', { name: 'Проверить статус решения' });
      expect(screen.queryByText('Заказ-наряд согласован')).toBeNull();
      expect(screen.getByRole('button', { name: 'Согласовать' })).toHaveProperty('disabled', true);
      fireEvent.click(retry);
      expect(await screen.findByText('Заказ-наряд согласован')).toBeTruthy();
      expect(opening).toHaveBeenCalledTimes(3);
      expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps decisions disabled until an unavailable status can be checked', async () => {
    apiServiceMock.decidePublicWorkOrderApproval.mockResolvedValueOnce(undefined);
    render(<ExternalWorkOrderApprovalPage />);
    await screen.findByText('Заказ-наряд');
    apiServiceMock.openPublicWorkOrderApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await approve();

    const retry = await screen.findByRole('button', { name: 'Проверить статус решения' }) as HTMLButtonElement;
    const submit = screen.getByRole('button', { name: 'Согласовать' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);
    expect(await screen.findByText('Решение пока не сохранено. Можно повторить отправку.')).toBeTruthy();
    expect(submit.disabled).toBe(false);
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(3);
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
  });

  it('times out an unanswered decision and status check, then recovers the same saved decision', async () => {
    let finishDecision!: (value: unknown) => void;
    let finishStatus!: (value: unknown) => void;
    apiServiceMock.decidePublicWorkOrderApproval.mockImplementationOnce(
      () => new Promise(resolve => { finishDecision = resolve; }),
    );
    render(<ExternalWorkOrderApprovalPage />);
    await screen.findByText('Заказ-наряд');
    const opened = await apiServiceMock.openPublicWorkOrderApproval.mock.results[0].value;
    apiServiceMock.openPublicWorkOrderApproval.mockImplementationOnce(
      () => new Promise(resolve => { finishStatus = resolve; }),
    ).mockResolvedValueOnce({ ...opened, status: 'approved', decision: 'approved' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.change(screen.getByLabelText('Код из письма'), { target: { value: '123456' } });
    fireEvent.click(screen.getByLabelText(/Я проверил/));
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Согласовать' });
    fireEvent.click(submit);
    const decisionSignal = apiServiceMock.decidePublicWorkOrderApproval.mock.calls[0][2] as AbortSignal;

    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    const checkSignal = apiServiceMock.openPublicWorkOrderApproval.mock.calls[1][2] as AbortSignal;
    expect(decisionSignal.aborted).toBe(true);
    expect(checkSignal.aborted).toBe(false);
    expect(submit.disabled).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(checkSignal.aborted).toBe(true);
    expect(submit.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Проверить статус решения' }));
    });
    expect(screen.getByText('Заказ-наряд согласован')).toBeTruthy();
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenLastCalledWith(PUBLIC_ID, 'safe-token', expect.any(AbortSignal));
    await act(async () => {
      finishStatus({ ...opened, status: 'rejected', decision: 'rejected' });
      finishDecision({ status: 'rejected', decision: 'rejected' });
    });
    expect(screen.queryByText('Заказ-наряд отклонён')).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
    expect((apiServiceMock.openPublicWorkOrderApproval.mock.calls[2][2] as AbortSignal).aborted).toBe(false);
  });

  it('cancels waiting for a decision after the page closes without checking from the closed page', async () => {
    apiServiceMock.decidePublicWorkOrderApproval.mockImplementationOnce(() => new Promise(() => {}));
    const view = render(<ExternalWorkOrderApprovalPage />);
    await approve();
    const signal = apiServiceMock.decidePublicWorkOrderApproval.mock.calls[0][2] as AbortSignal;
    await act(async () => { view.unmount(); });
    expect(signal.aborted).toBe(true);
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe('safe-token');
  });

  it('closes the decision form if the status check finds a revoked link', async () => {
    apiServiceMock.decidePublicWorkOrderApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ExternalWorkOrderApprovalPage />);
    await screen.findByText('Заказ-наряд');
    apiServiceMock.openPublicWorkOrderApproval.mockRejectedValueOnce(new ApiHttpFailure(404, 'HTTP 404 - Ссылка недоступна.'));

    await approve();

    expect(await screen.findByText('Заказ-наряд недоступен')).toBeTruthy();
    expect(screen.getByText('Ссылка недоступна.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
  });

  it('handles an incorrect confirmation code without checking or resending the decision', async () => {
    apiServiceMock.decidePublicWorkOrderApproval.mockRejectedValueOnce(new ApiHttpFailure(400, 'HTTP 400 - Неверный код подтверждения.'));
    render(<ExternalWorkOrderApprovalPage />);

    await approve();

    expect(await screen.findByText('Неверный код подтверждения.')).toBeTruthy();
    expect(apiServiceMock.openPublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(apiServiceMock.decidePublicWorkOrderApproval).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe('safe-token');
  });

  it('downloads only an explicitly listed attachment through a short-lived grant', async () => {
    const createObjectUrl = vi.fn(() => 'blob:work-order-attachment');
    const revokeObjectUrl = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    }));

    render(<ExternalWorkOrderApprovalPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Расчёт\.pdf/ }));

    await waitFor(() => {
      expect(apiServiceMock.createPublicWorkOrderAttachmentGrant).toHaveBeenCalledWith(
        PUBLIC_ID,
        ATTACHMENT_ID,
        'safe-token',
        expect.any(AbortSignal),
      );
      expect(apiServiceMock.downloadPublicWorkOrderAttachment).toHaveBeenCalledWith(
        PUBLIC_ID,
        ATTACHMENT_ID,
        'short-lived-grant',
        expect.any(AbortSignal),
      );
    });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).not.toHaveBeenCalled();
    await waitFor(() => expect(revokeObjectUrl).toHaveBeenCalledWith('blob:work-order-attachment'), { timeout: 2000 });
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('retries an attachment whose grant timed out and discards the late grant', async () => {
    const grant = apiServiceMock.createPublicWorkOrderAttachmentGrant;
    const download = apiServiceMock.downloadPublicWorkOrderAttachment;
    let resolveLate!: (value: { grantToken: string }) => void;
    grant.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => { click.mockRestore(); vi.useRealTimers(); });
    render(<ExternalWorkOrderApprovalPage />);
    const button = await screen.findByRole('button', { name: /Расчёт\.pdf/ });
    vi.useFakeTimers();

    fireEvent.click(button);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByRole('alert').textContent).toContain('Не удалось вовремя получить доступ к вложению');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect((grant.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    await act(async () => { resolveLate({ grantToken: 'expired-grant' }); });
    expect(download).not.toHaveBeenCalled();
    expect(grant).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(button); });

    expect(grant).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenCalledExactlyOnceWith(PUBLIC_ID, ATTACHMENT_ID, 'short-lived-grant', expect.any(AbortSignal));
    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries a stalled attachment download after a recorded decision with a fresh grant', async () => {
    const opening = apiServiceMock.openPublicWorkOrderApproval;
    const approval = await opening();
    opening.mockResolvedValue({ ...approval, status: 'approved', decision: 'approved' });
    const grant = apiServiceMock.createPublicWorkOrderAttachmentGrant;
    grant.mockResolvedValueOnce({ grantToken: 'original-grant' });
    const download = apiServiceMock.downloadPublicWorkOrderAttachment;
    let resolveLate!: (value: Blob) => void;
    download.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => { click.mockRestore(); vi.useRealTimers(); });
    render(<ExternalWorkOrderApprovalPage />);
    const button = await screen.findByRole('button', { name: /Расчёт\.pdf/ });
    vi.useFakeTimers();

    await act(async () => { fireEvent.click(button); });
    expect(download.mock.calls[0][2]).toBe('original-grant');
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(screen.getByRole('alert').textContent).toContain('Скачивание вложения заняло слишком много времени');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect((download.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    await act(async () => { resolveLate(new Blob(['stale'])); });
    expect(click).not.toHaveBeenCalled();
    expect(grant).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(button); });

    expect(download.mock.calls[1][2]).toBe('short-lived-grant');
    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Заказ-наряд согласован')).toBeTruthy();
  });

  it('cancels an attachment when the page is closed and ignores late file content', async () => {
    const download = apiServiceMock.downloadPublicWorkOrderAttachment;
    let resolveLate!: (value: Blob) => void;
    download.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => click.mockRestore());
    const page = render(<ExternalWorkOrderApprovalPage />);
    const button = await screen.findByRole('button', { name: /Расчёт\.pdf/ });
    await act(async () => { fireEvent.click(button); });
    page.unmount();

    expect((download.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
    await act(async () => { resolveLate(new Blob(['stale'])); });
    expect(click).not.toHaveBeenCalled();
  });
});
