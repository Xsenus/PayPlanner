import { getTabHref } from '../../appRouting';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Client, LegalEntitySummary, Payment } from '../../types';
import { requestPaymentAdvanceReviewFilter } from '../../utils/paymentAdvanceReview';
import { Payments } from './Payments';
import { useDictionaries } from '../../hooks/useDictionaries';
import { PaymentCreateAdoptedError } from '../../services/paymentCreateAttempts';
import { BALANCE_APPLICATION_CHANGED, type CommittedBalanceApplication } from '../../services/balanceApplicationAttempts';

const { confirmMock, rolePermissionsMock, usePaymentsPagedMock, doc04SavedResults, doc04Errors, doc04ToastError } = vi.hoisted(() => ({
  confirmMock: vi.fn(),
  rolePermissionsMock: vi.fn(),
  usePaymentsPagedMock: vi.fn(),
  doc04SavedResults: [] as Payment[],
  doc04Errors: [] as unknown[],
  doc04ToastError: vi.fn(),
}));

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

const paymentsPagedResult = {
  payments: [] as Payment[],
  total: 0,
  summary: {
    income: 0,
    expense: 0,
    balance: 0,
    total: 0,
    incomeCount: 0,
    expenseCount: 0,
  },
  loading: false,
  refreshing: false,
  refresh: vi.fn().mockResolvedValue(undefined),
  error: null,
};

async function selectCounterparty(name: string) {
  const option = (await screen.findByText(name)).closest<HTMLElement>('[data-counterparty-option]');
  expect(option).toBeTruthy();
  fireEvent.click(within(option!).getByRole('button', { name: 'Выбрать' }));
}

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, role: { id: 1 } },
  }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: confirmMock }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => rolePermissionsMock(),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: () => undefined,
    formatDate: (value: string) => value,
  }),
}));

vi.mock('../../hooks/usePaymentsPaged', () => ({
  usePaymentsPaged: (params: unknown) => {
    const result = usePaymentsPagedMock(params);
    return { ...result, refreshOwned: async (current: () => boolean) => {
      if (!current()) throw new Error('Stale list refresh');
      await result.refresh();
      if (!current()) throw new Error('Stale list refresh');
    } };
  },
}));

vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (value: string) => value,
}));

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: () => 'Europe/Samara',
}));

vi.mock('../../hooks/useClients', () => ({
  useClients: () => ({
    clients: [],
    loading: false,
  }),
}));

vi.mock('../../hooks/useDictionaries', () => ({
  useDictionaries: vi.fn(() => ({
    dealTypes: [],
    incomeTypes: [],
    paymentSources: [],
  })),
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
    error: doc04ToastError,
  }),
}));

vi.mock('../Calendar/PaymentModal', () => ({
  PaymentModal: (props: {
    isOpen: boolean;
    payment?: Payment | null;
    onClose: () => void;
    onSubmit: (payload: { id: number; amount: number; type: 'Expense'; status: 'Completed' }) => Promise<Payment>;
  }) =>
    props.isOpen ? (
      <div data-testid="payments-edit-modal">
        {props.payment?.id ?? 'new'}
        <button
          type="button"
          onClick={() => {
            void props
              .onSubmit({ id: props.payment?.id ?? 0, amount: 25_000, type: 'Expense', status: 'Completed' })
              .then((saved) => { doc04SavedResults.push(saved); })
              .catch((error) => { doc04Errors.push(error); });
          }}
        >
          submit payment edit
        </button>
        <button type="button" onClick={props.onClose}>close payment edit</button>
      </div>
    ) : null,
}));

vi.mock('../Calendar/PaymentsTable', () => ({
  PaymentsTable: (props: {
    payments: Payment[];
    onEditPayment?: (payment: Payment) => void;
    onStatusChange?: (payment: Payment) => void;
    onAcceptAdvance?: (payment: Payment) => void;
    onIgnoreAdvance?: (payment: Payment) => void;
    onAllocateAdvance?: (payment: Payment) => void;
    onRefundAdvance?: (payment: Payment) => void;
  }) => (
    <div data-testid="payments-table">
      {props.payments.map((payment) => (
        <div key={payment.id}>
          <button
            type="button"
            onClick={() => props.onEditPayment?.(payment)}
          >
            {`edit-payment-${payment.id}`}
          </button>
          <button
            type="button"
            onClick={() => props.onStatusChange?.(payment)}
          >
            {`status-payment-${payment.id}`}
          </button>
          <button
            type="button"
            onClick={() => props.onAcceptAdvance?.(payment)}
          >
            {`accept-advance-${payment.id}`}
          </button>
          <button
            type="button"
            onClick={() => props.onIgnoreAdvance?.(payment)}
          >
            {`ignore-advance-${payment.id}`}
          </button>
          <button
            type="button"
            onClick={() => props.onAllocateAdvance?.(payment)}
          >
            {`allocate-advance-${payment.id}`}
          </button>
          <button
            type="button"
            onClick={() => props.onRefundAdvance?.(payment)}
          >
            {`refund-advance-${payment.id}`}
          </button>
        </div>
      ))}
    </div>
  ),
}));

vi.mock('../ui/StatusChangeModal', () => ({
  StatusChangeModal: (props: {
    open: boolean;
    onChange: (value: Payment['status']) => void;
    onConfirm: () => void;
  }) => (
    props.open ? (
      <div data-testid="status-change-dialog">
        <button type="button" onClick={() => props.onChange('Completed')}>
          select-completed
        </button>
        <button type="button" onClick={props.onConfirm}>
          confirm-status
        </button>
      </div>
    ) : null
  ),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getClients: vi.fn(),
    getLegalEntities: vi.fn(),
    getPayment: vi.fn(),
    getPaymentsV2: vi.fn(),
    createPayment: vi.fn(),
    updatePayment: vi.fn(),
    updateInvoiceManagedPayment: vi.fn(),
    updatePaymentStatus: vi.fn(),
    deletePayment: vi.fn(),
    acceptPaymentAdvance: vi.fn(),
    ignorePaymentAdvance: vi.fn(),
    refundPaymentAdvance: vi.fn(),
    getPaymentAdvanceDiagnostics: vi.fn(),
    exportPaymentsCsv: vi.fn(),
    exportPaymentsExcel: vi.fn(),
    getClientBalance: vi.fn(),
    getClientBalanceTransactions: vi.fn(),
    applyClientBalance: vi.fn(),
    getLegalEntityBalance: vi.fn(),
    getLegalEntityBalanceTransactions: vi.fn(),
    applyLegalEntityBalance: vi.fn(),
    applyClientBalanceGuarded: vi.fn(), applyLegalEntityBalanceGuarded: vi.fn(),
    pendingBalanceApplications: vi.fn(() => []), canContinueBalanceApplication: vi.fn(() => true),
    acknowledgeBalanceApplication: vi.fn(async () => true), inspectPendingBalanceApplication: vi.fn(),
    cancelPendingBalanceApplication: vi.fn(), openAcknowledgedBalanceApplication: vi.fn(),
    getPartialPaymentRemainderCandidates: vi.fn(),
    transferExistingPaymentRemainder: vi.fn(),
  },
}));

import { apiService } from '../../services/api';

function allocationResult(target: Payment, amount: number, kind: 'client' | 'legalEntity', ownerId: number): CommittedBalanceApplication {
  const requestId = '11111111-1111-4111-8111-111111111111';
  return { state: 'Committed', requestId, appliedAmount: amount, balance: 0, operationBalance: 0, isReplay: false,
    canonicalPayment: { ...target, paidAmount: (target.paidAmount ?? 0) + amount },
    attempt: { version: 'balance-application-v1', actorId: 7, apiScope: '/api', kind, ownerId, paymentId: target.id,
      requestId, commandSha256: 'a'.repeat(64), createdAtUtc: '2026-10-31T00:00:00.000Z' } };
}
function persistAllocation(value: CommittedBalanceApplication) {
  vi.mocked(apiService.pendingBalanceApplications).mockReturnValue([value.attempt]);
  window.dispatchEvent(new Event(BALANCE_APPLICATION_CHANGED));
  vi.mocked(apiService.acknowledgeBalanceApplication).mockImplementation(async () => {
    vi.mocked(apiService.pendingBalanceApplications).mockReturnValue([]); window.dispatchEvent(new Event(BALANCE_APPLICATION_CHANGED)); return true;
  });
  return value;
}

describe('Payments integration', () => {
  it('dictionary caller: payment list uses three groups and clears the lookup scope when access changes', async () => {
    const view = render(<Payments />); const first = vi.mocked(useDictionaries).mock.lastCall?.[0]; expect(first?.include).toEqual(['dealTypes', 'incomeTypes', 'paymentSources']); expect(first?.enabled).toBe(true);
    const permissions = rolePermissionsMock.mock.results.at(-1)!.value; rolePermissionsMock.mockReturnValue({ ...permissions, payments: { ...permissions.payments, viewScope: 'own' } });
    view.rerender(<Payments />); expect(vi.mocked(useDictionaries).mock.lastCall?.[0]?.ownerScope).not.toBe(first?.ownerScope);
    rolePermissionsMock.mockReturnValue({ ...permissions, payments: { ...permissions.payments, canView: false } }); view.rerender(<Payments />); expect(vi.mocked(useDictionaries).mock.lastCall?.[0]?.enabled).toBe(false); await act(async () => {});
  });
  beforeEach(() => {
    doc04SavedResults.length = 0;
    vi.mocked(apiService.getClients).mockReset().mockResolvedValue([]);
    vi.mocked(apiService.getLegalEntities).mockReset().mockResolvedValue([]);
    confirmMock.mockReset();
    confirmMock.mockResolvedValue(true);
    rolePermissionsMock.mockReset();
    rolePermissionsMock.mockReturnValue({
      payments: {
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: true,
        canExport: true,
        viewScope: 'all',
      },
    });
    vi.mocked(apiService.getPayment).mockReset();
    vi.mocked(apiService.getPaymentsV2).mockReset();
    vi.mocked(apiService.createPayment).mockReset();
    vi.mocked(apiService.updatePayment).mockReset();
    vi.mocked(apiService.updateInvoiceManagedPayment).mockReset();
    vi.mocked(apiService.updatePaymentStatus).mockReset();
    vi.mocked(apiService.deletePayment).mockReset();
    vi.mocked(apiService.acceptPaymentAdvance).mockReset();
    vi.mocked(apiService.ignorePaymentAdvance).mockReset();
    vi.mocked(apiService.refundPaymentAdvance).mockReset();
    vi.mocked(apiService.getPaymentAdvanceDiagnostics).mockReset();
    vi.mocked(apiService.exportPaymentsCsv).mockReset();
    vi.mocked(apiService.exportPaymentsExcel).mockReset();
    vi.mocked(apiService.getClientBalance).mockReset();
    vi.mocked(apiService.getClientBalanceTransactions).mockReset();
    vi.mocked(apiService.applyClientBalance).mockReset();
    vi.mocked(apiService.getLegalEntityBalance).mockReset();
    vi.mocked(apiService.getLegalEntityBalanceTransactions).mockReset();
    vi.mocked(apiService.applyLegalEntityBalance).mockReset();
    vi.mocked(apiService.applyClientBalanceGuarded).mockReset();
    vi.mocked(apiService.applyLegalEntityBalanceGuarded).mockReset();
    vi.mocked(apiService.pendingBalanceApplications).mockReset().mockReturnValue([]);
    vi.mocked(apiService.canContinueBalanceApplication).mockReset().mockReturnValue(true);
    vi.mocked(apiService.acknowledgeBalanceApplication).mockReset().mockResolvedValue(true);
    vi.mocked(apiService.inspectPendingBalanceApplication).mockReset();
    vi.mocked(apiService.cancelPendingBalanceApplication).mockReset();
    vi.mocked(apiService.openAcknowledgedBalanceApplication).mockReset();
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockReset();
    vi.mocked(apiService.transferExistingPaymentRemainder).mockReset();
    vi.mocked(apiService.exportPaymentsCsv).mockResolvedValue({
      blob: new Blob(['csv'], { type: 'text/csv' }),
      fileName: 'payments-export.csv',
    });
    vi.mocked(apiService.exportPaymentsExcel).mockResolvedValue({
      blob: new Blob(['xls'], { type: 'application/vnd.ms-excel' }),
      fileName: 'payments-export.xls',
    });
    vi.mocked(apiService.getClientBalance).mockResolvedValue({ clientId: 1, balance: 0 });
    vi.mocked(apiService.getClientBalanceTransactions).mockResolvedValue([]);
    vi.mocked(apiService.getLegalEntityBalance).mockResolvedValue({ clientId: null, legalEntityId: 1, balance: 0 });
    vi.mocked(apiService.getLegalEntityBalanceTransactions).mockResolvedValue([]);
    vi.mocked(apiService.getPaymentsV2).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
      summary: {
        income: 0,
        expense: 0,
        balance: 0,
        incomeCount: 0,
        expenseCount: 0,
        total: 0,
      },
    });
    vi.mocked(apiService.acceptPaymentAdvance).mockResolvedValue({ id: 1, advanceReviewStatus: 'AcceptedAsAdvance' } as Payment);
    vi.mocked(apiService.ignorePaymentAdvance).mockResolvedValue({ id: 1, advanceReviewStatus: 'Ignored' } as Payment);
    vi.mocked(apiService.refundPaymentAdvance).mockResolvedValue({ id: 1, advanceReviewStatus: 'Refunded' } as Payment);
    vi.mocked(apiService.getPaymentAdvanceDiagnostics).mockResolvedValue({
      items: [],
      total: 0,
      totalAmount: 0,
      limit: 20,
      query: null,
      from: null,
      to: null,
      amount: null,
      amountTolerance: 0.01,
    });
    vi.mocked(apiService.applyClientBalance).mockResolvedValue({ appliedAmount: 0, balance: 0 });
    vi.mocked(apiService.applyLegalEntityBalance).mockResolvedValue({ appliedAmount: 0, balance: 0 });
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
      totalOriginalAmount: 0,
      totalPaidAmount: 0,
      totalRemainderAmount: 0,
      includeFuture: false,
      checkedAt: '2026-05-08T00:00:00Z',
    });
    usePaymentsPagedMock.mockReset();
    usePaymentsPagedMock.mockReturnValue(paymentsPagedResult);
    paymentsPagedResult.payments = [];
    paymentsPagedResult.total = 0;
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses the profile time zone for the default payments period near midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T22:30:00.000Z'));

    render(<Payments />);
    vi.useRealTimers();

    const lastCall = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastCall).toMatchObject({
      from: '2026-06-01',
      to: '2026-06-05',
    });
  });

  it('supplier filter selects a legal entity without a client and reuses it for exports and remainders', async () => {
    const supplier: LegalEntitySummary = {
      id: 12, shortName: 'Синтетический поставщик', inn: '0000000000', clientsCount: 0,
      createdAt: '2026-10-01T00:00:00Z',
    };
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([supplier]);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:supplier-export');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      render(<Payments defaultType="Expense" lockType />);
      fireEvent.click(screen.getByRole('button', { name: /Все контрагенты$/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
      expect(screen.getByText('Показать платежи всех клиентов и поставщиков.')).toBeTruthy();
      await selectCounterparty(supplier.shortName!);
      await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({
        legalEntityId: supplier.id, clientIds: [], type: 'Expense', page: 1,
      }));
      await waitFor(() => expect(apiService.getPartialPaymentRemainderCandidates).toHaveBeenLastCalledWith(expect.objectContaining({
        legalEntityId: supplier.id, clientId: undefined, type: 'Expense',
      })));
      fireEvent.click(screen.getByRole('button', { name: 'Выгрузить платежи в CSV' }));
      await waitFor(() => expect(apiService.exportPaymentsCsv).toHaveBeenLastCalledWith(expect.objectContaining({
        legalEntityId: supplier.id, clientIds: undefined, type: 'Expense',
      })));
      fireEvent.click(screen.getByRole('button', { name: 'Выгрузить платежи в Excel' }));
      await waitFor(() => expect(apiService.exportPaymentsExcel).toHaveBeenLastCalledWith(expect.objectContaining({
        legalEntityId: supplier.id, clientIds: undefined, type: 'Expense',
      })));
      fireEvent.click(screen.getByRole('button', { name: new RegExp(supplier.shortName!) }));
      fireEvent.click(await screen.findByRole('button', { name: /Все контрагенты\s*Показать платежи всех клиентов и поставщиков/ }));
      await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({ legalEntityId: undefined, clientIds: [] }));
      expect(apiService.createPayment).not.toHaveBeenCalled();
      expect(apiService.updatePayment).not.toHaveBeenCalled();
    } finally {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    }
  });

  it('supplier filter keeps equal client and legal entity IDs separate and resets the page and selection', async () => {
    const client: Client = { id: 12, name: 'Синтетический клиент', email: '', phone: '', company: '', address: '', notes: '',
      createdAt: '2026-10-01T00:00:00Z', isActive: true };
    const supplier: LegalEntitySummary = { id: 12, shortName: 'Синтетическое юрлицо', inn: '0000000000', clientsCount: 0,
      createdAt: '2026-10-01T00:00:00Z' };
    vi.mocked(apiService.getClients).mockResolvedValue([client]);
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([supplier]);
    usePaymentsPagedMock.mockImplementation(() => ({ ...paymentsPagedResult, total: 120 }));
    render(<Payments defaultType="Expense" lockType />);
    fireEvent.click(screen.getByRole('button', { name: /Все контрагенты$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Физические лица' }));
    await selectCounterparty(client.name);
    await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({
      clientIds: ['12'], legalEntityId: undefined,
    }));
    fireEvent.click(screen.getByLabelText('Роль в платеже'));
    fireEvent.click(await screen.findByRole('option', { name: 'Клиент расхода' }));
    await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({ clientRole: 'expenseClient' }));
    fireEvent.click(screen.getAllByTestId('pagination-next')[0]);
    await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({ page: 2 }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(client.name) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
    await selectCounterparty(supplier.shortName!);
    await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({
      clientIds: [], legalEntityId: 12, clientRole: 'expenseClient', page: 1,
    }));
    await waitFor(() => expect(apiService.getPartialPaymentRemainderCandidates).toHaveBeenLastCalledWith(expect.objectContaining({
      legalEntityId: 12, clientId: undefined, clientRole: 'expenseClient',
    })));
    fireEvent.click(screen.getByRole('button', { name: 'Очистить контрагента' }));
    await waitFor(() => expect(usePaymentsPagedMock.mock.calls.at(-1)?.[0]).toMatchObject({
      clientIds: [], legalEntityId: undefined, clientRole: 'expenseClient', page: 1,
    }));
    await waitFor(() => expect(apiService.getPartialPaymentRemainderCandidates).toHaveBeenLastCalledWith(expect.objectContaining({
      legalEntityId: undefined, clientId: undefined, clientRole: 'expenseClient',
    })));
  });

  it('supplier filter ignores late remainder results after switching the counterparty type with the same ID', async () => {
    const client: Client = { id: 12, name: 'Синтетический клиент для задержки', email: '', phone: '', company: '', address: '', notes: '',
      createdAt: '2026-10-01T00:00:00Z', isActive: true };
    const supplier: LegalEntitySummary = { id: 12, shortName: 'Синтетический поставщик для задержки', inn: '0000000000', clientsCount: 0,
      createdAt: '2026-10-01T00:00:00Z' };
    vi.mocked(apiService.getClients).mockResolvedValue([client]);
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([supplier]);
    const remainderResponse = (total: number) => ({ items: [], total, page: 1, pageSize: 100, totalOriginalAmount: total * 100,
      totalPaidAmount: 0, totalRemainderAmount: total * 100, includeFuture: false, checkedAt: '2026-10-01T00:00:00Z' });
    let resolveOld!: (value: ReturnType<typeof remainderResponse>) => void;
    const oldResponse = new Promise<ReturnType<typeof remainderResponse>>((resolve) => { resolveOld = resolve; });
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockImplementation((params) => params?.clientId === 12
      ? oldResponse : Promise.resolve(remainderResponse(params?.legalEntityId === 12 ? 2 : 0)));
    render(<Payments defaultType="Expense" lockType />);
    fireEvent.click(screen.getByRole('button', { name: /Все контрагенты$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Физические лица' }));
    await selectCounterparty(client.name);
    await waitFor(() => expect(apiService.getPartialPaymentRemainderCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ clientId: 12 })));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(client.name) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
    await selectCounterparty(supplier.shortName!);
    const action = screen.getByRole('button', { name: 'Частичные без остатка' });
    await waitFor(() => expect(action.textContent).toContain('2'));
    await act(async () => { resolveOld(remainderResponse(9)); });
    expect(action.textContent).toContain('2');
    expect(action.textContent).not.toContain('9');
  });

  it('supplier filter ignores a reload from a remainder transfer started before selection changed', async () => {
    const client: Client = { id: 12, name: 'Синтетический клиент переноса', email: '', phone: '', company: '', address: '', notes: '',
      createdAt: '2026-10-01T00:00:00Z', isActive: true };
    const supplier: LegalEntitySummary = { id: 12, shortName: 'Синтетический поставщик переноса', inn: '0000000000', clientsCount: 0,
      createdAt: '2026-10-01T00:00:00Z' };
    const payment: Payment = { id: 901, date: '2026-10-01', plannedDate: '2026-10-01', amount: 100, paidAmount: 40,
      outstandingAmount: 60, hasPartialPayment: true, type: 'Expense', status: 'Processing', description: 'Синтетическая частичная оплата',
      isPaid: false, notes: '', systemNotes: '', rescheduleCount: 0, createdAt: '2026-10-01T00:00:00Z' };
    vi.mocked(apiService.getClients).mockResolvedValue([client]);
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([supplier]);
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockImplementation(async (params) => ({
      items: params?.clientId === 12 ? [{ payment, originalAmount: 100, paidAmount: 40, remainderAmount: 60, daysPastDue: 15,
        suggestedRemainderDate: '2026-10-18', confirmationToken: 'observed-remainder' }] : [], total: params?.clientId === 12 ? 1 : params?.legalEntityId === 12 ? 2 : 0,
      page: 1, pageSize: 100, totalOriginalAmount: 100, totalPaidAmount: 40, totalRemainderAmount: 60,
      includeFuture: false, checkedAt: '2026-10-16T00:00:00Z',
    }));
    type TransferResult = Awaited<ReturnType<typeof apiService.transferExistingPaymentRemainder>>;
    let completeTransfer!: (value: TransferResult) => void;
    vi.mocked(apiService.transferExistingPaymentRemainder).mockImplementation(() => new Promise((resolve) => { completeTransfer = resolve; }));
    render(<Payments defaultType="Expense" lockType />);
    fireEvent.click(screen.getByRole('button', { name: /Все контрагенты$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Физические лица' }));
    await selectCounterparty(client.name);
    const action = screen.getByRole('button', { name: 'Частичные без остатка' });
    await waitFor(() => expect(action.textContent).toContain('1'));
    fireEvent.click(action);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать остаток' }));
    await waitFor(() => expect(apiService.transferExistingPaymentRemainder).toHaveBeenCalledWith(payment.id, '2026-10-18', {
      originalAmount: 100, expectedAmount: 100, expectedPaidAmount: 40, confirmationToken: 'observed-remainder',
    }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(client.name) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
    await selectCounterparty(supplier.shortName!);
    await waitFor(() => expect(action.textContent).toContain('2'));
    const oldScopeCalls = vi.mocked(apiService.getPartialPaymentRemainderCandidates).mock.calls.filter(([params]) => params?.clientId === 12).length;
    const currentScopeCalls = vi.mocked(apiService.getPartialPaymentRemainderCandidates).mock.calls.filter(([params]) => params?.legalEntityId === 12).length;
    await act(async () => { completeTransfer({ payment, remainderPayment: { ...payment, id: 902 }, createdRemainder: true }); });
    expect(vi.mocked(apiService.getPartialPaymentRemainderCandidates).mock.calls.filter(([params]) => params?.clientId === 12)).toHaveLength(oldScopeCalls);
    expect(vi.mocked(apiService.getPartialPaymentRemainderCandidates).mock.calls.filter(([params]) => params?.legalEntityId === 12)).toHaveLength(currentScopeCalls);
    expect(action.textContent).toContain('2');
    expect(apiService.transferExistingPaymentRemainder).toHaveBeenCalledTimes(1);
  });

  it('exports payments with the current filtered query', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:payments-export');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(<Payments />);
    const currentQuery = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;

    fireEvent.click(screen.getByRole('button', { name: 'Выгрузить платежи в CSV' }));

    await waitFor(() => {
      expect(apiService.exportPaymentsCsv).toHaveBeenCalledWith(expect.objectContaining({
        from: currentQuery.from,
        to: currentQuery.to,
        sortBy: 'date',
        sortDir: 'desc',
      }));
    });
    expect(createObjectUrl).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Выгрузить платежи в Excel' }));

    await waitFor(() => {
      expect(apiService.exportPaymentsExcel).toHaveBeenCalledWith(expect.objectContaining({
        from: currentQuery.from,
        to: currentQuery.to,
        sortBy: 'date',
        sortDir: 'desc',
      }));
    });

    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    anchorClick.mockRestore();
  });

  it('links journal totals to the existing money balance route for users with payment access', () => {
    const openMoneyTotals = vi.fn();
    const view = render(<Payments onOpenMoneyTotals={openMoneyTotals} />);

    const link = screen.getByRole('link', { name: 'Остатки и обороты в «Деньгах»' });
    expect(link.getAttribute('href')).toBe(getTabHref('moneyTotal'));
    expect(screen.getByText('Разница сумм платежей')).toBeTruthy();
    fireEvent.click(link);
    expect(openMoneyTotals).toHaveBeenCalledTimes(1);

    const permissions = rolePermissionsMock.mock.results.at(-1)!.value;
    rolePermissionsMock.mockReturnValue({ ...permissions, payments: { ...permissions.payments, canView: false } });
    view.rerender(<Payments onOpenMoneyTotals={openMoneyTotals} />);
    expect(screen.queryByRole('link', { name: 'Остатки и обороты в «Деньгах»' })).toBeNull();
  });

  it('exposes payment toolbar actions with accessible names', () => {
    render(<Payments />);

    const toolbar = screen.getByRole('toolbar', { name: 'Действия с платежами' });

    expect(within(toolbar).getByRole('button', { name: 'Настроить таблицу' })).toBeTruthy();
    expect(within(toolbar).getByRole('button', { name: 'Обновить' })).toBeTruthy();
    expect(within(toolbar).getByRole('button', { name: 'Выгрузить платежи в CSV' })).toBeTruthy();
    expect(within(toolbar).getByRole('button', { name: 'Выгрузить платежи в Excel' })).toBeTruthy();
    expect(within(toolbar).getByRole('button', { name: 'Частичные без остатка' })).toBeTruthy();
  });

  it('shows advance monitoring summary and switches to required decisions', async () => {
    const requiredPayment = {
      id: 801,
      amount: 7_100,
      paidAmount: 7_100,
      date: '2026-03-02',
      plannedDate: '2026-03-02',
      type: 'Income',
      status: 'Completed',
      description: 'Поступление без счета',
      notes: '',
      systemNotes: '',
      isPaid: true,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      advanceReviewStatus: 'RequiresDecision',
    } as unknown as Payment;
    const acceptedPayment = {
      ...requiredPayment,
      id: 802,
      amount: 3_000,
      paidAmount: 3_000,
      description: 'Принятый аванс',
      advanceReviewStatus: 'AcceptedAsAdvance',
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [requiredPayment, acceptedPayment],
      total: 2,
    });

    render(<Payments />);

    const monitoring = screen.getByRole('region', { name: 'Мониторинг нераспределенных авансов' });
    expect(within(monitoring).getByText('Нераспределенные авансы')).toBeTruthy();
    expect(within(monitoring).getByText(/1 на 7 100/)).toBeTruthy();
    expect(within(monitoring).getByText(/1 на 3 000/)).toBeTruthy();

    fireEvent.click(within(monitoring).getByRole('button', { name: /На разбор/ }));

    await waitFor(() => {
      const lastCall = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall.advanceReviewStatus).toBe('RequiresDecision');
      expect(lastCall.status).toBeUndefined();
      expect(lastCall.page).toBe(1);
    });
  });

  it('opens the required advance review filter from a saved navigation intent', async () => {
    window.sessionStorage.setItem('pp.payments.advanceReviewFilter', 'RequiresDecision');

    render(<Payments />);

    await waitFor(() => {
      const lastCall = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall.advanceReviewStatus).toBe('RequiresDecision');
      expect(lastCall.status).toBeUndefined();
      expect(lastCall.from).toBeUndefined();
      expect(lastCall.to).toBeUndefined();
    });
    expect(window.sessionStorage.getItem('pp.payments.advanceReviewFilter')).toBeNull();
  });

  it('applies the global advance review filter while the payments page is already open', async () => {
    render(<Payments />);

    requestPaymentAdvanceReviewFilter('RequiresDecision');

    await waitFor(() => {
      const lastCall = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall.advanceReviewStatus).toBe('RequiresDecision');
      expect(lastCall.from).toBeUndefined();
      expect(lastCall.to).toBeUndefined();
    });
    expect(window.sessionStorage.getItem('pp.payments.advanceReviewFilter')).toBeNull();
  });

  it('checks a suspected unallocated advance from the monitoring panel', async () => {
    vi.mocked(apiService.getPaymentAdvanceDiagnostics).mockResolvedValueOnce({
      total: 1,
      totalAmount: 7_100,
      limit: 20,
      query: 'Винокуров',
      from: '2026-03-02',
      to: '2026-03-02',
      amount: 7_100,
      amountTolerance: 0.01,
      items: [
        {
          id: 901,
          date: '2026-03-02',
          amount: 7_100,
          paidAmount: 7_100,
          advanceAmount: 7_100,
          description: 'Поступление без счета',
          clientId: 15,
          legalEntityId: null,
          counterpartyName: 'Винокуров Валерий Витальевич',
          clientCaseId: 44,
          contractId: null,
          status: 'Completed',
          advanceReviewStatus: 'RequiresDecision',
          type: 'Income',
          isUnallocatedAdvanceCandidate: true,
          hasInvoiceLink: false,
          hasActLink: false,
          hasAccountNumber: false,
          hasUnallocatedAdvanceBalanceTransaction: false,
          unallocatedAdvanceBalanceAmount: 0,
        },
      ],
    });

    render(<Payments />);

    const monitoring = screen.getByRole('region', { name: 'Мониторинг нераспределенных авансов' });
    fireEvent.change(within(monitoring).getByLabelText('Клиент, описание или номер для диагностики аванса'), {
      target: { value: 'Винокуров' },
    });
    fireEvent.change(within(monitoring).getByLabelText('Дата платежа для диагностики аванса'), {
      target: { value: '2026-03-02' },
    });
    fireEvent.change(within(monitoring).getByLabelText('Сумма платежа для диагностики аванса'), {
      target: { value: '7100' },
    });

    fireEvent.click(within(monitoring).getByRole('button', { name: /Проверить платеж/ }));

    await waitFor(() => {
      expect(apiService.getPaymentAdvanceDiagnostics).toHaveBeenCalledWith({
        q: 'Винокуров',
        from: '2026-03-02',
        to: '2026-03-02',
        amount: 7100,
        amountTolerance: 0.01,
        limit: 20,
      });
    });

    expect(await within(monitoring).findByText(/Винокуров Валерий Витальевич/)).toBeTruthy();
    expect(within(monitoring).getByText('Кандидат в аванс')).toBeTruthy();
    expect(within(monitoring).getByText('Нет проводки баланса')).toBeTruthy();
  });

  it('runs advance review actions from the monitoring list and refreshes payments', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const requiredPayment = {
      id: 821,
      amount: 7_100,
      paidAmount: 7_100,
      date: '2026-03-02',
      plannedDate: '2026-03-02',
      type: 'Income',
      status: 'Completed',
      description: 'Поступление без счета',
      notes: '',
      systemNotes: '',
      isPaid: true,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      advanceReviewStatus: 'RequiresDecision',
    } as unknown as Payment;
    const ignoredPayment = {
      ...requiredPayment,
      id: 822,
      amount: 2_500,
      paidAmount: 2_500,
      description: 'Служебный платеж',
    } as unknown as Payment;
    const acceptedPayment = {
      ...requiredPayment,
      id: 823,
      amount: 3_000,
      paidAmount: 3_000,
      description: 'Принятый аванс',
      advanceReviewStatus: 'AcceptedAsAdvance',
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [requiredPayment, ignoredPayment, acceptedPayment],
      total: 3,
      refresh,
    });
    vi.mocked(apiService.acceptPaymentAdvance).mockResolvedValueOnce({
      ...requiredPayment,
      advanceReviewStatus: 'AcceptedAsAdvance',
    } as Payment);
    vi.mocked(apiService.ignorePaymentAdvance).mockResolvedValueOnce({
      ...ignoredPayment,
      advanceReviewStatus: 'Ignored',
    } as Payment);
    vi.mocked(apiService.refundPaymentAdvance).mockResolvedValueOnce({
      ...acceptedPayment,
      advanceReviewStatus: 'Refunded',
    } as Payment);

    render(<Payments />);

    fireEvent.click(screen.getByRole('button', { name: 'accept-advance-821' }));

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Принять платеж как аванс',
        confirmLabel: 'Принять как аванс',
      }));
    });
    await waitFor(() => {
      expect(apiService.acceptPaymentAdvance).toHaveBeenCalledWith(
        821,
        'Принято как аванс из журнала платежей',
      );
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'ignore-advance-822' }));

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Исключить из контроля авансов',
        confirmLabel: 'Игнорировать',
      }));
    });
    await waitFor(() => {
      expect(apiService.ignorePaymentAdvance).toHaveBeenCalledWith(
        822,
        'Исключено из контроля авансов из журнала платежей',
      );
    });
    expect(refresh).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'refund-advance-823' }));

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Вернуть аванс клиенту',
        confirmLabel: 'Вернуть аванс',
      }));
    });
    await waitFor(() => {
      expect(apiService.refundPaymentAdvance).toHaveBeenCalledWith(
        823,
        'Возврат аванса из журнала платежей',
      );
    });
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('blocks advance review actions when the user cannot edit payments', async () => {
    rolePermissionsMock.mockReturnValue({
      payments: {
        canView: true,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        canExport: false,
      },
    });

    const requiredPayment = {
      id: 831,
      amount: 7_100,
      paidAmount: 7_100,
      date: '2026-03-02',
      plannedDate: '2026-03-02',
      type: 'Income',
      status: 'Completed',
      description: 'Advance requiring review',
      notes: '',
      systemNotes: '',
      isPaid: true,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      advanceReviewStatus: 'RequiresDecision',
    } as unknown as Payment;
    const acceptedPayment = {
      ...requiredPayment,
      id: 832,
      advanceReviewStatus: 'AcceptedAsAdvance',
      clientId: 12,
      client: { id: 12, name: 'Client with advance' },
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [requiredPayment, acceptedPayment],
      total: 2,
    });

    render(<Payments />);

    fireEvent.click(screen.getByRole('button', { name: 'accept-advance-831' }));
    fireEvent.click(screen.getByRole('button', { name: 'ignore-advance-831' }));
    fireEvent.click(screen.getByRole('button', { name: 'allocate-advance-832' }));
    fireEvent.click(screen.getByRole('button', { name: 'refund-advance-832' }));

    await waitFor(() => {
      expect(confirmMock).not.toHaveBeenCalled();
      expect(apiService.acceptPaymentAdvance).not.toHaveBeenCalled();
      expect(apiService.ignorePaymentAdvance).not.toHaveBeenCalled();
      expect(apiService.refundPaymentAdvance).not.toHaveBeenCalled();
      expect(apiService.getClientBalance).not.toHaveBeenCalled();
      expect(apiService.applyClientBalance).not.toHaveBeenCalled();
    });
  });

  it('uses the profile time zone for the paid date when completing a payment', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T22:30:00.000Z'));

    const refresh = vi.fn().mockResolvedValue(undefined);
    const payment = {
      id: 990,
      amount: 12_000,
      date: '2026-06-04',
      plannedDate: '2026-06-04',
      type: 'Income',
      status: 'Pending',
      description: 'Profile timezone payment',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 12_000,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [payment],
      total: 1,
      refresh,
    });
    vi.mocked(apiService.updatePaymentStatus).mockResolvedValue({ ...payment, status: 'Completed' } as Payment);

    render(<Payments />);

    fireEvent.click(screen.getByRole('button', { name: 'status-payment-990' }));
    fireEvent.click(screen.getByRole('button', { name: 'select-completed' }));
    fireEvent.click(screen.getByRole('button', { name: 'confirm-status' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(apiService.updatePaymentStatus).toHaveBeenCalledWith(
      990,
      'Completed',
      '2026-06-05',
      null,
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not open or read a shared balance when payment visibility is limited to own records', async () => {
    rolePermissionsMock.mockReturnValue({ payments: { canView: true, canCreate: true, canEdit: true, canDelete: true, canExport: true, viewScope: 'own' } });
    usePaymentsPagedMock.mockReturnValue({ ...paymentsPagedResult, payments: [{ id: 901, amount: 80, paidAmount: 80,
      type: 'Income', status: 'Completed', clientId: 12, description: 'Аванс', advanceReviewStatus: 'AcceptedAsAdvance' } as Payment], total: 1 });
    render(<Payments />); fireEvent.click(screen.getByRole('button', { name: 'allocate-advance-901' }));
    expect(screen.queryByRole('dialog', { name: 'Распределить аванс' })).toBeNull();
    expect(apiService.getClientBalance).not.toHaveBeenCalled(); expect(apiService.applyClientBalanceGuarded).not.toHaveBeenCalled();
  });

  it.each(['client', 'legalEntity'] as const)('recovers a %s balance application from the journal when the source and fully paid target are absent', async kind => {
    const target = { id: 902, amount: 100, paidAmount: 100, status: 'Completed', type: 'Income', isPaid: true,
      ...(kind === 'client' ? { clientId: 12, legalEntityId: null } : { clientId: null, legalEntityId: 77 }) } as Payment;
    const value = allocationResult(target, 25, kind, kind === 'client' ? 12 : 77); const refresh = vi.fn().mockResolvedValue(undefined);
    usePaymentsPagedMock.mockReturnValue({ ...paymentsPagedResult, payments: [], refresh });
    vi.mocked(apiService.pendingBalanceApplications).mockReturnValue([value.attempt]);
    vi.mocked(apiService.inspectPendingBalanceApplication).mockResolvedValue(value);
    vi.mocked(apiService.acknowledgeBalanceApplication).mockImplementation(async () => {
      vi.mocked(apiService.pendingBalanceApplications).mockReturnValue([]); window.dispatchEvent(new Event(BALANCE_APPLICATION_CHANGED)); return true;
    });
    render(<Payments />); fireEvent.click(await screen.findByRole('button', { name: 'Проверить зачёт' }));
    await screen.findByText('Зачёт подтверждён. Оплата платежа и доступный баланс обновлены.');
    expect(apiService.inspectPendingBalanceApplication).toHaveBeenCalledWith(value.attempt); expect(refresh).toHaveBeenCalledOnce();
    expect(apiService.acknowledgeBalanceApplication).toHaveBeenCalledWith(value);
    expect(apiService.applyClientBalanceGuarded).not.toHaveBeenCalled(); expect(apiService.applyLegalEntityBalanceGuarded).not.toHaveBeenCalled();
  });

  it('closes a cancelled attempt from the journal without a financial refresh or new allocation', async () => {
    const value = allocationResult({ id: 902, clientId: 12, type: 'Income', amount: 100, paidAmount: 15 } as Payment, 25, 'client', 12);
    const refresh = vi.fn().mockResolvedValue(undefined); usePaymentsPagedMock.mockReturnValue({ ...paymentsPagedResult, payments: [], refresh });
    persistAllocation(value);
    vi.mocked(apiService.cancelPendingBalanceApplication).mockResolvedValue({ state: 'Cancelled', requestId: value.requestId, attempt: value.attempt });
    render(<Payments />); fireEvent.click(await screen.findByRole('button', { name: 'Закрыть попытку зачёта' }));
    await screen.findByText('Попытка закрыта без зачёта. Теперь можно выполнить новый зачёт.'); expect(refresh).not.toHaveBeenCalled();
    expect(apiService.applyClientBalanceGuarded).not.toHaveBeenCalled(); expect(apiService.applyLegalEntityBalanceGuarded).not.toHaveBeenCalled();
  });

  it('allocates an accepted advance to an open client debt from the payments journal', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const sourceAdvance = {
      id: 901,
      amount: 7_100,
      date: '2026-03-02',
      plannedDate: '2026-03-02',
      type: 'Income',
      status: 'Completed',
      description: 'Нераспределенный аванс',
      notes: '',
      systemNotes: '',
      isPaid: true,
      paidAmount: 7_100,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      clientId: 12,
      client: { id: 12, name: 'Винокуров Валерий' },
      advanceReviewStatus: 'AcceptedAsAdvance',
    } as unknown as Payment;
    const targetDebt = {
      id: 902,
      amount: 10_000,
      date: '2026-03-10',
      plannedDate: '2026-03-10',
      type: 'Income',
      status: 'Overdue',
      description: 'Долг клиента',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 2_000,
      outstandingAmount: 8_000,
      hasPartialPayment: true,
      rescheduleCount: 0,
      documentKind: 'Payment',
      clientId: 12,
      client: { id: 12, name: 'Винокуров Валерий' },
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [sourceAdvance],
      total: 1,
      refresh,
    });
    vi.mocked(apiService.getClientBalance).mockResolvedValueOnce({ clientId: 12, balance: 7_100 });
    vi.mocked(apiService.getClientBalanceTransactions).mockResolvedValueOnce([
      {
        id: 1,
        clientId: 12,
        paymentId: 901,
        amount: 7_100,
        type: 'UnallocatedAdvance',
        direction: 'Credit',
        description: 'Аванс по платежу #901',
        externalKey: 'payment-unallocated-advance:901',
        createdAt: '2026-03-02T00:00:00Z',
      },
    ]);
    vi.mocked(apiService.getPaymentsV2).mockResolvedValueOnce({
      items: [sourceAdvance, targetDebt],
      total: 2,
      page: 1,
      pageSize: 100,
      summary: {
        income: 17_100,
        expense: 0,
        balance: 17_100,
        incomeCount: 2,
        expenseCount: 0,
        total: 17_100,
      },
    });
    vi.mocked(apiService.applyClientBalanceGuarded).mockImplementationOnce(async () => persistAllocation(allocationResult(targetDebt, 7_100, 'client', 12)));

    render(<Payments />);

    fireEvent.click(screen.getByRole('button', { name: 'allocate-advance-901' }));

    expect(await screen.findByRole('dialog', { name: 'Распределить аванс' })).toBeTruthy();
    expect(apiService.getClientBalance).toHaveBeenCalledWith(12, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiService.getClientBalanceTransactions).toHaveBeenCalledWith(12, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiService.getPaymentsV2).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 12,
      type: 'Income',
      page: 1,
      pageSize: 100,
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));

    fireEvent.click(screen.getByRole('button', { name: 'Зачесть аванс' }));

    await waitFor(() => {
      expect(apiService.applyClientBalanceGuarded).toHaveBeenCalledWith(12, {
        paymentId: 902,
        amount: 7_100,
        description: 'Распределение аванса по платежу #901',
        sourcePaymentId: 901,
      });
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Распределить аванс' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Проверить зачёт' })).toBeNull();
  });

  it('allocates an accepted legal entity advance through the legal entity balance api', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const sourceAdvance = {
      id: 911,
      amount: 9_000,
      date: '2026-04-01',
      plannedDate: '2026-04-01',
      type: 'Income',
      status: 'Completed',
      description: 'Аванс юридического лица',
      notes: '',
      systemNotes: '',
      isPaid: true,
      paidAmount: 9_000,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      legalEntityId: 77,
      legalEntityName: 'ООО Вектор',
      advanceReviewStatus: 'AcceptedAsAdvance',
    } as unknown as Payment;
    const targetDebt = {
      id: 912,
      amount: 12_000,
      date: '2026-04-15',
      plannedDate: '2026-04-15',
      type: 'Income',
      status: 'Pending',
      description: 'Долг юридического лица',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 12_000,
      hasPartialPayment: false,
      rescheduleCount: 0,
      documentKind: 'Payment',
      legalEntityId: 77,
      legalEntityName: 'ООО Вектор',
    } as unknown as Payment;

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      payments: [sourceAdvance],
      total: 1,
      refresh,
    });
    vi.mocked(apiService.getLegalEntityBalance).mockResolvedValueOnce({ clientId: null, legalEntityId: 77, balance: 9_000 });
    vi.mocked(apiService.getLegalEntityBalanceTransactions).mockResolvedValueOnce([
      {
        id: 2,
        clientId: null,
        legalEntityId: 77,
        paymentId: 911,
        amount: 9_000,
        type: 'UnallocatedAdvance',
        direction: 'Credit',
        description: 'Аванс по платежу #911',
        externalKey: 'payment-unallocated-advance:911',
        createdAt: '2026-04-01T00:00:00Z',
      },
    ]);
    vi.mocked(apiService.getPaymentsV2).mockResolvedValueOnce({
      items: [sourceAdvance, targetDebt],
      total: 2,
      page: 1,
      pageSize: 100,
      summary: {
        income: 21_000,
        expense: 0,
        balance: 21_000,
        incomeCount: 2,
        expenseCount: 0,
        total: 21_000,
      },
    });
    vi.mocked(apiService.applyLegalEntityBalanceGuarded).mockImplementationOnce(async () => persistAllocation(allocationResult(targetDebt, 9_000, 'legalEntity', 77)));

    render(<Payments />);

    fireEvent.click(screen.getByRole('button', { name: 'allocate-advance-911' }));

    expect(await screen.findByRole('dialog', { name: 'Распределить аванс' })).toBeTruthy();
    expect(apiService.getLegalEntityBalance).toHaveBeenCalledWith(77, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiService.getLegalEntityBalanceTransactions).toHaveBeenCalledWith(77, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiService.getPaymentsV2).toHaveBeenCalledWith(expect.objectContaining({
      legalEntityId: 77,
      type: 'Income',
      page: 1,
      pageSize: 100,
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));

    fireEvent.click(screen.getByRole('button', { name: 'Зачесть аванс' }));

    await waitFor(() => {
      expect(apiService.applyLegalEntityBalanceGuarded).toHaveBeenCalledWith(77, {
        paymentId: 912,
        amount: 9_000,
        description: 'Распределение аванса по платежу #911',
        sourcePaymentId: 911,
      });
    });
    expect(apiService.applyClientBalance).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Распределить аванс' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Проверить зачёт' })).toBeNull();
  });

  it('opens the existing payment modal for invoice-managed payments', async () => {
    const invoiceManagedPayment = {
      id: 551,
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

    paymentsPagedResult.payments = [invoiceManagedPayment];
    paymentsPagedResult.total = 1;
    vi.mocked(apiService.getPayment).mockResolvedValueOnce({
      ...invoiceManagedPayment,
      notes: 'Полные данные карточки',
    });

    render(<Payments />);

    fireEvent.click(await screen.findByRole('button', { name: 'edit-payment-551' }));

    await waitFor(() => {
      expect(apiService.getPayment).toHaveBeenCalledWith(551);
      expect(screen.getByTestId('payments-edit-modal').textContent).toContain('551');
    });
  });

  it('passes the selected client role into the paged payments query', async () => {
    render(<Payments />);

    const clientRoleSelect = Array.from(document.querySelectorAll('select'))
      .find((select) => Array.from(select.options).some((option) => option.value === 'expenseClient'));
    expect(clientRoleSelect).toBeTruthy();
    fireEvent.change(clientRoleSelect!, {
      target: { value: 'expenseClient' },
    });

    await waitFor(() => {
      const lastCall = usePaymentsPagedMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toMatchObject({ clientRole: 'expenseClient' });
    });
  });

  it('preloads partial remainder candidates and highlights the toolbar action', async () => {
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockResolvedValueOnce({
      items: [],
      total: 3,
      page: 1,
      pageSize: 100,
      totalOriginalAmount: 80_000,
      totalPaidAmount: 20_000,
      totalRemainderAmount: 60_000,
      includeFuture: false,
      checkedAt: '2026-05-08T00:00:00Z',
    });

    render(<Payments />);

    await waitFor(() => {
      expect(apiService.getPartialPaymentRemainderCandidates).toHaveBeenCalledWith(
        expect.objectContaining({
          includeFuture: false,
          page: 1,
          pageSize: 100,
        }),
      );
    });

    const action = screen.getByRole('button', { name: 'Частичные без остатка' });
    await waitFor(() => {
      expect(action.className).toContain('border-amber');
      expect(action.textContent).toContain('3');
    });
  });

  async function openConfirmedLegacyRemainder(options?: { canEdit?: boolean; malformed?: string }) {
    const payment: Payment = { id: 9901, date: '2026-10-01', plannedDate: '2026-10-01', amount: 40, paidAmount: 40,
      outstandingAmount: 0, hasPartialPayment: false, type: 'Income', status: 'Completed', description: 'Старый платёж для подтверждения',
      isPaid: true, notes: '', systemNotes: '', rescheduleCount: 0, createdAt: '2026-10-01T00:00:00Z' };
    const candidate = { payment, originalAmount: 100, paidAmount: 40, remainderAmount: 60, daysPastDue: 5,
      suggestedRemainderDate: '2026-11-15', needsAmountConfirmation: true, confirmationToken: 'opaque-observed' };
    if (options?.malformed === 'token') candidate.confirmationToken = '';
    if (options?.malformed === 'total') candidate.originalAmount = NaN;
    if (options?.malformed === 'balance') candidate.remainderAmount = 61;
    if (options?.malformed === 'negative') candidate.paidAmount = -40;
    if (options?.canEdit === false) rolePermissionsMock.mockReturnValue({ payments: {
      canView: true, canCreate: true, canEdit: false, canDelete: true, canExport: true, viewScope: 'all',
    } });
    vi.mocked(apiService.getPartialPaymentRemainderCandidates).mockResolvedValue({ items: [candidate], total: 1, page: 1, pageSize: 100,
      totalOriginalAmount: 100, totalPaidAmount: 40, totalRemainderAmount: 60, includeFuture: false, checkedAt: '2026-11-01T00:00:00Z' });
    const outcome = { payment, remainderPayment: { ...payment, id: 9902, amount: 60, paidAmount: 0, isPaid: false }, createdRemainder: true };
    vi.mocked(apiService.transferExistingPaymentRemainder).mockResolvedValue(outcome);
    const rendered = render(<Payments />);
    const toolbar = screen.getByRole('button', { name: 'Частичные без остатка' });
    await waitFor(() => expect(toolbar.textContent).toContain('1')); fireEvent.click(toolbar);
    const button = await screen.findByRole('button', { name: 'Создать остаток' });
    return { ...rendered, payment, outcome, button };
  }

  it('remainder confirmation shows the legacy origin and sends exactly the confirmed snapshot', async () => {
    const { button } = await openConfirmedLegacyRemainder();
    expect(screen.getByText('Сумма из старой заметки. Проверьте её перед переносом.')).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(apiService.transferExistingPaymentRemainder).toHaveBeenCalledWith(9901, '2026-11-15', {
      originalAmount: 100, expectedAmount: 40, expectedPaidAmount: 40, confirmationToken: 'opaque-observed',
    }));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Подтвердите сумму старого платежа',
      description: expect.stringContaining('Общая сумма предложена по старой заметке.') }));
  });

  it.each(['token', 'total', 'balance', 'negative'])('remainder confirmation rejects malformed %s before confirming or sending', async malformed => {
    const { button } = await openConfirmedLegacyRemainder({ malformed }); fireEvent.click(button);
    expect(confirmMock).not.toHaveBeenCalled(); expect(apiService.transferExistingPaymentRemainder).not.toHaveBeenCalled();
  });

  it('remainder confirmation requires edit permission', async () => {
    const { button } = await openConfirmedLegacyRemainder({ canEdit: false }); expect((button as HTMLButtonElement).disabled).toBe(true); fireEvent.click(button);
    expect(confirmMock).not.toHaveBeenCalled(); expect(apiService.transferExistingPaymentRemainder).not.toHaveBeenCalled();
  });

  it('remainder confirmation cancellation sends no mutation', async () => {
    confirmMock.mockResolvedValue(false); const { button } = await openConfirmedLegacyRemainder(); fireEvent.click(button);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false)); expect(apiService.transferExistingPaymentRemainder).not.toHaveBeenCalled();
  });

  it.each(['view', 'permission', 'actor', 'unmount'])('remainder confirmation ignores approval after a change of %s', async change => {
    let approve!: (value: boolean) => void; confirmMock.mockImplementation(() => new Promise<boolean>(resolve => { approve = resolve; }));
    const rendered = await openConfirmedLegacyRemainder(); fireEvent.click(rendered.button); await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    const oldToken = localStorage.getItem('pp_token'); const oldEpoch = localStorage.getItem('pp.auth-session-epoch.v1');
    try {
      if (change === 'view') rendered.rerender(<Payments defaultType="Expense" lockType />);
      else if (change === 'permission') {
        rolePermissionsMock.mockReturnValue({ payments: { canView: true, canCreate: true, canEdit: false, canDelete: true, canExport: true, viewScope: 'all' } });
        rendered.rerender(<Payments />);
      } else if (change === 'actor') localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: 'another-synthetic-user' }))}.signature`);
      else rendered.unmount();
      await act(async () => { approve(true); }); expect(apiService.transferExistingPaymentRemainder).not.toHaveBeenCalled();
    } finally {
      if (oldToken === null) localStorage.removeItem('pp_token'); else localStorage.setItem('pp_token', oldToken);
      if (oldEpoch === null) localStorage.removeItem('pp.auth-session-epoch.v1'); else localStorage.setItem('pp.auth-session-epoch.v1', oldEpoch);
    }
  });

  it('remainder confirmation holds one pending operation across repeated clicks', async () => {
    const rendered = await openConfirmedLegacyRemainder();
    let complete!: (value: typeof rendered.outcome) => void;
    vi.mocked(apiService.transferExistingPaymentRemainder).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    fireEvent.click(rendered.button); await waitFor(() => expect(apiService.transferExistingPaymentRemainder).toHaveBeenCalledTimes(1));
    fireEvent.click(rendered.button); expect(confirmMock).toHaveBeenCalledTimes(1); expect(apiService.transferExistingPaymentRemainder).toHaveBeenCalledTimes(1);
    await act(async () => { complete(rendered.outcome); }); await waitFor(() => expect((rendered.button as HTMLButtonElement).disabled).toBe(false));
  });

  it('opens a route-driven payment preview and closes it back through the callback', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();

    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 880,
      amount: 25_000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Платеж по банку',
      notes: 'Оплачен полностью',
      systemNotes: '',
      isPaid: true,
      paidAmount: 25_000,
      outstandingAmount: 0,
      hasPartialPayment: false,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      client: { id: 12, name: 'Тестовый клиент' },
      clientCase: { id: 44, title: 'Дело о взыскании' },
      paymentSource: { id: 3, name: 'Банк', createdAt: '2026-01-01T00:00:00Z' },
      contractId: 77,
      invoiceId: 551,
      account: '551',
    } as unknown as Payment);

    render(
      <Payments
        routePaymentId={880}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();
    await waitFor(() => {
      expect(apiService.getPayment).toHaveBeenCalledWith(880);
    });

    expect(screen.getByText('Платеж #880')).toBeTruthy();
    expect(screen.getByText('Оплачен полностью')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Закрыть' })[1]);

    expect(onRoutePaymentChange).toHaveBeenCalledWith(null);
    expect(onRoutePaymentExit).toHaveBeenCalledTimes(1);
  });

  it('returns to the route origin after saving an edited route-driven payment', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();
    const refresh = vi.fn().mockResolvedValue(undefined);

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      refresh,
    });
    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 883,
      amount: 25_000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Expense',
      status: 'Pending',
      description: 'Оплата исполнителю',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 25_000,
      hasPartialPayment: false,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      documentKind: 'Payment',
    } as unknown as Payment);
    vi.mocked(apiService.updatePayment).mockResolvedValue({ id: 883, status: 'Completed' } as Payment);

    render(
      <Payments
        routePaymentId={883}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));

    expect(await screen.findByTestId('payments-edit-modal')).toBeTruthy();
    expect(onRoutePaymentChange).toHaveBeenCalledWith(null);
    expect(onRoutePaymentExit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'submit payment edit' }));

    await waitFor(() => {
      expect(apiService.updatePayment).toHaveBeenCalledWith(
        883,
        expect.objectContaining({ status: 'Completed' }),
      );
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(onRoutePaymentExit).not.toHaveBeenCalled();
      expect(screen.getByTestId('payments-edit-modal')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'close payment edit' }));
    expect(onRoutePaymentExit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('payments-edit-modal')).toBeNull();
  });

  it('returns to the route origin when route-driven payment editing is cancelled', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();

    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 884,
      amount: 8_500,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Expense',
      status: 'Pending',
      description: 'Оплата исполнителю',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 8_500,
      hasPartialPayment: false,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      documentKind: 'Payment',
    } as unknown as Payment);

    render(
      <Payments
        routePaymentId={884}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    expect(await screen.findByTestId('payments-edit-modal')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'close payment edit' }));

    expect(screen.queryByTestId('payments-edit-modal')).toBeNull();
    expect(onRoutePaymentExit).toHaveBeenCalledTimes(1);
  });

  it('keeps route-driven payment editing open when saving fails', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();

    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 885,
      amount: 9_500,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Expense',
      status: 'Pending',
      description: 'Оплата исполнителю',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 9_500,
      hasPartialPayment: false,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      documentKind: 'Payment',
    } as unknown as Payment);
    vi.mocked(apiService.updatePayment).mockRejectedValue(new Error('database unavailable'));

    render(
      <Payments
        routePaymentId={885}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    expect(await screen.findByTestId('payments-edit-modal')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'submit payment edit' }));

    await waitFor(() => {
      expect(apiService.updatePayment).toHaveBeenCalledWith(885, expect.objectContaining({ status: 'Completed' }));
    });
    expect(screen.getByTestId('payments-edit-modal')).toBeTruthy();
    expect(onRoutePaymentExit).not.toHaveBeenCalled();
  });

  it('annuls a route-driven payment preview and closes the preview after refresh', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();
    const refresh = vi.fn().mockResolvedValue(undefined);

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      refresh,
    });
    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 881,
      amount: 15_000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Expense',
      status: 'Overdue',
      description: 'Просроченный расходный платеж',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 1_500,
      outstandingAmount: 13_500,
      hasPartialPayment: true,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      clientId: 12,
      expenseClientId: 34,
      client: { id: 12, name: 'Безняков' },
      expenseClient: { id: 34, name: 'Поставщик' },
      documentKind: 'Payment',
    } as unknown as Payment);
    vi.mocked(apiService.updatePayment).mockResolvedValue({ id: 881, status: 'Cancelled' } as Payment);

    render(
      <Payments
        routePaymentId={881}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Аннулировать' }));

    await waitFor(() => {
      expect(apiService.updatePayment).toHaveBeenCalledWith(
        881,
        expect.objectContaining({
          status: 'Cancelled',
          isPaid: false,
          paidAmount: 0,
          paidDate: undefined,
          lastPaymentDate: undefined,
          type: 'Expense',
          expenseClientId: 34,
        }),
      );
    });
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Аннулировать' }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onRoutePaymentChange).toHaveBeenCalledWith(null);
    expect(onRoutePaymentExit).toHaveBeenCalledTimes(1);
  });

  it('deletes a route-driven payment preview only after confirmation succeeds', async () => {
    const onRoutePaymentChange = vi.fn();
    const onRoutePaymentExit = vi.fn();
    const refresh = vi.fn().mockResolvedValue(undefined);

    usePaymentsPagedMock.mockReturnValue({
      ...paymentsPagedResult,
      refresh,
    });
    vi.mocked(apiService.getPayment).mockResolvedValue({
      id: 882,
      amount: 15_000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      type: 'Expense',
      status: 'Overdue',
      description: 'Просроченный расходный платеж',
      notes: '',
      systemNotes: '',
      isPaid: false,
      paidAmount: 0,
      outstandingAmount: 15_000,
      hasPartialPayment: false,
      rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z',
      documentKind: 'Payment',
    } as unknown as Payment);
    vi.mocked(apiService.deletePayment).mockResolvedValue(undefined);

    render(
      <Payments
        routePaymentId={882}
        onRoutePaymentChange={onRoutePaymentChange}
        onRoutePaymentExit={onRoutePaymentExit}
      />,
    );

    expect(await screen.findByTestId('payments-route-payment-preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));

    await waitFor(() => {
      expect(apiService.deletePayment).toHaveBeenCalledWith(882);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onRoutePaymentChange).toHaveBeenCalledWith(null);
    expect(onRoutePaymentExit).toHaveBeenCalledTimes(1);
  });
  it('retains the confirmed payment response and open editor when the post-save journal refresh fails', async () => {
    const saved = {
      id: 9921, amount: 25_000, date: '2026-04-10', plannedDate: '2026-04-10', type: 'Expense',
      status: 'Completed', description: 'Подтверждённый ответ', notes: '', systemNotes: '', isPaid: true,
      paidAmount: 25_000, outstandingAmount: 0, hasPartialPayment: false, rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z', documentKind: 'Payment',
    } as Payment;
    const refresh = vi.fn().mockRejectedValue(new Error('Read refresh failed'));
    usePaymentsPagedMock.mockReturnValue({ ...paymentsPagedResult, refresh });
    vi.mocked(apiService.getPayment).mockResolvedValue(saved);
    vi.mocked(apiService.updatePayment).mockResolvedValue(saved);
    const onRoutePaymentExit = vi.fn();
    render(<Payments routePaymentId={saved.id} onRoutePaymentChange={vi.fn()} onRoutePaymentExit={onRoutePaymentExit} />);
    await screen.findByTestId('payments-route-payment-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    await screen.findByTestId('payments-edit-modal');
    fireEvent.click(screen.getByRole('button', { name: 'submit payment edit' }));
    await waitFor(() => expect(doc04SavedResults).toEqual([saved]));
    expect(apiService.updatePayment).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('payments-edit-modal')).toBeTruthy();
    expect(onRoutePaymentExit).not.toHaveBeenCalled();
  });

  it('passes a typed HTTP failure unchanged through the parent save adapter', async () => {
    doc04Errors.length = 0;
    const saved = { id: 9922, amount: 25_000, date: '2026-04-10', plannedDate: '2026-04-10', type: 'Expense',
      status: 'Pending', description: 'Текущая карточка', notes: '', systemNotes: '', isPaid: false,
      paidAmount: 0, outstandingAmount: 25_000, hasPartialPayment: false, rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z', documentKind: 'Payment' } as Payment;
    const typed = Object.assign(new Error('Permission changed'), { status: 403 });
    vi.mocked(apiService.getPayment).mockResolvedValue(saved); vi.mocked(apiService.updatePayment).mockRejectedValue(typed);
    render(<Payments routePaymentId={saved.id} onRoutePaymentChange={vi.fn()} onRoutePaymentExit={vi.fn()} />);
    await screen.findByTestId('payments-route-payment-preview');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' })); await screen.findByTestId('payments-edit-modal');
    fireEvent.click(screen.getByRole('button', { name: 'submit payment edit' }));
    await waitFor(() => expect(doc04Errors).toEqual([typed]));
    expect(doc04Errors[0]).toBe(typed); expect(screen.getByTestId('payments-edit-modal')).toBeTruthy();
  });

  it('does not report an explicitly adopted canonical outcome as a save failure', async () => {
    doc04Errors.length = 0; doc04ToastError.mockClear();
    const saved = { id: 9923, type: 'Expense', amount: 25_000, date: '2026-04-10', plannedDate: '2026-04-10',
      status: 'Pending', description: 'Подтверждённый платёж', notes: '', systemNotes: '', isPaid: false,
      paidAmount: 0, outstandingAmount: 25_000, hasPartialPayment: false, rescheduleCount: 0,
      createdAt: '2026-04-10T00:00:00Z', documentKind: 'Payment' } as Payment;
    const adopted = new PaymentCreateAdoptedError(saved);
    vi.mocked(apiService.getPayment).mockResolvedValue(saved); vi.mocked(apiService.updatePayment).mockRejectedValue(adopted);
    render(<Payments routePaymentId={saved.id} onRoutePaymentChange={vi.fn()} onRoutePaymentExit={vi.fn()} />);
    await screen.findByTestId('payments-route-payment-preview'); fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    await screen.findByTestId('payments-edit-modal'); fireEvent.click(screen.getByRole('button', { name: 'submit payment edit' }));
    await waitFor(() => expect(doc04Errors).toEqual([adopted]));
    expect(doc04ToastError).not.toHaveBeenCalled(); expect(doc04Errors[0]).toBe(adopted);
  });

});
