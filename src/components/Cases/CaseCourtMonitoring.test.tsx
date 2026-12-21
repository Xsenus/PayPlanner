import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { CourtMonitoringStatus } from '../../types/courtMonitoring';
import { apiService } from '../../services/api';
import { CaseCourtMonitoring } from './CaseCourtMonitoring';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: { id: 4 } } }) }));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));
vi.mock('../../services/api', () => ({
  apiService: { getCourtMonitoringStatus: vi.fn(), setCourtSyncMonitoring: vi.fn() },
}));

const item = { id: 12, courtUrl: 'https://court.test/case', status: 'Open' } as const;
const status: CourtMonitoringStatus = {
  caseId: 12,
  canManage: true,
  monitoringEnabled: true,
  sourceState: 'ready',
  lastAttemptAt: '2026-11-10T10:35:00Z',
  lastSuccessAt: '2026-11-08T12:23:00Z',
  failureStartedAt: '2026-11-09T14:20:00Z',
  hasError: true,
  myNotifications24Hours: 3,
  myErrorNotifications24Hours: 1,
  scheduler: { state: 'scheduled', intervalMinutes: 90, batchSize: 13, nextBatchAt: '2026-11-10T11:03:00Z', runningSince: null },
};

describe('CaseCourtMonitoring', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  const onChanged = vi.fn();
  const props = { caseItem: item, canEdit: true, revision: '1', onChanged };
  beforeEach(() => {
    session = documentCopyTestSession();
    vi.resetAllMocks();
    vi.mocked(apiService.getCourtMonitoringStatus).mockResolvedValue(status);
    vi.mocked(apiService.setCourtSyncMonitoring).mockResolvedValue({ caseId: 12, monitoringEnabled: false });
  });
  afterEach(() => session.restore());

  it('distinguishes attempts and errors from successful checks and shows the batch timer in the user time zone', async () => {
    render(<CaseCourtMonitoring {...props} />);
    expect((await screen.findByRole('switch') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Последняя попытка .*10\.11\.2026.*17:35/)).toBeTruthy();
    expect(screen.getByText(/Успешная проверка .*08\.11\.2026.*19:23/)).toBeTruthy();
    expect(screen.getByText(/Ошибка проверки источника с 09\.11\.2026.*21:20/)).toBeTruthy();
    expect(screen.getByText(/Мои уведомления за 24 ч .*3.*об ошибках .*1/)).toBeTruthy();
    expect(screen.getByText(/Интервал 90 мин .* до 13 дел/)).toBeTruthy();
    expect(screen.getByText(/Следующий пакет примерно 10\.11\.2026.*18:03/)).toBeTruthy();
    expect(screen.getByText(/Дела проверяются по очереди/)).toBeTruthy();
  });

  it.each([[true, false], [false, true]])('respects case permissions and server rights (%s, %s)', async (canEdit, canManage) => {
    vi.mocked(apiService.getCourtMonitoringStatus).mockResolvedValue({ ...status, canManage });
    render(<CaseCourtMonitoring {...props} canEdit={canEdit} />);
    expect(await screen.findByText('Включено для дела')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('keeps the individual switch separate from disabled background services', async () => {
    const disabled: CourtMonitoringStatus = {
      ...status, scheduler: { ...status.scheduler, state: 'background-off', nextBatchAt: null },
    };
    vi.mocked(apiService.getCourtMonitoringStatus)
      .mockResolvedValueOnce(disabled)
      .mockResolvedValue({ ...disabled, monitoringEnabled: false });
    render(<CaseCourtMonitoring {...props} />);
    expect(await screen.findByText(/Фоновые службы отключены/)).toBeTruthy();
    expect(screen.queryByText(/Следующий пакет/)).toBeNull();
    fireEvent.click(screen.getByRole('switch'));
    await screen.findByText('На паузе');
    expect(apiService.setCourtSyncMonitoring).toHaveBeenCalledWith(12, false, item.courtUrl);
    expect(onChanged).toHaveBeenCalledWith(false);
    expect(apiService.getCourtMonitoringStatus).toHaveBeenCalledTimes(2);
  });

  it('resumes a case with a validated reply, leaving the old attempt and success dates in place', async () => {
    vi.mocked(apiService.getCourtMonitoringStatus)
      .mockResolvedValueOnce({ ...status, monitoringEnabled: false })
      .mockResolvedValue({ ...status, hasError: false, failureStartedAt: null });
    vi.mocked(apiService.setCourtSyncMonitoring).mockResolvedValue({ caseId: 12, monitoringEnabled: true });
    render(<CaseCourtMonitoring {...props} />);
    fireEvent.click(await screen.findByRole('switch'));
    await screen.findByText('Включено для дела');
    expect(screen.queryByText(/Ошибка проверки источника/)).toBeNull();
    expect(screen.getByText(/Успешная проверка .*08\.11\.2026/)).toBeTruthy();
    expect(onChanged).toHaveBeenCalledWith(true);
  });

  it('keeps the source error after another tab resumed monitoring and the scheduler failed before our idempotent resume', async () => {
    let serverStatus: CourtMonitoringStatus = {
      ...status, monitoringEnabled: false, lastAttemptAt: null, hasError: false, failureStartedAt: null,
      myNotifications24Hours: 0, myErrorNotifications24Hours: 0,
    };
    vi.mocked(apiService.getCourtMonitoringStatus).mockImplementation(async () => serverStatus);
    vi.mocked(apiService.setCourtSyncMonitoring).mockImplementation(async (caseId, enabled) => {
      expect(enabled).toBe(serverStatus.monitoringEnabled);
      return { caseId, monitoringEnabled: serverStatus.monitoringEnabled };
    });
    render(<CaseCourtMonitoring {...props} />);
    await screen.findByText('На паузе');
    serverStatus = { ...status, canManage: false };
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByText(/Ошибка проверки источника с 09\.11\.2026.*21:20/)).toBeTruthy();
    expect(screen.getByText(/Последняя попытка .*10\.11\.2026.*17:35/)).toBeTruthy();
    expect(screen.getByText(/Мои уведомления за 24 ч .*3.*об ошибках .*1/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(true);
    expect(apiService.getCourtMonitoringStatus).toHaveBeenCalledTimes(2);
  });

  it('reports no success after a failed confirmation read and recovers using the server state without repeating PATCH', async () => {
    vi.mocked(apiService.getCourtMonitoringStatus)
      .mockResolvedValueOnce(status)
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValue({ ...status, monitoringEnabled: false });
    render(<CaseCourtMonitoring {...props} />);
    fireEvent.click(await screen.findByRole('switch'));
    await screen.findByRole('alert');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('На паузе')).toBeNull();
    expect(screen.queryByText('Включено для дела')).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить статус автообновления' }));
    await screen.findByText('На паузе');
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(false);
    expect(apiService.setCourtSyncMonitoring).toHaveBeenCalledTimes(1);
  });

  it('ignores the old confirmation read when a different case opens after PATCH', async () => {
    let resolveOld!: (value: CourtMonitoringStatus) => void;
    const old = new Promise<CourtMonitoringStatus>(resolve => { resolveOld = resolve; });
    const reads = vi.mocked(apiService.getCourtMonitoringStatus)
      .mockResolvedValueOnce(status)
      .mockReturnValueOnce(old)
      .mockResolvedValue({ ...status, caseId: 18, hasError: false, failureStartedAt: null });
    const view = render(<CaseCourtMonitoring {...props} />);
    fireEvent.click(await screen.findByRole('switch'));
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    expect(onChanged).not.toHaveBeenCalled();
    view.rerender(<CaseCourtMonitoring {...props} caseItem={{ ...item, id: 18 }} />);
    await screen.findByText('Включено для дела');
    expect(reads.mock.calls[1][1]?.aborted).toBe(true);
    await act(async () => resolveOld({ ...status, monitoringEnabled: false }));
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByText(/Ошибка проверки источника/)).toBeNull();
    expect(screen.queryByText('На паузе')).toBeNull();
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true);
  });

  it('discards a late mutation response on switching cases', async () => {
    let complete!: () => void;
    vi.mocked(apiService.setCourtSyncMonitoring).mockImplementation(() => new Promise(resolve => {
      complete = () => resolve({ caseId: 12, monitoringEnabled: false });
    }));
    const view = render(<CaseCourtMonitoring {...props} />);
    fireEvent.click(await screen.findByRole('switch'));
    vi.mocked(apiService.getCourtMonitoringStatus).mockResolvedValue({ ...status, caseId: 18, canManage: false, sourceState: 'unsupported' });
    view.rerender(<CaseCourtMonitoring {...props} caseItem={{ ...item, id: 18 }} />);
    await screen.findByText(/По этой ссылке доступна только ручная проверка/);
    await act(async () => complete());
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText('На паузе')).toBeNull();
  });

  it('requires a fresh read after failure and rejects mismatched responses', async () => {
    vi.mocked(apiService.setCourtSyncMonitoring).mockResolvedValue({ caseId: 13, monitoringEnabled: false });
    render(<CaseCourtMonitoring {...props} />);
    fireEvent.click(await screen.findByRole('switch'));
    await screen.findByRole('alert');
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить статус автообновления' }));
    await waitFor(() => expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true));
  });

  it('hides details when an earlier read loses access', async () => {
    const view = render(<CaseCourtMonitoring {...props} />);
    await screen.findByRole('switch');
    vi.mocked(apiService.getCourtMonitoringStatus).mockRejectedValue(new Error('HTTP 403'));
    view.rerender(<CaseCourtMonitoring {...props} revision="2" />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/Успешная проверка/)).toBeNull();
  });
});
