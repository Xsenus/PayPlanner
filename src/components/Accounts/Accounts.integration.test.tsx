import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';

import { Accounts } from './Accounts';
import type { Act, ActInput, AccountRegistryRow, AccountsSummary, Client, Contract, Invoice, Payment } from '../../types';
import { clearInvoiceEditorDraft, peekInvoiceEditorDraft, type InvoiceEditorDraftState } from '../../utils/invoiceEditorBridge';

const {
  createPaymentMock,
  createInvoiceMock,
  getActResponsiblesMock,
  getAccountsRegistryResultMock,
  getPayablesDashboardResultMock,
  getClientsMock,
  getLegalEntitiesMock,
  getContractsMock,
  getInvoiceMock,
  getInvoiceCreationResultMock,
  updateInvoiceMock,
  updateActMock,
  invoiceModalPropsSpy,
  paymentModalPropsSpy,
  refreshAccountsMock,
  refreshPayablesDashboardMock,
  toastErrorMock,
  updateInvoiceWorkflowStatusMock,
  changeInvoicesResponsibleMock,
  updateInvoiceManagedPaymentMock,
  updatePaymentMock,
  getDocumentStatusesMock,
  getClientBalanceMock,
  applyClientBalanceMock,
  rolePermissionsResult,
} = vi.hoisted(() => ({
  createPaymentMock: vi.fn(),
  createInvoiceMock: vi.fn(),
  getActResponsiblesMock: vi.fn(),
  getAccountsRegistryResultMock: vi.fn(),
  getPayablesDashboardResultMock: vi.fn(),
  getClientsMock: vi.fn(),
  getLegalEntitiesMock: vi.fn(),
  getContractsMock: vi.fn(),
  getInvoiceMock: vi.fn(),
  getInvoiceCreationResultMock: vi.fn(),
  updateInvoiceMock: vi.fn(),
  updateActMock: vi.fn(),
  invoiceModalPropsSpy: vi.fn(),
  paymentModalPropsSpy: vi.fn(),
  refreshAccountsMock: vi.fn(),
  refreshPayablesDashboardMock: vi.fn(),
  toastErrorMock: vi.fn(),
  updateInvoiceWorkflowStatusMock: vi.fn(),
  changeInvoicesResponsibleMock: vi.fn(),
  updateInvoiceManagedPaymentMock: vi.fn(),
  updatePaymentMock: vi.fn(),
  getDocumentStatusesMock: vi.fn(),
  getClientBalanceMock: vi.fn(),
  applyClientBalanceMock: vi.fn(),
  rolePermissionsResult: {
    clients: { canView: false, canCreate: false, canEdit: false, canDelete: false },
    legalEntities: { canView: false, canCreate: false, canEdit: false, canDelete: false },
    accounts: { canView: true, canCreate: true, canEdit: true, canDelete: false },
    acts: { canView: true, canCreate: true, canEdit: true, canDelete: false },
    contracts: { canView: false, canCreate: false, canEdit: false, canDelete: false },
    payments: { canView: true, canCreate: true, canEdit: true, canDelete: false },
  },
}));

function createPermissions() {
  return rolePermissionsResult;
}

function createInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 528,
    invoiceEntityId: 24,
    number: '24',
    date: '2026-04-02',
    dueDate: '2026-04-03',
    amount: 15_000,
    type: 'Income',
    status: 'Completed',
    isPaid: true,
    clientId: 55,
    clientName: 'Test Client',
    clientCaseId: 701,
    responsibleName: 'Test Responsible',
    createdAt: '2026-04-02T10:00:00Z',
    ...overrides,
  } as Invoice;
}

function createRepresentativePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 528,
    invoiceId: 24,
    date: '2026-04-02',
    plannedDate: '2026-04-02',
    paidDate: '2026-04-03',
    amount: 10_000,
    type: 'Income',
    status: 'Completed',
    isPaid: true,
    description: 'Representative payment for invoice 24',
    createdAt: '2026-04-02T10:05:00Z',
    updatedAt: null,
    documentKind: 'Payment',
    account: '24',
    accountDate: '2026-04-02',
    ...overrides,
  } as Payment;
}

function createSiblingPayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 529,
    invoiceId: 24,
    date: '2026-04-03',
    plannedDate: '2026-04-03',
    paidDate: '2026-04-04',
    amount: 5_000,
    type: 'Income',
    status: 'Completed',
    isPaid: true,
    description: 'Sibling payment for invoice 24',
    createdAt: '2026-04-03T12:00:00Z',
    updatedAt: null,
    documentKind: 'Payment',
    account: '24',
    accountDate: '2026-04-02',
    ...overrides,
  } as Payment;
}

function createLegacySiblingPayment(overrides: Partial<Payment> = {}): Payment {
  return createSiblingPayment({
    id: 530,
    invoiceId: undefined,
    description: 'Legacy sibling payment for invoice 24',
    ...overrides,
  });
}

function createAccountRow(options?: {
  invoice?: Invoice;
  payments?: Payment[];
  status?: AccountRegistryRow['status'];
}): AccountRegistryRow {
  const payments = options?.payments ?? [createRepresentativePayment(), createSiblingPayment()];
  return {
    groupKey: 'invoice-24',
    accountNumber: '24',
    invoice: options?.invoice ?? createInvoice(),
    payments,
    acts: [],
    totalAmount: payments.reduce((sum, payment) => sum + (payment.amount ?? 0), 0),
    dueDate: '2026-04-03',
    paidDate: '2026-04-03',
    status: options?.status ?? 'paid',
    type: 'Income',
    isOverdue: false,
  };
}

function createSummary(): AccountsSummary {
  return {
    total: { amount: 15_000, count: 1 },
    pending: { amount: 0, count: 0 },
    paid: { amount: 15_000, count: 1 },
    overdue: { amount: 0, count: 0 },
    cancelled: { amount: 0, count: 0 },
  };
}

function createClient(): Client {
  return {
    id: 55,
    name: 'Test Client',
    email: '',
    phone: '',
    company: '',
    address: '',
    notes: '',
    createdAt: '2026-03-01T00:00:00Z',
    isActive: true,
  };
}

function createContract(overrides: Partial<Contract> = {}): Contract {
  return {
    id: 77,
    number: 'CTR-77',
    title: 'Bankruptcy support',
    date: '2026-04-01',
    billingMode: 'Fixed',
    status: 'Concluded',
    isOpenEnded: true,
    amount: 25_000,
    createdAt: '2026-04-01T00:00:00Z',
    invoiceAmountTotal: 15_000,
    actAmountTotal: 0,
    paymentAmountTotal: 0,
    clients: [{ id: 55, name: 'Test Client' }],
    invoiceIds: [528],
    actIds: [],
    paymentIds: [],
    ...overrides,
  } as Contract;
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
  useRolePermissions: () => createPermissions(),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: (value: string) => value,
}));

vi.mock('../../hooks/useToast', () => {
  const toast = {
    success: vi.fn(),
    error: toastErrorMock,
    info: vi.fn(),
    warning: vi.fn(),
  };
  return { useToast: () => toast };
});

vi.mock('../../hooks/usePersistedTableSettings', () => ({
  usePersistedTableSettings: ({
    columns,
    defaultPageSize,
  }: {
    columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>;
    defaultPageSize: number;
  }) => createPersistedTableSettings(columns, defaultPageSize),
}));

vi.mock('../../hooks/useClients', () => ({
  useClients: () => ({
    clients: [createClient()],
    loading: false,
    refreshing: false,
    error: null,
  }),
}));

vi.mock('../../hooks/useAccountsRegistry', () => ({
  useAccountsRegistry: (params: unknown) => getAccountsRegistryResultMock(params),
}));

vi.mock('../../hooks/usePayablesDashboard', () => ({
  usePayablesDashboard: (params: unknown) => getPayablesDashboardResultMock(params),
}));

vi.mock('../../hooks/useTableSelection', () => ({
  useTableSelection: () => ({
    selectedIds: [],
    selectedIdSet: new Set<number>(),
    selectedCount: 0,
    allVisibleSelected: false,
    someVisibleSelected: false,
    isSelected: () => false,
    clearSelection: vi.fn(),
    selectOnly: vi.fn(),
    toggleSelection: vi.fn(),
    toggleAllVisible: vi.fn(),
  }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    createInvoice: createInvoiceMock,
    createPayment: createPaymentMock,
    getInvoice: getInvoiceMock,
    getInvoiceCreationResult: getInvoiceCreationResultMock,
    updateInvoice: updateInvoiceMock,
    updateAct: updateActMock,
    getClients: getClientsMock,
    getLegalEntities: getLegalEntitiesMock,
    getContracts: getContractsMock,
    getActResponsibles: getActResponsiblesMock,
    updateInvoiceWorkflowStatus: updateInvoiceWorkflowStatusMock,
    changeInvoicesResponsible: changeInvoicesResponsibleMock,
    updateInvoiceManagedPayment: updateInvoiceManagedPaymentMock,
    updatePayment: updatePaymentMock,
    getDocumentStatuses: getDocumentStatusesMock,
    getClientBalance: getClientBalanceMock,
    applyClientBalance: applyClientBalanceMock,
  },
}));

vi.mock('../../utils/invoiceEditorBridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../utils/invoiceEditorBridge')>(),
  clearInvoiceEditorDraft: vi.fn(),
  peekInvoiceEditorDraft: vi.fn(() => null),
}));

vi.mock('./InvoiceModal', () => ({
  InvoiceModal: (props: {
    open: boolean;
    relatedPayments?: Payment[];
    paymentsLoading?: boolean;
    onBack?: () => void;
    onClose?: () => void;
    onEditRelatedPayment?: (payment: Payment) => void;
    allowedCounterpartyScopes?: string[];
    clients?: Client[];
    legalEntities?: unknown[];
    onOpenClient?: unknown;
    onOpenContract?: unknown;
  }) => {
    invoiceModalPropsSpy(props);
    if (!props.open) {
      return null;
    }

    return (
      <div data-testid="invoice-modal">
        <div>{`payments-loading:${String(props.paymentsLoading)}`}</div>
        <button type="button" onClick={props.onBack}>invoice-back</button>
        <button type="button" onClick={props.onClose}>invoice-close</button>
        {(props.relatedPayments ?? []).map((payment) => (
          <div key={payment.id}>
            <div>{payment.description}</div>
            <button
              type="button"
              data-testid={`invoice-related-payment-link-${payment.id}`}
              onClick={() => props.onEditRelatedPayment?.(payment)}
            >
              {`open-related-payment-${payment.id}`}
            </button>
          </div>
        ))}
      </div>
    );
  },
}));

vi.mock('../Calendar/PaymentModal', () => ({
  PaymentModal: (props: {
    isOpen: boolean;
    onSubmit?: (payload: unknown) => Promise<unknown>;
    payment?: Payment;
    linkedInvoice?: {
      invoiceEntityId: number;
      invoiceRecordId?: number | null;
      number: string;
      date: string;
      clientId?: number | null;
      legalEntityId?: number | null;
      expenseClientId?: number | null;
      expenseLegalEntityId?: number | null;
      clientCaseId?: number | null;
      contractId?: number | null;
      type?: 'Income' | 'Expense';
    } | null;
  }) => {
    paymentModalPropsSpy(props);
    if (!props.isOpen) {
      return null;
    }

    return (
      <div data-testid="payment-modal">
        <div>{`payment-id:${props.payment?.id ?? ''}`}</div>
        <div>{`payment-description:${props.payment?.description ?? ''}`}</div>
        <div>{`linked-invoice-id:${props.linkedInvoice?.invoiceEntityId ?? ''}`}</div>
        <div>{`linked-invoice-record-id:${props.linkedInvoice?.invoiceRecordId ?? ''}`}</div>
        <div>{`linked-invoice-number:${props.linkedInvoice?.number ?? ''}`}</div>
        <div>{`linked-invoice-date:${props.linkedInvoice?.date ?? ''}`}</div>
        <div>{`linked-client-id:${props.linkedInvoice?.clientId ?? ''}`}</div>
        <div>{`linked-legal-entity-id:${props.linkedInvoice?.legalEntityId ?? ''}`}</div>
        <div>{`linked-expense-client-id:${props.linkedInvoice?.expenseClientId ?? ''}`}</div>
        <div>{`linked-expense-legal-entity-id:${props.linkedInvoice?.expenseLegalEntityId ?? ''}`}</div>
        <div>{`linked-case-id:${props.linkedInvoice?.clientCaseId ?? ''}`}</div>
        <div>{`linked-contract-id:${props.linkedInvoice?.contractId ?? ''}`}</div>
        <div>{`linked-type:${props.linkedInvoice?.type ?? ''}`}</div>
        <button
          type="button"
          onClick={() => {
            const payment = props.payment;
            if (!payment || !props.onSubmit) {
              return;
            }

            const payload = {
              id: payment.id,
              date: payment.date,
              plannedDate: payment.plannedDate ?? payment.date,
              amount: payment.amount,
              paidAmount: payment.amount,
              lastPaymentDate: payment.paidDate ?? payment.date,
              type: payment.type,
              status: payment.status,
              description: payment.description ?? '',
              isPaid: payment.isPaid,
              paidDate: payment.paidDate ?? payment.date,
              notes: payment.notes ?? '',
              systemNotes: payment.systemNotes ?? '',
              rescheduleCount: payment.rescheduleCount ?? 0,
              clientId: payment.clientId ?? 55,
              clientCaseId: payment.clientCaseId ?? 701,
              invoiceId: payment.invoiceId ?? 24,
              account: payment.account ?? '24',
              accountDate: payment.accountDate ?? '2026-04-02',
            };

            void props.onSubmit(payload).catch(() => undefined);
          }}
        >
          submit-payment
        </button>
      </div>
    );
  },
}));

vi.mock('../Acts/ActModal', () => ({
  ActModal: ({ open, act, onSubmit }: {
    open: boolean;
    act: Act | null;
    onSubmit: (payload: ActInput) => Promise<void>;
  }) => open && act ? (
    <button type="button" onClick={() => void onSubmit({
      number: act.number,
      date: act.date,
      amount: act.amount,
      status: act.status,
      invoiceId: act.invoiceId ?? undefined,
      invoiceNumber: act.invoiceNumber ?? undefined,
    })}>
      Сохранить акт
    </button>
  ) : null,
}));

vi.mock('../Clients/ClientStatusBadge', () => ({
  ClientStatusBadge: () => null,
}));

vi.mock('../DateRange/DatePeriodPicker', () => ({
  DatePeriodPicker: () => null,
}));

vi.mock('../ui/FormPromptModal', () => ({
  FormPromptModal: ({
    open,
    title,
    description,
    fields,
    onConfirm,
    confirmLabel = 'Подтвердить',
  }: {
    open: boolean;
    title: string;
    description?: string;
    fields: Array<{
      key: string;
      label: string;
      value: string;
      onChange: (value: string) => void;
      options?: Array<{ value: string; label: string }>;
    }>;
    onConfirm: () => void | Promise<void>;
    confirmLabel?: string;
  }) => (
    open ? (
      <div role="dialog" aria-label={title}>
        {description ? <p>{description}</p> : null}
        {fields.map((field) => (
          <label key={field.key}>
            {field.label}
            <select
              aria-label={field.label}
              value={field.value}
              onChange={(event) => field.onChange(event.target.value)}
            >
              {(field.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="button" onClick={() => void onConfirm()}>{confirmLabel}</button>
      </div>
    ) : null
  ),
}));

vi.mock('../ui/LookupSelect', () => ({
  LookupSelect: ({
    label,
    value,
    options,
    onChange,
    placeholder,
    emptyOptionLabel,
  }: {
    label?: string;
    value: string;
    options: Array<{ value: string; label: string }>;
    onChange: (value: string) => void;
    placeholder?: string;
    emptyOptionLabel?: string;
  }) => (
    <label>
      {label}
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{emptyOptionLabel ?? placeholder ?? 'Не выбрано'}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ),
}));

vi.mock('../ui/CounterpartyPickerModal', () => ({
  CounterpartyPickerModal: ({
    open,
    onSelect,
  }: {
    open: boolean;
    onSelect?: (selection: { kind: 'client'; id: number; name: string } | null) => void;
  }) => (
    open ? (
      <div role="dialog" aria-label="Выбор клиента / поставщика">
        <button type="button" onClick={() => onSelect?.({ kind: 'client', id: 55, name: 'Test Client' })}>
          Test Client
        </button>
      </div>
    ) : null
  ),
}));

vi.mock('../ui/TableContextMenu', () => ({
  TableContextMenu: () => null,
}));

vi.mock('../ui/TableColumnSettings', () => ({
  TableColumnSettings: () => null,
}));

vi.mock('../ui/TablePagination', () => ({
  TablePagination: () => null,
}));

vi.mock('../ui/TableSelectCheckbox', () => ({
  TableSelectCheckbox: () => null,
}));

describe('Accounts integration', () => {
  const clearInvoiceEditorDraftMock = vi.mocked(clearInvoiceEditorDraft);
  const peekInvoiceEditorDraftMock = vi.mocked(peekInvoiceEditorDraft);

  beforeEach(() => {
    createInvoiceMock.mockReset();
    Object.assign(rolePermissionsResult.clients, { canView: false, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.legalEntities, { canView: false, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.accounts, { canView: true, canCreate: true, canEdit: true, canDelete: false });
    Object.assign(rolePermissionsResult.acts, { canView: true, canCreate: true, canEdit: true, canDelete: false });
    Object.assign(rolePermissionsResult.contracts, { canView: false, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.payments, { canView: true, canCreate: true, canEdit: true, canDelete: false });
    getActResponsiblesMock.mockReset();
    getAccountsRegistryResultMock.mockReset();
    getPayablesDashboardResultMock.mockReset();
    getClientsMock.mockReset();
    getLegalEntitiesMock.mockReset();
    getContractsMock.mockReset();
    getInvoiceMock.mockReset();
    getInvoiceCreationResultMock.mockReset();
    updateInvoiceMock.mockReset();
    updateActMock.mockReset();
    invoiceModalPropsSpy.mockReset();
    paymentModalPropsSpy.mockReset();
    refreshAccountsMock.mockReset();
    refreshPayablesDashboardMock.mockReset();
    toastErrorMock.mockReset();
    updateInvoiceWorkflowStatusMock.mockReset();
    changeInvoicesResponsibleMock.mockReset();
    updateInvoiceManagedPaymentMock.mockReset();
    updatePaymentMock.mockReset();
    getDocumentStatusesMock.mockReset();
    getClientBalanceMock.mockReset();
    applyClientBalanceMock.mockReset();
    createPaymentMock.mockReset();
    clearInvoiceEditorDraftMock.mockReset();
    peekInvoiceEditorDraftMock.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();

    getAccountsRegistryResultMock.mockReturnValue({
      items: [createAccountRow()],
      total: 1,
      totalConfirmed: true,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });
    getPayablesDashboardResultMock.mockReturnValue({
      data: {
        totalOutstanding: 8_000,
        overdueOutstanding: 3_000,
        upcomingOutstanding: 5_000,
        supplierCount: 2,
        paymentCount: 3,
        dueBuckets: [
          { key: 'overdue', label: 'Просрочено', amount: 3_000, count: 1 },
          { key: 'week', label: '7 дней', amount: 5_000, count: 2 },
        ],
        suppliers: [
          {
            supplierId: 77,
            supplierName: 'Geo Supplier',
            totalOutstanding: 5_000,
            overdueOutstanding: 0,
            nearestDueDate: '2026-04-25',
            paymentCount: 2,
            caseCount: 1,
          },
        ],
      },
      loading: false,
      error: null,
      refresh: refreshPayablesDashboardMock,
    });
    getInvoiceMock.mockResolvedValue(createInvoice());
    getClientsMock.mockResolvedValue([createClient()]);
    getLegalEntitiesMock.mockResolvedValue([]);
    getContractsMock.mockResolvedValue({
      items: [createContract()],
      total: 1,
      page: 1,
      pageSize: 200,
    });
    getActResponsiblesMock.mockResolvedValue([]);
    updateInvoiceWorkflowStatusMock.mockResolvedValue({});
    changeInvoicesResponsibleMock.mockResolvedValue({ updated: 1, responsibleUserId: 9 });
    updateInvoiceManagedPaymentMock.mockResolvedValue(createSiblingPayment());
    updatePaymentMock.mockResolvedValue(createSiblingPayment());
    getDocumentStatusesMock.mockResolvedValue([]);
    getClientBalanceMock.mockResolvedValue({ clientId: 69, balance: 0 });
    applyClientBalanceMock.mockResolvedValue({ appliedAmount: 0, balance: 0 });
    createPaymentMock.mockResolvedValue(createSiblingPayment({ id: 600 }));
    clearInvoiceEditorDraftMock.mockImplementation(() => undefined);
    peekInvoiceEditorDraftMock.mockReturnValue(null);
  });

  it('opens task billing from income accounts when the entry is provided', () => {
    const open = vi.fn();
    render(<Accounts defaultType="Income" lockType onOpenTaskBilling={open} />);
    fireEvent.click(screen.getByRole('button', { name: 'Анализ оплаты задач' }));
    expect(open).toHaveBeenCalledOnce();
  });

  it('opens the prepared task invoice draft in the income invoice editor', async () => {
    const draft = { mode: 'create', presentation: 'modal', pageViewMode: false, billingTaskIds: [42],
      form: { type: 'Income', description: 'Работа клиента' }, lineItems: [{ id: '1', name: 'Работа клиента' }],
      selectedActs: [], selectedClientCaseIds: [15] } as unknown as InvoiceEditorDraftState;
    const handled = vi.fn();
    render(<Accounts defaultType="Income" lockType initialCreateDraft={{ key: 123, draft }} onInitialCreateDraftHandled={handled} />);
    await screen.findByTestId('invoice-modal');
    expect(invoiceModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ open: true, mode: 'create', resumeDraft: draft }));
    expect(handled).toHaveBeenCalledWith(123);
  });

  it('returns a rejected task draft to reconciliation with its original task IDs and counterparty', async () => {
    const draft = { mode: 'create', presentation: 'modal', pageViewMode: false, billingTaskIds: [41, 42],
      form: { type: 'Income', clientId: '', legalEntityId: '69' }, lineItems: [], selectedActs: [],
      selectedClientCaseIds: [15] } as unknown as InvoiceEditorDraftState;
    const review = vi.fn();
    createInvoiceMock.mockRejectedValueOnce(new Error('Связь потеряна'));
    createInvoiceMock.mockRejectedValueOnce(Object.assign(new Error('Задачи изменились'), {
      status: 422, details: { code: 'invoice-billing-tasks-changed' },
    }));
    const initial = { key: 555, draft };
    render(<Accounts defaultType="Income" lockType initialCreateDraft={initial} onReviewTaskBilling={review} />);
    await screen.findByTestId('invoice-modal');
    const editor = () => invoiceModalPropsSpy.mock.lastCall?.[0] as {
      onReviewBillingTasks?: () => void; onSubmit: (payload: unknown) => Promise<void>;
    };
    const payload = { type: 'Income', billingTaskIds: [41, 42], legalEntityId: 27 };
    await act(async () => editor().onSubmit(payload));
    expect(editor().onReviewBillingTasks).toBeUndefined();
    expect(review).not.toHaveBeenCalled();
    await act(async () => editor().onSubmit(payload));
    expect(editor().onReviewBillingTasks).toBeDefined();
    act(() => editor().onReviewBillingTasks?.());
    await waitFor(() => expect(review).toHaveBeenCalledExactlyOnceWith({ taskIds: [41, 42], clientId: null, legalEntityId: 69 }));
    expect(screen.queryByTestId('invoice-modal')).toBeNull();
    expect(createInvoiceMock).toHaveBeenCalledTimes(2);
  });

  it('recovers a saved invoice after reload without submitting another create request', async () => {
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: '7' }))}.signature`);
    localStorage.setItem('pp.auth-session-epoch.v1', 'invoice-recovery-session');
    const requestId = 'b5ab1bcf-68bb-432f-b50d-8f59eaad96ee';
    const pendingKey = `pp.invoice-creation.v1:7:invoice-recovery-session:${requestId}`;
    sessionStorage.setItem(pendingKey, '1');

    localStorage.setItem('pp.auth-session-epoch.v1', 'another-session');
    const otherSession = render(<Accounts defaultType="Income" />);
    expect(screen.queryByRole('button', { name: 'Проверить сохранение счёта' })).toBeNull();
    otherSession.unmount();

    localStorage.setItem('pp.auth-session-epoch.v1', 'invoice-recovery-session');
    getInvoiceCreationResultMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce(createInvoice({ id: 882, number: '24' }));
    const routeChange = vi.fn();
    render(<Accounts defaultType="Income" onRouteInvoiceChange={routeChange} />);
    const check = await screen.findByRole('button', { name: 'Проверить сохранение счёта' });
    fireEvent.click(check);
    expect(await screen.findByText(/Сохранение пока не подтверждено/)).toBeTruthy();
    fireEvent.click(check);
    await waitFor(() => expect(routeChange).toHaveBeenCalledWith(882));
    expect(getInvoiceCreationResultMock.mock.calls).toEqual([[requestId], [requestId]]);
    expect(createInvoiceMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  });

  it.each([true, false])('refreshes the task queue only after invoice creation succeeds: %s', async (success) => {
    const alreadyBilled = 'Часть выбранных задач уже включена в счёт. Вернитесь в «Анализ оплаты задач», обновите список и подготовьте счёт по оставшимся работам.';
    if (success) createInvoiceMock.mockResolvedValue(createInvoice());
    else createInvoiceMock.mockRejectedValue(new Error(`HTTP 400 - ${JSON.stringify({ message: alreadyBilled })}`));
    const draft = { mode: 'create', presentation: 'modal', pageViewMode: false, billingTaskIds: [42],
      form: { type: 'Income' }, lineItems: [], selectedActs: [], selectedClientCaseIds: [] } as unknown as InvoiceEditorDraftState;
    const events: CustomEvent[] = [];
    const listener = (event: Event) => events.push(event as CustomEvent);
    window.addEventListener('pp.task_journal.changed', listener);
    try {
      const routeChange = vi.fn();
      render(<Accounts defaultType="Income" lockType initialCreateDraft={{ key: 123, draft }} onRouteInvoiceChange={routeChange} />);
      await screen.findByTestId('invoice-modal');
      const props = invoiceModalPropsSpy.mock.lastCall?.[0] as { onSubmit: (payload: unknown) => Promise<void> };
      await act(async () => props.onSubmit({ type: 'Income', billingTaskIds: [42] }));
      expect(createInvoiceMock).toHaveBeenCalledOnce();
      expect(events).toHaveLength(success ? 1 : 0);
      if (success) {
        expect(events[0].detail).toEqual({ bulkBillingIds: [42] });
        expect(invoiceModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
          presentation: 'page', mode: 'edit', invoice: expect.objectContaining({ id: createInvoice().id }),
        }));
        expect(routeChange).toHaveBeenCalledWith(createInvoice().id);
        expect(getInvoiceMock).not.toHaveBeenCalled();
      } else {
        expect(invoiceModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'create', open: true, errorMessage: alreadyBilled, resumeDraft: draft }));
        expect(routeChange).not.toHaveBeenCalled();
      }
    } finally {
      window.removeEventListener('pp.task_journal.changed', listener);
    }
  });

  it('shows the saved invoice after editing and keeps the current route', async () => {
    const invoice = createInvoice({ id: 528 });
    const updated = { ...invoice, description: 'Сохранённое описание' };
    getInvoiceMock.mockResolvedValue(invoice);
    updateInvoiceMock.mockResolvedValue(updated);
    const routeChange = vi.fn();
    render(<Accounts routeInvoiceId={528} onRouteInvoiceChange={routeChange} />);
    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));
    await screen.findByTestId('invoice-modal');
    routeChange.mockClear();
    const props = invoiceModalPropsSpy.mock.lastCall?.[0] as { onSubmit: (payload: unknown) => Promise<void> };
    await act(async () => props.onSubmit({ description: updated.description }));
    expect(updateInvoiceMock).toHaveBeenCalledWith(528, { description: updated.description });
    expect(invoiceModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ presentation: 'page', invoice: updated }));
    expect(routeChange).not.toHaveBeenCalled();
  });

  it('does not open a newly saved invoice after the user closed its form', async () => {
    let finishSave!: (invoice: Invoice) => void;
    createInvoiceMock.mockReturnValue(new Promise<Invoice>((resolve) => { finishSave = resolve; }));
    const routeChange = vi.fn();
    render(<Accounts defaultType="Income" lockType onRouteInvoiceChange={routeChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить счёт' }));
    const modal = await screen.findByTestId('invoice-modal');
    const props = invoiceModalPropsSpy.mock.lastCall?.[0] as { onSubmit: (payload: unknown) => Promise<void> };
    let pending!: Promise<void>;
    act(() => { pending = props.onSubmit({ type: 'Income' }); });
    expect(createInvoiceMock).toHaveBeenCalledOnce();
    fireEvent.click(within(modal).getByRole('button', { name: 'invoice-close' }));
    await act(async () => { finishSave(createInvoice()); await pending; });
    expect(screen.queryByTestId('invoice-modal')).toBeNull();
    expect(routeChange).not.toHaveBeenCalled();
  });

  it('does not refresh task queues when a new invoice has no linked tasks', async () => {
    createInvoiceMock.mockResolvedValue(createInvoice());
    const onTaskChange = vi.fn();
    window.addEventListener('pp.task_journal.changed', onTaskChange);
    try {
      render(<Accounts defaultType="Income" lockType />);
      fireEvent.click(screen.getByRole('button', { name: 'Добавить счёт' }));
      await screen.findByTestId('invoice-modal');
      const props = invoiceModalPropsSpy.mock.lastCall?.[0] as { onSubmit: (payload: unknown) => Promise<void> };
      await act(async () => props.onSubmit({ type: 'Income' }));
      expect(createInvoiceMock).toHaveBeenCalledOnce();
      expect(onTaskChange).not.toHaveBeenCalled();
    } finally { window.removeEventListener('pp.task_journal.changed', onTaskChange); }
  });

  it('shows a visible summary when a saved period filter hides part of the registry', () => {
    window.localStorage.setItem(
      'pp.accounts.7.period',
      JSON.stringify({ mode: 'custom', from: '2026-04-10', to: '2026-04-12' }),
    );

    render(<Accounts />);

    expect(screen.getByText('Применены фильтры:')).toBeTruthy();
    expect(screen.getByText('Период: 10.04.2026 — 12.04.2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Сбросить все' })).toBeTruthy();
  });

  it('shows the default date boundary during search and removes only dates on explicit request', async () => {
    const { unmount } = render(<Accounts />);
    fireEvent.click(screen.getByRole('button', { name: 'Расходные счета' }));
    fireEvent.change(screen.getByPlaceholderText('Номер счёта, клиент или акт'), { target: { value: 'Lookup Client' } });
    await waitFor(() => expect(getAccountsRegistryResultMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ search: 'Lookup Client', type: 'Expense', from: expect.any(String), to: expect.any(String) })));
    expect(screen.getByText(/^Период:/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Искать за всё время' }));
    await waitFor(() => expect(getAccountsRegistryResultMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ search: 'Lookup Client', type: 'Expense', from: undefined, to: undefined })));
    expect(screen.queryByRole('button', { name: 'Искать за всё время' })).toBeNull();
    expect(screen.getByText('Период: Всё время')).toBeTruthy();
    unmount();
    render(<Accounts />);
    await waitFor(() => expect(getAccountsRegistryResultMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ search: 'Lookup Client', type: 'Expense', from: undefined, to: undefined })));
  });

  it('opens the overview period with clean filters and preserves the regular journal preferences', () => {
    const periodKey = 'pp.accounts.7.period';
    const viewKey = 'pp.accounts.7.viewState.Income.v1';
    const storedPeriod = JSON.stringify({ mode: 'custom', from: '2026-04-10', to: '2026-04-12' });
    const storedView = JSON.stringify({ statusFilter: 'paid', workflowStatusFilter: 'Draft', search: 'Другой клиент' });
    window.localStorage.setItem(periodKey, storedPeriod);
    window.sessionStorage.setItem(viewKey, storedView);
    const back = vi.fn();
    const { unmount } = render(<Accounts defaultType="Income" lockType
      overviewPeriod={{ from: '2026-06-01', to: '2026-06-30', workflowStatus: 'OnApproval' }} onBackToAccountingOverview={back} />);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-06-01', to: '2026-06-30', type: 'Income', search: undefined, status: 'all', workflowStatus: 'OnApproval',
    }));
    expect(screen.getByText('Статус документа: На согласовании')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /^Статус документа/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Согласован' }));
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({ workflowStatus: 'Approved' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор бухгалтерии' }));
    expect(back).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem(periodKey)).toBe(storedPeriod);
    expect(window.sessionStorage.getItem(viewKey)).toBe(storedView);
    unmount();
    render(<Accounts defaultType="Income" lockType />);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-04-10', to: '2026-04-12', type: 'Income', search: 'Другой клиент', status: 'paid', workflowStatus: 'Draft',
    }));
  });

  it('keeps the document status in the regular invoice journal and clears it with the filters', () => {
    const { unmount } = render(<Accounts defaultType="Expense" lockType />);
    fireEvent.click(screen.getByRole('combobox', { name: /^Статус документа/ }));
    fireEvent.click(screen.getByRole('option', { name: 'На подписании' }));
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'Expense', status: 'all', workflowStatus: 'OnSigning',
    }));
    unmount();

    render(<Accounts defaultType="Expense" lockType />);
    expect(screen.getByText('Статус документа: На подписании')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить все' }));
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'Expense', workflowStatus: undefined,
    }));
    expect(screen.queryByText('Статус документа: На подписании')).toBeNull();
  });

  it('restores a cleared document status and a modified period in a journal opened from accounting', () => {
    getAccountsRegistryResultMock.mockReturnValue({
      ...getAccountsRegistryResultMock(), total: 35,
    });
    render(<Accounts defaultType="Expense" lockType
      overviewPeriod={{ from: '2026-06-01', to: '2026-06-30', workflowStatus: 'OnApproval' }}
      initialPosition={{
        period: { mode: 'custom', from: '2026-06-10', to: '2026-06-25' },
        statusFilter: 'partial', typeFilter: 'Expense', selectedCounterparty: null, contractId: null,
        clientRoleFilter: 'all', payablesOnly: false, search: 'Поставщик',
        sortState: { key: 'number', direction: 'asc' }, page: 2, expandedAccounts: {},
      }} />);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-06-10', to: '2026-06-25', workflowStatus: undefined,
      status: 'partial', type: 'Expense', search: 'Поставщик', sortBy: 'number', sortDir: 'asc', page: 2,
    }));
  });

  it('keeps the saved journal page until the current result confirms it is out of range', () => {
    const key = 'pp.accounts.7.viewState.Expense.v1';
    window.sessionStorage.setItem(key, JSON.stringify({ page: 4, workflowStatusFilter: 'OnSigning' }));
    const emptyResult = { ...getAccountsRegistryResultMock(), items: [], total: 0 };
    getAccountsRegistryResultMock.mockReturnValue({ ...emptyResult, loading: true, totalConfirmed: false });
    const journal = <StrictMode><Accounts defaultType="Expense" lockType /></StrictMode>;
    const { rerender } = render(journal);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 4, workflowStatus: 'OnSigning' }));
    expect(JSON.parse(window.sessionStorage.getItem(key) ?? '{}').page).toBe(4);

    getAccountsRegistryResultMock.mockReturnValue({ ...emptyResult, error: 'Журнал временно недоступен.', totalConfirmed: false });
    rerender(<StrictMode><Accounts defaultType="Expense" lockType /></StrictMode>);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 4 }));

    getAccountsRegistryResultMock.mockReturnValue({ ...emptyResult, total: 18, totalConfirmed: true });
    rerender(<StrictMode><Accounts defaultType="Expense" lockType /></StrictMode>);
    expect(getAccountsRegistryResultMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, workflowStatus: 'OnSigning' }));
    expect(JSON.parse(window.sessionStorage.getItem(key) ?? '{}').page).toBe(2);
  });

  it('resets the type filter back to all accounts', async () => {
    render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: 'Расходные счета' }));

    expect(screen.getByText('Применены фильтры:')).toBeTruthy();
    expect(screen.getByText('Тип: Расходные счета')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Расходные счета' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить все' }));

    await waitFor(() => {
      expect(screen.queryByText('Применены фильтры:')).toBeNull();
    });
    expect(screen.getByRole('heading', { name: 'Все счета' })).toBeTruthy();
  });

  it('passes client role filters into the accounts registry query', async () => {
    Object.assign(rolePermissionsResult.clients, { canView: true });
    Object.assign(rolePermissionsResult.contracts, { canView: true });

    render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: /Все контрагенты/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Test Client' }));
    fireEvent.change(screen.getByLabelText('Роль клиента'), {
      target: { value: 'expenseClient' },
    });

    await waitFor(() => {
      const lastCall = getAccountsRegistryResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toMatchObject({
        clientId: 55,
        clientRole: 'expenseClient',
      });
    });

    await waitFor(() => {
      expect(getContractsMock).toHaveBeenCalledWith({
        clientId: 55,
        sortBy: 'date',
        sortDir: 'desc',
        page: 1,
        pageSize: 200,
      });
    });
  });

  it('passes selected contract into the accounts registry query', async () => {
    Object.assign(rolePermissionsResult.contracts, { canView: true });

    render(<Accounts />);

    await waitFor(() => {
      expect(getContractsMock).toHaveBeenCalledWith({
        sortBy: 'date',
        sortDir: 'desc',
        page: 1,
        pageSize: 200,
      });
    });

    fireEvent.change(screen.getByLabelText('Договор'), {
      target: { value: '77' },
    });

    await waitFor(() => {
      const lastCall = getAccountsRegistryResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toMatchObject({
        contractId: 77,
      });
    });
    expect(screen.getByText('Договор: №CTR-77 · Bankruptcy support')).toBeTruthy();
  });

  it('passes the payables mode into the accounts registry query', async () => {
    render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: 'Кредиторка' }));

    await waitFor(() => {
      const lastCall = getAccountsRegistryResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toMatchObject({
        type: 'Expense',
        payablesOnly: true,
      });
    });
    expect(screen.getByRole('heading', { name: 'Доска кредиторки' })).toBeTruthy();
    expect(screen.getByText('Geo Supplier')).toBeTruthy();

    const dashboardCall = getPayablesDashboardResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(dashboardCall).toEqual(
      expect.objectContaining({
        enabled: true,
      }),
    );
    expect(screen.getByRole('heading', { name: 'Кредиторка' })).toBeTruthy();
  });

  it('shows contractor payment recipient separately from expense client', () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        {
          ...createAccountRow({
            invoice: createInvoice({
              type: 'Expense',
              status: 'Pending',
              isPaid: false,
              clientId: null,
              clientName: null,
              expenseClientId: 55,
              expenseClientName: 'Клиент по делу',
              counterpartyName: 'Исполнитель Анна',
              clientCaseId: 701,
              clientCaseTitle: 'Дело клиента',
            }),
            payments: [
              createRepresentativePayment({
                type: 'Expense',
                status: 'Pending',
                isPaid: false,
                counterpartyName: 'Исполнитель Анна',
                expenseClientId: 55,
                expenseClient: { ...createClient(), name: 'Клиент по делу' },
                clientCaseId: 701,
                clientCaseTitle: 'Дело клиента',
                description: 'Оплата исполнителю по задаче',
              }),
            ],
            status: 'created',
          }),
          type: 'Expense',
        },
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    expect(screen.getByText('Исполнитель Анна')).toBeTruthy();
    expect(screen.getByText('Клиент расхода: Клиент по делу')).toBeTruthy();
    expect(screen.getByText('Дела: Дело клиента')).toBeTruthy();
  });

  it('shows document signing status separately from payment status', () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          invoice: createInvoice({
            workflowStatus: 'SignedByClient',
            signedAt: '2026-04-03T12:00:00Z',
          }),
          status: 'paid',
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    const row = screen.getByRole('button', { name: '24' }).closest('tr');
    expect(row).toBeTruthy();
    expect(within(row as HTMLTableRowElement).getByText('Оплачен')).toBeTruthy();
    expect(within(row as HTMLTableRowElement).getByText('Подписан клиентом')).toBeTruthy();
  });

  it('changes the document status from the accounts journal row', async () => {
    render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: 'Изменить статус документа счета №24' }));

    expect(screen.queryByTestId('invoice-modal')).toBeNull();
    expect(screen.getByText('Смена статуса документа')).toBeTruthy();

    const signedStatusButton = screen.getAllByText('Подписан клиентом')
      .map((element) => element.closest('button'))
      .find((element): element is HTMLButtonElement => Boolean(element));
    expect(signedStatusButton).toBeTruthy();
    if (!signedStatusButton) throw new Error('Signed status button not found');
    fireEvent.click(signedStatusButton);
    fireEvent.click(screen.getByRole('button', { name: /Изменить статус счета №24/ }));

    await waitFor(() => {
      expect(updateInvoiceWorkflowStatusMock).toHaveBeenCalledWith(528, 'SignedByClient', null);
    });
    expect(refreshAccountsMock).toHaveBeenCalled();
  });

  it('changes the responsible user from the accounts journal row', async () => {
    getActResponsiblesMock.mockResolvedValue([
      { id: 8, fullName: 'Old Responsible' },
      { id: 11, fullName: 'New Responsible' },
    ]);
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          invoice: createInvoice({
            responsibleId: 8,
            responsibleName: 'Old Responsible',
          }),
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: 'Сменить ответственного счета №24' }));

    expect(screen.queryByTestId('invoice-modal')).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Смена ответственного' });
    expect(within(dialog).getByText('Назначьте нового ответственного для выбранного счета.')).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Ответственный'), { target: { value: '11' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(changeInvoicesResponsibleMock).toHaveBeenCalledWith([528], 11);
    });
    expect(refreshAccountsMock).toHaveBeenCalled();
  });

  it('keeps the canonical signed client label in the accounts journal', async () => {
    getDocumentStatusesMock.mockResolvedValue([
      {
        id: 31,
        code: 'SignedByClient',
        name: 'Подписан клиентом (справочник)',
        description: '',
        colorHex: '#10b981',
        isActive: true,
        useForInvoices: true,
        useForActs: true,
        useForContracts: true,
        sortOrder: 9,
        createdAt: '2026-04-02T10:00:00Z',
      },
    ]);
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          invoice: createInvoice({
            workflowStatus: 'SignedByClient',
            signedAt: '2026-04-03T12:00:00Z',
          }),
          status: 'paid',
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    const row = screen.getByRole('button', { name: '24' }).closest('tr');
    expect(row).toBeTruthy();
    expect(await within(row as HTMLTableRowElement).findByText('Подписан клиентом')).toBeTruthy();
    expect(within(row as HTMLTableRowElement).queryByText(/^Подписан$/)).toBeNull();
  });

  it('restores accounts journal filters after reopening the list', async () => {
    const { unmount } = render(<Accounts />);

    fireEvent.click(screen.getByRole('button', { name: 'Расходные счета' }));
    fireEvent.change(screen.getByPlaceholderText('Номер счёта, клиент или акт'), {
      target: { value: 'мурсалимов' },
    });
    fireEvent.change(screen.getByLabelText('Статус'), {
      target: { value: 'paid' },
    });

    await waitFor(() => {
      const lastCall = getAccountsRegistryResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toEqual(
        expect.objectContaining({
          search: 'мурсалимов',
          status: 'paid',
          type: 'Expense',
        }),
      );
    });

    unmount();
    render(<Accounts />);

    expect((screen.getByPlaceholderText('Номер счёта, клиент или акт') as HTMLInputElement).value).toBe('мурсалимов');
    await waitFor(() => {
      const lastCall = getAccountsRegistryResultMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(lastCall).toEqual(
        expect.objectContaining({
          search: 'мурсалимов',
          status: 'paid',
          type: 'Expense',
        }),
      );
    });
  });

  it('shows client signature requirement separately from payment status', () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          invoice: createInvoice({
            workflowStatus: 'RequiresClientSignature',
          }),
          status: 'paid',
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    const row = screen.getByRole('button', { name: '24' }).closest('tr');
    expect(row).toBeTruthy();
    expect(within(row as HTMLTableRowElement).getByText('Оплачен')).toBeTruthy();
    expect(within(row as HTMLTableRowElement).getByText('Требуется подпись клиента')).toBeTruthy();
  });

  it('passes grouped invoice operations into the editor opened from the accounts registry', async () => {
    render(<Accounts routeInvoiceId={528} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));

    expect(await screen.findByTestId('invoice-modal')).toBeTruthy();
    expect(await screen.findByText('Representative payment for invoice 24')).toBeTruthy();
    expect(screen.getByText('Sibling payment for invoice 24')).toBeTruthy();
    expect(screen.getByText('payments-loading:false')).toBeTruthy();
  });

  it.each([0, 1])('keeps equal invoice numbers independent when expanding and opening row %s', async (index) => {
    const invoices = [
      createInvoice({ id: 901, invoiceEntityId: 101, number: 'SAME-109', date: '2025-06-07' }),
      createInvoice({ id: 902, invoiceEntityId: 102, number: 'SAME-109', date: '2026-06-07' }),
    ];
    const rows = invoices.map((invoice, rowIndex) => ({
      ...createAccountRow({ invoice, payments: [createSiblingPayment({ id: 1001 + rowIndex,
        invoiceId: invoice.invoiceEntityId, description: `Independent payment ${rowIndex}` })] }),
      groupKey: `entity:${invoice.invoiceEntityId}`,
      accountNumber: invoice.number,
    }));
    getAccountsRegistryResultMock.mockReturnValue({ items: rows, total: 2, summary: createSummary(),
      loading: false, refreshing: false, error: null, refresh: refreshAccountsMock });
    getInvoiceMock.mockImplementation(async (id: number) => invoices.find((invoice) => invoice.id === id));
    const onRouteInvoiceChange = vi.fn();
    render(<Accounts onRouteInvoiceChange={onRouteInvoiceChange} />);
    const buttons = screen.getAllByRole('button', { name: 'SAME-109' });
    fireEvent.click(buttons[0]);
    expect(await screen.findByText('Independent payment 0')).toBeTruthy();
    expect(screen.queryByText('Independent payment 1')).toBeNull();
    fireEvent.click(buttons[1]);
    expect(await screen.findByText('Independent payment 1')).toBeTruthy();
    fireEvent.click(buttons[index].closest('tr')!);
    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(invoices[index].id));
    expect(onRouteInvoiceChange).toHaveBeenCalledWith(invoices[index].id);
    expect(await screen.findByTestId('invoice-modal')).toBeTruthy();
  });

  it('does not pass related payment actions into invoice editor without payment rights', async () => {
    Object.assign(rolePermissionsResult.payments, {
      canView: false,
      canCreate: true,
      canEdit: true,
      canDelete: true,
    });

    render(<Accounts routeInvoiceId={528} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));
    expect(await screen.findByTestId('invoice-modal')).toBeTruthy();

    const props = invoiceModalPropsSpy.mock.calls.at(-1)?.[0] as {
      relatedPayments?: Payment[];
      onAddRelatedPayment?: unknown;
      onEditRelatedPayment?: unknown;
      onDeleteRelatedPayment?: unknown;
      onOpenPayment?: unknown;
    };

    expect(props.relatedPayments).toEqual([]);
    expect(props.onAddRelatedPayment).toBeUndefined();
    expect(props.onEditRelatedPayment).toBeUndefined();
    expect(props.onDeleteRelatedPayment).toBeUndefined();
    expect(props.onOpenPayment).toBeUndefined();
    expect(screen.queryByText('Representative payment for invoice 24')).toBeNull();
    expect(screen.queryByText('Sibling payment for invoice 24')).toBeNull();
  });

  it('does not load closed counterparty and contract lookups for the invoice editor', async () => {
    render(<Accounts onOpenClient={vi.fn()} onOpenContract={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Добавить сч[её]т/i }));

    await waitFor(() => {
      expect(invoiceModalPropsSpy).toHaveBeenCalledWith(expect.objectContaining({ open: true }));
    });

    const props = invoiceModalPropsSpy.mock.calls.at(-1)?.[0] as {
      allowedCounterpartyScopes?: string[];
      clients?: Client[];
      legalEntities?: unknown[];
      onOpenClient?: unknown;
      onOpenContract?: unknown;
    };

    expect(props.allowedCounterpartyScopes).toEqual([]);
    expect(props.clients).toEqual([]);
    expect(props.legalEntities).toEqual([]);
    expect(props.onOpenClient).toBeUndefined();
    expect(props.onOpenContract).toBeUndefined();
    expect(getClientsMock).not.toHaveBeenCalled();
    expect(getLegalEntitiesMock).not.toHaveBeenCalled();
    expect(getContractsMock).not.toHaveBeenCalled();
  });

  it('opens act creation as a dedicated page from the accounts registry', async () => {
    const onCreateActPage = vi.fn();

    render(<Accounts onCreateActPage={onCreateActPage} />);

    fireEvent.click(screen.getByRole('button', { name: 'Создать акт из счёта' }));

    expect(onCreateActPage).toHaveBeenCalledWith(expect.objectContaining({
      creationMode: 'Full',
      invoiceId: 528,
      invoiceNumber: '24',
      suggestedLegacyNumber: '24',
      amount: 15000,
      clientId: 55,
      status: 'Created',
    }), expect.objectContaining({
      invoiceId: null,
      invoiceSeed: expect.objectContaining({ id: 528, number: '24' }),
    }));
  });

  it('hides act creation in the accounts registry without act rights', async () => {
    Object.assign(rolePermissionsResult.acts, {
      canView: false,
      canCreate: true,
      canEdit: true,
      canDelete: true,
    });
    const onCreateActPage = vi.fn();

    render(<Accounts onCreateActPage={onCreateActPage} />);

    expect(screen.queryByRole('button', { name: 'Создать акт из счёта' })).toBeNull();
    expect(onCreateActPage).not.toHaveBeenCalled();
  });

  it('opens an existing act as a dedicated page from the accounts registry', async () => {
    const linkedAct = {
      id: 901,
      number: 'ACT-901',
      invoiceId: 528,
      date: '2026-04-05',
      amount: 15000,
      status: 'Created',
    } as Act;
    const onOpenActPage = vi.fn();

    getAccountsRegistryResultMock.mockReturnValue({
      items: [{
        ...createAccountRow(),
        acts: [linkedAct],
      }],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts onOpenActPage={onOpenActPage} />);

    fireEvent.click(screen.getByRole('button', { name: /Акт №ACT-901/i }));

    expect(onOpenActPage).toHaveBeenCalledWith(901, {
      invoiceId: null,
    });
  });

  it.each([null, 528])('saves an act from the accounts registry with its own invoice ID %s', async (invoiceId) => {
    const existingAct = {
      id: 901,
      number: 'ACT-901',
      date: '2026-04-05',
      amount: 15000,
      status: 'Created',
      invoiceId,
      invoiceNumber: '24',
      createdAt: '2026-04-05T10:00:00Z',
    } satisfies Act;
    getAccountsRegistryResultMock.mockReturnValue({
      items: [{ ...createAccountRow(), acts: [existingAct] }],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);
    const actButton = screen.getByRole('button', { name: /Акт №ACT-901/i });
    expect(Boolean(within(actButton).queryByText('Совпадение по номеру'))).toBe(invoiceId === null);
    fireEvent.click(actButton);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить акт' }));

    await waitFor(() => expect(updateActMock).toHaveBeenCalledWith(901, expect.objectContaining({
      invoiceId: invoiceId ?? undefined,
      invoiceNumber: '24',
    })));
  });

  it('shows the linked act first and labels a newer historical match in the expanded list', async () => {
    const firstAct = {
      id: 901,
      number: 'ACT-901',
      date: '2026-04-05',
      amount: 15000,
      status: 'Created',
      invoiceId: 528,
      workflowStatus: 'RequiresClientSignature',
    } as Act;
    const secondAct = {
      id: 902,
      number: 'ACT-902',
      date: '2026-04-06',
      amount: 15000,
      status: 'Signed',
      invoiceId: null,
      invoiceNumber: '24',
    } as Act;
    const onOpenActPage = vi.fn();

    getAccountsRegistryResultMock.mockReturnValue({
      items: [{
        ...createAccountRow(),
        acts: [secondAct, firstAct],
      }],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts onOpenActPage={onOpenActPage} />);

    const primaryActButton = screen.getByRole('button', { name: /Акт №ACT-901/i });
    expect(primaryActButton).toBeTruthy();
    expect(within(primaryActButton).getByText('Требуется подпись клиента')).toBeTruthy();
    expect(within(primaryActButton).queryByText('Не подписан')).toBeNull();
    expect(within(primaryActButton).queryByText('Совпадение по номеру')).toBeNull();
    expect(screen.queryByRole('button', { name: /Акт №ACT-902/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Показать акты и совпадения для счёта 24' }));

    const secondaryActButton = screen.getByRole('button', { name: /Акт №ACT-902/i });
    expect(within(secondaryActButton).getByText('Подписан клиентом')).toBeTruthy();
    expect(within(secondaryActButton).getByText('Совпадение по номеру')).toBeTruthy();
    fireEvent.click(secondaryActButton);

    expect(onOpenActPage).toHaveBeenCalledWith(902, {
      invoiceId: null,
    });
  });

  it('keeps grouped payments when the fetched invoice has another row id but the same invoice entity id', async () => {
    getInvoiceMock.mockResolvedValue(createInvoice({ id: 777 }));

    render(<Accounts routeInvoiceId={777} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(777));

    expect(await screen.findByTestId('invoice-modal')).toBeTruthy();
    expect(await screen.findByText('Representative payment for invoice 24')).toBeTruthy();
    expect(screen.getByText('Sibling payment for invoice 24')).toBeTruthy();
  });

  it('passes legacy sibling payments from the grouped registry row into the editor', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [createAccountRow({ payments: [createRepresentativePayment(), createLegacySiblingPayment()] })],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts routeInvoiceId={528} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));

    expect(await screen.findByTestId('invoice-modal')).toBeTruthy();
    expect(await screen.findByText('Representative payment for invoice 24')).toBeTruthy();
    expect(screen.getByText('Legacy sibling payment for invoice 24')).toBeTruthy();
  });

  it('restores client context when leaving the routed invoice page via the back action', async () => {
    const onRouteInvoiceChange = vi.fn();
    const onRouteInvoicePageBack = vi.fn();

    render(
      <Accounts
        routeInvoiceId={528}
        onRouteInvoiceChange={onRouteInvoiceChange}
        onRouteInvoicePageBack={onRouteInvoicePageBack}
      />,
    );

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));

    fireEvent.click(await screen.findByRole('button', { name: 'invoice-back' }));

    await waitFor(() => expect(onRouteInvoicePageBack).toHaveBeenCalledTimes(1));
    expect(onRouteInvoiceChange).toHaveBeenCalledWith(null);
  });

  it('does not restore client context when the routed invoice page is simply closed', async () => {
    const onRouteInvoiceChange = vi.fn();
    const onRouteInvoicePageBack = vi.fn();

    render(
      <Accounts
        routeInvoiceId={528}
        onRouteInvoiceChange={onRouteInvoiceChange}
        onRouteInvoicePageBack={onRouteInvoicePageBack}
      />,
    );

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));

    fireEvent.click(await screen.findByRole('button', { name: 'invoice-close' }));

    await waitFor(() => expect(onRouteInvoiceChange).toHaveBeenCalledWith(null));
    expect(onRouteInvoicePageBack).not.toHaveBeenCalled();
  });

  it('clears a stale persisted invoice draft after a not found response and returns to the registry', async () => {
    const onRouteInvoiceChange = vi.fn();
    let persistedDraft: InvoiceEditorDraftState | null = {
      mode: 'edit',
      invoiceId: 999,
      presentation: 'page',
      pageViewMode: false,
      form: {
        number: '999',
        date: '2026-04-02',
        dueDate: '',
        amount: '15000',
        type: 'Income',
        status: 'Pending',
        workflowStatus: 'Draft',
        clientId: '',
        legalEntityId: '',
        expenseClientId: '',
        expenseLegalEntityId: '',
        contractId: '',
        clientCaseReference: '',
        description: '',
        isNotForAccounting: false,
        actReference: '',
        paidDate: '',
        responsibleIds: [],
      },
      lineItems: [],
      selectedActs: [],
      selectedClientCaseIds: [],
    };

    peekInvoiceEditorDraftMock.mockImplementation(() => persistedDraft);
    clearInvoiceEditorDraftMock.mockImplementation(() => {
      persistedDraft = null;
    });
    getInvoiceMock.mockRejectedValue(new Error('Not Found'));

    render(<Accounts onRouteInvoiceChange={onRouteInvoiceChange} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(999));
    await waitFor(() => expect(clearInvoiceEditorDraftMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onRouteInvoiceChange).toHaveBeenCalledWith(null));
    expect(await screen.findByRole('button', { name: '24' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getInvoiceMock.mock.calls.length).toBeLessThanOrEqual(2);
    expect(persistedDraft).toBeNull();
  });

  it('passes the canonical linked invoice context into the payment modal opened from the accounts registry', async () => {
    const invoice = createInvoice({
      contractId: 321,
      legalEntityId: 301,
      expenseClientId: 77,
      expenseLegalEntityId: null,
    });
    getAccountsRegistryResultMock.mockReturnValue({
      items: [createAccountRow({ invoice })],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });
    getInvoiceMock.mockResolvedValue(invoice);

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));
    fireEvent.click(await screen.findByText('Добавить платеж'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    expect(screen.getByText('payment-id:')).toBeTruthy();
    expect(screen.getByText('linked-invoice-id:24')).toBeTruthy();
    expect(screen.getByText('linked-invoice-record-id:528')).toBeTruthy();
    expect(screen.getByText('linked-invoice-number:24')).toBeTruthy();
    expect(screen.getByText('linked-invoice-date:2026-04-02')).toBeTruthy();
    expect(screen.getByText('linked-client-id:55')).toBeTruthy();
    expect(screen.getByText('linked-legal-entity-id:301')).toBeTruthy();
    expect(screen.getByText('linked-expense-client-id:77')).toBeTruthy();
    expect(screen.getByText('linked-expense-legal-entity-id:')).toBeTruthy();
    expect(screen.getByText('linked-case-id:701')).toBeTruthy();
    expect(screen.getByText('linked-contract-id:321')).toBeTruthy();
    expect(screen.getByText('linked-type:Income')).toBeTruthy();
  });

  it('opens the payment editor when clicking a payment row in the expanded operations panel', async () => {
    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));
    fireEvent.click(await screen.findByText('Sibling payment for invoice 24'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    expect(screen.getByText('payment-id:529')).toBeTruthy();
    expect(screen.getByText('payment-description:Sibling payment for invoice 24')).toBeTruthy();
  });

  it('shows actual dates for paid operations and planned dates for unpaid operations', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          status: 'partial',
          payments: [
            createSiblingPayment({
              id: 540,
              description: 'Paid operation with fact date',
              plannedDate: '2025-10-27',
              date: '2025-10-24',
              paidDate: '2025-10-24',
              lastPaymentDate: '2025-10-24',
              status: 'Completed',
              isPaid: true,
              paidAmount: 25_000,
            }),
            createSiblingPayment({
              id: 541,
              description: 'Pending operation with planned date',
              plannedDate: '2026-04-27',
              date: '2026-04-27',
              paidDate: null,
              lastPaymentDate: null,
              status: 'Pending',
              isPaid: false,
              paidAmount: 0,
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });
    getPayablesDashboardResultMock.mockReturnValue({
      data: {
        totalOutstanding: 8_000,
        overdueOutstanding: 3_000,
        upcomingOutstanding: 5_000,
        supplierCount: 2,
        paymentCount: 3,
        dueBuckets: [
          { key: 'overdue', label: 'Просрочено', amount: 3_000, count: 1 },
          { key: 'week', label: '7 дней', amount: 5_000, count: 2 },
        ],
        suppliers: [
          {
            supplierId: 77,
            supplierName: 'Geo Supplier',
            totalOutstanding: 5_000,
            overdueOutstanding: 0,
            nearestDueDate: '2026-04-25',
            paymentCount: 2,
            caseCount: 1,
          },
        ],
      },
      loading: false,
      error: null,
      refresh: refreshPayablesDashboardMock,
    });

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));

    const paidOperationRow = (await screen.findByText('Paid operation with fact date')).closest('tr');
    expect(paidOperationRow).toBeTruthy();
    expect(within(paidOperationRow as HTMLTableRowElement).getByText('24.10.2025')).toBeTruthy();
    expect(within(paidOperationRow as HTMLTableRowElement).queryByText('27.10.2025')).toBeNull();

    const unpaidOperationRow = (await screen.findByText('Pending operation with planned date')).closest('tr');
    expect(unpaidOperationRow).toBeTruthy();
    expect(within(unpaidOperationRow as HTMLTableRowElement).getByText('27.04.2026')).toBeTruthy();
  });

  it('marks installment payments in the expanded operations panel', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          payments: [
            createSiblingPayment({
              id: 542,
              description: 'Installment operation with marker',
              systemNotes: '[pp:installment-payment] {"Sequence":2,"Months":11}',
            }),
            createSiblingPayment({
              id: 543,
              description: 'Regular operation without marker',
              systemNotes: '',
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));

    const installmentRow = (await screen.findByText('Installment operation with marker')).closest('tr');
    expect(installmentRow).toBeTruthy();
    expect(within(installmentRow as HTMLTableRowElement).getByText('Рассрочка 2/11')).toBeTruthy();

    const regularRow = (await screen.findByText('Regular operation without marker')).closest('tr');
    expect(regularRow).toBeTruthy();
    expect(within(regularRow as HTMLTableRowElement).queryByText(/Рассрочка/)).toBeNull();
  });

  it('opens the payment modal for invoice-managed payments in the expanded operations panel', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          payments: [
            createSiblingPayment({
              id: 531,
              description: 'Installment payment for invoice 24',
              systemNotes: '[pp:installment-payment] 1',
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));
    fireEvent.click(await screen.findByText('Installment payment for invoice 24'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    expect(screen.getByText('payment-id:531')).toBeTruthy();
    expect(screen.getByText('linked-invoice-id:24')).toBeTruthy();
  });

  it('opens the payment modal from the actions column for invoice-managed payments in the expanded operations panel', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          payments: [
            createSiblingPayment({
              id: 532,
              description: 'Installment payment action for invoice 24',
              systemNotes: '[pp:installment-payment] 2',
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));

    const operationsCell = await screen.findByText('Installment payment action for invoice 24');
    const paymentRow = operationsCell.closest('tr');
    expect(paymentRow).toBeTruthy();

    fireEvent.click(within(paymentRow as HTMLTableRowElement).getByRole('button', { name: 'Редактировать' }));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    expect(screen.getByText('payment-id:532')).toBeTruthy();
  });

  it('opens the payment modal from the routed invoice page related payments list', async () => {
    render(<Accounts routeInvoiceId={528} />);

    await waitFor(() => expect(getInvoiceMock).toHaveBeenCalledWith(528));

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-528'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    expect(screen.getByText('payment-id:528')).toBeTruthy();
    expect(screen.getByText('linked-invoice-id:24')).toBeTruthy();
  });

  it('saves invoice-managed payments through the dedicated invoice-managed endpoint', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          payments: [
            createSiblingPayment({
              id: 533,
              description: 'Invoice-managed payment save',
              systemNotes: '[pp:installment-payment] 3',
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));
    fireEvent.click(await screen.findByText('Invoice-managed payment save'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'submit-payment' }));

    await waitFor(() => {
      expect(updateInvoiceManagedPaymentMock).toHaveBeenCalledWith(
        533,
        expect.objectContaining({
          description: 'Invoice-managed payment save',
          invoiceId: 24,
        }),
      );
    });
    expect(updatePaymentMock).not.toHaveBeenCalledWith(533, expect.anything());
  });

  it('shows an error toast when saving a regular payment from the expanded operations panel fails', async () => {
    updatePaymentMock.mockRejectedValueOnce(new Error('Конфликт сохранения'));

    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));
    fireEvent.click(await screen.findByText('Sibling payment for invoice 24'));

    expect(await screen.findByTestId('payment-modal')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'submit-payment' }));

    await waitFor(() => {
      expect(updatePaymentMock).toHaveBeenCalledWith(
        529,
        expect.objectContaining({
          description: 'Sibling payment for invoice 24',
          invoiceId: 24,
        }),
      );
    });
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith('Конфликт сохранения', 'Платежи счета'));
    expect(refreshAccountsMock).not.toHaveBeenCalled();
  });

  it('does not show the invoice edit shortcut in the expanded operations panel', async () => {
    render(<Accounts />);

    fireEvent.click(await screen.findByRole('button', { name: '24' }));

    expect(await screen.findByText('Добавить платеж')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Редактировать счёт №24' })).toBeNull();
  });

  it('keeps centered status badges in the registry row and expanded payments table', async () => {
    getAccountsRegistryResultMock.mockReturnValue({
      items: [
        createAccountRow({
          status: 'overdue',
          payments: [
            createRepresentativePayment({
              id: 530,
              status: 'Pending',
              isPaid: false,
              paidDate: null,
              description: 'Pending payment for invoice 24',
            }),
          ],
        }),
      ],
      total: 1,
      summary: createSummary(),
      loading: false,
      refreshing: false,
      error: null,
      refresh: refreshAccountsMock,
    });

    render(<Accounts />);

    const expandButton = await screen.findByRole('button', { name: '24' });
    const registryStatusBadge = screen
      .getAllByText('Просрочен')
      .find((element) => element.tagName === 'SPAN');
    expect(registryStatusBadge).toBeTruthy();
    expect((registryStatusBadge as HTMLSpanElement).className).toContain('justify-center');
    expect((registryStatusBadge as HTMLSpanElement).className).toContain('text-center');
    expect((registryStatusBadge as HTMLSpanElement).className).toContain('whitespace-normal');

    fireEvent.click(expandButton);

    const operationsCell = await screen.findByText('Pending payment for invoice 24');
    const paymentRow = operationsCell.closest('tr');
    expect(paymentRow).toBeTruthy();

    const paymentStatusBadge = within(paymentRow as HTMLTableRowElement)
      .getAllByText('Не оплачен')
      .find((element) => element.tagName === 'SPAN');
    expect(paymentStatusBadge).toBeTruthy();
    expect((paymentStatusBadge as HTMLSpanElement).className).toContain('justify-center');
    expect((paymentStatusBadge as HTMLSpanElement).className).toContain('text-center');
    expect((paymentStatusBadge as HTMLSpanElement).className).toContain('whitespace-normal');
  });
});
