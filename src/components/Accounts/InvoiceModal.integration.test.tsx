import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InvoiceModal } from './InvoiceModal';
import type { InvoiceDocumentLinksDto } from '../../services/api';
import type {
  Act,
  Client,
  ClientBalanceSummary,
  ClientCase,
  Contract,
  ContractInput,
  InstallmentPlanInput,
  Invoice,
  InvoiceInput,
  LegalEntitySummary,
  MoneyOperation,
  MoneyOperationsSummary,
  Payment,
  ServiceCategoryDictionaryItem,
  ServiceDictionaryItem,
} from '../../types';
import type { BaseDictItem } from '../../types/dictionaries';
import { apiService, type PagedResult } from '../../services/api';
import { createPinInvoice, savePinInvoiceMode } from '../../utils/pinInvoice';
import type { User as PinUser } from '../../services/authService';
import { storeInvoiceEditorDraft, taskInvoiceDescription, type InvoiceEditorDraftState } from '../../utils/invoiceEditorBridge';
import { defaultRolePermissions, type RolePermissions } from '../../types/permissions';
import { configureDocumentDeliveryTestApi } from '../../test/documentDeliveryFixtures';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { StaleUiOperationError } from '../../utils/StaleUiOperationError';

const permissionState = vi.hoisted(() => ({ value: null as RolePermissions | null }));
const printAuthState = vi.hoisted(() => ({ user: { id: 7, role: { id: 1 } } }));
const referenceState = vi.hoisted(() => ({ loading: false, error: null as string | null, refresh: vi.fn(), capture: vi.fn(() => ({ isCurrent: () => true })) }));
const referenceHookSpy = vi.hoisted(() => vi.fn());
const referenceLookupSpy = vi.hoisted(() => vi.fn());
vi.mock('./InvoiceLineItemLookupDialog', async () => {
  const actual = await vi.importActual<typeof import('./InvoiceLineItemLookupDialog')>('./InvoiceLineItemLookupDialog');
  return { InvoiceLineItemLookupDialog: (props: Parameters<typeof actual.InvoiceLineItemLookupDialog>[0]) => { referenceLookupSpy(props); return <actual.InvoiceLineItemLookupDialog {...props} />; } };
});
let baseAuthSession: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { baseAuthSession = documentCopyTestSession(); });
afterEach(() => baseAuthSession.restore());
vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => permissionState.value ?? defaultRolePermissions,
}));

type ContractModalMockProps = {
  open: boolean;
  onSubmit: (payload: ContractInput) => void | Promise<void>;
};

type CaseModalMockProps = {
  isOpen: boolean;
  onSave: (payload: Partial<ClientCase>) => void | Promise<void>;
  onClose: () => void;
  overlayClassName?: string;
};

type InstallmentPlannerMockProps = {
  initialPlan?: InstallmentPlanInput | null;
  onApplyPlan: (plan: InstallmentPlanInput | null) => void;
};

const {
  caseModalSubmitPayloadRef,
  caseModalPropsSpy,
  confirmMock,
  promptMock,
  installmentPlannerPlanRef,
  installmentPlannerPropsSpy,
  contractModalSubmitPayloadRef,
  invoiceUnitsMock,
  serviceCategoriesMock,
  servicesMock,
  toastErrorMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  caseModalSubmitPayloadRef: {
    current: {
      title: 'Case from invoice',
      description: 'Created from invoice',
      status: 'Open',
    } as Partial<ClientCase>,
  },
  caseModalPropsSpy: vi.fn(),
  confirmMock: vi.fn(),
  promptMock: vi.fn(),
  installmentPlannerPlanRef: { current: null as InstallmentPlanInput | null },
  installmentPlannerPropsSpy: vi.fn(),
  contractModalSubmitPayloadRef: {
    current: {
      number: 'CT-001',
      date: '2026-04-15',
      billingMode: 'Fixed',
      isOpenEnded: false,
      amount: 10_000,
      clients: [{ clientId: 1 }],
      actIds: [],
      invoiceIds: [],
      paymentIds: [],
    } satisfies ContractInput,
  },
  invoiceUnitsMock: [] as BaseDictItem[],
  serviceCategoriesMock: [] as ServiceCategoryDictionaryItem[],
  servicesMock: [] as ServiceDictionaryItem[],
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: () => 'Europe/Samara',
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: printAuthState.user,
  }),
}));

vi.mock('../../hooks/useInvoiceReferenceDictionaries', () => ({
  useInvoiceReferenceDictionaries: (options: unknown) => { referenceHookSpy(options); return ({
    invoiceUnits: invoiceUnitsMock,
    services: servicesMock,
    serviceCategories: serviceCategoriesMock,
    ...referenceState,
  }); },
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: confirmMock, prompt: promptMock }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ error: toastErrorMock, success: toastSuccessMock }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
    getDocumentStatuses: vi.fn().mockResolvedValue([]),
    getMessengerRecipients: vi.fn(),
    getMessengerDocumentDeliveryHistory: vi.fn(),
    prepareFinancialDocumentMessengerDelivery: vi.fn(),
    queueMessengerDocumentDelivery: vi.fn(),
    prepareElectronicSignatureEnvelope: vi.fn(),
    getMessengerDocumentDeliveryConfiguration: vi.fn().mockResolvedValue({ enabled: false, providers: [] }),
    getElectronicSignatureConfiguration: vi.fn().mockResolvedValue({ enabled: false, preparationEnabled: false, defaultSignatureType: 'qualified', defaultSigningOrder: 'sequential', defaultArchiveRetentionYears: 10, providers: [] }),
    getElectronicSignatureRecipients: vi.fn().mockResolvedValue([]),
    getElectronicSignatureHistory: vi.fn().mockResolvedValue([]),
    getDocumentImagePrintDefaults: vi.fn().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false }),
    prepareDocumentPrint: vi.fn(),
    uploadInvoiceDocumentToYandexDisk: vi.fn(),
    getInvoicePreview: vi.fn().mockResolvedValue(new Blob(['<html><body>preview</body></html>'], { type: 'text/html' })),
    downloadInvoiceDocument: vi
      .fn()
      .mockResolvedValue(new Blob(['<html><body>preview</body></html>'], { type: 'text/html' })),
    getInvoiceRulesSettings: vi
      .fn()
      .mockResolvedValue({ maxClientCasesPerInvoice: 3, maxActsPerInvoice: 3 }),
    getInvoiceDocumentLinks: vi.fn(),
    getServiceChange: vi.fn(),
    getContract: vi.fn(),
    getContracts: vi.fn().mockResolvedValue({ items: [] }),
    getCases: vi.fn().mockResolvedValue([]),
    getClientsV2: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 }),
    getActs: vi.fn().mockResolvedValue({ items: [] }),
    getLegalEntities: vi.fn().mockResolvedValue([]),
    getLegalEntitiesPaged: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 }),
    getClientBalance: vi.fn().mockResolvedValue({ clientId: 1, balance: 0 }),
    getInvoiceCreationCredit: vi.fn(),
    getLegalEntityBalance: vi.fn().mockResolvedValue({ clientId: null, legalEntityId: 1, balance: 0 }),
    getNextInvoiceNumber: vi.fn().mockImplementation(async (date?: string) => ({
      year: Number(date?.slice(0, 4) || new Date().getFullYear()),
      nextNumber: '24',
      startNumber: 1,
      allocationStrategy: 'max-plus-one' as const,
    })),
    getPayment: vi.fn(),
    getMoneyOperationsPaged: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, summary: createEmptyMoneyOperationsSummary() }),
    createContract: vi.fn(),
    createCase: vi.fn(),
    createAct: vi.fn(),
    updateInvoice: vi.fn(),
    updateInvoiceWorkflowStatus: vi.fn(),
    createInvoice: vi.fn(),
    cancelInvoice: vi.fn(),
    restoreInvoice: vi.fn(),
    createClient: vi.fn(),
    sendInvoiceByEmail: vi.fn(),
    deleteInvoice: vi.fn(),
  },
}));

vi.mock('../Clients/CaseModal', () => ({
  CaseModal: (props: CaseModalMockProps) => {
    caseModalPropsSpy(props);
    if (!props.isOpen) return null;
    return (
      <div data-testid="case-modal">
        <button type="button" onClick={() => props.onSave(caseModalSubmitPayloadRef.current)}>
          submit-case
        </button>
      </div>
    );
  },
}));

vi.mock('../Contracts/ContractModal', () => ({
  ContractModal: (props: ContractModalMockProps) => {
    if (!props.open) return null;
    return (
      <div data-testid="contract-modal">
        <button type="button" onClick={() => props.onSubmit(contractModalSubmitPayloadRef.current)}>
          submit-contract
        </button>
      </div>
    );
  },
}));

vi.mock('../ui/LookupSelect', () => ({
  LookupSelect: () => null,
}));

vi.mock('./InstallmentPlanner', () => ({
  InstallmentPlanner: (props: InstallmentPlannerMockProps) => {
    installmentPlannerPropsSpy(props);
    return (
      <div data-testid="installment-planner">
        <button type="button" onClick={() => props.onApplyPlan(installmentPlannerPlanRef.current)}>
          apply-installment-plan
        </button>
      </div>
    );
  },
}));

vi.mock('../ui/ObjectAuditModal', () => ({
  ObjectAuditLauncher: () => null,
}));

vi.mock('../Clients/ClientStatusBadge', () => ({
  ClientStatusBadge: () => null,
}));

vi.mock('../../utils/invoiceEditorBridge', async original => ({
  ...await original<typeof import('../../utils/invoiceEditorBridge')>(),
  storeInvoiceEditorDraft: vi.fn(),
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function getContractSelect(): HTMLSelectElement {
  const select = getAddContractButton().parentElement?.querySelector('select');
  expect(select).toBeTruthy();
  return select as HTMLSelectElement;
}

function getAddContractButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Добавить договор' }) as HTMLButtonElement;
}

function createTestClient(id: number, name: string): Client {
  return {
    id,
    name,
    email: '',
    phone: '',
    company: null,
    address: '',
    notes: '',
    isActive: true,
    createdAt: '2026-04-15T00:00:00Z',
  } as unknown as Client;
}

function createEmptyMoneyOperationsSummary(): MoneyOperationsSummary {
  return {
    startBalance: 0,
    income: 0,
    expense: 0,
    endBalance: 0,
    incomeCount: 0,
    expenseCount: 0,
    bySource: [],
  };
}

function createPagedResult<T>(items: T[], total = items.length): PagedResult<T> {
  return { items, total, page: 1, pageSize: 25 };
}

function getPickerOptionAction(label: HTMLElement): HTMLButtonElement {
  let current: HTMLElement | null = label;

  while (current && current !== document.body) {
    const actions = within(current).queryAllByRole('button', { name: 'Выбрать' });
    if (actions.length === 1) {
      return actions[0] as HTMLButtonElement;
    }
    current = current.parentElement;
  }

  throw new Error(`Не найдена кнопка выбора для ${label.textContent ?? 'контрагента'}`);
}

async function selectPickerOption(name: string): Promise<void> {
  const labels = await screen.findAllByText(name);
  for (const label of labels.reverse()) {
    try {
      fireEvent.click(getPickerOptionAction(label));
      return;
    } catch {
      // Some names can also exist in hidden selects outside the picker.
    }
  }

  throw new Error(`Не найден вариант выбора ${name}`);
}

describe('InvoiceModal integration', () => {
  const referenceProps = () => ({ open: true, mode: 'create' as const, invoice: null, onClose: vi.fn(), onSubmit: vi.fn().mockResolvedValue(undefined), submitting: false,
    clients: [], responsibles: [], lookupsLoading: false, relatedPayments: [] });
  function seedReferenceServices() {
    serviceCategoriesMock.push({ id: 1, name: 'Текущая категория', description: '', colorHex: '', createdAt: '', isActive: true });
    servicesMock.push({ id: 1, name: 'Услуга из каталога', description: '', colorHex: '', createdAt: '', isActive: true, categoryId: 1, unit: 'усл.', defaultPrice: 9999 });
  }
  const paymentReadProps = () => ({ ...referenceProps(), mode: 'edit' as const, invoice: { id: 91, invoiceEntityId: 910, number: 'СЧ-91', date: '2026-11-02', dueDate: '2026-11-05', amount: 1000,
    clientId: 1, type: 'Expense', status: 'Pending', workflowStatus: 'Draft', isPaid: false, createdAt: '2026-11-02' } as Invoice, clients: [createTestClient(1, 'Клиент счёта')] });

  it('keeps the invoice service separate from the line items on resave', async () => {
    const props = paymentReadProps();
    render(<InvoiceModal {...props} invoice={{ ...props.invoice, serviceId: 73 }} />);
    await screen.findByLabelText('Номер счёта');
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ serviceId: 73 })));
    expect(props.onSubmit.mock.calls[0][0]).not.toHaveProperty('clientRequestId');
  });

  describe('invoice creation retry', () => {
    const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
    const retry = 'Повторить сохранение счёта';
    const retryCopy = 'Повторить создание копии';
    const submit = () => fireEvent.submit(document.getElementById('invoice-edit-form')!);
    const prepareCreate = async () => {
      const props = { ...referenceProps(), defaultClientId: 1, clients: [createTestClient(1, 'Контрагент')] };
      const view = render(<InvoiceModal {...props} />);
      const number = await screen.findByLabelText('Номер счёта');
      fireEvent.change(number, { target: { value: 'СЧ-42' } });
      fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '125,75' } });
      return { ...props, number, view };
    };
    const copyProps = () => {
      const props = paymentReadProps();
      return { ...props, presentation: 'page' as const, onRefreshRequested: vi.fn(),
        invoice: { ...props.invoice, type: 'Income' as const, serviceId: 73 } };
    };

    it.each(['Failed to fetch', 'HTTP 503', 'HTTP 423', 'Сервер не подтвердил создание счёта.'])(
      'keeps a locked create command until explicit retry after %s', async message => {
        const { onSubmit, number } = await prepareCreate();
        const pending = createDeferred<void>();
        onSubmit.mockRejectedValueOnce(new Error(message)).mockReturnValueOnce(pending.promise);
        submit();
        const button = await screen.findByRole('button', { name: retry });
        expect(onSubmit).toHaveBeenCalledTimes(1);
        const first = onSubmit.mock.calls[0][0];
        expect(first).toMatchObject({ clientRequestId: expect.stringMatching(uuid), number: 'СЧ-42', amount: 125.75, clientId: 1 });
        expect(first).not.toHaveProperty('creationCredit');
        expect(number.matches(':disabled')).toBe(true);
        fireEvent.click(button);
        fireEvent.click(button);
        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
        expect(onSubmit.mock.calls[1][0]).toEqual(first);
        await act(async () => pending.resolve());
        expect(screen.queryByRole('button', { name: retry })).toBeNull();
        expect(number.matches(':disabled')).toBe(false);
      });

    it.each([false, true])('allows corrections after definitive rejection (following a lost reply: %s)', async lost => {
      const { onSubmit, number } = await prepareCreate();
      if (lost) onSubmit.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      onSubmit.mockRejectedValueOnce(new Error('HTTP 400 - Проверьте номер'));
      submit();
      if (lost) fireEvent.click(await screen.findByRole('button', { name: retry }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(lost ? 2 : 1));
      await waitFor(() => expect(number.matches(':disabled')).toBe(false));
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      expect(number).toHaveProperty('value', 'СЧ-42');
      const key = onSubmit.mock.calls[0][0].clientRequestId;
      expect(key).toMatch(uuid);
      fireEvent.change(number, { target: { value: 'СЧ-43' } });
      submit();
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(lost ? 3 : 2));
      expect(onSubmit.mock.lastCall?.[0]).toMatchObject({ number: 'СЧ-43', amount: 125.75, clientRequestId: expect.stringMatching(uuid) });
      expect(onSubmit.mock.lastCall?.[0].clientRequestId).not.toBe(key);
    });

    it.each(['close', 'actor'])('ignores late lost create responses after %s', async change => {
      const { onSubmit, view } = await prepareCreate();
      const pending = createDeferred<void>();
      onSubmit.mockReturnValueOnce(pending.promise);
      submit();
      await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
      if (change === 'actor') baseAuthSession.replace('actor');
      else view.rerender(<InvoiceModal {...referenceProps()} open={false} />);
      await act(async () => pending.reject(new TypeError('Failed to fetch')));
      view.rerender(<InvoiceModal {...referenceProps()} />);
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it('never sends a pending command under a replacement session, even before the next render', async () => {
      const { onSubmit, view } = await prepareCreate();
      onSubmit.mockRejectedValueOnce(new Error('HTTP 503'));
      submit();
      const button = await screen.findByRole('button', { name: retry });
      baseAuthSession.replace('actor');
      fireEvent.click(button);
      view.rerender(<InvoiceModal {...referenceProps()} />);
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
    });

    it('reuses the original copy command, excludes source acts and starts the next copy with a fresh key', async () => {
      const props = copyProps();
      const create = vi.mocked(apiService.createInvoice);
      create.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new Error('HTTP 423'))
        .mockResolvedValue({ ...props.invoice, id: 92, invoiceEntityId: 920 });
      render(<InvoiceModal {...props} />);
      const copy = await screen.findByRole('button', { name: 'Копировать' });
      fireEvent.click(copy);
      const again = await screen.findByRole('button', { name: retryCopy });
      expect(copy).toHaveProperty('disabled', true);
      expect(create).toHaveBeenCalledOnce();
      const first = create.mock.calls[0][0];
      expect(first).toMatchObject({ clientRequestId: expect.stringMatching(uuid), serviceId: 73,
        number: 'СЧ-91 (копия)', actId: null, actIds: [] });
      expect(first).not.toHaveProperty('expectedInstallmentPayments');
      expect(props.onRefreshRequested).not.toHaveBeenCalled();
      fireEvent.click(again);
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(again).toHaveProperty('disabled', false));
      fireEvent.click(again);
      await waitFor(() => expect(props.onRefreshRequested).toHaveBeenCalledOnce());
      expect(create.mock.calls.map(([body]) => body)).toEqual([first, first, first]);
      expect(screen.queryByRole('button', { name: retryCopy })).toBeNull();
      await waitFor(() => expect(copy).toHaveProperty('disabled', false));
      fireEvent.click(copy);
      await waitFor(() => expect(create).toHaveBeenCalledTimes(4));
      expect(create.mock.calls[3][0].clientRequestId).toMatch(uuid);
      expect(create.mock.calls[3][0].clientRequestId).not.toBe(first.clientRequestId);
    });

    it('never offers a retry of a confirmed copy when only the refresh failed', async () => {
      const props = copyProps();
      props.onRefreshRequested.mockRejectedValueOnce(new Error('HTTP 503'));
      vi.mocked(apiService.createInvoice).mockResolvedValueOnce({ ...props.invoice, id: 92, invoiceEntityId: 920 });
      render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Копировать' }));
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringContaining('Копия создана.')));
      expect(props.onRefreshRequested).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: retryCopy })).toBeNull();
      expect(apiService.createInvoice).toHaveBeenCalledOnce();
    });

    it('drops an unresolved copy when another invoice opens', async () => {
      const props = copyProps();
      vi.mocked(apiService.createInvoice).mockRejectedValueOnce(new Error('HTTP 500'));
      const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Копировать' }));
      await screen.findByRole('button', { name: retryCopy });
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920 }} />);
      expect(screen.queryByRole('button', { name: retryCopy })).toBeNull();
      expect(apiService.createInvoice).toHaveBeenCalledOnce();
      expect(props.onRefreshRequested).not.toHaveBeenCalled();
    });
  });

  describe('invoice shared statuses', () => {
    const oldStatus = () => ({ id: 701, code: 'Draft' as const, name: 'Прежний закрытый статус', description: '', colorHex: '#ffffff', isActive: true,
      useForInvoices: true, useForActs: true, useForContracts: true, sortOrder: 1, createdAt: '2026-11-02' });
    it('does not load document statuses while the invoice form is closed', async () => {
      const props = paymentReadProps(); const view = render(<InvoiceModal {...props} open={false} />); await act(async () => {});
      expect(apiService.getDocumentStatuses).not.toHaveBeenCalled(); view.rerender(<InvoiceModal {...props} />);
      await waitFor(() => expect(apiService.getDocumentStatuses).toHaveBeenCalledOnce());
    });
    it.each(['role', 'view'].flatMap(change => ['success', 'error'].map(outcome => ({ change, outcome }))))(
      'never shows a late status $outcome from former $change', async ({ change, outcome }) => {
        const pending = createDeferred<ReturnType<typeof oldStatus>[]>(); vi.mocked(apiService.getDocumentStatuses).mockReturnValueOnce(pending.promise);
        const props = paymentReadProps(); const view = render(<InvoiceModal {...props} />); await waitFor(() => expect(apiService.getDocumentStatuses).toHaveBeenCalledOnce());
        const signal = vi.mocked(apiService.getDocumentStatuses).mock.calls[0][0]?.signal;
        if (change === 'role') printAuthState.user = { id: 7, role: { id: 8 } };
        else permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: false } };
        view.rerender(<InvoiceModal {...props} />);
        await act(async () => { if (outcome === 'success') pending.resolve([oldStatus()]); else pending.reject(new Error('HTTP 403 прежнего статуса')); });
        expect(signal?.aborted).toBe(true); expect(screen.queryByText('Прежний закрытый статус')).toBeNull(); expect(props.onSubmit).not.toHaveBeenCalled();
        expect(apiService.getDocumentStatuses).toHaveBeenCalledTimes(change === 'role' ? 2 : 1);
      });
  });
  describe('invoice direct writes lifecycle', () => {
    const pageProps = () => ({ ...paymentReadProps(), presentation: 'page' as const, onRefreshRequested: vi.fn() });
    const cancelledProps = () => {
      const props = pageProps();
      return { ...props, invoice: { ...props.invoice, type: 'Income', status: 'Cancelled',
        workflowStatus: 'Cancelled', cancelledAt: '2026-12-17T00:45:32.123456Z' } as Invoice };
    };
    it('restores only the selected cancellation with a reason and refreshes the same invoice', async () => {
      const props = cancelledProps();
      vi.mocked(apiService.restoreInvoice).mockResolvedValueOnce({
        ...props.invoice, status: 'Pending', workflowStatus: 'Draft', cancelledAt: null,
      });
      render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Восстановить счёт' }));
      await waitFor(() => expect(apiService.restoreInvoice).toHaveBeenCalledWith(91, props.invoice.cancelledAt, 'Причина изменения'));
      await waitFor(() => expect(props.onRefreshRequested).toHaveBeenCalledTimes(1));
      expect(apiService.updateInvoiceWorkflowStatus).not.toHaveBeenCalled();
      expect(props.onSubmit).not.toHaveBeenCalled();
    });

    it('ignores a restore prompt if the cancellation has changed', async () => {
      const reason = createDeferred<string>();
      promptMock.mockReturnValueOnce(reason.promise);
      const props = cancelledProps();
      const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Восстановить счёт' }));
      await waitFor(() => expect(promptMock).toHaveBeenCalledTimes(1));
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, cancelledAt: '2026-12-17T00:46:32Z' }} />);
      await act(async () => { reason.resolve('Позднее подтверждение'); });
      expect(apiService.restoreInvoice).not.toHaveBeenCalled();
    });

    it('hides restore for linked acts and refuses a blank restore reason', async () => {
      const props = cancelledProps();
      const view = render(<InvoiceModal {...props} invoice={{ ...props.invoice, actId: 8 }} />);
      expect(screen.queryByRole('button', { name: 'Восстановить счёт' })).toBeNull();
      view.rerender(<InvoiceModal {...props} />);
      promptMock.mockResolvedValueOnce('   ');
      fireEvent.click(await screen.findByRole('button', { name: 'Восстановить счёт' }));
      await waitFor(() => expect(promptMock).toHaveBeenCalledTimes(1));
      expect(apiService.restoreInvoice).not.toHaveBeenCalled();
    });

    it('retains unsaved edits and explains why a refreshed annulled invoice cannot be saved', async () => {
      const props = paymentReadProps();
      const view = render(<InvoiceModal {...props} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, workflowStatus: 'Cancelled' }} />);
      expect(screen.getByText(/Счёт аннулирован. Сохранение недоступно/)).toBeTruthy();
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      expect(props.onSubmit).not.toHaveBeenCalled();
    });
    it('does not apply a signature confirmed after invoice cancellation', async () => {
      const confirmation = createDeferred<boolean>();
      confirmMock.mockReturnValueOnce(confirmation.promise);
      const props = pageProps();
      const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Подписан' }));
      expect(confirmMock).toHaveBeenCalledOnce();
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, status: 'Cancelled' }} />);
      await act(async () => confirmation.resolve(true));
      expect(apiService.updateInvoiceWorkflowStatus).not.toHaveBeenCalled();
    });
    it.each(['status', 'workflowStatus'] as const)('blocks status actions after cancellation by %s without blocking copy', async field => {
      const props = pageProps();
      const view = render(<InvoiceModal {...props} />);
      const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
      const actions = ['Не подписан', 'На подписание', 'Подписан', 'Оплачен', 'Отменен'];
      await screen.findByRole('button', { name: 'Оплачен' });
      for (const name of actions) expect(button(name).disabled).toBe(false);
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, [field]: 'Cancelled' }} />);
      for (const name of actions) {
        expect(button(name).disabled).toBe(true);
        fireEvent.click(button(name));
      }
      expect(button('Копировать').disabled).toBe(false);
      expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull();
      expect(confirmMock).not.toHaveBeenCalled();
      expect(apiService.updateInvoice).not.toHaveBeenCalled();
      expect(apiService.updateInvoiceWorkflowStatus).not.toHaveBeenCalled();
    });
    beforeEach(() => {
      vi.mocked(apiService.updateInvoice).mockReset();
      vi.mocked(apiService.deleteInvoice).mockReset();
      vi.mocked(apiService.updateInvoiceWorkflowStatus).mockReset();
    });
    it('does not dispatch a copy after its confirmation belongs to a former invoice', async () => {
      const confirmation = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(confirmation.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Копировать' }));
      expect(confirmMock).toHaveBeenCalledOnce();
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920, number: 'СЧ-92' }} />);
      await act(async () => confirmation.resolve(true));
      expect(apiService.createInvoice).not.toHaveBeenCalled();
      expect(props.onRefreshRequested).not.toHaveBeenCalled();
      expect(toastSuccessMock).not.toHaveBeenCalled();
    });
    it('does not accept a paid response or refresh from a former invoice', async () => {
      const response = createDeferred<Invoice>(); vi.mocked(apiService.updateInvoice).mockReturnValueOnce(response.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Оплачен' }));
      await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920, number: 'СЧ-92' }} />);
      await act(async () => response.resolve({ ...props.invoice, status: 'Completed' }));
      expect(props.onRefreshRequested).not.toHaveBeenCalled();
      expect(toastSuccessMock).not.toHaveBeenCalled();
      expect(screen.getByTestId('invoice-page-status-badge').textContent).not.toContain('Оплачен');
    });


    it.each(['copy', 'paid'])('refuses %s payload when server fields change during confirmation', async action => {
      const confirmation = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(confirmation.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: action === 'copy' ? 'Копировать' : 'Оплачен' })); expect(confirmMock).toHaveBeenCalledOnce();
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, amount: 2500 }} />);
      await act(async () => confirmation.resolve(true)); expect(apiService.createInvoice).not.toHaveBeenCalled(); expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    it('does not close a new card after the previous invoice was deleted', async () => {
      vi.mocked(apiService.deleteInvoice).mockResolvedValueOnce(undefined);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Удалить' })); await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920 }} />);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); }); expect(props.onClose).not.toHaveBeenCalled();
    });
    it('closes the same card after confirmed deletion', async () => {
      vi.mocked(apiService.deleteInvoice).mockResolvedValueOnce(undefined);
      const props = pageProps(); render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Удалить' })); await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    });
    it.each(['success', 'error'])('does not accept a late installment %s in a reopened card', async outcome => {
      const pending = createDeferred<Invoice>(); vi.mocked(apiService.updateInvoice).mockReturnValueOnce(pending.promise);
      const props = { ...paymentReadProps(), onRefreshRequested: vi.fn() };
      installmentPlannerPlanRef.current = { total: 1000, downPayment: 0, annualRate: 0, months: 1, startDate: '2026-11-05', toPay: 1000, overpay: 0,
        items: [{ sequence: 1, date: '2026-11-05', principal: 1000, interest: 0, payment: 1000, balance: 0 }] };
      const view = render(<InvoiceModal {...props} />);
      fireEvent.click((await screen.findAllByRole('button')).find(button => button.textContent === 'Рассрочка')!);
      fireEvent.click(await screen.findByRole('button', { name: 'apply-installment-plan' })); await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...props} open={false} />); view.rerender(<InvoiceModal {...props} />);
      await act(async () => { if (outcome === 'error') pending.reject(new Error('Прежняя рассрочка')); else pending.resolve(props.invoice); });
      expect(props.onRefreshRequested).not.toHaveBeenCalled(); expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'apply-installment-plan' })).toBeNull();
    });
    it('does not dispatch any direct action without its permission', async () => {
      permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canCreate: false, canEdit: false, canDelete: false } };
      render(<InvoiceModal {...pageProps()} />);
      for (const name of ['Редактировать счёт', 'Копировать', 'Оплачен', 'Удалить', 'Подписан', 'Отменен']) {
        const button = await screen.findByRole('button', { name }); expect(button).toHaveProperty('disabled', true); fireEvent.click(button);
      }
      expect(confirmMock).not.toHaveBeenCalled(); expect(apiService.cancelInvoice).not.toHaveBeenCalled(); expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    const writeCases = [
      { label: 'Копировать', method: 'createInvoice' as const },
      { label: 'Оплачен', method: 'updateInvoice' as const },
      { label: 'Удалить', method: 'deleteInvoice' as const },
      { label: 'Подписан', method: 'updateInvoiceWorkflowStatus' as const },
    ];
    it.each(writeCases.flatMap(action => ['card', 'closed', 'permissions', 'login'].map(change => ({ ...action, change }))))(
      'refuses $label after its confirmation outlives $change', async ({ label, method, change }) => {
        const confirmation = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(confirmation.promise);
        const props = pageProps(); const view = render(<InvoiceModal {...props} />);
        fireEvent.click(await screen.findByRole('button', { name: label })); expect(confirmMock).toHaveBeenCalledOnce();
        if (change === 'card') view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920 }} />);
        if (change === 'closed') view.rerender(<InvoiceModal {...props} open={false} />);
        if (change === 'permissions') { permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canCreate: false, canEdit: false, canDelete: false } }; view.rerender(<InvoiceModal {...props} />); }
        if (change === 'login') baseAuthSession.replace();
        await act(async () => confirmation.resolve(true));
        expect(apiService[method]).not.toHaveBeenCalled(); expect(props.onRefreshRequested).not.toHaveBeenCalled();
        expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
      });
    it.each(writeCases.flatMap(action => ['card', 'permissions', 'login', 'unmount'].flatMap(change => ['success', 'error'].map(outcome => ({ ...action, change, outcome })))))(
      'does not accept $label late $outcome after $change', async ({ label, method, change, outcome }) => {
        const pending = createDeferred<Invoice>(); vi.mocked(apiService[method]).mockReturnValueOnce(pending.promise as never);
        const props = pageProps(); const view = render(<InvoiceModal {...props} />);
        fireEvent.click(await screen.findByRole('button', { name: label })); await waitFor(() => expect(apiService[method]).toHaveBeenCalledOnce());
        if (change === 'card') view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920 }} />);
        if (change === 'permissions') { permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: false, canCreate: false, canEdit: false, canDelete: false } }; view.rerender(<InvoiceModal {...props} />); }
        if (change === 'login') baseAuthSession.replace('actor');
        if (change === 'unmount') view.unmount();
        await act(async () => { if (outcome === 'error') pending.reject(new Error('Ошибка прежнего счета')); else pending.resolve({ ...props.invoice, status: 'Completed', workflowStatus: 'SignedByClient' }); });
        expect(apiService[method]).toHaveBeenCalledOnce(); expect(props.onRefreshRequested).not.toHaveBeenCalled(); expect(props.onClose).not.toHaveBeenCalled();
        expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
      });
    it.each(writeCases)('dispatches $label only once and refreshes the current card', async ({ label, method }) => {
      const pending = createDeferred<Invoice>(); vi.mocked(apiService[method]).mockReturnValueOnce(pending.promise as never);
      const props = pageProps(); render(<InvoiceModal {...props} />);
      const button = await screen.findByRole('button', { name: label }); fireEvent.click(button); fireEvent.click(button);
      await waitFor(() => expect(apiService[method]).toHaveBeenCalledOnce());
      expect((button as HTMLButtonElement).disabled).toBe(true);
      await act(async () => pending.resolve({ ...props.invoice, status: 'Completed', workflowStatus: 'SignedByClient' }));
      expect(props.onRefreshRequested).toHaveBeenCalledOnce(); expect(toastSuccessMock).toHaveBeenCalledOnce();
    });
    it('keeps a dispatched target locked through close and reopen until its own response settles', async () => {
      const pending = createDeferred<Invoice>(); vi.mocked(apiService.updateInvoice).mockReturnValueOnce(pending.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Оплачен' })); await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...props} open={false} />); view.rerender(<InvoiceModal {...props} />);
      expect((await screen.findByRole('button', { name: 'Оплачен' }) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => pending.resolve(props.invoice)); expect(props.onRefreshRequested).not.toHaveBeenCalled();
      await waitFor(() => expect((screen.getByRole('button', { name: 'Оплачен' }) as HTMLButtonElement).disabled).toBe(false));
    });
    it('cannot release the new card write when a former card response settles', async () => {
      const first = createDeferred<Invoice>(); const second = createDeferred<Invoice>();
      vi.mocked(apiService.updateInvoice).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Оплачен' })); await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledTimes(1));
      const next = { ...props.invoice, id: 92, invoiceEntityId: 920 }; view.rerender(<InvoiceModal {...props} invoice={next} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Оплачен' })); await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledTimes(2));
      await act(async () => first.resolve(props.invoice)); expect((screen.getByRole('button', { name: 'Оплачен' }) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => second.resolve(next)); expect(props.onRefreshRequested).toHaveBeenCalledOnce();
    });
    it('does not dispatch a paid update after its reason belongs to a previous login', async () => {
      Object.assign(printAuthState.user, { requiresFinancialActionReason: true });
      const reason = createDeferred<string>(); promptMock.mockReturnValueOnce(reason.promise);
      render(<InvoiceModal {...pageProps()} />); fireEvent.click(await screen.findByRole('button', { name: 'Оплачен' }));
      await waitFor(() => expect(promptMock).toHaveBeenCalledOnce()); baseAuthSession.replace();
      await act(async () => reason.resolve('')); expect(apiService.updateInvoice).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
    });
    it.each(['success', 'error'])('does not accept cancellation late %s in another card', async outcome => {
      const pending = createDeferred<Invoice>(); vi.mocked(apiService.cancelInvoice).mockReturnValueOnce(pending.promise);
      const props = pageProps(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отменен' }));
      fireEvent.change(await screen.findByTestId('invoice-cancel-reason'), { target: { value: 'Отмена услуги' } });
      fireEvent.click(screen.getByTestId('invoice-cancel-submit')); await waitFor(() => expect(apiService.cancelInvoice).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, invoiceEntityId: 920 }} />);
      await act(async () => { if (outcome === 'error') pending.reject(new Error('Старая отмена')); else pending.resolve({ ...props.invoice, status: 'Cancelled' }); });
      expect(props.onRefreshRequested).not.toHaveBeenCalled(); expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull(); expect(toastErrorMock).not.toHaveBeenCalled(); expect(toastSuccessMock).not.toHaveBeenCalled();
    });
  });
  describe('invoice financial reads', () => {
    const currentProps = () => ({ ...paymentReadProps(), invoice: { ...paymentReadProps().invoice, type: 'Income' as const } });
    const operation = (id = 701, linkedInvoiceId = 910): MoneyOperation => ({ id, linkedInvoiceId, amount: 25, currency: 'RUB', source: 'Bank', direction: 'Income', accountingType: 'Fact',
      isAdvancePayment: false, date: '2026-11-02', createdAt: '2026-11-02T00:00:00Z', purpose: `Движение ${id}` });
    const page = (rows = [operation()], total = rows.length, current = 1) => ({ items: rows, total, page: current, pageSize: 20, summary: createEmptyMoneyOperationsSummary() });
    it('ignores pending movement data from a former role', async () => {
      const pending = createDeferred<ReturnType<typeof page>>(); vi.mocked(apiService.getMoneyOperationsPaged).mockReturnValueOnce(pending.promise).mockResolvedValue(page([operation(702)]));
      const props = currentProps(); const view = render(<InvoiceModal {...props} />); await waitFor(() => expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce());
      printAuthState.user = { id: 7, role: { id: 8 } }; view.rerender(<InvoiceModal {...props} />); await act(async () => pending.resolve(page()));
      expect(screen.queryByText('Движение 701')).toBeNull(); expect(await screen.findByText('Движение 702')).toBeTruthy();
    });
    it('rejects a previous login response even before the auth context rerenders', async () => {
      const pending = createDeferred<ReturnType<typeof page>>(); vi.mocked(apiService.getMoneyOperationsPaged).mockReturnValueOnce(pending.promise);
      render(<InvoiceModal {...currentProps()} />); await waitFor(() => expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce());
      baseAuthSession.replace(); await act(async () => pending.resolve(page())); expect(screen.queryByText('Движение 701')).toBeNull();
    });
    it('rejects a movement explicitly linked to another canonical invoice', async () => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue(page([operation(701, 911)])); render(<InvoiceModal {...currentProps()} />);
      await waitFor(() => expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce()); await act(async () => {});
      expect(screen.queryByText('Движение 701')).toBeNull(); expect(screen.getByRole('button', { name: 'Повторить загрузку движений денег' })).toBeTruthy();
    });
    it('keeps a failed movement request visible and allows one explicit retry without changing the draft', async () => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockRejectedValueOnce(new Error('Движения временно недоступны')).mockResolvedValue(page());
      render(<InvoiceModal {...currentProps()} />); fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ' } });
      expect(await screen.findByText('Движения временно недоступны')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку движений денег' }));
      expect(await screen.findByText('Движение 701')).toBeTruthy(); expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ');
    });
    it('rejects a balance from another counterparty instead of showing its money', async () => {
      vi.mocked(apiService.getClientBalance).mockResolvedValue({ clientId: 2, balance: 98765.43 }); render(<InvoiceModal {...currentProps()} />);
      await waitFor(() => expect(apiService.getClientBalance).toHaveBeenCalledOnce()); await act(async () => {});
      expect(screen.queryByText('Доступно на балансе клиента')).toBeNull(); expect(screen.getByRole('button', { name: 'Повторить загрузку баланса' })).toBeTruthy();
    });
    it('hides a formerly confirmed balance on role change while its replacement is pending', async () => {
      const pending = createDeferred<ClientBalanceSummary>(); vi.mocked(apiService.getClientBalance).mockResolvedValueOnce({ clientId: 1, balance: 100 }).mockReturnValueOnce(pending.promise);
      const props = currentProps(); const view = render(<InvoiceModal {...props} />); expect(await screen.findByText('Доступно на балансе клиента')).toBeTruthy();
      printAuthState.user = { id: 7, role: { id: 8 } }; view.rerender(<InvoiceModal {...props} />);
      expect(screen.queryByText('100,00')).toBeNull(); await act(async () => pending.resolve({ clientId: 1, balance: 0 }));
    });
    it('does not request a full balance with a restricted payment scope', async () => {
      permissionState.value = { ...defaultRolePermissions, payments: { ...defaultRolePermissions.payments, viewScope: 'own' } };
      render(<InvoiceModal {...currentProps()} />); await act(async () => {}); expect(apiService.getClientBalance).not.toHaveBeenCalled();
    });
    it('keeps movement reads bounded and opens the next page on demand', async () => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValueOnce(page(Array.from({ length: 20 }, (_, i) => operation(701 + i)), 21))
        .mockResolvedValueOnce(page([operation(721)], 21, 2));
      render(<InvoiceModal {...currentProps()} />); expect(await screen.findByText('Движение 720')).toBeTruthy(); expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Следующая страница движений денег' })); expect(await screen.findByText('Движение 721')).toBeTruthy(); expect(screen.queryByText('Движение 701')).toBeNull();
      expect(vi.mocked(apiService.getMoneyOperationsPaged).mock.calls[1][0]).toEqual({ linkedInvoiceId: 910, page: 2, pageSize: 20 });
    });
    it.each(['USD', null] as const)('shows the supplied movement currency %s without silently assuming rubles', async currency => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue(page([{ ...operation(), amount: -25.75, currency }])); render(<InvoiceModal {...currentProps()} />);
      expect(await screen.findByText(currency ? '-25,75 USD' : '-25,75 валюта не указана')).toBeTruthy();
    });
    it('displays a large finite movement amount without scientific notation or an undefined fractional part', async () => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue(page([{ ...operation(), amount: 1e22, currency: 'USD' }])); render(<InvoiceModal {...currentProps()} />);
      expect(await screen.findByText((_, element) => element?.tagName === 'SPAN'
        && element.textContent?.replace(/\s/g, ' ') === '10 000 000 000 000 000 000 000,00 USD')).toBeTruthy();
    });
    it('keeps the real server readonly payment identity and label', async () => {
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue(page([{ ...operation(-701), isReadonly: true, relatedPaymentId: 701 }])); render(<InvoiceModal {...currentProps()} />);
      expect(await screen.findByText('Движение -701')).toBeTruthy(); expect(screen.getByText('Платёж')).toBeTruthy();
    });
    it('loads only the selected legal entity balance and masks it when its view permission is revoked', async () => {
      vi.mocked(apiService.getLegalEntityBalance).mockResolvedValue({ legalEntityId: 12, balance: 321 }); const props = currentProps();
      props.invoice = { ...props.invoice, legalEntityId: 12, clientId: null };
      const view = render(<InvoiceModal {...props} />); expect(await screen.findByText('Доступно на балансе юрлица')).toBeTruthy(); expect(apiService.getClientBalance).not.toHaveBeenCalled();
      permissionState.value = { ...defaultRolePermissions, legalEntities: { ...defaultRolePermissions.legalEntities, canView: false } }; view.rerender(<InvoiceModal {...props} />);
      expect(screen.queryByText('Доступно на балансе юрлица')).toBeNull(); expect(screen.queryByText('321,00')).toBeNull();
    });
    it('does not fetch money or balance without the invoice read permission', async () => {
      permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: false } };
      render(<InvoiceModal {...currentProps()} />); await act(async () => {}); expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled(); expect(apiService.getClientBalance).not.toHaveBeenCalled();
    });
    it('keeps financial details lazy in page preview and aborts their reads when returning to preview', async () => {
      const pending = createDeferred<ReturnType<typeof page>>(); vi.mocked(apiService.getMoneyOperationsPaged).mockReturnValueOnce(pending.promise);
      render(<InvoiceModal {...currentProps()} presentation="page" />); await screen.findByRole('button', { name: 'Редактировать счёт' });
      expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled(); expect(apiService.getClientBalance).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' })); await waitFor(() => expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce());
      const signal = vi.mocked(apiService.getMoneyOperationsPaged).mock.calls[0][1]?.signal; fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      expect(signal?.aborted).toBe(true); await act(async () => pending.resolve(page())); expect(screen.queryByText('Движение 701')).toBeNull();
    });
  });
  it.each(['loading', 'error'] as const)('invoice payments read: %s cannot submit unconfirmed financial rows through the form', async state => {
    const props = paymentReadProps(); render(<InvoiceModal {...props} paymentsLoading={state === 'loading'} paymentsError={state === 'error' ? 'Ошибка загрузки платежей' : null} />);
    expect(await screen.findByText('Рассрочка', { selector: 'button' })).toHaveProperty('disabled', true);
    await screen.findByLabelText('Номер счёта'); expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
    fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith('Сначала дождитесь загрузки платежей по счёту или повторите её после ошибки.', 'Проверьте данные счета'));
    expect(props.onSubmit).not.toHaveBeenCalled(); expect(screen.queryByText('Связанные платежи пока не добавлены.')).toBeNull();
  });
  it('invoice payments read: retry keeps the manual draft and a confirmed empty result permits saving', async () => {
    const props = paymentReadProps(); const retry = vi.fn().mockResolvedValue(undefined);
    const view = render(<InvoiceModal {...props} paymentsError="Ошибка загрузки платежей" onRetryPayments={retry} />);
    fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'СЧ-РУЧНОЙ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Повторить загрузку платежей' })[0]); await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    view.rerender(<InvoiceModal {...props} paymentsError={null} onRetryPayments={retry} />);
    expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'СЧ-РУЧНОЙ'); expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
    fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ number: 'СЧ-РУЧНОЙ', amount: 1000 })));
  });
  it('invoice payments read: Accounts edit without Payments view remains available without exposing rows', async () => {
    permissionState.value = { ...defaultRolePermissions, payments: { ...defaultRolePermissions.payments, canView: false } };
    const props = paymentReadProps(); render(<InvoiceModal {...props} paymentsError="Недостаточно прав для просмотра платежей." />);
    await screen.findByLabelText('Номер счёта'); expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
    fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
    expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled();
  });
  it('invoice payments read: the page summary displays denial instead of claiming there are no payments', async () => {
    const props = paymentReadProps(); render(<InvoiceModal {...props} presentation="page" paymentsError="Платежи недоступны" onRetryPayments={vi.fn()} />);
    expect(await screen.findByText('Платежи недоступны')).toBeTruthy(); expect(screen.queryByText('Связанные оплаты пока не добавлены.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Повторить загрузку платежей' })).toBeTruthy();
  });
  it('invoice payments permission baseline: stale supplied rows remain hidden without Payments view', async () => {
    permissionState.value = { ...defaultRolePermissions, payments: { ...defaultRolePermissions.payments, canView: false } };
    const props = paymentReadProps(); const hidden = { id: 987, invoiceId: 910, amount: 98765.43, type: 'Income', status: 'Completed', description: 'Скрытая оплата',
      date: '2026-11-02', plannedDate: '2026-11-02', paidAmount: 98765.43, isPaid: true, documentKind: 'Payment', systemNotes: '', notes: '' } as Payment;
    render(<InvoiceModal {...props} relatedPayments={[hidden]} />); await screen.findByLabelText('Номер счёта');
    expect(screen.getByText('Рассрочка', { selector: 'button' })).toHaveProperty('disabled', true);
    expect(screen.queryByText('Скрытая оплата')).toBeNull(); expect(screen.getByText('Недостаточно прав для просмотра платежей.')).toBeTruthy(); expect(screen.queryByText('Связанные платежи пока не добавлены.')).toBeNull(); expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled();
  });
  describe('invoice draft hydration', () => {
    const props = () => ({ ...paymentReadProps(), invoice: { ...paymentReadProps().invoice,
      description: 'Исходное описание', lineItems: [{ name: 'Услуга', quantity: 1, unit: 'шт', price: 1000 }] } });
    const changedInvoice = (current: ReturnType<typeof props>) => ({ ...current.invoice, description: 'Изменено на сервере', auditUpdatedAt: '2026-11-02T02:00:00Z' });
    it('preserves manual fields and line items after an equivalent metadata refresh', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '1250,50' } });
      view.rerender(<InvoiceModal {...current} invoice={{ ...current.invoice, lineItems: current.invoice.lineItems.map(row => ({ ...row })), auditUpdatedAt: '2026-11-02T02:00:00Z' }} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ number: 'РУЧНОЙ-91', amount: 1250.5,
        lineItems: [expect.objectContaining({ name: 'Услуга', price: 1250.5 })] })));
    });
    it('keeps page edit mode and manual input when installment rows arrive late', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} presentation="page" paymentsLoading />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать счёт' }));
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      const row = { id: 701, invoiceId: 910, amount: 1000, date: '2026-11-05', type: 'Expense', status: 'Pending', isPaid: false,
        description: 'Рассрочка', systemNotes: '[pp:installment-payment] {"sequence":1,"total":1000,"item":{"sequence":1}}' } as Payment;
      view.rerender(<InvoiceModal {...current} presentation="page" relatedPayments={[row]} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
    });
    it('adopts changed server metadata when the editor is untouched', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} />); await screen.findByLabelText('Номер счёта');
      view.rerender(<InvoiceModal {...current} invoice={{ ...changedInvoice(current), number: 'НОВЫЙ-91', amount: 2000,
        lineItems: [{ name: 'Другая услуга', quantity: 1, unit: 'шт', price: 2000 }] }} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'НОВЫЙ-91');
      expect(screen.queryByText('Счёт изменился после начала редактирования. Ваши правки сохранены в форме.')).toBeNull();
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ number: 'НОВЫЙ-91', amount: 2000, description: 'Изменено на сервере' })));
    });
    it('retains a dirty draft and blocks overwriting concurrently changed metadata', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      view.rerender(<InvoiceModal {...current} invoice={changedInvoice(current)} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
      expect(screen.getByText('Счёт изменился после начала редактирования. Ваши правки сохранены в форме.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
      fireEvent.submit(document.getElementById('invoice-edit-form')!); await act(async () => {});
      expect(current.onSubmit).not.toHaveBeenCalled(); expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    it.each([false, true])('reloads concurrent metadata only with explicit confirmation %s', async accepted => {
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      view.rerender(<InvoiceModal {...current} invoice={changedInvoice(current)} />);
      confirmMock.mockResolvedValueOnce(accepted); fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальный счёт' }));
      await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce()); await act(async () => {});
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', accepted ? 'СЧ-91' : 'РУЧНОЙ-91');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', !accepted);
      expect(current.onSubmit).not.toHaveBeenCalled(); expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    it.each(['document', 'reopen', 'login', 'role'] as const)('isolates a manual draft across %s', async change => {
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      if (change === 'reopen') view.rerender(<InvoiceModal {...current} open={false} />);
      if (change === 'login') baseAuthSession.replace();
      if (change === 'role') printAuthState.user = { id: 7, role: { id: 8 } };
      view.rerender(<InvoiceModal {...current} invoice={change === 'document' ? { ...current.invoice, id: 92, invoiceEntityId: 920, number: 'СЧ-92' } : current.invoice} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', change === 'document' ? 'СЧ-92' : 'СЧ-91');
    });
    it('keeps the same user draft through token refresh and new default responsible props', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} defaultResponsibleId={7} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      baseAuthSession.refresh(); view.rerender(<InvoiceModal {...current} defaultResponsibleId={8} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
    });
    it('keeps editing when a refreshed canonical invoice uses another representative payment ID', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} presentation="page" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать счёт' }));
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      view.rerender(<InvoiceModal {...current} presentation="page" invoice={{ ...current.invoice, id: 92 }} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
    });
    it('does not resurrect a manually removed case after equivalent metadata refresh', async () => {
      const current = props(); current.invoice = { ...current.invoice, expenseClientId: 1, clientCaseId: 441, clientCaseIds: [441],
        clientCases: [{ id: 441, clientId: 1, title: 'Связанное дело', status: 'Open', createdAt: '2026-11-02' }] };
      const view = render(<InvoiceModal {...current} />); await screen.findByLabelText('Номер счёта');
      fireEvent.click(screen.getAllByRole('button', { name: 'Очистить' })[0]);
      view.rerender(<InvoiceModal {...current} invoice={{ ...current.invoice }} />);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ clientCaseId: null, clientCaseIds: [] })));
    });
    it.each(['document', 'login', 'metadata', 'cancel'] as const)('ignores a deferred reload confirmation after %s', async change => {
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      const latest = changedInvoice(current); view.rerender(<InvoiceModal {...current} invoice={latest} />);
      const pending = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(pending.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальный счёт' }));
      fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальный счёт' })); expect(confirmMock).toHaveBeenCalledOnce();
      if (change === 'document') view.rerender(<InvoiceModal {...current} invoice={{ ...current.invoice, id: 92, invoiceEntityId: 920, number: 'СЧ-92' }} />);
      if (change === 'login') { baseAuthSession.replace(); view.rerender(<InvoiceModal {...current} invoice={latest} />); }
      if (change === 'metadata') view.rerender(<InvoiceModal {...current} invoice={{ ...latest, description: 'Ещё одно изменение' }} />);
      await act(async () => pending.resolve(change !== 'cancel'));
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', change === 'document' ? 'СЧ-92' : change === 'login' ? 'СЧ-91' : 'РУЧНОЙ-91');
      expect(current.onSubmit).not.toHaveBeenCalled(); expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    it('accepts an own successful save response without replacing manual formatting or edit mode', async () => {
      const current = props(); const view = render(<InvoiceModal {...current} presentation="page" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать счёт' }));
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(current.onSubmit).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...current} presentation="page" invoice={{ ...current.invoice, number: 'РУЧНОЙ-91' }} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91');
      expect(screen.queryByText('Счёт изменился после начала редактирования. Ваши правки сохранены в форме.')).toBeNull();
    });
    it('does not treat a picker-only service category absent from the saved response as a concurrent edit', async () => {
      seedReferenceServices(); const current = props(); const view = render(<InvoiceModal {...current} />); await screen.findByLabelText('Номер счёта');
      fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' }));
      act(() => referenceLookupSpy.mock.lastCall![0].onSelect('1'));
      fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(current.onSubmit).toHaveBeenCalledOnce());
      const saved = current.onSubmit.mock.lastCall![0] as InvoiceInput;
      view.rerender(<InvoiceModal {...current} invoice={{ ...current.invoice, ...saved } as Invoice} />);
      expect(screen.queryByText('Счёт изменился после начала редактирования. Ваши правки сохранены в форме.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
      expect(screen.getByLabelText('Цена')).toHaveProperty('value', '9 999,00');
    });
    it.each([false, true])('keeps unsaved edits across a PIN lock and detects a concurrent change: %s', async changed => {
      const pinInvoice = createPinInvoice();
      const current = props();
      const actor = { ...printAuthState.user, isActive: true, isApproved: true } as PinUser;
      const rules = { userId: actor.id, sessionId: 'tab-session' };
      const view = render(<InvoiceModal {...current} pinInvoice={pinInvoice} presentation="page" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать счёт' }));
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'PIN-НОВЫЙ' } });
      const saved = pinInvoice.capture(actor, rules);
      expect(saved?.snapshot.draft.form.number).toBe('PIN-НОВЫЙ');
      pinInvoice.clear();
      view.unmount();
      expect(pinInvoice.take(actor)).toBeNull();
      expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('PIN-НОВЫЙ');
      pinInvoice.confirm(saved, actor, rules);
      const recovered = pinInvoice.take(actor);
      expect(pinInvoice.take(actor)).toBeNull();
      render(<InvoiceModal {...current} invoice={changed ? changedInvoice(current) : current.invoice}
        presentation="page" pinInvoice={pinInvoice} resumeDraft={recovered} />);
      expect(await screen.findByLabelText('Номер счёта')).toHaveProperty('value', 'PIN-НОВЫЙ');
      expect(Boolean(screen.queryByText(/Счёт изменился после начала редактирования/))).toBe(changed);
      expect(current.onSubmit).not.toHaveBeenCalled();
      expect(apiService.updateInvoice).not.toHaveBeenCalled();
    });
    it('does not transfer a paused invoice between tabs, logins, accounts or permissions', async () => {
      const pinInvoice = createPinInvoice();
      const current = props();
      const actor = { ...printAuthState.user, isActive: true, isApproved: true } as PinUser;
      const rules = { userId: actor.id, sessionId: 'original' };
      const view = render(<InvoiceModal {...current} pinInvoice={pinInvoice} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'ЛИЧНЫЙ' } });
      const saved = pinInvoice.capture(actor, rules);
      expect(saved).toBeDefined();
      const key = 'pp.invoice-pin-mode.v1.' + actor.id;
      try {
        localStorage.setItem(key, 'discard');
        expect(pinInvoice.capture(actor, rules)).toBeUndefined();
        pinInvoice.confirm(saved, actor, rules);
        expect(pinInvoice.take(actor)).toBeNull();
        // Another tab discards, then re-enables recovery before the storage event or unlock arrives.
        expect(savePinInvoiceMode(actor.id, 'memory')).toBe(true);
        pinInvoice.confirm(saved, actor, rules);
        expect(pinInvoice.take(actor)).toBeNull();
        const newer = pinInvoice.capture(actor, rules);
        expect(newer).toBeDefined();
        pinInvoice.confirm(newer, actor, rules);
        expect(savePinInvoiceMode(actor.id, 'discard')).toBe(true);
        expect(savePinInvoiceMode(actor.id, 'memory')).toBe(true);
        expect(pinInvoice.take(actor)).toBeNull();
        const fresh = pinInvoice.capture(actor, rules);
        pinInvoice.confirm(fresh, actor, rules);
        expect(pinInvoice.take(actor)).toBe(fresh?.snapshot.draft);
        localStorage.setItem(key, 'invalid-mode');
        expect(pinInvoice.capture(actor, rules)).toBeUndefined();
      } finally {
        localStorage.removeItem(key);
      }
      view.unmount();
      pinInvoice.clear();
      expect(createPinInvoice().take(actor)).toBeNull();
      pinInvoice.confirm(saved, actor, { ...rules, sessionId: 'replacement' });
      expect(pinInvoice.take(actor)).toBeNull();
      pinInvoice.confirm(saved, { ...actor, id: 8 }, { ...rules, userId: 8 });
      expect(pinInvoice.take(actor)).toBeNull();
      pinInvoice.confirm(saved, { ...actor, role: { ...actor.role, id: 99 } }, rules);
      expect(pinInvoice.take(actor)).toBeNull();
      pinInvoice.confirm(saved, { ...actor, companyIds: [81] }, rules);
      expect(pinInvoice.take(actor)).toBeNull();
      pinInvoice.confirm(saved, actor, rules);
      pinInvoice.clear();
      expect(pinInvoice.take(actor)).toBeNull();
      expect(current.onSubmit).not.toHaveBeenCalled();
    });
    it.each(['client', 'company'] as const)('keeps the task contract without a case for a %s even when a newer contract exists', async (owner) => {
      const current = referenceProps();
      const company = owner === 'company';
      const clientId = company ? null : 1;
      const legalEntityId = company ? 12 : null;
      vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([
        { id: 78, number: 'CT-078', date: '2026-04-17' } as Contract,
        { id: 77, number: 'CT-077', date: '2026-04-15' } as Contract,
      ]));
      vi.mocked(apiService.getCases).mockResolvedValue([
        { id: 440, clientId, legalEntityId, title: 'Другое дело', status: 'Open', createdAt: '2026-04-10' } as ClientCase,
      ]);
      const resumeDraft: InvoiceEditorDraftState = {
        mode: 'create', presentation: 'modal', pageViewMode: false,
        form: {
          number: 'СЧ-77', date: '2026-11-02', dueDate: '2026-11-05', amount: '1000', type: 'Income',
          status: 'Pending', workflowStatus: 'Draft', clientId: String(clientId ?? ''), legalEntityId: String(legalEntityId ?? ''),
          expenseClientId: '', expenseLegalEntityId: '', contractId: '77', clientCaseReference: '', description: 'Оплата работ',
          isNotForAccounting: false, actReference: '', paidDate: '', responsibleIds: [],
        },
        lineItems: [{ id: 'billing-task-42', name: 'Работа', quantity: '1', unit: 'шт', price: '1000', serviceCategoryId: '', serviceId: '' }],
        selectedActs: [], selectedClientCaseIds: [], billingTaskIds: [42],
      };
      render(<InvoiceModal {...current} clients={[createTestClient(1, 'Клиент счёта')]}
        legalEntities={[{ id: 12, shortName: 'Организация' } as LegalEntitySummary]} resumeDraft={resumeDraft} />);
      const ownerFilter = expect.objectContaining(company ? { legalEntityId: 12 } : { clientId: 1 });
      await screen.findAllByText(/CT-077/);
      expect(apiService.getContracts).toHaveBeenCalledWith(ownerFilter);
      expect(apiService.getCases).toHaveBeenCalledWith(ownerFilter);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientId, legalEntityId, contractId: 77, clientCaseId: null, clientCaseIds: [], billingTaskIds: [42],
      })));
    });
    it('leaves a removed task unbilled in the saved draft and in the submitted invoice', async () => {
      const current = referenceProps();
      const actor = { ...printAuthState.user, isActive: true, isApproved: true } as PinUser;
      const pinInvoice = createPinInvoice();
      const resumeDraft: InvoiceEditorDraftState = {
        mode: 'create', presentation: 'modal', pageViewMode: false,
        form: {
          number: 'СЧ-78', date: '2026-11-02', dueDate: '2026-11-05', amount: '2000', type: 'Income',
          status: 'Pending', workflowStatus: 'Draft', clientId: '1', legalEntityId: '',
          expenseClientId: '', expenseLegalEntityId: '', contractId: '77', clientCaseReference: '', description: 'Работы',
          isNotForAccounting: false, actReference: '', paidDate: '', responsibleIds: [],
        },
        lineItems: [42, 43].map(id => ({ id: `billing-task-${id}`, name: `Услуга ${id}`, quantity: '1', unit: 'шт', price: '1000', serviceCategoryId: '', serviceId: '' })),
        selectedActs: [], selectedClientCaseIds: [], billingTaskIds: [42, 43],
      };
      resumeDraft.lineItems.forEach((line, index) => { line.taskDescription = 'Задача №' + (42 + index); });
      resumeDraft.form.description = taskInvoiceDescription(resumeDraft.lineItems);
      const clients = [createTestClient(1, 'Клиент счёта')];
      const contracts = createPagedResult([{ id: 77, number: 'CT-077', date: '2026-04-15' } as Contract]);
      vi.mocked(apiService.getContracts).mockResolvedValueOnce(contracts).mockResolvedValueOnce(contracts);
      const view = render(<InvoiceModal {...current} clients={clients} pinInvoice={pinInvoice} resumeDraft={resumeDraft} />);
      await screen.findAllByText(/CT-077/);
      fireEvent.click(screen.getAllByTitle('Удалить позицию')[0]);
      await waitFor(() => expect(screen.getAllByLabelText('Цена')).toHaveLength(1));
      const saved = pinInvoice.capture(actor, { userId: actor.id, sessionId: 'tab-session' });
      expect(saved?.snapshot.draft.billingTaskIds).toEqual([43]);
      expect(saved?.snapshot.draft.form.description).toBe(taskInvoiceDescription([{ taskDescription: 'Задача №43' }]));
      view.unmount();
      const restored = { ...resumeDraft, ...saved!.snapshot.draft, billingTaskIds: [42, 43] };
      render(<InvoiceModal {...current} clients={clients} resumeDraft={restored} />);
      await screen.findAllByText(/CT-077/);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        billingTaskIds: [43], amount: 1000, lineItems: [expect.objectContaining({ name: 'Услуга 43' })],
      })));
    });
    it.each(['manual', 'only', 'edited'] as const)('allows an explicit contract reset after removing a task and recovering the draft (%s)', async scenario => {
      const current = referenceProps();
      const actor = { ...printAuthState.user, isActive: true, isApproved: true } as PinUser;
      const pinInvoice = createPinInvoice();
      const resumeDraft: InvoiceEditorDraftState = {
        mode: 'create', presentation: 'modal', pageViewMode: false,
        form: {
          number: 'СЧ-78', date: '2026-11-02', dueDate: '2026-11-05', amount: '2000', type: 'Income',
          status: 'Pending', workflowStatus: 'Draft', clientId: '', legalEntityId: '12',
          expenseClientId: '', expenseLegalEntityId: '', contractId: '77', clientCaseReference: '', description: 'Работы',
          isNotForAccounting: false, actReference: '', paidDate: '', responsibleIds: [],
        },
        lineItems: [42, 43].map(id => ({ id: id === 42 ? 'billing-task-42' : 'manual-service', name: `Услуга ${id}`, quantity: '1', unit: 'шт', price: '1000', serviceCategoryId: '', serviceId: '' })),
        selectedActs: [], selectedClientCaseIds: [], billingTaskIds: [42],
      };
      resumeDraft.lineItems[0].taskDescription = 'Задача №42';
      if (scenario !== 'manual') {
        resumeDraft.lineItems = [resumeDraft.lineItems[0]];
        resumeDraft.lineItems[0].name = '';
        resumeDraft.form.amount = '1000';
        if (scenario === 'only') resumeDraft.form.description = taskInvoiceDescription(resumeDraft.lineItems);
      }
      const legalEntities = [{ id: 12, shortName: 'Организация' } as LegalEntitySummary];
      const contracts = createPagedResult([{ id: 77, number: 'CT-077', date: '2026-04-15' } as Contract]);
      vi.mocked(apiService.getContracts).mockResolvedValueOnce(contracts).mockResolvedValueOnce(contracts);
      const view = render(<InvoiceModal {...current} legalEntities={legalEntities} pinInvoice={pinInvoice} resumeDraft={resumeDraft} />);
      await screen.findAllByText(/CT-077/);
      expect(getContractSelect().disabled).toBe(true);
      confirmMock.mockResolvedValueOnce(false);
      await act(async () => { fireEvent.click(screen.getAllByTitle('Удалить позицию')[0]); });
      expect(getContractSelect().disabled).toBe(true);
      fireEvent.click(screen.getAllByTitle('Удалить позицию')[0]);
      await waitFor(() => expect(getContractSelect().disabled).toBe(false));
      expect(getContractSelect().value).toBe('77');
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringContaining('не осталось позиций из задач'), 'Проверьте данные счета'));
      expect(current.onSubmit).not.toHaveBeenCalled();
      fireEvent.change(getContractSelect(), { target: { value: '' } });
      if (scenario !== 'manual') {
        expect(screen.getByLabelText('Цена').getAttribute('value')).not.toContain('1 000');
        fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '500' } });
      }
      const saved = pinInvoice.capture(actor, { userId: actor.id, sessionId: 'tab-session' });
      expect(saved?.snapshot.draft).toMatchObject({ billingTaskIds: [], form: { contractId: '' } });
      expect(saved?.snapshot.draft.form.description).toBe(scenario === 'only' ? '' : 'Работы');
      expect(saved?.snapshot.draft.lineItems[0].id).not.toBe('billing-task-42');
      view.unmount();
      render(<InvoiceModal {...current} legalEntities={legalEntities} resumeDraft={saved!.snapshot.draft} />);
      await waitFor(() => expect(getContractSelect().value).toBe(''));
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        legalEntityId: 12, contractId: undefined, billingTaskIds: [], amount: scenario === 'manual' ? 1000 : 500,
        description: scenario === 'only' ? undefined : 'Работы',
        lineItems: scenario === 'manual' ? [expect.objectContaining({ name: 'Услуга 43' })] : [],
      })));
    });
    it.each([true, false])('blocks a priced unnamed row without detaching a task or inflating the total (unnamed task: %s)', async unnamedTask => {
      const current = referenceProps();
      const resumeDraft: InvoiceEditorDraftState = {
        mode: 'create', presentation: 'modal', pageViewMode: false,
        form: {
          number: 'СЧ-78', date: '2026-11-02', dueDate: '2026-11-05', amount: '2000', type: 'Income',
          status: 'Pending', workflowStatus: 'Draft', clientId: '', legalEntityId: '12',
          expenseClientId: '', expenseLegalEntityId: '', contractId: '77', clientCaseReference: '', description: 'Работы',
          isNotForAccounting: false, actReference: '', paidDate: '', responsibleIds: [],
        },
        lineItems: [42, 43].map(id => ({ id: id === 42 ? 'billing-task-42' : 'manual-service', name: (id === 42) === unnamedTask ? '   ' : 'Работа', quantity: '1', unit: 'шт', price: '1000', serviceCategoryId: '', serviceId: '' })),
        selectedActs: [], selectedClientCaseIds: [], billingTaskIds: [42],
      };
      const legalEntities = [{ id: 12, shortName: 'Организация' } as LegalEntitySummary];
      vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([{ id: 77, number: 'CT-077', date: '2026-04-15' } as Contract]));
      render(<InvoiceModal {...current} legalEntities={legalEntities} resumeDraft={resumeDraft} />);
      await screen.findAllByText(/CT-077/);
      expect(getContractSelect().disabled).toBe(true);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringContaining('Заполните наименование'), 'Проверьте данные счета'));
      expect(current.onSubmit).not.toHaveBeenCalled();
      expect(getContractSelect().value).toBe('77');
      if (unnamedTask) return;
      fireEvent.click(screen.getAllByTitle('Удалить позицию')[1]);
      await waitFor(() => expect(screen.getAllByLabelText('Цена')).toHaveLength(1));
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        legalEntityId: 12, contractId: 77, billingTaskIds: [42], amount: 1000,
        lineItems: [expect.objectContaining({ name: 'Работа' })],
      })));
    });
    it('restores a matching bridge draft once and does not carry it into another login', async () => {
      const current = props(); const resumeDraft: InvoiceEditorDraftState = { mode: 'edit', presentation: 'modal', invoiceId: 91, pageViewMode: false,
        form: { number: 'ВОССТАНОВЛЕН-91', date: '2026-11-02', dueDate: '2026-11-05', amount: '1000', type: 'Expense', status: 'Pending', workflowStatus: 'Draft',
          clientId: '1', legalEntityId: '', expenseClientId: '', expenseLegalEntityId: '', contractId: '', clientCaseReference: '', description: 'Мои правки',
          isNotForAccounting: false, actReference: '', paidDate: '', responsibleIds: [] },
        lineItems: [{ id: 'draft-row', name: 'Услуга', quantity: '1', unit: 'шт', price: '1000', vatRate: '0', serviceCategoryId: '', serviceId: '' }], selectedActs: [], selectedClientCaseIds: [], billingTaskIds: [77] };
      const view = render(<InvoiceModal {...current} resumeDraft={resumeDraft} />);
      expect(await screen.findByLabelText('Номер счёта')).toHaveProperty('value', 'ВОССТАНОВЛЕН-91');
      expect(screen.getByTestId('line-item-vat-rate')).toHaveProperty('value', '0');
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ billingTaskIds: [77] })));
      current.onSubmit.mockClear();
      baseAuthSession.replace(); view.rerender(<InvoiceModal {...current} resumeDraft={resumeDraft} />);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'СЧ-91');
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(current.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ billingTaskIds: undefined })));
    });
    it('preserves draft under StrictMode replay and repeated equivalent responses without new financial reads', async () => {
      const current = props(); const view = render(<StrictMode><InvoiceModal {...current} /></StrictMode>);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      const reads = vi.mocked(apiService.getMoneyOperationsPaged).mock.calls.length;
      for (let i = 0; i < 4; i++) view.rerender(<StrictMode><InvoiceModal {...current} invoice={{ ...current.invoice }} /></StrictMode>);
      expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'РУЧНОЙ-91'); expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledTimes(reads);
    });
    it.each(['same-plan', 'different-plan', 'unconfirmed'] as const)('reconciles a locally changed installment plan with %s without silently replacing it', async mode => {
      const current = props(); const plan: InstallmentPlanInput = { total: 1000, downPayment: 0, annualRate: 0, months: 1, startDate: '2026-11-05', toPay: 1000, overpay: 0,
        items: [{ sequence: 1, date: '2026-11-05', principal: 1000, interest: 0, payment: 1000, balance: 0 }] };
      installmentPlannerPlanRef.current = plan; const view = render(<InvoiceModal {...current} />); await screen.findByLabelText('Номер счёта');
      fireEvent.click(screen.getAllByRole('button').find(button => button.textContent === 'Рассрочка')!); fireEvent.click(await screen.findByRole('button', { name: 'apply-installment-plan' }));
      await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledOnce()); await act(async () => {});
      const remote = { ...plan, item: { ...plan.items[0], payment: mode === 'same-plan' ? 1000 : 999 }, sequence: 1 };
      const row = { id: 701, invoiceId: 910, amount: 1000, date: '2026-11-05', type: 'Expense', status: 'Pending', isPaid: false,
        description: 'Рассрочка', systemNotes: '[pp:installment-payment] ' + JSON.stringify(remote) } as Payment;
      view.rerender(<InvoiceModal {...current} relatedPayments={[row]} paymentsLoading={mode === 'unconfirmed'} />);
      expect(Boolean(screen.queryByText('Счёт изменился после начала редактирования. Ваши правки сохранены в форме.'))).toBe(mode === 'different-plan');
      expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', mode !== 'same-plan');
      if (mode === 'unconfirmed') {
        expect(screen.getByText('Изменить рассрочку', { selector: 'button' })).toHaveProperty('disabled', true);
        view.rerender(<InvoiceModal {...current} relatedPayments={[row]} paymentsLoading={false} />);
      }
      fireEvent.click(screen.getAllByRole('button').find(button => button.textContent === 'Изменить рассрочку')!);
      expect(installmentPlannerPropsSpy.mock.lastCall![0].initialPlan).toEqual(plan);
      expect(apiService.updateInvoice).toHaveBeenCalledOnce();
    });
    it.each(['document', 'metadata', 'loading'] as const)('stops a pending due-date confirmation before mutating or submitting after %s', async change => {
      const current = props(); const row = { id: 701, invoiceId: 910, amount: 1000, date: '2026-11-10', type: 'Expense', status: 'Pending', isPaid: false,
        description: 'Рассрочка', systemNotes: '[pp:installment-payment] {"sequence":1,"total":1000,"item":{"sequence":1,"date":"2026-11-10"}}' } as Payment;
      const view = render(<InvoiceModal {...current} relatedPayments={[row]} />);
      fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'РУЧНОЙ-91' } });
      const pending = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(pending.promise);
      fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...current} relatedPayments={change === 'document' ? [] : [row]} paymentsLoading={change === 'loading'} invoice={change === 'document'
        ? { ...current.invoice, id: 92, invoiceEntityId: 920, number: 'СЧ-92' } : change === 'metadata' ? changedInvoice(current) : current.invoice} />);
      await act(async () => pending.resolve(true));
      const dates = document.querySelectorAll('input[type="date"]') as NodeListOf<HTMLInputElement>;
      expect(dates[1].value).toBe('2026-11-05'); expect(current.onSubmit).not.toHaveBeenCalled();
    });
    it.each(['back', 'close', 'cancel'] as const)('revokes draft callbacks synchronously on %s even before the parent rerenders', async exit => {
      const current = props(); const view = render(<InvoiceModal {...current} presentation={exit === 'back' ? 'page' : 'modal'} />);
      if (exit === 'back') fireEvent.click(await screen.findByRole('button', { name: 'Редактировать счёт' }));
      const form = document.getElementById('invoice-edit-form')!;
      fireEvent.click(screen.getByRole('button', { name: exit === 'back' ? 'Назад' : exit === 'close' ? 'Закрыть' : 'Отмена' }));
      expect(current.onClose).toHaveBeenCalledOnce(); fireEvent.submit(form); await act(async () => {});
      expect(current.onSubmit).not.toHaveBeenCalled(); view.unmount();
    });
  });
  it('reference caller scope: closed and forbidden callers are disabled and permission changes close the open picker', async () => {
    seedReferenceServices(); const props = referenceProps(); const view = render(<InvoiceModal {...props} open={false} />);
    expect(referenceHookSpy.mock.lastCall![0].enabled).toBe(false); view.rerender(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' })); expect(screen.getByText('Выбор наименования услуги')).toBeTruthy(); const scope = referenceHookSpy.mock.lastCall![0].ownerScope;
    permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: false, canCreate: false } };
    view.rerender(<InvoiceModal {...props} />); expect(referenceHookSpy.mock.lastCall![0].enabled).toBe(false); expect(referenceHookSpy.mock.lastCall![0].ownerScope).not.toBe(scope);
    expect(screen.queryByText('Выбор наименования услуги')).toBeNull();
  });
  it('reference caller session: an old service callback cannot apply a financial template after login replacement', async () => {
    seedReferenceServices(); const props = referenceProps(); render(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '1234,56' } }); const before = (screen.getByLabelText('Цена') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' })); const old = referenceLookupSpy.mock.lastCall![0];
    baseAuthSession.replace('actor'); act(() => old.onSelect('1'));
    expect(screen.getByLabelText('Цена')).toHaveProperty('value', before); expect(props.onSubmit).not.toHaveBeenCalled();
  });
  it('reference caller refresh: a held choice cannot change price while refreshed catalogues are loading', async () => {
    seedReferenceServices(); const props = referenceProps(); const view = render(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '1234,56' } }); const before = (screen.getByLabelText('Цена') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' })); const old = referenceLookupSpy.mock.lastCall![0];
    referenceState.loading = true; view.rerender(<InvoiceModal {...props} />); act(() => { old.onSelect('1'); old.onFilterChange('1'); });
    expect(screen.getByLabelText('Цена')).toHaveProperty('value', before); expect(screen.queryByTestId('invoice-line-item-lookup-option-1')).toBeNull();
    expect(screen.getByText('Загрузка справочника услуг...')).toBeTruthy();
  });
  it('reference caller manual: unavailable catalogues allow a custom name without applying cached price or unit defaults', async () => {
    seedReferenceServices(); referenceState.error = 'HTTP 403 - Справочник закрыт';
    const props = referenceProps(); render(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '1234,56' } }); fireEvent.change(screen.getByLabelText('Единица измерения'), { target: { value: 'час' } });
    const before = (screen.getByLabelText('Цена') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' })); fireEvent.change(screen.getByPlaceholderText('Поиск наименования'), { target: { value: 'Ручное наименование' } });
    fireEvent.click(screen.getByRole('button', { name: /Использовать: Ручное наименование/ }));
    expect(screen.getByLabelText('Цена')).toHaveProperty('value', before); expect(screen.getByLabelText('Единица измерения')).toHaveProperty('value', 'час');
    expect(screen.getByRole('button', { name: 'Наименование услуги' }).textContent).toContain('Ручное наименование'); expect(props.onSubmit).not.toHaveBeenCalled();
  });
  it('reference caller retry: one explicit retry retains query and amount fields', async () => {
    referenceState.error = 'Временный отказ справочника'; const pending = createDeferred<void>(); referenceState.refresh.mockReturnValue(pending.promise);
    const props = referenceProps(); const view = render(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '1234,56' } }); const before = (screen.getByLabelText('Цена') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' })); fireEvent.change(screen.getByPlaceholderText('Поиск наименования'), { target: { value: 'Сохраняемый поиск' } });
    const retry = referenceLookupSpy.mock.lastCall![0].onRetry; act(() => { retry(); retry(); }); expect(referenceState.refresh).toHaveBeenCalledOnce();
    referenceState.loading = true; view.rerender(<InvoiceModal {...props} />); expect(screen.getAllByRole('button', { name: 'Повторить загрузку услуг' }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    referenceState.loading = false; referenceState.error = null; await act(async () => { pending.resolve(); }); view.rerender(<InvoiceModal {...props} />);
    expect(screen.getByPlaceholderText('Поиск наименования')).toHaveProperty('value', 'Сохраняемый поиск'); expect(screen.getByLabelText('Цена')).toHaveProperty('value', before);
  });
  it('caller lookup retry: an explicit retry preserves the invoice draft and is disabled during loading', async () => {
    const retry = vi.fn();
    const props = { open: true, mode: 'create' as const, invoice: null, onClose: vi.fn(), onSubmit: vi.fn().mockResolvedValue(undefined), submitting: false,
      clients: [createTestClient(1, 'Текущий клиент')], responsibles: [], lookupsLoading: false, lookupsError: 'Справочники временно недоступны', onRetryLookups: retry, defaultClientId: 1, relatedPayments: [] };
    const view = render(<InvoiceModal {...props} />); await act(async () => {});
    fireEvent.change(screen.getByLabelText('Номер счёта'), { target: { value: 'INV-DRAFT-RETRY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку справочников' })); expect(retry).toHaveBeenCalledOnce();
    view.rerender(<InvoiceModal {...props} lookupsLoading />);
    expect(screen.getByRole('button', { name: 'Повторить загрузку справочников' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Номер счёта')).toHaveProperty('value', 'INV-DRAFT-RETRY'); expect(props.onSubmit).not.toHaveBeenCalled();
  });
  const storeInvoiceEditorDraftMock = vi.mocked(storeInvoiceEditorDraft);

  it('keeps a protected invoice act linked while allowing an ordinary act to be removed', async () => {
    const invoice = {
      id: 680, number: '680', date: '2026-10-09', dueDate: '2026-10-10', amount: 1800,
      type: 'Income', status: 'Pending', clientId: 1,
      lineItems: [{ name: 'Позиция', quantity: 1, unit: 'шт', price: 1800 }],
      acts: [
        { id: 671, number: 'OLD-A', status: 'Signed', date: '2026-10-11', amount: 800, invoiceLinkReadOnly: true },
        { id: 673, originalActId: 671, number: 'OLD-A-1', status: 'Created', date: '2026-10-13', amount: 800, invoiceLinkReadOnly: true },
        { id: 672, number: 'NEW-B', status: 'Created', date: '2026-10-12', amount: 1000 },
      ],
    } as unknown as Invoice;
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<InvoiceModal open mode="edit" invoice={invoice} onClose={vi.fn()} onSubmit={onSubmit}
      submitting={false} clients={[createTestClient(1, 'Client owner')]} responsibles={[]} lookupsLoading={false} />);

    const locked = await screen.findByText('Связь с актом защищена');
    expect(within(locked.parentElement!).queryByRole('button')).toBeNull();
    const editable = screen.getByText('№NEW-B').parentElement!.parentElement!;
    fireEvent.click(within(editable).getByRole('button', { name: 'Очистить' }));
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ actIds: [671] })));
  });

  it('keeps long invoice positions readable and vertically scrollable in preview and edit modes', async () => {
    const lineItems = Array.from({ length: 18 }, (_, index) => ({
      name: `Позиция ${index + 1} ${'длинное'.repeat(24)}`, quantity: 1, unit: 'шт', price: 100,
    }));
    const invoice = {
      id: 681, number: '681', date: '2026-10-09', dueDate: '2026-10-10', amount: 1800,
      type: 'Income', status: 'Pending', clientId: 69, lineItems,
    } as unknown as Invoice;
    render(<InvoiceModal open mode="edit" invoice={invoice} onClose={vi.fn()} onSubmit={vi.fn()}
      submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} presentation="page" />);

    const preview = await screen.findByRole('region', { name: 'Позиции счета' });
    expect(preview.tabIndex).toBe(0);
    expect(preview.classList.contains('overflow-y-auto')).toBe(true);
    expect(within(preview).getAllByRole('listitem')).toHaveLength(18);
    expect(within(preview).getByText(lineItems[17].name).className).toContain('whitespace-pre-wrap');
    expect(within(preview).getAllByText(/= 100,00 ₽$/)).toHaveLength(18);

    fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
    const editor = await screen.findByRole('region', { name: 'Позиции счета' });
    expect(editor.classList.contains('overflow-y-auto')).toBe(true);
    expect(within(editor).getByText(lineItems[17].name).className).toContain('[overflow-wrap:anywhere]');
    Object.defineProperty(editor, 'scrollHeight', { value: 920 });
    fireEvent.click(screen.getByRole('button', { name: '+ Добавить' }));
    expect(editor.scrollTop).toBe(920);
    expect(within(editor).getAllByTestId('invoice-line-item-service-trigger')).toHaveLength(19);
  });

  it.each([
    { status: 'Cancelled', workflowStatus: 'Draft' },
    { status: 'Pending', workflowStatus: 'Cancelled' },
  ])('keeps an annulled invoice in the document preview (%j)', async (state) => {
    const invoice = {
      id: 688, number: '688', date: '2026-12-14', dueDate: '2026-12-15',
      amount: 11000, type: 'Income', clientId: 69, ...state,
    } as unknown as Invoice;
    const onSubmit = vi.fn();
    render(<InvoiceModal open mode="edit" invoice={invoice} onClose={vi.fn()} onSubmit={onSubmit}
      submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} presentation="page" />);

    await screen.findByTitle('Печатный шаблон счета 688');
    const edit = screen.getByRole('button', { name: 'Редактировать счёт' }) as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    expect(screen.getByText(/Аннулированный счёт нельзя вернуть в работу сменой статуса/)).toBeTruthy();
    fireEvent.click(edit);
    expect(document.getElementById('invoice-edit-form')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('opens invoice preview without requesting financial data or enabling export', async () => {
    permissionState.value = {
      ...defaultRolePermissions,
      accounts: { ...defaultRolePermissions.accounts, canExport: false },
      payments: { ...defaultRolePermissions.payments, canView: false },
    };
    const invoice = {
      id: 689, number: '689', date: '2026-10-09', dueDate: '2026-10-10',
      amount: 11000, type: 'Income', status: 'Pending', clientId: 69,
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'усл.', price: 11000 }],
    } as unknown as Invoice;
    render(<InvoiceModal open mode="edit" invoice={invoice} onClose={vi.fn()}
      onSubmit={vi.fn()} submitting={false} clients={[]} responsibles={[]} presentation="page"
      lookupsLoading={false} relatedPayments={[]} />);

    await screen.findByTitle('Печатный шаблон счета 689');
    expect(apiService.getInvoicePreview).toHaveBeenCalledWith(689);
    expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled();
    expect(apiService.getClientBalance).not.toHaveBeenCalled();
    expect(apiService.getLegalEntityBalance).not.toHaveBeenCalled();
    expect(apiService.downloadInvoiceDocument).not.toHaveBeenCalled();
    for (const name of ['Скачать', 'Печать', 'Отправить', 'Я.Диск']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    const exportHelp = screen.getByText('Для печати и скачивания счёта нужно право «Экспорт» в разделе «Счета».');
    for (const name of ['Скачать', 'Печать']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-describedby')).toBe(exportHelp.id);
    }
  });

  beforeEach(() => {
    configureDocumentDeliveryTestApi('invoice', 0, 0, false);
    vi.mocked(apiService.getDocumentStatuses).mockReset().mockResolvedValue([]);
    vi.mocked(apiService.getInvoiceCreationCredit).mockReset().mockImplementation(async query => ({
      clientId: query.clientId, legalEntityId: query.legalEntityId, sellerCompanyId: null, balance: 0,
    }));
    vi.mocked(apiService.getNextInvoiceNumber).mockReset().mockImplementation(async (date) => ({
      year: Number(date?.slice(0, 4) || new Date().getFullYear()),
      nextNumber: '24',
      startNumber: 1,
      allocationStrategy: 'max-plus-one' as const,
    }));
    referenceHookSpy.mockClear(); referenceState.loading = false; referenceState.error = null;
    referenceLookupSpy.mockClear();
    referenceState.refresh.mockReset().mockResolvedValue(undefined); referenceState.capture.mockReset().mockImplementation(() => ({ isCurrent: () => true }));
    printAuthState.user = { id: 7, role: { id: 1 } };
    vi.mocked(apiService.getDocumentImagePrintDefaults).mockReset().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false });
    vi.mocked(apiService.prepareDocumentPrint).mockReset().mockResolvedValue(new Blob(['print copy'], { type: 'application/pdf' }));
    vi.mocked(apiService.uploadInvoiceDocumentToYandexDisk).mockReset().mockResolvedValue({ success: true, path: '/CRM/invoice.pdf' });
    vi.mocked(apiService.sendInvoiceByEmail).mockReset().mockResolvedValue({ sent: true, recipient: 'client@example.test', fileName: 'invoice.docx', format: 'word' });
    permissionState.value = null;
    vi.mocked(apiService.getInvoicePreview).mockClear();
    caseModalSubmitPayloadRef.current = {
      title: 'Case from invoice',
      description: 'Created from invoice',
      status: 'Open',
    };
    caseModalPropsSpy.mockReset();
    vi.mocked(apiService.sendInvoiceByEmail).mockReset().mockResolvedValue({ sent: true, recipient: 'client@example.test', fileName: 'invoice.docx', format: 'word' });
    confirmMock.mockReset();
    confirmMock.mockResolvedValue(true);
    promptMock.mockReset().mockResolvedValue('Причина изменения');
    installmentPlannerPlanRef.current = null;
    installmentPlannerPropsSpy.mockReset();
    contractModalSubmitPayloadRef.current = {
      number: 'CT-001',
      date: '2026-04-15',
      billingMode: 'Fixed',
      isOpenEnded: false,
      amount: 10_000,
      clients: [{ clientId: 1 }],
      actIds: [],
      invoiceIds: [],
      paymentIds: [],
    };
    invoiceUnitsMock.splice(0, invoiceUnitsMock.length);
    serviceCategoriesMock.splice(0, serviceCategoriesMock.length);
    servicesMock.splice(0, servicesMock.length);
    toastErrorMock.mockReset();
    toastSuccessMock.mockReset();
    storeInvoiceEditorDraftMock.mockReset();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'open', {
      configurable: true,
      value: vi.fn(() => {
        const doc = document.implementation.createHTMLDocument();
        const viewerPrint = vi.fn();
        const create = doc.createElement.bind(doc);
        vi.spyOn(doc, 'createElement').mockImplementation(name => {
          const element = create(name);
          if (name === 'iframe') Object.defineProperty(element, 'contentWindow', { value: { print: viewerPrint } });
          return element;
        });
        return {
          closed: false, location: { href: '' }, document: doc,
          close: vi.fn(), focus: vi.fn(), addEventListener: vi.fn(),
          print: vi.fn(() => { throw new Error('Only the PDF viewer should print'); }),
        };
      }),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:test'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    vi.mocked(apiService.getCases).mockReset();
    vi.mocked(apiService.getCases).mockResolvedValue([]);
    vi.mocked(apiService.getClientsV2).mockReset();
    vi.mocked(apiService.getClientsV2).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    vi.mocked(apiService.createCase).mockReset();
    vi.mocked(apiService.createAct).mockReset();
    vi.mocked(apiService.getContract).mockReset();
    vi.mocked(apiService.getLegalEntitiesPaged).mockReset();
    vi.mocked(apiService.getLegalEntitiesPaged).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    vi.mocked(apiService.getLegalEntities).mockReset();
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([]);
    vi.mocked(apiService.getClientBalance).mockReset();
    vi.mocked(apiService.getClientBalance).mockResolvedValue({ clientId: 1, balance: 0 });
    vi.mocked(apiService.getLegalEntityBalance).mockReset();
    vi.mocked(apiService.getLegalEntityBalance).mockResolvedValue({ clientId: null, legalEntityId: 1, balance: 0 });
    vi.mocked(apiService.getPayment).mockReset();
    vi.mocked(apiService.getMoneyOperationsPaged).mockReset();
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, summary: createEmptyMoneyOperationsSummary() });
    vi.mocked(apiService.updateInvoice).mockClear();
    vi.mocked(apiService.createInvoice).mockReset();
    vi.mocked(apiService.cancelInvoice).mockReset();
    vi.mocked(apiService.restoreInvoice).mockReset();
    vi.mocked(apiService.createClient).mockReset();
  });

  describe('invoice automatic number preview', () => {
    const propsFor = () => ({
      ...referenceProps(),
      defaultClientId: 1,
      clients: [createTestClient(1, 'Клиент предварительного номера')],
    });
    const numberField = () => screen.getByLabelText('Номер счёта') as HTMLInputElement;
    const dateField = (container: HTMLElement) => container.querySelector('input[type="date"]') as HTMLInputElement;
    const preview = (nextNumber: string, date: string) => ({
      year: Number(date.slice(0, 4)),
      nextNumber,
      startNumber: 1,
      allocationStrategy: 'max-plus-one' as const,
    });
    const exhausted = 'Годовая последовательность номеров счетов за 2091 год исчерпана.';
    const failure = () => new Error('HTTP 422 Unprocessable Entity - ' + JSON.stringify({ message: exhausted }));

    it('clears the previous automatic number and shows the current dated 422 before saving', async () => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      const props = propsFor();
      const view = render(<InvoiceModal {...props} />);
      await waitFor(() => expect(numberField().value).toBe('24'));
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);

      fireEvent.change(dateField(view.container), { target: { value: '2091-01-01' } });

      expect(numberField().value).toBe('');
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenLastCalledWith('2091-01-01'));
      await act(async () => pending.reject(failure()));
      expect(await screen.findByText(exhausted)).toBeTruthy();
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      expect(props.onSubmit).not.toHaveBeenCalled();
      expect(toastErrorMock).toHaveBeenCalledWith(exhausted, 'Проверьте данные счета');
    });

    it('retries the same date and accepts its new preview after a temporary failure', async () => {
      vi.mocked(apiService.getNextInvoiceNumber).mockRejectedValueOnce(new Error('Сервис подбора временно недоступен'));
      const view = render(<InvoiceModal {...propsFor()} />);
      expect(await screen.findByText('Сервис подбора временно недоступен')).toBeTruthy();
      const date = dateField(view.container).value;
      vi.mocked(apiService.getNextInvoiceNumber).mockResolvedValueOnce(preview('7', date));

      fireEvent.click(screen.getByRole('button', { name: 'Повторить подбор номера' }));

      await waitFor(() => expect(numberField().value).toBe('7'));
      expect(apiService.getNextInvoiceNumber).toHaveBeenLastCalledWith(date);
      expect(screen.queryByText('Сервис подбора временно недоступен')).toBeNull();
    });

    it('accepts a preview for the valid last calendar year', async () => {
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(numberField().value).toBe('24'));
      vi.mocked(apiService.getNextInvoiceNumber).mockResolvedValueOnce(preview('1', '9999-12-31'));

      fireEvent.change(dateField(view.container), { target: { value: '9999-12-31' } });

      await waitFor(() => expect(numberField().value).toBe('1'));
      expect(apiService.getNextInvoiceNumber).toHaveBeenLastCalledWith('9999-12-31');
      expect(screen.queryByRole('button', { name: 'Повторить подбор номера' })).toBeNull();
    });

    it.each(['success', 'error'] as const)('ignores a previous date preview %s after the current one succeeded', async (outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const previousDate = dateField(view.container).value;
      vi.mocked(apiService.getNextInvoiceNumber).mockResolvedValueOnce(preview('88', '2092-01-01'));
      fireEvent.change(dateField(view.container), { target: { value: '2092-01-01' } });
      await waitFor(() => expect(numberField().value).toBe('88'));

      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', previousDate));
        else pending.reject(failure());
      });

      expect(numberField().value).toBe('88');
      expect(screen.queryByText(exhausted)).toBeNull();
    });

    it.each(['success', 'error'] as const)('preserves manual input and its later date change after a preview %s', async (outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const date = dateField(view.container).value;
      fireEvent.change(numberField(), { target: { value: 'РУЧНОЙ-42' } });

      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', date));
        else pending.reject(failure());
      });
      fireEvent.change(dateField(view.container), { target: { value: '2091-01-01' } });

      expect(numberField().value).toBe('РУЧНОЙ-42');
      expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce();
      expect(screen.queryByText(exhausted)).toBeNull();
    });

    it.each([
      ['24', 'success'],
      ['24', 'error'],
      ['РУЧНОЙ-42', 'success'],
      ['РУЧНОЙ-42', 'error'],
    ] as const)('preserves restored create-draft number %s after a pending preview %s', async (restoredNumber, outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const resumeDraft: InvoiceEditorDraftState = {
        mode: 'create',
        presentation: 'modal',
        invoiceId: null,
        pageViewMode: false,
        form: {
          number: restoredNumber,
          date: '2031-06-15',
          dueDate: '2031-06-20',
          amount: '1000',
          type: 'Income',
          status: 'Pending',
          workflowStatus: 'Draft',
          clientId: '1',
          legalEntityId: '',
          expenseClientId: '',
          expenseLegalEntityId: '',
          contractId: '',
          clientCaseReference: 'Сохранённый комментарий',
          description: 'Черновик нового счёта',
          isNotForAccounting: false,
          actReference: '',
          paidDate: '',
          responsibleIds: ['7'],
        },
        lineItems: [{
          id: 'restored-row',
          name: 'Услуга из черновика',
          quantity: '1',
          unit: 'усл.',
          price: '1000',
          serviceCategoryId: '',
          serviceId: '',
        }],
        selectedActs: [],
        selectedClientCaseIds: [],
        installmentPlan: null,
      };

      const view = render(<InvoiceModal {...propsFor()} resumeDraft={resumeDraft} />);

      await waitFor(() => expect(numberField().value).toBe(restoredNumber));
      expect(dateField(view.container).value).toBe('2031-06-15');
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const requestedDate = vi.mocked(apiService.getNextInvoiceNumber).mock.calls[0][0]!;
      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', requestedDate));
        else pending.reject(failure());
      });
      expect(numberField().value).toBe(restoredNumber);

      fireEvent.change(dateField(view.container), { target: { value: '2032-01-01' } });

      expect(dateField(view.container).value).toBe('2032-01-01');
      expect(numberField().value).toBe(restoredNumber);
      expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce();
      expect(screen.queryByText(exhausted)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Повторить подбор номера' })).toBeNull();
      expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it.each(['success', 'error'] as const)('discards a previous login preview %s before auth context rerenders', async (outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const date = dateField(view.container).value;
      baseAuthSession.replace();

      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', date));
        else pending.reject(failure());
      });

      expect(numberField().value).toBe('');
      expect(screen.queryByText(exhausted)).toBeNull();
      expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it.each(['actor', 'role', 'permission'] as const)('discards a response after the editor %s changed', async (change) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise)
        .mockImplementation(async (date) => preview('88', date!));
      const props = propsFor();
      const view = render(<InvoiceModal {...props} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const date = dateField(view.container).value;
      if (change === 'actor') printAuthState.user = { id: 8, role: { id: 1 } };
      if (change === 'role') printAuthState.user = { id: 7, role: { id: 8 } };
      if (change === 'permission') {
        permissionState.value = structuredClone(defaultRolePermissions);
        permissionState.value.accounts.canCreate = false;
      }
      view.rerender(<InvoiceModal {...props} />);
      if (change !== 'permission') await waitFor(() => expect(numberField().value).toBe('88'));

      await act(async () => {
        if (change === 'role') pending.reject(failure());
        else pending.resolve(preview('999', date));
      });

      expect(numberField().value).toBe(change === 'permission' ? '' : '88');
      expect(screen.queryByText(exhausted)).toBeNull();
    });

    it.each(['success', 'error'] as const)('discards a preview %s after unmount', async (outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const date = dateField(view.container).value;
      view.unmount();

      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', date));
        else pending.reject(failure());
      });

      expect(screen.queryByLabelText('Номер счёта')).toBeNull();
      expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it.each(['success', 'error'] as const)('preserves an existing invoice after an old create preview %s', async (outcome) => {
      const pending = createDeferred<Awaited<ReturnType<typeof apiService.getNextInvoiceNumber>>>();
      vi.mocked(apiService.getNextInvoiceNumber).mockReturnValueOnce(pending.promise);
      const view = render(<InvoiceModal {...propsFor()} />);
      await waitFor(() => expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce());
      const date = dateField(view.container).value;
      view.rerender(<InvoiceModal {...paymentReadProps()} />);
      await waitFor(() => expect(numberField().value).toBe('СЧ-91'));

      await act(async () => {
        if (outcome === 'success') pending.resolve(preview('999', date));
        else pending.reject(failure());
      });
      fireEvent.change(dateField(view.container), { target: { value: '2091-01-01' } });

      expect(numberField().value).toBe('СЧ-91');
      expect(apiService.getNextInvoiceNumber).toHaveBeenCalledOnce();
      expect(screen.queryByText(exhausted)).toBeNull();
    });
  });

  it('uses the profile time zone for a new invoice default date near midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T22:30:00.000Z'));

    try {
      const { container } = render(
        <InvoiceModal
          open
          mode="create"
          invoice={null}
          onClose={vi.fn()}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
          submitting={false}
          clients={[]}
          responsibles={[]}
          lookupsLoading={false}
          relatedPayments={[]}
        />,
      );

      const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement | null;
      expect(dateInput?.value).toBe('2026-06-05');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps invoice cancellation in the dedicated action instead of status selectors', () => {
    const { container } = render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    expect(container.querySelectorAll('option[value="Cancelled"]')).toHaveLength(0);
    expect(screen.getByText(/Для аннулирования используйте действие «Отмена счёта»/)).toBeTruthy();
  });

  it('shows the selected seller’s available balance in the new invoice form', async () => {
    vi.mocked(apiService.getInvoiceCreationCredit).mockResolvedValue({ clientId: 69, sellerCompanyId: 41, balance: 7_100 });

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(69, 'Клиент с авансом')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
        defaultClientId={69}
        defaultType="Income"
      />,
    );

    expect(await screen.findByText(/Доступная переплата у продавца счёта/)).toBeTruthy();
    expect(apiService.getInvoiceCreationCredit).toHaveBeenCalledWith(
      { clientId: 69, legalEntityId: null, sellerCompanyId: null, sellerBranchId: null }, expect.any(AbortSignal),
    );
    expect(apiService.getClientBalance).not.toHaveBeenCalled();
  });

  const savedLinks = (id: number): InvoiceDocumentLinksDto => ({
    invoice: { id, kind: 'invoice', number: `СЧ-${id}`, handling: 'draft', contractIds: [77] },
    acts: [{ id: 120, kind: 'act', number: 'А-120', handling: 'correction', contractIds: [78] }],
    payments: [{ id: 410, kind: 'payment', number: null, handling: 'review', contractIds: [] }],
    contracts: { 77: 'Д-77', 78: 'Д-78' },
    truncated: false,
  });

  it('loads saved document links on demand, retries safely and never submits the invoice', async () => {
    const props = paymentReadProps();
    const read = vi.mocked(apiService.getInvoiceDocumentLinks).mockRejectedValueOnce(new Error('private error'))
      .mockResolvedValueOnce({ ...savedLinks(91), truncated: true });
    render(<InvoiceModal {...props} />);
    expect(read).not.toHaveBeenCalled();
    const toggle = screen.getByRole('button', { name: 'Связанные документы' });
    fireEvent.click(toggle);
    expect(await screen.findByText('Не удалось загрузить связи счёта.')).toBeTruthy();
    expect(screen.queryByText('private error')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('Акт № А-120')).toBeTruthy();
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByText('В документе указан другой договор')).toBeTruthy();
    expect(screen.getByText('Только корректировка')).toBeTruthy();
    expect(screen.getByText('Платёж #410')).toBeTruthy();
    expect(screen.getByText(/Показана часть связей/)).toBeTruthy();
    expect(read).toHaveBeenCalledWith(91, expect.any(AbortSignal));
    fireEvent.click(toggle);
    expect(screen.queryByText('Акт № А-120')).toBeNull();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it('ignores stale document links and never displays a response for another invoice', async () => {
    const props = paymentReadProps();
    const old = createDeferred<InvoiceDocumentLinksDto>();
    const read = vi.mocked(apiService.getInvoiceDocumentLinks).mockReturnValueOnce(old.promise).mockResolvedValueOnce(savedLinks(91));
    const view = render(<InvoiceModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Связанные документы' }));
    const signal = read.mock.calls.at(-1)![1];
    view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, number: 'СЧ-92' }} />);
    expect(signal.aborted).toBe(true);
    await act(async () => { old.resolve(savedLinks(91)); });
    expect(screen.queryByText('Акт № А-120')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Связанные документы' }));
    expect(await screen.findByText('Не удалось загрузить связи счёта.')).toBeTruthy();
    expect(screen.queryByText('Акт № А-120')).toBeNull();
  });

  it('shows service review in the saved invoice only with edit access to the acts', async () => {
    const props = paymentReadProps();
    permissionState.value = {
      ...defaultRolePermissions,
      accounts: { ...defaultRolePermissions.accounts, canEdit: true, canView: true },
      acts: { ...defaultRolePermissions.acts, canEdit: true, canView: true },
    };
    const item = { name: 'Разбор', quantity: 2, price: 500, unit: 'шт', id: 71, sourceKey: 'db:71' };
    const invoice: Invoice = {
      ...props.invoice, type: 'Income', lineItems: [item],
      acts: [{ id: 121, number: 'А-121', status: 'Created', date: '2026-11-03', amount: 1000,
        lineItems: [{ ...item, invoiceLineItemId: item.id }] }],
    };
    const read = vi.mocked(apiService.getServiceChange).mockResolvedValue({
      invoicePaymentId: 91, lineId: 71, sourceVersion: 'test', name: 'Разбор', quantity: 2, price: 500, unit: 'шт',
      vatRate: null, serviceId: null, eligible: true, request: null, allocations: [{ actId: 121, number: 'А-121', quantity: 2 }],
    });
    const view = render(<InvoiceModal {...props} invoice={invoice} presentation="page" />);
    const title = 'Замена услуги в счёте и актах';
    fireEvent.click(await screen.findByText(title));
    expect(read).not.toHaveBeenCalled();
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Позиция счёта"]')!;
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.change(select, { target: { value: '71' } });
    expect(await screen.findByText('Акт № А-121 · 2 шт')).toBeTruthy();
    expect(read).toHaveBeenCalledWith(91, 71, expect.any(AbortSignal));
    permissionState.value = { ...permissionState.value, acts: { ...permissionState.value.acts, canEdit: false } };
    view.rerender(<InvoiceModal {...props} invoice={invoice} presentation="page" />);
    expect(screen.queryByText(title)).toBeNull();
    expect(screen.queryByText('Акт № А-121 · 2 шт')).toBeNull();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it.each(['visible', 'hidden', 'mismatched key', 'missing id'] as const)(
    'compares affected act lines using saved identities only, %s', async access => {
      const props = paymentReadProps();
      permissionState.value = {
        ...defaultRolePermissions, acts: { ...defaultRolePermissions.acts, canView: access !== 'hidden' },
      };
      const row = { name: 'Повторяющаяся услуга', serviceId: null, quantity: 2, price: 250, unit: 'час' };
      const invoice: Invoice = {
        ...props.invoice, type: 'Income',
        lineItems: [71, 72].map(id => ({ ...row, id, sourceKey: `db:${id}` })),
        acts: [71, 72].map(id => ({
          id, number: `А-${id}`, status: 'Created', date: '2026-11-03', amount: 250, countsTowardInvoice: id !== 72,
          lineItems: [{
            ...row, invoiceLineItemId: access === 'missing id' ? null : id, quantity: 1,
            sourceKey: access === 'mismatched key' ? 'db:88' : `db:${id}`,
          }],
        })),
      };
      render(<InvoiceModal {...props} invoice={invoice} />);
      const quantities = await screen.findAllByLabelText('Количество');
      expect(quantities).toHaveLength(2);
      expect(screen.queryByText('Изменения затрагивают услуги в актах')).toBeNull();
      fireEvent.change(quantities[1], { target: { value: '3' } });
      if (access === 'visible') {
        const title = await screen.findByText('Изменения затрагивают услуги в актах');
        const notice = within(title.parentElement!);
        expect(notice.getByText(/Акт № А-72 · Повторяющаяся услуга · 1 час/)).toBeTruthy();
        expect(notice.queryByText(/Акт № А-71/)).toBeNull();
        expect(notice.getByText(/не учитывается в остатке/)).toBeTruthy();
        fireEvent.change(quantities[1], { target: { value: '2' } });
      }
      expect(screen.queryByText('Изменения затрагивают услуги в актах')).toBeNull();
      expect(props.onSubmit).not.toHaveBeenCalled();
    },
  );

  it('does not adopt the first of two same-name services within a selected category', async () => {
    const props = paymentReadProps();
    seedReferenceServices();
    servicesMock.push({ ...servicesMock[0], id: 2, defaultPrice: 1234 });
    render(<InvoiceModal {...props} invoice={{ ...props.invoice, type: 'Income', lineItems: [
      { id: 44, name: 'Услуга из каталога', serviceId: null, quantity: 1, price: 1000, unit: 'час' },
    ] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Наименование услуги' }));
    act(() => referenceLookupSpy.mock.lastCall![0].onFilterChange('1'));
    act(() => referenceLookupSpy.mock.lastCall![0].onClose());
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
    const [row] = (props.onSubmit.mock.lastCall![0] as InvoiceInput).lineItems!;
    expect(row.serviceId ?? null).toBeNull();
    expect(row).toMatchObject({ price: 1000, unit: 'час', quantity: 1 });
  });

  it.each([false, true])('keeps the saved custom service unlinked unless explicitly selected, selected=%s', async selected => {
    const props = paymentReadProps();
    seedReferenceServices();
    render(<InvoiceModal {...props} invoice={{
      ...props.invoice, type: 'Income', lineItems: [{
        id: 701, sourceKey: 'db:701', name: 'Услуга из каталога', serviceId: null, quantity: 1, price: 1000, unit: 'час',
      }],
    }} />);
    const title = await screen.findByRole('button', { name: 'Наименование услуги' });
    await waitFor(() => expect(title.textContent).toContain('Услуга из каталога'));
    if (selected) {
      fireEvent.click(title);
      act(() => referenceLookupSpy.mock.lastCall![0].onSelect('1'));
    }
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
    const [item] = (props.onSubmit.mock.lastCall![0] as InvoiceInput).lineItems!;
    expect(item.serviceId ?? null).toBe(selected ? 1 : null);
    expect(item.price).toBe(selected ? 9999 : 1000);
    expect(item.unit).toBe(selected ? 'усл.' : 'час');
  });

  it.each(['failed', 'incomplete'] as const)('preserves an existing invoice contract when the list is %s', async (state) => {
    const props = paymentReadProps();
    if (state === 'failed') vi.mocked(apiService.getContracts).mockRejectedValueOnce(new Error('Список недоступен'));
    else vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([
      { id: 78, number: 'CT-078', title: 'Другой договор', date: '2026-04-17' } as Contract,
    ]));
    render(<InvoiceModal {...props} invoice={{ ...props.invoice, type: 'Income', contractId: 77 }} />);

    if (state === 'failed') await screen.findByText('Список недоступен');
    else await waitFor(() => expect(getContractSelect().textContent).toContain('CT-078'));
    const select = getContractSelect();
    expect(select.value).toBe('77');
    expect(select.selectedOptions[0].textContent).toContain('Договор');
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ contractId: 77 })));
  });

  it.each(['', '78'])('respects an explicit contract choice "%s" after a partial lookup', async (value) => {
    const props = paymentReadProps();
    vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([
      { id: 78, number: 'CT-078', date: '2026-04-17' } as Contract,
    ], 201));
    render(<InvoiceModal {...props} invoice={{ ...props.invoice, type: 'Income', contractId: 77 }} />);

    await screen.findByText('Договора нет в списке. Текущая связь сохранится.');
    fireEvent.change(getContractSelect(), { target: { value } });
    expect(getContractSelect().value).toBe(value);
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ contractId: value ? 78 : undefined })));
  });

  it('keeps the linked contract selected after invoice data is reopened and contracts finish loading', async () => {
    const deferredContracts = createDeferred<PagedResult<Contract>>();
    vi.mocked(apiService.getContracts).mockImplementationOnce(async () => deferredContracts.promise);

    const invoice = {
      id: 700,
      invoiceEntityId: 700,
      number: '700',
      date: '2026-04-15',
      dueDate: '2026-04-20',
      amount: 15000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      contractId: 77,
      lineItems: [{ name: 'Услуга', quantity: 1, unit: 'шт', price: 15000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    deferredContracts.resolve(createPagedResult([
      { id: 77, number: 'CT-077', title: 'Обслуживание', date: '2026-04-15' } as Contract,
    ]));

    await waitFor(() => {
      expect(getContractSelect().value).toBe('77');
    });
  });

  it('selects a legal entity directly and sends it as the invoice counterparty', async () => {
    const legalEntity: LegalEntitySummary = {
      id: 55,
      shortName: 'ООО Ромашка',
      fullName: 'Общество с ограниченной ответственностью Ромашка',
      inn: '7701000000',
      kpp: '770101001',
      ogrn: null,
      address: 'Москва',
      phone: '+7 999 000-00-00',
      email: 'info@romashka.test',
      clientsCount: 0,
      createdAt: '2026-04-15T00:00:00Z',
      clients: [],
    } as LegalEntitySummary;
    const onClientCreated = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([legalEntity]);
    vi.mocked(apiService.getLegalEntitiesPaged).mockResolvedValue(createPagedResult([legalEntity]));

    const invoice = {
      id: 701,
      invoiceEntityId: 701,
      number: '701',
      date: '2026-04-15',
      contractId: 77,
      amount: 15000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Услуга', quantity: 1, unit: 'шт', price: 15000 }],
    } as unknown as Invoice;
    vi.mocked(apiService.getLegalEntitiesPaged).mockResolvedValueOnce({
      items: [legalEntity],
      total: 1,
      page: 1,
      pageSize: 25,
    });

    const { container } = render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Старый клиент')]}
        legalEntities={[legalEntity]}
        onClientCreated={onClientCreated}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /открыть выбор: клиент/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
    await selectPickerOption('ООО Ромашка');

    await waitFor(() => {
      expect(apiService.createClient).not.toHaveBeenCalled();
    });
    expect(onClientCreated).not.toHaveBeenCalled();

    const form = container.querySelector('form');
    expect(form).toBeTruthy();
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ clientId: null, legalEntityId: 55, contractId: undefined }));
    });
  });

  it('does not select a newly created contract in another invoice after navigation', async () => {
    const props = paymentReadProps();
    const pending = createDeferred<Contract>();
    vi.mocked(apiService.createContract).mockReturnValueOnce(pending.promise);
    const view = render(<InvoiceModal {...props} />);
    fireEvent.click(getAddContractButton());
    fireEvent.click(await screen.findByRole('button', { name: 'submit-contract' }));
    await waitFor(() => expect(apiService.createContract).toHaveBeenCalled());
    view.rerender(<InvoiceModal {...props} invoice={{ ...props.invoice, id: 92, number: 'СЧ-92', contractId: 78 }} />);
    await waitFor(() => expect(getContractSelect().value).toBe('78'));
    await act(async () => { pending.resolve({ id: 77, number: 'CT-077' } as Contract); });
    expect(getContractSelect().value).toBe('78');
    expect(getContractSelect().textContent).not.toContain('CT-077');
  });

  it('preserves a contract created from the invoice even when an older contracts request resolves afterwards', async () => {
    const deferredContracts = createDeferred<PagedResult<Contract>>();
    vi.mocked(apiService.getContracts).mockImplementationOnce(async () => deferredContracts.promise);
    vi.mocked(apiService.createContract).mockResolvedValue({
      id: 91,
      number: 'CT-091',
      title: 'Новый договор',
      date: '2026-04-15',
      billingMode: 'Fixed',
      isOpenEnded: false,
      amount: 10000,
      createdAt: '2026-04-15T10:00:00Z',
      invoiceAmountTotal: 0,
      actAmountTotal: 0,
      paymentAmountTotal: 0,
      clients: [{ id: 1, name: 'Тестовый клиент' }],
      actIds: [],
      invoiceIds: [],
      paymentIds: [],
    } as Contract);

    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        defaultClientId={1}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(getAddContractButton());
    fireEvent.click(await screen.findByRole('button', { name: 'submit-contract' }));

    await waitFor(() => {
      expect(getContractSelect().value).toBe('91');
    });

    deferredContracts.resolve(createPagedResult<Contract>([]));

    await waitFor(() => {
      expect(getContractSelect().value).toBe('91');
    });

    fireEvent.change(screen.getByLabelText('Номер счёта'), { target: { value: 'INV-091' } });
    const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ contractId: 91 }));
    });
  });

  it('renders related payments even when the current invoice record is the only operation available', async () => {
    const invoice = {
      id: 528,
      invoiceEntityId: 24,
      number: '24',
      date: '2026-04-02',
      dueDate: '2026-04-03',
      amount: 10000,
      type: 'Income',
      status: 'Completed',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 10000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 528,
      invoiceId: 24,
      amount: 10000,
      date: '2026-04-02',
      plannedDate: '2025-11-24',
      paidDate: '2026-04-03',
      type: 'Income',
      status: 'Completed',
      description: 'Оплата по счету №24',
      account: '24',
      accountDate: '2026-04-02',
      systemNotes: 'Зачтено с баланса клиента: 750,00',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[relatedPayment]}
      />,
    );

    await screen.findByText('Оплата по счету №24');
    expect(screen.queryByText('Связанные платежи пока не добавлены.')).toBeNull();
    expect(screen.getByText('Зачтено с баланса: 750 ₽')).toBeTruthy();
    expect(screen.getByText('Ожидаемая дата: 02.04.2026')).toBeTruthy();
    expect(screen.queryByText('Ожидаемая дата: 24.11.2025')).toBeNull();
    expect(screen.getByText('Фактическая дата: 03.04.2026')).toBeTruthy();
    expect(screen.getAllByText(/₽/).length).toBeGreaterThan(0);
  });

  it('renders sibling operations for the same invoice together', async () => {
    const invoice = {
      id: 529,
      invoiceEntityId: 25,
      number: '25',
      date: '2026-04-02',
      dueDate: '2026-04-03',
      amount: 15000,
      type: 'Income',
      status: 'Completed',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 15000 }],
    } as unknown as Invoice;

    const representativePayment = {
      id: 529,
      invoiceId: 25,
      amount: 10000,
      date: '2026-04-02',
      paidDate: '2026-04-03',
      type: 'Income',
      status: 'Completed',
      description: 'Первая оплата по счету №25',
      account: '25',
      accountDate: '2026-04-02',
    } as unknown as Payment;

    const siblingPayment = {
      id: 530,
      invoiceId: 25,
      amount: 5000,
      date: '2026-04-04',
      paidDate: '2026-04-05',
      type: 'Income',
      status: 'Completed',
      description: 'Доплата по счету №25',
      account: '25',
      accountDate: '2026-04-02',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[representativePayment, siblingPayment]}
      />,
    );

    await screen.findByText('Первая оплата по счету №25');
    expect(screen.getByText('Доплата по счету №25')).toBeTruthy();
    expect(screen.getAllByText(/₽/).length).toBeGreaterThan(1);
  });

  it('keeps the posted reversal balance when the original installment rows are still present', async () => {
    const invoice: Invoice = {
      id: 531, invoiceEntityId: 31, number: '31', date: '2026-04-02', amount: 100000, type: 'Income',
      status: 'Processing', isPaid: false, paidAmount: 40000, outstandingAmount: 0,
      createdAt: '2026-04-02T00:00:00Z',
      accrualReversal: {
        id: 'synthetic-posting', effectiveDate: '2026-05-06', adjustment: -60000, accruedBefore: 100000, adjustedAccrual: 40000,
      },
    };
    const relatedPayments = [{
      id: 532, invoiceId: 31, documentKind: 'Payment', amount: 100000, paidAmount: 40000, outstandingAmount: 60000,
      date: '2026-04-02', status: 'Processing', type: 'Income',
    }] as Payment[];
    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={relatedPayments}
      />,
    );

    expect((await screen.findByTestId('invoice-page-debt-amount')).textContent).toMatch(/^0\s*₽$/);
    expect(screen.getByTestId('invoice-page-paid-amount').textContent).toMatch(/40\s000\s*₽/);
    expect(screen.getByTestId('invoice-page-status-badge').textContent).toContain('Закрыт сторно');
  });

  it('asks how to reconcile payments before saving an invoice amount mismatch', async () => {
    const invoice = {
      id: 531,
      invoiceEntityId: 31,
      number: '31',
      date: '2026-04-02',
      dueDate: '2026-04-03',
      amount: 45000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 45000 }],
    } as unknown as Invoice;

    const relatedPayments = [
      {
        id: 532,
        invoiceId: 31,
        amount: 15000,
        outstandingAmount: 15000,
        date: '2026-04-10',
        plannedDate: '2026-04-10',
        type: 'Income',
        status: 'Pending',
        description: 'Первый платеж по счету №31',
        account: '31',
        accountDate: '2026-04-02',
      },
      {
        id: 533,
        invoiceId: 31,
        amount: 15000,
        outstandingAmount: 15000,
        date: '2026-05-10',
        plannedDate: '2026-05-10',
        type: 'Income',
        status: 'Pending',
        description: 'Второй платеж по счету №31',
        account: '31',
        accountDate: '2026-04-02',
      },
    ] as unknown as Payment[];
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    const { container } = render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={relatedPayments}
      />,
    );

    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    expect(await screen.findByText('Сверка суммы счета и платежей')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить только счет' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: 45000 }));
    });
  });

  it('loads and renders linked money operations for the invoice', async () => {
    const invoice = {
      id: 540,
      invoiceEntityId: 33,
      number: '33',
      date: '2026-04-29',
      dueDate: '2026-04-30',
      amount: 25000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 25000 }],
    } as unknown as Invoice;

    const linkedOperation = {
      id: 9001,
      source: 'Bank',
      direction: 'Income',
      accountingType: 'Fact',
      accountName: 'ОСНОВНОЙ Банк',
      counterpartyName: 'Ахмедова Айтан Рафик Кызы',
      amount: 25000,
      currency: 'RUB',
      date: '2026-04-29',
      isAdvancePayment: false,
      purpose: 'Оплата по счёту №33',
      linkedInvoiceId: 33,
      linkedInvoiceNumber: '33',
      matchStatus: 'Matched',
      createdAt: '2026-04-29T10:00:00Z',
    } as MoneyOperation;

    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValueOnce({
      items: [linkedOperation],
      total: 1,
      page: 1,
      pageSize: 20,
      summary: createEmptyMoneyOperationsSummary(),
    });

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    await screen.findByText('Движения денег');

    await waitFor(() => {
      expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledWith({ linkedInvoiceId: 33, page: 1, pageSize: 20 }, { signal: expect.any(AbortSignal), cache: 'no-store', expectedStatus: 200 });
    });

    expect(await screen.findByText('Оплата по счёту №33')).toBeTruthy();
    expect(screen.getByText('Банк')).toBeTruthy();
    expect(screen.getByText('Сверено')).toBeTruthy();
    expect(screen.getByText('ОСНОВНОЙ Банк')).toBeTruthy();
  });

  it('hides the money operations section when there are no linked operations', async () => {
    const invoice = {
      id: 1850,
      invoiceEntityId: 1850,
      number: '52',
      date: '2026-05-03',
      dueDate: '2026-05-15',
      amount: 37000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Анализ документов', quantity: 1, unit: 'усл.ед.', price: 37000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      summary: createEmptyMoneyOperationsSummary(),
    });

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    await waitFor(() => {
      expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledWith({ linkedInvoiceId: 1850, page: 1, pageSize: 20 }, { signal: expect.any(AbortSignal), cache: 'no-store', expectedStatus: 200 });
    });

    await waitFor(() => {
      expect(screen.queryByText('Движения денег')).toBeNull();
    });
    expect(screen.queryByText('Связанные движения денег пока не найдены.')).toBeNull();
  });

  it('shows a recoverable money operations error when linked operations fail to load', async () => {
    const invoice = {
      id: 1849,
      invoiceEntityId: 1849,
      number: '51',
      date: '2026-05-03',
      dueDate: '2026-05-15',
      amount: 37000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Анализ документов', quantity: 1, unit: 'усл.ед.', price: 37000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.getMoneyOperationsPaged).mockRejectedValueOnce(new Error('Failed to fetch'));

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    await waitFor(() => {
      expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledWith({ linkedInvoiceId: 1849, page: 1, pageSize: 20 }, { signal: expect.any(AbortSignal), cache: 'no-store', expectedStatus: 200 });
    });

    await waitFor(() => {
      expect(screen.getByText('Движения денег')).toBeTruthy();
    });
    expect(screen.getByText('Не удалось загрузить движения денег по счёту. Повторите загрузку.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Повторить загрузку движений денег' })).toBeTruthy();
  });

  it.each([false, true])('checks the linked payment snapshot before replacing the schedule (receipt changed: %s)', async changed => {
    const props = paymentReadProps();
    const plan: InstallmentPlanInput = {
      total: 1000, downPayment: 0, annualRate: 0, months: 1, startDate: '2026-11-05', toPay: 1000, overpay: 0,
      items: [{ sequence: 1, date: '2026-11-05', principal: 1000, interest: 0, payment: 1000, balance: 0 }],
    };
    const payment = {
      id: 701, invoiceId: 910, amount: 1000, date: '2026-11-05T00:00:00', plannedDate: '2026-11-05T00:00:00',
      type: 'Expense', status: 'Processing', isPaid: false, paidAmount: 100.05, lastPaymentDate: '2026-11-03T00:00:00',
      description: 'Взнос', documentKind: 'Payment', notes: 'Служебный текст',
      systemNotes: '[pp:installment-payment] ' + JSON.stringify({ ...plan, sequence: 1, item: plan.items[0] }),
    } as Payment;
    const editor = (row: Payment) => <InvoiceModal {...props} relatedPayments={[
      { ...row, id: 91, documentKind: 'Invoice', systemNotes: '' }, row, { ...row, id: 702, invoiceId: 911 },
    ]} />;
    installmentPlannerPlanRef.current = plan;
    vi.mocked(apiService.updateInvoice).mockResolvedValue(props.invoice);
    const view = render(editor(payment));
    fireEvent.click(await screen.findByText('Изменить рассрочку', { selector: 'button' }));
    const apply = await screen.findByRole('button', { name: 'apply-installment-plan' });
    if (changed) view.rerender(editor({ ...payment, paidAmount: 100.06 }));
    fireEvent.click(apply);
    if (changed) {
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringContaining('График изменился')));
      expect(apiService.updateInvoice).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(apiService.updateInvoice).toHaveBeenCalledOnce());
      expect(vi.mocked(apiService.updateInvoice).mock.calls[0][1].expectedInstallmentPayments).toEqual([{
        id: 701, date: '2026-11-05', plannedDate: '2026-11-05', amount: 1000, paidAmount: 100.05,
        status: 'Processing', isPaid: false, paidDate: null, lastPaymentDate: '2026-11-03',
      }]);
    }
  });

  it('opens calendar-edited installments for the exact invoice without adjusting its price or other payments', async () => {
    const invoice = {
      id: 535, invoiceEntityId: 35, number: '35', date: '2026-05-10', dueDate: '2026-05-30',
      amount: 21500, type: 'Income', status: 'Pending', clientId: 1,
      lineItems: [{ name: 'Услуги', quantity: 1, unit: 'шт', price: 21500 }],
    } as Invoice;
    const rows = [1, 2].map(sequence => {
      const date = sequence === 1 ? '2026-05-15' : '2026-05-30';
      return {
        id: 630 + sequence, invoiceId: 35, amount: sequence === 1 ? 11500 : 9999, date,
        plannedDate: date, type: 'Income', documentKind: 'Payment', status: 'Pending', clientId: 1,
        description: 'Рассрочка', account: '35', accountDate: '2026-05-10',
        systemNotes: '[pp:installment-payment] ' + JSON.stringify({
          sequence, total: 21500, toPay: 21500, months: 2, isManual: true, startDate: '2026-05-15',
          item: { sequence, date, principal: 10750, interest: 0, payment: 10750, balance: sequence === 1 ? 10750 : 0 },
        }),
      } as Payment;
    });
    const onSubmit = vi.fn();
    const editor = (relatedPayments: Payment[]) => <InvoiceModal open mode="edit" invoice={invoice}
      onClose={vi.fn()} onSubmit={onSubmit} submitting={false} clients={[createTestClient(1, 'Клиент')]}
      responsibles={[]} lookupsLoading={false} relatedPayments={relatedPayments} />;
    const view = render(editor([...rows, { ...rows[0], id: 650, invoiceId: 36, amount: 500 }]));

    expect(await screen.findByText(/По графику.*Проверьте платежи/)).toBeTruthy();
    fireEvent.click(screen.getByText('Изменить рассрочку', { selector: 'button' }));
    await screen.findByRole('button', { name: 'apply-installment-plan' });
    expect(installmentPlannerPropsSpy.mock.lastCall![0]).toMatchObject({
      initialTotal: 21500,
      initialPlan: {
        total: 21500, toPay: 21500, isManual: true,
        items: [{ payment: 11500, balance: 10000 }, { payment: 9999, balance: 1 }],
      },
    });
    installmentPlannerPlanRef.current = installmentPlannerPropsSpy.mock.lastCall![0].initialPlan;
    view.rerender(editor([rows[0], { ...rows[1], amount: 10000 }]));
    fireEvent.click(screen.getByRole('button', { name: 'apply-installment-plan' }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringContaining('График изменился')));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(apiService.updateInvoice).not.toHaveBeenCalled();
  });

  it('restores installment summary and badges from related installment payments', async () => {
    const invoice = {
      id: 530,
      invoiceEntityId: 26,
      number: '26',
      date: '2026-05-10',
      dueDate: '2026-05-10',
      amount: 10000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Рассрочка по счету', quantity: 1, unit: 'шт', price: 10000 }],
    } as unknown as Invoice;

    const firstInstallment = {
      id: 601,
      invoiceId: 26,
      amount: 5600,
      date: '2026-05-10',
      plannedDate: '2026-05-10',
      type: 'Income',
      status: 'Pending',
      description: 'Рассрочка по счету №26 · платеж 1/2',
      account: '26',
      accountDate: '2026-05-10',
      systemNotes:
        '[pp:installment-payment] {"sequence":1,"total":10000,"downPayment":0,"annualRate":0,"months":2,"startDate":"2026-05-10","roundingMode":"none","roundingStep":null,"toPay":11200,"overpay":1200,"loanAmount":10000,"baseMonthlyPayment":5600,"roundedMonthlyPayment":5600,"item":{"sequence":1,"date":"2026-05-10","principal":5000,"interest":600,"payment":5600,"balance":5000}}',
    } as unknown as Payment;

    const secondInstallment = {
      id: 602,
      invoiceId: 26,
      amount: 5600,
      date: '2026-06-10',
      plannedDate: '2026-06-10',
      type: 'Income',
      status: 'Pending',
      description: 'Рассрочка по счету №26 · платеж 2/2',
      account: '26',
      accountDate: '2026-05-10',
      systemNotes:
        '[pp:installment-payment] {"sequence":2,"total":10000,"downPayment":0,"annualRate":0,"months":2,"startDate":"2026-05-10","roundingMode":"none","roundingStep":null,"toPay":11200,"overpay":1200,"loanAmount":10000,"baseMonthlyPayment":5600,"roundedMonthlyPayment":5600,"item":{"sequence":2,"date":"2026-06-10","principal":5000,"interest":600,"payment":5600,"balance":0}}',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[firstInstallment, secondInstallment]}
      />,
    );

    await screen.findByText((content) => content.includes('26') && content.includes('1/2'));
    expect(screen.getAllByText(/1\/2/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2\/2/).length).toBeGreaterThan(0);
    expect(screen.getByText('Ожидаемая дата: 10.05.2026')).toBeTruthy();
    expect(screen.queryByText('Фактическая дата: —')).toBeNull();
    expect(screen.getAllByText(/11\s*200/).length).toBeGreaterThan(0);
  });

  it('cancels only unpaid installment payments from the cancellation modal without browser prompts', async () => {
    const invoice = {
      id: 1844,
      invoiceEntityId: 49,
      number: '49',
      date: '2026-04-29',
      dueDate: '2026-06-29',
      amount: 12000,
      paidAmount: 6000,
      outstandingAmount: 6000,
      type: 'Income',
      status: 'Processing',
      workflowStatus: 'PartiallyPaid',
      clientId: 1,
      createdAt: '2026-04-29T00:00:00Z',
      lineItems: [{ name: 'Рассрочка', quantity: 1, unit: 'шт', price: 12000 }],
    } as unknown as Invoice;

    const paidInstallment = {
      id: 701,
      invoiceId: 49,
      amount: 6000,
      paidAmount: 6000,
      outstandingAmount: 0,
      date: '2026-05-29',
      plannedDate: '2026-05-29',
      paidDate: '2026-05-29',
      lastPaymentDate: '2026-05-29',
      type: 'Income',
      status: 'Completed',
      isPaid: true,
      description: 'Рассрочка по счету №49 · платеж 1/2',
      account: '49',
      accountDate: '2026-04-29',
      systemNotes: '[pp:installment-payment] {"sequence":1,"total":12000,"item":{"sequence":1}}',
    } as unknown as Payment;

    const unpaidInstallment = {
      id: 702,
      invoiceId: 49,
      amount: 6000,
      paidAmount: 0,
      outstandingAmount: 6000,
      date: '2026-06-29',
      plannedDate: '2026-06-29',
      type: 'Income',
      status: 'Pending',
      isPaid: false,
      description: 'Рассрочка по счету №49 · платеж 2/2',
      account: '49',
      accountDate: '2026-04-29',
      systemNotes: '[pp:installment-payment] {"sequence":2,"total":12000,"item":{"sequence":2}}',
    } as unknown as Payment;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Processing',
      workflowStatus: 'PartiallyPaid',
      paidAmount: 6000,
      outstandingAmount: 0,
    } as Invoice);
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('legacy prompt');

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент рассрочки')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[paidInstallment, unpaidInstallment]}
        onRefreshRequested={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));

    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();
    expect(promptSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Клиент отказался от остатка' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1844,
        'Клиент отказался от остатка',
        'Reject',
        null,
        null,
        null,
        'UnpaidInstallmentsOnly',
      );
    });
  });

  it('submits the advance scenario for a paid invoice from the cancellation modal', async () => {
    const invoice = {
      id: 1901,
      invoiceEntityId: 77,
      number: '77',
      date: '2026-05-01',
      dueDate: '2026-05-01',
      amount: 12000,
      paidAmount: 12000,
      outstandingAmount: 0,
      type: 'Income',
      status: 'Completed',
      workflowStatus: 'Paid',
      clientId: 1,
      createdAt: '2026-05-01T00:00:00Z',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 12000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Cancelled',
      workflowStatus: 'Cancelled',
      paidAmount: 0,
      outstandingAmount: 0,
    } as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент с оплатой')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));

    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();
    expect(screen.getByText('Оставить авансом контрагента')).toBeTruthy();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Счет выставлен ошибочно' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1901,
        'Счет выставлен ошибочно',
        'LeaveAsAdvance',
        null,
        null,
        null,
        'All',
      );
    });
  });

  it('validates and submits the reallocation scenario from the cancellation modal', async () => {
    const invoice = {
      id: 1902,
      invoiceEntityId: 78,
      number: '78',
      date: '2026-05-02',
      dueDate: '2026-05-02',
      amount: 15000,
      paidAmount: 15000,
      outstandingAmount: 0,
      type: 'Income',
      status: 'Completed',
      workflowStatus: 'Paid',
      clientId: 1,
      createdAt: '2026-05-02T00:00:00Z',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 15000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Cancelled',
      workflowStatus: 'Cancelled',
      paidAmount: 0,
      outstandingAmount: 0,
    } as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент для зачета')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));
    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Перевыставили счет' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-money-reallocate'));
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    expect(await screen.findByText('Для зачёта укажите положительный ID счёта.')).toBeTruthy();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('invoice-cancel-target-payment-id'), {
      target: { value: '2005' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1902,
        'Перевыставили счет',
        'Reallocate',
        2005,
        null,
        null,
        'All',
      );
    });
  });

  it('submits the refund scenario with source and date from the cancellation modal', async () => {
    const invoice = {
      id: 1903,
      invoiceEntityId: 79,
      number: '79',
      date: '2026-05-03',
      dueDate: '2026-05-03',
      amount: 18000,
      paidAmount: 18000,
      outstandingAmount: 0,
      type: 'Income',
      status: 'Completed',
      workflowStatus: 'Paid',
      clientId: 1,
      createdAt: '2026-05-03T00:00:00Z',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 18000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Cancelled',
      workflowStatus: 'Cancelled',
      paidAmount: 0,
      outstandingAmount: 0,
    } as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент для возврата')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));
    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Возвращаем оплату' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-money-refund'));
    fireEvent.change(screen.getByTestId('invoice-cancel-refund-source'), {
      target: { value: 'Cash' },
    });
    fireEvent.change(screen.getByTestId('invoice-cancel-refund-date'), {
      target: { value: '2026-05-09' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1903,
        'Возвращаем оплату',
        'Refund',
        null,
        'Cash',
        '2026-05-09',
        'All',
      );
    });
  });

  it('ignores stale reallocation data after switching the cancellation wizard back to unpaid installments only', async () => {
    const invoice = {
      id: 1904,
      invoiceEntityId: 80,
      number: '80',
      date: '2026-05-04',
      dueDate: '2026-07-04',
      amount: 20000,
      paidAmount: 10000,
      outstandingAmount: 10000,
      type: 'Income',
      status: 'Processing',
      workflowStatus: 'PartiallyPaid',
      clientId: 1,
      createdAt: '2026-05-04T00:00:00Z',
      lineItems: [{ name: 'Рассрочка', quantity: 1, unit: 'шт', price: 20000 }],
    } as unknown as Invoice;

    const paidInstallment = {
      id: 801,
      invoiceId: 80,
      amount: 10000,
      paidAmount: 10000,
      outstandingAmount: 0,
      date: '2026-06-04',
      plannedDate: '2026-06-04',
      paidDate: '2026-06-04',
      type: 'Income',
      status: 'Completed',
      isPaid: true,
      description: 'Рассрочка по счету №80 · платеж 1/2',
      account: '80',
      accountDate: '2026-05-04',
      systemNotes: '[pp:installment-payment] {"sequence":1,"total":20000,"item":{"sequence":1}}',
    } as unknown as Payment;

    const unpaidInstallment = {
      id: 802,
      invoiceId: 80,
      amount: 10000,
      paidAmount: 0,
      outstandingAmount: 10000,
      date: '2026-07-04',
      plannedDate: '2026-07-04',
      type: 'Income',
      status: 'Pending',
      isPaid: false,
      description: 'Рассрочка по счету №80 · платеж 2/2',
      account: '80',
      accountDate: '2026-05-04',
      systemNotes: '[pp:installment-payment] {"sequence":2,"total":20000,"item":{"sequence":2}}',
    } as unknown as Payment;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Processing',
      workflowStatus: 'PartiallyPaid',
      paidAmount: 10000,
      outstandingAmount: 0,
    } as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент с частичной оплатой')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[paidInstallment, unpaidInstallment]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));
    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Отменяем только остаток рассрочки' },
    });
    fireEvent.click(screen.getByLabelText(/Весь счёт и все платежи/i));
    fireEvent.click(screen.getByTestId('invoice-cancel-money-reallocate'));
    fireEvent.change(screen.getByTestId('invoice-cancel-target-payment-id'), {
      target: { value: '2010' },
    });
    fireEvent.click(screen.getByLabelText(/Только неоплаченные платежи графика/i));

    expect(screen.queryByText('Что сделать с полученной оплатой')).toBeNull();
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1904,
        'Отменяем только остаток рассрочки',
        'Reject',
        null,
        null,
        null,
        'UnpaidInstallmentsOnly',
      );
    });
  });

  it('does not send a reallocation target after switching the paid invoice cancellation to refund', async () => {
    const invoice = {
      id: 1905,
      invoiceEntityId: 81,
      number: '81',
      date: '2026-05-05',
      dueDate: '2026-05-05',
      amount: 22000,
      paidAmount: 22000,
      outstandingAmount: 0,
      type: 'Income',
      status: 'Completed',
      workflowStatus: 'Paid',
      clientId: 1,
      createdAt: '2026-05-05T00:00:00Z',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 22000 }],
    } as unknown as Invoice;

    vi.mocked(apiService.cancelInvoice).mockResolvedValue({
      ...invoice,
      status: 'Cancelled',
      workflowStatus: 'Cancelled',
      paidAmount: 0,
      outstandingAmount: 0,
    } as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Клиент со сменой возврата')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отмен[её]н/i }));
    expect(await screen.findByTestId('invoice-cancel-dialog')).toBeTruthy();

    fireEvent.change(screen.getByTestId('invoice-cancel-reason'), {
      target: { value: 'Меняем зачет на возврат' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-money-reallocate'));
    fireEvent.change(screen.getByTestId('invoice-cancel-target-payment-id'), {
      target: { value: '2020' },
    });
    fireEvent.click(screen.getByTestId('invoice-cancel-money-refund'));
    fireEvent.change(screen.getByTestId('invoice-cancel-refund-source'), {
      target: { value: 'Card' },
    });
    fireEvent.change(screen.getByTestId('invoice-cancel-refund-date'), {
      target: { value: '2026-05-12' },
    });

    expect(screen.queryByTestId('invoice-cancel-target-payment-id')).toBeNull();
    fireEvent.click(screen.getByTestId('invoice-cancel-submit'));

    await waitFor(() => {
      expect(apiService.cancelInvoice).toHaveBeenCalledWith(
        1905,
        'Меняем зачет на возврат',
        'Refund',
        null,
        'Card',
        '2026-05-12',
        'All',
      );
    });
  });

  it('prompts to align due date with the last installment payment before saving the invoice', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 531,
      invoiceEntityId: 27,
      number: '27',
      date: '2026-05-10',
      dueDate: '2026-05-10',
      amount: 10000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Рассрочка по счету', quantity: 1, unit: 'шт', price: 10000 }],
    } as unknown as Invoice;

    const firstInstallment = {
      id: 611,
      invoiceId: 27,
      amount: 5600,
      date: '2026-05-10',
      plannedDate: '2026-05-10',
      type: 'Income',
      status: 'Pending',
      description: 'Рассрочка по счету №27 · платеж 1/2',
      account: '27',
      accountDate: '2026-05-10',
      systemNotes:
        '[pp:installment-payment] {"sequence":1,"total":10000,"downPayment":0,"annualRate":0,"months":2,"startDate":"2026-05-10","roundingMode":"none","roundingStep":null,"toPay":11200,"overpay":1200,"loanAmount":10000,"baseMonthlyPayment":5600,"roundedMonthlyPayment":5600,"item":{"sequence":1,"date":"2026-05-10","principal":5000,"interest":600,"payment":5600,"balance":5000}}',
    } as unknown as Payment;

    const secondInstallment = {
      id: 612,
      invoiceId: 27,
      amount: 5600,
      date: '2026-06-10',
      plannedDate: '2026-06-10',
      type: 'Income',
      status: 'Pending',
      description: 'Рассрочка по счету №27 · платеж 2/2',
      account: '27',
      accountDate: '2026-05-10',
      systemNotes:
        '[pp:installment-payment] {"sequence":2,"total":10000,"downPayment":0,"annualRate":0,"months":2,"startDate":"2026-05-10","roundingMode":"none","roundingStep":null,"toPay":11200,"overpay":1200,"loanAmount":10000,"baseMonthlyPayment":5600,"roundedMonthlyPayment":5600,"item":{"sequence":2,"date":"2026-06-10","principal":5000,"interest":600,"payment":5600,"balance":0}}',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[firstInstallment, secondInstallment]}
      />,
    );

    const dateInputs = document.querySelectorAll('input[type="date"]') as NodeListOf<HTMLInputElement>;
    expect(dateInputs[1]?.disabled).toBe(true);
    expect(screen.getByText((content) => content.includes('корректировка срока оплаты'))).toBeTruthy();

    const saveButton = document.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    expect(saveButton).toBeTruthy();
    fireEvent.click(saveButton!);

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalled();
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ dueDate: '2026-06-10' }));
    });
  });

  it('moves due date together with invoice date while the due date was not changed manually', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 532,
      invoiceEntityId: 532,
      number: '80',
      date: '2026-06-09',
      dueDate: '2026-06-09',
      amount: 21000,
      type: 'Income',
      status: 'Overdue',
      clientId: 1,
      lineItems: [{ name: 'Service', quantity: 1, unit: 'pcs', price: 21000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Bannova Client')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const dateInputs = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
    expect(dateInputs[0]?.value).toBe('2026-06-09');
    expect(dateInputs[1]?.value).toBe('2026-06-09');

    fireEvent.change(dateInputs[0], { target: { value: '2026-06-17' } });

    await waitFor(() => {
      expect(dateInputs[1]?.value).toBe('2026-06-17');
    });

    fireEvent.submit(document.getElementById('invoice-edit-form') as HTMLFormElement);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        date: '2026-06-17',
        dueDate: '2026-06-17',
      }));
    });
  });

  it('keeps a manually selected due date when invoice date changes', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 533,
      invoiceEntityId: 533,
      number: '81',
      date: '2026-06-09',
      dueDate: '2026-06-25',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Service', quantity: 1, unit: 'pcs', price: 21000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Bannova Client')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const dateInputs = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
    expect(dateInputs[0]?.value).toBe('2026-06-09');
    expect(dateInputs[1]?.value).toBe('2026-06-25');

    fireEvent.change(dateInputs[0], { target: { value: '2026-06-17' } });

    await waitFor(() => {
      expect(dateInputs[1]?.value).toBe('2026-06-25');
    });

    fireEvent.submit(document.getElementById('invoice-edit-form') as HTMLFormElement);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        date: '2026-06-17',
        dueDate: '2026-06-25',
      }));
    });
  });

  it('aligns due date with the last installment payment when the plan is applied from the editor', async () => {
    installmentPlannerPlanRef.current = {
      total: 10000,
      downPayment: 0,
      annualRate: 0,
      months: 2,
      startDate: '2026-05-10',
      roundingMode: 'none',
      roundingStep: null,
      toPay: 11200,
      overpay: 1200,
      loanAmount: 10000,
      baseMonthlyPayment: 5600,
      roundedMonthlyPayment: 5600,
      items: [
        { sequence: 1, date: '2026-05-10', principal: 5000, interest: 600, payment: 5600, balance: 5000 },
        { sequence: 2, date: '2026-06-10', principal: 5000, interest: 600, payment: 5600, balance: 0 },
      ],
    };

    const invoice = {
      id: 532,
      invoiceEntityId: 28,
      number: '28',
      date: '2026-05-10',
      dueDate: '2026-05-10',
      amount: 10000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Рассрочка по счету', quantity: 1, unit: 'шт', price: 10000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const installmentButton = document.querySelector('label button[type="button"]') as HTMLButtonElement | null;
    expect(installmentButton).toBeTruthy();
    fireEvent.click(installmentButton!);
    expect(await screen.findByTestId('installment-planner')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'apply-installment-plan' }));

    await waitFor(() => {
      expect(vi.mocked(apiService.updateInvoice)).toHaveBeenCalledWith(
        532,
        expect.objectContaining({
          dueDate: '2026-06-10',
          replaceInstallmentPlan: true,
          expectedInstallmentPayments: [],
          installmentPlan: expect.objectContaining({
            items: expect.arrayContaining([
              expect.objectContaining({ sequence: 1 }),
              expect.objectContaining({ sequence: 2 }),
            ]),
          }),
        }),
      );
    });

    const dateInputs = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
    expect(dateInputs[1]?.value).toBe('2026-06-10');
  });

  it('allows applying an installment plan to an expense invoice', async () => {
    installmentPlannerPlanRef.current = {
      total: 12000,
      downPayment: 0,
      annualRate: 0,
      months: 3,
      startDate: '2026-05-10',
      roundingMode: 'none',
      roundingStep: null,
      toPay: 12000,
      overpay: 0,
      loanAmount: 12000,
      baseMonthlyPayment: 4000,
      roundedMonthlyPayment: 4000,
      items: [
        { sequence: 1, date: '2026-05-10', principal: 4000, interest: 0, payment: 4000, balance: 8000 },
        { sequence: 2, date: '2026-06-10', principal: 4000, interest: 0, payment: 4000, balance: 4000 },
        { sequence: 3, date: '2026-07-10', principal: 4000, interest: 0, payment: 4000, balance: 0 },
      ],
    };

    const invoice = {
      id: 534,
      invoiceEntityId: 30,
      number: '30',
      date: '2026-05-10',
      dueDate: '2026-05-10',
      amount: 12000,
      type: 'Expense',
      status: 'Pending',
      clientId: 1,
      expenseClientId: 2,
      lineItems: [{ name: 'Expense service', quantity: 1, unit: 'pcs', price: 12000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Supplier'), createTestClient(2, 'Client owner')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const installmentButton = document.querySelector('label button[type="button"]') as HTMLButtonElement | null;
    expect(installmentButton).toBeTruthy();
    fireEvent.click(installmentButton!);
    expect(await screen.findByTestId('installment-planner')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'apply-installment-plan' }));

    await waitFor(() => {
      expect(vi.mocked(apiService.updateInvoice)).toHaveBeenCalledWith(
        534,
        expect.objectContaining({
          type: 'Expense',
          expenseClientId: 2,
          dueDate: '2026-07-10',
          replaceInstallmentPlan: true,
          installmentPlan: expect.objectContaining({
            months: 3,
            items: expect.arrayContaining([
              expect.objectContaining({ sequence: 1 }),
              expect.objectContaining({ sequence: 2 }),
              expect.objectContaining({ sequence: 3 }),
            ]),
          }),
        }),
      );
    });
  });

  it('sends explicit installment removal when the plan is cleared from the editor', async () => {
    const invoice = {
      id: 533,
      invoiceEntityId: 29,
      number: '29',
      date: '2026-05-10',
      dueDate: '2026-06-10',
      amount: 10000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Рассрочка по счету', quantity: 1, unit: 'шт', price: 10000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const installmentButton = document.querySelector('label button[type="button"]') as HTMLButtonElement | null;
    expect(installmentButton).toBeTruthy();
    fireEvent.click(installmentButton!);
    expect(await screen.findByTestId('installment-planner')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'apply-installment-plan' }));

    await waitFor(() => {
      expect(vi.mocked(apiService.updateInvoice)).toHaveBeenCalledWith(
        533,
        expect.objectContaining({
          replaceInstallmentPlan: true,
          installmentPlan: null,
        }),
      );
    });
  });

  it('opens polished category and service dialogs, filters by search and applies the matching template', async () => {
    invoiceUnitsMock.push({ id: 1, name: 'шт' }, { id: 2, name: 'усл.ед.' }, { id: 3, name: 'час' });
    serviceCategoriesMock.push(
      { id: 1, name: 'Арбитраж', description: '', colorHex: '#111827', isActive: true, createdAt: '2026-04-01' },
      { id: 2, name: 'Гражданские дела', description: '', colorHex: '#1d4ed8', isActive: true, createdAt: '2026-04-01' },
    );
    servicesMock.push(
      { id: 1, name: 'Консультация', description: '', unit: 'час', defaultPrice: 5000, categoryId: 1, colorHex: '#111827', isActive: true, createdAt: '2026-04-01' },
      { id: 2, name: 'Экспертиза', description: '', unit: 'усл.ед.', defaultPrice: 12000, categoryId: 1, colorHex: '#111827', isActive: true, createdAt: '2026-04-01' },
      { id: 3, name: 'Консультация', description: '', unit: 'усл.ед.', defaultPrice: 8000, categoryId: 2, colorHex: '#1d4ed8', isActive: true, createdAt: '2026-04-01' },
      { id: 4, name: 'Составление иска', description: '', unit: 'усл.ед.', defaultPrice: 15000, categoryId: 2, colorHex: '#1d4ed8', isActive: true, createdAt: '2026-04-01' },
    );

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Категория услуги' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Наименование услуги' }));
    expect(screen.getByText('Выбор наименования услуги')).toBeTruthy();
    expect(screen.getByText('Категория услуги')).toBeTruthy();
    expect(screen.getByText('Категория сохраняется у позиции счёта и сразу фильтрует подходящие шаблоны услуги.')).toBeTruthy();
    fireEvent.change(screen.getByTestId('invoice-line-item-lookup-filter-select'), { target: { value: '2' } });
    await waitFor(() => {
      expect(screen.getByText(/Категория: Гражданские дела\./i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText('Поиск наименования'), { target: { value: 'Составл' } });
    fireEvent.click(screen.getByRole('button', { name: /Составление иска/i }));

    await waitFor(() => {
      expect((screen.getByLabelText('Единица измерения') as HTMLInputElement).value).toBe('усл.ед.');
      expect((screen.getByLabelText('Цена') as HTMLInputElement).value).toBe('15 000,00');
      expect(screen.getByRole('button', { name: 'Наименование услуги' }).textContent).toContain('Составление иска');
      expect(screen.getByRole('button', { name: 'Наименование услуги' }).textContent).not.toContain('Гражданские дела');
    });
  });

  it('allows saving a custom service name from the search dialog', async () => {
    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Наименование услуги' }));
    fireEvent.change(screen.getByPlaceholderText('Поиск наименования'), {
      target: { value: 'Нестандартная услуга' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Использовать:\s*Нестандартная услуга/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Наименование услуги' }).textContent).toContain('Нестандартная услуга');
    });
  });
  it('lets the user reopen a selected service and append custom text without losing the template fields', async () => {
    const serviceName = 'Claim drafting';
    const customServiceName = 'Claim drafting for case 42';

    invoiceUnitsMock.push({ id: 1, name: 'pcs' }, { id: 2, name: 'svc' }, { id: 3, name: 'hour' });
    serviceCategoriesMock.push(
      { id: 1, name: 'Litigation', description: '', colorHex: '#111827', isActive: true, createdAt: '2026-04-01' },
    );
    servicesMock.push(
      { id: 1, name: serviceName, description: '', unit: 'svc', defaultPrice: 15000, categoryId: 1, colorHex: '#111827', isActive: true, createdAt: '2026-04-01' },
    );

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click((await screen.findAllByTestId('invoice-line-item-service-trigger'))[0]);
    fireEvent.click(screen.getByTestId('invoice-line-item-lookup-option-1'));

    await waitFor(() => {
      expect(screen.getAllByTestId('invoice-line-item-service-trigger')[0].textContent).toContain(serviceName);
      expect((screen.getAllByTestId('invoice-line-item-unit-input')[0] as HTMLInputElement).value).toBe('svc');
      expect((screen.getAllByTestId('invoice-line-item-price-input')[0] as HTMLInputElement).value).toBe('15 000,00');
    });

    fireEvent.click(screen.getAllByTestId('invoice-line-item-service-trigger')[0]);

    const nameSearchInput = screen.getByTestId('invoice-line-item-lookup-query-input') as HTMLInputElement;
    const categoryFilterSelect = screen.getByTestId('invoice-line-item-lookup-filter-select') as HTMLSelectElement;
    expect(nameSearchInput.value).toBe(serviceName);
    expect(categoryFilterSelect.value).toBe('1');

    fireEvent.change(nameSearchInput, {
      target: { value: customServiceName },
    });
    fireEvent.click(screen.getByTestId('invoice-line-item-lookup-custom-action'));

    await waitFor(() => {
      expect(screen.getAllByTestId('invoice-line-item-service-trigger')[0].textContent).toContain(customServiceName);
      expect((screen.getAllByTestId('invoice-line-item-unit-input')[0] as HTMLInputElement).value).toBe('svc');
      expect((screen.getAllByTestId('invoice-line-item-price-input')[0] as HTMLInputElement).value).toBe('15 000,00');
    });
  });

  it('opens a related payment preview from the page sidebar', async () => {
    const invoice = {
      id: 550,
      invoiceEntityId: 550,
      number: '550',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 18000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 18000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 880,
      invoiceId: 550,
      amount: 6000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Частичная оплата по счету №550',
      account: '550',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    vi.mocked(apiService.getPayment).mockResolvedValue({
      ...relatedPayment,
      notes: 'Платеж поступил по банку',
    } as Payment);

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-880'));

    expect(await screen.findByTestId('invoice-related-payment-preview')).toBeTruthy();
    await waitFor(() => {
      expect(apiService.getPayment).toHaveBeenCalledWith(880);
    });
    expect(screen.getByText('Платеж #880')).toBeTruthy();
    expect(screen.getByText('Платеж поступил по банку')).toBeTruthy();
  });

  it('shows paid and debt amounts in the invoice page summary for a partially paid invoice', async () => {
    const invoice = {
      id: 570,
      invoiceEntityId: 570,
      number: '570',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 25000,
      type: 'Income',
      status: 'Processing',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'pcs', price: 25000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 890,
      invoiceId: 570,
      amount: 25000,
      paidAmount: 8000,
      outstandingAmount: 17000,
      hasPartialPayment: true,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Processing',
      description: 'Partial payment',
      account: '570',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    expect(await screen.findByTestId('invoice-page-payment-summary')).toBeTruthy();
    expect(screen.getByTestId('invoice-page-paid-amount').textContent).toMatch(/8\s000/);
    expect(screen.getByTestId('invoice-page-debt-amount').textContent).toMatch(/17\s000/);
  });

  it('shows unpaid status for a processing invoice without paid amount', async () => {
    const invoice = {
      id: 572,
      invoiceEntityId: 572,
      number: '572',
      date: '2026-04-29',
      dueDate: '2026-05-08',
      amount: 2500,
      paidAmount: 0,
      outstandingAmount: 2500,
      type: 'Expense',
      status: 'Processing',
      lineItems: [{ name: 'Expense service', quantity: 1, unit: 'pcs', price: 2500 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 892,
      invoiceId: 572,
      documentKind: 'Invoice',
      amount: 2500,
      paidAmount: 0,
      outstandingAmount: 2500,
      hasPartialPayment: false,
      date: '2026-05-08',
      plannedDate: '2026-05-08',
      type: 'Expense',
      status: 'Processing',
      description: '',
      account: '572',
      accountDate: '2026-04-29',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    expect((await screen.findByTestId('invoice-page-status-badge')).textContent).toContain('Не оплачен');
    expect(screen.getByTestId('invoice-page-paid-amount').textContent).toContain('0');
    expect(screen.getByTestId('invoice-page-debt-amount').textContent).toMatch(/2\s500/);
  });

  it('keeps the invoice document workflow status visible next to the payment status', async () => {
    const invoice = {
      id: 573,
      invoiceEntityId: 573,
      number: '573',
      date: '2026-04-29',
      dueDate: '2099-06-18',
      amount: 2500,
      paidAmount: 0,
      outstandingAmount: 2500,
      type: 'Income',
      status: 'Processing',
      workflowStatus: 'SignedByClient',
      lineItems: [{ name: 'Service', quantity: 1, unit: 'pcs', price: 2500 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    expect((await screen.findByTestId('invoice-page-status-badge')).textContent).toContain('Не оплачен');
    expect(screen.getByTestId('invoice-page-workflow-status-badge').textContent).toContain('Подписан клиентом');
    expect(screen.getByTestId('invoice-header-workflow-status-badge').textContent).toContain('Подписан клиентом');
  });

  it('shows full payment and zero debt in the invoice page summary for a completed invoice without related payments', async () => {
    const invoice = {
      id: 571,
      invoiceEntityId: 571,
      number: '571',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 18000,
      type: 'Income',
      status: 'Completed',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'pcs', price: 18000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    expect(await screen.findByTestId('invoice-page-payment-summary')).toBeTruthy();
    expect(screen.getByTestId('invoice-page-paid-amount').textContent).toMatch(/18\s000/);
    expect(screen.getByTestId('invoice-page-debt-amount').textContent).toContain('0');
  });

  it('opens the existing payment modal callback for regular related payments when edit mode is available', async () => {
    const onEditRelatedPayment = vi.fn();
    const invoice = {
      id: 553,
      invoiceEntityId: 553,
      number: '553',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'шт', price: 21000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 883,
      invoiceId: 553,
      documentKind: 'Payment',
      amount: 7000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Open via existing modal callback',
      account: '553',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onEditRelatedPayment={onEditRelatedPayment}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    expect(await screen.findByText('Печатный шаблон счета')).toBeTruthy();
    expect(screen.queryByText('Основные параметры')).toBeNull();

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-883'));

    expect(onEditRelatedPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 883,
        invoiceId: 553,
      }),
    );
    expect(onEditRelatedPayment).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('invoice-related-payment-preview')).toBeNull();
    expect(screen.getByText('Печатный шаблон счета')).toBeTruthy();
    expect(screen.queryByText('Основные параметры')).toBeNull();
  });

  it('routes invoice-managed sidebar clicks through the payment edit callback', async () => {
    const onEditRelatedPayment = vi.fn();
    const invoice = {
      id: 554,
      invoiceEntityId: 554,
      number: '554',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'шт', price: 21000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 884,
      invoiceId: 554,
      documentKind: 'Invoice',
      amount: 7000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Invoice-managed related payment',
      account: '554',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onEditRelatedPayment={onEditRelatedPayment}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-884'));

    expect(onEditRelatedPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 884,
        invoiceId: 554,
      }),
    );
    expect(screen.queryByTestId('invoice-related-payment-preview')).toBeNull();
  });

  it('routes invoice-managed edit-page actions through the payment edit callback', async () => {
    const onEditRelatedPayment = vi.fn();
    const invoice = {
      id: 555,
      invoiceEntityId: 555,
      number: '555',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'шт', price: 21000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 885,
      invoiceId: 555,
      documentKind: 'Payment',
      amount: 7000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Invoice-managed action button',
      account: '555',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '[pp:installment-payment] 2',
    } as unknown as Payment;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onEditRelatedPayment={onEditRelatedPayment}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
    fireEvent.click(await screen.findByTestId('invoice-related-payment-edit-885'));

    expect(onEditRelatedPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 885,
        invoiceId: 555,
      }),
    );
    expect(screen.queryByTestId('invoice-related-payment-preview')).toBeNull();
  });

  it('opens the full payment callback from a standalone payment preview', async () => {
    const onOpenPayment = vi.fn();
    const invoice = {
      id: 551,
      invoiceEntityId: 551,
      number: '551',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 21000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 881,
      invoiceId: undefined,
      amount: 7000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Первая оплата по счету №551',
      account: '551',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    vi.mocked(apiService.getPayment).mockResolvedValue({
      ...relatedPayment,
      notes: 'Платеж зачтен как основной',
    } as Payment);

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onOpenPayment={onOpenPayment}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-881'));
    expect(await screen.findByTestId('invoice-related-payment-preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть полный платеж' }));

    expect(onOpenPayment).toHaveBeenCalledWith(881, 'Income');
  });

  it('routes invoice-managed sidebar clicks through the payment edit callback when it is available', async () => {
    const invoice = {
      id: 552,
      invoiceEntityId: 552,
      number: '552',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 21000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Test service', quantity: 1, unit: 'шт', price: 21000 }],
    } as unknown as Invoice;

    const relatedPayment = {
      id: 882,
      invoiceId: 552,
      documentKind: 'Invoice',
      amount: 7000,
      date: '2026-04-10',
      plannedDate: '2026-04-10',
      paidDate: '2026-04-11',
      type: 'Income',
      status: 'Completed',
      description: 'Test invoice-managed payment',
      account: '552',
      accountDate: '2026-04-08',
      notes: '',
      systemNotes: '',
    } as unknown as Payment;

    const onEditRelatedPayment = vi.fn();

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onEditRelatedPayment={onEditRelatedPayment}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[relatedPayment]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-payment-link-882'));
    expect(onEditRelatedPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 882,
        invoiceId: 552,
      }),
    );
    expect(screen.getByText('Печатный шаблон счета')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
    expect(screen.queryByTestId('invoice-related-payment-preview')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Открыть полный платеж' })).toBeNull();
  });

  it('opens a related contract preview from the page sidebar', async () => {
    const invoice = {
      id: 560,
      invoiceEntityId: 560,
      number: '560',
      date: '2026-04-12',
      dueDate: '2026-05-12',
      amount: 25000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      contractId: 77,
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 25000 }],
    } as unknown as Invoice;

    const contract = {
      id: 77,
      number: 'CT-077',
      title: 'Абонентское обслуживание',
      date: '2026-04-01',
      billingMode: 'Fixed',
      isOpenEnded: false,
      amount: 25000,
      validUntil: '2026-12-31',
      invoiceAmountTotal: 25000,
      actAmountTotal: 0,
      paymentAmountTotal: 0,
      clients: [{ id: 1, name: 'Тестовый клиент', company: null }],
      invoiceIds: [560],
      actIds: [],
      paymentIds: [880],
      createdAt: '2026-04-01T00:00:00Z',
      description: 'Основной договор на обслуживание',
    } as unknown as Contract;

    vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([contract]));
    vi.mocked(apiService.getContract).mockResolvedValue(contract);

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-contract-link'));

    expect(await screen.findByTestId('invoice-related-contract-preview')).toBeTruthy();
    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });
    expect(screen.getByText('Основной договор на обслуживание')).toBeTruthy();
    expect(screen.getAllByText(/CT-077/).length).toBeGreaterThan(0);
  });

  it('opens the full contract callback from the contract preview', async () => {
    const onOpenContract = vi.fn();
    const invoice = {
      id: 561,
      invoiceEntityId: 561,
      number: '561',
      date: '2026-04-12',
      dueDate: '2026-05-12',
      amount: 25000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      contractId: 77,
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 25000 }],
    } as unknown as Invoice;

    const contract = {
      id: 77,
      number: 'CT-077',
      title: 'Абонентское обслуживание',
      date: '2026-04-01',
      billingMode: 'Fixed',
      isOpenEnded: false,
      amount: 25000,
      validUntil: '2026-12-31',
      invoiceAmountTotal: 25000,
      actAmountTotal: 0,
      paymentAmountTotal: 0,
      clients: [{ id: 1, name: 'Тестовый клиент', company: null }],
      invoiceIds: [561],
      actIds: [],
      paymentIds: [880],
      createdAt: '2026-04-01T00:00:00Z',
      description: 'Основной договор на обслуживание',
    } as unknown as Contract;

    vi.mocked(apiService.getContracts).mockResolvedValueOnce(createPagedResult([contract]));
    vi.mocked(apiService.getContract).mockResolvedValue(contract);

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onOpenContract={onOpenContract}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-contract-link'));
    expect(await screen.findByTestId('invoice-related-contract-preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть полный договор' }));

    expect(onOpenContract).toHaveBeenCalledWith(77);
  });

  it.each([true, false])('opens the linked act from the page sidebar and stores a draft only for editors (canEdit=%s)', async (canEdit) => {
    permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canEdit } };
    const onOpenClient = vi.fn();
    const onOpenActPage = vi.fn();
    const invoice = {
      id: 562,
      invoiceEntityId: 562,
      number: '562',
      date: '2026-04-12',
      dueDate: '2026-05-12',
      amount: 17500,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      acts: [
        {
          id: 34,
          number: '34',
          title: null,
          date: '2026-04-24',
          amount: 17500,
          status: 'Created',
          clientId: 1,
          clientName: 'Тестовый клиент',
        },
      ],
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 17500 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onOpenActPage={onOpenActPage}
        onOpenClient={onOpenClient}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(await screen.findByTestId('invoice-related-act-link-34'));

    expect(onOpenActPage).toHaveBeenCalledWith(34, { invoiceId: 562 });
    expect(storeInvoiceEditorDraftMock).toHaveBeenCalledTimes(canEdit ? 1 : 0);
    fireEvent.click(screen.getByRole('button', { name: 'Тестовый клиент' }));
    expect(onOpenClient).toHaveBeenCalledWith(1);
    expect(storeInvoiceEditorDraftMock).toHaveBeenCalledTimes(canEdit ? 2 : 0);
  });

  it('creates an invoice copy without reusing linked acts from the source invoice', async () => {
    const sourceAct = {
      id: 1176,
      number: '1176',
      title: null,
      date: '2026-04-24',
      amount: 35000,
      status: 'Created',
      clientId: 1,
      clientName: 'Лущенко Сергей Валерьевич',
    } as unknown as Act;
    const invoice = {
      id: 250,
      invoiceEntityId: 250,
      number: '250',
      date: '2025-12-29',
      dueDate: '2026-04-01',
      amount: 35000,
      type: 'Income',
      status: 'Pending',
      workflowStatus: 'Draft',
      clientId: 1,
      acts: [sourceAct],
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 35000 }],
    } as unknown as Invoice;
    vi.mocked(apiService.createInvoice).mockResolvedValue({ ...invoice, id: 251, acts: [] } as unknown as Invoice);

    render(
      <InvoiceModal
        open
        mode="edit"
        presentation="page"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Лущенко Сергей Валерьевич')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
        onRefreshRequested={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));

    await waitFor(() => {
      expect(apiService.createInvoice).toHaveBeenCalledTimes(1);
    });
    const [payload] = vi.mocked(apiService.createInvoice).mock.calls[0];
    expect(payload).toMatchObject({
      number: '250 (копия)',
      amount: 35000,
      actId: null,
      actIds: [],
    });
    expect(payload.lineItems).toEqual([
      expect.objectContaining({ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 35000 }),
    ]);
  });

  it('creates a linked act from a saved invoice and reuses its line items', async () => {
    const createActLabel = '\u0421\u043e\u0437\u0434\u0430\u0442\u044c \u0430\u043a\u0442';
    const actNumberLabel = '\u041d\u043e\u043c\u0435\u0440 \u0430\u043a\u0442\u0430';
    const createActMock = vi.mocked(apiService.createAct);
    createActMock.mockResolvedValue({
      id: 901,
      number: 'ACT-901',
      title: null,
      date: '2026-04-10',
      amount: 18_000,
      creationMode: 'Full',
      invoiceNumber: '36',
      invoiceId: 618,
      status: 'Created',
      clientId: 1,
      clientName: 'Тестовый клиент',
      responsibleId: 9,
      responsibleName: 'Ответственный менеджер',
      lineItems: [],
      createdAt: '2026-04-10T00:00:00Z',
    } as Act);

    const invoice = {
      id: 618,
      invoiceEntityId: 618,
      number: '36',
      date: '2026-04-10',
      dueDate: '2026-04-20',
      amount: 18000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      contractId: 77,
      responsibles: [{ id: 9, fullName: 'Ответственный менеджер' }],
      lineItems: [{ name: 'Составление иска', quantity: 1, unit: 'усл.ед.', price: 18000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[{ id: 9, fullName: 'Ответственный менеджер' }]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: createActLabel }));
    expect(screen.getByLabelText(actNumberLabel)).toHaveProperty('readOnly', true);
    const inlineTitle = screen.getByLabelText('Название');
    fireEvent.change(inlineTitle, { target: { value: 'А'.repeat(201) } });
    fireEvent.click(screen.getAllByRole('button', { name: createActLabel }).at(-1)!);
    expect(createActMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(inlineTitle);
    expect(inlineTitle.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(inlineTitle, { target: { value: '' } });
    fireEvent.click(screen.getAllByRole('button', { name: createActLabel }).at(-1)!);

      await waitFor(() => {
        expect(createActMock).toHaveBeenCalledWith(expect.objectContaining({
          number: '',
        amount: 0,
        creationMode: 'Full',
        invoiceId: 618,
        invoiceNumber: '36',
        clientId: 1,
        contractId: 77,
        responsibleId: 9,
        status: 'Created',
        }), expect.objectContaining({ attemptKey: expect.stringMatching(/^[0-9a-f-]{36}$/) }));
      });
      await screen.findByText('№ACT-901');
      expect(screen.queryByLabelText(actNumberLabel)).toBeNull();
    });

    it.each(['session', 'permission', 'invoice'].flatMap(boundary => ['success', 'error'].map(outcome => ({ boundary, outcome }))))(
      'act creation owner: late $outcome cannot follow $boundary', async ({ boundary, outcome }) => {
        let resolve!: (value: Act) => void;
        let reject!: (error: Error) => void;
        vi.mocked(apiService.createAct).mockReturnValue(new Promise<Act>((done, failed) => { resolve = done; reject = failed; }));
        const invoice = { id: 618, invoiceEntityId: 618, number: '36', date: '2026-04-10', amount: 18000,
          type: 'Income', status: 'Pending', clientId: 1, responsibles: [], lineItems: [] } as unknown as Invoice;
        const props = { open: true, mode: 'edit' as const, invoice, onClose: vi.fn(), onSubmit: vi.fn().mockResolvedValue(undefined),
          submitting: false, clients: [createTestClient(1, 'Тестовый клиент')], responsibles: [], lookupsLoading: false, relatedPayments: [] };
        const view = render(<InvoiceModal {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Создать акт' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Создать акт' }).at(-1)!);
        await waitFor(() => expect(apiService.createAct).toHaveBeenCalledOnce());
        if (boundary === 'session') baseAuthSession.replace();
        if (boundary === 'permission') {
          permissionState.value = { ...defaultRolePermissions, acts: { ...defaultRolePermissions.acts, canCreate: false } };
          view.rerender(<InvoiceModal {...props} />);
        }
        if (boundary === 'invoice') view.rerender(<InvoiceModal {...props} invoice={{ ...invoice, id: 619, invoiceEntityId: 619, number: 'NEW' }} />);
        await act(async () => {
          if (outcome === 'success') resolve({ id: 901, number: 'STALE-ACT-901', date: '2026-04-10', amount: 18000, status: 'Created', invoiceId: 618 } as Act);
          else reject(new Error('Ошибка старого акта'));
        });
        expect(screen.queryByText(/STALE-ACT-901/)).toBeNull();
        expect(screen.queryByText('Ошибка старого акта')).toBeNull();
        expect(toastSuccessMock).not.toHaveBeenCalled();
      });

    it.each(['Счет на юридические услуги', 'Я'.repeat(201)])('routes act creation to a dedicated page and stores the page draft %#', async (description) => {
      const onCreateActPage = vi.fn();

      const invoice = {
        id: 618,
        invoiceEntityId: 618,
        number: '36',
        date: '2026-04-10',
        dueDate: '2026-04-20',
        amount: 18000,
        type: 'Income',
        status: 'Pending',
        clientId: 1,
        contractId: 77,
        description,
        responsibles: [{ id: 9, fullName: 'Ответственный менеджер' }],
        lineItems: [{ name: 'Составление иска', quantity: 1, unit: 'усл.ед.', price: 18000 }],
      } as unknown as Invoice;

      render(
        <InvoiceModal
          open
          mode="edit"
          presentation="page"
          invoice={invoice}
          onClose={vi.fn()}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
          submitting={false}
          clients={[createTestClient(1, 'Тестовый клиент')]}
          responsibles={[{ id: 9, fullName: 'Ответственный менеджер' }]}
          lookupsLoading={false}
          relatedPayments={[]}
          onCreateActPage={onCreateActPage}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Создать акт' }));

      expect(screen.queryByLabelText('Номер акта')).toBeNull();
      expect(storeInvoiceEditorDraftMock).toHaveBeenCalledTimes(1);
      expect(storeInvoiceEditorDraftMock.mock.calls[0]?.[1]).toBe(7);
      expect(storeInvoiceEditorDraftMock.mock.calls[0]?.[0]).toMatchObject({
        invoiceId: 618,
        mode: 'edit',
        presentation: 'page',
      });
      expect(onCreateActPage).toHaveBeenCalledWith(expect.objectContaining({
        amount: 18000,
        creationMode: 'Full',
        invoiceId: 618,
        invoiceNumber: '36',
        clientId: 1,
        responsibleId: 9,
        status: 'Created',
      }), expect.objectContaining({
        invoiceId: 618,
        invoiceSeed: expect.objectContaining({ id: 618, number: '36' }),
      }));
      expect(onCreateActPage.mock.calls[0][0]).not.toHaveProperty('number');
      expect(onCreateActPage.mock.calls[0][0].title).toBe(description.length <= 200 ? description : '');
    });
  
  describe('invoice case creation owner', () => {
    let session: ReturnType<typeof documentCopyTestSession>;
    beforeEach(() => { session = documentCopyTestSession(); });
    afterEach(() => session.restore());
    const propsFor = () => ({ open: true, mode: 'create' as const, invoice: null, defaultClientId: 1,
      clients: [createTestClient(1, 'Case owner'), createTestClient(2, 'Other case owner')], responsibles: [], lookupsLoading: false,
      submitting: false, onClose: vi.fn(), onSubmit: vi.fn().mockResolvedValue(undefined), onClientCaseCreated: vi.fn(), relatedPayments: [] });
    const createdCase = (overrides: Partial<ClientCase> = {}) => ({ id: 440, clientId: 1, legalEntityId: null, title: 'Owned new case', status: 'Open', createdAt: '2026-10-31T01:00:00Z', ...overrides } as ClientCase);
    const caseSave = () => caseModalPropsSpy.mock.lastCall![0].onSave as (patch: Partial<ClientCase>) => Promise<void>;
    const openCase = async () => { fireEvent.click(screen.getByRole('button', { name: 'Создать дело' })); await screen.findByTestId('case-modal'); return caseSave(); };

    it('case read owner: an old session cannot populate the open picker', async () => {
      const pending = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValue(pending.promise);
      render(<InvoiceModal {...propsFor()} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' }));
      await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce()); session.replace('actor');
      await act(async () => pending.resolve([createdCase({ title: 'Private old session case' })]));
      expect(screen.queryByText('Private old session case')).toBeNull();
    });

    it.each(['login', 'logout'] as const)('case read owner: ignores a pending %s success without a render', async change => {
      const pending = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValue(pending.promise);
      render(<InvoiceModal {...propsFor()} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce()); session.replace(change);
      await act(async () => pending.resolve([createdCase({ title: 'Private session list' })])); expect(screen.queryByText('Private session list')).toBeNull();
    });

    it('case read owner: never reveals an old server error in another session', async () => {
      const pending = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValue(pending.promise); render(<InvoiceModal {...propsFor()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce()); session.replace('actor');
      await act(async () => pending.reject(new Error('Private old case error'))); expect(screen.queryByText('Private old case error')).toBeNull();
    });

    it.each(['company', 'invoice', 'mode', 'closed', 'reopen', 'presentation', 'permission', 'permission-aba', 'visibility', 'unmount'] as const)('case read owner: pending list cannot follow %s', async change => {
      const pending = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValueOnce(pending.promise).mockResolvedValue([]);
      const props = propsFor(); const view = render(<InvoiceModal {...props} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce());
      if (change === 'company') view.rerender(<InvoiceModal {...props} defaultClientId={2} />);
      if (change === 'invoice') view.rerender(<InvoiceModal {...props} invoice={{ id: 92, clientId: 1, type: 'Income', lineItems: [] } as unknown as Invoice} />);
      if (change === 'mode') view.rerender(<InvoiceModal {...props} mode="edit" />);
      if (change === 'closed' || change === 'reopen') { view.rerender(<InvoiceModal {...props} open={false} />); if (change === 'reopen') view.rerender(<InvoiceModal {...props} />); }
      if (change === 'presentation') view.rerender(<InvoiceModal {...props} presentation="page" />);
      if (change === 'permission' || change === 'permission-aba' || change === 'visibility') {
        permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, ...(change === 'visibility' ? { viewScope: 'own' } : { canView: false }) } };
        view.rerender(<InvoiceModal {...props} />); if (change === 'permission-aba') { permissionState.value = null; view.rerender(<InvoiceModal {...props} />); }
      }
      if (change === 'unmount') view.unmount();
      await act(async () => pending.resolve([createdCase({ title: 'Private context case' })]));
      const picker = screen.queryByRole('button', { name: 'Выбрать дело' }) as HTMLButtonElement | null; if (picker && !picker.disabled) fireEvent.click(picker);
      expect(screen.queryByText('Private context case')).toBeNull();
    });

    it('case read owner: clears cached names on revocation and requests fresh data on restoration', async () => {
      vi.mocked(apiService.getCases).mockResolvedValueOnce([createdCase({ title: 'Previously visible case' })]).mockResolvedValue([createdCase({ id: 441, title: 'Newly visible case' })]);
      const props = propsFor(); const view = render(<InvoiceModal {...props} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await screen.findByText('Previously visible case');
      permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canView: false } }; view.rerender(<InvoiceModal {...props} />);
      expect(screen.queryByText('Previously visible case')).toBeNull(); expect(screen.getByRole('button', { name: 'Выбрать дело' })).toHaveProperty('disabled', true); expect(apiService.getCases).toHaveBeenCalledOnce();
      permissionState.value = null; view.rerender(<InvoiceModal {...props} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await screen.findByText('Newly visible case');
      expect(screen.queryByText('Previously visible case')).toBeNull(); expect(apiService.getCases).toHaveBeenCalledTimes(2);
    });

    it('case read owner: token renewal preserves a current read without another request', async () => {
      const pending = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValue(pending.promise); const props = propsFor(); const view = render(<InvoiceModal {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' })); await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce()); session.refresh(); view.rerender(<InvoiceModal {...props} />);
      await act(async () => pending.resolve([createdCase({ title: 'Current read case' })])); expect(await screen.findByText('Current read case')).toBeTruthy(); expect(apiService.getCases).toHaveBeenCalledOnce();
    });

    it.each(['session', 'accounts', 'cases'] as const)('case read owner: initial %s denial sends no case request', async denial => {
      if (denial === 'session') session.replace('logout');
      if (denial === 'accounts') permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: false, canCreate: false } };
      if (denial === 'cases') permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canView: false } };
      render(<InvoiceModal {...propsFor()} />); expect(screen.getByRole('button', { name: 'Выбрать дело' })).toHaveProperty('disabled', true); expect(apiService.getCases).not.toHaveBeenCalled();
    });

    it.each([{ value: [{ id: 0, clientId: 1 }] }, { value: [{ id: 445, clientId: 2, title: 'Foreign private case' }] }, { value: { items: [] } }])('case read owner: rejects malformed or foreign list %j', async ({ value }) => {
      vi.mocked(apiService.getCases).mockResolvedValue(value as unknown as ClientCase[]); render(<InvoiceModal {...propsFor()} />); fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' }));
      expect(await screen.findByText(/Не удалось подтвердить принадлежность списка дел/)).toBeTruthy(); expect(screen.queryByText('Foreign private case')).toBeNull();
    });

    it('case read owner: a saved case link survives denied lookup without being rewritten', async () => {
      permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canView: false } }; const props = propsFor();
      render(<InvoiceModal {...props} mode="edit" invoice={{ id: 91, clientId: 1, number: 'SAVED-LINK', date: '2026-10-31', type: 'Income', status: 'Pending', amount: 0, clientCaseId: 741, clientCaseTitle: 'Saved invoice case', lineItems: [] } as unknown as Invoice} />);
      fireEvent.submit(document.getElementById('invoice-edit-form')!); await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ clientCaseIds: [741] }))); expect(apiService.getCases).not.toHaveBeenCalled();
    });

    it('case creation owner: late response cannot enter a newly opened invoice', async () => {
      const pending = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValue(pending.promise);
      const props = propsFor(); const view = render(<InvoiceModal {...props} />); const save = await openCase();
      let result!: Promise<void>; act(() => { result = save({ title: 'Owned new case' }); });
      view.rerender(<InvoiceModal {...props} defaultClientId={2} />);
      await act(async () => { pending.resolve(createdCase()); await result.catch(() => undefined); });
      expect(props.onClientCaseCreated).not.toHaveBeenCalled(); expect(screen.queryByText('Owned new case')).toBeNull();
    });
    it.each(['closed', 'reopened', 'mode', 'invoice', 'presentation', 'unmount', 'case-permission', 'invoice-permission', 'permission-aba'] as const)('case creation owner: discards a pending response after %s', async change => {
      const pending = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValue(pending.promise);
      const props = propsFor(); const view = render(<InvoiceModal {...props} />); const save = await openCase();
      let result!: Promise<void>; act(() => { result = save({ title: 'Owned new case' }); });
      if (change === 'closed' || change === 'reopened') { view.rerender(<InvoiceModal {...props} open={false} />); if (change === 'reopened') view.rerender(<InvoiceModal {...props} />); }
      if (change === 'mode') view.rerender(<InvoiceModal {...props} mode="edit" />);
      if (change === 'invoice') view.rerender(<InvoiceModal {...props} invoice={{ id: 92, clientId: 1, type: 'Income', lineItems: [] } as unknown as Invoice} />);
      if (change === 'presentation') view.rerender(<InvoiceModal {...props} presentation="page" />);
      if (change === 'unmount') view.unmount();
      if (change === 'case-permission' || change === 'permission-aba') permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canCreate: false } };
      if (change === 'invoice-permission') permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canCreate: false } };
      if (change.includes('permission')) { view.rerender(<InvoiceModal {...props} />); if (change === 'permission-aba') { permissionState.value = null; view.rerender(<InvoiceModal {...props} />); } }
      await act(async () => { pending.resolve(createdCase()); await expect(result).rejects.toBeInstanceOf(StaleUiOperationError); });
      expect(props.onClientCaseCreated).not.toHaveBeenCalled(); expect(screen.queryByText('Owned new case')).toBeNull(); expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it.each(['login', 'actor', 'logout'] as const)('case creation owner: rejects %s response and old dispatch without a render', async change => {
      const pending = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValue(pending.promise);
      const props = propsFor(); render(<InvoiceModal {...props} />); const save = await openCase();
      let result!: Promise<void>; act(() => { result = save({ title: 'Owned new case' }); }); session.replace(change);
      await expect(save({ title: 'Second case' })).rejects.toBeInstanceOf(StaleUiOperationError);
      await act(async () => { pending.resolve(createdCase()); await expect(result).rejects.toBeInstanceOf(StaleUiOperationError); });
      expect(apiService.createCase).toHaveBeenCalledOnce(); expect(props.onClientCaseCreated).not.toHaveBeenCalled();
    });

    it('case creation owner: accepts token refresh, prevents duplicates and preserves the owner payload', async () => {
      const pending = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValue(pending.promise);
      const props = propsFor(); render(<InvoiceModal {...props} />); const save = await openCase();
      let result!: Promise<void>; act(() => { result = save({ title: ' Owned new case ' }); });
      await expect(save({ title: 'Duplicate' })).rejects.toBeInstanceOf(StaleUiOperationError); session.refresh();
      await act(async () => { pending.resolve(createdCase()); await result; });
      expect(apiService.createCase).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clientId: 1, legalEntityId: null, title: 'Owned new case' }));
      expect(props.onClientCaseCreated).toHaveBeenCalledExactlyOnceWith(createdCase()); expect(await screen.findByText('Owned new case')).toBeTruthy();
    });

    it.each([{ id: 0 }, { clientId: 2 }, { legalEntityId: 9 }] as const)('case creation owner: rejects a malformed or foreign result %j', async wrong => {
      vi.mocked(apiService.createCase).mockResolvedValue(createdCase(wrong)); const props = propsFor(); render(<InvoiceModal {...props} />); const save = await openCase();
      await act(async () => { await expect(save({ title: 'Owned new case' })).rejects.toThrow('принадлежность'); });
      expect(props.onClientCaseCreated).not.toHaveBeenCalled(); expect(screen.queryByText('Owned new case')).toBeNull(); expect(screen.getByTestId('case-modal')).toBeTruthy();
    });

    it('case creation owner: old finalization and close cannot unlock or close the next attempt', async () => {
      const first = createDeferred<ClientCase>(); const next = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
      const props = propsFor(); render(<InvoiceModal {...props} />); const oldSave = await openCase(); const oldClose = caseModalPropsSpy.mock.lastCall![0].onClose as () => void;
      let result!: Promise<void>; act(() => { result = oldSave({ title: 'Old case' }); }); act(() => oldClose());
      const newSave = await openCase(); let newResult!: Promise<void>; act(() => { newResult = newSave({ title: 'New case' }); });
      await act(async () => { first.resolve(createdCase({ title: 'Old case' })); await expect(result).rejects.toBeInstanceOf(StaleUiOperationError); });
      act(() => oldClose()); expect(screen.getByTestId('case-modal')).toBeTruthy(); await expect(newSave({ title: 'Duplicate' })).rejects.toBeInstanceOf(StaleUiOperationError);
      await act(async () => { next.resolve(createdCase({ id: 441, title: 'New case' })); await newResult; });
      expect(apiService.createCase).toHaveBeenCalledTimes(2); expect(props.onClientCaseCreated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 441 })); expect(await screen.findByText('New case')).toBeTruthy();
    });

    it('case creation owner: current failure preserves the editor and allows a deliberate retry', async () => {
      vi.mocked(apiService.createCase).mockRejectedValueOnce(new Error('Case creation refused')).mockResolvedValueOnce(createdCase()); const props = propsFor(); render(<InvoiceModal {...props} />); const save = await openCase();
      await act(async () => { await expect(save({ title: 'Owned new case' })).rejects.toThrow('Case creation refused'); }); expect(screen.getByTestId('case-modal')).toBeTruthy(); expect(props.onClientCaseCreated).not.toHaveBeenCalled();
      await act(async () => { await caseSave()({ title: 'Owned new case' }); }); expect(apiService.createCase).toHaveBeenCalledTimes(2); expect(props.onClientCaseCreated).toHaveBeenCalledOnce();
    });

    it('case creation owner: a late failure is not exposed in the new dialog', async () => {
      const pending = createDeferred<ClientCase>(); vi.mocked(apiService.createCase).mockReturnValue(pending.promise); const props = propsFor(); const view = render(<InvoiceModal {...props} />); const save = await openCase();
      let result!: Promise<void>; act(() => { result = save({ title: 'Owned new case' }); }); view.rerender(<InvoiceModal {...props} defaultClientId={2} />); await openCase();
      await act(async () => { pending.reject(new Error('Private old server failure')); await expect(result).rejects.toBeInstanceOf(StaleUiOperationError); }); expect(screen.queryByText('Private old server failure')).toBeNull(); expect(screen.getByTestId('case-modal')).toBeTruthy();
    });

    it.each(['case', 'invoice'] as const)('case creation owner: current %s denial disables creation and blocks a retained handler', async area => {
      const props = propsFor(); const view = render(<InvoiceModal {...props} />); const save = await openCase();
      permissionState.value = area === 'case' ? { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canCreate: false } } : { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canCreate: false } };
      view.rerender(<InvoiceModal {...props} />); expect(screen.getByRole('button', { name: 'Создать дело' })).toHaveProperty('disabled', true); expect(screen.queryByTestId('case-modal')).toBeNull();
      await expect(save({ title: 'Denied' })).rejects.toBeInstanceOf(StaleUiOperationError); expect(apiService.createCase).not.toHaveBeenCalled();
    });

    it.each(['success', 'failure'] as const)('case creation list: an older list %s cannot erase a confirmed new case', async outcome => {
      const list = createDeferred<ClientCase[]>(); vi.mocked(apiService.getCases).mockReturnValue(list.promise); vi.mocked(apiService.createCase).mockResolvedValue(createdCase());
      const props = propsFor(); render(<InvoiceModal {...props} />); await waitFor(() => expect(apiService.getCases).toHaveBeenCalledOnce()); const save = await openCase();
      await act(async () => { await save({ title: 'Owned new case' }); }); expect(await screen.findByText('Owned new case')).toBeTruthy();
      await act(async () => { if (outcome === 'success') list.resolve([]); else list.reject(new Error('Old private list error')); });
      expect(screen.getByText('Owned new case')).toBeTruthy(); expect(screen.queryByText('Old private list error')).toBeNull(); expect(props.onClientCaseCreated).toHaveBeenCalledOnce();
      fireEvent.change(screen.getByLabelText(/Номер сч/i), { target: { value: 'INV-CURRENT-CASE' } }); fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ clientCaseIds: [440] })));
    });

    it('case creation owner extra: accepts a current legal-entity expense case in StrictMode', async () => {
      const props = propsFor(); vi.mocked(apiService.createCase).mockResolvedValue(createdCase({ clientId: null, legalEntityId: 9 }));
      render(<StrictMode><InvoiceModal {...props} defaultClientId={undefined} defaultType="Expense" defaultLegalEntityId={9} legalEntities={[{ id: 9, shortName: 'Legal expense owner' } as LegalEntitySummary]} /></StrictMode>);
      const save = await openCase(); await act(async () => { await save({ title: 'Owned new case' }); });
      expect(apiService.createCase).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clientId: null, legalEntityId: 9 })); expect(props.onClientCaseCreated).toHaveBeenCalledOnce(); expect(await screen.findByText('Owned new case')).toBeTruthy();
    });

    it.each([true, false])('DOC-06 selects the complete expense owner for cases and responsibility (company %s)', async expenseCompany => {
      const props = propsFor();
      const owner = expenseCompany ? { clientId: null, legalEntityId: 1 } : { clientId: 1, legalEntityId: null };
      vi.mocked(apiService.createCase).mockResolvedValue(createdCase(owner));
      const client = { ...createTestClient(1, 'Физлицо'), responsibleUserId: 31 };
      const company = { id: 1, shortName: 'Организация', responsibleUserId: 32 } as LegalEntitySummary;
      render(<InvoiceModal {...props} clients={[client]} legalEntities={[company]} defaultType="Expense"
        defaultClientId={expenseCompany ? 1 : undefined} defaultLegalEntityId={expenseCompany ? undefined : 1}
        defaultExpenseClientId={expenseCompany ? undefined : 1} defaultExpenseLegalEntityId={expenseCompany ? 1 : undefined} />);
      await waitFor(() => expect(apiService.getCases).toHaveBeenCalledExactlyOnceWith({
        clientId: owner.clientId ?? undefined, legalEntityId: owner.legalEntityId ?? undefined,
      }));
      const save = await openCase();
      await act(async () => { await save({ title: 'Owned new case' }); });
      expect(apiService.createCase).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(owner));
      fireEvent.change(screen.getByLabelText(/Номер сч/i), { target: { value: 'EXP-MIXED' } });
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'Expense', clientId: owner.legalEntityId, legalEntityId: owner.clientId,
        expenseClientId: owner.clientId, expenseLegalEntityId: owner.legalEntityId,
        clientCaseIds: [440], responsibleIds: [expenseCompany ? 32 : 31],
      })));
    });

    it('DOC-06 keeps the selected expense case when only the supplier changes to a company', async () => {
      const props = propsFor();
      const company = { id: 9, shortName: 'Новый поставщик', isClientAndSupplier: true, clients: [] } as unknown as LegalEntitySummary;
      vi.mocked(apiService.getLegalEntities).mockResolvedValue([company]);
      vi.mocked(apiService.createCase).mockResolvedValue(createdCase({ clientId: 2 }));
      render(<InvoiceModal {...props} defaultType="Expense" defaultExpenseClientId={2} legalEntities={[company]} />);
      const save = await openCase();
      await act(async () => { await save({ title: 'Owned new case' }); });
      await screen.findByText('Owned new case');
      fireEvent.click(screen.getByRole('button', { name: /открыть выбор: поставщик/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Юридические лица' }));
      await selectPickerOption('Новый поставщик');
      fireEvent.change(screen.getByLabelText(/Номер сч/i), { target: { value: 'EXP-SWITCH' } });
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientId: null, legalEntityId: 9, expenseClientId: 2, expenseLegalEntityId: null, clientCaseIds: [440],
      })));
    });

    it.each([null, 1])('DOC-06 retains a legacy case of a legal expense owner when lookup is denied (supplier %s)', async clientId => {
      permissionState.value = { ...defaultRolePermissions, cases: { ...defaultRolePermissions.cases, canView: false } };
      const props = propsFor();
      const invoice = { id: 91, clientId, legalEntityId: clientId ? null : 1, expenseLegalEntityId: 1, number: 'EXP-LEGACY',
        date: '2026-10-31', type: 'Expense', status: 'Pending', amount: 0, clientCaseId: 741, clientCaseTitle: 'Saved case', lineItems: [] } as unknown as Invoice;
      render(<InvoiceModal {...props} mode="edit" invoice={invoice} defaultClientId={undefined} />);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientId, legalEntityId: invoice.legalEntityId, expenseClientId: null, expenseLegalEntityId: 1, clientCaseIds: [741],
      })));
      expect(apiService.getCases).not.toHaveBeenCalled();
    });

    it.each([null, 2])('DOC-06 preserves the saved expense client %s over conflicting picker defaults', async expenseClientId => {
      const props = propsFor();
      const invoice = { id: 92, clientId: 1, legalEntityId: null, expenseClientId, expenseLegalEntityId: null, number: 'EXP-EDIT',
        date: '2026-10-31', type: 'Expense', status: 'Pending', amount: 0, clientCaseId: 742, lineItems: [] } as unknown as Invoice;
      render(<InvoiceModal {...props} mode="edit" invoice={invoice} defaultLegalEntityId={12} defaultExpenseLegalEntityId={13} />);
      await waitFor(() => expect(apiService.getCases).toHaveBeenCalledExactlyOnceWith({
        clientId: expenseClientId ?? 1, legalEntityId: undefined,
      }));
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientId: 1, legalEntityId: null, expenseClientId, expenseLegalEntityId: null, clientCaseIds: [742],
      })));
    });

    it('DOC-06 does not add a default case when editing an invoice without one', async () => {
      const props = propsFor();
      const invoice = { id: 93, clientId: 1, number: 'EXP-NO-CASE', date: '2026-10-31', type: 'Expense',
        status: 'Pending', amount: 0, clientCaseId: null, lineItems: [] } as unknown as Invoice;
      render(<InvoiceModal {...props} mode="edit" invoice={invoice} defaultClientCaseId={742} />);
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientId: 1, clientCaseId: null, clientCaseIds: [],
      })));
    });

    it('DOC-06 rejects a case that also includes a different type of owner with the same ID', async () => {
      vi.mocked(apiService.getCases).mockResolvedValue([createdCase({ clientId: 1, legalEntityId: 1, title: 'Ambiguous case' })]);
      render(<InvoiceModal {...propsFor()} defaultType="Expense" defaultExpenseLegalEntityId={1} />);
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать дело' }));
      expect(await screen.findByText(/Не удалось подтвердить принадлежность списка дел/)).toBeTruthy();
      expect(screen.queryByText('Ambiguous case')).toBeNull();
    });

    it('creates and loads client cases for the expense client on expense invoices', async () => {
      const getCasesMock = vi.mocked(apiService.getCases);
      const createCaseMock = vi.mocked(apiService.createCase);
      const onClientCaseCreated = vi.fn();
      getCasesMock.mockResolvedValue([]);
      createCaseMock.mockResolvedValue({
        id: 441,
        clientId: 2,
        title: 'Case from invoice',
        description: 'Created from invoice',
        status: 'Open',
        createdAt: '2026-04-15T10:00:00Z',
      } as ClientCase);

      const invoice = {
        id: 820,
        invoiceEntityId: 820,
        number: '820',
        date: '2026-04-15',
        dueDate: '2026-04-20',
        amount: 5000,
        type: 'Expense',
        status: 'Pending',
        clientId: 1,
        expenseClientId: 2,
        lineItems: [{ name: 'Expense service', quantity: 1, unit: 'pcs', price: 5000 }],
      } as unknown as Invoice;

      render(
        <InvoiceModal
          open
          mode="edit"
          invoice={invoice}
          onClose={vi.fn()}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
          submitting={false}
          clients={[createTestClient(1, 'Client owner'), createTestClient(2, 'Expense supplier')]}
          responsibles={[]}
          lookupsLoading={false}
          relatedPayments={[]}
          onClientCaseCreated={onClientCaseCreated}
        />,
      );

      await waitFor(() => {
        expect(getCasesMock).toHaveBeenCalledWith({ clientId: 2 });
      });

      fireEvent.click(screen.getByRole('button', { name: 'Создать дело' }));
      fireEvent.click(await screen.findByRole('button', { name: 'submit-case' }));

      await waitFor(() => {
        expect(createCaseMock).toHaveBeenCalledWith(expect.objectContaining({
          clientId: 2,
          title: 'Case from invoice',
          status: 'Open',
        }));
      });

      expect(onClientCaseCreated).toHaveBeenCalledWith(expect.objectContaining({
        id: 441,
        clientId: 2,
        title: 'Case from invoice',
      }));
      expect(await screen.findByText('Case from invoice')).toBeTruthy();
    });

    it('submits a newly created client case with the invoice payload', async () => {
      const getCasesMock = vi.mocked(apiService.getCases);
      const createCaseMock = vi.mocked(apiService.createCase);
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      getCasesMock.mockResolvedValue([]);
      createCaseMock.mockResolvedValue({
        id: 442,
        clientId: 1,
        title: 'Case from invoice',
        description: 'Created from invoice',
        status: 'Open',
        createdAt: '2026-04-15T10:00:00Z',
      } as ClientCase);

      render(
        <InvoiceModal
          open
          mode="create"
          invoice={null}
          onClose={vi.fn()}
          onSubmit={onSubmit}
          submitting={false}
          clients={[createTestClient(1, 'Client owner')]}
          responsibles={[]}
          lookupsLoading={false}
          defaultClientId={1}
          relatedPayments={[]}
        />,
      );

      await waitFor(() => {
        expect(getCasesMock).toHaveBeenCalledWith({ clientId: 1 });
      });

      fireEvent.change(screen.getByLabelText(/Номер сч/i), {
        target: { value: 'INV-CASE-1' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Создать дело' }));
      fireEvent.click(await screen.findByRole('button', { name: 'submit-case' }));

      await waitFor(() => {
        expect(createCaseMock).toHaveBeenCalledWith(expect.objectContaining({
          clientId: 1,
          title: 'Case from invoice',
          status: 'Open',
        }));
      });

      expect(await screen.findByText('Case from invoice')).toBeTruthy();

      const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
      expect(form).toBeTruthy();
      fireEvent.submit(form!);

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
          number: 'INV-CASE-1',
          clientId: 1,
          clientCaseId: 442,
          clientCaseIds: [442],
        }));
      });
    });

  });

  it('keeps the default client case in the create payload when case options are incomplete', async () => {
    const getCasesMock = vi.mocked(apiService.getCases);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    getCasesMock.mockResolvedValue([]);

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Client owner')]}
        responsibles={[]}
        lookupsLoading={false}
        defaultClientId={1}
        defaultClientCaseId={901}
        relatedPayments={[]}
      />,
    );

    await waitFor(() => {
      expect(getCasesMock).toHaveBeenCalledWith({ clientId: 1 });
    });

    fireEvent.change(screen.getByLabelText(/Номер сч[её]та/i), {
      target: { value: 'INV-DEFAULT-CASE-1' },
    });

    const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        number: 'INV-DEFAULT-CASE-1',
        clientId: 1,
        clientCaseId: 901,
        clientCaseIds: [901],
      }));
    });
  });

  it('submits the chosen own company and branch atomically with a new income invoice', async () => {
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValueOnce([
      { id: 41, shortName: 'Своя компания', isDefault: true, branches: [{ id: 42, name: 'Офис', kind: 'Office' }] },
    ]);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<InvoiceModal open mode="create" invoice={null} onClose={vi.fn()} onSubmit={onSubmit} submitting={false}
      clients={[createTestClient(1, 'Контрагент')]} responsibles={[]} lookupsLoading={false} defaultClientId={1} relatedPayments={[]} />);

    fireEvent.change(await screen.findByLabelText('Подразделение-продавец'), { target: { value: '42' } });
    fireEvent.change(screen.getByLabelText(/Номер сч[её]та/i), { target: { value: 'INV-SELLER-1' } });
    fireEvent.submit(document.getElementById('invoice-edit-form') as HTMLFormElement);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ number: 'INV-SELLER-1', type: 'Income', sellerCompanyId: 41, sellerBranchId: 42 });
  });

  it.each([false, true])('applies the explicitly chosen balance amount and reuses the attempt after a lost response (%s)', async retry => {
    vi.mocked(apiService.getInvoiceCreationCredit).mockResolvedValue({
      clientId: 1, sellerCompanyId: 41, balance: 40000,
    });
    const props = { ...referenceProps(), defaultClientId: 1, clients: [createTestClient(1, 'Клиент с переплатой')] };
    if (retry) props.onSubmit.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<InvoiceModal {...props} />);
    fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'СЧ-ЗАЧЁТ' } });
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '50000' } });
    const checkbox = await screen.findByRole('checkbox', { name: 'Использовать переплату с баланса' });
    await waitFor(() => expect(checkbox).toHaveProperty('disabled', false));
    fireEvent.click(checkbox);
    expect(screen.getByLabelText('Сумма зачёта')).toHaveProperty('value', '40000,00');
    fireEvent.change(screen.getByLabelText('Сумма зачёта'), { target: { value: '40000,01' } });
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(expect.stringMatching(/Она должна укладываться в остаток/), expect.any(String)));
    expect(props.onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Сумма зачёта'), { target: { value: '12345,67' } });
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      number: 'СЧ-ЗАЧЁТ', amount: 50000, creationCredit: { requestId: expect.any(String), sellerCompanyId: 41, amount: 12345.67 },
    })));
    expect(props.onSubmit.mock.calls[0][0]).not.toHaveProperty('clientRequestId');
    expect(apiService.getClientBalance).not.toHaveBeenCalled();
    if (retry) {
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить сохранение счёта' }));
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledTimes(2));
      expect(props.onSubmit.mock.calls[1][0]).toEqual(props.onSubmit.mock.calls[0][0]);
    }
  });

  it('discards selected credit when the invoice seller changes', async () => {
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValueOnce([
      { id: 41, shortName: 'Продавец А', isDefault: true, branches: [] },
      { id: 51, shortName: 'Продавец Б', isDefault: false, branches: [] },
    ]);
    vi.mocked(apiService.getInvoiceCreationCredit).mockImplementation(async query => ({
      clientId: query.clientId, legalEntityId: query.legalEntityId,
      sellerCompanyId: query.sellerCompanyId ?? 41, balance: query.sellerCompanyId === 51 ? 0 : 40000,
    }));
    const props = { ...referenceProps(), defaultClientId: 1, clients: [createTestClient(1, 'Клиент с переплатой')] };
    render(<InvoiceModal {...props} />);
    fireEvent.change(await screen.findByLabelText('Номер счёта'), { target: { value: 'СЧ-ДРУГОЙ' } });
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '50000' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Использовать переплату с баланса' }));
    expect(screen.getByLabelText('Сумма зачёта')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Компания-продавец'), { target: { value: '51' } });
    await waitFor(() => expect(screen.queryByLabelText('Сумма зачёта')).toBeNull());
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
    expect(props.onSubmit.mock.calls[0][0]).toMatchObject({ number: 'СЧ-ДРУГОЙ', sellerCompanyId: 51 });
    expect(props.onSubmit.mock.calls[0][0]).not.toHaveProperty('creationCredit');
  });

  it('submits an expense invoice without an expense counterparty', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'External supplier')]}
        responsibles={[]}
        lookupsLoading={false}
        defaultClientId={1}
        defaultType="Expense"
        relatedPayments={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Номер сч/i), {
      target: { value: 'EXP-NO-CLIENT-1' },
    });

    const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        type: 'Expense',
        clientId: 1,
        expenseClientId: null,
        expenseLegalEntityId: null,
        clientCaseId: null,
        clientCaseIds: [],
      }));
    });
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('sellerCompanyId');
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('sellerBranchId');
    expect(onSubmit.mock.calls[0][0].clientRequestId).toEqual(expect.any(String));
  });

  it('opens the client case modal above the invoice overlay', async () => {
    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        defaultClientId={1}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Создать дело' }));

    expect(await screen.findByTestId('case-modal')).toBeTruthy();
    expect(caseModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      isOpen: true,
      overlayClassName: 'z-[2300]',
    }));
  });

  it('opens the client case modal above the invoice overlay in edit mode', async () => {
    const invoice = {
      id: 822,
      invoiceEntityId: 822,
      number: '822',
      date: '2026-04-15',
      dueDate: '2026-04-20',
      amount: 5000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      lineItems: [{ name: 'Услуга', quantity: 1, unit: 'шт', price: 5000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[createTestClient(1, 'Тестовый клиент')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Создать дело' }));

    expect(await screen.findByTestId('case-modal')).toBeTruthy();
    expect(caseModalPropsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      isOpen: true,
      overlayClassName: 'z-[2300]',
    }));
  });

  it('submits an empty client case list after unlinking the selected case from the invoice', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 821,
      invoiceEntityId: 821,
      number: '821',
      date: '2026-04-15',
      dueDate: '2026-04-20',
      amount: 5000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      clientCaseId: 441,
      clientCaseIds: [441],
      clientCases: [
        {
          id: 441,
          clientId: 1,
          title: 'Case Alpha',
          status: 'Open',
          createdAt: '2026-04-14T10:00:00Z',
        },
      ],
      lineItems: [{ name: 'Income service', quantity: 1, unit: 'pcs', price: 5000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Client owner')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Очистить' })[0]);
    const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: null,
        clientCaseIds: [],
      }));
    });
  });

  it('drops stale client cases that are not linked to the selected counterparty', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 822,
      invoiceEntityId: 822,
      number: '822',
      date: '2026-04-15',
      dueDate: '2026-04-20',
      amount: 5000,
      type: 'Income',
      status: 'Pending',
      clientId: 1,
      clientCaseId: 5,
      clientCaseIds: [5],
      clientCases: [
        {
          id: 5,
          clientId: 2,
          title: 'Foreign case',
          status: 'Open',
          createdAt: '2026-04-14T10:00:00Z',
        },
      ],
      lineItems: [{ name: 'Income service', quantity: 1, unit: 'pcs', price: 5000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        submitting={false}
        clients={[createTestClient(1, 'Selected client'), createTestClient(2, 'Other client')]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    const form = document.getElementById('invoice-edit-form') as HTMLFormElement | null;
    expect(form).toBeTruthy();
    fireEvent.submit(form!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: null,
        clientCaseIds: [],
      }));
    });
  });

  it.each(['allowed', 'export', 'disk-view', 'disk-create'] as const)('uses invoice image defaults for Yandex Disk and respects %s', async access => {
    permissionState.value = { ...defaultRolePermissions,
      accounts: { ...defaultRolePermissions.accounts, canView: true, canExport: access !== 'export' },
      yandexDisk: { ...defaultRolePermissions.yandexDisk, canView: access !== 'disk-view', canCreate: access !== 'disk-create' } };
    const invoice = { id: 660, number: '660', date: '2026-04-08', dueDate: '2026-05-07', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice;
    render(<InvoiceModal open mode="edit" presentation="page" invoice={invoice} onClose={vi.fn()} onSubmit={vi.fn()} submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} relatedPayments={[]} />);
    const button = await screen.findByRole('button', { name: 'Я.Диск' });
    expect((button as HTMLButtonElement).disabled).toBe(access !== 'allowed');
    fireEvent.click(button);
    if (access === 'allowed') await waitFor(() => expect(apiService.uploadInvoiceDocumentToYandexDisk).toHaveBeenCalledExactlyOnceWith(660, 'pdf'));
    else expect(apiService.uploadInvoiceDocumentToYandexDisk).not.toHaveBeenCalled();
  });

  describe('canonical delivery image defaults', () => {
    it.each(['Мессенджер', 'Э-подпись'])('does not send from %s after a rejected invoice PDF and permits only an explicit retry', async channel => {
      Object.assign(printAuthState.user.role, { name: 'admin' });
      const pdfRequest = channel === 'Э-подпись' ? [660, 'pdf', { signal: expect.any(AbortSignal) }] : [660, 'pdf'];
      const pdf = configureDocumentDeliveryTestApi('invoice', 660, 11);
      const download = vi.mocked(apiService.downloadInvoiceDocument); download.mockClear(); download.mockRejectedValueOnce(new Error('PDF недоступен')).mockResolvedValueOnce(pdf);
      const invoice = { id: 660, clientId: 11, number: '660', date: '2026-04-08', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice;
      render(<InvoiceModal open mode="edit" presentation="page" invoice={invoice} onClose={vi.fn()} onSubmit={vi.fn()} submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} relatedPayments={[]} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      if (channel === 'Мессенджер') { await screen.findAllByText(/Получатель PDF/); fireEvent.click(screen.getByLabelText(/Подтверждаю выбранный документ/)); }
      else { fireEvent.click(await screen.findByText('Подписант PDF')); fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/)); }
      const name = channel === 'Мессенджер' ? 'Подготовить и отправить' : 'Подготовить неизменяемую версию';
      fireEvent.click(screen.getByRole('button', { name })); await screen.findByText('PDF недоступен');
      expect(download).toHaveBeenCalledExactlyOnceWith(...pdfRequest);
      expect(apiService.prepareFinancialDocumentMessengerDelivery).not.toHaveBeenCalled(); expect(apiService.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled(); expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(channel === 'Мессенджер' ? apiService.queueMessengerDocumentDelivery : apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledOnce());
      expect(download.mock.calls).toEqual([pdfRequest, pdfRequest]);
    });
    it.each(['Мессенджер', 'Э-подпись'])('prepares the invoice PDF for %s without overriding saved image choices', async channel => {
      Object.assign(printAuthState.user.role, { name: 'admin' });
      const pdfRequest = channel === 'Э-подпись' ? [660, 'pdf', { signal: expect.any(AbortSignal) }] : [660, 'pdf'];
      const pdf = configureDocumentDeliveryTestApi('invoice', 660, 11);
      const download = vi.mocked(apiService.downloadInvoiceDocument); download.mockClear(); download.mockResolvedValueOnce(pdf);
      const invoice = { id: 660, clientId: 11, number: '660', date: '2026-04-08', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice;
      render(<InvoiceModal open mode="edit" presentation="page" invoice={invoice} onClose={vi.fn()} onSubmit={vi.fn()} submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} relatedPayments={[]} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      expect(download).not.toHaveBeenCalled();
      if (channel === 'Мессенджер') {
        await screen.findAllByText(/Получатель PDF/);
        expect((screen.getByRole('button', { name: /Подготовить и отправить/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранный документ/));
        fireEvent.click(screen.getByRole('button', { name: /Подготовить и отправить/ }));
        await waitFor(() => expect(apiService.queueMessengerDocumentDelivery).toHaveBeenCalledExactlyOnceWith(102));
        expect(apiService.prepareFinancialDocumentMessengerDelivery).toHaveBeenCalledExactlyOnceWith('invoice', 660, pdf, expect.objectContaining({ recipientBindingId: 8, confirmRecipientAndDocument: true }));
      } else {
        fireEvent.click(await screen.findByText('Подписант PDF'));
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/));
        fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
        await waitFor(() => expect(apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith('invoice', 660, pdf, expect.objectContaining({ clientId: 11, signerAccountIds: [7], confirmSnapshotAndSigners: true }), expect.any(AbortSignal)));
        expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      }
      expect(download).toHaveBeenCalledExactlyOnceWith(...pdfRequest);
    });
  });

  describe('delivery ownership', () => {
    it.each(['Мессенджер', 'Э-подпись'].flatMap(channel => ['document', 'user', 'role', 'scope', 'admin'].map(change => ({ channel, change }))))('closes $channel and discards confirmation after $change', async ({ channel, change }) => {
      Object.assign(printAuthState.user.role, { name: 'admin' });
      const current = { ...props(), invoice: { ...props().invoice, clientId: 11 } };
      const view = render(<InvoiceModal {...current} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      const title = channel === 'Мессенджер' ? 'Отправка документа в мессенджер' : 'Электронная подпись';
      expect(await screen.findByLabelText(title)).toBeTruthy();
      if (change === 'admin') Object.assign(printAuthState.user.role, { name: 'employee' });
      view.rerender(<InvoiceModal {...changeOwner(change, current)} />);
      await waitFor(() => expect(screen.queryByLabelText(title)).toBeNull());
      Object.assign(printAuthState.user, { id: 7, role: { id: 1, name: 'admin' } });
      permissionState.value!.accounts.viewScope = 'all';
      view.rerender(<InvoiceModal {...current} />);
      expect(screen.queryByLabelText(title)).toBeNull();
    });
    const props = () => ({ open: true, mode: 'edit' as const, presentation: 'page' as const,
      invoice: { id: 660, number: '660', date: '2026-04-08', dueDate: '2026-05-07', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice,
      onClose: vi.fn(), onSubmit: vi.fn(), submitting: false, clients: [], responsibles: [], lookupsLoading: false, relatedPayments: [] });
    beforeEach(() => {
      permissionState.value = { ...defaultRolePermissions, accounts: { ...defaultRolePermissions.accounts, canView: true, canExport: true, viewScope: 'all' }, yandexDisk: { ...defaultRolePermissions.yandexDisk, canView: true, canCreate: true } };
      vi.mocked(apiService.sendInvoiceByEmail).mockReset().mockResolvedValue({ sent: true, recipient: 'client@example.test', fileName: 'invoice.docx', format: 'word' });
    });
    const changeOwner = (change: string, current: ReturnType<typeof props>) => {
      if (change === 'user') printAuthState.user = { id: 8, role: { id: 1 } };
      if (change === 'role') printAuthState.user = { id: 7, role: { id: 2 } };
      if (change === 'export') permissionState.value!.accounts.canExport = false;
      if (change === 'view') permissionState.value!.accounts.canView = false;
      if (change === 'scope') permissionState.value!.accounts.viewScope = 'own';
      if (change === 'close') return { ...current, open: false };
      if (change === 'document') return { ...current, invoice: { ...current.invoice, id: 661, number: '661' } };
      return { ...current };
    };
    it.each(['document', 'user', 'role', 'export', 'view', 'scope', 'close', 'unmount'] as const)('rejects a pending email confirmation after %s', async change => {
      const pending = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(pending.promise);
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }));
      expect(confirmMock).toHaveBeenCalledOnce(); const next = changeOwner(change, current);
      if (change === 'unmount') view.unmount(); else view.rerender(<InvoiceModal {...next} />);
      await act(async () => pending.resolve(true));
      expect(apiService.sendInvoiceByEmail).not.toHaveBeenCalled(); expect(toastSuccessMock).not.toHaveBeenCalled();
    });
    it.each(['email-success', 'email-error', 'disk-success', 'disk-error'] as const)('ignores %s after a scope change', async action => {
      const pending = createDeferred<never>(); confirmMock.mockResolvedValue(true);
      const send = vi.mocked(action.startsWith('email') ? apiService.sendInvoiceByEmail : apiService.uploadInvoiceDocumentToYandexDisk);
      send.mockReturnValueOnce(pending.promise);
      const current = props(); const view = render(<InvoiceModal {...current} />);
      fireEvent.click(await screen.findByRole('button', { name: action.startsWith('email') ? 'Отправить' : 'Я.Диск' }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      view.rerender(<InvoiceModal {...changeOwner('scope', current)} />);
      await act(async () => { if (action.endsWith('error')) pending.reject(new Error('stale delivery failure')); else pending.resolve({ path: '/old' } as never); });
      expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
      expect(screen.queryByText('stale delivery failure')).toBeNull();
    });
    it('sends only the current invoice and serializes email with disk delivery', async () => {
      const pending = createDeferred<boolean>(); confirmMock.mockReturnValueOnce(pending.promise);
      render(<InvoiceModal {...props()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }));
      const disk = screen.getByRole('button', { name: 'Я.Диск' });
      expect((disk as HTMLButtonElement).disabled).toBe(true); fireEvent.click(disk);
      await act(async () => pending.resolve(true));
      expect(apiService.sendInvoiceByEmail).toHaveBeenCalledExactlyOnceWith(660, { format: 'word', email: undefined });
      expect(apiService.uploadInvoiceDocumentToYandexDisk).not.toHaveBeenCalled();
      expect(toastSuccessMock).toHaveBeenCalledOnce();
    });
  });

  describe('invoice document defaults', () => {
    it.each(['back', 'fallback', 'header', 'cancel'] as const)('invoice exit owner stops deferred printing before the %s callback', async exit => {
      const session = documentCopyTestSession();
      let popup: Window | undefined;
      const leave = vi.fn(() => { popup?.document.querySelector('iframe')?.dispatchEvent(new Event('load')); });
      try {
        const current = { ...props(), onClose: leave, ...(exit === 'back' ? { onBack: leave } : {}) };
        const view = render(<InvoiceModal {...current} />); const dialog = choose('print');
        await waitFor(() => expect((dialog.getByRole('button', { name: 'Печатать' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
        const opened = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
        popup = opened;
        await waitFor(() => expect(opened.document.querySelector('iframe')?.src).toBe('blob:test'));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
        if (exit === 'header' || exit === 'cancel') view.rerender(<InvoiceModal {...current} presentation="modal" />);
        fireEvent.click(screen.getByRole('button', { name: exit === 'header' ? 'Закрыть' : exit === 'cancel' ? 'Отмена' : 'Назад' }));
        expect(leave).toHaveBeenCalledOnce();
        expect(opened.document.querySelector('iframe')?.contentWindow?.print).not.toHaveBeenCalled();
        expect(opened.close).toHaveBeenCalledOnce();
        expect(apiService.prepareDocumentPrint).toHaveBeenCalledOnce(); expect(current.onSubmit).not.toHaveBeenCalled();
      } finally { session.restore(); }
    });

    it.each(['success', 'error', 'confirmation'] as const)('invoice exit owner ignores a pending delivery %s after page back', async result => {
      permissionState.value = { ...defaultRolePermissions,
        accounts: { ...defaultRolePermissions.accounts, canView: true, canExport: true, viewScope: 'all' },
        yandexDisk: { ...defaultRolePermissions.yandexDisk, canView: true, canCreate: true } };
      const pending = createDeferred<never>(); const leave = vi.fn();
      if (result === 'confirmation') confirmMock.mockReturnValueOnce(pending.promise);
      else vi.mocked(apiService.uploadInvoiceDocumentToYandexDisk).mockReturnValueOnce(pending.promise);
      render(<InvoiceModal {...props()} onBack={leave} />);
      fireEvent.click(await screen.findByRole('button', { name: result === 'confirmation' ? 'Отправить' : 'Я.Диск' }));
      if (result === 'confirmation') expect(confirmMock).toHaveBeenCalledOnce();
      else await waitFor(() => expect(apiService.uploadInvoiceDocumentToYandexDisk).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Назад' })); expect(leave).toHaveBeenCalledOnce();
      await act(async () => { if (result === 'error') pending.reject(new Error('former delivery error')); else pending.resolve((result === 'confirmation' ? true : { path: '/old' }) as never); });
      expect(apiService.sendInvoiceByEmail).not.toHaveBeenCalled(); expect(toastSuccessMock).not.toHaveBeenCalled(); expect(toastErrorMock).not.toHaveBeenCalled();
    });

    it.each((['print', 'word'] as const).flatMap(format => (['login', 'refresh'] as const).map(mode => ({ format, mode }))))('copy session expansion handles invoice $format after $mode', async ({ format, mode }) => {
      const session = documentCopyTestSession(); const pending = createDeferred<Blob>();
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const operation = vi.mocked(format === 'print' ? apiService.prepareDocumentPrint : apiService.downloadInvoiceDocument);
      try {
        operation.mockClear().mockReturnValueOnce(pending.promise);
        render(<InvoiceModal {...props()} />); const dialog = choose(format);
        const label = format === 'print' ? 'Печатать' : 'Скачать Word';
        await waitFor(() => expect((dialog.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(dialog.getByRole('button', { name: label })); expect(operation).toHaveBeenCalledOnce();
        if (mode === 'login') session.replace(); else session.refresh();
        await act(async () => pending.resolve(new Blob(['current copy'], { type: 'application/pdf' })));
        if (format === 'print') {
          const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
          if (mode === 'login') { expect(popup.close).toHaveBeenCalledOnce(); expect(popup.document.querySelector('iframe')).toBeNull(); }
          else expect(popup.document.querySelector('iframe')?.src).toBe('blob:test');
        } else expect(click).toHaveBeenCalledTimes(mode === 'login' ? 0 : 1);
      } finally { click.mockRestore(); session.restore(); }
    });

    it('refuses to print a response that is not a PDF', async () => {
      vi.mocked(apiService.prepareDocumentPrint).mockResolvedValueOnce(new Blob(['unexpected HTML'], { type: 'text/html' }));
      render(<InvoiceModal {...props()} />);
      const dialog = choose('print');
      await waitFor(() => expect((dialog.getByRole('button', { name: 'Печатать' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));

      const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
      await waitFor(() => expect(popup.close).toHaveBeenCalledOnce());
      expect(popup.document.querySelector('iframe')).toBeNull();
      expect(popup.print).not.toHaveBeenCalled();
    });

    it.each(['login', 'scope', 'refresh'] as const)('copy session expansion checks deferred invoice printing on %s', async mode => {
      const session = documentCopyTestSession();
      try {
        const current = props(); const view = render(<InvoiceModal {...current} />); const dialog = choose('print');
        await waitFor(() => expect((dialog.getByRole('button', { name: 'Печатать' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
        const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
        await waitFor(() => expect(popup.document.querySelector('iframe')?.src).toBe('blob:test'));
        const frame = popup.document.querySelector('iframe')!;
        expect(frame.onload).toBeTypeOf('function');
        expect(popup.print).not.toHaveBeenCalled();
        if (mode === 'login') session.replace();
        if (mode === 'refresh') session.refresh();
        if (mode === 'scope') view.rerender(<InvoiceModal {...changeOwner('scope', current)} />);
        act(() => {
          frame.dispatchEvent(new Event('load'));
          frame.dispatchEvent(new Event('load'));
        });
        expect(frame.contentWindow?.print).toHaveBeenCalledTimes(mode === 'refresh' ? 1 : 0);
        expect(popup.print).not.toHaveBeenCalled();
        expect(popup.close).toHaveBeenCalledTimes(mode === 'refresh' ? 0 : 1);
      } finally { session.restore(); }
    });

    it('copy session expansion closes the invoice dialog on a same-user replacement login', async () => {
      const session = documentCopyTestSession();
      try {
        const current = props(); const view = render(<InvoiceModal {...current} />); choose('pdf');
        session.replace(); view.rerender(<InvoiceModal {...current} />);
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { session.restore(); }
    });

    it('copy session expansion refuses to open invoice defaults from a former login', async () => {
      const session = documentCopyTestSession();
      try {
        render(<InvoiceModal {...props()} />); session.replace();
        fireEvent.click(screen.getByRole('button', { name: /^Скачать/ }));
        const choice = screen.queryByRole('button', { name: 'Счет: PDF по настройкам' });
        if (choice) fireEvent.click(choice);
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
        expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
      } finally { session.restore(); }
    });
    it('copy session fences a late invoice PDF before auth rerender', async () => {
      const session = documentCopyTestSession(); const pending = createDeferred<Blob>();
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        vi.mocked(apiService.downloadInvoiceDocument).mockClear().mockReturnValueOnce(pending.promise);
        render(<InvoiceModal {...props()} />); const dialog = choose('pdf');
        await waitFor(() => expect((dialog.getByRole('button', { name: 'Скачать PDF' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(dialog.getByRole('button', { name: 'Скачать PDF' }));
        expect(apiService.downloadInvoiceDocument).toHaveBeenCalledOnce(); session.replace();
        await act(async () => pending.resolve(new Blob(['late copy'])));
        expect(click).not.toHaveBeenCalled();
      } finally { click.mockRestore(); session.restore(); }
    });
    const templates = [{ label: 'Счет', key: undefined }, { label: 'Счет-договор', key: 'invoice-offer' }, { label: 'Заказ', key: 'invoice-order' }];
    const props = () => ({ open: true, mode: 'edit' as const, presentation: 'page' as const,
      invoice: { id: 660, number: '660', date: '2026-04-08', dueDate: '2026-05-07', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice,
      onClose: vi.fn(), onSubmit: vi.fn(), submitting: false, clients: [], responsibles: [], lookupsLoading: false, relatedPayments: [] });
    const choose = (format: 'print' | 'pdf' | 'word', index = 0) => {
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? /^Печать/ : /^Скачать/ }));
      if (format === 'print') fireEvent.click(screen.getAllByRole('button', { name: 'По настройкам документа' })[index]);
      else fireEvent.click(screen.getByRole('button', { name: `${templates[index].label}: ${format === 'pdf' ? 'PDF' : 'Word'} по настройкам` }));
      return within(screen.getByRole('dialog', { name: 'Изображения в документе' }));
    };
    const changeOwner = (action: string, current: ReturnType<typeof props>) => {
      if (['revoke', 'hide', 'scope'].includes(action)) permissionState.value = { ...defaultRolePermissions,
        accounts: { ...defaultRolePermissions.accounts, canExport: action !== 'revoke', canView: action !== 'hide', viewScope: action === 'scope' ? 'own' : 'all' } };
      if (action === 'user') printAuthState.user = { id: 8, role: { id: 1 } };
      if (action === 'role') printAuthState.user = { id: 7, role: { id: 2 } };
      if (action === 'close') return { ...current, open: false };
      if (action === 'change') return { ...current, invoice: { ...current.invoice, id: 661, number: '661' } };
      return { ...current };
    };

    it.each(templates.flatMap((template, index) => (['print', 'pdf', 'word'] as const).map(format => ({ template, index, format }))))('loads saved choices for $template.label $format and applies edits only to its copy', async ({ template, index, format }) => {
      const choices = { includeLogo: false, includeSeal: true, includeSignature: false };
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockResolvedValueOnce(choices);
      const download = vi.mocked(apiService.downloadInvoiceDocument); download.mockClear();
      if (format !== 'print') download.mockResolvedValueOnce(Object.assign(new Blob(['print copy']), { text: async () => 'print copy' }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        const current = props(); render(<InvoiceModal {...current} />);
        const dialog = choose(format, index);
        const label = format === 'print' ? 'Печатать' : `Скачать ${format === 'pdf' ? 'PDF' : 'Word'}`;
        await waitFor(() => expect((dialog.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(false));
        expect(apiService.getDocumentImagePrintDefaults).toHaveBeenCalledExactlyOnceWith('invoices', 660, expect.any(AbortSignal));
        expect(download).not.toHaveBeenCalled();
        expect(apiService.prepareDocumentPrint).not.toHaveBeenCalled();
        if (format === 'print') expect(dialog.getByText(/Отмена в системном окне печати/)).toBeTruthy();
        expect((dialog.getByLabelText('Печать') as HTMLInputElement).checked).toBe(true);
        fireEvent.click(dialog.getByLabelText('Подпись')); fireEvent.click(dialog.getByRole('button', { name: label }));
        const options = { includeLogo: false, includeSeal: true, includeSignature: true, ...(template.key ? { templateKey: template.key } : {}), signal: expect.any(AbortSignal) };
        if (format === 'print') {
          await waitFor(() => expect(apiService.prepareDocumentPrint).toHaveBeenCalledExactlyOnceWith('invoices', 660, options));
          expect(download).not.toHaveBeenCalled();
        } else await waitFor(() => expect(download).toHaveBeenCalledExactlyOnceWith(660, format, options));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
        expect(current.onSubmit).not.toHaveBeenCalled(); expect(choices.includeSignature).toBe(false);
        if (format === 'print') expect(vi.mocked(window.open).mock.results.at(-1)!.value.document.querySelector('iframe')?.src).toBe('blob:test');
      } finally { click.mockRestore(); }
    });

    it.each(['change', 'close', 'revoke', 'hide', 'user', 'role', 'scope'])('aborts defaults and ignores the former owner on %s', async action => {
      let finish!: (value: { includeLogo: boolean; includeSeal: boolean; includeSignature: boolean }) => void;
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      vi.mocked(apiService.downloadInvoiceDocument).mockClear();
      const current = props(); const view = render(<InvoiceModal {...current} />); choose('pdf');
      const signal = vi.mocked(apiService.getDocumentImagePrintDefaults).mock.calls[0][2]!;
      view.rerender(<InvoiceModal {...changeOwner(action, current)} />);
      expect(signal.aborted).toBe(true);
      await act(async () => finish({ includeLogo: true, includeSeal: true, includeSignature: true }));
      expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      expect(apiService.downloadInvoiceDocument).not.toHaveBeenCalled(); expect(current.onSubmit).not.toHaveBeenCalled();
    });

    it.each(['revoke', 'hide', 'user', 'role', 'scope'])('rejects a late file after print authority changes on %s', async action => {
      let finish!: (value: Blob) => void;
      const download = vi.mocked(apiService.downloadInvoiceDocument); download.mockClear();
      download.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        const current = props(); const view = render(<InvoiceModal {...current} />); const dialog = choose('pdf');
        await waitFor(() => expect((dialog.getByRole('button', { name: 'Скачать PDF' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(dialog.getByRole('button', { name: 'Скачать PDF' }));
        await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
        const signal = download.mock.calls[0][2]!.signal!;
        view.rerender(<InvoiceModal {...changeOwner(action, current)} />);
        expect(signal.aborted).toBe(true);
        await act(async () => finish(new Blob(['private former copy'])));
        expect(click).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { click.mockRestore(); }
    });

    it.each(['change', 'close', 'revoke', 'hide', 'user', 'role', 'scope', 'cancel'])('closes only the pending print window immediately on %s', async action => {
      let finish!: (value: Blob) => void;
      vi.mocked(apiService.prepareDocumentPrint).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const current = props(); const view = render(<InvoiceModal {...current} />); const dialog = choose('print');
      await waitFor(() => expect((dialog.getByRole('button', { name: 'Печатать' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      await waitFor(() => expect(apiService.prepareDocumentPrint).toHaveBeenCalledTimes(1));
      const signal = vi.mocked(apiService.prepareDocumentPrint).mock.calls[0][2].signal!;
      const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
      expect(popup.document.querySelector('iframe')).toBeNull();
      if (action === 'cancel') fireEvent.click(dialog.getByRole('button', { name: 'Отмена' }));
      else view.rerender(<InvoiceModal {...changeOwner(action, current)} />);
      expect(signal.aborted).toBe(true); expect(popup.close).toHaveBeenCalled();
      await act(async () => finish(new Blob(['former private print'], { type: 'application/pdf' })));
      expect(popup.document.querySelector('iframe')).toBeNull();
      expect(popup.print).not.toHaveBeenCalled(); expect(current.onSubmit).not.toHaveBeenCalled();
    });

    it('does not prepare a print snapshot if the browser blocks its window', async () => {
      vi.mocked(window.open).mockReturnValueOnce(null);
      const current = props(); render(<InvoiceModal {...current} />); const dialog = choose('print');
      await waitFor(() => expect((dialog.getByRole('button', { name: 'Печатать' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      expect((await dialog.findByRole('alert')).textContent).toContain('окно печати');
      expect(apiService.prepareDocumentPrint).not.toHaveBeenCalled();
    });

    it('keeps an explicit old menu choice independent of profile loading', async () => {
      const current = props(); render(<InvoiceModal {...current} />);
      fireEvent.click(screen.getByRole('button', { name: /^Скачать/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Счет: PDF без подписи и печати' }));
      expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
      expect((within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByLabelText('Логотип') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    });
  });

  it.each([
    { format: 'pdf', label: 'PDF' },
    { format: 'word', label: 'Word' },
  ])('keeps the $label invoice download alive until the browser consumes it', async ({ format, label }) => {
    const downloadMock = vi.mocked(apiService.downloadInvoiceDocument);
    downloadMock.mockClear();
    const clicks: { connected: boolean; filename: string; href: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ connected: this.isConnected, filename: this.download, href: this.href });
    });

    const invoice = {
      id: 551,
      invoiceEntityId: 551,
      number: '551',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 18000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 18000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Скачать/i }));
    fireEvent.click(screen.getByRole('button', { name: `Счет: ${label} без подписи и печати` }));
    expect(downloadMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `Скачать ${label}` }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith(551, format, { includeLogo: true, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal) });
      expect(click).toHaveBeenCalledTimes(1);
    });
    expect(clicks[0]).toMatchObject({ connected: true, href: 'blob:test' });
    expect(clicks[0].filename).toMatch(format === 'pdf' ? /\.pdf$/ : /\.docx$/);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(document.querySelector('a[download]')).toBeNull();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test'), { timeout: 2000 });
  });

  it('downloads invoice offer with the offer template', async () => {
    const downloadMock = vi.mocked(apiService.downloadInvoiceDocument);
    downloadMock.mockClear();

    const invoice = {
      id: 553,
      invoiceEntityId: 553,
      number: '553',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 18000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 18000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Скачать/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Счет-договор: PDF без подписи и печати' }));
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF' }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith(553, 'pdf', {
        includeLogo: true, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal),
        templateKey: 'invoice-offer',
      });
    });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Скачать/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Заказ: PDF без подписи и печати' }));
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF' }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith(553, 'pdf', {
        includeLogo: true, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal),
        templateKey: 'invoice-order',
      });
    });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Скачать/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Счет-договор: Word с подписью и печатью' }));
    fireEvent.click(screen.getByRole('button', { name: 'Скачать Word' }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith(553, 'word', {
        includeLogo: true, includeSeal: true, includeSignature: true, signal: expect.any(AbortSignal),
        templateKey: 'invoice-offer',
      });
    });
  });

  describe('invoice VAT column', () => {
    const key = 'pp.accounts.7.invoiceVatColumn.v1';
    const toggle = () => screen.getByRole('checkbox', { name: 'НДС' });
    afterEach(() => localStorage.removeItem(key));

    it('remembers the column for this user on invoices without rates, independently of bulk editing', async () => {
      const props = referenceProps();
      const view = render(<InvoiceModal {...props} />);
      expect(toggle()).toHaveProperty('checked', false);
      expect(screen.queryByTestId('line-item-vat-rate')).toBeNull();
      fireEvent.click(toggle());
      expect(screen.getByTestId('line-item-vat-rate')).toHaveProperty('value', '');
      expect(screen.getByLabelText('Общая ставка НДС')).toHaveProperty('checked', false);
      expect(screen.queryByText('Применить ко всем позициям')).toBeNull();
      view.rerender(<InvoiceModal {...props} open={false} />);
      view.rerender(<InvoiceModal {...props} />);
      expect(toggle()).toHaveProperty('checked', true);
      printAuthState.user = { id: 8, role: { id: 1 } };
      baseAuthSession.replace('actor');
      view.rerender(<InvoiceModal {...props} />);
      expect(toggle()).toHaveProperty('checked', false);
      expect(screen.queryByTestId('line-item-vat-rate')).toBeNull();
      await act(async () => {});
    });

    it('saves unspecified rates as null after hiding VAT and loads the current print preview on reopen', async () => {
      localStorage.setItem(key, 'true');
      const props = paymentReadProps();
      const invoice = {
        ...props.invoice, type: 'Income' as const, description: 'Условия по НДС согласованы в договоре.',
        lineItems: [
          { name: 'Подготовка документов', quantity: 2, unit: 'ч', price: 300, vatRate: null },
          { name: 'Проверка документов', quantity: 1, unit: 'ч', price: 400 },
        ],
      };
      const view = render(<InvoiceModal {...props} invoice={invoice} presentation="page" />);
      const frameTitle = `Печатный шаблон счета ${invoice.number}`;
      await screen.findByTitle(frameTitle);
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
      expect(toggle()).toHaveProperty('checked', true);
      expect(screen.getAllByTestId('line-item-vat-rate').map(input => (input as HTMLSelectElement).value)).toEqual(['', '']);
      fireEvent.click(toggle());
      expect(screen.queryByTestId('line-item-vat-rate')).toBeNull();
      expect(screen.queryByText(/Колонка НДС скрыта/)).toBeNull();
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
      const saved = props.onSubmit.mock.lastCall![0] as InvoiceInput;
      expect(saved).toMatchObject({ amount: 1000, description: invoice.description });
      expect(saved.lineItems).toMatchObject(invoice.lineItems.map(row => ({ ...row, vatRate: null })));

      view.rerender(<InvoiceModal {...props} invoice={invoice} presentation="page" open={false} />);
      const savedPreview = `<html><body><p>${invoice.description}</p><p>Итого 1 000 ₽</p></body></html>`;
      vi.mocked(apiService.getInvoicePreview).mockResolvedValueOnce(new Blob([savedPreview], { type: 'text/html' }));
      view.rerender(<InvoiceModal {...props} invoice={{ ...invoice, lineItems: saved.lineItems }} presentation="page" />);
      const frame = await screen.findByTitle(frameTitle);
      expect(apiService.getInvoicePreview).toHaveBeenCalledTimes(2);
      expect(apiService.getInvoicePreview).toHaveBeenLastCalledWith(invoice.id);
      expect(frame.getAttribute('srcdoc')).toBe(savedPreview);
      const preview = within(screen.getByRole('region', { name: 'Позиции счета' }));
      expect(preview.getAllByRole('listitem')).toHaveLength(2);
      expect(preview.queryByText(/НДС/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
      expect(toggle()).toHaveProperty('checked', false);
      expect(screen.queryByTestId('line-item-vat-rate')).toBeNull();
    });

    it('reveals existing rates and keeps mixed rates, the invoice amount and the internal flag when saving with the column hidden', async () => {
      localStorage.setItem(key, 'false');
      const props = paymentReadProps();
      const lineItems = ['none', '0', '20', null].map((vatRate, index) => ({
        name: `Услуга ${index + 1}`, quantity: 1, unit: 'шт', price: 250, vatRate,
      }));
      const invoice = { ...props.invoice, lineItems };
      render(<InvoiceModal {...props} invoice={invoice} presentation="page" />);
      const preview = await screen.findByRole('region', { name: 'Позиции счета' });
      expect(within(preview).getByText(/НДС 20%$/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
      expect(toggle()).toHaveProperty('checked', true);
      expect(localStorage.getItem(key)).toBe('false');
      const rows = within(screen.getByRole('region', { name: 'Позиции счета' }));
      fireEvent.change(rows.getAllByTestId('line-item-vat-rate')[2], { target: { value: '22' } });
      fireEvent.click(toggle());
      expect(rows.queryByTestId('line-item-vat-rate')).toBeNull();
      expect(screen.getByText(/Колонка НДС скрыта.*сохранятся в счёте и стандартном PDF/)).toBeTruthy();
      for (const label of ['Без НДС', 'НДС 0%', 'НДС 22%', 'Ставка НДС не задана']) {
        expect(rows.getByText(label)).toBeTruthy();
      }
      fireEvent.click(toggle());
      expect(rows.getAllByTestId('line-item-vat-rate').map(input => (input as HTMLSelectElement).value))
        .toEqual(['none', '0', '22', '']);
      fireEvent.click(toggle());
      expect(screen.getByText(/Внутренняя отметка для сотрудников/)).toBeTruthy();
      expect(screen.queryByText(/В печатной форме появится отдельная пометка/)).toBeNull();
      fireEvent.click(screen.getByRole('checkbox', { name: /Счет не для бухгалтерии/ }));
      fireEvent.submit(document.getElementById('invoice-edit-form')!);
      await waitFor(() => expect(props.onSubmit).toHaveBeenCalledOnce());
      const saved = props.onSubmit.mock.lastCall![0] as InvoiceInput;
      expect(saved).toMatchObject({ amount: 1000, isNotForAccounting: true });
      expect(saved.lineItems?.map(item => item.vatRate)).toEqual(['none', '0', '22', null]);
    });

    it('keeps the toggle usable without browser storage', async () => {
      const { getItem, setItem } = Storage.prototype;
      const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
        if (name === key) throw new Error('unavailable');
        return getItem.call(this, name);
      });
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
        if (name === key) throw new Error('unavailable');
        setItem.call(this, name, value);
      });
      try {
        render(<InvoiceModal {...referenceProps()} />);
        expect(toggle()).toHaveProperty('checked', false);
        fireEvent.click(toggle());
        expect(screen.getByTestId('line-item-vat-rate')).toHaveProperty('value', '');
        expect(read).toHaveBeenCalledWith(key);
        expect(write).toHaveBeenCalledWith(key, 'true');
        await act(async () => {});
      } finally {
        read.mockRestore();
        write.mockRestore();
      }
    });
  });

  it('previews the unit price discount and common VAT before applying and can undo both', async () => {
    const save = vi.fn();
    render(<InvoiceModal open mode="create" invoice={null} onClose={vi.fn()} onSubmit={save}
      submitting={false} clients={[]} responsibles={[]} lookupsLoading={false} relatedPayments={[]} />);
    const price = screen.getByLabelText('Цена');
    fireEvent.change(price, { target: { value: '100' } });
    fireEvent.blur(price);
    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: '2' } });
    fireEvent.click(screen.getByLabelText('Скидка'));
    fireEvent.change(screen.getByLabelText('Скидка в процентах'), { target: { value: '10,5' } });
    fireEvent.click(screen.getByLabelText('Общая ставка НДС'));
    expect(screen.getByRole('checkbox', { name: 'НДС' })).toHaveProperty('checked', true);
    expect(localStorage.getItem('pp.accounts.7.invoiceVatColumn.v1')).toBeNull();
    const apply = screen.getByRole('button', { name: 'Применить ко всем позициям' });
    expect(apply).toHaveProperty('disabled', true);
    const [common, line] = screen.getAllByTestId('line-item-vat-rate');
    fireEvent.change(common, { target: { value: 'none' } });
    fireEvent.change(price, { target: { value: '100,0000000000000001' } });
    expect(apply).toHaveProperty('disabled', true);
    fireEvent.change(price, { target: { value: '100,00' } });
    expect(screen.getByText(/К оплате после применения 179,00/u)).toBeTruthy();
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    expect(save).not.toHaveBeenCalled();
    expect(price).toHaveProperty('value', '100,00');
    expect(line).toHaveProperty('value', '');
    fireEvent.click(apply);
    expect(screen.getByLabelText('Сумма позиции').textContent).toBe('179,00');
    expect(price).toHaveProperty('value', '89,50');
    expect(line).toHaveProperty('value', 'none');
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть прежние цены и ставки' }));
    expect(price).toHaveProperty('value', '100,00');
    expect(line).toHaveProperty('value', '');
  });

  it('shows the calculated line item amount and keeps invoice total in sync', async () => {
    render(
      <InvoiceModal
        open
        mode="create"
        invoice={null}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        relatedPayments={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '2500' } });
    fireEvent.blur(screen.getByLabelText('Цена'));

    await waitFor(() => {
      expect(screen.getByLabelText('Цена')).toHaveProperty('value', '2 500,00');
      expect(screen.getByLabelText('Сумма позиции').textContent).toBe('7 500,00');
      expect(screen.getAllByText(/7 500,00/).length).toBeGreaterThan(1);
    });
  });

  function renderPrecisionInvoice(presentation: 'modal' | 'page' = 'modal') {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const invoice = {
      id: 955, invoiceEntityId: 955, number: 'PRECISION', date: '2026-10-10', amount: 15,
      type: 'Income', status: 'Pending', clientId: 1,
      lineItems: [{ name: 'Service', quantity: 1.5, price: 10, unit: 'шт', vatRate: '20' }],
    } as unknown as Invoice;
    render(<InvoiceModal open mode="edit" presentation={presentation} invoice={invoice} onClose={vi.fn()} onSubmit={onSubmit}
      submitting={false} clients={[createTestClient(1, 'Client owner')]} responsibles={[]}
      lookupsLoading={false} relatedPayments={[]} />);
    if (presentation === 'page') fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
    return onSubmit;
  }

  it.each([
    { quantity: '1.5', price: '10.075' },
    { quantity: '1.50001', price: '10' },
  ])('prevents saving line precision that changes in storage: $quantity × $price', async ({ quantity, price }) => {
    const onSubmit = renderPrecisionInvoice();
    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: quantity } });
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: price } });
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(
      'В цене допускается до двух знаков после запятой, в количестве — до четырёх.', 'Проверьте данные счета',
    ));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'Цена', raw: '10.075', hint: 'До 2 знаков после запятой' },
    { field: 'Цена', raw: '1 210,075', hint: 'До 2 знаков после запятой' },
    { field: 'Цена', raw: '10,0800000000000001', hint: 'До 2 знаков после запятой' },
    { field: 'Количество', raw: '1,50001', hint: 'До 4 знаков после запятой' },
  ])('keeps excess line precision on Tab and saves only the correction: $field $raw', async ({ field, raw, hint }) => {
    const user = userEvent.setup();
    const onSubmit = renderPrecisionInvoice();
    const input = screen.getByLabelText(field);
    await user.click(input);
    fireEvent.change(input, { target: { value: raw } });
    await user.tab();
    expect(input).toHaveProperty('value', raw);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe(hint);
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Количество'), { target: { value: '1,2345' } });
    fireEvent.change(screen.getByLabelText('Цена'), { target: { value: '10,08' } });
    fireEvent.blur(screen.getByLabelText('Цена'));
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(screen.queryByText(hint)).toBeNull();
    expect(screen.getByLabelText('Цена')).toHaveProperty('value', '10,08');
    expect(screen.getByLabelText('Сумма позиции').textContent).toBe('12,44');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ amount: 12.44, lineItems: [{ quantity: 1.2345, price: 10.08 }] });
  });

  it('checks line precision even without a name because the row still contributes to the total', async () => {
    const props = paymentReadProps();
    render(<InvoiceModal {...props} />);
    const price = screen.getByLabelText('Цена');
    fireEvent.change(price, { target: { value: '10,075' } });
    fireEvent.blur(price);
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await act(async () => {});
    expect(props.onSubmit).not.toHaveBeenCalled();
    fireEvent.change(price, { target: { value: '1 250,500' } });
    fireEvent.blur(price);
    expect(price).toHaveProperty('value', '1 250,50');
    fireEvent.submit(document.getElementById('invoice-edit-form')!);
    await waitFor(() => expect(props.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: 1250.5, lineItems: [] })));
  });

  it.each(['Оплачен', 'Копировать', 'Рассрочка'])('blocks excess line precision before %s writes the invoice', async action => {
    renderPrecisionInvoice('page');
    const price = screen.getByLabelText('Цена');
    fireEvent.change(price, { target: { value: '10,075' } });
    fireEvent.blur(price);
    if (action !== 'Рассрочка') fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    fireEvent.click(screen.getByText(action, { selector: 'button' }));
    if (action === 'Рассрочка') fireEvent.click(await screen.findByRole('button', { name: 'apply-installment-plan' }));
    await act(async () => {});
    expect(apiService.updateInvoice).not.toHaveBeenCalled();
    expect(apiService.createInvoice).not.toHaveBeenCalled();
    expect(toastErrorMock).toHaveBeenCalledWith('В цене допускается до двух знаков после запятой, в количестве — до четырёх.');
    if (action === 'Рассрочка') act(() => installmentPlannerPropsSpy.mock.lastCall![0].onCancel());
    else fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
    expect(screen.queryByTestId('installment-planner')).toBeNull();
    expect(screen.getByLabelText('Цена')).toHaveProperty('value', '10,075');
  });

  it.each(['change', 'close', 'cancel'] as const)('aborts an image-selected download on invoice %s', async action => {
    const download = vi.mocked(apiService.downloadInvoiceDocument); download.mockClear();
    let finish!: (blob: Blob) => void; let signal: AbortSignal | undefined;
    download.mockImplementationOnce((_id, _format, options) => {
      signal = options?.signal; return new Promise<Blob>(resolve => { finish = resolve; });
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const invoice = { id: 660, number: '660', date: '2026-04-08', dueDate: '2026-05-07', type: 'Income', amount: 100, status: 'Pending', lineItems: [] } as unknown as Invoice;
    const props = { open: true, mode: 'edit' as const, invoice, presentation: 'page' as const, onClose: vi.fn(), onSubmit: vi.fn(), submitting: false, clients: [], responsibles: [], lookupsLoading: false, relatedPayments: [] };
    const view = render(<InvoiceModal {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Скачать/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Счет: PDF с подписью и печатью' }));
    fireEvent.click(screen.getByLabelText('Логотип')); fireEvent.click(screen.getByLabelText('Печать'));
    fireEvent.click(screen.getByRole('button', { name: 'Скачать PDF' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith(660, 'pdf', { includeLogo: false, includeSeal: false, includeSignature: true, signal: expect.any(AbortSignal) }));
    if (action === 'cancel') fireEvent.click(within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByRole('button', { name: 'Отмена' }));
    else view.rerender(<InvoiceModal {...props} open={action !== 'close'} invoice={action === 'change' ? { ...invoice, id: 661, number: '661' } : invoice} />);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => finish(new Blob(['late document'])));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
    expect(click).not.toHaveBeenCalled(); expect(download).toHaveBeenCalledTimes(1);
  });

  it('prints the PDF with the requested signature and seal mode', async () => {
    const downloadMock = vi.mocked(apiService.prepareDocumentPrint);
    downloadMock.mockClear();
    const response = new Blob(['%PDF synthetic invoice'], { type: 'application/pdf' });
    downloadMock.mockResolvedValueOnce(response).mockResolvedValueOnce(response);
    const openMock = vi.mocked(window.open);

    const invoice = {
      id: 552,
      invoiceEntityId: 552,
      number: '552',
      date: '2026-04-08',
      dueDate: '2026-05-07',
      amount: 18000,
      type: 'Income',
      status: 'Pending',
      lineItems: [{ name: 'Юридические услуги', quantity: 1, unit: 'шт', price: 18000 }],
    } as unknown as Invoice;

    render(
      <InvoiceModal
        open
        mode="edit"
        invoice={invoice}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        submitting={false}
        clients={[]}
        responsibles={[]}
        lookupsLoading={false}
        presentation="page"
        relatedPayments={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Печать/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /С подписью и печатью/i })[0]);
    expect(downloadMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Печать'));
    fireEvent.click(screen.getByRole('button', { name: 'Печатать' }));

    expect(openMock).toHaveBeenCalled();
    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith('invoices', 552, { includeLogo: true, includeSeal: false, includeSignature: true, signal: expect.any(AbortSignal) });
    });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /^Печать/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Без подписи и печати/i })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Печатать' }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenLastCalledWith('invoices', 552, {
        includeLogo: true, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal),
        templateKey: 'invoice-offer',
      });
    });
  });
});
