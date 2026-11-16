import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { AlertTriangle, ArrowLeft, Ban, Check, ChevronDown, Download, FileText, FileX, GripVertical, Loader2, Mail, Pencil, Plus, Printer, Save, Send, Settings2, UploadCloud, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useDialog } from '../../hooks/useDialog';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import { DocumentSellerPicker } from '../Documents/DocumentSellerPicker';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { apiService, type ContractAttachmentDto, type ContractRulesSettingsDto, type PagedResult } from '../../services/api';
import type { Act, ActsSummary, Contract, ContractInput, ContractLegalEntity, ContractTerminationCheck, Invoice, InvoiceSettlementSummary, Payment } from '../../types';
import { ContractCounterpartyRoleField } from './ContractCounterpartyRoleField';
import {
  CONTRACT_COUNTERPARTY_ROLE_LABELS,
  DEFAULT_CONTRACT_STATUS_LABELS,
  getContractBillingModeLabel,
  getContractEffectiveAmount,
  getContractInvoicingMetrics,
  getContractReconciliationWarnings,
  validateContractTerminationCheck,
} from '../../utils/contracts';
import { fromInputToApiDate, todayYMD, toDateInputValue, toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { useToast } from '../../hooks/useToast';
import { TableColumnSettings } from '../ui/TableColumnSettings';
import { TablePagination } from '../ui/TablePagination';
import { TableContextMenu, type TableContextMenuPosition } from '../ui/TableContextMenu';
import { AuditInfoCard } from '../ui/AuditInfoCard';
import { ObjectAuditHistoryCard } from '../ui/ObjectAuditHistoryCard';
import { CounterpartyPickerModal, type CounterpartyKind, type CounterpartySelection } from '../ui/CounterpartyPickerModal';
import { MessengerDocumentDeliveryModal } from '../Cases/MessengerDocumentDeliveryModal';
import { ElectronicSignatureModal } from '../Documents/ElectronicSignatureModal';
import { DocumentImagePrintDialog } from '../Documents/DocumentImagePrintDialog';
import { ContractTerminationDialog, type ClosedTerminationStatus, type ContractTerminationInput } from './ContractTerminationDialog';
import { contractDebtClosureRecoveryKey, readDebtClosureRecovery, type DebtClosureRecovery } from '../../utils/contractDebtClosureRecovery';
import { ContractTasksPanel, type ContractTaskListPosition } from './ContractTasksPanel';
import { ContractCommentsPanel } from './ContractCommentsPanel';
import { ContractDocumentCases, type ContractDocumentCasePosition } from './ContractDocumentCases';
import { ContractAttachments } from './ContractAttachments';
import { useContractAttachmentUpload } from './useContractAttachmentUpload';
import { ContractAddendumDialog, type UnconfirmedAddendum } from './ContractAddendumDialog';
import type { DocumentImagePrintOptions } from '../../types/documentImagePrint';

export type ContractPartiesPosition = { scope: string };
type ContractLifecycleTab = 'overview' | 'chronology';
export type ContractPaymentListPosition = {
  scope: string; page: number; type: Payment['type'] | null; search?: string; returnTab?: ContractLifecycleTab; fromTerminationAgreement?: boolean;
  fromChronologyList?: boolean;
  chronologyEvent?: string;
  openedDocumentId?: number;
};
export type ContractDocumentListPosition = {
  scope: string;
  page: number;
  relatedScope: RelatedDocumentsScope;
  search?: string;
  returnTab?: ContractLifecycleTab;
  fromChronologyList?: boolean;
  fromAccountingDocuments?: boolean;
  chronologyEvent?: string;
  openedDocumentId?: number;
} & ({
  tab: 'invoices'; outstandingType: Invoice['type'] | null; settlementType?: Invoice['type']; fromTerminationAgreement?: boolean;
  closedRemainderOnly?: boolean;
  settlementOrigin?: 'overview' | 'analytics';
} | { tab: 'acts'; signedWithDateOnly?: boolean });

interface Props {
  contractId: number;
  onBack: () => void;
  onOpenClient?: (clientId: number, position?: ContractPartiesPosition) => void;
  initialPartiesPosition?: ContractPartiesPosition;
  onOpenLegalEntity?: (id: number) => void;
  onOpenInvoiceEditor?: (invoiceId: number, position: ContractDocumentListPosition) => void;
  onOpenActEditor?: (actId: number, position: ContractDocumentListPosition) => void;
  onOpenMoneyEditor?: (paymentId: number, type: Payment['type'], position: ContractPaymentListPosition) => void;
  initialPaymentListPosition?: ContractPaymentListPosition;
  initialDocumentListPosition?: ContractDocumentListPosition;
  initialTaskListPosition?: ContractTaskListPosition;
  onOpenTask?: (taskId: number, position: ContractTaskListPosition) => void;
  initialCaseDocumentPosition?: ContractDocumentCasePosition;
  onOpenCaseDocuments?: (caseId: number, position: ContractDocumentCasePosition) => void;
}

type Tab = 'overview' | 'clients' | 'invoices' | 'acts' | 'money' | 'documents' | 'tasks' | 'comments' | 'chronology' | 'analytics' | 'history';

type ClientTableColumnKey = 'name' | 'company' | 'comment';
type InvoiceTableColumnKey = 'number' | 'client' | 'date' | 'amount' | 'paid' | 'outstanding' | 'status';
type ActTableColumnKey = 'number' | 'client' | 'date' | 'amount' | 'status';
type PaymentTableColumnKey = 'id' | 'date' | 'client' | 'description' | 'amount';
type RelatedDocumentsScope = 'contract' | 'clients';
type SettlementResult = { income: InvoiceSettlementSummary; expense: InvoiceSettlementSummary } | { error: string };
type StandaloneSettlementResult = Awaited<ReturnType<typeof apiService.getStandaloneContractSettlement>> | { error: string };
type OutstandingStandalonePayments = NonNullable<ContractTerminationCheck['standalonePayments']>;

type TabListState<T> = {
  loaded?: boolean;
  items: T[];
  total: number;
  loading: boolean;
  error: string | null;
};

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
const TABLE_STORAGE_PREFIX = 'pp.contract_detail_table';

function isConsistentInvoiceSettlement(row: InvoiceSettlementSummary | undefined): row is InvoiceSettlementSummary {
  if (!row) return false;
  const { count, paid, outstanding, outstandingInvoiceCount, cancelledOutstanding, lastPaymentInvoicePaidAmount } = row;

  if (!Number.isSafeInteger(count) || count < 0
    || !Number.isFinite(paid) || paid < 0
    || !Number.isFinite(outstanding) || outstanding < 0) return false;

  if (cancelledOutstanding !== undefined && (!Number.isFinite(cancelledOutstanding) || cancelledOutstanding < 0)) {
    return false;
  }
  if (count === 0 && (paid > 0 || outstanding > 0 || (cancelledOutstanding ?? 0) > 0)) return false;

  if (outstandingInvoiceCount !== undefined
    && (!Number.isSafeInteger(outstandingInvoiceCount) || outstandingInvoiceCount < 0
      || outstandingInvoiceCount > count || (outstandingInvoiceCount > 0) !== (outstanding > 0))) return false;

  return lastPaymentInvoicePaidAmount == null
    || (Number.isFinite(lastPaymentInvoicePaidAmount) && lastPaymentInvoicePaidAmount > 0 && lastPaymentInvoicePaidAmount <= paid);
}

type DetailTableColumn<K extends string> = {
  key: K;
  label: string;
  defaultWidth: number;
  defaultVisible?: boolean;
  align?: 'left' | 'right';
};

const CLIENT_TABLE_COLUMNS: DetailTableColumn<ClientTableColumnKey>[] = [
  { key: 'name', label: 'Контрагент', defaultWidth: 260 },
  { key: 'company', label: 'Компания / реквизиты', defaultWidth: 220 },
  { key: 'comment', label: 'Комментарий', defaultWidth: 320 },
];

const INVOICE_TABLE_COLUMNS: DetailTableColumn<InvoiceTableColumnKey>[] = [
  { key: 'number', label: 'Номер счета', defaultWidth: 180 },
  { key: 'client', label: 'Клиент', defaultWidth: 220 },
  { key: 'date', label: 'Дата', defaultWidth: 140 },
  { key: 'amount', label: 'Сумма', defaultWidth: 160, align: 'right' },
  { key: 'paid', label: 'Оплачено', defaultWidth: 140, align: 'right' },
  { key: 'outstanding', label: 'Остаток к оплате', defaultWidth: 160, align: 'right' },
  { key: 'status', label: 'Статус оплаты', defaultWidth: 180 },
];

const invoicePaymentStatus: Record<Invoice['status'], string> = {
  Pending: 'Ожидает оплаты',
  Processing: 'Частично оплачен',
  Completed: 'Оплачен',
  Overdue: 'Просрочен',
  Cancelled: 'Аннулирован',
};

function getContractInvoicePaymentStatus(invoice: Invoice) {
  if (invoice.status !== 'Cancelled' && invoice.outstandingAmount === 0 && (invoice.closedRemainderAmount ?? 0) > 0) {
    return 'Остаток закрыт';
  }
  return invoicePaymentStatus[invoice.status] ?? '—';
}

const ACT_TABLE_COLUMNS: DetailTableColumn<ActTableColumnKey>[] = [
  { key: 'number', label: 'Номер акта', defaultWidth: 180 },
  { key: 'client', label: 'Клиент', defaultWidth: 220 },
  { key: 'date', label: 'Дата', defaultWidth: 140 },
  { key: 'amount', label: 'Сумма', defaultWidth: 160, align: 'right' },
  { key: 'status', label: 'Статус', defaultWidth: 180 },
];

const PAYMENT_TABLE_COLUMNS: DetailTableColumn<PaymentTableColumnKey>[] = [
  { key: 'id', label: 'ID', defaultWidth: 120 },
  { key: 'date', label: 'Дата', defaultWidth: 140 },
  { key: 'client', label: 'Клиент', defaultWidth: 220 },
  { key: 'description', label: 'Описание', defaultWidth: 300 },
  { key: 'amount', label: 'Сумма', defaultWidth: 160, align: 'right' },
];

function mapVisibleColumns<K extends string>(
  columns: DetailTableColumn<K>[],
  orderedVisibleColumns: K[],
): DetailTableColumn<K>[] {
  const columnMap = new Map(columns.map((column) => [column.key, column]));
  return orderedVisibleColumns.flatMap((columnKey) => {
    const column = columnMap.get(columnKey);
    return column ? [column] : [];
  });
}

const tabLabels: Record<Tab, string> = {
  overview: 'Обзор',
  clients: 'Стороны',
  invoices: 'Счета',
  acts: 'Акты',
  money: 'Деньги',
  documents: 'Документы',
  tasks: 'Задачи',
  comments: 'Комментарии',
  chronology: 'Хронология',
  analytics: 'Аналитика',
  history: 'История',
};

function createTabListState<T>(): TabListState<T> {
  return {
    items: [],
    total: 0,
    loading: false,
    error: null,
  };
}

function confirmContractDocumentPage(
  response: PagedResult<{ id: number }>, page: number, pageSize: number, errorMessage: string,
) {
  if (!Array.isArray(response?.items) || response.page !== page || response.pageSize !== pageSize
    || !Number.isSafeInteger(response.total) || response.total < 0
    || response.items.length > pageSize || response.items.some(item => !Number.isSafeInteger(item?.id) || item.id <= 0)
    || new Set(response.items.map(item => item.id)).size !== response.items.length) {
    throw new Error(errorMessage);
  }
  return Math.max(1, Math.ceil(response.total / pageSize));
}

function ContractDocumentSearch({ label, search, onSearch }: {
  label: string; search: string; onSearch: (value: string) => void;
}) {
  const [input, setInput] = useState({ search, draft: search });
  if (input.search !== search) setInput({ search, draft: search });
  return (
    <form className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm" onSubmit={event => {
      event.preventDefault();
      onSearch(input.draft.trim());
    }}>
      <input type="search" aria-label={label} placeholder={label} value={input.draft} maxLength={255}
        onChange={event => setInput({ search, draft: event.target.value })} className="min-w-0 rounded border px-2 py-1" />
      <button type="submit" className="rounded border px-2 py-1">Найти</button>
      {search && <button type="button" className="rounded border px-2 py-1" onClick={() => onSearch('')}>Сбросить поиск</button>}
    </form>
  );
}

const formatDate = (value?: string | null) => (value ? (toRuDate(value) || value) : '—');
const formatAmount = (value?: number | null) =>
  typeof value === 'number' ? value.toLocaleString('ru-RU') : '—';

const formatAmountInput = (value?: number | null) => (typeof value === 'number' ? String(value) : '');

function hasSavedTermination(contract: Contract | null | undefined, id: number): contract is Contract {
  return contract?.id === id && contract.status === 'Terminated'
    && typeof contract.terminationDate === 'string' && Boolean(toDateInputValue(contract.terminationDate))
    && typeof contract.terminationTerms === 'string' && Boolean(contract.terminationTerms.trim());
}

const terminationMoney = new Intl.NumberFormat('ru-RU', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });

function matchesTerminationRequest(contract: Contract | null | undefined, id: number, input: ContractTerminationInput) {
  if (!hasSavedTermination(contract, id) || toDateInputValue(contract.terminationDate) !== input.date
    || contract.terminationTerms !== input.terms || (contract.terminationReason ?? null) !== input.reason) return false;

  const financialTerms = contract.terminationFinancialTerms ?? null;
  if (!input.settlement) return financialTerms === input.financialTerms;
  if (typeof financialTerms !== 'string' || !financialTerms) return false;

  // The server writes the calculated summary on the first line, followed by any user-entered notes.
  const [calculation, ...notes] = financialTerms.split('\n');
  if (notes.join('\n') !== (input.financialTerms ?? '')) return false;
  const agreed = /^Согласованная сумма: ([\d\s]+,\d{2}) ₽\. Учтено оплат: /u.exec(calculation)?.[1];
  if (agreed?.replace(/\s/gu, '') !== terminationMoney.format(input.settlement.agreedAmount)) return false;

  const offsets = [...calculation.matchAll(/\. К зачёту: ([^.]+) ₽\./gu)];
  const expectedOffset = input.settlement.overpaymentToOffset ?? 0;
  return expectedOffset > 0
    ? offsets.length === 1 && offsets[0][1].replace(/\s/gu, '') === terminationMoney.format(expectedOffset)
    : offsets.length === 0;
}

const cancellableContractStatuses: Array<NonNullable<Contract['status']>> = [
  'Draft',
  'NotSigned',
  'RequiresClientSignature',
  'OnApproval',
  'Approved',
  'ApprovalRejected',
  'NeedsCorrection',
  'OnSigning',
];

function parseAmountInput(value: string): number | null | undefined {
  const normalized = value.replace(/\s+/g, '').replace(',', '.').trim();
  if (!normalized) return null;

  const parsed = Number(normalized);
  if (Number.isNaN(parsed) || parsed < 0) return undefined;

  return parsed;
}

function getContractLegalEntityName(entity: Pick<ContractLegalEntity, 'id' | 'shortName' | 'fullName'>): string {
  return entity.shortName?.trim() || entity.fullName?.trim() || `Юрлицо #${entity.id}`;
}

export function ContractDetailPage({
  contractId,
  onBack,
  onOpenClient,
  initialPartiesPosition,
  onOpenLegalEntity,
  onOpenInvoiceEditor,
  onOpenActEditor,
  onOpenMoneyEditor,
  initialPaymentListPosition,
  initialDocumentListPosition,
  onOpenTask,
  initialTaskListPosition,
  initialCaseDocumentPosition,
  onOpenCaseDocuments,
}: Props) {
  const { user } = useAuth();
  const isAdmin = (user?.role?.name ?? '').toLowerCase() === 'admin';
  const toast = useToast();
  const { prompt } = useDialog();
  const rolePermissions = useRolePermissions(user?.role?.id);
  const canView = rolePermissions.contracts.canView;
  const canExport = rolePermissions.contracts.canExport;
  const canViewClients = rolePermissions.clients.canView;
  const canViewLegalEntities = rolePermissions.legalEntities.canView;
  const canViewInvoices = rolePermissions.accounts.canView;
  const canViewActs = rolePermissions.acts.canView;
  const canViewPayments = rolePermissions.payments.canView;
  const canViewTasks = rolePermissions.tasks.canView;
  const canViewAudit = isAdmin || rolePermissions.audit?.canView === true;
  const allowedCounterpartyScopes = useMemo<CounterpartyKind[]>(() => {
    const scopes: CounterpartyKind[] = [];
    if (canViewClients) scopes.push('client');
    if (canViewLegalEntities) scopes.push('legalEntity');
    return scopes;
  }, [canViewClients, canViewLegalEntities]);
  const canSelectCounterparties = allowedCounterpartyScopes.length > 0;
  const requiresFinancialActionReason = Boolean(user?.requiresFinancialActionReason);
  const canEditContract = canView && (isAdmin || rolePermissions.contracts.canEdit);
  const detailScope = JSON.stringify([contractId, user?.id, user?.role?.id, canView, canEditContract, rolePermissions.contracts.viewScope]);
  const detailScopeRef = useRef(detailScope);
  detailScopeRef.current = detailScope;
  const [contractState, setContractState] = useState<{ scope: string; value: Contract | null }>({ scope: detailScope, value: null });
  const [editScope, setEditScope] = useState<string | null>(null);
  const [editSnapshot, setEditSnapshot] = useState<{ scope: string; contract: Contract; amountInput: string } | null>(null);
  const editOwner = useDocumentDeliveryOwner(detailScope);
  const editMode = canEditContract && editScope === editOwner.scope;
  const saving = editOwner.busy;
  const contract = !editMode && editSnapshot?.scope === detailScope ? editSnapshot.contract
    : contractState.scope === detailScope ? contractState.value : null;
  const setContract = useCallback((next: Contract | null | ((previous: Contract | null) => Contract | null)) => {
    if (detailScopeRef.current !== detailScope) return;
    setContractState(previous => {
      if (detailScopeRef.current !== detailScope) return previous;
      const current = previous.scope === detailScope ? previous.value : null;
      const value = typeof next === 'function' ? next(current) : next;
      return previous.scope === detailScope && previous.value === value ? previous : { scope: detailScope, value };
    });
  }, [detailScope]);
  const [loadError, setLoadError] = useState<{ scope: string; message: string } | null>(null);
  const [contractRules, setContractRules] = useState<ContractRulesSettingsDto>({
    autoGenerateWhenEmpty: true,
    allowManualNumberEdit: true,
  });
  const [amountInput, setAmountInput] = useState('');
  const paymentListScope = JSON.stringify([detailScope, rolePermissions.payments]);
  const paymentReturn = canViewPayments && initialPaymentListPosition?.scope === paymentListScope
    ? initialPaymentListPosition : undefined;
  const invoiceListScope = JSON.stringify([detailScope, rolePermissions.accounts]);
  const actListScope = JSON.stringify([detailScope, rolePermissions.acts]);
  const invoiceReturn = canViewInvoices && initialDocumentListPosition?.tab === 'invoices'
    && initialDocumentListPosition.scope === invoiceListScope ? initialDocumentListPosition : undefined;
  const actReturn = canViewActs && initialDocumentListPosition?.tab === 'acts'
    && initialDocumentListPosition.scope === actListScope ? initialDocumentListPosition : undefined;
  const returnPosition = paymentReturn ?? invoiceReturn ?? actReturn;
  const partiesScope = JSON.stringify([detailScope, rolePermissions.clients]);
  const restoreParties = canViewClients && initialPartiesPosition?.scope === partiesScope;
  const caseDocumentScope = JSON.stringify([editOwner.scope, rolePermissions.cases]);
  const caseDocumentReturn = rolePermissions.cases?.canView && initialCaseDocumentPosition?.scope === caseDocumentScope
    ? initialCaseDocumentPosition : undefined;
  const taskListScope = JSON.stringify([editOwner.scope, rolePermissions.tasks]);
  const taskReturn = canViewTasks && initialTaskListPosition?.scope === taskListScope ? initialTaskListPosition : undefined;
  const [activeTab, setActiveTab] = useState<Tab>(() => returnPosition?.returnTab
    ?? (paymentReturn ? 'money' : invoiceReturn ? 'invoices' : actReturn ? 'acts'
      : restoreParties ? 'clients' : caseDocumentReturn ? 'documents' : taskReturn ? 'tasks' : 'overview'));
  const [chronologyListOrigin, setChronologyListOrigin] = useState<{ tab: 'invoices' | 'acts' | 'money'; scope: string } | null>(() =>
    paymentReturn?.fromChronologyList ? { tab: 'money', scope: paymentListScope }
      : invoiceReturn?.fromChronologyList ? { tab: 'invoices', scope: invoiceListScope }
        : actReturn?.fromChronologyList ? { tab: 'acts', scope: actListScope } : null);
  const activeFinancialScope = activeTab === 'invoices' && canViewInvoices ? invoiceListScope
    : activeTab === 'acts' && canViewActs ? actListScope : activeTab === 'money' && canViewPayments ? paymentListScope : null;
  const canReturnToChronology = chronologyListOrigin?.tab === activeTab && chronologyListOrigin.scope === activeFinancialScope;
  useEffect(() => {
    if (chronologyListOrigin && !canReturnToChronology) setChronologyListOrigin(null);
  }, [chronologyListOrigin, canReturnToChronology]);
  const [accountingDocumentOrigin, setAccountingDocumentOrigin] = useState<{ tab: 'invoices' | 'acts'; scope: string } | null>(() =>
    invoiceReturn?.fromAccountingDocuments ? { tab: 'invoices', scope: invoiceListScope }
      : actReturn?.fromAccountingDocuments ? { tab: 'acts', scope: actListScope } : null);
  const canReturnToAccountingDocuments = accountingDocumentOrigin?.tab === activeTab && (
    (activeTab === 'invoices' && canViewInvoices && accountingDocumentOrigin.scope === invoiceListScope)
    || (activeTab === 'acts' && canViewActs && accountingDocumentOrigin.scope === actListScope));
  useEffect(() => {
    if (accountingDocumentOrigin && !canReturnToAccountingDocuments) setAccountingDocumentOrigin(null);
  }, [accountingDocumentOrigin, canReturnToAccountingDocuments]);
  const [settlementRevision, setSettlementRevision] = useState(0);
  const [invoiceSummaryRevision, setInvoiceSummaryRevision] = useState(0);
  const [standaloneSummaryRevision, setStandaloneSummaryRevision] = useState(0);
  const [actSummaryRevision, setActSummaryRevision] = useState(0);
  const [settlement, setSettlement] = useState<{ key: string; result: SettlementResult } | null>(null);
  const settlementKey = JSON.stringify([detailScope, rolePermissions.accounts, contract?.updatedAt, contract?.auditUpdatedAt, settlementRevision, invoiceSummaryRevision]);
  const showFinancialSummaries = (activeTab === 'chronology' || activeTab === 'analytics' || (activeTab === 'overview' && !editMode))
    && contract?.id === contractId;
  const showAccountingSummaries = showFinancialSummaries || (contract?.id === contractId && activeTab === 'documents');
  const canCreateTerminationAgreement = hasSavedTermination(contract, contractId);
  const showAgreementSettlement = contract?.id === contractId && activeTab === 'documents' && canCreateTerminationAgreement;
  const [agreementList, setAgreementList] = useState<{ tab: 'invoices' | 'money'; scope: string } | null>(() =>
    paymentReturn?.fromTerminationAgreement ? { tab: 'money', scope: paymentListScope }
      : invoiceReturn?.fromTerminationAgreement ? { tab: 'invoices', scope: invoiceListScope } : null);
  const currentAgreementListScope = activeTab === 'invoices' && canViewInvoices ? invoiceListScope
    : activeTab === 'money' && canViewPayments ? paymentListScope : null;
  const isAgreementList = agreementList !== null && agreementList.tab === activeTab
    && agreementList.scope === currentAgreementListScope;
  const canReturnToAgreement = isAgreementList && contract?.id === contractId && canCreateTerminationAgreement;
  useEffect(() => {
    if (agreementList && !isAgreementList) setAgreementList(null);
  }, [agreementList, isAgreementList]);
  const showSettlement = showAccountingSummaries && canViewInvoices;
  const settlementResult = showSettlement && settlement?.key === settlementKey ? settlement.result : null;
  const [standaloneSettlement, setStandaloneSettlement] = useState<{ key: string; result: StandaloneSettlementResult } | null>(null);
  const standaloneKey = JSON.stringify([detailScope, rolePermissions.payments, contract?.updatedAt, contract?.auditUpdatedAt, settlementRevision, standaloneSummaryRevision]);
  const showStandaloneSettlement = (showFinancialSummaries || showAgreementSettlement) && canViewPayments;
  const standaloneResult = showStandaloneSettlement && standaloneSettlement?.key === standaloneKey ? standaloneSettlement.result : null;
  const [outstandingPaymentsScope, setOutstandingPaymentsScope] = useState<string | null>(null);
  const [outstandingPayments, setOutstandingPayments] = useState<{
    key: string; result: { payments: OutstandingStandalonePayments; restricted: boolean } | { error: string };
  } | null>(null);
  const showOutstandingPayments = showAgreementSettlement && canViewPayments && outstandingPaymentsScope === paymentListScope;
  const outstandingPaymentsKey = JSON.stringify([standaloneKey, rolePermissions.accounts]);
  const outstandingPaymentsResult = showOutstandingPayments && outstandingPayments?.key === outstandingPaymentsKey
    ? outstandingPayments.result : null;
  const reconciliationReturn = useRef<string | null>(null);
  useEffect(() => {
    if (!showOutstandingPayments) return;
    const refreshOnReturn = () => {
      if (reconciliationReturn.current !== outstandingPaymentsKey) return;
      reconciliationReturn.current = null;
      setSettlementRevision(value => value + 1);
    };
    window.addEventListener('focus', refreshOnReturn);
    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      reconciliationReturn.current = null;
    };
  }, [showOutstandingPayments, outstandingPaymentsKey]);
  useEffect(() => {
    if (!showOutstandingPayments) {
      setOutstandingPayments(null);
      return;
    }
    const controller = new AbortController();
    void apiService.getContractTerminationCheck(contractId, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        const check = validateContractTerminationCheck(result, contractId);
        const payments = (check.standalonePayments ?? []).filter(payment => payment.outstanding > 0 || payment.requiresInvoiceLinkReview);
        setOutstandingPayments({ key: outstandingPaymentsKey,
          result: { payments, restricted: check.hasRestrictedStandalonePayments === true } });
      }
    }).catch(error => {
      if (!controller.signal.aborted) setOutstandingPayments({ key: outstandingPaymentsKey,
        result: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить платежи для сверки.') } });
    });
    return () => controller.abort();
  }, [contractId, showOutstandingPayments, outstandingPaymentsKey]);
  useEffect(() => {
    if (!showStandaloneSettlement) return;
    const controller = new AbortController();
    void apiService.getStandaloneContractSettlement(contractId, controller.signal).then(response => {
      if (controller.signal.aborted) return;
      const valid = Array.isArray(response) && response.every(row =>
        row && (row.type === 'Income' || row.type === 'Expense')
        && Number.isFinite(row.paid) && row.paid >= 0)
        && new Set(response.map(row => row.type)).size === response.length;
      const result = valid ? response : { error: 'Не удалось подтвердить итоги по отдельным платежам.' };
      setStandaloneSettlement({ key: standaloneKey, result });
    }).catch(error => {
      if (!controller.signal.aborted) setStandaloneSettlement({
        key: standaloneKey, result: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить отдельные платежи.') },
      });
    });
    return () => controller.abort();
  }, [contractId, showStandaloneSettlement, standaloneKey]);
  const [actSummary, setActSummary] = useState<{ key: string; result: ActsSummary | { error: true } } | null>(null);
  const actSummaryKey = JSON.stringify([detailScope, rolePermissions.acts, contract?.updatedAt, contract?.auditUpdatedAt, settlementRevision, actSummaryRevision]);
  const showActSummary = showAccountingSummaries && canViewActs;
  const actSummaryResult = showActSummary && actSummary?.key === actSummaryKey ? actSummary.result : null;
  const loadedActSummary = actSummaryResult && !('error' in actSummaryResult) ? actSummaryResult : null;
  const actSummaryFailed = actSummaryResult !== null && 'error' in actSummaryResult;
  const accountingInvoiceCount = settlementResult && !('error' in settlementResult)
    ? settlementResult.income.count + settlementResult.expense.count : null;
  const accountingActCount = loadedActSummary && Number.isInteger(loadedActSummary.totalCount) && loadedActSummary.totalCount >= 0
    ? loadedActSummary.totalCount : null;
  const accountingCountId = useId();
  useEffect(() => {
    if (!showActSummary) return;
    const controller = new AbortController();
    void apiService.getActsSummary({ contractId }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setActSummary({ key: actSummaryKey, result });
    }).catch(() => {
      if (!controller.signal.aborted) setActSummary({ key: actSummaryKey, result: { error: true } });
    });
    return () => controller.abort();
  }, [contractId, showActSummary, actSummaryKey]);
  useEffect(() => {
    if (!showSettlement) return;
    const controller = new AbortController();
    void apiService.getInvoicesSummary({ contractId }, { signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      const { incomeSettlement: income, expenseSettlement: expense } = response ?? {};
      const result = isConsistentInvoiceSettlement(income) && isConsistentInvoiceSettlement(expense)
        ? { income, expense } : { error: 'Сводка оплат по договору недоступна.' };
      setSettlement({ key: settlementKey, result });
    }).catch(error => {
      if (!controller.signal.aborted) setSettlement({
        key: settlementKey, result: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить оплаты и остатки.') },
      });
    });
    return () => controller.abort();
  }, [contractId, settlementKey, showSettlement]);
  const [loading, setLoading] = useState(true);
  const [workflowSaving, setWorkflowSaving] = useState(false);
  const canCancelInstallments = canViewInvoices && (isAdmin || rolePermissions.accounts.canEdit);
  const terminationOwner = useDocumentDeliveryOwner(JSON.stringify([detailScope, canCancelInstallments, canViewInvoices,
    rolePermissions.accounts.viewScope, canViewPayments, rolePermissions.payments.viewScope,
    requiresFinancialActionReason, contract?.status, contract?.updatedAt]));
  const [terminationRequest, setTerminationRequest] = useState<{ scope: string; owner: DocumentDeliveryRead; recoveryKey: string | null } | null>(null);
  const [debtClosureRecovery, setDebtClosureRecovery] = useState<DebtClosureRecovery | null>(null);
  useEffect(() => {
    setTerminationRequest(null);
    setDebtClosureRecovery(null);
  }, [terminationOwner.scope]);
  const addendumOwner = useDocumentDeliveryOwner(JSON.stringify([detailScope, canExport, contract?.status, contract?.updatedAt, editMode]));
  const [addendumRequest, setAddendumRequest] = useState<DocumentDeliveryRead | null>(null);
  const [addendumRecovery, setAddendumRecovery] = useState<{ scope: string; value: UnconfirmedAddendum } | null>(null);
  const currentAddendumRecovery = addendumRecovery?.scope === addendumOwner.scope ? addendumRecovery.value : undefined;
  const [attachmentsRevision, setAttachmentsRevision] = useState(0);
  const attachmentUpload = useContractAttachmentUpload(contractId, detailScope, canEditContract,
    () => setAttachmentsRevision(value => value + 1));
  useEffect(() => {
    setAddendumRequest(null);
    setAddendumRecovery(null);
  }, [addendumOwner.scope]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [messengerDeliveryOpen, setMessengerDeliveryOpen] = useState<string | null>(null);
  const [electronicSignatureOpen, setElectronicSignatureOpen] = useState<string | null>(null);
  const printOwner = useDocumentDeliveryOwner(JSON.stringify([detailScope, canExport]));
  const printScope = printOwner.scope;
  const [savedAddendum, setSavedAddendum] = useState<{ scope: string; attachment: ContractAttachmentDto } | null>(null);
  useEffect(() => { setSavedAddendum(null); }, [printScope]);
  const documentSaving = printOwner.busy;
  const printScopeRef = useRef(printScope);
  printScopeRef.current = printScope;
  const canSendToDisk = canView && canExport && (isAdmin || Boolean(rolePermissions.yandexDisk?.canView && rolePermissions.yandexDisk?.canCreate));
  const deliveryScope = JSON.stringify([printScope, contract?.id, contract?.updatedAt, contract?.auditUpdatedAt,
    contract?.clients.map(c => c.id), isAdmin, canSendToDisk, rolePermissions.yandexDisk?.viewScope]);
  const delivery = useDocumentDeliveryOwner(deliveryScope);
  const documentActionBusy = documentSaving || delivery.busy;
  useEffect(() => { setMessengerDeliveryOpen(null); setElectronicSignatureOpen(null); }, [delivery.scope]);
  const printGeneration = useRef(0);
  const [imagePrintRequest, setImagePrintRequest] = useState<{
    documentId: number; scope: string; generation: number; format: 'print' | 'word' | 'pdf';
    initialOptions: DocumentImagePrintOptions; owner: DocumentDeliveryRead;
  } | null>(null);
  useEffect(() => { setImagePrintRequest(null); }, [printScope]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const visibleTabs = useMemo(
    () =>
      (Object.keys(tabLabels) as Tab[]).filter((tab) => {
        if (tab === 'invoices') return canViewInvoices;
        if (tab === 'acts') return canViewActs;
        if (tab === 'money') return canViewPayments;
        if (tab === 'tasks') return canViewTasks;
        if (tab === 'history') return canViewAudit;
        if (tab === 'analytics') return canViewInvoices || canViewActs || canViewPayments;
        return true;
      }),
    [canViewActs, canViewAudit, canViewInvoices, canViewPayments, canViewTasks],
  );

  const {
    columnOrder: clientColumnOrder,
    orderedVisibleColumns: clientOrderedVisibleColumns,
    visibleColumns: clientVisibleColumns,
    draggingColumn: draggingClientColumn,
    toggleColumn: toggleClientColumn,
    moveColumn: moveClientColumn,
    handleColumnDragStart: handleClientColumnDragStart,
    handleColumnDragOver: handleClientColumnDragOver,
    handleColumnDrop: handleClientColumnDrop,
    handleColumnDragEnd: handleClientColumnDragEnd,
    handleResizeStart: handleClientResizeStart,
    getColumnWidth: getClientColumnWidth,
    getTableWidth: getClientTableWidth,
    resetTableSettings: resetClientTableSettings,
  } = usePersistedTableSettings<ClientTableColumnKey>({
    storageKey: `${TABLE_STORAGE_PREFIX}.clients.${user?.id ?? 'guest'}.v1`,
    settingsKey: 'contract_detail_clients_table',
    columns: CLIENT_TABLE_COLUMNS.map(({ key, defaultVisible, defaultWidth }) => ({
      key,
      defaultVisible,
      defaultWidth,
    })),
    defaultPageSize: PAGE_SIZE_OPTIONS[0],
    minColumnWidth: 110,
  });

  const {
    columnOrder: invoiceColumnOrder,
    orderedVisibleColumns: invoiceOrderedVisibleColumns,
    visibleColumns: invoiceVisibleColumns,
    pageSize: invoicePageSize,
    setPageSize: setInvoicePageSize,
    draggingColumn: draggingInvoiceColumn,
    toggleColumn: toggleInvoiceColumn,
    moveColumn: moveInvoiceColumn,
    handleColumnDragStart: handleInvoiceColumnDragStart,
    handleColumnDragOver: handleInvoiceColumnDragOver,
    handleColumnDrop: handleInvoiceColumnDrop,
    handleColumnDragEnd: handleInvoiceColumnDragEnd,
    handleResizeStart: handleInvoiceResizeStart,
    getColumnWidth: getInvoiceColumnWidth,
    getTableWidth: getInvoiceTableWidth,
    resetTableSettings: resetInvoiceTableSettings,
  } = usePersistedTableSettings<InvoiceTableColumnKey>({
    storageKey: `${TABLE_STORAGE_PREFIX}.invoices.${user?.id ?? 'guest'}.v1`,
    settingsKey: 'contract_detail_invoices_table',
    columns: INVOICE_TABLE_COLUMNS.map(({ key, defaultVisible, defaultWidth }) => ({
      key,
      defaultVisible,
      defaultWidth,
    })),
    defaultPageSize: PAGE_SIZE_OPTIONS[0],
    minColumnWidth: 110,
  });

  const {
    columnOrder: actColumnOrder,
    orderedVisibleColumns: actOrderedVisibleColumns,
    visibleColumns: actVisibleColumns,
    pageSize: actPageSize,
    setPageSize: setActPageSize,
    draggingColumn: draggingActColumn,
    toggleColumn: toggleActColumn,
    moveColumn: moveActColumn,
    handleColumnDragStart: handleActColumnDragStart,
    handleColumnDragOver: handleActColumnDragOver,
    handleColumnDrop: handleActColumnDrop,
    handleColumnDragEnd: handleActColumnDragEnd,
    handleResizeStart: handleActResizeStart,
    getColumnWidth: getActColumnWidth,
    getTableWidth: getActTableWidth,
    resetTableSettings: resetActTableSettings,
  } = usePersistedTableSettings<ActTableColumnKey>({
    storageKey: `${TABLE_STORAGE_PREFIX}.acts.${user?.id ?? 'guest'}.v1`,
    settingsKey: 'contract_detail_acts_table',
    columns: ACT_TABLE_COLUMNS.map(({ key, defaultVisible, defaultWidth }) => ({
      key,
      defaultVisible,
      defaultWidth,
    })),
    defaultPageSize: PAGE_SIZE_OPTIONS[0],
    minColumnWidth: 110,
  });

  const {
    columnOrder: paymentColumnOrder,
    orderedVisibleColumns: paymentOrderedVisibleColumns,
    visibleColumns: paymentVisibleColumns,
    pageSize: paymentPageSize,
    setPageSize: setPaymentPageSize,
    draggingColumn: draggingPaymentColumn,
    toggleColumn: togglePaymentColumn,
    moveColumn: movePaymentColumn,
    handleColumnDragStart: handlePaymentColumnDragStart,
    handleColumnDragOver: handlePaymentColumnDragOver,
    handleColumnDrop: handlePaymentColumnDrop,
    handleColumnDragEnd: handlePaymentColumnDragEnd,
    handleResizeStart: handlePaymentResizeStart,
    getColumnWidth: getPaymentColumnWidth,
    getTableWidth: getPaymentTableWidth,
    resetTableSettings: resetPaymentTableSettings,
  } = usePersistedTableSettings<PaymentTableColumnKey>({
    storageKey: `${TABLE_STORAGE_PREFIX}.payments.${user?.id ?? 'guest'}.v1`,
    settingsKey: 'contract_detail_payments_table',
    columns: PAYMENT_TABLE_COLUMNS.map(({ key, defaultVisible, defaultWidth }) => ({
      key,
      defaultVisible,
      defaultWidth,
    })),
    defaultPageSize: PAGE_SIZE_OPTIONS[0],
    minColumnWidth: 110,
  });

  const [invoicePosition, setInvoicePosition] = useState(() => ({
    scope: invoiceListScope, page: invoiceReturn?.page ?? 1,
    relatedScope: invoiceReturn?.relatedScope ?? 'contract' as RelatedDocumentsScope,
    outstandingType: invoiceReturn?.outstandingType ?? null,
    settlementType: invoiceReturn?.settlementType,
    closedRemainderOnly: invoiceReturn?.closedRemainderOnly ?? false,
    search: invoiceReturn?.search ?? '',
  }));
  const invoicePage = invoicePosition.scope === invoiceListScope ? invoicePosition.page : 1;
  const invoiceScope = invoicePosition.scope === invoiceListScope ? invoicePosition.relatedScope : 'contract';
  const outstandingInvoiceType = invoicePosition.scope === invoiceListScope ? invoicePosition.outstandingType : null;
  const settlementInvoiceType = invoicePosition.scope === invoiceListScope ? invoicePosition.settlementType : undefined;
  const closedRemainderOnly = invoicePosition.scope === invoiceListScope && invoicePosition.closedRemainderOnly;
  const [settlementOrigin, setSettlementOrigin] = useState(() => (invoiceReturn?.outstandingType || invoiceReturn?.closedRemainderOnly) && invoiceReturn.settlementOrigin
    ? { scope: invoiceListScope, tab: invoiceReturn.settlementOrigin } : null);
  const returnToSettlement = activeTab === 'invoices' && canViewInvoices && (outstandingInvoiceType || closedRemainderOnly)
    && settlementOrigin?.scope === invoiceListScope ? settlementOrigin.tab : null;
  useEffect(() => {
    if (settlementOrigin && !returnToSettlement) setSettlementOrigin(null);
  }, [settlementOrigin, returnToSettlement]);
  const invoiceSearch = invoicePosition.scope === invoiceListScope ? invoicePosition.search : '';
  const setInvoicePage = (page: number) => setInvoicePosition({
    scope: invoiceListScope, page, relatedScope: invoiceScope, outstandingType: outstandingInvoiceType,
    settlementType: settlementInvoiceType, closedRemainderOnly,
    search: invoiceSearch,
  });
  const [invoiceState, setInvoiceState] = useState<TabListState<Invoice>>(() => createTabListState());
  const [invoiceListRetry, setInvoiceListRetry] = useState(0);

  const showInvoices = (scope: RelatedDocumentsScope, outstandingType: Invoice['type'] | null = null,
    settlementType?: Invoice['type'], closedRemainder = false) => {
    if (invoiceScope !== scope || invoicePage !== 1 || outstandingInvoiceType !== outstandingType
      || settlementInvoiceType !== settlementType || closedRemainderOnly !== closedRemainder || invoiceSearch || activeTab !== 'invoices') {
      setInvoiceState({ ...createTabListState<Invoice>(), loading: true });
    }
    setInvoicePosition({ scope: invoiceListScope, page: 1, relatedScope: scope, outstandingType, settlementType, closedRemainderOnly: closedRemainder, search: '' });
    setActiveTab('invoices');
  };

  const [actPosition, setActPosition] = useState(() => ({
    scope: actListScope, page: actReturn?.page ?? 1, relatedScope: actReturn?.relatedScope ?? 'contract' as RelatedDocumentsScope,
    signedWithDateOnly: actReturn?.relatedScope === 'contract' && actReturn.signedWithDateOnly === true,
    search: actReturn?.search ?? '',
  }));
  const actPage = actPosition.scope === actListScope ? actPosition.page : 1;
  const actScope = actPosition.scope === actListScope ? actPosition.relatedScope : 'contract';
  const signedActsOnly = actPosition.scope === actListScope && actPosition.signedWithDateOnly;
  const actSearch = actPosition.scope === actListScope ? actPosition.search : '';
  const setActPage = (page: number) => setActPosition({
    scope: actListScope, page, relatedScope: actScope, signedWithDateOnly: signedActsOnly, search: actSearch,
  });
  const setActScope = (relatedScope: RelatedDocumentsScope) => {
    if (actScope === relatedScope && !signedActsOnly) return;
    setActPosition({ scope: actListScope, page: 1, relatedScope, signedWithDateOnly: false, search: '' });
  };
  const [actState, setActState] = useState<TabListState<Act>>(() => createTabListState());
  const [actListRetry, setActListRetry] = useState(0);
  const [paymentState, setPaymentState] = useState<TabListState<Payment>>(() => createTabListState());
  const financialListHeading = useRef<HTMLHeadingElement>(null);
  const financialDocumentButton = useRef<HTMLButtonElement>(null);
  const returnedListErrorHeading = useRef<HTMLHeadingElement | null>(null);
  const returnedDocument = useRef(
    returnPosition?.returnTab ? undefined
      : paymentReturn ? { ...paymentReturn, tab: 'money' as const } : invoiceReturn ?? actReturn,
  );
  const pendingDocument = returnedDocument.current;
  const focusDocumentId = pendingDocument?.tab === activeTab && pendingDocument.scope === activeFinancialScope
    ? pendingDocument.openedDocumentId : undefined;
  const focusOpenedSection = useRef<Tab | 'attachments' | 'accountingDocuments' | 'settlement' | null>(null);
  const settlementHeading = useRef<HTMLHeadingElement>(null);
  const accountingDocumentsHeading = useRef<HTMLHeadingElement>(null);
  const terminationAgreementHeading = useRef<HTMLHeadingElement>(null);
  const terminationAgreementTerms = useRef<HTMLDetailsElement>(null);
  const attachmentsHeading = useRef<HTMLHeadingElement>(null);
  const overviewStagesHeading = useRef<HTMLHeadingElement>(null);
  const chronologyHeading = useRef<HTMLHeadingElement>(null);
  const lifecycleDocumentButton = useRef<HTMLButtonElement>(null);
  const lifecycleDocument = useRef(returnPosition?.returnTab && returnPosition.chronologyEvent
    && returnPosition.openedDocumentId !== undefined ? {
      scope: returnPosition.scope, event: returnPosition.chronologyEvent, id: returnPosition.openedDocumentId,
      tab: paymentReturn ? 'money' : invoiceReturn ? 'invoices' : 'acts', origin: returnPosition.returnTab,
    } : null);
  const lifecycleDocumentToFocus = lifecycleDocument.current?.scope === returnPosition?.scope
    && lifecycleDocument.current?.origin === activeTab ? lifecycleDocument.current : null;
  const partiesHeading = useRef<HTMLHeadingElement>(null);
  const focusReturnedSection = useRef(restoreParties || Boolean(returnPosition?.returnTab));
  const returnedLifecycleErrorHeading = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (focusDocumentId === undefined || loading || contract?.id !== contractId) return;
    const list = activeTab === 'invoices' ? invoiceState : activeTab === 'acts' ? actState : paymentState;
    if (list.loading || (!list.loaded && !list.error)) return;
    if (list.error) {
      if (document.activeElement === document.body && financialListHeading.current) {
        returnedListErrorHeading.current = financialListHeading.current;
        financialListHeading.current.focus();
      }
      return;
    }
    returnedDocument.current = undefined;
    const activeElement = document.activeElement;
    if (activeElement === document.body || activeElement === returnedListErrorHeading.current) {
      (financialDocumentButton.current ?? financialListHeading.current)?.focus();
    }
    returnedListErrorHeading.current = null;
  }, [activeTab, actState, contract?.id, contractId, focusDocumentId, invoiceState, loading, paymentState]);

  useEffect(() => {
    if (focusDocumentId === undefined) {
      returnedDocument.current = undefined;
      returnedListErrorHeading.current = null;
    }
  }, [focusDocumentId]);

  useEffect(() => {
    if (!focusReturnedSection.current || loading || !canView || contract?.id !== contractId) return;
    const heading = activeTab === 'overview' ? overviewStagesHeading.current : chronologyHeading.current;
    if (lifecycleDocumentToFocus) {
      const { tab } = lifecycleDocumentToFocus;
      const summary = tab === 'invoices' && canViewInvoices && onOpenInvoiceEditor ? settlementResult
        : tab === 'acts' && canViewActs && onOpenActEditor ? actSummaryResult
          : tab === 'money' && canViewPayments && onOpenMoneyEditor ? standaloneResult : undefined;
      if (summary === null) return;
      if (summary && 'error' in summary) {
        if (heading && document.activeElement === document.body) {
          returnedLifecycleErrorHeading.current = heading;
          heading.focus();
        }
        return;
      }
    }
    focusReturnedSection.current = false;
    lifecycleDocument.current = null;
    const activeElement = document.activeElement;
    const restoreFocus = activeElement === document.body || activeElement === returnedLifecycleErrorHeading.current;
    returnedLifecycleErrorHeading.current = null;
    if (!restoreFocus) return;
    if (activeTab === returnPosition?.returnTab) {
      (lifecycleDocumentButton.current ?? heading)?.focus();
    }
    if (activeTab === 'clients') partiesHeading.current?.focus();
  }, [activeTab, actSummaryResult, canView, canViewActs, canViewInvoices, canViewPayments, contract?.id, contractId, lifecycleDocumentToFocus, loading,
    onOpenActEditor, onOpenInvoiceEditor, onOpenMoneyEditor, returnPosition?.returnTab, settlementResult, standaloneResult]);

  const showContractActs = (signedWithDateOnly = false) => {
    if (actScope !== 'contract' || actPage !== 1 || activeTab !== 'acts' || signedActsOnly !== signedWithDateOnly || actSearch) {
      setActState({ ...createTabListState<Act>(), loading: true });
    }
    setActPosition({ scope: actListScope, page: 1, relatedScope: 'contract', signedWithDateOnly, search: '' });
    setActiveTab('acts');
  };

  useEffect(() => {
    if (focusOpenedSection.current === 'accountingDocuments' && activeTab === 'documents') {
      accountingDocumentsHeading.current?.focus();
    } else if (focusOpenedSection.current === 'attachments' && activeTab === 'documents') {
      attachmentsHeading.current?.focus();
    } else if (focusOpenedSection.current === 'settlement' && (activeTab === 'overview' || activeTab === 'analytics')) {
      settlementHeading.current?.focus();
    } else if (focusOpenedSection.current === activeTab) {
      if (activeTab === 'documents') {
        if (terminationAgreementTerms.current) terminationAgreementTerms.current.open = true;
        terminationAgreementHeading.current?.focus();
      } else if (activeTab === 'chronology') chronologyHeading.current?.focus();
      else if (activeTab === 'clients') partiesHeading.current?.focus();
      else financialListHeading.current?.focus();
    }
    focusOpenedSection.current = null;
  }, [activeTab, canCreateTerminationAgreement]);

  const accountingTrigger = useRef<HTMLButtonElement>(null);
  const accountingMenuId = useId();
  const accountingOwner = useDocumentDeliveryOwner(JSON.stringify([detailScope, canViewInvoices, canViewActs, editMode]));
  const [accountingMenu, setAccountingMenu] = useState<{
    owner: DocumentDeliveryRead;
    position: TableContextMenuPosition;
    initialFocus: 'first' | 'last';
  } | null>(null);
  const currentAccountingMenu = accountingMenu?.owner.isCurrent() ? accountingMenu : null;
  const closeAccountingMenu = useCallback(() => setAccountingMenu(null), []);

  useEffect(() => {
    if (!currentAccountingMenu) return;
    window.addEventListener('resize', closeAccountingMenu);
    window.addEventListener('scroll', closeAccountingMenu, true);
    return () => {
      window.removeEventListener('resize', closeAccountingMenu);
      window.removeEventListener('scroll', closeAccountingMenu, true);
    };
  }, [closeAccountingMenu, currentAccountingMenu]);

  const openAccountingMenu = (initialFocus: 'first' | 'last') => {
    const owner = accountingOwner.capture();
    const bounds = accountingTrigger.current?.getBoundingClientRect();
    if (!owner || !bounds) return;
    setAccountingMenu({ owner, position: { x: Math.max(12, bounds.left), y: bounds.bottom + 4 }, initialFocus });
  };

  const accountingActions = visibleTabs.flatMap(tab => {
    if (tab !== 'invoices' && tab !== 'acts') return [];
    return [{
      key: tab,
      label: tabLabels[tab],
      onSelect: () => {
        if (!currentAccountingMenu?.owner.isCurrent()) return;
        if (tab === 'invoices') {
          showInvoices('contract');
        } else {
          showContractActs();
        }
      },
    }];
  });

  const [paymentListRetry, setPaymentListRetry] = useState(0);
  const [paymentPosition, setPaymentPosition] = useState<ContractPaymentListPosition>(() =>
    paymentReturn ?? { scope: paymentListScope, page: 1, type: null });
  const paymentPage = paymentPosition.scope === paymentListScope ? paymentPosition.page : 1;
  const standalonePaymentType = paymentPosition.scope === paymentListScope ? paymentPosition.type : null;
  const paymentSearch = paymentPosition.scope === paymentListScope ? paymentPosition.search ?? '' : '';
  const setPaymentPage = (page: number, search = paymentSearch) => {
    if (page === paymentPage && search === paymentSearch) return;
    setPaymentState({ ...createTabListState<Payment>(), loading: true });
    setPaymentPosition({ scope: paymentListScope, page, type: standalonePaymentType, search });
  };

  const showContractPayments = (type: Payment['type'] | null = null) => {
    if (activeTab !== 'money' || paymentPage !== 1 || standalonePaymentType !== type || paymentSearch) {
      setPaymentState({ ...createTabListState<Payment>(), loading: true });
    }
    setPaymentPosition({ scope: paymentListScope, page: 1, type });
    setActiveTab('money');
  };

  const openFinancialList = (tab: 'invoices' | 'acts' | 'money', type?: Invoice['type'], fromStage = false) => {
    if (!visibleTabs.includes(tab)) return;
    if (fromStage && activeTab === 'chronology') {
      setChronologyListOrigin({ tab, scope: tab === 'invoices' ? invoiceListScope : tab === 'acts' ? actListScope : paymentListScope });
    }
    focusOpenedSection.current = tab;
    if (tab === 'invoices') showInvoices('contract', fromStage ? null : type, fromStage ? type : undefined);
    else if (tab === 'acts') showContractActs(fromStage);
    else showContractPayments(type);
  };

  const openAccountingDocumentsList = (tab: 'invoices' | 'acts', type?: Invoice['type']) => {
    if (!visibleTabs.includes(tab)) return;
    setAccountingDocumentOrigin({ tab, scope: tab === 'invoices' ? invoiceListScope : actListScope });
    openFinancialList(tab, type, Boolean(type));
  };

  const settlementTab = activeTab === 'overview' || activeTab === 'analytics' ? activeTab : null;
  const openSettlementInvoices = (type: Invoice['type'], closedRemainder = false) => {
    if (!settlementTab || !canViewInvoices) return;
    setSettlementOrigin({ scope: invoiceListScope, tab: settlementTab });
    focusOpenedSection.current = 'invoices';
    showInvoices('contract', closedRemainder ? null : type, closedRemainder ? type : undefined, closedRemainder);
  };

  const openTerminationAgreement = () => {
    focusOpenedSection.current = 'documents';
    setActiveTab('documents');
  };

  const openAgreementFinancialList = (tab: 'invoices' | 'money', filter?: 'outstanding' | 'closedRemainder') => {
    if (!showAgreementSettlement || !visibleTabs.includes(tab)) return;
    setAgreementList({ tab, scope: tab === 'invoices' ? invoiceListScope : paymentListScope });
    if (filter === 'closedRemainder') {
      focusOpenedSection.current = 'invoices';
      showInvoices('contract', null, 'Income', true);
    } else {
      openFinancialList(tab, 'Income', tab === 'invoices' && filter !== 'outstanding');
    }
  };

  useEffect(() => {
    let cancel = false;
    setContract(null);
    setLoadError(null);
    setEditScope(null);
    setEditSnapshot(null);
    setSettingsOpen(false);
    setPickerOpen(false);
    setMessengerDeliveryOpen(null);
    setElectronicSignatureOpen(null);
    if (!canView) {
      setLoading(false);
      return;
    }

    const load = async () => {
      setLoading(true);
      try {
        const [nextContract, nextRules] = await Promise.all([
          apiService.getContract(contractId),
          apiService.getContractRulesSettings(),
        ]);

        if (cancel) return;

        if (nextContract.id !== contractId) {
          setLoadError({ scope: detailScope, message: 'Договор недоступен.' });
          return;
        }
        setContract(nextContract);
        setContractRules(nextRules);
        setAmountInput(formatAmountInput(nextContract.billingMode === 'Fixed' ? nextContract.amount : null));
      } catch (cause) {
        if (!cancel) setLoadError({ scope: detailScope, message: extractDisplayErrorMessage(cause, 'Не удалось загрузить договор.') });
      } finally {
        if (!cancel) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancel = true;
    };
  }, [canView, contractId, detailScope, setContract]);

  const contractClientIds = useMemo(
    () => (contract?.clients ?? []).map((item) => item.id).filter((id) => Number.isFinite(id)),
    [contract],
  );

  const contractClientIdsQuery = useMemo(
    () => contractClientIds.join(','),
    [contractClientIds],
  );

  useEffect(() => {
    setSettingsOpen(false);
  }, [activeTab]);

  useEffect(() => {
    if (!visibleTabs.includes(activeTab)) {
      setActiveTab('overview');
    }
  }, [activeTab, visibleTabs]);

  useEffect(() => {
    if (activeTab !== 'invoices' || !canViewInvoices) {
      setInvoiceState(createTabListState());
      return;
    }

    const contractId = contract?.id ?? null;
    if (invoiceScope === 'contract' ? !contractId : !contractClientIdsQuery) {
      setInvoiceState(createTabListState());
      return;
    }

    let cancel = false;

    const loadInvoices = async () => {
      setInvoiceState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const response = await apiService.getInvoices({
          ...(invoiceScope === 'contract'
            ? { contractId: contractId! }
            : { clientIds: contractClientIdsQuery }),
          ...(outstandingInvoiceType ? { type: outstandingInvoiceType, outstandingOnly: true } : {}),
          ...(settlementInvoiceType ? { type: settlementInvoiceType, activeOnly: true } : {}),
          ...(closedRemainderOnly && { closedRemainderOnly: true }),
          ...(invoiceSearch && { search: invoiceSearch }),
          page: invoicePage,
          pageSize: invoicePageSize,
          sortBy: 'date',
          sortDir: 'desc',
        });

        if (cancel) return;
        const lastPage = confirmContractDocumentPage(response, invoicePage, invoicePageSize, 'Не удалось подтвердить страницу счетов.');
        if (closedRemainderOnly && response.items.some(item => !(Number(item.closedRemainderAmount) > 0))) {
          throw new Error('Не удалось подтвердить суммы закрытого долга по счетам.');
        }

        if (invoicePage > lastPage) {
          setInvoicePosition({
            scope: invoiceListScope, page: lastPage, relatedScope: invoiceScope,
            outstandingType: outstandingInvoiceType, settlementType: settlementInvoiceType, closedRemainderOnly, search: invoiceSearch,
          });
          return;
        }

        setInvoiceState({
          loaded: true,
          items: response.items,
          total: response.total,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (cancel) return;

        setInvoiceState({
          items: [],
          total: 0,
          loading: false,
          error: extractDisplayErrorMessage(error, 'Не удалось загрузить счета'),
        });
      }
    };

    void loadInvoices();
    return () => {
      cancel = true;
    };
  }, [activeTab, canViewInvoices, contract?.id, contractClientIdsQuery, invoiceListScope, invoicePage, invoicePageSize,
    invoiceScope, outstandingInvoiceType, settlementInvoiceType, closedRemainderOnly, invoiceSearch, invoiceListRetry]);

  useEffect(() => {
    if (activeTab !== 'acts' || !canViewActs) {
      setActState(createTabListState());
      return;
    }

    const contractId = contract?.id ?? null;
    if (actScope === 'contract' ? !contractId : !contractClientIdsQuery) {
      setActState(createTabListState());
      return;
    }

    let cancel = false;

    const loadActs = async () => {
      setActState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const response = await apiService.getActs({
          ...(actScope === 'contract'
            ? { contractId: contractId! }
            : { clientIds: contractClientIdsQuery }),
          page: actPage,
          pageSize: actPageSize,
          sortBy: signedActsOnly ? 'signedAt' : 'date',
          ...(signedActsOnly && { signedWithDateOnly: true }),
          ...(actSearch && { search: actSearch }),
          sortDir: 'desc',
        });

        if (cancel) return;

        const lastPage = confirmContractDocumentPage(response, actPage, actPageSize, 'Не удалось подтвердить страницу актов.');
        if (actPage > lastPage) {
          setActPosition({ scope: actListScope, page: lastPage, relatedScope: actScope, signedWithDateOnly: signedActsOnly, search: actSearch });
          return;
        }

        setActState({
          loaded: true,
          items: response.items,
          total: response.total,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (cancel) return;

        setActState({
          items: [],
          total: 0,
          loading: false,
          error: extractDisplayErrorMessage(error, 'Не удалось загрузить акты'),
        });
      }
    };

    void loadActs();
    return () => {
      cancel = true;
    };
  }, [activeTab, actListScope, actPage, actPageSize, actScope, signedActsOnly, actSearch, canViewActs, contract?.id, contractClientIdsQuery, actListRetry]);

  useEffect(() => {
    if (activeTab !== 'money' || !canViewPayments) {
      setPaymentState(createTabListState());
      return;
    }

    if (!contract?.id) {
      setPaymentState(createTabListState());
      return;
    }

    let cancel = false;

    const loadPayments = async () => {
      setPaymentState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const response = await apiService.getPaymentsV2({
          contractId: contract.id,
          excludeInvoiceDocuments: true,
          ...(standalonePaymentType ? { standalonePaidOnly: true, type: standalonePaymentType } : {}),
          ...(paymentSearch && { search: paymentSearch }),
          page: paymentPage,
          pageSize: paymentPageSize,
          sortBy: 'date',
          sortDir: 'desc',
        });

        if (cancel) return;

        const lastPage = confirmContractDocumentPage(response, paymentPage, paymentPageSize, 'Не удалось подтвердить страницу платежей.');
        if (paymentPage > lastPage) {
          setPaymentPosition({ scope: paymentListScope, page: lastPage, type: standalonePaymentType, search: paymentSearch });
          return;
        }

        setPaymentState({
          items: response.items,
          total: response.total,
          loading: false,
          loaded: true,
          error: null,
        });
      } catch (error) {
        if (cancel) return;

        setPaymentState({
          items: [],
          total: 0,
          loading: false,
          error: extractDisplayErrorMessage(error, 'Не удалось загрузить платежи'),
        });
      }
    };

    void loadPayments();
    return () => {
      cancel = true;
    };
  }, [activeTab, canViewPayments, contract?.id, paymentListScope, paymentPage, paymentPageSize, standalonePaymentType, paymentSearch, paymentListRetry]);

  const selectedPickerValue = useMemo<CounterpartySelection[]>(
    () => [
      ...(contract?.clients ?? []).map((client) => ({
        kind: 'client' as const,
        id: client.id,
        name: client.name,
        subtitle: client.company ?? null,
      })),
      ...(contract?.legalEntities ?? []).map((entity) => ({
        kind: 'legalEntity' as const,
        id: entity.id,
        name: getContractLegalEntityName(entity),
        subtitle:
          [entity.inn ? `ИНН ${entity.inn}` : '', entity.kpp ? `КПП ${entity.kpp}` : '']
            .filter(Boolean)
            .join(' · ') ||
          entity.fullName ||
          null,
      })),
    ],
    [contract?.clients, contract?.legalEntities],
  );

  const invoiceTotalPages = Math.max(1, Math.ceil(invoiceState.total / invoicePageSize || 1));
  const actTotalPages = Math.max(1, Math.ceil(actState.total / actPageSize || 1));
  const paymentTotalPages = Math.max(1, Math.ceil(paymentState.total / paymentPageSize || 1));

  const visibleClientColumns = useMemo(
    () => mapVisibleColumns(CLIENT_TABLE_COLUMNS, clientOrderedVisibleColumns),
    [clientOrderedVisibleColumns],
  );
  const visibleInvoiceColumns = useMemo(
    () => mapVisibleColumns(INVOICE_TABLE_COLUMNS, invoiceOrderedVisibleColumns),
    [invoiceOrderedVisibleColumns],
  );
  const visibleActColumns = useMemo(
    () => mapVisibleColumns(ACT_TABLE_COLUMNS, actOrderedVisibleColumns),
    [actOrderedVisibleColumns],
  );
  const visiblePaymentColumns = useMemo(
    () => mapVisibleColumns(PAYMENT_TABLE_COLUMNS, paymentOrderedVisibleColumns),
    [paymentOrderedVisibleColumns],
  );

  const startEditing = () => {
    if (!contract || !canEditContract || !editOwner.capture() || workflowSaving) return;
    setEditSnapshot({ scope: detailScope, contract, amountInput });
    setContract(contract);
    setAmountInput(formatAmountInput(contract.billingMode === 'Fixed' ? contract.amount : null));
    setEditScope(editOwner.scope);
  };

  const discardEdits = () => {
    const snapshot = editSnapshot;
    if (saving || !snapshot || snapshot.scope !== detailScope || !editOwner.capture()) return;
    setContract(snapshot.contract);
    setAmountInput(snapshot.amountInput);
    setPickerOpen(false);
    setEditSnapshot(null);
    setEditScope(null);
  };

  const save = async () => {
    if (!contract || !editMode || editSnapshot?.scope !== detailScope) return;

    const parsedAmount = parseAmountInput(amountInput);
    if (parsedAmount === undefined) {
      toast.error('Введите корректную сумму договора', 'Договоры');
      return;
    }

    if (contract.billingMode === 'Fixed' && parsedAmount === null) {
      toast.error('Укажите сумму договора', 'Договоры');
      return;
    }

    const payload: ContractInput = {
      number: contract.number,
      date: contract.date,
      startDate: contract.startDate,
      title: contract.title,
      billingMode: contract.billingMode,
      counterpartyRole: contract.counterpartyRole,
      status: contract.status ?? 'Draft',
      isOpenEnded: contract.isOpenEnded,
      description: contract.description,
      amount: contract.billingMode === 'Fixed' ? (parsedAmount ?? undefined) : undefined,
      validUntil: contract.isOpenEnded ? undefined : contract.validUntil,
      terminationDate: contract.terminationDate,
      terminationReason: contract.terminationReason,
      terminationTerms: contract.terminationTerms,
      terminationFinancialTerms: contract.terminationFinancialTerms,
      cancelledAt: contract.cancelledAt,
      cancelledReason: contract.cancelledReason,
      clients: (contract.clients ?? []).map((client) => ({
        clientId: client.id,
        comment: client.comment ?? undefined,
      })),
      legalEntities: (contract.legalEntities ?? []).map((entity) => ({
        legalEntityId: entity.id,
        comment: entity.comment ?? undefined,
      })),
      actIds: contract.actIds ?? [],
      invoiceIds: contract.invoiceIds ?? [],
      paymentIds: contract.paymentIds ?? [],
    };

    const operation = editOwner.begin('save-contract');
    if (!operation) return;
    try {
      const updatedContract = await apiService.updateContract(contract.id, payload);
      if (!operation.isCurrent()) return;
      if (updatedContract.id !== contract.id) throw new Error('CRM вернула данные другого договора.');
      setContract(updatedContract);
      setAmountInput(formatAmountInput(updatedContract.billingMode === 'Fixed' ? updatedContract.amount : null));
      setEditSnapshot(null);
      setEditScope(null);
      toast.success('Договор сохранён.', 'Договоры');
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить договор'), 'Договоры');
    } finally {
      operation.finish();
    }
  };

  const handleContractSellerChanged = ({ companyId, branchId }: { companyId: number | null; branchId: number | null }) => {
    if (detailScopeRef.current !== detailScope) return;
    setContract(previous => previous?.id === contractId
      ? { ...previous, sellerCompanyId: companyId, sellerBranchId: branchId } : previous);
    setEditSnapshot(previous => previous?.scope === detailScope
      ? { ...previous, contract: { ...previous.contract, sellerCompanyId: companyId, sellerBranchId: branchId } } : previous);
  };

  const toggleId = (key: 'actIds' | 'invoiceIds' | 'paymentIds', id: number) => {
    if (!editMode) return;

    setContract((prev) => {
      if (!prev) return prev;

      const current = new Set(prev[key] ?? []);
      if (current.has(id)) {
        current.delete(id);
      } else {
        current.add(id);
      }

      return { ...prev, [key]: [...current] };
    });
  };

  const handleApplyCounterparties = (selection: CounterpartySelection[]) => {
    setContract((prev) => {
      if (!prev) return prev;

      const previousClientComments = new Map((prev.clients ?? []).map((client) => [client.id, client.comment ?? '']));
      const previousLegalEntityComments = new Map(
        (prev.legalEntities ?? []).map((entity) => [entity.id, entity.comment ?? '']),
      );

      return {
        ...prev,
        clients: selection
          .filter((item) => item.kind === 'client')
          .map((item) => ({
            id: item.id,
            name: item.client?.name ?? item.name,
            company: item.client?.company ?? item.subtitle ?? null,
            clientStatus: item.client?.clientStatus ?? null,
            clientStatusId: item.client?.clientStatusId ?? null,
            comment: previousClientComments.get(item.id) ?? '',
          })),
        legalEntities: selection
          .filter((item) => item.kind === 'legalEntity')
          .map((item) => ({
            id: item.id,
            shortName: item.legalEntity?.shortName ?? item.name,
            fullName: item.legalEntity?.fullName ?? item.subtitle ?? null,
            inn: item.legalEntity?.inn ?? null,
            kpp: item.legalEntity?.kpp ?? null,
            comment: previousLegalEntityComments.get(item.id) ?? '',
          })),
      };
    });
  };

  const openClosedTerminationContract = async (status: ClosedTerminationStatus, owner: DocumentDeliveryRead) => {
    if (!contract || !owner.isCurrent()) return;
    const id = contract.id;
    const current = await apiService.getContract(id, { cache: 'no-store' });
    if (!owner.isCurrent()) return;
    if (current.id !== id || current.status !== status) {
      throw new Error('Статус договора не подтвердился. Повторите попытку или откройте карточку заново.');
    }

    setContract(current);
    setAmountInput(formatAmountInput(current.billingMode === 'Fixed' ? current.amount : null));
    setTerminationRequest(null);
    if (hasSavedTermination(current, id)) {
      openTerminationAgreement();
    } else {
      setActiveTab('overview');
    }
  };

  const submitTermination = async (input: ContractTerminationInput, owner: DocumentDeliveryRead) => {
    if (!contract || !owner.isCurrent()) return;
    const id = contract.id;
    let updated: Contract;
    let statusRecovered = false;
    try {
      const financialReview = input.financialReviewVersion
        ? { ...input.settlement, financialReviewVersion: input.financialReviewVersion }
        : input.settlement;
      updated = await apiService.terminateContract(id, input.date, input.terms, input.reason, input.financialTerms, financialReview);
      if (!matchesTerminationRequest(updated, id, input)) {
        throw new Error('CRM не подтвердила сохранение условий расторжения.');
      }
    } catch (error) {
      if (!owner.isCurrent()) return;
      if ([400, 401, 403, 404, 422].some(status => isHttpErrorStatus(error, status))) throw error;
      const current = await apiService.getContract(id, { cache: 'no-store' }).catch(() => null);
      if (!owner.isCurrent()) return;
      if (!hasSavedTermination(current, id)) throw error;
      updated = current;
      statusRecovered = true;
    }
    if (!owner.isCurrent()) return;
    setContract(updated);
    setAmountInput(formatAmountInput(updated.billingMode === 'Fixed' ? updated.amount : null));
    setTerminationRequest(null);
    openTerminationAgreement();
    if (statusRecovered) {
      toast.info(matchesTerminationRequest(updated, id, input)
        ? 'Договор уже расторгнут. В карточке показаны сохранённые условия.'
        : 'Договор уже расторгнут. CRM не подтвердила совпадение с отправленными условиями. Проверьте сохранённое соглашение.',
        'Статус договора обновлён');
    } else {
      toast.success('Договор расторгнут.', 'Статус договора обновлён');
    }
  };

  const runWorkflowAction = async (action: 'markNotSigned' | 'sendToSigning' | 'markConcluded' | 'cancel') => {
    if (!contract || !canEditContract || editMode || workflowSaving) return;

    let cancelReason: string | null = null;

    if (action === 'cancel') {
      const reason = (await prompt({
        title: 'Аннулирование договора',
        label: 'Причина аннулирования',
        multiline: true,
        confirmLabel: 'Аннулировать',
        cancelLabel: 'Отмена',
      }))?.trim();
      if (!reason) {
        toast.error('Причина аннулирования обязательна.', 'Договоры');
        return;
      }

      cancelReason = reason;
    }

    setWorkflowSaving(true);
    try {
      let updatedContract: Contract;
      let successMessage: string;
      const requestStatusReason = async (label: string) => {
        if (!requiresFinancialActionReason) return null;

        const reason = (await prompt({
          title: 'Причина изменения',
          label: `Укажите причину: ${label}`,
          multiline: true,
          confirmLabel: 'Продолжить',
          cancelLabel: 'Отмена',
        }))?.trim();
        if (!reason) {
          toast.error('Причина обязательна и будет сохранена в журнале.', 'Договоры');
          return undefined;
        }

        return reason;
      };

      if (action === 'sendToSigning') {
        const reason = await requestStatusReason('смена статуса договора');
        if (reason === undefined) return;
        updatedContract = await apiService.updateContractStatus(contract.id, 'OnSigning', reason);
        successMessage = 'Договор отправлен на подписание.';
      } else if (action === 'markNotSigned') {
        const reason = await requestStatusReason('смена статуса договора');
        if (reason === undefined) return;
        updatedContract = await apiService.updateContractStatus(contract.id, 'NotSigned', reason);
        successMessage = 'Договор отмечен неподписанным.';
      } else if (action === 'markConcluded') {
        const reason = await requestStatusReason('смена статуса договора');
        if (reason === undefined) return;
        updatedContract = await apiService.updateContractStatus(contract.id, 'Concluded', reason);
        successMessage = 'Договор отмечен подписанным.';
      } else if (action === 'cancel' && cancelReason) {
        updatedContract = await apiService.cancelContract(contract.id, cancelReason);
        successMessage = 'Договор аннулирован.';
      } else {
        return;
      }

      setContract(updatedContract);
      setAmountInput(formatAmountInput(updatedContract.billingMode === 'Fixed' ? updatedContract.amount : null));
      toast.success(successMessage, 'Статус договора обновлён');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось обновить статус договора'), 'Договоры');
    } finally {
      setWorkflowSaving(false);
    }
  };

  const saveContractDocumentBlob = (blob: Blob, format: 'word' | 'pdf', fileBase = 'contract') => {
    const extension = format === 'pdf' ? 'pdf' : 'doc';
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileBase}-${contract?.number ?? contractId}.${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const requestDocumentCopy = (format: 'print' | 'word' | 'pdf') => {
    if (!contract || contract.id !== contractId || documentSaving || !canView || !canExport) return;
    const owner = printOwner.capture();
    if (!owner) return;
    setImagePrintRequest({ documentId: contract.id, scope: printScope, owner, generation: ++printGeneration.current, format,
      initialOptions: { includeLogo: false, includeSeal: false, includeSignature: false } });
  };
  const openContractDocumentPreview = () => requestDocumentCopy('print');
  const downloadContractDocument = (format: 'word' | 'pdf') => requestDocumentCopy(format);

  const confirmDocumentCopy = async (images: DocumentImagePrintOptions, signal: AbortSignal) => {
    const request = imagePrintRequest;
    if (!request || !request.owner.isCurrent() || request.documentId !== contract?.id || request.documentId !== contractId || !canView || !canExport || request.scope !== printScopeRef.current)
      throw new Error('Документ или права изменились. Откройте карточку повторно.');
    let previewWindow: Window | null | undefined;
    const closePendingWindow = () => { if (previewWindow && !previewWindow.closed) previewWindow.close(); };
    try {
      signal.throwIfAborted();
      if (request.format === 'print') {
        previewWindow = window.open('', '_blank', 'width=1180,height=900');
        if (!previewWindow) throw new Error('Разрешите всплывающее окно для печати и повторите попытку.');
        previewWindow.opener = null;
      }
      signal.addEventListener('abort', closePendingWindow, { once: true });
      const blob = request.format === 'print'
        ? await apiService.prepareDocumentPrint('contracts', request.documentId, { ...images, signal })
        : await apiService.downloadContractDocument(request.documentId, request.format, { ...images, signal });
      signal.throwIfAborted();
      if (!request.owner.isCurrent() || request.scope !== printScopeRef.current) throw new Error('Документ или права изменились. Откройте карточку повторно.');
      if (request.format === 'print') {
        if (!previewWindow || previewWindow.closed) throw new Error('Окно печати закрыто. Повторите попытку.');
        const url = URL.createObjectURL(blob);
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        previewWindow.location.href = url;
      } else {
        saveContractDocumentBlob(blob, request.format);
        toast.success(request.format === 'pdf' ? 'PDF договора подготовлен.' : 'Документ договора подготовлен.', 'Договоры');
      }
    } catch (cause) {
      closePendingWindow();
      throw cause;
    } finally {
      signal.removeEventListener('abort', closePendingWindow);
    }
  };

  const downloadTerminationAgreement = async (format: 'word' | 'pdf') => {
    if (!contract || contract.id !== contractId || !canView || !canExport || documentSaving) return;
    const operation = printOwner.begin('termination');
    if (!operation) return;
    try {
      const blob = await apiService.downloadContractTerminationAgreement(contract.id, format);
      if (!operation.isCurrent()) return;
      saveContractDocumentBlob(blob, format, 'contract-termination');
      toast.success(
        format === 'pdf' ? 'PDF соглашения о расторжении подготовлен.' : 'Соглашение о расторжении подготовлено.',
        'Договоры',
      );
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось сформировать соглашение о расторжении'), 'Договоры');
    } finally {
      operation.finish();
    }
  };

  const sendContractByEmail = async () => {
    if (!contract || contract.id !== contractId || !canView || !canExport || documentSaving) return;
    const operation = delivery.begin('email');
    if (!operation) return;
    try {
      const email = (await prompt({
        title: 'Отправить договор на email',
        label: 'Email получателя',
        inputType: 'email',
        confirmLabel: 'Отправить',
        cancelLabel: 'Отмена',
      }))?.trim();
      if (!email || !operation.isCurrent()) return;
      await apiService.sendContractByEmail(contract.id, { email, format: 'pdf' });
      if (operation.isCurrent()) toast.success('Договор отправлен на email.', 'Договоры');
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось отправить договор'), 'Договоры');
    } finally {
      operation.finish();
    }
  };

  const uploadContractToYandexDisk = async () => {
    if (!contract || contract.id !== contractId || !canSendToDisk || documentSaving) return;

    const operation = delivery.begin('disk');
    if (!operation) return;
    try {
      const result = await apiService.uploadContractDocumentToYandexDisk(contract.id, 'pdf');
      if (operation.isCurrent()) toast.success(`Договор отправлен на Яндекс.Диск: ${result.path}.`, 'Я.Диск');
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось отправить договор на Яндекс.Диск'), 'Я.Диск');
    } finally {
      operation.finish();
    }
  };

  const isTerminated = contract?.status === 'Terminated';
  const isCancelled = contract?.status === 'Cancelled';
  const workflowDisabled = workflowSaving || editMode || isTerminated || isCancelled;
  const notSignedDisabled = workflowDisabled || contract?.status === 'NotSigned';
  const terminateDisabled = !canEditContract || workflowDisabled;
  const cancelDisabled =
    workflowSaving ||
    editMode ||
    !contract?.status ||
    !cancellableContractStatuses.includes(contract.status);

  if (!canView || (loadError?.scope === detailScope && !contract)) {
    return <div className="space-y-3 p-3 lg:p-4">
      <button type="button" onClick={() => { printOwner.invalidate(); delivery.invalidate(); onBack(); }} className="inline-flex items-center gap-2 rounded border px-3 py-2"><ArrowLeft className="h-4 w-4" />Назад</button>
      <p role="alert">{!canView ? 'Нет доступа к договору.' : loadError?.message}</p>
    </div>;
  }
  if (loading || !contract) {
    return (
      <div className="p-8">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  const invoicing = getContractInvoicingMetrics(contract);
  const effectiveAmount = getContractEffectiveAmount(contract);
  const reconciliationWarnings = getContractReconciliationWarnings(contract);
  const timelineContract = editSnapshot?.scope === detailScope ? editSnapshot.contract : contract;
  const invoiceSettlement = settlementResult && !('error' in settlementResult) ? settlementResult : null;
  const lifecycle: {
    label: string; date?: string | null; target?: 'invoices' | 'acts' | 'money'; direction?: Invoice['type'];
    paymentId?: number | null; invoice?: { id?: number | null; number?: string | null };
    detail?: { label: string; amount?: number | null };
    scheduled?: boolean;
  }[] = [
    { label: 'Начало действия по договору', date: timelineContract.startDate, scheduled: true },
    { label: 'Передан на подписание', date: timelineContract.sentForSigningAt },
    { label: 'Договор заключён', date: timelineContract.concludedAt },
    { label: 'Последнее поступление по счетам', date: invoiceSettlement?.income.lastPaymentDate, target: 'invoices', direction: 'Income',
      invoice: { id: invoiceSettlement?.income.lastPaymentInvoiceId, number: invoiceSettlement?.income.lastPaymentInvoiceNumber },
      detail: { label: 'Получено по счёту', amount: invoiceSettlement?.income.lastPaymentInvoicePaidAmount } },
    { label: 'Последняя оплата расходного счёта', date: invoiceSettlement?.expense.lastPaymentDate, target: 'invoices', direction: 'Expense',
      invoice: { id: invoiceSettlement?.expense.lastPaymentInvoiceId, number: invoiceSettlement?.expense.lastPaymentInvoiceNumber },
      detail: { label: 'Оплачено по счёту', amount: invoiceSettlement?.expense.lastPaymentInvoicePaidAmount } },
    ...(standaloneResult && !('error' in standaloneResult) ? standaloneResult.map(row => ({
      label: row.type === 'Income' ? 'Поступление вне счетов' : 'Оплата вне счетов',
      date: row.lastPaymentDate,
      target: 'money' as const,
      direction: row.type,
      paymentId: row.lastPaymentId,
    })) : []),
    { label: 'Последний подписанный акт', date: loadedActSummary?.lastSignedAt, target: 'acts',
      detail: { label: 'Сумма акта', amount: loadedActSummary?.lastSignedActAmount } },
    { label: 'Окончание срока по договору', date: timelineContract.isOpenEnded ? null : timelineContract.validUntil, scheduled: true },
    { label: 'Договор расторгнут', date: timelineContract.terminationDate },
    { label: 'Договор аннулирован', date: timelineContract.cancelledAt },
  ];
  const sortDatedEvents = (events: typeof lifecycle) => events.flatMap(event => event.date ? [{ ...event, date: event.date }] : [])
    .sort((left, right) => left.date.slice(0, 10).localeCompare(right.date.slice(0, 10)));
  const datedLifecycle = sortDatedEvents(lifecycle);
  const lifecycleReturn = (event: string, id: number) => activeTab === 'overview' || activeTab === 'chronology'
    ? { returnTab: activeTab, chronologyEvent: event, openedDocumentId: id } : {};
  const lifecycleButtonRef = (tab: 'invoices' | 'acts' | 'money', event: string, id: number) =>
    lifecycleDocumentToFocus?.tab === tab
      && lifecycleDocumentToFocus.event === event && lifecycleDocumentToFocus.id === id
      ? lifecycleDocumentButton : undefined;
  const renderLifecycle = (events: typeof datedLifecycle, className: string) => (
    <ol className={className}>
      {events.map(({ label, date, target, direction, paymentId, invoice, detail, scheduled }) => {
        const id = invoice?.id;
        const number = invoice?.number?.trim();
        const actId = target === 'acts' ? loadedActSummary?.lastSignedActId : null;
        const actNumber = target === 'acts' ? loadedActSummary?.lastSignedActNumber?.trim() : null;
        return <li key={label} className={`border-l-2 pl-2 text-sm ${scheduled ? 'border-dashed border-slate-300' : 'border-blue-200'}`}>
          {target ? (
            <button type="button" onClick={() => openFinancialList(target, direction, true)}
              className="block text-left font-medium text-blue-700 hover:underline">{label}</button>
          ) : <div className="font-medium text-slate-900">{label}</div>}
          <time dateTime={date} className="text-slate-600">{formatDate(date)}</time>
          {typeof detail?.amount === 'number' && Number.isFinite(detail.amount) && (
            <p className="text-slate-700">{detail.label} {formatAmount(detail.amount)} ₽</p>
          )}
          {canViewInvoices && onOpenInvoiceEditor && typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && (
            <button type="button" ref={lifecycleButtonRef('invoices', label, id)} className="mt-1 block break-words text-left text-blue-700 hover:underline"
              onClick={() => onOpenInvoiceEditor(id, {
                tab: 'invoices', scope: invoiceListScope, page: 1,
                relatedScope: 'contract', outstandingType: null, settlementType: direction, ...lifecycleReturn(label, id),
              })}>Открыть счёт №{number || id}</button>
          )}
          {canViewActs && onOpenActEditor && typeof actId === 'number' && Number.isSafeInteger(actId) && actId > 0 && actNumber && (
            <button type="button" ref={lifecycleButtonRef('acts', label, actId)} className="mt-1 block break-words text-left text-blue-700 hover:underline"
              onClick={() => onOpenActEditor(actId, {
                tab: 'acts', scope: actListScope, page: 1, relatedScope: 'contract', signedWithDateOnly: true, ...lifecycleReturn(label, actId),
              })}>Открыть акт №{actNumber}</button>
          )}
          {canViewPayments && onOpenMoneyEditor && direction && typeof paymentId === 'number'
            && Number.isSafeInteger(paymentId) && paymentId > 0 && (
            <button type="button" ref={lifecycleButtonRef('money', label, paymentId)} className="mt-1 block break-words text-left text-blue-700 hover:underline"
              onClick={() => onOpenMoneyEditor(paymentId, direction, {
                scope: paymentListScope, page: 1, type: direction, ...lifecycleReturn(label, paymentId),
              })}>Открыть платёж №{paymentId}</button>
          )}
        </li>;
      })}
    </ol>
  );

  const chronologyEvents = activeTab === 'chronology' ? sortDatedEvents([
    { label: 'Дата договора', date: timelineContract.date },
    { label: 'Последний доходный счёт', date: invoiceSettlement?.income.lastInvoiceDate, target: 'invoices', direction: 'Income',
      invoice: { id: invoiceSettlement?.income.lastInvoiceId, number: invoiceSettlement?.income.lastInvoiceNumber } },
    { label: 'Последний расходный счёт', date: invoiceSettlement?.expense.lastInvoiceDate, target: 'invoices', direction: 'Expense',
      invoice: { id: invoiceSettlement?.expense.lastInvoiceId, number: invoiceSettlement?.expense.lastInvoiceNumber } },
    ...lifecycle,
  ]) : [];
  const chronologyLoading = (showSettlement && !settlementResult) || (showStandaloneSettlement && !standaloneResult)
    || (showActSummary && !actSummaryResult);
  const invoiceSummaryError = settlementResult && 'error' in settlementResult ? settlementResult.error : null;
  const standaloneSummaryError = standaloneResult && 'error' in standaloneResult ? standaloneResult.error : null;
  const chronologyErrors = [
    invoiceSummaryError,
    standaloneSummaryError,
    actSummaryFailed ? 'Не удалось загрузить дату подписания акта.' : null,
  ].filter(Boolean);

  const retryChronologySummaries = () => {
    if (invoiceSummaryError) setInvoiceSummaryRevision(value => value + 1);
    if (standaloneSummaryError) setStandaloneSummaryRevision(value => value + 1);
    if (actSummaryFailed) setActSummaryRevision(value => value + 1);
  };
  const retryAccountingCounts = () => {
    if (invoiceSummaryError) setInvoiceSummaryRevision(value => value + 1);
    if (actSummaryResult && accountingActCount === null) setActSummaryRevision(value => value + 1);
  };

  const settlementPanels = (
    <>
      {showSettlement && (
        <section aria-label="Оплаты и остатки по счетам" className="rounded border bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 ref={settlementHeading} tabIndex={-1} className="font-semibold">Оплаты и остатки по счетам</h3>
            <button type="button" onClick={() => setInvoiceSummaryRevision(value => value + 1)}
              className="text-sm font-medium text-blue-700 hover:underline">Обновить оплаты</button>
          </div>
          {!settlementResult ? <p role="status" className="mt-2 text-sm text-slate-600">Загрузка оплат…</p>
            : 'error' in settlementResult ? <p role="alert" className="mt-2 text-sm text-rose-700">{settlementResult.error}</p>
              : settlementResult.income.count === 0 && settlementResult.expense.count === 0
                ? <p className="mt-2 text-sm text-slate-600">Нет доступных действующих счетов по договору.</p>
                : <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  {([
                    ['Доходные счета', 'Получено', 'Осталось получить', settlementResult.income, 'Income'],
                    ['Расходные счета', 'Оплачено', 'Осталось оплатить', settlementResult.expense, 'Expense'],
                  ] as const).filter(([, , , totals]) => totals.count > 0).map(([title, paidLabel, remainderLabel, totals, type]) => (
                    <div key={title}>
                      <h4 className="text-sm font-medium">{title}</h4>
                      <dl className="mt-1 space-y-1 text-sm">
                        <div className="flex justify-between gap-2"><dt>{paidLabel}</dt><dd>{formatAmount(totals.paid)} ₽</dd></div>
                        <div className="flex justify-between gap-2"><dt>{remainderLabel}</dt><dd>{formatAmount(totals.outstanding)} ₽</dd></div>
                        {totals.cancelledOutstanding != null && totals.cancelledOutstanding > 0 && (
                          <div className="flex justify-between gap-2"><dt>Закрыто неоплаченного остатка</dt>
                            <dd>{formatAmount(totals.cancelledOutstanding)} ₽</dd></div>
                        )}
                        {totals.outstandingInvoiceCount !== undefined && (
                          <div className="flex justify-between gap-2"><dt>Счетов с остатком</dt><dd>{totals.outstandingInvoiceCount}</dd></div>
                        )}
                        {totals.lastPaymentDate && (
                          <div className="flex justify-between gap-2">
                            <dt>{type === 'Income' ? 'Последнее поступление' : 'Последняя оплата'}</dt>
                            <dd><time dateTime={totals.lastPaymentDate}>{formatDate(totals.lastPaymentDate)}</time></dd>
                          </div>
                        )}
                      </dl>
                      {settlementTab && <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 empty:hidden">
                        {totals.outstanding > 0 && (
                          <button type="button" onClick={() => openSettlementInvoices(type)}
                            className="text-sm font-medium text-blue-700 hover:underline">
                            {type === 'Income' ? 'Открыть доходные счета с остатком' : 'Открыть расходные счета с остатком'}
                          </button>
                        )}
                        {(totals.cancelledOutstanding ?? 0) > 0 && (
                          <button type="button" onClick={() => openSettlementInvoices(type, true)}
                            className="text-sm font-medium text-blue-700 hover:underline">
                            {type === 'Income' ? 'Открыть доходные счета с закрытым остатком' : 'Открыть расходные счета с закрытым остатком'}
                          </button>
                        )}
                      </div>}
                    </div>
                  ))}
                </div>}
        </section>
      )}
      {showStandaloneSettlement && (
        <section aria-label="Оплаты вне счетов" className="rounded border bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Оплаты вне счетов</h3>
            <button type="button" onClick={() => setStandaloneSummaryRevision(value => value + 1)}
              className="text-sm font-medium text-blue-700 hover:underline">Обновить отдельные платежи</button>
          </div>
          {!standaloneResult ? <p role="status" className="mt-2 text-sm text-slate-600">Загрузка отдельных платежей…</p>
            : 'error' in standaloneResult ? <p role="alert" className="mt-2 text-sm text-rose-700">{standaloneResult.error}</p>
              : standaloneResult.length === 0 ? <p className="mt-2 text-sm text-slate-600">Нет проведённых платежей без привязки к счёту.</p>
                : <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                  {standaloneResult.map(item => (
                    <div key={item.type}>
                      <dt>{item.type === 'Income' ? 'Получено вне счетов' : 'Оплачено вне счетов'}</dt>
                      <dd className="font-medium">{formatAmount(item.paid)} ₽</dd>
                      {item.lastPaymentDate && <dd className="text-slate-600">
                        {item.type === 'Income' ? 'Последнее отдельное поступление' : 'Последняя отдельная оплата'}{' '}
                        <time dateTime={item.lastPaymentDate}>{formatDate(item.lastPaymentDate)}</time>
                      </dd>}
                      <dd>
                        <button type="button" onClick={() => openFinancialList('money', item.type)}
                          className="mt-1 font-medium text-blue-700 hover:underline">
                          {item.type === 'Income' ? 'Открыть поступления вне счетов' : 'Открыть расходы вне счетов'}
                        </button>
                      </dd>
                    </div>
                  ))}
                </dl>}
        </section>
      )}
    </>
  );

  return (
    <div className="p-3 lg:p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <button onClick={() => { printOwner.invalidate(); delivery.invalidate(); editOwner.invalidate(); terminationOwner.invalidate(); addendumOwner.invalidate(); accountingOwner.invalidate(); onBack(); }} className="inline-flex items-center gap-2 rounded border px-3 py-2">
          <ArrowLeft className="h-4 w-4" />
          Назад
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {canEditContract && <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runWorkflowAction('markNotSigned')}
              disabled={notSignedDisabled}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
            >
              {workflowSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Не подписан
            </button>
            <button
              type="button"
              onClick={() => void runWorkflowAction('sendToSigning')}
              disabled={workflowDisabled}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
            >
              {workflowSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              На подписание
            </button>
            <button
              type="button"
              onClick={() => void runWorkflowAction('markConcluded')}
              disabled={workflowDisabled}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
            >
              {workflowSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Подписан клиентом
            </button>
            <button
              type="button"
              onClick={() => {
                const owner = terminationOwner.capture();
                if (!owner) return;
                const recoveryKey = contractDebtClosureRecoveryKey(contractId);
                const recovered = readDebtClosureRecovery(recoveryKey);
                if (recovered) setDebtClosureRecovery(recovered);
                setTerminationRequest({ scope: terminationOwner.scope, owner, recoveryKey });
              }}
              disabled={terminateDisabled}
              className="inline-flex items-center gap-2 rounded border border-orange-200 px-3 py-2 text-sm text-orange-700 disabled:opacity-60"
            >
              {workflowSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileX className="h-4 w-4" />}
              Расторгнуть
            </button>
            <button
              type="button"
              onClick={() => void runWorkflowAction('cancel')}
              disabled={cancelDisabled}
              className="inline-flex items-center gap-2 rounded border border-rose-200 px-3 py-2 text-sm text-rose-700 disabled:opacity-60"
            >
              {workflowSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Аннулировать
            </button>
            {canExport && (
              <button type="button" disabled={workflowDisabled} onClick={() => setAddendumRequest(addendumOwner.capture())}
                className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60">
                <FileText className="h-4 w-4" />
                {currentAddendumRecovery ? 'Продолжить сохранение доп. соглашения' : 'Доп. соглашение'}
              </button>
            )}
            {!editMode ? (
              <button
                onClick={startEditing}
                disabled={workflowSaving}
                className="inline-flex items-center gap-2 rounded border px-3 py-2"
              >
                <Pencil className="h-4 w-4" />
                Редактировать
              </button>
            ) : (
              <button onClick={discardEdits} disabled={saving} className="rounded border px-3 py-2 disabled:opacity-60">
                Отменить редактирование
              </button>
            )}

            {editMode && <button
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded bg-emerald-600 px-4 py-2 text-white disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Сохранить
            </button>}
          </div>}
        </div>
      </div>

      <section aria-labelledby="contract-heading" className="mb-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 id="contract-heading" className="break-words text-xl font-semibold text-slate-900">Договор № {contract.number || contract.id}</h1>
            {contract.title && <p className="mt-1 break-words text-sm text-slate-600">{contract.title}</p>}
          </div>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 text-sm font-medium text-slate-700">
            {DEFAULT_CONTRACT_STATUS_LABELS[contract.status ?? 'Draft']}
          </span>
        </div>
      </section>

      {editMode && <fieldset disabled={saving} className="mb-4 grid grid-cols-1 gap-3 rounded border bg-white p-4 md:grid-cols-2 lg:grid-cols-4">
          <legend className="px-1 text-sm font-semibold text-slate-800">Редактирование договора</legend>
          <label className="text-sm md:col-span-2">
            Название договора
            <input value={contract.title ?? ''} maxLength={200}
              onChange={event => setContract(previous => previous ? { ...previous, title: event.target.value } : previous)}
              className="mt-1 w-full rounded border px-2 py-1" />
          </label>
          <label className="text-sm">
            Номер договора
            <input
              value={contract.number}
              disabled={!editMode || !contractRules.allowManualNumberEdit}
              onChange={(event) =>
                setContract((prev) => (prev ? { ...prev, number: event.target.value } : prev))
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>

          <label className="text-sm">
            Дата договора
            <SystemDateInput
              type="date"
              value={toDateInputValue(contract.date) ?? ''}
              disabled={!editMode}
              onChange={(event) =>
                setContract((prev) =>
                  prev ? { ...prev, date: fromInputToApiDate(event.target.value) ?? prev.date } : prev,
                )
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>

          <label className="text-sm">
            Дата начала действия
            <SystemDateInput
              type="date"
              value={toDateInputValue(contract.startDate) ?? ''}
              disabled={!editMode}
              onChange={(event) =>
                setContract((prev) =>
                  prev ? { ...prev, startDate: fromInputToApiDate(event.target.value) } : prev,
                )
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>

          <ContractCounterpartyRoleField value={contract.counterpartyRole} disabled={!editMode}
            onChange={counterpartyRole => setContract(previous => previous ? { ...previous, counterpartyRole } : previous)} />
          <label className="text-sm">
            Режим договора
            <SystemSelect
              value={contract.billingMode}
              disabled={!editMode}
              onChange={(event) => {
                if (event.target.value === 'Actual') {
                  setAmountInput('');
                }

                setContract((prev) =>
                  prev
                    ? {
                      ...prev,
                      billingMode: event.target.value as Contract['billingMode'],
                      amount: event.target.value === 'Actual' ? null : prev.amount,
                    }
                    : prev,
                );
              }}
              className="mt-1 w-full rounded border px-2 py-1"
            >
              <option value="Fixed">Фиксированная сумма</option>
              <option value="Actual">Оплата по факту</option>
            </SystemSelect>
          </label>

          <label className="text-sm">
            Действует до
            <SystemDateInput
              type="date"
              value={toDateInputValue(contract.validUntil) ?? ''}
              disabled={!editMode || contract.isOpenEnded}
              onChange={(event) =>
                setContract((prev) =>
                  prev ? { ...prev, validUntil: fromInputToApiDate(event.target.value) } : prev,
                )
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>

          <label className="text-sm">
            Дата расторжения
            <SystemDateInput
              type="date"
              value={toDateInputValue(contract.terminationDate) ?? ''}
              disabled={!editMode}
              onChange={(event) =>
                setContract((prev) =>
                  prev ? { ...prev, terminationDate: fromInputToApiDate(event.target.value) } : prev,
                )
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>

          <label className="text-sm">
            Сумма договора
            <input
              value={amountInput}
              disabled={!editMode || contract.billingMode === 'Actual'}
              onChange={(event) => {
                const nextValue = event.target.value;
                setAmountInput(nextValue);

                const parsedAmount = parseAmountInput(nextValue);
                if (parsedAmount !== undefined) {
                  setContract((prev) => (prev ? { ...prev, amount: parsedAmount } : prev));
                }
              }}
              className="mt-1 w-full rounded border px-2 py-1"
              placeholder="0,00"
            />
            {contract.billingMode === 'Actual' ? (
              <div className="mt-1 text-xs text-slate-500">Сумма считается по привязанным счетам.</div>
            ) : null}
          </label>

          <label className="flex items-center gap-3 rounded border px-3 py-2 text-sm md:col-span-2 lg:col-span-1">
            <SystemCheckbox
              type="checkbox"
              checked={contract.isOpenEnded}
              disabled={!editMode}
              onChange={(event) =>
                setContract((prev) =>
                  prev
                    ? {
                      ...prev,
                      isOpenEnded: event.target.checked,
                      validUntil: event.target.checked ? null : prev.validUntil,
                    }
                    : prev,
                )
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>До исполнения обязательств</span>
          </label>

          <label className="text-sm md:col-span-2 lg:col-span-3">
            Описание
            <textarea
              value={contract.description ?? ''}
              disabled={!editMode}
              maxLength={2000}
              rows={2}
              onChange={(event) =>
                setContract((prev) => (prev ? { ...prev, description: event.target.value } : prev))
              }
              className="mt-1 w-full rounded border px-2 py-1"
            />
          </label>
      </fieldset>}

      <nav aria-label="Разделы договора" className="mb-3 flex flex-wrap items-center gap-2">
        {visibleTabs.filter(tab => tab !== 'invoices' && tab !== 'acts').map((tab) => (
          <button
            key={tab}
            type="button"
            aria-current={activeTab === tab ? 'true' : undefined}
            onClick={() => {
              if (tab === 'money' && standalonePaymentType) showContractPayments();
              else setActiveTab(tab);
            }}
            className={`rounded px-3 py-1 ${activeTab === tab ? 'bg-emerald-600 text-white' : 'border'}`}
          >
            {tabLabels[tab]}
          </button>
        ))}
        {accountingActions.length > 0 && (
          <button
            ref={accountingTrigger}
            type="button"
            aria-haspopup="menu"
            aria-expanded={Boolean(currentAccountingMenu)}
            aria-controls={currentAccountingMenu ? accountingMenuId : undefined}
            aria-current={activeTab === 'invoices' || activeTab === 'acts' ? 'true' : undefined}
            onClick={() => currentAccountingMenu ? closeAccountingMenu() : openAccountingMenu('first')}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              openAccountingMenu(event.key === 'ArrowUp' ? 'last' : 'first');
            }}
            className={`inline-flex items-center gap-2 rounded px-3 py-1 ${activeTab === 'invoices' || activeTab === 'acts' ? 'bg-emerald-600 text-white' : 'border'}`}
          >
            Бух. документы <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <TableContextMenu
          open={Boolean(currentAccountingMenu)}
          position={currentAccountingMenu?.position ?? null}
          actions={accountingActions}
          onClose={closeAccountingMenu}
          keyboardNavigation
          initialFocus={currentAccountingMenu?.initialFocus}
          returnFocusRef={accountingTrigger}
          menuId={accountingMenuId}
          ariaLabel="Бухгалтерские документы договора"
        />
      </nav>

      <section aria-labelledby={activeTab === 'clients' ? 'contract-parties-heading' : 'contract-overview-heading'}
        hidden={activeTab !== 'overview' && activeTab !== 'clients'} className="space-y-3">
        <div hidden={activeTab !== 'overview'} className="space-y-3">
          <h2 id="contract-overview-heading" className="sr-only">Обзор договора</h2>
          {!editMode && contract.billingMode === 'Fixed' && (
            <section aria-labelledby="contract-invoicing-heading" className="rounded border bg-white p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 id="contract-invoicing-heading" className="font-semibold">Выставлено по договору</h3>
                <p className="text-sm font-medium text-slate-700">{invoicing.label}</p>
              </div>
              {invoicing.percent !== null && (
                <>
                  <p className="mt-1 text-sm text-slate-600">Действующие доходные счета</p>
                  <progress aria-labelledby="contract-invoicing-heading"
                    aria-valuetext={`${invoicing.percent}% от суммы договора`}
                    className="mt-2 h-2 w-full accent-emerald-600" max={100} value={Math.min(invoicing.percent, 100)} />
                  <p className="mt-1 text-sm text-slate-600">
                    {invoicing.percent}%
                    {invoicing.delta !== null && (
                      invoicing.delta < 0
                        ? ` · Сверх суммы ${formatAmount(-invoicing.delta)}`
                        : invoicing.delta > 0 ? ` · Осталось выставить ${formatAmount(invoicing.delta)}` : ''
                    )}
                  </p>
                </>
              )}
            </section>
          )}
          {!editMode && (
            <div className="rounded border bg-white p-3">
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ['Дата договора', formatDate(contract.date)],
                  ['Дата начала действия', formatDate(contract.startDate)],
                  ['Срок действия', contract.isOpenEnded ? 'До исполнения обязательств' : formatDate(contract.validUntil)],
                  ['Режим договора', getContractBillingModeLabel(contract.billingMode)],
                ].map(([label, value]) => (
                  <div key={label}><dt className="text-slate-600">{label}</dt><dd className="mt-1 font-medium text-slate-900">{value}</dd></div>
                ))}
                {[
                  ['Описание', contract.description],
                  ['Причина расторжения', contract.terminationReason],
                  ['Условия расторжения', contract.terminationTerms],
                  ['Финансовые условия расторжения', contract.terminationFinancialTerms],
                  ['Причина аннулирования', contract.cancelledReason],
                ].map(([label, value]) => value && (
                  <div key={label} className="sm:col-span-2 lg:col-span-4">
                    <dt className="text-slate-600">{label}</dt>
                    <dd className="mt-1 whitespace-pre-wrap break-words text-slate-900">{value}</dd>
                  </div>
                ))}
              </dl>
              {canCreateTerminationAgreement && (
                <button type="button" className="mt-3 text-sm font-medium text-blue-700 hover:underline"
                  onClick={openTerminationAgreement}>
                  Открыть соглашение о расторжении
                </button>
              )}
            </div>
          )}
        </div>
        <div role={activeTab === 'overview' ? 'region' : undefined} aria-labelledby={activeTab === 'overview' ? 'contract-parties-heading' : undefined}
          className="rounded border bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="contract-parties-heading" ref={partiesHeading} tabIndex={-1} className="font-semibold">Стороны договора</h2>
            {activeTab === 'overview' && (
              <button type="button" onClick={() => {
                focusOpenedSection.current = 'clients';
                setActiveTab('clients');
              }} className="text-sm font-medium text-blue-700 hover:underline">Открыть список контрагентов</button>
            )}
          </div>
          <div className="mt-2 grid gap-3 text-sm lg:grid-cols-2">
            <div className="min-w-0">
              <h3 className="font-medium text-slate-600">Контрагенты</h3>
              <p className="mt-1 text-slate-600">
                Роль по договору{' '}
                <span className="font-medium">{CONTRACT_COUNTERPARTY_ROLE_LABELS[contract.counterpartyRole ?? 'Unspecified']}</span>
              </p>
              {!contract.clients?.length && !contract.legalEntities?.length ? (
                <p className="mt-1 text-slate-600">Контрагенты не указаны.</p>
              ) : (
                <ul className="mt-1 divide-y divide-slate-100">
                  {contract.clients?.map(client => (
                    <li key={`client:${client.id}`} className="break-words py-1">
                      {canViewClients && onOpenClient ? (
                        <button type="button" className="text-left font-medium text-blue-700 hover:underline"
                          onClick={() => {
                            if (activeTab === 'clients') onOpenClient(client.id, { scope: partiesScope });
                            else onOpenClient(client.id);
                          }}>{client.name}</button>
                      ) : <span className="font-medium text-slate-900">{client.name}</span>}
                      {client.company && <p className="text-slate-600">{client.company}</p>}
                    </li>
                  ))}
                  {contract.legalEntities?.map(entity => (
                    <li key={`entity:${entity.id}`} className="break-words py-1">
                        {canViewLegalEntities && onOpenLegalEntity ? (
                          <button type="button" className="text-left font-medium text-blue-700 hover:underline"
                            onClick={() => onOpenLegalEntity(entity.id)}>
                            {entity.shortName || entity.fullName || `Юрлицо №${entity.id}`}
                          </button>
                        ) : <span className="font-medium text-slate-900">{entity.shortName || entity.fullName || `Юрлицо №${entity.id}`}</span>}
                      {entity.inn && <p className="text-slate-600">ИНН {entity.inn}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="min-w-0">
              <h3 className="mb-1 font-medium text-slate-600">Наша организация</h3>
              <DocumentSellerPicker
                kind="contract"
                documentId={contract.id}
                companyId={contract.sellerCompanyId}
                branchId={contract.sellerBranchId}
                frozen={contract.sellerFrozen}
                snapshotInfo={contract.sellerSnapshotInfo}
                canEdit={rolePermissions.contracts.canEdit}
                onChanged={handleContractSellerChanged}
                showSingleCompany
              />
            </div>
          </div>
        </div>
        <div hidden={activeTab !== 'overview'} className="space-y-3">
          {!editMode && (
            <section aria-label="Этапы договора" className="rounded border bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 ref={overviewStagesHeading} tabIndex={-1} className="font-semibold">Этапы договора</h3>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => {
                    focusOpenedSection.current = 'chronology';
                    setActiveTab('chronology');
                  }} className="text-sm font-medium text-blue-700 hover:underline">Открыть хронологию</button>
                  {canViewAudit && (
                    <button type="button" onClick={() => setActiveTab('history')}
                      className="text-sm font-medium text-blue-700 hover:underline">Открыть историю договора</button>
                  )}
                </div>
              </div>
              {datedLifecycle.length > 0 && renderLifecycle(datedLifecycle, 'mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4')}
              {chronologyLoading && <p role="status" className="mt-2 text-sm text-slate-600">Загружаем события по счетам, актам и платежам…</p>}
              {chronologyErrors.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-rose-700">
                  <p>Часть этапов по документам недоступна.</p>
                  <button type="button" onClick={retryChronologySummaries} className="font-medium underline">Повторить загрузку этапов</button>
                </div>
              )}
              {datedLifecycle.length === 0 && !chronologyLoading && chronologyErrors.length === 0 && (
                <p className="mt-2 text-sm text-slate-600">Даты этапов пока не указаны.</p>
              )}
            </section>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded border bg-white p-4">
              <div className="text-xs uppercase tracking-wide text-slate-500">Сумма договора</div>
              <div className="mt-2 text-xl font-semibold text-slate-900">{formatAmount(effectiveAmount)}</div>
              <div className="mt-1 text-xs text-slate-500">{getContractBillingModeLabel(contract.billingMode)}</div>
            </div>
            <div className="rounded border bg-white p-4">
              <div className="text-xs uppercase tracking-wide text-slate-500">Сумма всех связанных счетов</div>
              <div className="mt-2 text-xl font-semibold text-slate-900">{formatAmount(contract.invoiceAmountTotal)}</div>
              <div className="mt-1 text-xs text-slate-500">Доходные и расходные, включая аннулированные</div>
              {!editMode && canViewInvoices && (
                <button type="button" onClick={() => openFinancialList('invoices')}
                  className="mt-1 text-sm font-medium text-blue-700 hover:underline">Открыть счета договора</button>
              )}
            </div>
            <div className="rounded border bg-white p-4">
              <div className="text-xs uppercase tracking-wide text-slate-500">Сумма актов</div>
              <div className="mt-2 text-xl font-semibold text-slate-900">{formatAmount(contract.actAmountTotal)}</div>
              <div className="mt-1 text-xs text-slate-500">Ручные акты и акты по счетам договора</div>
              {loadedActSummary?.lastSignedAt && <p className="mt-1 text-sm">Последнее подписание акта <time dateTime={loadedActSummary.lastSignedAt}>{formatDate(loadedActSummary.lastSignedAt)}</time></p>}
              {actSummaryFailed && (
                <p className="mt-1 text-sm text-rose-700">Не удалось загрузить дату подписания акта.{' '}
                  <button type="button" onClick={() => setActSummaryRevision(value => value + 1)} className="underline">Повторить</button>
                </p>
              )}
              {!editMode && canViewActs && (
                <button type="button" onClick={() => openFinancialList('acts')}
                  className="mt-1 text-sm font-medium text-blue-700 hover:underline">Открыть акты договора</button>
              )}
            </div>
            <div className="rounded border bg-white p-4">
              <div className="text-xs uppercase tracking-wide text-slate-500">Сумма платежей</div>
              <div className="mt-2 text-xl font-semibold text-slate-900">{formatAmount(contract.paymentAmountTotal)}</div>
              <div className="mt-1 text-xs text-slate-500">По платежам, связанным с договором</div>
              {!editMode && canViewPayments && (
                <button type="button" onClick={() => openFinancialList('money')}
                  className="mt-1 text-sm font-medium text-blue-700 hover:underline">Открыть платежи договора</button>
              )}
            </div>
          </div>

          {activeTab === 'overview' && settlementPanels}
          {reconciliationWarnings.length > 0 ? (
            <div className="flex gap-3 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                {reconciliationWarnings.map((warning) => (
                  <div key={warning.kind}>
                    {warning.label}: {formatAmount(warning.amount)} · разница {formatAmount(warning.difference)}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {activeTab === 'overview' && !editMode && canView && contract.id === contractId && (
            <ContractAttachments key={JSON.stringify([printScope, attachmentsRevision])} contractId={contract.id}
              canExport={canExport} onOpenDocuments={() => {
                focusOpenedSection.current = 'attachments';
                setActiveTab('documents');
              }} />
          )}
          {activeTab === 'overview' && !editMode && contract.id === contractId && (
            <ContractCommentsPanel key={editOwner.scope} contractId={contract.id} canPost={canEditContract}
              onOpenDiscussion={() => setActiveTab('comments')} />
          )}
        </div>

        {activeTab === 'clients' && (
          <div className="rounded border bg-white">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <h3 className="font-semibold">Контрагенты договора</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                  className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-1.5 text-sm text-slate-700"
                >
                  <Settings2 className="h-4 w-4" />
                  {settingsOpen ? 'Скрыть настройки' : 'Настроить таблицу'}
                </button>
                <button
                  onClick={() => {
                    if (canSelectCounterparties) {
                      setPickerOpen(true);
                    }
                  }}
                  disabled={!editMode || !canSelectCounterparties}
                  className="inline-flex items-center gap-2 rounded border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm text-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  Добавить контрагента
                </button>
              </div>
            </div>
            {settingsOpen ? (
              <div className="border-b border-slate-100 p-4">
                <TableColumnSettings
                  columns={CLIENT_TABLE_COLUMNS.map((column) => ({
                    key: column.key,
                    label: column.label,
                  }))}
                  columnOrder={clientColumnOrder}
                  visibleColumns={clientVisibleColumns}
                  draggingColumn={draggingClientColumn}
                  onToggleColumn={toggleClientColumn}
                  onMoveColumn={moveClientColumn}
                  onDragStart={handleClientColumnDragStart}
                  onDragOver={handleClientColumnDragOver}
                  onDrop={handleClientColumnDrop}
                  onDragEnd={handleClientColumnDragEnd}
                  onReset={resetClientTableSettings}
                />
              </div>
            ) : null}
            <div className="overflow-x-auto">
              <table
                className="min-w-full table-fixed divide-y text-sm"
                style={{ width: getClientTableWidth(110), minWidth: '100%' }}
              >
                <colgroup>
                  {visibleClientColumns.map((column) => (
                    <col key={column.key} style={{ width: getClientColumnWidth(column.key) }} />
                  ))}
                  <col style={{ width: 110 }} />
                </colgroup>
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    {visibleClientColumns.map((column) => (
                      <th
                        key={column.key}
                        style={{ width: getClientColumnWidth(column.key) }}
                        className={`relative px-3 py-2 text-left ${
                          draggingClientColumn === column.key ? 'bg-blue-50 text-blue-700' : ''
                        }`}
                        onDragOver={handleClientColumnDragOver}
                        onDrop={(event) => handleClientColumnDrop(column.key, event)}
                      >
                        <div
                          className="inline-flex min-w-0 select-none items-center gap-2"
                          draggable
                          onDragStart={(event) => handleClientColumnDragStart(column.key, event)}
                          onDragEnd={handleClientColumnDragEnd}
                          title="Перетащите, чтобы изменить порядок"
                        >
                          <GripVertical className="h-4 w-4 text-slate-400" />
                          <span className="truncate">{column.label}</span>
                        </div>
                        <div
                          role="separator"
                          aria-label={`Изменить ширину колонки ${column.label}`}
                          className="absolute right-0 top-0 h-full w-2 cursor-col-resize"
                          onMouseDown={(event) => handleClientResizeStart(column.key, event)}
                          onDragStart={(event) => event.preventDefault()}
                        />
                      </th>
                    ))}
                    <th className="px-3 py-2 text-right">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {((contract.clients ?? []).length + (contract.legalEntities ?? []).length) === 0 ? (
                    <tr>
                      <td colSpan={visibleClientColumns.length + 1} className="px-3 py-6 text-center text-slate-500">
                        Контрагенты не найдены
                      </td>
                    </tr>
                  ) : (
                    (contract.clients ?? []).map((client) => (
                      <tr key={client.id}>
                        {visibleClientColumns.map((column) => (
                          <td
                            key={column.key}
                            style={{ width: getClientColumnWidth(column.key) }}
                            className="max-w-0 overflow-hidden px-3 py-2 align-top"
                          >
                            {column.key === 'name' ? (
                              canViewClients && onOpenClient ? (
                              <button
                                className="text-blue-700 hover:underline"
                                onClick={() => onOpenClient(client.id, { scope: partiesScope })}
                              >
                                {client.name}
                              </button>
                              ) : (
                                <span>{client.name}</span>
                              )
                            ) : column.key === 'company' ? (
                              client.company || '—'
                            ) : (
                              <input
                                disabled={!editMode}
                                value={client.comment ?? ''}
                                onChange={(event) =>
                                  setContract((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          clients: prev.clients.map((item) =>
                                            item.id === client.id ? { ...item, comment: event.target.value } : item,
                                          ),
                                        }
                                      : prev,
                                  )
                                }
                                className="w-full rounded border px-2 py-1"
                              />
                            )}
                          </td>
                        ))}
                        <td className="px-3 py-2 text-right">
                          <button
                            disabled={!editMode}
                            onClick={() =>
                              setContract((prev) =>
                                prev
                                  ? { ...prev, clients: prev.clients.filter((item) => item.id !== client.id) }
                                  : prev,
                              )
                            }
                            className="rounded border border-rose-200 p-1 text-rose-600 disabled:opacity-60"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                  {(contract.legalEntities ?? []).map((entity) => (
                    <tr key={`legal:${entity.id}`}>
                      {visibleClientColumns.map((column) => (
                        <td
                          key={column.key}
                          style={{ width: getClientColumnWidth(column.key) }}
                          className="max-w-0 overflow-hidden px-3 py-2 align-top"
                        >
                          {column.key === 'name' ? (
                            canViewLegalEntities && onOpenLegalEntity ? (
                              <button type="button" className="text-left font-medium text-blue-700 hover:underline"
                                onClick={() => onOpenLegalEntity(entity.id)}>
                                {entity.shortName || entity.fullName || `Юрлицо #${entity.id}`}
                              </button>
                            ) : <span className="font-medium text-slate-700">{entity.shortName || entity.fullName || `Юрлицо #${entity.id}`}</span>
                          ) : column.key === 'company' ? (
                            [entity.inn ? `ИНН ${entity.inn}` : '', entity.kpp ? `КПП ${entity.kpp}` : ''].filter(Boolean).join(', ') || entity.fullName || '—'
                          ) : (
                            <input
                              disabled={!editMode}
                              value={entity.comment ?? ''}
                              onChange={(event) =>
                                setContract((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        legalEntities: (prev.legalEntities ?? []).map((item) =>
                                          item.id === entity.id ? { ...item, comment: event.target.value } : item,
                                        ),
                                      }
                                    : prev,
                                )
                              }
                              className="w-full rounded border px-2 py-1"
                            />
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right">
                        <button
                          disabled={!editMode}
                          onClick={() =>
                            setContract((prev) =>
                              prev
                                ? { ...prev, legalEntities: (prev.legalEntities ?? []).filter((item) => item.id !== entity.id) }
                                : prev,
                            )
                          }
                          className="rounded border border-rose-200 p-1 text-rose-600 disabled:opacity-60"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </section>

      {canReturnToChronology && (
        <button type="button" onClick={() => {
          focusOpenedSection.current = 'chronology';
          setSettlementRevision(value => value + 1);
          setActiveTab('chronology');
        }} className="mb-3 text-sm font-medium text-blue-700 hover:underline">
          Вернуться к хронологии договора
        </button>
      )}
      {canReturnToAgreement && (
        <button type="button" onClick={() => {
          setSettlementRevision(value => value + 1);
          openTerminationAgreement();
        }} className="mb-3 text-sm font-medium text-blue-700 hover:underline">
          Вернуться к соглашению о расторжении
        </button>
      )}
      {canReturnToAccountingDocuments && !canReturnToAgreement && (
        <button type="button" onClick={() => {
          focusOpenedSection.current = 'accountingDocuments';
          setActiveTab('documents');
        }} className="mb-3 text-sm font-medium text-blue-700 hover:underline">
          Вернуться к документам договора
        </button>
      )}
      {returnToSettlement && (
        <button type="button" onClick={() => {
          focusOpenedSection.current = 'settlement';
          setSettlementRevision(value => value + 1);
          setActiveTab(returnToSettlement);
        }} className="mb-3 text-sm font-medium text-blue-700 hover:underline">
          Вернуться к оплатам и остаткам
        </button>
      )}
      {activeTab === 'invoices' && canViewInvoices && (
        <div className="rounded border bg-white">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div>
              <h3 ref={financialListHeading} tabIndex={-1} className="font-semibold">
                {invoiceScope === 'contract' ? 'Счета в договоре' : 'Счета клиентов договора'}
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                {closedRemainderOnly ? settlementInvoiceType === 'Expense'
                  ? 'Расходные счета договора, по которым закрыли неоплаченный остаток.'
                  : 'Доходные счета договора, по которым закрыли неоплаченный остаток.'
                  : invoiceScope === 'contract'
                  ? outstandingInvoiceType === 'Income'
                    ? 'Доходные счета договора с остатком к получению.'
                    : outstandingInvoiceType === 'Expense'
                      ? 'Расходные счета договора с остатком к оплате.'
                      : settlementInvoiceType
                        ? settlementInvoiceType === 'Income' ? 'Действующие доходные счета договора.' : 'Действующие расходные счета договора.'
                      : 'Сейчас показаны только счета, связанные с договором.'
                  : 'Сейчас показаны все счета клиентов договора. В верхнюю сумму входят только счета, связанные с договором.'}
              </p>
              <div className="mt-3 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-sm">
                <button
                  type="button"
                  onClick={() => { if (invoiceScope !== 'contract' || outstandingInvoiceType || settlementInvoiceType) showInvoices('contract'); }}
                  className={`rounded-md px-3 py-1.5 ${
                    invoiceScope === 'contract' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Только в договоре
                </button>
                <button
                  type="button"
                  onClick={() => { if (invoiceScope !== 'clients') showInvoices('clients'); }}
                  className={`rounded-md px-3 py-1.5 ${
                    invoiceScope === 'clients' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Все счета клиентов
                </button>
              </div>
              {outstandingInvoiceType && (
                <button type="button" onClick={() => showInvoices('contract')}
                  className="ml-3 text-sm font-medium text-blue-700 hover:underline">Сбросить фильтр по остатку</button>
              )}
              {settlementInvoiceType && (
                <button type="button" onClick={() => showInvoices('contract')}
                  className="ml-3 text-sm font-medium text-blue-700 hover:underline">Показать все счета договора</button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-1.5 text-sm text-slate-700"
            >
              <Settings2 className="h-4 w-4" />
              {settingsOpen ? 'Скрыть настройки' : 'Настроить таблицу'}
            </button>
          </div>
          {settingsOpen ? (
            <div className="border-b border-slate-100 p-4">
              <TableColumnSettings
                columns={INVOICE_TABLE_COLUMNS.map((column) => ({
                  key: column.key,
                  label: column.label,
                }))}
                columnOrder={invoiceColumnOrder}
                visibleColumns={invoiceVisibleColumns}
                draggingColumn={draggingInvoiceColumn}
                onToggleColumn={toggleInvoiceColumn}
                onMoveColumn={moveInvoiceColumn}
                onDragStart={handleInvoiceColumnDragStart}
                onDragOver={handleInvoiceColumnDragOver}
                onDrop={handleInvoiceColumnDrop}
                onDragEnd={handleInvoiceColumnDragEnd}
                onReset={resetInvoiceTableSettings}
                footer={
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <span>Строк на странице</span>
                    <SystemSelect
                      value={invoicePageSize}
                      onChange={(event) => { setInvoicePage(1); setInvoicePageSize(Number(event.target.value) || invoicePageSize); }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700"
                    >
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </SystemSelect>
                  </div>
                }
              />
            </div>
          ) : null}
          <ContractDocumentSearch key={JSON.stringify([invoiceListScope, invoiceScope, outstandingInvoiceType, settlementInvoiceType, closedRemainderOnly])}
            label="Поиск счетов" search={invoiceSearch} onSearch={search => {
              if (search === invoiceSearch) return;
              setInvoiceState({ ...createTabListState<Invoice>(), loading: true });
              setInvoicePosition({ scope: invoiceListScope, page: 1, relatedScope: invoiceScope,
                outstandingType: outstandingInvoiceType, settlementType: settlementInvoiceType, closedRemainderOnly, search });
            }} />
          <div className="overflow-x-auto">
            <table
              className="min-w-full table-fixed divide-y text-sm"
              style={{ width: getInvoiceTableWidth(120), minWidth: '100%' }}
            >
              <colgroup>
                {visibleInvoiceColumns.map((column) => (
                  <col key={column.key} style={{ width: getInvoiceColumnWidth(column.key) }} />
                ))}
                <col style={{ width: 120 }} />
              </colgroup>
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {visibleInvoiceColumns.map((column) => (
                    <th
                      key={column.key}
                      style={{ width: getInvoiceColumnWidth(column.key) }}
                      className={`relative px-3 py-2 ${
                        column.align === 'right' ? 'text-right' : 'text-left'
                      } ${draggingInvoiceColumn === column.key ? 'bg-blue-50 text-blue-700' : ''}`}
                      onDragOver={handleInvoiceColumnDragOver}
                      onDrop={(event) => handleInvoiceColumnDrop(column.key, event)}
                    >
                      <div
                        className={`inline-flex min-w-0 select-none items-center gap-2 ${
                          column.align === 'right' ? 'justify-end' : ''
                        }`}
                        draggable
                        onDragStart={(event) => handleInvoiceColumnDragStart(column.key, event)}
                        onDragEnd={handleInvoiceColumnDragEnd}
                        title="Перетащите, чтобы изменить порядок"
                      >
                        <GripVertical className="h-4 w-4 text-slate-400" />
                        <span className="truncate">{column.label}</span>
                      </div>
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${column.label}`}
                        className="absolute right-0 top-0 h-full w-2 cursor-col-resize"
                        onMouseDown={(event) => handleInvoiceResizeStart(column.key, event)}
                        onDragStart={(event) => event.preventDefault()}
                      />
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right">В договоре</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {invoiceState.loading ? (
                  <tr>
                    <td colSpan={visibleInvoiceColumns.length + 1} className="px-3 py-8 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Загрузка счетов...
                      </span>
                    </td>
                  </tr>
                ) : invoiceState.error ? (
                  <tr>
                    <td colSpan={visibleInvoiceColumns.length + 1} className="px-3 py-6 text-center text-rose-600">
                      <p role="alert">{invoiceState.error}</p>
                      <button type="button" className="mt-2 font-medium text-indigo-700 underline"
                        onClick={() => setInvoiceListRetry(value => value + 1)}>Повторить загрузку счетов</button>
                    </td>
                  </tr>
                ) : invoiceState.items.length === 0 ? (
                  <tr>
                    <td colSpan={visibleInvoiceColumns.length + 1} className="px-3 py-6 text-center text-slate-500">
                      {outstandingInvoiceType ? 'Счетов с остатком нет' : 'Счета не найдены'}
                    </td>
                  </tr>
                ) : (
                  invoiceState.items.map((item) => (
                    <tr key={item.id}>
                      {visibleInvoiceColumns.map((column) => (
                        <td
                          key={column.key}
                          style={{ width: getInvoiceColumnWidth(column.key) }}
                          className={`max-w-0 overflow-hidden px-3 py-2 align-top ${
                            column.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          {column.key === 'number' ? (
                            <>
                              <button
                                ref={item.id === focusDocumentId ? financialDocumentButton : undefined}
                                className="text-blue-700 hover:underline"
                                onClick={() => canViewInvoices && onOpenInvoiceEditor?.(item.id, {
                                  tab: 'invoices', scope: invoiceListScope, page: invoicePage, openedDocumentId: item.id,
                                  relatedScope: invoiceScope, outstandingType: outstandingInvoiceType,
                                  ...(settlementInvoiceType && { settlementType: settlementInvoiceType }),
                                  ...(closedRemainderOnly && { closedRemainderOnly: true }),
                                  ...(invoiceSearch && { search: invoiceSearch }),
                                  ...(canReturnToAgreement && { fromTerminationAgreement: true }),
                                  ...(canReturnToAccountingDocuments && { fromAccountingDocuments: true }),
                                  ...(canReturnToChronology && { fromChronologyList: true }),
                                  ...(returnToSettlement && { settlementOrigin: returnToSettlement }),
                                })}
                              >
                                {item.number}
                              </button>
                              {(item.closedRemainderAmount ?? 0) > 0 && (
                                <span className="block text-xs text-slate-600">Закрыто {formatAmount(item.closedRemainderAmount)} ₽</span>
                              )}
                            </>
                          ) : column.key === 'client' ? (
                            item.type === 'Expense'
                              ? item.counterpartyName || item.expenseLegalEntityName || item.expenseClientName || item.legalEntityName || item.clientName || '—'
                              : item.clientName || item.legalEntityName || item.counterpartyName || '—'
                          ) : column.key === 'date' ? (
                            formatDate(item.date)
                          ) : column.key === 'amount' ? (
                            formatAmount(item.amount)
                          ) : column.key === 'paid' ? (
                            formatAmount(item.paidAmount)
                          ) : column.key === 'outstanding' ? (
                            formatAmount(item.outstandingAmount)
                          ) : (
                            getContractInvoicePaymentStatus(item)
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right">
                        <SystemCheckbox
                          type="checkbox"
                          disabled={!editMode}
                          checked={(contract.invoiceIds ?? []).includes(item.id)}
                          onChange={() => toggleId('invoiceIds', item.id)}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={invoicePage}
            totalPages={invoiceTotalPages}
            totalItems={invoiceState.total}
            pageSize={invoicePageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageChange={setInvoicePage}
            onPageSizeChange={size => { setInvoicePage(1); setInvoicePageSize(size); }}
          />
        </div>
      )}

      {activeTab === 'acts' && canViewActs && (
        <div className="rounded border bg-white">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div>
              <h3 ref={financialListHeading} tabIndex={-1} className="font-semibold">
                {actScope === 'contract' ? 'Акты в договоре' : 'Акты клиентов договора'}
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                {actScope === 'contract'
                  ? signedActsOnly ? 'Подписанные акты договора, от новых подписаний к старым.'
                    : 'Сейчас показаны акты, попавшие в договор напрямую или через счета договора.'
                  : 'Сейчас показаны все акты клиентов договора. Если акт связан со счетом договора, он считается включенным автоматически.'}
              </p>
              <div className="mt-3 inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1 text-sm">
                <button
                  type="button"
                  onClick={() => setActScope('contract')}
                  className={`rounded-md px-3 py-1.5 ${
                    actScope === 'contract' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Только в договоре
                </button>
                <button
                  type="button"
                  onClick={() => setActScope('clients')}
                  className={`rounded-md px-3 py-1.5 ${
                    actScope === 'clients' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Все акты клиентов
                </button>
              </div>
              {signedActsOnly && <button type="button" onClick={() => showContractActs()}
                className="ml-3 text-sm font-medium text-blue-700 hover:underline">Показать все акты договора</button>}
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-1.5 text-sm text-slate-700"
            >
              <Settings2 className="h-4 w-4" />
              {settingsOpen ? 'Скрыть настройки' : 'Настроить таблицу'}
            </button>
          </div>
          {settingsOpen ? (
            <div className="border-b border-slate-100 p-4">
              <TableColumnSettings
                columns={ACT_TABLE_COLUMNS.map((column) => ({
                  key: column.key,
                  label: column.label,
                }))}
                columnOrder={actColumnOrder}
                visibleColumns={actVisibleColumns}
                draggingColumn={draggingActColumn}
                onToggleColumn={toggleActColumn}
                onMoveColumn={moveActColumn}
                onDragStart={handleActColumnDragStart}
                onDragOver={handleActColumnDragOver}
                onDrop={handleActColumnDrop}
                onDragEnd={handleActColumnDragEnd}
                onReset={resetActTableSettings}
                footer={
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <span>Строк на странице</span>
                    <SystemSelect
                      value={actPageSize}
                      onChange={(event) => { setActPage(1); setActPageSize(Number(event.target.value) || actPageSize); }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700"
                    >
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </SystemSelect>
                  </div>
                }
              />
            </div>
          ) : null}
          <ContractDocumentSearch key={JSON.stringify([actListScope, actScope, signedActsOnly])}
            label="Поиск актов" search={actSearch} onSearch={search => {
              if (search === actSearch) return;
              setActState({ ...createTabListState<Act>(), loading: true });
              setActPosition({ scope: actListScope, page: 1, relatedScope: actScope, signedWithDateOnly: signedActsOnly, search });
            }} />
          <div className="overflow-x-auto">
            <table
              className="min-w-full table-fixed divide-y text-sm"
              style={{ width: getActTableWidth(120), minWidth: '100%' }}
            >
              <colgroup>
                {visibleActColumns.map((column) => (
                  <col key={column.key} style={{ width: getActColumnWidth(column.key) }} />
                ))}
                <col style={{ width: 120 }} />
              </colgroup>
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {visibleActColumns.map((column) => (
                    <th
                      key={column.key}
                      style={{ width: getActColumnWidth(column.key) }}
                      className={`relative px-3 py-2 ${
                        column.align === 'right' ? 'text-right' : 'text-left'
                      } ${draggingActColumn === column.key ? 'bg-blue-50 text-blue-700' : ''}`}
                      onDragOver={handleActColumnDragOver}
                      onDrop={(event) => handleActColumnDrop(column.key, event)}
                    >
                      <div
                        className={`inline-flex min-w-0 select-none items-center gap-2 ${
                          column.align === 'right' ? 'justify-end' : ''
                        }`}
                        draggable
                        onDragStart={(event) => handleActColumnDragStart(column.key, event)}
                        onDragEnd={handleActColumnDragEnd}
                        title="Перетащите, чтобы изменить порядок"
                      >
                        <GripVertical className="h-4 w-4 text-slate-400" />
                        <span className="truncate">{signedActsOnly && column.key === 'date' ? 'Дата подписания' : column.label}</span>
                      </div>
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${column.label}`}
                        className="absolute right-0 top-0 h-full w-2 cursor-col-resize"
                        onMouseDown={(event) => handleActResizeStart(column.key, event)}
                        onDragStart={(event) => event.preventDefault()}
                      />
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right">В договоре</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {actState.loading ? (
                  <tr>
                    <td colSpan={visibleActColumns.length + 1} className="px-3 py-8 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Загрузка актов...
                      </span>
                    </td>
                  </tr>
                ) : actState.error ? (
                  <tr>
                    <td colSpan={visibleActColumns.length + 1} className="px-3 py-6 text-center text-rose-600">
                      <p role="alert">{actState.error}</p>
                      <button type="button" className="mt-2 font-medium text-indigo-700 underline"
                        onClick={() => setActListRetry(value => value + 1)}>Повторить загрузку актов</button>
                    </td>
                  </tr>
                ) : actState.items.length === 0 ? (
                  <tr>
                    <td colSpan={visibleActColumns.length + 1} className="px-3 py-6 text-center text-slate-500">
                      Акты не найдены
                    </td>
                  </tr>
                ) : (
                  actState.items.map((item) => (
                    <tr key={item.id}>
                      {visibleActColumns.map((column) => (
                        <td
                          key={column.key}
                          style={{ width: getActColumnWidth(column.key) }}
                          className={`max-w-0 overflow-hidden px-3 py-2 align-top ${
                            column.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          {column.key === 'number' ? (
                            <button
                              ref={item.id === focusDocumentId ? financialDocumentButton : undefined}
                              className="text-blue-700 hover:underline"
                              onClick={() => canViewActs && onOpenActEditor?.(item.id, {
                                tab: 'acts', scope: actListScope, page: actPage, relatedScope: actScope, openedDocumentId: item.id,
                                ...(signedActsOnly && { signedWithDateOnly: true }),
                                ...(actSearch && { search: actSearch }),
                                ...(canReturnToAccountingDocuments && { fromAccountingDocuments: true }),
                                ...(canReturnToChronology && { fromChronologyList: true }),
                              })}
                            >
                              {item.number}
                            </button>
                          ) : column.key === 'client' ? (
                            item.clientName || '—'
                          ) : column.key === 'date' ? (
                            signedActsOnly && item.signedAt ? (
                              <>
                                <time dateTime={item.signedAt}>{formatDate(item.signedAt)}</time>
                                <span className="block text-xs text-slate-500">Акт от {formatDate(item.date)}</span>
                              </>
                            ) : formatDate(item.date)
                          ) : column.key === 'amount' ? (
                            formatAmount(item.amount)
                          ) : (
                            item.status
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right">
                        {(() => {
                          const linkedViaInvoice =
                            typeof item.invoiceId === 'number' && (contract.invoiceIds ?? []).includes(item.invoiceId);
                          const checked = linkedViaInvoice || (contract.actIds ?? []).includes(item.id);
                          return (
                            <SystemCheckbox
                              type="checkbox"
                              disabled={!editMode || linkedViaInvoice}
                              checked={checked}
                              onChange={() => toggleId('actIds', item.id)}
                            />
                          );
                        })()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={actPage}
            totalPages={actTotalPages}
            totalItems={actState.total}
            pageSize={actPageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageChange={setActPage}
            onPageSizeChange={size => { setActPage(1); setActPageSize(size); }}
          />
        </div>
      )}

      {activeTab === 'money' && canViewPayments && (
        <div className="rounded border bg-white">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h3 ref={financialListHeading} tabIndex={-1} className="font-semibold">Платежи договора</h3>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-1.5 text-sm text-slate-700"
            >
              <Settings2 className="h-4 w-4" />
              {settingsOpen ? 'Скрыть настройки' : 'Настроить таблицу'}
            </button>
          </div>
          <div className="border-b border-slate-100 px-4 py-2 text-sm text-slate-500">
            {standalonePaymentType ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>{standalonePaymentType === 'Income' ? 'Поступления вне счетов' : 'Расходы вне счетов'}</span>
                <button type="button" onClick={() => showContractPayments()} className="font-medium text-blue-700 hover:underline">
                  Показать все платежи договора
                </button>
              </div>
            ) : 'Здесь показаны только платежи, связанные с договором. Счета-документы остаются в отдельной вкладке счетов.'}
          </div>
          <ContractDocumentSearch key={JSON.stringify([paymentListScope, standalonePaymentType])}
            label="Поиск платежей" search={paymentSearch} onSearch={search => {
              if (search !== paymentSearch) setPaymentPage(1, search);
            }} />
          {settingsOpen ? (
            <div className="border-b border-slate-100 p-4">
              <TableColumnSettings
                columns={PAYMENT_TABLE_COLUMNS.map((column) => ({
                  key: column.key,
                  label: column.label,
                }))}
                columnOrder={paymentColumnOrder}
                visibleColumns={paymentVisibleColumns}
                draggingColumn={draggingPaymentColumn}
                onToggleColumn={togglePaymentColumn}
                onMoveColumn={movePaymentColumn}
                onDragStart={handlePaymentColumnDragStart}
                onDragOver={handlePaymentColumnDragOver}
                onDrop={handlePaymentColumnDrop}
                onDragEnd={handlePaymentColumnDragEnd}
                onReset={resetPaymentTableSettings}
                footer={
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <span>Строк на странице</span>
                    <SystemSelect
                      value={paymentPageSize}
                      onChange={(event) => { setPaymentPage(1); setPaymentPageSize(Number(event.target.value) || paymentPageSize); }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700"
                    >
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </SystemSelect>
                  </div>
                }
              />
            </div>
          ) : null}
          <div className="overflow-x-auto">
            <table
              className="min-w-full table-fixed divide-y text-sm"
              style={{ width: getPaymentTableWidth(120), minWidth: '100%' }}
            >
              <colgroup>
                {visiblePaymentColumns.map((column) => (
                  <col key={column.key} style={{ width: getPaymentColumnWidth(column.key) }} />
                ))}
                <col style={{ width: 120 }} />
              </colgroup>
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {visiblePaymentColumns.map((column) => (
                    <th
                      key={column.key}
                      style={{ width: getPaymentColumnWidth(column.key) }}
                      className={`relative px-3 py-2 ${
                        column.align === 'right' ? 'text-right' : 'text-left'
                      } ${draggingPaymentColumn === column.key ? 'bg-blue-50 text-blue-700' : ''}`}
                      onDragOver={handlePaymentColumnDragOver}
                      onDrop={(event) => handlePaymentColumnDrop(column.key, event)}
                    >
                      <div
                        className={`inline-flex min-w-0 select-none items-center gap-2 ${
                          column.align === 'right' ? 'justify-end' : ''
                        }`}
                        draggable
                        onDragStart={(event) => handlePaymentColumnDragStart(column.key, event)}
                        onDragEnd={handlePaymentColumnDragEnd}
                        title="Перетащите, чтобы изменить порядок"
                      >
                        <GripVertical className="h-4 w-4 text-slate-400" />
                        <span className="truncate">
                          {standalonePaymentType && column.key === 'amount' ? 'Оплачено'
                            : standalonePaymentType && column.key === 'date' ? 'Дата оплаты' : column.label}
                        </span>
                      </div>
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${column.label}`}
                        className="absolute right-0 top-0 h-full w-2 cursor-col-resize"
                        onMouseDown={(event) => handlePaymentResizeStart(column.key, event)}
                        onDragStart={(event) => event.preventDefault()}
                      />
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right">В договоре</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {paymentState.loading ? (
                  <tr>
                    <td colSpan={visiblePaymentColumns.length + 1} className="px-3 py-8 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Загрузка платежей...
                      </span>
                    </td>
                  </tr>
                ) : paymentState.error ? (
                  <tr>
                    <td colSpan={visiblePaymentColumns.length + 1} className="px-3 py-6 text-center text-rose-600">
                      <p role="alert">{paymentState.error}</p>
                      <button type="button" className="mt-2 font-medium text-indigo-700 underline"
                        onClick={() => setPaymentListRetry(value => value + 1)}>Повторить загрузку платежей</button>
                    </td>
                  </tr>
                ) : paymentState.items.length === 0 ? (
                  <tr>
                    <td colSpan={visiblePaymentColumns.length + 1} className="px-3 py-6 text-center text-slate-500">
                      Платежи не найдены
                    </td>
                  </tr>
                ) : (
                  paymentState.items.map((item) => (
                    <tr key={item.id}>
                      {visiblePaymentColumns.map((column) => (
                        <td
                          key={column.key}
                          style={{ width: getPaymentColumnWidth(column.key) }}
                          className={`max-w-0 overflow-hidden px-3 py-2 align-top ${
                            column.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          {column.key === 'id' ? (
                            onOpenMoneyEditor ? <button
                              ref={item.id === focusDocumentId ? financialDocumentButton : undefined}
                              type="button"
                              className="text-blue-700 hover:underline"
                              onClick={() => onOpenMoneyEditor(item.id, item.type, {
                                scope: paymentListScope, page: paymentPage, type: standalonePaymentType,
                                openedDocumentId: item.id,
                                ...(paymentSearch && { search: paymentSearch }),
                                ...(canReturnToAgreement && { fromTerminationAgreement: true }),
                                ...(canReturnToChronology && { fromChronologyList: true }),
                              })}
                            >
                              {item.id}
                            </button> : item.id
                          ) : column.key === 'date' ? (
                            formatDate(standalonePaymentType ? item.lastPaymentDate ?? item.paidDate : item.date)
                          ) : column.key === 'client' ? (
                            item.client?.name || '—'
                          ) : column.key === 'description' ? (
                            item.description || '—'
                          ) : (
                            formatAmount(standalonePaymentType && item.paidAmount > 0 ? Math.min(item.paidAmount, item.amount) : item.amount)
                          )}
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right">
                        <SystemCheckbox
                          type="checkbox"
                          disabled={!editMode}
                          checked={(contract.paymentIds ?? []).includes(item.id)}
                          onChange={() => toggleId('paymentIds', item.id)}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={paymentPage}
            totalPages={paymentTotalPages}
            totalItems={paymentState.total}
            pageSize={paymentPageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageChange={setPaymentPage}
            onPageSizeChange={size => { setPaymentPage(1); setPaymentPageSize(size); }}
          />
        </div>
      )}

      {activeTab === 'documents' && (
        <section aria-labelledby="contract-documents-heading" className="space-y-3 rounded border bg-white p-3">
          <h2 id="contract-documents-heading" ref={accountingDocumentsHeading} tabIndex={-1} className="font-semibold">Документы договора</h2>
          {(canViewInvoices || canViewActs) && (
            <div role="group" aria-label="Связанные бухгалтерские документы" className="flex flex-wrap items-start gap-3">
              {canViewInvoices && (
                <div>
                  <button type="button" onClick={() => openAccountingDocumentsList('invoices')}
                    aria-describedby={accountingInvoiceCount !== null ? `${accountingCountId}-invoices` : undefined}
                    className="rounded border border-slate-200 px-3 py-2 text-sm text-blue-700 hover:bg-slate-50">
                    Счета договора
                  </button>
                  {accountingInvoiceCount !== null && settlementResult && !('error' in settlementResult) ? (
                    <div className="mt-1 space-y-1 text-xs text-slate-600">
                      <p id={`${accountingCountId}-invoices`}>Действующих счетов: {accountingInvoiceCount}</p>
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        <button type="button" onClick={() => openAccountingDocumentsList('invoices', 'Income')}
                          className="text-blue-700 underline">Доходные счета · действующих: {settlementResult.income.count}</button>
                        <button type="button" onClick={() => openAccountingDocumentsList('invoices', 'Expense')}
                          className="text-blue-700 underline">Расходные счета · действующих: {settlementResult.expense.count}</button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-slate-600" role="status">{settlementResult
                      ? 'Не удалось загрузить число счетов.' : 'Загружаем число счетов…'}</p>
                  )}
                </div>
              )}
              {canViewActs && (
                <div>
                  <button type="button" onClick={() => openAccountingDocumentsList('acts')}
                    aria-describedby={accountingActCount !== null ? `${accountingCountId}-acts` : undefined}
                    className="rounded border border-slate-200 px-3 py-2 text-sm text-blue-700 hover:bg-slate-50">
                    Акты договора
                  </button>
                  {accountingActCount !== null ? (
                    <p id={`${accountingCountId}-acts`} className="mt-1 text-xs text-slate-600">Всего актов: {accountingActCount}</p>
                  ) : (
                    <p className="mt-1 text-xs text-slate-600" role="status">{actSummaryResult
                      ? 'Не удалось загрузить число актов.' : 'Загружаем число актов…'}</p>
                  )}
                </div>
              )}
              {((settlementResult && 'error' in settlementResult) || (actSummaryResult && accountingActCount === null)) && (
                <button type="button" onClick={retryAccountingCounts}
                  className="self-center text-sm font-medium text-blue-700 underline">Обновить число документов</button>
              )}
            </div>
          )}
          {!canExport && <p className="text-sm text-slate-600">Для печати, скачивания и отправки требуется право на экспорт договоров.</p>}
          <div>
            <h3 className="mb-2 text-sm font-medium">Договор</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openContractDocumentPreview()}
                disabled={documentSaving || !canView || !canExport || contract.id !== contractId}
                className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
              >
                {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
                Печать
              </button>
              <button
                type="button"
                onClick={() => void downloadContractDocument('word')}
                disabled={documentSaving || !canView || !canExport || contract.id !== contractId}
                className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
              >
                {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Word
              </button>
              <button
                type="button"
                onClick={() => void downloadContractDocument('pdf')}
                disabled={documentSaving || !canView || !canExport || contract.id !== contractId}
                className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
              >
                {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                PDF
              </button>
            </div>
          </div>
          <div className="border-t border-slate-100 pt-3">
            <h3 className="mb-2 text-sm font-medium">Отправка и подпись</h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void sendContractByEmail()}
                disabled={documentActionBusy || !canView || !canExport}
                className="inline-flex items-center gap-2 rounded border border-slate-200 px-3 py-2 text-sm disabled:opacity-60"
              >
                {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                Email
              </button>
              {isAdmin && contract.clients.length > 0 ? (
                <button
                  type="button"
                  onClick={() => { if (canView && canExport && delivery.capture()) setMessengerDeliveryOpen(delivery.scope); }}
                  disabled={documentActionBusy || !canExport}
                  className="inline-flex items-center gap-2 rounded border border-violet-200 px-3 py-2 text-sm text-violet-700 disabled:opacity-60"
                >
                  <Send className="h-4 w-4" />
                  Мессенджер
                </button>
              ) : null}
              {isAdmin && contract.clients.length > 0 ? (
                <button
                  type="button"
                  onClick={() => { if (canView && canExport && delivery.capture()) setElectronicSignatureOpen(delivery.scope); }}
                  disabled={documentActionBusy || !canExport}
                  className="inline-flex items-center gap-2 rounded border border-blue-200 px-3 py-2 text-sm text-blue-700 disabled:opacity-60"
                >
                  <FileText className="h-4 w-4" />
                  Э-подпись
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void uploadContractToYandexDisk()}
                disabled={documentActionBusy || !canSendToDisk}
                className="inline-flex items-center gap-2 rounded border border-sky-200 px-3 py-2 text-sm text-sky-700 disabled:opacity-60"
              >
                {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
                Я.Диск
              </button>
            </div>
          </div>
          {canCreateTerminationAgreement && (
            <div className="space-y-3 border-t border-slate-100 pt-3">
              <h3 ref={terminationAgreementHeading} tabIndex={-1} className="mb-2 text-sm font-medium">Соглашение о расторжении</h3>
              <details ref={terminationAgreementTerms} className="rounded border border-slate-200 p-3 text-sm">
                <summary className="cursor-pointer font-medium">Сохранённые условия соглашения</summary>
                <dl className="mt-2 space-y-2">
                  {[
                    ['Дата расторжения', formatDate(contract.terminationDate)],
                    ['Причина расторжения', contract.terminationReason],
                    ['Условия расторжения', contract.terminationTerms],
                    ['Финансовые условия расторжения', contract.terminationFinancialTerms],
                  ].map(([label, value]) => value && (
                    <div key={label}>
                      <dt className="text-slate-600">{label}</dt>
                      <dd className="mt-1 whitespace-pre-wrap break-words text-slate-900">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
              {showAgreementSettlement && (canViewInvoices || canViewPayments) && (
                <section aria-label="Сверка оплат по соглашению" className="space-y-2 rounded border border-slate-200 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-medium">Текущие оплаты и остатки</h4>
                    <button type="button" onClick={() => setSettlementRevision(value => value + 1)}
                      className="font-medium text-blue-700 hover:underline">Обновить данные сверки</button>
                  </div>
                  <dl className="space-y-1">
                    {canViewInvoices && settlementResult && !('error' in settlementResult) && (
                      <>
                        <div className="flex justify-between gap-2"><dt>Получено по действующим доходным счетам</dt>
                          <dd>{formatAmount(settlementResult.income.paid)} ₽</dd></div>
                        {settlementResult.income.cancelledOutstanding !== undefined && settlementResult.income.cancelledOutstanding > 0 && (
                          <div className="flex justify-between gap-2"><dt>Закрыто неоплаченного остатка по доходным счетам</dt>
                            <dd>{formatAmount(settlementResult.income.cancelledOutstanding)} ₽</dd></div>
                        )}
                        <div className="flex justify-between gap-2"><dt>Остаток по действующим доходным счетам</dt>
                          <dd>{formatAmount(settlementResult.income.outstanding)} ₽</dd></div>
                        {settlementResult.income.outstandingInvoiceCount !== undefined && (
                          <div className="flex justify-between gap-2"><dt>Доходных счетов с остатком</dt>
                            <dd>{settlementResult.income.outstandingInvoiceCount}</dd></div>
                        )}
                      </>
                    )}
                    {canViewPayments && standaloneResult && !('error' in standaloneResult) && (
                      <div className="flex justify-between gap-2"><dt>Получено вне счетов</dt>
                        <dd>{formatAmount(standaloneResult.find(payment => payment.type === 'Income')?.paid ?? 0)} ₽</dd></div>
                    )}
                  </dl>
                  {canViewInvoices && (!settlementResult
                    ? <p role="status">Загрузка оплат по счетам…</p>
                    : 'error' in settlementResult && <p role="alert">{settlementResult.error}</p>)}
                  {canViewPayments && (!standaloneResult
                    ? <p role="status">Загрузка отдельных поступлений…</p>
                    : 'error' in standaloneResult && <div className="flex flex-wrap items-center gap-2">
                      <p role="alert">{standaloneResult.error}</p>
                      <button type="button" onClick={() => setStandaloneSummaryRevision(value => value + 1)}
                        className="font-medium text-blue-700 hover:underline">Повторить загрузку поступлений</button>
                    </div>)}
                  <div className="flex flex-wrap gap-2">
                    {canViewInvoices && settlementResult && !('error' in settlementResult)
                      && settlementResult.income.outstanding > 0 && (
                        <button type="button" onClick={() => openAgreementFinancialList('invoices', 'outstanding')}
                          className="rounded border border-slate-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-slate-50">
                          Открыть доходные счета с остатком
                        </button>
                    )}
                    {canViewInvoices && settlementResult && !('error' in settlementResult)
                      && (settlementResult.income.cancelledOutstanding ?? 0) > 0 && (
                        <button type="button" onClick={() => openAgreementFinancialList('invoices', 'closedRemainder')}
                          className="rounded border border-slate-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-slate-50">
                          Открыть счета с закрытым долгом
                        </button>
                    )}
                    {canViewInvoices && <button type="button" onClick={() => openAgreementFinancialList('invoices')}
                      className="rounded border border-slate-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-slate-50">
                      Открыть доходные счета для сверки оплат
                    </button>}
                    {canViewPayments && <button type="button" onClick={() => openAgreementFinancialList('money')}
                      className="rounded border border-slate-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-slate-50">
                      Открыть поступления вне счетов
                    </button>}
                    {canViewPayments && <button type="button" aria-expanded={showOutstandingPayments}
                      onClick={() => {
                        setOutstandingPayments(null);
                        setOutstandingPaymentsScope(showOutstandingPayments ? null : paymentListScope);
                      }}
                      className="rounded border border-slate-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-slate-50">
                      {showOutstandingPayments ? 'Скрыть платежи для сверки' : 'Проверить платежи вне счетов'}
                    </button>}
                  </div>
                  {showOutstandingPayments && (!outstandingPaymentsResult
                    ? <p role="status">Загрузка платежей для сверки…</p>
                    : 'error' in outstandingPaymentsResult ? <p role="alert">{outstandingPaymentsResult.error}</p>
                      : <>
                        {outstandingPaymentsResult.restricted && (
                          <p className="text-amber-900">Сверка неполная. Часть платежей скрыта по правам доступа.</p>
                        )}
                        {outstandingPaymentsResult.payments.length === 0
                          ? <p>Среди доступных платежей вне счетов нет остатков и связей, требующих проверки.</p>
                          : <ul className="divide-y divide-slate-100 rounded border border-slate-200">
                          {outstandingPaymentsResult.payments.map(payment => (
                            <li key={payment.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-2">
                              <div className="grid min-w-0 gap-1">
                                <a href={`/payments/${payment.id}?ppTab=${payment.direction === 'Expense' ? 'paymentsExpense' : 'paymentsIncome'}`}
                                  onClick={() => { reconciliationReturn.current = outstandingPaymentsKey; }}
                                  target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 hover:underline">
                                  {payment.reference || `Платёж №${payment.id}`}
                                </a>
                                {payment.lastPaidDate && (
                                  <span className="text-xs text-slate-600">Последняя оплата {formatDate(payment.lastPaidDate)}</span>
                                )}
                                {canViewInvoices && payment.referencedInvoice && (
                                  <a href={`/invoices/${payment.referencedInvoice.id}?ppTab=${payment.referencedInvoice.direction === 'Expense' ? 'accountsExpense' : 'accountsIncome'}`}
                                    onClick={() => { reconciliationReturn.current = outstandingPaymentsKey; }}
                                    target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-blue-700 hover:underline">
                                    Открыть указанный счёт для сверки
                                  </a>
                                )}
                              </div>
                              {payment.requiresInvoiceLinkReview ? (
                                <span className="text-amber-900">
                                  Проверьте связь со счётом{payment.paid > 0 ? ` · оплачено ${formatAmount(payment.paid)} ₽` : ''}
                                  {payment.outstanding > 0 ? ` · остаток ${formatAmount(payment.outstanding)} ₽` : ''}
                                </span>
                              ) : (
                                <div className="grid gap-1">
                                  {payment.paid > 0 && (
                                    <span>{payment.direction === 'Expense' ? 'Оплачено' : 'Получено'} {formatAmount(payment.paid)} ₽</span>
                                  )}
                                  <span>{payment.direction === 'Expense' ? 'Осталось оплатить' : 'Осталось получить'}{' '}
                                    {formatAmount(payment.outstanding)} ₽</span>
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>}
                      </>)}
                </section>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void downloadTerminationAgreement('pdf')}
                  disabled={documentActionBusy || !canView || !canExport || contract.id !== contractId}
                  className="inline-flex items-center gap-2 rounded border border-orange-200 px-3 py-2 text-sm text-orange-700 disabled:opacity-60"
                >
                  {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                  Соглашение PDF
                </button>
                <button
                  type="button"
                  onClick={() => void downloadTerminationAgreement('word')}
                  disabled={documentActionBusy || !canView || !canExport || contract.id !== contractId}
                  className="inline-flex items-center gap-2 rounded border border-orange-200 px-3 py-2 text-sm text-orange-700 disabled:opacity-60"
                >
                  {documentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                  Соглашение Word
                </button>
              </div>
            </div>
          )}
          <ContractAttachments key={JSON.stringify([printScope, attachmentsRevision])} contractId={contract.id}
            upload={canEditContract ? attachmentUpload : undefined} canExport={canExport} headingRef={attachmentsHeading}
            savedAddendum={savedAddendum?.scope === printScope ? savedAddendum.attachment : undefined} />
          {rolePermissions.cases?.canView && onOpenCaseDocuments && (
            <ContractDocumentCases
              key={caseDocumentScope}
              contractId={contract.id}
              viewScope={caseDocumentScope}
              initialPosition={caseDocumentReturn}
              onOpenDocuments={onOpenCaseDocuments}
            />
          )}
        </section>
      )}

      {activeTab === 'tasks' && canViewTasks && (
        <ContractTasksPanel
          key={taskListScope}
          contractId={contract.id}
          viewScope={taskListScope}
          initialPosition={taskReturn}
          onOpenTask={onOpenTask}
        />
      )}

      {activeTab === 'comments' && (
        <ContractCommentsPanel key={editOwner.scope} contractId={contract.id} canPost={canEditContract} />
      )}

      {activeTab === 'chronology' && (
        <section aria-labelledby="contract-chronology-heading" className="space-y-3 rounded border bg-white p-3">
          <h2 ref={chronologyHeading} id="contract-chronology-heading" tabIndex={-1} className="font-semibold">
            Хронология договора
          </h2>
          {chronologyLoading && <p role="status" className="text-sm text-slate-600">Загружаем события по счетам, актам и платежам…</p>}
          {chronologyErrors.length > 0 && (
            <div role="alert" className="space-y-1 text-sm text-rose-700">
              {chronologyErrors.map((message, index) => <p key={index}>{message}</p>)}
              <button type="button" onClick={retryChronologySummaries} className="underline">Повторить загрузку</button>
            </div>
          )}
          {chronologyEvents.length > 0
            ? renderLifecycle(chronologyEvents, 'space-y-2')
            : !chronologyLoading && chronologyErrors.length === 0 && (
              <p className="text-sm text-slate-600">Даты этапов пока не указаны.</p>
            )}
        </section>
      )}

      {activeTab === 'analytics' && visibleTabs.includes('analytics') && (
        <section aria-labelledby="contract-analytics-heading" className="space-y-3">
          <h2 id="contract-analytics-heading" className="font-semibold">Аналитика договора</h2>
          {settlementPanels}
          {showActSummary && (
            <section aria-labelledby="contract-acts-summary-heading" className="rounded border bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="contract-acts-summary-heading" className="font-semibold">Акты по статусам</h3>
                <button type="button" onClick={() => openFinancialList('acts')}
                  className="text-sm font-medium text-blue-700 hover:underline">Открыть акты договора</button>
              </div>
              {!actSummaryResult && <p role="status" className="mt-2 text-sm text-slate-600">Загрузка сводки по актам…</p>}
              {actSummaryFailed && (
                <p role="alert" className="mt-2 text-sm text-rose-700">
                  Не удалось загрузить сводку по актам.{' '}
                  <button type="button" onClick={() => setActSummaryRevision(value => value + 1)} className="underline">
                    Повторить
                  </button>
                </p>
              )}
              {loadedActSummary && (loadedActSummary.totalCount === 0
                ? <p className="mt-2 text-sm text-slate-600">Нет доступных актов по договору.</p>
                : <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  {([
                    ['Созданы', loadedActSummary.created],
                    ['Переданы', loadedActSummary.transferred],
                    ['Подписаны', loadedActSummary.signed],
                    ['Расторгнуты', loadedActSummary.terminated],
                  ] as const).map(([label, bucket]) => (
                    <div key={label}>
                      <dt className="text-slate-600">{label}</dt>
                      <dd className="font-medium">{bucket.count} шт. · {formatAmount(bucket.amount)} ₽</dd>
                    </div>
                  ))}
                </dl>)}
            </section>
          )}
        </section>
      )}

      {activeTab === 'history' && canViewAudit && (
        <div className="grid items-start gap-3 xl:grid-cols-[minmax(240px,300px)_minmax(0,1fr)]">
          <AuditInfoCard
            createdAt={contract.createdAt}
            createdByUserName={contract.auditCreatedByUserName}
            updatedAt={contract.auditUpdatedAt}
            updatedByUserName={contract.auditUpdatedByUserName}
            isDeleted={contract.auditIsDeleted}
            deletedAt={contract.auditDeletedAt}
            deletedByUserName={contract.auditDeletedByUserName}
            layout="stack"
          />
          <ObjectAuditHistoryCard key={editOwner.scope} objectType="contract" objectId={contract.id} title="История договора" />
        </div>
      )}

      <CounterpartyPickerModal
        open={pickerOpen}
        mode="multiple"
        title="Выбор контрагентов"
        selected={selectedPickerValue}
        allowedScopes={allowedCounterpartyScopes}
        onApply={handleApplyCounterparties}
        onClose={() => setPickerOpen(false)}
      />
      {terminationRequest?.scope === terminationOwner.scope && terminationRequest.owner.isCurrent() && !terminateDisabled ? (
        <ContractTerminationDialog contractId={contract.id} number={contract.number || String(contract.id)}
          initialDate={todayYMD()} requiresReason={requiresFinancialActionReason} owner={terminationRequest.owner}
          canCancelInstallments={canCancelInstallments} debtClosureRecovery={debtClosureRecovery} recoveryKey={terminationRequest.recoveryKey}
          onDebtClosureRecovery={setDebtClosureRecovery} onClose={() => setTerminationRequest(null)}
          onOpenClosedContract={status => openClosedTerminationContract(status, terminationRequest.owner)}
          onSubmit={input => submitTermination(input, terminationRequest.owner)} />
      ) : null}
      {addendumRequest?.isCurrent() && canEditContract && canExport && !workflowDisabled && (
        <ContractAddendumDialog contractId={contract.id} contractNumber={contract.number || String(contract.id)}
          initialDate={todayYMD()} owner={addendumRequest} recovery={currentAddendumRecovery} onClose={() => setAddendumRequest(null)}
          onUnconfirmed={value => setAddendumRecovery({ scope: addendumOwner.scope, value })}
          onSaved={attachment => {
            setAddendumRequest(null);
            setAddendumRecovery(null);
            setSavedAddendum({ scope: printScope, attachment });
            setAttachmentsRevision(value => value + 1);
            setActiveTab('documents');
          }} />
      )}
      {imagePrintRequest && canView && canExport && contract.id === contractId && imagePrintRequest.scope === printScope && imagePrintRequest.documentId === contract.id ? (
        <DocumentImagePrintDialog key={`${contract.id}:${imagePrintRequest.generation}`} owner={imagePrintRequest.owner}
          documentName={`Договор № ${contract.number || contract.id}`} initialOptions={imagePrintRequest.initialOptions}
          defaultsSource={{ section: 'contracts', documentId: contract.id }}
          notice={imagePrintRequest.format === 'print' ? 'Подготовка печатной копии закрепляет реквизиты по выбранному для документа правилу. Отмена в системном окне печати не отменяет подготовку копии.' : undefined}
          confirmLabel={imagePrintRequest.format === 'print' ? 'Печатать' : `Скачать ${imagePrintRequest.format === 'word' ? 'Word' : 'PDF'}`}
          onConfirm={confirmDocumentCopy} onClose={() => setImagePrintRequest(null)} />
      ) : null}
      {messengerDeliveryOpen === delivery.scope && canView && canExport && isAdmin && contract.id === contractId && contract.clients.length > 0 ? (
        <MessengerDocumentDeliveryModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={contract.clients[0].id}
          clientOptions={contract.clients.map((client) => ({ id: client.id, name: client.name }))}
          document={{
            id: contract.id,
            originalFileName: `contract-${contract.number || contract.id}.pdf`,
            documentType: 'Договор',
            version: 1,
            sizeBytes: 0,
            sourceType: 'contract',
          }}
          preparePdf={() => apiService.downloadContractDocument(contract.id, 'pdf')}
          onClose={() => setMessengerDeliveryOpen(null)}
        />
      ) : null}
      {electronicSignatureOpen === delivery.scope && canView && canExport && isAdmin && contract.id === contractId && contract.clients.length > 0 ? (
        <ElectronicSignatureModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={contract.clients[0].id}
          documentId={contract.id}
          documentName={`Договор ${contract.number || contract.id}`}
          documentType="contract"
          preparePdf={() => apiService.downloadContractDocument(contract.id, 'pdf')}
          onClose={() => setElectronicSignatureOpen(null)}
        />
      ) : null}
    </div>
  );
}
