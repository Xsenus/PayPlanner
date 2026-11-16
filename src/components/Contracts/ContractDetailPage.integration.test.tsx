import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Act, Contract, Payment } from '../../types';
import type { TaskJournalItem } from '../../utils/taskJournalStore';
import { ContractDetailPage, type ContractDocumentListPosition, type ContractPartiesPosition, type ContractPaymentListPosition } from './ContractDetailPage';
import { configureDocumentDeliveryTestApi } from '../../test/documentDeliveryFixtures';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { contractDebtClosureRecoveryKey, readDebtClosureRecovery } from '../../utils/contractDebtClosureRecovery';

const { dialogConfirmMock, dialogPromptMock, rolePermissionsResult, authState, deliveryToastSuccess, deliveryToastError, deliveryToastInfo } = vi.hoisted(() => ({
  deliveryToastSuccess: vi.fn(),
  deliveryToastError: vi.fn(),
  deliveryToastInfo: vi.fn(),
  dialogConfirmMock: vi.fn(),
  dialogPromptMock: vi.fn(),
  authState: { user: { id: 7, role: { id: 1 } } },
  rolePermissionsResult: {
    yandexDisk: { canView: true, canCreate: true, viewScope: 'all' },
    clients: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    legalEntities: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    accounts: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    acts: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    payments: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    tasks: { canView: false, viewScope: 'own' },
    cases: { canView: false, viewScope: 'own' },
    audit: { canView: false },
    contracts: { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: true, viewScope: 'all' },
  },
}));

const hiddenTableIdentifier = vi.hoisted(() => ({ settingsKey: '' }));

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
  useAuth: () => authState,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: deliveryToastSuccess,
    error: deliveryToastError,
    info: deliveryToastInfo,
  }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: dialogConfirmMock,
    prompt: dialogPromptMock,
  }),
}));

vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

vi.mock('../../hooks/usePersistedTableSettings', () => ({
  usePersistedTableSettings: ({
    columns,
    defaultPageSize,
    settingsKey,
  }: {
    columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>;
    defaultPageSize: number;
    settingsKey: string;
  }) => createPersistedTableSettings(hiddenTableIdentifier.settingsKey === settingsKey
    ? columns.filter(column => column.key !== 'id' && column.key !== 'number') : columns, defaultPageSize),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => rolePermissionsResult,
}));

vi.mock('../ui/TableColumnSettings', () => ({
  TableColumnSettings: () => <div data-testid="table-column-settings" />,
}));

vi.mock('../../services/api', async importOriginal => ({
  ApiHttpFailure: (await importOriginal<typeof import('../../services/api')>()).ApiHttpFailure,
  apiService: {
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
    setContractSeller: vi.fn(),
    getMessengerRecipients: vi.fn(),
    getMessengerDocumentDeliveryHistory: vi.fn(),
    prepareFinancialDocumentMessengerDelivery: vi.fn(),
    queueMessengerDocumentDelivery: vi.fn(),
    prepareElectronicSignatureEnvelope: vi.fn(),
    getMessengerDocumentDeliveryConfiguration: vi.fn().mockResolvedValue({ enabled: false, providers: [] }),
    getElectronicSignatureConfiguration: vi.fn().mockResolvedValue({ enabled: false, preparationEnabled: false, defaultSignatureType: 'qualified', defaultSigningOrder: 'sequential', defaultArchiveRetentionYears: 10, providers: [] }),
    getElectronicSignatureRecipients: vi.fn().mockResolvedValue([]),
    getElectronicSignatureHistory: vi.fn().mockResolvedValue([]),
    getDocumentImagePrintDefaults: vi.fn(),
    prepareDocumentPrint: vi.fn(),
    getContract: vi.fn(),
    getContractRulesSettings: vi.fn(),
    getInvoices: vi.fn(),
    getInvoicesSummary: vi.fn(),
    getStandaloneContractSettlement: vi.fn(),
    getActs: vi.fn(),
    getActsSummary: vi.fn(),
    getPaymentsV2: vi.fn(),
    getTaskJournalItems: vi.fn(),
    getObjectAuditHistory: vi.fn(),
    getContractDocumentCases: vi.fn(),
    getContractAttachments: vi.fn(),
    uploadContractAttachment: vi.fn(),
    createContractAddendum: vi.fn(),
    downloadContractAttachment: vi.fn(),
    getContractComments: vi.fn(),
    createContractComment: vi.fn(),
    getClientsV2: vi.fn(),
    getContractTerminationCheck: vi.fn(),
    cancelInvoice: vi.fn(),
    terminateContract: vi.fn(),
    updateContract: vi.fn(),
    downloadContractDocument: vi.fn(),
    downloadContractTerminationAgreement: vi.fn(),
    sendContractByEmail: vi.fn(),
    uploadContractDocumentToYandexDisk: vi.fn(),
  },
}));

import { ApiHttpFailure, apiService } from '../../services/api';

async function openContractDocuments() {
  const tab = await screen.findByRole('button', { name: 'Документы' });
  if (tab.getAttribute('aria-current') !== 'true') fireEvent.click(tab);
  return within(await screen.findByRole('region', { name: 'Документы договора' }));
}

const contractFixture = {
  id: 77,
  number: 'CTR-77',
  title: null,
  date: '2026-04-10',
  startDate: '2026-04-10',
  description: 'Тестовый договор',
  billingMode: 'Fixed',
  isOpenEnded: true,
  amount: 62_500,
  validUntil: null,
  terminationDate: null,
  invoiceAmountTotal: 62_500,
  activeIncomeInvoiceAmountTotal: 62_500,
  actAmountTotal: 31_000,
  paymentAmountTotal: 0,
  invoiceIds: [101],
  actIds: [201],
  paymentIds: [],
  clients: [
    { id: 10, name: 'Клиент 1', company: 'ООО Альфа', comment: '' },
    { id: 20, name: 'Клиент 2', company: 'ООО Бета', comment: '' },
  ],
  createdAt: '2026-04-10T00:00:00Z',
  auditCreatedByUserName: null,
  auditUpdatedAt: null,
  auditUpdatedByUserName: null,
  auditIsDeleted: false,
  auditDeletedAt: null,
  auditDeletedByUserName: null,
} as unknown as Contract;

const savedTermination: typeof apiService.terminateContract = async (id, date, terms, reason, financialTerms, settlement) => {
  const money = (amount: number) => `${amount.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
  const offset = settlement?.overpaymentToOffset ?? 0;
  const calculation = settlement?.agreedAmount === undefined ? null
    : `Согласованная сумма: ${money(settlement.agreedAmount)}. Учтено оплат: ${money(settlement.agreedAmount + offset)}. ${
      offset > 0 ? `К зачёту: ${money(offset)}.` : 'Доплата и возврат не требуются.'}`;
  return {
    ...contractFixture, id, status: 'Terminated', terminationDate: date, terminationTerms: terms, terminationReason: reason,
    terminationFinancialTerms: [calculation, financialTerms].filter(Boolean).join('\n') || null,
  };
};

async function expectSavedAgreementTerms(...terms: string[]) {
  const summary = await screen.findByText('Сохранённые условия соглашения', { selector: 'summary' });
  const details = summary.closest('details')!;
  expect(details.open).toBe(true);
  for (const text of terms) expect(within(details).getByText(text)).toBeTruthy();
}

describe('ContractDetailPage integration', () => {
  beforeEach(() => {
    configureDocumentDeliveryTestApi('contract', 0, 0, false);
    hiddenTableIdentifier.settingsKey = '';
    deliveryToastSuccess.mockClear(); deliveryToastError.mockClear(); deliveryToastInfo.mockClear();
    Object.assign(rolePermissionsResult.yandexDisk, { canView: true, canCreate: true, viewScope: 'all' });
    vi.useRealTimers();
    authState.user = { id: 7, role: { id: 1 } };
    rolePermissionsResult.contracts.canView = true;
    rolePermissionsResult.contracts.canEdit = false;
    rolePermissionsResult.contracts.canExport = true;
    rolePermissionsResult.contracts.viewScope = 'all';
    Object.assign(rolePermissionsResult.clients, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.legalEntities, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.accounts, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.acts, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.payments, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.tasks, { canView: false, viewScope: 'own' });
    Object.assign(rolePermissionsResult.cases, { canView: false, viewScope: 'own' });
    rolePermissionsResult.audit.canView = false;
    vi.mocked(apiService.getOwnCompanyOptions).mockReset().mockResolvedValue([]);
    vi.mocked(apiService.setContractSeller).mockReset();
    vi.mocked(apiService.getContract).mockReset();
    vi.mocked(apiService.getContractRulesSettings).mockReset();
    vi.mocked(apiService.getInvoices).mockReset();
    vi.mocked(apiService.getInvoicesSummary).mockReset();
    vi.mocked(apiService.getStandaloneContractSettlement).mockReset().mockResolvedValue([]);
    vi.mocked(apiService.getActs).mockReset();
    vi.mocked(apiService.getActsSummary).mockReset();
    vi.mocked(apiService.getPaymentsV2).mockReset();
    vi.mocked(apiService.getTaskJournalItems).mockReset();
    vi.mocked(apiService.getObjectAuditHistory).mockReset().mockResolvedValue([]);
    vi.mocked(apiService.getContractDocumentCases).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    vi.mocked(apiService.getContractAttachments).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    vi.mocked(apiService.uploadContractAttachment).mockReset();
    vi.mocked(apiService.createContractAddendum).mockReset();
    vi.mocked(apiService.downloadContractAttachment).mockReset();
    vi.mocked(apiService.getContractComments).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
    vi.mocked(apiService.createContractComment).mockReset();
    vi.mocked(apiService.getClientsV2).mockReset();
    vi.mocked(apiService.getContractTerminationCheck).mockReset();
    vi.mocked(apiService.terminateContract).mockReset();
    vi.mocked(apiService.cancelInvoice).mockReset();
    vi.mocked(apiService.updateContract).mockReset();
    vi.mocked(apiService.downloadContractDocument).mockReset();
    vi.mocked(apiService.prepareDocumentPrint).mockReset().mockResolvedValue(new Blob(['contract print']));
    vi.mocked(apiService.getDocumentImagePrintDefaults).mockReset().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false });
    vi.mocked(apiService.downloadContractTerminationAgreement).mockReset();
    vi.mocked(apiService.sendContractByEmail).mockReset();
    vi.mocked(apiService.uploadContractDocumentToYandexDisk).mockReset();
    dialogConfirmMock.mockReset();
    dialogPromptMock.mockReset();
    dialogConfirmMock.mockResolvedValue(true);
    dialogPromptMock.mockResolvedValue(null);

    vi.mocked(apiService.getContract).mockResolvedValue(contractFixture);
    vi.mocked(apiService.getContractRulesSettings).mockResolvedValue({
      autoGenerateWhenEmpty: true,
      allowManualNumberEdit: true,
    });
    vi.mocked(apiService.getInvoices).mockImplementation(async options => ({
      items: [],
      total: 0,
      page: options?.page ?? 1,
      pageSize: options?.pageSize ?? 10,
    }));
    const emptyBucket = { amount: 0, count: 0 };
    vi.mocked(apiService.getActsSummary).mockResolvedValue({
      created: emptyBucket, transferred: emptyBucket, signed: emptyBucket, terminated: emptyBucket, totalAmount: 0, totalCount: 0,
    });
    const emptySettlement = { paid: 0, outstanding: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      total: emptyBucket, pending: emptyBucket, paid: emptyBucket, overdue: emptyBucket,
      incomeSettlement: emptySettlement, expenseSettlement: emptySettlement,
    });
    vi.mocked(apiService.getActs).mockImplementation(async options => ({
      items: [],
      total: 0,
      page: options?.page ?? 1,
      pageSize: options?.pageSize ?? 10,
    }));
    vi.mocked(apiService.getPaymentsV2).mockImplementation(async options => ({
      items: [],
      total: 0,
      page: options?.page ?? 1,
      pageSize: options?.pageSize ?? 10,
      summary: {
        income: 0,
        expense: 0,
        balance: 0,
        incomeCount: 0,
        expenseCount: 0,
        total: 0,
      },
    }));
    vi.mocked(apiService.getClientsV2).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
    });
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false,
      unpaidInvoiceCount: 0,
      unpaidInvoiceAmount: 0,
    });
    vi.mocked(apiService.downloadContractDocument).mockResolvedValue(new Blob(['contract'], { type: 'application/msword' }));
    vi.mocked(apiService.downloadContractTerminationAgreement).mockResolvedValue(new Blob(['agreement'], { type: 'application/pdf' }));
    vi.mocked(apiService.sendContractByEmail).mockResolvedValue({
      sent: true,
      recipient: 'client@example.com',
      fileName: 'contract-CTR-77.pdf',
      format: 'pdf',
    });
    vi.mocked(apiService.uploadContractDocumentToYandexDisk).mockResolvedValue({
      success: true,
      path: '/CRM/contracts/contract.pdf',
    });
    Object.defineProperty(globalThis.URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:contract'),
    });
    Object.defineProperty(globalThis.URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
  });

  it('shows the contract parties and the only own company on the overview', async () => {
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValueOnce([
      { id: 8, shortName: 'ООО Исполнитель', isDefault: true, branches: [] },
    ]);
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture,
      legalEntities: [{ id: 10, shortName: 'ООО Контрагент', inn: '5400000000' }],
    });
    const onOpenClient = vi.fn();
    const onOpenLegalEntity = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenClient={onOpenClient} onOpenLegalEntity={onOpenLegalEntity} />);
    const parties = within(await screen.findByRole('region', { name: 'Стороны договора' }));
    expect(await parties.findByText('ООО Исполнитель', { exact: false })).toBeTruthy();
    expect(parties.getByText('ООО Контрагент')).toBeTruthy();
    expect(parties.getByText('ИНН 5400000000')).toBeTruthy();
    fireEvent.click(parties.getByRole('button', { name: 'ООО Контрагент' }));
    expect(onOpenLegalEntity).toHaveBeenCalledExactlyOnceWith(10);
    fireEvent.click(parties.getByRole('button', { name: 'Клиент 1' }));
    expect(onOpenClient).toHaveBeenCalledExactlyOnceWith(10);
    rolePermissionsResult.clients.canView = false;
    rolePermissionsResult.legalEntities.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenClient={onOpenClient} onOpenLegalEntity={onOpenLegalEntity} />);
    const restricted = within(await screen.findByRole('region', { name: 'Стороны договора' }));
    expect(restricted.queryByRole('button', { name: 'Клиент 1' })).toBeNull();
    expect(restricted.queryByRole('button', { name: 'ООО Контрагент' })).toBeNull();
    fireEvent.click(restricted.getByRole('button', { name: 'Открыть список контрагентов' }));
    const section = within(screen.getByRole('region', { name: 'Стороны договора' }));
    expect(section.getByRole('heading', { name: 'Контрагенты договора' })).toBeTruthy();
    expect(document.activeElement).toBe(section.getByRole('heading', { name: 'Стороны договора' }));
    expect(section.getByText('Наша организация')).toBeTruthy();
    expect(section.getByText('ООО Исполнитель', { exact: false })).toBeTruthy();
    expect(apiService.getOwnCompanyOptions).toHaveBeenCalledOnce();
  });

  it('shows the contract role and preserves the saved own company while switching tabs and discarding draft edits', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, counterpartyRole: 'Supplier', sellerCompanyId: 8 });
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([
      { id: 8, shortName: 'ООО Первая', isDefault: true, branches: [] },
      { id: 9, shortName: 'ООО Вторая', isDefault: false, branches: [] },
    ]);
    vi.mocked(apiService.setContractSeller).mockResolvedValue({ companyId: 9, branchId: null, frozen: false });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать' }));
    fireEvent.click(screen.getByRole('button', { name: 'Стороны' }));
    const section = within(screen.getByRole('region', { name: 'Стороны договора' }));
    expect(section.getByText('Поставщик')).toBeTruthy();
    fireEvent.click(await section.findByRole('combobox', { name: /^Компания-продавец/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'ООО Вторая' }));
    expect(apiService.setContractSeller).toHaveBeenCalledExactlyOnceWith(77, { companyId: 9, branchId: null });

    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: /Компания-продавец.*ООО Вторая/ }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Отменить редактирование' }));
    fireEvent.click(screen.getByRole('button', { name: 'Стороны' }));
    expect(screen.getByRole('combobox', { name: /Компания-продавец.*ООО Вторая/ })).toBeTruthy();
    expect(apiService.updateContract).not.toHaveBeenCalled();
    expect(apiService.getOwnCompanyOptions).toHaveBeenCalledOnce();
  });

  it('restores the parties tab after opening a client only in the same contract and permission scope', async () => {
    const openClient = vi.fn<(id: number, position?: ContractPartiesPosition) => void>();
    const first = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenClient={openClient} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Стороны' }));
    const parties = within(screen.getByRole('region', { name: 'Стороны договора' }));
    const table = within(parties.getByRole('table'));
    fireEvent.click(table.getByRole('button', { name: 'Клиент 1' }));
    expect(openClient).toHaveBeenCalledExactlyOnceWith(10, { scope: expect.any(String) });
    const position = openClient.mock.calls[0][1];
    first.unmount();

    const restored = render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialPartiesPosition={position} />);
    const heading = await screen.findByRole('heading', { name: 'Стороны договора' });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole('button', { name: 'Стороны' }).getAttribute('aria-current')).toBe('true');
    restored.unmount();

    rolePermissionsResult.clients.canView = false;
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialPartiesPosition={position} />);
    expect((await screen.findByRole('button', { name: 'Обзор' })).getAttribute('aria-current')).toBe('true');
  });

  it('switches the invoices tab between contract documents and all client invoices', async () => {
    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    const accounting = await screen.findByRole('button', { name: 'Бух. документы' });
    fireEvent.click(accounting);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Счета' }));

    await waitFor(() => {
      expect(apiService.getInvoices).toHaveBeenLastCalledWith({
        contractId: 77,
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });

    expect(screen.getByText('Счета в договоре')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Все счета клиентов' }));

    await waitFor(() => {
      expect(apiService.getInvoices).toHaveBeenLastCalledWith({
        clientIds: '10,20',
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });

    expect(screen.getByText('Счета клиентов договора')).toBeTruthy();

    fireEvent.click(accounting);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Счета' }));

    await waitFor(() => {
      expect(apiService.getInvoices).toHaveBeenLastCalledWith({
        contractId: 77,
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });
  });

  it('shows the actual invoice payment and outstanding balance in the contract', async () => {
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [{
        id: 87, number: 'Д-87', date: '2026-11-12', createdAt: '2026-11-12', amount: 1000,
        paidAmount: 250, outstandingAmount: 0, status: 'Processing', isPaid: false,
        type: 'Income', legalEntityName: 'ООО Контрагент',
      }], total: 1, page: 1, pageSize: 10,
    });
    const openInvoice = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Счета' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск счетов' }), { target: { value: ' Д-87 ' } });
    const list = vi.mocked(apiService.getInvoices);
    list.mockRejectedValueOnce(new Error('Список счетов временно недоступен.'));
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: 77, search: 'Д-87', page: 1 }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку счетов' });
    const failedRequest = list.mock.lastCall?.[0];
    expect(screen.getByText('Список счетов временно недоступен.').getAttribute('role')).toBe('alert');
    const otherReads = [vi.mocked(apiService.getActs).mock.calls.length, vi.mocked(apiService.getPaymentsV2).mock.calls.length];
    fireEvent.click(retry);
    const invoice = await screen.findByRole('button', { name: 'Д-87' });
    expect(list).toHaveBeenLastCalledWith(failedRequest);
    expect(vi.mocked(apiService.getActs)).toHaveBeenCalledTimes(otherReads[0]);
    expect(vi.mocked(apiService.getPaymentsV2)).toHaveBeenCalledTimes(otherReads[1]);
    const row = within(invoice.closest('tr')!);
    expect(screen.getByRole('columnheader', { name: /^Оплачено/ })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: /^Остаток к оплате/ })).toBeTruthy();
    expect(row.getByText('250')).toBeTruthy();
    expect(row.getByText('0')).toBeTruthy();
    expect(row.getByText('Частично оплачен')).toBeTruthy();
    expect(row.getByText('ООО Контрагент')).toBeTruthy();
    fireEvent.click(invoice);
    expect(openInvoice).toHaveBeenCalledExactlyOnceWith(87, expect.objectContaining({
      tab: 'invoices', relatedScope: 'contract', page: 1, outstandingType: null,
      search: 'Д-87',
    }));
    view.unmount();
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={openInvoice.mock.calls[0][1]} />);
    const searchField = await screen.findByRole('searchbox', { name: 'Поиск счетов' });
    expect(searchField).toHaveProperty('value', 'Д-87');
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить поиск' }));
    await waitFor(() => expect(vi.mocked(apiService.getInvoices).mock.lastCall?.[0]).not.toHaveProperty('search'));
    expect(searchField).toHaveProperty('value', '');
  });

  it.each(['wrong page', 'transport error'] as const)('restores the client acts page after opening an act (%s)', async failure => {
    const openAct = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const act = { id: 201, number: 'А-201', date: '2026-11-12', amount: 100, status: 'Signed' } as Act;
    const list = vi.mocked(apiService.getActs);
    list.mockImplementation(async options => ({ items: [act], total: 11, page: options?.page ?? 1, pageSize: 10 }));
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenActEditor={openAct} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть акты договора' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Все акты клиентов' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск актов' }), { target: { value: 'А-201' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'А-201' }));
    const position = openAct.mock.calls[0][1];
    expect(position).toMatchObject({ tab: 'acts', relatedScope: 'clients', page: 2, search: 'А-201', openedDocumentId: 201 });
    view.unmount();

    list.mockClear();
    if (failure === 'wrong page') {
      list.mockResolvedValueOnce({ items: [{ ...act, id: 202, number: 'А-202' }], total: 11, page: 1, pageSize: 10 });
    } else {
      list.mockRejectedValueOnce(new Error('Список актов временно недоступен.'));
    }
    const restored = render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    expect(await screen.findByRole('heading', { name: 'Акты клиентов договора' })).toBeTruthy();
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку актов' });
    expect(screen.getByText(failure === 'wrong page' ? 'Не удалось подтвердить страницу актов.'
      : 'Список актов временно недоступен.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'А-202' })).toBeNull();
    const failedRequest = list.mock.lastCall?.[0];
    expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clientIds: '10,20', page: 2, search: 'А-201' }));
    expect(screen.getByRole('searchbox', { name: 'Поиск актов' })).toHaveProperty('value', 'А-201');
    fireEvent.click(retry);
    const restoredAct = await screen.findByRole('button', { name: 'А-201' });
    expect(list).toHaveBeenNthCalledWith(2, failedRequest);
    await waitFor(() => expect(document.activeElement).toBe(restoredAct));
    restored.unmount();

    list.mockImplementation(async options => ({ items: [], total: 0, page: options?.page ?? 1, pageSize: 10 }));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    const heading = await screen.findByRole('heading', { name: 'Акты клиентов договора' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('switches the acts tab between contract documents and all client acts', async () => {
    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Акты' }));

    await waitFor(() => {
      expect(apiService.getActs).toHaveBeenLastCalledWith({
        contractId: 77,
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });

    expect(screen.getByText('Акты в договоре')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Все акты клиентов' }));

    await waitFor(() => {
      expect(apiService.getActs).toHaveBeenLastCalledWith({
        clientIds: '10,20',
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });

    expect(screen.getByText('Акты клиентов договора')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Только в договоре' }));

    await waitFor(() => {
      expect(apiService.getActs).toHaveBeenLastCalledWith({
        contractId: 77,
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });
  });

  it('loads the money tab from contract-linked payments only', async () => {
    const onOpenMoneyEditor = vi.fn();
    vi.mocked(apiService.getPaymentsV2).mockResolvedValue({
      items: [{ id: 146, type: 'Income', date: '2026-11-12', amount: 1000 } as Payment],
      total: 1, page: 1, pageSize: 10,
      summary: { income: 1000, expense: 0, balance: 1000, incomeCount: 1, expenseCount: 0, total: 1 },
    });
    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
        onOpenMoneyEditor={onOpenMoneyEditor}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Деньги' }));

    await waitFor(() => {
      expect(apiService.getPaymentsV2).toHaveBeenLastCalledWith({
        contractId: 77,
        excludeInvoiceDocuments: true,
        page: 1,
        pageSize: 10,
        sortBy: 'date',
        sortDir: 'desc',
      });
    });

    expect(screen.getByText('Платежи договора')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: '146' }));
    expect(onOpenMoneyEditor).toHaveBeenCalledWith(146, 'Income', expect.objectContaining({ page: 1, type: null }));
  });

  it('hides related financial tabs and does not load them without section rights', async () => {
    Object.assign(rolePermissionsResult.accounts, { canView: false });
    Object.assign(rolePermissionsResult.acts, { canView: false });
    Object.assign(rolePermissionsResult.payments, { canView: false });

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    expect(screen.queryByRole('button', { name: 'Бух. документы' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Деньги' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Открыть (счета|акты|платежи) договора$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Задачи' })).toBeNull();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();
    expect(apiService.getActsSummary).not.toHaveBeenCalled();
    expect(apiService.getPaymentsV2).not.toHaveBeenCalled();
    expect(apiService.getStandaloneContractSettlement).not.toHaveBeenCalled();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('offers only allowed accounting documents and closes the menu if access changes', async () => {
    rolePermissionsResult.acts.canView = false;
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const accounting = await screen.findByRole('button', { name: 'Бух. документы' });
    accounting.focus();
    fireEvent.keyDown(accounting, { key: 'ArrowDown' });
    const invoices = await screen.findByRole('menuitem', { name: 'Счета' });
    expect(document.activeElement).toBe(invoices);
    expect(screen.queryByRole('menuitem', { name: 'Акты' })).toBeNull();
    fireEvent.keyDown(invoices, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(accounting);
    fireEvent.click(accounting);

    rolePermissionsResult.accounts.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Бух. документы' })).toBeNull();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();
  });

  it('opens only permitted contract accounting lists from documents', async () => {
    const invoices = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear().mockResolvedValue({
      ...invoices, total: { count: 9, amount: 1000 },
      incomeSettlement: { count: 2, paid: 20, outstanding: 30 },
      expenseSettlement: { count: 1, paid: 50, outstanding: 80 },
    });
    rolePermissionsResult.contracts.canExport = false;
    rolePermissionsResult.acts.canView = false;
    const openInvoice = vi.fn();
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [{ id: 87, number: 'Д-87', date: '2026-11-04', createdAt: '2026-11-04', amount: 250,
        paidAmount: 250, outstandingAmount: 0, isPaid: true, status: 'Completed', type: 'Expense' }],
      total: 1, page: 1, pageSize: 10,
    });
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} />);
    const documents = await openContractDocuments();
    const group = within(documents.getByRole('group', { name: 'Связанные бухгалтерские документы' }));
    expect(group.queryByRole('button', { name: 'Акты договора' })).toBeNull();
    expect(await group.findByText('Действующих счетов: 3')).toBeTruthy();
    expect(group.queryByText(/Всего актов:/)).toBeNull();
    expect(apiService.getInvoicesSummary).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
    expect(apiService.getActsSummary).not.toHaveBeenCalled();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    fireEvent.click(group.getByRole('button', { name: 'Расходные счета · действующих: 1' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Счета в договоре' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith({
      contractId: 77, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc', type: 'Expense', activeOnly: true,
    });
    expect(apiService.getActs).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Д-87' }));
    const position = openInvoice.mock.calls[0][1];
    expect(position).toMatchObject({
      tab: 'invoices', page: 1, settlementType: 'Expense', outstandingType: null,
      fromAccountingDocuments: true, openedDocumentId: 87,
    });
    view.unmount();
    const returned = render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    const restoredInvoice = await screen.findByRole('button', { name: 'Д-87' });
    await waitFor(() => expect(document.activeElement).toBe(restoredInvoice));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ activeOnly: true, type: 'Expense' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к документам договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Документы договора' }));

    rolePermissionsResult.accounts.canView = false;
    rolePermissionsResult.acts.canView = true;
    returned.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const updatedDocuments = await openContractDocuments();
    expect(updatedDocuments.queryByRole('button', { name: 'Счета договора' })).toBeNull();
    expect(updatedDocuments.queryByText(/Действующих счетов:/)).toBeNull();
    expect(await updatedDocuments.findByText('Всего актов: 0')).toBeTruthy();
    fireEvent.click(updatedDocuments.getByRole('button', { name: 'Акты договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Акты в договоре' }));
    expect(apiService.getActs).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: 77, page: 1 }));
    expect(screen.getByRole('button', { name: 'Вернуться к документам договора' })).toBeTruthy();
  });

  it('retries a failed accounting count without loading the document lists', async () => {
    const invoices = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear()
      .mockRejectedValue(new Error('Временно недоступно'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const documents = await openContractDocuments();
    const group = within(documents.getByRole('group', { name: 'Связанные бухгалтерские документы' }));
    expect(await group.findByText('Не удалось загрузить число счетов.')).toBeTruthy();
    expect(await group.findByText('Всего актов: 0')).toBeTruthy();
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      ...invoices,
      incomeSettlement: { count: 2, paid: 20, outstanding: 30 },
      expenseSettlement: { count: 0, paid: 0, outstanding: 0 },
    });
    const actReads = vi.mocked(apiService.getActsSummary).mock.calls.length;
    fireEvent.click(group.getByRole('button', { name: 'Обновить число документов' }));
    expect(group.getByText('Всего актов: 0')).toBeTruthy();
    expect(await group.findByRole('button', { name: 'Доходные счета · действующих: 2' })).toBeTruthy();
    expect(apiService.getActsSummary).toHaveBeenCalledTimes(actReads);
    expect(group.queryByText('Не удалось загрузить число счетов.')).toBeNull();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();
  });

  it('shows the three newest contract attachments and opens the complete list with the same export rights', async () => {
    rolePermissionsResult.contracts.canExport = false;
    const items = [4, 3, 2, 1].map(id => ({
      id, fileName: `Вложение ${id}.pdf`, sizeBytes: 1024, uploadedBy: 'Сотрудник', uploadedAt: '2026-11-13T00:00:00Z',
    }));
    vi.mocked(apiService.getContractAttachments).mockResolvedValue({ items, total: 4, page: 1, pageSize: 25 });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const preview = within(await screen.findByRole('region', { name: 'Последние вложения договора' }));
    expect(await preview.findByText('Вложение 4.pdf')).toBeTruthy();
    expect(preview.getAllByRole('listitem')).toHaveLength(3);
    expect(preview.queryByText('Вложение 1.pdf')).toBeNull();
    expect(preview.queryByRole('button', { name: 'Вложение 4.pdf' })).toBeNull();
    expect(apiService.getContractAttachments).toHaveBeenCalledExactlyOnceWith(77, 1, { signal: expect.any(AbortSignal) });
    expect(preview.getByText('Показано 3 из 4')).toBeTruthy();
    fireEvent.click(preview.getByRole('button', { name: 'Все документы' }));
    const documents = within(await screen.findByRole('region', { name: 'Вложения к договору' }));
    expect(document.activeElement).toBe(documents.getByRole('heading', { name: 'Вложения к договору' }));
    expect(await documents.findByText('Вложение 1.pdf')).toBeTruthy();
    expect(documents.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('region', { name: 'Последние вложения договора' })).toBeNull();
    expect(apiService.downloadContractAttachment).not.toHaveBeenCalled();
  });

  it('reuses the upload key after a failed attachment upload and lists the saved file', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const file = new File(['signed'], 'Договор.pdf');
    const attachment = { id: 4, fileName: file.name, sizeBytes: file.size, uploadedBy: 'Сотрудник', uploadedAt: '2026-11-13T00:00:00Z' };
    vi.mocked(apiService.uploadContractAttachment).mockRejectedValueOnce(new Error('Ответ не получен')).mockResolvedValueOnce(attachment);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const documents = await openContractDocuments();
    fireEvent.change(documents.getByLabelText('Файл до 25 МБ'), { target: { files: [file] } });
    fireEvent.click(documents.getByRole('button', { name: 'Прикрепить файл' }));
    expect((await documents.findByRole('alert')).textContent).toContain('Ответ не получен');
    vi.mocked(apiService.getContractAttachments).mockResolvedValue({ items: [attachment], total: 1, page: 1, pageSize: 25 });
    fireEvent.click(documents.getByRole('button', { name: 'Прикрепить файл' }));
    expect(await documents.findByRole('button', { name: file.name })).toBeTruthy();
    expect(apiService.uploadContractAttachment).toHaveBeenNthCalledWith(1, 77, file, expect.any(String));
    expect(vi.mocked(apiService.uploadContractAttachment).mock.calls[1]).toEqual(vi.mocked(apiService.uploadContractAttachment).mock.calls[0]);
  });

  it('keeps the unconfirmed attachment across contract tabs and retries with the same upload key', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const file = new File(['signed'], 'Договор.pdf');
    const attachment = { id: 4, fileName: file.name, sizeBytes: file.size, uploadedBy: '', uploadedAt: '2026-11-13T00:00:00Z' };
    let resolveUpload: (value: typeof attachment) => void = () => {};
    vi.mocked(apiService.uploadContractAttachment)
      .mockReturnValueOnce(new Promise(resolve => { resolveUpload = resolve; })).mockResolvedValueOnce(attachment);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const documents = await openContractDocuments();
    fireEvent.change(documents.getByLabelText('Файл до 25 МБ'), { target: { files: [file] } });
    fireEvent.click(documents.getByRole('button', { name: 'Прикрепить файл' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));

    const returned = await openContractDocuments();
    expect(returned.getByText('Выбран файл «Договор.pdf»')).toBeTruthy();
    expect((returned.getByRole('button', { name: 'Загрузка…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolveUpload({ ...attachment, fileName: 'Другой файл.pdf' }); });
    expect((await returned.findByRole('alert')).textContent).toContain('CRM не подтвердила сохранение файла');
    expect(apiService.uploadContractAttachment).toHaveBeenCalledOnce();

    vi.mocked(apiService.getContractAttachments).mockResolvedValue({ items: [attachment], total: 1, page: 1, pageSize: 25 });
    fireEvent.click(returned.getByRole('button', { name: 'Прикрепить файл' }));
    expect(await returned.findByRole('button', { name: file.name })).toBeTruthy();
    expect(returned.queryByText('Выбран файл «Договор.pdf»')).toBeNull();
    expect(apiService.uploadContractAttachment).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiService.uploadContractAttachment).mock.calls[1]).toEqual(vi.mocked(apiService.uploadContractAttachment).mock.calls[0]);
  });

  it('discards the selected attachment when edit permission changes', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const file = new File(['private'], 'Приложение.pdf');
    const onBack = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={onBack} />);
    const documents = await openContractDocuments();
    fireEvent.change(documents.getByLabelText('Файл до 25 МБ'), { target: { files: [file] } });
    expect(documents.getByText('Выбран файл «Приложение.pdf»')).toBeTruthy();

    rolePermissionsResult.contracts.canEdit = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={onBack} />);
    expect(screen.queryByText('Выбран файл «Приложение.pdf»')).toBeNull();
    rolePermissionsResult.contracts.canEdit = true;
    view.rerender(<ContractDetailPage contractId={77} onBack={onBack} />);
    const returned = await openContractDocuments();
    expect((returned.getByRole('button', { name: 'Прикрепить файл' }) as HTMLButtonElement).disabled).toBe(true);
    expect(apiService.uploadContractAttachment).not.toHaveBeenCalled();
  });

  it('finds a saved agreement by filename after opening the contract', async () => {
    const attachment = { id: 7, fileName: 'Дополнительное соглашение 1-2026.doc', sizeBytes: 300, uploadedBy: '', uploadedAt: '2026-11-13T00:00:00Z' };
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const documents = await openContractDocuments();
    vi.mocked(apiService.getContractAttachments).mockResolvedValueOnce({ items: [attachment], total: 1, page: 1, pageSize: 25 });
    fireEvent.change(documents.getByRole('searchbox', { name: 'Поиск по имени файла' }), { target: { value: '  соглашение 1-2026  ' } });
    fireEvent.click(documents.getByRole('button', { name: 'Найти файл' }));
    expect(await documents.findByRole('button', { name: attachment.fileName })).toBeTruthy();
    expect(apiService.getContractAttachments).toHaveBeenLastCalledWith(77, 1, { signal: expect.any(AbortSignal) }, 'соглашение 1-2026');
    fireEvent.click(documents.getByRole('button', { name: 'Сбросить поиск файлов' }));
    expect(await documents.findByText('Вложений пока нет.')).toBeTruthy();
  });

  it('retries saving the same agreement draft and opens its attachment', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const attachment = { id: 7, fileName: 'Дополнительное соглашение (проект).doc', sizeBytes: 300, uploadedBy: 'Сотрудник', uploadedAt: '2026-11-13T00:00:00Z' };
    vi.mocked(apiService.createContractAddendum).mockRejectedValueOnce(new Error('Ответ не получен')).mockResolvedValueOnce(attachment);
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Доп. соглашение' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Дополнительное соглашение' }));
    fireEvent.change(dialog.getByLabelText('Номер соглашения'), { target: { value: '1/2026' } });
    fireEvent.change(dialog.getByLabelText('Дата соглашения'), { target: { value: '2026-11-13' } });
    fireEvent.change(dialog.getByLabelText('Условия соглашения'), { target: { value: 'Изменение срока' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Сохранить проект' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Ответ не получен');
    vi.mocked(apiService.getContractAttachments).mockRejectedValue(new Error('Список вложений недоступен'));
    vi.mocked(apiService.downloadContractAttachment).mockRejectedValueOnce(new Error('Временная ошибка скачивания'));
    expect(dialog.getByLabelText('Условия соглашения')).toHaveProperty('readOnly', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть' }));
    expect(screen.queryByRole('dialog', { name: 'Дополнительное соглашение' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить сохранение доп. соглашения' }));
    const reopened = within(screen.getByRole('dialog', { name: 'Дополнительное соглашение' }));
    expect(reopened.getByLabelText('Условия соглашения')).toHaveProperty('value', 'Изменение срока');
    fireEvent.click(reopened.getByRole('button', { name: 'Повторить сохранение' }));
    const download = await screen.findByRole('button', { name: 'Скачать сохранённый проект Word' });
    expect(await screen.findByText('Список вложений недоступен')).toBeTruthy();
    fireEvent.click(download);
    expect(await screen.findByText('Временная ошибка скачивания')).toBeTruthy();
    expect(apiService.downloadContractAttachment).toHaveBeenCalledExactlyOnceWith(77, attachment.id);
    const calls = vi.mocked(apiService.createContractAddendum).mock.calls;
    expect(calls[0]).toEqual([77, { number: '1/2026', date: '2026-11-13', terms: 'Изменение срока', requestId: expect.any(String) }]);
    expect(calls[1]).toEqual(calls[0]);
    expect(screen.queryByRole('button', { name: 'Продолжить сохранение доп. соглашения' })).toBeNull();
    rolePermissionsResult.contracts.canExport = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Скачать сохранённый проект Word' })).toBeNull();
  });

  it('lets the author correct a rejected agreement without exposing a pending draft after permissions change', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.createContractAddendum)
      .mockRejectedValueOnce(new ApiHttpFailure(400, 'HTTP 400 Bad Request - {"message":"Проверьте номер соглашения."}'))
      .mockRejectedValueOnce(new ApiHttpFailure(504, 'HTTP 504 Gateway Timeout'));
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Доп. соглашение' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Дополнительное соглашение' }));
    const number = dialog.getByLabelText('Номер соглашения');
    fireEvent.change(number, { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Условия соглашения'), { target: { value: 'Изменение срока' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Сохранить проект' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Проверьте номер соглашения.');
    expect(number).toHaveProperty('readOnly', false);

    fireEvent.change(number, { target: { value: '2' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Сохранить проект' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Сохранение проекта пока не подтверждено');
    const calls = vi.mocked(apiService.createContractAddendum).mock.calls;
    expect(calls[1][1].number).toBe('2');
    expect(calls[1][1].requestId).not.toBe(calls[0][1].requestId);

    rolePermissionsResult.contracts.canExport = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(screen.queryByRole('dialog', { name: 'Дополнительное соглашение' })).toBeNull();
    rolePermissionsResult.contracts.canExport = true;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Доп. соглашение' }));
    const fresh = within(screen.getByRole('dialog', { name: 'Дополнительное соглашение' }));
    expect(fresh.getByLabelText('Условия соглашения')).toHaveProperty('value', '');
    expect(calls).toHaveLength(2);
  });

  it('opens documents of a linked case and hides the list after case access is revoked', async () => {
    rolePermissionsResult.cases.canView = true;
    vi.mocked(apiService.getContractDocumentCases).mockResolvedValue({
      items: [{ id: 42, title: 'Дело клиента', caseNumber: '22' }], total: 1, page: 1, pageSize: 25,
    });
    const open = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenCaseDocuments={open} />);
    await screen.findByRole('heading', { name: 'Договор № CTR-77' });
    expect(apiService.getContractDocumentCases).not.toHaveBeenCalled();

    const documents = await openContractDocuments();
    fireEvent.click(await documents.findByRole('button', { name: 'Дело клиента · № 22' }));
    expect(open).toHaveBeenCalledWith(42, { scope: expect.any(String), page: 1, caseId: 42 });
    expect(apiService.getContractDocumentCases).toHaveBeenCalledWith(77, 1, { signal: expect.any(AbortSignal) });

    rolePermissionsResult.cases.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenCaseDocuments={open} />);
    expect(documents.queryByRole('heading', { name: 'Документы связанных дел' })).toBeNull();
    expect(apiService.getContractDocumentCases).toHaveBeenCalledOnce();
  });

  it.each([true, false])('restores the linked case page and focus from the contract documents (%s)', async (caseStillLinked) => {
    rolePermissionsResult.cases.canView = true;
    const cases = vi.mocked(apiService.getContractDocumentCases);
    const linked = { id: 42, title: 'Дело клиента', caseNumber: '22' };
    cases
      .mockResolvedValueOnce({ items: [{ id: 41, title: 'Другое дело', caseNumber: '21' }], total: 26, page: 1, pageSize: 25 })
      .mockResolvedValueOnce({ items: [linked], total: 26, page: 2, pageSize: 25 })
      .mockResolvedValueOnce({ items: caseStillLinked ? [linked] : [], total: caseStillLinked ? 26 : 0,
        page: caseStillLinked ? 2 : 1, pageSize: 25 });
    const open = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenCaseDocuments={open} />);
    await screen.findByRole('heading', { name: 'Договор № CTR-77' });
    const documents = await openContractDocuments();
    const section = within((await documents.findByRole('heading', { name: 'Документы связанных дел' })).closest('section')!);
    fireEvent.click(await section.findByRole('button', { name: 'Следующая' }));
    fireEvent.click(await section.findByRole('button', { name: 'Дело клиента · № 22' }));
    expect(open).toHaveBeenCalledWith(42, { scope: expect.any(String), page: 2, caseId: 42 });
    const [, position] = open.mock.lastCall!;
    view.unmount();

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenCaseDocuments={open}
      initialCaseDocumentPosition={position} />);
    const heading = await screen.findByRole('heading', { name: 'Документы связанных дел' });
    expect(cases).toHaveBeenLastCalledWith(77, 2, { signal: expect.any(AbortSignal) });
    const target = caseStillLinked ? await screen.findByRole('button', { name: 'Дело клиента · № 22' }) : heading;
    await waitFor(() => expect(document.activeElement).toBe(target));
  });

  it('opens contract tasks on demand and uses the existing task navigation', async () => {
    rolePermissionsResult.tasks.canView = true;
    const onOpenTask = vi.fn();
    const task = {
      id: 1272, title: 'Подготовить заявление', clientCaseTitle: 'Дело клиента',
      assigneeName: 'Исполнитель', dueAt: '2026-11-13T08:00:00Z', status: 'done',
    } as TaskJournalItem;
    vi.mocked(apiService.getTaskJournalItems)
      .mockResolvedValueOnce({ items: [task], total: 26, page: 1, pageSize: 25 })
      .mockResolvedValueOnce({ items: [{ ...task, id: 1273, title: 'Проверить документы' }], total: 26, page: 2, pageSize: 25 })
      .mockResolvedValueOnce({ items: [task], total: 1, page: 1, pageSize: 25 })
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 25 })
      .mockResolvedValueOnce({ items: [task], total: 1, page: 1, pageSize: 25 });
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenTask={onOpenTask} />);
    const tab = await screen.findByRole('button', { name: 'Задачи' });
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(tab);
    fireEvent.click(await screen.findByRole('button', { name: 'Подготовить заявление' }));
    expect(onOpenTask).toHaveBeenCalledWith(1272, {
      scope: expect.any(String), page: 1, pageSize: 25, search: '', status: 'all', taskId: 1272,
    });
    expect(screen.getByRole('cell', { name: 'Готово' })).toBeTruthy();
    expect(apiService.getTaskJournalItems).toHaveBeenNthCalledWith(1,
      { billingContractId: 77, page: 1, pageSize: 25, sortBy: 'dueAt', sortDir: 'desc' },
      { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    await screen.findByRole('button', { name: 'Проверить документы' });
    expect(apiService.getTaskJournalItems).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ billingContractId: 77, page: 2 }),
      { signal: expect.any(AbortSignal) });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск задач договора' }), { target: { value: '  заявление  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти задачи' }));
    await screen.findByRole('button', { name: 'Подготовить заявление' });
    expect(apiService.getTaskJournalItems).toHaveBeenNthCalledWith(3,
      expect.objectContaining({ billingContractId: 77, page: 1, search: 'заявление' }),
      { signal: expect.any(AbortSignal) });
    fireEvent.change(screen.getByLabelText('Статус задач договора'), { target: { value: 'active' } });
    await screen.findByText('По выбранным фильтрам задачи не найдены.');
    expect(apiService.getTaskJournalItems).toHaveBeenNthCalledWith(4,
      expect.objectContaining({ billingContractId: 77, page: 1, search: 'заявление', status: 'active' }),
      { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры задач' }));
    await screen.findByRole('button', { name: 'Подготовить заявление' });
    expect(apiService.getTaskJournalItems).toHaveBeenNthCalledWith(5,
      { billingContractId: 77, page: 1, pageSize: 25, sortBy: 'dueAt', sortDir: 'desc' },
      { signal: expect.any(AbortSignal) });

    rolePermissionsResult.tasks.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenTask={onOpenTask} />);
    expect(screen.queryByRole('heading', { name: 'Задачи по договору' })).toBeNull();
    expect(screen.queryByText('Проверить документы')).toBeNull();
  });

  it.each([true, false])('restores the filtered contract task list after opening a task (%s)', async taskStillMatches => {
    rolePermissionsResult.tasks.canView = true;
    const list = vi.mocked(apiService.getTaskJournalItems);
    const firstTask = { id: 1272, title: 'Первое заявление', assigneeName: 'Исполнитель',
      dueAt: '2026-11-13T08:00:00Z', status: 'done' } as TaskJournalItem;
    const targetTask = { ...firstTask, id: 1273, title: 'Второе заявление' };
    let targetMatches = true;
    list.mockImplementation(async (query = {}) => ({
      items: query.page === 2 ? targetMatches ? [targetTask] : [] : [firstTask],
      total: targetMatches ? 11 : 1, page: query.page ?? 1, pageSize: query.pageSize ?? 25,
    }));
    const open = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenTask={open} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Задачи' }));
    await screen.findByRole('button', { name: firstTask.title });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск задач договора' }), { target: { value: ' заявление ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти задачи' }));
    fireEvent.change(screen.getByLabelText('Статус задач договора'), { target: { value: 'done' } });
    fireEvent.change(await screen.findByLabelText('Строк на странице'), { target: { value: '10' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: targetTask.title }));
    expect(open).toHaveBeenCalledWith(1273, {
      scope: expect.any(String), page: 2, pageSize: 10, search: 'заявление', status: 'done', taskId: 1273,
    });
    const [, position] = open.mock.lastCall!;
    view.unmount();
    targetMatches = taskStillMatches;
    list.mockClear();

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenTask={open} initialTaskListPosition={position} />);
    const heading = await screen.findByRole('heading', { name: 'Задачи по договору' });
    expect(screen.getByLabelText('Поиск задач договора')).toHaveProperty('value', 'заявление');
    expect(screen.getByLabelText('Статус задач договора')).toHaveProperty('value', 'done');
    expect(list).toHaveBeenNthCalledWith(1, { billingContractId: 77, page: 2, pageSize: 10, search: 'заявление',
      status: 'done', sortBy: 'dueAt', sortDir: 'desc' }, { signal: expect.any(AbortSignal) });
    const focus = taskStillMatches ? await screen.findByRole('button', { name: targetTask.title }) : heading;
    await waitFor(() => expect(document.activeElement).toBe(focus));
    if (!taskStillMatches) expect(screen.getByRole('button', { name: firstTask.title })).toBeTruthy();
  });

  it('loads the current contract history on demand and hides it when audit access is revoked', async () => {
    rolePermissionsResult.audit.canView = true;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', sentForSigningAt: '2026-04-10T08:00:00Z',
      concludedAt: '2026-04-11T08:00:00Z', terminationDate: '2026-11-12',
    });
    vi.mocked(apiService.getObjectAuditHistory).mockResolvedValue([{
      id: 1, objectType: 'contract', objectId: 77, action: 'created',
      description: 'Первоначальная редакция договора', createdAt: '2026-11-12T10:00:00Z',
    }]);
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const stages = await screen.findByRole('region', { name: 'Этапы договора' });
    expect(within(stages).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Начало действия по договору10.04.2026', 'Передан на подписание10.04.2026', 'Договор заключён11.04.2026', 'Договор расторгнут12.11.2026',
    ]);
    const history = within(stages).getByRole('button', { name: 'Открыть историю договора' });
    expect(apiService.getObjectAuditHistory).not.toHaveBeenCalled();
    fireEvent.click(history);
    expect(await screen.findByText('Первоначальная редакция договора')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'История договора' })).toBeTruthy();
    expect(apiService.getObjectAuditHistory).toHaveBeenCalledWith('contract', 77);

    rolePermissionsResult.audit.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'История' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Открыть историю договора' })).toBeNull();
    expect(within(stages).getByText('Договор расторгнут')).toBeTruthy();
    expect(screen.queryByText('Первоначальная редакция договора')).toBeNull();
    expect(apiService.getObjectAuditHistory).toHaveBeenCalledOnce();
  });

  it.each([false, true])('separates the contractual term from actual termination (open-ended: %s)', async isOpenEnded => {
    rolePermissionsResult.accounts.canView = false;
    rolePermissionsResult.payments.canView = false;
    rolePermissionsResult.acts.canView = false;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', startDate: '2026-04-13',
      isOpenEnded, validUntil: '2027-04-13', terminationDate: '2026-11-12',
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const stages = within(await screen.findByRole('region', { name: 'Этапы договора' }));
    const expectedTail = [
      'Начало действия по договору13.04.2026',
      'Договор расторгнут12.11.2026',
      ...(!isOpenEnded ? ['Окончание срока по договору13.04.2027'] : []),
    ];
    expect(stages.getAllByRole('listitem').map(item => item.textContent)).toEqual(expectedTail);
    fireEvent.click(stages.getByRole('button', { name: 'Открыть хронологию' }));
    const chronology = within(await screen.findByRole('region', { name: 'Хронология договора' }));
    expect(chronology.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Дата договора10.04.2026', ...expectedTail]);
    expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
    expect(apiService.getStandaloneContractSettlement).not.toHaveBeenCalled();
    expect(apiService.getActsSummary).not.toHaveBeenCalled();
  });

  it('keeps dates in the overview and retries only the unavailable document events', async () => {
    rolePermissionsResult.accounts.canView = false;
    rolePermissionsResult.payments.canView = false;
    let rejectActs!: (error: Error) => void;
    const summary = await apiService.getActsSummary();
    vi.mocked(apiService.getActsSummary).mockClear()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectActs = reject; }))
      .mockResolvedValue({ ...summary, lastSignedAt: '2026-04-17T10:00:00Z' });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const stages = within(await screen.findByRole('region', { name: 'Этапы договора' }));
    expect(stages.getByText('Начало действия по договору')).toBeTruthy();
    expect(stages.getByRole('status').textContent).toContain('Загружаем события');
    await act(async () => rejectActs(new Error('Offline')));
    expect(stages.getByText('Начало действия по договору')).toBeTruthy();
    expect(stages.getByText('Часть этапов по документам недоступна.')).toBeTruthy();
    fireEvent.click(stages.getByRole('button', { name: 'Повторить загрузку этапов' }));
    expect(await stages.findByRole('button', { name: 'Последний подписанный акт' })).toBeTruthy();
    expect(stages.queryByText('Часть этапов по документам недоступна.')).toBeNull();
    expect(apiService.getActsSummary).toHaveBeenCalledTimes(2);
    expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
    expect(apiService.getStandaloneContractSettlement).not.toHaveBeenCalled();
  });

  it('opens contract chronology with saved dates and retries financial events without opening audit', async () => {
    rolePermissionsResult.payments.canView = false;
    rolePermissionsResult.accounts.canView = false;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, startDate: '2026-04-13', sentForSigningAt: '2026-04-11T08:00:00Z',
      concludedAt: '2026-04-12T08:00:00Z',
    });
    const summary = await apiService.getActsSummary();
    vi.mocked(apiService.getActsSummary).mockClear().mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue({ ...summary, lastSignedAt: '2026-04-17T10:00:00Z', lastSignedActId: 201, lastSignedActNumber: 'А-201', lastSignedActAmount: 75 });
    const openAct = vi.fn();
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenActEditor={openAct} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть хронологию' }));
    const chronology = within(screen.getByRole('region', { name: 'Хронология договора' }));
    expect(document.activeElement).toBe(chronology.getByRole('heading'));
    expect(screen.getByRole('button', { name: 'Хронология' }).getAttribute('aria-current')).toBe('true');
    expect(chronology.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Дата договора10.04.2026', 'Передан на подписание11.04.2026', 'Договор заключён12.04.2026', 'Начало действия по договору13.04.2026',
    ]);
    expect((await chronology.findByRole('alert')).textContent).toContain('Не удалось загрузить дату подписания акта.');
    expect(apiService.getActsSummary).toHaveBeenCalledOnce();
    fireEvent.click(chronology.getByRole('button', { name: 'Повторить загрузку' }));
    fireEvent.click(await chronology.findByRole('button', { name: 'Открыть акт №А-201' }));
    expect(chronology.getByText('Сумма акта 75 ₽')).toBeTruthy();
    expect(openAct).toHaveBeenCalledExactlyOnceWith(201, expect.objectContaining({
      tab: 'acts', relatedScope: 'contract', signedWithDateOnly: true, returnTab: 'chronology',
    }));
    expect(chronology.queryByRole('alert')).toBeNull();
    expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
    expect(apiService.getStandaloneContractSettlement).not.toHaveBeenCalled();
    expect(apiService.getObjectAuditHistory).not.toHaveBeenCalled();

    rolePermissionsResult.acts.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenActEditor={openAct} />);
    expect(chronology.queryByRole('button', { name: 'Открыть акт №А-201' })).toBeNull();
    expect(chronology.queryByText('Сумма акта 75 ₽')).toBeNull();
    expect(chronology.queryByText('Последний подписанный акт')).toBeNull();
    expect(chronology.getByText('Договор заключён')).toBeTruthy();
  });

  it.each([
    ['invoice', 'available', 'chronology'], ['unpaid invoice', 'available', 'chronology'], ['expense invoice', 'available', 'chronology'],
    ['act', 'available', 'chronology'], ['payment', 'available', 'chronology'],
    ['act', 'replaced', 'chronology'], ['act', 'focus moved', 'chronology'],
    ['invoice', 'available', 'overview'], ['act', 'available', 'overview'], ['payment', 'available', 'overview'],
    ['act', 'replaced', 'overview'], ['act', 'focus moved', 'overview'],
    ['act', 'retry', 'chronology'], ['act', 'retry with moved focus', 'overview'],
  ] as const)('returns from a linked %s with %s focus in %s', async (kind, outcome, source) => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const openAct = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const openPayment = vi.fn<(id: number, type: Payment['type'], position: ContractPaymentListPosition) => void>();
    const invoices = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear().mockResolvedValue({
      ...invoices, incomeSettlement: { paid: 100, outstanding: 50, count: 2,
        lastPaymentDate: '2026-11-04', lastPaymentInvoiceId: 86, lastPaymentInvoiceNumber: 'Д-86',
        lastInvoiceDate: '2026-11-05', lastInvoiceId: 87, lastInvoiceNumber: 'Д-87' },
      expenseSettlement: { paid: 0, outstanding: 300, count: 1, lastInvoiceDate: '2026-11-03', lastInvoiceId: 88 },
    });
    const acts = await apiService.getActsSummary();
    vi.mocked(apiService.getActsSummary).mockClear().mockResolvedValue({
      ...acts, lastSignedAt: '2026-11-06', lastSignedActId: 219, lastSignedActNumber: 'А-219',
    });
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([
      { type: 'Expense', paid: 120, lastPaymentDate: '2026-11-07', lastPaymentId: 146 },
    ]);

    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice}
      onOpenActEditor={openAct} onOpenMoneyEditor={openPayment} />);
    const sectionName = source === 'overview' ? 'Этапы договора' : 'Хронология договора';
    const tabName = source === 'overview' ? 'Обзор' : 'Хронология';
    if (source === 'chronology') fireEvent.click(await screen.findByRole('button', { name: tabName }));
    const buttons = {
      invoice: 'Открыть счёт №Д-86', 'unpaid invoice': 'Открыть счёт №Д-87', 'expense invoice': 'Открыть счёт №88',
      act: 'Открыть акт №А-219', payment: 'Открыть платёж №146',
    };
    const lifecycle = within(await screen.findByRole('region', { name: sectionName }));
    fireEvent.click(await lifecycle.findByRole('button', { name: buttons[kind] }));
    const documentPosition = openInvoice.mock.calls[0]?.[1] ?? openAct.mock.calls[0]?.[1];
    const paymentPosition = openPayment.mock.calls[0]?.[2];
    expect((documentPosition ?? paymentPosition)?.returnTab).toBe(source);
    if (kind === 'unpaid invoice' || kind === 'expense invoice') {
      const income = kind === 'unpaid invoice';
      expect(openInvoice).toHaveBeenCalledExactlyOnceWith(income ? 87 : 88, expect.objectContaining({
        tab: 'invoices', settlementType: income ? 'Income' : 'Expense', returnTab: 'chronology',
      }));
      const event = within(lifecycle.getByRole('button', { name: buttons[kind] }).closest('li')!);
      expect(event.getByText(income ? 'Последний доходный счёт' : 'Последний расходный счёт')).toBeTruthy();
      expect(event.getByText(income ? '05.11.2026' : '03.11.2026')).toBeTruthy();
    }
    view.unmount();

    let finishActRead!: (value: typeof acts) => void;
    const retry = outcome === 'retry' || outcome === 'retry with moved focus';
    if (retry) {
      vi.mocked(apiService.getActsSummary).mockRejectedValueOnce(new Error('Сводка актов временно недоступна.'));
      vi.mocked(apiService.getActsSummary).mockImplementationOnce(() => new Promise(resolve => { finishActRead = resolve; }));
    } else if (outcome !== 'available') {
      vi.mocked(apiService.getActsSummary).mockImplementationOnce(() => new Promise(resolve => { finishActRead = resolve; }));
    }
    const returned = render(<ContractDetailPage contractId={77} onBack={vi.fn()}
      onOpenInvoiceEditor={openInvoice} onOpenActEditor={openAct} onOpenMoneyEditor={openPayment}
      initialDocumentListPosition={documentPosition} initialPaymentListPosition={paymentPosition} />);
    const heading = await screen.findByRole('heading', { name: sectionName });
    if (outcome === 'available') {
      const button = await within(heading.closest('section')!).findByRole('button', { name: buttons[kind] });
      await waitFor(() => expect(document.activeElement).toBe(button));
    } else if (retry) {
      const section = within(heading.closest('section')!);
      const repeat = await section.findByRole('button', { name: source === 'overview' ? 'Повторить загрузку этапов' : 'Повторить загрузку' });
      expect(document.activeElement).toBe(heading);
      repeat.focus();
      fireEvent.click(repeat);
      const tab = screen.getByRole('button', { name: tabName });
      if (outcome === 'retry with moved focus') tab.focus();
      await waitFor(() => expect(finishActRead).toBeTypeOf('function'));
      await act(async () => finishActRead({ ...acts, lastSignedAt: '2026-11-06', lastSignedActId: 219, lastSignedActNumber: 'А-219' }));
      const button = await section.findByRole('button', { name: buttons[kind] });
      expect(document.activeElement).toBe(outcome === 'retry with moved focus' ? tab : button);
    } else {
      expect(document.activeElement).toBe(document.body);
      const tab = screen.getByRole('button', { name: tabName });
      if (outcome === 'focus moved') tab.focus();
      await waitFor(() => expect(finishActRead).toBeTypeOf('function'));
      await act(async () => finishActRead({ ...acts, lastSignedAt: '2026-11-06',
        lastSignedActId: outcome === 'replaced' ? 220 : 219, lastSignedActNumber: outcome === 'replaced' ? 'А-220' : 'А-219' }));
      expect(document.activeElement).toBe(outcome === 'focus moved' ? tab : heading);
    }
    expect(screen.getByRole('button', { name: tabName }).getAttribute('aria-current')).toBe('true');
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();
    expect(apiService.getPaymentsV2).not.toHaveBeenCalled();
    returned.unmount();

    vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: 78 });
    render(<ContractDetailPage contractId={78} onBack={vi.fn()}
      initialDocumentListPosition={documentPosition} initialPaymentListPosition={paymentPosition} />);
    expect((await screen.findByRole('button', { name: 'Обзор' })).getAttribute('aria-current')).toBe('true');
  });

  it('keeps the return to chronology after opening a later invoice page and visiting an invoice', async () => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const invoiceSummary = vi.mocked(apiService.getInvoicesSummary);
    const summary = await apiService.getInvoicesSummary();
    invoiceSummary.mockClear().mockResolvedValue({
      ...summary, incomeSettlement: { paid: 100, outstanding: 0, count: 11, lastPaymentDate: '2026-11-04' },
    });
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockImplementation(async options => ({
      items: [{ id: 86, number: 'Д-86', date: '2026-11-04', createdAt: '2026-11-04', amount: 100,
        paidAmount: 100, outstandingAmount: 0, isPaid: true, status: 'Completed', type: 'Income' }],
      total: 11, page: options?.page ?? 1, pageSize: 10,
    }));
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Хронология' }));
    const chronology = within(screen.getByRole('region', { name: 'Хронология договора' }));
    fireEvent.click(await chronology.findByRole('button', { name: 'Последнее поступление по счетам' }));
    await screen.findByRole('button', { name: 'Вернуться к хронологии договора' });
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Д-86' }));
    const position = openInvoice.mock.calls[0][1];
    expect(position).toMatchObject({ fromChronologyList: true, page: 2, settlementType: 'Income', openedDocumentId: 86 });
    view.unmount();

    invoices.mockClear();
    render(<ContractDetailPage contractId={77} onBack={vi.fn()}
      onOpenInvoiceEditor={openInvoice} initialDocumentListPosition={position} />);
    expect(await screen.findByRole('button', { name: 'Д-86' })).toBeTruthy();
    expect(invoices).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: 77, activeOnly: true, type: 'Income', page: 2 }));
    invoiceSummary.mockClear().mockResolvedValue({ ...summary,
      incomeSettlement: { paid: 150, outstanding: 0, count: 11, lastPaymentDate: '2026-11-09' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к хронологии договора' }));
    const heading = await screen.findByRole('heading', { name: 'Хронология договора' });
    expect(document.activeElement).toBe(heading);
    expect(await within(heading.closest('section')!).findByText('09.11.2026')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Вернуться к хронологии договора' })).toBeNull();
  });

  it('reuses scoped financial summaries in analytics and opens the relevant contract documents', async () => {
    const invoiceSummary = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear().mockResolvedValue({
      ...invoiceSummary, expenseSettlement: { count: 2, paid: 50, outstanding: 75, outstandingInvoiceCount: 1 },
    });
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([
      { type: 'Income', paid: 120, lastPaymentDate: '2026-11-07' },
    ]);
    vi.mocked(apiService.getActsSummary).mockResolvedValue({
      created: { count: 1, amount: 100 }, transferred: { count: 0, amount: 0 },
      signed: { count: 2, amount: 250 }, terminated: { count: 1, amount: 80 },
      totalAmount: 430, totalCount: 4,
    });
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const tab = await screen.findByRole('button', { name: 'Аналитика' });
    fireEvent.click(tab);
    const analytics = within(screen.getByRole('region', { name: 'Аналитика договора' }));
    expect(tab.getAttribute('aria-current')).toBe('true');
    expect((await analytics.findByText('Осталось оплатить')).nextElementSibling?.textContent).toBe('75 ₽');
    expect(analytics.getByText('Счетов с остатком').nextElementSibling?.textContent).toBe('1');
    expect((await analytics.findByText('Получено вне счетов')).nextElementSibling?.textContent).toBe('120 ₽');
    expect((await analytics.findByText('Подписаны')).nextElementSibling?.textContent).toBe('2 шт. · 250 ₽');
    expect(analytics.getByText('Расторгнуты').nextElementSibling?.textContent).toBe('1 шт. · 80 ₽');
    expect(apiService.getInvoicesSummary).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
    expect(apiService.getActsSummary).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
    expect(apiService.getStandaloneContractSettlement).toHaveBeenCalledExactlyOnceWith(77, expect.any(AbortSignal));
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();

    vi.mocked(apiService.getInvoicesSummary).mockResolvedValueOnce({
      ...invoiceSummary, expenseSettlement: { count: 2, paid: 70, outstanding: 55, outstandingInvoiceCount: 1 },
    });
    fireEvent.click(analytics.getByRole('button', { name: 'Обновить оплаты' }));
    expect(analytics.getByText('Получено вне счетов').nextElementSibling?.textContent).toBe('120 ₽');
    expect(analytics.getByText('Подписаны').nextElementSibling?.textContent).toBe('2 шт. · 250 ₽');
    expect((await analytics.findByText('Осталось оплатить')).nextElementSibling?.textContent).toBe('55 ₽');
    expect(apiService.getInvoicesSummary).toHaveBeenCalledTimes(2);
    expect(apiService.getActsSummary).toHaveBeenCalledTimes(1);
    expect(apiService.getStandaloneContractSettlement).toHaveBeenCalledTimes(1);

    fireEvent.click(analytics.getByRole('button', { name: 'Открыть расходные счета с остатком' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Счета в договоре' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: 77, type: 'Expense', outstandingOnly: true, page: 1,
    }));

    rolePermissionsResult.accounts.canView = false;
    rolePermissionsResult.payments.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Аналитика' }));
    const limitedAnalytics = within(screen.getByRole('region', { name: 'Аналитика договора' }));
    expect(limitedAnalytics.queryByRole('region', { name: 'Оплаты и остатки по счетам' })).toBeNull();
    expect(limitedAnalytics.queryByRole('region', { name: 'Оплаты вне счетов' })).toBeNull();
    fireEvent.click(limitedAnalytics.getByRole('button', { name: 'Открыть акты договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Акты в договоре' }));
    expect(apiService.getActs).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: 77, page: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Аналитика' }));

    rolePermissionsResult.acts.canView = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(screen.queryByRole('region', { name: 'Аналитика договора' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Аналитика' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Обзор' }).getAttribute('aria-current')).toBe('true');
  });

  it('shows full invoicing without implying payment or contractual completion', async () => {
    vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, invoiceAmountTotal: 80_000 });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const overview = within(await screen.findByRole('region', { name: 'Обзор договора' }));
    expect(overview.getByText('Выставлена вся сумма')).toBeTruthy();
    expect(overview.getByRole('progressbar', { name: 'Выставлено по договору' })).toHaveProperty('value', 100);
    expect(overview.queryByText(/Осталось выставить|Исполнен/)).toBeNull();
    expect(overview.getByText('Сумма всех связанных счетов').nextElementSibling?.textContent).toBe((80_000).toLocaleString('ru-RU'));
    expect(overview.queryByText(/Сумма .*счетов .* суммы договора на/)).toBeNull();
  });

  it.each([
    ['Fixed', null, 5000, null],
    ['Actual', 10000, 5000, null],
    ['Fixed', 10000, undefined, null],
    ['Fixed', 10000, 12000, '120% от суммы договора'],
  ] as const)('shows invoicing progress for %s amount %s and active invoices %s when available', async (billingMode, amount, activeIncomeInvoiceAmountTotal, progress) => {
    vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, billingMode, amount, activeIncomeInvoiceAmountTotal });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const overview = within(await screen.findByRole('region', { name: 'Обзор договора' }));
    const bar = overview.queryByRole('progressbar', { name: 'Выставлено по договору' });
    if (progress) {
      expect(bar?.getAttribute('aria-valuetext')).toBe(progress);
      expect(bar).toHaveProperty('value', 100);
      expect(overview.getByText('Выставлено сверх суммы')).toBeTruthy();
    } else {
      expect(bar).toBeNull();
      if (activeIncomeInvoiceAmountTotal === undefined) {
        expect(overview.getByText('Сумма выставленных счетов недоступна')).toBeTruthy();
      }
    }
  });

  it('keeps failed comment text and displays the saved comment in the discussion and overview', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const saved = { id: 1, contractId: 77, authorName: 'Бухгалтер', text: 'Сверили оплату', createdAt: '2026-11-13T08:00:00Z' };
    vi.mocked(apiService.createContractComment).mockRejectedValueOnce(new Error('Не удалось сохранить запись'))
      .mockResolvedValueOnce(saved);
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const tab = await screen.findByRole('button', { name: 'Комментарии' });
    expect(await screen.findByRole('region', { name: 'Примечания к договору' })).toBeTruthy();
    fireEvent.click(tab);
    expect(await screen.findByText('Комментариев пока нет.')).toBeTruthy();
    const input = screen.getByLabelText('Новый комментарий');
    fireEvent.change(input, { target: { value: saved.text } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить комментарий' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось сохранить запись');
    expect(input).toHaveProperty('value', saved.text);

    vi.mocked(apiService.getContractComments).mockResolvedValue({ items: [saved], total: 1, page: 1, pageSize: 25 });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить комментарий' }));
    expect(await screen.findByText(saved.text)).toBeTruthy();
    expect(apiService.createContractComment).toHaveBeenLastCalledWith(77, saved.text);
    expect(input).toHaveProperty('value', '');
    rolePermissionsResult.contracts.canEdit = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(await screen.findByText(saved.text)).toBeTruthy();
    expect(screen.queryByLabelText('Новый комментарий')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    const notes = within(await screen.findByRole('region', { name: 'Примечания к договору' }));
    expect(await notes.findByText(saved.text)).toBeTruthy();
    expect(notes.queryByRole('button', { name: 'Добавить примечание' })).toBeNull();
  });

  it('adds a note from the overview and opens the full discussion', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const items = [4, 3, 2, 1].map(id => ({ id, contractId: 77, authorName: 'Сотрудник',
      text: `Запись ${id}`, createdAt: '2026-11-13T08:00:00Z' }));
    vi.mocked(apiService.getContractComments).mockResolvedValue({ items, total: 4, page: 1, pageSize: 25 });
    const saved = { ...items[0], id: 5, text: 'Согласовали новые сроки' };
    vi.mocked(apiService.createContractComment).mockResolvedValueOnce(saved);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const notes = within(await screen.findByRole('region', { name: 'Примечания к договору' }));
    expect(await notes.findByText('Запись 4')).toBeTruthy();
    expect(notes.queryByText('Запись 1')).toBeNull();
    fireEvent.click(notes.getByRole('button', { name: 'Добавить примечание' }));
    const input = notes.getByRole('textbox', { name: 'Новый комментарий' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: saved.text } });
    vi.mocked(apiService.getContractComments).mockResolvedValue({ items: [saved, ...items], total: 5, page: 1, pageSize: 25 });
    fireEvent.click(notes.getByRole('button', { name: 'Добавить комментарий' }));
    expect(await notes.findByText(saved.text)).toBeTruthy();
    expect(apiService.createContractComment).toHaveBeenCalledExactlyOnceWith(77, saved.text);
    expect(notes.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(notes.getByRole('button', { name: 'Все комментарии' }));
    const discussion = within(await screen.findByRole('region', { name: 'Комментарии к договору' }));
    expect(await discussion.findByText('Запись 1')).toBeTruthy();
  });

  it('opens on the overview with amounts and settlement terms, then switches to the working lists', async () => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const openAct = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-11-12',
      invoiceAmountTotal: 70_000, activeIncomeInvoiceAmountTotal: 50_000,
      terminationFinancialTerms: 'Возврат по соглашению сторон',
    });
    const baseline = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear();
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      ...baseline, incomeSettlement: { paid: 250, outstanding: 0, count: 2, lastPaymentDate: '2026-11-04',
        lastPaymentInvoiceId: 86, lastPaymentInvoiceNumber: 'Д-86', lastPaymentInvoicePaidAmount: 180 },
      expenseSettlement: { paid: 50, outstanding: 75, count: 1, lastPaymentDate: '2026-11-05', lastPaymentInvoicePaidAmount: 50 },
    });
    const acts = await apiService.getActsSummary();
    vi.mocked(apiService.getActsSummary).mockClear();
    vi.mocked(apiService.getActsSummary).mockResolvedValue({
      ...acts, lastSignedAt: '2026-11-06T07:00:00Z', lastSignedActId: 219, lastSignedActNumber: 'А-219', lastSignedActAmount: 95,
    });
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([
      { type: 'Income', paid: 120, lastPaymentDate: '2026-11-07' },
    ]);
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} onOpenActEditor={openAct} />);
    const overview = await screen.findByRole('region', { name: 'Обзор договора' });
    expect(screen.getByRole('button', { name: 'Обзор' }).getAttribute('aria-current')).toBe('true');
    expect(within(overview).getByText('Возврат по соглашению сторон')).toBeTruthy();
    expect(within(overview).getByText(/80% · Осталось выставить/)).toBeTruthy();
    expect(within(overview).getByText(/Сумма действующих доходных счетов ниже суммы договора на 20%/)).toBeTruthy();
    const balances = within(await within(overview).findByRole('region', { name: 'Оплаты и остатки по счетам' }));
    expect((await balances.findByText('Получено')).nextElementSibling?.textContent).toBe('250 ₽');
    expect(balances.getByText('Осталось получить').nextElementSibling?.textContent).toBe('0 ₽');
    expect(balances.getByText('Осталось оплатить').nextElementSibling?.textContent).toBe('75 ₽');
    expect(balances.getByText('Последнее поступление').nextElementSibling?.textContent).toBe('04.11.2026');
    expect(balances.getByText('Последняя оплата').nextElementSibling?.textContent).toBe('05.11.2026');
    expect((await within(overview).findByText('Последнее подписание акта')).querySelector('time')?.textContent).toBe('06.11.2026');
    expect(apiService.getActsSummary).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
    const standalone = within(within(overview).getByRole('region', { name: 'Оплаты вне счетов' }));
    expect((await standalone.findByText('Получено вне счетов')).nextElementSibling?.textContent).toBe('120 ₽');
    expect(standalone.getByText('07.11.2026').tagName).toBe('TIME');
    expect(apiService.getInvoicesSummary).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getPaymentsV2).not.toHaveBeenCalled();

    const stages = within(within(overview).getByRole('region', { name: 'Этапы договора' }));
    expect(stages.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Начало действия по договору10.04.2026',
      'Последнее поступление по счетам04.11.2026Получено по счёту 180 ₽Открыть счёт №Д-86',
      'Последняя оплата расходного счёта05.11.2026Оплачено по счёту 50 ₽',
      'Последний подписанный акт06.11.2026Сумма акта 95 ₽Открыть акт №А-219',
      'Поступление вне счетов07.11.2026',
      'Договор расторгнут12.11.2026',
    ]);
    fireEvent.click(stages.getByRole('button', { name: 'Открыть счёт №Д-86' }));
    expect(openInvoice).toHaveBeenCalledExactlyOnceWith(86, expect.objectContaining({
      tab: 'invoices', relatedScope: 'contract', page: 1, outstandingType: null, settlementType: 'Income',
    }));
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    openInvoice.mockClear();
    fireEvent.click(stages.getByRole('button', { name: 'Открыть акт №А-219' }));
    expect(openAct).toHaveBeenCalledExactlyOnceWith(219, expect.objectContaining({
      tab: 'acts', relatedScope: 'contract', page: 1, signedWithDateOnly: true,
    }));
    expect(apiService.getActs).not.toHaveBeenCalled();
    fireEvent.click(stages.getByRole('button', { name: 'Последний подписанный акт' }));
    expect(await screen.findByRole('heading', { name: 'Акты в договоре' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: /^Дата подписания/ })).toBeTruthy();
    expect(apiService.getActs).toHaveBeenLastCalledWith({
      contractId: 77, signedWithDateOnly: true, page: 1, pageSize: 10, sortBy: 'signedAt', sortDir: 'desc',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Показать все акты договора' }));
    expect(apiService.getActs).toHaveBeenLastCalledWith({
      contractId: 77, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));

    fireEvent.click(stages.getByRole('button', { name: 'Последнее поступление по счетам' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Счета в договоре' }));
    expect(screen.getByText('Действующие доходные счета договора.')).toBeTruthy();
    expect(apiService.getInvoices).toHaveBeenLastCalledWith({
      contractId: 77, type: 'Income', activeOnly: true, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc',
    });
    vi.mocked(apiService.getInvoices).mockImplementation(async options => ({
      items: [{ id: 87, number: 'Д-87', date: '2026-11-04', createdAt: '2026-11-04', amount: 250,
        paidAmount: 250, outstandingAmount: 0, isPaid: true, status: 'Completed', type: 'Expense' }],
      total: 11, page: options?.page ?? 1, pageSize: 10,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    await stages.findByRole('button', { name: 'Последняя оплата расходного счёта' });
    fireEvent.click(stages.getByRole('button', { name: 'Последняя оплата расходного счёта' }));
    expect(screen.getByText('Действующие расходные счета договора.')).toBeTruthy();
    expect(apiService.getInvoices).toHaveBeenLastCalledWith({
      contractId: 77, type: 'Expense', activeOnly: true, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc',
    });
    await screen.findByRole('button', { name: 'Д-87' });
    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Д-87' }));
    const position = openInvoice.mock.calls[0][1];
    expect(position).toMatchObject({ tab: 'invoices', page: 2, outstandingType: null, settlementType: 'Expense' });
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ activeOnly: true, type: 'Expense', page: 2 }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать все счета договора' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith({
      contractId: 77, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));

    fireEvent.click(screen.getByRole('button', { name: 'Стороны' }));
    expect(screen.queryByRole('region', { name: 'Обзор договора' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Контрагенты договора' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    expect(screen.getByRole('region', { name: 'Обзор договора' })).toBe(overview);
    view.unmount();
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    expect(await screen.findByText('Действующие расходные счета договора.')).toBeTruthy();
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ activeOnly: true, type: 'Expense', page: 2 }));
  });

  it('opens contract-only financial lists from the overview and focuses the selected list', async () => {
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    const overview = within(await screen.findByRole('region', { name: 'Обзор договора' }));
    const contractQuery = { contractId: 77, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc' };

    fireEvent.click(overview.getByRole('button', { name: 'Открыть счета договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Счета в договоре' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(contractQuery);
    fireEvent.click(screen.getByRole('button', { name: 'Все счета клиентов' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ clientIds: '10,20' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(overview.getByRole('button', { name: 'Открыть счета договора' }));
    expect(apiService.getInvoices).toHaveBeenLastCalledWith(contractQuery);

    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(overview.getByRole('button', { name: 'Открыть акты договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Акты в договоре' }));
    expect(apiService.getActs).toHaveBeenLastCalledWith(contractQuery);

    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(overview.getByRole('button', { name: 'Открыть платежи договора' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Платежи договора' }));
    expect(apiService.getPaymentsV2).toHaveBeenLastCalledWith({ ...contractQuery, excludeInvoiceDocuments: true });
  });

  it('opens recorded standalone payments from the overview and can return to all contract payments', async () => {
    const openPayment = vi.fn<(id: number, type: Payment['type'], position: ContractPaymentListPosition) => void>();
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([
      { type: 'Expense', paid: 120, lastPaymentDate: '2026-11-07', lastPaymentId: 146 },
    ]);
    vi.mocked(apiService.getPaymentsV2).mockResolvedValueOnce({
      items: [{ id: 146, type: 'Expense', date: '2026-11-05', lastPaymentDate: '2026-11-07', amount: 500,
        paidAmount: 120, description: 'Отдельная оплата' } as Payment],
      total: 1, page: 1, pageSize: 10,
      summary: { income: 0, expense: 120, balance: -120, incomeCount: 0, expenseCount: 1, total: 1 },
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenMoneyEditor={openPayment} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть платёж №146' }));
    expect(openPayment).toHaveBeenCalledExactlyOnceWith(146, 'Expense',
      expect.objectContaining({ page: 1, type: 'Expense' }));
    expect(apiService.getPaymentsV2).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть расходы вне счетов' }));
    const row = within((await screen.findByText('Отдельная оплата')).closest('tr')!);
    expect(row.getByText('120')).toBeTruthy();
    expect(row.getByText('07.11.2026')).toBeTruthy();
    expect(apiService.getPaymentsV2).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: 77, standalonePaidOnly: true, type: 'Expense', page: 1,
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Показать все платежи договора' }));
    expect(apiService.getPaymentsV2).toHaveBeenLastCalledWith({
      contractId: 77, excludeInvoiceDocuments: true, page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc',
    });
  });

  it.each([
    { list: 'invoices', openList: 'Открыть счета договора', search: 'Поиск счетов', openRow: 'Открыть счёт Д-87', id: 87 },
    { list: 'acts', openList: 'Открыть акты договора', search: 'Поиск актов', openRow: 'Открыть акт А-201', id: 201 },
    { list: 'payments', openList: 'Открыть платежи договора', search: 'Поиск платежей', openRow: 'Открыть платёж 146', id: 146 },
  ] as const)('opens a document with its identifier column hidden ($list)', async ({ list, openList, search, openRow, id }) => {
    hiddenTableIdentifier.settingsKey = `contract_detail_${list}_table`;
    const openDocument = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const openPayment = vi.fn<(id: number, type: Payment['type'], position: ContractPaymentListPosition) => void>();
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [{ id: 87, number: 'Д-87', date: '2026-11-04', createdAt: '2026-11-04', amount: 250,
        paidAmount: 250, outstandingAmount: 0, isPaid: true, status: 'Completed', type: 'Expense' }],
      total: 1, page: 1, pageSize: 10,
    });
    vi.mocked(apiService.getActs).mockResolvedValue({
      items: [{ id: 201, number: 'А-201', date: '2026-11-12', amount: 100, status: 'Signed' } as Act],
      total: 1, page: 1, pageSize: 10,
    });
    vi.mocked(apiService.getPaymentsV2).mockResolvedValue({
      items: [{ id: 146, type: 'Expense', date: '2026-11-05', amount: 500, paidAmount: 120 } as Payment],
      total: 1, page: 1, pageSize: 10,
      summary: { income: 0, expense: 120, balance: -120, incomeCount: 0, expenseCount: 1, total: 1 },
    });
    const props = { contractId: 77, onBack: vi.fn(), onOpenInvoiceEditor: openDocument,
      onOpenActEditor: openDocument, onOpenMoneyEditor: openPayment };
    const view = render(<ContractDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: openList }));
    fireEvent.change(screen.getByRole('searchbox', { name: search }), { target: { value: 'проверка' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    expect(screen.queryByRole('columnheader', { name: /^(Номер счёта|Номер счета|Номер акта|ID)/ })).toBeNull();
    const open = await screen.findByRole('button', { name: openRow });
    expect(within(open.closest('tr')!).getByRole('checkbox')).toHaveProperty('disabled', true);
    fireEvent.click(open);
    const expectedPosition = expect.objectContaining({ page: 1, search: 'проверка', openedDocumentId: id });
    if (list === 'payments') {
      expect(openPayment).toHaveBeenCalledExactlyOnceWith(id, 'Expense', expectedPosition);
    } else {
      expect(openDocument).toHaveBeenCalledExactlyOnceWith(id, expectedPosition);
    }
    const returnProps = { initialDocumentListPosition: openDocument.mock.calls[0]?.[1],
      initialPaymentListPosition: openPayment.mock.calls[0]?.[2] };
    view.unmount();

    const restored = render(<ContractDetailPage {...props} {...returnProps} />);
    expect(await screen.findByRole('button', { name: openRow })).toBe(document.activeElement);
    expect(screen.getByRole('searchbox', { name: search })).toHaveProperty('value', 'проверка');
    restored.rerender(<ContractDetailPage contractId={77} onBack={props.onBack} {...returnProps} />);
    expect(screen.queryByRole('button', { name: openRow })).toBeNull();
  });

  it.each(['found', 'removed', 'error', 'focus moved', 'error and focus moved'] as const)('restores the filtered payment list and focus on return (%s)', async outcome => {
    const openPayment = vi.fn<(id: number, type: Payment['type'], position: ContractPaymentListPosition) => void>();
    const payment = { id: 146, type: 'Expense', date: '2026-11-05', amount: 500, paidAmount: 120 } as Payment;
    const summary = { income: 0, expense: 120, balance: -120, incomeCount: 0, expenseCount: 11, total: 11 };
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([{ type: 'Expense', paid: 120, lastPaymentDate: null }]);
    const payments = vi.mocked(apiService.getPaymentsV2);
    payments.mockImplementation(async options => ({ items: [payment], total: 11, page: options?.page ?? 1, pageSize: 10, summary }));
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenMoneyEditor={openPayment} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть расходы вне счетов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск платежей' }), { target: { value: '  госпошлина  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    expect(payments).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: 77, excludeInvoiceDocuments: true, standalonePaidOnly: true, type: 'Expense', page: 1, search: 'госпошлина',
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    const paymentButton = await screen.findByRole('button', { name: '146' });
    fireEvent.click(paymentButton);
    const position = openPayment.mock.calls[0][2];
    expect(position).toMatchObject({ type: 'Expense', page: 2, search: 'госпошлина', openedDocumentId: 146 });
    view.unmount();

    type PaymentPage = Awaited<ReturnType<typeof apiService.getPaymentsV2>>;
    let finishReturn!: (page: PaymentPage) => void;
    const correctedPage = { items: outcome === 'removed' ? [] : [payment], total: outcome === 'removed' ? 0 : 10,
      page: 1, pageSize: 10, summary };
    payments.mockClear();
    const failedInitially = outcome === 'error' || outcome === 'error and focus moved';
    const focusMoved = outcome === 'focus moved' || outcome === 'error and focus moved';
    if (failedInitially) {
      payments.mockRejectedValueOnce(new Error('Список платежей временно недоступен.'));
    }
    payments.mockResolvedValueOnce({ items: [], total: 10, page: 2, pageSize: 10, summary })
      .mockImplementationOnce(() => new Promise(resolve => { finishReturn = resolve; }));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenMoneyEditor={openPayment}
      initialPaymentListPosition={position} />);
    const heading = await screen.findByRole('heading', { name: 'Платежи договора' });
    if (failedInitially) {
      const retry = await screen.findByRole('button', { name: 'Повторить загрузку платежей' });
      expect(document.activeElement).toBe(heading);
      fireEvent.click(retry);
    }
    await waitFor(() => expect(finishReturn).toBeTypeOf('function'));
    const search = screen.getByRole('searchbox', { name: 'Поиск платежей' });
    if (focusMoved) search.focus();
    await act(async () => finishReturn(correctedPage));
    if (outcome === 'removed') {
      expect(await screen.findByText('Платежи не найдены')).toBeTruthy();
      expect(document.activeElement).toBe(heading);
    } else {
      const returned = await screen.findByRole('button', { name: '146' });
      expect(document.activeElement).toBe(focusMoved ? search : returned);
    }
    expect(payments).toHaveBeenNthCalledWith(1, expect.objectContaining({ standalonePaidOnly: true, type: 'Expense', page: 2, search: 'госпошлина' }));
    if (failedInitially) expect(payments).toHaveBeenNthCalledWith(2, payments.mock.calls[0][0]);
    expect(payments).toHaveBeenLastCalledWith(expect.objectContaining({ standalonePaidOnly: true, type: 'Expense', page: 1, search: 'госпошлина' }));
    expect(search).toHaveProperty('value', 'госпошлина');
    payments.mockResolvedValue({ ...correctedPage, items: [payment], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить поиск' }));
    expect(payments.mock.lastCall?.[0]).not.toHaveProperty('search');
    expect(payments.mock.lastCall?.[0]).toMatchObject({ contractId: 77, standalonePaidOnly: true, type: 'Expense', page: 1 });
    await screen.findByRole('button', { name: '146' });
  });

  it.each([
    { side: 'incomeSettlement', inconsistent: { count: 1, paid: -10, outstanding: 30 } },
    { side: 'expenseSettlement', inconsistent: { count: 1, paid: 20, outstanding: -30 } },
    { side: 'incomeSettlement', inconsistent: { count: 0, paid: 0, outstanding: 0, cancelledOutstanding: 15 } },
    { side: 'expenseSettlement', inconsistent: { count: 0, paid: 20, outstanding: 30 } },
    { side: 'incomeSettlement', inconsistent: { count: 1, paid: 20, outstanding: 30, outstandingInvoiceCount: 2 } },
    { side: 'expenseSettlement', inconsistent: { count: 1, paid: 20, outstanding: 30, outstandingInvoiceCount: 0 } },
    { side: 'incomeSettlement', inconsistent: { count: 1, paid: 20, outstanding: 0, outstandingInvoiceCount: 1 } },
    { side: 'expenseSettlement', inconsistent: { count: 1, paid: 20, outstanding: 0, lastPaymentInvoicePaidAmount: 25 } },
  ] as const)('withholds contradictory $side totals until a valid summary arrives ($inconsistent)', async ({ side, inconsistent }) => {
    const summaries = vi.mocked(apiService.getInvoicesSummary);
    const baseline = await apiService.getInvoicesSummary();
    summaries.mockClear().mockResolvedValue({
      ...baseline, [side]: inconsistent,
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);

    const section = within(await screen.findByRole('region', { name: 'Оплаты и остатки по счетам' }));
    expect((await section.findByRole('alert')).textContent).toBe('Сводка оплат по договору недоступна.');
    expect(section.queryByText('Нет доступных действующих счетов по договору.')).toBeNull();
    expect(section.queryByText('Счетов с остатком')).toBeNull();
    expect(section.queryByRole('button', { name: /счета с остатком/ })).toBeNull();

    summaries.mockResolvedValue({
      ...baseline,
      incomeSettlement: { count: 2, paid: 20, outstanding: 30, outstandingInvoiceCount: 1, cancelledOutstanding: 15 },
    });
    fireEvent.click(section.getByRole('button', { name: 'Обновить оплаты' }));
    expect((await section.findByText('Осталось получить')).nextElementSibling?.textContent).toBe('30 ₽');
    expect(section.getByText('Счетов с остатком').nextElementSibling?.textContent).toBe('1');
    expect(section.queryByRole('alert')).toBeNull();
    expect(summaries).toHaveBeenCalledTimes(2);
    expect(summaries).toHaveBeenLastCalledWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
  });

  it('opens only expense invoices with an outstanding balance and clears the filter on scope changes', async () => {
    const summary = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      ...summary, incomeSettlement: { paid: 100, outstanding: 0, count: 1 },
      expenseSettlement: { paid: 50, outstanding: 75, count: 1 },
    });
    vi.mocked(apiService.getInvoices).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);

    const expenseButton = await screen.findByRole('button', { name: 'Открыть расходные счета с остатком' });
    expect(screen.queryByRole('button', { name: 'Открыть доходные счета с остатком' })).toBeNull();
    fireEvent.click(expenseButton);
    const listQuery = { page: 1, pageSize: 10, sortBy: 'date', sortDir: 'desc' };
    await waitFor(() => expect(apiService.getInvoices).toHaveBeenLastCalledWith({
      ...listQuery, contractId: 77, type: 'Expense', outstandingOnly: true,
    }));
    expect(screen.getByText('Расходные счета договора с остатком к оплате.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр по остатку' }));
    await waitFor(() => expect(apiService.getInvoices).toHaveBeenLastCalledWith({ ...listQuery, contractId: 77 }));
    expect(screen.queryByRole('button', { name: 'Вернуться к оплатам и остаткам' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть расходные счета с остатком' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все счета клиентов' }));
    await waitFor(() => expect(apiService.getInvoices).toHaveBeenLastCalledWith({ ...listQuery, clientIds: '10,20' }));
    expect(screen.queryByRole('button', { name: 'Сбросить фильтр по остатку' })).toBeNull();
  });

  it('returns from an outstanding invoice through the filtered list to its refreshed financial summary', async () => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const summary = await apiService.getInvoicesSummary();
    const summaries = vi.mocked(apiService.getInvoicesSummary);
    summaries.mockResolvedValue({ ...summary, expenseSettlement: { paid: 50, outstanding: 75, count: 1 } });
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockResolvedValue({ items: [{
      id: 402, number: 'Р-402', date: '2026-11-12', createdAt: '2026-11-12',
      type: 'Expense', amount: 125, outstandingAmount: 75, status: 'Processing', isPaid: false,
    }], total: 1, page: 1, pageSize: 10 });
    const first = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Аналитика' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть расходные счета с остатком' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Р-402' }));
    const position = openInvoice.mock.calls[0][1];
    expect(position).toMatchObject({ tab: 'invoices', outstandingType: 'Expense', settlementOrigin: 'analytics' });
    first.unmount();

    invoices.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
    summaries.mockClear().mockResolvedValue({ ...summary, expenseSettlement: { paid: 125, outstanding: 0, count: 1 } });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    await screen.findByText('Расходные счета договора с остатком к оплате.');
    expect(invoices).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'Expense', outstandingOnly: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к оплатам и остаткам' }));
    const analytics = within(await screen.findByRole('region', { name: 'Аналитика договора' }));
    const heading = analytics.getByRole('heading', { name: 'Оплаты и остатки по счетам' });
    expect(document.activeElement).toBe(heading);
    expect((await analytics.findByText('Осталось оплатить')).nextElementSibling?.textContent).toBe('0 ₽');
    expect(summaries).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
  });

  it.each([
    { type: 'Income', direction: 'доходные', tab: 'overview', paidLabel: 'Получено', remainderLabel: 'Осталось получить' },
    { type: 'Expense', direction: 'расходные', tab: 'analytics', paidLabel: 'Оплачено', remainderLabel: 'Осталось оплатить' },
  ] as const)('opens and restores closed $type balances separately from payments and debt', async ({
    type, direction, tab, paidLabel, remainderLabel,
  }) => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const summary = await apiService.getInvoicesSummary();
    const summaries = vi.mocked(apiService.getInvoicesSummary);
    const side = type === 'Income' ? 'incomeSettlement' : 'expenseSettlement';
    summaries.mockResolvedValue({ ...summary, [side]: { paid: 60, outstanding: 0, cancelledOutstanding: 40, count: 1 } });
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockResolvedValue({ items: [{
      id: 407, number: 'З-407', date: '2026-11-12', createdAt: '2026-11-12',
      type, amount: 100, paidAmount: 60, outstandingAmount: 0, closedRemainderAmount: 40, status: 'Processing', isPaid: false,
    }], total: 1, page: 1, pageSize: 10 });

    const first = render(<ContractDetailPage contractId={77} onBack={vi.fn()} onOpenInvoiceEditor={openInvoice} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Счета' }));
    const invoice = await screen.findByRole('button', { name: 'З-407' });
    const row = within(invoice.closest('tr')!);
    expect(row.getByText('Закрыто 40 ₽')).toBeTruthy();
    expect(row.getByText('Остаток закрыт')).toBeTruthy();
    expect(invoices.mock.lastCall?.[0]).not.toHaveProperty('closedRemainderOnly');
    fireEvent.click(screen.getByRole('button', { name: tab === 'analytics' ? 'Аналитика' : 'Обзор' }));
    const settlement = within(await screen.findByRole('region', { name: 'Оплаты и остатки по счетам' }));
    const button = await settlement.findByRole('button', { name: `Открыть ${direction} счета с закрытым остатком` });
    expect(settlement.getByText(paidLabel, { selector: 'dt' }).nextElementSibling?.textContent).toBe('60 ₽');
    expect(settlement.getByText(remainderLabel).nextElementSibling?.textContent).toBe('0 ₽');
    expect(settlement.getByText('Закрыто неоплаченного остатка').nextElementSibling?.textContent).toBe('40 ₽');
    expect(settlement.queryByRole('button', { name: `Открыть ${direction} счета с остатком` })).toBeNull();
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'З-407' }));
    expect(screen.getByText('Закрыто 40 ₽')).toBeTruthy();
    const query = { contractId: 77, type, activeOnly: true, closedRemainderOnly: true };
    expect(invoices).toHaveBeenLastCalledWith(expect.objectContaining(query));
    const position = openInvoice.mock.calls[0][1];
    expect(position).toMatchObject({ closedRemainderOnly: true, settlementType: type, settlementOrigin: tab, outstandingType: null });
    first.unmount();

    invoices.mockClear();
    summaries.mockClear().mockResolvedValue({ ...summary, [side]: { paid: 65, outstanding: 0, cancelledOutstanding: 35, count: 1 } });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} initialDocumentListPosition={position} />);
    await screen.findByRole('button', { name: 'З-407' });
    expect(invoices).toHaveBeenLastCalledWith(expect.objectContaining(query));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к оплатам и остаткам' }));
    const refreshed = within(await screen.findByRole('region', { name: 'Оплаты и остатки по счетам' }));
    expect(document.activeElement).toBe(refreshed.getByRole('heading', { name: 'Оплаты и остатки по счетам' }));
    expect((await refreshed.findByText('Закрыто неоплаченного остатка')).nextElementSibling?.textContent).toBe('35 ₽');
    expect(refreshed.getByText(paidLabel, { selector: 'dt' }).nextElementSibling?.textContent).toBe('65 ₽');
    expect(summaries).toHaveBeenCalledExactlyOnceWith({ contractId: 77 }, { signal: expect.any(AbortSignal) });
  });

  it('keeps contract clients as plain text when clients section is hidden', async () => {
    Object.assign(rolePermissionsResult.clients, { canView: false });
    const onOpenClient = vi.fn();

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
        onOpenClient={onOpenClient}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Стороны' }));
    expect(within(screen.getByRole('table')).getByText('Клиент 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Клиент 1' })).toBeNull();
    expect(onOpenClient).not.toHaveBeenCalled();
  });

  it('disables counterparty selection when clients and legal entities are hidden', async () => {
    Object.assign(rolePermissionsResult.clients, { canView: false });
    Object.assign(rolePermissionsResult.legalEntities, { canView: false });
    rolePermissionsResult.contracts.canEdit = true;

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать' }));
    fireEvent.click(screen.getByRole('button', { name: 'Стороны' }));

    const addCounterpartyButton = screen.getByRole('button', { name: 'Добавить контрагента' }) as HTMLButtonElement;
    expect(addCounterpartyButton.disabled).toBe(true);
  });

  it('shows saved contract data in read mode and discards an unsaved edit', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, title: 'Ведение дела', description: 'Согласованные услуги' });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Договор № CTR-77' })).toBeTruthy();
    expect(screen.getByText('Ведение дела')).toBeTruthy();
    expect(screen.queryByLabelText('Название договора')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    fireEvent.change(screen.getByLabelText('Название договора'), { target: { value: 'Черновик названия' } });
    fireEvent.change(screen.getByLabelText('Описание'), { target: { value: 'Черновик описания' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отменить редактирование' }));

    expect(screen.getByText('Ведение дела')).toBeTruthy();
    expect(screen.getByText('Согласованные услуги')).toBeTruthy();
    expect(screen.queryByText('Черновик названия')).toBeNull();
    expect(apiService.updateContract).not.toHaveBeenCalled();
  });

  it('omits editing controls for a read-only contract role', async () => {
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Договор № CTR-77' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Редактировать' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
  });

  it('shows the contract returned by the server after saving', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.updateContract).mockResolvedValue({ ...contractFixture, title: 'Новое название' });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать' }));
    fireEvent.change(screen.getByLabelText('Название договора'), { target: { value: ' Новое название ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Новое название')).toBeTruthy();
    expect(apiService.updateContract).toHaveBeenCalledWith(77, expect.objectContaining({ title: ' Новое название ' }));
    expect(screen.queryByLabelText('Название договора')).toBeNull();
  });

  it('discards the draft and ignores the pending save response when edit access is revoked', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const savedContract = { ...contractFixture, title: 'Действующее название' };
    vi.mocked(apiService.getContract).mockResolvedValue(savedContract);
    let resolveSave: (contract: Contract) => void = () => {};
    vi.mocked(apiService.updateContract).mockReturnValue(new Promise(resolve => { resolveSave = resolve; }));
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать' }));
    fireEvent.change(screen.getByLabelText('Название договора'), { target: { value: 'Черновик названия' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(apiService.updateContract).toHaveBeenCalledOnce();

    rolePermissionsResult.contracts.canEdit = false;
    view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    await screen.findByText('Действующее название');
    await act(async () => { resolveSave({ ...savedContract, title: 'Поздний ответ на сохранение' }); });

    expect(screen.queryByText('Поздний ответ на сохранение')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Редактировать' })).toBeNull();
    expect(deliveryToastSuccess).not.toHaveBeenCalled();
  });

  describe('canonical delivery image defaults', () => {
    it.each(['Мессенджер', 'Э-подпись'])('prepares the contract PDF for %s without overriding saved image choices', async channel => {
      Object.assign(authState.user.role, { name: 'admin' });
      const pdf = configureDocumentDeliveryTestApi('contract', 77, 10);
      vi.mocked(apiService.downloadContractDocument).mockResolvedValueOnce(pdf);
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: channel }));
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      if (channel === 'Мессенджер') {
        await screen.findAllByText(/Получатель PDF/);
        expect((screen.getByRole('button', { name: /Подготовить и отправить/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранный документ/));
        fireEvent.click(screen.getByRole('button', { name: /Подготовить и отправить/ }));
        await waitFor(() => expect(apiService.queueMessengerDocumentDelivery).toHaveBeenCalledExactlyOnceWith(102));
        expect(apiService.prepareFinancialDocumentMessengerDelivery).toHaveBeenCalledExactlyOnceWith('contract', 77, pdf, expect.objectContaining({ recipientBindingId: 8, confirmRecipientAndDocument: true }));
      } else {
        fireEvent.click(await screen.findByText('Подписант PDF'));
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/));
        fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
        await waitFor(() => expect(apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith('contract', 77, pdf, expect.objectContaining({ clientId: 10, signerAccountIds: [7], confirmSnapshotAndSigners: true })));
        expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      }
      expect(apiService.downloadContractDocument).toHaveBeenCalledExactlyOnceWith(77, 'pdf');
    });
  });

  describe('delivery ownership', () => {
    it.each(['Мессенджер', 'Э-подпись'].flatMap(channel => ['document', 'user', 'role', 'scope', 'admin'].map(change => ({ channel, change }))))('closes $channel and discards confirmation after $change', async ({ channel, change }) => {
      Object.assign(authState.user.role, { name: 'admin' });
      vi.mocked(apiService.getContract).mockImplementation(async id => ({ ...contractFixture, id, number: String(id) }));
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: channel }));
      const title = channel === 'Мессенджер' ? 'Отправка документа в мессенджер' : 'Электронная подпись';
      expect(await screen.findByLabelText(title)).toBeTruthy(); changeOwner(change);
      if (change === 'admin') Object.assign(authState.user.role, { name: 'employee' });
      view.rerender(<ContractDetailPage contractId={change === 'document' ? 78 : 77} onBack={vi.fn()} />);
      await waitFor(() => expect(screen.queryByLabelText(title)).toBeNull());
      Object.assign(authState.user, { id: 7, role: { id: 1, name: 'admin' } }); rolePermissionsResult.contracts.viewScope = 'all';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByLabelText(title)).toBeNull();
    });
    const deferred = <T,>() => {
      let resolve!: (value: T) => void; let reject!: (error: Error) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      return { promise, resolve, reject };
    };
    const changeOwner = (change: string) => {
      if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
      if (change === 'role') authState.user = { id: 7, role: { id: 2 } };
      if (change === 'export') rolePermissionsResult.contracts.canExport = false;
      if (change === 'view') rolePermissionsResult.contracts.canView = false;
      if (change === 'scope') rolePermissionsResult.contracts.viewScope = 'own';
    };
    it.each(['document', 'user', 'role', 'export', 'view', 'scope', 'unmount'] as const)('rejects a pending email prompt after %s', async change => {
      const pending = deferred<string | null>(); dialogPromptMock.mockReturnValueOnce(pending.promise);
      vi.mocked(apiService.getContract).mockImplementation(async id => ({ ...contractFixture, id, number: String(id) }));
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Email' }));
      expect(dialogPromptMock).toHaveBeenCalledOnce(); changeOwner(change);
      if (change === 'unmount') view.unmount(); else view.rerender(<ContractDetailPage contractId={change === 'document' ? 78 : 77} onBack={vi.fn()} />);
      await act(async () => pending.resolve('client@example.test'));
      expect(apiService.sendContractByEmail).not.toHaveBeenCalled(); expect(deliveryToastSuccess).not.toHaveBeenCalled();
    });
    it.each(['email-success', 'email-error', 'disk-success', 'disk-error'] as const)('ignores %s after a scope change', async action => {
      const pending = deferred<never>(); dialogPromptMock.mockResolvedValueOnce('client@example.test');
      const send = vi.mocked(action.startsWith('email') ? apiService.sendContractByEmail : apiService.uploadContractDocumentToYandexDisk);
      send.mockReturnValueOnce(pending.promise);
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: action.startsWith('email') ? 'Email' : 'Я.Диск' }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce()); rolePermissionsResult.contracts.viewScope = 'own';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await act(async () => { if (action.endsWith('error')) pending.reject(new Error('stale delivery failure')); else pending.resolve({ path: '/old' } as never); });
      expect(deliveryToastSuccess).not.toHaveBeenCalled(); expect(deliveryToastError).not.toHaveBeenCalled();
      expect(screen.queryByText('stale delivery failure')).toBeNull();
    });
    it.each(['export', 'disk-view', 'disk-create'] as const)('denies disk delivery without %s', async denied => {
      if (denied === 'export') rolePermissionsResult.contracts.canExport = false;
      if (denied === 'disk-view') rolePermissionsResult.yandexDisk.canView = false;
      if (denied === 'disk-create') rolePermissionsResult.yandexDisk.canCreate = false;
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      const button = (await openContractDocuments()).getByRole('button', { name: 'Я.Диск' });
      expect((button as HTMLButtonElement).disabled).toBe(true); fireEvent.click(button);
      expect(apiService.uploadContractDocumentToYandexDisk).not.toHaveBeenCalled();
    });
    it('sends only the current contract and serializes email with disk delivery', async () => {
      const pending = deferred<string | null>(); dialogPromptMock.mockReturnValueOnce(pending.promise);
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Email' }));
      const disk = screen.getByRole('button', { name: 'Я.Диск' });
      expect((disk as HTMLButtonElement).disabled).toBe(true); fireEvent.click(disk);
      await act(async () => pending.resolve('client@example.test'));
      expect(apiService.sendContractByEmail).toHaveBeenCalledExactlyOnceWith(77, { format: 'pdf', email: 'client@example.test' });
      expect(apiService.uploadContractDocumentToYandexDisk).not.toHaveBeenCalled();
      expect(deliveryToastSuccess).toHaveBeenCalledOnce();
    });
    it('uploads the current contract to disk with permitted access and saved image defaults', async () => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Я.Диск' }));
      await waitFor(() => expect(deliveryToastSuccess).toHaveBeenCalledOnce());
      expect(apiService.uploadContractDocumentToYandexDisk).toHaveBeenCalledExactlyOnceWith(77, 'pdf');
      expect(deliveryToastError).not.toHaveBeenCalled();
      expect((screen.getByRole('button', { name: 'Я.Диск' }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('downloads and sends contract documents from the detail header', async () => {
    dialogPromptMock.mockResolvedValueOnce('client@example.com');

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(apiService.getContract).toHaveBeenCalledWith(77);
    });

    fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Word' }));
    expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
    await waitFor(() => expect((within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByRole('button', { name: 'Скачать Word' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByRole('button', { name: 'Скачать Word' }));

    await waitFor(() => {
      expect(apiService.downloadContractDocument).toHaveBeenCalledWith(77, 'word', { includeLogo: false, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal) });
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    await waitFor(() => expect((within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByRole('button', { name: 'Скачать PDF' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Изображения в документе' })).getByRole('button', { name: 'Скачать PDF' }));

    await waitFor(() => {
      expect(apiService.downloadContractDocument).toHaveBeenCalledWith(77, 'pdf', { includeLogo: false, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal) });
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Email' }));

    await waitFor(() => {
      expect(apiService.sendContractByEmail).toHaveBeenCalledWith(77, {
        email: 'client@example.com',
        format: 'pdf',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Я.Диск' }));

    await waitFor(() => {
      expect(apiService.uploadContractDocumentToYandexDisk).toHaveBeenCalledWith(77, 'pdf');
    });
  });

  describe('termination copy owner', () => {
    const terminated = { ...contractFixture, status: 'Terminated' as const, terminationDate: '2026-04-12', terminationTerms: 'Согласованное прекращение услуг' };
    beforeEach(() => vi.mocked(apiService.getContract).mockResolvedValue(terminated));

    it.each(['login', 'user', 'scope', 'export', 'back', 'error'] as const)('copy session expansion fences the former termination copy on %s', async change => {
      const session = documentCopyTestSession(); let resolve!: (blob: Blob) => void; let reject!: (error: Error) => void;
      const pending = new Promise<Blob>((yes, no) => { resolve = yes; reject = no; });
      vi.mocked(apiService.downloadContractTerminationAgreement).mockReturnValueOnce(pending);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}); const back = vi.fn();
      try {
        const view = render(<ContractDetailPage contractId={77} onBack={back} />);
        const button = (await openContractDocuments()).getByRole('button', { name: 'Соглашение PDF' }); fireEvent.click(button); fireEvent.click(button);
        expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledExactlyOnceWith(77, 'pdf');
        if (change === 'login') session.replace();
        if (change === 'back') { fireEvent.click(screen.getByRole('button', { name: 'Назад' })); expect(back).toHaveBeenCalledOnce(); }
        if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
        if (change === 'export') rolePermissionsResult.contracts.canExport = false;
        if (change === 'scope' || change === 'error') rolePermissionsResult.contracts.viewScope = 'own';
        if (['user', 'export', 'scope', 'error'].includes(change)) view.rerender(<ContractDetailPage contractId={77} onBack={back} />);
        await act(async () => { if (change === 'error') reject(new Error('Старая ошибка соглашения')); else resolve(new Blob(['late agreement'])); });
        expect(click).not.toHaveBeenCalled(); expect(deliveryToastSuccess).not.toHaveBeenCalled(); expect(deliveryToastError).not.toHaveBeenCalled();
      } finally { click.mockRestore(); session.restore(); }
    });

    it.each(['export', 'view'] as const)('copy session expansion refuses termination download without %s', async denied => {
      if (denied === 'export') rolePermissionsResult.contracts.canExport = false; else rolePermissionsResult.contracts.canView = false;
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      if (denied === 'export') {
        const button = (await openContractDocuments()).getByRole('button', { name: 'Соглашение PDF' }); expect((button as HTMLButtonElement).disabled).toBe(true); fireEvent.click(button);
      } else await screen.findByText('Нет доступа к договору.');
      expect(apiService.downloadContractTerminationAgreement).not.toHaveBeenCalled();
    });

    it('copy session expansion keeps a new termination copy locked after the former finally', async () => {
      let first!: (blob: Blob) => void; let second!: (blob: Blob) => void;
      vi.mocked(apiService.getContract).mockImplementation(async id => ({ ...terminated, id, number: String(id) }));
      vi.mocked(apiService.downloadContractTerminationAgreement).mockReturnValueOnce(new Promise(resolve => { first = resolve; })).mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Соглашение PDF' }));
        view.rerender(<ContractDetailPage contractId={78} onBack={vi.fn()} />); const button = (await openContractDocuments()).getByRole('button', { name: 'Соглашение PDF' }); fireEvent.click(button);
        expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledTimes(2);
        await act(async () => first(new Blob(['old agreement']))); expect((button as HTMLButtonElement).disabled).toBe(true); expect(click).not.toHaveBeenCalled();
        await act(async () => second(new Blob(['current agreement']))); expect(click).toHaveBeenCalledOnce(); expect(deliveryToastSuccess).toHaveBeenCalledOnce();
        expect(click.mock.contexts[0]).toHaveProperty('download', 'contract-termination-78.pdf');
      } finally { click.mockRestore(); }
    });

    it('copy session expansion downloads the current termination PDF with permitted access', async () => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); fireEvent.click((await openContractDocuments()).getByRole('button', { name: 'Соглашение PDF' }));
        await waitFor(() => expect(click).toHaveBeenCalledOnce()); expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledExactlyOnceWith(77, 'pdf');
        expect(deliveryToastSuccess).toHaveBeenCalledOnce(); expect(deliveryToastError).not.toHaveBeenCalled();
      } finally { click.mockRestore(); }
    });
  });

  describe('image print dialog', () => {
    it.each((['print', 'word'] as const).flatMap(format => (['login', 'refresh'] as const).map(mode => ({ format, mode }))))('copy session expansion handles contract $format after $mode', async ({ format, mode }) => {
      const session = documentCopyTestSession(); let finish!: (blob: Blob) => void;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const operation = vi.mocked(format === 'print' ? apiService.prepareDocumentPrint : apiService.downloadContractDocument);
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
        operation.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const dialog = await open(format); fireEvent.click(dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : 'Скачать Word' }));
        expect(operation).toHaveBeenCalledOnce(); if (mode === 'login') session.replace(); else session.refresh();
        await act(async () => finish(new Blob(['current copy'])));
        if (format === 'print') {
          const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
          if (mode === 'login') { expect(popup.close).toHaveBeenCalledOnce(); expect(popup.location.href).toBe(''); }
          else expect(popup.location.href).toContain('blob:');
        } else expect(click).toHaveBeenCalledTimes(mode === 'login' ? 0 : 1);
      } finally { click.mockRestore(); session.restore(); }
    });

    it('copy session expansion closes the contract dialog on a same-user replacement login', async () => {
      const session = documentCopyTestSession();
      try {
        const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready(); await open('pdf');
        session.replace(); view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { session.restore(); }
    });

    it('copy session expansion refuses to open contract defaults from a former login', async () => {
      const session = documentCopyTestSession();
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready(); session.replace();
        fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull(); expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
      } finally { session.restore(); }
    });
    it('copy session fences a late contract PDF before auth rerender', async () => {
      const session = documentCopyTestSession(); let finish!: (blob: Blob) => void;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
        vi.mocked(apiService.downloadContractDocument).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const dialog = await open('pdf'); fireEvent.click(dialog.getByRole('button', { name: 'Скачать PDF' }));
        expect(apiService.downloadContractDocument).toHaveBeenCalledOnce(); session.replace();
        await act(async () => finish(new Blob(['late copy'])));
        expect(click).not.toHaveBeenCalled();
      } finally { click.mockRestore(); session.restore(); }
    });
    const open = async (format: 'print' | 'word' | 'pdf') => {
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? 'Печать' : format === 'word' ? 'Word' : 'PDF' }));
      const dialog = within(screen.getByRole('dialog', { name: 'Изображения в документе' }));
      await waitFor(() => expect((dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : `Скачать ${format === 'word' ? 'Word' : 'PDF'}` }) as HTMLButtonElement).disabled).toBe(false));
      return dialog;
    };
    const ready = openContractDocuments;

    it.each(['print', 'word', 'pdf'] as const)('starts the contract document copy with its saved defaults for %s', async format => {
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockResolvedValueOnce({ includeLogo: true, includeSeal: true, includeSignature: false });
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      const dialog = await open(format);
      expect(apiService.getDocumentImagePrintDefaults).toHaveBeenCalledExactlyOnceWith('contracts', 77, expect.any(AbortSignal));
      expect((dialog.getByLabelText('Логотип') as HTMLInputElement).checked).toBe(true);
      expect((dialog.getByLabelText('Печать') as HTMLInputElement).checked).toBe(true);
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      expect(apiService.prepareDocumentPrint).not.toHaveBeenCalled();
      if (format === 'print') expect(dialog.getByText(/Отмена в системном окне печати/)).toBeTruthy();
      fireEvent.click(dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : `Скачать ${format === 'word' ? 'Word' : 'PDF'}` }));
      const options = { includeLogo: true, includeSeal: true, includeSignature: false, signal: expect.any(AbortSignal) };
      if (format === 'print') {
        await waitFor(() => expect(apiService.prepareDocumentPrint).toHaveBeenCalledExactlyOnceWith('contracts', 77, options));
        expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      } else await waitFor(() => expect(apiService.downloadContractDocument).toHaveBeenCalledExactlyOnceWith(77, format, options));
      expect(apiService.updateContract).not.toHaveBeenCalled();
    });

    it.each(['switch', 'user', 'role', 'scope', 'revoke', 'hide', 'unmount'] as const)('aborts contract document defaults and ignores the former scope on %s', async change => {
      let finish!: (value: { includeLogo: boolean; includeSeal: boolean; includeSignature: boolean }) => void;
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      fireEvent.click(screen.getByRole('button', { name: 'Word' }));
      const signal = vi.mocked(apiService.getDocumentImagePrintDefaults).mock.calls[0][2]!;
      if (change === 'unmount') view.unmount();
      else {
        if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
        if (change === 'role') authState.user = { id: 7, role: { id: 2 } };
        if (change === 'scope') rolePermissionsResult.contracts.viewScope = 'own';
        if (change === 'revoke') rolePermissionsResult.contracts.canExport = false;
        if (change === 'hide') rolePermissionsResult.contracts.canView = false;
        if (change === 'switch') vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: 78, number: 'CTR-78' });
        view.rerender(<ContractDetailPage contractId={change === 'switch' ? 78 : 77} onBack={vi.fn()} />);
      }
      expect(signal.aborted).toBe(true);
      await act(async () => finish({ includeLogo: true, includeSeal: true, includeSignature: true }));
      expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled(); expect(apiService.updateContract).not.toHaveBeenCalled();
    });

    it('keeps a contract default-loading error blocked until the explicit retry succeeds', async () => {
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockRejectedValueOnce(new Error('Нет доступа к настройкам'));
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      fireEvent.click(screen.getByRole('button', { name: 'Word' }));
      const dialog = within(screen.getByRole('dialog', { name: 'Изображения в документе' }));
      expect((await dialog.findByRole('alert')).textContent).toContain('Нет доступа к настройкам');
      expect((dialog.getByRole('button', { name: 'Скачать Word' }) as HTMLButtonElement).disabled).toBe(true);
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole('button', { name: 'Повторить загрузку' }));
      await waitFor(() => expect((dialog.getByRole('button', { name: 'Скачать Word' }) as HTMLButtonElement).disabled).toBe(false));
      expect(apiService.getDocumentImagePrintDefaults).toHaveBeenCalledTimes(2);
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
    });

    it.each(['print', 'word', 'pdf'] as const)('confirms independent images for %s without saving the contract', async format => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      const dialog = (await open(format));
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByLabelText('Логотип')); fireEvent.click(dialog.getByLabelText('Подпись'));
      fireEvent.click(dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : `Скачать ${format === 'word' ? 'Word' : 'PDF'}` }));
      const options = { includeLogo: true, includeSeal: false, includeSignature: true, signal: expect.any(AbortSignal) };
      if (format === 'print') {
        await waitFor(() => expect(apiService.prepareDocumentPrint).toHaveBeenCalledExactlyOnceWith('contracts', 77, options));
        expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      } else await waitFor(() => expect(apiService.downloadContractDocument).toHaveBeenCalledExactlyOnceWith(77, format, options));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
      expect(apiService.updateContract).not.toHaveBeenCalled();
      if (format === 'print') {
        const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
        expect(popup.location.href).toBe('blob:contract'); expect(popup.close).not.toHaveBeenCalled();
      }
    });

    it('cancels before confirmation without fetching a document', async () => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      fireEvent.click((await open('word')).getByRole('button', { name: 'Отмена' }));
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
    });

    it('retains choices on failure and retries with a fresh request', async () => {
      vi.mocked(apiService.downloadContractDocument).mockRejectedValueOnce(new Error('Синтетический отказ')).mockResolvedValueOnce(new Blob(['contract']));
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      const dialog = (await open('word')); fireEvent.click(dialog.getByLabelText('Печать'));
      fireEvent.click(dialog.getByRole('button', { name: 'Скачать Word' })); await dialog.findByRole('alert');
      expect((dialog.getByLabelText('Печать') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(dialog.getByRole('button', { name: 'Скачать Word' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
      const calls = vi.mocked(apiService.downloadContractDocument).mock.calls;
      expect(calls).toHaveLength(2); expect(calls[1][2]?.signal).not.toBe(calls[0][2]?.signal);
    });

    it('aborts print and closes its pending window immediately on cancellation', async () => {
      let resolve!: (value: Blob) => void; const pending = new Promise<Blob>(done => { resolve = done; });
      vi.mocked(apiService.prepareDocumentPrint).mockReturnValueOnce(pending);
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      const dialog = (await open('print')); fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      const signal = vi.mocked(apiService.prepareDocumentPrint).mock.calls[0][2]!.signal!;
      const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
      fireEvent.click(dialog.getByRole('button', { name: 'Отмена' }));
      expect(signal.aborted).toBe(true); expect(popup.close).toHaveBeenCalled();
      await act(async () => { resolve(new Blob(['late'])); await pending; });
      expect(popup.location.href).toBe('');
    });

    it.each(['switch', 'unmount', 'revoke', 'hide'] as const)('fences a late document on %s', async change => {
      let resolve!: (value: Blob) => void; const pending = new Promise<Blob>(done => { resolve = done; });
      vi.mocked(apiService.downloadContractDocument).mockReturnValueOnce(pending);
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      fireEvent.click((await open('word')).getByRole('button', { name: 'Скачать Word' }));
      const signal = vi.mocked(apiService.downloadContractDocument).mock.calls[0][2]!.signal!;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
      try {
        if (change === 'unmount') view.unmount();
        else {
          if (change === 'revoke') rolePermissionsResult.contracts.canExport = false;
          if (change === 'hide') rolePermissionsResult.contracts.canView = false;
          if (change === 'switch') vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: 78, number: 'CTR-78' });
          view.rerender(<ContractDetailPage contractId={change === 'switch' ? 78 : 77} onBack={vi.fn()} />);
        }
        expect(signal.aborted).toBe(true);
        await act(async () => { resolve(new Blob(['late'])); await pending; });
        expect(click).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { click.mockRestore(); }
    });

    it('disables document actions without export permission', async () => {
      rolePermissionsResult.contracts.canExport = false;
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      for (const label of ['Печать', 'Word', 'PDF']) expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(true);
      expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
    });

    it('does not request a document if its print window is blocked', async () => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); await ready();
      vi.mocked(window.open).mockReturnValueOnce(null);
      const dialog = (await open('print')); fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      await dialog.findByRole('alert'); expect(apiService.downloadContractDocument).not.toHaveBeenCalled();
      expect(apiService.prepareDocumentPrint).not.toHaveBeenCalled();
    });
  });

  describe('contract access scope', () => {
    const deferred = () => {
      let resolve!: (value: Contract) => void;
      const promise = new Promise<Contract>(done => { resolve = done; });
      return { promise, resolve };
    };

    it('does not load or display a contract without view permission', async () => {
      rolePermissionsResult.contracts.canView = false;
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа к договору.');
      expect(apiService.getContract).not.toHaveBeenCalled();
      expect(apiService.getContractRulesSettings).not.toHaveBeenCalled();
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
    });

    it('hides cached data on revocation and requires a fresh load after view is restored', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByRole('heading', { name: 'Договор № CTR-77' });
      rolePermissionsResult.contracts.canView = false;
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.getByRole('alert').textContent).toContain('Нет доступа к договору.');
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      expect(apiService.getContract).toHaveBeenCalledTimes(1);
      const fresh = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(fresh.promise);
      rolePermissionsResult.contracts.canView = true;
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      await act(async () => { fresh.resolve({ ...contractFixture, number: 'FRESH-77' }); await fresh.promise; });
      expect(await screen.findByRole('heading', { name: 'Договор № FRESH-77' })).toBeTruthy();
    });

    it('hides old data across visibility changes and ignores a late response from the previous scope', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByRole('heading', { name: 'Договор № CTR-77' });
      const own = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(own.promise);
      rolePermissionsResult.contracts.viewScope = 'own';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      const all = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(all.promise);
      rolePermissionsResult.contracts.viewScope = 'all';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      await act(async () => { own.resolve({ ...contractFixture, number: 'HIDDEN-LATE' }); await own.promise; });
      expect(screen.queryByRole('heading', { name: 'Договор № HIDDEN-LATE' })).toBeNull();
      await act(async () => { all.resolve({ ...contractFixture, number: 'CURRENT-ALL' }); await all.promise; });
      expect(await screen.findByRole('heading', { name: 'Договор № CURRENT-ALL' })).toBeTruthy();
      expect(apiService.getContract).toHaveBeenCalledTimes(3);
    });

    it.each(['user', 'role'] as const)('hides cached data before reloading for a changed %s', async change => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByRole('heading', { name: 'Договор № CTR-77' });
      const fresh = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(fresh.promise);
      authState.user = change === 'user' ? { id: 8, role: { id: 1 } } : { id: 7, role: { id: 2 } };
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      await act(async () => { fresh.resolve({ ...contractFixture, number: 'CURRENT-USER' }); await fresh.promise; });
      expect(await screen.findByRole('heading', { name: 'Договор № CURRENT-USER' })).toBeTruthy();
      expect(apiService.getContract).toHaveBeenCalledTimes(2);
    });

    it('does not display a response belonging to a different contract ID', async () => {
      vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: 78, number: 'FOREIGN-78' });
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Договор недоступен.');
      expect(screen.queryByRole('heading', { name: 'Договор № FOREIGN-78' })).toBeNull();
    });

    it('shows a failed scope reload without restoring cached contract data', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByRole('heading', { name: 'Договор № CTR-77' });
      vi.mocked(apiService.getContract).mockRejectedValueOnce(new Error('Нет доступа к этому договору.'));
      rolePermissionsResult.contracts.viewScope = 'own';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа к этому договору.');
      expect(screen.queryByRole('heading', { name: 'Договор № CTR-77' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Word' })).toBeNull();
    });
  });

  it.each([
    ['Соглашение PDF', 'pdf'],
    ['Соглашение Word', 'word'],
  ])('offers %s after termination', async (label, format) => {
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture,
      status: 'Terminated',
      terminationDate: '2026-05-22',
      terminationTerms: 'Расторгнуть по соглашению сторон',
      terminationFinancialTerms: 'Учтено оплат: 600 ₽.\nК доплате: 40 ₽.',
    } as Contract);

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    const overview = within(await screen.findByRole('region', { name: 'Обзор договора' }));
    fireEvent.click(overview.getByRole('button', { name: 'Открыть соглашение о расторжении' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
    const documents = within(screen.getByRole('region', { name: 'Документы договора' }));
    const terms = documents.getByText('Сохранённые условия соглашения').closest('details')!;
    expect(terms.open).toBe(true);
    expect(within(terms).getByText('Расторгнуть по соглашению сторон')).toBeTruthy();
    expect(within(terms).getByText(/Учтено оплат: 600 ₽.*К доплате: 40 ₽/)).toBeTruthy();
    expect(apiService.downloadContractTerminationAgreement).not.toHaveBeenCalled();
    fireEvent.click(documents.getByRole('button', { name: label }));

    await waitFor(() => {
      expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledWith(77, format);
    });
  });

  it.each([
    [true, 'Оплаты сверены.'],
    [false, 'Оплаты сверены.'],
    [true, null],
    [false, null],
  ] as const)('shows saved termination terms and scopes reconciliation without export (%s, %s)', async (canViewInvoices, financialTerms) => {
    const openInvoice = vi.fn<(id: number, position: ContractDocumentListPosition) => void>();
    const openPayment = vi.fn<(id: number, type: Payment['type'], position: ContractPaymentListPosition) => void>();
    rolePermissionsResult.contracts.canExport = false;
    rolePermissionsResult.accounts.canView = canViewInvoices;
    rolePermissionsResult.payments.canView = !canViewInvoices;
    const invoices = await apiService.getInvoicesSummary();
    vi.mocked(apiService.getInvoicesSummary).mockClear().mockResolvedValue({
      ...invoices, incomeSettlement: { paid: 650, outstanding: 250, cancelledOutstanding: 85, count: 1, outstandingInvoiceCount: 1 },
    });
    vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([
      { type: 'Expense', paid: 300, lastPaymentDate: null },
      { type: 'Income', paid: 120, lastPaymentDate: null },
    ]);
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture,
      status: 'Terminated',
      terminationDate: '2026-05-22',
      terminationTerms: 'Условия прекращения договора',
      terminationFinancialTerms: financialTerms,
    } as Contract);
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [{ id: 87, number: 'Д-87', date: '2026-11-04', createdAt: '2026-11-04', amount: 900,
        paidAmount: 650, outstandingAmount: 250, closedRemainderAmount: 85, isPaid: false, status: 'Pending', type: 'Income' }],
      total: 1, page: 1, pageSize: 10,
    });
    vi.mocked(apiService.getPaymentsV2).mockResolvedValue({
      items: [{ id: 146, type: 'Income', date: '2026-11-05', amount: 120, paidAmount: 120 } as Payment],
      total: 1, page: 1, pageSize: 10,
      summary: { income: 120, expense: 0, balance: 120, incomeCount: 1, expenseCount: 0, total: 1 },
    });
    const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()}
      onOpenInvoiceEditor={openInvoice} onOpenMoneyEditor={openPayment} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть соглашение о расторжении' }));
    const documents = within(screen.getByRole('region', { name: 'Документы договора' }));
    const terms = documents.getByText('Сохранённые условия соглашения').closest('details')!;
    expect(terms.open).toBe(true);
    expect(within(terms).getByText('Условия прекращения договора')).toBeTruthy();
    if (financialTerms) expect(within(terms).getByText(financialTerms)).toBeTruthy();
    else expect(within(terms).queryByText('Финансовые условия расторжения')).toBeNull();
    expect(documents.getByRole('button', { name: 'Соглашение PDF' })).toHaveProperty('disabled', true);
    expect(documents.getByRole('button', { name: 'Соглашение Word' })).toHaveProperty('disabled', true);
    expect(apiService.downloadContractTerminationAgreement).not.toHaveBeenCalled();
    const reconciliation = within(documents.getByRole('region', { name: 'Сверка оплат по соглашению' }));
    expect(reconciliation.getByRole('heading', { name: 'Текущие оплаты и остатки' })).toBeTruthy();
    const openInvoices = documents.queryByRole('button', { name: 'Открыть доходные счета для сверки оплат' });
    const openOutstandingInvoices = documents.queryByRole('button', { name: 'Открыть доходные счета с остатком' });
    const openPayments = documents.queryByRole('button', { name: 'Открыть поступления вне счетов' });
    const outstandingPayments = reconciliation.queryByRole('button', { name: 'Проверить платежи вне счетов' });
    expect(apiService.getContractTerminationCheck).not.toHaveBeenCalled();
    if (canViewInvoices) {
      expect(openInvoices).toBeTruthy();
      expect(openPayments).toBeNull();
      expect(outstandingPayments).toBeNull();
      expect(await reconciliation.findByText('650 ₽')).toBeTruthy();
      expect(reconciliation.getByText('250 ₽')).toBeTruthy();
      expect(reconciliation.getByText('Закрыто неоплаченного остатка по доходным счетам').nextElementSibling?.textContent).toBe('85 ₽');
      expect(reconciliation.getByText('Доходных счетов с остатком').nextElementSibling?.textContent).toBe('1');
      expect(reconciliation.queryByText('Получено вне счетов')).toBeNull();
      expect(apiService.getStandaloneContractSettlement).not.toHaveBeenCalled();
      fireEvent.click(reconciliation.getByRole('button', { name: 'Открыть счета с закрытым долгом' }));
      expect(await screen.findByText('Закрыто 85 ₽')).toBeTruthy();
      expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
        contractId: 77, type: 'Income', activeOnly: true, closedRemainderOnly: true, page: 1,
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Д-87' }));
      expect(openInvoice).toHaveBeenLastCalledWith(87, expect.objectContaining({
        closedRemainderOnly: true, fromTerminationAgreement: true,
      }));
      let finishSummary!: () => void;
      vi.mocked(apiService.getInvoicesSummary).mockImplementationOnce(() => new Promise(resolve => {
        finishSummary = () => resolve({
          ...invoices, incomeSettlement: { paid: 700, outstanding: 200, cancelledOutstanding: 85, count: 1, outstandingInvoiceCount: 1 },
        });
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к соглашению о расторжении' }));
      const updatedReconciliation = within(screen.getByRole('region', { name: 'Сверка оплат по соглашению' }));
      expect(updatedReconciliation.getByText('Загрузка оплат по счетам…')).toBeTruthy();
      expect(updatedReconciliation.queryByText('650 ₽')).toBeNull();
      await waitFor(() => expect(finishSummary).toBeDefined());
      await act(async () => finishSummary());
      expect(await updatedReconciliation.findByText('700 ₽')).toBeTruthy();
      fireEvent.click(await updatedReconciliation.findByRole('button', { name: 'Открыть доходные счета с остатком' }));
      const outstandingHeading = await screen.findByRole('heading', { name: 'Счета в договоре' });
      expect(document.activeElement).toBe(outstandingHeading);
      await waitFor(() => expect(apiService.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
        contractId: 77, type: 'Income', outstandingOnly: true, page: 1,
      })));
      fireEvent.click(await screen.findByRole('button', { name: 'Д-87' }));
      expect(openInvoice).toHaveBeenLastCalledWith(87, expect.objectContaining({
        outstandingType: 'Income', fromTerminationAgreement: true,
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к соглашению о расторжении' }));
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
      fireEvent.click(screen.getByRole('button', { name: 'Открыть доходные счета для сверки оплат' }));
      const heading = await screen.findByRole('heading', { name: 'Счета в договоре' });
      expect(document.activeElement).toBe(heading);
      await waitFor(() => expect(apiService.getInvoices).toHaveBeenCalledWith(expect.objectContaining({
        contractId: 77, type: 'Income', activeOnly: true, page: 1,
      })));
      expect(screen.getByText('Действующие доходные счета договора.')).toBeTruthy();
      fireEvent.click(await screen.findByRole('button', { name: 'Д-87' }));
      expect(openInvoice).toHaveBeenCalledWith(87, expect.objectContaining({
        settlementType: 'Income', fromTerminationAgreement: true,
      }));
    } else {
      expect(openInvoices).toBeNull();
      expect(openOutstandingInvoices).toBeNull();
      expect(reconciliation.queryByRole('button', { name: 'Открыть счета с закрытым долгом' })).toBeNull();
      expect(openPayments).toBeTruthy();
      expect(await reconciliation.findByText('120 ₽')).toBeTruthy();
      expect(reconciliation.queryByText('300 ₽')).toBeNull();
      expect(reconciliation.queryByText('Получено по действующим доходным счетам')).toBeNull();
      expect(reconciliation.queryByText('Закрыто неоплаченного остатка по доходным счетам')).toBeNull();
      expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
      vi.mocked(apiService.getStandaloneContractSettlement).mockRejectedValueOnce(new Error('Сводка недоступна'));
      fireEvent.click(reconciliation.getByRole('button', { name: 'Обновить данные сверки' }));
      expect(await reconciliation.findByRole('alert')).toBeTruthy();
      expect(reconciliation.queryByText('120 ₽')).toBeNull();
      fireEvent.click(reconciliation.getByRole('button', { name: 'Обновить данные сверки' }));
      expect(await reconciliation.findByText('120 ₽')).toBeTruthy();
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({
        hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 999,
        hasRestrictedStandalonePayments: true,
        standalonePayments: [
          { id: 52, reference: 'Доплата клиента', direction: 'Income', dueDate: '2026-06-15', paid: 120, outstanding: 700, lastPaidDate: '2026-06-17' },
          { id: 53, reference: 'Оплата поставщику', direction: 'Expense', dueDate: '2026-06-16', paid: 0, outstanding: 50 },
          { id: 54, reference: 'Проведённый платёж', direction: 'Income', dueDate: '2026-06-17', paid: 100, outstanding: 0 },
          { id: 55, reference: 'Платёж со старым номером счёта', direction: 'Income', dueDate: '2026-06-18',
            paid: 50, outstanding: 80, requiresInvoiceLinkReview: true },
          { id: 56, reference: 'Оплата без подтверждённого счёта', direction: 'Income', dueDate: '2026-06-18',
            paid: 200, outstanding: 0, requiresInvoiceLinkReview: true, referencedInvoice: { id: 97, direction: 'Income' } },
        ],
      });
      fireEvent.click(outstandingPayments!);
      const unpaidIncome = await reconciliation.findByRole('link', { name: 'Доплата клиента' });
      expect(reconciliation.getByText('Сверка неполная. Часть платежей скрыта по правам доступа.')).toBeTruthy();
      expect(unpaidIncome.getAttribute('href')).toBe('/payments/52?ppTab=paymentsIncome');
      expect(reconciliation.getByRole('link', { name: 'Оплата поставщику' }).getAttribute('href')).toBe('/payments/53?ppTab=paymentsExpense');
      const partiallyPaid = within(unpaidIncome.closest('li')!);
      expect(partiallyPaid.getByText('Получено 120 ₽')).toBeTruthy();
      expect(partiallyPaid.getByText('Последняя оплата 17.06.2026')).toBeTruthy();
      expect(partiallyPaid.getByText('Осталось получить 700 ₽')).toBeTruthy();
      expect(reconciliation.getByText('Осталось оплатить 50 ₽')).toBeTruthy();
      expect(reconciliation.getByText('Проверьте связь со счётом · оплачено 50 ₽ · остаток 80 ₽')).toBeTruthy();
      expect(reconciliation.getByText('Проверьте связь со счётом · оплачено 200 ₽')).toBeTruthy();
      expect(reconciliation.getByRole('link', { name: 'Оплата без подтверждённого счёта' }).getAttribute('href')).toBe('/payments/56?ppTab=paymentsIncome');
      expect(reconciliation.queryByRole('link', { name: 'Открыть указанный счёт для сверки' })).toBeNull();
      expect(reconciliation.queryByText('Осталось получить 80 ₽')).toBeNull();
      expect(reconciliation.queryByRole('link', { name: 'Проведённый платёж' })).toBeNull();
      expect(reconciliation.queryByText('999 ₽')).toBeNull();
      expect(apiService.getContractTerminationCheck).toHaveBeenCalledExactlyOnceWith(77, expect.any(AbortSignal));
      fireEvent.click(reconciliation.getByRole('button', { name: 'Скрыть платежи для сверки' }));
      expect(reconciliation.queryByRole('link', { name: 'Доплата клиента' })).toBeNull();
      fireEvent.click(openPayments!);
      expect(await screen.findByText('Поступления вне счетов', { exact: true })).toBeTruthy();
      await waitFor(() => expect(apiService.getPaymentsV2).toHaveBeenCalledWith(expect.objectContaining({
        contractId: 77, excludeInvoiceDocuments: true, standalonePaidOnly: true, type: 'Income', page: 1,
      })));
      expect(apiService.getInvoices).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole('button', { name: '146' }));
      expect(openPayment).toHaveBeenCalledWith(146, 'Income', expect.objectContaining({
        type: 'Income', fromTerminationAgreement: true,
      }));
    }
    const returnLabel = 'Вернуться к соглашению о расторжении';
    expect(screen.getByRole('button', { name: returnLabel })).toBeTruthy();
    view.unmount();
    render(<ContractDetailPage contractId={77} onBack={vi.fn()}
      initialDocumentListPosition={openInvoice.mock.calls[0]?.[1]}
      initialPaymentListPosition={openPayment.mock.calls[0]?.[2]} />);
    fireEvent.click(await screen.findByRole('button', { name: returnLabel }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
    const returnedTerms = screen.getByText('Сохранённые условия соглашения').closest('details')!;
    expect(returnedTerms.open).toBe(true);
    expect(within(returnedTerms).getByText('Условия прекращения договора')).toBeTruthy();
    if (financialTerms) expect(within(returnedTerms).getByText(financialTerms)).toBeTruthy();
    else expect(within(returnedTerms).queryByText('Финансовые условия расторжения')).toBeNull();
    const returnedReconciliation = within(screen.getByRole('region', { name: 'Сверка оплат по соглашению' }));
    expect(await returnedReconciliation.findByText(canViewInvoices ? '650 ₽' : '120 ₽')).toBeTruthy();
    expect(screen.queryByRole('button', { name: returnLabel })).toBeNull();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
  });

  it('shows unpaid payments outside invoices and requires financial terms', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
      hasStandaloneOutstanding: true, hasRestrictedStandalonePayments: true,
      standalonePayments: [{ id: 52, reference: 'Платёж клиента', direction: 'Income', dueDate: '2026-06-15', paid: 300, outstanding: 700,
        lastPaidDate: '2026-06-17' }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    expect(await dialog.findByRole('table', { name: 'Платежи вне расчёта по счетам договора' })).toBeTruthy();
    expect(dialog.getByText(/Часть платежей вне расчёта скрыта по правам доступа/)).toBeTruthy();
    expect(dialog.getByRole('rowheader', { name: /Платёж клиента/ })).toBeTruthy();
    const paymentLink = dialog.getByRole('link', { name: 'Платёж клиента' });
    expect(paymentLink.getAttribute('href')).toBe('/payments/52?ppTab=paymentsIncome');
    expect(paymentLink.getAttribute('target')).toBe('_blank');
    expect(dialog.getByRole('columnheader', { name: 'Последняя оплата' })).toBeTruthy();
    expect(dialog.getByText('15.06.2026')).toBeTruthy();
    expect(dialog.getByText('17.06.2026')).toBeTruthy();
    const conditions = dialog.getByLabelText('Финансовые условия');
    expect(conditions).toHaveProperty('required', true);
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it.each([
    ['empty response', null],
    ['duplicate income', [{ type: 'Income', paid: 120 }, { type: 'Income', paid: 900 }]],
    ['non-numeric total', [{ type: 'Income', paid: '120' }]],
  ])('keeps the saved agreement and verified invoice totals when standalone receipts have a %s', async (_description, malformed) => {
    rolePermissionsResult.accounts.canView = true;
    rolePermissionsResult.payments.canView = true;
    rolePermissionsResult.contracts.canExport = true;
    const invoiceSummary = await apiService.getInvoicesSummary();
    const invoiceRequest = vi.mocked(apiService.getInvoicesSummary).mockClear().mockResolvedValue({
      ...invoiceSummary, incomeSettlement: { paid: 650, outstanding: 250, count: 1 },
    });
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-06-18', terminationTerms: 'Согласованные условия',
    });
    const receipts = vi.mocked(apiService.getStandaloneContractSettlement).mockResolvedValue([]);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть соглашение о расторжении' }));

    const reconciliation = within(screen.getByRole('region', { name: 'Сверка оплат по соглашению' }));
    expect(await reconciliation.findByText('0 ₽')).toBeTruthy();
    receipts.mockResolvedValue(malformed as unknown as Awaited<ReturnType<typeof apiService.getStandaloneContractSettlement>>);
    fireEvent.click(reconciliation.getByRole('button', { name: 'Обновить данные сверки' }));
    expect((await reconciliation.findByRole('alert')).textContent).toContain('Не удалось подтвердить итоги по отдельным платежам.');
    expect(await reconciliation.findByText('650 ₽')).toBeTruthy();
    expect(reconciliation.queryByText('Получено вне счетов')).toBeNull();
    await expectSavedAgreementTerms('Согласованные условия');
    expect(screen.getByRole('button', { name: 'Соглашение PDF' })).toHaveProperty('disabled', false);

    const requestsBeforeRetry = invoiceRequest.mock.calls.length;
    receipts.mockResolvedValue([{ type: 'Income', paid: 120, lastPaymentDate: null }]);
    fireEvent.click(reconciliation.getByRole('button', { name: 'Повторить загрузку поступлений' }));
    expect(await reconciliation.findByText('120 ₽')).toBeTruthy();
    expect(reconciliation.queryByRole('alert')).toBeNull();
    expect(reconciliation.getByText('650 ₽')).toBeTruthy();
    expect(invoiceRequest).toHaveBeenCalledTimes(requestsBeforeRetry);
  });

  it('refreshes the expanded saved agreement reconciliation on return from an invoice', async () => {
    rolePermissionsResult.accounts.canView = true;
    rolePermissionsResult.payments.canView = true;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-06-18', terminationTerms: 'Согласовано',
      terminationFinancialTerms: 'Оплаты сверены.',
    } as Contract);
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
      standalonePayments: [{ id: 56, reference: 'Оплата клиента', direction: 'Income', dueDate: '2026-06-18',
        paid: 200, outstanding: 0, requiresInvoiceLinkReview: true, referencedInvoice: { id: 97, direction: 'Income' } }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть соглашение о расторжении' }));
    const reconciliation = within(screen.getByRole('region', { name: 'Сверка оплат по соглашению' }));
    fireEvent.click(reconciliation.getByRole('button', { name: 'Проверить платежи вне счетов' }));
    const invoice = await reconciliation.findByRole('link', { name: 'Открыть указанный счёт для сверки' });
    expect(invoice.getAttribute('href')).toBe('/invoices/97?ppTab=accountsIncome');
    expect(invoice.getAttribute('target')).toBe('_blank');
    fireEvent.focus(window);
    expect(apiService.getContractTerminationCheck).toHaveBeenCalledTimes(1);
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, standalonePayments: [],
    });
    invoice.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(invoice);
    fireEvent.focus(window);
    expect(await reconciliation.findByText('Среди доступных платежей вне счетов нет остатков и связей, требующих проверки.')).toBeTruthy();
    expect(reconciliation.getByRole('button', { name: 'Скрыть платежи для сверки' }).getAttribute('aria-expanded')).toBe('true');
    expect(reconciliation.queryByRole('link', { name: 'Открыть указанный счёт для сверки' })).toBeNull();
    fireEvent.focus(window);
    expect(apiService.getContractTerminationCheck).toHaveBeenCalledTimes(2);
  });

  it('rechecks a flagged paid payment after reconciliation without clearing the termination draft', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0 };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({
      ...check, hasStandalonePayments: true,
      standalonePayments: [{ id: 56, reference: 'Оплата клиента', direction: 'Income', dueDate: '2026-06-18',
        paid: 200, outstanding: 0, requiresInvoiceLinkReview: true, referencedInvoice: { id: 97, direction: 'Expense' } }],
    }).mockResolvedValueOnce(check);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    await dialog.findByRole('link', { name: 'Оплата клиента' });
    const invoice = dialog.getByRole('link', { name: 'Открыть указанный счёт для сверки' });
    expect(invoice.getAttribute('href')).toBe('/invoices/97?ppTab=accountsExpense');
    expect(invoice.getAttribute('target')).toBe('_blank');
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    fireEvent.change(dialog.getByLabelText(/Финансовые условия/), { target: { value: 'Оплату сверили' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Перепроверить после сверки' }));
    await waitFor(() => expect(apiService.getContractTerminationCheck).toHaveBeenCalledTimes(2));
    await dialog.findByText('По договору нет счетов с неоплаченным остатком.');
    expect(dialog.queryByRole('link', { name: 'Оплата клиента' })).toBeNull();
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'По соглашению сторон');
    expect(dialog.getByLabelText(/Финансовые условия/)).toHaveProperty('value', 'Оплату сверили');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('does not show a complete debt total when some contract invoices are hidden', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: true, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 15_420, invoiceCount: 2,
      invoices: [
        { id: 41, number: 'Д-41', direction: 'Income', amount: 620, paid: 200, outstanding: 420, ownershipConfirmed: true },
      ],
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    expect(await dialog.findByText('Полный остаток по договору недоступен. Часть счетов скрыта по правам доступа.')).toBeTruthy();
    const invoiceRow = dialog.getByRole('rowheader', { name: 'Д-41' }).closest('tr')!;
    expect(within(invoiceRow).getByText('420 ₽')).toBeTruthy();
    expect(dialog.queryByText(/15\s*420|Счетов с неоплаченным остатком|нет счетов с неоплаченным остатком/)).toBeNull();
    expect(dialog.queryByLabelText('Согласованная итоговая сумма по договору')).toBeNull();
    expect(dialog.getByLabelText(/Финансовые условия/)).toHaveProperty('required', true);
  });

  it('checks unpaid invoices before terminating a contract', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T12:00:00.000Z'));
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: true,
      unpaidInvoiceCount: 2,
      unpaidInvoiceAmount: 23_000,
      invoiceCount: 2,
      hasStandalonePayments: false,
      settlementVersion: 'reviewed-snapshot',
      invoices: [
        { id: 41, number: 'Д-41', direction: 'Income', amount: 20_000, paid: 10_000, outstanding: 10_000, ownershipConfirmed: true },
        { id: 42, number: 'Д-42', direction: 'Income', amount: 13_000, paid: 0, outstanding: 13_000, ownershipConfirmed: true },
      ],
    });
    vi.mocked(apiService.terminateContract).mockImplementation(savedTermination);

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    expect(await dialog.findByText(/Счетов с неоплаченным остатком: 2/)).toBeTruthy();
    expect(dialog.getByRole('rowheader', { name: 'Д-41' })).toBeTruthy();
    const invoiceLink = dialog.getByRole('link', { name: 'Д-41' });
    expect(invoiceLink.getAttribute('href')).toBe('/invoices/41?ppTab=accountsIncome');
    expect(invoiceLink.getAttribute('target')).toBe('_blank');
    const amount = dialog.getByLabelText('Согласованная итоговая сумма по договору');
    fireEvent.change(amount, { target: { value: '9000,50' } });
    expect(dialog.getByRole('status').textContent).toMatch(/К возврату.*999,50/);
    const terminate = dialog.getByRole('button', { name: 'Оформить расторжение' });
    expect(dialog.getByRole('button', {
      name: 'Оформить расторжение', description: /Возврат нужно оформить отдельной операцией/,
    })).toBe(terminate);
    fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'offset' } });
    expect(dialog.getByRole('button', {
      name: 'Оформить расторжение', description: /Зачёт нужно оформить отдельной операцией/,
    })).toBe(terminate);
    fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'split' } });
    const offset = dialog.getByLabelText('Сумма к зачёту');
    fireEvent.change(offset, { target: { value: '999,50' } });
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    fireEvent.change(offset, { target: { value: '300,25' } });
    expect(dialog.getByRole('status').textContent).toMatch(/К возврату.*699,25/);
    expect(dialog.getByRole('status').textContent).toMatch(/К зачёту.*300,25/);
    expect(dialog.getByRole('button', {
      name: 'Оформить расторжение', description: /Возврат и зачёт нужно оформить отдельными операциями/,
    })).toBe(terminate);
    expect(dialog.getByText(/подлежит отмене 23 000 ₽ текущего долга/)).toBeTruthy();
    fireEvent.change(amount, { target: { value: '11000' } });
    expect(dialog.getByRole('status').textContent).toMatch(/К доплате/);
    expect(dialog.getByText(/подлежит отмене 22 000 ₽ текущего долга/)).toBeTruthy();
    expect(terminate).toBe(dialog.getByRole('button', {
      name: 'Оформить расторжение', description: /22\s000\s₽ будут указаны в соглашении.*по счетам числится 23\s000\s₽/,
    }));
    fireEvent.change(amount, { target: { value: '34000' } });
    expect(dialog.getByText(/Доплата сверх текущего долга по счетам 1 000 ₽.*выставьте его до расторжения/)).toBeTruthy();
    expect(terminate.getAttribute('aria-describedby')).toBeNull();
    fireEvent.change(amount, { target: { value: '' } });
    const date = dialog.getByLabelText('Дата расторжения') as HTMLInputElement;
    expect(date.value).toBe('2026-06-04');
    fireEvent.change(date, { target: { value: '2026-05-22' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Расторжение по соглашению' } });
    fireEvent.change(dialog.getByLabelText(/^Причина расторжения/), { target: { value: 'Соглашение сторон' } });
    fireEvent.submit(dialog.getByRole('button', { name: 'Оформить расторжение' }).closest('form')!);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.change(amount, { target: { value: '9000,50' } });
    fireEvent.change(dialog.getByLabelText(/^Финансовые условия/), { target: { value: 'Вернуть согласованную сумму до конца месяца' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));

    await waitFor(() => {
      expect(apiService.getContractTerminationCheck).toHaveBeenCalledWith(77, expect.any(AbortSignal));
      expect(apiService.terminateContract).toHaveBeenCalledWith(
        77,
        '2026-05-22',
        'Расторжение по соглашению',
        'Соглашение сторон',
        'Вернуть согласованную сумму до конца месяца',
        { agreedAmount: 9000.5, settlementVersion: 'reviewed-snapshot', overpaymentToOffset: 300.25 },
      );
    });
    expect(dialogPromptMock).not.toHaveBeenCalled();
    expect(dialogConfirmMock).not.toHaveBeenCalled();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
    await expectSavedAgreementTerms('Расторжение по соглашению');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
    expect(screen.getByRole('button', { name: 'Соглашение PDF' })).toHaveProperty('disabled', false);
    expect(apiService.getContract).toHaveBeenCalledOnce();
    expect(deliveryToastSuccess).toHaveBeenCalledWith('Договор расторгнут.', 'Статус договора обновлён');

    vi.useRealTimers();
  });

  it('cancels only unpaid installments and refreshes the termination balance', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, ownershipConfirmed: true };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({
        hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1,
        invoices: [{ ...invoice, outstanding: 400, cancellableInstallmentAmount: 400, installmentCancellationVersion: 'schedule-version', installments: [
          { id: 51, dueDate: '2026-05-01', amount: 600, paid: 600, outstanding: 0, cancelledAmount: 0, hasReceivedMoney: true },
          { id: 52, dueDate: '2026-06-01', amount: 400, paid: 0, outstanding: 400, cancelledAmount: 0, hasReceivedMoney: false },
        ] }],
      })
      .mockResolvedValueOnce({
        hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1,
        invoices: [{ ...invoice, outstanding: 0, cancelledOutstanding: 400, cancellableInstallmentAmount: 0, installments: [
          { id: 51, dueDate: '2026-05-01', amount: 600, paid: 600, outstanding: 0, cancelledAmount: 0 },
          { id: 52, dueDate: '2026-06-01', amount: 400, paid: 0, outstanding: 0, cancelledAmount: 400 },
        ] }],
      });
    vi.mocked(apiService.cancelInvoice).mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Соглашение сторон' } });
    fireEvent.click(await dialog.findByRole('button', { name: 'Отменить взносы' }));
    expect(dialog.getByText(/Отмена применяется сразу/)).toBeTruthy();
    expect(within(dialog.getByRole('table', { name: 'Что изменится в графике' })).getAllByRole('rowheader')
      .map(cell => cell.textContent)).toEqual(['01.06.2026']);
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    fireEvent.change(dialog.getByLabelText('Причина отмены взносов'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить отмену взносов' }));
    expect(await dialog.findByText('По договору нет счетов с неоплаченным остатком.')).toBeTruthy();
    const invoiceRow = dialog.getByRole('rowheader', { name: 'Д-41' }).closest('tr')!;
    expect(within(invoiceRow).getAllByRole('cell')[2].textContent).toMatch(/400/);
    fireEvent.click(dialog.getByText('График взносов по счёту Д-41'));
    const installment = dialog.getByRole('rowheader', { name: '01.06.2026' }).closest('tr')!;
    expect(within(installment).getAllByRole('cell').at(-1)?.textContent).toMatch(/400/);
    const totals = dialog.getByRole('rowheader', { name: 'Итого по графику' }).closest('tr')!;
    expect(within(totals).getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''))).toEqual(['1000₽', '600₽', '0₽', '400₽']);
    expect(apiService.cancelInvoice).toHaveBeenCalledExactlyOnceWith(41, 'По соглашению', 'Reject', null, null, null, 'UnpaidInstallmentsOnly',
      { expectedUnpaidInstallmentAmount: 400, expectedContractId: 77, expectedInstallmentCancellationVersion: 'schedule-version' });
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'Соглашение сторон');
  });

  it('offers to close a partially paid installment remainder after showing the exact amount', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'reviewed', closableInstallmentOutstanding: 400 };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1, invoices: [invoice] })
      .mockResolvedValueOnce({ hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1,
        invoices: [{ ...invoice, outstanding: 0, cancelledOutstanding: 400, closableInstallmentOutstanding: 0 }] });
    vi.mocked(apiService.cancelInvoice).mockReset().mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остатки взносов' }));
    expect(dialog.getByText(/будут закрыты неоплаченные остатки взносов на 400 ₽/)).toBeTruthy();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText('Причина отмены взносов'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить отмену взносов' }));
    expect(await dialog.findByText('Неоплаченные остатки по счёту Д-41 закрыты.')).toBeTruthy();
    expect(apiService.cancelInvoice).toHaveBeenCalledExactlyOnceWith(41, 'По соглашению', 'Reject', null, null, null, 'InstallmentRemainders',
      { expectedUnpaidInstallmentAmount: 400, expectedContractId: 77, expectedInstallmentCancellationVersion: 'reviewed' });
  });

  it('requires the whole eligible schedule before closing even a small part of its debt', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const first = { id: 51, dueDate: '2026-07-01', amount: 700, paid: 600, outstanding: 100,
      cancelledAmount: 0, hasReceivedMoney: true };
    const last = { id: 52, dueDate: '2026-08-01', amount: 300, paid: 0, outstanding: 300,
      cancelledAmount: 0, hasReceivedMoney: false };
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'schedule-version', closableInstallmentOutstanding: 400 };
    const check = { contractId: 77, contractStatus: 'Concluded' as const, financialReviewVersion: 'first',
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1,
      hasStandalonePayments: false, standalonePayments: [], settlementVersion: 'first',
      invoices: [{ ...invoice, installments: [first] }] };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check).mockResolvedValueOnce({
      ...check, financialReviewVersion: 'second', settlementVersion: 'second', invoices: [{ ...invoice, installments: [first, last] }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900' } });
    expect(dialog.getByText(/Не удалось сверить остаток по графику/)).toBeTruthy();
    expect(dialog.getByText(/В этом окне можно закрыть 0 ₽\. Отдельно нужно сверить 100 ₽/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Закрыть остатки взносов' })).toHaveProperty('disabled', true);
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));
    const confirm = await dialog.findByRole('button', { name: 'Подтвердить новый расчёт' });
    expect(dialog.getByRole('button', { name: 'Закрыть остатки взносов' })).toHaveProperty('disabled', true);
    fireEvent.click(confirm);
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть остатки взносов' }));
    expect(dialog.getByLabelText('Сумма к закрытию по счёту Д-41')).toHaveProperty('value', '100');
    const preview = within(dialog.getByRole('table', { name: 'Что изменится в графике' }));
    expect(preview.getByRole('rowheader', { name: '01.08.2026' })).toBeTruthy();
    expect(preview.queryByRole('rowheader', { name: '01.07.2026' })).toBeNull();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
  });

  it('submits the confirmed outstanding amount for an invoice without installments', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'reviewed-direct', closableDirectOutstanding: 400 };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1, invoices: [invoice] })
      .mockResolvedValueOnce({ hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1,
        invoices: [{ ...invoice, outstanding: 0, cancelledOutstanding: 400, closableDirectOutstanding: 0 }] });
    vi.mocked(apiService.cancelInvoice).mockReset().mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
    expect(dialog.getByText(/будет закрыт неоплаченный остаток на 400 ₽/)).toBeTruthy();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText('Причина закрытия остатка'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
    expect(await dialog.findByText('Неоплаченный остаток по счёту Д-41 закрыт.')).toBeTruthy();
    expect(apiService.cancelInvoice).toHaveBeenCalledExactlyOnceWith(41, 'По соглашению', 'Reject', null, null, null, 'DirectInvoiceRemainder',
      { expectedUnpaidInstallmentAmount: 400, expectedContractId: 77, expectedInstallmentCancellationVersion: 'reviewed-direct' });
  });

  it('preserves manual terms and requires confirmation when a standalone payment changes', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const payment = { id: 44, reference: 'Доплата по договору', direction: 'Income' as const, dueDate: '2026-05-15',
      paid: 300, outstanding: 700 };
    const invoice = { id: 44, number: 'Д-44', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true };
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1, invoices: [invoice],
      hasStandaloneOutstanding: true, hasStandalonePayments: true, standalonePayments: [payment,
        { ...payment, id: 45, reference: 'Платёж, который стал недоступен' }], financialReviewVersion: 'review-one' };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check).mockResolvedValue({
      ...check, financialReviewVersion: 'review-two', unpaidInvoiceAmount: 300,
      invoices: [{ ...invoice, outstanding: 300, cancelledOutstanding: 100 }],
      standalonePayments: [{ ...payment, paid: 450, outstanding: 550 },
        { ...payment, id: 46, reference: 'Новый платёж', paid: 0, outstanding: 200 }],
    });
    vi.mocked(apiService.terminateContract).mockImplementation(savedTermination);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const element = await screen.findByRole('dialog', { name: /Расторжение договора/ });
    const dialog = within(element);
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Договор прекращается по соглашению' } });
    fireEvent.change(await dialog.findByLabelText('Финансовые условия', { exact: true }), { target: { value: 'Остаток 700 руб.' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));
    const accept = await dialog.findByRole('button', { name: 'Подтвердить сверку' });
    const save = dialog.getByRole('button', { name: 'Оформить расторжение' });
    expect(dialog.getByLabelText('Финансовые условия', { exact: true })).toHaveProperty('value', 'Остаток 700 руб.');
    expect(dialog.getByText('550 ₽')).toBeTruthy();
    const reviewChanges = within(dialog.getByRole('table', { name: 'Изменения сумм при сверке' }));
    const cells = (document: RegExp) => within(reviewChanges.getByRole('row', { name: document }))
      .getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''));
    expect(cells(/^Счёт Д-44/)).toEqual(['600₽→600₽', '400₽→300₽', '0₽→100₽']);
    expect(cells(/^Платёж Доплата по договору/)).toEqual(['300₽→450₽', '700₽→550₽', '—']);
    expect(cells(/^Платёж Новый платёж/)).toEqual(['—→0₽', '—→200₽', '—']);
    expect(reviewChanges.getByText('Появился в сверке')).toBeTruthy();
    expect(dialog.getByText('Документов, которые больше не видны в сверке: 1.')).toBeTruthy();
    expect(dialog.queryByText('Платёж, который стал недоступен')).toBeNull();
    expect(save).toHaveProperty('disabled', true);
    fireEvent.submit(element.querySelector('form')!);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText('Финансовые условия', { exact: true }), { target: { value: 'Остаток 550 руб.' } });
    fireEvent.click(accept);
    expect(dialog.queryByRole('table', { name: 'Изменения сумм при сверке' })).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledExactlyOnceWith(
      77, expect.any(String), 'Договор прекращается по соглашению', null, 'Остаток 550 руб.', { financialReviewVersion: 'review-two' }));
  });

  it.each(['due date', 'paid date', 'removed paid date'] as const)('explains a standalone payment date correction (%s)', async field => {
    rolePermissionsResult.contracts.canEdit = true;
    const payment = { id: 44, reference: 'Доплата по договору', direction: 'Income' as const, dueDate: '2026-05-15',
      paid: 300, outstanding: 700, lastPaidDate: '2026-05-05' };
    const after = field === 'due date' ? { ...payment, dueDate: '2026-05-18' }
      : { ...payment, lastPaidDate: field === 'removed paid date' ? null : '2026-05-08' };
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 0, invoices: [],
      hasStandaloneOutstanding: true, hasStandalonePayments: true, standalonePayments: [payment], financialReviewVersion: 'review-one' };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check)
      .mockResolvedValue({ ...check, financialReviewVersion: 'review-two', standalonePayments: [after] });
    vi.mocked(apiService.terminateContract).mockImplementation(savedTermination);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    await dialog.findByRole('link', { name: payment.reference });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению' } });
    fireEvent.change(dialog.getByLabelText('Финансовые условия', { exact: true }), { target: { value: 'Остаток 700 руб.' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));

    const review = within(await dialog.findByRole('table', { name: 'Изменения при сверке' }));
    expect(review.getByRole('columnheader', { name: field === 'due date' ? 'Срок до и после' : 'Дата последней оплаты до и после' })).toBeTruthy();
    const difference = field === 'due date' ? '15.05.2026 → 18.05.2026'
      : field === 'removed paid date' ? '05.05.2026 → —' : '05.05.2026 → 08.05.2026';
    expect(review.getByRole('cell', { name: difference })).toBeTruthy();
    const submit = dialog.getByRole('button', { name: 'Оформить расторжение' });
    expect(submit).toHaveProperty('disabled', true);
    expect(dialog.getByLabelText('Финансовые условия')).toHaveProperty('value', 'Остаток 700 руб.');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить сверку' }));
    fireEvent.click(submit);
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledExactlyOnceWith(
      77, expect.any(String), 'По соглашению', null, 'Остаток 700 руб.', { financialReviewVersion: 'review-two' }));
  });

  it.each(['manual', 'calculated', 'ownership lost'] as const)('explains a changed installment date before confirming the termination review (%s)', async mode => {
    rolePermissionsResult.contracts.canEdit = true;
    const calculated = mode === 'calculated';
    const ownershipLost = mode === 'ownership lost';
    const installment = { id: 81, dueDate: '2026-05-15', amount: 1000, paid: 600, outstanding: 400, cancelledAmount: 0 };
    const invoice = { id: 44, number: 'Д-44', direction: 'Income' as const,
      amount: 1000, paid: 600, outstanding: 400, ownershipConfirmed: true, installments: [installment] };
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1,
      hasStandalonePayments: false, financialReviewVersion: 'review-one', settlementVersion: 'first', invoices: [invoice] };
    const refreshed = { ...invoice, ownershipConfirmed: !ownershipLost,
      installments: ownershipLost ? [] : [{ ...installment, dueDate: '2026-05-18' }] };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check)
      .mockResolvedValue({ ...check, financialReviewVersion: 'review-two', settlementVersion: 'updated', invoices: [refreshed] });
    vi.mocked(apiService.terminateContract).mockImplementation(savedTermination);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    const amount = await dialog.findByLabelText('Согласованная итоговая сумма по договору');
    if (calculated) fireEvent.change(amount, { target: { value: '1000' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));

    const review = await dialog.findByRole('button', { name: calculated ? 'Подтвердить новый расчёт' : 'Подтвердить сверку' });
    const tableName = 'Изменения графика по счёту Д-44';
    if (ownershipLost) {
      expect(dialog.queryByRole('table', { name: tableName })).toBeNull();
      expect(dialog.queryByText('15.05.2026')).toBeNull();
    } else {
      const table = within(dialog.getByRole('table', { name: tableName }));
      expect(table.getByRole('rowheader', { name: '15.05.2026 → 18.05.2026' })).toBeTruthy();
      expect(table.getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''))).toEqual(['600₽→600₽', '400₽→400₽']);
    }
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(review);
    expect(dialog.queryByRole('table', { name: tableName })).toBeNull();
  });

  it('keeps the closing draft after a conflict and uses the refreshed invoice on retry', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'original', closableDirectOutstanding: 400 };
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1, invoices: [invoice] };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check)
      .mockRejectedValueOnce(new Error('Счета временно недоступны.')).mockResolvedValueOnce({
        ...check, unpaidInvoiceAmount: 250, invoices: [{ ...invoice, paid: 750, outstanding: 250,
          closableDirectOutstanding: 250, installmentCancellationVersion: 'fresh' }],
      }).mockResolvedValueOnce({
        ...check, unpaidInvoiceAmount: 50, invoices: [{ ...invoice, paid: 750, outstanding: 50,
          closableDirectOutstanding: 50, cancelledOutstanding: 200, installmentCancellationVersion: 'closed-partly' }],
      });
    vi.mocked(apiService.cancelInvoice).mockReset().mockRejectedValueOnce(new Error('HTTP 409 - {"message":"Счёт изменился."}'))
      .mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
    const amountLabel = 'Сумма к закрытию по счёту Д-41';
    const reasonLabel = 'Причина закрытия остатка';
    fireEvent.change(dialog.getByLabelText(amountLabel), { target: { value: '300' } });
    fireEvent.change(dialog.getByLabelText(reasonLabel), { target: { value: 'Согласовано с клиентом' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));

    const retry = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
    expect(dialog.getByLabelText('Сумма к закрытию', { exact: true })).toHaveProperty('value', '300');
    expect(dialog.getByLabelText('Причина закрытия', { exact: true })).toHaveProperty('value', 'Согласовано с клиентом');
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(apiService.cancelInvoice).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await dialog.findByText(/Введите сумму больше нуля и не больше 250 ₽/);
    expect(dialog.getByText('Оплачено до и после обновления').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('600₽→750₽');
    expect(dialog.getByText('Остаток до и после обновления').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('400₽→250₽');
    expect(dialog.getByLabelText(amountLabel)).toHaveProperty('value', '300');
    expect(dialog.getByLabelText(reasonLabel)).toHaveProperty('value', 'Согласовано с клиентом');
    expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' })).toHaveProperty('disabled', true);
    expect(apiService.cancelInvoice).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog.getByRole('button', { name: 'Подставить текущий предел' }));
    expect(dialog.getByLabelText(amountLabel)).toHaveProperty('value', '250');
    expect(dialog.getByLabelText(reasonLabel)).toHaveProperty('value', 'Согласовано с клиентом');
    expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' })).toHaveProperty('disabled', true);
    expect(apiService.cancelInvoice).toHaveBeenCalledTimes(1);

    fireEvent.change(dialog.getByLabelText(amountLabel), { target: { value: '200' } });
    expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' })).toHaveProperty('disabled', true);
    expect(dialog.getByText('Оплата останется на счёте').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('750₽');
    expect(dialog.getByText('Остаток по счёту после закрытия').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('50₽');
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить расчёт по счёту' }));
    expect(dialog.queryByText('Остаток до и после обновления')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
    expect(await dialog.findByText('По счёту Д-41 закрыто 200 ₽ задолженности.')).toBeTruthy();
    expect(apiService.cancelInvoice).toHaveBeenLastCalledWith(41, 'Согласовано с клиентом', 'Reject', null, null, null, 'DirectInvoiceRemainder',
      { expectedUnpaidInstallmentAmount: 250, expectedContractId: 77, expectedInstallmentCancellationVersion: 'fresh', installmentAmountToClose: 200 });
  });

  it.each(['paid', 'unavailable', 'manual review'] as const)('explains why an updated closure is unavailable (%s)', async outcome => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'original', closableDirectOutstanding: 400 };
    const paid = outcome === 'paid';
    const visible = outcome !== 'unavailable';
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1 };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, invoices: [invoice] })
      .mockResolvedValueOnce({ ...check, hasUnpaidInvoices: !paid, unpaidInvoiceCount: paid ? 0 : 1,
        unpaidInvoiceAmount: paid ? 0 : 400, invoices: visible ? [{
          ...invoice, paid: paid ? 1000 : 600, outstanding: paid ? 0 : 400,
          closableDirectOutstanding: 0, installmentCancellationVersion: null,
        }] : [] });
    vi.mocked(apiService.cancelInvoice).mockReset().mockRejectedValueOnce(new Error('HTTP 409 - {"message":"Счёт изменился."}'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
    fireEvent.change(dialog.getByLabelText('Причина закрытия остатка'), { target: { value: 'Согласовано' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
    const messages = {
      paid: 'По выбранному счёту больше нет неоплаченного остатка.',
      unavailable: 'Выбранный счёт больше не отображается в расчёте по договору.',
      'manual review': 'Остаток по выбранному счёту нужно сверить отдельно. Закрытие из окна расторжения недоступно.',
    };
    expect(await dialog.findByText(messages[outcome])).toBeTruthy();
    const invoiceLink = dialog.queryByRole('link', { name: 'Открыть счёт для сверки' });
    expect(invoiceLink?.getAttribute('href') ?? null).toBe(visible ? '/invoices/41?ppTab=accountsIncome' : null);
    expect(dialog.queryByRole('button', { name: 'Подтвердить закрытие остатка' })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Назад к расчёту' }));
    expect(dialog.queryByText(messages[outcome])).toBeNull();
    expect(apiService.cancelInvoice).toHaveBeenCalledTimes(1);
  });

  it('requires manual financial terms after an invoice refund or advance', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1,
      hasStandalonePayments: false, requiresSettlementReconciliation: true,
      invoices: [{ id: 41, number: 'Д-41', direction: 'Income', amount: 1000, paid: 600, outstanding: 0, ownershipConfirmed: true }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    expect(await dialog.findByText(/уже оформлялся возврат или перенос оплаты в аванс/)).toBeTruthy();
    expect(dialog.queryByLabelText('Согласованная итоговая сумма по договору')).toBeNull();
    expect(dialog.getByLabelText('Финансовые условия')).toHaveProperty('required', true);
  });

  it('closes only the agreed portion of a direct invoice remainder', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const check = {
      contractId: 77, contractStatus: 'Concluded' as const, financialReviewVersion: 'before-review', standalonePayments: [],
      hasUnpaidInvoices: true, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 500, invoiceCount: 2,
      hasStandalonePayments: false, settlementVersion: 'reviewed-contract',
      invoices: [
        { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
          ownershipConfirmed: true, installmentCancellationVersion: 'reviewed-direct', closableDirectOutstanding: 400 },
        { id: 42, number: 'Д-42', direction: 'Income' as const, amount: 200, paid: 100, outstanding: 100,
          ownershipConfirmed: true, installmentCancellationVersion: 'reviewed-installments', closableInstallmentOutstanding: 80 },
      ],
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce(check)
      .mockResolvedValueOnce(check)
      .mockResolvedValueOnce({
        ...check, unpaidInvoiceAmount: 440, settlementVersion: 'updated-contract', financialReviewVersion: 'after-review',
        invoices: [{ ...check.invoices[0], outstanding: 340, closableDirectOutstanding: 340, cancelledOutstanding: 60 }, check.invoices[1]],
      });
    vi.mocked(apiService.cancelInvoice).mockReset().mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    const amount = await dialog.findByLabelText('Согласованная итоговая сумма по договору');
    const closeInvoice = dialog.getByRole('button', { name: 'Закрыть остаток счёта' });
    fireEvent.change(amount, { target: { value: '1100,001' } });
    expect(closeInvoice).toHaveProperty('disabled', true);
    fireEvent.change(amount, { target: { value: '1200' } });
    expect(closeInvoice).toHaveProperty('disabled', true);
    fireEvent.change(amount, { target: { value: '700' } });
    expect(dialog.getByText('В этом окне можно закрыть 480 ₽. Отдельно нужно сверить 20 ₽.')).toBeTruthy();
    fireEvent.change(amount, { target: { value: '1100' } });
    expect(dialog.queryByText(/Отдельно нужно сверить/)).toBeNull();
    const directRow = dialog.getByRole('rowheader', { name: 'Д-41' }).closest('tr')!;
    const installmentRow = dialog.getByRole('rowheader', { name: 'Д-42' }).closest('tr')!;
    expect(within(directRow).getByText('По соглашению можно закрыть до 100 ₽')).toBeTruthy();
    expect(within(installmentRow).getByText('По соглашению можно закрыть до 80 ₽')).toBeTruthy();
    fireEvent.click(closeInvoice);
    expect(dialog.getByText(/будет закрыто 100 ₽ из 400 ₽ задолженности/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' })).toHaveProperty('disabled', true);
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();

    fireEvent.change(dialog.getByLabelText('Причина закрытия остатка'), { target: { value: 'По соглашению' } });
    const cancellationAmount = dialog.getByLabelText('Сумма к закрытию по счёту Д-41');
    fireEvent.change(cancellationAmount, { target: { value: '100,01' } });
    expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' })).toHaveProperty('disabled', true);
    fireEvent.change(cancellationAmount, { target: { value: '60,00' } });
    expect(dialog.getByText(/будет закрыто 60 ₽ из 400 ₽ задолженности/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
    expect(await dialog.findByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeTruthy();
    expect(await dialog.findByText(/По счетам уже закрыто 60 ₽ неоплаченного долга/)).toBeTruthy();
    expect(dialog.getByText(/подлежит отмене 40 ₽ текущего долга/)).toBeTruthy();
    expect(dialog.getAllByText('По соглашению можно закрыть до 40 ₽')).toHaveLength(2);
    expect(dialog.getByText(/к оплате по счетам останется 400 ₽/)).toBeTruthy();
    expect(apiService.cancelInvoice).toHaveBeenCalledExactlyOnceWith(41, 'По соглашению', 'Reject', null, null, null, 'DirectInvoiceRemainder',
      { expectedUnpaidInstallmentAmount: 400, expectedContractId: 77, expectedInstallmentCancellationVersion: 'reviewed-direct',
        expectedContractFinancialReviewVersion: 'before-review', contractAgreedAmount: 1100, installmentAmountToClose: 60 });
    const terminate = dialog.getByRole('button', { name: 'Оформить расторжение' });
    expect(terminate).toBe(dialog.getByRole('button', {
      name: 'Оформить расторжение', description: /40\s₽ будут указаны в соглашении.*по счетам числится 440\s₽/,
    }));
    expect(terminate).toHaveProperty('disabled', true);
    expect(dialog.getByRole('button', { name: 'Закрыть остаток счёта' })).toHaveProperty('disabled', true);
    fireEvent.submit(terminate.closest('form')!);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить новый расчёт' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
    expect(dialog.getByLabelText('Сумма к закрытию по счёту Д-41')).toHaveProperty('value', '40');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it.each(['another invoice changed', 'review unavailable', 'review belongs to another contract'] as const)(
    'stops debt closure before writing when %s', async scenario => {
      rolePermissionsResult.contracts.canEdit = true;
      rolePermissionsResult.accounts.canEdit = true;
      const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600,
        outstanding: 400, ownershipConfirmed: true, installmentCancellationVersion: 'invoice-41', closableDirectOutstanding: 400 };
      const other = { ...invoice, id: 42, number: 'Д-42', amount: 200, paid: 100, outstanding: 100,
        installmentCancellationVersion: 'invoice-42', closableDirectOutstanding: 100 };
      const check = { contractId: 77, contractStatus: 'Concluded' as const, financialReviewVersion: 'reviewed',
        hasUnpaidInvoices: true, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 500, invoiceCount: 2,
        hasStandalonePayments: false, settlementVersion: 'before', standalonePayments: [], invoices: [invoice, other] };
      const load = vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check);
      if (scenario === 'review unavailable') load.mockRejectedValueOnce(new Error('Сверка временно недоступна.'));
      else if (scenario === 'review belongs to another contract') load.mockResolvedValueOnce({ ...check, contractId: 78 });
      else load.mockResolvedValueOnce({ ...check, financialReviewVersion: 'updated', settlementVersion: 'after', unpaidInvoiceAmount: 430,
        invoices: [invoice, { ...other, outstanding: 30, cancelledOutstanding: 70, closableDirectOutstanding: 30,
          installmentCancellationVersion: 'invoice-42-updated' }] });

      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
      const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
      fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '1100' } });
      const directRow = dialog.getByRole('rowheader', { name: 'Д-41' }).closest('tr')!;
      fireEvent.click(within(directRow).getByRole('button', { name: 'Закрыть остаток счёта' }));
      const amount = dialog.getByLabelText('Сумма к закрытию по счёту Д-41');
      const reason = dialog.getByLabelText('Причина закрытия остатка');
      fireEvent.change(amount, { target: { value: '60' } });
      fireEvent.change(reason, { target: { value: 'По соглашению' } });
      const confirm = dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' });
      fireEvent.click(confirm);
      if (scenario === 'another invoice changed') {
        const review = await dialog.findByRole('button', { name: 'Подтвердить новый расчёт' });
        expect(dialog.getByText(/Введите сумму больше нуля и не больше 30 ₽/)).toBeTruthy();
        fireEvent.click(review);
      } else {
        expect(await dialog.findByText(scenario === 'review unavailable' ? 'Сверка временно недоступна.'
          : /Не удалось подтвердить сведения о счетах и платежах договора/)).toBeTruthy();
      }
      expect(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }))
        .toHaveProperty('disabled', scenario === 'another invoice changed');
      expect(load).toHaveBeenCalledTimes(2);
      expect(dialog.getByLabelText('Сумма к закрытию по счёту Д-41')).toHaveProperty('value', '60');
      expect(dialog.getByLabelText('Причина закрытия остатка')).toHaveProperty('value', 'По соглашению');
      expect(apiService.cancelInvoice).not.toHaveBeenCalled();
      expect(apiService.terminateContract).not.toHaveBeenCalled();
    });

  it.each(['lost response', 'reopen after lost response', 'unconfirmed lost response', 'mismatched check', 'delayed verification'] as const)(
    'verifies debt closure from the current invoice after %s', async scenario => {
    const closesDebt = scenario === 'lost response' || scenario === 'reopen after lost response';
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600,
      outstanding: 400, ownershipConfirmed: true, closableDirectOutstanding: 400, installmentCancellationVersion: 'before' };
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400,
      invoiceCount: 1, hasStandalonePayments: false, settlementVersion: 'initial', invoices: [invoice] };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(scenario === 'delayed verification' ? check : { ...check, unpaidInvoiceAmount: 340, settlementVersion: 'rechecked',
        invoices: [{ ...invoice, outstanding: 340, closableDirectOutstanding: 340,
          cancelledOutstanding: closesDebt ? 60 : 0,
          paid: closesDebt ? 600 : 660, installmentCancellationVersion: 'fresh' }] });
    if (scenario === 'delayed verification') {
      vi.mocked(apiService.getContractTerminationCheck).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({
        ...check, unpaidInvoiceAmount: 340, settlementVersion: 'rechecked',
        invoices: [{ ...invoice, outstanding: 340, closableDirectOutstanding: 340,
          cancelledOutstanding: 60, installmentCancellationVersion: 'fresh' }],
      });
    }
    const cancel = vi.mocked(apiService.cancelInvoice);
    cancel.mockReset();
    if (scenario !== 'mismatched check') cancel.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    else cancel.mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Соглашение сторон' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть остаток счёта' }));
    fireEvent.change(dialog.getByLabelText('Сумма к закрытию по счёту Д-41'), { target: { value: '60' } });
    fireEvent.change(dialog.getByLabelText('Причина закрытия остатка'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
    expect(await dialog.findByText(/Проверяем закрытие остатка\./)).toBeTruthy();
    const retry = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
    expect(dialog.queryByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeNull();
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(dialog.queryByRole('button', { name: 'Остаток проверен' })).toBeNull();
    expect(dialog.queryByRole('link', { name: 'Открыть счёт для сверки' })).toBeNull();
    if (scenario === 'reopen after lost response') {
      fireEvent.click(dialog.getByRole('button', { name: 'Отмена' }));
      fireEvent.click(screen.getByRole('button', { name: 'Расторгнуть' }));
      const reopened = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
      expect(await reopened.findByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeTruthy();
      expect(reopened.queryByRole('button', { name: 'Остаток проверен' })).toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(apiService.terminateContract).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(retry);
    if (scenario === 'delayed verification') {
      expect(await dialog.findByText(/Не удалось подтвердить закрытие остатка по счёту Д-41/)).toBeTruthy();
      expect(dialog.getByRole('button', { name: 'Закрыть остаток счёта' })).toHaveProperty('disabled', true);
      fireEvent.click(dialog.getByRole('button', { name: 'Повторить проверку закрытия' }));
      const retryAfterFailure = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
      expect(dialog.queryByRole('button', { name: 'Остаток проверен' })).toBeNull();
      fireEvent.click(retryAfterFailure);
    }
    if (closesDebt || scenario === 'delayed verification') {
      expect(await dialog.findByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeTruthy();
      expect(dialog.queryByRole('button', { name: 'Остаток проверен' })).toBeNull();
      expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
      expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'Соглашение сторон');
      fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить новый расчёт' }));
      fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
      expect(dialog.getByLabelText('Сумма к закрытию по счёту Д-41')).toHaveProperty('value', '40');
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(apiService.terminateContract).not.toHaveBeenCalled();
      return;
    }
    expect(await dialog.findByText('Текущий остаток 340 ₽. Всего отменено 0 ₽.')).toBeTruthy();
    expect(dialog.getByText('До запроса оплачено 600 ₽, отменено 0 ₽. Сейчас оплачено 660 ₽.')).toBeTruthy();
    expect(dialog.getByText('Запрошено к закрытию 60 ₽. Остаток до запроса 400 ₽.')).toBeTruthy();
    expect(dialog.queryByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeNull();
    const invoiceLink = dialog.getByRole('link', { name: 'Открыть счёт для сверки' });
    expect(invoiceLink.getAttribute('href')).toBe('/invoices/41?ppTab=accountsIncome');
    expect(invoiceLink.getAttribute('target')).toBe('_blank');
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(dialog.getByRole('button', { name: 'Закрыть остаток счёта' })).toHaveProperty('disabled', true);
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'Соглашение сторон');
    fireEvent.click(dialog.getByRole('button', { name: 'Остаток проверен' }));
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(dialog.getByRole('button', { name: 'Закрыть остаток счёта' })).toHaveProperty('disabled', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить новый расчёт' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть остаток счёта' }));
    expect(dialog.getByLabelText('Сумма к закрытию по счёту Д-41')).toHaveProperty('value', '100');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it.each([true, false])('restores an in-flight debt closure after remount and displays evidence only for a verified invoice: %s', async visible => {
    const session = documentCopyTestSession();
    const key = contractDebtClosureRecoveryKey(77)!;
    sessionStorage.removeItem(key);
    try {
      rolePermissionsResult.contracts.canEdit = true;
      rolePermissionsResult.accounts.canEdit = true;
      const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600,
        outstanding: 400, ownershipConfirmed: true, closableDirectOutstanding: 400, installmentCancellationVersion: 'before' };
      const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400,
        invoiceCount: 1, hasStandalonePayments: false, settlementVersion: 'initial', invoices: [invoice] };
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(check).mockResolvedValueOnce({
        ...check, unpaidInvoiceAmount: visible ? 340 : 0, unpaidInvoiceCount: visible ? 1 : 0,
        settlementVersion: 'rechecked', invoices: visible
          ? [{ ...invoice, outstanding: 340, cancelledOutstanding: 60 }] : [],
      });
      const cancel = vi.mocked(apiService.cancelInvoice);
      let rejectWrite!: (error: Error) => void;
      cancel.mockImplementationOnce(() => new Promise((_, reject) => { rejectWrite = reject; }));
      const first = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
      const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
      fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остаток счёта' }));
      fireEvent.change(dialog.getByLabelText('Сумма к закрытию по счёту Д-41'), { target: { value: '60' } });
      fireEvent.change(dialog.getByLabelText('Причина закрытия остатка'), { target: { value: 'По соглашению' } });
      fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить закрытие остатка' }));
      expect(cancel).toHaveBeenCalledOnce();
      expect(readDebtClosureRecovery(key)?.evidence).toMatchObject({ invoiceId: 41, requested: 60, paidBefore: 600 });
      expect(sessionStorage.getItem(key)).not.toContain('Д-41');

      first.unmount();
      await act(async () => rejectWrite(new TypeError('Failed to fetch')));
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
      const reopened = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
      if (visible) {
        expect(await reopened.findByText('По счёту Д-41 закрыто 60 ₽ задолженности.')).toBeTruthy();
        expect(readDebtClosureRecovery(key)).toBeNull();
      } else {
        expect(await reopened.findByText(/Счёт недоступен в расчёте/)).toBeTruthy();
        expect(reopened.queryByText(/Д-41|Запрошено к закрытию/)).toBeNull();
        expect(reopened.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
        expect(readDebtClosureRecovery(key)).not.toBeNull();
      }
      expect(cancel).toHaveBeenCalledOnce();
      expect(apiService.terminateContract).not.toHaveBeenCalled();
    } finally {
      sessionStorage.removeItem(key);
      session.restore();
    }
  });

  it.each(['same-schedule', 'accounting-row', 'wrong-accounting-date', 'wrong-cancelled-amount', 'different-installment', 'changed-payment'] as const)(
    'checks installment closure against the preview (%s)', async outcome => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const installments = [
      { id: 51, dueDate: '2026-05-01', amount: 600, paid: 600, outstanding: 0, cancelledAmount: 0 },
      { id: 52, dueDate: '2026-06-01', amount: 300, paid: 0, outstanding: 300, cancelledAmount: 0 },
      { id: 53, dueDate: '2026-07-01', amount: 100, paid: 0, outstanding: 100, cancelledAmount: 0 },
    ];
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, paid: 600, outstanding: 400,
      ownershipConfirmed: true, installmentCancellationVersion: 'reviewed-installments', closableInstallmentOutstanding: 400, installments };
    const initial = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 400, invoiceCount: 1,
      hasStandalonePayments: false, settlementVersion: 'reviewed-contract', invoices: [invoice] };
    const [may, june, july] = installments;
    const updatedSchedule = [
      may,
      { ...june, outstanding: 250, cancelledAmount: 50 },
      { ...july, outstanding: 0, cancelledAmount: 100 },
    ];
    if (outcome === 'accounting-row' || outcome === 'wrong-accounting-date') {
      updatedSchedule[1] = { ...june, amount: 250, outstanding: 250 };
      updatedSchedule.push({ ...june, id: 54, amount: 50, outstanding: 0, cancelledAmount: 50,
        dueDate: outcome === 'wrong-accounting-date' ? july.dueDate : june.dueDate });
    } else if (outcome === 'wrong-cancelled-amount') {
      updatedSchedule[1] = { ...updatedSchedule[1], cancelledAmount: 25 };
      updatedSchedule[2] = { ...updatedSchedule[2], cancelledAmount: 125 };
    } else if (outcome === 'different-installment') {
      updatedSchedule[1] = { ...june, outstanding: 150, cancelledAmount: 150 };
      updatedSchedule[2] = july;
    } else if (outcome === 'changed-payment') {
      updatedSchedule[0] = { ...may, paid: 550 };
      updatedSchedule[1] = { ...updatedSchedule[1], paid: 50 };
    }
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce(initial).mockResolvedValueOnce({
      ...initial, unpaidInvoiceAmount: 250, settlementVersion: 'new-contract',
      invoices: [{ ...invoice, outstanding: 250, cancelledOutstanding: 150, closableInstallmentOutstanding: 250,
        installmentCancellationVersion: 'new-installments', installments: updatedSchedule }],
    });
    vi.mocked(apiService.cancelInvoice).mockReset().mockResolvedValueOnce({ id: 41 } as Awaited<ReturnType<typeof apiService.cancelInvoice>>);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '850' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть остатки взносов' }));
    expect(dialog.getByText(/будет закрыто 150 ₽ из 400 ₽ задолженности/)).toBeTruthy();
    const preview = within(dialog.getByRole('table', { name: 'Что изменится в графике' }));
    expect(preview.getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['01.07.2026', '01.06.2026']);
    const junePreview = preview.getByRole('rowheader', { name: '01.06.2026' }).closest('tr')!;
    expect(within(junePreview).getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''))).toEqual(['0₽', '50₽', '250₽']);
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText('Причина отмены взносов'), { target: { value: 'По соглашению' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить отмену взносов' }));
    if (outcome === 'same-schedule' || outcome === 'accounting-row') {
      expect(await dialog.findByText(/По счёту Д-41 закрыто 150 ₽ задолженности/)).toBeTruthy();
    } else {
      expect(await dialog.findByText('График взносов отличается от подтверждённого расчёта.')).toBeTruthy();
      expect(dialog.queryByText(/По счёту Д-41 закрыто 150 ₽ задолженности/)).toBeNull();
      expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    }
    expect(apiService.cancelInvoice).toHaveBeenCalledExactlyOnceWith(41, 'По соглашению', 'Reject', null, null, null, 'InstallmentRemainders',
      { expectedUnpaidInstallmentAmount: 400, expectedContractId: 77, expectedInstallmentCancellationVersion: 'reviewed-installments', installmentAmountToClose: 150 });
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it.each([false, true])('compares changed installments before confirming the updated closure (additional changes: %s)', async (additionalChanges) => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canEdit = true;
    const invoice = {
      id: 41, number: 'Д-41', direction: 'Income' as const, amount: 500, paid: 0, outstanding: 500,
      ownershipConfirmed: true, installmentCancellationVersion: 'first', closableInstallmentOutstanding: 500,
      installments: [
        { id: 51, dueDate: '2026-06-01', amount: 200, paid: 0, outstanding: 200, cancelledAmount: 0 },
        { id: 52, dueDate: '2026-07-01', amount: 100, paid: 0, outstanding: 100, cancelledAmount: 0, hasReceivedMoney: false },
        { id: 53, dueDate: '2026-08-01', amount: 200, paid: 0, outstanding: 200, cancelledAmount: 0 },
      ],
    };
    const [june, july, august] = invoice.installments;
    const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 500, invoiceCount: 1 };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, invoices: [invoice] })
      .mockResolvedValueOnce({ ...check, unpaidInvoiceAmount: 450, invoices: [{
        ...invoice, paid: 50, outstanding: 450, closableInstallmentOutstanding: 450, installmentCancellationVersion: 'fresh',
        installments: [
          { ...june, dueDate: '2026-06-02', paid: 50, outstanding: 150 },
          additionalChanges ? { ...july, amount: 120, cancelledAmount: 20, hasReceivedMoney: true } : july,
          { ...august, id: 54, dueDate: '2026-09-01' },
        ],
      }] });
    vi.mocked(apiService.cancelInvoice).mockReset().mockRejectedValueOnce(new Error('HTTP 409 - {"message":"График изменился."}'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Закрыть остатки взносов' }));
    fireEvent.change(dialog.getByLabelText('Сумма к закрытию по счёту Д-41'), { target: { value: '100' } });
    fireEvent.change(dialog.getByLabelText('Причина отмены взносов'), { target: { value: 'По соглашению' } });
    const apply = dialog.getByRole('button', { name: 'Подтвердить отмену взносов' });
    fireEvent.click(apply);
    const changes = within(await dialog.findByRole('table', { name: 'Изменившиеся взносы' }));
    const row = changes.getByRole('rowheader', { name: '01.06.2026 → 02.06.2026' }).closest('tr')!;
    const cells = (element: HTMLElement) => within(element).getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''));
    expect(cells(row)).toEqual(additionalChanges
      ? ['200₽→200₽', '0₽→50₽', '—→—', '0₽→0₽', '200₽→150₽']
      : ['0₽→50₽', '200₽→150₽']);
    const julyRow = changes.queryByRole('rowheader', { name: '01.07.2026' })?.closest('tr') ?? null;
    if (additionalChanges) {
      expect(julyRow).not.toBeNull();
      expect(cells(julyRow!)).toEqual(['100₽→120₽', '0₽→0₽', 'Нет→Да', '0₽→20₽', '100₽→100₽']);
    } else {
      expect(julyRow).toBeNull();
    }
    expect(changes.getByRole('rowheader', { name: '01.08.2026 · исключён из графика' })).toBeTruthy();
    expect(changes.getByRole('rowheader', { name: '01.09.2026 · добавлен' })).toBeTruthy();
    const refreshedApply = dialog.getByRole('button', { name: 'Подтвердить отмену взносов' });
    expect(refreshedApply).toHaveProperty('disabled', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить расчёт по счёту' }));
    expect(dialog.queryByRole('table', { name: 'Изменившиеся взносы' })).toBeNull();
    expect(refreshedApply).toHaveProperty('disabled', false);
    expect(apiService.cancelInvoice).toHaveBeenCalledTimes(1);
  });

  it('aborts the invoice check when the termination dialog closes', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockReturnValueOnce(new Promise(() => {}));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);

    const trigger = await screen.findByRole('button', { name: 'Расторгнуть' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: /Расторжение договора/ });
    expect(within(dialog).getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    const signal = vi.mocked(apiService.getContractTerminationCheck).mock.calls[0][1];
    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: /Расторжение договора/ })).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('blocks termination and keeps its draft when the financial review belongs to a different contract', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const check = { contractId: 77, contractStatus: 'Concluded' as const, financialReviewVersion: 'review-77',
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 0, invoices: [], standalonePayments: [] };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({ ...check, contractId: 78 }).mockResolvedValueOnce(check);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Не удалось подтвердить сведения о счетах и платежах договора.');
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', true);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Проверить счета ещё раз' }));
    await dialog.findByText('По договору нет счетов с неоплаченным остатком.');
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'По соглашению сторон');
    expect(dialog.getByRole('button', { name: 'Оформить расторжение' })).toHaveProperty('disabled', false);
  });

  it('keeps the draft and checks balances again when termination is rejected', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
    }).mockResolvedValueOnce({ hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 2500 });
    vi.mocked(apiService.terminateContract).mockRejectedValueOnce(new Error('По договору появился неоплаченный счёт.'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    await dialog.findByText('По договору нет счетов с неоплаченным остатком.');
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));

    expect(await dialog.findByText(/Счетов с неоплаченным остатком: 1/)).toBeTruthy();
    expect(dialog.getByRole('alert').textContent).toContain('По договору появился неоплаченный счёт.');
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'По соглашению сторон');
    expect(dialog.getByLabelText('Финансовые условия')).toHaveProperty('required', true);
    expect(apiService.terminateContract).toHaveBeenCalledTimes(1);
  });

  it('shows the saved termination when the submit response was lost', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const getContract = vi.mocked(apiService.getContract);
    getContract.mockResolvedValueOnce(contractFixture).mockResolvedValueOnce({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-05-22',
      terminationTerms: 'Сохранённые условия', terminationFinancialTerms: 'Сохранённый расчёт',
    });
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValueOnce({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
    });
    const terminate = vi.mocked(apiService.terminateContract);
    terminate.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    await dialog.findByText('По договору нет счетов с неоплаченным остатком.');
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Условия в открытом окне' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));

    await expectSavedAgreementTerms('Сохранённые условия', 'Сохранённый расчёт');
    expect(screen.queryByRole('dialog', { name: /Расторжение договора/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
    expect(getContract).toHaveBeenLastCalledWith(77, { cache: 'no-store' });
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiService.getContractTerminationCheck)).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('rechecks a partial save response and requires the stored agreement (%s)', async (validRead) => {
    rolePermissionsResult.contracts.canEdit = true;
    const incomplete: Contract = { ...contractFixture, status: 'Terminated', terminationDate: '2026-05-22' };
    const getContract = vi.mocked(apiService.getContract);
    getContract.mockResolvedValueOnce(contractFixture).mockResolvedValueOnce(validRead
      ? { ...incomplete, terminationTerms: 'Условия из сохранённого соглашения' } : incomplete);
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
    });
    const terminate = vi.mocked(apiService.terminateContract).mockResolvedValueOnce(incomplete);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    await dialog.findByText('По договору нет счетов с неоплаченным остатком.');
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Условия из черновика' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));

    if (validRead) {
      await expectSavedAgreementTerms('Условия из сохранённого соглашения');
      expect(screen.queryByRole('dialog', { name: /Расторжение договора/ })).toBeNull();
    } else {
      expect(await dialog.findByText('CRM не подтвердила сохранение условий расторжения.', { selector: '[role="alert"]' })).toBeTruthy();
      expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'Условия из черновика');
    }
    expect(deliveryToastSuccess).not.toHaveBeenCalled();
    expect(getContract).toHaveBeenLastCalledWith(77, { cache: 'no-store' });
    expect(terminate).toHaveBeenCalledOnce();
  });

  it.each(['agreed amount', 'offset'] as const)('verifies the stored agreement when the response changes the %s', async changed => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1, hasStandalonePayments: false,
      settlementVersion: 'reviewed-snapshot',
      invoices: [{ id: 41, number: 'Д-41', direction: 'Income', amount: 1000, paid: 1000, outstanding: 0, ownershipConfirmed: true }],
    });
    const terms = 'Расторгнуть по соглашению сторон';
    const notes = 'Зачёт будет оформлен отдельной операцией';
    const calculation = changed === 'agreed amount'
      ? 'Согласованная сумма: 901,50 ₽. Учтено оплат: 1 000,00 ₽. К возврату: 78,25 ₽. К зачёту: 20,25 ₽.'
      : 'Согласованная сумма: 900,50 ₽. Учтено оплат: 1 000,00 ₽. К возврату: 69,25 ₽. К зачёту: 30,25 ₽.';
    const stored: Contract = { ...contractFixture, status: 'Terminated', terminationDate: '2026-05-22',
      terminationTerms: terms, terminationFinancialTerms: `${calculation}\n${notes}` };
    const getContract = vi.mocked(apiService.getContract).mockResolvedValueOnce(contractFixture).mockResolvedValueOnce(stored);
    const terminate = vi.mocked(apiService.terminateContract).mockResolvedValueOnce(stored);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900,50' } });
    fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'split' } });
    fireEvent.change(dialog.getByLabelText('Сумма к зачёту'), { target: { value: '20,25' } });
    fireEvent.change(dialog.getByLabelText('Дата расторжения'), { target: { value: '2026-05-22' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: terms } });
    fireEvent.change(dialog.getByLabelText(/^Финансовые условия/), { target: { value: notes } });
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));

    await expectSavedAgreementTerms(terms);
    expect(getContract).toHaveBeenLastCalledWith(77, { cache: 'no-store' });
    const savedTerms = screen.getByText('Сохранённые условия соглашения').closest('details')!;
    expect(savedTerms.textContent).toContain(`${calculation}\n${notes}`);
    expect(terminate).toHaveBeenCalledExactlyOnceWith(77, '2026-05-22', terms, null, notes,
      { agreedAmount: 900.5, settlementVersion: 'reviewed-snapshot', overpaymentToOffset: 20.25 });
    expect(deliveryToastSuccess).not.toHaveBeenCalled();
    expect(deliveryToastInfo).toHaveBeenCalledWith(expect.stringContaining('совпадение с отправленными условиями'), expect.any(String));
  });

  it.each(['Terminated', 'Cancelled'] as const)('stops termination when the refreshed contract is %s', async status => {
    rolePermissionsResult.contracts.canEdit = true;
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0 };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, contractStatus: 'Concluded' })
      .mockResolvedValueOnce({ ...check, contractStatus: status });
    const getContract = vi.mocked(apiService.getContract);
    getContract.mockResolvedValueOnce(contractFixture)
      .mockRejectedValueOnce(new Error('Карточка временно недоступна.'))
      .mockResolvedValueOnce({
        ...contractFixture, status,
        ...(status === 'Terminated' ? { terminationDate: '2026-05-22', terminationTerms: 'Условия коллеги' } : {}),
      });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    const draft = dialog.getByLabelText('Условия расторжения');
    fireEvent.change(draft, { target: { value: 'Введённый черновик' } });
    fireEvent.click(await dialog.findByRole('button', { name: 'Обновить счета и платежи' }));

    const action = await dialog.findByRole('button', {
      name: status === 'Terminated' ? 'Открыть сохранённое соглашение' : 'Обновить карточку договора',
    });
    expect(draft).toHaveProperty('value', 'Введённый черновик');
    expect(dialog.queryByRole('button', { name: 'Оформить расторжение' })).toBeNull();
    fireEvent.submit(draft.closest('form')!);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    expect(apiService.cancelInvoice).not.toHaveBeenCalled();
    fireEvent.click(action);
    expect(await dialog.findByText('Карточка временно недоступна.')).toBeTruthy();
    expect(draft).toHaveProperty('value', 'Введённый черновик');

    fireEvent.click(action);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Расторжение договора/ })).toBeNull());
    expect(getContract).toHaveBeenLastCalledWith(77, { cache: 'no-store' });
    if (status === 'Terminated') {
      await expectSavedAgreementTerms('Условия коллеги');
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Соглашение о расторжении' }));
    }
  });

  it('preserves the agreed amount and requires reviewed manual terms when automatic settlement becomes unavailable', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1200, paid: 1000, outstanding: 0, ownershipConfirmed: true };
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
      invoiceCount: 1, hasStandalonePayments: false, invoices: [invoice] };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, settlementVersion: 'first' })
      .mockResolvedValueOnce({ ...check, requiresSettlementReconciliation: true });
    const terminate = vi.mocked(apiService.terminateContract);
    terminate.mockRejectedValueOnce(new Error('Данные для расчёта изменились.')).mockImplementationOnce(savedTermination);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    const submit = dialog.getByRole('button', { name: 'Оформить расторжение' });
    fireEvent.click(submit);
    const manual = await dialog.findByRole('button', { name: 'Перейти к ручному расчёту' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(manual);
    expect(dialog.getByText(/Ранее введённая итоговая сумма: 900 ₽/)).toBeTruthy();
    const terms = dialog.getByLabelText('Финансовые условия');
    expect(terms).toHaveProperty('required', true);
    fireEvent.submit(submit.closest('form')!);
    expect(terminate).toHaveBeenCalledTimes(1);

    fireEvent.change(terms, { target: { value: 'Оплаты и возврат сверены. Итоговая сумма 900 ₽.' } });
    fireEvent.click(submit);
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(2));
    expect(terminate.mock.calls[1].slice(4)).toEqual(['Оплаты и возврат сверены. Итоговая сумма 900 ₽.', undefined]);
  });

  it.each([false, true])('compares debt against the edited agreement after an unchanged refresh (retry: %s)', async retry => {
    rolePermissionsResult.contracts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1500, paid: 1000,
      outstanding: 500, ownershipConfirmed: true };
    const initial = {
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 500, invoiceCount: 1,
      hasStandalonePayments: false, invoices: [invoice], settlementVersion: 'initial',
    };
    const checks = vi.mocked(apiService.getContractTerminationCheck);
    checks.mockResolvedValueOnce(initial).mockResolvedValueOnce({ ...initial });
    if (retry) checks.mockRejectedValueOnce(new Error('Сверка временно недоступна.'));
    checks.mockResolvedValueOnce({
      ...initial, unpaidInvoiceAmount: 50, settlementVersion: 'changed',
      invoices: [{ ...invoice, paid: 1250, outstanding: 50, cancelledOutstanding: 200 }],
    });
    const terminate = vi.mocked(apiService.terminateContract);
    terminate.mockImplementationOnce(savedTermination);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    const amountLabel = 'Согласованная итоговая сумма по договору';
    fireEvent.change(await dialog.findByLabelText(amountLabel), { target: { value: '1000' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Уточнённые условия' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));

    const refresh = await dialog.findByRole('button', { name: 'Обновить счета и платежи' });
    expect(checks).toHaveBeenCalledTimes(2);
    expect(dialog.queryByRole('button', { name: 'Подтвердить новый расчёт' })).toBeNull();
    fireEvent.change(dialog.getByLabelText(amountLabel), { target: { value: '1350' } });
    fireEvent.click(refresh);
    if (retry) {
      const repeat = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
      expect(dialog.getByLabelText(amountLabel)).toHaveProperty('value', '1350');
      fireEvent.click(repeat);
    }

    const changes = within(await dialog.findByRole('table', { name: 'Изменения по соглашению' }));
    const amounts = (label: string) => within(changes.getByRole('row', { name: new RegExp(`^${label}`) }))
      .getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, ''));
    expect(amounts('Долг к отмене')).toEqual(['150₽', '0₽']);
    expect(amounts('Остаток по счетам после закрытия')).toEqual(['350₽', '50₽']);
    expect(amounts('Доплата сверх текущего долга')).toEqual(['0₽', '50₽']);
    expect(dialog.getByLabelText(amountLabel)).toHaveProperty('value', '1350');
    const submit = dialog.getByRole('button', { name: 'Оформить расторжение' });
    expect(submit).toHaveProperty('disabled', true);
    expect(terminate).not.toHaveBeenCalled();
    expect(vi.mocked(apiService.cancelInvoice)).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Подтвердить новый расчёт' }));
    fireEvent.click(submit);
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
    expect(terminate.mock.calls[0][5]).toEqual({ agreedAmount: 1350, settlementVersion: 'changed' });
  });

  it.each([950, 900.01])('shows the valid split after the updated payment falls to %s', async paid => {
    rolePermissionsResult.contracts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, outstanding: 0, ownershipConfirmed: true };
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
      invoiceCount: 1, hasStandalonePayments: false };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, settlementVersion: 'first', invoices: [{ ...invoice, paid: 1000 }] })
      .mockResolvedValueOnce({ ...check, settlementVersion: 'updated', invoices: [{ ...invoice, paid }] });
    const terminate = vi.mocked(apiService.terminateContract);
    terminate.mockImplementationOnce(savedTermination);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'Согласовано' } });
    fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'split' } });
    fireEvent.change(dialog.getByLabelText('Сумма к зачёту'), { target: { value: '75' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета и платежи' }));

    const review = await dialog.findByRole('button', { name: 'Подтвердить новый расчёт' });
    const offset = dialog.getByRole('textbox', { name: 'Сумма к зачёту' });
    expect(offset).toHaveProperty('value', '75');
    expect(review).toHaveProperty('disabled', true);
    expect(terminate).not.toHaveBeenCalled();
    if (paid === 950) {
      expect(dialog.getByRole('textbox', { name: 'Сумма к зачёту', description: /от 0,01\s₽ до 49,99\s₽/ })).toBe(offset);
      fireEvent.change(offset, { target: { value: '50' } });
      expect(review).toHaveProperty('disabled', true);
      fireEvent.change(offset, { target: { value: '49,99' } });
      expect(dialog.getByText(/К возврату 0,01\s₽/)).toBeTruthy();
    } else {
      expect(dialog.getByRole('textbox', { name: 'Сумма к зачёту', description: /Переплата составляет одну копейку/ })).toBe(offset);
      expect(offset).toHaveProperty('disabled', true);
      expect(dialog.getByRole('option', { name: 'Часть вернуть, часть зачесть' })).toHaveProperty('disabled', true);
      fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'offset' } });
    }
    fireEvent.click(review);
    fireEvent.click(dialog.getByRole('button', { name: 'Оформить расторжение' }));
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
    expect(terminate.mock.calls[0][5]).toEqual({
      agreedAmount: 900, settlementVersion: 'updated', overpaymentToOffset: paid === 950 ? 49.99 : 0.01,
    });
  });

  it('retries a review with a fractional cent and preserves financial conditions', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1000, outstanding: 0, ownershipConfirmed: true };
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, invoiceCount: 1,
      hasStandalonePayments: false, settlementVersion: 'checked' };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, invoices: [{ ...invoice, paid: 999.999 }] })
      .mockResolvedValueOnce({ ...check, invoices: [{ ...invoice, paid: 1000 }] });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    const submit = dialog.getByRole('button', { name: 'Оформить расторжение' });
    const retry = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(retry);
    const agreed = await dialog.findByLabelText('Согласованная итоговая сумма по договору');
    fireEvent.change(agreed, { target: { value: '999,99' } });
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'По соглашению сторон');
    expect(dialog.getByText(/Переплата составляет одну копейку/)).toBeTruthy();
    expect(submit).toHaveProperty('disabled', false);
  });

  it.each(['refresh', 'conflict', 'failed refresh', 'invoice replaced', 'return from invoice', 'closed debt changed'])('requires review before saving a recalculated overpayment after %s', async (mode) => {
    rolePermissionsResult.contracts.canEdit = true;
    const invoice = { id: 41, number: 'Д-41', direction: 'Income' as const, amount: 1200, outstanding: 0, ownershipConfirmed: true };
    const check = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0,
      invoiceCount: 1, hasStandalonePayments: false };
    const loadCheck = vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ ...check, settlementVersion: 'first', invoices: [{
        ...invoice, paid: 1000, ...(mode === 'closed debt changed' && { amount: 1020, cancelledOutstanding: 20 }),
      }] });
    if (mode === 'failed refresh') loadCheck.mockRejectedValueOnce(new Error('Счета временно недоступны.'));
    const replaced = mode === 'invoice replaced';
    const closureChanged = mode === 'closed debt changed';
    const updatedInvoice = replaced ? { ...invoice, id: 42, number: 'Д-42', paid: 1100 }
      : closureChanged ? { ...invoice, amount: 1060, paid: 1000, cancelledOutstanding: 60 } : { ...invoice, paid: 1200 };
    loadCheck.mockResolvedValueOnce({ ...check, settlementVersion: 'updated', invoices: [updatedInvoice] });
    const terminate = vi.mocked(apiService.terminateContract);
    if (mode === 'conflict') terminate.mockRejectedValueOnce(new Error('Данные для расчёта изменились.'));
    terminate.mockImplementationOnce(savedTermination);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Расторжение договора/ }));
    fireEvent.change(await dialog.findByLabelText('Согласованная итоговая сумма по договору'), { target: { value: '900' } });
    fireEvent.change(dialog.getByLabelText('Условия расторжения'), { target: { value: 'По соглашению сторон' } });
    fireEvent.change(dialog.getByLabelText('Что сделать с переплатой по соглашению'), { target: { value: 'offset' } });
    const submit = dialog.getByRole('button', { name: 'Оформить расторжение' });
    if (mode === 'return from invoice') {
      fireEvent.focus(window);
      expect(loadCheck).toHaveBeenCalledTimes(1);
      const invoiceLink = dialog.getByRole('link', { name: /Д-41/ });
      invoiceLink.addEventListener('click', event => event.preventDefault(), { once: true });
      fireEvent.click(invoiceLink);
      fireEvent.focus(window);
      fireEvent.focus(window);
      expect(loadCheck).toHaveBeenCalledTimes(2);
      expect(submit).toHaveProperty('disabled', true);
    } else {
      fireEvent.click(mode === 'conflict' ? submit : dialog.getByRole('button', { name: 'Обновить счета и платежи' }));
    }
    if (mode === 'failed refresh') {
      const retry = await dialog.findByRole('button', { name: 'Проверить счета ещё раз' });
      const draft = dialog.getByLabelText('Согласованная итоговая сумма по договору');
      expect(draft).toHaveProperty('value', '900');
      expect(draft).toHaveProperty('readOnly', true);
      expect(dialog.queryByText(/К зачёту 100/)).toBeNull();
      expect(submit).toHaveProperty('disabled', true);
      fireEvent.click(retry);
    }

    const review = await dialog.findByRole('button', { name: 'Подтвердить новый расчёт' });
    const changes = within(dialog.getByRole('table', { name: 'Изменения по счетам' }));
    const changedRow = within(changes.getByRole('row', { name: replaced ? /Д-42/ : /Д-41/ }));
    expect(changedRow.getAllByRole('cell').map(cell => cell.textContent?.replace(/\s/g, '')))
      .toEqual(replaced ? ['—', '1100₽', '—', '0₽']
        : closureChanged ? ['1000₽', '1000₽', '0₽', '0₽', '20₽', '60₽'] : ['1000₽', '1200₽', '0₽', '0₽']);
    if (replaced) {
      expect(changes.getByText('Появился в расчёте')).toBeTruthy();
      expect(dialog.queryByText(/Д-41/)).toBeNull();
      expect(dialog.queryByText(/1\s?000\s?₽/)).toBeNull();
      expect(dialog.getByText('Счетов, которые больше не входят в расчёт: 1.')).toBeTruthy();
      expect(dialog.getByText(/К зачёту 200\s₽/)).toBeTruthy();
      expect(dialog.queryByText('Оплачено до обновления')).toBeNull();
      expect(dialog.queryByRole('table', { name: 'Изменения по соглашению' })).toBeNull();
    } else if (closureChanged) {
      expect(dialog.getByText('Закрыто долга до обновления').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('20₽');
      expect(dialog.getByText('Закрыто долга сейчас').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('60₽');
      expect(dialog.queryByRole('table', { name: 'Изменения по соглашению' })).toBeNull();
    } else {
      expect(dialog.getByText(/К зачёту 300\s₽/)).toBeTruthy();
      const outcome = within(dialog.getByRole('table', { name: 'Изменения по соглашению' }));
      expect(within(outcome.getByRole('row', { name: /^Зачёт/ })).getAllByRole('cell')
        .map(cell => cell.textContent?.replace(/\s/g, ''))).toEqual(['100₽', '300₽']);
      expect(dialog.getByText('Оплачено до обновления').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('1000₽');
      expect(dialog.getByText('Оплачено сейчас').nextElementSibling?.textContent?.replace(/\s/g, '')).toBe('1200₽');
    }
    expect(dialog.getByLabelText('Условия расторжения')).toHaveProperty('value', 'По соглашению сторон');
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    const previousCalls = mode === 'conflict' ? 1 : 0;
    expect(terminate).toHaveBeenCalledTimes(previousCalls);
    if (previousCalls) expect(terminate.mock.calls[0][5]).toEqual({ agreedAmount: 900, settlementVersion: 'first', overpaymentToOffset: 100 });

    fireEvent.click(review);
    expect(dialog.queryByRole('table', { name: 'Изменения по соглашению' })).toBeNull();
    expect(dialog.queryByText('Оплачено до обновления')).toBeNull();
    expect(dialog.queryByRole('table', { name: 'Изменения по счетам' })).toBeNull();
    fireEvent.click(submit);
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(previousCalls + 1));
    expect(terminate.mock.calls[previousCalls][5]).toEqual({ agreedAmount: 900, settlementVersion: 'updated',
      overpaymentToOffset: replaced ? 200 : closureChanged ? 100 : 300 });
  });
});
