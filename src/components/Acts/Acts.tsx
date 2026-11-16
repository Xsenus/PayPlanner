import { SystemSelect } from '../ui/SystemSelect';
import { Ban, CalendarRange, CheckCircle2, FileCheck2, GripVertical, Loader2, Pencil, Plus, RotateCcw, Search, Send, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useDialog } from '../../hooks/useDialog';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import { useToast } from '../../hooks/useToast';
import { useTranslation } from '../../hooks/useTranslation';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useActs, type ActsSortKey } from '../../hooks/useActs';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentStatusSettings } from '../../hooks/useDocumentStatusSettings';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { Act, ActCreateInitialValues, ActInput, ActResponsible, ActStatus, ActWorkflowStatus, Client, PaymentKind } from '../../types';
import { toDateInputValue } from '../../utils/dateUtils';
import { getDocumentStatusCodes, getDocumentStatusLabels } from '../../utils/documentStatusSettings';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { getDocumentCreationScope, readPendingDocumentCreations, setPendingDocumentCreation } from '../../utils/documentCreationRecovery';
import { normalizeStoredPeriod, resolvePeriod, type PeriodFilter } from '../../utils/periodUtils';
import { readSessionViewState, writeSessionViewState } from '../../utils/sessionViewState';
import { TableColumnSettings } from '../ui/TableColumnSettings';
import { TablePagination } from '../ui/TablePagination';
import { StatusChangeModal, type StatusChangeOption } from '../ui/StatusChangeModal';
import { ActModal } from './ActModal';
import { DatePeriodPicker } from '../DateRange/DatePeriodPicker';

const STATUS_ORDER: ActStatus[] = ['Terminated', 'Transferred', 'Signed'];
const ACT_WORKFLOW_STATUS_ORDER: ActWorkflowStatus[] = ['Draft', 'NotSigned', 'RequiresClientSignature', 'OnApproval', 'Approved', 'ApprovalRejected', 'NeedsCorrection', 'OnSigning', 'Signed', 'Cancelled'];

function formatMoney(value: number): string {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDate(value?: string | null): string {
  if (!value) return '';
  const normalized = toDateInputValue(value);
  if (!normalized) return value;
  const [y, m, d] = normalized.split('-');
  return `${d}.${m}.${y}`;
}

type ActColumnKey = ActsSortKey | 'workflowStatus' | 'actions';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const ACT_COLUMN_CONFIGS = [
  { key: 'date', defaultVisible: true, defaultWidth: 140 },
  { key: 'number', defaultVisible: true, defaultWidth: 140 },
  { key: 'amount', defaultVisible: true, defaultWidth: 150 },
  { key: 'invoiceNumber', defaultVisible: true, defaultWidth: 150 },
  { key: 'client', defaultVisible: true, defaultWidth: 250 },
  { key: 'status', defaultVisible: true, defaultWidth: 150 },
  { key: 'workflowStatus', defaultVisible: true, defaultWidth: 170 },
  { key: 'responsible', defaultVisible: true, defaultWidth: 180 },
  { key: 'actions', defaultVisible: true, defaultWidth: 130 },
] as const satisfies ReadonlyArray<{
  key: ActColumnKey;
  defaultVisible?: boolean;
  defaultWidth?: number;
}>;

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWrite<T>(key: string, value: T) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /** */
  }
}

type SortState = {
  key: ActsSortKey;
  direction: 'asc' | 'desc';
};

type ActsViewState = {
  typeFilter: 'All' | PaymentKind;
  statusFilter: 'all' | ActStatus;
  workflowStatusFilter: 'all' | ActWorkflowStatus;
  search: string;
  sortState: SortState;
  page: number;
};
export type ActsJournalPosition = ActsViewState & { period: PeriodFilter };

interface ActsProps {
  defaultType?: PaymentKind;
  lockType?: boolean;
  onOpenAct?: (actId: number, position?: ActsJournalPosition) => void;
  onCreateActPage?: (initialValues?: ActCreateInitialValues, position?: ActsJournalPosition) => void;
  onOpenClient?: (clientId: number, position?: ActsJournalPosition) => void;
  onOpenInvoiceEditor?: (invoiceId: number, position?: ActsJournalPosition) => void;
  overviewPeriod?: { from: string; to: string; status?: ActStatus; workflowStatus?: ActWorkflowStatus };
  initialPosition?: ActsJournalPosition;
  onBackToAccountingOverview?: () => void;
}

export function Acts({
  defaultType,
  lockType = false,
  onOpenAct,
  onCreateActPage,
  onOpenClient,
  onOpenInvoiceEditor,
  overviewPeriod,
  initialPosition,
  onBackToAccountingOverview,
}: ActsProps) {
  const { user } = useAuth();
  const { confirm } = useDialog();
  const toast = useToast();
  const permissions = useRolePermissions(user?.role?.id);
  const actsPermissions = permissions.acts;
  const canCreate = actsPermissions.canCreate;
  const canEdit = actsPermissions.canEdit;
  const canDelete = actsPermissions.canDelete;
  const canViewLinkedAccounts = permissions.accounts.canView;
  const canViewLinkedClients = permissions.clients.canView;

  const { t } = useTranslation();
  const documentStatusSettings = useDocumentStatusSettings({ enabled: actsPermissions.canView, ownerScope: JSON.stringify([user?.id, user?.role?.id, actsPermissions]) });

  const defaultPeriod = useMemo<PeriodFilter>(() => ({ mode: 'custom', from: '', to: '' }), []);
  const storagePrefix = useMemo(() => `pp.acts.${user?.id ?? 'guest'}`, [user?.id]);
  const viewStateKey = useMemo(
    () => `${storagePrefix}.viewState.${lockType && defaultType ? defaultType : 'All'}.v1`,
    [defaultType, lockType, storagePrefix],
  );
  const savedViewState = useMemo(
    () => overviewPeriod ? initialPosition : readSessionViewState<Partial<ActsViewState> | null>(viewStateKey, null),
    [initialPosition, overviewPeriod, viewStateKey],
  );
  const savedPeriod = useMemo(() => safeRead<unknown>(`${storagePrefix}.period`, null), [storagePrefix]);
  const [period, setPeriod] = useState<PeriodFilter>(() => overviewPeriod
    ? initialPosition?.period ?? { mode: 'custom', from: overviewPeriod.from, to: overviewPeriod.to }
    : normalizeStoredPeriod(savedPeriod, defaultPeriod));
  const periodRange = useMemo(() => resolvePeriod(period), [period]);
  const [typeFilter, setTypeFilter] = useState<'All' | PaymentKind>(() => (
    lockType && defaultType ? defaultType : savedViewState?.typeFilter ?? defaultType ?? 'All'
  ));
  const [statusFilter, setStatusFilter] = useState<'all' | ActStatus>(() => savedViewState?.statusFilter ?? overviewPeriod?.status ?? 'all');
  const [workflowStatusFilter, setWorkflowStatusFilter] = useState<'all' | ActWorkflowStatus>(
    () => savedViewState?.workflowStatusFilter ?? overviewPeriod?.workflowStatus ?? 'all',
  );
  const [search, setSearch] = useState(() => savedViewState?.search ?? '');
  const debouncedSearch = useDebouncedValue(search.trim(), 400);
  const [sortState, setSortState] = useState<SortState>(() => savedViewState?.sortState ?? { key: 'date', direction: 'desc' });
  const [page, setPage] = useState(() => savedViewState?.page ?? 1);
  const overviewPosition = useMemo<ActsJournalPosition | undefined>(
    () => overviewPeriod ? { period, typeFilter, statusFilter, workflowStatusFilter, search, sortState, page } : undefined,
    [overviewPeriod, period, typeFilter, statusFilter, workflowStatusFilter, search, sortState, page],
  );
  const [columnsOpen, setColumnsOpen] = useState(false);
  const effectiveTypeFilter = lockType && defaultType ? defaultType : typeFilter;
  const canOpenActPage = typeof onOpenAct === 'function';
  const creationScope = getDocumentCreationScope('act');
  const recoveryOwner = useDocumentDeliveryOwner(JSON.stringify([creationScope, user?.id, user?.role?.id, actsPermissions.canView, canOpenActPage]));
  const [, refreshRecovery] = useState(0);
  const [recoveryMessage, setRecoveryMessage] = useState<{ scope: string | null; text: string } | null>(null);
  const pendingCreations = actsPermissions.canView && canOpenActPage ? readPendingDocumentCreations(creationScope) : [];

  const dismissActCreation = (requestId: string) => {
    setPendingDocumentCreation(creationScope, requestId, false);
    setRecoveryMessage(null);
    refreshRecovery(revision => revision + 1);
  };

  const recoverActCreation = async (requestId: string) => {
    if (!onOpenAct) return;
    const operation = recoveryOwner.begin('recover');
    if (!operation) return;
    setRecoveryMessage(null);
    try {
      const saved = await apiService.getActCreationResult(requestId);
      if (!operation.isCurrent()) return;
      if (!saved || !Number.isSafeInteger(saved.id) || saved.id <= 0) {
        setRecoveryMessage({ scope: creationScope, text: 'Сохранение пока не подтверждено. Результат можно проверить ещё раз.' });
        return;
      }
      dismissActCreation(requestId);
      onOpenAct(saved.id, overviewPosition);
    } catch (error) {
      if (operation.isCurrent())
        setRecoveryMessage({ scope: creationScope, text: extractDisplayErrorMessage(error, 'Не удалось проверить сохранение акта.') });
    } finally {
      operation.finish();
    }
  };

  const tableColumnConfigs = useMemo(
    () => ACT_COLUMN_CONFIGS.filter((column) => (column.key === 'actions' ? canEdit || canDelete : true)),
    [canDelete, canEdit],
  );

  const {
    columnOrder,
    orderedVisibleColumns: orderedVisibleColumnKeys,
    visibleColumns,
    draggingColumn,
    pageSize,
    setPageSize,
    toggleColumn,
    moveColumn,
    handleColumnDragStart,
    handleColumnDragOver,
    handleColumnDrop,
    handleColumnDragEnd,
    handleResizeStart,
    getColumnWidth,
    getTableWidth,
    resetTableSettings,
  } = usePersistedTableSettings<ActColumnKey>({
    storageKey: `${storagePrefix}.tableSettings.v1`,
    settingsKey: 'acts_table_settings',
    columns: tableColumnConfigs,
    defaultPageSize: 20,
    minPageSize: 10,
    maxPageSize: 100,
    minColumnWidth: 110,
  });
  const {
    acts,
    loading,
    refreshing,
    error,
    summary,
    summaryLoading,
    pagination,
    totalConfirmed,
    refresh,
    createAct,
  } = useActs({
    from: periodRange.from || undefined,
    to: periodRange.to || undefined,
    status: statusFilter === 'all' ? undefined : statusFilter,
    workflowStatus: workflowStatusFilter === 'all' ? undefined : workflowStatusFilter,
    type: effectiveTypeFilter === 'All' ? undefined : effectiveTypeFilter,
    search: debouncedSearch || undefined,
    sortBy: sortState.key,
    sortDir: sortState.direction,
    page,
    pageSize,
  });

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedAct, setSelectedAct] = useState<Act | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [responsibles, setResponsibles] = useState<ActResponsible[]>([]);
  const [lookupsLoading, setLookupsLoading] = useState(false);
  const [lookupsError, setLookupsError] = useState<string | null>(null);
  const [statusChangeAct, setStatusChangeAct] = useState<Act | null>(null);
  const [statusChangeValue, setStatusChangeValue] = useState<ActWorkflowStatus>('Draft');
  const [statusChangeReason, setStatusChangeReason] = useState('');
  const [statusChangeSubmitting, setStatusChangeSubmitting] = useState(false);
  const [statusChangeError, setStatusChangeError] = useState<string | null>(null);

  useEffect(() => {
    if (lockType && defaultType) {
      setTypeFilter(defaultType);
    }
  }, [defaultType, lockType]);

  const summaryBuckets = useMemo(
    () =>
      summary ?? {
        created: { amount: 0, count: 0 },
        transferred: { amount: 0, count: 0 },
        signed: { amount: 0, count: 0 },
        terminated: { amount: 0, count: 0 },
        totalAmount: 0,
        totalCount: 0,
      },
    [summary],
  );

  const statusLabels: Record<ActStatus, string> = {
    Created: t('actStatusCreated') ?? 'Создан',
    Transferred: t('actStatusTransferred') ?? 'Передано',
    Signed: t('actStatusSigned') ?? 'Подписан клиентом',
    Terminated: t('actStatusTerminated') ?? 'Расторгнуто',
  };

  const statusClasses: Record<ActStatus, string> = {
    Created: 'bg-slate-100 text-slate-700 border border-slate-200',
    Transferred: 'bg-amber-100 text-amber-800 border border-amber-200',
    Signed: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
    Terminated: 'bg-rose-100 text-rose-700 border border-rose-200',
  };

  const defaultWorkflowStatusLabels = useMemo<Record<ActWorkflowStatus, string>>(
    () => ({
      Draft: 'Черновик',
      NotSigned: 'Не подписан',
      RequiresClientSignature: 'Требуется подпись клиента',
      OnApproval: 'На согласовании',
      Approved: 'Согласован',
      ApprovalRejected: 'Отказ в согласовании',
      NeedsCorrection: 'Требует исправления',
      OnSigning: 'На подписании',
      Signed: 'Подписан клиентом',
      Cancelled: 'Аннулирован',
    }),
    [],
  );

  const workflowStatusLabels = useMemo(
    () => getDocumentStatusLabels(documentStatusSettings, 'act', defaultWorkflowStatusLabels),
    [defaultWorkflowStatusLabels, documentStatusSettings],
  );

  const workflowStatusClasses = useMemo<Record<ActWorkflowStatus, string>>(
    () => ({
      Draft: 'bg-slate-100 text-slate-700 border border-slate-200',
      NotSigned: 'bg-slate-100 text-slate-700 border border-slate-200',
      RequiresClientSignature: 'bg-amber-100 text-amber-800 border border-amber-200',
      OnApproval: 'bg-cyan-100 text-cyan-700 border border-cyan-200',
      Approved: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
      ApprovalRejected: 'bg-rose-100 text-rose-700 border border-rose-200',
      NeedsCorrection: 'bg-orange-100 text-orange-700 border border-orange-200',
      OnSigning: 'bg-violet-100 text-violet-700 border border-violet-200',
      Signed: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
      Cancelled: 'bg-rose-100 text-rose-700 border border-rose-200',
    }),
    [],
  );
  const workflowStatusDescriptions = useMemo<Record<ActWorkflowStatus, string>>(
    () => ({
      Draft: 'Акт вернется в черновик, даты подписания будут очищены.',
      NotSigned: 'Акт будет отмечен как неподписанный.',
      RequiresClientSignature: 'Акт будет ожидать подпись клиента.',
      OnApproval: 'Акт будет отправлен на внутреннее согласование.',
      Approved: 'Акт будет отмечен как согласованный.',
      ApprovalRejected: 'В журнал попадет отказ в согласовании акта.',
      NeedsCorrection: 'Акт будет возвращен на исправление.',
      OnSigning: 'Акт будет отмечен как переданный на подписание.',
      Signed: 'Акт будет отмечен как подписанный клиентом.',
      Cancelled: 'Акт будет аннулирован, основной статус станет расторгнутым.',
    }),
    [],
  );

  const workflowStatusCodes = useMemo(
    () => getDocumentStatusCodes(documentStatusSettings, 'act', ACT_WORKFLOW_STATUS_ORDER),
    [documentStatusSettings],
  );

  const workflowStatusOptions: StatusChangeOption<ActWorkflowStatus>[] = useMemo(
    () => workflowStatusCodes.map((status) => ({
      value: status,
      label: workflowStatusLabels[status],
      description: workflowStatusDescriptions[status],
      className: workflowStatusClasses[status],
    })),
    [workflowStatusClasses, workflowStatusCodes, workflowStatusDescriptions, workflowStatusLabels],
  );

  const resolveWorkflowStatus = (act: Act): ActWorkflowStatus => {
    if (act.workflowStatus) return act.workflowStatus;
    if (act.status === 'Transferred') return 'OnSigning';
    if (act.status === 'Signed') return 'Signed';
    if (act.status === 'Terminated') return 'Cancelled';
    return 'Draft';
  };

  const typeOptions: Array<'All' | PaymentKind> = ['All', 'Income', 'Expense'];
  const typeFilterLabels: Record<'All' | PaymentKind, string> = {
    All: t('invoiceTypeAllShort') ?? 'Все',
    Income: t('invoiceTypeIncomeShort') ?? 'Доходные',
    Expense: t('invoiceTypeExpenseShort') ?? 'Расходные',
  };
  const typeBadgeClasses: Record<PaymentKind, string> = {
    Income: 'border border-emerald-200 bg-emerald-50 text-emerald-700',
    Expense: 'border border-rose-200 bg-rose-50 text-rose-700',
  };
  const headingTitle =
    effectiveTypeFilter === 'Income'
      ? t('actsIncomeTitle') ?? 'Доходные акты'
      : effectiveTypeFilter === 'Expense'
        ? t('actsExpenseTitle') ?? 'Расходные акты'
        : t('acts') ?? 'Акты';
  const headingDescription =
    effectiveTypeFilter === 'Income'
      ? t('actsSectionDescriptionIncome') ?? 'Просматривайте акты по доходным счетам и контролируйте их статусы.'
      : effectiveTypeFilter === 'Expense'
        ? t('actsSectionDescriptionExpense') ?? 'Просматривайте акты по расходным счетам и контролируйте их статусы.'
        : t('actSectionDescription') ?? 'Управляйте актами и отслеживайте их статусы.';

  const resolvedHeadingTitle =
    headingTitle === 'actsIncomeTitle'
      ? 'Доходные акты'
      : headingTitle === 'actsExpenseTitle'
        ? 'Расходные акты'
        : headingTitle;
  const resolvedHeadingDescription =
    headingDescription === 'actsSectionDescriptionIncome'
      ? 'Просматривайте акты по доходным счетам и контролируйте их статусы.'
      : headingDescription === 'actsSectionDescriptionExpense'
        ? 'Просматривайте акты по расходным счетам и контролируйте их статусы.'
        : headingDescription;

  const summaryCards = useMemo(
    () => [
      {
        key: 'terminated' as const,
        title: t('actSummaryTerminated') ?? 'Расторгнуто',
        bucket: summaryBuckets.terminated,
        icon: Ban,
        accent: 'text-rose-700 bg-rose-50 border border-rose-100',
      },
      {
        key: 'transferred' as const,
        title: t('actSummaryTransferred') ?? 'Передано',
        bucket: summaryBuckets.transferred,
        icon: Send,
        accent: 'text-amber-700 bg-amber-50 border border-amber-100',
      },
      {
        key: 'signed' as const,
        title: t('actSummarySigned') ?? 'Подписан клиентом',
        bucket: summaryBuckets.signed,
        icon: CheckCircle2,
        accent: 'text-emerald-700 bg-emerald-50 border border-emerald-100',
      },
    ],
    [summaryBuckets, t],
  );

  const columns = useMemo(
    () => [
      { key: 'date' as ActColumnKey, label: t('actDate') ?? 'Дата', sortable: true },
      { key: 'number' as ActColumnKey, label: t('actNumber') ?? '№', sortable: true },
      { key: 'amount' as ActColumnKey, label: t('actAmount') ?? 'Сумма', sortable: true },
      { key: 'invoiceNumber' as ActColumnKey, label: t('actInvoice') ?? 'Счёт', sortable: true },
      { key: 'client' as ActColumnKey, label: t('actClient') ?? 'Контрагент', sortable: true },
      { key: 'status' as ActColumnKey, label: t('actStatus') ?? 'Статус', sortable: true },
      { key: 'workflowStatus' as ActColumnKey, label: 'Статус документа', sortable: false },
      { key: 'responsible' as ActColumnKey, label: t('actResponsible') ?? 'Ответственный', sortable: true },
      { key: 'actions' as ActColumnKey, label: t('actions') ?? 'Действия', sortable: false },
    ],
    [t],
  );

  const columnsForSettings = useMemo(
    () => columns.filter((column) => (column.key === 'actions' ? canEdit || canDelete : true)),
    [canDelete, canEdit, columns],
  );
  const columnsByKey = useMemo(
    () => Object.fromEntries(columnsForSettings.map((column) => [column.key, column])) as Record<ActColumnKey, (typeof columnsForSettings)[number]>,
    [columnsForSettings],
  );
  const visibleOrderedColumns = useMemo(
    () => orderedVisibleColumnKeys.map((key) => columnsByKey[key]).filter(Boolean),
    [columnsByKey, orderedVisibleColumnKeys],
  );

  const effectivePageSize = pagination.pageSize || pageSize;
  const totalPages = useMemo(() => {
    if (!effectivePageSize) return 1;
    return Math.max(1, Math.ceil((pagination.total ?? 0) / effectivePageSize));
  }, [effectivePageSize, pagination.total]);

  const pageFiltersKey = JSON.stringify([
    debouncedSearch, effectiveTypeFilter, statusFilter, workflowStatusFilter, periodRange.from, periodRange.to, pageSize,
  ]);
  const previousPageFilters = useRef(pageFiltersKey);
  useEffect(() => {
    if (previousPageFilters.current === pageFiltersKey) return;
    previousPageFilters.current = pageFiltersKey;
    setPage(1);
  }, [pageFiltersKey]);

  useEffect(() => {
    if (totalConfirmed && page > totalPages) setPage(totalPages);
  }, [page, totalConfirmed, totalPages]);

  useEffect(() => {
    if (!error) return;
    toast.error(error);
  }, [error, toast]);

  useEffect(() => {
    if (!overviewPeriod) setPeriod(normalizeStoredPeriod(savedPeriod, defaultPeriod));
  }, [defaultPeriod, overviewPeriod, savedPeriod]);

  useEffect(() => {
    if (!overviewPeriod) safeWrite(`${storagePrefix}.period`, period);
  }, [overviewPeriod, period, storagePrefix]);

  useEffect(() => {
    if (overviewPeriod) return;
    writeSessionViewState<ActsViewState>(viewStateKey, {
      typeFilter,
      statusFilter,
      workflowStatusFilter,
      search,
      sortState,
      page,
    });
  }, [overviewPeriod, page, search, sortState, statusFilter, typeFilter, viewStateKey, workflowStatusFilter]);

  const ensureLookups = useCallback(async () => {
    if (!modalOpen) return;
    if (clients.length > 0 && responsibles.length > 0 && !lookupsError) return;
    setLookupsLoading(true);
    try {
      const [clientsResponse, responsibleResponse] = await Promise.all([
        canViewLinkedClients ? apiService.getClients() : Promise.resolve([]),
        apiService.getActResponsibles(),
      ]);
      setClients(clientsResponse ?? []);
      setResponsibles(responsibleResponse ?? []);
      setLookupsError(null);
    } catch (err) {
      setLookupsError(extractDisplayErrorMessage(err, 'Не удалось загрузить справочники'));
    } finally {
      setLookupsLoading(false);
    }
  }, [canViewLinkedClients, clients.length, responsibles.length, modalOpen, lookupsError]);

  useEffect(() => {
    if (modalOpen) {
      void ensureLookups();
    }
  }, [modalOpen, ensureLookups]);

  const openCreateModal = () => {
    if (onCreateActPage) {
      onCreateActPage({ status: 'Created' }, overviewPosition);
      return;
    }

    setSelectedAct(null);
    setModalOpen(true);
    setModalError(null);
  };

  const closeModal = () => {
    if (submitting) return;
    setModalOpen(false);
    setSelectedAct(null);
    setModalError(null);
  };

  const handleSubmit = async (payload: ActInput) => {
    setSubmitting(true);
    setModalError(null);
    try {
      if (lockType && effectiveTypeFilter !== 'All' && !payload.invoiceId) {
        throw new Error('Для доходного или расходного акта укажите связанный счет.');
      }
      await createAct(payload);
      toast.success(selectedAct ? 'Акт обновлен.' : 'Акт создан.');
      setModalOpen(false);
      setSelectedAct(null);
    } catch (err) {
      const message = extractDisplayErrorMessage(err, 'Не удалось сохранить акт');
      setModalError(message);
      toast.error(message);
      throw err;
    } finally {
      setSubmitting(false);
    }
  };


  const handleDelete = async (act: Act) => {
    const confirmText = t('actDeleteConfirm') ?? 'Удалить акт?';
    if (!(await confirm({ title: 'Подтверждение удаления', description: confirmText, confirmLabel: 'Удалить', cancelLabel: 'Отмена', variant: 'danger' }))) return;
    try {
      await apiService.deleteAct(act.id);
      toast.success('Акт удален.');
      if (acts.length === 1 && page > 1) {
        setPage((current) => Math.max(1, current - 1));
      } else {
        await refresh();
      }
    } catch (err) {
      toast.error(extractDisplayErrorMessage(err, 'Не удалось удалить акт.'));
    }
  };

  const openActStatusChange = (act: Act) => {
    if (!canEdit) return;
    const workflowStatus = resolveWorkflowStatus(act);
    setStatusChangeAct(act);
    setStatusChangeValue(workflowStatus);
    setStatusChangeReason('');
    setStatusChangeError(null);
  };

  const closeActStatusChange = () => {
    if (statusChangeSubmitting) return;
    setStatusChangeAct(null);
    setStatusChangeReason('');
    setStatusChangeError(null);
  };

  const submitActStatusChange = async () => {
    if (!canEdit || !statusChangeAct) return;

    try {
      setStatusChangeSubmitting(true);
      setStatusChangeError(null);
      await apiService.updateActWorkflowStatus(statusChangeAct.id, statusChangeValue, statusChangeReason.trim() || null);
      setStatusChangeAct(null);
      setStatusChangeReason('');
      await refresh();
      toast.success('Статус документа обновлен.');
    } catch (err) {
      setStatusChangeError(extractDisplayErrorMessage(err, 'Не удалось изменить статус документа.'));
    } finally {
      setStatusChangeSubmitting(false);
    }
  };

  const changeSort = (key: ActsSortKey) => {
    setSortState((prev) => {
      if (prev.key === key) {
        return { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: key === 'date' ? 'desc' : 'asc' };
    });
  };

  const handleResetFilters = () => {
    setPeriod(defaultPeriod);
    if (!lockType) {
      setTypeFilter('All');
    }
    setStatusFilter('all');
    setWorkflowStatusFilter('all');
    setSearch('');
    setSortState({ key: 'date', direction: 'desc' });
    setPage(1);
  };

  const renderActCell = (act: Act, columnKey: ActColumnKey, key: string) => {
    switch (columnKey) {
      case 'date':
        return <td key={key} className="whitespace-nowrap px-4 py-3 text-sm text-slate-700">{formatDate(act.date)}</td>;
      case 'number':
        return <td key={key} className="whitespace-nowrap px-4 py-3 text-sm font-medium text-slate-900">{act.number}</td>;
      case 'amount':
        return <td key={key} className="whitespace-nowrap px-4 py-3 text-sm text-slate-700">{formatMoney(act.amount || 0)}</td>;
      case 'invoiceNumber':
        return (
          <td key={key} className="whitespace-nowrap px-4 py-3 text-sm text-slate-600">
            {act.invoiceId && act.invoiceNumber && canViewLinkedAccounts && onOpenInvoiceEditor ? (
              <button
                type="button"
                className="text-indigo-600 hover:underline"
                onClick={(event) => {
                  event.stopPropagation();
                  if (act.invoiceId) onOpenInvoiceEditor(act.invoiceId, overviewPosition);
                }}
              >
                {act.invoiceNumber}
              </button>
            ) : act.invoiceNumber ? (
              <>
                {act.invoiceNumber}
                {!act.invoiceId && canViewLinkedAccounts && <span className="block text-xs">Связь со счётом не указана</span>}
              </>
            ) : '—'}
          </td>
        );
      case 'client':
        return (
          <td key={key} className="px-4 py-3 text-sm text-slate-700">
            <div className="flex flex-col">
              <span className="font-medium text-slate-900">
                {act.clientId && act.clientName && canViewLinkedClients && onOpenClient ? (
                  <button
                    type="button"
                    className="text-indigo-600 hover:underline"
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenClient?.(act.clientId as number, overviewPosition);
                    }}
                  >
                    {act.clientName}
                  </button>
                ) : (act.clientName || t('actClientUnknown') || 'Без контрагента')}
              </span>
              {act.title && <span className="text-xs text-slate-500">{act.title}</span>}
            </div>
          </td>
        );
      case 'status':
        return (
          <td key={key} className="px-4 py-3">
            <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${statusClasses[act.status]}`}>
              {statusLabels[act.status]}
            </span>
          </td>
        );
      case 'workflowStatus': {
        const workflowStatus = resolveWorkflowStatus(act);
        return (
          <td key={key} className="px-4 py-3">
            {canEdit ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  openActStatusChange(act);
                }}
                className="inline-flex rounded-full transition hover:brightness-95 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                title="Изменить статус документа"
              >
                <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${workflowStatusClasses[workflowStatus]}`}>
                  {workflowStatusLabels[workflowStatus]}
                </span>
              </button>
            ) : (
              <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${workflowStatusClasses[workflowStatus]}`}>
                {workflowStatusLabels[workflowStatus]}
              </span>
            )}
          </td>
        );
      }
      case 'responsible':
        return <td key={key} className="whitespace-nowrap px-4 py-3 text-sm text-slate-700">{act.responsibleName || t('actResponsibleNotSelected') || '—'}</td>;
      case 'actions':
        return (
          <td key={key} className="whitespace-nowrap px-4 py-3 text-sm text-slate-500">
            <div className="flex items-center gap-2">
              {canEdit && (
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); onOpenAct?.(act.id, overviewPosition); }}
                  className="rounded-lg border border-slate-200 p-2 text-slate-500 transition hover:border-indigo-200 hover:text-indigo-600"
                  title={t('edit') ?? 'Редактировать'}>
                  <Pencil className="h-4 w-4" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); void handleDelete(act); }}
                  className="rounded-lg border border-slate-200 p-2 text-slate-500 transition hover:border-rose-200 hover:text-rose-600"
                  title={t('delete') ?? 'Удалить'}>
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </td>
        );
      default:
        return null;
    }
  };

  const statusChangeCurrentValue = statusChangeAct ? resolveWorkflowStatus(statusChangeAct) : 'Draft';
  const statusChangeTargetLabel = workflowStatusLabels[statusChangeValue] ?? statusChangeValue;
  const statusChangeSubject = statusChangeAct
    ? `Акт №${statusChangeAct.number || statusChangeAct.id} от ${formatDate(statusChangeAct.date)}`
    : 'Акт не выбран';
  const statusChangeConsequences = [
    `Статус документа изменится с «${workflowStatusLabels[statusChangeCurrentValue]}» на «${statusChangeTargetLabel}».`,
    statusChangeValue === 'Cancelled'
      ? 'Основной статус акта станет расторгнутым, будет заполнена дата аннулирования.'
      : 'Основной статус акта будет синхронизирован с выбранным статусом документа.',
    'После подтверждения список актов обновится.',
  ];

  return (
    <div className="min-h-screen bg-gray-50 pb-12">
      <div className="mx-auto w-full max-w-[calc(100vw-2rem)] px-4 pt-8 sm:px-6 lg:px-8">
        {onBackToAccountingOverview && <button type="button" className="mb-4 text-sm font-medium text-indigo-700 hover:underline"
          onClick={onBackToAccountingOverview}>Вернуться в обзор бухгалтерии</button>}
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600">
                <FileCheck2 className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-slate-900">{resolvedHeadingTitle}</h1>
                <p className="text-sm text-slate-500">{resolvedHeadingDescription}</p>
              </div>
            </div>
          </div>
          {canCreate && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-indigo-200 transition-colors hover:bg-indigo-500">
              <Plus className="h-4 w-4" />
              {t('addAct') ?? 'Добавить акт'}
            </button>
          )}
        </div>

        {pendingCreations.length > 0 && (
          <div className="mb-4 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <p>Есть акты, сохранение которых ещё не подтверждено.</p>
            <ul className="flex flex-wrap gap-2">
              {pendingCreations.map((requestId, index) => (
                <li key={requestId}>
                  <button type="button" className="font-medium text-indigo-700 hover:underline disabled:opacity-60"
                    disabled={recoveryOwner.busy} onClick={() => void recoverActCreation(requestId)}>
                    {pendingCreations.length === 1 ? 'Проверить сохранение акта' : `Проверить сохранение акта ${index + 1}`}
                  </button>
                  <button type="button" className="ml-2 text-slate-600 hover:underline disabled:opacity-60"
                    disabled={recoveryOwner.busy}
                    aria-label={pendingCreations.length === 1 ? 'Скрыть напоминание' : `Скрыть напоминание ${index + 1}`}
                    onClick={() => dismissActCreation(requestId)}>
                    Скрыть
                  </button>
                </li>
              ))}
            </ul>
            {recoveryMessage?.scope === creationScope && <p role="status">{recoveryMessage?.text}</p>}
          </div>
        )}

        <div className="mb-6 grid gap-4 lg:grid-cols-3">
          {summaryLoading ? (
            STATUS_ORDER.map((_, index) => (
              <div
                key={index}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="h-4 w-28 animate-pulse rounded bg-slate-200" />
                <div className="mt-4 h-6 w-40 animate-pulse rounded bg-slate-200" />
                <div className="mt-3 h-4 w-24 animate-pulse rounded bg-slate-200" />
              </div>
            ))
          ) : (
            summaryCards.map((card) => {
              const Icon = card.icon;

              return (
                <div key={card.key} className={`rounded-2xl border bg-white p-5 shadow-sm transition hover:shadow-md ${card.accent}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium uppercase tracking-wide text-slate-500">
                      {card.title}
                    </span>
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="mt-3 text-2xl font-semibold">{formatMoney(card.bucket.amount)}</div>
                  <div className="mt-2 text-sm text-slate-600">
                    {t('actsSummaryCount') ?? 'Количество актов'}: {card.bucket.count}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="mb-6 flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="min-w-[260px]">
            {lockType && effectiveTypeFilter !== 'All' ? (
              <span
                className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold ${
                  typeBadgeClasses[effectiveTypeFilter]
                }`}
              >
                {typeFilterLabels[effectiveTypeFilter]}
              </span>
            ) : (
              <div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-1 py-1 shadow-sm">
                {typeOptions.map((option) => {
                  const isActive = option === effectiveTypeFilter;
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setTypeFilter(option)}
                      className={`rounded-full px-4 py-1 text-sm font-medium transition-colors ${
                        isActive ? 'bg-indigo-600 text-white shadow' : 'bg-transparent text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {typeFilterLabels[option]}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="min-w-[260px] flex-1">
            <DatePeriodPicker
              value={period}
              onChange={setPeriod}
              label={t('actFiltersPeriod') ?? 'Период'}
              accent="indigo"
            />
          </div>
          <label className="flex min-w-[200px] flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('status') ?? 'Статус'}</span>
            <SystemSelect
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value === 'all' ? 'all' : (event.target.value as ActStatus))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200">
              <option value="all">{t('allStatuses') ?? 'Все статусы'}</option>
              {STATUS_ORDER.concat('Created' as ActStatus).map((status) => (
                <option key={status} value={status}>
                  {statusLabels[status]}
                </option>
              ))}
            </SystemSelect>
          </label>
          <label className="flex min-w-[220px] flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">Статус документа</span>
            <SystemSelect
              value={workflowStatusFilter}
              onChange={(event) => setWorkflowStatusFilter(event.target.value === 'all' ? 'all' : (event.target.value as ActWorkflowStatus))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200">
              <option value="all">{t('allStatuses') ?? 'Все статусы'}</option>
              {workflowStatusCodes.map((status) => (
                <option key={status} value={status}>
                  {workflowStatusLabels[status]}
                </option>
              ))}
            </SystemSelect>
          </label>
        </div>

        <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="relative w-full">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('actSearchPlaceholder') ?? 'Номер акта или название'}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 pl-10 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setColumnsOpen((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100">
                <SlidersHorizontal className="h-4 w-4" />
                {t('visibleColumns') ?? 'Колонки'}
              </button>
            </div>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100">
              <RotateCcw className="h-4 w-4" />
              {t('actFiltersReset') ?? 'Сбросить'}
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-600 transition hover:bg-indigo-100">
              {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarRange className="h-4 w-4" />}
              {t('actFiltersApply') ?? 'Обновить'}
            </button>
          </div>
        </div>

        {columnsOpen ? (
          <div className="mb-6">
            <TableColumnSettings
              columns={columnsForSettings.map((column) => ({
                key: column.key,
                label: column.label,
              }))}
              columnOrder={columnOrder}
              visibleColumns={visibleColumns}
              draggingColumn={draggingColumn}
              onToggleColumn={toggleColumn}
              onMoveColumn={moveColumn}
              onDragStart={handleColumnDragStart}
              onDragOver={handleColumnDragOver}
              onDrop={handleColumnDrop}
              onDragEnd={handleColumnDragEnd}
              onReset={resetTableSettings}
              footer={
                <div className="flex items-center gap-2 text-sm text-slate-600">
                  <span>{t('rowsPerPage') ?? 'Строк на странице'}</span>
                  <SystemSelect
                    value={pageSize}
                    onChange={(event) => setPageSize(Number(event.target.value) || pageSize)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700">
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

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {error && (
            <div className="border-b border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          )}
          <div className="overflow-x-auto">
            <table
              className="min-w-full table-fixed divide-y divide-slate-200"
              style={{ width: getTableWidth(), minWidth: '100%' }}
            >
              <colgroup>
                {orderedVisibleColumnKeys.map((columnKey) => (
                  <col key={columnKey} style={{ width: getColumnWidth(columnKey) }} />
                ))}
              </colgroup>
              <thead className="bg-slate-50">
                <tr>
                  {visibleOrderedColumns.map((column) => {
                    const isSortable = column.sortable;
                    const isActive = sortState.key === column.key;
                    const direction = isActive ? sortState.direction : undefined;
                    return (
                      <th
                        key={column.key}
                        scope="col"
                        style={{ width: getColumnWidth(column.key) }}
                        onDragOver={handleColumnDragOver}
                        onDrop={(event) => handleColumnDrop(column.key, event)}
                        className={`relative px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide ${
                          draggingColumn === column.key ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600'
                        }`}>
                        <button
                          type="button"
                          draggable={column.key !== 'actions'}
                          onDragStart={(event) => handleColumnDragStart(column.key, event)}
                          onDragEnd={handleColumnDragEnd}
                          className="absolute left-2 top-1/2 z-10 inline-flex -translate-y-1/2 cursor-grab rounded p-1 text-slate-400 active:cursor-grabbing disabled:cursor-default"
                          title="Перетащите, чтобы изменить порядок"
                          aria-label={`Перетащите колонку ${column.label}, чтобы изменить порядок`}
                          disabled={column.key === 'actions'}>
                          <GripVertical className="h-4 w-4" />
                        </button>
                        {isSortable ? (
                          <button
                            type="button"
                            onClick={() => changeSort(column.key as ActsSortKey)}
                            className="inline-flex min-w-0 items-center gap-2 pl-8 text-slate-700">
                            <span>{column.label}</span>
                            {isActive && <span className="text-xs">{direction === 'asc' ? '▲' : '▼'}</span>}
                          </button>
                        ) : (
                          <span className="pl-8">{column.label}</span>
                        )}
                        <div
                          role="separator"
                          aria-label={`Изменить ширину колонки ${column.label}`}
                          className="absolute right-0 top-0 z-10 h-full w-3 cursor-col-resize"
                          onMouseDown={(event) => handleResizeStart(column.key, event)}
                          onDragStart={(event) => event.preventDefault()}
                        />
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {loading ? (
                  <tr>
                    <td colSpan={visibleOrderedColumns.length || 1} className="px-4 py-12 text-center text-slate-500">
                      <div className="flex flex-col items-center gap-3">
                        <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
                        <span>{t('loading') ?? 'Загрузка...'}...</span>
                      </div>
                    </td>
                  </tr>
                ) : acts.length === 0 ? (
                  <tr>
                    <td colSpan={visibleOrderedColumns.length || 1} className="px-4 py-12 text-center">
                      <div className="mx-auto max-w-md rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6">
                        <h3 className="text-lg font-semibold text-slate-700">{t('actsEmpty') ?? 'Акты не найдены'}</h3>
                        <p className="mt-2 text-sm text-slate-500">
                          {t('actsEmptyHint') ?? 'Измените условия фильтра или добавьте новый акт.'}
                        </p>
                        {canCreate && (
                          <button
                            type="button"
                            onClick={openCreateModal}
                            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow hover:bg-indigo-500">
                            <Plus className="h-4 w-4" />
                            {t('addAct') ?? 'Добавить акт'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  acts.map((act) => (
                    <tr
                      key={act.id}
                      className={`hover:bg-slate-50/80 ${canOpenActPage ? 'cursor-pointer' : ''}`}
                      onClick={() => {
                        onOpenAct?.(act.id, overviewPosition);
                      }}>
                      {visibleOrderedColumns.map((column) => renderActCell(act, column.key, column.key))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <TablePagination
          page={page}
          totalPages={totalPages}
          totalItems={pagination.total ?? 0}
          pageSize={pageSize}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          recordsLabel={t('recordsFound') ?? 'Найдено записей'}
          pageSizeLabel={t('rowsPerPage') ?? 'Строк на странице'}
          previousLabel={t('previous') ?? 'Назад'}
          nextLabel={t('next') ?? 'Вперед'}
        />
      </div>

      <StatusChangeModal<ActWorkflowStatus>
        open={statusChangeAct !== null}
        title="Смена статуса документа"
        subject={statusChangeSubject}
        currentLabel={workflowStatusLabels[statusChangeCurrentValue]}
        currentValue={statusChangeCurrentValue}
        value={statusChangeValue}
        options={workflowStatusOptions}
        onChange={(value) => {
          setStatusChangeValue(value);
          if (statusChangeError) {
            setStatusChangeError(null);
          }
        }}
        reason={statusChangeReason}
        reasonRequired={Boolean(user?.requiresFinancialActionReason)}
        onReasonChange={(value) => {
          setStatusChangeReason(value);
          if (statusChangeError) {
            setStatusChangeError(null);
          }
        }}
        consequences={statusChangeConsequences}
        onCancel={closeActStatusChange}
        onConfirm={submitActStatusChange}
        confirmLabel={`Изменить статус акта на «${statusChangeTargetLabel}»`}
        error={statusChangeError}
        loading={statusChangeSubmitting}
      />

      <ActModal
        open={modalOpen}
        mode="create"
        act={selectedAct}
        onClose={closeModal}
        onSubmit={handleSubmit}
        submitting={submitting}
        errorMessage={modalError}
        clients={clients}
        responsibles={responsibles}
        lookupsLoading={lookupsLoading}
        lookupsError={lookupsError}
        canViewInvoices={canViewLinkedAccounts}
      />
    </div>
  );
}
