import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskJournalBulkUpdatePayload, TaskJournalItem } from '../../utils/taskJournalStore';
import { useTaskBulkBilling } from './useTaskBulkBilling';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), bulk: vi.fn(), get: vi.fn(), list: vi.fn(), settings: vi.fn(), applied: vi.fn() }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../../services/api', () => ({ apiService: { bulkUpdateTaskJournalItems: mocks.bulk, getTaskJournalItem: mocks.get,
  getTaskJournalItems: mocks.list, getTaskJournalSettings: mocks.settings } }));
const rows = [1, 2].map((id) => ({ id, title: `Выбранная ${id}`, status: 'new', updatedAt: id === 1 ? '2026-10-24T01:02:03.1234567Z' : null })) as TaskJournalItem[];
function Harness({ tasks = rows, scope = 'company1:page1', actor = '7', canEdit = true, loading = false }) {
  const action = useTaskBulkBilling({ tasks, scopeKey: scope, scopeLabel: scope, identityKey: actor, canEdit, loading, onApplied: mocks.applied });
  return <><button onClick={action.begin}>Открыть учёт</button><span>{action.busy ? 'busy' : 'idle'}</span>{action.dialog}{action.error ? <p role="alert">{action.error}</p> : null}</>;
}
const open = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
  await waitFor(() => expect(screen.queryByText('Проверяем настройку учёта договорных задач…')).toBeNull());
};
const submit = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^(Изменить учёт|Подтвердить повтор оставшихся)$/ }));
const result = (ids: number[], outcome: 'updated' | 'unchanged' | 'skipped' | 'conflict' = 'updated') => ({
  requested: ids.length, updated: outcome === 'updated' ? ids.length : 0, unchanged: outcome === 'unchanged' ? ids.length : 0,
  skipped: outcome === 'skipped' ? ids.length : 0, conflicted: outcome === 'conflict' ? ids.length : 0,
  items: ids.map((id) => ({ id, outcome, reason: outcome === 'conflict' ? 'versionConflict' : outcome === 'skipped' ? 'contractual' : null, updatedAt: '2026-10-24T02:03:04.7654321Z' })),
});

beforeEach(() => {
  vi.clearAllMocks(); mocks.confirm.mockResolvedValue(true);
  mocks.settings.mockReset(); mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
  mocks.bulk.mockImplementation(async (payload: TaskJournalBulkUpdatePayload) => result(payload.ids));
  mocks.get.mockImplementation(async (id: number) => ({ ...rows.find((task) => task.id === id), id, updatedAt: '2026-10-24T03:04:05.1111111Z' }));
  mocks.list.mockReset().mockImplementation(async ({ taskIds, pageSize }: { taskIds: number[]; pageSize: number }) => {
    const results = await Promise.allSettled(taskIds.map(id => mocks.get(id)));
    const items = results.flatMap(result => {
      if (result.status === 'fulfilled') return [result.value];
      if (/HTTP (403|404)/.test(String(result.reason))) return [];
      throw result.reason;
    });
    return { items, total: items.length, page: 1, pageSize };
  });
});

describe('shared safe bulk billing dialog', () => {
  it('explains when completed contract tasks need both options and excludes tasks protected by an invoice', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    const completedContract: TaskJournalItem = { ...rows[0], status: 'done', billingContractId: 12, billingMode: 'Actual' };
    render(<Harness tasks={[completedContract, { ...completedContract, id: 2, billingInvoiceId: 87 }]} />);
    await open();
    const summary = within(screen.getByRole('region', { name: 'Предварительная оценка смены учёта' }));
    const jointHint = 'Завершённые задачи по договору предварительно подходят только при включении обеих галочек (1).';
    expect(screen.getByText(jointHint)).toBeTruthy();
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/ }));
    expect(screen.queryByText(jointHint)).toBeNull();
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи.*ещё 1/ }));
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 1' })).toBeTruthy();
    expect(summary.getByRole('button', { name: 'На проверку счёта или выплаты: 1' })).toBeTruthy();
    expect(mocks.bulk).not.toHaveBeenCalled();
  });

  it('enables both options without saving and keeps explicit confirmation and the selected tasks', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    render(<Harness tasks={[{ ...rows[0], status: 'done', billingContractId: 12, billingMode: 'Actual' }, rows[1]]} />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Включить оба параметра для выбранных задач' }));
    const completed = screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/ });
    expect(completed).toHaveProperty('checked', true);
    expect(document.activeElement).toBe(completed);
    expect(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ })).toHaveProperty('checked', true);
    expect(screen.getByRole('button', { name: 'Предварительно подходят: 2' })).toBeTruthy();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.bulk).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(false);
    submit();
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByText('idle')).toBeTruthy());
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ids: [1, 2], includeCompleted: true, allowContractClassification: true,
    })));
  });

  it('summarizes a mixed selection and updates the preview before submitting', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    render(<Harness tasks={[
      { ...rows[0], id: 1 },
      { ...rows[0], id: 2, status: 'done' },
      { ...rows[0], id: 3, billingInvoiceId: 87, billingContractId: 12, billingContractNumber: '12/26' },
      { ...rows[0], id: 4, contractorPaymentId: 32 },
      { ...rows[0], id: 5, billingContractId: 12, billingContractNumber: '12/26', billingMode: 'Actual' },
    ]} />);
    await open();
    const summary = within(screen.getByRole('region', { name: 'Предварительная оценка смены учёта' }));
    const list = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 1' })).toBeTruthy();
    const protectedGroup = summary.getByRole('button', { name: 'На проверку счёта или выплаты: 2' });
    expect(summary.getByRole('button', { name: 'Пропуск по условиям: 2' })).toBeTruthy();
    const completed = screen.getByRole('checkbox', { name: /Также включить выбранные завершённые.*ещё 1/ });
    const contracts = screen.getByRole('checkbox', { name: /Также включить договорные задачи.*ещё 1/ });
    expect(summary.getByRole('button', { name: 'Оставить предварительно подходящие задачи (1)' })).toBeTruthy();
    fireEvent.click(protectedGroup);
    expect(protectedGroup.getAttribute('aria-pressed')).toBe('true');
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    expect(list.getAllByRole('link', { name: 'Открыть задачу в новой вкладке' }).map(link => link.getAttribute('href')))
      .toEqual(['/tasks/3', '/tasks/4']);
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '12' } });
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByText('#3 · Выбранная 1')).toBeTruthy();
    expect(list.getByText('Договор №12/26')).toBeTruthy();
    fireEvent.click(completed);
    fireEvent.click(contracts);
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 3' })).toBeTruthy();
    expect(screen.queryByText('Предварительно подойдут ещё 1.')).toBeNull();
    expect(protectedGroup.getAttribute('aria-pressed')).toBe('true');
    expect(summary.getByRole('button', { name: 'Пропуск по условиям: 0' })).toBeTruthy();
    fireEvent.click(summary.getByRole('button', { name: 'Показать все выбранные задачи' }));
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '' } });
    expect(list.getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(protectedGroup);
    expect(screen.getByText('Текущими фильтрами скрыто задач к отправке: 3.')).toBeTruthy();
    const review = screen.getByRole('button', { name: 'Задачи к отправке (5)' });
    fireEvent.click(review);
    expect(review.getAttribute('aria-pressed')).toBe('true');
    expect(list.getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(review);
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0].ids).toEqual([1, 2, 3, 4, 5]);
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Изменить учёт выбранных задач (5)?',
      description: expect.stringContaining('Предварительно подходят: 3. На проверку счёта или выплаты: 2. Пропуск по условиям: 0.'),
    }));
    expect(screen.queryByRole('region', { name: 'Предварительная оценка смены учёта' })).toBeNull();
  });

  it('keeps only the explicitly selected eligible group across contracts for the first submission', async () => {
    render(<Harness tasks={[
      rows[0],
      { ...rows[1], billingInvoiceId: 87 },
      { ...rows[0], id: 3, status: 'done' },
      { ...rows[0], id: 4 },
    ]} />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Оставить предварительно подходящие задачи (2)' }));
    expect(screen.getByText(/^Зафиксировано: 2\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Вернуть исходный выбор (4)' })).toBeTruthy();
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0].ids).toEqual([1, 4]);
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Изменить учёт выбранных задач (2)?',
      description: expect.stringContaining('Предварительно подходят: 2. На проверку счёта или выплаты: 0. Пропуск по условиям: 0.'),
    }));
  });

  it('separates tasks that already have the target classification from changes and financial protections', async () => {
    render(<Harness tasks={[
      { ...rows[0], clientBillingClassification: 'internal' },
      { ...rows[1], clientBillingClassification: 'legacy' },
      { ...rows[0], id: 3, billingInvoiceId: 87, clientBillingClassification: 'internal' },
      { ...rows[0], id: 4, billingContractId: 12, billingMode: 'Actual', contractorPaymentEnabled: true },
    ]} />);
    await open();
    const summary = within(screen.getByRole('region', { name: 'Предварительная оценка смены учёта' }));
    expect(summary.getByRole('button', { name: 'Уже установлен нужный учёт: 1' })).toBeTruthy();
    expect(summary.getByRole('button', { name: 'Предварительно подходят: 1' })).toBeTruthy();
    expect(summary.getByRole('button', { name: 'На проверку счёта или выплаты: 2' })).toBeTruthy();
    mocks.confirm.mockResolvedValueOnce(false);
    submit();
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('Предварительно подходят: 1. Уже установлен нужный учёт: 1. На проверку счёта или выплаты: 2.'),
    })));
    await waitFor(() => expect(screen.getByText('idle')).toBeTruthy());
    fireEvent.click(summary.getByRole('button', { name: 'Оставить предварительно подходящие задачи (1)' }));
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: [2] })));
  });

  it('explicitly narrows the operation to the visible contract rows before confirming', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    render(<Harness tasks={[
      { ...rows[0], billingContractId: 12, billingMode: 'Actual' },
      { ...rows[1], billingContractId: 13, billingMode: 'Actual' },
      { ...rows[0], id: 3, billingContractId: 12, billingMode: 'Actual', billingInvoiceId: 87 },
    ]} />);
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Предварительно подходят: 2' }));
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '12' } });
    expect(screen.queryByRole('button', { name: /Оставить предварительно подходящие задачи/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Оставить только показанные задачи (1)' }));

    expect(screen.getByText(/^Зафиксировано: 1\./)).toBeTruthy();
    expect(screen.queryByText('#2 · Выбранная 2')).toBeNull();
    expect(screen.queryByText('#3 · Выбранная 1')).toBeNull();
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Изменить учёт выбранных задач (1)?' }));
    expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith({
      ids: [1], billingClassification: 'internal', includeCompleted: false, allowContractClassification: true,
      expectedUpdatedAtById: { '1': rows[0].updatedAt },
    });
    expect(screen.queryByRole('button', { name: /Оставить только показанные/ })).toBeNull();
  });

  it('keeps only visible tasks that can change under the selected contract', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    const contract = { billingContractId: 12, billingMode: 'Actual' as const };
    render(<Harness tasks={[
      { ...rows[0], ...contract, title: 'Работа первая' },
      { ...rows[1], ...contract, title: 'Другая операция' },
      { ...rows[0], ...contract, id: 3, title: 'Работа в счёте', billingInvoiceId: 87 },
      { ...rows[0], ...contract, id: 4, title: 'Работа учтена', clientBillingClassification: 'internal' },
      { ...rows[0], ...contract, id: 5, billingContractId: 13, title: 'Работа по другому договору' },
    ]} />);
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '12' } });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Работа' } });
    fireEvent.click(screen.getByRole('button', { name: 'Оставить подходящие из показанных (1)' }));
    expect(screen.getByRole('button', { name: 'Вернуть исходный выбор (5)' })).toBeTruthy();
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ids: [1], expectedUpdatedAtById: { '1': rows[0].updatedAt },
    })));
  });

  it('restores the original draft and versions after cancelling confirmation for a contract', async () => {
    const original = [
      { ...rows[0], billingContractId: 12, billingMode: 'Actual' as const },
      { ...rows[1], billingContractId: 13, billingMode: 'Actual' as const },
    ];
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.confirm.mockResolvedValueOnce(false);
    const { rerender } = render(<Harness tasks={original} />);
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Оставить только показанные задачи (1)' }));
    submit();
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const restore = screen.getByRole('button', { name: 'Вернуть исходный выбор (2)' });
    await waitFor(() => expect(restore).toHaveProperty('disabled', false));
    expect(mocks.bulk).not.toHaveBeenCalled();

    rerender(<Harness tasks={[{ ...original[0], updatedAt: '2026-10-25T00:00:00Z' }]} />);
    fireEvent.click(restore);
    expect(screen.getByText(/^Зафиксировано: 2\./)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ })).toHaveProperty('checked', true);
    submit();
    await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Изменить учёт выбранных задач (2)?' }));
    expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith({
      ids: [1, 2], billingClassification: 'internal', includeCompleted: false, allowContractClassification: true,
      expectedUpdatedAtById: { '1': rows[0].updatedAt, '2': null },
    });
    expect(screen.queryByRole('button', { name: /Вернуть исходный выбор/ })).toBeNull();
  });

  it('refuses conflicting versions of one selected task before opening or sending', () => {
    const conflicting = [rows[0], { ...rows[0], updatedAt: null as unknown as string }];
    render(<Harness tasks={conflicting} />);
    fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
    expect(screen.getByRole('alert').textContent).toMatch(/разные версии одной задачи/i);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.bulk).not.toHaveBeenCalled(); expect(mocks.settings).not.toHaveBeenCalled();
  });
  it('keeps the original selection if its proposed replacement has conflicting versions', async () => {
    const { rerender } = render(<Harness />); await open();
    rerender(<Harness tasks={[{ ...rows[0], id: 99 }, { ...rows[0], id: 99, updatedAt: null as unknown as string }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Новый выбор с текущей страницы' }));
    expect(await screen.findByText(/разные версии одной задачи/i)).toBeTruthy();
    expect(screen.getByText('#1 · Выбранная 1')).toBeTruthy();
    expect(screen.getByText('#2 · Выбранная 2')).toBeTruthy();
    expect(mocks.confirm).not.toHaveBeenCalled(); expect(mocks.bulk).not.toHaveBeenCalled();
  });
  it('sends one isolated bulk request, including explicit null/raw tokens and the completed opt-in', async () => {
    render(<Harness />); await open();
    fireEvent.change(screen.getByLabelText('Новый тип учёта выбранных задач'), { target: { value: 'billable' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/ }));
    submit(); await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
    expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith({ ids: [1, 2], billingClassification: 'billable', includeCompleted: true,
      expectedUpdatedAtById: { '1': '2026-10-24T01:02:03.1234567Z', '2': null } });
    expect(screen.getByRole('status').textContent).toContain('Изменено: 2');
  });
  it('filters the result to tasks requiring review without changing the operation or retry selection', async () => {
    const skipped = result([2], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ ...result([1]), requested: 2, skipped: 1,
      items: [...result([1]).items, ...skipped.items] });
    render(<Harness />);
    await open();
    submit();
    const filter = await screen.findByRole('checkbox', { name: 'Только задачи, требующие проверки (1)' });
    fireEvent.click(filter);
    const list = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));
    expect(list.queryByText('#1 · Выбранная 1')).toBeNull();
    expect(list.getByText('#2 · Выбранная 2')).toBeTruthy();
    expect(list.getByText('Договорной учёт не входит в эту операцию.')).toBeTruthy();
    expect(mocks.bulk).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }).hasAttribute('disabled')).toBe(false));
    submit();
    expect(await screen.findByText('Все задачи обработаны.')).toBeTruthy();
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Только задачи, требующие проверки (0)' }));
    expect(list.getAllByRole('listitem')).toHaveLength(2);
  });
  it('filters confirmed results by server reason and retries tasks whose fresh details allow it', async () => {
    const tasks = [...rows, { ...rows[0], id: 3, title: 'Выбранная 3' }];
    mocks.get.mockImplementation(async (id: number) => ({ ...tasks.find(task => task.id === id), updatedAt: '2026-10-25T12:00:00Z' }));
    const skipped = result([2], 'skipped');
    mocks.bulk.mockResolvedValueOnce({
      ...result([1]), requested: 3, skipped: 1, conflicted: 1,
      items: [...result([1]).items, { ...skipped.items[0], reason: 'paid' }, ...result([3], 'conflict').items],
    });
    render(<Harness tasks={tasks} />);
    await open();
    submit();
    const filter = await screen.findByRole('combobox', { name: /^Причина пропуска или конфликта/ });
    const list = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole('option', { name: 'Есть фактическая выплата. Учёт защищён. (1)' }));
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByRole('link', { name: 'Открыть задачу в новой вкладке' }).getAttribute('href')).toBe('/tasks/2');
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole('option', { name: /Задача изменилась.*\(1\)/ }));
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByText('#3 · Выбранная 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    expect(await screen.findByText('Готово к повтору после свежего чтения: 2.')).toBeTruthy();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2, 3]);
  });
  it('updates review reason groups after reading an invoice while keeping the selected filter and prior result', async () => {
    const tasks = [...rows, { ...rows[0], id: 3, title: 'Выбранная 3' }];
    const conflict = result([1, 2], 'conflict');
    const skipped = result([3], 'skipped');
    mocks.bulk.mockResolvedValueOnce({
      ...conflict, requested: 3, skipped: 1,
      items: [...conflict.items, { ...skipped.items[0], reason: 'paid' }],
    });
    mocks.get.mockImplementation(async (id: number) => ({
      ...tasks[id - 1], billingInvoiceId: id === 1 ? 87 : null, updatedAt: '2026-10-25T12:00:00Z',
    }));
    render(<Harness tasks={tasks} />);
    await open();
    submit();
    const filter = await screen.findByRole('combobox', { name: 'Причина пропуска или конфликта' });
    const review = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole('option', { name: /Задача изменилась.*\(2\)/ }));
    expect(review.getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    expect(await screen.findByText('По выбранной причине задач нет.')).toBeTruthy();
    expect(review.queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(filter);
    expect(screen.getByRole('option', { name: /Задача изменилась.*\(0\)/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Есть фактическая выплата. Учёт защищён. (1)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /^Есть связанный счёт.*\(1\)/ }));
    expect(review.getAllByRole('listitem')).toHaveLength(1);
    expect(review.getByText('#1 · Выбранная 1')).toBeTruthy();
    expect(review.getByText(/^Предыдущая попытка\. Задача изменилась/)).toBeTruthy();
    expect(review.getByRole('link', { name: 'Открыть связанный счёт в новой вкладке' }).getAttribute('href')).toBe('/invoices/87');
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });

  it('finds the exact task number or title in a mixed result without narrowing the operation', async () => {
    const tasks = [
      { ...rows[0], id: 12, title: 'Ознакомиться с делом' },
      { ...rows[1], id: 127, title: 'Подготовить документы', clientId: 4, clientCaseId: 5 },
    ];
    const skipped = result([12], 'skipped');
    mocks.bulk.mockResolvedValueOnce({
      ...result([127]), requested: 2, skipped: 1,
      items: [...result([127]).items, { ...skipped.items[0], reason: 'clientCaseRequired' }],
    });
    render(<Harness tasks={tasks} />);
    await open();
    const search = screen.getByRole('searchbox', { name: 'Найти задачу по номеру или названию' });
    fireEvent.change(screen.getByLabelText('Новый тип учёта выбранных задач'), { target: { value: 'billable' } });
    const list = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));

    fireEvent.change(search, { target: { value: ' #12 ' } });
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByText('#12 · Ознакомиться с делом')).toBeTruthy();
    expect(screen.getByText('Текущими фильтрами скрыто задач к отправке: 1.')).toBeTruthy();
    submit();
    expect(await list.findByText('Для платной задачи нужны клиент и дело.')).toBeTruthy();
    expect(list.getByRole('link', { name: 'Открыть задачу в новой вкладке' }).getAttribute('href')).toBe('/tasks/12');
    expect(mocks.bulk.mock.calls[0][0].ids).toEqual([12, 127]);

    fireEvent.change(search, { target: { value: ' ПОДГОТОВИТЬ ' } });
    expect(list.getByText('#127 · Подготовить документы')).toBeTruthy();
    expect(list.queryByRole('link')).toBeNull();
    fireEvent.change(search, { target: { value: '12345' } });
    expect(screen.getByText('По этому запросу задач нет.')).toBeTruthy();
    expect(list.queryByRole('listitem')).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    expect(list.getAllByRole('listitem')).toHaveLength(2);
  });
  it.each([
    ['2026-10-24T01:02:03.1234567Z', '/invoices/87', 'Открыть связанный счёт в новой вкладке'],
    ['2026-10-24T01:02:03.1234568Z', '/tasks/1', 'Проверить связанный счёт в задаче'],
    [null, '/tasks/1', 'Проверить связанный счёт в задаче'],
  ])('opens the appropriate card for an invoiced task at version %s', async (updatedAt, path, label) => {
    const skipped = result([1], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ ...skipped, items: [{ ...skipped.items[0], reason: 'invoiced', updatedAt }] });
    const tasks = [{ ...rows[0], billingInvoiceId: 87 }];
    const { rerender } = render(<Harness tasks={tasks} />);
    await open();
    submit();
    const link = await screen.findByRole('link', { name: label });
    expect(link.getAttribute('href')).toBe(path);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    rerender(<Harness tasks={tasks} scope="company2:page1" />);
    expect(screen.queryByRole('link', { name: label })).toBeNull();
  });
  it.each([87, null])('shows fresh billing details separately from the previous result (invoice %s)', async (invoiceId) => {
    const skipped = result([1], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ ...skipped, items: [{ ...skipped.items[0], reason: 'invoiced', updatedAt: rows[0].updatedAt }] });
    const updatedAt = '2026-10-24T03:04:05.1111111Z';
    const detachedAt = '2026-10-24T03:05:06.2222222Z';
    mocks.get.mockResolvedValueOnce({ ...rows[0], billingInvoiceId: invoiceId, updatedAt });
    render(<Harness tasks={[{ ...rows[0], billingInvoiceId: 19 }]} />);
    await open();
    submit();
    const linkLabel = 'Открыть связанный счёт в новой вкладке';
    expect((await screen.findByRole('link', { name: linkLabel })).getAttribute('href')).toBe('/invoices/19');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));

    await screen.findByText(`Готово к повтору после свежего чтения: ${invoiceId ? 0 : 1}.`);
    expect(screen.getByText(/^Предыдущая попытка\. Есть связанный счёт/)).toBeTruthy();
    if (invoiceId) {
      expect(screen.getByText(/^После обновления\. Есть связанный счёт/)).toBeTruthy();
      expect(screen.getByRole('link', { name: linkLabel }).getAttribute('href')).toBe('/invoices/87');
      expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
      expect(mocks.bulk).toHaveBeenCalledOnce();
      mocks.get.mockResolvedValueOnce({ ...rows[0], billingInvoiceId: null, updatedAt: detachedAt });
      fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
      await screen.findByText('Готово к повтору после свежего чтения: 1.');
    } else {
      expect(screen.getByText(/^После обновления\. Предварительно подходит/)).toBeTruthy();
      expect(screen.queryByRole('link', { name: /связанный счёт/ })).toBeNull();
    }
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].expectedUpdatedAtById).toEqual({ '1': invoiceId ? detachedAt : updatedAt });
  });

  it('excludes freshly invoiced tasks across the retry selection and keeps the invoice available after retry', async () => {
    const updatedAt = '2026-10-24T03:04:05.1111111Z';
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'skipped'));
    mocks.get.mockImplementation(async (id: number) => ({
      ...rows[id - 1], updatedAt, billingInvoiceId: id === 1 ? 87 : null,
    }));
    render(<Harness />);
    await open();
    submit();
    await screen.findByRole('status');
    const refresh = screen.getByRole('button', { name: 'Обновить оставшиеся задачи' });
    await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
    fireEvent.click(refresh);
    await screen.findByText('Готово к повтору после свежего чтения: 1.');
    const invoiceGroup = screen.getByRole('button', { name: 'Задачи со счётом вне повтора (1)' });
    fireEvent.click(invoiceGroup);
    expect(screen.queryByRole('checkbox', { name: /Включить в повтор задачу №1/ })).toBeNull();
    const invoiceLink = screen.getByRole('link', { name: 'Открыть связанный счёт в новой вкладке' });
    expect(invoiceLink.getAttribute('href')).toBe('/invoices/87');
    fireEvent.click(invoiceGroup);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '#2' } });
    expect(mocks.bulk).toHaveBeenCalledOnce();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0]).toMatchObject({ ids: [2], expectedUpdatedAtById: { '2': updatedAt } });

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await screen.findByText('Готово к повтору после свежего чтения: 0.');
    expect(screen.getByRole('link', { name: 'Открыть связанный счёт в новой вкладке' }).getAttribute('href')).toBe('/invoices/87');
  });

  it('narrows retry by the newly read contract without losing other rows from the result', async () => {
    const tasks = [
      { ...rows[0], billingContractId: 12, billingMode: 'Actual' as const },
      { ...rows[1], billingContractId: 12, billingMode: 'Actual' as const },
      { ...rows[0], id: 3, title: 'Выбранная 3', billingContractId: 14, billingMode: 'Actual' as const },
    ];
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    const updatedAt = '2026-10-25T12:00:00Z';
    mocks.get.mockImplementation(async (id: number) => ({
      ...tasks.find(task => task.id === id), id, updatedAt, billingContractId: id === 2 ? 13 : 12,
    }));
    const skipped = result([2, 3], 'skipped');
    mocks.bulk.mockResolvedValueOnce({
      ...result([1]), requested: 3, skipped: 2, items: [...result([1]).items, ...skipped.items],
    });
    render(<Harness tasks={tasks} />);
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit();
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 2.');

    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '13' } });
    expect(screen.getByText('Текущими фильтрами скрыто задач к отправке: 1.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Оставить для повтора только показанные задачи (1)' }));
    expect(screen.getByText('Готово к повтору после свежего чтения: 1.')).toBeTruthy();
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '' } });
    expect(screen.getByRole('checkbox', { name: 'Включить в повтор задачу №3: Выбранная 3' })).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('button', { name: 'Задачи к отправке (1)' }));
    const pending = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' }));
    expect(pending.getAllByRole('listitem')).toHaveLength(1);
    expect(pending.getByText('#2 · Выбранная 2')).toBeTruthy();
    expect(pending.queryByText('#3 · Выбранная 3')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Задачи к отправке (1)' }));
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0]).toMatchObject({ ids: [2], expectedUpdatedAtById: { '2': updatedAt } });
    expect(screen.getByText('#3 · Выбранная 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 0.');
    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Включить показанные задачи в повтор (1)' }));
    expect(screen.getByText('Готово к повтору после свежего чтения: 1.')).toBeTruthy();
    expect(mocks.bulk).toHaveBeenCalledTimes(2);
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(3));
    expect(mocks.bulk.mock.calls[2][0]).toMatchObject({ ids: [3], expectedUpdatedAtById: { '3': updatedAt } });
  });

  it.each([12, 14])('keeps the contract filter after refreshing a task now in contract %i', async newContractId => {
    const tasks = [
      { ...rows[0], billingContractId: 12, billingContractNumber: 'А-12' },
      { ...rows[1], billingContractId: 13, billingContractNumber: 'А-13' },
    ];
    const skipped = result([1, 2], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ ...skipped, items: skipped.items.map(item => ({ ...item, reason: 'contractual' as const })) });
    mocks.get.mockImplementation(async (id: number) => id === 1
      ? { ...tasks[0], billingContractId: newContractId, billingContractNumber: `А-${newContractId}` }
      : tasks[1]);

    render(<Harness tasks={tasks} />);
    await open();
    submit();
    await screen.findByText(/Пропущено: 2/);
    const filter = screen.getByLabelText('Фильтр по договору');
    fireEvent.change(filter, { target: { value: '12' } });
    expect(screen.getByText('#1 · Выбранная 1')).toBeTruthy();
    expect(screen.queryByText('#2 · Выбранная 2')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 0.');
    expect(screen.getByLabelText('Фильтр по договору')).toHaveProperty('value', '12');
    expect(screen.queryByText('#2 · Выбранная 2')).toBeNull();
    if (newContractId === 12) {
      expect(screen.getByText('#1 · Выбранная 1')).toBeTruthy();
    } else {
      expect(screen.queryByText('#1 · Выбранная 1')).toBeNull();
      expect(screen.getByText('В выбранной группе нет задач с текущими фильтрами.')).toBeTruthy();
    }

    fireEvent.change(screen.getByLabelText('Фильтр по договору'), { target: { value: '' } });
    expect(screen.getByText('#1 · Выбранная 1')).toBeTruthy();
    expect(screen.getByText('#2 · Выбранная 2')).toBeTruthy();
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });

  it.each([
    { fields: { status: 'cancelled' }, reason: 'Отменённая задача не изменяется.' },
    { fields: { contractorPaymentId: 32 }, reason: 'Выплата исполнителю или её расчёт требуют отдельной проверки. Учёт защищён.' },
    { fields: { status: 'done' }, reason: 'Завершённая задача не включена в выбранный режим.' },
  ])('keeps a refreshed blocked task out of retry and allows another read', async ({ fields, reason }) => {
    const updatedAt = '2026-10-25T12:00:00Z';
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.get.mockImplementation(async (id: number) => ({ ...rows[id - 1], ...(id === 1 ? fields : {}), updatedAt }));
    render(<Harness />);
    await open();
    submit();
    await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 1.');
    expect(screen.getByText(`После обновления. ${reason}`)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Включить в повтор задачу №1/ })).toBeNull();
    submit();
    await screen.findByText('Готово к повтору после свежего чтения: 0.');
    expect(mocks.bulk.mock.lastCall?.[0]).toMatchObject({ ids: [2], expectedUpdatedAtById: { '2': updatedAt } });
    expect(screen.getByText(`После обновления. ${reason}`)).toBeTruthy();

    mocks.get.mockResolvedValue({ ...rows[0], updatedAt: '2026-10-26T12:00:00Z' });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByRole('checkbox', { name: /Включить в повтор задачу №1/ });
    submit();
    await waitFor(() => expect(mocks.bulk.mock.lastCall?.[0]).toMatchObject({
      ids: [1], expectedUpdatedAtById: { '1': '2026-10-26T12:00:00Z' },
    }));
  });

  it('lets the operator leave a refreshed task for manual review without losing it from the result', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'skipped'));
    render(<Harness />);
    await open();
    submit();
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    const first = await screen.findByRole('checkbox', { name: 'Включить в повтор задачу №1: Выбранная 1' });
    const secondLabel = 'Включить в повтор задачу №2: Выбранная 2';
    fireEvent.click(screen.getByRole('checkbox', { name: secondLabel }));
    expect(screen.getByText('Готово к повтору после свежего чтения: 1.')).toBeTruthy();
    fireEvent.click(first);
    const retry = screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' });
    expect(retry.hasAttribute('disabled')).toBe(true);
    fireEvent.click(first);
    submit();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Изменено: 1'));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([1]);
    expect(screen.getByText('#2 · Выбранная 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    const second = await screen.findByRole('checkbox', { name: secondLabel }) as HTMLInputElement;
    expect(second.checked).toBe(false);
    fireEvent.click(second);
    submit();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Изменено: 2'));
    expect(mocks.bulk.mock.calls[2][0].ids).toEqual([2]);
  });
  it('keeps parameters and the frozen selection after cancelled confirmation, close/reopen and UI selection changes', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    const { rerender } = render(<Harness />); await open();
    fireEvent.change(screen.getByLabelText('Новый тип учёта выбранных задач'), { target: { value: 'billable' } });
    submit(); await waitFor(() => expect(screen.getByText('idle')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    rerender(<Harness tasks={[{ ...rows[0], id: 99, title: 'Новая строка' }]} />); await open();
    expect((screen.getByLabelText('Новый тип учёта выбранных задач', { selector: 'select' }) as HTMLSelectElement).value).toBe('billable');
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('Выбранная 2');
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0].ids).toEqual([1, 2]);
  });
  it('blocks duplicate clicks and closing while a response is pending', async () => {
    let resolve!: (value: ReturnType<typeof result>) => void;
    mocks.bulk.mockImplementation(() => new Promise((done) => { resolve = done; }));
    render(<Harness />); await open(); submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Ожидание операции…' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Закрыть' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolve(result([1, 2])));
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it('retries only the frozen failures after a fresh read and new confirmation, retaining earlier success', async () => {
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 1, unchanged: 0, skipped: 0, conflicted: 1,
      items: [result([1]).items[0], result([2], 'conflict').items[0]] }).mockResolvedValueOnce(result([2], 'unchanged'));
    render(<Harness />); await open(); submit();
    await screen.findByText(/Изменено: 1.*Конфликтов: 1/);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(2, { cache: 'no-store', signal: expect.any(AbortSignal) }); submit();
    await screen.findByText(/Изменено: 1.*Уже установлен нужный учёт: 1.*Конфликтов: 0/);
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [2], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' } });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });
  it.each([403, 409, 500])('preserves the operation on HTTP %i and never reports partial success', async (code) => {
    mocks.bulk.mockRejectedValueOnce(new Error(`HTTP ${code} - {"message":"Отказ операции"}`));
    render(<Harness />); await open(); submit(); await screen.findByText(/Выбор и параметры сохранены|Весь запрос отменён/);
    expect(mocks.applied).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('Результат пока не подтверждён (2).');
    expect(screen.getByLabelText('Построчный итог смены учёта').children).toHaveLength(2);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('treats a malformed HTTP 200 as unknown, retaining IDs until a fresh read', async () => {
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 2, skipped: 0 });
    render(<Harness />); await open(); submit(); await screen.findByText(/неподтверждённый итог/);
    expect(mocks.applied).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('Результат пока не подтверждён (2).');
    expect(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' })).toBeTruthy();
  });
  it.each([false, true])('checks already saved classifications after a lost response (all matched: %s)', async allMatched => {
    mocks.bulk.mockRejectedValueOnce(new Error('Ответ сервера не получен.'));
    mocks.get.mockImplementation(async (id: number) => ({
      ...rows[id - 1],
      clientBillingClassification: id === 1 || allMatched ? 'internal' : 'billable',
      updatedAt: '2026-10-24T03:04:05.1111111Z',
    }));
    render(<Harness />);
    await open();
    submit();
    await screen.findByText(/Перед повтором обновите сведения/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));

    const unchanged = allMatched ? 2 : 1;
    await screen.findByText(new RegExp(`Изменено: 0.*Уже установлен нужный учёт: ${unchanged}`));
    expect(mocks.applied).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ updated: 0, unchanged }));
    expect(screen.queryByRole('checkbox', { name: /Включить в повтор задачу №1/ })).toBeNull();
    expect(mocks.bulk).toHaveBeenCalledOnce();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    if (allMatched) {
      expect(screen.queryByRole('button', { name: 'Подтвердить повтор оставшихся' })).toBeNull();
    } else {
      expect(screen.getByRole('checkbox', { name: /Включить в повтор задачу №2/ })).toHaveProperty('checked', true);
      submit();
      await screen.findByText(/Изменено: 1.*Уже установлен нужный учёт: 1/);
      expect(mocks.bulk).toHaveBeenLastCalledWith(expect.objectContaining({
        ids: [2], expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' },
      }));
    }
  });

  it('replaces an old conflict with an unconfirmed outcome when the retry response is lost', async () => {
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 1, unchanged: 0, skipped: 0, conflicted: 1,
      items: [...result([1]).items, ...result([2], 'conflict').items] });
    mocks.bulk.mockRejectedValueOnce(new Error('Ответ сервера не получен.'));
    render(<Harness />);
    await open();
    submit();
    await screen.findByText(/Изменено: 1.*Конфликтов: 1/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', false));
    submit();
    await screen.findByText('Результат пока не подтверждён (1).');
    expect(screen.getByRole('status').textContent).toMatch(/Изменено: 1.*Конфликтов: 0/);
    const unresolved = within(screen.getByRole('list', { name: 'Построчный итог смены учёта' })).getByText(/Выбранная 2/).closest('li')!;
    expect(unresolved.textContent).toContain('Результат операции пока не подтверждён.');
    expect(unresolved.textContent).not.toContain('Задача изменилась');
    expect(mocks.applied).toHaveBeenCalledOnce();
  });
  it.each(['scope', 'permission', 'actor'])('rechecks %s after confirmation and never sends an outdated decision', async (change) => {
    let resolve!: (answer: boolean) => void;
    mocks.confirm.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(<Harness />); await open(); submit();
    rerender(<Harness scope={change === 'scope' ? 'company2:page2' : undefined} canEdit={change !== 'permission'} actor={change === 'actor' ? '8' : '7'} />);
    await act(async () => resolve(true)); expect(mocks.bulk).not.toHaveBeenCalled();
    if (change === 'actor') expect(screen.queryByText(/Выбранная 1/)).toBeNull();
  });
  it('retains the fixed result but does not refresh a new company/page after an old response', async () => {
    let resolve!: (value: ReturnType<typeof result>) => void;
    mocks.bulk.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(<Harness />); await open(); submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    rerender(<Harness scope="company2:page2" tasks={[{ ...rows[0], id: 99 }]} />);
    await act(async () => resolve(result([1, 2])));
    expect(mocks.applied).not.toHaveBeenCalled(); expect(screen.getByRole('status').textContent).toContain('Изменено: 2');
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).not.toContain('#99');
  });
  it('keeps refresh-required state on a failed fresh read and sends nothing automatically', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict')); mocks.get.mockRejectedValue(new Error('HTTP 403 - Forbidden'));
    render(<Harness />); await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Обновлены сведения 0 из 2/);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it('requires fresh task reads again if a second refresh fails while checking policy', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.get.mockImplementation(async (id: number) => {
      if (id === 1) throw new Error('HTTP 403 - Forbidden');
      return { ...rows[1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
    });
    render(<Harness />); await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    const refresh = screen.getByRole('button', { name: 'Обновить оставшиеся задачи' });
    fireEvent.click(refresh);
    await screen.findByText(/Готово к повтору после свежего чтения: 1/);

    mocks.settings.mockRejectedValueOnce(new Error('Настройка временно недоступна'));
    fireEvent.click(refresh);
    const retryPolicy = await screen.findByRole('button', { name: 'Повторить проверку настройки' });
    fireEvent.click(retryPolicy);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Повторить проверку настройки' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(mocks.get).toHaveBeenCalledTimes(2);

    fireEvent.click(refresh);
    await screen.findByText(/Готово к повтору после свежего чтения: 1/);
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', false);
    expect(mocks.get).toHaveBeenCalledTimes(4);
    expect(mocks.list).toHaveBeenLastCalledWith({ taskIds: [1, 2], status: 'all', page: 1, pageSize: 2 },
      { signal: expect.any(AbortSignal) });
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it('refreshes readable frozen rows even when another row disappears from the current page or returns 403', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict')).mockResolvedValueOnce(result([2]));
    mocks.get.mockImplementation(async (id: number) => {
      if (id === 1) throw new Error('HTTP 403 - Forbidden');
      return { ...rows[1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
    });
    const { rerender } = render(<Harness />); await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    rerender(<Harness tasks={[rows[1]]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 1/);
    expect(mocks.get.mock.calls.map(([id]) => id).sort()).toEqual([1, 2]);
    expect(screen.getByText(/Задача недоступна для свежего чтения/)).toBeTruthy();
    const failed = screen.getByRole('button', { name: 'Не удалось обновить (1)' });
    const ready = screen.getByRole('button', { name: 'Задачи к отправке (1)' });
    const list = screen.getByLabelText('Построчный итог смены учёта');
    fireEvent.click(failed);
    expect(failed.getAttribute('aria-pressed')).toBe('true');
    expect(list.textContent).toContain('#1');
    expect(list.textContent).not.toContain('#2');
    fireEvent.click(ready);
    expect(failed.getAttribute('aria-pressed')).toBe('false');
    expect(list.textContent).toContain('#2');
    expect(list.textContent).not.toContain('#1');
    fireEvent.click(ready);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    const confirmation = mocks.confirm.mock.lastCall?.[0];
    expect(confirmation.description).toContain('Останутся на проверку: 1.');
    const review = render(confirmation.content);
    const requestedTasks = within(review.getByRole('list', { name: 'Задачи в запросе смены учёта' }));
    expect(requestedTasks.getAllByRole('listitem').map(item => item.textContent)).toEqual(['№2 Выбранная 2']);
    review.unmount();
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2]);
    expect(mocks.bulk.mock.calls[1][0].expectedUpdatedAtById).toEqual({ '2': '2026-10-24T03:04:05.1111111Z' });
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('#1');
  });
  it('rejects a batch with duplicate IDs or tasks outside the frozen selection', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.list.mockResolvedValueOnce({ items: [rows[0], rows[0], { ...rows[1], id: 3 }], total: 3, page: 1, pageSize: 2 });
    render(<Harness />); await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Обновлены сведения 0 из 2/);
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it('retries over 50 frozen tasks with bounded reads and never resends successful or inaccessible rows', async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, title: `Задача ${index + 1}`,
      status: 'new', updatedAt: '2026-10-24T01:02:03.1234567Z' })) as TaskJournalItem[];
    const updated = many.slice(0, 5).map((task) => task.id);
    const remainingIds = many.slice(5).map((task) => task.id);
    mocks.bulk.mockResolvedValueOnce({ requested: 60, updated: 5, unchanged: 0, skipped: 0, conflicted: 55,
      items: [...result(updated).items, ...result(remainingIds, 'conflict').items] });
    mocks.get.mockImplementation(async (id: number) => {
      if (id === 6) throw new Error('HTTP 403 - Forbidden');
      return { ...many[id - 1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
    });
    render(<Harness tasks={many} />); await open(); submit();
    await screen.findByText(/Изменено: 5.*Конфликтов: 55/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 54/);
    expect(mocks.get).toHaveBeenCalledTimes(55);
    expect(mocks.list.mock.calls.map(([query]) => query.taskIds.length)).toEqual([25, 25, 5]);
    expect(mocks.get.mock.calls.map(([id]) => id).sort((a, b) => a - b)).toEqual(remainingIds);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    const retried = mocks.bulk.mock.calls[1][0];
    expect(retried.ids).toEqual(remainingIds.filter((id) => id !== 6));
    expect(Object.keys(retried.expectedUpdatedAtById)).toHaveLength(54);
    expect(retried.expectedUpdatedAtById['7']).toBe('2026-10-24T03:04:05.1111111Z');
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('#6');
  });
  it('stops starting reads after a server failure and retries only confirmed remaining tasks', async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, title: `Задача ${index + 1}`,
      status: 'new', updatedAt: '2026-10-24T01:02:03.1234567Z' })) as TaskJournalItem[];
    const completedIds = many.slice(0, 5).map((task) => task.id);
    const conflictIds = many.slice(5).map((task) => task.id);
    mocks.bulk.mockResolvedValueOnce({ requested: 60, updated: 5, unchanged: 0, skipped: 0, conflicted: 55,
      items: [...result(completedIds).items, ...result(conflictIds, 'conflict').items] });
    mocks.get.mockImplementation(async (id: number) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (id === 31) throw new Error('HTTP 503 - Unavailable');
      return { ...many[id - 1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
    });
    render(<Harness tasks={many} />); await open(); submit();
    await screen.findByText(/Изменено: 5.*Конфликтов: 55/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 25/);
    expect(mocks.list.mock.calls.map(([query]) => query.taskIds)).toEqual([conflictIds.slice(0, 25), conflictIds.slice(25, 50)]);
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('Свежие сведения не получены');
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual(conflictIds.slice(0, 25));
    await screen.findByText(/Перед повтором оставшихся 30 задач/);
    mocks.get.mockImplementation(async (id: number) => ({ ...many[id - 1], updatedAt: '2026-10-24T04:04:05.1111111Z' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(3));
    const finalIds = mocks.bulk.mock.calls[2][0].ids as number[];
    expect(finalIds).toEqual(conflictIds.slice(25));
    expect(finalIds).not.toContain(1); expect(finalIds).not.toContain(7);
    expect(mocks.bulk.mock.calls[2][0].expectedUpdatedAtById['31']).toBe('2026-10-24T04:04:05.1111111Z');
  });

  it('starts another refresh with unread tasks after a repeatedly failing batch', async () => {
    const many = Array.from({ length: 55 }, (_, index) => ({ ...rows[0], id: index + 1, title: `Задача ${index + 1}` }));
    const ids = many.map(task => task.id);
    const freshVersion = '2026-10-25T00:00:00.1234567Z';
    mocks.bulk.mockResolvedValueOnce(result(ids, 'conflict'));
    mocks.list.mockImplementation(async ({ taskIds, pageSize }: { taskIds: number[]; pageSize: number }) => {
      if (taskIds.includes(1)) throw new Error('HTTP 503 - Unavailable');
      return { items: taskIds.map(id => ({ ...many[id - 1], updatedAt: freshVersion })),
        total: taskIds.length, page: 1, pageSize };
    });

    render(<Harness tasks={many} />); await open(); submit();
    await screen.findByText(/Конфликтов: 55/);
    const refresh = screen.getByRole('button', { name: 'Обновить оставшиеся задачи' });
    fireEvent.click(refresh);
    await screen.findByText(/Обновлены сведения 0 из 55/);
    expect(mocks.list.mock.calls.map(([query]) => query.taskIds)).toEqual([ids.slice(0, 25)]);
    expect(mocks.bulk).toHaveBeenCalledOnce();

    fireEvent.click(refresh);
    await screen.findByText(/Готово к повтору после свежего чтения: 30/);
    expect(mocks.list.mock.calls.map(([query]) => query.taskIds)).toEqual([
      ids.slice(0, 25), ids.slice(25, 50), ids.slice(50), ids.slice(0, 25),
    ]);
    expect(mocks.bulk).toHaveBeenCalledOnce();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0]).toMatchObject({ ids: ids.slice(25),
      expectedUpdatedAtById: Object.fromEntries(ids.slice(25).map(id => [id, freshVersion])) });
    expect(await screen.findByText(/Перед повтором оставшихся 25 задач/)).toBeTruthy();
  });
  it('requires explicit confirmation before replacing the fixed operation with a new selection', async () => {
    const { rerender } = render(<Harness />); await open();
    rerender(<Harness tasks={[{ ...rows[0], id: 99, title: 'Новая строка' }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Новый выбор с текущей страницы' }));
    await screen.findByText('#99 · Новая строка');
    expect(screen.queryByText('#2 · Выбранная 2')).toBeNull();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Заменить зафиксированный выбор?' }));
    expect(mocks.bulk).not.toHaveBeenCalled();
  });
  it('waits for a fresh policy before enabling submission and never opts in automatically', async () => {
    let resolve!: (value: { contractTaskBillingMode: string }) => void;
    mocks.settings.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    render(<Harness />); fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
    const contract = screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement;
    expect(contract.checked).toBe(false); expect(contract.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.bulk).not.toHaveBeenCalled();
    await act(async () => resolve({ contractTaskBillingMode: 'allowFutureClassification' }));
    expect(contract.checked).toBe(false); expect(contract.disabled).toBe(false);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0]).not.toHaveProperty('allowContractClassification');
  });
  it('sends contract permission only after an explicit checkbox and confirms preservation', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0]).toMatchObject({ ids: [1, 2], allowContractClassification: true });
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('договор, его сумма и способ расчёта сохраняются') }));
    expect(mocks.settings).toHaveBeenCalledTimes(2);
  });
  it.each([undefined, null, 'unknown', 'AllowFutureClassification'])('does not enable contractual tasks for mode %s', async mode => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: mode });
    render(<Harness />); await open();
    const contract = screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement;
    expect(contract.disabled).toBe(true); expect(contract.checked).toBe(false);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0]).not.toHaveProperty('allowContractClassification');
  });
  it('fails closed on a settings read error and retries that read without sending task writes', async () => {
    mocks.settings.mockRejectedValueOnce(new Error('Нет сети'));
    render(<Harness />); await open();
    expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.bulk).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку настройки' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.bulk).not.toHaveBeenCalled();
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
  });
  it('rechecks revoked policy after confirmation without POST or changing the frozen choice', async () => {
    mocks.settings.mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' }).mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit(); await screen.findByText(/Запрос не отправлен; выбор и параметры сохранены/);
    expect(mocks.bulk).not.toHaveBeenCalled();
    expect(mocks.settings).toHaveBeenNthCalledWith(2, { fresh: true, signal: expect.any(AbortSignal) });
    expect((screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText('Построчный итог смены учёта').children).toHaveLength(2);
  });
  it.each(['actor', 'scope', 'permission'])('ignores a settings response after an intervening %s change, including return to the original authority', async change => {
    let resolve!: (value: { contractTaskBillingMode: string }) => void;
    mocks.settings.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(<Harness />); fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
    rerender(<Harness actor={change === 'actor' ? '8' : '7'} scope={change === 'scope' ? 'elsewhere' : undefined} canEdit={change !== 'permission'} />);
    rerender(<Harness />);
    await waitFor(() => expect(mocks.settings).toHaveBeenCalledTimes(2));
    await act(async () => resolve({ contractTaskBillingMode: 'allowFutureClassification' }));
    expect((screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement).disabled).toBe(true);
    expect(mocks.bulk).not.toHaveBeenCalled();
  });
  it('reloads policy for an explicitly replaced selection and discards the older pending response', async () => {
    let resolve!: (value: { contractTaskBillingMode: string }) => void;
    mocks.settings.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(<Harness />); fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
    rerender(<Harness tasks={[{ ...rows[0], id: 99 }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Новый выбор с текущей страницы' }));
    await screen.findByText('#99 · Выбранная 1');
    await waitFor(() => expect(mocks.settings).toHaveBeenCalledTimes(2));
    await act(async () => resolve({ contractTaskBillingMode: 'allowFutureClassification' }));
    expect((screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement).disabled).toBe(true);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0].ids).toEqual([99]);
    expect(mocks.bulk.mock.calls[0][0]).not.toHaveProperty('allowContractClassification');
  });
  it('keeps contract parameters fixed on retry and never resends a successful row after policy revocation', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 1, unchanged: 0, skipped: 0, conflicted: 1,
      items: [result([1]).items[0], result([2], 'conflict').items[0]] }).mockResolvedValueOnce(result([2]));
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit(); await screen.findByText(/Изменено: 1.*Конфликтов: 1/);
    expect((screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement).disabled).toBe(true);
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Повтор не отправлен; параметры сохранены/);
    expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.bulk).toHaveBeenCalledOnce();
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(2, { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [2], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' }, allowContractClassification: true });
  });

  it('continues with freshly confirmed non-contract tasks after contract policy is revoked', async () => {
    const tasks = [
      ...rows,
      { ...rows[0], id: 3, billingContractId: 12, billingMode: 'Actual' as const },
      { ...rows[0], id: 4 },
    ];
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce({
      requested: 4, updated: 1, unchanged: 0, skipped: 0, conflicted: 3,
      items: [...result([1]).items, ...result([2, 3, 4], 'conflict').items],
    });
    mocks.get.mockImplementation(async (id: number) => ({
      ...tasks.find(task => task.id === id),
      ...(id === 4 ? { billingContractId: 15, billingMode: 'Actual' } : {}),
      updatedAt: '2026-10-24T03:04:05.1111111Z',
    }));
    render(<Harness tasks={tasks} />);
    await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit();
    await screen.findByText(/Изменено: 1.*Конфликтов: 3/);

    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Повтор не отправлен; параметры сохранены/);
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить без договорных задач' }));
    await screen.findByText('Готово к повтору после свежего чтения: 1.');
    expect(screen.getByText('Договорных задач оставлено для отдельной сверки: 2.')).toBeTruthy();
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskIds: [2, 3, 4] }), expect.anything());
    expect(mocks.bulk).toHaveBeenCalledTimes(1);

    submit();
    await screen.findByText(/Изменено: 2.*Конфликтов: 2/);
    expect(mocks.bulk).toHaveBeenCalledTimes(2);
    expect(mocks.bulk.mock.lastCall?.[0]).toEqual({
      ids: [2], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { 2: '2026-10-24T03:04:05.1111111Z' },
    });
    expect(screen.getByText('Договорных задач оставлено для отдельной сверки: 2.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
  });

  it('does not POST when the post-confirmation policy read fails', async () => {
    mocks.settings.mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' }).mockRejectedValueOnce(new Error('HTTP 503 - Нет связи'));
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit(); await screen.findByText(/Нет связи/);
    expect(mocks.bulk).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('resets the contract checkbox only for an explicitly confirmed replacement and reloads its policy', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    const { rerender } = render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    rerender(<Harness tasks={[{ ...rows[0], id: 99 }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Новый выбор с текущей страницы' }));
    await screen.findByText('#99 · Выбранная 1');
    await waitFor(() => expect(mocks.settings).toHaveBeenCalledTimes(2));
    expect((screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement).checked).toBe(false);
    expect(mocks.bulk).not.toHaveBeenCalled();
  });

  it('allows explicitly removing a revoked contract opt-in before any attempted POST and requires a new confirmation', async () => {
    mocks.settings.mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' }).mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
    render(<Harness />); await open();
    const contract = screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }) as HTMLInputElement;
    fireEvent.click(contract); submit(); await screen.findByText(/Запрос не отправлен; выбор и параметры сохранены/);
    expect(contract.checked).toBe(true); expect(contract.disabled).toBe(false); expect(mocks.bulk).not.toHaveBeenCalled();
    fireEvent.click(contract);
    expect(contract.checked).toBe(false); expect(contract.disabled).toBe(true); expect(mocks.bulk).not.toHaveBeenCalled();
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
    expect(mocks.bulk.mock.calls[0][0]).not.toHaveProperty('allowContractClassification');
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });
  it('does not clear an already loaded policy when begin is repeated for the same open draft', async () => {
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть учёт' }));
    expect(mocks.settings).toHaveBeenCalledOnce();
    expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(false);
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledOnce());
  });

  it('cancels a pending batch when the scope changes and requires another read on return', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.list.mockImplementationOnce((_query, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const { rerender } = render(<Harness />);
    await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledOnce());
    const signal = mocks.list.mock.lastCall?.[1].signal;
    rerender(<Harness scope="company2:page1" />);
    expect(signal.aborted).toBe(true);
    rerender(<Harness />);
    await screen.findByText('idle');
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(screen.queryByText(/Не удалось обновить сведения/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 2.');
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it.each(['scope', 'permission', 'actor'])('invalidates already refreshed versions after a %s change', async change => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    const { rerender } = render(<Harness />);
    await open(); submit(); await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 2.');
    rerender(<Harness scope={change === 'scope' ? 'company2:page1' : undefined}
      canEdit={change !== 'permission'} actor={change === 'actor' ? '8' : '7'} />);
    rerender(<Harness />);
    expect(screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(screen.queryByText('Готово к повтору после свежего чтения: 2.')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Конфликтов: 2');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText('Готово к повтору после свежего чтения: 2.');
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });

});
