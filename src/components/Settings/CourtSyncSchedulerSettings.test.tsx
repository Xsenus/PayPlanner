import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CourtSyncSchedulerSettings } from './CourtSyncSchedulerSettings';

const apiMock = vi.hoisted(() => ({
  getCourtSyncSettings: vi.fn(),
  getCourtSchedulerOverview: vi.fn(),
  getCourtSyncProviders: vi.fn(),
  updateCourtSyncSettings: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  apiService: apiMock,
}));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'UTC' }));

describe('CourtSyncSchedulerSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getCourtSchedulerOverview.mockResolvedValue({
      scheduler: { state: 'disabled', intervalMinutes: 120, batchSize: 15, nextBatchAt: null, runningSince: null },
      totals: null,
    });
    apiMock.getCourtSyncSettings.mockResolvedValue({
      isEnabled: true,
      featureFlagEnabled: true,
      intervalMinutes: 120,
      batchSize: 15,
      minIntervalMinutes: 15,
      maxIntervalMinutes: 1440,
      minBatchSize: 1,
      maxBatchSize: 100,
    });
    apiMock.getCourtSyncProviders.mockResolvedValue([
      {
        key: 'sudrf',
        label: 'ГАС Правосудие / sudrf.ru',
        sourceType: 'sudrf',
        schemaVersion: 1,
        capabilities: ['case-search', 'case-binding', 'case-reading', 'manual-sync', 'background-sync'],
        status: 'active',
        isAvailable: true,
        featureFlagEnabled: true,
        supportsManualRun: true,
        supportsBackgroundSync: true,
        supportedHosts: ['sudrf.ru'],
        message: 'Поддерживается ручное обновление карточки дела и фоновая синхронизация открытых дел.',
      },
      {
        key: 'kadArbitr',
        label: 'КАД Арбитр',
        sourceType: 'kadArbitr',
        schemaVersion: 1,
        capabilities: [],
        status: 'planned',
        isAvailable: false,
        featureFlagEnabled: true,
        supportsManualRun: false,
        supportsBackgroundSync: false,
        supportedHosts: ['kad.arbitr.ru'],
        message: 'Источник добавлен в дорожную карту.',
      },
    ]);
    apiMock.updateCourtSyncSettings.mockImplementation(async (payload) => ({
      ...payload,
      featureFlagEnabled: true,
      minIntervalMinutes: 15,
      maxIntervalMinutes: 1440,
      minBatchSize: 1,
      maxBatchSize: 100,
    }));
  });

  it('loads current court sync scheduler settings and providers', async () => {
    render(<CourtSyncSchedulerSettings />);

    expect(await screen.findByText('Автосинхронизация судов')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('checkbox', { name: /Включить фоновую проверку/i }) as HTMLInputElement).checked).toBe(true));
    expect((screen.getByLabelText('Интервал, минут') as HTMLInputElement).value).toBe('120');
    expect((screen.getByLabelText('Дел за запуск') as HTMLInputElement).value).toBe('15');
    expect(screen.getByText('ГАС Правосудие / sudrf.ru')).toBeTruthy();
    expect(screen.getByText('КАД Арбитр')).toBeTruthy();
    expect(screen.getByText('Запланирован')).toBeTruthy();
    expect(screen.getAllByText('Схема v1')).toHaveLength(2);
    expect(screen.getByText('Поиск дел')).toBeTruthy();
    expect(screen.getByText('Карточка дела')).toBeTruthy();
    expect(await screen.findByText('Планировщик выключен в настройках')).toBeTruthy();
    expect(screen.queryByText('Открытые дела со ссылкой')).toBeNull();
    expect(screen.queryByText(/Следующий пакет/)).toBeNull();
  });

  it('shows actual batch results and distinguishes in-app notifications from pending jobs', async () => {
    apiMock.getCourtSchedulerOverview.mockResolvedValue({
      scheduler: { state: 'scheduled', intervalMinutes: 120, batchSize: 15, nextBatchAt: '2026-11-10T11:35:00Z', runningSince: null },
      totals: {
        monitoringEnabled: 35, paused: 4, sourceErrors: 3, stalled: 1, notifications24Hours: 20, errorNotifications24Hours: 6,
        pendingNotifications: 2, blockedNotifications: 1,
        lastBatch: { startedAt: '2026-11-10T09:30:00Z', successful: 12, sourceErrors: 3, skipped: 8, linkedSuccessful: 2, linkedFailed: 1 },
      },
    });
    render(<CourtSyncSchedulerSettings />);
    expect(await screen.findByText(/Успешно .*12.*Ошибок источника .*3.*Пропущено .*8/)).toBeTruthy();
    expect(screen.getByText(/Дополнительные инстанции .*2.*1/)).toBeTruthy();
    expect(screen.getByText(/Создано .*20.*из них об ошибках .*6/)).toBeTruthy();
    expect(screen.getByText(/Ожидают обработки .*2.*Заблокировано .*1/)).toBeTruthy();
  });

  it('saves normalized scheduler settings', async () => {
    render(<CourtSyncSchedulerSettings />);
    await screen.findByDisplayValue('120');

    fireEvent.click(screen.getByRole('checkbox', { name: /Включить фоновую проверку/i }));
    fireEvent.change(screen.getByLabelText('Интервал, минут'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Дел за запуск'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: /Сохранить/i }));

    await waitFor(() => expect(apiMock.updateCourtSyncSettings).toHaveBeenCalledWith({
      isEnabled: false,
      intervalMinutes: 15,
      batchSize: 100,
    }));
    expect(await screen.findByText('Настройки судебной синхронизации сохранены.')).toBeTruthy();
  });
});
