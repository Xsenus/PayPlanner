import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  apiMock, authState, casesState, createTask, dialogMock, renderJournal, setupTaskJournalTests,
} from './TaskJournal.test-support';

const clientLabel = 'Клиент для выбранных задач';
const caseLabel = 'Дело для выбранных задач';
const authorLabel = 'Массово изменить постановщика';
const panel = () => within(screen.getByTestId('task-bulk-actions'));
const apply = () => panel().getByRole('button', { name: 'Применить' }) as HTMLButtonElement;
const change = (label: string, value: string) => fireEvent.change(panel().getByLabelText(label), { target: { value } });

async function chooseClient(name: RegExp) {
  fireEvent.focus(panel().getByRole('combobox', { name: clientLabel }));
  const options = await screen.findByRole('listbox', { name: clientLabel });
  fireEvent.click(within(options).getByRole('option', { name }));
}

async function selectTasks(...tasks: ReturnType<typeof createTask>[]) {
  await renderJournal(tasks);
  for (const task of tasks) {
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
  }
}

describe('TaskJournal bulk links', () => {
  setupTaskJournalTests();

  it('combines the author, company and open case with exact task versions and priority', async () => {
    const task = createTask();
    await selectTasks(task, createTask({ id: 102, title: 'Вторая задача', updatedAt: null }));
    change(authorLabel, '7');
    change('Массово изменить приоритет', 'urgent');
    await chooseClient(/Ромашка/);
    expect(apply().disabled).toBe(true);
    change(caseLabel, '200');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: expect.arrayContaining([101, 102]), authorUserId: 7, priority: 'urgent',
      legalEntityId: 20, clientCaseId: 200, expectedUpdatedAtById: { 101: task.updatedAt, 102: null },
    }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/Ромашка.*КОРПОРАТИВНЫЙ СПОР/s),
    }));
  });

  it('requires an explicit client-only choice and respects cancellation before unlinking', async () => {
    await selectTasks(createTask({ clientBillingClassification: 'internal' }));
    await chooseClient(/Иванов Иван/);
    expect(apply().disabled).toBe(true);
    change(caseLabel, 'none');
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/без дела/i),
    })));
    await waitFor(() => expect(apply().disabled).toBe(false));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10, clientCaseId: null,
    })));
  });

  it('never sends a client when an administrator changes only the author', async () => {
    const task = createTask();
    await selectTasks(task);
    change(authorLabel, '7');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: [101], authorUserId: 7, expectedUpdatedAtById: { 101: task.updatedAt },
    }));
  });

  it('discards a pending change when the set of selected tasks changes', async () => {
    const first = createTask();
    const second = createTask({ id: 102, title: 'Другая задача' });
    await selectTasks(first, second);
    change(authorLabel, '7');
    await chooseClient(/Иванов Иван/);
    change(caseLabel, 'none');
    let accept!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { accept = resolve; }));
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('checkbox', { name: `Выбрать задачу ${second.title}` }));
    await act(async () => accept(true));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    expect((panel().getByLabelText(authorLabel) as HTMLSelectElement).value).toBe('');
    expect((panel().getByRole('combobox', { name: clientLabel }) as HTMLInputElement).value).toBe('');
  });

  it('cannot submit unconfirmed search text, then restores the previous client with Escape', async () => {
    await selectTasks(createTask());
    await chooseClient(/Ромашка/);
    change(caseLabel, '200');
    const input = panel().getByRole('combobox', { name: clientLabel }) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Иванов' } });
    expect(apply().disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toContain('Ромашка');
    expect(apply().disabled).toBe(false);
  });

  it('does not offer an author override to a regular employee', async () => {
    authState.isAdmin = false;
    await selectTasks(createTask({ authorUserId: 7 }));
    expect(panel().queryByLabelText(authorLabel)).toBeNull();
  });

  it('requires a separate explicit billing decision for a first attachment', async () => {
    await selectTasks(createTask({ clientId: null, clientCaseId: null, clientName: undefined }));
    await chooseClient(/Иванов Иван/);
    change(caseLabel, 'none');
    expect(apply().disabled).toBe(true);
    change('Учёт задач без клиента', 'internal');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10, clientCaseId: null, clientBillingClassification: 'internal',
    })));
  });

  it('hides stale and closed cases, blocks removing the case for a billable task', async () => {
    casesState.staleCases = [...casesState.cases, { ...casesState.cases[0], id: 201, title: 'Закрытое дело', status: 'Closed' }];
    await selectTasks(createTask({ clientBillingClassification: 'billable' }));
    await chooseClient(/Иванов Иван/);
    expect(panel().queryByText('Закрытое дело')).toBeNull();
    expect(panel().queryByText('КОРПОРАТИВНЫЙ СПОР')).toBeNull();
    expect(panel().getByText('БАНКРОТСТВО')).toBeTruthy();
    change(caseLabel, '100');
    expect(apply().disabled).toBe(false);
    await chooseClient(/Ромашка/);
    expect(apply().disabled).toBe(true);
    expect(panel().queryByText('БАНКРОТСТВО')).toBeNull();
    expect(panel().queryByText(/Только клиент, без дела/)).toBeNull();
  });
});
