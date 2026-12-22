import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiService } from '../../services/api';
import { CourtTaskRuleSettings } from './CourtTaskRuleSettings';

vi.mock('../../services/api', () => ({ apiService: { getCourtTaskRules: vi.fn(), saveCourtTaskRules: vi.fn() } }));
const rules = { version: 'first', preparationEnabled: true, preparationDays: 3, attendanceEnabled: true, compactHearingTitles: true,
  deadlinesEnabled: true, appealsEnabled: true, appealFollowupDays: 10, writsEnabled: true, writObtainDays: 7,
  writSubmitDays: 5, otherEnabled: true, showHearingWizard: true, suggestHigherCourt: true, syncLinkedInstances: false, protectScheduledHearings: true };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(apiService.getCourtTaskRules).mockResolvedValue(rules);
});

it('saves a reviewed combination of settings and uses the new version', async () => {
  vi.mocked(apiService.saveCourtTaskRules).mockImplementation(async rule => ({ ...rule, version: rule.version + 'x' }));
  render(<CourtTaskRuleSettings />);
  fireEvent.click(await screen.findByLabelText('Участие в заседании'));
  fireEvent.click(screen.getByLabelText(/Краткие названия с клиентом/));
  fireEvent.click(screen.getByLabelText('Требовать ручной проверки, если будущее заседание исчезло или снова назначено после отмены'));
  fireEvent.change(screen.getByLabelText('Дней до заседания на подготовку'), { target: { value: '5' } });
  fireEvent.click(screen.getByText('Сохранить правила задач'));
  await screen.findByText('Правила судебных задач сохранены.');
  expect(apiService.saveCourtTaskRules).toHaveBeenCalledWith({ ...rules, preparationDays: 5, attendanceEnabled: false, compactHearingTitles: false, protectScheduledHearings: false });
  fireEvent.click(screen.getByLabelText('Обжалование и контроль жалоб'));
  fireEvent.click(screen.getByText('Сохранить правила задач'));
  await waitFor(() => expect(apiService.saveCourtTaskRules).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'firstx', appealsEnabled: false })));
});

it('prevents invalid intervals and preserves edits after a rejected save', async () => {
  vi.mocked(apiService.saveCourtTaskRules).mockRejectedValue(new Error('Конфликт версий'));
  render(<CourtTaskRuleSettings />);
  const field = await screen.findByLabelText('Дней до заседания на подготовку');
  fireEvent.change(field, { target: { value: '91' } });
  fireEvent.click(screen.getByText('Сохранить правила задач'));
  await screen.findByRole('alert');
  expect(apiService.saveCourtTaskRules).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '8' } });
  fireEvent.click(screen.getByText('Сохранить правила задач'));
  await waitFor(() => expect(apiService.saveCourtTaskRules).toHaveBeenCalledTimes(1));
  await screen.findByText('Загрузить сохранённые правила');
  expect((field as HTMLInputElement).valueAsNumber).toBe(8);
  expect(screen.queryByText('Правила судебных задач сохранены.')).toBeNull();
});

it('does not silently replace missing settings with active defaults', async () => {
  vi.mocked(apiService.getCourtTaskRules).mockRejectedValue(new Error('Нет доступа'));
  render(<CourtTaskRuleSettings />);
  await screen.findByRole('alert');
  expect(screen.queryByText('Сохранить правила задач')).toBeNull();
});
