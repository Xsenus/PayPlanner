import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { Payment } from '../../types';
import { Calendar } from './Calendar';

const paymentsResult = {
  payments: [] as Payment[],
  loading: false,
  refreshing: false,
  error: null as string | null,
  createPayment: vi.fn(),
  updatePayment: vi.fn(),
  deletePayment: vi.fn(),
  refresh: vi.fn(),
};

const permissionsState = vi.hoisted(() => ({
  tasksCanView: true,
  paymentsCanView: true,
  calendarCanViewAnalytics: true,
}));

const usePaymentsMock = vi.hoisted(() => vi.fn());
const statsPropsMock = vi.hoisted(() => vi.fn());

function payment(id: number, status: Payment['status'], type: Payment['type'] = 'Income'): Payment {
  return {
    id, type, status, date: '2026-04-30', plannedDate: '2026-04-30', description: 'Платёж', notes: '',
    amount: 1000, paidAmount: 100, outstandingAmount: 900, hasPartialPayment: true, isPaid: false,
    systemNotes: '', rescheduleCount: 0,
  } as Payment;
}

function createPersistedTableSettings(
  columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>,
  defaultPageSize: number,
) {
  const orderedKeys = columns
    .filter((column) => column.defaultVisible !== false)
    .map((column) => column.key);

  return {
    columnOrder: orderedKeys,
    orderedVisibleColumns: orderedKeys,
    visibleColumns: orderedKeys,
    pageSize: defaultPageSize,
    setPageSize: vi.fn(),
    draggingColumn: null,
    toggleColumn: vi.fn(),
    moveColumn: vi.fn(),
    handleColumnDragStart: vi.fn(),
    handleColumnDragOver: vi.fn(),
    handleColumnDrop: vi.fn(),
    handleColumnDragEnd: vi.fn(),
    handleResizeStart: vi.fn(),
    getColumnWidth: (key: string) =>
      columns.find((column) => column.key === key)?.defaultWidth ?? 180,
    getTableWidth: (extraWidth = 0, minimumWidth = 0) =>
      Math.max(
        minimumWidth,
        orderedKeys.reduce(
          (sum, key) => sum + (columns.find((column) => column.key === key)?.defaultWidth ?? 180),
          extraWidth,
        ),
      ),
    resetTableSettings: vi.fn(),
  };
}

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, role: { id: 1 } },
  }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => ({
    calendar: {
      canView: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canViewAnalytics: permissionsState.calendarCanViewAnalytics,
    },
    tasks: {
      canView: permissionsState.tasksCanView,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      canViewAnalytics: true,
      viewScope: 'all',
      visibleUserIds: [],
    },
    payments: {
      canView: permissionsState.paymentsCanView,
      canCreate: permissionsState.paymentsCanView,
      canEdit: permissionsState.paymentsCanView,
      canDelete: permissionsState.paymentsCanView,
      canExport: permissionsState.paymentsCanView,
      canViewAnalytics: permissionsState.paymentsCanView,
      viewScope: 'all',
    },
  }),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string) => key.endsWith('day') ? key : undefined,
    formatMonth: () => 'Апрель 2026',
  }),
}));

vi.mock('../../hooks/usePayments', () => ({
  usePayments: (...args: unknown[]) => {
    usePaymentsMock(...args);
    return paymentsResult;
  },
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getClientBalance: vi.fn().mockResolvedValue({ clientId: 1, balance: 0 }),
    applyClientBalance: vi.fn().mockResolvedValue({ appliedAmount: 0, balance: 0 }),
    updateInvoiceManagedPayment: vi.fn(),
  },
}));

vi.mock('../../hooks/usePersistedTableSettings', () => ({
  usePersistedTableSettings: ({
    columns,
    defaultPageSize,
  }: {
    columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>;
    defaultPageSize: number;
  }) => createPersistedTableSettings(columns, defaultPageSize),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('./CalendarGrid', () => ({
  CalendarGrid: (props: {
    payments: Payment[];
    onEditPayment?: (payment: Payment) => void;
  }) => (
    <div data-testid="calendar-grid">
      {props.payments.map((payment) => (
        <button
          key={payment.id}
          type="button"
          onClick={() => props.onEditPayment?.(payment)}
        >
          {`open-payment-${payment.id}`}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('./PaymentModal', () => ({
  PaymentModal: (props: { isOpen: boolean; payment?: Payment | null }) =>
    props.isOpen ? <div data-testid="calendar-payment-modal">{props.payment?.id ?? 'new'}</div> : null,
}));

vi.mock('./PaymentsTable', () => ({
  PaymentsTable: ({ payments }: { payments: Payment[] }) => (
    <div data-testid="calendar-table-ids">{payments.map(item => item.id).join(',')}</div>
  ),
}));

vi.mock('../MonthRange/MonthRangePicker', () => ({
  MonthRangePicker: () => null,
}));

vi.mock('../Statistics/TwoTypeStats', () => ({
  TwoTypeStats: (props: {
    onCardSelect: (payload: { kind: Payment['type']; metric: string; title: string }) => void;
  }) => {
    statsPropsMock(props);
    return (
      <div data-testid="calendar-analytics">
        <button type="button" onClick={() => props.onCardSelect({ kind: 'Expense', metric: 'pending', title: 'Расходы' })}>
          Расходы в ожидании
        </button>
        {['pending', 'debt', 'overall', 'completed', 'overdue'].map(metric => (
          <button type="button" key={metric} onClick={() => props.onCardSelect({ kind: 'Income', metric, title: metric })}>
            {metric}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('../ui/TableColumnSettings', () => ({
  TableColumnSettings: () => null,
}));

vi.mock('../ui/TablePagination', () => ({
  TablePagination: () => null,
}));

vi.mock('../Tasks/TaskJournal', () => ({
  TaskJournal: ({ initialView }: { initialView?: string }) => (
    <div data-testid="crm-task-calendar">{initialView}</div>
  ),
}));

describe('Calendar integration', () => {
  beforeEach(() => {
    paymentsResult.payments = [];
    paymentsResult.loading = false;
    paymentsResult.refreshing = false;
    paymentsResult.error = null;
    paymentsResult.refresh.mockClear();
    permissionsState.tasksCanView = true;
    permissionsState.paymentsCanView = true;
    permissionsState.calendarCanViewAnalytics = true;
    usePaymentsMock.mockClear();
    statsPropsMock.mockClear();
    localStorage.removeItem('pp.calendar_view');
    localStorage.removeItem('pp.calendar_section_mode');
  });

  it.each(['calendar', 'table'])('waits for the first payment response before showing an empty %s', mode => {
    localStorage.setItem('pp.calendar_view', mode);
    paymentsResult.loading = true;
    const view = render(<Calendar />);
    expect(screen.getByRole('status').textContent).toContain('Загрузка');
    expect(screen.queryByTestId('calendar-grid')).toBeNull();
    expect(screen.queryByTestId('calendar-table-ids')).toBeNull();
    expect(screen.queryByText(/Найдено записей/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    paymentsResult.loading = false;
    view.rerender(<Calendar />);
    const content = mode === 'table' ? 'calendar-table-ids' : 'calendar-grid';
    expect(screen.getByTestId(content)).toBeTruthy();
    if (mode === 'table') expect(screen.getByText('Найдено записей: 0')).toBeTruthy();

    paymentsResult.refreshing = true;
    view.rerender(<Calendar />);
    expect(screen.getByTestId(content)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each(['calendar', 'table'])('retries a failed %s request without displaying a false empty result', mode => {
    localStorage.setItem('pp.calendar_view', mode);
    paymentsResult.error = 'Internal technical error';
    const view = render(<Calendar />);
    expect(screen.getByRole('alert').textContent).toContain('Не удалось загрузить платежи');
    expect(screen.queryByText(/Internal technical error/)).toBeNull();
    expect(screen.queryByText(/Найдено записей/)).toBeNull();
    expect(screen.queryByTestId('calendar-grid')).toBeNull();
    expect(screen.queryByTestId('calendar-table-ids')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить попытку' }));
    expect(paymentsResult.refresh).toHaveBeenCalledTimes(1);
    paymentsResult.error = null;
    paymentsResult.loading = true;
    view.rerender(<Calendar />);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByTestId('calendar-table-ids')).toBeNull();
    expect(screen.queryByTestId('calendar-grid')).toBeNull();
    expect(screen.queryByText(/Найдено записей/)).toBeNull();

    paymentsResult.loading = false;
    paymentsResult.payments = [payment(42, 'Pending')];
    view.rerender(<Calendar />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    if (mode === 'table') {
      expect(screen.getByTestId('calendar-table-ids').textContent).toBe('42');
      expect(screen.getByText('Найдено записей: 1')).toBeTruthy();
    } else {
      expect(screen.getByRole('button', { name: 'open-payment-42' })).toBeTruthy();
    }
  });

  it('keeps the last rows visible during polling and offers retry after a failed refresh', () => {
    paymentsResult.payments = [payment(7, 'Completed')];
    const view = render(<Calendar />);
    paymentsResult.refreshing = true;
    view.rerender(<Calendar />);
    expect(screen.getByRole('button', { name: 'open-payment-7' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();

    paymentsResult.refreshing = false;
    paymentsResult.error = 'Network error';
    view.rerender(<Calendar />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'open-payment-7' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить попытку' }));
    expect(paymentsResult.refresh).toHaveBeenCalledTimes(1);
    expect(usePaymentsMock.mock.lastCall?.[2]).toMatchObject({ enabled: true, pollInterval: 5000 });
  });

  it('labels a partially paid calendar entry and shows only the outstanding amount', async () => {
    const { CalendarGrid } = await vi.importActual<typeof import('./CalendarGrid')>('./CalendarGrid');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    try {
      const partial = { ...payment(1, 'Processing'), date: '2026-04-15', amount: 100,
        hasPartialPayment: true, paidAmount: 40, outstandingAmount: 60 };
      const cancelled = { ...payment(2, 'Cancelled'), date: '2026-04-16', amount: 120 };
      render(<CalendarGrid currentDate={new Date(2026, 3, 15)}
        payments={[partial, cancelled, { ...payment(3, 'Pending'), date: '2026-04-17', amount: 80,
          paidAmount: 0, outstandingAmount: 80, hasPartialPayment: false }]}
        onEditPayment={vi.fn()} />);
      const card = screen.getByRole('group', { name: 'Частично оплачено' });
      expect(card.getAttribute('title')).toBe('Частично оплачено');
      expect(within(card).getByText('60 ₽')).toBeTruthy();
      expect(within(card).getByText(/остаток/i)).toBeTruthy();
      expect(card.textContent).toContain('От общей суммы 100 ₽');
      expect(screen.getByTitle('Есть частично оплаченные')).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Отменено' })).toBeTruthy();
      const pending = within(screen.getByRole('group', { name: 'Ожидается' }));
      expect(pending.getByText('80 ₽')).toBeTruthy();
      expect(pending.queryByText(/остаток/i)).toBeNull();
      expect(screen.getAllByTitle('Есть ожидающиеся')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['pending', '1,2'],
    ['Расходы в ожидании', '6'],
    ['debt', '1,2,3'],
    ['overall', '1,2,3,4'],
    ['completed', '4'],
    ['overdue', '3'],
  ])('opens the matching table rows for %s without cancelled or opposite-type payments', (metric, expected) => {
    paymentsResult.payments = [
      payment(1, 'Pending'), payment(2, 'Processing'), payment(3, 'Overdue'),
      payment(4, 'Completed'), payment(5, 'Cancelled'), payment(6, 'Processing', 'Expense'),
    ];
    render(<Calendar />);
    fireEvent.click(screen.getByRole('button', { name: metric }));
    expect(screen.getByTestId('calendar-table-ids').textContent).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(screen.getByTestId('calendar-table-ids').textContent).toBe('1,2,3,4,5,6');
  });

  it('intersects the selected card with the calendar status, dates and text search', async () => {
    paymentsResult.payments = [
      { ...payment(1, 'Pending'), paidAmount: 0, hasPartialPayment: false }, payment(2, 'Processing'),
      { ...payment(3, 'Processing'), description: 'Другое' }, payment(4, 'Pending'), payment(5, 'Overdue'),
      payment(6, 'Cancelled'), { ...payment(7, 'Completed'), paidAmount: 1000, hasPartialPayment: false },
    ];
    render(<Calendar />);
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'Partial' } });
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '  Платёж  ' } });
    await waitFor(() => expect(statsPropsMock.mock.lastCall?.[0]).toMatchObject({
      filterScope: 'calendar', statusFilter: 'Partial', search: 'Платёж',
      from: usePaymentsMock.mock.lastCall?.[0], to: usePaymentsMock.mock.lastCall?.[1],
    }));
    fireEvent.click(screen.getByRole('button', { name: 'pending' }));
    expect(screen.getByTestId('calendar-table-ids').textContent).toBe('2,4');
    fireEvent.click(screen.getByRole('button', { name: 'debt' }));
    expect(screen.getByTestId('calendar-table-ids').textContent).toBe('2,4,5');
  });

  it('refreshes filtered statistics after a text-only server update without reloading for equivalent payments', async () => {
    const row = payment(1, 'Processing');
    paymentsResult.payments = [row, payment(2, 'Pending')];
    const view = render(<Calendar />);
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'доплата' } });
    await waitFor(() => expect(statsPropsMock.mock.lastCall?.[0]).toMatchObject({ search: 'доплата' }));
    const token = () => statsPropsMock.mock.lastCall?.[0].reloadToken as number;
    const initial = token();
    expect(screen.queryByRole('button', { name: 'open-payment-1' })).toBeNull();
    paymentsResult.payments = [{ ...row, notes: 'Доплата' }, payment(2, 'Pending')];
    view.rerender(<Calendar />);
    await waitFor(() => expect(token()).toBeGreaterThan(initial));
    expect(screen.getByRole('button', { name: 'open-payment-1' })).toBeTruthy();
    const matched = token();
    paymentsResult.payments = [payment(2, 'Pending'), { ...row, notes: 'Доплата' }];
    view.rerender(<Calendar />);
    expect(token()).toBe(matched);
    paymentsResult.payments = [payment(2, 'Pending'), { ...row }];
    view.rerender(<Calendar />);
    await waitFor(() => expect(token()).toBeGreaterThan(matched));
    expect(screen.queryByRole('button', { name: 'open-payment-1' })).toBeNull();
  });

  it('uses Russian accessible labels for month navigation', async () => {
    render(<Calendar />);

    expect(await screen.findByRole('button', { name: 'Предыдущий месяц' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Следующий месяц' })).toBeTruthy();
  });

  it('opens the existing payment modal for invoice-managed payments from the calendar grid', async () => {
    const invoiceManagedPayment = {
      id: 159,
      amount: 25_000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Income',
      status: 'Pending',
      description: 'Оплата по счету',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 25_000,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Invoice',
      invoiceId: 159,
      account: '159',
      client: { id: 12, name: 'Тестовый клиент' },
    } as unknown as Payment;

    paymentsResult.payments = [invoiceManagedPayment];

    render(<Calendar />);

    fireEvent.click(await screen.findByRole('button', { name: 'open-payment-159' }));

    await waitFor(() => {
      expect(screen.getByTestId('calendar-payment-modal').textContent).toContain('159');
    });
  });

  it('switches to the CRM work calendar without mixing it with finance payments', async () => {
    render(<Calendar />);

    fireEvent.click(screen.getByRole('button', { name: 'CRM' }));

    expect((await screen.findByTestId('crm-task-calendar')).textContent).toContain('timeline');
    expect(screen.queryByTestId('calendar-grid')).toBeNull();
    expect(localStorage.getItem('pp.calendar_section_mode')).toBe('crm');
  });

  it('does not restore or show the CRM task calendar when task access is closed', async () => {
    permissionsState.tasksCanView = false;
    localStorage.setItem('pp.calendar_section_mode', 'crm');

    render(<Calendar />);

    expect(screen.queryByRole('button', { name: 'CRM' })).toBeNull();
    expect(screen.queryByTestId('crm-task-calendar')).toBeNull();
    expect(await screen.findByTestId('calendar-grid')).toBeTruthy();

    await waitFor(() => {
      expect(localStorage.getItem('pp.calendar_section_mode')).toBe('finance');
    });
  });

  it('opens the CRM calendar and skips finance requests when payment access is closed', async () => {
    permissionsState.paymentsCanView = false;
    paymentsResult.error = 'Forbidden';
    localStorage.setItem('pp.calendar_section_mode', 'finance');

    render(<Calendar />);

    expect((await screen.findByTestId('crm-task-calendar')).textContent).toContain('timeline');
    expect(screen.queryByRole('button', { name: 'Финансы' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Повторить попытку' })).toBeNull();
    expect(screen.queryByTestId('calendar-grid')).toBeNull();
    expect(usePaymentsMock).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ enabled: false }),
    );
    expect(localStorage.getItem('pp.calendar_section_mode')).toBe('crm');
  });

  it('hides calendar analytics when analytics permission is closed', async () => {
    permissionsState.calendarCanViewAnalytics = false;

    render(<Calendar />);

    expect(screen.queryByTestId('calendar-analytics')).toBeNull();
    expect(await screen.findByText('Просмотр аналитики недоступен для вашей роли.')).toBeTruthy();
    expect(screen.getByTestId('calendar-grid')).toBeTruthy();
  });
});
