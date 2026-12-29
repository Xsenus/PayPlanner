import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientReconciliationEmailDelivery, Contract, ContractTerminationDebt, ContractTerminationReconciliation,
  ContractTerminationWorkDispute, ContractTerminationWorkReview } from '../../types';
import { ContractDetailPage } from './ContractDetailPage';
import { configureDocumentDeliveryTestApi } from '../../test/documentDeliveryFixtures';
import { documentCopyTestSession } from '../../test/documentCopySession';

const { dialogConfirmMock, dialogPromptMock, rolePermissionsResult, authState, deliveryToastSuccess, deliveryToastError } = vi.hoisted(() => ({
  deliveryToastSuccess: vi.fn(),
  deliveryToastError: vi.fn(),
  dialogConfirmMock: vi.fn(),
  dialogPromptMock: vi.fn(),
  authState: { user: { id: 7, role: { id: 1 } } },
  rolePermissionsResult: {
    yandexDisk: { canView: true, canCreate: true, viewScope: 'all' },
    clients: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    legalEntities: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    accounts: { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: false },
    acts: { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: false },
    cases: { canView: true, canEdit: false },
    tasks: { canView: false, viewScope: 'all' },
    payments: { canView: true, canCreate: false, canEdit: false, canDelete: false },
    contracts: { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: true, viewScope: 'all' },
  },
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

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: deliveryToastSuccess,
    error: deliveryToastError,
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
  }: {
    columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>;
    defaultPageSize: number;
  }) => createPersistedTableSettings(columns, defaultPageSize),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => rolePermissionsResult,
}));

vi.mock('../ui/TableColumnSettings', () => ({
  TableColumnSettings: () => <div data-testid="table-column-settings" />,
}));

vi.mock('../ui/ObjectAuditModal', () => ({
  ObjectAuditLauncher: () => null,
}));

vi.mock('../../services/api', async (importOriginal) => ({
  ApiHttpFailure: (await importOriginal<typeof import('../../services/api')>()).ApiHttpFailure,
  apiService: {
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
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
    getActs: vi.fn(),
    getPaymentsV2: vi.fn(),
    getClientsV2: vi.fn(),
    getContractTerminationCheck: vi.fn(),
    getContractTerminationWork: vi.fn(),
    calculateContractTerminationWork: vi.fn(),
    createContractTerminationServiceAct: vi.fn(),
    getContractTerminationDebt: vi.fn(),
    createContractTerminationRemainderInvoice: vi.fn(),
    replaceContractTerminationSchedule: vi.fn(),
    getContractTerminationRefund: vi.fn(),
    getContractTerminationFinalActEmailPreview: vi.fn(),
    sendContractTerminationFinalActEmail: vi.fn(),
    getContractTerminationFinalActSignature: vi.fn(),
    getContractTerminationFinalActSignatureCases: vi.fn(),
    recordContractTerminationFinalActSignature: vi.fn(),
    requestContractTerminationRefund: vi.fn(),
    recordContractTerminationRefundOrder: vi.fn(),
    getContractTerminationBalanceCredit: vi.fn(),
    prepareContractTerminationBalanceCredit: vi.fn(),
    keepContractTerminationDebt: vi.fn(),
    recordContractTerminationWorkDispute: vi.fn(),
    sendContractTerminationWorkDetails: vi.fn(),
    resolveContractTerminationWorkDispute: vi.fn(),
    getContractTerminationReconciliationReadiness: vi.fn(),
    getContractTerminationReconciliationSignatureException: vi.fn(),
    approveContractTerminationReconciliationSignatureException: vi.fn(),
    getContractTerminationReconciliation: vi.fn(),
    getContractTerminationReconciliationVersions: vi.fn(),
    getContractTerminationReconciliationVersionSnapshot: vi.fn(),
    getContractTerminationReconciliationSignatureCases: vi.fn(),
    recordContractTerminationReconciliationDisputeProtocol: vi.fn(),
    getContractTerminationReconciliationDisputeProtocol: vi.fn(),
    getContractTerminationReconciliationAcceptance: vi.fn(),
    requestContractTerminationReconciliationAcceptance: vi.fn(),
    decideContractTerminationReconciliationAcceptance: vi.fn(),
    recordContractTerminationReconciliationSignature: vi.fn(),
    getContractTerminationReconciliationSignature: vi.fn(),
    recordContractTerminationReconciliationObjection: vi.fn(),
    resolveContractTerminationReconciliationObjection: vi.fn(),
    escalateContractTerminationReconciliationObjection: vi.fn(),
    rejectContractTerminationReconciliationObjection: vi.fn(),
    getContractTerminationReconciliationRejection: vi.fn(),
    downloadCaseDocument: vi.fn(),
    getContractTerminationReconciliationEmailPreview: vi.fn(),
    sendContractTerminationReconciliationEmail: vi.fn(),
    saveContractTerminationReconciliationVersion: vi.fn(),
    downloadContractTerminationReconciliationVersion: vi.fn(),
    getContractTerminationCases: vi.fn(),
    getContractTerminationConfirmationPreview: vi.fn(),
    requestContractTerminationConfirmation: vi.fn(),
    getCaseDocuments: vi.fn(),
    uploadCaseDocument: vi.fn(),
    saveContractTerminationDraft: vi.fn(),
    changeContractTerminationInstallmentSuspension: vi.fn(),
    getContractTerminationSettlementPreview: vi.fn(),
    postContractTerminationReversal: vi.fn(),
    terminateContract: vi.fn(),
    updateContract: vi.fn(),
    downloadContractDocument: vi.fn(),
    downloadContractTerminationAgreement: vi.fn(),
    downloadContractTerminationPackage: vi.fn(),
    sendContractByEmail: vi.fn(),
    uploadContractDocumentToYandexDisk: vi.fn(),
  },
}));

import { ApiHttpFailure, apiService } from '../../services/api';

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

describe('ContractDetailPage integration', () => {
  beforeEach(() => {
    configureDocumentDeliveryTestApi('contract', 0, 0, false);
    deliveryToastSuccess.mockClear(); deliveryToastError.mockClear();
    Object.assign(rolePermissionsResult.yandexDisk, { canView: true, canCreate: true, viewScope: 'all' });
    vi.useRealTimers();
    authState.user = { id: 7, role: { id: 1 } };
    rolePermissionsResult.contracts.canView = true;
    rolePermissionsResult.contracts.canEdit = false;
    rolePermissionsResult.contracts.canExport = true;
    rolePermissionsResult.acts.canExport = false;
    Object.assign(rolePermissionsResult.cases, { canView: true, canEdit: false });
    rolePermissionsResult.contracts.viewScope = 'all';
    Object.assign(rolePermissionsResult.clients, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.legalEntities, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    Object.assign(rolePermissionsResult.accounts, { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: false });
    Object.assign(rolePermissionsResult.acts, { canView: true, canCreate: false, canEdit: false, canDelete: false, canExport: false });
    Object.assign(rolePermissionsResult.payments, { canView: true, canCreate: false, canEdit: false, canDelete: false });
    vi.mocked(apiService.getContract).mockReset();
    vi.mocked(apiService.getContractRulesSettings).mockReset();
    vi.mocked(apiService.getInvoices).mockReset();
    vi.mocked(apiService.getActs).mockReset();
    vi.mocked(apiService.getPaymentsV2).mockReset();
    vi.mocked(apiService.getClientsV2).mockReset();
    vi.mocked(apiService.getContractTerminationCheck).mockReset();
    vi.mocked(apiService.getContractTerminationWork).mockReset();
    vi.mocked(apiService.calculateContractTerminationWork).mockReset();
    vi.mocked(apiService.createContractTerminationServiceAct).mockReset();
    vi.mocked(apiService.getContractTerminationDebt).mockReset().mockResolvedValue({
      workTotal: 1000, paidTotal: 600, debt: 400, reconciliationBalance: 400, outstanding: 0,
      shortfall: 400, excess: 0, invoices: [], message: 'Проверьте действующие платежи.',
    });
    vi.mocked(apiService.keepContractTerminationDebt).mockReset();
    vi.mocked(apiService.recordContractTerminationWorkDispute).mockReset();
    vi.mocked(apiService.sendContractTerminationWorkDetails).mockReset();
    vi.mocked(apiService.resolveContractTerminationWorkDispute).mockReset();
    rolePermissionsResult.tasks.canView = false;
    vi.mocked(apiService.getContractTerminationReconciliation).mockReset();
    vi.mocked(apiService.getContractTerminationReconciliationVersions).mockReset().mockResolvedValue({ items: [], hasMore: false });
    vi.mocked(apiService.getContractTerminationReconciliationVersionSnapshot).mockReset();
    vi.mocked(apiService.getContractTerminationReconciliationEmailPreview).mockReset();
    vi.mocked(apiService.sendContractTerminationReconciliationEmail).mockReset();
    vi.mocked(apiService.getContractTerminationFinalActEmailPreview).mockReset();
    vi.mocked(apiService.sendContractTerminationFinalActEmail).mockReset();
    vi.mocked(apiService.getContractTerminationFinalActSignature).mockReset().mockResolvedValue({});
    vi.mocked(apiService.getContractTerminationFinalActSignatureCases).mockReset();
    vi.mocked(apiService.recordContractTerminationFinalActSignature).mockReset();
    vi.mocked(apiService.getContractTerminationReconciliationSignatureCases).mockReset();
    vi.mocked(apiService.recordContractTerminationReconciliationSignature).mockReset();
    vi.mocked(apiService.getContractTerminationReconciliationSignature).mockReset();
    vi.mocked(apiService.downloadCaseDocument).mockReset();
    vi.mocked(apiService.saveContractTerminationReconciliationVersion).mockReset();
    vi.mocked(apiService.downloadContractTerminationReconciliationVersion).mockReset();
    vi.mocked(apiService.saveContractTerminationDraft).mockReset();
    vi.mocked(apiService.changeContractTerminationInstallmentSuspension).mockReset();
    vi.mocked(apiService.getContractTerminationSettlementPreview).mockReset();
    vi.mocked(apiService.postContractTerminationReversal).mockReset();
    vi.mocked(apiService.terminateContract).mockReset();
    vi.mocked(apiService.getContractTerminationReconciliationReadiness).mockReset().mockResolvedValue({ versionId: closingVersionId });
    vi.mocked(apiService.getContractTerminationReconciliationSignatureException).mockReset();
    vi.mocked(apiService.approveContractTerminationReconciliationSignatureException).mockReset();
    vi.mocked(apiService.updateContract).mockReset();
    vi.mocked(apiService.downloadContractDocument).mockReset();
    vi.mocked(apiService.prepareDocumentPrint).mockReset().mockResolvedValue(new Blob(['contract print']));
    vi.mocked(apiService.getDocumentImagePrintDefaults).mockReset().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false });
    vi.mocked(apiService.downloadContractTerminationAgreement).mockReset();
    vi.mocked(apiService.downloadContractTerminationPackage).mockReset();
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
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
    });
    vi.mocked(apiService.getActs).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
    });
    vi.mocked(apiService.getPaymentsV2).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
      summary: {
        income: 0,
        expense: 0,
        balance: 0,
        incomeCount: 0,
        expenseCount: 0,
        total: 0,
      },
    });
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
      version: 'no-debt-version',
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

    fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Счета' }));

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

    fireEvent.click(screen.getByRole('button', { name: 'Только в договоре' }));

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
    fireEvent.click(screen.getByRole('menuitem', { name: 'Акты' }));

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
    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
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
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Деньги' })).toBeNull();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getActs).not.toHaveBeenCalled();
    expect(apiService.getPaymentsV2).not.toHaveBeenCalled();
  });

  describe('accounting documents menu', () => {
    it('supports keyboard focus, Escape and outside dismissal without loading a journal', async () => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      const trigger = await screen.findByRole('button', { name: 'Бух. документы' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      const menu = screen.getByRole('menu', { name: 'Бух. документы договора' });
      expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Счета', 'Акты']);
      expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Акты' }));
      fireEvent.keyDown(menu, { key: 'Home' });
      expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Счета' }));
      fireEvent.keyDown(menu, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menu').parentElement!);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(apiService.getInvoices).not.toHaveBeenCalled();
      expect(apiService.getActs).not.toHaveBeenCalled();
      expect(apiService.updateContract).not.toHaveBeenCalled();
    });

    it('opens the contract invoice journal in edit mode without saving or losing the draft', async () => {
      rolePermissionsResult.contracts.canEdit = true;
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать' }));
      fireEvent.change(screen.getByDisplayValue('CTR-77'), { target: { value: 'DRAFT-77' } });
      fireEvent.click(screen.getByRole('button', { name: 'Бух. документы' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Счета' }));

      await waitFor(() => expect(apiService.getInvoices).toHaveBeenCalledWith(expect.objectContaining({ contractId: 77 })));
      expect(screen.getByDisplayValue('DRAFT-77')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Отменить редактирование' })).toBeTruthy();
      expect(screen.queryByRole('menu')).toBeNull();
      expect(apiService.updateContract).not.toHaveBeenCalled();
    });

    it.each(['invoices', 'acts'] as const)('preserves the selected client scope and page when reopening %s', async section => {
      const load = section === 'invoices' ? apiService.getInvoices : apiService.getActs;
      vi.mocked(load).mockResolvedValue({ items: [], total: 30, page: 1, pageSize: 10 });
      const label = section === 'invoices' ? 'Счета' : 'Акты';
      const allClientsLabel = section === 'invoices' ? 'Все счета клиентов' : 'Все акты клиентов';
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      const trigger = await screen.findByRole('button', { name: 'Бух. документы' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: 77, page: 1 })));
      fireEvent.click(screen.getByRole('button', { name: allClientsLabel }));
      await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ clientIds: '10,20', page: 1 })));
      fireEvent.click(screen.getByTestId('pagination-next'));
      await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ clientIds: '10,20', page: 2 })));

      fireEvent.click(screen.getByRole('button', { name: 'Контрагенты' }));
      const callsBeforeOpen = vi.mocked(load).mock.calls.length;
      fireEvent.click(trigger);
      expect(load).toHaveBeenCalledTimes(callsBeforeOpen);
      fireEvent.click(screen.getByRole('menuitem', { name: label }));
      await waitFor(() => expect(load).toHaveBeenCalledTimes(callsBeforeOpen + 1));
      expect(load).toHaveBeenLastCalledWith({ clientIds: '10,20', page: 2, pageSize: 10, sortBy: 'date', sortDir: 'desc' });
    });

    it.each(['invoices', 'acts'] as const)('offers only permitted %s and closes after section rights change', async section => {
      rolePermissionsResult.accounts.canView = section === 'invoices';
      rolePermissionsResult.acts.canView = section === 'acts';
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
      expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([section === 'invoices' ? 'Счета' : 'Акты']);
      rolePermissionsResult.accounts.canView = false;
      rolePermissionsResult.acts.canView = false;
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Бух. документы' })).toBeNull();
      expect(apiService.getInvoices).not.toHaveBeenCalled();
      expect(apiService.getActs).not.toHaveBeenCalled();
    });

    it.each(['contract', 'user', 'role'] as const)('closes the old menu when its %s changes', async change => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Бух. документы' }));
      expect(screen.getByRole('menu')).toBeTruthy();
      if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
      if (change === 'role') authState.user = { id: 7, role: { id: 2 } };
      const nextId = change === 'contract' ? 88 : 77;
      vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: nextId });
      view.rerender(<ContractDetailPage contractId={nextId} onBack={vi.fn()} />);
      expect(screen.queryByRole('menu')).toBeNull();
      await screen.findByDisplayValue('CTR-77');
      expect(screen.getByRole('button', { name: 'Бух. документы' }).getAttribute('aria-expanded')).toBe('false');
      expect(apiService.getInvoices).not.toHaveBeenCalled();
      expect(apiService.getActs).not.toHaveBeenCalled();
    });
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

    expect(screen.getByText('Клиент 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Клиент 1' })).toBeNull();
    expect(onOpenClient).not.toHaveBeenCalled();
  });

  it('disables counterparty selection when clients and legal entities are hidden', async () => {
    Object.assign(rolePermissionsResult.clients, { canView: false });
    Object.assign(rolePermissionsResult.legalEntities, { canView: false });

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

    const addCounterpartyButton = screen.getByRole('button', { name: 'Добавить контрагента' }) as HTMLButtonElement;
    expect(addCounterpartyButton.disabled).toBe(true);
  });

  describe('canonical delivery image defaults', () => {
    it.each(['Мессенджер', 'Э-подпись'])('prepares the contract PDF for %s without overriding saved image choices', async channel => {
      Object.assign(authState.user.role, { name: 'admin' });
      const pdf = configureDocumentDeliveryTestApi('contract', 77, 10);
      vi.mocked(apiService.downloadContractDocument).mockResolvedValueOnce(pdf);
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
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
        await waitFor(() => expect(apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith('contract', 77, pdf, expect.objectContaining({ clientId: 10, signerAccountIds: [7], confirmSnapshotAndSigners: true }), expect.any(AbortSignal)));
        expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      }
      const pdfRequest = channel === 'Э-подпись' ? [77, 'pdf', { signal: expect.any(AbortSignal) }] : [77, 'pdf'];
      expect(apiService.downloadContractDocument).toHaveBeenCalledExactlyOnceWith(...pdfRequest);
    });
  });

  describe('delivery ownership', () => {
    it.each(['Мессенджер', 'Э-подпись'].flatMap(channel => ['document', 'user', 'role', 'scope', 'admin'].map(change => ({ channel, change }))))('closes $channel and discards confirmation after $change', async ({ channel, change }) => {
      Object.assign(authState.user.role, { name: 'admin' });
      vi.mocked(apiService.getContract).mockImplementation(async id => ({ ...contractFixture, id, number: String(id) }));
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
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
      fireEvent.click(await screen.findByRole('button', { name: 'Email' }));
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
      fireEvent.click(await screen.findByRole('button', { name: action.startsWith('email') ? 'Email' : 'Я.Диск' }));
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
      const button = await screen.findByRole('button', { name: 'Я.Диск' });
      expect((button as HTMLButtonElement).disabled).toBe(true); fireEvent.click(button);
      expect(apiService.uploadContractDocumentToYandexDisk).not.toHaveBeenCalled();
    });
    it('sends only the current contract and serializes email with disk delivery', async () => {
      const pending = deferred<string | null>(); dialogPromptMock.mockReturnValueOnce(pending.promise);
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Email' }));
      const disk = screen.getByRole('button', { name: 'Я.Диск' });
      expect((disk as HTMLButtonElement).disabled).toBe(true); fireEvent.click(disk);
      await act(async () => pending.resolve('client@example.test'));
      expect(apiService.sendContractByEmail).toHaveBeenCalledExactlyOnceWith(77, { format: 'pdf', email: 'client@example.test' });
      expect(apiService.uploadContractDocumentToYandexDisk).not.toHaveBeenCalled();
      expect(deliveryToastSuccess).toHaveBeenCalledOnce();
    });
    it('uploads the current contract to disk with permitted access and saved image defaults', async () => {
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Я.Диск' }));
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

    fireEvent.click(await screen.findByRole('button', { name: 'Word' }));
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

    it('downloads the package from the closed contract only once and keeps the standalone agreement available', async () => {
      rolePermissionsResult.acts.canExport = true;
      const bundle = new Blob(['archived documents'], { type: 'application/zip' });
      vi.mocked(apiService.downloadContractTerminationPackage).mockResolvedValue(bundle);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
        const button = await screen.findByRole('button', { name: 'Комплект документов' });
        fireEvent.click(button);
        fireEvent.click(button);
        expect(apiService.downloadContractTerminationPackage).toHaveBeenCalledExactlyOnceWith(77, undefined, undefined);
        await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(bundle));
        expect(click).toHaveBeenCalledOnce();
        expect(apiService.downloadContractTerminationAgreement).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Соглашение PDF' })).toBeTruthy();
      } finally { click.mockRestore(); }
    });

    it('discards an in-flight package if the employee loses permission to export acts', async () => {
      rolePermissionsResult.acts.canExport = true;
      let complete!: (archive: Blob) => void;
      vi.mocked(apiService.downloadContractTerminationPackage).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        const back = vi.fn();
        const view = render(<ContractDetailPage contractId={77} onBack={back} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Комплект документов' }));
        await waitFor(() => expect(apiService.downloadContractTerminationPackage).toHaveBeenCalledOnce());
        rolePermissionsResult.acts.canExport = false;
        view.rerender(<ContractDetailPage contractId={77} onBack={back} />);
        await act(async () => complete(new Blob(['withheld archive'], { type: 'application/zip' })));
        expect(click).not.toHaveBeenCalled();
        expect(deliveryToastSuccess).not.toHaveBeenCalled();
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Комплект документов' }).disabled).toBe(true);
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Соглашение PDF' }).disabled).toBe(false);
      } finally { click.mockRestore(); }
    });

    it.each(['login', 'user', 'scope', 'export', 'back', 'error'] as const)('copy session expansion fences the former termination copy on %s', async change => {
      const session = documentCopyTestSession(); let resolve!: (blob: Blob) => void; let reject!: (error: Error) => void;
      const pending = new Promise<Blob>((yes, no) => { resolve = yes; reject = no; });
      vi.mocked(apiService.downloadContractTerminationAgreement).mockReturnValueOnce(pending);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}); const back = vi.fn();
      try {
        const view = render(<ContractDetailPage contractId={77} onBack={back} />);
        const button = await screen.findByRole('button', { name: 'Соглашение PDF' }); fireEvent.click(button); fireEvent.click(button);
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
        const button = await screen.findByRole('button', { name: 'Соглашение PDF' }); expect((button as HTMLButtonElement).disabled).toBe(true); fireEvent.click(button);
      } else await screen.findByText('Нет доступа к договору.');
      expect(apiService.downloadContractTerminationAgreement).not.toHaveBeenCalled();
    });

    it('copy session expansion keeps a new termination copy locked after the former finally', async () => {
      let first!: (blob: Blob) => void; let second!: (blob: Blob) => void;
      vi.mocked(apiService.getContract).mockImplementation(async id => ({ ...terminated, id, number: String(id) }));
      vi.mocked(apiService.downloadContractTerminationAgreement).mockReturnValueOnce(new Promise(resolve => { first = resolve; })).mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); fireEvent.click(await screen.findByRole('button', { name: 'Соглашение PDF' }));
        view.rerender(<ContractDetailPage contractId={78} onBack={vi.fn()} />); const button = await screen.findByRole('button', { name: 'Соглашение PDF' }); fireEvent.click(button);
        expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledTimes(2);
        await act(async () => first(new Blob(['old agreement']))); expect((button as HTMLButtonElement).disabled).toBe(true); expect(click).not.toHaveBeenCalled();
        await act(async () => second(new Blob(['current agreement']))); expect(click).toHaveBeenCalledOnce(); expect(deliveryToastSuccess).toHaveBeenCalledOnce();
        expect(click.mock.contexts[0]).toHaveProperty('download', 'contract-termination-78.pdf');
      } finally { click.mockRestore(); }
    });

    it('copy session expansion downloads the current termination PDF with permitted access', async () => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ContractDetailPage contractId={77} onBack={vi.fn()} />); fireEvent.click(await screen.findByRole('button', { name: 'Соглашение PDF' }));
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
    const ready = async () => screen.findByRole('button', { name: 'Word' });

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
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
    });

    it('hides cached data on revocation and requires a fresh load after view is restored', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByDisplayValue('CTR-77');
      rolePermissionsResult.contracts.canView = false;
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.getByRole('alert').textContent).toContain('Нет доступа к договору.');
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      expect(apiService.getContract).toHaveBeenCalledTimes(1);
      const fresh = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(fresh.promise);
      rolePermissionsResult.contracts.canView = true;
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      await act(async () => { fresh.resolve({ ...contractFixture, number: 'FRESH-77' }); await fresh.promise; });
      expect(await screen.findByDisplayValue('FRESH-77')).toBeTruthy();
    });

    it('hides old data across visibility changes and ignores a late response from the previous scope', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByDisplayValue('CTR-77');
      const own = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(own.promise);
      rolePermissionsResult.contracts.viewScope = 'own';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      const all = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(all.promise);
      rolePermissionsResult.contracts.viewScope = 'all';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      await act(async () => { own.resolve({ ...contractFixture, number: 'HIDDEN-LATE' }); await own.promise; });
      expect(screen.queryByDisplayValue('HIDDEN-LATE')).toBeNull();
      await act(async () => { all.resolve({ ...contractFixture, number: 'CURRENT-ALL' }); await all.promise; });
      expect(await screen.findByDisplayValue('CURRENT-ALL')).toBeTruthy();
      expect(apiService.getContract).toHaveBeenCalledTimes(3);
    });

    it.each(['user', 'role'] as const)('hides cached data before reloading for a changed %s', async change => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByDisplayValue('CTR-77');
      const fresh = deferred(); vi.mocked(apiService.getContract).mockReturnValueOnce(fresh.promise);
      authState.user = change === 'user' ? { id: 8, role: { id: 1 } } : { id: 7, role: { id: 2 } };
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      await act(async () => { fresh.resolve({ ...contractFixture, number: 'CURRENT-USER' }); await fresh.promise; });
      expect(await screen.findByDisplayValue('CURRENT-USER')).toBeTruthy();
      expect(apiService.getContract).toHaveBeenCalledTimes(2);
    });

    it('does not display a response belonging to a different contract ID', async () => {
      vi.mocked(apiService.getContract).mockResolvedValue({ ...contractFixture, id: 78, number: 'FOREIGN-78' });
      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Договор недоступен.');
      expect(screen.queryByDisplayValue('FOREIGN-78')).toBeNull();
    });

    it('shows a failed scope reload without restoring cached contract data', async () => {
      const view = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      await screen.findByDisplayValue('CTR-77');
      vi.mocked(apiService.getContract).mockRejectedValueOnce(new Error('Нет доступа к этому договору.'));
      rolePermissionsResult.contracts.viewScope = 'own';
      view.rerender(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа к этому договору.');
      expect(screen.queryByDisplayValue('CTR-77')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Word' })).toBeNull();
    });
  });

  it('offers a termination agreement document for terminated contracts', async () => {
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture,
      status: 'Terminated',
      terminationDate: '2026-05-22',
      terminationTerms: 'Расторгнуть по соглашению сторон',
    } as Contract);

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Соглашение PDF' }));

    await waitFor(() => {
      expect(apiService.downloadContractTerminationAgreement).toHaveBeenCalledWith(77, 'pdf');
    });
  });

  const evidenceDocument = {
    id: 171, clientCaseId: 55, documentKey: 'manual:termination', version: 3,
    documentType: 'Письменное подтверждение расторжения', status: 'Получен', originalFileName: 'agreement.pdf',
    contentType: 'application/pdf', sizeBytes: 127, uploadedByName: 'CRM',
    uploadedAt: '2026-05-21T12:00:00Z', isLatestVersion: true,
  };
  const evidence = { id: 171, caseId: 55, caseTitle: 'Подтверждение сторон', fileName: 'agreement.pdf', version: 3 };
  const closingVersionId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const closingDraft = {
    id: 'closing-draft', version: 'closing-draft-v1', step: 'Conditions' as const,
    terminationDate: '2026-05-22', needsReview: false, updatedAtUtc: '2026-05-21T12:00:00Z',
  };

  it('reviews recorded work with a server-confirmed price before storing the calculation', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.tasks.canView = true;
    const draft = { ...closingDraft, terms: 'Проверить стоимость работ' };
    const check = { hasUnpaidInvoices: false, version: 'reviewed-invoices', draft };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    const source = {
      date: draft.terminationDate, version: 'source-version', paidTotal: 600, needsReview: false,
      tasks: [{ id: 801, title: 'Подготовка документов', status: 'done', canInclude: true, workSeconds: 4500, hasCompleteTime: true }],
      tariffs: [{ id: 77, name: 'Подготовка документов по часам', unit: 'час', price: 800 }],
    };
    vi.mocked(apiService.getContractTerminationWork).mockResolvedValue(source);
    const result = { workTotal: 1000, paidTotal: 600, difference: 400, settlement: 'debt' as const, mode: 'all' as const,
      lines: [{ taskId: 801, description: 'Подготовка документов', unit: 'час', quantity: 1.25, rate: 800, amount: 1000, workSeconds: 4500 }] };
    const calculate = vi.mocked(apiService.calculateContractTerminationWork);
    calculate.mockResolvedValueOnce({ result, resultVersion: 'calculated-version' }).mockImplementationOnce(async () => {
      const saved = { ...result, confirmedAtUtc: '2026-05-21T10:00:00Z' };
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ ...check, draft: { ...draft, version: 'work-saved-v2' } });
      vi.mocked(apiService.getContractTerminationWork).mockResolvedValue({ ...source, saved,
        serviceAct: { state: 'available', message: 'Можно подготовить черновик.', invoiceNumber: '1988', version: 'act-preview-version' } });
      return { result: saved, resultVersion: '', draftVersion: 'work-saved-v2' };
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать фактически оказанные услуги' }));
    fireEvent.click(await form.findByRole('button', { name: 'Выбрать тариф' }));
    fireEvent.change(form.getByLabelText('Тариф из прайса'), { target: { value: '77' } });
    fireEvent.click(form.getByRole('button', { name: 'Рассчитать стоимость работ' }));
    expect(await form.findByText(/Долг клиента/)).toBeTruthy();
    const request = {
      draftId: draft.id, draftVersion: draft.version, version: source.version, mode: 'all', decisionNote: '',
      lines: [{ taskId: 801, description: undefined, unit: 'час', rate: 800, quantity: 1, useRecordedTime: true, serviceId: 77 }],
    };
    expect(calculate).toHaveBeenNthCalledWith(1, 77, request, expect.any(AbortSignal));
    fireEvent.click(form.getByRole('button', { name: 'Подтвердить расчёт' }));
    expect(await form.findByText('Расчёт подтверждён')).toBeTruthy();
    expect(calculate).toHaveBeenNthCalledWith(2, 77, { ...request, resultVersion: 'calculated-version' }, expect.any(AbortSignal));
    expect(apiService.getContractTerminationWork).toHaveBeenCalledWith(77, draft.id, 'work-saved-v2', expect.any(AbortSignal));
    const createAct = vi.mocked(apiService.createContractTerminationServiceAct);
    createAct.mockResolvedValue({ state: 'draft', actId: 255, number: '31', message: 'Черновик акта готов.' });
    expect(form.getByText('Акт будет связан со счётом №1988.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Подготовить акт оказанных услуг' }));
    expect(createAct).toHaveBeenCalledWith(77, draft.id, 'work-saved-v2', 'act-preview-version', expect.any(AbortSignal));
    expect((await form.findByRole('link', { name: 'Открыть акт №31' })).getAttribute('href')).toBe('/acts/255');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('keeps a work dispute in the draft until the approved letter and client proof are recorded', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.tasks.canView = true;
    const draft = { ...closingDraft, terms: 'Согласовать условия' };
    const check = { hasUnpaidInvoices: false, version: 'reviewed-invoices', draft };
    const work: ContractTerminationWorkReview = {
      date: draft.terminationDate, version: 'work-v1', paidTotal: 0, needsReview: false, tasks: [], tariffs: [],
      saved: { workTotal: 240, paidTotal: 0, difference: 240, settlement: 'debt', mode: 'selected',
        confirmedAtUtc: '2026-05-21T10:00:00Z',
        lines: [{ description: 'Подготовка документов', unit: 'шт', rate: 240, quantity: 1, amount: 240 }] },
    };
    const opened: ContractTerminationWorkDispute = {
      id: 'work-disputed', action: 'details', details: 'Оспаривается этап', caseId: 55, caseTitle: evidence.caseTitle,
      openedAtUtc: '2026-05-21T11:00:00Z', taskId: 228,
      letter: { recipient: 'client@example.test', subject: 'Детализация', body: 'Подготовка документов', version: 'reviewed-letter' },
    };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    vi.mocked(apiService.getContractTerminationWork).mockResolvedValue(work);
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([evidenceDocument]);
    vi.mocked(apiService.recordContractTerminationWorkDispute).mockImplementationOnce(async () => {
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
        ...check, draft: { ...draft, version: 'paused-v2', step: 'WorkDispute' },
      });
      vi.mocked(apiService.getContractTerminationWork).mockResolvedValue({ ...work, dispute: opened });
      return { draftVersion: 'paused-v2', dispute: opened };
    });
    vi.mocked(apiService.sendContractTerminationWorkDetails).mockResolvedValue({
      draftVersion: 'paused-v2', dispute: { ...opened, letter: null, deliveryState: 'Sent' },
    });
    vi.mocked(apiService.resolveContractTerminationWorkDispute).mockImplementationOnce(async () => {
      const resolved = { ...opened, letter: null, resolvedAtUtc: '2026-05-21T13:00:00Z',
        resolutionNote: 'Этап согласован', evidence };
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ ...check, draft: { ...draft, version: 'resolved-v3' } });
      vi.mocked(apiService.getContractTerminationWork).mockResolvedValue({ ...work, dispute: resolved });
      return { draftVersion: 'resolved-v3', dispute: resolved };
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать фактически оказанные услуги' }));
    fireEvent.click(await form.findByRole('button', { name: 'Клиент оспаривает объём работ' }));
    fireEvent.change(form.getByLabelText('Какие работы оспаривает клиент'), { target: { value: 'Оспаривается этап' } });
    fireEvent.click(form.getByRole('button', { name: 'Выбрать дело для спора' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.click(form.getByRole('button', { name: 'Использовать выбранное дело' }));
    fireEvent.click(form.getByRole('button', { name: 'Зафиксировать спор' }));
    expect(await form.findByText('Расторжение приостановлено до урегулирования спора.')).toBeTruthy();
    expect(apiService.recordContractTerminationWorkDispute).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: draft.version, caseId: 55, action: 'details', details: 'Оспаривается этап',
    }, expect.any(AbortSignal));
    expect(apiService.sendContractTerminationWorkDetails).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Посмотреть письмо клиенту' }));
    expect(form.getByText('Получатель client@example.test')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Отправить детализацию клиенту' }));
    expect(await form.findByText(/Письмо с детализацией отправлено/)).toBeTruthy();
    expect(apiService.sendContractTerminationWorkDetails).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: 'paused-v2', caseId: 55, disputeId: opened.id, version: 'reviewed-letter',
    }, expect.any(AbortSignal));
    fireEvent.click(form.getByRole('button', { name: 'Зафиксировать решение' }));
    fireEvent.change(form.getByLabelText('Что согласовали с клиентом'), { target: { value: 'Этап согласован' } });
    fireEvent.click(form.getByRole('button', { name: 'Выбрать подтверждение клиента' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
    fireEvent.click(form.getByLabelText('Клиент согласовал актуальный расчёт'));
    fireEvent.click(form.getByRole('button', { name: 'Возобновить расторжение' }));
    expect(await form.findByText('Спор урегулирован')).toBeTruthy();
    expect(apiService.resolveContractTerminationWorkDispute).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: 'paused-v2', disputeId: opened.id, documentId: 171, documentVersion: 3,
      note: 'Этап согласован', confirmed: true,
    }, expect.any(AbortSignal));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('issues a remainder invoice for the confirmed act before choosing to keep the receivables', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.tasks.canView = true;
    const draft = { ...closingDraft, terms: 'Сохранить действующие сроки оплаты' };
    const check = { hasUnpaidInvoices: true, version: 'reviewed-invoices', draft };
    const work: ContractTerminationWorkReview = {
      date: draft.terminationDate, version: 'work-v1', paidTotal: 40000, needsReview: false, tasks: [], tariffs: [],
      saved: { workTotal: 100000, paidTotal: 40000, difference: 60000, settlement: 'debt', mode: 'selected',
        confirmedAtUtc: '2026-05-21T10:00:00Z', lines: [{ description: 'Работы', unit: 'шт', rate: 100000, quantity: 1, amount: 100000 }] },
    };
    const candidate: ContractTerminationDebt = {
      workTotal: 100000, paidTotal: 40000, debt: 60000, reconciliationBalance: 60000, outstanding: 60000,
      shortfall: 0, excess: 0, reconciliationVersionId: closingVersionId, version: 'debt-preview',
      invoices: [{ paymentId: 94, number: '1988', paidAmount: 40000, outstandingAmount: 60000, dueDate: '2026-06-05',
        installments: [{ paymentId: 95, dueDate: '2026-06-05', amount: 60000, paidAmount: 0, outstandingAmount: 60000, status: 'Pending' }] }],
      message: 'Действующие счета и взносы покрывают подтверждённый остаток долга.',
    };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    vi.mocked(apiService.getContractTerminationWork).mockResolvedValue(work);
    const readDebt = vi.mocked(apiService.getContractTerminationDebt);
    const receipt = { paymentId: 98, number: 'Раст-77', basisActId: 107, amount: 50000, dueDate: '2026-06-08' };
    const prepare = vi.mocked(apiService.createContractTerminationRemainderInvoice);
    prepare.mockReset().mockResolvedValue(receipt);
    readDebt.mockResolvedValueOnce({ ...candidate, outstanding: 10000, shortfall: 50000, invoices: [], version: null,
      remainderOffer: { basisActId: 107, basisActNumber: 'Акт 12', amount: 50000, issueDate: '2026-05-25', version: 'remainder-preview' },
      message: 'Действующих платежей не хватает для покрытия долга.' })
      .mockResolvedValueOnce({ ...candidate, remainderInvoice: receipt });
    vi.mocked(apiService.keepContractTerminationDebt).mockImplementationOnce(async () => {
      const kept = { ...candidate, version: null, confirmedAtUtc: '2026-05-21T12:00:00Z', draftVersion: 'debt-v2',
        message: 'Действующие суммы оставлены к оплате по указанным срокам.' };
      readDebt.mockResolvedValue(kept);
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ ...check, draft: { ...draft, version: 'debt-v2' } });
      return kept;
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать фактически оказанные услуги' }));
    expect(await form.findByText(/Действующими платежами не покрыто/)).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Оставить действующие платежи к оплате' })).toBeNull();
    const issue = form.getByRole('button', { name: /Создать счёт на/ });
    expect((issue as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Срок оплаты'), { target: { value: '2026-05-24' } });
    expect((issue as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Срок оплаты'), { target: { value: receipt.dueDate } });
    fireEvent.click(issue);
    expect((await form.findByRole('link', { name: 'Счёт на остаток №Раст-77' })).getAttribute('href')).toBe('/invoices/98');
    expect(prepare).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: draft.version, reconciliationVersionId: closingVersionId,
      signatureExceptionId: undefined, version: 'remainder-preview', dueDate: receipt.dueDate,
    }, expect.any(AbortSignal));
    const keep = await form.findByRole('button', { name: 'Оставить действующие платежи к оплате' });
    fireEvent.click(form.getByText('Счета и взносы к оплате'));
    expect(form.getByRole('link', { name: 'Счёт №1988' }).getAttribute('href')).toBe('/invoices/94');
    fireEvent.click(keep);
    expect(await form.findByText('Действующие суммы оставлены к оплате по указанным срокам.')).toBeTruthy();
    expect(apiService.keepContractTerminationDebt).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: draft.version, reconciliationVersionId: closingVersionId,
      signatureExceptionId: undefined, version: 'debt-preview',
    }, expect.any(AbortSignal));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('replaces original unpaid installments with one payment after entering the new due date', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.tasks.canView = true;
    rolePermissionsResult.accounts.canView = true;
    const draft = { ...closingDraft, terms: 'Заменить график одним платежом', financialTerms: 'Оплатить долг', confirmation: evidence };
    const schedule = (id: number, dueDate: string, amount: number) => ({
      paymentId: id, dueDate, amount, paidAmount: 0, outstandingAmount: amount, status: 'Pending' as const,
    });
    const invoice = {
      paymentId: 94, number: '1988', date: '2026-05-01', amount: 120000, paidAmount: 40000, status: 'Pending' as const,
      outstandingAmount: 80000, needsVerification: false,
      installments: [schedule(97, '2026-06-01', 40000), schedule(98, '2026-07-01', 40000)],
    };
    const check = { hasUnpaidInvoices: true, version: 'reviewed-invoices', draft, invoices: [invoice] };
    let resumeCheck!: () => void;
    const waiting = new Promise<void>(resolve => { resumeCheck = resolve; });
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    vi.mocked(apiService.getContractTerminationWork).mockResolvedValue({
      date: draft.terminationDate, version: 'work-v1', paidTotal: 40000, needsReview: false, tasks: [], tariffs: [],
      saved: { workTotal: 100000, paidTotal: 40000, difference: 60000, settlement: 'debt', mode: 'selected',
        confirmedAtUtc: '2026-05-21T10:00:00Z', lines: [{ description: 'Работы', unit: 'шт', rate: 100000, quantity: 1, amount: 100000 }] },
    });
    const candidate: ContractTerminationDebt = {
      workTotal: 100000, paidTotal: 40000, debt: 60000, reconciliationBalance: 60000, outstanding: 80000,
      shortfall: 0, excess: 20000, reconciliationVersionId: closingVersionId, invoices: [],
      scheduleOffer: { invoicePaymentId: 94, number: '1988', amount: 60000, oldOutstanding: 80000,
        unpaidCount: 2, earliestDueDate: '2026-05-25', version: 'schedule-v1' },
      message: 'Оставшиеся платежи превышают подтверждённый долг.',
    };
    const getDebt = vi.mocked(apiService.getContractTerminationDebt);
    getDebt.mockResolvedValue(candidate);
    const replace = vi.mocked(apiService.replaceContractTerminationSchedule);
    replace.mockReset().mockImplementationOnce(async () => {
      const receipt = { paymentId: 101, invoicePaymentId: 94, amount: 60000, dueDate: '2026-05-27',
        retiredPaymentIds: [97, 98], draftVersion: 'debt-v3' };
      getDebt.mockResolvedValue({ ...candidate, outstanding: 60000, excess: 0, scheduleOffer: null,
        scheduleReplacement: receipt, confirmedAtUtc: '2026-05-25T12:00:00Z', message: 'Новый платёж сохранён.' });
      vi.mocked(apiService.getContractTerminationReconciliationReadiness).mockResolvedValue({
        versionId: closingVersionId, installmentDebtConfirmed: true,
      });
      vi.mocked(apiService.getContractTerminationCheck).mockImplementationOnce(async () => {
        await waiting;
        return { ...check, version: 'replaced-invoices', draft: { ...draft, version: receipt.draftVersion },
          invoices: [{ ...invoice, amount: 100000, outstandingAmount: 60000, installments: [schedule(101, receipt.dueDate, 60000)] }] };
      });
      return receipt;
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать фактически оказанные услуги' }));
    const button = await form.findByRole('button', { name: 'Заменить график одним платежом' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Срок нового платежа'), { target: { value: '2026-05-24' } });
    expect(button.disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Срок нового платежа'), { target: { value: '2026-05-27' } });
    fireEvent.click(button);
    expect((await form.findByRole('link', { name: 'Новый график по счёту' })).getAttribute('href')).toBe('/invoices/94');
    expect(replace).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: draft.version, reconciliationVersionId: closingVersionId,
      signatureExceptionId: undefined, version: 'schedule-v1', dueDate: '2026-05-27',
    }, expect.any(AbortSignal));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    const finish = form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' });
    expect(finish.disabled).toBe(true);
    await act(async () => resumeCheck());
    await waitFor(() => expect(finish.disabled).toBe(false));
    vi.mocked(apiService.terminateContract).mockResolvedValueOnce({ ...contractFixture, status: 'Terminated' } as Contract);
    fireEvent.click(finish);
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledWith(77, draft.terminationDate,
      draft.terms, null, draft.financialTerms, 'replaced-invoices', { ...draft, version: 'debt-v3' }, evidence.id, closingVersionId));
  });

  it.each(['refund', 'balance', 'offset', 'split-balance', 'split-offset'] as const)(
    'prepares overpayment disposition %s with its required case document', async mode => {
    const splitMode = mode === 'split-balance' || mode === 'split-offset';
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.tasks.canView = true;
    const draft = { ...closingDraft, terms: 'Клиенту вернуть переплату' };
    const check = { hasUnpaidInvoices: false, version: 'verified-refund', draft };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    vi.mocked(apiService.getContractTerminationWork).mockResolvedValue({
      date: draft.terminationDate, version: 'work-v1', paidTotal: 100000, needsReview: false, tasks: [], tariffs: [],
      saved: { workTotal: 70000, paidTotal: 100000, difference: -30000, settlement: 'overpayment', mode: 'selected',
        confirmedAtUtc: '2026-05-21T10:00:00Z', lines: [{ description: 'Работы', unit: 'шт', rate: 70000, quantity: 1, amount: 70000 }] },
    });
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([evidenceDocument]);
    const read = vi.mocked(apiService.getContractTerminationRefund);
    read.mockReset().mockResolvedValue({
      message: 'Назначьте бухгалтера',
      offer: { amount: 30000, reconciliationVersionId: closingVersionId, earliestDueDate: '2026-05-25',
        bankAccounts: [{ id: 71, name: 'Счёт компании' }], accountants: [{ id: 46, name: 'Бухгалтер' }], version: 'refund-v1',
        offsetTargets: [{ contractId: 93, contractNumber: 'Д-93', invoicePaymentId: 92, invoiceNumber: 'С-92', outstanding: 20000 }] },
    });
    const request = vi.mocked(apiService.requestContractTerminationRefund);
    request.mockReset().mockImplementationOnce(async () => {
      const receipt = { taskId: 240, amount: splitMode ? 12345.67 : 30000, purpose: 'Возврат переплаты', recipientAccountTail: '0022',
        ...(splitMode ? { remainderAmount: 17654.33, remainderPosted: false, remainderIsOffset: mode === 'split-offset' } : {}),
        detailsDocumentId: 171, detailsCaseId: 55, dueAtUtc: '2026-06-10T12:00:00Z', draftVersion: 'refund-v2' };
      read.mockResolvedValue({ message: 'Бухгалтеру назначена задача.', receipt });
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ ...check, draft: { ...draft, version: 'refund-v2' } });
      return receipt;
    });
    const readCredit = vi.mocked(apiService.getContractTerminationBalanceCredit);
    readCredit.mockReset().mockResolvedValue({
      message: 'Приложите письменное согласие',
      offer: { amount: 30000, reconciliationVersionId: closingVersionId,
        accountants: [{ id: 46, name: 'Бухгалтер' }], version: 'balance-v1',
        offsetTargets: [{ contractId: 93, contractNumber: 'Д-93', invoicePaymentId: 92, invoiceNumber: 'С-92', outstanding: 50000 }] },
    });
    const prepareCredit = vi.mocked(apiService.prepareContractTerminationBalanceCredit);
    prepareCredit.mockReset().mockImplementationOnce(async () => {
      const receipt = { amount: 30000, assigneeId: 46, consent: evidence, draftVersion: 'balance-v2' };
      readCredit.mockResolvedValue({ message: 'Выбрано зачисление при закрытии договора.', receipt });
      vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ ...check, draft: { ...draft, version: 'balance-v2' } });
      return receipt;
    });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать фактически оказанные услуги' }));
    if (mode === 'balance' || mode === 'offset') {
      const offset = mode === 'offset';
      fireEvent.click(await form.findByRole('button', { name: offset ? 'Зачесть по другому договору' : 'Зачислить на баланс клиента' }));
      const save = await form.findByRole('button', {
        name: offset ? 'Сохранить зачёт при закрытии договора' : 'Сохранить зачисление при закрытии договора',
      }) as HTMLButtonElement;
      if (offset) {
        fireEvent.change(form.getByLabelText('Номер договора или счёта'), { target: { value: 'С-92' } });
        fireEvent.click(form.getByRole('button', { name: 'Найти договор или счёт' }));
        await waitFor(() => expect(readCredit).toHaveBeenCalledWith(77, expect.any(AbortSignal), 'С-92'));
      }
      fireEvent.change(form.getByLabelText('Ответственный за итоговый акт'), { target: { value: '46' } });
      expect(save.disabled).toBe(true);
      fireEvent.click(form.getByRole('button', { name: 'Выбрать письменное согласие клиента' }));
      fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
      fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
      fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
      expect(save.disabled).toBe(true);
      const consent = form.getByRole('checkbox', {
        name: offset ? 'Клиент письменно согласовал зачёт этой суммы по выбранному договору'
          : 'Клиент письменно согласовал зачисление этой суммы на баланс',
      });
      if (offset) {
        expect((consent as HTMLInputElement).disabled).toBe(true);
        fireEvent.change(form.getByLabelText('Счёт по другому договору'), { target: { value: '92' } });
      }
      fireEvent.click(consent);
      fireEvent.click(save);
      expect(await form.findByText('Выбрано зачисление при закрытии договора.')).toBeTruthy();
      expect(prepareCredit).toHaveBeenCalledWith(77, {
        draftId: draft.id, draftVersion: draft.version, reconciliationVersionId: closingVersionId,
        signatureExceptionId: undefined, version: 'balance-v1', assigneeId: 46,
        consentDocumentId: 171, consentDocumentVersion: 3, confirmedConsent: true,
        ...(offset ? { targetContractId: 93, targetInvoicePaymentId: 92 } : {}),
      }, expect.any(AbortSignal));
      expect(apiService.terminateContract).not.toHaveBeenCalled();
      return;
    }
    if (splitMode) fireEvent.click(await form.findByRole('button', { name: 'Вернуть часть переплаты' }));
    const submit = await form.findByRole('button', {
      name: splitMode ? 'Сохранить разделение переплаты' : 'Назначить возврат бухгалтеру',
    }) as HTMLButtonElement;
    fireEvent.change(form.getByLabelText('Счёт компании для списания'), { target: { value: '71' } });
    fireEvent.change(form.getByLabelText('Ответственный бухгалтер'), { target: { value: '46' } });
    fireEvent.change(form.getByLabelText('Получатель по документу'), { target: { value: 'Синтетический клиент' } });
    fireEvent.change(form.getByLabelText('Расчётный счёт получателя'), { target: { value: '40817810000000000022' } });
    expect(submit.disabled).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'Выбрать документ с реквизитами' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
    if (splitMode) {
      fireEvent.change(form.getByLabelText('Сумма возврата'), { target: { value: '30 000' } });
      expect(submit.disabled).toBe(true);
      fireEvent.change(form.getByLabelText('Сумма возврата'), { target: { value: '12 345,67' } });
      expect(submit.disabled).toBe(true);
      if (mode === 'split-offset') {
        fireEvent.change(form.getByLabelText('Что сделать с остатком'), { target: { value: 'offset' } });
        fireEvent.change(form.getByLabelText('Номер договора или счёта'), { target: { value: 'С-92' } });
        fireEvent.click(form.getByRole('button', { name: 'Найти договор или счёт' }));
        await waitFor(() => expect(read).toHaveBeenCalledWith(77, expect.any(AbortSignal), { splitRefundAmount: 12345.67, targetSearch: 'С-92' }));
        await form.findByRole('option', { name: /Договор № Д-93/ });
        fireEvent.change(form.getByLabelText('Счёт по другому договору'), { target: { value: '92' } });
      }
      fireEvent.click(form.getByRole('button', { name: 'Выбрать письменное согласие на остаток' }));
      fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
      fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
      fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
      expect(submit.disabled).toBe(true);
      fireEvent.click(form.getByRole('checkbox', { name: 'Клиент письменно согласовал выбранное распоряжение остатком' }));
      expect(submit.disabled).toBe(false);
    }
    fireEvent.click(submit);
    expect((await form.findByRole('link', { name: 'Задача возврата №240' })).getAttribute('href')).toBe('/tasks/240');
    expect(request).toHaveBeenCalledWith(77, {
      draftId: draft.id, draftVersion: draft.version, reconciliationVersionId: closingVersionId,
      signatureExceptionId: undefined, version: 'refund-v1', moneyAccountId: 71, assigneeId: 46,
      detailsDocumentId: 171, detailsDocumentVersion: 3, recipientName: 'Синтетический клиент',
      recipientAccount: '40817810000000000022', dueDate: undefined,
      ...(splitMode ? { split: {
        refundAmount: 12345.67, consentDocumentId: 171, consentDocumentVersion: 3, confirmedConsent: true,
        ...(mode === 'split-offset' ? { targetContractId: 93, targetInvoicePaymentId: 92 } : {}),
      } } : {}),
    }, expect.any(AbortSignal));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it.each(['refund', 'balance', 'awaiting-bank', 'no-export'] as const)(
    'requires explicit confirmation from a permitted employee to email the final act (%s)', async scenario => {
      rolePermissionsResult.contracts.canEdit = true;
      rolePermissionsResult.accounts.canExport = true;
      rolePermissionsResult.acts.canExport = scenario !== 'no-export';
      const isBalance = scenario === 'balance';
      vi.mocked(apiService.getContract).mockResolvedValue({
        ...contractFixture, status: 'Terminated', terminationDate: '2026-05-21',
        hasTerminationRefund: !isBalance, hasTerminationBalanceCredit: isBalance,
      });
      vi.mocked(apiService.getContractTerminationRefund).mockResolvedValue({
        message: 'Возврат по договору.',
        receipt: { taskId: 240, amount: 30000, purpose: 'Возврат переплаты', recipientAccountTail: '0022',
          detailsDocumentId: 171, detailsCaseId: 55, dueAtUtc: '2026-06-10T12:00:00Z',
          debitOperationId: scenario === 'awaiting-bank' ? null : 201,
          finalBalance: scenario === 'awaiting-bank' ? null : 0 },
      });
      vi.mocked(apiService.getContractTerminationBalanceCredit).mockResolvedValue({
        message: 'Переплата зачислена.', receipt: { amount: 30000, assigneeId: 46, balanceTransactionId: 60, draftVersion: 'closed' },
      });
      const recipient = 'final@example.test';
      vi.mocked(apiService.getContractTerminationFinalActEmailPreview).mockResolvedValue({
        periodFrom: '2026-04-10', periodTo: '2026-05-30', recipient, confirmation: 'confirmation-token',
      });
      const send = vi.mocked(apiService.sendContractTerminationFinalActEmail);
      send.mockResolvedValue({ state: 'Sent', recipient, requestedAtUtc: '2026-05-30T12:00:00Z' });

      render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: isBalance ? 'Состояние переплаты' : 'Состояние возврата' }));
      await screen.findByText(isBalance ? 'Переплата зачислена.' : 'Возврат по договору.');
      const name = 'Отправить итоговый акт по email';
      if (scenario === 'no-export' || scenario === 'awaiting-bank') {
        expect(screen.queryByRole('button', { name })).toBeNull();
        expect(apiService.getContractTerminationFinalActEmailPreview).not.toHaveBeenCalled();
        return;
      }
      fireEvent.click(await screen.findByRole('button', { name }));
      expect(await screen.findByText(/Отправить итоговый акт.*final@example.test/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
      expect(send).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name }));
      fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить отправку' }));
      expect(await screen.findByText(/Письмо принято почтовым сервером/)).toBeTruthy();
      expect(send).toHaveBeenCalledExactlyOnceWith(77, 'confirmation-token', expect.any(String), expect.any(AbortSignal));
      expect(screen.queryByRole('button', { name })).toBeNull();
    },
  );

  it('registers an existing bank order without showing the refund as paid', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-05-21', hasTerminationRefund: true,
    });
    const order = { taskId: 241, dueAtUtc: '2026-05-27T12:00:00Z', canRecord: true };
    vi.mocked(apiService.getContractTerminationRefund).mockResolvedValue({
      message: 'Ожидаем списание по выписке.',
      receipt: { taskId: 240, amount: 30000, purpose: 'Возврат переплаты', recipientAccountTail: '0022',
        detailsDocumentId: 171, detailsCaseId: 55, dueAtUtc: '2026-06-10T12:00:00Z', paymentOrder: order },
    });
    const save = vi.mocked(apiService.recordContractTerminationRefundOrder);
    save.mockResolvedValue({ ...order, number: '00127', orderDate: '2026-05-26', canRecord: false });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Состояние возврата' }));
    expect((await screen.findByRole('link', { name: 'Задача на подготовку поручения №241' })).getAttribute('href')).toBe('/tasks/241');
    const submit = screen.getByRole('button', { name: 'Зарегистрировать поручение' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Номер поручения'), { target: { value: '00127' } });
    fireEvent.change(screen.getByLabelText('Дата поручения'), { target: { value: '2026-05-26' } });
    fireEvent.click(submit);
    expect(save).toHaveBeenCalledExactlyOnceWith(77,
      { taskId: 241, number: '00127', orderDate: '2026-05-26' }, expect.any(AbortSignal));
    expect(await screen.findByText('Поручение №00127 от 26.05.2026 зарегистрировано.')).toBeTruthy();
    expect(screen.getByText('Ожидаем списание по выписке.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Скачать итоговый акт сверки' })).toBeNull();
  });

  it('records a signed final act only after choosing a matching file and confirming the signature', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.cases.canEdit = true;
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-05-21', hasTerminationBalanceCredit: true,
    });
    vi.mocked(apiService.getContractTerminationBalanceCredit).mockResolvedValue({
      message: 'Переплата зачислена.', receipt: { amount: 30000, assigneeId: 46, balanceTransactionId: 60, draftVersion: 'closed' },
    });
    const signedEvidence = { ...evidence, fileName: 'signed-final.pdf' };
    vi.mocked(apiService.getContractTerminationFinalActSignature).mockResolvedValue({
      reviewVersion: 'final-review', periodFrom: '2026-04-10', periodTo: '2026-05-30',
    });
    vi.mocked(apiService.getContractTerminationFinalActSignatureCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([{ ...evidenceDocument, originalFileName: signedEvidence.fileName }]);
    const record = vi.mocked(apiService.recordContractTerminationFinalActSignature);
    record.mockResolvedValue({
      signedAtUtc: '2026-05-30T12:00:00Z', document: signedEvidence, managerAssigned: true, reviewTaskId: 509,
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Состояние переплаты' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Приложить подписанный итоговый акт' }));
    expect(apiService.getContractTerminationFinalActSignatureCases).toHaveBeenCalledWith(77, 'final-review', '', 1, expect.any(AbortSignal));
    fireEvent.change(await screen.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await screen.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(screen.getByRole('button', { name: 'Приложить выбранный документ' }));
    const save = screen.getByRole('button', { name: 'Сохранить подписанный экземпляр' });
    expect(save).toHaveProperty('disabled', true);
    expect(record).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /клиент подписал эту версию акта/ }));
    fireEvent.click(save);
    expect(record).toHaveBeenCalledWith(77, 'final-review', expect.objectContaining({ caseId: 55, id: 171, version: 3 }));
    expect(await screen.findByText(/Подписанный итоговый акт приложен/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Задача руководителю по итоговому акту' }).getAttribute('href')).toBe('/tasks/509');
    expect(screen.getByRole('button', { name: 'Скачать подписанный итоговый акт' })).toBeTruthy();
  });

  it('shows signed evidence to a reader without enabling recording or sending', async () => {
    vi.mocked(apiService.getContract).mockResolvedValue({
      ...contractFixture, status: 'Terminated', terminationDate: '2026-05-21', hasTerminationRefund: true,
    });
    vi.mocked(apiService.getContractTerminationFinalActSignature).mockResolvedValue({
      signedAtUtc: '2026-05-30T12:00:00Z', document: evidence, managerAssigned: true, reviewTaskId: 509,
    });
    const pdf = new Blob(['%PDF-signed-final'], { type: 'application/pdf' });
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({ blob: pdf, fileName: 'signed-final.pdf' });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Итоговый акт сверки' }));
    expect(await screen.findByText(/Подписанный итоговый акт приложен/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Задача руководителю по итоговому акту' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Приложить подписанный итоговый акт' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отправить итоговый акт по email' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Скачать подписанный итоговый акт' }));
    await waitFor(() => expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(55, 171, { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(pdf));
  });

  async function submitReadyTermination(form: ReturnType<typeof within>) {
    await form.findByText('Подписанный акт соответствует текущему расчёту.');
    fireEvent.click(form.getByRole('button', { name: 'Оформить расторжение' }));
  }

  async function chooseTerminationEvidence(form: ReturnType<typeof within>) {
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([evidenceDocument]);
    fireEvent.click(form.getByRole('button', { name: 'Выбрать или загрузить документ' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
    await form.findByText(/agreement.pdf, версия 3/);
  }

  it('shows the server reconciliation for the selected date and discards a calculation for the previous date', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    let finishFirst!: (data: ContractTerminationReconciliation) => void;
    const first = new Promise<ContractTerminationReconciliation>(resolve => { finishFirst = resolve; });
    const preview: ContractTerminationReconciliation = {
      companyName: 'Организация из сверки', counterpartyName: 'Контрагент из сверки',
      from: '2026-02-01', through: '2026-05-23', openingBalance: 10, charged: 1000, adjustments: -100,
      paid: 800, returnedOrCredited: 0, balance: 110,
      rows: [{ date: '2026-05-12', kind: 'linkedAct', sourceId: 171, number: '15', amount: 1000, debit: 0, credit: 0 }],
    };
    const calculate = vi.mocked(apiService.getContractTerminationReconciliation);
    calculate.mockReturnValueOnce(first).mockResolvedValueOnce(preview);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    const date = await form.findByLabelText('Дата расторжения');
    fireEvent.change(date, { target: { value: '2026-05-22' } });
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать акт сверки' }));
    expect(calculate).toHaveBeenCalledWith(77, '2026-05-22', expect.any(AbortSignal));

    fireEvent.change(date, { target: { value: '2026-05-23' } });
    expect(calculate.mock.calls[0][2].aborted).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'Рассчитать акт сверки' }));
    expect(calculate).toHaveBeenCalledWith(77, '2026-05-23', expect.any(AbortSignal));
    expect(await form.findByText('Акт учтён в счёте №15')).toBeTruthy();
    expect(form.getByText('Задолженность клиента')).toBeTruthy();
    await act(async () => finishFirst({ ...preview, through: '2026-05-22', companyName: 'Устаревший расчёт' }));
    expect(form.queryByText(/Устаревший расчёт/)).toBeNull();
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('saves the reviewed reconciliation to the active draft and downloads the same version after reopening', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    vi.mocked(apiService.getContractTerminationReconciliation).mockResolvedValue({
      companyName: 'Организация из сверки', counterpartyName: 'Контрагент из сверки',
      from: '2026-02-01', through: '2026-05-23', openingBalance: 0, charged: 110, adjustments: 0,
      paid: 0, returnedOrCredited: 0, balance: 110, rows: [], reviewVersion: 'reviewed-reconciliation',
    });
    const archived = { id: '11111111-2222-3333-4444-555555555555', periodFrom: '2026-02-01', periodTo: '2026-05-23',
      preparedAtUtc: '2026-05-20T11:15:00Z' };
    const versions = vi.mocked(apiService.getContractTerminationReconciliationVersions);
    versions.mockResolvedValueOnce({ items: [], hasMore: false }).mockResolvedValue({ items: [archived], hasMore: false });
    vi.mocked(apiService.saveContractTerminationReconciliationVersion).mockResolvedValue(archived);
    const pdf = new Blob(['%PDF-archived'], { type: 'application/pdf' });
    vi.mocked(apiService.downloadContractTerminationReconciliationVersion).mockResolvedValue(pdf);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Рассчитать акт сверки' }));
    const save = await form.findByRole('button', { name: 'Сохранить PDF акта' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(form.getByRole('checkbox', { name: 'Проверил суммы и операции за выбранный период' }));
    fireEvent.click(save);
    expect(apiService.saveContractTerminationReconciliationVersion).toHaveBeenCalledWith(77, {
      draftId: 'draft-1', draftVersion: 'draft-v1', date: '2026-05-23', reviewVersion: 'reviewed-reconciliation',
    }, expect.any(AbortSignal));
    expect(await form.findByText(/Версия акта сохранена/)).toBeTruthy();
    await form.findByRole('button', { name: 'Скачать PDF' });
    fireEvent.click(form.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить расторжение' }));
    const reopened = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await reopened.findByRole('button', { name: 'Скачать PDF' }));
    expect(apiService.downloadContractTerminationReconciliationVersion).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(pdf));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('asks for confirmation of the archived act and email before sending it once', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canExport = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const archived = { id: '11111111-2222-3333-4444-555555555555', periodFrom: '2026-02-01', periodTo: '2026-05-23',
      preparedAtUtc: '2026-05-20T11:15:00Z' };
    vi.mocked(apiService.getContractTerminationReconciliationVersions).mockResolvedValue({ items: [archived], hasMore: false });
    const preview = vi.mocked(apiService.getContractTerminationReconciliationEmailPreview);
    preview.mockResolvedValue({ recipient: 'counterparty@example.test', periodFrom: archived.periodFrom, periodTo: archived.periodTo });
    const send = vi.mocked(apiService.sendContractTerminationReconciliationEmail);
    let finish!: (result: ClientReconciliationEmailDelivery) => void;
    send.mockReturnValue(new Promise(resolve => { finish = resolve; }));

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    const start = await form.findByRole('button', { name: 'Отправить акт по почте' });
    fireEvent.click(start);
    expect(preview).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    expect(await form.findByText(/будет отправлен на counterparty@example.test/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Отмена отправки' }));
    expect(form.queryByRole('button', { name: 'Отправить PDF' })).toBeNull();

    fireEvent.click(start);
    fireEvent.click(await form.findByRole('button', { name: 'Отправить PDF' }));
    expect(send).toHaveBeenCalledWith(77, archived.id, {
      draftId: 'draft-1', draftVersion: 'draft-v1', recipient: 'counterparty@example.test', previousAttemptId: undefined, attemptId: expect.any(String),
    }, expect.any(AbortSignal));
    expect(await form.findByText('Отправляем акт сверки…')).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Отправить PDF' })).toBeNull();
    await act(async () => finish({ state: 'Sent', recipient: 'counterparty@example.test', requestedAtUtc: '2026-05-20T11:20:00Z' }));
    expect(await form.findByText(/Письмо принято почтовым сервером/)).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Отправить акт по почте' })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps an unknown delivery visible and refreshes it without offering another email', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canExport = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const archived = { id: '11111111-2222-3333-4444-555555555555', periodFrom: '2026-02-01', periodTo: '2026-05-23',
      preparedAtUtc: '2026-05-20T11:15:00Z' };
    const delivery = { recipient: 'counterparty@example.test', requestedAtUtc: '2026-05-20T11:20:00Z' };
    const versions = vi.mocked(apiService.getContractTerminationReconciliationVersions);
    versions
      .mockResolvedValueOnce({ items: [{ ...archived, emailDelivery: { ...delivery, state: 'Uncertain' } }], hasMore: false })
      .mockResolvedValueOnce({ items: [{ ...archived, emailDelivery: { ...delivery, state: 'Sent' },
        signatureFollowUp: { waiting: true, dueAtUtc: '2026-05-27T11:20:00Z' } }], hasMore: false })
      .mockResolvedValue({ items: [{ ...archived, emailDelivery: { ...delivery, state: 'Sent' },
        signatureFollowUp: { waiting: true, dueAtUtc: '2026-05-27T11:20:00Z', escalatedAtUtc: '2026-05-28T13:00:00Z' } }],
      hasMore: false });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    expect(await form.findByText(/Результат отправки не подтверждён/)).toBeTruthy();
    expect(form.queryByRole('button', { name: /отправить акт|повторить отправку акта/i })).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Обновить статус акта' }));
    expect(await form.findByText(/Письмо принято почтовым сервером/)).toBeTruthy();
    expect(form.getByText(/Подпись до/)).toBeTruthy();
    expect(form.queryByText('Просрочка передана руководителю')).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Обновить статус акта' }));
    expect(await form.findByText('Просрочка передана руководителю')).toBeTruthy();
    expect(versions).toHaveBeenCalledTimes(3);
    expect(apiService.sendContractTerminationReconciliationEmail).not.toHaveBeenCalled();
  });

  it('records the exact signed version from a contract case and downloads it after reopening', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.acts.canExport = true;
    rolePermissionsResult.cases.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const archived = { id: '11111111-2222-3333-4444-555555555555', periodFrom: '2026-02-01', periodTo: '2026-05-23',
      preparedAtUtc: '2026-05-20T11:15:00Z' };
    const recordedAtUtc = '2026-05-20T16:10:00Z';
    const signedEvidence = { ...evidence, fileName: 'client-signed.pdf' };
    const signedDocument = { ...evidenceDocument, originalFileName: signedEvidence.fileName };
    const signedPdf = new Blob(['%PDF-signed'], { type: 'application/pdf' });
    vi.mocked(apiService.getContractTerminationReconciliationVersions)
      .mockResolvedValueOnce({ items: [archived], hasMore: false })
      .mockResolvedValue({ items: [{ ...archived, signatureRecordedAtUtc: recordedAtUtc }], hasMore: false });
    const cases = vi.mocked(apiService.getContractTerminationReconciliationSignatureCases);
    cases.mockResolvedValue({ items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([signedDocument]);
    const record = vi.mocked(apiService.recordContractTerminationReconciliationSignature);
    record.mockResolvedValue({ recordedAtUtc });
    const readiness = vi.mocked(apiService.getContractTerminationReconciliationReadiness);
    readiness.mockRejectedValueOnce(new ApiHttpFailure(409, 'Приложите актуальный подписанный акт.'))
      .mockResolvedValue({ versionId: archived.id });
    vi.mocked(apiService.getContractTerminationReconciliationSignature).mockResolvedValue(signedEvidence);
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({ blob: signedPdf, fileName: signedEvidence.fileName });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    expect(await form.findByText('Приложите актуальный подписанный акт.')).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
    fireEvent.click(await form.findByRole('button', { name: 'Приложить подписанный акт' }));
    expect(cases).toHaveBeenCalledWith(77, 'draft-1', archived.id, '', 1, expect.any(AbortSignal));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
    expect(form.getByText(/client-signed.pdf/)).toBeTruthy();
    const save = form.getByRole('button', { name: 'Сохранить подписанный экземпляр' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(record).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('checkbox', { name: /клиент подписал эту версию акта без разногласий/ }));
    fireEvent.click(save);
    expect(record).toHaveBeenCalledWith(77, archived.id, {
      draftId: 'draft-1', draftVersion: 'draft-v1', caseId: 55, documentId: 171, documentVersion: 3,
    });
    expect(await form.findByText(/Подписанный экземпляр приложен/)).toBeTruthy();
    expect(await form.findByText('Подписанный акт соответствует текущему расчёту.')).toBeTruthy();
    expect(readiness).toHaveBeenCalledWith(77, 'draft-1', 'draft-v1', '2026-05-23', expect.any(AbortSignal));
    expect(form.queryByRole('button', { name: 'Отправить акт по почте' })).toBeNull();

    fireEvent.click(form.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить расторжение' }));
    const reopened = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await reopened.findByRole('button', { name: 'Скачать подписанный акт' }));
    expect(apiService.getContractTerminationReconciliationSignature).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    await waitFor(() => expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(55, 171, { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(signedPdf));
  });

  it('uses the manager decision and full correspondence only after the client response deadline', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.acts.canExport = true;
    rolePermissionsResult.cases.canEdit = true;
    const draft = { ...closingDraft, terms: 'Условия расторжения', confirmation: evidence };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices', draft,
    });
    const archived = {
      id: closingVersionId, periodFrom: '2026-02-01', periodTo: draft.terminationDate, preparedAtUtc: '2026-05-20T11:15:00Z',
      emailDelivery: { state: 'Sent' as const, recipient: 'counterparty@example.test', requestedAtUtc: '2026-05-20T11:20:00Z' },
    };
    vi.mocked(apiService.getContractTerminationReconciliationVersions).mockResolvedValue({ items: [archived], hasMore: false });
    const deadline = { eligibleAfterUtc: '2026-06-03T11:20:00Z' };
    vi.mocked(apiService.getContractTerminationReconciliationSignatureException)
      .mockResolvedValueOnce({ ...deadline, canApprove: false }).mockResolvedValue({ ...deadline, canApprove: true });
    vi.mocked(apiService.getContractTerminationReconciliationSignatureCases)
      .mockResolvedValue({ items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false });
    const correspondence = { ...evidence, id: 172, fileName: 'correspondence.pdf' };
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([{
      ...evidenceDocument, id: correspondence.id, originalFileName: correspondence.fileName,
    }]);
    const approvalId = '33333333-2222-4444-5555-666666666666';
    const readiness = vi.mocked(apiService.getContractTerminationReconciliationReadiness)
      .mockRejectedValue(new ApiHttpFailure(409, 'Приложите подписанный акт.'));
    const approve = vi.mocked(apiService.approveContractTerminationReconciliationSignatureException)
      .mockImplementation(async () => {
        readiness.mockResolvedValue({ versionId: closingVersionId, signatureExceptionId: approvalId });
        return { ...deadline, canApprove: false, approvalId, correspondence };
      });
    vi.mocked(apiService.terminateContract).mockResolvedValue({ ...contractFixture, status: 'Terminated' });
    const draftZip = new Blob(['draft package'], { type: 'application/zip' });
    vi.mocked(apiService.downloadContractTerminationPackage).mockResolvedValue(draftZip);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    const open = await form.findByRole('button', { name: 'Решение при отсутствии ответа' });
    fireEvent.click(open);
    expect(await form.findByText(/Решение может принять руководитель после/)).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Разрешить закрытие без подписи акта' })).toBeNull();
    fireEvent.click(open);
    fireEvent.click(open);
    fireEvent.click(await form.findByRole('button', { name: 'Выбрать файл переписки' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await form.findByLabelText('Документ дела'), { target: { value: '172' } });
    fireEvent.click(form.getByRole('button', { name: 'Приложить выбранный документ' }));
    const approveButton = form.getByRole<HTMLButtonElement>('button', { name: 'Разрешить закрытие без подписи акта' });
    expect(approveButton.disabled).toBe(true);
    fireEvent.click(form.getByRole('checkbox', { name: 'Клиент не ответил, полная переписка приложена.' }));
    fireEvent.click(approveButton);
    await waitFor(() => expect(approve).toHaveBeenCalledWith(77, closingVersionId, {
      draftId: draft.id, draftVersion: draft.version, caseId: 55, documentId: 172, documentVersion: 3, confirmedNoReply: true,
    }));
    expect(await form.findByText('Руководитель разрешил закрытие по переписке.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Скачать комплект' }));
    await waitFor(() => expect(apiService.downloadContractTerminationPackage).toHaveBeenCalledWith(77, draft, expect.any(AbortSignal)));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(draftZip));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Оформить расторжение' }));
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledWith(77, draft.terminationDate,
      draft.terms, null, null, 'reviewed-invoices', draft, evidence.id, closingVersionId, approvalId));
    expect(dialogConfirmMock).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Переписка уже приложена.') }));
  });

  it('stores one combined signed act and dispute protocol and keeps termination blocked', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.cases.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const archived = { id: 'archived-for-protocol', periodFrom: '2026-02-01', periodTo: '2026-05-23', preparedAtUtc: '2026-05-20T11:15:00Z' };
    const recordedAtUtc = '2026-05-21T12:30:00Z';
    const detail = 'Клиент оспаривает начисление';
    const objection = { details: detail, recordedAtUtc, protocolRecordedAtUtc: recordedAtUtc, disputedAmount: 1250.75 };
    const combinedFile = { ...evidence, fileName: 'акт-и-протокол.pdf' };
    vi.mocked(apiService.getContractTerminationReconciliationVersions).mockResolvedValue({ items: [archived], hasMore: false });
    vi.mocked(apiService.getContractTerminationReconciliationReadiness)
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Приложите подписанный акт.'))
      .mockRejectedValue(new ApiHttpFailure(409, 'Есть открытые разногласия.'));
    vi.mocked(apiService.getContractTerminationReconciliationSignatureCases)
      .mockResolvedValue({ items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([{ ...evidenceDocument, originalFileName: combinedFile.fileName }]);
    const record = vi.mocked(apiService.recordContractTerminationReconciliationDisputeProtocol).mockResolvedValue(objection);
    const readFiles = vi.mocked(apiService.getContractTerminationReconciliationDisputeProtocol)
      .mockResolvedValue({ signedAct: combinedFile, protocol: combinedFile });
    const pdf = new Blob(['%PDF-act-and-protocol'], { type: 'application/pdf' });
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({ blob: pdf, fileName: combinedFile.fileName });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Подписан с разногласиями' }));
    const editor = within(form.getByRole('region', { name: 'Акт с протоколом разногласий' }));
    fireEvent.change(editor.getByLabelText('С чем не согласен клиент'), { target: { value: detail } });
    fireEvent.change(editor.getByLabelText('Сумма разногласий, ₽'), { target: { value: '1250,75' } });
    fireEvent.click(editor.getByRole('checkbox', { name: 'Акт и протокол идут одним файлом' }));
    fireEvent.click(editor.getByRole('button', { name: 'Выбрать подписанный акт' }));
    fireEvent.change(await editor.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.change(await editor.findByLabelText('Документ дела'), { target: { value: '171' } });
    fireEvent.click(editor.getByRole('button', { name: 'Приложить выбранный документ' }));
    const save = editor.getByRole<HTMLButtonElement>('button', { name: 'Сохранить акт и протокол' });
    expect(save.disabled).toBe(true);
    fireEvent.click(editor.getByRole('checkbox', { name: 'Клиент подписал эту версию акта с протоколом разногласий' }));
    fireEvent.click(save);
    const document = { caseId: 55, documentId: 171, documentVersion: 3 };
    expect(record).toHaveBeenCalledWith(77, archived.id, {
      draftId: 'draft-1', draftVersion: 'draft-v1', signedAct: document, protocol: document, details: detail, disputedAmount: 1250.75,
    }, expect.any(AbortSignal));
    expect(await form.findByText('Есть открытые разногласия.')).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
    expect(form.queryByText(/подписанный экземпляр приложен/i)).toBeNull();
    fireEvent.click(await form.findByRole('button', { name: 'Открыть файлы разногласий' }));
    expect(readFiles).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    fireEvent.click(await form.findByRole('button', { name: 'Скачать акт и протокол' }));
    await waitFor(() => expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(55, 171, { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(pdf));
  });

  it('shows the recalculated rows and requires a separate manager decision for the client position', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.cases.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const reason = 'Исправили начисление по согласованному акту';
    const archived = { id: 'archived-for-acceptance', periodFrom: '2026-02-01', periodTo: '2026-05-23', preparedAtUtc: '2026-05-20T11:15:00Z',
      objection: { details: 'Клиент оспаривает начисление', recordedAtUtc: '2026-05-21T12:15:00Z' } };
    const proposal = {
      id: 'acceptance-1', archivedBalance: 170, proposedBalance: 175, reason, requestedAtUtc: '2026-05-21T12:30:00Z', canDecide: false,
      snapshot: { companyName: 'Фирма', counterpartyName: 'Клиент', from: '2026-02-01', through: '2026-05-23',
        openingBalance: 0, charged: 175, adjustments: 0, paid: 0, returnedOrCredited: 0, balance: 175,
        rows: [{ date: '2026-05-23', kind: 'invoice' as const, sourceId: 173, number: 'СОГЛ-173', amount: 175, debit: 175, credit: 0 }] },
    };
    vi.mocked(apiService.getContractTerminationReconciliationVersions).mockResolvedValue({ items: [archived], hasMore: false });
    vi.mocked(apiService.getContractTerminationReconciliationReadiness)
      .mockRejectedValue(new ApiHttpFailure(409, 'Есть открытые разногласия.'));
    const get = vi.mocked(apiService.getContractTerminationReconciliationAcceptance)
      .mockResolvedValueOnce({ current: null }).mockResolvedValue({ current: { ...proposal, canDecide: true } });
    const requestApproval = vi.mocked(apiService.requestContractTerminationReconciliationAcceptance).mockResolvedValue(proposal);
    const decide = vi.mocked(apiService.decideContractTerminationReconciliationAcceptance)
      .mockResolvedValue({ ...proposal, decision: 'approved', decidedAtUtc: '2026-05-21T13:30:00Z' });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByRole('button', { name: 'Согласование позиции клиента' }));
    expect(get).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    fireEvent.change(await form.findByLabelText('Что изменилось по замечаниям клиента'), { target: { value: reason } });
    fireEvent.click(form.getByRole('button', { name: 'Рассчитать и передать руководителю' }));
    expect(requestApproval).toHaveBeenCalledWith(77, archived.id, { draftId: 'draft-1', draftVersion: 'draft-v1', previousId: null, reason });
    expect(await form.findByText('Ожидает решения руководителя')).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Подтвердить пересчёт' })).toBeNull();
    expect(form.getByText('Счёт №СОГЛ-173')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Скрыть согласование' }));
    fireEvent.click(form.getByRole('button', { name: 'Согласование позиции клиента' }));
    expect((await form.findByRole<HTMLButtonElement>('button', { name: 'Вернуть на уточнение' })).disabled).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'Подтвердить пересчёт' }));
    expect(decide).toHaveBeenCalledWith(77, archived.id,
      { draftId: 'draft-1', draftVersion: 'draft-v1', acceptanceId: proposal.id, approve: true, comment: undefined });
    expect(await form.findByText('Пересчёт согласован')).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
  });

  it('shows the reply status in the archive and refreshes closing readiness after resolving an objection', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.acts.canEdit = true;
    rolePermissionsResult.cases.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'reviewed-invoices',
      draft: { id: 'draft-1', version: 'draft-v1', step: 'Conditions', needsReview: false,
        terminationDate: '2026-05-23', updatedAtUtc: '2026-05-20T10:00:00Z' },
    });
    const archived = { id: 'pdf-for-review', periodFrom: '2026-02-01', periodTo: '2026-05-23', preparedAtUtc: '2026-05-20T11:15:00Z',
      emailDelivery: { state: 'Sent' as const, recipient: 'counterparty@example.test', requestedAtUtc: '2026-05-20T11:20:00Z' } };
    const objection = { details: 'Не сходится сумма оплаты', recordedAtUtc: '2026-05-21T11:15:00Z' };
    const escalated = { ...objection, escalatedAtUtc: '2026-05-21T12:30:00Z' };
    const letter = { subject: 'Ответ на разногласия по акту сверки', body: 'Начисление подтверждено подписанным актом.',
      recordedAtUtc: '2026-05-21T13:30:00Z' };
    const resolved = { ...escalated, rejectedAtUtc: letter.recordedAtUtc, resolvedAtUtc: '2026-05-22T11:15:00Z',
      resolutionVersionId: 'signed-current-pdf' };
    vi.mocked(apiService.getContractTerminationReconciliationVersions)
      .mockResolvedValueOnce({ items: [archived], hasMore: false })
      .mockResolvedValue({ items: [{ ...archived, objection: resolved }], hasMore: false });
    const readSnapshot = vi.mocked(apiService.getContractTerminationReconciliationVersionSnapshot).mockResolvedValue({
      companyName: 'Фирма для сверки', counterpartyName: 'Контрагент', from: '2026-02-01', through: '2026-05-23',
      openingBalance: 0, charged: 120, adjustments: 0, paid: 75, returnedOrCredited: 0, balance: 45,
      rows: [
        { date: '2026-05-10', kind: 'invoice', sourceId: 501, number: 'СОХРАНЁННЫЙ-531', amount: 120, debit: 120, credit: 0 },
        { date: '2026-05-13', kind: 'receipt', sourceId: 617, number: 'СОХРАНЁННЫЙ-14', amount: 75, debit: 0, credit: 75 },
      ],
    });
    const record = vi.mocked(apiService.recordContractTerminationReconciliationObjection).mockResolvedValue(objection);
    const escalate = vi.mocked(apiService.escalateContractTerminationReconciliationObjection).mockResolvedValue(escalated);
    const reject = vi.mocked(apiService.rejectContractTerminationReconciliationObjection).mockResolvedValue(letter);
    const getLetter = vi.mocked(apiService.getContractTerminationReconciliationRejection).mockResolvedValue(letter);
    const resolve = vi.mocked(apiService.resolveContractTerminationReconciliationObjection).mockResolvedValue(resolved);
    vi.mocked(apiService.getContractTerminationReconciliationReadiness)
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Приложите подписанный акт.'))
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Есть открытые разногласия.'))
      .mockResolvedValue({ versionId: 'signed-current-pdf' });

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    expect(await form.findByText('Ожидаем подписанный акт')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Записать разногласия' }));
    const save = form.getByRole<HTMLButtonElement>('button', { name: 'Сохранить разногласия' });
    expect(save.disabled).toBe(true);
    fireEvent.change(form.getByLabelText('С чем не согласен клиент'), { target: { value: ` ${objection.details} ` } });
    fireEvent.click(save);
    expect(record).toHaveBeenCalledWith(77, archived.id,
      { draftId: 'draft-1', draftVersion: 'draft-v1', details: objection.details }, expect.any(AbortSignal));
    expect(await form.findByText('Есть открытые разногласия.')).toBeTruthy();
    expect(form.getByText(objection.details)).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
    expect(form.queryByText('Ожидаем подписанный акт')).toBeNull();

    expect(readSnapshot).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Сверить строки акта' }));
    const snapshot = within(await form.findByRole('region', { name: 'Строки сохранённого акта' }));
    expect(readSnapshot).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    expect(snapshot.getByText('Счёт №СОХРАНЁННЫЙ-531')).toBeTruthy();
    expect(snapshot.getByText('Поступление по счёту №СОХРАНЁННЫЙ-14')).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'Скрыть строки акта' }));
    expect(form.queryByRole('region', { name: 'Строки сохранённого акта' })).toBeNull();

    fireEvent.click(form.getByRole('button', { name: 'Передать руководителю' }));
    expect(escalate).toHaveBeenCalledWith(77, archived.id, { draftId: 'draft-1', draftVersion: 'draft-v1' }, expect.any(AbortSignal));
    expect(await form.findByText(/передано на рассмотрение/i)).toBeTruthy();
    expect(form.queryByRole('button', { name: 'Передать руководителю' })).toBeNull();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);

    fireEvent.click(form.getByRole('button', { name: 'Отклонить с обоснованием' }));
    const saveLetter = form.getByRole<HTMLButtonElement>('button', { name: 'Сохранить отказ и письмо' });
    expect(saveLetter.disabled).toBe(true);
    fireEvent.change(form.getByLabelText('Почему оставляем расчёт по акту без изменений'), { target: { value: ` ${letter.body} ` } });
    fireEvent.click(saveLetter);
    expect(reject).toHaveBeenCalledWith(77, archived.id,
      { draftId: 'draft-1', draftVersion: 'draft-v1', reason: letter.body }, expect.any(AbortSignal));
    expect(await form.findByText(/письменный отказ сохранён/i)).toBeTruthy();
    expect(form.getByLabelText<HTMLTextAreaElement>('Текст письма').value).toBe(letter.body);
    fireEvent.click(form.getByRole('button', { name: 'Скрыть письмо' }));
    expect(form.queryByRole('region', { name: 'Письмо по разногласиям' })).toBeNull();
    fireEvent.click(form.getByRole('button', { name: 'Открыть письмо' }));
    expect(getLetter).toHaveBeenCalledWith(77, 'draft-1', archived.id, expect.any(AbortSignal));
    expect(await form.findByRole('region', { name: 'Письмо по разногласиям' })).toBeTruthy();
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);

    fireEvent.click(form.getByRole('button', { name: 'Зафиксировать урегулирование' }));
    const confirm = form.getByRole<HTMLButtonElement>('button', { name: 'Подтвердить урегулирование' });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(form.getByRole('checkbox', { name: /клиент снял разногласия и подписал актуальный акт/i }));
    fireEvent.click(confirm);
    expect(resolve).toHaveBeenCalledWith(77, archived.id, { draftId: 'draft-1', draftVersion: 'draft-v1' }, expect.any(AbortSignal));
    expect(await form.findByText('Разногласия урегулированы')).toBeTruthy();
    expect(await form.findByText('Подписанный акт соответствует текущему расчёту.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить расторжение' }));
    expect(await screen.findByText('Разногласия урегулированы')).toBeTruthy();
    expect(screen.getByText(objection.details)).toBeTruthy();
  });

  it('checks unpaid invoices before terminating a contract', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: true,
      unpaidInvoiceCount: 2,
      unpaidInvoiceAmount: 23_000,
      version: 'review-version', draft: closingDraft,
    });
    vi.mocked(apiService.terminateContract).mockResolvedValue({
      ...contractFixture,
      status: 'Terminated',
      terminationDate: '2026-05-22',
      terminationTerms: 'Расторжение по соглашению',
      terminationFinancialTerms: 'Оплатить остаток до конца месяца',
    } as Contract);

    render(
      <ContractDetailPage
        contractId={77}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    expect(await form.findByText(/Счетов с неоплаченным остатком: 2/)).toBeTruthy();
    fireEvent.change(form.getByLabelText('Дата расторжения'), { target: { value: '2026-05-22' } });
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Расторжение по соглашению' } });
    fireEvent.change(form.getByLabelText('Причина расторжения (необязательно)'), { target: { value: 'Соглашение сторон' } });
    const submit = form.getByRole('button', { name: 'Оформить расторжение' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.change(form.getByLabelText('Финансовые условия'), { target: { value: 'Оплатить остаток до конца месяца' } });
    expect(submit.disabled).toBe(true);
    await chooseTerminationEvidence(form);
    await submitReadyTermination(form);

    await waitFor(() => {
      expect(apiService.getContractTerminationCheck).toHaveBeenCalledTimes(1);
      expect(apiService.getContractTerminationCheck).toHaveBeenCalledWith(77, expect.any(AbortSignal));
      expect(dialogConfirmMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Оформить расторжение договора?',
        }),
      );
      expect(apiService.terminateContract).toHaveBeenCalledWith(
        77,
        '2026-05-22',
        'Расторжение по соглашению',
        'Соглашение сторон',
        'Оплатить остаток до конца месяца',
        'review-version',
        closingDraft,
        171,
        closingVersionId,
      );
    });
    expect(dialogPromptMock).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Соглашение PDF' })).toBeTruthy();
  });

  it('shows the recipient and sends after explicit confirmation, then opens the waiting status', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getContractTerminationConfirmationPreview).mockResolvedValue({
      caseId: 55, recipient: 'synthetic@example.test', subject: 'Подтверждение', body: 'Подтвердите дату расторжения.',
      version: 'reviewed-preview',
    });
    const delivery = {
      id: 'request-id', deliveryState: 'Sent' as const, waiting: true, taskId: 47,
      requestedAtUtc: '2026-05-21T12:00:00Z', replyDueAtUtc: '2026-05-26T12:00:00Z',
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: false, version: 'before-send' })
      .mockResolvedValue({
        hasUnpaidInvoices: false, version: 'after-send', draft: {
          id: 'opened-draft', version: 'draft-v1', step: 'Conditions', needsReview: false,
          updatedAtUtc: '2026-05-21T12:00:00Z', terminationDate: '2026-05-22',
          terms: 'Первый черновик', confirmationRequest: delivery,
        },
      });
    vi.mocked(apiService.requestContractTerminationConfirmation).mockResolvedValue(delivery);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/нет счетов с неоплаченным остатком/);
    fireEvent.change(form.getByLabelText('Дата расторжения'), { target: { value: '2026-05-22' } });
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Первый черновик' } });
    fireEvent.click(form.getByRole('button', { name: 'Запросить подтверждение' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    fireEvent.click(form.getByRole('button', { name: 'Использовать выбранное дело' }));
    await form.findByText(/synthetic@example.test/);
    expect(apiService.requestContractTerminationConfirmation).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Отправить письмо и поставить на паузу' }));
    expect(await form.findByText(/Задача №47/)).toBeTruthy();
    expect(apiService.requestContractTerminationConfirmation).toHaveBeenCalledWith(
      77, expect.objectContaining({ caseId: 55, terminationDate: '2026-05-22', previewVersion: 'reviewed-preview', terms: 'Первый черновик' }),
      expect.any(AbortSignal),
    );
    expect(form.queryByRole('button', { name: 'Запросить подтверждение' })).toBeNull();
  });

  it('shows the recorded amounts and individual installments in the termination review', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 10000, version: 'installment-review',
      invoices: [{
        paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 50000,
        paidAmount: 40000, outstandingAmount: 10000, status: 'Processing', needsVerification: false,
        installments: [
          { paymentId: 73, dueDate: '2026-06-01', paidDate: '2026-06-01', amount: 40000, paidAmount: 40000, outstandingAmount: 0, status: 'Completed' },
          { paymentId: 74, dueDate: '2026-07-01', amount: 10000, paidAmount: 0, outstandingAmount: 10000, status: 'Pending' },
          { paymentId: 75, dueDate: '2026-08-01', amount: 2500, paidAmount: 0, outstandingAmount: 0, status: 'Cancelled' },
        ],
      }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    expect(form.getByRole('heading', { name: /Счёт № TEST-72/ })).toBeTruthy();
    const schedule = within(form.getByRole('table', { name: 'Взносы по счёту TEST-72' }));
    expect(schedule.getByRole('row', { name: /01\.06\.2026.*Оплачено/ })).toBeTruthy();
    expect(schedule.getByRole('row', { name: /01\.07\.2026.*Ожидает оплаты/ })).toBeTruthy();
    expect(schedule.getByRole('row', { name: /01\.08\.2026.*Отменено/ })).toBeTruthy();
  });

  it('shows posted reversal amounts without offering a new installment decision', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, canEditInstallmentDecisions: true, version: 'posted',
      invoices: [{
        paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 100000, paidAmount: 40000, outstandingAmount: 0,
        status: 'Processing', needsVerification: false,
        accrualReversal: { id: 'posting', effectiveDate: '2026-08-05', adjustment: -60000, accruedBefore: 100000, adjustedAccrual: 40000 },
        installments: [{
          paymentId: 74, dueDate: '2026-07-01', amount: 100000, paidAmount: 40000, outstandingAmount: 0,
          status: 'Processing', accrualAdjustment: -60000,
        }],
      }],
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    expect(form.getByText('Закрыт сторно')).toBeTruthy();
    expect(form.getByRole('row', { name: /01\.07\.2026.*Сторно -60\s000/ })).toBeTruthy();
    expect(form.queryByRole('combobox', { name: 'Решение по взносам, счёт TEST-72' })).toBeNull();
  });

  it.each([true, false])('reloads the selected invoice documents after an explicit refresh with an installment breakdown of %s', async (hasInstallments) => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const check = {
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: hasInstallments ? 40000 : 50000, version: 'invoice-review-v1',
      invoices: [{
        paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 100000,
        paidAmount: 50000, outstandingAmount: hasInstallments ? 40000 : 50000, status: 'Processing' as const, needsVerification: false,
        installments: hasInstallments ? [{ paymentId: 74, dueDate: '2026-07-01', amount: 50000, paidAmount: 10000,
          outstandingAmount: 40000, status: 'Processing' as const }] : [],
      }],
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce(check)
      .mockResolvedValue({ ...check, version: 'invoice-review-v2' });
    vi.mocked(apiService.getContractTerminationSettlementPreview)
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'График изменился'))
      .mockResolvedValue({
        paymentId: 72, invoiceNumber: 'TEST-72', actsNeedReview: true,
        acts: [{ id: 400, number: 'ACT-400', date: '2026-06-01', amount: 50000, workflowStatus: 'Signed',
          isCorrection: false, linkedToInvoice: true, requiresDocumentReview: true }],
        calculation: { invoiceAmount: 100000, currentAccrual: hasInstallments ? 90000 : 100000,
          adjustment: hasInstallments ? -40000 : -50000, adjustedAccrual: 50000, recordedPayments: 50000, balance: 0,
          items: hasInstallments ? [{ paymentId: 74, dueDate: '2026-07-01', scheduledAmount: 50000,
            recordedPayments: 10000, adjustment: -40000 }] : [] },
      });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    expect(apiService.getContractTerminationSettlementPreview).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Проверить документы и расчёт сторно' }));
    expect(await form.findByText('График изменился')).toBeTruthy();
    expect(apiService.getContractTerminationSettlementPreview).toHaveBeenCalledTimes(1);
    fireEvent.click(form.getByRole('button', { name: 'Обновить счета' }));
    const preview = within(await form.findByRole('region', { name: 'Документы и расчёт сторно' }));
    expect(await preview.findByText(/Акт № ACT-400/)).toBeTruthy();
    expect(preview.getByText('Подписан клиентом')).toBeTruthy();
    expect(preview.getByText(/требуется сверка закрывающих документов/)).toBeTruthy();
    expect(preview.getByText('Остаток после сторно').nextElementSibling?.textContent).toContain('0');
    if (hasInstallments) {
      expect(preview.getByRole('row', { name: /01\.07\.2026.*40\s000/ })).toBeTruthy();
    } else {
      expect(preview.getByText('Расчёт по счёту без рассрочки.')).toBeTruthy();
      expect(preview.queryByRole('table')).toBeNull();
      expect(preview.getByText('Возможное сторно').nextElementSibling?.textContent).toMatch(/-50\s000/);
    }
    expect(apiService.getContractTerminationSettlementPreview).toHaveBeenNthCalledWith(2, 77, 72, 'invoice-review-v2', expect.any(AbortSignal));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    expect(apiService.saveContractTerminationDraft).not.toHaveBeenCalled();
  });

  it('posts only after the saved basis, external document check and explicit confirmation, then reloads the debt', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const invoice = { paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 100000, paidAmount: 40000,
      outstandingAmount: 60000, status: 'Processing' as const, needsVerification: false, installments: [] };
    const posting = { id: 'posted-1', effectiveDate: '2026-06-04', adjustment: -60000, accruedBefore: 100000, adjustedAccrual: 40000 };
    const draft = { id: 'draft-1', version: 'draft-v1', step: 'Conditions' as const, needsReview: false,
      updatedAtUtc: '2026-06-04T12:00:00Z', terminationDate: '2026-06-04', terms: 'Расторжение подтверждено',
      confirmation: { id: 10, caseId: 9, caseTitle: 'Дело', fileName: 'signed.pdf', version: 2 } };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 60000,
        version: 'before-post', invoices: [invoice], draft })
      .mockResolvedValue({ hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0, version: 'after-post',
        invoices: [{ ...invoice, outstandingAmount: 0, accrualReversal: posting }], draft });
    vi.mocked(apiService.getContractTerminationSettlementPreview).mockResolvedValue({
      paymentId: 72, acts: [], actsNeedReview: false, postingVersion: 'posting-v1',
      calculation: { invoiceAmount: 100000, currentAccrual: 100000, adjustment: -60000, adjustedAccrual: 40000,
        recordedPayments: 40000, balance: 0, items: [] },
    });
    vi.mocked(apiService.postContractTerminationReversal).mockResolvedValue(posting);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    fireEvent.click(form.getByRole('button', { name: 'Проверить документы и расчёт сторно' }));
    const post = await form.findByRole<HTMLButtonElement>('button', { name: 'Провести сторно' });
    expect(post.disabled).toBe(true);
    fireEvent.click(form.getByRole('checkbox', { name: /нет актов, УПД и счетов-фактур/ }));
    dialogConfirmMock.mockResolvedValueOnce(false);
    fireEvent.click(post);
    await waitFor(() => expect(post.disabled).toBe(false));
    expect(apiService.postContractTerminationReversal).not.toHaveBeenCalled();
    fireEvent.click(post);
    await waitFor(() => expect(apiService.postContractTerminationReversal).toHaveBeenCalledWith(77, 72, 'posting-v1', expect.any(AbortSignal)));
    expect(await form.findByText(/Сторно проведено на 60\s000/)).toBeTruthy();
    expect(await form.findByText('По договору нет счетов с неоплаченным остатком.')).toBeTruthy();
    expect(apiService.postContractTerminationReversal).toHaveBeenCalledTimes(1);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('explains the service act blocker, navigates to it and checks again before closing', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const draft = { ...closingDraft, terms: 'Прекращение по соглашению', confirmation: evidence };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: false, version: 'checked-invoices', draft,
    });
    const message = 'Перед расторжением получите подпись клиента на действующих актах оказанных услуг и отметьте их как подписанные в разделе «Акты».';
    const readiness = vi.mocked(apiService.getContractTerminationReconciliationReadiness)
      .mockRejectedValueOnce(new ApiHttpFailure(409, message))
      .mockResolvedValue({ versionId: closingVersionId });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    const finish = form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' });
    const alert = await form.findByText(message);
    expect(alert.closest('li')).toBeTruthy();
    expect(finish.disabled).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'Что осталось сделать' }));
    expect(document.activeElement?.id).toBe(finish.getAttribute('aria-describedby'));
    fireEvent.click(form.getByRole('button', { name: 'Проверить акт заново' }));
    await form.findByText('Подписанный акт соответствует текущему расчёту.');
    expect(readiness).toHaveBeenCalledTimes(2);
    expect(form.queryByText(message)).toBeNull();
    expect(finish.disabled).toBe(false);
  });

  it.each([true, false, undefined])('checks installment debt confirmation before finishing (%s)', async confirmed => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const draft = { ...closingDraft, terms: 'Долг по соглашению', financialTerms: 'Расчёт по графику', confirmation: evidence };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 10000, version: 'reviewed-schedule',
      draft, canEditInstallmentDecisions: true,
      invoices: [{
        paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 10000, paidAmount: 0,
        outstandingAmount: 10000, status: 'Pending', needsVerification: false,
        installments: [{ paymentId: 73, dueDate: '2026-07-01', amount: 10000, paidAmount: 0, outstandingAmount: 10000, status: 'Pending' }],
      }],
    });
    const readiness = vi.mocked(apiService.getContractTerminationReconciliationReadiness);
    const approved = { versionId: closingVersionId, installmentDebtConfirmed: confirmed };
    readiness.mockResolvedValueOnce(approved);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText('Подписанный акт соответствует текущему расчёту.');
    const finish = form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' });
    expect(finish.disabled).toBe(!confirmed);
    if (confirmed) {
      expect(form.getByText(/График подтверждён/)).toBeTruthy();
      const insert = 'Вставить сумму долга и сроки из графика';
      const terms = form.getByLabelText<HTMLTextAreaElement>('Финансовые условия');
      expect(terms.value).toBe(draft.financialTerms);
      expect(form.queryByRole('button', { name: insert })).toBeNull();
      fireEvent.change(terms, { target: { value: '' } });
      expect(finish.disabled).toBe(true);
      fireEvent.click(form.getByRole('button', { name: insert }));
      expect(document.activeElement).toBe(terms);
      expect(terms.value).toMatch(/Остаток задолженности составляет 10\s000.*\nСрок оплаты 01\.07\.2026/);
      expect(form.queryByRole('button', { name: insert })).toBeNull();
      expect(finish.disabled).toBe(false);
      fireEvent.click(form.getByText('Счета и графики оплаты'));
      fireEvent.change(form.getByLabelText('Решение по взносам, счёт TEST-72'), { target: { value: 'CancelRemaining' } });
      expect(finish.disabled).toBe(true);
      expect(form.queryByText(/График подтверждён/)).toBeNull();
    } else {
      fireEvent.click(finish);
    }
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  const installmentCheck = {
    hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 10000, version: 'schedule-v1',
    canEditInstallmentDecisions: true,
    invoices: [{
      paymentId: 72, number: 'TEST-72', date: '2026-06-01', amount: 10000,
      paidAmount: 0, outstandingAmount: 10000, status: 'Pending' as const, needsVerification: false,
      installments: [{ paymentId: 73, dueDate: '2026-07-01', amount: 10000, paidAmount: 0, outstandingAmount: 10000, status: 'Pending' as const }],
    }],
  };

  it('keeps an edited installment choice and explains how to save while the document picker is open', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(installmentCheck);
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({ items: [], hasMore: false });
    vi.mocked(apiService.saveContractTerminationDraft).mockResolvedValue({
      id: 'draft-1', version: 'v1', step: 'Conditions', needsReview: false, updatedAtUtc: '2026-12-29T01:00:00Z',
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    fireEvent.change(await form.findByLabelText('Решение по взносам, счёт TEST-72'), { target: { value: 'KeepActive' } });
    fireEvent.click(form.getByRole('button', { name: 'Выбрать или загрузить документ' }));
    const save = form.getByRole<HTMLButtonElement>('button', { name: 'Сохранить черновик' });
    expect(save.disabled).toBe(true);
    expect(form.getByText(/Чтобы сохранить черновик, приложите документ или нажмите «Закрыть выбор»/)).toBeTruthy();
    expect(apiService.saveContractTerminationDraft).not.toHaveBeenCalled();
    fireEvent.click(await form.findByRole('button', { name: 'Закрыть выбор' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(apiService.saveContractTerminationDraft).toHaveBeenCalledWith(77,
      expect.objectContaining({ installmentDecisions: [{ paymentId: 72, action: 'KeepActive' }] }), expect.any(AbortSignal)));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('restores saved installment choices after a conflict on the same draft without resubmitting', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const invoice = installmentCheck.invoices[0];
    const check = {
      ...installmentCheck, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 20000,
      invoices: [invoice, { ...invoice, paymentId: 84, number: 'TEST-84',
        installments: [{ ...invoice.installments[0], paymentId: 85 }] }],
      draft: { ...closingDraft, installmentDecisions: [
        { paymentId: 72, action: 'KeepActive' as const }, { paymentId: 84, action: 'Suspend' as const },
      ] },
    };
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue(check);
    vi.mocked(apiService.saveContractTerminationDraft).mockRejectedValueOnce(new ApiHttpFailure(409, 'Проверьте данные'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    const decision = (id: number) => form.getByLabelText<HTMLSelectElement>('Решение по взносам, счёт TEST-' + id);
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    fireEvent.change(decision(72), { target: { value: 'CancelRemaining' } });
    fireEvent.click(form.getByRole('button', { name: 'Сохранить черновик' }));
    await form.findByText(/Сверьте обновлённые сведения/);
    expect((await form.findByLabelText<HTMLSelectElement>('Решение по взносам, счёт TEST-72')).value).toBe('KeepActive');
    expect(decision(84).value).toBe('Suspend');
    expect(apiService.saveContractTerminationDraft).toHaveBeenCalledTimes(1);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('saves the installment decision in the draft and asks for a new choice after a schedule change', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const check = installmentCheck;
    const saved = {
      id: 'draft-with-installments', version: 'draft-v1', step: 'Conditions' as const, needsReview: false,
      updatedAtUtc: '2026-05-21T12:00:00Z',
      installmentDecisions: [{ paymentId: 72, action: 'Suspend' as const }],
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce(check)
      .mockResolvedValueOnce({ ...check, draft: saved })
      .mockResolvedValue({ ...check, version: 'schedule-v2', draft: { ...saved, installmentDecisionsNeedReview: true } });
    vi.mocked(apiService.saveContractTerminationDraft).mockResolvedValue(saved);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    const decisionLabel = 'Решение по взносам, счёт TEST-72';
    fireEvent.change(form.getByRole('combobox', { name: decisionLabel }), { target: { value: 'Suspend' } });
    fireEvent.click(form.getByRole('button', { name: 'Сохранить черновик' }));
    expect(await screen.findByRole('button', { name: 'Продолжить расторжение' })).toBeTruthy();
    expect(apiService.saveContractTerminationDraft).toHaveBeenCalledWith(77, expect.objectContaining({
      reviewedVersion: 'schedule-v1', installmentDecisions: saved.installmentDecisions,
    }), expect.any(AbortSignal));

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить расторжение' }));
    const reopened = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await reopened.findByText('Счета и графики оплаты'));
    expect((reopened.getByRole('combobox', { name: decisionLabel }) as HTMLSelectElement).value).toBe('Suspend');
    fireEvent.click(reopened.getByRole('button', { name: 'Закрыть' }));

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить расторжение' }));
    const refreshed = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    expect(await refreshed.findByText(/Выберите действия по взносам заново/)).toBeTruthy();
    fireEvent.click(refreshed.getByText('Счета и графики оплаты'));
    expect((refreshed.getByRole('combobox', { name: decisionLabel }) as HTMLSelectElement).value).toBe('');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('applies the saved schedule pause and resumes it from the termination review', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = true;
    const draft = {
      id: 'draft-pause', version: 'draft-paused', step: 'Conditions' as const, needsReview: false,
      updatedAtUtc: '2026-05-21T12:00:00Z',
      installmentDecisions: [{ paymentId: 72, action: 'Suspend' as const }],
    };
    const invoice = {
      paymentId: 72, number: 'SYN-72', date: '2026-06-01', amount: 10000,
      paidAmount: 0, outstandingAmount: 10000, status: 'Pending' as const, needsVerification: false,
      installments: [{ paymentId: 73, dueDate: '2026-07-01', amount: 10000, paidAmount: 0, outstandingAmount: 10000, status: 'Pending' as const }],
    };
    const suspension = { id: 'pause-id', suspendedAtUtc: '2026-06-02T12:00:00Z', canResume: true };
    const review = {
      hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 10000, version: 'schedule-review',
      canEditInstallmentDecisions: true, invoices: [invoice], draft,
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce(review)
      .mockResolvedValueOnce({ ...review, invoices: [{ ...invoice, installmentSuspension: suspension }] })
      .mockResolvedValue({ ...review, draft: { ...draft, version: 'draft-resumed', installmentDecisions: [] } });
    vi.mocked(apiService.changeContractTerminationInstallmentSuspension)
      .mockResolvedValueOnce({ suspension })
      .mockResolvedValueOnce({ suspension: null, draftVersion: 'draft-resumed' });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    fireEvent.click(await form.findByText('Счета и графики оплаты'));
    fireEvent.click(form.getByRole('button', { name: 'Приостановить график' }));
    expect(await form.findByText('График приостановлен')).toBeTruthy();
    expect(form.getByText('Возобновите приостановленные графики рассрочки.')).toBeTruthy();
    expect(apiService.changeContractTerminationInstallmentSuspension).toHaveBeenNthCalledWith(
      1, 77, 72, expect.objectContaining({ suspended: true, draftId: 'draft-pause', reviewedVersion: 'schedule-review' }), expect.any(AbortSignal),
    );
    fireEvent.click(form.getByRole('button', { name: 'Возобновить сотрудничество' }));
    await waitFor(() => expect(form.queryByText('График приостановлен')).toBeNull());
    expect(form.queryByText('Возобновите приостановленные графики рассрочки.')).toBeNull();
    expect(apiService.changeContractTerminationInstallmentSuspension).toHaveBeenNthCalledWith(
      2, 77, 72, expect.objectContaining({ suspended: false, suspensionId: 'pause-id' }), expect.any(AbortSignal),
    );
    expect(form.queryByRole('button', { name: 'Приостановить график' })).toBeNull();
  });

  it('uploads a written confirmation through the case workflow and saves its exact document in the draft', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCases).mockResolvedValue({
      items: [{ id: 55, title: evidence.caseTitle, canUpload: true }], hasMore: false,
    });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([]);
    vi.mocked(apiService.uploadCaseDocument).mockResolvedValue({ ...evidenceDocument, originalFileName: 'signed.pdf', version: 1 });
    vi.mocked(apiService.saveContractTerminationDraft).mockResolvedValue({
      id: 'uploaded-draft', version: 'draft-v1', step: 'Conditions', needsReview: false,
      updatedAtUtc: '2026-05-21T12:00:00Z', confirmation: { ...evidence, fileName: 'signed.pdf', version: 1 },
    });
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/нет счетов с неоплаченным остатком/);
    fireEvent.click(form.getByRole('button', { name: 'Выбрать или загрузить документ' }));
    fireEvent.change(await form.findByLabelText('Дело'), { target: { value: '55' } });
    const file = new File(['synthetic signed letter'], 'signed.pdf', { type: 'application/pdf' });
    fireEvent.change(await form.findByLabelText('Загрузить письмо или соглашение'), { target: { files: [file] } });
    await form.findByText(/signed.pdf, версия 1/);
    expect(apiService.uploadCaseDocument).toHaveBeenCalledWith(55, file, {
      documentType: 'Письменное подтверждение расторжения', status: 'Получен',
    });
    fireEvent.click(form.getByRole('button', { name: 'Сохранить черновик' }));
    await waitFor(() => expect(apiService.saveContractTerminationDraft).toHaveBeenCalledWith(77,
      expect.objectContaining({ confirmationDocumentId: 171, clearConfirmation: false }), expect.any(AbortSignal)));
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('preserves the draft and requires a new decision after the server rejects a stale review', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: true, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 23_000, version: 'old-version', draft: closingDraft })
      .mockResolvedValue({ hasUnpaidInvoices: true, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 23_000, version: 'updated-version', draft: closingDraft });
    vi.mocked(apiService.terminateContract)
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Состав счетов изменился'))
      .mockResolvedValue({ ...contractFixture, status: 'Terminated' } as Contract);
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/Счетов с неоплаченным остатком: 2/);
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Согласованные условия' } });
    fireEvent.change(form.getByLabelText('Финансовые условия'), { target: { value: 'Погасить остаток отдельно' } });
    await chooseTerminationEvidence(form);
    await submitReadyTermination(form);
    expect(await form.findByText(/Сверьте обновлённые сведения/)).toBeTruthy();
    expect(apiService.terminateContract).toHaveBeenCalledTimes(1);
    const button = form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect((form.getByLabelText('Финансовые условия') as HTMLTextAreaElement).value).toBe('Погасить остаток отдельно');
    fireEvent.click(button);
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledTimes(2));
    expect(apiService.terminateContract).toHaveBeenNthCalledWith(1, 77, expect.any(String),
      'Согласованные условия', null, 'Погасить остаток отдельно', 'old-version', closingDraft, 171, closingVersionId);
    expect(apiService.terminateContract).toHaveBeenNthCalledWith(2, 77, expect.any(String),
      'Согласованные условия', null, 'Погасить остаток отдельно', 'updated-version', closingDraft, 171, closingVersionId);
    expect(dialogConfirmMock).toHaveBeenCalledTimes(2);
  });

  it('saves incomplete conditions and restores them after reopening the contract without revealing invoice amounts', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    rolePermissionsResult.accounts.canView = false;
    const savedDraft = {
      id: 'draft-id', version: 'draft-v1', step: 'Conditions' as const,
      terminationDate: '2026-05-22T00:00:00', terms: 'Сохранённые условия',
      needsReview: true, updatedAtUtc: '2026-05-21T12:00:00Z',
    };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: true, version: 'first-review' })
      .mockResolvedValue({ hasUnpaidInvoices: true, version: 'fresh-review', draft: savedDraft });
    vi.mocked(apiService.saveContractTerminationDraft).mockResolvedValue(savedDraft);
    const first = render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/По договору есть неоплаченные счета/);
    expect(form.queryByText(/Остаток:/)).toBeNull();
    fireEvent.change(form.getByLabelText('Дата расторжения'), { target: { value: '2026-05-22' } });
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Сохранённые условия' } });
    const finish = form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' });
    expect(finish.disabled).toBe(true);
    const instructions = document.getElementById(finish.getAttribute('aria-describedby')!);
    expect(instructions?.textContent).toContain('Укажите финансовые условия.');
    expect(instructions?.textContent).toContain('Нажмите «Сохранить черновик»');
    expect(instructions?.textContent).toContain('письменное подтверждение клиента');
    expect(instructions?.textContent).toContain('подписанный акт сверки');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole('button', { name: 'Сохранить черновик' }));
    expect(await screen.findByRole('button', { name: 'Продолжить расторжение' })).toBeTruthy();
    expect(apiService.saveContractTerminationDraft).toHaveBeenCalledWith(77, {
      terminationDate: '2026-05-22', terms: 'Сохранённые условия', reason: '', financialTerms: '',
      reviewedVersion: 'first-review', draftId: undefined, draftVersion: undefined,
      confirmationDocumentId: undefined, clearConfirmation: false,
    }, expect.any(AbortSignal));
    first.unmount();

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const resumed = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await resumed.findByText(/Продолжение сохранённого черновика/);
    expect((resumed.getByLabelText('Дата расторжения') as HTMLInputElement).value).toBe('2026-05-22');
    expect((resumed.getByLabelText('Условия расторжения') as HTMLTextAreaElement).value).toBe('Сохранённые условия');
    expect(resumed.getByRole('alert').textContent).toContain('Сверьте обновлённые сведения');
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('keeps local edits but requires an explicit reload when the saved draft is newer', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    const oldDraft = {
      id: 'draft-id', version: 'draft-v1', step: 'Conditions' as const, terminationDate: '2026-05-22',
      terms: 'Ранее сохранено', needsReview: false, updatedAtUtc: '2026-05-21T12:00:00Z',
      confirmation: evidence, hasConfirmation: true,
    };
    const currentDraft = { ...oldDraft, version: 'draft-v2', terms: 'Новые условия коллеги' };
    vi.mocked(apiService.getContractTerminationCheck)
      .mockResolvedValueOnce({ hasUnpaidInvoices: false, version: 'review-1', draft: oldDraft })
      .mockResolvedValue({ hasUnpaidInvoices: false, version: 'review-2', draft: currentDraft });
    vi.mocked(apiService.saveContractTerminationDraft).mockRejectedValueOnce(new ApiHttpFailure(409, 'Черновик изменился'));
    vi.mocked(apiService.terminateContract).mockResolvedValue({ ...contractFixture, status: 'Terminated' } as Contract);

    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/Продолжение сохранённого черновика/);
    const terms = form.getByLabelText<HTMLTextAreaElement>('Условия расторжения');
    fireEvent.change(terms, { target: { value: 'Мои несохранённые правки' } });
    fireEvent.click(form.getByRole('button', { name: 'Сохранить черновик' }));

    const reload = await form.findByRole('button', { name: 'Загрузить сохранённый черновик' });
    expect(terms.value).toBe('Мои несохранённые правки');
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Сохранить черновик' }).disabled).toBe(true);
    expect(form.getByRole<HTMLButtonElement>('button', { name: 'Оформить расторжение' }).disabled).toBe(true);
    fireEvent.click(reload);
    expect(terms.value).toBe('Новые условия коллеги');
    await submitReadyTermination(form);
    await waitFor(() => expect(apiService.terminateContract).toHaveBeenCalledWith(
      77, '2026-05-22', 'Новые условия коллеги', null, null, 'review-2', currentDraft, 171, closingVersionId,
    ));
  });

  it('closes a termination draft if edit permission is revoked before confirmation resolves', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ hasUnpaidInvoices: false, version: 'reviewed', draft: closingDraft });
    let finish!: (confirmed: boolean) => void;
    dialogConfirmMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const onBack = vi.fn();
    const { rerender } = render(<ContractDetailPage contractId={77} onBack={onBack} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/нет счетов с неоплаченным остатком/);
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Условия' } });
    await chooseTerminationEvidence(form);
    await submitReadyTermination(form);
    rolePermissionsResult.contracts.canEdit = false;
    rerender(<ContractDetailPage contractId={77} onBack={onBack} />);
    expect(screen.queryByRole('dialog', { name: /Расторжение договора №/ })).toBeNull();
    await act(async () => finish(true));
    expect(apiService.getContractTerminationCheck).toHaveBeenCalledTimes(1);
    expect(apiService.terminateContract).not.toHaveBeenCalled();
  });

  it('reads the recorded termination after a lost response without submitting the same operation again', async () => {
    rolePermissionsResult.contracts.canEdit = true;
    vi.mocked(apiService.getContractTerminationCheck).mockResolvedValue({ hasUnpaidInvoices: false, version: 'reviewed', draft: closingDraft });
    const recorded = { ...contractFixture, status: 'Terminated', terminationDate: '2026-05-22', terminationTerms: 'Условия' } as Contract;
    vi.mocked(apiService.getContract).mockResolvedValueOnce(contractFixture).mockResolvedValueOnce(contractFixture).mockResolvedValue(recorded);
    vi.mocked(apiService.terminateContract).mockRejectedValueOnce(new Error('Ответ не получен'));
    render(<ContractDetailPage contractId={77} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Расторгнуть' }));
    const form = within(await screen.findByRole('dialog', { name: /Расторжение договора №/ }));
    await form.findByText(/нет счетов с неоплаченным остатком/);
    fireEvent.change(form.getByLabelText('Условия расторжения'), { target: { value: 'Условия' } });
    await chooseTerminationEvidence(form);
    await submitReadyTermination(form);
    await form.findByText(/Ответ не получен/);
    await submitReadyTermination(form);
    expect(await screen.findByRole('button', { name: 'Соглашение PDF' })).toBeTruthy();
    expect(apiService.terminateContract).toHaveBeenCalledTimes(1);
  });
});
