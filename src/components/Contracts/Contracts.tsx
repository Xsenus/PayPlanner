import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useTabNavigation } from '../../contexts/TabContext';
import { useDialog } from '../../hooks/useDialog';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useToast } from '../../hooks/useToast';
import { useTranslation } from '../../hooks/useTranslation';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { useContracts, type ContractsSortKey } from '../../hooks/useContracts';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentStatusSettings } from '../../hooks/useDocumentStatusSettings';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { Client, Contract, ContractStatus } from '../../types';
import { CONTRACT_COUNTERPARTY_ROLE_LABELS, DEFAULT_CONTRACT_STATUS_LABELS, getContractBillingModeLabel, getContractEffectiveAmount, getContractInvoicingMetrics, type ContractActivityDate, type ContractCounterpartyFilter, type ContractJournalFilters } from '../../utils/contracts';
import { toRuDate, toDateInputValue } from '../../utils/dateUtils';
import { formatDateInTimeZone } from '../../utils/timeZoneDate';
import { getDocumentStatusCodes, getDocumentStatusLabels } from '../../utils/documentStatusSettings';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { getDocumentCreationScope, readPendingDocumentCreations, setPendingDocumentCreation } from '../../utils/documentCreationRecovery';
import { ClientStatusBadge } from '../Clients/ClientStatusBadge';
import { buildClientLookupOptions } from '../Clients/clientLookupOptions';
import { LookupSelect } from '../ui/LookupSelect';
import { TableColumnSettings } from '../ui/TableColumnSettings';
import { TablePagination } from '../ui/TablePagination';
import { StatusChangeModal, type StatusChangeOption } from '../ui/StatusChangeModal';

type SortState = { key: ContractsSortKey; direction: 'asc' | 'desc' };
export type ContractJournalPosition = ContractJournalFilters & { clientFilter: string; search: string; sort: SortState; page: number; pageSize: number };
const CONTRACT_STATUS_ORDER: ContractStatus[] = ['Draft', 'NotSigned', 'RequiresClientSignature', 'OnApproval', 'Approved', 'ApprovalRejected', 'NeedsCorrection', 'OnSigning', 'Concluded', 'Terminated', 'Cancelled'];

interface ContractsProps {
  initialFilters?: ContractJournalFilters;
  initialPosition?: ContractJournalPosition;
  onOpenContract?: (id: number, position?: ContractJournalPosition) => void;
  onBackToAccountingOverview?: () => void;
  onOpenClient?: (id: number) => void;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const CONTRACT_COLUMNS = [
  { key: 'number', label: 'Номер договора', defaultVisible: true, defaultWidth: 180, sortKey: 'number' as const },
  { key: 'title', label: 'Название договора', defaultVisible: true, defaultWidth: 240, sortKey: undefined },
  { key: 'date', label: 'Дата договора', defaultVisible: true, defaultWidth: 150, sortKey: 'date' as const },
  { key: 'startDate', label: 'Начало действия', defaultVisible: true, defaultWidth: 170, sortKey: undefined },
  { key: 'validUntil', label: 'Окончание действия', defaultVisible: true, defaultWidth: 180, sortKey: undefined },
  { key: 'terminationDate', label: 'Дата расторжения', defaultVisible: false, defaultWidth: 180, sortKey: undefined },
  { key: 'amount', label: 'Сумма', defaultVisible: true, defaultWidth: 150, sortKey: 'amount' as const },
  { key: 'status', label: 'Статус', defaultVisible: true, defaultWidth: 160, sortKey: undefined },
  { key: 'counterpartyRole', label: 'Роль контрагента', defaultVisible: true, defaultWidth: 180, sortKey: undefined },
  { key: 'description', label: 'Описание', defaultVisible: true, defaultWidth: 280, sortKey: undefined },
  { key: 'clients', label: 'Клиенты', defaultVisible: true, defaultWidth: 320, sortKey: undefined },
  { key: 'createdAt', label: 'Создан', defaultVisible: false, defaultWidth: 150, sortKey: 'createdAt' as const },
] as const;

type ContractColumnKey = (typeof CONTRACT_COLUMNS)[number]['key'];

const CONTRACT_COLUMN_LABELS: Record<ContractColumnKey, string> = CONTRACT_COLUMNS.reduce(
  (acc, column) => ({ ...acc, [column.key]: column.label }),
  {} as Record<ContractColumnKey, string>,
);

function formatDate(value?: string | null) {
  return value ? toRuDate(value) || value : '—';
}

function formatMoney(value?: number | null) {
  if (typeof value !== 'number') return '—';
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function Contracts({ initialFilters, initialPosition, onOpenContract, onOpenClient, onBackToAccountingOverview }: ContractsProps) {
  const { user } = useAuth();
  const { setActiveTab } = useTabNavigation();
  const rolePermissions = useRolePermissions(user?.role?.id);
  const permissions = rolePermissions.contracts;
  const canViewLinkedClients = rolePermissions.clients.canView;
  const toast = useToast();
  const { confirm } = useDialog();
  const { t } = useTranslation();
  const timeZone = useUserTimeZone();
  const creationScope = getDocumentCreationScope('contract');
  const recoveryOwner = useDocumentDeliveryOwner(JSON.stringify([creationScope, user?.id, permissions.canView]));
  const [, refreshRecovery] = useState(0);
  const [recoveryMessage, setRecoveryMessage] = useState<{ scope: string | null; text: string } | null>(null);
  const pendingCreations = permissions.canView && onOpenContract ? readPendingDocumentCreations(creationScope) : [];
  const documentStatusSettings = useDocumentStatusSettings({ enabled: permissions.canView, ownerScope: JSON.stringify([user?.id, user?.role?.id, permissions]) });

  const start = initialPosition ?? initialFilters;
  const [from, setFrom] = useState(start?.from ?? '');
  const [to, setTo] = useState(start?.to ?? '');
  const [dateBasis, setDateBasis] = useState<ContractActivityDate | undefined>(start?.dateBasis);
  const [counterpartyRole, setCounterpartyRole] = useState<ContractCounterpartyFilter | undefined>(start?.counterpartyRole);
  const [clientFilter, setClientFilter] = useState(initialPosition?.clientFilter ?? 'all');
  const [statusFilter, setStatusFilter] = useState<'all' | ContractStatus>(start?.status ?? 'all');
  const [search, setSearch] = useState(initialPosition?.search ?? '');
  const [sortState, setSortState] = useState<SortState>(() => initialPosition?.sort
    ?? { key: start?.dateBasis ? 'activityDate' : 'date', direction: 'desc' });
  const activityLabel = dateBasis === 'signed' ? 'Дата подписания' : 'Дата расторжения';
  const [page, setPage] = useState(1);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [statusChangeContract, setStatusChangeContract] = useState<Contract | null>(null);
  const [statusChangeValue, setStatusChangeValue] = useState<ContractStatus>('Draft');
  const [statusChangeReason, setStatusChangeReason] = useState('');
  const [statusChangeSubmitting, setStatusChangeSubmitting] = useState(false);
  const [statusChangeError, setStatusChangeError] = useState<string | null>(null);

  const debouncedSearch = useDebouncedValue(search.trim(), 350);
  const clientIdFilter = canViewLinkedClients && clientFilter !== 'all' ? Number(clientFilter) : undefined;

  const {
    columnOrder,
    orderedVisibleColumns,
    visibleColumns,
    pageSize,
    setPageSize,
    draggingColumn,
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
  } = usePersistedTableSettings<ContractColumnKey>({
    storageKey: `pp.contracts_table_settings.${user?.id ?? 'guest'}.v1`,
    settingsKey: 'contracts_table_settings',
    columns: CONTRACT_COLUMNS.map((column) => ({
      key: column.key,
      defaultVisible: column.defaultVisible,
      defaultWidth: column.defaultWidth,
    })),
    defaultPageSize: 20,
    minPageSize: 10,
    maxPageSize: 100,
    minColumnWidth: 120,
  });

  const pageFilters = JSON.stringify([from, to, dateBasis, counterpartyRole, clientIdFilter, statusFilter, debouncedSearch, sortState, pageSize]);
  const previousPageFilters = useRef(pageFilters);
  const [restoredPage, setRestoredPage] = useState(() => initialPosition?.page ?? 1);
  const filtersChanged = previousPageFilters.current !== pageFilters;
  const currentPage = filtersChanged ? 1 : restoredPage > 1 && initialPosition?.pageSize === pageSize ? restoredPage : page;
  const { contracts, loading, refreshing, error, pagination, refresh } = useContracts({
    from: from || undefined,
    to: to || undefined,
    dateBasis,
    counterpartyRole,
    clientId: Number.isNaN(clientIdFilter) ? undefined : clientIdFilter,
    status: statusFilter === 'all' ? undefined : statusFilter,
    search: debouncedSearch || undefined,
    sortBy: sortState.key,
    sortDir: sortState.direction,
    page: currentPage,
    pageSize,
  });

  useEffect(() => {
    previousPageFilters.current = pageFilters;
    setRestoredPage(1);
    setPage(currentPage);
  }, [currentPage, pageFilters]);

  const openContract = (id: number) => onOpenContract?.(id, onBackToAccountingOverview ? {
    from, to, dateBasis, counterpartyRole, status: statusFilter === 'all' ? undefined : statusFilter,
    clientFilter, search: debouncedSearch, sort: sortState, page: currentPage, pageSize,
  } : undefined);

  const recoverContractCreation = async (requestId: string) => {
    const operation = recoveryOwner.begin('recover');
    if (!operation) return;
    setRecoveryMessage(null);
    try {
      const saved = await apiService.getContractCreationResult(requestId);
      if (!operation.isCurrent()) return;
      if (!saved || !Number.isSafeInteger(saved.id) || saved.id <= 0) {
        setRecoveryMessage({ scope: creationScope, text: 'Сохранение пока не подтверждено. Результат можно проверить ещё раз.' });
        return;
      }
      setPendingDocumentCreation(creationScope, requestId, false);
      refreshRecovery(revision => revision + 1);
      openContract(saved.id);
    } catch (error) {
      if (operation.isCurrent())
        setRecoveryMessage({ scope: creationScope, text: extractDisplayErrorMessage(error, 'Не удалось проверить сохранение договора.') });
    } finally {
      operation.finish();
    }
  };

  useEffect(() => {
    if (!canViewLinkedClients) {
      setClients([]);
      return;
    }

    void apiService
      .getClientsV1({ sortBy: 'name', sortDir: 'asc' })
      .then((data) => setClients(data ?? []))
      .catch(() => setClients([]));
  }, [canViewLinkedClients]);

  useEffect(() => {
    if (!error) return;
    toast.error(error);
  }, [error, toast]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((pagination.total || 0) / (pagination.pageSize || pageSize || 1))),
    [pageSize, pagination.pageSize, pagination.total],
  );
  const pageIsOutOfRange = !loading && !refreshing && !error
    && pagination.page === currentPage && contracts.length === 0 && currentPage > totalPages;
  useEffect(() => {
    if (pageIsOutOfRange) setPage(totalPages);
  }, [pageIsOutOfRange, totalPages]);

  const clientOptions = useMemo(
    () => buildClientLookupOptions(clients),
    [clients],
  );

  const columnsByKey = useMemo(
    () => Object.fromEntries(CONTRACT_COLUMNS.map((column) => [column.key, column])) as Record<ContractColumnKey, (typeof CONTRACT_COLUMNS)[number]>,
    [],
  );

  const visibleColumnsOrdered = useMemo(
    () => orderedVisibleColumns.filter(key => dateBasis !== 'terminated' || key !== 'terminationDate')
      .map(key => columnsByKey[key]).filter(Boolean),
    [columnsByKey, dateBasis, orderedVisibleColumns],
  );

  const contractStatusLabels = useMemo(
    () => getDocumentStatusLabels(documentStatusSettings, 'contract', DEFAULT_CONTRACT_STATUS_LABELS),
    [documentStatusSettings],
  );

  const contractStatusClasses = useMemo<Record<ContractStatus, string>>(
    () => ({
      Draft: 'bg-slate-100 text-slate-700 border border-slate-200',
      NotSigned: 'bg-slate-100 text-slate-700 border border-slate-200',
      RequiresClientSignature: 'bg-amber-100 text-amber-800 border border-amber-200',
      OnApproval: 'bg-cyan-100 text-cyan-700 border border-cyan-200',
      Approved: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
      ApprovalRejected: 'bg-rose-100 text-rose-700 border border-rose-200',
      NeedsCorrection: 'bg-orange-100 text-orange-700 border border-orange-200',
      OnSigning: 'bg-violet-100 text-violet-700 border border-violet-200',
      Concluded: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
      Terminated: 'bg-orange-100 text-orange-700 border border-orange-200',
      Cancelled: 'bg-rose-100 text-rose-700 border border-rose-200',
    }),
    [],
  );
  const contractStatusDescriptions = useMemo<Record<ContractStatus, string>>(
    () => ({
      Draft: 'Договор вернется в черновик, даты подписания и закрытия будут очищены.',
      NotSigned: 'Договор будет отмечен как неподписанный.',
      RequiresClientSignature: 'Договор будет ожидать подпись клиента.',
      OnApproval: 'Договор будет отправлен на внутреннее согласование.',
      Approved: 'Договор будет отмечен как согласованный.',
      ApprovalRejected: 'В журнал попадет отказ в согласовании договора.',
      NeedsCorrection: 'Договор будет возвращен на исправление.',
      OnSigning: 'Договор будет отмечен как отправленный на подписание.',
      Concluded: 'Договор будет отмечен как подписанный.',
      Terminated: 'Расторжение оформляется в карточке договора после сверки счетов.',
      Cancelled: 'Договор будет аннулирован сегодняшней датой.',
    }),
    [],
  );

  const contractStatusCodes = useMemo(
    () => getDocumentStatusCodes(documentStatusSettings, 'contract', CONTRACT_STATUS_ORDER),
    [documentStatusSettings],
  );

  const contractStatusOptions: StatusChangeOption<ContractStatus>[] = useMemo(
    () => contractStatusCodes.filter(status => status !== 'Terminated' || onOpenContract || statusChangeContract?.status === status).map((status) => ({
      value: status,
      label: contractStatusLabels[status],
      description: contractStatusDescriptions[status],
      className: contractStatusClasses[status],
    })),
    [contractStatusClasses, contractStatusCodes, contractStatusDescriptions, contractStatusLabels, onOpenContract, statusChangeContract?.status],
  );

  const handleSort = (key: ContractsSortKey) => {
    setSortState((prev) => {
      if (prev.key === key) {
        return { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: key === 'date' || key === 'createdAt' || key === 'activityDate' ? 'desc' : 'asc' };
    });
  };

  const changeDateBasis = (value?: ContractActivityDate) => {
    setDateBasis(value);
    setSortState({ key: value ? 'activityDate' : 'date', direction: 'desc' });
  };

  const handleResetFilters = () => {
    setFrom('');
    setTo('');
    changeDateBasis();
    setCounterpartyRole(undefined);
    setClientFilter('all');
    setStatusFilter('all');
    setSearch('');
  };

  const handleDelete = useCallback(
    async (contract: Contract) => {
      if (!permissions.canDelete) return;

      const confirmed = await confirm({
        title: 'Подтверждение удаления',
        description: `Удалить договор «${contract.number}»?`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
      });
      if (!confirmed) return;

      setDeletingId(contract.id);
      try {
        await apiService.deleteContract(contract.id);
        toast.success('Договор удален.');
        if (contracts.length === 1 && page > 1) {
          setPage((current) => Math.max(1, current - 1));
        } else {
          await refresh();
        }
      } catch (err) {
        toast.error(extractDisplayErrorMessage(err, 'Не удалось удалить договор.'));
      } finally {
        setDeletingId(null);
      }
    },
    [confirm, contracts.length, page, permissions.canDelete, refresh, toast],
  );

  const openContractStatusChange = useCallback((contract: Contract) => {
    if (!permissions.canEdit) return;
    setStatusChangeContract(contract);
    setStatusChangeValue(contract.status ?? 'Draft');
    setStatusChangeReason('');
    setStatusChangeError(null);
  }, [permissions.canEdit]);

  const closeContractStatusChange = useCallback(() => {
    if (statusChangeSubmitting) return;
    setStatusChangeContract(null);
    setStatusChangeReason('');
    setStatusChangeError(null);
  }, [statusChangeSubmitting]);

  const submitContractStatusChange = useCallback(async () => {
    if (!permissions.canEdit || !statusChangeContract) return;

    try {
      setStatusChangeSubmitting(true);
      setStatusChangeError(null);
      await apiService.updateContractStatus(statusChangeContract.id, statusChangeValue, statusChangeReason.trim() || null);
      setStatusChangeContract(null);
      setStatusChangeReason('');
      await refresh();
      toast.success('Статус договора обновлен.');
    } catch (err) {
      setStatusChangeError(extractDisplayErrorMessage(err, 'Не удалось изменить статус договора.'));
    } finally {
      setStatusChangeSubmitting(false);
    }
  }, [permissions.canEdit, refresh, statusChangeContract, statusChangeReason, statusChangeValue, toast]);

  const renderSortIcon = (sortKey?: ContractsSortKey) => {
    if (!sortKey || sortState.key !== sortKey) {
      return null;
    }

    return sortState.direction === 'asc' ? (
      <ArrowUp className="h-4 w-4 text-blue-600" />
    ) : (
      <ArrowDown className="h-4 w-4 text-blue-600" />
    );
  };

  const renderCell = (contract: Contract, columnKey: ContractColumnKey) => {
    switch (columnKey) {
      case 'number':
        return (
          <button
            type="button"
            className="font-medium text-emerald-700 transition-colors hover:text-emerald-800 hover:underline"
            onClick={(event) => {
              event.stopPropagation();
              openContract(contract.id);
            }}
          >
            {contract.number}
          </button>
        );
      case 'title':
        return contract.title?.trim() ? (
          <div className="truncate text-slate-700" title={contract.title}>
            {contract.title}
          </div>
        ) : (
          '—'
        );
      case 'date':
        return formatDate(contract.date);
      case 'startDate':
        return formatDate(contract.startDate);
      case 'validUntil':
        return contract.isOpenEnded ? 'До исполнения обязательств' : formatDate(contract.validUntil);
      case 'terminationDate':
        return formatDate(contract.terminationDate);
      case 'amount':
        return (
          <div className="flex flex-col">
            <span className="font-medium text-slate-900">{formatMoney(getContractEffectiveAmount(contract))}</span>
            <span className="text-xs text-slate-500">
              {getContractBillingModeLabel(contract.billingMode)}
              {contract.billingMode === 'Fixed' ? ` · ${getContractInvoicingMetrics(contract).label}` : ''}
            </span>
          </div>
        );
      case 'status': {
        const status = contract.status ?? 'Draft';
        return (
          permissions.canEdit ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                openContractStatusChange(contract);
              }}
              className="inline-flex rounded-full transition hover:brightness-95 focus:outline-none focus:ring-2 focus:ring-blue-200"
              title="Изменить статус договора"
            >
              <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${contractStatusClasses[status]}`}>
                {contractStatusLabels[status]}
              </span>
            </button>
          ) : (
            <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${contractStatusClasses[status]}`}>
              {contractStatusLabels[status]}
            </span>
          )
        );
      }
      case 'counterpartyRole':
        return CONTRACT_COUNTERPARTY_ROLE_LABELS[contract.counterpartyRole ?? 'Unspecified'];
      case 'description':
        return contract.description?.trim() ? (
          <div className="truncate text-slate-700" title={contract.description}>
            {contract.description}
          </div>
        ) : (
          '—'
        );
      case 'clients':
        return (contract.clients.length + (contract.legalEntities?.length ?? 0)) > 0 ? (
          <div className="flex flex-wrap gap-2">
            {contract.clients.map((client) => (
              canViewLinkedClients && onOpenClient ? (
                <button
                  key={client.id}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenClient(client.id);
                  }}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-blue-700 transition-colors hover:border-blue-200 hover:bg-blue-50"
                >
                  <span className="max-w-[180px] truncate">{client.name}</span>
                  {client.clientStatus ? <ClientStatusBadge status={client.clientStatus} /> : null}
                </button>
              ) : (
                <span
                  key={client.id}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700"
                >
                  <span className="max-w-[180px] truncate">{client.name}</span>
                  {client.clientStatus ? <ClientStatusBadge status={client.clientStatus} /> : null}
                </span>
              )
            ))}
            {(contract.legalEntities ?? []).map((entity) => (
              <span
                key={`legal:${entity.id}`}
                className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700"
              >
                <span className="max-w-[180px] truncate">{entity.shortName || entity.fullName || `Юрлицо #${entity.id}`}</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] uppercase text-slate-500">Юрлицо</span>
              </span>
            ))}
          </div>
        ) : (
          '—'
        );
      case 'createdAt':
        return formatDate(contract.createdAt);
      default:
        return '—';
    }
  };

  const statusChangeCurrentValue = statusChangeContract?.status ?? 'Draft';
  const statusChangeTargetLabel = contractStatusLabels[statusChangeValue] ?? statusChangeValue;
  const statusChangeSubject = statusChangeContract
    ? `Договор №${statusChangeContract.number}${statusChangeContract.title ? ` · ${statusChangeContract.title}` : ''}`
    : 'Договор не выбран';
  const openTerminationContract = statusChangeValue === 'Terminated' && statusChangeCurrentValue !== 'Terminated';
  const statusChangeConsequences = openTerminationContract
    ? ['В карточке нажмите «Расторгнуть», проверьте расчёты и укажите дату и условия расторжения.']
    : [
        `Статус договора изменится с «${contractStatusLabels[statusChangeCurrentValue]}» на «${statusChangeTargetLabel}».`,
        statusChangeValue === 'Cancelled'
          ? 'Дата аннулирования будет установлена сегодняшним днем.'
          : 'Связанные даты подписания и закрытия будут синхронизированы с выбранным статусом.',
        'После подтверждения список договоров обновится.',
      ];

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto w-full max-w-[calc(100vw-2rem)] px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="space-y-2">
            <h1 className="text-3xl font-bold text-slate-900">{t('contracts') ?? 'Договоры'}</h1>
            <p className="max-w-2xl text-sm text-slate-600">
              {t('contractsSubtitle') ?? 'Управляйте договорами и привязывайте их к клиентам.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {onBackToAccountingOverview && <button type="button" className="text-sm font-medium text-indigo-700 hover:underline"
              onClick={onBackToAccountingOverview}>Вернуться в обзор бухгалтерии</button>}
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium shadow-sm transition-colors ${
                settingsOpen
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
              {t('tableSettings') ?? 'Таблица'}
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              className={`inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-700 shadow-sm transition-colors hover:bg-gray-50 ${
                refreshing ? 'cursor-wait opacity-70' : ''
              }`}
            >
              <RotateCcw className={refreshing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
              {t('update') ?? 'Обновить'}
            </button>
            {permissions.canCreate ? (
              <button
                type="button"
                className="inline-flex items-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700"
                onClick={() => setActiveTab('contractCreate')}
              >
                {t('contractsCreate') ?? t('create') ?? 'Новый договор'}
              </button>
            ) : null}
          </div>
        </div>

        {pendingCreations.length > 0 && (
          <div className="mb-4 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
            <p>Есть договоры, сохранение которых ещё не подтверждено.</p>
            <ul className="flex flex-wrap gap-2">
              {pendingCreations.map((requestId, index) => (
                <li key={requestId}>
                  <button type="button" className="font-medium text-indigo-700 hover:underline disabled:opacity-60"
                    disabled={recoveryOwner.busy} onClick={() => void recoverContractCreation(requestId)}>
                    {pendingCreations.length === 1 ? 'Проверить сохранение договора' : `Проверить сохранение договора ${index + 1}`}
                  </button>
                  <button type="button" className="ml-2 text-slate-600 hover:underline disabled:opacity-60"
                    disabled={recoveryOwner.busy}
                    aria-label={pendingCreations.length === 1 ? 'Скрыть напоминание' : `Скрыть напоминание ${index + 1}`}
                    onClick={() => {
                      setPendingDocumentCreation(creationScope, requestId, false);
                      setRecoveryMessage(null);
                      refreshRecovery(revision => revision + 1);
                    }}>
                    Скрыть
                  </button>
                </li>
              ))}
            </ul>
            {recoveryMessage?.scope === creationScope && <p role="status">{recoveryMessage?.text}</p>}
          </div>
        )}

        <div className="mb-6 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              {t('contractsFrom') ?? 'С даты'}
              <SystemDateInput
                type="date"
                value={toDateInputValue(from)}
                onChange={(event) => setFrom(event.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              {t('contractsTo') ?? 'По дату'}
              <SystemDateInput
                type="date"
                value={toDateInputValue(to)}
                onChange={(event) => setTo(event.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              />
            </label>
            {initialFilters?.dateBasis && <label className="flex flex-col gap-1 text-sm text-slate-700">
              Отбор по дате
              <select value={dateBasis ?? ''} onChange={event => {
                const value = event.target.value;
                changeDateBasis(value === 'signed' || value === 'terminated' ? value : undefined);
              }} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
                <option value="">Дата договора</option>
                <option value="signed">Дата подписания</option>
                <option value="terminated">Дата расторжения</option>
              </select>
            </label>}
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              Роль контрагента
              <SystemSelect value={counterpartyRole ?? ''} className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                onChange={event => {
                  const role = event.target.value;
                  setCounterpartyRole(role === 'Client' || role === 'Supplier' || role === 'Unspecified' ? role : undefined);
                }}>
                <option value="">Все роли</option>
                <option value="Client">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Client}</option>
                <option value="Supplier">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Supplier}</option>
                <option value="Unspecified">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Unspecified}</option>
              </SystemSelect>
            </label>
            {canViewLinkedClients ? (
              <LookupSelect
                label={t('contractsClientFilter') ?? t('client') ?? 'Клиент'}
                value={clientFilter === 'all' ? '' : clientFilter}
                options={clientOptions}
                onChange={(value) => setClientFilter(value || 'all')}
                placeholder={t('allClients') ?? 'Все клиенты'}
                title="Выбор клиента"
                dictionaryLabel="Открыть справочник"
                searchPlaceholder="Поиск по ФИО, компании, телефону или email"
                emptyOptionLabel={t('allClients') ?? 'Все клиенты'}
                emptyOptionDescription="Показать договоры всех клиентов"
                buttonClassName="border-gray-300 text-slate-700 focus:border-blue-500"
                noOptionsText="Клиенты не найдены"
              />
            ) : null}
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              Статус
              <SystemSelect
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value === 'all' ? 'all' : (event.target.value as ContractStatus))}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              >
                <option value="all">Все статусы</option>
                {statusFilter !== 'all' && !contractStatusCodes.includes(statusFilter) && (
                  <option value={statusFilter}>{contractStatusLabels[statusFilter]}</option>
                )}
                {contractStatusCodes.map((status) => (
                  <option key={status} value={status}>
                    {contractStatusLabels[status]}
                  </option>
                ))}
              </SystemSelect>
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-700">
              {t('search') ?? 'Поиск'}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm text-slate-700 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  placeholder={t('contractsSearchPlaceholder') ?? 'Поиск по номеру, названию, описанию или клиенту'}
                />
              </div>
            </label>
          </div>
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-600 transition-colors hover:bg-gray-50"
            >
              <RotateCcw className="h-4 w-4" />
              {t('paymentsFiltersReset') ?? 'Сбросить фильтры'}
            </button>
          </div>
        </div>

        {settingsOpen ? (
          <div className="mb-6">
            <TableColumnSettings
              columns={CONTRACT_COLUMNS.map((column) => ({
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

        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table
              className="w-full min-w-[1180px] table-fixed"
              style={{ width: getTableWidth(dateBasis ? 300 : 120, 1180), minWidth: '100%' }}
            >
              <colgroup>
                {dateBasis && <col style={{ width: 180 }} />}
                {visibleColumnsOrdered.map(({ key }) => (
                  <col key={key} style={{ width: getColumnWidth(key) }} />
                ))}
                <col style={{ width: 120 }} />
              </colgroup>
              <thead className="border-b border-slate-200 bg-slate-50">
                <tr>
                  {dateBasis && <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-700"
                    aria-sort={sortState.key === 'activityDate' ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                    <button type="button" className="inline-flex items-center gap-2 text-left hover:text-blue-700"
                      onClick={() => handleSort('activityDate')}>{activityLabel}{renderSortIcon('activityDate')}</button>
                  </th>}
                  {visibleColumnsOrdered.map((column) => (
                    <th
                      key={column.key}
                      style={{ width: getColumnWidth(column.key) }}
                      className={`relative px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider ${
                        draggingColumn === column.key ? 'bg-blue-50 text-blue-700' : 'text-slate-700'
                      }`}
                      onDragOver={handleColumnDragOver}
                      onDrop={(event) => handleColumnDrop(column.key, event)}
                    >
                      <button
                        type="button"
                        draggable
                        onDragStart={(event) => handleColumnDragStart(column.key, event)}
                        onDragEnd={handleColumnDragEnd}
                        className="absolute left-2 top-1/2 z-10 inline-flex -translate-y-1/2 cursor-grab rounded p-1 text-slate-400 active:cursor-grabbing"
                        title="Перетащите, чтобы изменить порядок"
                        aria-label={`Перетащите колонку ${CONTRACT_COLUMN_LABELS[column.key]}, чтобы изменить порядок`}
                      >
                        <GripVertical className="h-4 w-4" />
                      </button>
                      <div className="flex items-center justify-between gap-2">
                        {column.sortKey ? (
                          <button
                            type="button"
                            onClick={() => handleSort(column.sortKey)}
                            className="inline-flex min-w-0 items-center gap-2 text-left transition-colors hover:text-blue-700"
                          >
                            <div
                              className="inline-flex min-w-0 items-center gap-2 pl-8"
                              draggable
                              onDragStart={(event) => handleColumnDragStart(column.key, event)}
                              onDragEnd={handleColumnDragEnd}
                              title="Перетащите, чтобы изменить порядок"
                            >
                              <span className="truncate">{CONTRACT_COLUMN_LABELS[column.key]}</span>
                            </div>
                            {renderSortIcon(column.sortKey)}
                          </button>
                        ) : (
                          <div
                            className="inline-flex min-w-0 items-center gap-2 pl-8"
                            draggable
                            onDragStart={(event) => handleColumnDragStart(column.key, event)}
                            onDragEnd={handleColumnDragEnd}
                            title="Перетащите, чтобы изменить порядок"
                          >
                            <span className="truncate">{CONTRACT_COLUMN_LABELS[column.key]}</span>
                          </div>
                        )}
                      </div>
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${CONTRACT_COLUMN_LABELS[column.key]}`}
                        className="absolute right-0 top-0 z-10 h-full w-3 cursor-col-resize"
                        onMouseDown={(event) => handleResizeStart(column.key, event)}
                        onDragStart={(event) => event.preventDefault()}
                      />
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-slate-700">
                    {t('actions') ?? 'Действия'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading || pageIsOutOfRange ? (
                  <tr>
                    <td colSpan={visibleColumnsOrdered.length + (dateBasis ? 2 : 1)} className="px-4 py-12 text-center text-slate-500">
                      <div className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {t('loading') ?? 'Загрузка...'}
                      </div>
                    </td>
                  </tr>
                ) : error ? (
                  <tr>
                    <td colSpan={visibleColumnsOrdered.length + (dateBasis ? 2 : 1)} className="px-4 py-12 text-center text-rose-600">
                      {error}
                    </td>
                  </tr>
                ) : contracts.length === 0 ? (
                  <tr>
                    <td colSpan={visibleColumnsOrdered.length + (dateBasis ? 2 : 1)} className="px-4 py-12 text-center text-slate-500">
                      {t('contractsEmptyTitle') ?? 'Договоры отсутствуют'}
                    </td>
                  </tr>
                ) : (
                  contracts.map((contract) => (
                    <tr
                      key={contract.id}
                      className="cursor-pointer transition-colors hover:bg-slate-50"
                      onClick={() => openContract(contract.id)}
                    >
                      {dateBasis && <td className="whitespace-nowrap px-4 py-4 align-top text-sm tabular-nums text-slate-700">
                        {dateBasis === 'signed'
                          ? (contract.concludedAt && formatDateInTimeZone(contract.concludedAt, timeZone)) || '—'
                          : formatDate(contract.terminationDate)}
                      </td>}
                      {visibleColumnsOrdered.map((column) => (
                        <td
                          key={column.key}
                          style={{ width: getColumnWidth(column.key) }}
                          className="max-w-0 overflow-hidden px-4 py-4 align-top text-sm text-slate-700"
                        >
                          {renderCell(contract, column.key)}
                        </td>
                      ))}
                      <td className="px-4 py-4">
                        <div className="flex items-center justify-end gap-2">
                          {permissions.canEdit ? (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                openContract(contract.id);
                              }}
                              className="rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                              title={t('edit') ?? 'Редактировать'}
                              aria-label={t('edit') ?? 'Редактировать'}
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          ) : null}
                          {permissions.canDelete ? (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handleDelete(contract);
                              }}
                              className="rounded-lg p-2 text-rose-600 transition-colors hover:bg-rose-50 hover:text-rose-700"
                              title={t('delete') ?? 'Удалить'}
                              aria-label={t('delete') ?? 'Удалить'}
                            >
                              {deletingId === contract.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4" />
                              )}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <TablePagination
            page={currentPage}
            totalPages={totalPages}
            totalItems={pagination.total || 0}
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

        <StatusChangeModal<ContractStatus>
          open={statusChangeContract !== null}
          title="Смена статуса договора"
          subject={statusChangeSubject}
          currentLabel={contractStatusLabels[statusChangeCurrentValue]}
          currentValue={statusChangeCurrentValue}
          value={statusChangeValue}
          options={contractStatusOptions}
          onChange={(value) => {
            setStatusChangeValue(value);
            if (statusChangeError) {
              setStatusChangeError(null);
            }
          }}
          reason={statusChangeReason}
          reasonRequired={!openTerminationContract && Boolean(user?.requiresFinancialActionReason)}
          onReasonChange={openTerminationContract ? undefined : (value) => {
            setStatusChangeReason(value);
            if (statusChangeError) {
              setStatusChangeError(null);
            }
          }}
          consequences={statusChangeConsequences}
          onCancel={closeContractStatusChange}
          onConfirm={openTerminationContract ? () => {
            if (!permissions.canEdit || !statusChangeContract || !onOpenContract) return;
            closeContractStatusChange();
            openContract(statusChangeContract.id);
          } : submitContractStatusChange}
          confirmLabel={openTerminationContract ? 'Открыть карточку договора' : `Изменить статус договора на «${statusChangeTargetLabel}»`}
          error={statusChangeError}
          loading={statusChangeSubmitting}
        />
      </div>
    </div>
  );
}
