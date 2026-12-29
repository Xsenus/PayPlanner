import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ApiHttpFailure } from '../../services/api';
import { apiServiceMock, resetApiServiceMock } from '../../test/apiMock';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { ElectronicSignatureModal } from './ElectronicSignatureModal';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiService: (await import('../../test/apiMock')).apiServiceMock,
}));

const signer = {
  id: 81, order: 1, displayName: 'Иван Иванов', maskedContact: 'i***n@example.test', partyType: 'client',
  status: 'pending', requiresMachineReadablePowerOfAttorney: false,
};

const preparedSnapshot = {
  id: 21, publicId: '21212121-2121-4121-8121-212121212121', documentType: 'invoice', documentId: 15,
  documentVersion: 1, signatureType: 'qualified', signingOrder: 'sequential', provider: 'KonturDiadoc',
  status: 'prepared', originalFileName: 'invoice.pdf', sizeBytes: 8, checksumSha256: 'a'.repeat(64),
  archiveRetentionYears: 10, requiresMachineReadablePowerOfAttorney: false,
  createdAt: '2026-08-01T00:00:00Z', signers: [signer], events: [],
};

describe('ElectronicSignatureModal', () => {
  beforeEach(() => {
    resetApiServiceMock(
      'getElectronicSignatureConfiguration',
      'getElectronicSignatureRecipients',
      'getElectronicSignatureHistory',
      'prepareElectronicSignatureEnvelope',
      'cancelElectronicSignatureEnvelope',
      'downloadElectronicSignatureEvidencePackage',
    );
    apiServiceMock.getElectronicSignatureConfiguration.mockResolvedValue({
      enabled: false,
      preparationEnabled: true,
      defaultSignatureType: 'qualified',
      defaultSigningOrder: 'sequential',
      defaultArchiveRetentionYears: 10,
      providers: [{ name: 'KonturDiadoc', enabled: false }, { name: 'Sbis', enabled: false }],
    });
    apiServiceMock.getElectronicSignatureRecipients.mockResolvedValue([
      { id: 7, displayName: 'Иван Иванов', email: 'ivan@example.test', accountType: 'client', isRepresentative: false },
      { id: 8, displayName: 'Анна Петрова', email: 'anna@example.test', accountType: 'representative', isRepresentative: true },
    ]);
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValue([]);
    apiServiceMock.prepareElectronicSignatureEnvelope.mockResolvedValue(preparedSnapshot);
  });

  it.each(['provider-future-state', 'constructor', '__proto__'])('shows an unknown envelope state (%s) neutrally without starting any operation', async (status) => {
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([{ ...preparedSnapshot, status, signers: [{ ...signer, status }] }]);
    const preparePdf = vi.fn();
    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={preparePdf} onClose={vi.fn()} />);

    const article = within(await screen.findByRole('article', { name: 'Снимок PDF #21' }));
    expect(article.getByRole('heading', { name: 'Снимок PDF #21 · Неизвестный статус' })).toBeTruthy();
    expect(article.getByText(/Иван Иванов — Неизвестный статус/u)).toBeTruthy();
    expect(article.getByText('Версия 1 · invoice.pdf')).toBeTruthy();
    expect(article.queryByRole('button', { name: 'Отменить' })).toBeNull();
    expect(article.getByRole('button', { name: 'Архив' })).toBeTruthy();
    expect(preparePdf).not.toHaveBeenCalled();
    expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
    expect(apiServiceMock.cancelElectronicSignatureEnvelope).not.toHaveBeenCalled();
    expect(apiServiceMock.downloadElectronicSignatureEvidencePackage).not.toHaveBeenCalled();
  });

  it('keeps the existing labels for known envelope states and the prepared-only history action', async () => {
    const known = [
      ['draft', 'Черновик'], ['prepared', 'Подготовлено'], ['sending', 'Отправляется'], ['pending', 'Ожидает подписания'],
      ['completed', 'Подписано'], ['declined', 'Отказ'], ['expired', 'Истекло'], ['cancelled', 'Отменено'],
      ['failed', 'Ошибка'], ['verification-failed', 'Ошибка проверки'],
    ] as const;
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce(known.map(([status], index) => ({
      ...preparedSnapshot, id: 21 + index, publicId: `00000000-0000-4000-8000-00000000010${index}`, status,
    })));
    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={vi.fn()} onClose={vi.fn()} />);

    for (const [index, [status, label]] of known.entries()) {
      const article = within(await screen.findByRole('article', { name: `Снимок PDF #${21 + index}` }));
      expect(article.getByRole('heading', { name: `Снимок PDF #${21 + index} · ${label}` })).toBeTruthy();
      expect(article.queryByRole('button', { name: 'Отменить' }) !== null).toBe(status === 'prepared');
      expect(article.getByRole('button', { name: 'Архив' })).toBeTruthy();
    }
    expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
    expect(apiServiceMock.cancelElectronicSignatureEnvelope).not.toHaveBeenCalled();
    expect(apiServiceMock.downloadElectronicSignatureEvidencePackage).not.toHaveBeenCalled();
  });

  describe('delivery ownership', () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      return { promise, resolve, reject };
    };
    const pdf = new Blob(['%PDF-1.7'], { type: 'application/pdf' });
    const start = async () => {
      fireEvent.click(await screen.findByText('Иван Иванов'));
      fireEvent.click(screen.getByText(/Подтверждаю выбранную неизменяемую PDF-версию/));
      fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
    };
    const props = () => ({ documentType: 'invoice' as const, documentId: 15, documentName: 'Счёт 15', clientId: 3, ownerScope: 'actor7:export', preparePdf: vi.fn().mockResolvedValue(pdf), onClose: vi.fn() });

    describe('ESIGN-02 snapshot scope', () => {
      const second = {
        ...preparedSnapshot, id: 22, publicId: 'abcdabcd-1111-4444-8888-abcdef012345', originalFileName: 'foreign.pdf',
      };

      it.each([
        ['another document', { documentId: 16 }], ['another type', { documentType: 'act' }],
        ['zero version', { documentVersion: 0 }], ['invalid ID', { id: -3 }],
        ['duplicate ID', { id: preparedSnapshot.id }], ['malformed public ID', { publicId: 'bad' }],
        ['invalid digest', { checksumSha256: 'invalid' }], ['missing signers', { signers: null }],
        ['empty signers', { signers: [] }], ['unknown signer shape', { signers: [null] }],
        ['wrong order', { signers: [{ ...signer, order: 2 }] }],
        ['duplicate signer', { signers: [signer, { ...signer, order: 2 }] }],
      ] as const)('rejects the whole history for %s before showing any actions', async (_, invalid) => {
        apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([preparedSnapshot, { ...second, ...invalid }]);
        render(<ElectronicSignatureModal {...props()} />);
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByRole('article')).toBeNull();
        expect(screen.queryByText(/foreign\.pdf/u)).toBeNull();
        expect(screen.queryByRole('button', { name: /Отменить|^Архив$/u })).toBeNull();
        expect(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' })).toHaveProperty('disabled', true);
      });

      it('blocks duplicate public IDs ignoring case, then retries only the current document', async () => {
        apiServiceMock.getElectronicSignatureHistory
          .mockResolvedValueOnce([second, { ...preparedSnapshot, publicId: second.publicId.toUpperCase() }])
          .mockResolvedValueOnce([{ ...preparedSnapshot, documentVersion: 3 }]);
        render(<ElectronicSignatureModal {...props()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку' }));
        expect(await screen.findByText('Версия 3 · invoice.pdf')).toBeTruthy();
        expect(screen.queryByText(/foreign\.pdf/u)).toBeNull();
        expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenLastCalledWith('invoice', 15, expect.any(AbortSignal));
      });

      it('does not replace an existing snapshot with an inconsistent preparation receipt', async () => {
        apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([preparedSnapshot]);
        apiServiceMock.prepareElectronicSignatureEnvelope.mockResolvedValueOnce({ ...second, id: preparedSnapshot.id });
        render(<ElectronicSignatureModal {...props()} />);
        await start();
        expect(await screen.findByText(/Не удалось подтвердить снимок PDF/u)).toBeTruthy();
        expect(screen.getByText('Версия 1 · invoice.pdf')).toBeTruthy();
        expect(screen.queryByText(/foreign\.pdf/u)).toBeNull();
      });

      it('keeps cancellation unconfirmed after an incompatible version or malformed refresh', async () => {
        const cancelled = { ...preparedSnapshot, status: 'cancelled' };
        apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([preparedSnapshot])
          .mockResolvedValueOnce([{ ...cancelled, signers: [] }]).mockResolvedValueOnce([cancelled]);
        apiServiceMock.cancelElectronicSignatureEnvelope.mockResolvedValueOnce({ ...cancelled, documentVersion: 2 });
        render(<ElectronicSignatureModal {...props()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Отменить' }));
        fireEvent.click(screen.getByRole('button', { name: 'Отменить версию' }));
        expect(await screen.findByText(/Не удалось проверить отмену/u)).toBeTruthy();
        expect(screen.queryByText(/Отменено/u)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Проверить состояние' }));
        expect(await screen.findByRole('heading', { name: 'Снимок PDF #21 · Отменено' })).toBeTruthy();
        expect(apiServiceMock.cancelElectronicSignatureEnvelope).toHaveBeenCalledOnce();
      });

      it.each(['select', 'confirmation', 'archive', 'cancel', 'confirm cancel', 'retry'])('ignores stale %s after relogin without a parent render', async action => {
        const session = documentCopyTestSession();
        onTestFinished(() => session.restore());
        const current = props();
        apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([preparedSnapshot]);
        render(<ElectronicSignatureModal {...current} />);
        const article = within(await screen.findByRole('article', { name: 'Снимок PDF #21' }));
        if (action === 'confirm cancel') fireEvent.click(article.getByRole('button', { name: 'Отменить' }));
        if (action === 'retry') {
          apiServiceMock.prepareElectronicSignatureEnvelope.mockRejectedValueOnce(new TypeError('offline'));
          await start();
          await screen.findByRole('button', { name: 'Повторить сохранение снимка' });
        }
        session.replace();
        if (action === 'select') fireEvent.click(screen.getByText('Анна Петрова'));
        if (action === 'confirmation') fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную/u));
        if (action === 'archive') fireEvent.click(article.getByRole('button', { name: 'Архив' }));
        if (action === 'cancel') fireEvent.click(article.getByRole('button', { name: 'Отменить' }));
        if (action === 'confirm cancel') fireEvent.click(screen.getByRole('button', { name: 'Отменить версию' }));
        if (action === 'retry') fireEvent.click(screen.getByRole('button', { name: 'Повторить сохранение снимка' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledOnce();
        expect(apiServiceMock.cancelElectronicSignatureEnvelope).not.toHaveBeenCalled();
        expect(apiServiceMock.downloadElectronicSignatureEvidencePackage).not.toHaveBeenCalled();
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledTimes(action === 'retry' ? 1 : 0);
      });

      it('numbers sequential signers in selection order and renumbers on removal', async () => {
        apiServiceMock.prepareElectronicSignatureEnvelope.mockResolvedValueOnce({
          ...preparedSnapshot,
          signers: [
            { ...signer, id: 82, displayName: 'Анна Петрова', maskedContact: 'a***a@example.test', partyType: 'representative' },
            { ...signer, order: 2 },
          ],
        });
        render(<ElectronicSignatureModal {...props()} />);
        const anna = await screen.findByText('Анна Петрова');
        const ivan = screen.getByText('Иван Иванов');
        fireEvent.click(anna);
        fireEvent.click(ivan);
        expect(anna.closest('label')?.textContent).toContain('В очереди №1');
        expect(ivan.closest('label')?.textContent).toContain('В очереди №2');
        const confirm = screen.getByLabelText(/Подтверждаю выбранную/u);
        fireEvent.click(confirm);
        fireEvent.click(anna);
        expect(confirm).toHaveProperty('checked', false);
        expect(ivan.closest('label')?.textContent).toContain('В очереди №1');
        fireEvent.click(ivan);
        fireEvent.click(anna);
        fireEvent.click(ivan);
        fireEvent.click(confirm);
        fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
        await waitFor(() => expect(apiServiceMock.prepareElectronicSignatureEnvelope.mock.calls[0]?.[3].signerAccountIds).toEqual([8, 7]));
        expect(await screen.findByRole('article', { name: 'Снимок PDF #21' })).toBeTruthy();
      });

      it('limits the selection to 20 and omits queue numbers for parallel signing', async () => {
        apiServiceMock.getElectronicSignatureRecipients.mockResolvedValueOnce(Array.from({ length: 21 }, (_, i) => ({
          id: i + 1, displayName: `Подписант ${i + 1}`, email: `test${i}@example.test`, accountType: 'client', isRepresentative: false,
        })));
        render(<ElectronicSignatureModal {...props()} />);
        const signers = await screen.findAllByRole('checkbox', { name: /Подписант \d+/u });
        for (const checkbox of signers.slice(0, 20)) fireEvent.click(checkbox);
        expect(signers[20]).toHaveProperty('disabled', true);
        expect(screen.getByText(/Выбрано 20 из 20/u)).toBeTruthy();
        fireEvent.click(signers[0]);
        expect(signers[20]).toHaveProperty('disabled', false);
        fireEvent.click(screen.getByText('Последовательно', { selector: 'span' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Параллельно' }));
        expect(screen.queryAllByText(/В очереди №/u)).toHaveLength(0);
      });
    });

    it('retries a timed-out read and ignores a late history response', async () => {
      vi.useFakeTimers();
      const pending = deferred<unknown[]>();
      apiServiceMock.getElectronicSignatureHistory.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([preparedSnapshot]);
      try {
        await act(async () => { render(<ElectronicSignatureModal {...props()} />); });
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(screen.getByRole('alert').textContent).toContain('Загрузка данных подписи заняла слишком много времени');
        const oldSignal = apiServiceMock.getElectronicSignatureHistory.mock.calls[0][2] as AbortSignal;
        expect(oldSignal.aborted).toBe(true);

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' })); });
        expect(screen.getByRole('heading', { name: 'Снимок PDF #21 · Подготовлено' })).toBeTruthy();
        await act(async () => { pending.resolve([{ ...preparedSnapshot, id: 99 }]); });
        expect(screen.queryByRole('article', { name: 'Снимок PDF #99' })).toBeNull();
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows the saved snapshot immediately and updates a replay in the same history row', async () => {
      apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([{
        ...preparedSnapshot, id: 12, publicId: '12121212-1212-4121-8121-121212121212', status: 'failed',
      }]).mockImplementationOnce(() => new Promise(() => {}));
      apiServiceMock.prepareElectronicSignatureEnvelope.mockResolvedValueOnce(preparedSnapshot)
        .mockResolvedValueOnce({ ...preparedSnapshot, status: 'cancelled' });
      render(<ElectronicSignatureModal {...props()} />);

      await start();
      expect(await screen.findByRole('heading', { name: 'Снимок PDF #21 · Подготовлено' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Снимок PDF #12 · Ошибка' })).toBeTruthy();
      expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(false);

      fireEvent.click(screen.getByText(/Подтверждаю выбранную неизменяемую PDF-версию/));
      fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
      expect(await screen.findByRole('heading', { name: 'Снимок PDF #21 · Отменено' })).toBeTruthy();
      expect(screen.getAllByRole('article', { name: 'Снимок PDF #21' })).toHaveLength(1);
      expect(screen.getByText('Снимок PDF #21 уже есть в истории.')).toBeTruthy();
      expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['document', { documentId: 16 }],
      ['size', { sizeBytes: 9 }],
      ['provider', { provider: 'Sbis' }],
      ['order', { signingOrder: 'parallel' }],
      ['type', { signatureType: 'simple' }],
      ['retention', { archiveRetentionYears: 5 }],
      ['power of attorney', { requiresMachineReadablePowerOfAttorney: true }],
      ['signer name', { signers: [{ ...signer, displayName: 'Другой подписант' }] }],
      ['signer role', { signers: [{ ...signer, partyType: 'representative' }] }],
      ['contact', { signers: [{ ...signer, maskedContact: 'a***a@example.test' }] }],
      ['signer reference', { signers: [{ ...signer, powerOfAttorneyReference: 'OTHER' }] }],
      ['signer count', { signers: [signer, { ...signer, order: 2, id: 82 }] }],
    ])('rejects a preparation receipt with a different %s', async (_field, invalid) => {
      apiServiceMock.prepareElectronicSignatureEnvelope.mockResolvedValueOnce({ ...preparedSnapshot, ...invalid });
      render(<ElectronicSignatureModal {...props()} />);

      await start();
      expect(await screen.findByText(/Не удалось подтвердить снимок PDF/)).toBeTruthy();
      expect(screen.queryByRole('article', { name: 'Снимок PDF #21' })).toBeNull();
      expect(screen.queryByText(/Отправка останется выключенной/)).toBeNull();
      expect(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/)).toHaveProperty('checked', false);
      expect(screen.getByRole('button', { name: 'Повторить сохранение снимка' })).toHaveProperty('disabled', false);
    });

    it('replays only the confirmed PDF and parameters by request after a lost preparation reply', async () => {
      const pending = deferred<typeof preparedSnapshot>();
      apiServiceMock.prepareElectronicSignatureEnvelope
        .mockReturnValueOnce(pending.promise)
        .mockRejectedValueOnce(new TypeError('Network error'))
        .mockResolvedValueOnce(preparedSnapshot);
      const current = props();
      render(<ElectronicSignatureModal {...current} />);
      fireEvent.click(await screen.findByText('Иван Иванов'));
      fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/));
      const save = screen.getByRole('button', { name: 'Подготовить неизменяемую версию' });
      vi.useFakeTimers();
      try {
        await act(async () => { fireEvent.click(save); });
        const [kind, id, originalPdf, parameters, signal] = apiServiceMock.prepareElectronicSignatureEnvelope.mock.calls[0];
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(signal.aborted).toBe(true);
        expect(screen.getByText(/Не удалось подтвердить снимок PDF/)).toBeTruthy();
        expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(true);
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledOnce();

        const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Повторить сохранение снимка' }));
        await act(async () => { retry(); });
        await act(async () => { retry(); });
        expect(current.preparePdf).toHaveBeenCalledOnce();
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledTimes(3);
        for (const replay of apiServiceMock.prepareElectronicSignatureEnvelope.mock.calls.slice(1)) {
          expect(replay.slice(0, 2)).toEqual([kind, id]);
          expect(replay[2]).toBe(originalPdf);
          expect(replay[3]).toBe(parameters);
          expect(replay[4]).not.toBe(signal);
          expect(replay[4].aborted).toBe(false);
        }
        await act(async () => { pending.resolve({ ...preparedSnapshot, id: 99 }); });
        expect(screen.getByRole('heading', { name: 'Снимок PDF #21 · Подготовлено' })).toBeTruthy();
        expect(screen.queryByRole('article', { name: 'Снимок PDF #99' })).toBeNull();
        expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(false);
        expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('releases the retained PDF and requires confirmation after the server rejects a replay', async () => {
      apiServiceMock.prepareElectronicSignatureEnvelope
        .mockRejectedValueOnce(new ApiHttpFailure(503, 'Временный сбой'))
        .mockRejectedValueOnce(new ApiHttpFailure(400, 'Доступ подписанта отозван'));
      render(<ElectronicSignatureModal {...props()} />);
      await start();
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить сохранение снимка' }));
      expect(await screen.findByText('Доступ подписанта отозван')).toBeTruthy();
      expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(false);
      expect(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/)).toHaveProperty('checked', false);
      fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
      expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledTimes(2);
    });

    it('locks signing parameters while the confirmed PDF is being generated', async () => {
      const pending = deferred<Blob>();
      render(<ElectronicSignatureModal {...props()} preparePdf={() => pending.promise} />);
      await start();

      expect(screen.getByText('УКЭП', { selector: 'span' }).closest('button')?.matches(':disabled')).toBe(true);
      expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(true);
      expect(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/).matches(':disabled')).toBe(true);

      await act(async () => pending.resolve(pdf));
      expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledOnce();
      expect(screen.getByLabelText('Требуется МЧД').matches(':disabled')).toBe(false);
    });

    it('retries timed-out PDF reading without preparing a snapshot from the late response', async () => {
      const pending = deferred<Blob>();
      const preparePdf = vi.fn<(signal: AbortSignal) => Promise<Blob>>()
        .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(pdf);
      render(<ElectronicSignatureModal {...props()} preparePdf={preparePdf} />);
      fireEvent.click(await screen.findByText('Иван Иванов'));
      fireEvent.click(screen.getByText(/Подтверждаю выбранную неизменяемую PDF-версию/));
      const prepare = screen.getByRole('button', { name: 'Подготовить неизменяемую версию' });
      vi.useFakeTimers();
      try {
        fireEvent.click(prepare);
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(screen.getByText(/Получение исходного PDF заняло слишком много времени/)).toBeTruthy();
        expect(preparePdf.mock.calls[0][0].aborted).toBe(true);
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
        await act(async () => pending.resolve(new Blob(['obsolete'], { type: 'application/pdf' })));
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
        });
        expect(preparePdf).toHaveBeenCalledTimes(2);
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith(
          'invoice', 15, pdf, expect.objectContaining({ signerAccountIds: [7], confirmSnapshotAndSigners: true }), expect.any(AbortSignal),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(['close', 'document', 'client', 'rights', 'session', 'unmount'] as const)('stops before envelope creation on %s', async change => {
      const pending = deferred<Blob>(); const current = { ...props(), preparePdf: vi.fn<(signal: AbortSignal) => Promise<Blob>>(() => pending.promise) };
      if (change === 'session') localStorage.setItem('pp_token', `synthetic.${btoa(JSON.stringify({ sub: '7' }))}.signature`);
      const view = render(<ElectronicSignatureModal {...current} />); await start();
      expect(current.preparePdf).toHaveBeenCalledOnce();
      if (change === 'close') fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      if (change === 'unmount') view.unmount();
      if (change === 'document') view.rerender(<ElectronicSignatureModal {...current} documentId={16} />);
      if (change === 'client') view.rerender(<ElectronicSignatureModal {...current} clientId={4} />);
      if (change === 'rights') view.rerender(<ElectronicSignatureModal {...current} ownerScope="actor7:no-export" />);
      if (change === 'session') localStorage.setItem('pp.auth-session-epoch.v1', 'replaced');
      try {
        if (change !== 'session') expect(current.preparePdf.mock.calls[0][0].aborted).toBe(true);
        await act(async () => pending.resolve(pdf));
        expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
      } finally { localStorage.removeItem('pp.auth-session-epoch.v1'); localStorage.removeItem('pp_token'); }
    });

    it.each(['success', 'error'] as const)('ignores envelope %s after the document changes', async result => {
      const pending = deferred<never>(); apiServiceMock.prepareElectronicSignatureEnvelope.mockReturnValueOnce(pending.promise);
      const current = props(); const view = render(<ElectronicSignatureModal {...current} />); await start();
      await waitFor(() => expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledOnce());
      view.rerender(<ElectronicSignatureModal {...current} documentId={16} />);
      expect(apiServiceMock.prepareElectronicSignatureEnvelope.mock.calls[0][4].aborted).toBe(true);
      await screen.findByText('Иван Иванов');
      const reads = apiServiceMock.getElectronicSignatureHistory.mock.calls.length;
      await act(async () => { if (result === 'error') pending.reject(new Error('stale signature failure')); else pending.resolve({ id: 1 } as never); });
      expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledTimes(reads);
      expect(screen.queryByText(/Отправка останется выключенной|stale signature failure/)).toBeNull();
      expect((screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/) as HTMLInputElement).checked).toBe(false);
    });

    it('never replaces the recipients of a new document with a late old load', async () => {
      const pending = deferred<Array<{ id: number; displayName: string }>>();
      apiServiceMock.getElectronicSignatureRecipients.mockReturnValueOnce(pending.promise);
      const current = props(); const view = render(<ElectronicSignatureModal {...current} />);
      view.rerender(<ElectronicSignatureModal {...current} documentId={16} clientId={4} />);
      await screen.findByText('Иван Иванов');
      await act(async () => pending.resolve([{ id: 99, displayName: 'Старый подписант' }]));
      expect(screen.queryByText('Старый подписант')).toBeNull();
      expect(screen.getByText('Иван Иванов')).toBeTruthy();
    });

    it.each(['archive', 'cancel'] as const)('ignores a late %s response after close', async action => {
      const prepared = { ...preparedSnapshot, id: 4, publicId: '44444444-4444-4444-8444-444444444444', sizeBytes: 100 };
      apiServiceMock.getElectronicSignatureHistory.mockResolvedValue([prepared]);
      const pending = deferred<never>();
      const createUrl = vi.fn(); Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
      if (action === 'archive') apiServiceMock.downloadElectronicSignatureEvidencePackage.mockReturnValueOnce(pending.promise);
      else apiServiceMock.cancelElectronicSignatureEnvelope.mockReturnValueOnce(pending.promise);
      render(<ElectronicSignatureModal {...props()} />);
      fireEvent.click(await screen.findByRole('button', { name: action === 'archive' ? /Архив/ : 'Отменить' }));
      if (action === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Отменить версию' }));
      await waitFor(() => expect(action === 'archive' ? apiServiceMock.downloadElectronicSignatureEvidencePackage : apiServiceMock.cancelElectronicSignatureEnvelope).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      await act(async () => pending.resolve({ ...prepared, blob: new Blob(['zip']), fileName: 'evidence.zip' } as never));
      expect(createUrl).not.toHaveBeenCalled();
      expect(screen.queryByText(/PDF и история сохранены/)).toBeNull();
      expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledTimes(1);
    });
  });

  it('prepares an immutable snapshot while the external provider is disabled', async () => {
    const preparePdf = vi.fn(async () => new Blob(['%PDF-1.7'], { type: 'application/pdf' }));
    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={preparePdf} onClose={() => undefined} />);

    expect(await screen.findByText('Иван Иванов')).toBeTruthy();
    expect(screen.getByText(/Внешняя отправка безопасно выключена/)).toBeTruthy();
    fireEvent.click(screen.getByText('Иван Иванов'));
    fireEvent.click(screen.getByText(/Подтверждаю выбранную неизменяемую PDF-версию/));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));

    await waitFor(() => expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledWith(
      'invoice',
      15,
      expect.any(Blob),
      expect.objectContaining({
        clientId: 3,
        signerAccountIds: [7],
        signatureType: 'qualified',
        signingOrder: 'sequential',
        provider: 'KonturDiadoc',
        confirmSnapshotAndSigners: true,
      }),
      expect.any(AbortSignal),
    ));
    expect(await screen.findByText(/Отправка останется выключенной/)).toBeTruthy();
  });

  it.each([
    ['signers', { signerAccountIds: [7, 8] }],
    ['signing order', { signingOrder: 'parallel' }],
    ['signature type', { signatureType: 'simple' }],
    ['provider', { provider: 'Sbis' }],
    ['archive term', { archiveRetentionYears: 75 }],
    ['power of attorney requirement', { requiresMachineReadablePowerOfAttorney: false, powerOfAttorneyReference: undefined }],
    ['power of attorney reference', { requiresMachineReadablePowerOfAttorney: true, powerOfAttorneyReference: 'TEST-2' }],
  ] as const)('requires fresh confirmation when %s changes', async (change, expectedSettings) => {
    const pdf = new Blob(['%PDF-1.7'], { type: 'application/pdf' });
    const preparePdf = vi.fn().mockResolvedValue(pdf);
    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={preparePdf} onClose={() => undefined} />);

    fireEvent.click(await screen.findByText('Иван Иванов'));
    const powerOfAttorney = screen.getByLabelText('Требуется МЧД');
    if (change.startsWith('power of attorney')) {
      fireEvent.click(powerOfAttorney);
      fireEvent.change(screen.getByPlaceholderText('Номер или ссылка МЧД'), { target: { value: 'TEST-1' } });
    }
    const confirmation = screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/) as HTMLInputElement;
    fireEvent.click(confirmation);
    expect(confirmation.checked).toBe(true);

    async function select(current: string, next: string) {
      fireEvent.click(screen.getByText(current, { selector: 'span' }));
      fireEvent.click(await screen.findByRole('option', { name: next }));
    }

    switch (change) {
      case 'signers':
        fireEvent.click(screen.getByText('Анна Петрова'));
        break;
      case 'signing order':
        await select('Последовательно', 'Параллельно');
        break;
      case 'signature type':
        await select('УКЭП', 'ПЭП');
        break;
      case 'provider':
        await select('KonturDiadoc — выключен', 'Sbis — выключен');
        break;
      case 'archive term':
        await select('10 лет', '75 лет');
        break;
      case 'power of attorney requirement':
        fireEvent.click(powerOfAttorney);
        break;
      case 'power of attorney reference':
        fireEvent.change(screen.getByPlaceholderText('Номер или ссылка МЧД'), { target: { value: 'TEST-2' } });
        break;
    }

    const prepare = screen.getByRole('button', { name: 'Подготовить неизменяемую версию' });
    expect(confirmation.checked).toBe(false);
    fireEvent.click(prepare);
    expect(preparePdf).not.toHaveBeenCalled();
    expect(apiServiceMock.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();

    fireEvent.click(confirmation);
    fireEvent.click(prepare);
    await waitFor(() => expect(apiServiceMock.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith(
      'invoice',
      15,
      pdf,
      expect.objectContaining({
        ...expectedSettings,
        confirmSnapshotAndSigners: true,
      }),
      expect.any(AbortSignal),
    ));
    expect(preparePdf).toHaveBeenCalledOnce();
  });

  it('requires an explicitly granted portal account', async () => {
    apiServiceMock.getElectronicSignatureRecipients.mockResolvedValue([]);
    render(<ElectronicSignatureModal documentType="act" documentId={2} documentName="Акт 2" clientId={3} preparePdf={vi.fn()} onClose={() => undefined} />);

    expect(await screen.findByText(/Сначала выдайте клиенту или представителю явный доступ/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('rechecks the exact snapshot after a lost cancellation reply without sending the command again', async () => {
    const sibling = { ...preparedSnapshot, id: 22, publicId: '22222222-2222-4222-8222-222222222222' };
    const cancelled = { ...preparedSnapshot, status: 'cancelled' };
    let finishLate!: (value: typeof cancelled) => void;
    apiServiceMock.cancelElectronicSignatureEnvelope.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    apiServiceMock.getElectronicSignatureHistory
      .mockResolvedValueOnce([sibling, preparedSnapshot])
      .mockRejectedValueOnce(new Error('История временно недоступна'))
      .mockResolvedValueOnce([sibling, cancelled]);
    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15"
      clientId={3} preparePdf={vi.fn()} onClose={() => undefined} />);
    const target = within(await screen.findByRole('article', { name: 'Снимок PDF #21' }));
    const other = within(screen.getByRole('article', { name: 'Снимок PDF #22' }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(target.getByRole('button', { name: 'Отменить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отменить версию' }));
    const commandSignal = apiServiceMock.cancelElectronicSignatureEnvelope.mock.calls[0][2] as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(commandSignal.aborted).toBe(true);
    expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledTimes(2);
    expect(target.getByRole('heading', { name: 'Снимок PDF #21 · Подготовлено' })).toBeTruthy();
    expect(other.getByRole('button', { name: 'Отменить' })).toHaveProperty('disabled', true);
    await act(async () => { fireEvent.click(target.getByRole('button', { name: 'Проверить состояние' })); });
    expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenLastCalledWith('invoice', 15, expect.any(AbortSignal));
    expect(apiServiceMock.cancelElectronicSignatureEnvelope).toHaveBeenCalledOnce();
    expect(target.getByRole('heading', { name: 'Снимок PDF #21 · Отменено' })).toBeTruthy();
    expect(other.getByRole('heading', { name: 'Снимок PDF #22 · Подготовлено' })).toBeTruthy();
    expect(target.getByRole('button', { name: 'Архив' })).toBeTruthy();
    await act(async () => { finishLate({ ...cancelled, id: sibling.id, publicId: sibling.publicId }); });
    expect(other.getByRole('heading', { name: 'Снимок PDF #22 · Подготовлено' })).toBeTruthy();
  });

  it('cancels only an unsent prepared version and keeps its history', async () => {
    const prepared = {
      id: 3, publicId: '33333333-3333-4333-8333-333333333333', documentType: 'invoice', documentId: 15,
      documentVersion: 1, signatureType: 'qualified', signingOrder: 'sequential', provider: 'KonturDiadoc',
      status: 'prepared', originalFileName: 'invoice.pdf', sizeBytes: 100, checksumSha256: 'a'.repeat(64),
      archiveRetentionYears: 10, requiresMachineReadablePowerOfAttorney: false, createdAt: '2026-08-01T00:00:00Z',
      signers: [{ id: 7, order: 1, displayName: 'Иван Иванов', maskedContact: 'i***n@example.test', partyType: 'client', status: 'pending', requiresMachineReadablePowerOfAttorney: false }],
      events: [],
    };
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValueOnce([prepared]).mockRejectedValueOnce(new Error('История временно недоступна'));
    apiServiceMock.cancelElectronicSignatureEnvelope.mockResolvedValue({ ...prepared, status: 'cancelled' });

    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={vi.fn()} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Отменить' }));
    expect(screen.getByRole('dialog', { name: 'Отменить подготовленную версию?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отменить версию' }));

    await waitFor(() => expect(apiServiceMock.cancelElectronicSignatureEnvelope)
      .toHaveBeenCalledWith(prepared.publicId, undefined, expect.any(AbortSignal)));
    expect(await screen.findByText(/PDF и история сохранены/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Отменить' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Снимок PDF #3 · Отменено' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Архив' })).toBeTruthy();
    expect(apiServiceMock.getElectronicSignatureHistory).toHaveBeenCalledTimes(1);
  });

  it('identifies different snapshots of the same legacy version and targets each action by its public ID', async () => {
    const first = {
      id: 41, publicId: '11111111-1111-4111-8111-111111111111', documentType: 'invoice', documentId: 15,
      documentVersion: 1, signatureType: 'qualified', signingOrder: 'sequential', provider: 'KonturDiadoc',
      status: 'prepared', originalFileName: 'invoice.pdf', sizeBytes: 100, checksumSha256: `${'a'.repeat(63)}1`,
      archiveRetentionYears: 10, requiresMachineReadablePowerOfAttorney: false, createdAt: '2026-08-01T00:00:00Z',
      signers: [signer], events: [],
    };
    const second = {
      ...first,
      id: 57,
      publicId: '22222222-2222-4222-8222-222222222222',
      checksumSha256: `${'a'.repeat(63)}2`,
    };
    const cancelled = { ...first, status: 'cancelled' };
    apiServiceMock.getElectronicSignatureHistory
      .mockResolvedValueOnce([second, first])
      .mockResolvedValueOnce([second, cancelled]);
    apiServiceMock.downloadElectronicSignatureEvidencePackage.mockResolvedValue({
      blob: new Blob(['zip']),
      fileName: 'evidence.zip',
    });
    apiServiceMock.cancelElectronicSignatureEnvelope.mockResolvedValue(cancelled);

    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={vi.fn()} onClose={() => undefined} />);
    const firstRow = within(await screen.findByRole('article', { name: 'Снимок PDF #41' }));
    const secondRow = within(screen.getByRole('article', { name: 'Снимок PDF #57' }));
    expect(firstRow.getByText(`SHA-256 ${first.checksumSha256}`)).toBeTruthy();
    expect(secondRow.getByText(`SHA-256 ${second.checksumSha256}`)).toBeTruthy();

    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      fireEvent.click(secondRow.getByRole('button', { name: 'Архив' }));
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
      expect(apiServiceMock.downloadElectronicSignatureEvidencePackage).toHaveBeenCalledExactlyOnceWith(second.publicId, expect.any(AbortSignal));
    } finally {
      click.mockRestore();
    }

    fireEvent.click(firstRow.getByRole('button', { name: 'Отменить' }));
    const confirmation = within(screen.getByRole('dialog', { name: 'Отменить подготовленную версию?' }));
    expect(confirmation.getByText(/Снимок PDF #41 будет отменён/)).toBeTruthy();
    fireEvent.click(confirmation.getByRole('button', { name: 'Отменить версию' }));

    expect(await firstRow.findByRole('heading', { name: 'Снимок PDF #41 · Отменено' })).toBeTruthy();
    expect(apiServiceMock.cancelElectronicSignatureEnvelope)
      .toHaveBeenCalledExactlyOnceWith(first.publicId, undefined, expect.any(AbortSignal));
    expect(firstRow.queryByRole('button', { name: 'Отменить' })).toBeNull();
    expect(secondRow.getByRole('button', { name: 'Отменить' })).toBeTruthy();
  });

  it('retries a delayed archive for the same snapshot and ignores its late result', async () => {
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValue([preparedSnapshot]);
    const download = apiServiceMock.downloadElectronicSignatureEvidencePackage;
    let finishOld!: (value: { blob: Blob; fileName: string }) => void;
    const fresh = { blob: new Blob(['fresh archive']), fileName: 'fresh.zip' };
    download.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; })).mockResolvedValueOnce(fresh);
    const blobUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:evidence-retry');
    blobUrl.mockClear();
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={vi.fn()} onClose={vi.fn()} />);
      const button = await screen.findByRole('button', { name: 'Архив' });
      vi.useFakeTimers();
      fireEvent.click(button);
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(screen.getByText('Архив подписи не успел загрузиться. Повторите попытку.')).toBeTruthy();
      expect(download.mock.calls[0][1]).toHaveProperty('aborted', true);
      expect(button).toHaveProperty('disabled', false);
      await act(async () => { fireEvent.click(button); });
      expect(download).toHaveBeenLastCalledWith(preparedSnapshot.publicId, expect.any(AbortSignal));
      expect(download).toHaveBeenCalledTimes(2);
      await act(async () => { finishOld({ blob: new Blob(['late archive']), fileName: 'late.zip' }); });
      expect(blobUrl).toHaveBeenCalledTimes(1);
      expect(blobUrl.mock.calls[0][0]).toBe(fresh.blob);
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      blobUrl.mockRestore();
      revoke.mockRestore();
      click.mockRestore();
    }
  });

  it('downloads an internal evidence package for a prepared version', async () => {
    const prepared = {
      id: 4, publicId: '44444444-4444-4444-8444-444444444444', documentType: 'invoice', documentId: 15,
      documentVersion: 1, signatureType: 'qualified', signingOrder: 'sequential', provider: 'KonturDiadoc',
      status: 'prepared', originalFileName: 'invoice.pdf', sizeBytes: 100, checksumSha256: 'a'.repeat(64),
      archiveRetentionYears: 10, requiresMachineReadablePowerOfAttorney: false, createdAt: '2026-08-01T00:00:00Z',
      signers: [signer], events: [],
    };
    apiServiceMock.getElectronicSignatureHistory.mockResolvedValue([prepared]);
    apiServiceMock.downloadElectronicSignatureEvidencePackage.mockResolvedValue({ blob: new Blob(['zip']), fileName: 'evidence.zip' });
    const createObjectUrl = vi.fn(() => 'blob:evidence');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(<ElectronicSignatureModal documentType="invoice" documentId={15} documentName="Счёт 15" clientId={3} preparePdf={vi.fn()} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Архив/ }));

    await waitFor(() => expect(apiServiceMock.downloadElectronicSignatureEvidencePackage).toHaveBeenCalledWith(prepared.publicId, expect.any(AbortSignal)));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:evidence');
    click.mockRestore();
  });
});
