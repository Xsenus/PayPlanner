import { webcrypto } from 'node:crypto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageCapacityRecoverySettings } from './StorageCapacityRecoverySettings';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  success: vi.fn(),
  getHealth: vi.fn(),
  getCoverage: vi.fn(),
  retryCopy: vi.fn(),
  queueLegacyCopy: vi.fn(),
  registerLegacyDocument: vi.fn(),
  reconcile: vi.fn(),
  reconcileMarkers: vi.fn(),
}));

vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ success: mocks.success }) }));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));
vi.mock('../../services/api', () => ({
  apiService: {
    getStorageCapacityHealth: mocks.getHealth,
    getCaseDocumentS3Coverage: mocks.getCoverage,
    retryCaseDocumentS3Copy: mocks.retryCopy,
    queueLegacyCaseDocumentS3Copy: mocks.queueLegacyCopy,
    registerLegacyCaseDocument: mocks.registerLegacyDocument,
    reconcileStorageStages: mocks.reconcile,
    reconcileStorageStageMarkers: mocks.reconcileMarkers,
  },
}));

const eligible = { key: 'stage:' + 'a'.repeat(64), status: 'eligible', relativePath: '.task-uploads/complete.tmp',
  expectedBytes: 4, observedBytes: 4, updatedAt: '2026-09-29T12:00:00Z' };
const partial = { key: 'stage:' + 'b'.repeat(64), status: 'incompleteFile', relativePath: '.task-uploads/partial.tmp',
  expectedBytes: 4, observedBytes: 2, updatedAt: '2026-09-29T12:00:00Z' };

describe('StorageCapacityRecoverySettings', () => {
  it('previews released markers independently and confirms only their removal', async () => {
    const marker = { ...eligible, key: 'stage:writer-v1:' + 'e'.repeat(64), status: 'eligibleReleasedMarker' };
    mocks.reconcileMarkers.mockResolvedValueOnce({ inspected: 1, eligible: 1, removed: 0, hasMore: false, items: [marker] });
    render(<StorageCapacityRecoverySettings releasedMarkers />);
    expect(await screen.findByText('Резерв освобождён — служебный маркер можно удалить')).toBeTruthy();
    expect(mocks.getHealth).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Очистить маркеры/ }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.reconcileMarkers).toHaveBeenCalledTimes(1);
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.reconcileMarkers.mockResolvedValueOnce({ inspected: 1, eligible: 1, removed: 1, hasMore: false,
      items: [{ ...marker, status: 'releasedMarkerRemoved' }] });
    mocks.reconcileMarkers.mockResolvedValueOnce({ inspected: 1, eligible: 0, removed: 0, hasMore: false,
      items: [{ ...marker, status: 'markerAlreadyAbsent' }] });
    fireEvent.click(screen.getByRole('button', { name: /Очистить маркеры/ }));
    await waitFor(() => expect(mocks.reconcileMarkers).toHaveBeenCalledWith({ apply: true, afterKey: null, limit: 50 }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Удалено служебных маркеров: 1.', 'Хранилище'));
    expect(mocks.confirm.mock.calls[1][0].description).toContain('Документы и содержимое временных файлов сохранятся');
  });

  it('keeps unproven markers and disables removal after a failed fresh preview', async () => {
    mocks.reconcileMarkers.mockResolvedValueOnce({ inspected: 1, eligible: 1, removed: 0, hasMore: false,
      items: [{ ...eligible, status: 'eligibleReleasedMarker' }] });
    render(<StorageCapacityRecoverySettings releasedMarkers />);
    expect(await screen.findByText('Резерв освобождён — служебный маркер можно удалить')).toBeTruthy();
    mocks.reconcileMarkers.mockRejectedValueOnce(new Error('Недоступно'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Очистить маркеры/ }).disabled).toBe(true);
    expect(screen.queryByText('Резерв освобождён — служебный маркер можно удалить')).toBeNull();
    mocks.reconcileMarkers.mockResolvedValueOnce({ inspected: 1, eligible: 0, removed: 0, hasMore: false,
      items: [{ ...eligible, status: 'markerNotProvenStopped' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await screen.findByText('Запись или подлинность маркера не подтверждены — маркер сохранён')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Очистить маркеры/ }).disabled).toBe(true);
  });

  it('pages released marker metadata with the server cursor', async () => {
    const marker = { ...eligible, key: 'stage:writer-v1:' + 'e'.repeat(64), status: 'markerAlreadyAbsent' };
    mocks.reconcileMarkers.mockImplementation(async ({ afterKey }: { afterKey?: string | null }) => ({
      inspected: 1, eligible: 0, removed: 0, hasMore: !afterKey, nextAfterKey: afterKey ? null : marker.key,
      items: [marker],
    }));
    render(<StorageCapacityRecoverySettings releasedMarkers />);
    expect(await screen.findByText('Служебного маркера нет')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    await waitFor(() => expect(mocks.reconcileMarkers).toHaveBeenCalledWith({ afterKey: marker.key, limit: 50 }));
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    await waitFor(() => expect(mocks.reconcileMarkers).toHaveBeenLastCalledWith({ afterKey: null, limit: 50 }));
  });

  it('retains the reservation when a writer has not been proven stopped', async () => {
    mocks.reconcile.mockResolvedValueOnce({ inspected: 1, eligible: 0, settled: 0, retained: 1,
      hasMore: false, items: [{ ...partial, key: 'stage:writer-v1:' + 'c'.repeat(64), status: 'writerNotProvenStopped' }] });
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Запись файла может продолжаться — резерв сохранён')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Подтвердить восстановление/ }).disabled).toBe(true);
  });

  it('confirms an absent file only when the server proves its writer stopped', async () => {
    const missing = { ...partial, key: 'stage:writer-v1:' + 'd'.repeat(64), status: 'eligibleMissingStage', observedBytes: null };
    mocks.reconcile.mockResolvedValueOnce({ inspected: 1, eligible: 1, settled: 0, retained: 1,
      hasMore: false, items: [missing] });
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Файл отсутствует, запись остановлена — резерв можно освободить')).toBeTruthy();
    expect(screen.getByText('Проверено: 1. Можно восстановить резервов: 1. Без изменений: 1.')).toBeTruthy();
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.reconcile.mockResolvedValueOnce({ inspected: 1, eligible: 1, settled: 1, retained: 0,
      hasMore: false, items: [{ ...missing, status: 'releasedMissingStage' }] });
    mocks.reconcile.mockResolvedValueOnce({ inspected: 0, eligible: 0, settled: 0, retained: 0,
      hasMore: false, items: [] });
    fireEvent.click(screen.getByRole('button', { name: /Подтвердить восстановление/ }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Восстановлено резервов: 1.', 'Хранилище'));
    expect(mocks.confirm.mock.calls[0][0].description).toContain('отсутствие файлов остановившихся загрузок');
  });

  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    vi.clearAllMocks();
    mocks.getHealth.mockResolvedValue({
      status: 'degraded', pendingCapacityReservations: 2,
      oldestCapacityReservationAt: '2026-09-29T12:00:00Z',
      pendingStageCapacityReservations: 1,
      oldestStageCapacityReservationAt: '2026-09-29T12:00:00Z',
    });
    mocks.reconcile.mockResolvedValue({
      inspected: 2, eligible: 1, settled: 0, retained: 2,
      hasMore: false, nextAfterKey: null, items: [eligible, partial],
    });
    mocks.confirm.mockResolvedValue(false);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['connectionMissing', /подключение не задано/],
    ['capacityUnsupported', /проверить свободное место в S3/],
  ])('shows the S3 upload restriction when health reports %s', async (issue, message) => {
    mocks.getHealth.mockResolvedValueOnce({
      status: 'degraded', caseDocumentS3AdmissionIssue: issue,
      pendingCapacityReservations: 0, pendingStageCapacityReservations: 0,
    });
    render(<StorageCapacityRecoverySettings />);
    expect((await screen.findByRole('status')).textContent).toMatch(message);
    expect(screen.getByText(/Ожидающих резервов всех загрузок/)).toBeTruthy();
  });

  it('previews reservations without applying until the administrator confirms', async () => {
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Файл неполный — резерв сохранён')).toBeTruthy();
    expect(screen.getByText(partial.key)).toBeTruthy();
    expect(screen.getByText('Файл: .task-uploads/partial.tmp')).toBeTruthy();
    expect(screen.getByText(/найдено: 2 Б/)).toBeTruthy();
    expect(screen.getByText(/Ожидающих резервов всех загрузок:/)).toBeTruthy();
    expect(screen.getByText(/Из них для временных файлов:/)).toBeTruthy();
    expect(mocks.reconcile).toHaveBeenCalledWith({ afterKey: null, limit: 50 });
    fireEvent.click(screen.getByRole('button', { name: /Подтвердить восстановление/ }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);

    mocks.confirm.mockResolvedValue(true);
    mocks.reconcile.mockResolvedValueOnce({
      inspected: 2, eligible: 1, settled: 1, retained: 1,
      hasMore: false, nextAfterKey: null, items: [{ ...eligible, status: 'settled' }, partial],
    });
    fireEvent.click(screen.getByRole('button', { name: /Подтвердить восстановление/ }));
    await waitFor(() => expect(mocks.reconcile).toHaveBeenCalledWith({ apply: true, afterKey: null, limit: 50 }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Восстановлено резервов: 1.', 'Хранилище'));
  });

  it.each([
    ['managedWritesDisabled', /Запись новых документов дела по политике хранилища выключена/],
    ['invalidPolicy', /Политика хранения документов дела настроена с ошибкой/],
    ['s3NotSelected', /S3 не выбран для записи новых копий/],
    ['capacityChecksDisabled', /проверка свободного места для загрузки документов дела выключена/],
    ['s3Selected', /выбран S3 для записи новых копий/],
  ])('shows the policy for new S3 copies independently of an empty queue (%s)', async (policy, message) => {
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Policy: policy,
      pendingCapacityReservations: 0, pendingStageCapacityReservations: 0,
      caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText(/Ожидают или обрабатываются/).textContent).toMatch(/: 0$/);
  });

  it('shows and refreshes the S3 queue independently of the reservation totals', async () => {
    mocks.getHealth
      .mockResolvedValueOnce({ status: 'degraded', pendingCapacityReservations: 7, pendingStageCapacityReservations: 2,
        caseDocumentS3Queue: { pending: 3, deadLetter: 1, oldestPendingAt: '2026-09-29T12:00:00Z', workerEnabled: false } })
      .mockResolvedValueOnce({ status: 'healthy', pendingCapacityReservations: 7, pendingStageCapacityReservations: 2,
        caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    render(<StorageCapacityRecoverySettings />);
    const heading = await screen.findByRole('heading', { name: 'Очередь копий документов дела в S3' });
    expect(heading.parentElement?.textContent).toMatch(/Ожидают или обрабатываются: 3.*самая ранняя/);
    expect(screen.getByText(/Остановлены и требуют проверки/).textContent).toMatch(/: 1$/);
    expect(screen.getByText(/Фоновая обработка очереди отключена/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(screen.getByText(/Ожидают или обрабатываются/).textContent).toMatch(/: 0$/));
    expect(screen.getByText(/Остановлены и требуют проверки/).textContent).toMatch(/: 0$/);
    expect(screen.getByText(/Ожидающих резервов всех загрузок/).textContent).toMatch(/: 7$/);
    expect(screen.queryByText(/Фоновая обработка очереди отключена/)).toBeNull();
  });

  it('checks S3 coverage on demand and resumes the same page after a failure', async () => {
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', pendingCapacityReservations: 0, pendingStageCapacityReservations: 0,
      caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 200, verified: 180, unconfirmed: 20, nextAfterId: 250, throughId: 300,
      unconfirmedVersions: [{ id: 17, clientCaseId: 9, version: 2, queueState: 'pending' },
        { id: 18, clientCaseId: 9, version: 1, queueState: 'stopped', stopReason: 'sourceUnavailable' },
        { id: 19, clientCaseId: 9, version: 1, queueState: 'notQueued' }] })
      .mockRejectedValueOnce(new Error('Временно недоступно'))
      .mockResolvedValueOnce({ inspected: 5, verified: 2, unconfirmed: 3, nextAfterId: null, throughId: 300,
        unconfirmedVersions: [{ id: 251, clientCaseId: 9, version: 1, queueState: 'stopped' }] });
    render(<StorageCapacityRecoverySettings />);
    const check = await screen.findByRole('button', { name: 'Проверить наличие копий' });
    expect(mocks.getCoverage).not.toHaveBeenCalled();
    const caseNumber = screen.getByLabelText('Номер дела для проверки');
    fireEvent.change(caseNumber, { target: { value: '2147483648' } });
    fireEvent.click(check);
    expect(screen.getByText('Укажите целый положительный номер дела.')).toBeTruthy();
    expect(mocks.getCoverage).not.toHaveBeenCalled();
    fireEvent.change(caseNumber, { target: { value: '9' } });
    fireEvent.click(check);
    expect(await screen.findByText(/Просмотрено 200.*без подтверждения 20/)).toBeTruthy();
    fireEvent.click(screen.getByText(/Версии без подтверждения в этой порции/));
    const versionLink = screen.getByRole('link', { name: 'Документ №17 · версия 2' });
    expect(versionLink).toHaveProperty('pathname', '/cases/9');
    expect(versionLink).toHaveProperty('search', '?ppCaseTab=documents&ppCaseDocument=17');
    expect(screen.getByText('Операция в очереди', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('Операция остановлена', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('Не удалось прочитать исходный файл')).toBeTruthy();
    expect(screen.getByText('Текущих операций нет', { selector: 'span' })).toBeTruthy();
    const next = screen.getByRole('button', { name: 'Проверить следующие версии' });
    fireEvent.change(caseNumber, { target: { value: '12' } });
    expect(next).toHaveProperty('disabled', true);
    fireEvent.change(caseNumber, { target: { value: '9' } });
    fireEvent.click(next);
    expect(await screen.findByText('Временно недоступно')).toBeTruthy();
    expect(screen.getByText(/Просмотрено 200.*без подтверждения 20/)).toBeTruthy();
    expect(screen.getByText('Документ №17 · версия 2')).toBeTruthy();
    fireEvent.click(next);
    expect(await screen.findByText(/Просмотрено 205.*с подтверждённой копией 182.*без подтверждения 23.*Просмотр завершён/)).toBeTruthy();
    expect(mocks.getCoverage.mock.calls.map(([cursor]) => cursor)).toEqual([0, 250, 250]);
    expect(mocks.getCoverage.mock.calls.map(([, , caseId]) => caseId)).toEqual([9, 9, 9]);
    expect(mocks.getCoverage.mock.calls.map(([, , , throughId]) => throughId)).toEqual([undefined, 300, 300]);
    expect(screen.queryByRole('button', { name: 'Проверить следующие версии' })).toBeNull();
    expect(screen.queryByText('Документ №17 · версия 2')).toBeNull();
    expect(screen.getByText('Документ №251 · версия 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущая порция' }));
    expect(screen.getByText('Порция 1 из 2')).toBeTruthy();
    expect(screen.getByText('Документ №17 · версия 2')).toBeTruthy();
    expect(screen.getByText('Операция остановлена', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('Документ №251 · версия 1')).toBeNull();
    expect(screen.getByText(/Просмотрено 205.*без подтверждения 23.*Просмотр завершён/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Следующая проверенная порция' }));
    expect(screen.getByText('Порция 2 из 2')).toBeTruthy();
    expect(screen.getByText('Документ №251 · версия 1')).toBeTruthy();
    expect(mocks.getCoverage).toHaveBeenCalledTimes(3);
    const queueState = screen.getByLabelText('Состояние очереди в проверенных порциях');
    fireEvent.change(queueState, { target: { value: 'stopped' } });
    expect(screen.getByText('Документ №18 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №17 · версия 2')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Следующая проверенная порция' }));
    expect(screen.getByText('Документ №251 · версия 1')).toBeTruthy();
    fireEvent.change(queueState, { target: { value: 'notQueued' } });
    expect(screen.getByText('Документ №19 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №251 · версия 1')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Проверенные порции документов' })).toBeNull();
    expect(mocks.getCoverage).toHaveBeenCalledTimes(3);
    mocks.getCoverage.mockResolvedValueOnce({
      inspected: 200, verified: 181, unconfirmed: 19, nextAfterId: 249, throughId: 300, unconfirmedVersions: [],
    }).mockResolvedValueOnce({
      inspected: 200, verified: 181, unconfirmed: 19, nextAfterId: 250, throughId: 300,
        unconfirmedVersions: [{ id: 18, clientCaseId: 9, version: 1, queueState: 'stopped', stopReason: 'sourceUnavailable' }],
    });
    const recheck = screen.getByRole('button', { name: 'Перепроверить эту порцию' });
    fireEvent.click(recheck);
    expect(await screen.findByText(/Состав порции изменился/)).toBeTruthy();
    expect(screen.getByText(/Просмотрено 205.*с подтверждённой копией 182.*без подтверждения 23/)).toBeTruthy();
    expect(screen.getByText('Документ №19 · версия 1')).toBeTruthy();
    fireEvent.click(recheck);
    expect(await screen.findByText(/Просмотрено 205.*с подтверждённой копией 183.*без подтверждения 22/)).toBeTruthy();
    expect(screen.getByText('В проверенных порциях нет версий с таким состоянием очереди.')).toBeTruthy();
    expect(screen.queryByText('Документ №19 · версия 1')).toBeNull();
    expect(mocks.getCoverage.mock.calls.slice(3).map(([cursor, , caseId, throughId]) => [cursor, caseId, throughId]))
      .toEqual([[0, 9, 300], [0, 9, 300]]);
    fireEvent.change(queueState, { target: { value: 'stopped' } });
    fireEvent.click(screen.getByRole('button', { name: 'Следующая проверенная порция' }));
    expect(screen.getByText('Документ №251 · версия 1')).toBeTruthy();
    const stopReason = screen.getByLabelText('Причина остановки копирования');
    fireEvent.change(stopReason, { target: { value: 'sourceUnavailable' } });
    expect(screen.getByText('Документ №18 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №251 · версия 1')).toBeNull();
    fireEvent.change(stopReason, { target: { value: 'requiresReview' } });
    expect(screen.getByText('Документ №251 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №18 · версия 1')).toBeNull();
    fireEvent.change(stopReason, { target: { value: 'copyMismatch' } });
    expect(screen.getByText('В проверенных порциях нет версий с такой причиной остановки.')).toBeTruthy();
    expect(mocks.getCoverage).toHaveBeenCalledTimes(5);
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 3, verified: 3, unconfirmed: 0, nextAfterId: null, throughId: 310 });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить заново' }));
    expect(await screen.findByText(/Просмотрено 3.*с подтверждённой копией 3.*без подтверждения 0/)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Проверенные порции документов' })).toBeNull();
    expect(mocks.getCoverage).toHaveBeenLastCalledWith(0, expect.any(AbortSignal), 9, undefined);
  });

  it('requeues only a confirmed stopped copy and keeps it unverified', async () => {
    const operationId = '341b2a7e-63a6-4a4c-87a9-02b1981d9297';
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 1, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 2, verified: 0, unconfirmed: 2, nextAfterId: null, throughId: 18,
      unconfirmedVersions: [
        { id: 17, clientCaseId: 9, version: 2, queueState: 'stopped', retryOperationId: operationId },
        { id: 18, clientCaseId: 9, version: 1, queueState: 'notQueued' },
      ],
    });
    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    const retry = screen.getByRole('button', { name: 'Повторить копирование документа №17 в S3' });
    expect(screen.queryByRole('button', { name: 'Повторить копирование документа №18 в S3' })).toBeNull();
    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveProperty('disabled', false));
    expect(mocks.retryCopy).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.retryCopy.mockResolvedValueOnce({ documentId: 17, operationId, status: 'pending' });
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Копирование поставлено в очередь.', 'Хранилище'));
    expect(mocks.retryCopy).toHaveBeenCalledExactlyOnceWith(17, operationId, expect.any(AbortSignal));
    expect(screen.getByText('Операция в очереди', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText(/с подтверждённой копией 0.*без подтверждения 2/)).toBeTruthy();
  });

  it('rechecks the queued copy on its original page when the stopped filter moves to another page', async () => {
    const operationId = '341b2a7e-63a6-4a4c-87a9-02b1981d9297';
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 2, workerEnabled: true } });
    mocks.getCoverage
      .mockResolvedValueOnce({ inspected: 200, verified: 199, unconfirmed: 1, nextAfterId: 200, throughId: 201,
        unconfirmedVersions: [{ id: 17, clientCaseId: 9, version: 1, queueState: 'stopped' }],
      })
      .mockResolvedValueOnce({ inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 201,
        unconfirmedVersions: [{ id: 201, clientCaseId: 9, version: 2, queueState: 'stopped', retryOperationId: operationId }],
      })
      .mockResolvedValueOnce({ inspected: 1, verified: 1, unconfirmed: 0, nextAfterId: null, throughId: 201 });
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.retryCopy.mockResolvedValueOnce({ documentId: 201, operationId, status: 'pending' });

    render(<StorageCapacityRecoverySettings />);
    fireEvent.change(await screen.findByLabelText('Номер дела для проверки'), { target: { value: '9' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить следующие версии' }));
    await screen.findByText('Порция 2 из 2');
    fireEvent.change(screen.getByLabelText('Состояние очереди в проверенных порциях'), { target: { value: 'stopped' } });
    fireEvent.click(screen.getByRole('button', { name: 'Следующая проверенная порция' }));
    fireEvent.click(screen.getByText(/Версии без подтверждения в этой порции/));
    fireEvent.click(screen.getByRole('button', { name: 'Повторить копирование документа №201 в S3' }));

    const recheck = await screen.findByRole('button', { name: 'Перепроверить порцию копирования (2)' });
    expect(screen.getByText('Документ №17 · версия 1')).toBeTruthy();
    expect(screen.getByText(/с подтверждённой копией 199.*без подтверждения 2/)).toBeTruthy();
    fireEvent.click(recheck);

    expect(await screen.findByText(/с подтверждённой копией 200.*без подтверждения 1/)).toBeTruthy();
    expect(mocks.getCoverage).toHaveBeenLastCalledWith(200, expect.any(AbortSignal), 9, 201);
    expect(mocks.retryCopy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Документ №17 · версия 1')).toBeTruthy();
  });

  it.each(['pending', 'stopped'])('rechecks a stopped copy after a lost response and observes %s', async (queueState) => {
    const operationId = '341b2a7e-63a6-4a4c-87a9-02b1981d9297';
    const stopped = { id: 17, clientCaseId: 9, version: 2, queueState: 'stopped', retryOperationId: operationId };
    const page = { inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 17 };
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 1, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ ...page, unconfirmedVersions: [stopped] })
      .mockRejectedValueOnce(new Error('Временно недоступно'))
      .mockResolvedValueOnce({ ...page, unconfirmedVersions: [{ ...stopped, queueState, retryOperationId: queueState === 'stopped' ? operationId : null }] });
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.retryCopy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    const retry = screen.getByRole('button', { name: 'Повторить копирование документа №17 в S3' });
    fireEvent.click(retry);
    expect(await screen.findByText('Результат запроса не подтверждён. Перепроверьте эту порцию.')).toBeTruthy();
    expect(retry).toHaveProperty('disabled', true);
    expect(mocks.success).not.toHaveBeenCalled();

    const recheck = screen.getByRole('button', { name: 'Перепроверить эту порцию' });
    fireEvent.click(recheck);
    expect(await screen.findByText('Временно недоступно')).toBeTruthy();
    expect(retry).toHaveProperty('disabled', true);

    fireEvent.click(recheck);
    await waitFor(() => expect(screen.queryByText(/Результат запроса не подтверждён/)).toBeNull());
    if (queueState === 'pending') {
      expect(screen.getByText('Операция в очереди', { selector: 'span' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Повторить копирование документа №17 в S3' })).toBeNull();
    } else {
      expect(screen.getByText('Операция остановлена', { selector: 'span' })).toBeTruthy();
      expect(retry).toHaveProperty('disabled', false);
    }
    expect(mocks.retryCopy).toHaveBeenCalledTimes(1);
    expect(mocks.getCoverage).toHaveBeenLastCalledWith(0, expect.any(AbortSignal), undefined, 17);
    expect(screen.getByText(/с подтверждённой копией 0.*без подтверждения 1/)).toBeTruthy();
  });

  it('previews an unqueued legacy copy and submits the same plan only after confirmation', async () => {
    const preview = 'a'.repeat(64);
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 18,
      canPlanLegacyS3Copy: true, unconfirmedVersions: [{ id: 18, clientCaseId: 9, version: 1, queueState: 'notQueued' }],
    });
    const makePlan = (documentId: number, runId: string) => Promise.resolve({ documentId, runId, status: 'planned', preview });
    mocks.queueLegacyCopy.mockImplementationOnce(makePlan).mockImplementationOnce(makePlan)
      .mockImplementationOnce((documentId: number, runId: string) => Promise.resolve({ documentId, runId, status: 'pending' }));
    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    const prepare = screen.getByRole('button', { name: 'Подготовить копирование документа №18 в S3' });
    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(prepare);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(prepare).toHaveProperty('disabled', false));
    expect(mocks.queueLegacyCopy).toHaveBeenCalledExactlyOnceWith(18, expect.any(String), null, expect.any(AbortSignal));
    mocks.confirm.mockResolvedValueOnce(true);
    fireEvent.click(prepare);
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Копирование поставлено в очередь.', 'Хранилище'));
    const [, runId, , signal] = mocks.queueLegacyCopy.mock.calls[1];
    expect(mocks.queueLegacyCopy).toHaveBeenNthCalledWith(3, 18, runId, preview, signal);
    expect(screen.getByText('Операция в очереди', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText(/с подтверждённой копией 0.*без подтверждения 1/)).toBeTruthy();
  });

  it('registers the old file and keeps it registered when copying is declined', async () => {
    const registrationPreview = 'b'.repeat(64);
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 18,
      canPlanLegacyS3Copy: true, unconfirmedVersions: [{ id: 18, clientCaseId: 9, version: 1, queueState: 'notQueued' }],
    });
    mocks.queueLegacyCopy
      .mockImplementationOnce((documentId: number, runId: string) => Promise.resolve({ documentId, runId, status: 'registrationRequired' }))
      .mockImplementationOnce((documentId: number, runId: string) =>
        Promise.resolve({ documentId, runId, status: 'planned', preview: 'a'.repeat(64) }));
    mocks.registerLegacyDocument
      .mockResolvedValueOnce({ documentId: 18, status: 'ready', preview: registrationPreview })
      .mockResolvedValueOnce({ documentId: 18, status: 'registered' });
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    const prepare = screen.getByRole('button', { name: 'Подготовить копирование документа №18 в S3' });
    fireEvent.click(prepare);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(prepare).toHaveProperty('disabled', false));
    expect(mocks.confirm.mock.calls[0][0].title).toBe('Зарегистрировать исходный файл?');
    expect(mocks.confirm.mock.calls[1][0].title).toBe('Поставить копирование в S3 в очередь?');
    expect(mocks.registerLegacyDocument).toHaveBeenNthCalledWith(1, 18, null, expect.any(AbortSignal));
    expect(mocks.registerLegacyDocument).toHaveBeenNthCalledWith(2, 18, registrationPreview, expect.any(AbortSignal));
    expect(mocks.queueLegacyCopy.mock.calls.map(call => call[2])).toEqual([null, null]);
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith('Исходный файл зарегистрирован.', 'Хранилище');
    expect(screen.getByText('Текущих операций нет', { selector: 'span' })).toBeTruthy();
  });

  it('registers and queues selected versions with one confirmation per stage and reports partial results', async () => {
    const preview = 'a'.repeat(64);
    const registrationPreview = 'b'.repeat(64);
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 1, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 4, verified: 0, unconfirmed: 4, nextAfterId: null, throughId: 20,
      canPlanLegacyS3Copy: true, unconfirmedVersions: [17, 18, 19, 20].map(id => ({
        id, clientCaseId: 9, version: 1, queueState: id === 20 ? 'pending' : 'notQueued',
      })),
    });
    mocks.queueLegacyCopy.mockImplementation(async (documentId: number, runId: string, fingerprint: string | null) => ({
      documentId, runId, preview,
      status: fingerprint ? documentId === 18 ? 'capacityUnavailable' : 'pending'
        : documentId === 17 && mocks.registerLegacyDocument.mock.calls.length === 0 ? 'registrationRequired' : 'planned',
    }));
    mocks.registerLegacyDocument.mockResolvedValueOnce({ documentId: 17, status: 'ready', preview: registrationPreview })
      .mockResolvedValueOnce({ documentId: 17, status: 'registered' });
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    expect(screen.queryByRole('checkbox', { name: 'Выбрать документ №20 для копирования' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все доступные' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать документ №19 для копирования' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить выбранные копии (2)' }));
    expect(await screen.findByText('Зарегистрировано: 1 · в очереди: 1 · требуют внимания: 1')).toBeTruthy();
    expect(mocks.confirm.mock.calls.map(call => call[0].title)).toEqual([
      'Зарегистрировать исходные файлы?', 'Поставить выбранные копии в очередь?',
    ]);
    expect(mocks.registerLegacyDocument).toHaveBeenNthCalledWith(2, 17, registrationPreview, expect.any(AbortSignal));
    expect(mocks.queueLegacyCopy.mock.calls.filter(call => call[2]).map(call => call[0])).toEqual([18, 17]);
    expect(mocks.queueLegacyCopy.mock.calls.every(call => call[0] === 17 || call[0] === 18)).toBe(true);
    expect(screen.getByText(/Хранилище не подтвердило доступное место/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Выбрать документ №18 для копирования' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('checkbox', { name: 'Выбрать документ №17 для копирования' })).toBeNull();
    expect(screen.getByText(/с подтверждённой копией 0.*без подтверждения 4/)).toBeTruthy();
    mocks.queueLegacyCopy.mockReset();
  });

  it('excludes only unconfirmed submissions from the next batch until their page is rechecked', async () => {
    const preview = 'a'.repeat(64);
    const rows = [17, 18, 19].map(id => ({ id, clientCaseId: 9, version: 1, queueState: 'notQueued' }));
    const page = { inspected: 3, verified: 0, unconfirmed: 3, nextAfterId: null, throughId: 19, canPlanLegacyS3Copy: true };
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ ...page, unconfirmedVersions: rows })
      .mockResolvedValueOnce({ ...page, unconfirmedVersions: rows.map(row => row.id === 19 ? row : { ...row, queueState: 'pending' }) });
    mocks.queueLegacyCopy.mockImplementation(async (documentId: number, runId: string, fingerprint: string | null) => {
      if (fingerprint && documentId === 18) throw new TypeError('Failed to fetch');
      return { documentId, runId, preview, status: fingerprint ? documentId === 19 ? 'capacityUnavailable' : 'pending' : 'planned' };
    });
    mocks.confirm.mockResolvedValueOnce(true);

    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    fireEvent.change(screen.getByLabelText('Состояние очереди в проверенных порциях'), { target: { value: 'notQueued' } });
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все доступные' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить выбранные копии (3)' }));

    expect(await screen.findByText('Зарегистрировано: 0 · в очереди: 1 · требуют внимания: 2')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Выбрать документ №19 для копирования' })).toMatchObject({ disabled: false, checked: true });
    expect(screen.getByRole('button', { name: 'Подготовить выбранные копии (1)' })).toHaveProperty('disabled', false);
    expect(screen.queryByText('Документ №17 · версия 1')).toBeNull();
    expect(screen.queryByText('Документ №18 · версия 1')).toBeNull();
    expect(mocks.queueLegacyCopy.mock.calls.filter(call => call[2]).map(call => call[0])).toEqual([17, 18, 19]);

    const filter = screen.getByLabelText('Состояние очереди в проверенных порциях');
    expect(screen.getByRole('option', { name: 'Запросы без подтверждения (1)' })).toBeTruthy();
    fireEvent.change(filter, { target: { value: 'unconfirmed' } });
    expect(screen.getByText('Документ №18 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №19 · версия 1')).toBeNull();
    expect(screen.getByText('Результат запроса не подтверждён. Перепроверьте эту порцию.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Выбрать документ №18 для копирования' })).toMatchObject({ disabled: true, checked: false });
    expect(screen.getByRole('button', { name: 'Подготовить копирование документа №18 в S3' })).toHaveProperty('disabled', true);
    expect(mocks.getCoverage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Перепроверить эту порцию' }));
    expect(await screen.findByText('В проверенных порциях все запросы уточнены.')).toBeTruthy();
    expect(filter).toHaveProperty('value', 'unconfirmed');
    fireEvent.change(filter, { target: { value: 'pending' } });
    expect(screen.getByText('Документ №18 · версия 1')).toBeTruthy();
    expect(screen.queryByText('Документ №19 · версия 1')).toBeNull();
    expect(screen.getByText(/с подтверждённой копией 0.*без подтверждения 3/)).toBeTruthy();
    expect(mocks.getCoverage).toHaveBeenLastCalledWith(0, expect.any(AbortSignal), undefined, 19);
    expect(mocks.queueLegacyCopy).toHaveBeenCalledTimes(6);
    mocks.queueLegacyCopy.mockReset();
  });

  it('rechecks all pages with unconfirmed requests and preserves results if a later page fails', async () => {
    const operationId = '341b2a7e-63a6-4a4c-87a9-02b1981d9297';
    const row = { clientCaseId: 9, version: 1, queueState: 'stopped', retryOperationId: operationId };
    const first = { inspected: 200, verified: 199, unconfirmed: 1, nextAfterId: 200, throughId: 401 };
    const middle = { inspected: 200, verified: 200, unconfirmed: 0, nextAfterId: 400, throughId: 401 };
    const last = { inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 401 };
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 2, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ ...first, unconfirmedVersions: [{ ...row, id: 17 }] })
      .mockResolvedValueOnce(middle)
      .mockResolvedValueOnce({ ...last, unconfirmedVersions: [{ ...row, id: 401 }] })
      .mockResolvedValueOnce({ ...first, verified: 200, unconfirmed: 0 })
      .mockRejectedValueOnce(new Error('Временно недоступно'))
      .mockResolvedValueOnce({ ...last, unconfirmedVersions: [{ ...row, id: 401, queueState: 'pending', retryOperationId: null }] });
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    mocks.retryCopy.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<StorageCapacityRecoverySettings />);
    fireEvent.change(await screen.findByLabelText('Номер дела для проверки'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    fireEvent.click(screen.getByRole('button', { name: 'Повторить копирование документа №17 в S3' }));
    await screen.findByRole('option', { name: 'Запросы без подтверждения (1)' });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить следующие версии' }));
    await screen.findByText('Порция 2 из 2 · все копии подтверждены');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить следующие версии' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    fireEvent.click(screen.getByRole('button', { name: 'Повторить копирование документа №401 в S3' }));
    await screen.findByRole('option', { name: 'Запросы без подтверждения (2)' });

    const filter = screen.getByLabelText('Состояние очереди в проверенных порциях');
    fireEvent.change(filter, { target: { value: 'unconfirmed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Перепроверить запросы во всех порциях (2)' }));
    expect(await screen.findByText('Временно недоступно')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Запросы без подтверждения (1)' })).toBeTruthy();
    expect(screen.getByText(/с подтверждённой копией 400.*без подтверждения 1/)).toBeTruthy();
    expect(screen.queryByText('Документ №17 · версия 1')).toBeNull();
    expect(screen.getByText('Документ №401 · версия 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Перепроверить эту порцию' }));
    expect(await screen.findByText('В проверенных порциях все запросы уточнены.')).toBeTruthy();
    expect(filter).toHaveProperty('value', 'unconfirmed');
    expect(mocks.getCoverage.mock.calls.slice(3).map(([cursor, , caseId, throughId]) => [cursor, caseId, throughId]))
      .toEqual([[0, 9, 401], [400, 9, 401], [400, 9, 401]]);
    expect(mocks.retryCopy).toHaveBeenCalledTimes(2);
  });

  it('keeps a document out of the queue when the confirmed plan is refused', async () => {
    mocks.getHealth.mockResolvedValueOnce({ status: 'healthy', caseDocumentS3Queue: { pending: 0, deadLetter: 0, workerEnabled: true } });
    mocks.getCoverage.mockResolvedValueOnce({ inspected: 1, verified: 0, unconfirmed: 1, nextAfterId: null, throughId: 18,
      canPlanLegacyS3Copy: true, unconfirmedVersions: [{ id: 18, clientCaseId: 9, version: 1, queueState: 'notQueued' }],
    });
    mocks.queueLegacyCopy
      .mockImplementationOnce((documentId: number, runId: string) =>
        Promise.resolve({ documentId, runId, status: 'planned', preview: 'a'.repeat(64) }))
      .mockImplementationOnce((documentId: number, runId: string) =>
        Promise.resolve({ documentId, runId, status: 'capacityUnavailable' }));
    mocks.confirm.mockResolvedValueOnce(true);
    render(<StorageCapacityRecoverySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить наличие копий' }));
    fireEvent.click(await screen.findByText(/Версии без подтверждения в этой порции/));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить копирование документа №18 в S3' }));
    expect(await screen.findByText(/Хранилище не подтвердило доступное место/)).toBeTruthy();
    expect(screen.getByText('Текущих операций нет', { selector: 'span' })).toBeTruthy();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('uses the server cursor to reach later reservations', async () => {
    mocks.reconcile.mockImplementation(async ({ afterKey }: { afterKey?: string | null }) => ({
      inspected: 1, eligible: 0, settled: 0, retained: 1,
      hasMore: !afterKey, nextAfterKey: afterKey ? null : partial.key,
      items: [partial],
    }));
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Файл неполный — резерв сохранён')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    await waitFor(() => expect(mocks.reconcile).toHaveBeenCalledWith({ afterKey: partial.key, limit: 50 }));
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    await waitFor(() => expect(mocks.reconcile).toHaveBeenLastCalledWith({ afterKey: null, limit: 50 }));
    expect(mocks.getHealth).toHaveBeenCalledTimes(1);
  });

  it('keeps the S3 queue visible when reservations cannot be loaded', async () => {
    mocks.getHealth.mockResolvedValueOnce({ status: 'degraded', pendingCapacityReservations: 0, pendingStageCapacityReservations: 0,
      caseDocumentS3Queue: { pending: 3, deadLetter: 1, workerEnabled: false } });
    mocks.reconcile.mockRejectedValueOnce(new Error('Не удалось прочитать резервы'));
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Не удалось прочитать резервы')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Очередь копий документов дела в S3' })).toBeTruthy();
    expect(screen.getByText(/Фоновая обработка очереди отключена/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Подтвердить восстановление/ })).toHaveProperty('disabled', true);
  });

  it('keeps the reservation preview visible when the S3 queue status is unavailable', async () => {
    mocks.getHealth.mockRejectedValueOnce(new Error('Состояние недоступно'));
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText(/Не удалось проверить состояние очереди S3/)).toBeTruthy();
    expect(await screen.findByText('Полный файл — можно подтвердить')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Очередь копий документов дела в S3' })).toBeNull();
  });

  it('does not allow applying an old preview after refresh fails', async () => {
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Полный файл — можно подтвердить')).toBeTruthy();
    mocks.reconcile.mockRejectedValueOnce(new Error('Сервер недоступен'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Полный файл — можно подтвердить')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Подтвердить восстановление/ }).disabled).toBe(true);
  });

  it('renders an unsafe reservation when the server omits nullable fields', async () => {
    mocks.reconcile.mockResolvedValueOnce({
      inspected: 1, eligible: 0, settled: 0, retained: 1,
      hasMore: false, items: [{ key: 'stage:' + 'c'.repeat(64), status: 'invalidAuthority',
        expectedBytes: 4, updatedAt: '2026-09-29T12:00:00Z' }],
    });
    render(<StorageCapacityRecoverySettings />);
    expect(await screen.findByText('Путь требует разбора — резерв сохранён')).toBeTruthy();
    expect(screen.getByText('stage:' + 'c'.repeat(64))).toBeTruthy();
    expect(screen.queryByText(/найдено:/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
