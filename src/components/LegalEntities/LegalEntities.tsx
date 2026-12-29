import { SystemSelect } from '../ui/SystemSelect';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { awaitOwnedUiResult, StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Edit,
  Eye,
  Factory,
  GripVertical,
  LayoutGrid,
  List,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
} from 'lucide-react';
import { useTranslation } from '../../hooks/useTranslation';
import { useAuth } from '../../contexts/AuthContext';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import { TableColumnSettings } from '../ui/TableColumnSettings';
import { TablePagination } from '../ui/TablePagination';
import { apiService } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import type { LegalEntityDetail, LegalEntityInput, LegalEntitySummary, PaymentKind, RelatedDocumentLink } from '../../types';
import { LegalEntityModal } from './LegalEntityModal';

const PAGE_SIZE_OPTIONS = [12, 24, 48];

const LEGAL_ENTITY_COLUMNS = [
  { key: 'shortName', label: 'Название', defaultVisible: true, defaultWidth: 220 },
  { key: 'requisites', label: 'Реквизиты', defaultVisible: true, defaultWidth: 220 },
  { key: 'director', label: 'Директор', defaultVisible: false, defaultWidth: 180 },
  { key: 'contacts', label: 'Контакты', defaultVisible: true, defaultWidth: 220 },
  { key: 'address', label: 'Адрес', defaultVisible: false, defaultWidth: 280 },
  { key: 'clients', label: 'Клиенты', defaultVisible: true, defaultWidth: 180 },
  { key: 'cases', label: 'Дела', defaultVisible: true, defaultWidth: 100 },
  { key: 'contracts', label: 'Договоры', defaultVisible: true, defaultWidth: 120 },
  { key: 'invoices', label: 'Счета', defaultVisible: true, defaultWidth: 100 },
  { key: 'acts', label: 'Акты', defaultVisible: true, defaultWidth: 100 },
  { key: 'payments', label: 'Платежи', defaultVisible: true, defaultWidth: 120 },
  { key: 'createdAt', label: 'Создано', defaultVisible: false, defaultWidth: 140 },
] as const;

type LegalEntityColumnKey = (typeof LEGAL_ENTITY_COLUMNS)[number]['key'];

interface LegalEntitiesProps {
  initialLegalEntityId?: number | null;
  onInitialLegalEntityHandled?: () => void;
  detailOnly?: boolean;
  onDetailClose?: () => void;
  onOpenCase?: (caseId: number, clientId?: number | null, legalEntityId?: number | null) => void;
  onOpenContract?: (contractId: number) => void;
  onOpenInvoice?: (invoiceId: number, type?: PaymentKind) => void;
  onOpenAct?: (actId: number) => void;
  onOpenPayment?: (paymentId: number, type?: PaymentKind) => void;
}

const LEGAL_ENTITY_COLUMN_LABELS: Record<LegalEntityColumnKey, string> = LEGAL_ENTITY_COLUMNS.reduce(
  (acc, column) => ({ ...acc, [column.key]: column.label }),
  {} as Record<LegalEntityColumnKey, string>,
);

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlight(text: string | null | undefined, query: string) {
  if (!text) return null;
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return text;

  const regex = new RegExp(`(${escapeRegExp(normalizedQuery)})`, 'gi');
  const parts = text.split(regex);

  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <mark key={`${part}-${index}`} className="rounded bg-yellow-200 px-1">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('ru-RU');
}

function normalizeRelatedPaymentKind(value?: string | null): PaymentKind | undefined {
  return value === 'Income' || value === 'Expense' ? value : undefined;
}

export function LegalEntities({
  initialLegalEntityId = null,
  onInitialLegalEntityHandled,
  detailOnly = false,
  onDetailClose,
  onOpenCase,
  onOpenContract,
  onOpenInvoice,
  onOpenAct,
  onOpenPayment,
}: LegalEntitiesProps = {}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const deleteSession = captureAuthSessionIdentity();
  const toast = useToast();
  const permissions = useRolePermissions(user?.role?.id);
  const legalPermissions = permissions.legalEntities;
  const { confirm } = useDialog();

  const [items, setItems] = useState<LegalEntitySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailPageOpen, setDetailPageOpen] = useState(false);
  const [editing, setEditing] = useState<LegalEntityDetail | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [readOnlyMode, setReadOnlyMode] = useState(false);
  const detailSecurityScope = JSON.stringify([
    user?.id, user?.role?.id, legalPermissions.canView, legalPermissions.canCreate, legalPermissions.canEdit,
    legalPermissions.viewScope, deleteSession,
  ]);
  const { capture: captureDetailOwner, isCurrent: isCurrentDetailOwner, invalidate: invalidateDetailOwner } = useAsyncOperationOwner(JSON.stringify([detailSecurityScope, initialLegalEntityId, detailOnly]));
  const detailOwnerAtRender = captureDetailOwner();
  const currentDetailTarget = useRef(editing?.id);
  currentDetailTarget.current = editing?.id;
  const previousDetailSecurityScope = useRef(detailSecurityScope);
  useEffect(() => {
    if (previousDetailSecurityScope.current === detailSecurityScope) return;
    previousDetailSecurityScope.current = detailSecurityScope;
    invalidateDetailOwner();
    setEditing(null); setDetailPageOpen(false); setModalBusy(false); setReadOnlyMode(false);
    setItems([]); setTotal(0); setError(null);
  }, [detailSecurityScope, invalidateDetailOwner]);

  const debouncedSearch = useDebouncedValue(search, 300);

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
    resetTableSettings,
  } = usePersistedTableSettings<LegalEntityColumnKey>({
    enabled: !detailOnly && legalPermissions.canView,
    storageKey: 'pp.legal_entities_table_settings.v1',
    settingsKey: 'legal_entities_table_settings',
    columns: LEGAL_ENTITY_COLUMNS.map((column) => ({
      key: column.key,
      defaultVisible: column.defaultVisible,
      defaultWidth: column.defaultWidth,
    })),
    defaultPageSize: 12,
    minPageSize: 12,
    maxPageSize: 96,
    minColumnWidth: 140,
  });
  const legalEntitiesQueryScopeKey = `${debouncedSearch.trim()}\u001f${pageSize}`;
  const previousLegalEntitiesQueryScopeRef = useRef(legalEntitiesQueryScopeKey);

  const fetchLegalEntities = useCallback(
    async (targetPage = page, withLoading = true, signal?: AbortSignal) => {
      if (!legalPermissions.canView) return;
      const owner = captureDetailOwner();
      try {
        if (withLoading) setLoading(true);
        setError(null);

        const params = {
          search: debouncedSearch.trim() || undefined,
          page: targetPage,
          pageSize,
        };
        const response = signal
          ? await apiService.getLegalEntitiesPaged(params, { signal })
          : await apiService.getLegalEntitiesPaged(params);
        if (signal?.aborted || !isCurrentDetailOwner(owner)) return;

        if (targetPage > 1 && response.items.length === 0 && response.total > 0) {
          setPage(targetPage - 1);
          return;
        }

        setItems(response.items ?? []);
        setTotal(response.total ?? 0);
      } catch (err) {
        if (signal?.aborted || !isCurrentDetailOwner(owner)) return;
        const message = extractDisplayErrorMessage(err, 'Не удалось загрузить юридические лица');
        setItems([]);
        setTotal(0);
        setError(message);
        toast.error(message);
      } finally {
        if (withLoading && !signal?.aborted && isCurrentDetailOwner(owner)) setLoading(false);
      }
    },
    [debouncedSearch, page, pageSize, toast, captureDetailOwner, isCurrentDetailOwner, legalPermissions.canView],
  );

  useEffect(() => {
    if (!legalPermissions.canView || detailOnly || detailPageOpen || modalBusy) {
      return undefined;
    }
    if (page !== 1 && previousLegalEntitiesQueryScopeRef.current !== legalEntitiesQueryScopeKey) {
      return undefined;
    }
    previousLegalEntitiesQueryScopeRef.current = legalEntitiesQueryScopeKey;
    const controller = new AbortController();
    void fetchLegalEntities(page, true, controller.signal);

    return () => {
      controller.abort();
    };
  }, [legalPermissions.canView, detailOnly, detailPageOpen, modalBusy, fetchLegalEntities, legalEntitiesQueryScopeKey, page, detailSecurityScope]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, pageSize]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((total || 0) / (pageSize || 1))),
    [pageSize, total],
  );

  const canUseColumn = useCallback(
    (columnKey: LegalEntityColumnKey) => {
      if (columnKey === 'cases') return permissions.cases.canView;
      if (columnKey === 'contracts') return permissions.contracts.canView;
      if (columnKey === 'invoices') return permissions.accounts.canView;
      if (columnKey === 'acts') return permissions.acts.canView;
      if (columnKey === 'payments') return permissions.payments.canView;
      return true;
    },
    [
      permissions.accounts.canView,
      permissions.acts.canView,
      permissions.cases.canView,
      permissions.contracts.canView,
      permissions.payments.canView,
    ],
  );

  const availableColumns = useMemo(
    () => LEGAL_ENTITY_COLUMNS.filter((column) => canUseColumn(column.key)),
    [canUseColumn],
  );
  const allowedColumnOrder = useMemo(
    () => columnOrder.filter(canUseColumn),
    [canUseColumn, columnOrder],
  );
  const allowedOrderedVisibleColumns = useMemo(
    () => orderedVisibleColumns.filter(canUseColumn),
    [canUseColumn, orderedVisibleColumns],
  );
  const allowedVisibleColumns = useMemo(
    () => visibleColumns.filter(canUseColumn),
    [canUseColumn, visibleColumns],
  );

  const canCreate = legalPermissions.canCreate;
  const canEdit = legalPermissions.canEdit;
  const canDelete = legalPermissions.canDelete;
  const { capture: captureDeleteOwner, isCurrent: isCurrentDeleteOwner } = useAsyncOperationOwner(JSON.stringify([
    detailSecurityScope, user?.role?.name, canDelete, deleteSession, detailOwnerAtRender, initialLegalEntityId, detailOnly,
    detailPageOpen, editing?.id, readOnlyMode, modalBusy, search, page, pageSize, viewMode,
  ]));
  const deleteOwnerAtRender = captureDeleteOwner();
  const currentDeleteTarget = useRef(editing);
  currentDeleteTarget.current = editing;
  const deleteAttempt = useRef<{ isCurrent: () => boolean; cancel: () => void } | null>(null);
  useEffect(() => {
    const pending = deleteAttempt;
    return () => { const attempt = pending.current; if (attempt && !attempt.isCurrent()) attempt.cancel(); };
  }, [deleteOwnerAtRender]);
  const [deletePendingOwner, setDeletePendingOwner] = useState<number | null>(null);
  const deletePending = deletePendingOwner === deleteOwnerAtRender;

  const allowDetailEdit = editing ? !readOnlyMode && canEdit : false;
  const allowDetailDelete = editing ? !readOnlyMode && canDelete : false;

  const refreshAfterMutation = useCallback(
    async (remainingRows: number) => {
      const nextPage = remainingRows === 0 && page > 1 ? page - 1 : page;
      if (nextPage !== page) {
        setPage(nextPage);
      } else {
        await fetchLegalEntities(nextPage, false);
      }
    },
    [fetchLegalEntities, page],
  );

  const openDetailPage = useCallback(async (id: number, allowEditing: boolean) => {
    invalidateDetailOwner();
    const owner = captureDetailOwner();
    setEditing(null); setDetailPageOpen(false);
    try {
      setModalBusy(true);
      const detail = await apiService.getLegalEntity(id);
      if (!isCurrentDetailOwner(owner)) return;
      if (detail.id !== id) throw new Error('Сервер вернул другую карточку юридического лица. Повторите открытие.');
      setEditing(detail);
      setReadOnlyMode(!allowEditing);
      setDetailPageOpen(true);
    } catch (err) {
      if (!isCurrentDetailOwner(owner)) return;
      toast.error(
        extractDisplayErrorMessage(err, 'Не удалось загрузить данные юридического лица'),
      );
      if (detailOnly) {
        onDetailClose?.();
      }
    } finally {
      if (isCurrentDetailOwner(owner)) setModalBusy(false);
    }
  }, [detailOnly, onDetailClose, toast, captureDetailOwner, invalidateDetailOwner, isCurrentDetailOwner]);

  useEffect(() => {
    if (!initialLegalEntityId || !(initialLegalEntityId > 0) || !legalPermissions.canView) {
      return;
    }

    onInitialLegalEntityHandled?.();
    void openDetailPage(initialLegalEntityId, false);
  }, [initialLegalEntityId, onInitialLegalEntityHandled, openDetailPage, detailSecurityScope, legalPermissions.canView]);

  const handleCreate = () => {
    if (!canCreate) return;
    invalidateDetailOwner();
    setModalBusy(false);
    setEditing(null);
    setReadOnlyMode(false);
    setDetailPageOpen(true);
  };

  const handleSubmit = async (payload: LegalEntityInput) => {
    if (!isCurrentDetailOwner(detailOwnerAtRender) || currentDetailTarget.current !== editing?.id) throw new StaleUiOperationError();
    if (!detailPageOpen || readOnlyMode || !(editing ? canEdit : canCreate)) throw new Error('Нет разрешения на сохранение юридического лица.');
    const owner = detailOwnerAtRender;
    const targetId = editing?.id;
    const saved = await awaitOwnedUiResult(() => editing
      ? apiService.updateLegalEntity(editing.id, payload)
      : apiService.createLegalEntity(payload), () => isCurrentDetailOwner(owner));
    if (targetId !== undefined && saved.id !== targetId) throw new Error('Сервер вернул другую карточку юридического лица. Обновите страницу.');
    setEditing(saved);
    setReadOnlyMode(false);
    toast.success(editing ? 'Юр. лицо обновлено' : 'Юр. лицо создано');

    if (editing) {
      await fetchLegalEntities(page, false);
    } else if (page === 1) {
      await fetchLegalEntities(1, false);
    } else {
      setPage(1);
    }

    if (!isCurrentDetailOwner(owner)) throw new StaleUiOperationError();
    return saved;
  };

  const handleDeleteFromDetail =
    editing && allowDetailDelete
      ? async () => {
          const target = editing;
          const current = () => isCurrentDeleteOwner(deleteOwnerAtRender) && isCurrentDetailOwner(detailOwnerAtRender)
            && isAuthSessionIdentityCurrent(deleteSession) && currentDeleteTarget.current === target;
          if (!current() || !deleteSession.authenticated) throw new StaleUiOperationError();
          if (!detailPageOpen || !legalPermissions.canView || !canDelete || readOnlyMode) throw new Error('Нет разрешения на удаление юридического лица.');
          if (deleteAttempt.current?.isCurrent()) throw new Error('Удаление компании уже выполняется.');
          deleteAttempt.current?.cancel();
          const attempt = { isCurrent: current, cancel: () => undefined };
          deleteAttempt.current = attempt;
          setDeletePendingOwner(deleteOwnerAtRender);
          try {
            await awaitOwnedUiResult(() => apiService.deleteLegalEntity(target.id), current);
            toast.success('Юр. лицо удалено');
            if (!detailOnly && items.length <= 1 && page > 1) setPage(page - 1);
            // The owning form closes itself once; its close resumes the list effect.
          } finally {
            if (deleteAttempt.current === attempt) {
              deleteAttempt.current = null;
              if (isCurrentDetailOwner(detailOwnerAtRender) && isAuthSessionIdentityCurrent(deleteSession)) setDeletePendingOwner(null);
            }
          }
        }
      : undefined;

  const handleDeleteDirect = async (entity: LegalEntitySummary) => {
    const current = () => isCurrentDeleteOwner(deleteOwnerAtRender) && isCurrentDetailOwner(detailOwnerAtRender)
      && isAuthSessionIdentityCurrent(deleteSession);
    if (!current() || !deleteSession.authenticated || !legalPermissions.canView || !canDelete
      || detailPageOpen || modalBusy || deleteAttempt.current?.isCurrent()) return;
    deleteAttempt.current?.cancel();
    const controller = new AbortController();
    const attempt = { isCurrent: current, cancel: () => controller.abort() };
    deleteAttempt.current = attempt;
    setDeletePendingOwner(deleteOwnerAtRender);

    const linkedClientsNotice = entity.clientsCount > 0
      ? ` Карточки связанных клиентов (${entity.clientsCount}) сохранятся, связь с этой организацией будет снята.`
      : '';
    try {
      const approved = await awaitOwnedUiResult(() => confirm({
        signal: controller.signal,
        title: 'Подтверждение удаления',
        description: `Удалить юридическое лицо "${entity.shortName}"?${linkedClientsNotice}`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
      }), current);
      if (!approved) return;

      await awaitOwnedUiResult(() => apiService.deleteLegalEntity(entity.id), current);
      toast.success('Юр. лицо удалено');
      await refreshAfterMutation(Math.max(0, items.length - 1));
    } catch (err) {
      if (err instanceof StaleUiOperationError || !current()) return;
      toast.error(extractDisplayErrorMessage(err, 'Не удалось удалить юридическое лицо'));
    } finally {
      if (deleteAttempt.current === attempt) {
        deleteAttempt.current = null;
        controller.abort();
        if (isCurrentDetailOwner(detailOwnerAtRender) && isAuthSessionIdentityCurrent(deleteSession)) setDeletePendingOwner(null);
      }
    }
  };

  const renderRelatedLinks = (
    links: RelatedDocumentLink[] | undefined,
    totalCount: number,
    onOpen?: (link: RelatedDocumentLink) => void,
    canOpen?: (link: RelatedDocumentLink) => boolean,
  ) => {
    const items = links ?? [];
    if (items.length === 0) {
      return <span className="text-sm text-slate-700">{totalCount}</span>;
    }

    return (
      <div className="flex min-w-0 flex-col gap-1">
        {items.map((link) => {
          const label = link.label || `#${link.id}`;
          const title = [label, link.secondaryLabel].filter(Boolean).join(' · ');
          const clickable = onOpen && (canOpen?.(link) ?? true);
          return clickable ? (
            <button
              key={link.id}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onOpen(link);
              }}
              className="block max-w-full truncate text-left text-sm text-blue-600 hover:underline"
              title={title}
            >
              {label}
            </button>
          ) : (
            <span key={link.id} className="block max-w-full truncate text-sm text-slate-700" title={title}>
              {label}
            </span>
          );
        })}
        {totalCount > items.length ? (
          <span className="text-xs text-slate-400">+{totalCount - items.length}</span>
        ) : null}
      </div>
    );
  };

  const renderTableCell = (entity: LegalEntitySummary, columnKey: LegalEntityColumnKey) => {
    switch (columnKey) {
      case 'shortName':
        return (
          <div className="min-w-0">
            <div className="truncate font-medium text-slate-900">
              {highlight(entity.shortName, debouncedSearch)}
            </div>
            {entity.fullName ? (
              <div className="mt-1 text-xs text-slate-500">
                {highlight(entity.fullName, debouncedSearch)}
              </div>
            ) : null}
          </div>
        );
      case 'requisites':
        return (
          <div className="space-y-1 text-xs text-slate-600">
            {entity.inn ? <div>ИНН: {highlight(entity.inn, debouncedSearch)}</div> : null}
            {entity.kpp ? <div>КПП: {highlight(entity.kpp, debouncedSearch)}</div> : null}
            {entity.ogrn ? <div>ОГРН: {highlight(entity.ogrn, debouncedSearch)}</div> : null}
          </div>
        );
      case 'director':
        return <span className="text-slate-600">{entity.director || '—'}</span>;
      case 'contacts':
        return (
          <div className="space-y-1 text-xs text-slate-600">
            {entity.phone ? (
              <div className="flex items-center gap-1">
                <Phone className="h-3.5 w-3.5 text-slate-400" />
                <span>{entity.phone}</span>
              </div>
            ) : null}
            {entity.email ? (
              <div className="flex items-center gap-1">
                <Mail className="h-3.5 w-3.5 text-slate-400" />
                <span className="break-all">{entity.email}</span>
              </div>
            ) : null}
            {!entity.phone && !entity.email ? '—' : null}
          </div>
        );
      case 'address':
        return (
          <div className="text-sm text-slate-600">
            {entity.address ? highlight(entity.address, debouncedSearch) : '—'}
          </div>
        );
      case 'clients':
        return (
          <div className="space-y-1">
            <div className="text-sm font-medium text-slate-700">{entity.clientsCount}</div>
            {(entity.clients ?? []).length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {(entity.clients ?? []).slice(0, 3).map((client) => (
                  <span
                    key={client.id}
                    className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600"
                  >
                    {client.name}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        );
      case 'cases':
        return renderRelatedLinks(
          entity.relatedCases,
          entity.casesCount ?? 0,
          permissions.cases.canView && onOpenCase
            ? (link) => onOpenCase(link.id, link.clientId, entity.id)
            : undefined,
          (link) => Boolean(link.clientId),
        );
      case 'contracts':
        return renderRelatedLinks(
          entity.relatedContracts,
          entity.contractsCount ?? 0,
          permissions.contracts.canView && onOpenContract ? (link) => onOpenContract(link.id) : undefined,
        );
      case 'invoices':
        return renderRelatedLinks(
          entity.relatedInvoices,
          entity.invoicesCount ?? 0,
          permissions.accounts.canView && onOpenInvoice
            ? (link) => onOpenInvoice(link.id, normalizeRelatedPaymentKind(link.type))
            : undefined,
        );
      case 'acts':
        return renderRelatedLinks(
          entity.relatedActs,
          entity.actsCount ?? 0,
          permissions.acts.canView && onOpenAct ? (link) => onOpenAct(link.id) : undefined,
        );
      case 'payments':
        return renderRelatedLinks(
          entity.relatedPayments,
          entity.paymentsCount ?? 0,
          permissions.payments.canView && onOpenPayment
            ? (link) => onOpenPayment(link.id, normalizeRelatedPaymentKind(link.type))
            : undefined,
        );
      case 'createdAt':
        return <span className="text-sm text-slate-600">{formatDate(entity.createdAt)}</span>;
      default:
        return null;
    }
  };

  const closeDetailPage = () => {
    invalidateDetailOwner();
    setModalBusy(false);
    setDetailPageOpen(false);
    setEditing(null);
    setReadOnlyMode(false);
    onDetailClose?.();
  };

  if (!legalPermissions.canView) {
    return <div role="alert" className="p-3 lg:p-4">Нет разрешения на просмотр юридических лиц.</div>;
  }
  if (previousDetailSecurityScope.current !== detailSecurityScope) {
    return <div role="status" className="p-3 lg:p-4">Обновляем доступ к карточкам...</div>;
  }
  if (detailOnly && initialLegalEntityId && initialLegalEntityId > 0 && detailPageOpen && editing?.id !== initialLegalEntityId) {
    return <div role="status" className="p-3 lg:p-4">Загружаем другую карточку...</div>;
  }
  return (
    <div className={detailOnly ? 'p-3 lg:p-4' : 'p-6'}>
      {!detailOnly ? (
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">
            {t('legalEntitiesTitle') || 'Юридические лица'}
          </h1>
          <p className="text-sm text-gray-500">
            {t('legalEntitiesSubtitle') ||
              'Реестр юридических лиц с серверной пагинацией и единым табличным видом.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-xl border border-gray-200 p-1 shadow-sm">
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                viewMode === 'cards'
                  ? 'bg-blue-600 text-white shadow'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <LayoutGrid size={16} />
              {t('legalEntityViewCards') || 'Карточки'}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                viewMode === 'table'
                  ? 'bg-blue-600 text-white shadow'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <List size={16} />
              {t('legalEntityViewTable') || 'Таблица'}
            </button>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('legalEntitySearchPlaceholder') || 'Поиск по названию, ИНН, директору'}
              className="w-72 rounded-xl border border-gray-200 px-3 py-2 pl-9 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {viewMode === 'table' ? (
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
                settingsOpen
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
              Колонки
            </button>
          ) : null}

          <button
            type="button"
            onClick={handleCreate}
            disabled={!canCreate}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-300"
          >
            <Plus size={16} />
            {t('addLegalEntity') || 'Добавить юр. лицо'}
          </button>
        </div>
      </div>
      ) : null}

      {settingsOpen && viewMode === 'table' ? (
        <div className="mb-6">
          <TableColumnSettings
            columns={availableColumns.map((column) => ({
              key: column.key,
              label: column.label,
            }))}
            columnOrder={allowedColumnOrder}
            visibleColumns={allowedVisibleColumns}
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
                <span>Строк на странице</span>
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

      {error ? (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      ) : null}

      {(loading || modalBusy) && !detailPageOpen ? (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-700">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{t('loading') || 'Загрузка данных...'}</span>
        </div>
      ) : null}

      {detailPageOpen ? (
        <LegalEntityModal
          isOpen={detailPageOpen}
          onClose={closeDetailPage}
          onSubmit={handleSubmit}
          onDelete={handleDeleteFromDetail}
          deleteOwnerScope={JSON.stringify([detailSecurityScope, user?.role?.name, canDelete, detailOwnerAtRender])}
          initial={editing}
          suggest={(payload) => apiService.suggestLegalEntities(payload)}
          findById={(payload) => apiService.findLegalEntityById(payload)}
          allowEdit={editing ? allowDetailEdit : canCreate}
          onEdit={editing && readOnlyMode && canEdit ? () => {
            if (isCurrentDetailOwner(detailOwnerAtRender) && currentDetailTarget.current === editing.id) {
              setReadOnlyMode(false);
            }
          } : undefined}
          allowDelete={allowDetailDelete}
          canManageCompanyBranches={user?.role?.name?.toLowerCase() === 'admin'}
          canManageOwnCompanySettings={user?.role?.name?.toLowerCase() === 'admin'}
          canViewCases={permissions.cases.canView}
          canViewAccounts={permissions.accounts.canView}
          canCreateAccounts={permissions.accounts.canView && permissions.accounts.canCreate}
          canViewActs={permissions.acts.canView}
          canViewPayments={permissions.payments.canView}
          relatedRecordPermissions={permissions}
          onOpenInvoice={permissions.accounts.canView ? onOpenInvoice : undefined}
          mode="page"
          onBack={closeDetailPage}
        />
      ) : items.length === 0 && !loading ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center text-gray-500">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-gray-100">
            <Factory className="h-8 w-8 text-gray-400" />
          </div>
          <h3 className="mt-4 text-lg font-semibold text-gray-900">
            {t('legalEntitiesEmptyTitle') || 'Юридические лица не найдены'}
          </h3>
          <p className="mt-2 text-sm text-gray-500">
            {t('legalEntitiesEmptyDescription') ||
              'Измените параметры поиска или добавьте новое юридическое лицо.'}
          </p>
        </div>
      ) : viewMode === 'cards' ? (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {items.map((entity) => (
              <div
                key={entity.id}
                className="group rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:border-blue-400 hover:shadow-lg"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <button
                      type="button"
                      onClick={() => void openDetailPage(entity.id, false)}
                      className="text-left text-lg font-semibold text-gray-900 transition hover:text-blue-600"
                    >
                      {highlight(entity.shortName, debouncedSearch)}
                    </button>
                    {entity.fullName ? (
                      <p className="mt-1 text-sm text-gray-500">
                        {highlight(entity.fullName, debouncedSearch)}
                      </p>
                    ) : null}
                  </div>
                  <div className="rounded-full bg-blue-50 p-3 text-blue-500">
                    <Building2 size={18} />
                  </div>
                </div>

                <div className="mt-4 space-y-2 text-sm text-gray-600">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {entity.inn ? <span>ИНН: {highlight(entity.inn, debouncedSearch)}</span> : null}
                    {entity.kpp ? <span>КПП: {highlight(entity.kpp, debouncedSearch)}</span> : null}
                    {entity.ogrn ? <span>ОГРН: {highlight(entity.ogrn, debouncedSearch)}</span> : null}
                  </div>
                  {entity.address ? (
                    <div className="flex items-center gap-2">
                      <MapPin size={14} className="text-gray-400" />
                      <span>{highlight(entity.address, debouncedSearch)}</span>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-3 text-xs text-gray-500">
                    {entity.phone ? (
                      <span className="flex items-center gap-1">
                        <Phone size={12} /> {entity.phone}
                      </span>
                    ) : null}
                    {entity.email ? (
                      <span className="flex items-center gap-1">
                        <Mail size={12} /> {entity.email}
                      </span>
                    ) : null}
                    {entity.director ? <span>Директор: {entity.director}</span> : null}
                  </div>
                </div>

                <div className="mt-4 rounded-xl bg-gray-50 p-3 text-sm">
                  <div className="flex items-center justify-between text-gray-600">
                    <div className="flex items-center gap-2 font-medium text-gray-700">
                      <Users size={16} className="text-blue-500" />
                      Клиенты: {entity.clientsCount}
                    </div>
                    <button
                      type="button"
                      onClick={() => void openDetailPage(entity.id, false)}
                      className="rounded-md p-1 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                    >
                      <Eye size={14} />
                    </button>
                  </div>
                  {(entity.clients ?? []).length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1 text-xs text-gray-500">
                      {(entity.clients ?? []).slice(0, 4).map((client) => (
                        <span key={client.id} className="rounded-full bg-white px-2 py-0.5 shadow">
                          {client.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="mt-4 flex items-center justify-between text-xs text-gray-400">
                  <span>Создано: {formatDate(entity.createdAt)}</span>
                  {entity.updatedAt ? <span>Обновлено: {formatDate(entity.updatedAt)}</span> : null}
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-gray-100 pt-3 text-sm">
                  <button
                    type="button"
                    onClick={() => void openDetailPage(entity.id, false)}
                    className="inline-flex items-center rounded-lg border border-gray-200 p-2 text-gray-600 hover:border-blue-400 hover:text-blue-600"
                  >
                    <Eye size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void openDetailPage(entity.id, true)}
                    disabled={!canEdit}
                    className="inline-flex items-center rounded-lg border border-blue-200 bg-blue-50 p-2 text-blue-600 hover:border-blue-400 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                  >
                    <Edit size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteDirect(entity)}
                    disabled={!canDelete || deletePending}
                    aria-label={`Удалить ${entity.shortName}`}
                    className="ml-auto inline-flex items-center rounded-lg border border-red-200 bg-red-50 p-2 text-red-600 hover:border-red-300 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-300"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 rounded-xl border border-slate-200 bg-white shadow-sm">
            <TablePagination
              page={page}
              totalPages={totalPages}
              totalItems={total}
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              onPageChange={setPage}
              onPageSizeChange={(size) => setPageSize(size)}
              recordsLabel="Найдено организаций"
            />
          </div>
        </>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table
              className="w-full min-w-[1180px] table-fixed"
              style={{
                width: Math.max(
                  1180,
                  allowedOrderedVisibleColumns.reduce((sum, columnKey) => sum + getColumnWidth(columnKey), 160),
                ),
                minWidth: '100%',
              }}
            >
              <colgroup>
                {allowedOrderedVisibleColumns.map((columnKey) => (
                  <col key={columnKey} style={{ width: getColumnWidth(columnKey) }} />
                ))}
                <col style={{ width: 160 }} />
              </colgroup>
              <thead className="border-b border-gray-200 bg-gray-50">
                <tr>
                  {allowedOrderedVisibleColumns.map((columnKey) => (
                    <th
                      key={columnKey}
                      style={{ width: getColumnWidth(columnKey) }}
                      className={`relative px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider ${
                        draggingColumn === columnKey ? 'bg-blue-50 text-blue-700' : 'text-gray-600'
                      }`}
                      onDragOver={handleColumnDragOver}
                      onDrop={(event) => handleColumnDrop(columnKey, event)}
                    >
                      <div
                        className="inline-flex min-w-0 select-none items-center gap-2 cursor-grab active:cursor-grabbing"
                        draggable
                        onDragStart={(event) => handleColumnDragStart(columnKey, event)}
                        onDragEnd={handleColumnDragEnd}
                        title="Перетащите, чтобы изменить порядок"
                      >
                        <GripVertical className="h-4 w-4 text-slate-400" />
                        <span className="truncate">{LEGAL_ENTITY_COLUMN_LABELS[columnKey]}</span>
                      </div>
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${LEGAL_ENTITY_COLUMN_LABELS[columnKey]}`}
                        className="absolute right-0 top-0 z-10 h-full w-3 cursor-col-resize"
                        onMouseDown={(event) => handleResizeStart(columnKey, event)}
                        onDragStart={(event) => event.preventDefault()}
                      />
                    </th>
                  ))}
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-600">
                    Действия
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 text-sm text-gray-700">
                {items.map((entity) => (
                  <tr key={entity.id} className="hover:bg-gray-50">
                    {allowedOrderedVisibleColumns.map((columnKey) => (
                      <td
                        key={columnKey}
                        style={{ width: getColumnWidth(columnKey) }}
                        className="max-w-0 overflow-hidden px-4 py-4 align-top"
                      >
                        {renderTableCell(entity, columnKey)}
                      </td>
                    ))}
                    <td className="px-4 py-4">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void openDetailPage(entity.id, false)}
                          className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs text-gray-600 hover:border-blue-400 hover:text-blue-600"
                        >
                          <Eye size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void openDetailPage(entity.id, true)}
                          disabled={!canEdit}
                          className="rounded-lg border border-blue-200 px-3 py-1.5 text-xs text-blue-600 hover:border-blue-400 disabled:cursor-not-allowed disabled:border-gray-200 disabled:text-gray-300"
                        >
                          <Edit size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDirect(entity)}
                          disabled={!canDelete || deletePending}
                          aria-label={`Удалить ${entity.shortName}`}
                          className="rounded-lg border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:border-red-300 disabled:cursor-not-allowed disabled:border-gray-200 disabled:text-gray-300"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <TablePagination
            page={page}
            totalPages={totalPages}
            totalItems={total}
            pageSize={pageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageChange={setPage}
            onPageSizeChange={(size) => setPageSize(size)}
            recordsLabel="Найдено организаций"
          />
        </div>
      )}
    </div>
  );
}
