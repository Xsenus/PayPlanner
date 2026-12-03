import { setupTaskJournalTests, apiMock, createTask, renderJournal } from './TaskJournal.test-support';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('notification task route', () => {
  setupTaskJournalTests();

  const notifications = [
    { id: 505, title: 'Завершённая работа из уведомления', status: 'done', result: 'Документы подготовлены' },
    { id: 506, title: 'Проверить просроченную подпись акта сверки', status: 'new', type: 'control', priority: 'high', clientId: 7 },
    { id: 507, title: 'Просроченная задача из эскалации', status: 'inProgress', dueDate: '2026-12-01' },
  ] as const;

  it.each((['legacy', 'modern'] as const).flatMap(mode => notifications.map(record => ({ mode, record }))))(
    'opens notification task $record.id in the $mode card', async ({ mode, record }) => {
      const task = createTask(record);
      await renderJournal([], { withRoute: true, nextRouteTaskId: task.id, waitForTitle: null, settings: { taskCardWindowMode: mode } });
      apiMock.getTaskJournalItem.mockResolvedValue(task);
      fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      expect(apiMock.getTaskJournalItem).toHaveBeenCalledWith(task.id);
      expect(within(card).getByDisplayValue(task.title)).toBeTruthy();
    },
  );
});
