import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskJournalBulkUpdatePayload, TaskJournalItem } from '../../utils/taskJournalStore';
import { useTaskBulkBilling } from './useTaskBulkBilling';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), bulk: vi.fn(), preview: vi.fn(), get: vi.fn(), invoice: vi.fn(), settings: vi.fn(), applied: vi.fn() }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../../services/api', () => ({ apiService: { bulkUpdateTaskJournalItems: mocks.bulk, previewTaskBilling: mocks.preview, getTaskJournalItem: mocks.get, getInvoice: mocks.invoice, getTaskJournalSettings: mocks.settings } }));
const rows = [1, 2].map((id) => ({ id, title: `Выбранная ${id}`, status: 'new', updatedAt: id === 1 ? '2026-10-24T01:02:03.1234567Z' : null })) as TaskJournalItem[];
function Harness({ tasks = rows, scope = 'company1:page1', actor = '7', canEdit = true, canViewInvoices = false, loading = false, requirePreview = false }) {
  const action = useTaskBulkBilling({ tasks, scopeKey: scope, scopeLabel: scope, identityKey: actor, canEdit,
    invoiceAccessKey: canViewInvoices ? actor : null, loading, requirePreview, onApplied: mocks.applied });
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
  mocks.preview.mockReset();
  mocks.invoice.mockReset();
  mocks.settings.mockReset(); mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
  mocks.bulk.mockImplementation(async (payload: TaskJournalBulkUpdatePayload) => result(payload.ids));
  mocks.get.mockImplementation(async (id: number) => ({ ...rows.find((task) => task.id === id), id, updatedAt: '2026-10-24T03:04:05.1111111Z' }));
});

describe('shared safe bulk billing dialog', () => {
  it('keeps the inspected selection after the visible list changes and writes neither invoiced nor paid rows', async () => {
    const billable = { ...rows[0], id: 31 };
    const invoiced = { ...rows[0], id: 32, billingInvoiceId: 700 };
    const paid = { ...rows[0], id: 33, contractorPaymentId: 801 };
    const newlyVisible = { ...rows[0], id: 34 };
    const view = render(<Harness tasks={[billable, invoiced, paid]} requirePreview />);
    mocks.preview.mockResolvedValueOnce({ requested: 3, items: [
      { id: paid.id, outcome: 'skipped', reason: 'paid' },
      { id: billable.id, outcome: 'eligible' },
      { id: invoiced.id, outcome: 'skipped', reason: 'invoiced' },
    ] });
    mocks.bulk.mockResolvedValueOnce(result([billable.id]));
    const button = (name: string) => screen.getByRole('button', { name });
    fireEvent.click(button('Открыть учёт'));
    await waitFor(() => expect(button('Проверить без изменения')).toHaveProperty('disabled', false));
    expect(button('Изменить учёт')).toHaveProperty('disabled', true);
    fireEvent.click(button('Проверить без изменения'));
    await waitFor(() => expect(button('Изменить учёт')).toHaveProperty('disabled', false));
    expect(mocks.preview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: [31, 32, 33] }), expect.any(AbortSignal));
    expect(mocks.bulk).not.toHaveBeenCalled();

    // The table is refreshed in the same authorized scope while the operator
    // reads the result. Its new rows must not expand the confirmed selection.
    view.rerender(<Harness tasks={[newlyVisible]} requirePreview />);
    fireEvent.click(button('Изменить учёт'));
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledExactlyOnceWith({
      ids: [31], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { '31': billable.updatedAt },
    }));
    await waitFor(() => expect(mocks.applied).toHaveBeenCalledOnce());
  });

  it('explains fresh server restrictions before applying and clears the preview when parameters change', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.preview.mockResolvedValue({ requested: 2, items: [
      { id: 1, outcome: 'eligible', updatedAt: rows[0].updatedAt },
      { id: 2, outcome: 'skipped', reason: 'contractual', contractBlock: 'reviewRequired' },
    ] });
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить без изменения' }));
    expect(await screen.findByText(/Проверено 2\. Можно изменить 1\..*С ограничениями 1\./u)).toBeTruthy();
    expect(screen.getByText('Перед сменой учёта нужна отдельная проверка договора и его связи с задачей.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Открыть задачу' }).getAttribute('href')).toBe('/tasks/2');
    expect(screen.queryByRole('button', { name: 'Открыть сверку по клиенту' })).toBeNull();
    expect(mocks.preview).toHaveBeenCalledExactlyOnceWith({ ids: [1, 2], billingClassification: 'internal', includeCompleted: false, allowContractClassification: true,
      expectedUpdatedAtById: { '1': rows[0].updatedAt, '2': null } }, expect.any(AbortSignal));
    expect(mocks.confirm).not.toHaveBeenCalled(); expect(mocks.bulk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/u }));
    expect(screen.queryByText(/Проверено 2\./u)).toBeNull();

    mocks.preview.mockResolvedValueOnce(result([1, 2]));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить без изменения' }));
    expect(await screen.findByText('Сервер вернул неполную предварительную проверку.')).toBeTruthy();
    expect(mocks.bulk).not.toHaveBeenCalled();
  });

  it('discards a preview whose original page was changed during the read', async () => {
    let finish!: (value: unknown) => void;
    mocks.preview.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { rerender } = render(<Harness />); await open();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить без изменения' }));
    const signal = mocks.preview.mock.calls[0][1] as AbortSignal;
    rerender(<Harness scope="company1:page2" />);
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ requested: 2, items: rows.map(({ id, updatedAt }) => ({ id, outcome: 'eligible', updatedAt })) }));
    expect(screen.queryByText(/Проверено 2\./u)).toBeNull();
    expect(mocks.bulk).not.toHaveBeenCalled();
  });

  it('offers a fresh read after a preview detects a changed row, before any write', async () => {
    mocks.preview.mockResolvedValue({ requested: 1, items: [result([1], 'conflict').items[0]] });
    render(<Harness tasks={[rows[0]]} />); await open();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить без изменения' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить выбранные задачи' }));
    expect(await screen.findByText(/Готово к отправке после обновления: 1/u)).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(1, { cache: 'no-store' });
    expect(screen.queryByText(/Проверено 1\./u)).toBeNull();
    expect(mocks.bulk).not.toHaveBeenCalled();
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
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(2, { cache: 'no-store' }); submit();
    await screen.findByText(/Изменено: 1.*Уже установлен нужный учёт: 1.*Конфликтов: 0/);
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [2], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' } });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });
  it('includes skipped contractual tasks only after a fresh read and a separately confirmed retry', async () => {
    const contractual = { ...rows[1], billingContractId: 301, billingMode: 'Fixed' as const };
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 1, unchanged: 0, skipped: 1, conflicted: 0,
      items: [result([1]).items[0], result([2], 'skipped').items[0]] });
    mocks.get.mockResolvedValueOnce({ ...contractual, updatedAt: '2026-10-24T03:04:05.1111111Z' });
    render(<Harness tasks={[rows[0], contractual]} />); await open(); submit();
    await screen.findByText(/Изменено: 1.*Пропущено: 1/);
    fireEvent.click(screen.getByRole('button', { name: 'Включить договорные задачи и обновить' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(2, { cache: 'no-store' });
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    submit();
    await screen.findByText(/Изменено: 2.*Пропущено: 0/);
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [2], billingClassification: 'internal', includeCompleted: false,
      allowContractClassification: true, expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' } });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });
  it('checks for policy revocation before refreshing a contractual retry', async () => {
    mocks.settings.mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' })
      .mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce(result([2], 'skipped'));
    const contractual = { ...rows[1], billingContractId: 301, billingMode: 'Fixed' as const };
    render(<Harness tasks={[contractual]} />); await open(); submit();
    await screen.findByText(/Пропущено: 1/);
    fireEvent.click(screen.getByRole('button', { name: 'Включить договорные задачи и обновить' }));
    expect(await screen.findByText(/Включение договорных задач отключено в настройках. Повтор не отправлен/)).toBeTruthy();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('only shows the current invoice number after the finance API confirms access', async () => {
    const tasks = [{ ...rows[0], billingInvoiceId: 17, billingInvoiceNumber: 'STALE-INVOICE' }];
    const { rerender } = render(<Harness tasks={tasks} canViewInvoices />); await open();
    expect(mocks.invoice).not.toHaveBeenCalled();
    expect(screen.queryByText(/STALE-INVOICE/)).toBeNull();
    mocks.get.mockResolvedValueOnce({ ...rows[0], billingInvoiceId: 87 });
    mocks.invoice.mockResolvedValueOnce({ id: 87, number: 'TEST-1980' });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить связанный счёт' }));
    const link = await screen.findByRole('link', { name: 'Открыть счёт №TEST-1980' });
    expect(link.getAttribute('href')).toBe('/invoices/87');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(mocks.invoice).toHaveBeenCalledExactlyOnceWith(87, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(mocks.bulk).not.toHaveBeenCalled();
    rerender(<Harness tasks={tasks} />);
    expect(screen.queryByRole('link', { name: /Открыть счёт/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Проверить связанный счёт' })).toBeNull();
  });
  it.each([403, 404])('keeps invoice details hidden after a finance API response %i', async (code) => {
    const tasks = [{ ...rows[0], billingInvoiceId: 87, billingInvoiceNumber: 'PRIVATE' }];
    mocks.get.mockResolvedValueOnce(tasks[0]);
    mocks.invoice.mockRejectedValueOnce(new Error(`HTTP ${code} - PRIVATE`));
    render(<Harness tasks={tasks} canViewInvoices />); await open();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить связанный счёт' }));
    expect(await screen.findByText(/Нет доступа к связанному счёту или он недоступен/)).toBeTruthy();
    expect(screen.queryByText(/PRIVATE/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Открыть счёт/ })).toBeNull();
  });
  it('drops a late invoice lookup when the company or page changes', async () => {
    const tasks = [{ ...rows[0], billingInvoiceId: 87 }];
    const { rerender } = render(<Harness tasks={tasks} canViewInvoices />); await open();
    mocks.get.mockResolvedValueOnce(tasks[0]);
    let resolve!: (value: { id: number; number: string }) => void;
    mocks.invoice.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить связанный счёт' }));
    await waitFor(() => expect(mocks.invoice).toHaveBeenCalledOnce());
    const signal = mocks.invoice.mock.calls[0][1].signal as AbortSignal;
    rerender(<Harness tasks={tasks} canViewInvoices scope="company2:page1" />);
    expect(signal.aborted).toBe(true);
    await act(async () => resolve({ id: 87, number: 'STALE-AFTER-SCOPE' }));
    expect(screen.queryByText(/STALE-AFTER-SCOPE/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Открыть счёт/ })).toBeNull();
  });
  it('excludes a freshly confirmed invoice from retry and keeps the protected task visible after partial success', async () => {
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.get.mockImplementation(async (id: number) => ({
      ...rows[id - 1], billingInvoiceId: id === 1 ? 87 : null, updatedAt: '2026-10-24T03:04:05.1111111Z',
    }));
    render(<Harness />); await open(); submit();
    await screen.findByText(/Конфликтов: 2/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Со счётом, вне повтора: 1/);
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2]);
    const list = screen.getByLabelText('Построчный итог смены учёта');
    expect(within(list).getByText('#1 · Выбранная 1')).toBeTruthy();
    expect(within(list).getByText(/Есть связанный счёт/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('allows a newly unlinked task to rejoin the original retry after another fresh read', async () => {
    const invoiceSkip = result([1], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ ...invoiceSkip, items: [{ ...invoiceSkip.items[0], reason: 'invoiced' }] });
    mocks.get.mockResolvedValueOnce({ ...rows[0], billingInvoiceId: 87 })
      .mockResolvedValueOnce({ ...rows[0], billingInvoiceId: null, updatedAt: '2026-10-24T04:04:05.1111111Z' });
    render(<Harness tasks={[rows[0]]} />); await open(); submit();
    await screen.findByText(/Пропущено: 1/);
    const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    refresh();
    await screen.findByText(/Со счётом, вне повтора: 1/);
    refresh();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Со счётом, вне повтора/)).toBeNull();
    submit();
    await screen.findByText(/Изменено: 1/);
    expect(mocks.bulk.mock.calls[1][0].expectedUpdatedAtById).toEqual({ 1: '2026-10-24T04:04:05.1111111Z' });
  });
  it('keeps current task restrictions and past server-only denials out of the same retry', async () => {
    const tasks = Array.from({ length: 6 }, (_, index) => ({ ...rows[0], id: index + 1, title: `Строка ${index + 1}` }));
    const rejected = result([3, 4], 'skipped');
    mocks.bulk.mockResolvedValueOnce({ requested: 6, updated: 0, unchanged: 0, skipped: 2, conflicted: 4,
      items: [...result([1, 2, 5, 6], 'conflict').items, { ...rejected.items[0], reason: 'paid' }, { ...rejected.items[1], reason: 'forbidden' }] });
    const fresh = [
      { ...tasks[0], status: 'cancelled' }, { ...tasks[1], contractorPaymentId: 87 }, tasks[2], tasks[3],
      { ...tasks[4], status: 'done' }, tasks[5],
    ];
    mocks.get.mockImplementation(async (id: number) => ({ ...fresh[id - 1], updatedAt: '2026-10-24T04:04:05.1111111Z' }));
    render(<Harness tasks={tasks} />); await open(); submit();
    await screen.findByText(/Пропущено: 2.*Конфликтов: 4/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 1\./);
    const results = within(screen.getByLabelText('Построчный итог смены учёта'));
    expect(results.getByText(/Отменённая задача/)).toBeTruthy();
    expect(results.getByText(/Выплата исполнителю или её расчёт/)).toBeTruthy();
    expect(results.getByText(/Есть фактическая выплата/)).toBeTruthy();
    expect(results.getByText(/Недостаточно прав на изменение задачи/)).toBeTruthy();
    expect(results.getByText(/Завершённая задача не включена/)).toBeTruthy();
    submit();
    await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([6]);
    expect(mocks.bulk.mock.calls[1][0].expectedUpdatedAtById).toEqual({ 6: '2026-10-24T04:04:05.1111111Z' });
    await screen.findByText(/Другие ограничения, вне повтора: 5\./);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('lets the user explicitly add a completed contract task to the original retry in two steps', async () => {
    const task = { ...rows[0], status: 'done' as const, billingContractId: 301, billingMode: 'Fixed' as const };
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce(result([1], 'skipped'));
    mocks.get.mockResolvedValue(task);
    render(<Harness tasks={[task]} />); await open(); submit();
    await screen.findByText(/Пропущено: 1/);
    fireEvent.click(screen.getByRole('button', { name: 'Включить договорные задачи и обновить' }));
    const includeCompleted = await screen.findByRole('button', { name: 'Включить завершённые задачи и обновить' });
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(includeCompleted);
    await screen.findByText(/Готово к повтору после свежего чтения: 1\./);
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    expect(mocks.get.mock.calls.map(([id]) => id)).toEqual([1, 1]);
    submit();
    await screen.findByText(/Изменено: 1/);
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [1], billingClassification: 'internal', includeCompleted: true,
      allowContractClassification: true, expectedUpdatedAtById: { 1: task.updatedAt } });
  });
  it('enables both options before submission without sending a write', async () => {
    const task = { ...rows[0], status: 'done' as const, billingContractId: 301, billingMode: 'Fixed' as const };
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    render(<Harness tasks={[task]} />); await open();
    fireEvent.click(screen.getByRole('button', { name: 'Включить договорные и завершённые задачи' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Также включить выбранные завершённые/ }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Также включить договорные/ }).checked).toBe(true);
    expect(mocks.bulk).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    submit();
    await screen.findByText(/Изменено: 1/);
    expect(mocks.bulk.mock.calls[0][0]).toMatchObject({ ids: [1], includeCompleted: true, allowContractClassification: true });
  });
  it('refreshes the same 16 skipped tasks once and excludes confirmed financial links before retry', async () => {
    const ids = Array.from({ length: 16 }, (_, index) => index + 1);
    const tasks = ids.map((id): TaskJournalItem => ({ ...rows[0], id, title: `Задача ${id}`,
      status: id % 2 === 0 ? 'done' : 'new', billingContractId: 301, billingMode: 'Fixed' }));
    const eligible = ids.slice(2);
    const updatedAt = '2026-10-24T07:20:05.4567890Z';
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce(result(ids, 'skipped')).mockResolvedValueOnce(result(eligible));
    mocks.get.mockImplementation(async (id: number) => ({ ...tasks[id - 1], updatedAt, billingInvoiceId: id === 1 ? 901 : null,
      contractorPaymentId: id === 2 ? 902 : null }));
    render(<Harness tasks={tasks} />); await open(); submit();
    await screen.findByText(/Пропущено: 16/);
    fireEvent.click(screen.getByRole('button', { name: 'Включить договорные и завершённые задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 14\./);
    expect(mocks.get.mock.calls.map(([id]) => id).sort((left, right) => left - right)).toEqual(ids);
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Со счётом, вне повтора: 1.')).toBeTruthy();
    submit();
    await screen.findByText(/Изменено: 14.*Пропущено: 2/);
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: eligible, billingClassification: 'internal', includeCompleted: true,
      allowContractClassification: true, expectedUpdatedAtById: Object.fromEntries(eligible.map((id) => [id, updatedAt])) });
  });
  it.each([
    ['notIncluded', 'Договорные задачи не были включены в эту попытку.'],
    ['policyDisabled', 'Настройка администратора запретила смену учёта договорных задач.'],
  ])('shows the server explanation for a contractual skip with %s', async (contractBlock, message) => {
    const task = { ...rows[0], billingContractId: 301, billingMode: 'Fixed' as const };
    const outcome = result([1], 'skipped');
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce({ ...outcome, items: outcome.items.map((row) => ({ ...row, contractBlock })) });
    render(<Harness tasks={[task]} />); await open();
    if (contractBlock === 'policyDisabled') fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные/ }));
    submit();
    expect(await screen.findByText(message)).toBeTruthy();
  });
  it.each([['Fixed', 1], [null, 0]] as const)('keeps the server contract review after rereading a task with mode %s', async (billingMode, readyCount) => {
    const task = { ...rows[0], billingContractId: 301, billingMode: 'Fixed' as const };
    const outcome = result([1], 'skipped');
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce({ ...outcome, items: outcome.items.map((row) => ({ ...row, contractBlock: 'reviewRequired' })) });
    mocks.get.mockResolvedValue({ ...task, billingMode });
    render(<Harness tasks={[task]} />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные/ }));
    submit();
    const message = 'Перед сменой учёта нужна отдельная проверка договора и его связи с задачей.';
    expect(await screen.findByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(`Готово к повтору после свежего чтения: ${readyCount}. Сервер повторно проверит каждую задачу.`);
    expect(screen.getByText(message)).toBeTruthy();
    expect(mocks.bulk).toHaveBeenCalledOnce();
  });
  it('lets a confirmed retry continue with other tasks after contract permission is revoked', async () => {
    const contract = { ...rows[0], billingContractId: 301, billingMode: 'Actual' as const };
    const tasks = [contract, rows[1]];
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    mocks.bulk.mockResolvedValueOnce(result([1, 2], 'conflict'));
    mocks.get.mockImplementation(async (id: number) => ({ ...tasks[id - 1], updatedAt: '2026-10-24T04:04:05.1111111Z' }));
    render(<Harness tasks={tasks} />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit();
    await screen.findByText(/Конфликтов: 2/);
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    const continueWithout = await screen.findByRole('button', { name: 'Продолжить без договорных задач' });
    expect(mocks.get).not.toHaveBeenCalled();
    fireEvent.click(continueWithout);
    await screen.findByText(/Готово к повтору после свежего чтения: 1\./);
    expect(mocks.bulk).toHaveBeenCalledTimes(1);
    submit();
    await screen.findByText(/Изменено: 1/);
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2]);
    expect(mocks.bulk.mock.calls[1][0]).not.toHaveProperty('allowContractClassification');
  });
  it.each([403, 409, 500])('preserves the operation on HTTP %i and never reports partial success', async (code) => {
    mocks.bulk.mockRejectedValueOnce(new Error(`HTTP ${code} - {"message":"Отказ операции"}`));
    render(<Harness />); await open(); submit(); await screen.findByText(/Выбор и параметры сохранены|Весь запрос отменён/);
    expect(mocks.applied).not.toHaveBeenCalled(); expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('Построчный итог смены учёта').children).toHaveLength(2);
    expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('treats a malformed HTTP 200 as unknown, retaining IDs until a fresh read', async () => {
    mocks.bulk.mockResolvedValueOnce({ requested: 2, updated: 2, skipped: 0 });
    render(<Harness />); await open(); submit(); await screen.findByText(/неподтверждённый итог/);
    expect(mocks.applied).not.toHaveBeenCalled(); expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' })).toBeTruthy();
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
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([2]);
    expect(mocks.bulk.mock.calls[1][0].expectedUpdatedAtById).toEqual({ '2': '2026-10-24T03:04:05.1111111Z' });
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('#1');
  });
  it('retries over 50 frozen tasks with bounded reads and never resends successful or inaccessible rows', async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, title: `Задача ${index + 1}`,
      status: 'new', updatedAt: '2026-10-24T01:02:03.1234567Z' })) as TaskJournalItem[];
    const updated = many.slice(0, 5).map((task) => task.id);
    const remainingIds = many.slice(5).map((task) => task.id);
    mocks.bulk.mockResolvedValueOnce({ requested: 60, updated: 5, unchanged: 0, skipped: 0, conflicted: 55,
      items: [...result(updated).items, ...result(remainingIds, 'conflict').items] });
    let active = 0; let peak = 0;
    mocks.get.mockImplementation(async (id: number) => {
      active++; peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (id === 6) throw new Error('HTTP 403 - Forbidden');
        return { ...many[id - 1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
      } finally { active--; }
    });
    render(<Harness tasks={many} />); await open(); submit();
    await screen.findByText(/Изменено: 5.*Конфликтов: 55/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 54/);
    expect(mocks.get).toHaveBeenCalledTimes(55);
    expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(4);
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
      if (id === 6) throw new Error('HTTP 503 - Unavailable');
      return { ...many[id - 1], updatedAt: '2026-10-24T03:04:05.1111111Z' };
    });
    render(<Harness tasks={many} />); await open(); submit();
    await screen.findByText(/Изменено: 5.*Конфликтов: 55/);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await screen.findByText(/Готово к повтору после свежего чтения: 3/);
    expect(mocks.get.mock.calls.map(([id]) => id).sort((a, b) => a - b)).toEqual([6, 7, 8, 9]);
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('Свежие сведения не получены');
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(2));
    expect(mocks.bulk.mock.calls[1][0].ids).toEqual([7, 8, 9]);
    await screen.findByText(/Перед повтором оставшихся 52 задач/);
    mocks.get.mockImplementation(async (id: number) => ({ ...many[id - 1], updatedAt: '2026-10-24T04:04:05.1111111Z' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Подтвердить повтор оставшихся' }) as HTMLButtonElement).disabled).toBe(false));
    submit(); await waitFor(() => expect(mocks.bulk).toHaveBeenCalledTimes(3));
    const finalIds = mocks.bulk.mock.calls[2][0].ids as number[];
    expect(finalIds).toEqual(conflictIds.filter((id) => ![7, 8, 9].includes(id)));
    expect(finalIds).not.toContain(1); expect(finalIds).not.toContain(7);
    expect(mocks.bulk.mock.calls[2][0].expectedUpdatedAtById['6']).toBe('2026-10-24T04:04:05.1111111Z');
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
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(2, { cache: 'no-store' });
    expect(mocks.bulk.mock.calls[1][0]).toEqual({ ids: [2], billingClassification: 'internal', includeCompleted: false,
      expectedUpdatedAtById: { '2': '2026-10-24T03:04:05.1111111Z' }, allowContractClassification: true });
  });

  it('does not POST when the post-confirmation policy read fails', async () => {
    mocks.settings.mockResolvedValueOnce({ contractTaskBillingMode: 'allowFutureClassification' }).mockRejectedValueOnce(new Error('HTTP 503 - Нет связи'));
    render(<Harness />); await open();
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    submit(); await screen.findByText(/Нет связи/);
    expect(mocks.bulk).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Изменить учёт' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('resets the target and both opt-ins for an explicitly confirmed replacement and reloads its policy', async () => {
    mocks.settings.mockResolvedValue({ contractTaskBillingMode: 'allowFutureClassification' });
    const { rerender } = render(<Harness />); await open();
    fireEvent.change(screen.getByLabelText('Новый тип учёта выбранных задач'), { target: { value: 'billable' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Также включить договорные задачи/ }));
    rerender(<Harness tasks={[{ ...rows[0], id: 99 }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Новый выбор с текущей страницы' }));
    await screen.findByText('#99 · Выбранная 1');
    await waitFor(() => expect(mocks.settings).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Новый тип учёта выбранных задач')).toHaveProperty('value', 'internal');
    expect(screen.getByRole('checkbox', { name: /Также включить выбранные завершённые/ })).toHaveProperty('checked', false);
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

});
