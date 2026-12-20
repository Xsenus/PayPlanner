import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { CasesRegistryPrintSettings, TaskPlanningPrintSettings } from './CasesRegistryPrintSettings';

vi.mock('../../services/api', () => ({
  apiService: { getCasesRegistryPrintSettings: vi.fn(), updateCasesRegistryPrintSettings: vi.fn(),
    getTaskPlanningPrintSettings: vi.fn(), updateTaskPlanningPrintSettings: vi.fn() },
}));

const load = vi.mocked(apiService.getCasesRegistryPrintSettings);
const save = vi.mocked(apiService.updateCasesRegistryPrintSettings);
const option = () => screen.findByRole('checkbox', { name: /Показывать строку «Сформировано»/ });
const saveButton = () => screen.getByRole('button', { name: 'Сохранить настройку реестра' });

describe('CasesRegistryPrintSettings', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  beforeEach(() => {
    vi.resetAllMocks();
    session = documentCopyTestSession();
    load.mockResolvedValue({ showGeneratedAt: true });
    save.mockImplementation(async value => value);
  });
  afterEach(() => session.restore());

  it.each([true, false])('loads %s and saves the opposite setting only after a separate click', async initial => {
    load.mockResolvedValue({ showGeneratedAt: initial });
    render(<CasesRegistryPrintSettings />);
    const checkbox = await option();
    expect(checkbox).toHaveProperty('checked', initial);
    expect(saveButton()).toHaveProperty('disabled', true);
    expect(screen.getByText(/PDF и Excel/).textContent).toContain('CSV');
    fireEvent.click(checkbox);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Настройка печати реестра сохранена.');
    expect(save).toHaveBeenCalledExactlyOnceWith({ showGeneratedAt: !initial });
    expect(saveButton()).toHaveProperty('disabled', true);
  });

  it('keeps the task-plan setting separate, explains its scope and writes only on explicit save', async () => {
    const planLoad = vi.mocked(apiService.getTaskPlanningPrintSettings).mockResolvedValue({ showGeneratedAt: true });
    const planSave = vi.mocked(apiService.updateTaskPlanningPrintSettings).mockImplementation(async payload => payload);
    render(<TaskPlanningPrintSettings />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Показывать дату и время формирования в планинге' });
    expect(checkbox).toHaveProperty('checked', true);
    expect(planLoad).toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByText(/Она действует только на новые планы/).textContent).toContain('HTML, PDF и Word');
    fireEvent.click(checkbox);
    expect(planSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройку планинга' }));
    await screen.findByText('Настройка печати планинга сохранена.');
    expect(planSave).toHaveBeenCalledExactlyOnceWith({ showGeneratedAt: false });
    expect(save).not.toHaveBeenCalled();
  });

  it('does not submit defaults when the read failed or a legacy response is incomplete', async () => {
    load.mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValueOnce({} as { showGeneratedAt: boolean });
    render(<CasesRegistryPrintSettings />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Нет связи');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByText('Не удалось проверить настройку печати реестра.');
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await option()).toHaveProperty('checked', true);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps an unsaved choice for retry and hides controls after access is revoked', async () => {
    save.mockRejectedValueOnce(new Error('Ошибка записи')).mockRejectedValueOnce(new Error('HTTP 403'));
    render(<CasesRegistryPrintSettings />);
    fireEvent.click(await option());
    fireEvent.click(saveButton());
    await screen.findByText('Ошибка записи');
    expect(await option()).toHaveProperty('checked', false);
    fireEvent.click(saveButton());
    await screen.findByText('Недостаточно прав для выполнения действия.');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('locks pending writes and ignores a late response from the previous session', async () => {
    let finish!: (response: { showGeneratedAt: boolean }) => void;
    save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<CasesRegistryPrintSettings />);
    const checkbox = await option();
    fireEvent.click(checkbox);
    const button = saveButton();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(checkbox).toHaveProperty('disabled', true);
    expect(save).toHaveBeenCalledOnce();
    session.replace('actor');
    view.rerender(<CasesRegistryPrintSettings />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => finish({ showGeneratedAt: false }));
    expect(await option()).toHaveProperty('checked', true);
    expect(screen.queryByText('Настройка печати реестра сохранена.')).toBeNull();
  });
});
