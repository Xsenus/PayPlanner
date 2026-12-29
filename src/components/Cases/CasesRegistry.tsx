import { buildCaseUpdatePayload } from '../../utils/caseEditPayload';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Archive, ArrowUpDown, Bookmark, Briefcase, ClipboardPlus, Download, Loader2, LockKeyhole, Pencil, Plus, Printer, RefreshCw, Search, Settings2, ShieldAlert, Trash2, UserRound, WalletCards } from 'lucide-react';

import { useAuth } from '../../contexts/AuthContext';
import { ApiHttpFailure, apiService } from '../../services/api';
import { captureAuthSessionIdentity } from '../../services/authService';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { useDialog } from '../../hooks/useDialog';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { awaitOwnedUiResult, StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import type { ActResponsible, ClientCase, ClientCaseAccessRequest } from '../../types';
import { buildCaseTaskPayload } from '../../utils/caseTaskPayload';
import { useCaseTaskCreation } from './useCaseTaskCreation';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { CaseModal } from '../Clients/CaseModal';
import { CounterpartyPickerModal, type CounterpartyKind, type CounterpartySelection } from '../ui/CounterpartyPickerModal';
import { TableColumnSettings } from '../ui/TableColumnSettings';

type SortKey =
  | 'createdAt'
  | 'updatedAt'
  | 'caseNumber'
  | 'title'
  | 'client'
  | 'caseType'
  | 'stage'
  | 'status'
  | 'responsible'
  | 'startDate'
  | 'dueDate'
  | 'feeAmount'
  | 'incomeTotal'
  | 'incomePaid'
  | 'incomeOutstanding'
  | 'priority'
  | 'court'
  | 'courtCaseNumber'
  | 'contractNumber'
  | 'nextHearingAt'
  | 'lastViewedAt';

type SortDir = 'asc' | 'desc';
type CaseScope = 'all' | 'active' | 'mine' | 'control' | 'archive';
type CaseActivityFilter = 'all' | 'active' | 'inactive';
type RegistryResult = { version: number; items: ClientCase[]; total: number; statusCounts?: Record<string, number> };
const EMPTY_ROWS: ClientCase[] = [];
const EMPTY_SELECTION: number[] = [];
const EMPTY_CASE_TEXT_FILTERS = {
  caseNumber: '',
  caseTitle: '',
  clientName: '',
  courtName: '',
  courtCaseNumber: '',
  contractNumber: '',
};
type CaseRegistryTextFilters = typeof EMPTY_CASE_TEXT_FILTERS;
const CASE_TEXT_FILTER_FIELDS = [
  { key: 'caseNumber', label: 'По внутреннему номеру', maxLength: 64 },
  { key: 'caseTitle', label: 'По названию дела', maxLength: 256 },
  { key: 'clientName', label: 'По клиенту или юрлицу', maxLength: 256 },
  { key: 'courtName', label: 'По названию суда', maxLength: 200 },
  { key: 'courtCaseNumber', label: 'По номеру дела в суде', maxLength: 100 },
  { key: 'contractNumber', label: 'По номеру договора', maxLength: 160 },
] as const satisfies ReadonlyArray<{ key: keyof CaseRegistryTextFilters; label: string; maxLength: number }>;

const EMPTY_PAYMENT_RANGES = { minIncomeTotal: '', maxIncomeTotal: '', minPaid: '', maxPaid: '', minDebt: '', maxDebt: '' };
type CaseRegistryPaymentRanges = typeof EMPTY_PAYMENT_RANGES;
const PAYMENT_FILTER_FIELDS = [
  { key: 'minIncomeTotal', label: 'Счета от' },
  { key: 'maxIncomeTotal', label: 'Счета до' },
  { key: 'minPaid', label: 'Оплачено от' },
  { key: 'maxPaid', label: 'Оплачено до' },
  { key: 'minDebt', label: 'Долг от' },
  { key: 'maxDebt', label: 'Долг до' },
] as const satisfies ReadonlyArray<{ key: keyof CaseRegistryPaymentRanges; label: string }>;

function parseRegistryAmount(value: string) {
  const amount = Number(value);
  return value.trim() && Number.isFinite(amount) ? amount : undefined;
}

type CaseRegistryViewState = {
  search: string;
  status: string;
  caseScope: CaseScope;
  activityFilter: CaseActivityFilter;
  caseType: string;
  stage?: string;
  responsibleUserId?: string;
  responsibleUserIds?: number[];
  priority: string;
  from: string;
  to: string;
  dueFrom?: string;
  dueTo?: string;
  createdFrom?: string;
  createdTo?: string;
  updatedFrom?: string;
  updatedTo?: string;
  textFilters?: Partial<CaseRegistryTextFilters>;
  hearingFrom?: string;
  hearingTo?: string;
  minFee: string;
  maxFee: string;
  paymentRanges?: Partial<CaseRegistryPaymentRanges>;
  sortBy: SortKey;
  sortDir: SortDir;
  page?: number;
  pageSize: number;
};
type CaseRegistrySavedView = {
  id: string;
  name: string;
  filters: CaseRegistryViewState;
  updatedAt: string;
};
type CaseContextMenuState = {
  item: ClientCase;
  x: number;
  y: number;
};
type CaseColumnKey =
  | 'caseNumber'
  | 'title'
  | 'client'
  | 'responsible'
  | 'status'
  | 'caseType'
  | 'stage'
  | 'createdAt'
  | 'updatedAt'
  | 'startDate'
  | 'dueDate'
  | 'lastViewedAt'
  | 'feeAmount'
  | 'priority'
  | 'court'
  | 'courtCaseNumber'
  | 'contractNumber'
  | 'nextHearingAt'
  | 'incomeTotal'
  | 'overdueTaskCount'
  | 'progress'
  | 'activity'
  | 'incomePaid'
  | 'incomeOutstanding'
  | 'actions';

interface CasesRegistryProps {
  onOpenCase?: (caseId: number) => void;
  onOpenClient?: (clientId: number, caseId?: number) => void;
  onOpenLegalEntity?: (legalEntityId: number, caseId?: number) => void;
  onOpenCaseFinance?: (caseItem: ClientCase) => void;
  allowCreate?: boolean;
}

const STATUS_OPTIONS = [
  { value: '', label: 'Все статусы' },
  { value: 'Open', label: 'В работе' },
  { value: 'OnHold', label: 'Приостановлено' },
  { value: 'Closed', label: 'Закрыто' },
  { value: 'Lost', label: 'Проиграно' },
];

const CASE_STATUS_CHART_COLORS: Record<string, string> = {
  Open: 'bg-blue-500',
  OnHold: 'bg-amber-500',
  Closed: 'bg-emerald-500',
  Lost: 'bg-rose-500',
};

const PRIORITY_OPTIONS = [
  { value: '', label: 'Любой приоритет' },
  { value: 'low', label: 'Низкий' },
  { value: 'normal', label: 'Обычный' },
  { value: 'high', label: 'Высокий' },
  { value: 'urgent', label: 'Критический' },
];

const CASE_SCOPE_OPTIONS: Array<{ value: CaseScope; label: string }> = [
  { value: 'all', label: 'Все' },
  { value: 'active', label: 'Активные' },
  { value: 'mine', label: 'Мои' },
  { value: 'control', label: 'На контроле' },
  { value: 'archive', label: 'Архив' },
];
const CASE_ACTIVITY_FILTER_OPTIONS: Array<{ value: CaseActivityFilter; label: string }> = [
  { value: 'all', label: 'Любая активность' },
  { value: 'active', label: 'Есть движение или контроль не нужен' },
  { value: 'inactive', label: 'Без движения по сроку' },
];
const MAX_REGISTRY_VIEWS = 20;
const VIEW_READ_ERROR = 'Не удалось прочитать сохранённые представления. Проверьте доступ к хранилищу браузера.';
const VIEW_WRITE_ERROR = 'Не удалось записать изменения представлений. Проверьте доступ к хранилищу браузера.';
const VIEW_CONFLICT = 'Представление изменено в другой вкладке. Выберите его заново.';
const MAX_REGISTRY_RESPONSIBLES = 500;
const MAX_REGISTRY_SELECTED_CASES = 500;
const REGISTRY_READ_TIMEOUT_MS = 30_000;
const REGISTRY_BULK_UPDATE_TIMEOUT_MS = 30_000;
const REGISTRY_BULK_REFRESH_MESSAGE = 'Не удалось подтвердить результат массового изменения. Обновите список дел перед повторной попыткой.';
const REGISTRY_EXPORT_TIMEOUT_MS = 120_000;
const CASE_REGISTRY_EXPORT_FORMATS = [
  { extension: 'csv', label: 'CSV', method: 'exportCasesRegistryCsv' },
  { extension: 'xls', label: 'Excel', method: 'exportCasesRegistryExcel' },
  { extension: 'pdf', label: 'PDF', method: 'exportCasesRegistryPdf' },
] as const;
type CaseRegistryExportFormat = (typeof CASE_REGISTRY_EXPORT_FORMATS)[number];

const CASE_COLUMN_CONFIGS: Array<{
  key: CaseColumnKey;
  label: string;
  sortKey?: SortKey;
  defaultWidth: number;
  defaultVisible?: boolean;
}> = [
  { key: 'caseNumber', label: '№ дела', sortKey: 'caseNumber', defaultWidth: 120 },
  { key: 'title', label: 'Название', sortKey: 'title', defaultWidth: 260 },
  { key: 'client', label: 'Клиент', sortKey: 'client', defaultWidth: 220 },
  { key: 'responsible', label: 'Ответственный', sortKey: 'responsible', defaultWidth: 220 },
  { key: 'status', label: 'Статус', sortKey: 'status', defaultWidth: 130 },
  { key: 'caseType', label: 'Тип', sortKey: 'caseType', defaultWidth: 160 },
  { key: 'stage', label: 'Этап', sortKey: 'stage', defaultWidth: 190 },
  { key: 'createdAt', label: 'Создано', sortKey: 'createdAt', defaultWidth: 130 },
  { key: 'updatedAt', label: 'Обновлено', sortKey: 'updatedAt', defaultWidth: 160, defaultVisible: false },
  { key: 'startDate', label: 'Начало', sortKey: 'startDate', defaultWidth: 130 },
  { key: 'dueDate', label: 'Срок', sortKey: 'dueDate', defaultWidth: 130 },
  { key: 'lastViewedAt', label: 'Просмотр ответственным', sortKey: 'lastViewedAt', defaultWidth: 210 },
  { key: 'feeAmount', label: 'Гонорар', sortKey: 'feeAmount', defaultWidth: 140 },
  { key: 'priority', label: 'Приоритет', sortKey: 'priority', defaultWidth: 140 },
  { key: 'court', label: 'Суд', sortKey: 'court', defaultWidth: 240 },
  { key: 'courtCaseNumber', label: '№ в суде', sortKey: 'courtCaseNumber', defaultWidth: 160, defaultVisible: false },
  { key: 'contractNumber', label: 'Договоры', sortKey: 'contractNumber', defaultWidth: 180, defaultVisible: false },
  { key: 'nextHearingAt', label: 'Заседание', sortKey: 'nextHearingAt', defaultWidth: 140 },
  { key: 'incomeTotal', label: 'Счета', sortKey: 'incomeTotal', defaultWidth: 130 },
  { key: 'overdueTaskCount', label: 'Просрочено', defaultWidth: 130 },
  { key: 'progress', label: 'Прогресс', defaultWidth: 140 },
  { key: 'activity', label: 'Автоконтроль', defaultWidth: 260 },
  { key: 'incomePaid', label: 'Оплачено', sortKey: 'incomePaid', defaultWidth: 130 },
  { key: 'incomeOutstanding', label: 'Долг', sortKey: 'incomeOutstanding', defaultWidth: 130 },
  { key: 'actions', label: 'Действия', defaultWidth: 150 },
];

const FINANCIAL_CASE_COLUMNS = new Set<CaseColumnKey>(['feeAmount', 'incomeTotal', 'incomePaid', 'incomeOutstanding']);

const STATUS_LABELS: Record<string, string> = {
  Open: 'В работе',
  OnHold: 'Приостановлено',
  Closed: 'Закрыто',
  Lost: 'Проиграно',
};

const PRIORITY_LABELS: Record<string, string> = {
  low: 'Низкий',
  normal: 'Обычный',
  high: 'Высокий',
  urgent: 'Критический',
};

function getOwnerName(item: ClientCase) {
  return item.client?.name || item.legalEntity?.shortName || item.legalEntity?.fullName || '—';
}

function getResponsibleName(item: ClientCase, responsibles: ActResponsible[]) {
  return (
    item.responsibleUser?.fullName ||
    item.responsibleUserName ||
    responsibles.find((responsible) => responsible.id === item.responsibleUserId)?.fullName ||
    'Ответственный владельца'
  );
}

function RegistryCellText({ value, className = '' }: { value?: string | null; className?: string }) {
  return (
    <span className={`block truncate ${className}`} title={value && value !== '—' ? value : undefined}>
      {value || '—'}
    </span>
  );
}

function getResponsibleLastViewedAt(item: ClientCase) {
  return item.lastViewedByResponsibleAt ?? item.lastViewedAt ?? null;
}

function getResponsibleLastViewedByName(item: ClientCase) {
  return item.lastViewedByResponsibleUserName ?? item.lastViewedByUserName ?? null;
}

function getStatusClass(status?: string | null) {
  if (status === 'Closed') return 'bg-emerald-100 text-emerald-700 border-emerald-200';
  if (status === 'Lost') return 'bg-rose-100 text-rose-700 border-rose-200';
  if (status === 'OnHold') return 'bg-amber-100 text-amber-700 border-amber-200';
  return 'bg-blue-100 text-blue-700 border-blue-200';
}

function getPriorityClass(priority?: string | null) {
  if (priority === 'urgent') return 'bg-rose-100 text-rose-700 border-rose-200';
  if (priority === 'high') return 'bg-orange-100 text-orange-700 border-orange-200';
  if (priority === 'low') return 'bg-slate-100 text-slate-600 border-slate-200';
  return 'bg-indigo-100 text-indigo-700 border-indigo-200';
}

function formatMoney(value?: number | null) {
  return typeof value === 'number' ? formatCurrencySmart(value).full : '—';
}

function formatProfileDateTime(value: string | null | undefined, timeZoneId: string) {
  return value ? formatDateTimeInTimeZone(value, timeZoneId) : '';
}

function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function getLatestCaseActivityAt(item: ClientCase) {
  if (item.lastMeaningfulActivityAt) {
    return item.lastMeaningfulActivityAt;
  }

  const values = [item.lastTaskAt, item.activityConfirmedAt, getResponsibleLastViewedAt(item)]
    .map((value) => {
      if (!value) return null;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    })
    .filter((value): value is Date => Boolean(value));

  if (values.length === 0) {
    return null;
  }

  return new Date(Math.max(...values.map((value) => value.getTime()))).toISOString();
}

function getCaseActivityBadge(item: ClientCase) {
  const exclusionReason = item.inactivityControlExclusionReason?.trim();

  if (item.status === 'Closed' || item.status === 'Lost') {
    return {
      label: 'Дело завершено',
      className: 'border-slate-200 bg-slate-100 text-slate-600',
      hint: 'Автоконтроль не требуется',
    };
  }

  if (item.inactivityRemindersEnabled === false) {
    return {
      label: 'Контроль выключен',
      className: 'border-slate-200 bg-slate-100 text-slate-600',
      hint: item.inactivityRemindersDisabledReason?.trim() || exclusionReason || 'Индивидуальное исключение',
    };
  }

  if (exclusionReason === 'Сведения автоконтроля недоступны из-за ограничений доступа') {
    return {
      label: 'Сведения недоступны',
      className: 'border-slate-200 bg-slate-100 text-slate-600',
      hint: exclusionReason,
    };
  }

  if (exclusionReason === 'Есть активная задача') {
    return {
      label: exclusionReason,
      className: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      hint: 'Отдельная контрольная задача пока не требуется',
    };
  }

  if (exclusionReason) {
    return {
      label: 'Контроль приостановлен',
      className: 'border-slate-200 bg-slate-100 text-slate-600',
      hint: exclusionReason,
    };
  }

  if (item.nextInactivityControlAt) {
    const nextControlAt = new Date(item.nextInactivityControlAt);
    const isDue = !Number.isNaN(nextControlAt.getTime()) && nextControlAt.getTime() <= Date.now();
    return {
      label: isDue ? 'Пора проверить' : 'Проверка запланирована',
      className: isDue
        ? 'border-amber-200 bg-amber-50 text-amber-700'
        : 'border-cyan-200 bg-cyan-50 text-cyan-700',
      hint: isDue ? 'Срок автоконтроля наступил' : 'Система продолжает отсчёт',
    };
  }

  return {
    label: 'График не рассчитан',
    className: 'border-amber-200 bg-amber-50 text-amber-700',
    hint: 'Обновите данные дела или настройки автоконтроля',
  };
}

function getSavedResponsibleUserIds(filters: CaseRegistryViewState) {
  const ids = Array.isArray(filters.responsibleUserIds)
    ? filters.responsibleUserIds
    : [Number(filters.responsibleUserId)];
  return [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647))]
    .slice(0, MAX_REGISTRY_RESPONSIBLES);
}

function loadSavedRegistryViews(storageKey: string | null): CaseRegistrySavedView[] | null {
  if (!storageKey || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return [];
    const parsed = JSON.parse(raw) as unknown;
    // Не заменяем нечитаемую запись пустым набором при следующем сохранении.
    if (!Array.isArray(parsed) || !parsed.every(view => view && typeof view.id === 'string' && view.id
      && typeof view.name === 'string' && view.filters && typeof view.filters === 'object' && !Array.isArray(view.filters)
      && ['search', 'caseType', 'stage'].every(key => view.filters[key] == null || typeof view.filters[key] === 'string'))
      || new Set(parsed.map(view => view.id)).size !== parsed.length) return null;
    return parsed.slice(0, MAX_REGISTRY_VIEWS);
  } catch {
    return null;
  }
}

function viewChanged(view: CaseRegistrySavedView, latest: CaseRegistrySavedView[]) {
  return JSON.stringify(view) !== JSON.stringify(latest.find(item => item.id === view.id));
}

export function CasesRegistry(props: CasesRegistryProps) {
  const { user, isAdmin } = useAuth();
  const permissions = useRolePermissions(user?.role?.id);
  let session: ReturnType<typeof captureAuthSessionIdentity>;
  try {
    session = captureAuthSessionIdentity();
  } catch {
    return <p role="alert">Не удалось проверить текущий вход. Проверьте доступ к хранилищу браузера.</p>;
  }
  // В другой вкладке уже мог смениться сотрудник, пока контекст ещё содержит прежний профиль.
  const actor: unknown = session.actor ? JSON.parse(session.actor) : null;
  const ownsViews = session.authenticated && Array.isArray(actor) && actor[1] === String(user?.id);
  // Повторный вход сбрасывает открытые формы, но не личные настройки сотрудника.
  const scope = JSON.stringify([session, user?.id, user?.role?.id, user?.departmentId, user?.department, user?.companyIds,
    isAdmin(), props.allowCreate, permissions.cases, permissions.clients.canView, permissions.legalEntities.canView]);
  return <CasesRegistryWorkspace key={scope} {...props} permissions={permissions} ownsViews={ownsViews} />;
}

function CasesRegistryWorkspace({ onOpenCase, onOpenClient, onOpenLegalEntity, onOpenCaseFinance, allowCreate = true,
  permissions, ownsViews }: CasesRegistryProps & { permissions: ReturnType<typeof useRolePermissions>; ownsViews: boolean }) {
  const { user, isAdmin } = useAuth();
  const { prompt } = useDialog();
  const canViewCases = isAdmin() || permissions.cases.canView;
  const canEditCases = isAdmin() || permissions.cases.canEdit;
  const canExportCases = isAdmin() || permissions.cases.canExport;
  const canViewFinance = isAdmin() || permissions.payments.canView;
  const canViewContracts = isAdmin() || permissions.contracts?.canView === true;
  const canViewClients = isAdmin() || permissions.clients.canView;
  const canViewLegalEntities = isAdmin() || permissions.legalEntities.canView;
  const canManageCaseAccess = canEditCases;
  const allowedOwnerScopes = useMemo<CounterpartyKind[]>(() => {
    const scopes: CounterpartyKind[] = [];
    if (canViewClients) scopes.push('client');
    if (canViewLegalEntities) scopes.push('legalEntity');
    return scopes;
  }, [canViewClients, canViewLegalEntities]);
  const canSelectCaseOwner = allowedOwnerScopes.length > 0;
  const { scope: registryScope, capture: captureRegistry } = useDocumentDeliveryOwner(JSON.stringify([
    user?.id, user?.role?.id, user?.departmentId, user?.department, canViewCases,
    permissions.cases.viewScope, canViewFinance, permissions.payments.viewScope,
    canViewContracts, permissions.contracts?.viewScope,
  ]));
  const registryAccess = useRef({ scope: registryScope, version: 0 });
  if (registryAccess.current.scope !== registryScope) {
    registryAccess.current = { scope: registryScope, version: registryAccess.current.version + 1 };
  }
  const registryVersion = registryAccess.current.version;
  const [result, setResult] = useState<RegistryResult | null>(null);
  const currentResult = result?.version === registryVersion ? result : null;
  const items = currentResult?.items ?? EMPTY_ROWS;
  const total = currentResult?.total ?? 0;
  const updateRows = (update: (rows: ClientCase[]) => ClientCase[]) => {
    setResult(current => current?.version === registryVersion
      ? { ...current, items: update(current.items) }
      : current);
  };
  const { scope: accessRequestScope, capture: captureAccessRequests } =
    useDocumentDeliveryOwner(JSON.stringify([registryScope, canManageCaseAccess]));
  const [accessRequestsResult, setAccessRequestsResult] = useState<{
    scope: string; items: ClientCaseAccessRequest[]; loading?: boolean; error?: string;
  } | null>(null);
  const [accessRequestsAttempt, setAccessRequestsAttempt] = useState(0);
  const pendingAccessDecisions = useRef(new Map<number, { scope: string }>());
  const [resolvingAccess, setResolvingAccess] = useState<{ scope: string; ids: number[] } | null>(null);
  const currentAccessRequests = accessRequestsResult?.scope === accessRequestScope ? accessRequestsResult : null;
  const accessRequests = currentAccessRequests?.items ?? [];
  const accessRequestsLoading = currentAccessRequests?.loading;
  const accessRequestsError = currentAccessRequests?.error;
  const [responsibles, setResponsibles] = useState<ActResponsible[]>([]);
  const [loadingPage, setLoading] = useState(true);
  const loading = canViewCases && (loadingPage || !currentResult);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const statusCounts = currentResult?.statusCounts;
  const statusChart = statusCounts ? STATUS_OPTIONS.flatMap(({ value, label }) => {
    const count = statusCounts[value] || 0;
    return count > 0 ? [{ value, label, count }] : [];
  }) : [];
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [status, setStatus] = useState('');
  const [caseScope, setCaseScope] = useState<CaseScope>('all');
  const [activityFilter, setActivityFilter] = useState<CaseActivityFilter>('all');
  const [canFilterActivity, setCanFilterActivity] = useState<boolean | null>(null);
  const [caseType, setCaseType] = useState('');
  const [stage, setStage] = useState('');
  const stageFilter = stage.trim();
  const debouncedStage = useDebouncedValue(stageFilter, 300);
  const [textFilters, setTextFilters] = useState(EMPTY_CASE_TEXT_FILTERS);
  const debouncedTextFilters = useDebouncedValue(textFilters, 300);
  const [hearingFrom, setHearingFrom] = useState('');
  const [hearingTo, setHearingTo] = useState('');
  const [responsibleUserIds, setResponsibleUserIds] = useState<number[]>([]);
  const selectedResponsibleIds = useMemo(() => new Set(responsibleUserIds), [responsibleUserIds]);
  const [priority, setPriority] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [dueFrom, setDueFrom] = useState('');
  const [dueTo, setDueTo] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [updatedFrom, setUpdatedFrom] = useState('');
  const [updatedTo, setUpdatedTo] = useState('');
  const [paymentRanges, setPaymentRanges] = useState(EMPTY_PAYMENT_RANGES);
  const debouncedPaymentRanges = useDebouncedValue(paymentRanges, 300);
  const availablePaymentRanges = canViewFinance ? debouncedPaymentRanges : EMPTY_PAYMENT_RANGES;
  const registryRefinements = useMemo(() => ({
    stage: debouncedStage || undefined,
    responsibleUserIds: responsibleUserIds.length > 0 ? responsibleUserIds : undefined,
    dueFrom: dueFrom || undefined,
    dueTo: dueTo || undefined,
    createdFrom: createdFrom || undefined,
    createdTo: createdTo || undefined,
    updatedFrom: updatedFrom || undefined,
    updatedTo: updatedTo || undefined,
    caseNumber: debouncedTextFilters.caseNumber.trim() || undefined,
    caseTitle: debouncedTextFilters.caseTitle.trim() || undefined,
    clientName: debouncedTextFilters.clientName.trim() || undefined,
    courtName: debouncedTextFilters.courtName.trim() || undefined,
    courtCaseNumber: debouncedTextFilters.courtCaseNumber.trim() || undefined,
    contractNumber: canViewContracts ? debouncedTextFilters.contractNumber.trim() || undefined : undefined,
    hearingFrom: hearingFrom || undefined,
    hearingTo: hearingTo || undefined,
    minIncomeTotal: parseRegistryAmount(availablePaymentRanges.minIncomeTotal),
    maxIncomeTotal: parseRegistryAmount(availablePaymentRanges.maxIncomeTotal),
    minPaid: parseRegistryAmount(availablePaymentRanges.minPaid),
    maxPaid: parseRegistryAmount(availablePaymentRanges.maxPaid),
    minDebt: parseRegistryAmount(availablePaymentRanges.minDebt),
    maxDebt: parseRegistryAmount(availablePaymentRanges.maxDebt),
  }), [availablePaymentRanges, canViewContracts, createdFrom, createdTo, debouncedStage, debouncedTextFilters,
    dueFrom, dueTo, hearingFrom, hearingTo, responsibleUserIds, updatedFrom, updatedTo]);
  const registryFiltersPending = search.trim() !== debouncedSearch || stageFilter !== debouncedStage
    || textFilters !== debouncedTextFilters || (canViewFinance && paymentRanges !== debouncedPaymentRanges);
  const [minFee, setMinFee] = useState('');
  const [maxFee, setMaxFee] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('createdAt');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  // У общего ключа v1 нет подтверждённого владельца. Не переносим его в профиль первого вошедшего.
  const ownerId = ownsViews && canViewCases && user?.id && Number.isSafeInteger(user.id) && user.id > 0 ? user.id : null;
  const viewStorageKey = ownerId ? `pp.cases_registry_views.v2.user:${ownerId}` : null;
  const [storedViews, setStoredViews] = useState(() => loadSavedRegistryViews(viewStorageKey));
  const savedViews = storedViews ?? [];
  const [viewError, setViewError] = useState<string | null>(null);
  const [selectedSavedViewId, setSelectedSavedViewId] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const registryReadSequence = useRef(0);
  const [bulkRefresh, setBulkRefresh] = useState<{ version: number; afterRead: number } | null>(null);
  const bulkRefreshRequired = bulkRefresh?.version === registryVersion;
  const [selectedCaseIds, setSelectedIds] = useState<number[]>([]);
  const selectedIds = currentResult ? selectedCaseIds : EMPTY_SELECTION;
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkResponsibleUserId, setBulkResponsibleUserId] = useState('');
  const [bulkStage, setBulkStage] = useState('');
  const [bulkPriority, setBulkPriority] = useState('');
  const [bulkControlState, setBulkControlState] = useState<'keep' | 'on' | 'off'>('keep');
  const [bulkReminderState, setBulkReminderState] = useState<'keep' | 'on' | 'off'>('keep');
  const [bulkReminderReason, setBulkReminderReason] = useState('');
  const [creatingTaskCaseId, setCreatingTaskCaseId] = useState<number | null>(null);
  const caseTasks = useCaseTaskCreation(registryScope);
  const [controlCaseId, setControlCaseId] = useState<number | null>(null);
  const [courtSyncCaseId, setCourtSyncCaseId] = useState<number | null>(null);
  const timeZoneId = useUserTimeZone();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [ownerPickerOpen, setOwnerPickerOpen] = useState(false);
  const [caseDraft, setCaseDraft] = useState<ClientCase | null>(null);
  const [editingCase, setEditingCase] = useState<ClientCase | null>(null);
  const [caseContextMenu, setCaseContextMenu] = useState<CaseContextMenuState | null>(null);
  const caseColumnConfigs = useMemo(
    () => CASE_COLUMN_CONFIGS.filter((column) =>
      (canViewFinance || !FINANCIAL_CASE_COLUMNS.has(column.key)) && (canViewContracts || column.key !== 'contractNumber')),
    [canViewContracts, canViewFinance],
  );
  const {
    visibleColumns,
    columnOrder,
    orderedVisibleColumns,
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
  } = usePersistedTableSettings<CaseColumnKey>({
    storageKey: `pp.cases_registry_table_settings.v2.user:${ownerId}`,
    persistLocally: ownerId !== null,
    enabled: ownerId !== null,
    settingsKey: 'cases_registry_table_settings_v1',
    columns: caseColumnConfigs.map((column) => ({
      key: column.key,
      defaultWidth: column.defaultWidth,
      defaultVisible: column.defaultVisible,
    })),
    defaultPageSize: 25,
    maxPageSize: 200,
  });

  const pageFilterKey = JSON.stringify([registryScope, search.trim(), activityFilter, caseScope, caseType,
    stageFilter, responsibleUserIds, priority, from, to, dueFrom, dueTo, createdFrom, createdTo, updatedFrom, updatedTo,
    textFilters, hearingFrom, hearingTo, minFee, maxFee, paymentRanges, status, pageSize]);
  const [pagination, setPagination] = useState<{ filterKey: string | null; page: number }>({ filterKey: pageFilterKey, page: 1 });
  // A saved view supplies a page before its filters render and take ownership of that page.
  const page = pagination.filterKey === pageFilterKey || pagination.filterKey === null ? pagination.page : 1;
  if (pagination.filterKey !== pageFilterKey) {
    setPagination({ filterKey: pageFilterKey, page });
  }
  const changePage = (nextPage: number) => setPagination({ filterKey: pageFilterKey, page: nextPage });

  const canBulkEditCases = canViewCases && canEditCases;
  const canRunBulkUpdate = canBulkEditCases && !bulkRefreshRequired && !loading && !registryFiltersPending;
  const canSelectCases = canViewCases && (canEditCases || canExportCases);
  const canExportRegistry = canViewCases && canExportCases;
  const reportScope = JSON.stringify([registryScope, canExportRegistry]);
  const registryExportOwners = {
    csv: useDocumentDeliveryOwner(reportScope),
    xls: useDocumentDeliveryOwner(reportScope),
    pdf: useDocumentDeliveryOwner(reportScope),
  };
  const registryPrintOwner = useDocumentDeliveryOwner(reportScope);
  const pendingPrint = useRef<{ tab: Window; controller: AbortController } | null>(null);
  const bulkActionOwner = useDocumentDeliveryOwner(JSON.stringify([reportScope, canBulkEditCases, canSelectCases,
    selectedIds, bulkStatus, bulkResponsibleUserId, bulkStage, bulkPriority, bulkControlState, bulkReminderState, bulkReminderReason,
    page, pageSize, search, status, caseScope, activityFilter, caseType, stageFilter, responsibleUserIds, priority,
    from, to, dueFrom, dueTo, createdFrom, createdTo, updatedFrom, updatedTo, textFilters, hearingFrom, hearingTo,
    minFee, maxFee, paymentRanges, sortBy, sortDir, items.map(item => item.id)]));
  const bulkWriteOwner = useDocumentDeliveryOwner(JSON.stringify([registryScope, canBulkEditCases]));
  const bulkSaving = bulkActionOwner.busy || bulkWriteOwner.busy;
  const viewPrompt = useDocumentDeliveryOwner(JSON.stringify([viewStorageKey, pageFilterKey, page, sortBy, sortDir, selectedSavedViewId]));

  useEffect(() => {
    if (!viewStorageKey) return;
    const syncViews = (event: StorageEvent) => {
      if ((event.key !== null && event.key !== viewStorageKey) || !captureRegistry()) return;
      const latest = loadSavedRegistryViews(viewStorageKey);
      const selected = storedViews?.find(view => view.id === selectedSavedViewId);
      setStoredViews(latest);
      setNotice(null);
      if (selected && (!latest || viewChanged(selected, latest))) {
        setSelectedSavedViewId('');
        setViewError(latest ? VIEW_CONFLICT : null);
      } else {
        setViewError(null);
      }
    };
    window.addEventListener('storage', syncViews);
    return () => window.removeEventListener('storage', syncViews);
  }, [captureRegistry, selectedSavedViewId, storedViews, viewStorageKey]);

  useEffect(() => {
    const closePendingPrint = () => {
      const print = pendingPrint.current;
      pendingPrint.current = null;
      print?.controller.abort();
      if (print && !print.tab.closed) print.tab.close();
    };
    window.addEventListener('pagehide', closePendingPrint);
    return () => {
      window.removeEventListener('pagehide', closePendingPrint);
      closePendingPrint();
    };
  }, [registryPrintOwner.scope]);

  useEffect(() => {
    if (canViewFinance) {
      return;
    }

    setMinFee('');
    setMaxFee('');
    setPaymentRanges(EMPTY_PAYMENT_RANGES);
    setSortBy((current) => FINANCIAL_CASE_COLUMNS.has(current) ? 'createdAt' : current);
  }, [canViewFinance]);

  useEffect(() => {
    if (canViewContracts) return;
    setTextFilters((current) => current.contractNumber ? { ...current, contractNumber: '' } : current);
    setSortBy((current) => current === 'contractNumber' ? 'createdAt' : current);
  }, [canViewContracts]);

  useEffect(() => {
    let cancelled = false;
    void apiService.getActResponsibles()
      .then((result) => {
        if (!cancelled) {
          setResponsibles(result ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResponsibles([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  useEffect(() => {
    if (!canManageCaseAccess) {
      setAccessRequestsResult(null);
      return;
    }
    const owner = captureAccessRequests();
    if (!owner) return;
    const controller = new AbortController();
    let active = true;
    const current = () => active && owner.isCurrent();
    setAccessRequestsResult({ scope: accessRequestScope, items: [], loading: true });
    void awaitAbortableRequest(controller, signal => apiService.getCaseAccessRequests({ signal }),
      10_000, 'Запросы доступа не успели загрузиться.')
      .then((result) => {
        if (current()) setAccessRequestsResult({ scope: accessRequestScope, items: result ?? [] });
      })
      .catch(error => {
        if (current()) setAccessRequestsResult({
          scope: accessRequestScope,
          items: [],
          error: extractDisplayErrorMessage(error, 'Не удалось загрузить запросы доступа.'),
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [accessRequestScope, accessRequestsAttempt, canManageCaseAccess, captureAccessRequests, reloadToken]);

  useEffect(() => {
    if (!canViewCases || registryFiltersPending) return undefined;
    const owner = captureRegistry();
    if (!owner) return undefined;
    const controller = new AbortController();
    const readSequence = ++registryReadSequence.current;
    let active = true;
    const isCurrent = () => active && owner.isCurrent();
    let redirectingToLastPage = false;
    setLoading(true);
    setError(null);

    setResult(current => current?.version === registryVersion ? { ...current, statusCounts: undefined } : current);

    void awaitAbortableRequest(
      controller,
      (signal) => apiService.getCasesV2({
        ...registryRefinements,
        includeStatusSummary: true,
        includeContractNumbers: canViewContracts,
        search: debouncedSearch || undefined,
        status: status || undefined,
        caseType: caseType.trim() || undefined,
        priority: priority || undefined,
        from: from || undefined,
        to: to || undefined,
        minFee: canViewFinance && minFee ? Number(minFee) : undefined,
        maxFee: canViewFinance && maxFee ? Number(maxFee) : undefined,
        scope: caseScope === 'all' ? undefined : caseScope,
        activity: activityFilter === 'all' ? undefined : activityFilter,
        sortBy,
        sortDir,
        page,
        pageSize,
      }, { signal }),
      REGISTRY_READ_TIMEOUT_MS,
      'Не удалось дождаться загрузки реестра дел. Нажмите «Обновить».',
    )
      .then((casesResult) => {
        if (!isCurrent()) return;
        const resultTotal = casesResult.total ?? 0;
        const lastPage = Math.max(1, Math.ceil(resultTotal / pageSize));
        if (page > lastPage) {
          redirectingToLastPage = true;
          setPagination({ filterKey: pageFilterKey, page: lastPage });
          return;
        }
        setResult({
          version: registryVersion,
          items: casesResult.items ?? EMPTY_ROWS,
          total: resultTotal,
          statusCounts: casesResult.statusCounts ?? undefined,
        });
        if (Array.isArray(casesResult.items) && Number.isSafeInteger(casesResult.total) && casesResult.total >= 0) {
          setBulkRefresh(current => current?.version === registryVersion && readSequence > current.afterRead ? null : current);
        }
        setCanFilterActivity(casesResult.canFilterActivity ?? null);
        if (casesResult.canFilterActivity === false) setActivityFilter('all');
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setResult({ version: registryVersion, items: EMPTY_ROWS, total: 0 });
        if (activityFilter !== 'all' && typeof err === 'object' && err !== null && 'status' in err && err.status === 403) {
          setCanFilterActivity(false);
          setActivityFilter('all');
          setNotice('Фильтр активности сброшен: текущие права не позволяют его применять.');
          return;
        }
        setError(err instanceof Error ? err.message : 'Не удалось загрузить реестр дел.');
      })
      .finally(() => {
        if (isCurrent() && !redirectingToLastPage) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activityFilter, canViewCases, canViewContracts, canViewFinance, captureRegistry, caseScope, caseType, debouncedSearch, from, maxFee, minFee,
    page, pageFilterKey, pageSize, priority, registryFiltersPending, registryRefinements, reloadToken, sortBy, sortDir,
    status, registryVersion, to]);

  useEffect(() => {
    setSelectedIds((current) => current.length === 0 ? current : []);
  }, [activityFilter, canBulkEditCases, canExportCases, canSelectCases, canViewContracts, canViewFinance, caseScope, caseType, createdFrom, createdTo, dueFrom, dueTo,
    from, hearingFrom, hearingTo, maxFee, minFee, paymentRanges, priority, responsibleUserIds, search, stageFilter, status, textFilters,
    to, updatedFrom, updatedTo, registryScope]);

  useEffect(() => {
    setEditingCase(null);
    setCaseContextMenu(null);
  }, [registryScope]);

  useEffect(() => {
    if (!caseContextMenu) return undefined;

    const closeMenu = () => setCaseContextMenu(null);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };

    window.addEventListener('click', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [caseContextMenu]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const typeOptions = useMemo(() => {
    const values = Array.from(new Set(items.map((item) => item.caseType?.trim()).filter(Boolean) as string[]));
    return values.sort((a, b) => a.localeCompare(b, 'ru'));
  }, [items]);

  const caseColumnsByKey = useMemo(
    () => Object.fromEntries(caseColumnConfigs.map((column) => [column.key, column])) as Partial<Record<CaseColumnKey, (typeof CASE_COLUMN_CONFIGS)[number]>>,
    [caseColumnConfigs],
  );
  const visibleCaseColumns = useMemo(
    () => orderedVisibleColumns
      .map((key) => caseColumnsByKey[key])
      .filter((column): column is (typeof CASE_COLUMN_CONFIGS)[number] => Boolean(column)),
    [caseColumnsByKey, orderedVisibleColumns],
  );

  const changeSort = (nextSortBy: SortKey) => {
    if (sortBy === nextSortBy) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'));
      return;
    }

    setSortBy(nextSortBy);
    setSortDir('asc');
  };

  const changeCaseScope = (nextScope: CaseScope) => {
    setCaseScope(nextScope);
    if (nextScope === 'active' || nextScope === 'archive') {
      setStatus('');
    }
  };

  const captureRegistryViewState = (): CaseRegistryViewState => ({
    search,
    status,
    caseScope,
    activityFilter,
    caseType,
    stage,
    responsibleUserIds,
    priority,
    from,
    to,
    dueFrom,
    dueTo,
    createdFrom,
    createdTo,
    updatedFrom,
    updatedTo,
    textFilters: { ...textFilters, contractNumber: textFilters.contractNumber || undefined },
    hearingFrom,
    hearingTo,
    minFee,
    maxFee,
    paymentRanges,
    sortBy,
    sortDir,
    page,
    pageSize,
  });

  const applyRegistryViewState = (filters: CaseRegistryViewState) => {
    setSearch(filters.search ?? '');
    setStatus(filters.status ?? '');
    setCaseScope(filters.caseScope ?? 'all');
    setActivityFilter(canFilterActivity === false ? 'all' : filters.activityFilter ?? 'all');
    setCaseType(filters.caseType ?? '');
    setStage(filters.stage ?? '');
    setResponsibleUserIds(getSavedResponsibleUserIds(filters));
    setPriority(filters.priority ?? '');
    setFrom(filters.from ?? '');
    setTo(filters.to ?? '');
    setDueFrom(filters.dueFrom ?? '');
    setDueTo(filters.dueTo ?? '');
    setCreatedFrom(filters.createdFrom ?? '');
    setCreatedTo(filters.createdTo ?? '');
    setUpdatedFrom(filters.updatedFrom ?? '');
    setUpdatedTo(filters.updatedTo ?? '');
    setTextFilters(CASE_TEXT_FILTER_FIELDS.reduce((values, { key, maxLength }) => {
      const saved = filters.textFilters?.[key];
      values[key] = typeof saved === 'string' && (key !== 'contractNumber' || canViewContracts) ? saved.slice(0, maxLength) : '';
      return values;
    }, { ...EMPTY_CASE_TEXT_FILTERS }));
    setHearingFrom(filters.hearingFrom ?? '');
    setHearingTo(filters.hearingTo ?? '');
    setMinFee(canViewFinance ? filters.minFee ?? '' : '');
    setMaxFee(canViewFinance ? filters.maxFee ?? '' : '');
    setPaymentRanges(canViewFinance ? PAYMENT_FILTER_FIELDS.reduce((ranges, { key }) => {
      const saved = filters.paymentRanges?.[key];
      ranges[key] = typeof saved === 'string' && parseRegistryAmount(saved) !== undefined ? saved : '';
      return ranges;
    }, { ...EMPTY_PAYMENT_RANGES }) : EMPTY_PAYMENT_RANGES);
    const savedSort = filters.sortBy ?? 'createdAt';
    const allowedSort = (canViewFinance || !FINANCIAL_CASE_COLUMNS.has(savedSort))
      && (canViewContracts || savedSort !== 'contractNumber');
    setSortBy(allowedSort ? savedSort : 'createdAt');
    setSortDir(filters.sortDir ?? 'desc');
    setPageSize(filters.pageSize || 25);
    const savedPage = filters.page ?? 1;
    setPagination({
      filterKey: null,
      page: Number.isInteger(savedPage) && savedPage > 0 && savedPage <= 2_147_483_647 ? savedPage : 1,
    });
  };

  const commitView = (original: CaseRegistrySavedView | undefined, next: CaseRegistrySavedView | null) => {
    if (!viewStorageKey || !captureRegistry()) return;
    setNotice(null);
    // Событие storage может запоздать. Сохраняем чужие правки других представлений.
    const latest = loadSavedRegistryViews(viewStorageKey);
    if (!latest) {
      setViewError(VIEW_READ_ERROR);
      return;
    }
    if (original && viewChanged(original, latest)) {
      setStoredViews(latest);
      setSelectedSavedViewId('');
      setViewError(VIEW_CONFLICT);
      return;
    }
    const remaining = latest.filter(view => view.id !== original?.id);
    const updated = next ? [next, ...remaining].slice(0, MAX_REGISTRY_VIEWS) : remaining;
    try {
      window.localStorage.setItem(viewStorageKey, JSON.stringify(updated));
    } catch {
      setViewError(VIEW_WRITE_ERROR);
      return;
    }
    setStoredViews(updated);
    setSelectedSavedViewId(next?.id ?? '');
    setViewError(null);
    setNotice(next ? `Представление «${next.name}» сохранено.` : `Представление «${original?.name}» удалено.`);
  };

  const saveCurrentView = async () => {
    const operation = viewStorageKey && viewPrompt.begin();
    if (!operation) return;
    try {
      const currentView = savedViews.find(view => view.id === selectedSavedViewId);
      const name = (await prompt({
        title: 'Сохранить представление',
        label: 'Название представления',
        defaultValue: currentView?.name ?? '',
        confirmLabel: 'Сохранить',
        cancelLabel: 'Отмена',
      }))?.trim();
      if (!name || !operation.isCurrent()) return;
      commitView(currentView, {
        id: currentView?.id ?? `view-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        filters: captureRegistryViewState(),
        updatedAt: new Date().toISOString(),
      });
    } finally {
      operation.finish();
    }
  };

  const selectSavedView = (viewId: string) => {
    if (!viewStorageKey || !captureRegistry()) return;
    setViewError(null);
    setSelectedSavedViewId(viewId);
    const view = savedViews.find((item) => item.id === viewId);
    if (!view) {
      return;
    }

    applyRegistryViewState(view.filters);
  };

  const deleteSelectedView = () => {
    const view = savedViews.find((item) => item.id === selectedSavedViewId);
    if (view && !viewPrompt.busy) commitView(view, null);
  };

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedItems = useMemo(
    () => items.filter((item) => selectedIdSet.has(item.id)),
    [items, selectedIdSet],
  );
  const selectedSummary = useMemo(() => selectedItems.reduce(
    (acc, item) => ({
      feeAmount: acc.feeAmount + (item.feeAmount ?? 0),
      incomePaid: acc.incomePaid + (item.incomePaid ?? 0),
      incomeOutstanding: acc.incomeOutstanding + (item.incomeOutstanding ?? 0),
    }),
    { feeAmount: 0, incomePaid: 0, incomeOutstanding: 0 },
  ), [selectedItems]);
  const allPageSelected = items.length > 0 && items.every((item) => selectedIdSet.has(item.id));

  const buildRegistryQueryParams = () => ({
    ...registryRefinements,
    search: debouncedSearch || undefined,
    status: status || undefined,
    caseType: caseType.trim() || undefined,
    priority: priority || undefined,
    from: from || undefined,
    to: to || undefined,
    minFee: canViewFinance && minFee ? Number(minFee) : undefined,
    maxFee: canViewFinance && maxFee ? Number(maxFee) : undefined,
    scope: caseScope === 'all' ? undefined : caseScope,
    activity: activityFilter === 'all' ? undefined : activityFilter,
    sortBy,
    sortDir,
  });

  const requestRegistryExport = (format: CaseRegistryExportFormat, selected?: readonly number[]) =>
    awaitAbortableRequest(new AbortController(), (signal) => apiService[format.method](buildRegistryQueryParams(), selected, signal),
      REGISTRY_EXPORT_TIMEOUT_MS, `Не удалось дождаться выгрузки в ${format.label}. Повторите попытку.`);

  const exportRegistry = async (format: CaseRegistryExportFormat) => {
    const operation = canExportRegistry && !loading && !registryFiltersPending
      ? registryExportOwners[format.extension].begin() : null;
    if (!operation) return;
    setError(null);
    try {
      const { blob, fileName } = await awaitOwnedUiResult(
        () => requestRegistryExport(format), operation.isCurrent,
      );
      if (!operation.isCurrent()) return;
      downloadBlob(fileName || `cases-registry.${format.extension}`, blob);
      setNotice(`Реестр дел выгружен в ${format.label}.`);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        setError(extractDisplayErrorMessage(err, `Не удалось выгрузить реестр дел в ${format.label}.`));
      }
    } finally {
      operation.finish();
    }
  };

  const printRegistry = async () => {
    const operation = canExportRegistry && !loading && !registryFiltersPending ? registryPrintOwner.begin() : null;
    if (!operation) return;
    setError(null);
    const controller = new AbortController();
    const { signal } = controller;
    let print: typeof pendingPrint.current = null;
    let closeCheck: number | undefined;
    let deadline: number | undefined;
    try {
      const tab = window.open('', '_blank');
      if (!tab) throw new Error('Разрешите открытие новой вкладки для печати и повторите попытку.');
      print = { tab, controller };
      pendingPrint.current = print;
      tab.opener = null;
      tab.document.title = 'Подготовка реестра к печати';
      tab.document.body.textContent = 'Подготавливаем реестр к печати…';
      const columns = orderedVisibleColumns.filter((column) => column !== 'actions');
      const cancelled = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      closeCheck = window.setInterval(() => {
        if (tab.closed) controller.abort();
      }, 500);
      deadline = window.setTimeout(() => {
        controller.abort(new Error('Реестр не успел подготовиться к печати. Нажмите «Печать» ещё раз.'));
      }, 60_000);
      const html = await Promise.race([cancelled, apiService.getCasesRegistryPrintHtml({
        ...buildRegistryQueryParams(), printColumns: columns.length > 0 ? columns : ['caseNumber'],
      }, signal)]);
      if (signal.aborted || !operation.isCurrent() || pendingPrint.current !== print || tab.closed) return;
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      tab.location.replace(url);
      pendingPrint.current = null;
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof DOMException && err.name === 'AbortError')) {
        setError(extractDisplayErrorMessage(err, 'Не удалось открыть печатную форму реестра дел.'));
      }
    } finally {
      window.clearInterval(closeCheck);
      window.clearTimeout(deadline);
      if (print && pendingPrint.current === print) {
        pendingPrint.current = null;
        if (!print.tab.closed) print.tab.close();
      }
      operation.finish();
    }
  };

  const resolveAccessRequest = async (request: ClientCaseAccessRequest, grant: boolean) => {
    const operation = canManageCaseAccess && accessRequests.includes(request) ? captureAccessRequests() : null;
    if (!operation) return;
    const caseId = request.clientCaseId;
    if (pendingAccessDecisions.current.get(caseId)?.scope === accessRequestScope) return;
    const decision = { scope: accessRequestScope };
    pendingAccessDecisions.current.set(caseId, decision);
    setResolvingAccess(current => ({
      scope: accessRequestScope,
      ids: [...(current?.scope === accessRequestScope ? current.ids : []), caseId],
    }));
    setError(null);
    setNotice(null);
    try {
      await apiService.resolveCaseAccessRequest(request.clientCaseId, { grant });
      if (!operation.isCurrent()) return;
      setAccessRequestsResult(current => current?.scope === accessRequestScope
        ? { ...current, items: current.items.filter(item => item.clientCaseId !== request.clientCaseId) }
        : current);
      setNotice(grant
        ? `Доступ к делу «${request.title || request.caseNumber || request.clientCaseId}» открыт.`
        : `Запрос доступа к делу «${request.title || request.caseNumber || request.clientCaseId}» отклонен.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent()) setError(extractDisplayErrorMessage(err, 'Не удалось обработать запрос доступа к делу.'));
    } finally {
      if (pendingAccessDecisions.current.get(caseId) === decision) pendingAccessDecisions.current.delete(caseId);
      if (operation.isCurrent()) setResolvingAccess(current => current?.scope === accessRequestScope
        ? { ...current, ids: current.ids.filter(id => id !== caseId) }
        : current);
    }
  };

  const changeSelection = (ids: number[]) => {
    if (ids.length > MAX_REGISTRY_SELECTED_CASES) {
      setError('Для массовых действий можно выбрать до 500 дел.');
      return;
    }
    setSelectedIds(ids);
  };

  const selectAllMatchingCases = async () => {
    const operation = canSelectCases && total <= MAX_REGISTRY_SELECTED_CASES
      ? bulkActionOwner.begin('select-all') : null;
    if (!operation) return;
    setError(null);
    try {
      const params = { ...buildRegistryQueryParams(), page: 1, pageSize: 1, includeSelectionIds: true };
      const result = await awaitOwnedUiResult(
        () => awaitAbortableRequest(new AbortController(), (signal) => apiService.getCasesV2(params, { signal }),
          REGISTRY_READ_TIMEOUT_MS, 'Не удалось дождаться выбора всех дел. Повторите попытку.'),
        operation.isCurrent,
      );
      const ids = result.selectionIds;
      if (!ids || ids.length !== result.total || ids.length > MAX_REGISTRY_SELECTED_CASES
        || new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
        throw new Error('Не удалось получить список дел для выбора.');
      }
      setSelectedIds(ids);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        setError(extractDisplayErrorMessage(err, 'Не удалось выбрать все дела.'));
      }
    } finally {
      operation.finish();
    }
  };

  const toggleSelected = (id: number) => {
    changeSelection(selectedIdSet.has(id) ? selectedIds.filter((itemId) => itemId !== id) : [...selectedIds, id]);
  };

  const togglePageSelected = () => {
    const pageIds = new Set(items.map((item) => item.id));
    changeSelection(allPageSelected
      ? selectedIds.filter((id) => !pageIds.has(id))
      : Array.from(new Set([...selectedIds, ...pageIds])));
  };

  const runBulkCaseUpdate = async (payload: Parameters<typeof apiService.bulkUpdateCases>[0], kind: 'apply' | 'archive' | 'one') => {
    if (!canRunBulkUpdate || bulkSaving) return;
    const operation = bulkActionOwner.capture();
    const write = operation ? bulkWriteOwner.begin(kind) : null;
    if (!operation || !write) return;
    setError(null);
    setNotice(null);
    const controller = new AbortController();
    const requireRegistryRefresh = () => setBulkRefresh({ version: registryVersion, afterRead: registryReadSequence.current });
    try {
      const result = await awaitAbortableRequest(controller, signal => apiService.bulkUpdateCases(payload, signal),
        REGISTRY_BULK_UPDATE_TIMEOUT_MS, REGISTRY_BULK_REFRESH_MESSAGE);
      if (!write.isCurrent()) return;
      const expected = new Set(payload.ids).size;
      if (!result || !Number.isSafeInteger(result.updated) || result.updated < 1 || result.updated > expected
        || !Number.isSafeInteger(result.requested) || result.requested !== expected) {
        requireRegistryRefresh();
        return;
      }
      if (!operation.isCurrent()) return;
      if (kind === 'one') {
        setSelectedIds(current => current.filter(id => id !== payload.ids[0]));
        setNotice('Дело отправлено в архив.');
      } else {
        setSelectedIds([]);
        setBulkStatus('');
        setBulkResponsibleUserId('');
        setBulkStage('');
        setBulkPriority('');
        setBulkControlState('keep');
        setBulkReminderState('keep');
        setBulkReminderReason('');
        const partial = result.updated !== result.requested;
        setNotice(kind === 'apply'
          ? partial ? `Массовое изменение применено: обработано дел ${result.updated} из ${result.requested}. Остальные дела недоступны или удалены.` : `Массовое изменение применено: обновлено дел ${result.updated}.`
          : partial ? `В архив отправлено дел: ${result.updated} из ${result.requested}. Остальные дела недоступны или удалены.` : `В архив отправлено дел: ${result.updated}.`);
      }
      setReloadToken(value => value + 1);
    } catch (err) {
      if (!write.isCurrent()) return;
      if (controller.signal.aborted || err instanceof TypeError || err instanceof SyntaxError
        || (err instanceof ApiHttpFailure && (err.status === 408 || err.status >= 500))) {
        requireRegistryRefresh();
      } else if (operation.isCurrent()) {
        setError(extractDisplayErrorMessage(err, 'Не удалось выполнить групповое изменение дел.'));
      }
    } finally { write.finish(); }
  };

  const normalizedBulkReminderReason = bulkReminderReason.trim();
  const bulkReminderReasonRequired = bulkReminderState === 'off' && (
    selectedItems.length < selectedIds.length || selectedItems.some((item) => item.inactivityRemindersEnabled !== false)
  );
  const canApplyBulkUpdate = Boolean(bulkStatus || bulkResponsibleUserId || bulkStage.trim() || bulkPriority
    || bulkControlState !== 'keep' || bulkReminderState !== 'keep')
    && (!bulkReminderReasonRequired || normalizedBulkReminderReason.length > 0);

  const applyBulkUpdate = async () => {
    if (selectedIds.length === 0 || !canApplyBulkUpdate) return;
    await runBulkCaseUpdate({
      ids: selectedIds,
      status: bulkStatus || undefined,
      responsibleUserId: bulkResponsibleUserId ? Number(bulkResponsibleUserId) : undefined,
      stage: bulkStage.trim() || undefined,
      priority: bulkPriority || undefined,
      isUnderControl: bulkControlState === 'keep' ? undefined : bulkControlState === 'on',
      ...(bulkReminderState === 'keep' ? {} : {
        inactivityRemindersEnabled: bulkReminderState === 'on',
        inactivityRemindersDisabledReason: bulkReminderState === 'off' ? normalizedBulkReminderReason : undefined,
      }),
    }, 'apply');
  };

  const archiveSelectedCases = async () => {
    if (selectedIds.length > 0) await runBulkCaseUpdate({ ids: selectedIds, status: 'Closed' }, 'archive');
  };

  const archiveCase = async (id: number) => {
    await runBulkCaseUpdate({ ids: [id], status: 'Closed' }, 'one');
  };

  const createTaskForCase = async (item: ClientCase) => {
    if (creatingTaskCaseId !== null) return;
    setCreatingTaskCaseId(item.id);
    setError(null);
    setNotice(null);
    try {
      if (!await caseTasks.create(buildCaseTaskPayload(item, timeZoneId))) return;
      setNotice('Задача по делу создана.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать задачу по делу.');
    } finally {
      setCreatingTaskCaseId(null);
    }
  };

  const toggleCaseControl = async (item: ClientCase) => {
    setControlCaseId(item.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiService.updateCaseControl(item.id, !item.isUnderControl);
      updateRows(rows => rows.map(item => item.id === updated.id ? updated : item));
      setNotice(updated.isUnderControl ? 'Дело поставлено на контроль.' : 'Дело снято с контроля.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обновить контроль дела.');
    } finally {
      setControlCaseId(null);
    }
  };

  const runCourtSyncForCase = async (item: ClientCase) => {
    setCourtSyncCaseId(item.id);
    setError(null);
    setNotice(null);
    try {
      const result = await apiService.runCaseCourtSync(item.id);
      setNotice(result.message);
      setReloadToken((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось запустить проверку судебного источника.');
    } finally {
      setCourtSyncCaseId(null);
    }
  };

  const exportSelectedCases = async (format: CaseRegistryExportFormat) => {
    const operation = canSelectCases && canExportCases && selectedIds.length > 0 ? bulkActionOwner.begin('selected-export') : null;
    if (!operation) return;
    setError(null);
    try {
      const { blob, fileName } = await awaitOwnedUiResult(
        () => requestRegistryExport(format, selectedIds), operation.isCurrent,
      );
      downloadBlob(fileName || `cases-registry-selected.${format.extension}`, blob);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        setError(extractDisplayErrorMessage(err, 'Не удалось выгрузить выбранные дела.'));
      }
    } finally {
      operation.finish();
    }
  };

  const openCase = (item: ClientCase) => {
    if (onOpenCase) {
      onOpenCase(item.id);
      return;
    }

    if (item.clientId && canViewClients) {
      onOpenClient?.(item.clientId, item.id);
      return;
    }

    if (item.legalEntityId && canViewLegalEntities) {
      onOpenLegalEntity?.(item.legalEntityId, item.id);
    }
  };

  const openOwner = (item: ClientCase) => {
    if (item.clientId && canViewClients) {
      onOpenClient?.(item.clientId);
      return;
    }

    if (item.legalEntityId && canViewLegalEntities) {
      onOpenLegalEntity?.(item.legalEntityId);
    }
  };

  const openCaseContextMenu = (event: MouseEvent<HTMLTableRowElement>, item: ClientCase) => {
    event.preventDefault();
    setSelectedIds((current) => (current.includes(item.id) ? current : [item.id]));

    const menuWidth = 250;
    const menuHeight = 320;
    const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth;
    const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight;
    const x = viewportWidth ? Math.min(event.clientX, Math.max(8, viewportWidth - menuWidth - 8)) : event.clientX;
    const y = viewportHeight ? Math.min(event.clientY, Math.max(8, viewportHeight - menuHeight - 8)) : event.clientY;

    setCaseContextMenu({ item, x, y });
  };

  const runContextMenuAction = (action: () => void) => {
    setCaseContextMenu(null);
    action();
  };

  const updateCase = async (patch: Partial<ClientCase>, originalSource?: ClientCase) => {
    if (!editingCase) return;

    const source = originalSource ?? editingCase;
    const updated = await apiService.updateCaseV2(editingCase.id, buildCaseUpdatePayload(source, patch), source);
    updateRows(rows => rows.map(item => item.id === updated.id ? updated : item));
    setEditingCase(null);
    setNotice('Дело обновлено.');
    setReloadToken((value) => value + 1);
  };

  const renderCaseCell = (columnKey: CaseColumnKey, item: ClientCase) => {
    switch (columnKey) {
      case 'caseNumber': {
        const number = item.caseNumber || `#${item.id}`;
        return (
          <button type="button" onClick={() => openCase(item)} title={number} className="block max-w-full truncate text-left font-semibold text-blue-700 hover:underline">
            {number}
          </button>
        );
      }
      case 'title':
        return (
          <div>
            <RegistryCellText value={item.title || 'Без названия'} className="font-medium text-slate-900" />
            {item.isUnderControl ? (
              <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                <ShieldAlert className="h-3 w-3 shrink-0" />
                На контроле
              </span>
            ) : null}
            {item.description ? (
              <div className="mt-1 line-clamp-2 break-words text-xs text-slate-500" title={item.description}>{item.description}</div>
            ) : null}
          </div>
        );
      case 'client':
        return <RegistryCellText value={getOwnerName(item)} />;
      case 'responsible':
        return <RegistryCellText value={getResponsibleName(item, responsibles)} />;
      case 'status':
        return (
          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${getStatusClass(item.status)}`}>
            {STATUS_LABELS[item.status] ?? item.status}
          </span>
        );
      case 'caseType':
        return <RegistryCellText value={item.caseType} />;
      case 'stage':
        return <RegistryCellText value={item.stage} />;
      case 'createdAt':
        return toRuDate(item.createdAt) || '—';
      case 'updatedAt':
        return formatProfileDateTime(item.auditUpdatedAt, timeZoneId) || '—';
      case 'startDate':
        return toRuDate(item.startDate) || '—';
      case 'dueDate':
        return toRuDate(item.dueDate) || '—';
      case 'lastViewedAt':
        return (
          <div>
            <div>{toRuDate(getResponsibleLastViewedAt(item)) || '—'}</div>
            {getResponsibleLastViewedByName(item) ? (
              <RegistryCellText value={getResponsibleLastViewedByName(item)} className="mt-1 text-xs text-slate-500" />
            ) : null}
          </div>
        );
      case 'feeAmount':
        return <span className="font-semibold text-slate-900">{typeof item.feeAmount === 'number' ? formatCurrencySmart(item.feeAmount).full : '—'}</span>;
      case 'priority':
        return (
          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${getPriorityClass(item.priority)}`}>
            {PRIORITY_LABELS[item.priority ?? ''] ?? item.priority ?? 'Обычный'}
          </span>
        );
      case 'court':
        return (
          <div>
            <RegistryCellText value={item.courtName} />
            {item.courtCaseNumber ? <RegistryCellText value={`№ ${item.courtCaseNumber}`} className="mt-1 text-xs text-slate-500" /> : null}
            {item.judicialUid ? <RegistryCellText value={`UID ${item.judicialUid}`} className="mt-1 text-xs font-semibold text-cyan-700" /> : null}
          </div>
        );
      case 'courtCaseNumber':
        return <RegistryCellText value={item.courtCaseNumber?.trim()} />;
      case 'contractNumber':
        return <RegistryCellText value={item.registryContractNumbers?.join(', ')} />;
      case 'nextHearingAt':
        return item.nextHearingAt ? formatProfileDateTime(item.nextHearingAt, timeZoneId) : '—';
      case 'incomeTotal':
        return <span className="font-semibold text-slate-900">{formatMoney(item.incomeTotal)}</span>;
      case 'overdueTaskCount':
        return item.taskSummaryVisibility === 'none'
          ? <span>Недоступно</span>
          : <span className={`font-semibold ${(item.overdueTaskCount ?? 0) > 0 ? 'text-rose-700' : 'text-slate-700'}`}>{item.overdueTaskCount ?? 0}{item.taskSummaryVisibility === 'partial' ? ' (доступные)' : ''}</span>;
      case 'progress':
        if (item.taskSummaryVisibility === 'none') return <span>Недоступно</span>;
        return (
          <div>
            <div className="font-semibold text-slate-900">{item.taskProgressPercent ?? 0}%</div>
            <div className="text-xs text-slate-500">
              {item.completedTaskCount ?? 0} / {(item.completedTaskCount ?? 0) + (item.openTaskCount ?? 0)}
              {item.taskSummaryVisibility === 'partial' ? ' · только доступные' : ''}
            </div>
          </div>
        );
      case 'activity': {
        const activity = getCaseActivityBadge(item);
        const nextControlTime = item.nextInactivityControlAt ? Date.parse(item.nextInactivityControlAt) : Number.NaN;
        const nextControlIsDue = Number.isFinite(nextControlTime) && nextControlTime <= Date.now();
        return (
          <div aria-label={`Автоконтроль: ${activity.label}. ${activity.hint}`} className="rounded-lg border border-slate-200 bg-white/80 p-2 shadow-sm">
            <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${activity.className}`}>
              {activity.label}
            </span>
            <div className="mt-1.5 text-xs font-medium leading-4 text-slate-600">{activity.hint}</div>
            <div className="mt-1 text-[11px] text-slate-500">
              Последняя: {formatProfileDateTime(getLatestCaseActivityAt(item), timeZoneId) || '—'}
            </div>
            {item.nextInactivityControlAt ? (
              <div className={`mt-1 text-[11px] font-semibold ${nextControlIsDue ? 'text-amber-700' : 'text-cyan-700'}`}>
                Следующая: {formatProfileDateTime(item.nextInactivityControlAt, timeZoneId)}
              </div>
            ) : null}
          </div>
        );
      }
      case 'incomePaid':
        return <span className="font-semibold text-emerald-700">{formatMoney(item.incomePaid)}</span>;
      case 'incomeOutstanding':
        return <span className={`font-semibold ${(item.incomeOutstanding ?? 0) > 0 ? 'text-rose-700' : 'text-slate-700'}`}>{formatMoney(item.incomeOutstanding)}</span>;
      case 'actions':
        return (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openCase(item)}
              aria-label="Открыть дело"
              title="Открыть дело"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 text-blue-700 hover:bg-blue-50">
              <Briefcase className="h-4 w-4" />
            </button>
            {canEditCases ? (
              <button
                type="button"
                onClick={() => setEditingCase(item)}
                aria-label="Редактировать дело"
                title="Редактировать дело"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-blue-200 text-blue-700 hover:bg-blue-50">
                <Pencil className="h-4 w-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void createTaskForCase(item)}
              disabled={creatingTaskCaseId !== null}
              aria-label="Создать задачу по делу"
              title="Создать задачу по делу"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-emerald-200 text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50">
              {creatingTaskCaseId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPlus className="h-4 w-4" />}
            </button>
            {canEditCases ? (
              <button
                type="button"
                onClick={() => void toggleCaseControl(item)}
                disabled={controlCaseId === item.id}
                aria-label={item.isUnderControl ? 'Снять дело с контроля' : 'Поставить дело на контроль'}
                title={item.isUnderControl ? 'Снять с контроля' : 'Поставить на контроль'}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-full border disabled:cursor-not-allowed disabled:opacity-50 ${item.isUnderControl ? 'border-rose-200 text-rose-700 hover:bg-rose-50' : 'border-slate-200 text-slate-500 hover:bg-rose-50 hover:text-rose-700'}`}>
                {controlCaseId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldAlert className="h-4 w-4" />}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => openOwner(item)}
              aria-label="Открыть владельца"
              title="Открыть владельца"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 text-slate-700 hover:bg-slate-50">
              <UserRound className="h-4 w-4" />
            </button>
            {canViewFinance ? (
              <button
                type="button"
                onClick={() => onOpenCaseFinance?.(item)}
                disabled={!onOpenCaseFinance}
                aria-label="Открыть финансы дела"
                title="Открыть финансы дела"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-indigo-200 text-indigo-700 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50">
                <WalletCards className="h-4 w-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void runCourtSyncForCase(item)}
              disabled={courtSyncCaseId === item.id}
              aria-label="Проверить суд по делу"
              title="Проверить суд по делу"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-cyan-200 text-cyan-700 hover:bg-cyan-50 disabled:cursor-not-allowed disabled:opacity-50">
              {courtSyncCaseId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </button>
            {canBulkEditCases ? (
              <button
                type="button"
                onClick={() => void archiveCase(item.id)}
                disabled={!canRunBulkUpdate || bulkSaving || item.status === 'Closed'}
                aria-label="В архив"
                title="В архив"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-amber-200 text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50">
                <Archive className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        );
      default:
        return null;
    }
  };

  const renderCaseMobileCard = (item: ClientCase) => {
    const overdueCount = item.overdueTaskCount ?? 0;
    const riskLabel = item.taskSummaryVisibility === 'none' ? 'Сведения недоступны'
      : item.taskSummaryVisibility === 'partial' ? `${overdueCount} просроч. среди доступных`
        : overdueCount > 0 ? `${overdueCount} просроч.` : item.status === 'Closed' ? 'Закрыто' : 'Без риска';

    return (
      <article key={item.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start gap-3">
          {canSelectCases ? (
            <SystemCheckbox
              type="checkbox"
              checked={selectedIdSet.has(item.id)}
              disabled={registryFiltersPending}
              onChange={() => toggleSelected(item.id)}
              aria-label={`Выбрать дело ${item.caseNumber || item.id}`}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <button type="button" onClick={() => openCase(item)} className="max-w-full break-words text-left font-semibold text-blue-700 hover:underline">
              {item.caseNumber || `#${item.id}`} · {item.title || 'Без названия'}
            </button>
            <div className="mt-1 break-words text-sm text-slate-600">{getOwnerName(item)}</div>
          </div>
        </div>

        <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Статус</div>
            <span className={`mt-1 inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${getStatusClass(item.status)}`}>
              {STATUS_LABELS[item.status] ?? item.status}
            </span>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Ответственный</div>
            <div className="mt-1 text-slate-700">{getResponsibleName(item, responsibles)}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Ближайший срок</div>
            <div className="mt-1 text-slate-700">{toRuDate(item.dueDate) || formatProfileDateTime(item.nextHearingAt, timeZoneId) || '—'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Индикатор риска</div>
            <div className={`mt-1 font-semibold ${overdueCount > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{riskLabel}</div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          {canViewFinance ? (
            <div className="text-sm text-slate-600">
              <span className="font-semibold text-slate-900">{formatMoney(item.feeAmount)}</span>
              {typeof item.incomeOutstanding === 'number' ? <span className="ml-2 text-rose-700">Долг: {formatMoney(item.incomeOutstanding)}</span> : null}
            </div>
          ) : <span />}
          {renderCaseCell('actions', item)}
        </div>
      </article>
    );
  };

  const startCreateCase = (selection: CounterpartySelection | null) => {
    if (!selection) return;
    setCaseDraft({
      id: 0,
      clientId: selection.kind === 'client' ? selection.id : null,
      legalEntityId: selection.kind === 'legalEntity' ? selection.id : null,
      client: selection.kind === 'client' ? (selection.client ?? null) : null,
      legalEntity: selection.kind === 'legalEntity' ? (selection.legalEntity ?? null) : null,
      title: selection.name ? `${selection.name} - новое дело` : '',
      description: '',
      status: 'Open',
      priority: 'normal',
      feeAmount: 0,
      createdAt: new Date().toISOString(),
    } as ClientCase);
  };

  const createCase = async (patch: Partial<ClientCase>) => {
    if (!caseDraft) return;

    const payload = {
      clientId: caseDraft.clientId ?? null,
      legalEntityId: caseDraft.legalEntityId ?? null,
      title: patch.title ?? caseDraft.title,
      description: patch.description ?? caseDraft.description ?? '',
      status: patch.status ?? caseDraft.status,
      caseNumber: patch.caseNumber ?? '',
      caseType: patch.caseType ?? '',
      stage: patch.stage ?? '',
      responsibleUserId: patch.responsibleUserId ?? null,
      startDate: patch.startDate ?? null,
      dueDate: patch.dueDate ?? null,
      feeAmount: patch.feeAmount ?? 0,
      courtClaimAmount: patch.courtClaimAmount ?? null,
      courtAwardedAmount: patch.courtAwardedAmount ?? null,
      courtStateFeeAmount: patch.courtStateFeeAmount ?? null,
      priority: patch.priority ?? 'normal',
      courtName: patch.courtName ?? '',
      ourCourtRole: patch.ourCourtRole ?? '',
      courtCaseNumber: patch.courtCaseNumber ?? '',
      judicialUid: patch.judicialUid ?? '',
      courtUrl: patch.courtUrl ?? '',
      nextHearingAt: patch.nextHearingAt ?? null,
      claimant: patch.claimant ?? '',
      claimantInn: patch.claimantInn ?? '',
      claimantOgrn: patch.claimantOgrn ?? '',
      defendant: patch.defendant ?? '',
      defendantInn: patch.defendantInn ?? '',
      defendantOgrn: patch.defendantOgrn ?? '',
      thirdParties: patch.thirdParties ?? '',
      representatives: patch.representatives ?? '',
      judgeName: patch.judgeName ?? '',
      courtroom: patch.courtroom ?? '',
      courtSecretaryContacts: patch.courtSecretaryContacts ?? '',
      claimFiledAt: patch.claimFiledAt ?? null,
      appealDeadlineAt: patch.appealDeadlineAt ?? null,
      motionDeadlineAt: patch.motionDeadlineAt ?? null,
      objectionDeadlineAt: patch.objectionDeadlineAt ?? null,
      documentsSummary: patch.documentsSummary ?? '',
      eventHistory: patch.eventHistory ?? '',
      strategy: patch.strategy ?? '',
    } as Omit<ClientCase, 'id' | 'createdAt' | 'payments'>;

    await apiService.createCaseV2(payload);
    setCaseDraft(null);
    setReloadToken((value) => value + 1);
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 lg:px-8">
      {caseTasks.dialog}
      <div className="mx-auto max-w-[1500px] space-y-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-100 text-blue-700">
                <Briefcase className="h-6 w-6" />
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Юридическая работа</p>
                <h1 className="text-3xl font-bold text-slate-900">Реестр дел</h1>
              </div>
            </div>
            <p className="mt-2 max-w-3xl text-sm text-slate-600">
              Общий журнал дел с ответственными, сроками, гонорарами и судебными реквизитами.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {allowCreate ? (
              <button
                type="button"
                onClick={() => {
                  if (canSelectCaseOwner) {
                    setOwnerPickerOpen(true);
                  }
                }}
                disabled={!canSelectCaseOwner}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">
                <Plus className="h-4 w-4" /> Создать дело
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setReloadToken((value) => value + 1)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
              <RefreshCw className="h-4 w-4" /> Обновить
            </button>
            {canExportRegistry ? (
              <>
                {CASE_REGISTRY_EXPORT_FORMATS.map((format) => {
                  const exporting = registryExportOwners[format.extension].busy;
                  return (
                    <button
                      key={format.extension}
                      type="button"
                      onClick={() => void exportRegistry(format)}
                      disabled={loading || registryFiltersPending || exporting}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                      {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} {format.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => void printRegistry()}
                  disabled={loading || registryFiltersPending || registryPrintOwner.busy}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                  {registryPrintOwner.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} Печать
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => setColumnsOpen((value) => !value)}
              className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium ${columnsOpen ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'}`}>
              <Settings2 className="h-4 w-4" /> Колонки
            </button>
          </div>
        </div>

        {columnsOpen ? (
          <TableColumnSettings
            title="Настройка колонок реестра дел"
            description="Выберите видимые колонки, измените порядок и ширину. Настройка сохраняется под пользователя."
            columns={caseColumnConfigs.map((column) => ({ key: column.key, label: column.label }))}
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
          />
        ) : null}

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex w-full flex-wrap rounded-lg bg-slate-100 p-1 sm:inline-flex sm:w-fit sm:flex-nowrap">
              {CASE_SCOPE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => changeCaseScope(option.value)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${caseScope === option.value ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  {option.label}
                </button>
              ))}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <SystemSelect
                value={selectedSavedViewId}
                disabled={!viewStorageKey || viewPrompt.busy}
                onChange={(event) => selectSavedView(event.target.value)}
                aria-label="Сохраненные представления"
                className="h-10 min-w-[220px] rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700">
                <option value="">Сохраненные представления</option>
                {savedViews.map((view) => (
                  <option key={view.id} value={view.id}>{view.name}</option>
                ))}
              </SystemSelect>
              <button
                type="button"
                onClick={saveCurrentView}
                disabled={!viewStorageKey || viewPrompt.busy}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100">
                <Bookmark className="h-4 w-4" /> Сохранить вид
              </button>
              <button
                type="button"
                onClick={deleteSelectedView}
                disabled={!selectedSavedViewId || viewPrompt.busy}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Удалить сохраненное представление">
                <Trash2 className="h-4 w-4" /> Удалить
              </button>
            </div>
          </div>
          <div className="mb-3 md:hidden">
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((value) => !value)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700">
              <Search className="h-4 w-4" />
              {mobileFiltersOpen ? 'Скрыть фильтры' : 'Показать фильтры'}
            </button>
          </div>
          <div className={`${mobileFiltersOpen ? 'grid' : 'hidden'} items-end gap-3 md:grid md:grid-cols-2 xl:grid-cols-6`}>
            <label className="relative xl:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                placeholder="Поиск по делу, клиенту, суду"
              />
            </label>
            <SystemSelect value={status} onChange={(event) => setStatus(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm">
              {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </SystemSelect>
            <input
              list="case-types"
              value={caseType}
              onChange={(event) => setCaseType(event.target.value)}
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm"
              placeholder="Тип дела"
            />
            <datalist id="case-types">
              {typeOptions.map((type) => <option key={type} value={type} />)}
            </datalist>
            <details className="relative min-w-0">
              <summary className="h-10 cursor-pointer truncate rounded-lg border border-slate-200 bg-white px-3 text-sm leading-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
                {responsibleUserIds.length > 0 ? `Ответственные: ${responsibleUserIds.length}` : 'Все ответственные'}
              </summary>
              <fieldset aria-label="Назначенные ответственные" className="absolute z-20 mt-1 grid max-h-60 w-full min-w-48 gap-2 overflow-auto rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
                {responsibleUserIds.length > 0 ? (
                  <button type="button" onClick={() => setResponsibleUserIds([])} className="justify-self-start text-left text-xs font-medium text-blue-700 underline">
                    Сбросить выбор ответственных
                  </button>
                ) : null}
                {responsibles.map((responsible) => {
                  const checked = selectedResponsibleIds.has(responsible.id);
                  return (
                    <label key={responsible.id} className="flex min-w-0 items-start gap-2 break-words text-sm text-slate-700">
                      <SystemCheckbox
                        checked={checked}
                        disabled={!checked && responsibleUserIds.length >= MAX_REGISTRY_RESPONSIBLES}
                        onChange={(event) => {
                          const select = event.target.checked;
                          setResponsibleUserIds((current) => {
                            if (!select) return current.filter((id) => id !== responsible.id);
                            if (current.includes(responsible.id) || current.length >= MAX_REGISTRY_RESPONSIBLES) return current;
                            return [...current, responsible.id];
                          });
                        }}
                      />
                      <span className="min-w-0">{responsible.fullName}</span>
                    </label>
                  );
                })}
                {responsibles.length === 0 ? <span className="text-sm text-slate-500">Нет доступных сотрудников</span> : null}
              </fieldset>
            </details>
            <SystemSelect value={priority} onChange={(event) => setPriority(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm">
              {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </SystemSelect>
            <SystemSelect aria-label="Фильтр активности дела" value={activityFilter} onChange={(event) => setActivityFilter(event.target.value as CaseActivityFilter)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm">
              {CASE_ACTIVITY_FILTER_OPTIONS.map((option) => <option key={option.value} value={option.value} disabled={canFilterActivity === false && option.value !== 'all'}>{option.label}</option>)}
            </SystemSelect>
            <input
              aria-label="Стадия дела"
              placeholder="Точное название стадии"
              maxLength={160}
              value={stage}
              onChange={(event) => setStage(event.target.value)}
              className="h-10 min-w-0 rounded-lg border border-slate-200 bg-white px-3 text-sm"
            />
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Срок с</span>
              <SystemDateInput type="date" aria-label="Срок с" value={dueFrom} max={dueTo || undefined} onChange={(event) => setDueFrom(event.target.value)} />
            </label>
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Срок по</span>
              <SystemDateInput type="date" aria-label="Срок по" value={dueTo} min={dueFrom || undefined} onChange={(event) => setDueTo(event.target.value)} />
            </label>
            {canFilterActivity === false ? <p className="text-xs text-slate-600">Фильтр активности доступен при полном доступе к задачам и заявкам.</p> : null}
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Создано с</span>
              <SystemDateInput type="date" aria-label="Создано с" value={createdFrom} max={createdTo || undefined} onChange={(event) => setCreatedFrom(event.target.value)} />
            </label>
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Создано по</span>
              <SystemDateInput type="date" aria-label="Создано по" value={createdTo} min={createdFrom || undefined} onChange={(event) => setCreatedTo(event.target.value)} />
            </label>
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Обновлено с</span>
              <SystemDateInput type="date" aria-label="Обновлено с" value={updatedFrom} max={updatedTo || undefined} onChange={(event) => setUpdatedFrom(event.target.value)} />
            </label>
            <label className="min-w-0 text-xs text-slate-600">
              <span className="mb-1 block">Обновлено по</span>
              <SystemDateInput type="date" aria-label="Обновлено по" value={updatedTo} min={updatedFrom || undefined} onChange={(event) => setUpdatedTo(event.target.value)} />
            </label>
          </div>

          <details className="mt-3 rounded-lg border border-slate-200 px-3">
            <summary className="cursor-pointer py-2 text-sm font-medium text-slate-700">
              Номер, название, клиент и суд
            </summary>
            <div className="grid gap-3 pb-3 sm:grid-cols-2 xl:grid-cols-4">
              {CASE_TEXT_FILTER_FIELDS.filter(({ key }) => canViewContracts || key !== 'contractNumber').map(({ key, label, maxLength }) => (
                <label key={key} className="min-w-0 text-xs text-slate-600">
                  <span className="mb-1 block">{label}</span>
                  <input
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                    value={textFilters[key]}
                    maxLength={maxLength}
                    onChange={(event) => {
                      const value = event.target.value;
                      setTextFilters((current) => ({ ...current, [key]: value }));
                    }}
                  />
                </label>
              ))}
              <label className="min-w-0 text-xs text-slate-600">
                <span className="mb-1 block">Заседание с</span>
                <SystemDateInput type="date" aria-label="Заседание с" value={hearingFrom} max={hearingTo || undefined} onChange={(event) => setHearingFrom(event.target.value)} />
              </label>
              <label className="min-w-0 text-xs text-slate-600">
                <span className="mb-1 block">Заседание по</span>
                <SystemDateInput type="date" aria-label="Заседание по" value={hearingTo} min={hearingFrom || undefined} onChange={(event) => setHearingTo(event.target.value)} />
              </label>
            </div>
          </details>

          {canViewFinance ? (
            <details className="mt-3 rounded-lg border border-slate-200 px-3">
              <summary className="cursor-pointer py-2 text-sm font-medium text-slate-700">Счета, оплата и долг</summary>
              <div className="grid gap-3 pb-3 sm:grid-cols-2 xl:grid-cols-6">
                {PAYMENT_FILTER_FIELDS.map(({ key, label }) => (
                  <label key={key} className="min-w-0 text-xs text-slate-600">
                    <span className="mb-1 block">{label}</span>
                    <input
                      type="number"
                      step="0.01"
                      className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"
                      value={paymentRanges[key]}
                      onChange={(event) => {
                        const value = event.target.value;
                        setPaymentRanges((current) => ({ ...current, [key]: value }));
                      }}
                    />
                  </label>
                ))}
              </div>
            </details>
          ) : null}

          <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-6">
            <SystemDateInput type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm" aria-label="Дата с" />
            <SystemDateInput type="date" value={to} onChange={(event) => setTo(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm" aria-label="Дата по" />
            {canViewFinance ? (
              <>
                <input type="number" min="0" value={minFee} onChange={(event) => setMinFee(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm" placeholder="Гонорар от" />
                <input type="number" min="0" value={maxFee} onChange={(event) => setMaxFee(event.target.value)} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm" placeholder="Гонорар до" />
              </>
            ) : null}
            <SystemSelect value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))} className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm">
              {[25, 50, 100, 200].map((size) => <option key={size} value={size}>{size} строк</option>)}
            </SystemSelect>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCaseScope('all');
                setActivityFilter('all');
                setStatus('');
                setCaseType('');
                setStage('');
                setResponsibleUserIds([]);
                setPriority('');
                setFrom('');
                setTo('');
                setDueFrom('');
                setDueTo('');
                setCreatedFrom('');
                setCreatedTo('');
                setUpdatedFrom('');
                setUpdatedTo('');
                setTextFilters(EMPTY_CASE_TEXT_FILTERS);
                setHearingFrom('');
                setHearingTo('');
                setMinFee('');
                setMaxFee('');
                setPaymentRanges(EMPTY_PAYMENT_RANGES);
                setSelectedSavedViewId('');
                changePage(1);
              }}
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100">
              Сбросить
            </button>
          </div>
        </div>

        {canManageCaseAccess && (accessRequestsLoading || accessRequestsError || accessRequests.length > 0) ? (
          <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 shadow-sm">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-amber-950">
                  <LockKeyhole className="h-4 w-4" />
                  Запросы доступа к скрытым делам
                </div>
                {accessRequestsError ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-amber-900">
                    <p role="alert">{accessRequestsError}</p>
                    <button type="button" onClick={() => setAccessRequestsAttempt(value => value + 1)}
                      className="font-semibold underline">Обновить запросы доступа</button>
                  </div>
                ) : (
                  <div className="mt-1 text-xs text-amber-800">
                    {accessRequestsLoading ? 'Проверяем ожидающие запросы...' : `Ожидает решения: ${accessRequests.length}`}
                  </div>
                )}
              </div>
            </div>
            {accessRequests.length > 0 ? (
              <div className="mt-3 grid gap-3 xl:grid-cols-2">
                {accessRequests.map((request) => {
                  const caseLabel = request.caseNumber ? `№ ${request.caseNumber}` : `#${request.clientCaseId}`;
                  const resolving = resolvingAccess?.scope === accessRequestScope && resolvingAccess.ids.includes(request.clientCaseId);
                  return (
                    <article key={request.clientCaseId} className="rounded-lg border border-amber-200 bg-white p-3">
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onOpenCase?.(request.clientCaseId)}
                            className="text-left text-sm font-semibold text-blue-700 hover:underline">
                            {caseLabel} · {request.title || 'Без названия'}
                          </button>
                          <div className="mt-1 text-xs text-slate-600">
                            {request.ownerName || 'Владелец не указан'} · ответственный: {request.responsibleName || 'не указан'}
                          </div>
                          <div className="mt-1 text-xs text-slate-500">
                            Запросил: {request.requestedByUserName || 'пользователь'} · {toRuDate(request.requestedAt) || 'дата не указана'}
                          </div>
                          {request.reason ? <div className="mt-2 text-sm text-slate-700">{request.reason}</div> : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenCase?.(request.clientCaseId)}
                            className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100">
                            Открыть
                          </button>
                          <button
                            type="button"
                            onClick={() => void resolveAccessRequest(request, true)}
                            disabled={resolving}
                            className="h-9 rounded-lg bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
                            Разрешить
                          </button>
                          <button
                            type="button"
                            onClick={() => void resolveAccessRequest(request, false)}
                            disabled={resolving}
                            className="h-9 rounded-lg border border-rose-200 bg-rose-50 px-3 text-sm font-medium text-rose-700 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50">
                            Отклонить
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}

        {!loading && !registryFiltersPending && total > 0 && statusChart.length > 0 ? (
          <section aria-label="Дела по статусам" className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-slate-100">
              {statusChart.map(({ value, count }) => (
                <span key={value} className={CASE_STATUS_CHART_COLORS[value]} style={{ width: `${count / total * 100}%` }} />
              ))}
            </div>
            <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-700">
              {statusChart.map(({ value, label, count }) => (
                <div key={value} className="flex items-center gap-2">
                  <dt className="flex items-center gap-2">
                    <span aria-hidden="true" className={`h-2 w-2 rounded-full ${CASE_STATUS_CHART_COLORS[value]}`} />
                    {label}
                  </dt>
                  <dd className="font-semibold tabular-nums">{count}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}

        {canViewFinance && items.some((item) => item.hasCompletePaymentVisibility === false) ? (
          <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            В реестре показаны только доступные вам платежи. Суммы по отдельным делам и выбранной группе могут быть неполными.
          </div>
        ) : null}

        {canSelectCases && total > items.length && total <= MAX_REGISTRY_SELECTED_CASES && selectedIds.length < total ? (
          <div className="flex justify-start">
            <button
              type="button"
              onClick={() => void selectAllMatchingCases()}
              disabled={loading || registryFiltersPending || bulkSaving}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
              Выбрать все дела ({total})
            </button>
          </div>
        ) : null}

        {canSelectCases && selectedIds.length > 0 ? (
          <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4 shadow-sm">
            <div className="flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-center">
              <div className="text-sm font-semibold text-blue-900">
                Выбрано дел: {selectedIds.length}
              </div>
              {canViewFinance && selectedItems.length === selectedIds.length ? (
                <div className="grid gap-1 text-xs text-blue-900 sm:grid-cols-3">
                  <span>Гонорар: {formatCurrencySmart(selectedSummary.feeAmount).full}</span>
                  <span>Оплачено: {formatCurrencySmart(selectedSummary.incomePaid).full}</span>
                  <span>Долг: {formatCurrencySmart(selectedSummary.incomeOutstanding).full}</span>
                </div>
              ) : null}
              {canBulkEditCases ? (
                <>
                  {bulkResponsibleUserId && (
                    <p role="status" className="text-sm text-amber-900 xl:basis-full">
                      Ответственный сменится в выбранных делах. Проверьте исполнителей задач, доверенности и согласования отдельно.
                    </p>
                  )}
                  <SystemSelect
                    value={bulkStatus}
                    onChange={(event) => setBulkStatus(event.target.value)}
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm">
                    <option value="">Не менять статус</option>
                    {STATUS_OPTIONS.filter((option) => option.value).map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </SystemSelect>
                  <SystemSelect
                    value={bulkResponsibleUserId}
                    onChange={(event) => setBulkResponsibleUserId(event.target.value)}
                    aria-label="Массово сменить ответственного"
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm">
                    <option value="">Не менять ответственного</option>
                    {responsibles.map((responsible) => (
                      <option key={responsible.id} value={responsible.id}>{responsible.fullName}</option>
                    ))}
                  </SystemSelect>
                  <input
                    value={bulkStage}
                    onChange={(event) => setBulkStage(event.target.value)}
                    aria-label="Массово сменить стадию"
                    placeholder="Не менять стадию"
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm"
                  />
                  <SystemSelect
                    value={bulkPriority}
                    onChange={(event) => setBulkPriority(event.target.value)}
                    aria-label="Массово сменить приоритет"
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm">
                    <option value="">Не менять приоритет</option>
                    {PRIORITY_OPTIONS.filter((option) => option.value).map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </SystemSelect>
                  <SystemSelect
                    value={bulkControlState}
                    onChange={(event) => setBulkControlState(event.target.value as 'keep' | 'on' | 'off')}
                    aria-label="Массово изменить контроль"
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm">
                    <option value="keep">Не менять контроль</option>
                    <option value="on">Поставить на контроль</option>
                    <option value="off">Снять с контроля</option>
                  </SystemSelect>
                  <SystemSelect
                    value={bulkReminderState}
                    onChange={(event) => setBulkReminderState(event.target.value as 'keep' | 'on' | 'off')}
                    aria-label="Массово изменить напоминания о бездействии"
                    className="h-10 rounded-lg border border-blue-100 bg-white px-3 text-sm">
                    <option value="keep">Не менять напоминания</option>
                    <option value="on">Включить напоминания</option>
                    <option value="off">Отключить напоминания</option>
                  </SystemSelect>
                  {bulkReminderState === 'off' ? (
                    <input
                      value={bulkReminderReason}
                      onChange={(event) => setBulkReminderReason(event.target.value)}
                      aria-label="Причина отключения напоминаний"
                      required={bulkReminderReasonRequired}
                      placeholder="Причина отключения напоминаний"
                      maxLength={1000}
                      className="h-10 min-w-0 rounded-lg border border-blue-100 bg-white px-3 text-sm"
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void applyBulkUpdate()}
                    disabled={!canRunBulkUpdate || bulkSaving || !canApplyBulkUpdate}
                    className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                    {bulkSaving ? 'Сохраняем...' : 'Применить'}
                  </button>
                </>
              ) : null}
              {canExportCases ? CASE_REGISTRY_EXPORT_FORMATS.map((format) => (
                <button
                  key={format.extension}
                  type="button"
                  onClick={() => void exportSelectedCases(format)}
                  disabled={registryFiltersPending || bulkSaving}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-blue-100 bg-white px-4 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50">
                  <Download className="h-4 w-4" /> {format.label} выбранных
                </button>
              )) : null}
              {canBulkEditCases ? (
                <button
                  type="button"
                  onClick={() => void archiveSelectedCases()}
                  disabled={!canRunBulkUpdate || bulkSaving || selectedIds.length === 0}
                  className="h-10 rounded-lg border border-amber-200 bg-amber-50 px-4 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50">
                  В архив
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                disabled={bulkSaving}
                className="h-10 rounded-lg border border-blue-100 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                Снять выбор
              </button>
            </div>
          </div>
        ) : null}

        {bulkRefreshRequired ? (
          <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{REGISTRY_BULK_REFRESH_MESSAGE}</div>
        ) : null}
        {viewError || !storedViews ? (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {viewError ?? VIEW_READ_ERROR}
          </div>
        ) : null}
        {error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
        ) : null}
        {notice ? (
          <div className="rounded-xl border border-cyan-200 bg-cyan-50 px-4 py-3 text-sm text-cyan-800">{notice}</div>
        ) : null}

        <div className="space-y-3 md:hidden">
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
            <span className="font-semibold text-slate-900">Краткий список дел</span>
            <span>Найдено: {total}</span>
          </div>
          {loading ? (
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
              <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Загрузка дел...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">По текущим фильтрам дел нет.</div>
          ) : (
            items.map(renderCaseMobileCard)
          )}
          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
            <button
              type="button"
              onClick={() => changePage(Math.max(1, page - 1))}
              disabled={page <= 1 || loading || registryFiltersPending}
              className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
              Назад
            </button>
            <span>{page} / {totalPages}</span>
            <button
              type="button"
              onClick={() => changePage(Math.min(totalPages, page + 1))}
              disabled={page >= totalPages || loading || registryFiltersPending}
              className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
              Вперёд
            </button>
          </div>
        </div>

        <div className="hidden overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm md:block">
          <div className="overflow-x-auto">
            <table className="table-fixed text-left text-sm" style={{ width: getTableWidth(canSelectCases ? 48 : 0), minWidth: '100%' }}>
              <colgroup>
                {canSelectCases ? <col style={{ width: 48 }} /> : null}
                {visibleCaseColumns.map((column) => <col key={column.key} style={{ width: getColumnWidth(column.key) }} />)}
              </colgroup>
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
                <tr>
                  {canSelectCases ? (
                    <th className="px-4 py-2">
                      <SystemCheckbox
                        type="checkbox"
                        checked={allPageSelected}
                        disabled={loading || registryFiltersPending}
                        onChange={togglePageSelected}
                        aria-label="Выбрать все дела на странице"
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                    </th>
                  ) : null}
                  {visibleCaseColumns.map((column) => (
                    <th key={column.key} className="relative px-4 py-2">
                      {column.sortKey ? (
                        <button type="button" onClick={() => changeSort(column.sortKey!)} className="flex max-w-full items-center gap-1 hover:text-slate-900">
                          <span title={column.label} className="truncate">{column.label}</span>
                          <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
                        </button>
                      ) : (
                        <RegistryCellText value={column.label} />
                      )}
                      <div
                        role="separator"
                        aria-label={`Изменить ширину колонки ${column.label}`}
                        onMouseDown={(event) => handleResizeStart(column.key, event)}
                        className="absolute right-0 top-2 h-7 w-1 cursor-col-resize rounded bg-transparent hover:bg-blue-300"
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={visibleCaseColumns.length + (canSelectCases ? 1 : 0)} className="px-4 py-12 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Загрузка дел...</span>
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={visibleCaseColumns.length + (canSelectCases ? 1 : 0)} className="px-4 py-12 text-center text-slate-500">По текущим фильтрам дел нет.</td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr
                      key={item.id}
                      onContextMenu={(event) => openCaseContextMenu(event, item)}
                      className="align-top hover:bg-slate-50">
                      {canSelectCases ? (
                        <td className="px-4 py-2">
                          <SystemCheckbox
                            type="checkbox"
                            checked={selectedIdSet.has(item.id)}
                            disabled={registryFiltersPending}
                            onChange={() => toggleSelected(item.id)}
                            aria-label={`Выбрать дело ${item.caseNumber || item.id}`}
                            className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                          />
                        </td>
                      ) : null}
                      {visibleCaseColumns.map((column) => (
                        <td key={column.key} className="px-4 py-2 text-slate-700">
                          {renderCaseCell(column.key, item)}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-3 text-sm text-slate-600 sm:flex-row sm:items-center sm:justify-between">
            <div>Найдено: {total}</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => changePage(Math.max(1, page - 1))}
                disabled={page <= 1 || loading || registryFiltersPending}
                className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
                Назад
              </button>
              <span>{page} / {totalPages}</span>
              <button
                type="button"
                onClick={() => changePage(Math.min(totalPages, page + 1))}
                disabled={page >= totalPages || loading || registryFiltersPending}
                className="rounded-lg border border-slate-200 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
                Вперёд
              </button>
            </div>
          </div>
        </div>
      </div>

      <CounterpartyPickerModal
        open={ownerPickerOpen}
        title="Выбор владельца дела"
        counterpartyRole="client"
        allowedScopes={allowedOwnerScopes}
        onClose={() => setOwnerPickerOpen(false)}
        onSelect={startCreateCase}
      />

      {caseDraft ? (
        <CaseModal
          isOpen
          caseData={caseDraft}
          responsibles={responsibles}
          onClose={() => setCaseDraft(null)}
          onSave={createCase}
          allowEdit={allowCreate}
          canViewFinance={canViewFinance}
          canUseContactRelatedParties={canViewClients}
          canUseLegalEntityRelatedParties={canViewLegalEntities}
        />
      ) : null}
      {editingCase ? (
        <CaseModal
          isOpen
          caseData={editingCase}
          responsibles={responsibles}
          onClose={() => setEditingCase(null)}
          onSave={updateCase}
          onPositionReviewed={(review) => {
            setEditingCase((current) => current ? { ...current, ...review } : current);
            updateRows(rows => rows.map(item => item.id === editingCase.id ? { ...item, ...review } : item));
          }}
          onNextHearingConfirmed={(confirmation) => {
            setEditingCase((current) => current ? { ...current, ...confirmation } : current);
            updateRows(rows => rows.map(item => item.id === editingCase.id ? { ...item, ...confirmation } : item));
          }}
          allowEdit={canEditCases}
          canViewFinance={canViewFinance}
          canUseContactRelatedParties={canViewClients}
          canUseLegalEntityRelatedParties={canViewLegalEntities}
        />
      ) : null}
      {caseContextMenu ? (
        <div
          role="menu"
          aria-label={`Действия по делу ${caseContextMenu.item.caseNumber || caseContextMenu.item.id}`}
          className="fixed z-[1200] w-[250px] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-sm shadow-xl"
          style={{ left: caseContextMenu.x, top: caseContextMenu.y }}>
          <button
            type="button"
            role="menuitem"
            onClick={() => runContextMenuAction(() => openCase(caseContextMenu.item))}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50">
            <Briefcase className="h-4 w-4 text-blue-700" /> Открыть карточку
          </button>
          {canEditCases ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => runContextMenuAction(() => setEditingCase(caseContextMenu.item))}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50">
              <Pencil className="h-4 w-4 text-blue-700" /> Редактировать дело
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => runContextMenuAction(() => void createTaskForCase(caseContextMenu.item))}
            disabled={creatingTaskCaseId !== null}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
            <ClipboardPlus className="h-4 w-4 text-emerald-700" /> Создать задачу
          </button>
          {canEditCases ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => runContextMenuAction(() => void toggleCaseControl(caseContextMenu.item))}
              disabled={controlCaseId === caseContextMenu.item.id}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50">
              <ShieldAlert className="h-4 w-4 text-rose-700" /> {caseContextMenu.item.isUnderControl ? 'Снять с контроля' : 'Поставить на контроль'}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => runContextMenuAction(() => openOwner(caseContextMenu.item))}
            disabled={
              (!caseContextMenu.item.clientId || !canViewClients)
              && (!caseContextMenu.item.legalEntityId || !canViewLegalEntities)
            }
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
            <UserRound className="h-4 w-4 text-slate-700" /> Открыть владельца
          </button>
          {canViewFinance ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => runContextMenuAction(() => onOpenCaseFinance?.(caseContextMenu.item))}
              disabled={!onOpenCaseFinance}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
              <WalletCards className="h-4 w-4 text-indigo-700" /> Финансы дела
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => runContextMenuAction(() => void runCourtSyncForCase(caseContextMenu.item))}
            disabled={courtSyncCaseId === caseContextMenu.item.id}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
            <RefreshCw className="h-4 w-4 text-cyan-700" /> Проверить суд
          </button>
          {canBulkEditCases ? (
            <>
              <div className="my-1 border-t border-slate-100" />
              <button
                type="button"
                role="menuitem"
                onClick={() => runContextMenuAction(() => void archiveCase(caseContextMenu.item.id))}
                disabled={!canRunBulkUpdate || bulkSaving || caseContextMenu.item.status === 'Closed'}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50">
                <Archive className="h-4 w-4" /> В архив
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
