import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SalesRequestsPage } from './SalesRequestsPage';
import { apiService } from '../../services/api';
import type { SalesRequestItem, SalesRequestStatusItem } from '../../types';
import { formatLocalYMD } from '../../utils/dateUtils';

const confirm = vi.fn().mockResolvedValue(true);
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };

vi.mock('../../hooks/useToast', () => ({
  useToast: () => toast,
}));

vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm, prompt: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getSalesRequestStatuses: vi.fn(),
    getSalesRequestStageCounts: vi.fn(),
    getSalesRequests: vi.fn(),
    getSalesRequest: vi.fn(),
    getSalesRequestServiceInvoice: vi.fn(),
    getSalesRequestInvoiceCandidates: vi.fn(),
    setSalesRequestServiceInvoice: vi.fn(),
    getTaskJournalAssignees: vi.fn(),
    searchSalesRequestClients: vi.fn(),
    getSalesRequestClientCases: vi.fn(),
    updateSalesRequest: vi.fn(),
    createSalesRequest: vi.fn(),
    transitionSalesRequest: vi.fn(),
    createSalesRequestTask: vi.fn(),
    recordSalesRequestContact: vi.fn(),
    createTaskJournalItem: vi.fn(),
    getSalesRequestReport: vi.fn(),
    getSalesRequestJournal: vi.fn(),
    replaceSalesRequestRules: vi.fn(),
    saveSalesRequestStatus: vi.fn(),
  },
}));

const statuses: SalesRequestStatusItem[] = [
  { id: 1, key: 'new', title: 'Новая', sortOrder: 1, finalKind: 'None', rules: [] },
  { id: 2, key: 'paid', title: 'Оплачено', sortOrder: 2, finalKind: 'Success', rules: [] },
  { id: 3, key: 'abandoned', title: 'Брошен', sortOrder: 3, finalKind: 'Failure', rules: [] },
];

const request = (overrides: Partial<SalesRequestItem> = {}): SalesRequestItem => ({
  id: 7,
  createdAt: '2026-10-10T09:00:00Z',
  source: 'Avito',
  clientId: 3,
  clientName: 'Иванов Иван',
  clientPhone: '+7 900 111-22-33',
  linkedCaseWasClosed: false,
  type: 'New',
  summary: 'Спор с застройщиком',
  statusId: 1,
  statusEnteredAt: '2026-10-10T09:00:00Z',
  responsibleUserId: 1,
  finalKind: 'None',
  version: 0,
  ...overrides,
});

const detail = (item = request()) => ({ request: item, tasks: [], events: [] });
const emptyReport = { total: 0, succeeded: 0, failed: 0, inProgress: 0, conversionPercent: 0, wonAmount: 0, lostAmount: 0, bySource: [], lossByStage: [] };

describe('SalesRequestsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirm.mockResolvedValue(true);
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue(statuses);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([{ id: 1, name: 'Аня', email: 'a@x' }]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 1, page: 1, pageSize: 50, items: [request()] });
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail());
  });

  it('lists requests with status and responsible names', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);

    expect(await screen.findByText('Иванов Иван')).toBeTruthy();
    expect((await screen.findAllByText('Аня')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Отчёт' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Журнал' })).toBeNull();
  });

  it('uses the configured stage order and opens the same request detail from the board', async () => {
    const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация', sortOrder: 0 };
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([...statuses, consultation]);
    vi.mocked(apiService.getSalesRequestStageCounts).mockImplementation(async filters => ({
      total: 1, stageCounts: [{ statusId: filters.closed ? 2 : 9, total: 1 }],
    }));
    vi.mocked(apiService.getSalesRequests).mockImplementation(async filters => ({
      total: 1, page: 1, pageSize: 50,
      items: filters.closed ? [request({ statusId: 2, finalKind: 'Success' })] : [request({ statusId: 9 })],
    }));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await screen.findByText('Иванов Иван');
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    expect((await board.findAllByRole('heading')).map(heading => heading.textContent)).toEqual(['Консультация', 'Новая']);
    expect(within(board.getByRole('region', { name: 'Новая' })).getByText('Заявок нет.')).toBeTruthy();
    await userEvent.click(await within(board.getByRole('region', { name: 'Консультация' })).findByRole('button', { name: /№7 · Иванов Иван/ }));
    expect(await screen.findByTestId('sales-request-detail')).toBeTruthy();
    expect(apiService.getSalesRequest).toHaveBeenCalledExactlyOnceWith(7);
    expect(apiService.transitionSalesRequest).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Закрытые' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Доска заявок' }))
      .getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Оплачено', 'Брошен']));
    await userEvent.click(screen.getByRole('button', { name: 'Список' }));
    expect(screen.queryByRole('region', { name: 'Доска заявок' })).toBeNull();
    expect(await within(await screen.findByRole('table')).findByText('Оплачено')).toBeTruthy();
  });

  it.each(['duplicate', 'wrong-total', 'other-stage'] as const)('requires verified stage counts before showing the board (%s)', async outcome => {
    const counts = vi.mocked(apiService.getSalesRequestStageCounts);
    counts.mockResolvedValueOnce(outcome === 'duplicate'
      ? { total: 2, stageCounts: [{ statusId: 1, total: 1 }, { statusId: 1, total: 1 }] }
      : outcome === 'wrong-total' ? { total: 2, stageCounts: [{ statusId: 1, total: 1 }] }
        : { total: 1, stageCounts: [{ statusId: 9, total: 1 }] });
    counts.mockResolvedValueOnce({ total: 1, stageCounts: [{ statusId: 1, total: 1 }] });
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await screen.findByText('Иванов Иван');
    if (outcome === 'other-stage') await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Статус' }), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    expect(await board.findByRole('alert')).toHaveTextContent('Не удалось подтвердить количество заявок по этапам.');
    expect(board.queryByRole('region', { name: 'Новая' })).toBeNull();
    await userEvent.click(board.getByRole('button', { name: 'Повторить загрузку доски' }));
    expect(await board.findByRole('button', { name: /№7 · Иванов Иван/ })).toBeTruthy();
    expect(screen.getByText('Всего: 1')).toBeTruthy();
    expect(counts).toHaveBeenCalledTimes(2);
    expect(counts.mock.calls[1][0]).toEqual(counts.mock.calls[0][0]);
  });

  it('pages and retries a stage without loading the other columns again', async () => {
    const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация' };
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([...statuses, consultation]);
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({
      total: 12, stageCounts: [{ statusId: 1, total: 1 }, { statusId: 9, total: 11 }],
    });
    let failed = false;
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => {
      if (query.statusId === 9 && query.page === 2 && !failed) {
        failed = true;
        throw new Error('Этап временно недоступен');
      }
      return { total: query.statusId === 9 ? 11 : 1, page: query.page ?? 1, pageSize: query.pageSize ?? 10,
        items: [request({ id: query.statusId === 9 ? 90 + (query.page ?? 1) : 7, statusId: query.statusId ?? 1 })] };
    });
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const first = within(await screen.findByRole('region', { name: 'Новая' }));
    const second = within(await screen.findByRole('region', { name: 'Консультация' }));
    await first.findByRole('button', { name: /№7/ });
    await second.findByRole('button', { name: /№91/ });
    await userEvent.click(second.getByRole('button', { name: 'Далее' }));
    await userEvent.click(await second.findByRole('button', { name: 'Повторить загрузку этапа' }));
    expect(await second.findByRole('button', { name: /№92/ })).toBeTruthy();
    expect(first.getByRole('button', { name: /№7/ })).toBeTruthy();
    expect(vi.mocked(apiService.getSalesRequests).mock.calls.filter(([query]) => query.statusId === 1)).toHaveLength(1);
    expect(apiService.getSalesRequestStageCounts).toHaveBeenCalledTimes(1);
  });

  it.each(['other stage', 'different page', 'duplicate', 'closed request'] as const)(
    'retries just the affected board column after a mismatched response (%s)', async scenario => {
      const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация' };
      vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([...statuses, consultation]);
      vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({
        total: 3, stageCounts: [{ statusId: 1, total: 2 }, { statusId: 9, total: 1 }],
      });
      let mainReads = 0;
      vi.mocked(apiService.getSalesRequests).mockImplementation(async query => {
        const page = query.page ?? 1;
        const pageSize = query.pageSize ?? 10;
        if (query.statusId === 9) return { items: [request({ id: 19, statusId: 9 })], total: 1, page, pageSize };
        if (query.statusId !== 1 || ++mainReads > 1) return { items: [request()], total: 1, page, pageSize };
        const returned = request({ id: 42, statusId: scenario === 'other stage' ? 9 : 1,
          ...(scenario === 'closed request' && { finalKind: 'Failure' as const }),
        });
        return { items: scenario === 'duplicate' ? [returned, returned] : [returned], total: 2,
          page: scenario === 'different page' ? page + 1 : page, pageSize };
      });
      render(<SalesRequestsPage allowCreate={false} allowEdit allowAnalytics={false} />);
      await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
      const affected = within(await screen.findByRole('region', { name: 'Новая' }));
      const other = within(await screen.findByRole('region', { name: 'Консультация' }));
      expect((await affected.findByRole('alert')).textContent).toContain('Не удалось подтвердить заявки этого этапа.');
      expect(affected.queryByRole('button', { name: /№42/ })).toBeNull();
      expect(affected.queryByRole('combobox', { name: 'Новый этап заявки №42' })).toBeNull();
      expect(await other.findByRole('button', { name: /№19/ })).toBeTruthy();

      await userEvent.click(affected.getByRole('button', { name: 'Повторить загрузку этапа' }));
      expect(await affected.findByRole('combobox', { name: 'Новый этап заявки №7' })).toBeTruthy();
      expect(vi.mocked(apiService.getSalesRequests).mock.calls.filter(([query]) => query.statusId === 9)).toHaveLength(1);
      expect(apiService.getSalesRequestStageCounts).toHaveBeenCalledOnce();
      expect(apiService.transitionSalesRequest).not.toHaveBeenCalled();
    });

  it('moves a request between working columns with its current version and reloads after a conflict', async () => {
    const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация' };
    const disabled = { ...consultation, id: 10, key: 'archived', title: 'Отключённый этап', isActive: false };
    let current = request({ version: 2 });
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([...statuses, consultation, disabled]);
    vi.mocked(apiService.getSalesRequestStageCounts).mockImplementation(async () => ({
      total: 1, stageCounts: [{ statusId: current.statusId, total: 1 }],
    }));
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total: 1, page: 1, pageSize: query.pageSize ?? 10, items: [current],
    }));
    vi.mocked(apiService.transitionSalesRequest).mockImplementationOnce(async () => {
      current = { ...current, version: 3 };
      throw new Error('Заявку уже изменили. Обновите карточку.');
    }).mockImplementationOnce(async () => {
      current = { ...current, statusId: 9, version: 4 };
      return current;
    });
    const props = { allowCreate: false, allowEdit: true, allowAnalytics: false };
    const page = render(<SalesRequestsPage {...props} />);
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const picker = await screen.findByRole('combobox', { name: 'Новый этап заявки №7' });
    expect(within(picker).getAllByRole('option').map(option => option.textContent)).toEqual(['Выберите этап', 'Консультация']);
    await userEvent.selectOptions(picker, '9');
    await userEvent.click(screen.getByRole('button', { name: 'Перевести заявку №7' }));
    await waitFor(() => expect(apiService.getSalesRequestStageCounts).toHaveBeenCalledTimes(2));
    const refreshedPicker = await screen.findByRole('combobox', { name: 'Новый этап заявки №7' });
    await userEvent.selectOptions(refreshedPicker, '9');
    await userEvent.click(screen.getByRole('button', { name: 'Перевести заявку №7' }));
    const target = within(await screen.findByRole('region', { name: 'Консультация' }));
    expect(await target.findByRole('button', { name: /№7 · Иванов Иван/ })).toBeTruthy();
    expect(apiService.transitionSalesRequest).toHaveBeenNthCalledWith(1, 7, { toStatusId: 9, version: 2, forceCloseTasks: undefined });
    expect(apiService.transitionSalesRequest).toHaveBeenNthCalledWith(2, 7, { toStatusId: 9, version: 3, forceCloseTasks: undefined });
    expect(apiService.getSalesRequest).not.toHaveBeenCalled();
    page.rerender(<SalesRequestsPage {...props} allowEdit={false} />);
    expect(screen.queryByRole('combobox', { name: 'Новый этап заявки №7' })).toBeNull();
  });

  it.each(['foreign-id', 'wrong-stage', 'lost-response'] as const)('refreshes the original request after an uncertain transition (%s)', async outcome => {
    const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация' };
    const reads = vi.mocked(apiService.getSalesRequest);
    const transition = vi.mocked(apiService.transitionSalesRequest);
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([...statuses, consultation]);
    reads.mockResolvedValueOnce(detail(request({ version: 2 }))).mockResolvedValueOnce(detail(request({
      statusId: 9, version: 3, summary: 'Заявка после перехода',
    })));
    if (outcome === 'lost-response') transition.mockRejectedValueOnce(new Error('HTTP 502 - Ответ не получен'));
    else transition.mockResolvedValueOnce(request({ id: outcome === 'foreign-id' ? 99 : 7,
      statusId: outcome === 'wrong-stage' ? 1 : 9, version: 3 }));
    render(<SalesRequestsPage allowCreate={false} allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByText('Иванов Иван'));
    const card = within(await screen.findByTestId('sales-request-detail'));
    await userEvent.click(await card.findByRole('button', { name: 'Консультация' }));
    expect(await card.findByText('Заявка после перехода')).toBeTruthy();
    await waitFor(() => {
      if (outcome === 'lost-response') expect(toast.error).toHaveBeenCalled();
      else expect(toast.info).toHaveBeenCalledWith('Проверьте актуальный этап заявки после обновления.', 'Результат перехода требует проверки');
    });
    expect(reads.mock.calls).toEqual([[7], [7]]);
    expect(transition).toHaveBeenCalledExactlyOnceWith(7, { toStatusId: 9, version: 2, forceCloseTasks: undefined });
  });

  it('opens the next page and resets pagination when filtering', async () => {
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 51, page: 1, pageSize: 50, items: [request()] });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Следующие заявки' }));
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Call');
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, source: 'Call' })));
  });

  it('refreshes the filtered list and returns to the last available page if the total shrinks', async () => {
    let total = 51;
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total, page: query.page ?? 1, pageSize: 50,
      items: query.page === 2 && total <= 50 ? [] : [request({
        clientName: total <= 50 ? 'Обновлённый клиент' : 'Прежний клиент',
      })],
    }));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Call');
    await userEvent.click(await screen.findByRole('button', { name: 'Следующие заявки' }));
    await screen.findByText('Страница 2 из 2');
    const callsBeforeRefresh = vi.mocked(apiService.getSalesRequests).mock.calls.length;

    total = 50;
    await userEvent.click(screen.getByRole('button', { name: 'Обновить заявки' }));

    expect(await screen.findByText('Обновлённый клиент')).toBeTruthy();
    expect(screen.queryByText('Прежний клиент')).toBeNull();
    expect(screen.getByText('Всего: 50')).toBeTruthy();
    expect(vi.mocked(apiService.getSalesRequests).mock.calls.slice(callsBeforeRefresh)).toEqual([
      [expect.objectContaining({ source: 'Call', page: 2 })],
      [expect.objectContaining({ source: 'Call', page: 1 })],
    ]);
  });

  it('refreshes board counts and cards with the current filters and stage page', async () => {
    let total = 12;
    vi.mocked(apiService.getSalesRequestStageCounts).mockImplementation(async () => ({
      total, stageCounts: [{ statusId: 1, total }],
    }));
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total, page: query.page ?? 1, pageSize: query.pageSize ?? 10,
      items: [request({ summary: total === 12 ? 'До обновления' : 'После обновления' })],
    }));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Call');
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const stage = () => within(screen.getByRole('region', { name: 'Новая' }));
    await screen.findByRole('button', { name: /До обновления/ });
    await userEvent.click(stage().getByRole('button', { name: 'Далее' }));
    await stage().findByRole('button', { name: /До обновления/ });

    total = 11;
    await userEvent.click(screen.getByRole('button', { name: 'Обновить заявки' }));

    expect(await screen.findByRole('button', { name: /После обновления/ })).toBeTruthy();
    expect(stage().getByLabelText('Заявок на этапе: 11')).toBeTruthy();
    expect(stage().getByText('Страница 2')).toBeTruthy();
    expect(apiService.getSalesRequestStageCounts).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'Call' }), expect.any(AbortSignal));
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'Call', statusId: 1, page: 2 }), expect.anything());
  });

  it('applies the overdue filter to list pages, stage counts and board cards', async () => {
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({
      total: 1, stageCounts: [{ statusId: 1, total: 1 }],
    });
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total: query.overdueOnly ? 1 : 51, page: query.page ?? 1, pageSize: query.pageSize ?? 50,
      items: [request({ summary: query.overdueOnly ? 'Просроченная заявка' : 'Обычная заявка' })],
    }));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Следующие заявки' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Только просроченные' }));
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(
      expect.objectContaining({ overdueOnly: true, page: 1, closed: false })));
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    expect(await board.findByRole('button', { name: /Просроченная заявка/ })).toBeTruthy();
    expect(apiService.getSalesRequestStageCounts).toHaveBeenLastCalledWith(
      expect.objectContaining({ overdueOnly: true, closed: false }), expect.any(AbortSignal));
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(
      expect.objectContaining({ overdueOnly: true, statusId: 1, page: 1 }), expect.anything());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Закрытые' }));
    expect(screen.queryByRole('checkbox', { name: 'Только просроченные' })).toBeNull();
    expect(apiService.getSalesRequestStageCounts).toHaveBeenLastCalledWith(
      expect.objectContaining({ overdueOnly: undefined, closed: true }), expect.any(AbortSignal));
  });

  it('restores a stage page after saving a request and resets it when the filter changes', async () => {
    let summary = 'До правки';
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({ total: 11, stageCounts: [{ statusId: 1, total: 11 }] });
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total: 11, page: query.page ?? 1, pageSize: query.pageSize ?? 10,
      items: [request({ id: query.page === 2 ? 92 : 91, summary: query.page === 2 ? summary : 'Первая страница' })],
    }));
    vi.mocked(apiService.getSalesRequest).mockImplementation(async id => detail(request({ id, summary })));
    vi.mocked(apiService.updateSalesRequest).mockImplementation(async (id, patch) => {
      summary = patch.summary ?? '';
      return request({ id, summary });
    });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const stage = () => within(screen.getByRole('region', { name: 'Новая' }));
    await screen.findByRole('button', { name: /№91/ });
    await userEvent.click(stage().getByRole('button', { name: 'Далее' }));
    await userEvent.click(await stage().findByRole('button', { name: /№92.*До правки/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    const edit = screen.getByLabelText('Суть запроса (правка)');
    await userEvent.clear(edit);
    await userEvent.type(edit, 'После правки');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правки' }));
    expect(await screen.findByRole('button', { name: /№92.*После правки/ })).toBeTruthy();
    expect(stage().getByText('Страница 2')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Call');
    expect(await screen.findByRole('button', { name: /№91/ })).toBeTruthy();
    expect(stage().getByText('Страница 1')).toBeTruthy();
  });

  it('opens the request from a task link', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);

    expect(await screen.findByTestId('sales-request-detail')).toBeTruthy();
    expect(apiService.getSalesRequest).toHaveBeenCalledWith(7);
  });

  it('records a client contact, preserves the draft after rejection, and uses the returned version', async () => {
    const recordContact = vi.mocked(apiService.recordSalesRequestContact);
    recordContact.mockRejectedValueOnce(new Error('Временный сбой')).mockResolvedValueOnce({
      version: 3,
      event: { id: 19, kind: 'ClientContactRecorded', comment: 'Согласовали повторный звонок', toStatusId: 1,
        userId: 1, createdAt: '2025-10-10T19:00:00Z' },
    });
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ version: 2 })));
    const props = { initialRequestId: 7, allowCreate: false, allowAnalytics: false };
    const view = render(<SalesRequestsPage {...props} allowEdit />);
    const card = within(await screen.findByTestId('sales-request-detail'));
    const input = card.getByLabelText<HTMLTextAreaElement>('Итог контакта с клиентом');
    await userEvent.type(input, 'Согласовали повторный звонок');
    const save = card.getByRole('button', { name: 'Записать контакт' });
    await userEvent.click(save);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(input.value).toBe('Согласовали повторный звонок');
    await userEvent.click(save);
    expect(await card.findByText(/11\.10\.2025.*02:00.*Контакт с клиентом.*Согласовали повторный звонок/)).toBeTruthy();
    expect(recordContact).toHaveBeenLastCalledWith(7, { version: 2, comment: 'Согласовали повторный звонок' });
    expect(input.value).toBe('');

    recordContact.mockRejectedValueOnce(new Error('Временный сбой'));
    await userEvent.type(input, 'Перезвонили');
    await userEvent.click(save);
    expect(recordContact).toHaveBeenLastCalledWith(7, { version: 3, comment: 'Перезвонили' });
    view.rerender(<SalesRequestsPage {...props} allowEdit={false} />);
    expect(card.queryByRole('button', { name: 'Записать контакт' })).toBeNull();
  });

  it('shows the stage deadline and history in the profile time zone', async () => {
    vi.mocked(apiService.getSalesRequest).mockResolvedValue({
      ...detail(request({ statusEnteredAt: '2025-10-10T18:00:00', slaDueAt: '2025-10-10T19:00:00Z' })),
      events: [{ id: 1, kind: 'SlaBreached', toStatusId: 1, createdAt: '2025-10-10T19:00:00' }],
    });
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} initialRequestId={7} />);
    const card = within(await screen.findByTestId('sales-request-detail'));
    expect(card.getByText('На этапе с').nextElementSibling?.textContent).toMatch(/11\.10\.2025.*01:00/);
    expect(card.getByText('Срок этапа').nextElementSibling?.textContent).toMatch(/11\.10\.2025.*02:00.*просрочен/);
    expect(card.getByText(/11\.10\.2025.*02:00.*Срок этапа истёк.*Новая/)).toBeTruthy();
    expect(card.queryByText(/SlaBreached/)).toBeNull();
  });

  it.each([true, false])('shows a task link only with task access: %s', async (canOpenTasks) => {
    vi.mocked(apiService.getSalesRequest).mockResolvedValue({
      ...detail(),
      tasks: [{ id: 91, title: 'Уточнить сведения', status: 'new', assigneeName: 'Аня', dueAt: '2026-10-27T09:00:00Z' }],
    });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} canOpenTasks={canOpenTasks} />);
    expect((await screen.findByTestId('sales-request-tasks')).textContent).toContain('Уточнить сведения');
    const link = screen.queryByRole('link', { name: 'Уточнить сведения' });
    if (canOpenTasks) {
      expect(link?.getAttribute('href')).toBe('/tasks/91');
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toContain('noopener');
    } else {
      expect(link).toBeNull();
    }
  });

  it('does not overwrite a request changed by someone else and reloads on demand', async () => {
    vi.mocked(apiService.updateSalesRequest).mockRejectedValue(new Error('Заявку уже изменили, обновите карточку.'));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.type(screen.getByLabelText('Суть запроса (правка)'), ' ещё');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правки' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Ваши правки не сохранены');

    vi.mocked(apiService.getSalesRequest).mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную карточку' }));
    await waitFor(() => expect(apiService.getSalesRequest).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByLabelText('Суть запроса (правка)')).toBeNull());
  });

  it('hides creation without the create right', async () => {
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} />);

    await screen.findByText('Иванов Иван');
    expect(screen.queryByRole('button', { name: 'Новая заявка' })).toBeNull();
  });

  it.each(['-1', 'wrong', '1000000000001'])('rejects invalid amount %s instead of silently omitting it', async (amount) => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.type(screen.getByLabelText('Сумма (правка)'), amount);
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правки' }));

    expect(toast.error).toHaveBeenCalledWith('Укажите сумму от 0 до 1 000 000 000 000.', 'Заявки');
    expect(apiService.updateSalesRequest).not.toHaveBeenCalled();
  });

  it('does not reopen a card closed while its edit is being saved', async () => {
    let resolveSave!: (value: SalesRequestItem) => void;
    vi.mocked(apiService.updateSalesRequest).mockImplementation(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правки' }));
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    vi.mocked(apiService.getSalesRequest).mockClear();
    await act(async () => { resolveSave(request()); });

    expect(apiService.getSalesRequest).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sales-request-detail')).toBeNull();
  });

  it('drops unsaved edits when another request is opened', async () => {
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 2, page: 1, pageSize: 50, items: [request(), request({ id: 8, clientName: 'Другой клиент' })] });
    vi.mocked(apiService.getSalesRequest).mockImplementation(async (id) => detail(request({ id })));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.type(screen.getByLabelText('Суть запроса (правка)'), ' правки первого');
    await userEvent.click(await screen.findByText('Другой клиент'));

    await waitFor(() => expect(screen.queryByLabelText('Суть запроса (правка)')).toBeNull());
    expect(apiService.updateSalesRequest).not.toHaveBeenCalled();
  });

  it('uses calendar dates for the monthly report without shifting the first day into the previous month', async () => {
    const today = new Date();
    vi.mocked(apiService.getSalesRequestReport).mockResolvedValue(emptyReport);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    await userEvent.click(await screen.findByRole('button', { name: 'Отчёт' }));

    expect(apiService.getSalesRequestReport).toHaveBeenCalledWith(
      formatLocalYMD(new Date(today.getFullYear(), today.getMonth(), 1)), formatLocalYMD(today), expect.any(AbortSignal));
    expect(await screen.findByText('За выбранный период заявок нет.')).toBeTruthy();
  });

  it('filters and pages the shared journal on the server and opens the request from an event', async () => {
    const getJournal = vi.mocked(apiService.getSalesRequestJournal);
    getJournal.mockImplementation(async query => ({
      total: 51, page: query.page, pageSize: query.pageSize, timeZoneId: 'Asia/Novosibirsk',
      items: [{ id: query.page, salesRequestId: 7, kind: 'StatusChanged', fromStatusId: 1, toStatusId: 2,
        userId: 1, createdAt: '2025-10-10T19:00:00Z', comment: query.page === 2 ? 'На второй странице' : 'Оплата подтверждена' }],
    }));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics currentUserId={1} />);
    await userEvent.click(screen.getByRole('button', { name: 'Журнал' }));
    const journal = within(screen.getByRole('region', { name: 'Журнал заявок' }));
    await journal.findByText('Оплата подтверждена');
    expect(journal.getByText(/11\.10\.2025.*02:00/)).toBeTruthy();
    expect(journal.getByText('Часовой пояс журнала: Asia/Novosibirsk')).toBeTruthy();
    expect(journal.getByText('Новая → Оплачено')).toBeTruthy();
    expect(await journal.findByText('Аня')).toBeTruthy();
    await userEvent.click(journal.getByRole('button', { name: 'Следующая страница' }));
    await journal.findByText('На второй странице');
    expect(getJournal).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 50 }), expect.any(AbortSignal));

    await userEvent.selectOptions(journal.getByLabelText('Событие'), 'StatusChanged');
    const numberInput = journal.getByLabelText('Номер заявки');
    await userEvent.type(numberInput, '2147483648');
    const apply = journal.getByRole('button', { name: 'Применить фильтры журнала' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    await userEvent.clear(numberInput);
    await userEvent.type(numberInput, '7');
    fireEvent.change(journal.getByLabelText('С даты'), { target: { value: '2025-10-11' } });
    fireEvent.change(journal.getByLabelText('По дату'), { target: { value: '2025-10-11' } });
    await userEvent.click(apply);
    expect(getJournal).toHaveBeenLastCalledWith({
      requestId: 7, kind: 'StatusChanged', from: '2025-10-11', to: '2025-10-11', page: 1, pageSize: 50,
    }, expect.any(AbortSignal));
    await userEvent.click(await journal.findByRole('button', { name: 'Заявка №7' }));
    expect(apiService.getSalesRequest).toHaveBeenCalledWith(7);
    await userEvent.click(journal.getByRole('button', { name: 'Сбросить фильтры журнала' }));
    expect((numberInput as HTMLInputElement).value).toBe('');
    expect(getJournal).toHaveBeenLastCalledWith({
      requestId: undefined, kind: undefined, from: undefined, to: undefined, page: 1, pageSize: 50,
    }, expect.any(AbortSignal));
  });

  it('retries the applied journal query and aborts it when analytics permission is removed', async () => {
    const getJournal = vi.mocked(apiService.getSalesRequestJournal);
    getJournal.mockRejectedValue(new Error('Временный сбой'));
    const props = { allowCreate: false, allowEdit: false, allowAnalytics: true, currentUserId: 1 };
    const view = render(<SalesRequestsPage {...props} />);
    await userEvent.click(screen.getByRole('button', { name: 'Журнал' }));
    const journal = within(screen.getByRole('region', { name: 'Журнал заявок' }));
    expect(await journal.findByRole('alert')).toBeTruthy();
    const requests: AbortSignal[] = [];
    getJournal.mockImplementation((_query, signal) => {
      requests.push(signal);
      return new Promise(() => {});
    });
    await userEvent.click(journal.getByRole('button', { name: 'Повторить загрузку журнала' }));
    expect(getJournal).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }), expect.any(AbortSignal));
    expect(requests.some(signal => !signal.aborted)).toBe(true);
    view.rerender(<SalesRequestsPage {...props} allowAnalytics={false} />);
    expect(requests.every(signal => signal.aborted)).toBe(true);
    expect(screen.queryByRole('region', { name: 'Журнал заявок' })).toBeNull();
  });

  it('loads a chosen period with source conversion and losses by stage, and rejects reversed dates', async () => {
    const getReport = vi.mocked(apiService.getSalesRequestReport);
    getReport.mockResolvedValue(emptyReport);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    await userEvent.click(screen.getByRole('button', { name: 'Отчёт' }));
    await screen.findByText('За выбранный период заявок нет.');
    const callsBeforeSubmit = getReport.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-10-15' } });
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-14' } });
    const submit = screen.getByRole('button', { name: 'Построить отчёт' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(getReport).toHaveBeenCalledTimes(callsBeforeSubmit);

    getReport.mockResolvedValue({
      ...emptyReport, total: 4, succeeded: 2, failed: 1, inProgress: 1, conversionPercent: 50,
      bySource: [{ source: 'Call', total: 4, succeeded: 2, conversionPercent: 50 }],
      lossByStage: [{ stage: 'Консультация', count: 1, lostAmount: 1200 }],
      successCycle: { averageMinutes: 1565, measuredCount: 2 },
      contacts: { recordedCount: 5, contactedRequestCount: 3, repeatContactRequestCount: 2 },
      byCloser: [
        { userId: 1, name: 'Аня', succeeded: 1, failed: 0 },
        { userId: 27, succeeded: 1, failed: 0 },
        { succeeded: 0, failed: 1 },
      ],
    });
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-31' } });
    await userEvent.click(submit);
    expect(getReport).toHaveBeenLastCalledWith('2026-10-15', '2026-10-31', expect.any(AbortSignal));
    expect(await screen.findByRole('heading', { name: 'Заявки, созданные с 15.10.2026 по 31.10.2026' })).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Источники заявок' })).getByRole('row', { name: 'Звонок 4 2 50%' })).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Закрытие без результата по этапам' })).getByRole('rowheader', { name: 'Консультация' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Среднее время от создания до закрытия' })).toBeTruthy();
    expect(screen.getByText('1 дн. 2 ч 5 мин')).toBeTruthy();
    expect(screen.getByText('(заявок: 2)')).toBeTruthy();
    expect(screen.getByText('Нет данных')).toBeTruthy();
    const contacts = within(screen.getByRole('region', { name: 'Контакты с клиентами' }));
    expect(contacts.getByText('Записано контактов').nextElementSibling?.textContent).toBe('5');
    expect(contacts.getByText('Заявок с контактом').nextElementSibling?.textContent).toBe('3');
    expect(contacts.getByText('Заявок с повторным контактом').nextElementSibling?.textContent).toBe('2');
    const closers = within(screen.getByRole('table', { name: 'Кто закрыл заявки' }));
    expect(closers.getByRole('row', { name: 'Аня 1 1 0' })).toBeTruthy();
    expect(closers.getByRole('row', { name: 'Сотрудник №27 1 1 0' })).toBeTruthy();
    expect(closers.getByRole('row', { name: 'Не указан 1 0 1' })).toBeTruthy();

    const getJournal = vi.mocked(apiService.getSalesRequestJournal);
    getJournal.mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-11-30' } });
    await userEvent.click(contacts.getByRole('button', { name: 'Открыть записи о контактах' }));
    const journal = within(await screen.findByRole('region', { name: 'Журнал заявок' }));
    expect(await journal.findByText('Контакты по заявкам, созданным с 15.10.2026 по 31.10.2026 (UTC).')).toBeTruthy();
    expect(getJournal).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'ClientContactRecorded', requestCreatedFrom: '2026-10-15', requestCreatedTo: '2026-10-31', page: 1,
      from: undefined, to: undefined,
    }), expect.any(AbortSignal));
    await userEvent.click(journal.getByRole('button', { name: 'Вернуться к отчёту' }));
    expect(await screen.findByRole('heading', { name: 'Заявки, созданные с 15.10.2026 по 31.10.2026' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Начало периода').value).toBe('2026-10-15');
    expect(screen.getByLabelText<HTMLInputElement>('Конец периода').value).toBe('2026-10-31');
    expect(getReport).toHaveBeenLastCalledWith('2026-10-15', '2026-10-31', expect.any(AbortSignal));
    await userEvent.click(screen.getByRole('button', { name: 'Открыть записи о контактах' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть общий журнал' }));
    expect(getJournal).toHaveBeenLastCalledWith({
      requestId: undefined, kind: undefined, from: undefined, to: undefined, page: 1, pageSize: 50,
    }, expect.any(AbortSignal));
  });

  it('cancels a previous account report and hides analytics after permission is removed', async () => {
    const getReport = vi.mocked(apiService.getSalesRequestReport);
    const previousRequests: { signal?: AbortSignal; resolve: (report: typeof emptyReport) => void }[] = [];
    getReport.mockImplementation((_from, _to, signal) => new Promise(resolve => { previousRequests.push({ signal, resolve }); }));
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: true };
    const page = render(<SalesRequestsPage {...props} currentUserId={1} />);
    await userEvent.click(screen.getByRole('button', { name: 'Отчёт' }));
    expect(previousRequests.some(item => item.signal && !item.signal.aborted)).toBe(true);
    getReport.mockResolvedValue(emptyReport);
    page.rerender(<SalesRequestsPage {...props} currentUserId={2} />);
    expect(previousRequests.every(item => item.signal?.aborted)).toBe(true);
    await screen.findByText('За выбранный период заявок нет.');
    await act(async () => previousRequests.forEach(item => item.resolve({ ...emptyReport, total: 1 })));
    expect(screen.getByText('За выбранный период заявок нет.')).toBeTruthy();

    page.rerender(<SalesRequestsPage {...props} currentUserId={2} allowAnalytics={false} />);
    expect(screen.queryByRole('region', { name: 'Отчёт по заявкам' })).toBeNull();
  });

  it('creates a request for a found client and offers existing cases', async () => {
    vi.mocked(apiService.searchSalesRequestClients).mockResolvedValue([
      { id: 3, name: 'Иванов Иван', phone: '+7 900', email: '', casesCount: 21 },
    ]);
    vi.mocked(apiService.getSalesRequestClientCases)
      .mockResolvedValueOnce({ items: [{ id: 87, caseNumber: '87', title: 'Старое дело', status: 'Closed', lawyerName: 'Юрист', contractMode: 'Fixed' }], hasMore: true })
      .mockResolvedValueOnce({ items: [{ id: 88, caseNumber: '88', title: 'Другое дело', status: 'Open', contractMode: 'None' }], hasMore: false });
    vi.mocked(apiService.createSalesRequest).mockResolvedValue(request({ id: 8 }));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
    await userEvent.type(screen.getByLabelText('Поиск клиента'), 'Иванов');
    await userEvent.click(await screen.findByRole('button', { name: /Иванов Иван/ }));
    expect(await screen.findByTestId('sales-request-cases')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Показать ещё дела' }));
    expect(await screen.findByLabelText(/Другое дело/)).toBeTruthy();
    expect(apiService.getSalesRequestClientCases).toHaveBeenLastCalledWith(3, 1, 20);
    expect(screen.queryByRole('button', { name: 'Показать ещё дела' })).toBeNull();
    await userEvent.click(screen.getByLabelText(/Старое дело/));
    await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Call');
    await userEvent.type(screen.getByLabelText('Суть запроса'), 'Нужен дубликат акта');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() =>
      expect(apiService.createSalesRequest).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'Call', clientId: 3, clientCaseId: 87, summary: 'Нужен дубликат акта' }),
      ),
    );
  });

  it('requests success without asking for an internal payment id', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);

    await userEvent.click(await screen.findByText('Иванов Иван'));
    const paid = await screen.findByRole('button', { name: 'Оплачено' });
    expect((paid as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByLabelText('Номер платежа')).toBeNull();
    vi.mocked(apiService.transitionSalesRequest).mockResolvedValue(request({ statusId: 2, finalKind: 'Success', version: 1 }));
    await userEvent.click(paid);

    await waitFor(() =>
      expect(apiService.transitionSalesRequest).toHaveBeenCalledWith(7, expect.objectContaining({ toStatusId: 2, version: 0 })),
    );
    expect(vi.mocked(apiService.transitionSalesRequest).mock.calls[0][1]).not.toHaveProperty('paidPaymentId');
  });

  it('shows a refusal when the linked invoice is not fully paid', async () => {
    vi.mocked(apiService.transitionSalesRequest).mockRejectedValue(new Error('Полная оплата связанного счёта не подтверждена.'));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByText('Иванов Иван'));
    await userEvent.click(await screen.findByRole('button', { name: 'Оплачено' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(apiService.transitionSalesRequest).mock.calls[0][1]).not.toHaveProperty('paidPaymentId');
  });

  it('offers forced close when open tasks block a final status', async () => {
    vi.mocked(apiService.transitionSalesRequest)
      .mockRejectedValueOnce(new Error('По заявке есть незакрытые задачи. Закройте их или подтвердите принудительное закрытие.'))
      .mockResolvedValueOnce(request({ statusId: 3, finalKind: 'Failure', version: 1 }));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);

    await userEvent.click(await screen.findByText('Иванов Иван'));
    await userEvent.click(await screen.findByRole('button', { name: 'Брошен' }));

    await waitFor(() => expect(confirm).toHaveBeenCalled());
    await waitFor(() =>
      expect(apiService.transitionSalesRequest).toHaveBeenLastCalledWith(7, expect.objectContaining({ toStatusId: 3, forceCloseTasks: true })),
    );
  });

  it.each([
    'По заявке есть незакрытые задачи. Закройте их или подтвердите принудительное закрытие.',
    'Перед успешным завершением заявки явно завершите или отмените все её открытые задачи.',
  ])('never offers forced cancellation when open tasks block success: %s', async (message) => {
    vi.mocked(apiService.transitionSalesRequest).mockRejectedValueOnce(
      new Error(message),
    );
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByText('Иванов Иван'));
    await userEvent.click(await screen.findByRole('button', { name: 'Оплачено' }));
    await waitFor(() => expect(apiService.transitionSalesRequest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('opens only the existing case tasks for a readonly request without creating or copying sales data', async () => {
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({
      clientCaseId: 45, resultClientCaseId: 99, amount: 123456, comment: 'Private sales negotiations',
    })));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} initialRequestId={7} currentUserId={1} onOpenCaseTasks={onOpenCaseTasks} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Открыть задачи дела' }));

    expect(onOpenCaseTasks.mock.calls).toEqual([[45]]);
    expect(screen.getByText(/Рабочая задача создаётся в деле и не открывает заявку юристу/)).toBeTruthy();
    expect(apiService.createTaskJournalItem).not.toHaveBeenCalled();
    expect(apiService.createSalesRequestTask).not.toHaveBeenCalled();
    expect(apiService.updateSalesRequest).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'does not substitute a result case when the existing case id is %s', async (clientCaseId) => {
      const onOpenCaseTasks = vi.fn();
      vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId, resultClientCaseId: 99 })));
      render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} onOpenCaseTasks={onOpenCaseTasks} />);

      await screen.findByTestId('sales-request-detail');

      expect(screen.queryByRole('button', { name: 'Открыть задачи дела' })).toBeNull();
      expect(onOpenCaseTasks).not.toHaveBeenCalled();
      expect(apiService.createTaskJournalItem).not.toHaveBeenCalled();
    },
  );

  it('does not offer case navigation without the host cases and tasks view permission', async () => {
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} />);

    await screen.findByTestId('sales-request-detail');

    expect(screen.queryByRole('button', { name: 'Открыть задачи дела' })).toBeNull();
  });

  it('restores the board filters and column page when reopening a request from its case', async () => {
    const closed = request({ source: 'Max', statusId: 2, finalKind: 'Success', closedAt: '2026-11-13T00:00:00Z', resultClientCaseId: 99 });
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(closed));
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({ total: 11, stageCounts: [{ statusId: 2, total: 11 }] });
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ items: [closed], total: 11, page: 2, pageSize: 10 });
    const onOpenResultCase = vi.fn();
    const initialPosition = {
      filters: { statusId: '2', source: 'Max', responsibleUserId: '', q: 'Сверка', closed: true, overdueOnly: false, page: 1 },
      view: 'board' as const, stagePages: { 2: 2 },
    };
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false} initialRequestId={7}
      initialPosition={initialPosition} currentUserId={1} onOpenResultCase={onOpenResultCase} />);
    expect(screen.getByRole('region', { name: 'Доска заявок' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Поиск', exact: true })).toHaveProperty('value', 'Сверка');
    expect(screen.getByRole('checkbox', { name: 'Закрытые' })).toHaveProperty('checked', true);
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenCalledWith(expect.objectContaining({
      statusId: 2, source: 'Max', q: 'Сверка', closed: true, page: 2,
    }), expect.anything()));

    await userEvent.click(await screen.findByRole('button', { name: 'Открыть созданное дело' }));
    expect(onOpenResultCase).toHaveBeenCalledExactlyOnceWith(99, 7, initialPosition);
  });

  it('opens the case created by successful closure without task access', async () => {
    const onOpenResultCase = vi.fn();
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({
      finalKind: 'Success', closedAt: '2026-11-13T00:00:00Z', resultClientCaseId: 99,
    })));
    render(<SalesRequestsPage allowCreate={false} allowEdit={false} allowAnalytics={false}
      initialRequestId={7} currentUserId={1} onOpenResultCase={onOpenResultCase} onOpenCaseTasks={onOpenCaseTasks} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Открыть созданное дело' }));

    expect(onOpenResultCase).toHaveBeenCalledExactlyOnceWith(99, 7, expect.objectContaining({
      view: 'list', filters: expect.objectContaining({ closed: false, page: 1 }),
    }));
    expect(screen.queryByRole('button', { name: 'Открыть задачи дела' })).toBeNull();
    expect(onOpenCaseTasks).not.toHaveBeenCalled();
    expect(apiService.transitionSalesRequest).not.toHaveBeenCalled();
    expect(apiService.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([
    { finalKind: 'Failure', resultClientCaseId: 99 },
    { finalKind: 'None', resultClientCaseId: 99 },
    { finalKind: 'Success', resultClientCaseId: -1 },
    { finalKind: 'Success', resultClientCaseId: 1.5 },
  ] as const)('does not open a result case for $finalKind with $resultClientCaseId', async overrides => {
    const onOpenResultCase = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request(overrides)));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false}
      initialRequestId={7} currentUserId={1} onOpenResultCase={onOpenResultCase} />);

    await screen.findByTestId('sales-request-detail');

    expect(screen.queryByRole('button', { name: 'Открыть созданное дело' })).toBeNull();
    expect(onOpenResultCase).not.toHaveBeenCalled();
  });

  it('rejects a result case from a response for a different request', async () => {
    const onOpenResultCase = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ id: 8, finalKind: 'Success', resultClientCaseId: 99 })));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false}
      initialRequestId={7} currentUserId={1} onOpenResultCase={onOpenResultCase} />);

    await waitFor(() => expect(toast.error).toHaveBeenCalled());

    expect(screen.queryByRole('button', { name: 'Открыть созданное дело' })).toBeNull();
    expect(onOpenResultCase).not.toHaveBeenCalled();
  });

  it.each(['tasks', 'result'] as const)('reloads the request without navigating when its %s case changed', async kind => {
    const openingResult = kind === 'result';
    const initial = request(openingResult ? { finalKind: 'Success', resultClientCaseId: 99 } : { clientCaseId: 45 });
    const latest = request(openingResult ? { finalKind: 'Success', resultClientCaseId: 101, version: initial.version + 1 }
      : { clientCaseId: 50, version: initial.version + 1 });
    vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce(detail(initial)).mockResolvedValue(detail(latest));
    const onOpenCaseTasks = vi.fn();
    const onOpenResultCase = vi.fn();
    const navigate = openingResult ? onOpenResultCase : onOpenCaseTasks;
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1}
      onOpenCaseTasks={onOpenCaseTasks} onOpenResultCase={onOpenResultCase} />);

    const action = await screen.findByRole('button', { name: openingResult ? 'Открыть созданное дело' : 'Открыть задачи дела' });
    if (!openingResult) await userEvent.type(screen.getByRole('textbox', { name: 'Текст задачи' }), 'Незавершённое поручение');
    await userEvent.click(action);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('Связь заявки с делом изменилась. Проверьте обновлённую карточку.', 'Заявки'));
    expect(navigate).not.toHaveBeenCalled();
    expect(apiService.getSalesRequest).toHaveBeenCalledTimes(2);
    if (openingResult) expect(screen.getByText(/Создано дело №101/)).toBeTruthy();
    else expect(screen.getByRole('textbox', { name: 'Текст задачи' })).toHaveProperty('value', 'Незавершённое поручение');
    await userEvent.click(action);
    await waitFor(() => openingResult
      ? expect(navigate).toHaveBeenCalledExactlyOnceWith(101, 7, expect.objectContaining({ view: 'list' }))
      : expect(navigate).toHaveBeenCalledExactlyOnceWith(50));
    expect(apiService.getSalesRequest).toHaveBeenCalledTimes(3);
    expect(apiService.createSalesRequestTask).not.toHaveBeenCalled();
  });

  it('does not navigate after case rights are revoked during the request refresh', async () => {
    const initial = detail(request({ clientCaseId: 45 }));
    let finish!: (item: typeof initial) => void;
    vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce(initial)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const onOpenCaseTasks = vi.fn();
    const props = { allowCreate: false, allowEdit: false, allowAnalytics: false, initialRequestId: 7, currentUserId: 1 };
    const view = render(<SalesRequestsPage {...props} onOpenCaseTasks={onOpenCaseTasks} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть задачи дела' }));
    await waitFor(() => expect(apiService.getSalesRequest).toHaveBeenCalledTimes(2));

    view.rerender(<SalesRequestsPage {...props} />);
    await act(async () => { finish(initial); });
    expect(onOpenCaseTasks).not.toHaveBeenCalled();
  });

  it('keeps a request draft when case navigation is cancelled', async () => {
    const onOpenCaseTasks = vi.fn();
    confirm.mockResolvedValue(false);
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} onOpenCaseTasks={onOpenCaseTasks} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.type(screen.getByLabelText('Суть запроса (правка)'), ' несохранённый текст');
    const originalAddress = window.location.href;

    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Перейти к задачам дела?' })));

    expect(onOpenCaseTasks).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Суть запроса (правка)') as HTMLTextAreaElement).value).toContain('несохранённый текст');
    expect(window.location.href).toBe(originalAddress);
    expect(apiService.updateSalesRequest).not.toHaveBeenCalled();
  });

  it('opens the case only after confirmation without saving a pending sales task', async () => {
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} onOpenCaseTasks={onOpenCaseTasks} />);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Текст задачи' }), 'Незавершённое поручение');

    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));

    await waitFor(() => expect(onOpenCaseTasks.mock.calls).toEqual([[45]]));
    expect(confirm).toHaveBeenCalledOnce();
    expect(apiService.createSalesRequestTask).not.toHaveBeenCalled();
    expect(apiService.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it('does not navigate after case rights are revoked while confirmation is pending', async () => {
    let finishConfirmation!: (confirmed: boolean) => void;
    confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishConfirmation = resolve; }));
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false, initialRequestId: 7, currentUserId: 1 };
    const view = render(<SalesRequestsPage {...props} onOpenCaseTasks={onOpenCaseTasks} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());

    view.rerender(<SalesRequestsPage {...props} />);
    await act(async () => { finishConfirmation(true); });

    expect(onOpenCaseTasks).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Открыть задачи дела' })).toBeNull();
    expect(screen.getByLabelText('Суть запроса (правка)')).toBeTruthy();
  });

  it('does not navigate an old detail after another request opens during confirmation', async () => {
    let finishConfirmation!: (confirmed: boolean) => void;
    confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishConfirmation = resolve; }));
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockImplementation(async (id) => detail(request({ id, clientCaseId: id === 7 ? 45 : 88 })));
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false, currentUserId: 1, onOpenCaseTasks };
    const view = render(<SalesRequestsPage {...props} initialRequestId={7} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());

    view.rerender(<SalesRequestsPage {...props} initialRequestId={8} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /Заявка №8/ })).toBeTruthy());
    await act(async () => { finishConfirmation(true); });

    expect(onOpenCaseTasks).not.toHaveBeenCalled();
  });

  it('ignores the previous actor detail response and navigates only the fresh actor detail', async () => {
    let finishOldRead!: (value: ReturnType<typeof detail>) => void;
    vi.mocked(apiService.getSalesRequest)
      .mockImplementationOnce(() => new Promise((resolve) => { finishOldRead = resolve; }))
      .mockResolvedValue(detail(request({ clientCaseId: 88 })));
    const onOpenCaseTasks = vi.fn();
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false, initialRequestId: 7, onOpenCaseTasks };
    const view = render(<SalesRequestsPage {...props} currentUserId={1} />);
    await waitFor(() => expect(apiService.getSalesRequest).toHaveBeenCalledOnce());

    view.rerender(<SalesRequestsPage {...props} currentUserId={2} />);
    await screen.findByRole('button', { name: 'Открыть задачи дела' });
    await act(async () => { finishOldRead(detail(request({ clientCaseId: 45 }))); });
    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));

    expect(onOpenCaseTasks.mock.calls).toEqual([[88]]);
    expect(apiService.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it('does not navigate after the actor changes during confirmation', async () => {
    let finishConfirmation!: (confirmed: boolean) => void;
    confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishConfirmation = resolve; }));
    const onOpenCaseTasks = vi.fn();
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false, initialRequestId: 7, onOpenCaseTasks };
    const view = render(<SalesRequestsPage {...props} currentUserId={1} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить данные заявки' }));
    await userEvent.click(screen.getByRole('button', { name: 'Открыть задачи дела' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());

    view.rerender(<SalesRequestsPage {...props} currentUserId={2} />);
    await act(async () => { finishConfirmation(true); });

    expect(onOpenCaseTasks).not.toHaveBeenCalled();
  });
});

describe('SalesRequestFunnelSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([
      { id: 1, key: 'new', title: 'Новая', sortOrder: 1, finalKind: 'None', rules: [{ id: 5, title: 'Принять заявку', dueInMinutes: 30 }] },
    ]);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([{ id: 1, name: 'Аня', email: 'a@x' }]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
  });

  it('is hidden without the configure right and saves edited rules for admins', async () => {
    const { unmount } = render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await screen.findByText('Заявок нет.');
    expect(screen.queryByRole('button', { name: 'Настройка воронки' })).toBeNull();
    unmount();

    vi.mocked(apiService.replaceSalesRequestRules).mockResolvedValue([]);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);
    await userEvent.click(await screen.findByRole('button', { name: 'Настройка воронки' }));
    await userEvent.click(await screen.findByRole('button', { name: /правил: 1/ }));
    await userEvent.selectOptions(screen.getByLabelText('Исполнитель правила'), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правила' }));

    await waitFor(() =>
      expect(apiService.replaceSalesRequestRules).toHaveBeenCalledWith(1, [{ title: 'Принять заявку', assigneeUserId: 1, dueInMinutes: 30, amountGreaterThan: null, source: null, requestType: null }]),
    );
  });
});

describe('SalesRequestFunnelSettings auto advance', () => {
  it('creates a closing stage with the selected outcome and shows it on the closed board', async () => {
    vi.clearAllMocks();
    const added: SalesRequestStatusItem = {
      id: 12, key: 'custom', title: 'Клиент отложил решение', sortOrder: 4, finalKind: 'Failure', rules: [],
    };
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValueOnce(statuses)
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({ total: 0, stageCounts: [] });
    vi.mocked(apiService.saveSalesRequestStatus).mockRejectedValueOnce(new Error('Ошибка сохранения')).mockResolvedValue(added);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);
    await userEvent.click(screen.getByRole('button', { name: 'Настройка воронки' }));
    const settings = within(screen.getByTestId('sales-request-funnel-settings'));
    const type = settings.getByRole('combobox', { name: 'Тип нового этапа' });
    const title = settings.getByRole('textbox', { name: 'Название нового этапа' });
    await userEvent.selectOptions(type, 'Success');
    expect(settings.getByText(/потребуется подтверждённая оплата/)).toBeTruthy();
    await userEvent.selectOptions(type, 'Failure');
    await userEvent.type(title, ` ${added.title} `);
    const save = settings.getByRole('button', { name: 'Добавить этап' });
    await userEvent.click(save);
    expect(title).toHaveProperty('value', ` ${added.title} `);
    expect(type).toHaveProperty('value', 'Failure');
    expect(settings.queryByRole('button', { name: new RegExp(added.title) })).toBeNull();
    await userEvent.click(save);
    expect(await settings.findByRole('button', { name: /Клиент отложил решение.*Закрытие без результата/ })).toBeTruthy();
    expect(apiService.saveSalesRequestStatus).toHaveBeenLastCalledWith(null, { title: added.title, finalKind: 'Failure' });
    expect(type).toHaveProperty('value', 'None');
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    await board.findByRole('heading', { name: 'Новая' });
    expect(board.queryByRole('heading', { name: added.title })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Закрытые' }));
    expect(await board.findByRole('heading', { name: added.title })).toBeTruthy();
    expect(apiService.transitionSalesRequest).not.toHaveBeenCalled();
  });

  it('keeps a disabled final stage visible in closed requests and lets an admin enable it again', async () => {
    vi.clearAllMocks();
    const final = { ...statuses[1], id: 9, title: 'Закрыто вручную', sortOrder: 9, isActive: true };
    let current = final;
    vi.mocked(apiService.getSalesRequestStatuses).mockImplementation(async () => [...statuses, current]);
    vi.mocked(apiService.saveSalesRequestStatus).mockImplementation(async (_id, patch) => {
      current = { ...current, isActive: patch.isActive ?? current.isActive };
      return current;
    });
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockImplementation(async query => ({
      total: 1, page: 1, pageSize: 50, items: [query.closed ? request({ statusId: 9, finalKind: 'Success' }) : request()],
    }));
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail());
    vi.mocked(apiService.getSalesRequestStageCounts).mockImplementation(async query => ({
      total: 1, stageCounts: [{ statusId: query.closed ? 9 : 1, total: 1 }],
    }));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);
    await userEvent.click(screen.getByRole('button', { name: 'Настройка воронки' }));
    const settings = within(screen.getByTestId('sales-request-funnel-settings'));
    await userEvent.click(await settings.findByRole('button', { name: /^Закрыто вручную/ }));
    await userEvent.click(settings.getByRole('button', { name: 'Отключить этап' }));
    expect(await settings.findByRole('button', { name: 'Включить этап' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    await userEvent.click(await board.findByRole('button', { name: /№7 · Иванов Иван/ }));
    const card = within(await screen.findByTestId('sales-request-detail'));
    expect(card.queryByRole('button', { name: 'Закрыто вручную' })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Закрытые' }));
    const historical = within(await board.findByRole('region', { name: final.title }));
    expect(await historical.findByRole('button', { name: /№7 · Иванов Иван/ })).toBeTruthy();
    await userEvent.click(settings.getByRole('button', { name: 'Включить этап' }));
    expect(await settings.findByRole('button', { name: 'Отключить этап' })).toBeTruthy();
    expect(apiService.saveSalesRequestStatus).toHaveBeenNthCalledWith(1, 9, { isActive: false });
    expect(apiService.saveSalesRequestStatus).toHaveBeenNthCalledWith(2, 9, { isActive: true });
  });

  it('renames a stage on the board and in an open request after a successful save', async () => {
    vi.clearAllMocks();
    const original = { ...statuses[0], rules: [{ id: 5, title: 'Принять заявку', dueInMinutes: 30 }] };
    const renamed = { ...original, title: 'Первичная консультация' };
    let finishReload: (value: SalesRequestStatusItem[]) => void = () => {};
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValueOnce([original, ...statuses.slice(1)])
      .mockImplementationOnce(() => new Promise(resolve => { finishReload = resolve; }));
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 1, page: 1, pageSize: 10, items: [request()] });
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({ total: 1, stageCounts: [{ statusId: 1, total: 1 }] });
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail());
    vi.mocked(apiService.saveSalesRequestStatus).mockResolvedValue({ ...renamed, rules: [] });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);
    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(screen.getByRole('region', { name: 'Доска заявок' }));
    await userEvent.click(await board.findByRole('button', { name: /№7 · Иванов Иван/ }));
    const card = within(await screen.findByTestId('sales-request-detail'));
    expect(card.getByText(/^Новая ·/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Настройка воронки' }));
    const settings = within(screen.getByTestId('sales-request-funnel-settings'));
    await userEvent.click(settings.getByRole('button', { name: /^Новая/ }));
    const input = settings.getByRole('textbox', { name: 'Название этапа' });
    await userEvent.clear(input);
    await userEvent.type(input, '  Первичная консультация  ');
    await userEvent.click(settings.getByRole('button', { name: 'Сохранить название' }));

    expect(await board.findByRole('heading', { name: renamed.title })).toBeTruthy();
    expect(card.getByText(/^Первичная консультация ·/)).toBeTruthy();
    expect(within(screen.getByRole('combobox', { name: 'Статус' })).getByRole('option', { name: renamed.title })).toBeTruthy();
    expect(settings.getByRole('button', { name: /Первичная консультация.*правил: 1/ })).toBeTruthy();
    expect(apiService.saveSalesRequestStatus).toHaveBeenCalledExactlyOnceWith(1, { title: renamed.title });
    expect(apiService.transitionSalesRequest).not.toHaveBeenCalled();
    await act(async () => finishReload([renamed, ...statuses.slice(1)]));
  });

  it('updates the board order only after the stage order is saved', async () => {
    vi.clearAllMocks();
    const consultation = { ...statuses[0], id: 9, key: 'consult', title: 'Консультация', sortOrder: 9 };
    const saved = { ...consultation, sortOrder: 0 };
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValueOnce([...statuses, consultation])
      .mockResolvedValue([saved, ...statuses]);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
    vi.mocked(apiService.getSalesRequestStageCounts).mockResolvedValue({ total: 0, stageCounts: [] });
    vi.mocked(apiService.saveSalesRequestStatus).mockRejectedValueOnce(new Error('Ошибка сохранения')).mockResolvedValue(saved);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);

    await userEvent.click(screen.getByRole('button', { name: 'Доска' }));
    const board = within(await screen.findByRole('region', { name: 'Доска заявок' }));
    const headings = () => board.getAllByRole('heading').map(heading => heading.textContent);
    await waitFor(() => expect(headings()).toEqual(['Новая', 'Консультация']));
    await userEvent.click(screen.getByRole('button', { name: 'Настройка воронки' }));
    const settings = within(screen.getByTestId('sales-request-funnel-settings'));
    await userEvent.click(settings.getByRole('button', { name: /^Консультация/ }));
    const input = settings.getByRole('spinbutton', { name: 'Порядок этапа' });
    await userEvent.clear(input);
    await userEvent.type(input, '0');
    const save = settings.getByRole('button', { name: 'Сохранить порядок' });
    await userEvent.click(save);
    expect(headings()).toEqual(['Новая', 'Консультация']);
    expect(input).toHaveProperty('value', '0');
    await userEvent.click(save);
    await waitFor(() => expect(headings()).toEqual(['Консультация', 'Новая']));
    expect(apiService.saveSalesRequestStatus).toHaveBeenLastCalledWith(9, { sortOrder: 0 });
    expect(apiService.getSalesRequestStageCounts).toHaveBeenCalledTimes(1);
  });

  it('saves the auto advance target of a working status', async () => {
    vi.clearAllMocks();
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([
      { id: 1, key: 'prep', title: 'Подготовка', sortOrder: 1, finalKind: 'None', rules: [] },
      { id: 2, key: 'sent', title: 'Отправлено', sortOrder: 2, finalKind: 'None', rules: [] },
    ]);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
    vi.mocked(apiService.saveSalesRequestStatus).mockResolvedValue(statuses[0]);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);

    await userEvent.click(await screen.findByRole('button', { name: 'Настройка воронки' }));
    await userEvent.click(await screen.findByRole('button', { name: /Подготовка/ }));
    await userEvent.selectOptions(screen.getByLabelText('Автопереход'), '2');

    await waitFor(() => expect(apiService.saveSalesRequestStatus).toHaveBeenCalledWith(1, { autoAdvanceToStatusId: 2 }));
  });
});

describe('SalesRequestFunnelSettings conditions and SLA', () => {
  it('saves a rule condition and the stage SLA', async () => {
    vi.clearAllMocks();
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue([
      { id: 1, key: 'new', title: 'Новая', sortOrder: 1, finalKind: 'None', rules: [{ id: 5, title: 'Принять заявку', dueInMinutes: 30 }] },
    ]);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 0, page: 1, pageSize: 50, items: [] });
    vi.mocked(apiService.replaceSalesRequestRules).mockResolvedValue([]);
    vi.mocked(apiService.saveSalesRequestStatus).mockResolvedValue(statuses[0]);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} allowConfigure />);

    await userEvent.click(await screen.findByRole('button', { name: 'Настройка воронки' }));
    await userEvent.click(await screen.findByRole('button', { name: /правил: 1/ }));
    await userEvent.type(screen.getByLabelText('Условие: сумма больше'), '50000');
    await userEvent.selectOptions(screen.getByLabelText('Условие: источник'), 'Avito');
    await userEvent.type(screen.getByLabelText('SLA в минутах'), '120');
    await userEvent.tab();
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить правила' }));

    await waitFor(() =>
      expect(apiService.replaceSalesRequestRules).toHaveBeenCalledWith(1, [
        { title: 'Принять заявку', assigneeUserId: null, dueInMinutes: 30, amountGreaterThan: 50000, source: 'Avito', requestType: null },
      ]),
    );
    await waitFor(() => expect(apiService.saveSalesRequestStatus).toHaveBeenCalledWith(1, { slaMinutes: 120 }));
  });
});
