import {
  apiMock, createTask, openFirstTaskForEdit, openNewTaskFormAsGlobalInternal, renderJournal, setupTaskJournalTests,
} from './TaskJournal.test-support';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TASK_NOTIFICATION_DEFAULTS_SETTING_KEY } from '../../utils/taskNotificationDefaults';

describe('CAL-08 task reminders', () => {
  setupTaskJournalTests();

  function openReminders(mode: 'legacy' | 'modern') {
    const card = within(screen.getByTestId(`task-${mode}-card-window`));
    if (mode === 'modern') fireEvent.click(card.getByRole('button', { name: 'Напоминание' }));
    return within(card.getByRole('group', { name: 'Напоминания' }));
  }

  it.each(['legacy', 'modern'] as const)('lets the %s card turn off the last reminder without changing channels', async mode => {
    await renderJournal([createTask({ reminders: ['before12h'], channels: ['inApp', 'email'] })],
      { settings: { taskCardWindowMode: mode } });
    await openFirstTaskForEdit();
    const choices = openReminders(mode);
    const halfDay = choices.getByRole('checkbox', { name: 'За 12 часов' });
    expect(halfDay).toHaveProperty('checked', true);
    fireEvent.click(halfDay);
    expect(choices.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    if (mode === 'modern') {
      fireEvent.keyDown(halfDay, { key: 'Escape' });
      expect(screen.queryByRole('group', { name: 'Напоминания' })).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101,
      expect.objectContaining({ reminders: [], channels: ['inApp', 'email'] })));
  });

  it.each([
    ['legacy', false], ['legacy', true], ['modern', false], ['modern', true],
  ] as const)('creates from a disabled profile in %s, selecting twelve hours %s', async (mode, enableHalfDay) => {
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === TASK_NOTIFICATION_DEFAULTS_SETTING_KEY
      ? { key, value: JSON.stringify({ reminders: [], channels: ['inApp'] }) } : null);
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode: mode } });
    await openNewTaskFormAsGlobalInternal();
    const card = within(screen.getByTestId(`task-${mode}-card-window`));
    fireEvent.change(card.getByTestId('task-title-input'), { target: { value: 'Созвониться' } });
    const choices = openReminders(mode);
    expect(choices.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
    if (enableHalfDay) fireEvent.click(choices.getByRole('checkbox', { name: 'За 12 часов' }));
    fireEvent.click(card.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);
    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reminders: enableHalfDay ? ['before12h'] : [], channels: ['inApp'] })));
  });

  it.each(['legacy', 'modern'] as const)('shows disabled settings in %s view mode without allowing edits', async mode => {
    await renderJournal([createTask({ reminders: [] })], { settings: { taskCardWindowMode: mode } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    await screen.findByRole('heading', { name: 'Просмотр задачи' });
    const choices = openReminders(mode);
    expect(choices.getByRole('checkbox', { name: 'За 12 часов' })).toHaveProperty('disabled', true);
    expect(choices.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
  });

  it.each(['missing', 'set'] as const)('preserves %s reminders when editing without opening the modern panel', async state => {
    const task = createTask({ reminders: state === 'missing' ? undefined : ['before12h', 'dailyOverdue'] });
    await renderJournal([task], { settings: { taskCardWindowMode: 'modern' } });
    await openFirstTaskForEdit();
    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Новый заголовок' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce());
    expect(apiMock.updateTaskJournalItem.mock.calls[0][1].reminders).toEqual(task.reminders);
  });
});
