import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SalesRequestsPage } from './SalesRequestsPage';
import { apiService } from '../../services/api';
import type { SalesRequestItem, SalesRequestStatusItem } from '../../types';
import { formatLocalYMD } from '../../utils/dateUtils';
import { documentCopyTestSession } from '../../test/documentCopySession';

const confirm = vi.fn().mockResolvedValue(true);
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: vi.fn(),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => toast,
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm, prompt: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getSalesRequestStatuses: vi.fn(),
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { resolve, reject, promise };
}

describe('SalesRequestsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useUserTimeZone).mockReturnValue('Europe/Samara');
    vi.mocked(apiService.searchSalesRequestClients).mockReset();
    vi.mocked(apiService.getSalesRequestClientCases).mockReset();
    vi.mocked(apiService.createSalesRequest).mockReset();
    confirm.mockResolvedValue(true);
    vi.mocked(apiService.getSalesRequestStatuses).mockResolvedValue(statuses);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([{ id: 1, name: 'Аня', email: 'a@x' }]);
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 1, page: 1, pageSize: 50, items: [request()] });
    vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail());
  });

  describe('REQ-01 request access', () => {
    const props = { currentUserId: 1, allowCreate: true, allowEdit: true, allowAnalytics: true };
    const report = { total: 7, succeeded: 2, failed: 1, inProgress: 4, conversionPercent: 29,
      wonAmount: 55000, lostAmount: 100, bySource: [], lossByStage: [] };

    it('opens the deep link after the StrictMode remount', async () => {
      render(<StrictMode><SalesRequestsPage {...props} initialRequestId={7} /></StrictMode>);
      expect(await screen.findByTestId('sales-request-detail')).toBeTruthy();
    });

    it('removes the entire workspace when the server denies the list and retries with clean state', async () => {
      render(<SalesRequestsPage {...props} initialRequestId={7} />);
      await screen.findByTestId('sales-request-detail');
      await userEvent.click(screen.getByText('Новая заявка'));
      fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: 'Черновик до запрета' } });
      vi.mocked(apiService.getSalesRequests).mockRejectedValueOnce(new Error('HTTP 403'));
      fireEvent.change(screen.getByLabelText('Поиск'), { target: { value: 'Поиск до запрета' } });
      const retry = await screen.findByRole('button', { name: 'Повторить проверку доступа' });
      expect(screen.queryByTestId('sales-request-detail')).toBeNull();
      expect(screen.queryByLabelText('Суть запроса')).toBeNull();
      expect(screen.queryByText('Иванов Иван')).toBeNull();
      await userEvent.click(retry);
      await screen.findByTestId('sales-request-detail');
      expect(screen.queryByDisplayValue('Черновик до запрета')).toBeNull();
      expect(screen.getByLabelText('Поиск')).toHaveProperty('value', '');
    });

    it.each(['employee', 'scope', 'login'] as const)('isolates the list, report and draft after changing %s', async change => {
      const session = documentCopyTestSession();
      try {
        const late = deferred<Awaited<ReturnType<typeof apiService.getSalesRequests>>>();
        vi.mocked(apiService.getSalesRequestReport).mockResolvedValue(report);
        const view = render(<SalesRequestsPage {...props} requestAccessKey="all" />);
        await screen.findByText('Иванов Иван');
        await userEvent.click(screen.getByText('Отчёт за месяц'));
        await screen.findByTestId('sales-requests-report');
        await userEvent.click(screen.getByText('Новая заявка'));
        fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: 'Предыдущий черновик' } });
        vi.mocked(apiService.getSalesRequests).mockReturnValueOnce(late.promise)
          .mockResolvedValue({ total: 1, page: 1, pageSize: 50, items: [request({ id: 9, clientName: 'Доступная запись' })] });
        fireEvent.change(screen.getByLabelText('Поиск'), { target: { value: 'Старый поиск' } });
        await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenCalledTimes(2));
        if (change === 'login') session.replace();
        view.rerender(<SalesRequestsPage {...props} requestAccessKey={change === 'scope' ? 'own' : 'all'}
          currentUserId={change === 'employee' ? 2 : 1} />);
        expect(screen.queryByText('Иванов Иван')).toBeNull();
        expect(screen.queryByTestId('sales-requests-report')).toBeNull();
        expect(screen.queryByDisplayValue('Предыдущий черновик')).toBeNull();
        expect(screen.getByLabelText('Поиск')).toHaveProperty('value', '');
        await screen.findByText('Доступная запись');
        await act(async () => late.resolve({ total: 1, page: 1, pageSize: 50, items: [request()] }));
        expect(screen.queryByText('Иванов Иван')).toBeNull();
        expect(screen.getByText('Доступная запись')).toBeTruthy();
      } finally {
        session.restore();
      }
    });

    it('drops a report arriving after analytics access is withdrawn and restored', async () => {
      const late = deferred<typeof report>();
      vi.mocked(apiService.getSalesRequestReport).mockReturnValueOnce(late.promise);
      const view = render(<SalesRequestsPage {...props} />);
      await userEvent.click(await screen.findByText('Отчёт за месяц'));
      view.rerender(<SalesRequestsPage {...props} allowAnalytics={false} />);
      view.rerender(<SalesRequestsPage {...props} />);
      await act(async () => late.resolve(report));
      expect(screen.queryByTestId('sales-requests-report')).toBeNull();
    });

    it.each(['access', 'login', 'refresh'] as const)('rechecks the original approval for case navigation after %s', async change => {
      const session = documentCopyTestSession();
      try {
        const pending = deferred<boolean>();
        const onOpenCaseTasks = vi.fn();
        confirm.mockReturnValueOnce(pending.promise);
        vi.mocked(apiService.getSalesRequest).mockResolvedValue(detail(request({ clientCaseId: 45 })));
        const original = <SalesRequestsPage {...props} initialRequestId={7} onOpenCaseTasks={onOpenCaseTasks} />;
        const view = render(original);
        await userEvent.click(await screen.findByText('Изменить данные заявки'));
        await userEvent.click(screen.getByText('Открыть задачи дела'));
        if (change === 'access') {
          view.rerender(<SalesRequestsPage {...props} initialRequestId={7} />);
          view.rerender(original);
        } else if (change === 'login') session.replace();
        else session.refresh();
        await act(async () => pending.resolve(true));
        expect(onOpenCaseTasks).toHaveBeenCalledTimes(change === 'refresh' ? 1 : 0);
        expect(apiService.createSalesRequestTask).not.toHaveBeenCalled();
      } finally {
        session.restore();
      }
    });

    it.each([403, 404])('UX-01 clears the route and the previously loaded card after HTTP %i', async status => {
      const onDetailClose = vi.fn();
      vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce(detail(request({ clientCaseId: 45 })))
        .mockRejectedValueOnce(new Error(`HTTP ${status}`));
      render(<SalesRequestsPage {...props} initialRequestId={7} onOpenCaseTasks={vi.fn()} onDetailClose={onDetailClose} />);
      await screen.findByText('Открыть задачи дела');
      await userEvent.click(screen.getByText('Иванов Иван'));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(onDetailClose).toHaveBeenCalledOnce();
      expect(screen.queryByTestId('sales-request-detail')).toBeNull();
      expect(screen.queryByText('Иванов Иван')).toBeNull();
    });

    it('does not force a transition after the request was closed during confirmation', async () => {
      const pending = deferred<boolean>();
      confirm.mockReturnValueOnce(pending.promise);
      vi.mocked(apiService.transitionSalesRequest).mockRejectedValueOnce(new Error('Есть незакрытые задачи.'));
      render(<SalesRequestsPage {...props} initialRequestId={7} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Брошен' }));
      expect(confirm).toHaveBeenCalledOnce();
      await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      await act(async () => pending.resolve(true));
      expect(apiService.transitionSalesRequest).toHaveBeenCalledOnce();
    });
  });

  it('lists requests with status and responsible names', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);

    expect(await screen.findByText('Иванов Иван')).toBeTruthy();
    expect((await screen.findAllByText('Аня')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Отчёт за месяц' })).toBeNull();
  });

  it('opens the next page and resets pagination when filtering', async () => {
    vi.mocked(apiService.getSalesRequests).mockResolvedValue({ total: 51, page: 1, pageSize: 50, items: [request()] });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Следующие заявки' }));
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Call');
    await waitFor(() => expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, source: 'Call' })));
  });

  it('UX-01 protects an unfinished request and clears its deep link on close', async () => {
    const onDetailClose = vi.fn();
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} onDetailClose={onDetailClose} />);
    await userEvent.click(await screen.findByText('Изменить данные заявки'));
    expect(screen.getByTestId('sales-requests-page').getAttribute('data-unsaved')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(screen.getByTestId('sales-requests-page').getAttribute('data-unsaved')).toBe('false');
    expect(onDetailClose).toHaveBeenCalledOnce();
  });

  it('opens the request from a task link', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);

    expect(await screen.findByTestId('sales-request-detail')).toBeTruthy();
    expect(apiService.getSalesRequest).toHaveBeenCalledWith(7);
  });

  it.each([true, false])('shows a task link only with task access: %s', async (canOpenTasks) => {
    vi.mocked(apiService.getSalesRequest).mockResolvedValue({
      ...detail(),
      tasks: [{ id: 91, title: 'Уточнить сведения', status: 'new', assigneeName: 'Аня', dueAt: '2026-10-27T09:00:00Z', canOpen: true }],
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

  describe('REQ-06 request tasks', () => {
    const props = { initialRequestId: 7, currentUserId: 1, canOpenTasks: true, allowCreate: false, allowEdit: false, allowAnalytics: false };
    const task = { id: 91, title: 'Проверить договор', status: 'new' as const, assigneeUserId: 1, assigneeName: 'Аня', dueAt: '2026-10-27T17:00:00' };

    it('counts only accessible active assignments and preserves the entire request history', async () => {
      vi.mocked(apiService.getSalesRequest).mockResolvedValue({
        ...detail(),
        tasks: [
          { ...task, status: 'onApproval', canOpen: true },
          { ...task, id: 92, title: 'Доработать', status: 'revision', canOpen: true },
          { ...task, id: 93, title: 'Задача коллеги', assigneeUserId: 2, assigneeName: 'Борис', canOpen: true },
          { ...task, id: 94, title: 'Закрыт доступ', canOpen: false },
          { ...task, id: 95, title: 'Без признака доступа' },
          { ...task, id: 0, title: 'Неверный номер', canOpen: true },
          { ...task, id: 96, title: 'Выполненная', status: 'done', canOpen: true },
          { ...task, id: 97, title: 'Отменённая', status: 'cancelled', canOpen: false },
        ],
      });
      const view = render(<SalesRequestsPage {...props} />);
      const section = within(await screen.findByTestId('sales-request-tasks'));
      expect(section.getByText('Мои активные (2)')).toBeTruthy();
      expect(section.getByRole('heading', { name: 'Активные (6)' })).toBeTruthy();
      expect(section.getByRole('heading', { name: 'Закрытые (2)' })).toBeTruthy();
      const active = within(section.getByRole('list', { name: 'Активные' }));
      const closed = within(section.getByRole('list', { name: 'Закрытые' }));
      expect(active.getAllByRole('link').map(link => link.textContent)).toEqual([task.title, 'Доработать', 'Задача коллеги']);
      for (const title of ['Закрыт доступ', 'Без признака доступа', 'Неверный номер']) {
        expect(active.getByText(new RegExp(title))).toBeTruthy();
      }
      expect(closed.getByRole('link', { name: 'Выполненная' }).getAttribute('href')).toBe('/tasks/96');
      expect(closed.getByText(/Отменённая/)).toBeTruthy();
      expect(closed.queryByRole('link', { name: 'Отменённая' })).toBeNull();

      view.rerender(<SalesRequestsPage {...props} canOpenTasks={false} />);
      expect(screen.queryByRole('link', { name: task.title })).toBeNull();
      expect(screen.queryByText(/Мои активные/)).toBeNull();
      expect(screen.getByText(/Проверить договор/)).toBeTruthy();
    });

    it('discards previous links and recounts after task scope is narrowed', async () => {
      vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce({ ...detail(), tasks: [{ ...task, canOpen: true }] });
      const view = render(<SalesRequestsPage {...props} requestAccessKey="tasks-all" />);
      await screen.findByRole('link', { name: task.title });
      expect(screen.getByText('Мои активные (1)')).toBeTruthy();
      const next = deferred<Awaited<ReturnType<typeof apiService.getSalesRequest>>>();
      vi.mocked(apiService.getSalesRequest).mockReturnValueOnce(next.promise);
      view.rerender(<SalesRequestsPage {...props} requestAccessKey="tasks-own" />);
      expect(screen.queryByRole('link', { name: task.title })).toBeNull();
      expect(screen.queryByText(/Мои активные/)).toBeNull();
      await act(async () => next.resolve({ ...detail(), tasks: [{ ...task, canOpen: false }] }));
      expect(await screen.findByText('Мои активные (0)')).toBeTruthy();
      expect(screen.getByText(/Проверить договор/)).toBeTruthy();
      expect(screen.queryByRole('link', { name: task.title })).toBeNull();
    });

    it('uses the profile date and UTC deadline instant and never flags closed tasks', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      try {
        vi.mocked(useUserTimeZone).mockReturnValue('Asia/Novosibirsk');
        vi.setSystemTime(new Date('2026-10-27T16:59:45Z'));
        vi.mocked(apiService.getSalesRequest).mockResolvedValue({
          ...detail(),
          tasks: [
            { ...task, canOpen: true },
            { ...task, id: 92, title: 'Согласовано', status: 'approved', dueAt: '2026-10-27T17:30:00Z', canOpen: true },
            { ...task, id: 93, title: 'Выполнено', status: 'done', dueAt: '2026-10-26T12:30:00Z', canOpen: true },
          ],
        });
        const view = render(<SalesRequestsPage {...props} />);
        const section = within(await screen.findByTestId('sales-request-tasks'));
        expect(section.getByText(/до 28\.10\.2026.*00:00/)).toBeTruthy();
        expect(section.queryByText(/Сегодня|Просрочена/)).toBeNull();
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(section.getByText(/Просрочена.*00:00/).className).toContain('text-rose-');
        expect(section.getByText(/Сегодня.*00:30/).className).toContain('text-amber-');
        expect(within(section.getByRole('list', { name: 'Закрытые' })).queryByText(/Сегодня|Просрочена/)).toBeNull();
        view.unmount();
      } finally {
        vi.useRealTimers();
      }
    });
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
    vi.mocked(apiService.getSalesRequestReport).mockResolvedValue({ total: 0, succeeded: 0, failed: 0, inProgress: 0, conversionPercent: 0, wonAmount: 0, lostAmount: 0, bySource: [], lossByStage: [] });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    await userEvent.click(await screen.findByRole('button', { name: 'Отчёт за месяц' }));

    expect(apiService.getSalesRequestReport).toHaveBeenCalledWith(formatLocalYMD(new Date(today.getFullYear(), today.getMonth(), 1)), formatLocalYMD(today));
  });

  describe('REQ-04 quick creation', () => {
    const props = { allowCreate: true, allowEdit: false, allowAnalytics: false, currentUserId: 1 };
    const client = { id: 3, name: 'Петров Пётр', phone: '+7 (900) 111-22-33', email: 'petrov@example.test', casesCount: 0 };
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

    async function fillNewClient() {
      await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
      change('Источник заявки', 'Call');
      change('Суть запроса', ' Консультация ');
      await userEvent.click(screen.getByRole('button', { name: '+ Добавить нового' }));
      change('ФИО нового клиента', client.name);
      change('Телефон нового клиента', '89001112233');
      change('Email нового клиента', client.email);
    }

    it('keeps the draft after 409, finds namesakes by phone and submits only the chosen client ID', async () => {
      vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValueOnce([
        { id: 1, name: 'Аня', email: 'a@x' }, { id: 2, name: 'Лев', email: 'l@x' },
      ]);
      const duplicate = 'Клиент с таким телефоном уже есть. Выберите его из списка.';
      vi.mocked(apiService.createSalesRequest)
        .mockRejectedValueOnce(new Error(`HTTP 409 - ${JSON.stringify({ message: duplicate })}`))
        .mockResolvedValueOnce(request({ clientId: client.id }));
      vi.mocked(apiService.searchSalesRequestClients).mockResolvedValue([
        { ...client, id: 2, email: 'other@example.test' }, client,
      ]);
      vi.mocked(apiService.getSalesRequestClientCases).mockResolvedValueOnce({ items: [], hasMore: false });
      render(<SalesRequestsPage {...props} />);
      await fillNewClient();
      change('Тип заявки', 'PerCase');
      change('Ответственный по заявке', '2');
      change('Комментарий к заявке', ' Перезвонить ');
      change('Сумма заявки', '123,45');
      const fields = { source: 'Call', type: 'PerCase', responsibleUserId: 2, summary: 'Консультация', comment: 'Перезвонить', amount: 123.45 };
      await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(duplicate, 'Заявки'));
      expect(apiService.createSalesRequest).toHaveBeenCalledWith({
        ...fields, newClientName: client.name, newClientPhone: '89001112233', newClientEmail: client.email,
      });
      await userEvent.click(screen.getByRole('button', { name: 'Вернуться к поиску клиента' }));
      expect(screen.getByLabelText('Поиск клиента')).toHaveProperty('value', '89001112233');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
      await userEvent.click(screen.getByRole('button', { name: '+ Добавить нового' }));
      expect(screen.getByLabelText('ФИО нового клиента')).toHaveProperty('value', client.name);
      expect(screen.getByLabelText('Телефон нового клиента')).toHaveProperty('value', '89001112233');
      expect(screen.getByLabelText('Email нового клиента')).toHaveProperty('value', client.email);
      await userEvent.click(screen.getByRole('button', { name: 'Вернуться к поиску клиента' }));
      const chosen = await screen.findByRole('button', { name: /Петров Пётр.*petrov@example\.test.*№3/ });
      expect(screen.getByRole('button', { name: /Петров Пётр.*other@example\.test.*№2/ })).toBeTruthy();
      expect(apiService.searchSalesRequestClients).toHaveBeenLastCalledWith('89001112233');
      await userEvent.click(chosen);
      expect(screen.getByTestId('sales-request-create').textContent).toContain('petrov@example.test · №3');
      expect(apiService.createSalesRequest).toHaveBeenCalledOnce();
      await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
      await screen.findByTestId('sales-request-detail');
      expect(apiService.createSalesRequest).toHaveBeenCalledTimes(2);
      expect(apiService.createSalesRequest).toHaveBeenLastCalledWith({ ...fields, clientId: client.id });
      expect(screen.queryByTestId('sales-request-create')).toBeNull();
    });

    it('leaves automatic type and current employee to the server and blocks repeated clicks', async () => {
      const pending = deferred<SalesRequestItem>();
      vi.mocked(apiService.createSalesRequest).mockReturnValueOnce(pending.promise);
      render(<SalesRequestsPage {...props} />);
      await fillNewClient();
      expect(screen.getByLabelText('Тип заявки')).toHaveProperty('value', '');
      expect(screen.getByLabelText('Ответственный по заявке')).toHaveProperty('value', '');
      expect(screen.getByRole('option', { name: 'Текущий сотрудник · Аня' })).toBeTruthy();
      const save = screen.getByRole('button', { name: 'Сохранить' });
      act(() => { save.click(); save.click(); });
      expect(apiService.createSalesRequest).toHaveBeenCalledOnce();
      const [payload] = vi.mocked(apiService.createSalesRequest).mock.calls[0];
      expect(payload).not.toHaveProperty('type');
      expect(payload).not.toHaveProperty('responsibleUserId');
      expect(screen.getByTestId('sales-request-create')).toHaveProperty('disabled', true);
      await act(async () => pending.resolve(request()));
      await screen.findByTestId('sales-request-detail');
      expect(apiService.createSalesRequest).toHaveBeenCalledOnce();
    });

    it('hides obsolete results immediately, retries a failed search and ignores a late response', async () => {
      const late = deferred<typeof client[]>();
      vi.mocked(apiService.searchSalesRequestClients)
        .mockResolvedValueOnce([client])
        .mockReturnValueOnce(late.promise)
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValueOnce([{ ...client, id: 5, name: 'Актуальный клиент' }]);
      render(<SalesRequestsPage {...props} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
      change('Поиск клиента', 'Пет');
      await screen.findByRole('button', { name: /Петров Пётр/ });
      change('Поиск клиента', 'задержка');
      expect(screen.queryByRole('button', { name: /Петров Пётр/ })).toBeNull();
      await waitFor(() => expect(apiService.searchSalesRequestClients).toHaveBeenCalledWith('задержка'));
      change('Поиск клиента', 'клиент');
      const retry = await screen.findByRole('button', { name: 'Повторить поиск' });
      expect(screen.queryByText('Клиенты не найдены.')).toBeNull();
      await userEvent.click(retry);
      await screen.findByRole('button', { name: /Актуальный клиент/ });
      expect(apiService.searchSalesRequestClients).toHaveBeenCalledTimes(4);
      expect(apiService.searchSalesRequestClients).toHaveBeenLastCalledWith('клиент');
      await act(async () => late.resolve([client]));
      expect(screen.queryByRole('button', { name: /Петров Пётр/ })).toBeNull();
      expect(screen.getByRole('button', { name: /Актуальный клиент/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Повторить поиск' })).toBeNull();
    });

    it('does not carry a late result into a reopened form with the same search', async () => {
      const late = deferred<typeof client[]>();
      vi.mocked(apiService.searchSalesRequestClients).mockReturnValueOnce(late.promise).mockResolvedValueOnce([]);
      render(<SalesRequestsPage {...props} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
      change('Поиск клиента', 'Петров');
      await waitFor(() => expect(apiService.searchSalesRequestClients).toHaveBeenCalledWith('Петров'));
      await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      await userEvent.click(screen.getByRole('button', { name: 'Новая заявка' }));
      change('Поиск клиента', 'Петров');
      await screen.findByText('Клиенты не найдены.');
      await act(async () => late.resolve([client]));
      expect(screen.getByText('Клиенты не найдены.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Петров Пётр/ })).toBeNull();
    });

    it('ignores a completed save after a change of employee', async () => {
      const pending = deferred<SalesRequestItem>();
      vi.mocked(apiService.createSalesRequest).mockReturnValueOnce(pending.promise);
      const view = render(<SalesRequestsPage {...props} />);
      await fillNewClient();
      await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
      expect(apiService.createSalesRequest).toHaveBeenCalledOnce();
      view.rerender(<SalesRequestsPage {...props} currentUserId={2} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
      change('Суть запроса', 'Другой черновик');
      await act(async () => pending.resolve(request()));
      expect(screen.getByLabelText('Суть запроса')).toHaveProperty('value', 'Другой черновик');
      expect(apiService.getSalesRequests).toHaveBeenCalledTimes(2);
      expect(apiService.getSalesRequest).not.toHaveBeenCalled();
    });
  });

  describe('REQ-04 case pages', () => {
    const clients = [
      { id: 3, name: 'Петров А', phone: '+7 111', email: '', casesCount: 51 },
      { id: 4, name: 'Петров Б', phone: '+7 222', email: '', casesCount: 1 },
    ];
    function cases(first: number, count: number, hasMore: boolean) {
      return { items: Array.from({ length: count }, (_, index) => ({
        id: first + index, caseNumber: String(first + index), title: 'Дело клиента ' + (first + index),
        status: index === 0 ? 'Closed' : 'Open', contractMode: 'Fixed' as const,
      })), hasMore };
    }

    async function openFirstClient() {
      vi.mocked(apiService.searchSalesRequestClients).mockResolvedValue(clients);
      const view = render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Новая заявка' }));
      await userEvent.type(screen.getByLabelText('Поиск клиента'), 'Петров');
      await userEvent.click(await screen.findByRole('button', { name: /Петров А/ }));
      return view;
    }

    it('retries the failed page, keeps the chosen case and can submit the 51st case', async () => {
      const pages = vi.mocked(apiService.getSalesRequestClientCases)
        .mockRejectedValueOnce(new Error('Недоступно'))
        .mockResolvedValueOnce(cases(1, 20, true))
        .mockRejectedValueOnce(new Error('Недоступно'))
        .mockResolvedValueOnce(cases(21, 20, true))
        .mockResolvedValueOnce(cases(41, 11, false));
      vi.mocked(apiService.createSalesRequest).mockResolvedValue(request({ id: 9 }));
      await openFirstClient();
      const retry = () => screen.findByRole('button', { name: 'Повторить загрузку дел' });
      const more = () => screen.findByRole('button', { name: 'Показать ещё дела' });
      await userEvent.click(await retry());
      await userEvent.click(await screen.findByLabelText(/Дело клиента 20/));
      await userEvent.click(await more());
      await userEvent.click(await retry());
      await userEvent.click(await more());
      const last = await screen.findByLabelText(/Дело клиента 51/);
      expect((screen.getByLabelText(/Дело клиента 20/) as HTMLInputElement).checked).toBe(true);
      expect(pages.mock.calls).toEqual([0, 0, 20, 20, 40].map(skip => [3, skip, 20]));
      expect(screen.getAllByRole('radio')).toHaveLength(52);
      expect(screen.queryByRole('button', { name: 'Показать ещё дела' })).toBeNull();
      await userEvent.click(last);
      await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Call');
      await userEvent.type(screen.getByLabelText('Суть запроса'), 'Повторное обращение');
      await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
      expect(apiService.createSalesRequest).toHaveBeenCalledWith(expect.objectContaining({ clientId: 3, clientCaseId: 51 }));
    });

    it.each(['client', 'cancel', 'unmount'])('drops the late page after %s', async change => {
      const late = deferred<ReturnType<typeof cases>>();
      vi.mocked(apiService.getSalesRequestClientCases).mockReturnValueOnce(late.promise).mockResolvedValueOnce(cases(81, 1, false));
      const view = await openFirstClient();
      if (change === 'unmount') view.unmount();
      else if (change === 'cancel') await userEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      else {
        await userEvent.click(screen.getByRole('button', { name: 'изменить' }));
        await userEvent.click(await screen.findByRole('button', { name: /Петров Б/ }));
        await screen.findByLabelText(/Дело клиента 81/);
      }
      await act(async () => late.resolve(cases(21, 20, true)));
      expect(screen.queryByLabelText(/Дело клиента 21/)).toBeNull();
      if (change === 'client') expect(screen.getByLabelText(/Дело клиента 81/)).toBeTruthy();
      expect(toast.error).not.toHaveBeenCalled();
    });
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
      .mockResolvedValueOnce(detail(request({ clientCaseId: 88 })));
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
  it('follows final statuses, combines all stages and filters by current employee without contradictory criteria', async () => {
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} currentUserId={9} />);
    await screen.findByText('Иванов Иван');
    const status = screen.getByLabelText('Статус');
    const scope = screen.getByLabelText('Показать заявки');
    await userEvent.selectOptions(status, '2');
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ statusId: 2, closed: true, page: 1 }));
    expect((scope as HTMLSelectElement).value).toBe('closed');
    await userEvent.selectOptions(status, '1');
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ statusId: 1, closed: false }));
    await userEvent.selectOptions(scope, 'all');
    await userEvent.click(screen.getByRole('button', { name: 'Мои заявки' }));
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ statusId: undefined, closed: undefined, responsibleUserId: 9 }));
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }));
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ closed: false, responsibleUserId: undefined, page: 1 }));
  });

  it('hides stale results on a new query, distinguishes loading from errors and retries with the same filter', async () => {
    const pending = deferred<Awaited<ReturnType<typeof apiService.getSalesRequests>>>();
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await screen.findByText('Иванов Иван');
    vi.mocked(apiService.getSalesRequests).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('Failed to fetch'));
    await userEvent.selectOptions(screen.getByLabelText('Источник'), 'Call');
    expect(screen.queryByText('Иванов Иван')).toBeNull();
    expect(screen.queryByText('Заявок нет.')).toBeNull();
    fireEvent.change(screen.getByLabelText('Поиск'), { target: { value: '  спор  ' } });
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить заявки');
    await act(async () => pending.resolve({ total: 1, page: 1, pageSize: 50, items: [request({ clientName: 'Поздняя заявка' })] }));
    expect(screen.queryByText('Поздняя заявка')).toBeNull();
    await userEvent.click(screen.getByText('Повторить загрузку заявок'));
    expect(apiService.getSalesRequests).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'спор', source: 'Call' }));
    await screen.findByText('Иванов Иван');
  });

  it('returns to the last available page when a transition empties the last page under the current filter', async () => {
    const list = vi.mocked(apiService.getSalesRequests);
    list.mockResolvedValueOnce({ total: 51, page: 1, pageSize: 50, items: [request()] })
      .mockResolvedValueOnce({ total: 51, page: 2, pageSize: 50, items: [request({ clientName: 'Последняя' })] })
      .mockResolvedValueOnce({ total: 50, page: 2, pageSize: 50, items: [] });
    vi.mocked(apiService.transitionSalesRequest).mockResolvedValueOnce(request({ statusId: 3, finalKind: 'Failure' }));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(await screen.findByText('Следующие заявки'));
    await userEvent.click(await screen.findByText('Последняя'));
    await userEvent.click(await screen.findByRole('button', { name: 'Брошен' }));
    await screen.findByText('Иванов Иван');
    expect(list.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 2, 1]);
  });

  it('keeps an unsaved edit on failed conflict reload, then accepts a successful reload', async () => {
    vi.mocked(apiService.updateSalesRequest).mockRejectedValueOnce(new Error('Заявку уже изменили.'));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} />);
    await userEvent.click(await screen.findByText('Изменить данные заявки'));
    fireEvent.change(screen.getByLabelText('Суть запроса (правка)'), { target: { value: 'Ценная правка' } });
    await userEvent.click(screen.getByText('Сохранить правки'));
    vi.mocked(apiService.getSalesRequest).mockRejectedValueOnce(new Error('Failed to fetch'));
    await userEvent.click(await screen.findByText('Загрузить актуальную карточку'));
    expect(screen.getByDisplayValue('Ценная правка')).toBeTruthy();
    expect((screen.getByText('Сохранить правки') as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByText('Загрузить актуальную карточку'));
    await waitFor(() => expect(screen.queryByDisplayValue('Ценная правка')).toBeNull());
  });

  it('does not confirm force closure for a previous request after navigation', async () => {
    const pending = deferred<boolean>();
    confirm.mockReturnValueOnce(pending.promise);
    vi.mocked(apiService.transitionSalesRequest).mockRejectedValueOnce(new Error('По заявке есть незакрытые задачи.'));
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false, currentUserId: 1 };
    const view = render(<SalesRequestsPage {...props} initialRequestId={7} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Брошен' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce(detail(request({ id: 8 })));
    view.rerender(<SalesRequestsPage {...props} initialRequestId={8} />);
    await screen.findByRole('heading', { name: /Заявка №8/ });
    await act(async () => pending.resolve(true));
    expect(apiService.transitionSalesRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps different clients with the same name distinct and sends an explicit type, assignee and comment', async () => {
    vi.mocked(apiService.searchSalesRequestClients).mockResolvedValueOnce([
      { id: 7, name: 'Иванов', phone: '7', email: 'first@example.test', casesCount: 0 },
      { id: 8, name: 'Иванов', phone: '8', email: 'second@example.test', casesCount: 0 },
    ]);
    vi.mocked(apiService.createSalesRequest).mockResolvedValueOnce(request());
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} currentUserId={2} />);
    await userEvent.click(screen.getByText('Новая заявка'));
    fireEvent.change(screen.getByLabelText('Поиск клиента'), { target: { value: 'Ива' } });
    await userEvent.click(await screen.findByRole('button', { name: /second@example.test/ }));
    expect(screen.queryByText(/first@example.test/)).toBeNull();
    expect(apiService.getSalesRequestClientCases).not.toHaveBeenCalled();
    await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Site');
    await userEvent.selectOptions(screen.getByLabelText('Тип заявки'), 'PerCase');
    await userEvent.selectOptions(screen.getByLabelText('Ответственный по заявке'), '1');
    fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: ' Консультация ' } });
    fireEvent.change(screen.getByLabelText('Комментарий к заявке'), { target: { value: ' Перезвонить ' } });
    fireEvent.change(screen.getByLabelText('Сумма заявки'), { target: { value: '123,55' } });
    await userEvent.click(screen.getByText('Сохранить'));
    expect(apiService.createSalesRequest).toHaveBeenCalledWith({
      source: 'Site', type: 'PerCase', responsibleUserId: 1, clientId: 8, summary: 'Консультация', comment: 'Перезвонить', amount: 123.55,
    });
  });

  it('recovers from duplicate phone without losing the request or sending the new-client fields again', async () => {
    const phone = '89001112233';
    vi.mocked(apiService.createSalesRequest).mockRejectedValueOnce(new Error('Клиент с таким телефоном уже есть.')).mockResolvedValueOnce(request());
    vi.mocked(apiService.searchSalesRequestClients).mockResolvedValue([{ id: 9, name: 'Наш клиент', phone, email: '', casesCount: 0 }]);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(screen.getByText('Новая заявка'));
    fireEvent.change(screen.getByLabelText('Поиск клиента'), { target: { value: phone } });
    await userEvent.click(screen.getByText('+ Добавить нового'));
    expect((screen.getByLabelText('Телефон нового клиента') as HTMLInputElement).value).toBe(phone);
    fireEvent.change(screen.getByLabelText('ФИО нового клиента'), { target: { value: 'Новый' } });
    fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: 'Документы' } });
    await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Call');
    await userEvent.click(screen.getByText('Сохранить'));
    expect(toast.error).toHaveBeenCalledWith('Клиент с таким телефоном уже есть.', 'Заявки');
    await userEvent.click(screen.getByText('Вернуться к поиску клиента'));
    await userEvent.click(await screen.findByRole('button', { name: /Наш клиент/ }));
    await userEvent.click(screen.getByText('Сохранить'));
    expect(apiService.createSalesRequest).toHaveBeenCalledTimes(2);
    expect(apiService.createSalesRequest).toHaveBeenLastCalledWith({ clientId: 9, source: 'Call', summary: 'Документы' });
  });

  it('clears outdated client options immediately and can retry a failed search', async () => {
    const search = vi.mocked(apiService.searchSalesRequestClients);
    search.mockResolvedValueOnce([{ id: 1, name: 'Устаревший', phone: '', email: '', casesCount: 0 }])
      .mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce([]);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(screen.getByText('Новая заявка'));
    const field = screen.getByLabelText('Поиск клиента');
    fireEvent.change(field, { target: { value: 'старый' } });
    await screen.findByText('Устаревший');
    fireEvent.change(field, { target: { value: 'новый' } });
    expect(screen.queryByText('Устаревший')).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось найти клиентов');
    expect(screen.queryByText('Клиенты не найдены.')).toBeNull();
    await userEvent.click(screen.getByText('Повторить поиск'));
    await screen.findByText('Клиенты не найдены.');
    expect(search).toHaveBeenLastCalledWith('новый');
  });

  it('handles 51 cases in bounded pages, retries a failed page, and never carries a previous case over to a different client', async () => {
    const clients = [
      { id: 1, name: 'Первый', phone: '', email: '', casesCount: 51 },
      { id: 2, name: 'Второй', phone: '', email: '', casesCount: 0 },
    ];
    vi.mocked(apiService.searchSalesRequestClients).mockResolvedValue(clients);
    const cases = vi.mocked(apiService.getSalesRequestClientCases);
    const items = Array.from({ length: 51 }, (_, i) => ({
      id: i + 1, caseNumber: String(i + 1), title: 'Дело ' + (i + 1), status: i === 50 ? 'Closed' : 'Open', contractMode: 'None' as const,
    }));
    cases.mockResolvedValueOnce({ items: items.slice(0, 20), hasMore: true }).mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce({ items: items.slice(20, 40), hasMore: true }).mockResolvedValueOnce({ items: items.slice(40), hasMore: false });
    vi.mocked(apiService.createSalesRequest).mockResolvedValueOnce(request());
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    await userEvent.click(screen.getByText('Новая заявка'));
    fireEvent.change(screen.getByLabelText('Поиск клиента'), { target: { value: 'Иван' } });
    await userEvent.click(await screen.findByText('Первый'));
    await userEvent.click(await screen.findByText('Показать ещё дела'));
    expect(screen.getAllByRole('radio')).toHaveLength(21);
    await userEvent.click(await screen.findByText('Повторить загрузку дел'));
    await userEvent.click(await screen.findByText('Показать ещё дела'));
    await userEvent.click(await screen.findByLabelText(/Дело 51.*Закрыто/));
    expect(cases.mock.calls).toEqual([[1, 0, 20], [1, 20, 20], [1, 20, 20], [1, 40, 20]]);
    await userEvent.click(screen.getByText('изменить'));
    await userEvent.click(await screen.findByText('Второй'));
    expect(screen.queryByTestId('sales-request-cases')).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Call');
    fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: 'Запрос' } });
    await userEvent.click(screen.getByText('Сохранить'));
    expect(apiService.createSalesRequest).toHaveBeenCalledWith({ source: 'Call', clientId: 2, summary: 'Запрос' });
  });

  it('drops old results, pending creation and lookup when the actor changes', async () => {
    const pending = deferred<SalesRequestItem>();
    vi.mocked(apiService.createSalesRequest).mockReturnValueOnce(pending.promise);
    const props = { allowCreate: true, allowEdit: true, allowAnalytics: false };
    const view = render(<SalesRequestsPage {...props} currentUserId={1} />);
    await userEvent.click(screen.getByText('Новая заявка'));
    await userEvent.click(screen.getByText('+ Добавить нового'));
    fireEvent.change(screen.getByLabelText('ФИО нового клиента'), { target: { value: 'Чужое имя' } });
    fireEvent.change(screen.getByLabelText('Телефон нового клиента'), { target: { value: '89000000000' } });
    fireEvent.change(screen.getByLabelText('Суть запроса'), { target: { value: 'Чужой запрос' } });
    await userEvent.selectOptions(screen.getByLabelText('Источник заявки'), 'Call');
    await userEvent.click(screen.getByText('Сохранить'));
    vi.mocked(apiService.getSalesRequests).mockResolvedValueOnce({ total: 0, page: 1, pageSize: 50, items: [] });
    view.rerender(<SalesRequestsPage {...props} currentUserId={2} />);
    await screen.findByText('Заявок нет.');
    await act(async () => pending.resolve(request({ id: 9 })));
    expect(apiService.getSalesRequest).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sales-request-create')).toBeNull();
    expect(screen.queryByText('Иванов Иван')).toBeNull();
  });

  it('clears the form and ignores old cases on loss of create permission', async () => {
    vi.mocked(apiService.searchSalesRequestClients).mockResolvedValueOnce([{ id: 1, name: 'Тест', phone: '', email: '', casesCount: 2 }]);
    const pending = deferred<Awaited<ReturnType<typeof apiService.getSalesRequestClientCases>>>();
    vi.mocked(apiService.getSalesRequestClientCases).mockReturnValueOnce(pending.promise);
    const props = { allowEdit: false, allowAnalytics: false, currentUserId: 1 };
    const view = render(<SalesRequestsPage {...props} allowCreate />);
    await userEvent.click(screen.getByText('Новая заявка'));
    fireEvent.change(screen.getByLabelText('Поиск клиента'), { target: { value: 'Тест' } });
    await userEvent.click(await screen.findByText('Тест'));
    await screen.findByText('Загружаем дела…');
    view.rerender(<SalesRequestsPage {...props} allowCreate={false} />);
    expect(screen.queryByTestId('sales-request-create')).toBeNull();
    await act(async () => pending.resolve({ items: [{ id: 9, caseNumber: '9', title: 'Старое дело', status: 'Closed', contractMode: 'None' }], hasMore: false }));
    view.rerender(<SalesRequestsPage {...props} allowCreate />);
    await userEvent.click(screen.getByText('Новая заявка'));
    expect((screen.getByLabelText('Поиск клиента') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/Старое дело/)).toBeNull();
  });
  it('counts only personal new tasks, distinguishes cancellation and shows overdue only for open tasks', async () => {
    const task = { canOpen: true, assigneeName: 'Аня', assigneeUserId: 1, dueAt: '2021-05-01T21:30:00' };
    vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce({
      ...detail(),
      tasks: [
        { ...task, id: 1, title: 'Проверить', status: 'new' },
        { ...task, id: 2, title: 'Переделать', status: 'revision', dueAt: '2100-01-01T10:00:00Z' },
        { ...task, id: 3, title: 'Готово', status: 'done' },
        { ...task, id: 4, title: 'Снято', status: 'cancelled' },
        { ...task, id: 5, title: 'Другое', status: 'new', assigneeName: 'Олег', assigneeUserId: 2 },
      ],
    });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} canOpenTasks />);
    const tasks = within(await screen.findByTestId('sales-request-tasks'));
    expect(tasks.getAllByText(/Просрочена/)).toHaveLength(2);
    expect(screen.getByText(/Для успешного завершения/)).toBeTruthy();
    await userEvent.click(screen.getByText('Мои новые (1)'));
    expect(tasks.getAllByRole('link')).toHaveLength(1);
    expect(tasks.getByText(/02.05.2021, 01:30/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Закрытые (2)' }));
    expect(tasks.getByText(/Завершена/)).toBeTruthy();
    expect(tasks.getByText(/Отменена/)).toBeTruthy();
    expect(tasks.queryByText(/Просрочена/)).toBeNull();
    await userEvent.click(screen.getByText('Открытые (3)'));
    expect(tasks.getByText(/На доработке/)).toBeTruthy();
    expect(tasks.queryByText('Готово')).toBeNull();
  });

  it('uses the profile zone for a manual deadline and does not resubmit the task when the follow-up read fails', async () => {
    const dueAt = '2027-04-30T21:30:00.000Z';
    vi.mocked(apiService.createSalesRequestTask).mockResolvedValueOnce({ id: 7, title: 'Звонок', assigneeUserId: 1, assigneeName: 'Аня', status: 'new', dueAt });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} />);
    await userEvent.selectOptions(await screen.findByLabelText('Исполнитель задачи'), '1');
    fireEvent.change(screen.getByLabelText('Текст задачи'), { target: { value: 'Звонок' } });
    fireEvent.change(screen.getByLabelText('Срок задачи'), { target: { value: '2027-05-01T01:30' } });
    vi.mocked(apiService.getSalesRequest).mockRejectedValueOnce(new Error('Failed to fetch'));
    await userEvent.click(screen.getByRole('button', { name: 'Поставить задачу' }));
    expect(apiService.createSalesRequestTask).toHaveBeenCalledWith(7, { title: 'Звонок', assigneeUserId: 1, dueAt });
    expect((screen.getByLabelText('Текст задачи') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Срок задачи') as HTMLInputElement).value).toBe('');
    expect((screen.getByText('Поставить задачу') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('sales-request-tasks').textContent).toContain('Звонок');
  });

  it('keeps manual task input after rejection and omits an unselected deadline', async () => {
    vi.mocked(apiService.createSalesRequestTask).mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} initialRequestId={7} currentUserId={1} />);
    await userEvent.selectOptions(await screen.findByLabelText('Исполнитель задачи'), '1');
    fireEvent.change(screen.getByLabelText('Текст задачи'), { target: { value: 'Уточнить' } });
    await userEvent.click(screen.getByRole('button', { name: 'Поставить задачу' }));
    expect(apiService.createSalesRequestTask).toHaveBeenCalledWith(7, { title: 'Уточнить', assigneeUserId: 1 });
    expect(screen.getByDisplayValue('Уточнить')).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith('Недостаточно прав для выполнения действия.', 'Заявки');
  });

  it('shows conversion by source and losses for the selected period without treating amounts as receipts', async () => {
    const report = {
      total: 2, succeeded: 1, failed: 1, inProgress: 0, conversionPercent: 50, wonAmount: 150, lostAmount: 80,
      bySource: [{ source: 'Site', total: 2, succeeded: 1, conversionPercent: 50 }],
      lossByStage: [{ stage: 'Согласование', count: 1, lostAmount: 80 }],
    };
    vi.mocked(apiService.getSalesRequestReport).mockResolvedValue(report);
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    expect(apiService.getSalesRequestReport).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Отчёт за месяц'));
    const source = within(await screen.findByRole('table', { name: 'Конверсия по источникам' }));
    expect(source.getByText('Сайт')).toBeTruthy();
    expect(source.getByText('50%')).toBeTruthy();
    expect(screen.getByText('Согласование')).toBeTruthy();
    expect(screen.getByText(/Фактические поступления могут отличаться/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Начало отчёта'), { target: { value: '2099-01-01' } });
    expect(apiService.getSalesRequestReport).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toContain('раньше даты начала');
    expect(screen.queryByText('Согласование')).toBeNull();
    fireEvent.change(screen.getByLabelText('Конец отчёта'), { target: { value: '2099-01-01' } });
    await screen.findByText('Согласование');
    expect(apiService.getSalesRequestReport).toHaveBeenLastCalledWith('2099-01-01', '2099-01-01');
  });

  it('fetches a bounded journal on demand, resets pagination on type and date filters and opens the correct request', async () => {
    const event = { id: 42, salesRequestId: 8, kind: 'StatusChanged', fromStatusId: 1, toStatusId: 3, createdAt: '2026-05-01T03:00:00Z', userId: 1, comment: 'Уточнили причину' };
    const journal = vi.mocked(apiService.getSalesRequestJournal);
    journal.mockResolvedValue({ total: 26, page: 1, pageSize: 25, items: [event] });
    render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    expect(journal).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Журнал заявок'));
    await screen.findByText('Уточнили причину');
    expect(screen.getByText('Новая → Брошен')).toBeTruthy();
    expect(journal).toHaveBeenCalledWith({ page: 1, pageSize: 25 });
    await userEvent.click(screen.getByText('Следующие события'));
    expect(journal).toHaveBeenLastCalledWith({ page: 2, pageSize: 25 });
    await userEvent.selectOptions(screen.getByLabelText('Событие заявки'), 'StatusChanged');
    expect(journal).toHaveBeenLastCalledWith({ kind: 'StatusChanged', page: 1, pageSize: 25 });
    fireEvent.change(screen.getByLabelText('Начало журнала'), { target: { value: '2026-05-01' } });
    fireEvent.change(screen.getByLabelText('Конец журнала'), { target: { value: '2026-05-02' } });
    expect(journal).toHaveBeenLastCalledWith({ kind: 'StatusChanged', from: '2026-05-01', to: '2026-05-02', page: 1, pageSize: 25 });
    vi.mocked(apiService.getSalesRequest).mockResolvedValueOnce(detail(request({ id: 8 })));
    await userEvent.click(await screen.findByText('№8'));
    await screen.findByRole('heading', { name: /Заявка №8/ });
    expect(apiService.getSalesRequest).toHaveBeenCalledWith(8);
  });

  it('prevents late journal rows after a denied filter and hides analytics on permission loss', async () => {
    const pending = deferred<Awaited<ReturnType<typeof apiService.getSalesRequestJournal>>>();
    const journal = vi.mocked(apiService.getSalesRequestJournal);
    journal.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    const view = render(<SalesRequestsPage allowCreate allowEdit allowAnalytics />);
    await userEvent.click(screen.getByText('Журнал заявок'));
    await userEvent.selectOptions(screen.getByLabelText('Событие заявки'), 'SlaBreached');
    expect((await screen.findByRole('alert')).textContent).toContain('Недостаточно прав');
    await act(async () => pending.resolve({ page: 1, pageSize: 25, total: 1, items: [
      { id: 1, salesRequestId: 99, kind: 'Created', createdAt: '2026-05-01T03:00:00Z', comment: 'Старое событие' },
    ] }));
    expect(screen.queryByText('Старое событие')).toBeNull();
    journal.mockResolvedValueOnce({ page: 1, pageSize: 25, total: 0, items: [] });
    await userEvent.click(screen.getByText('Обновить журнал'));
    await screen.findByText('Событий нет.');
    view.rerender(<SalesRequestsPage allowCreate allowEdit allowAnalytics={false} />);
    expect(screen.queryByText('Событий нет.')).toBeNull();
    expect(screen.queryByText('Журнал заявок')).toBeNull();
    expect(screen.queryByText('Отчёт за месяц')).toBeNull();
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
