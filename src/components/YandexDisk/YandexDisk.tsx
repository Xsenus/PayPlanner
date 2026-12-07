import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemSelect } from '../ui/SystemSelect';
import {
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Edit3,
  File,
  Folder,
  KeyRound,
  Loader2,
  LogIn,
  MoveRight,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  TestTube2,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { ChangeEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiService,
  ApiHttpFailure,
  type UpsertYandexDiskConnectionRequest,
  type UpdateYandexDiskCrmSyncSettingsRequest,
  type YandexDiskCapacityDto,
  type YandexDiskConnectionDto,
  type YandexDiskConnectionTestDto,
  type YandexDiskConnectionsOverviewDto,
  type YandexDiskCrmSyncPreviewDto,
  type YandexDiskCrmSyncSettingsDto,
  type YandexDiskCrmSyncStatusReportDto,
  type YandexDiskListResponseDto,
  type YandexDiskResourceDto,
} from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useDialog } from '../../hooks/useDialog';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useToast } from '../../hooks/useToast';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent, type AuthSessionIdentity } from '../../services/authService';
import { defaultRestrictedMenuPermissions } from '../../types/permissions';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { awaitOwnedUiResult } from '../../utils/StaleUiOperationError';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { TextPromptModal } from '../ui/TextPromptModal';

type YandexDiskProps = {
  embedded?: boolean;
};

const oauthRequestTimeoutMs = 10_000;
const oauthPollingLifetimeMs = 15 * 60 * 1000;

type YandexDiskSessionProps = YandexDiskProps & {
  session: AuthSessionIdentity;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
};

type YandexDiskTab = 'connections' | 'files' | 'sync' | 'logs';
type YandexDiskMode = 'overview' | 'form';
type DiskTextEditor = { read: DocumentDeliveryRead; connectionId: string; path: string; content: string };
type DiskFilePicker = { read: DocumentDeliveryRead; connectionId: string; folderPath: string };
type PathDialogDraft = { value: string } & (
  | { mode: 'folder'; item?: never }
  | { mode: 'copy' | 'move'; item: YandexDiskResourceDto }
);

type PathDialogState = PathDialogDraft & {
  read: DocumentDeliveryRead;
  connectionId: string;
  folderPath: string;
  error?: string | null;
};

type FilePosition = {
  connectionId: string;
  path: string;
  offset: number;
};

type FilePageResult = { request: FilePosition; data: YandexDiskListResponseDto | null };
type CapacityCheck = { read: DocumentDeliveryRead } & ({ data: YandexDiskCapacityDto } | { error: string });

const filesPageSize = 100;
const capacityTimeoutMs = 10_000;

type ConnectionDraft = UpsertYandexDiskConnectionRequest & {
  id?: string | null;
  name: string;
  rootPath: string;
  oAuthToken: string;
  isEnabled: boolean;
  isReadOnly: boolean;
};

const defaultCrmSyncDraft: UpdateYandexDiskCrmSyncSettingsRequest = {
  enabled: false,
  syncInvoices: true,
  syncActs: true,
  syncContracts: true,
  syncCaseDocuments: true,
  syncTaskFiles: false,
  overwriteExisting: false,
  conflictResolutionMode: 'yandexDiskMaster',
  folderTemplate: 'CRM/{clientName}/{caseNumber}/{documentType}',
  fileNameTemplate: '{documentDate}-{documentNumber}-{documentTitle}',
};

function joinPath(directory: string, name: string) {
  const cleanName = name.trim().replace(/^\/+/, '');
  if (!cleanName) return directory || '/';
  if (!directory || directory === '/') return `/${cleanName}`;
  return `${directory.replace(/\/+$/, '')}/${cleanName}`;
}

function parentPath(path: string) {
  const normalized = path === '/' ? '/' : path.replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index <= 0 ? '/' : normalized.slice(0, index);
}

function normalizeTargetPath(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function formatSize(size?: number | null) {
  if (size == null) return '-';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = size;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: unitIndex === 0 ? 0 : 1 })} ${units[unitIndex]}`;
}

function formatDate(value?: string | null, timeZoneId?: string | null) {
  if (!value) return '-';
  return formatDateTimeInTimeZone(value, timeZoneId) || value;
}

function appendYandexDiskHint(message: string, hint: string) {
  const normalized = message.toLowerCase();
  const hintStart = hint.slice(0, 32).toLowerCase();
  return normalized.includes(hintStart) ? message : `${message} ${hint}`;
}

function extractYandexDiskErrorMessage(error: unknown, fallback: string) {
  const message = extractDisplayErrorMessage(error, fallback);
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const normalized = `${message} ${raw}`.toLowerCase();

  if (normalized.includes('oauth') || normalized.includes('unauthorized') || normalized.includes('401')) {
    return appendYandexDiskHint(message, 'Проверьте OAuth-токен Я.Диска и сохраните подключение заново.');
  }

  if (normalized.includes('forbidden') || normalized.includes('403') || normalized.includes('доступ')) {
    return appendYandexDiskHint(message, 'Проверьте права токена на операции с файлами Яндекс.Диска.');
  }

  if (normalized.includes('quota') || normalized.includes('insufficient') || normalized.includes('мест')) {
    return appendYandexDiskHint(message, 'Освободите место на Яндекс.Диске или подключите другой аккаунт.');
  }

  return message;
}

function emptyDraft(): ConnectionDraft {
  return {
    id: null,
    name: 'Яндекс.Диск',
    rootPath: 'disk:/PayPlanner',
    oAuthToken: '',
    isEnabled: true,
    isReadOnly: false,
  };
}

function draftFromConnection(connection: YandexDiskConnectionDto): ConnectionDraft {
  return {
    id: connection.id,
    name: connection.name,
    rootPath: connection.rootPath || 'disk:/PayPlanner',
    oAuthToken: '',
    isEnabled: connection.isEnabled,
    isReadOnly: connection.isReadOnly === true,
  };
}

function statusBadge(connection: YandexDiskConnectionDto) {
  if (connection.requiresReconnect) {
    return <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">Нужно переподключить</span>;
  }

  if (!connection.isEnabled) {
    return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Выключено</span>;
  }

  if (!connection.isConfigured) {
    return <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">Нужен токен</span>;
  }

  return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Включено</span>;
}

function iconButtonClass(tone: 'default' | 'primary' | 'success' | 'danger' = 'default') {
  const base = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-55';
  switch (tone) {
    case 'primary':
      return `${base} border-sky-600 bg-sky-600 text-white shadow-sm hover:bg-sky-700`;
    case 'success':
      return `${base} border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100`;
    case 'danger':
      return `${base} border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100`;
    default:
      return `${base} border-slate-300 bg-white text-slate-700 shadow-sm hover:bg-slate-100`;
  }
}

function cardIconButtonClass(tone: 'default' | 'success' | 'danger' = 'default') {
  const base = 'inline-flex h-9 w-9 items-center justify-center rounded-lg border text-sm transition disabled:cursor-not-allowed disabled:opacity-55';
  switch (tone) {
    case 'success':
      return `${base} border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100`;
    case 'danger':
      return `${base} border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100`;
    default:
      return `${base} border-slate-300 bg-white text-slate-700 shadow-sm hover:bg-slate-100`;
  }
}

function cardActionButton({
  label,
  icon,
  onClick,
  tone = 'default',
  disabled = false,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  tone?: 'default' | 'success' | 'danger';
  disabled?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={label} aria-label={label} className={cardIconButtonClass(tone)}>
      {icon}
    </button>
  );
}

export function YandexDisk({ embedded = false }: YandexDiskProps = {}) {
  const { user } = useAuth();
  const rolePermissions = useRolePermissions(user?.role?.id);
  const isAdminRole = (user?.role?.name ?? '').toLowerCase() === 'admin';
  const permissions = rolePermissions.yandexDisk ?? defaultRestrictedMenuPermissions;
  const canView = isAdminRole || permissions.canView;
  const canCreate = isAdminRole || permissions.canCreate;
  const canEdit = isAdminRole || permissions.canEdit;
  const canDelete = isAdminRole || permissions.canDelete;
  const canExport = isAdminRole || permissions.canExport;
  const session = captureAuthSessionIdentity();

  if (!canView || !session.authenticated) {
    return (
      <div className={embedded ? 'w-full' : 'p-6'}>
        <div className="rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-700">
          Недостаточно прав для просмотра Я.Диска.
        </div>
      </div>
    );
  }

  return (
    <YandexDiskSession
      key={JSON.stringify([session, user?.id, user?.role?.id, canCreate, canEdit, canDelete, canExport])}
      embedded={embedded}
      session={session}
      canCreate={canCreate}
      canEdit={canEdit}
      canDelete={canDelete}
      canExport={canExport}
    />
  );
}

function YandexDiskSession({ embedded, session, canCreate, canEdit, canDelete, canExport }: YandexDiskSessionProps) {
  const toast = useToast();
  const { confirm } = useDialog();
  const timeZoneId = useUserTimeZone();
  const canTestConnection = canEdit && canCreate && canDelete && canExport;
  const viewOwner = useAsyncOperationOwner('yandex-disk');
  const captureView = () => {
    const epoch = viewOwner.capture();
    return () => viewOwner.isCurrent(epoch) && isAuthSessionIdentityCurrent(session);
  };

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const filePickerRef = useRef<DiskFilePicker | null>(null);
  const activeFileRequestRef = useRef<FilePosition | null>(null);
  const fileContentRequests = useRef(new Set<AbortController>());
  const capacityRequest = useRef<AbortController | null>(null);
  const oauthPopupRef = useRef<Window | null>(null);
  const oauthPollRef = useRef<number | null>(null);
  const oauthOperationRef = useRef<AbortController | null>(null);
  const overviewRequest = useRef<AbortController | null>(null);
  const syncRequest = useRef<AbortController | null>(null);
  const [overview, setOverview] = useState<YandexDiskConnectionsOverviewDto | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<YandexDiskTab>('connections');
  const [mode, setMode] = useState<YandexDiskMode>('overview');
  const [draft, setDraft] = useState<ConnectionDraft>(() => emptyDraft());
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [filePosition, setFilePosition] = useState<FilePosition | null>(null);
  const [filePage, setFilePage] = useState<FilePageResult | null>(null);
  const [capacityCheck, setCapacityCheck] = useState<CapacityCheck | null>(null);
  const [connectionTest, setConnectionTest] = useState<YandexDiskConnectionTestDto | null>(null);
  const [crmSyncPreview, setCrmSyncPreview] = useState<YandexDiskCrmSyncPreviewDto | null>(null);
  const [crmSyncStatus, setCrmSyncStatus] = useState<YandexDiskCrmSyncStatusReportDto | null>(null);
  const [crmSyncDraft, setCrmSyncDraft] = useState<UpdateYandexDiskCrmSyncSettingsRequest>(defaultCrmSyncDraft);
  const [openedEditor, setEditor] = useState<DiskTextEditor | null>(null);
  const [openedPathDialog, setPathDialog] = useState<PathDialogState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingAction, setLoadingAction] = useState(false);
  const [savingConnection, setSavingConnection] = useState(false);
  const [connectingOAuth, setConnectingOAuth] = useState(false);
  const [syncReady, setSyncReady] = useState(false);
  const [syncLoading, setSyncLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [savingSync, setSavingSync] = useState(false);

  const connections = useMemo(() => overview?.connections ?? [], [overview]);
  const oauthCallbackUrl = overview?.oAuthCallbackUrl;
  const selectedConnection = useMemo(
    () => connections.find((connection) => connection.id === selectedConnectionId) ?? connections[0] ?? null,
    [connections, selectedConnectionId],
  );
  const connectionId = selectedConnection?.id;
  const archiveReadOnly = selectedConnection?.isReadOnly === true;
  const canCreateFile = canCreate && !archiveReadOnly;
  const canEditFile = canEdit && !archiveReadOnly;
  const canDeleteFile = canDelete && !archiveReadOnly;
  const fileRequest = useMemo<FilePosition | null>(() => {
    if (activeTab !== 'files' || !connectionId) return null;
    return filePosition?.connectionId === connectionId ? { ...filePosition } : { connectionId, path: '/', offset: 0 };
  }, [activeTab, connectionId, filePosition]);
  const fileOwner = useDocumentDeliveryOwner(JSON.stringify([
    mode, activeTab, fileRequest?.connectionId, fileRequest?.path, fileRequest?.offset, selectedConnection?.updatedAt, archiveReadOnly,
  ]));
  const capacityScope = JSON.stringify([
    mode, activeTab, connectionId, selectedConnection?.updatedAt, selectedConnection?.isEnabled, selectedConnection?.isConfigured,
  ]);
  const capacityOwner = useDocumentDeliveryOwner(capacityScope);
  const currentCapacity = capacityCheck?.read.isCurrent() ? capacityCheck : null;
  const canCheckCapacity = Boolean(selectedConnection?.isEnabled && selectedConnection?.isConfigured);
  const editor = openedEditor?.read.isCurrent() ? openedEditor : null;
  const pathDialog = openedPathDialog?.read.isCurrent() ? openedPathDialog : null;
  // Render only the response belonging to the current request, even before the new effect runs.
  const currentFilePage = filePage?.request === fileRequest ? filePage : null;
  const listing = currentFilePage?.data;
  const currentPath = listing?.current.path || fileRequest?.path || '/';
  const filesLoading = Boolean(fileRequest && !currentFilePage);
  const shellClassName = embedded ? 'w-full' : 'min-h-screen w-full bg-slate-50 px-4 py-5 sm:px-6 lg:px-8';

  const showError = (message: string) => {
    setError(message);
    toast.error(message, 'Я.Диск');
  };

  const loadOverview = async () => {
    const isCurrentView = captureView();
    if (!isCurrentView()) return;
    overviewRequest.current?.abort();
    const controller = new AbortController();
    overviewRequest.current = controller;
    const isCurrent = () => isCurrentView() && overviewRequest.current === controller;
    setLoading(true);
    setOverviewError(null);
    try {
      const loaded = await awaitAbortableRequest(
        controller, signal => apiService.getYandexDiskConnections(signal), 10_000,
        'Загрузка подключений Я.Диска заняла слишком много времени. Нажмите «Обновить».',
      );
      if (!isCurrent()) return;
      setOverview(loaded);
      setSelectedConnectionId((current) => {
        if (current && loaded.connections.some((connection) => connection.id === current)) {
          return current;
        }
        return loaded.connections.find((connection) => connection.isEnabled && connection.isConfigured)?.id
          ?? loaded.connections[0]?.id
          ?? null;
      });
    } catch (loadError) {
      if (isCurrent()) setOverviewError(extractYandexDiskErrorMessage(loadError, 'Не удалось загрузить подключения Я.Диска.'));
    } finally {
      if (isCurrent()) setLoading(false);
      if (overviewRequest.current === controller) overviewRequest.current = null;
    }
  };

  const applySyncSettings = (settings: YandexDiskCrmSyncSettingsDto) => {
    setCrmSyncDraft({
      enabled: settings.enabled,
      syncInvoices: settings.syncInvoices,
      syncActs: settings.syncActs,
      syncContracts: settings.syncContracts,
      syncCaseDocuments: settings.syncCaseDocuments,
      syncTaskFiles: settings.syncTaskFiles,
      overwriteExisting: settings.overwriteExisting,
      conflictResolutionMode: settings.conflictResolutionMode ?? 'yandexDiskMaster',
      folderTemplate: settings.folderTemplate,
      fileNameTemplate: settings.fileNameTemplate,
    });
  };

  const loadSync = async (includeSettings: boolean) => {
    const isCurrentView = captureView();
    if (!isCurrentView()) return;
    syncRequest.current?.abort();
    const controller = new AbortController();
    syncRequest.current = controller;
    const isCurrent = () => isCurrentView() && syncRequest.current === controller;
    setSyncLoading(true);
    setSyncError(null);
    try {
      const [settings, preview, status] = await awaitAbortableRequest(
        controller,
        signal => Promise.all([
          includeSettings ? apiService.getYandexDiskCrmSyncSettings(signal) : null,
          apiService.getYandexDiskCrmSyncPreview(signal),
          apiService.getYandexDiskCrmSyncStatus(signal),
        ]),
        10_000,
        'Загрузка данных синхронизации Я.Диска заняла слишком много времени.',
      );
      if (!isCurrent()) return;
      if (settings) {
        applySyncSettings(settings);
        setSyncReady(true);
      }
      setCrmSyncPreview(preview);
      setCrmSyncStatus(status);
    } catch (syncError) {
      if (isCurrent()) {
        setSyncError(extractYandexDiskErrorMessage(syncError, 'Не удалось загрузить данные синхронизации Я.Диска.'));
      }
      controller.abort();
    } finally {
      if (isCurrent()) setSyncLoading(false);
      if (syncRequest.current === controller) syncRequest.current = null;
    }
  };

  const openFolder = (path: string, offset = 0) => {
    if (connectionId) setFilePosition({ connectionId, path, offset });
  };

  const refreshFiles = () => {
    const activeRequest = activeFileRequestRef.current;
    if (activeRequest && fileRequest
      && activeRequest.connectionId === fileRequest.connectionId && activeRequest.path === fileRequest.path) {
      setFilePosition({ ...activeRequest });
    }
  };

  useEffect(() => {
    void loadOverview();
    void loadSync(true);
    // The session and effective permissions determine the lifetime of the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopOAuth = useCallback(() => {
    oauthOperationRef.current?.abort();
    oauthOperationRef.current = null;
    if (oauthPollRef.current !== null) {
      window.clearTimeout(oauthPollRef.current);
      oauthPollRef.current = null;
    }
    if (oauthPopupRef.current && !oauthPopupRef.current.closed) {
      oauthPopupRef.current.close();
    }
    oauthPopupRef.current = null;
  }, []);

  useEffect(() => () => {
    capacityRequest.current?.abort();
    capacityRequest.current = null;
  }, [capacityOwner.scope]);

  useEffect(() => () => {
    overviewRequest.current?.abort();
    overviewRequest.current = null;
    syncRequest.current?.abort();
    syncRequest.current = null;
    stopOAuth();
  }, [stopOAuth]);

  useEffect(() => {
    if (!fileRequest) return;
    const isCurrent = captureView();
    if (!isCurrent()) return;
    activeFileRequestRef.current = fileRequest;
    const controller = new AbortController();
    const { connectionId, path, offset } = fileRequest;
    setError(null);
    void awaitAbortableRequest(
      controller,
      signal => apiService.listYandexDiskResources(path, connectionId, filesPageSize, offset, signal),
      30_000,
      'Загрузка файлов Я.Диска заняла слишком много времени. Нажмите «Обновить».',
    )
      .then((data) => {
        if (activeFileRequestRef.current !== fileRequest || !isCurrent()) return;
        const limit = data.limit || filesPageSize;
        const lastOffset = Math.max(0, Math.ceil(data.total / limit) - 1) * limit;
        if (offset > lastOffset && data.items.length === 0) {
          setFilePosition({ connectionId, path: data.current.path || path, offset: lastOffset });
          return;
        }
        setFilePage({ request: fileRequest, data });
      })
      .catch((loadError: unknown) => {
        if (activeFileRequestRef.current !== fileRequest || !isCurrent()) return;
        setFilePage({ request: fileRequest, data: null });
        showError(extractYandexDiskErrorMessage(loadError, 'Не удалось загрузить файлы Я.Диска.'));
      });
    return () => {
      activeFileRequestRef.current = null;
      controller.abort();
    };
    // File loading follows the selected request. Toast changes do not reload the files.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileRequest]);

  useEffect(() => {
    const requests = fileContentRequests.current;
    return () => {
      for (const controller of requests) controller.abort();
      requests.clear();
    };
  }, [fileOwner.scope]);

  const openCreateForm = () => {
    setDraft(emptyDraft());
    setMode('form');
  };

  const openEditForm = (connection: YandexDiskConnectionDto) => {
    setDraft(draftFromConnection(connection));
    setMode('form');
  };

  const saveConnection = async () => {
    const isCurrent = captureView();
    if (!canEdit || !isCurrent()) return;
    if (!draft.name.trim()) {
      showError('Укажите название подключения Я.Диска.');
      return;
    }
    if (!draft.id && !draft.oAuthToken.trim()) {
      showError('Для нового подключения нужен OAuth-токен Я.Диска.');
      return;
    }

    setSavingConnection(true);
    setError(null);
    try {
      const saved = await apiService.upsertYandexDiskConnection({
        id: draft.id,
        name: draft.name.trim(),
        rootPath: draft.rootPath.trim() || 'disk:/PayPlanner',
        oAuthToken: draft.oAuthToken.trim() || undefined,
        isEnabled: draft.isEnabled,
        isReadOnly: draft.isReadOnly,
      });
      if (!isCurrent()) return;
      toast.success(draft.id ? 'Подключение Я.Диска обновлено.' : 'Подключение Я.Диска создано.', 'Я.Диск');
      await loadOverview();
      if (!isCurrent()) return;
      setSelectedConnectionId(saved.id);
      setMode('overview');
      setActiveTab('connections');
    } catch (saveError) {
      if (isCurrent()) showError(extractYandexDiskErrorMessage(saveError, 'Не удалось сохранить подключение Я.Диска.'));
    } finally {
      if (isCurrent()) setSavingConnection(false);
    }
  };

  const connectWithYandex = async () => {
    const isCurrent = captureView();
    if (oauthOperationRef.current || !canEdit || (!draft.id && !canCreate) || !isCurrent()) return;
    if (!draft.name.trim()) {
      showError('Укажите название подключения Я.Диска.');
      return;
    }

    const owner = new AbortController();
    oauthOperationRef.current = owner;
    const isActive = () => isCurrent() && oauthOperationRef.current === owner;
    const finish = () => {
      stopOAuth();
      setConnectingOAuth(false);
    };
    setConnectingOAuth(true);
    setError(null);
    try {
      const started = await awaitAbortableRequest(new AbortController(), signal => apiService.startYandexDiskAuth({
        connectionId: draft.id,
        name: draft.name.trim(),
        rootPath: draft.rootPath.trim() || 'disk:/PayPlanner',
        isEnabled: draft.isEnabled,
        isReadOnly: draft.isReadOnly,
        returnUrl: '/?ppTab=settings&settingsSection=yandex-disk',
      }, signal), oauthRequestTimeoutMs, 'Яндекс долго не отвечает. Повторите подключение.', owner.signal);
      if (!isActive()) return;
      oauthPopupRef.current = window.open(started.authUrl, 'pp-yandex-disk-link', 'popup=yes,width=560,height=720');
      if (!oauthPopupRef.current) {
        window.location.assign(started.authUrl);
        return;
      }

      const interval = Math.max(started.pollIntervalMs || 2000, 1000);
      const expiresAt = Date.now() + oauthPollingLifetimeMs;
      const poll = async () => {
        oauthPollRef.current = null;
        if (!isActive()) return;
        if (Date.now() >= expiresAt) {
          finish();
          showError('Время подключения Яндекс.Диска истекло. Начните подключение снова.');
          return;
        }
        const request = new AbortController();
        try {
          const authStatus = await awaitAbortableRequest(request,
            signal => apiService.getYandexDiskAuthStatus(started.state, signal),
            oauthRequestTimeoutMs, 'Яндекс долго не отвечает. Повторяем проверку подключения.', owner.signal);
          if (!isActive()) return;
          setError(null);
          if (!authStatus.completed) return;

          if (authStatus.status === 'completed' && authStatus.connectionId) {
            await loadOverview();
            if (!isActive()) return;
            finish();
            setSelectedConnectionId(authStatus.connectionId);
            setMode('overview');
            setActiveTab('connections');
            toast.success('Яндекс.Диск подключен через Яндекс ID.', 'Я.Диск');
            return;
          }

          finish();
          showError(authStatus.detail || 'Не удалось завершить подключение Яндекс.Диска.');
        } catch (statusError) {
          if (!isActive()) return;
          if (request.signal.aborted || statusError instanceof TypeError
              || (statusError instanceof ApiHttpFailure && statusError.status >= 500)) {
            setError('Яндекс долго не отвечает. Повторяем проверку подключения.');
            return;
          }
          finish();
          showError(extractYandexDiskErrorMessage(statusError, 'Не удалось проверить подключение Яндекс.Диска.'));
        } finally {
          if (isActive()) oauthPollRef.current = window.setTimeout(poll, interval);
        }
      };
      oauthPollRef.current = window.setTimeout(poll, interval);
    } catch (connectError) {
      if (!isActive()) return;
      finish();
      showError(extractYandexDiskErrorMessage(connectError, 'Не удалось начать подключение Яндекс.Диска.'));
    }
  };

  const clearToken = async () => {
    const isCurrent = captureView();
    if (!draft.id || !canEdit || !isCurrent()) return;
    const approved = await confirm({
      title: 'Очистить OAuth-токен?',
      description: `Сохраненный токен подключения "${draft.name}" будет удален. Само подключение останется в списке.`,
      confirmLabel: 'Очистить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved || !isCurrent()) return;

    setSavingConnection(true);
    try {
      await apiService.upsertYandexDiskConnection({
        id: draft.id,
        name: draft.name,
        rootPath: draft.rootPath,
        clearToken: true,
        isEnabled: draft.isEnabled,
      });
      if (!isCurrent()) return;
      setDraft((current) => ({ ...current, oAuthToken: '' }));
      await loadOverview();
      if (isCurrent()) toast.success('OAuth-токен очищен.', 'Я.Диск');
    } catch (clearError) {
      if (isCurrent()) showError(extractYandexDiskErrorMessage(clearError, 'Не удалось очистить OAuth-токен.'));
    } finally {
      if (isCurrent()) setSavingConnection(false);
    }
  };

  const deleteConnection = async (connection: YandexDiskConnectionDto) => {
    const isCurrent = captureView();
    if (!canDelete || !isCurrent()) return;
    const approved = await confirm({
      title: 'Удалить подключение Я.Диска?',
      description: `Подключение "${connection.name}" будет удалено из настроек. Файлы в аккаунте Яндекс.Диска не удаляются.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved || !isCurrent()) return;

    setLoadingAction(true);
    try {
      await apiService.deleteYandexDiskConnection(connection.id);
      if (!isCurrent()) return;
      toast.success('Подключение Я.Диска удалено.', 'Я.Диск');
      await loadOverview();
      if (isCurrent() && selectedConnectionId === connection.id) {
        setSelectedConnectionId(null);
        setFilePosition(null);
      }
    } catch (deleteError) {
      if (isCurrent()) showError(extractYandexDiskErrorMessage(deleteError, 'Не удалось удалить подключение Я.Диска.'));
    } finally {
      if (isCurrent()) setLoadingAction(false);
    }
  };

  const testConnection = async (connection = selectedConnection) => {
    const isCurrent = captureView();
    if (!connection || !canTestConnection || !isCurrent()) return;
    setLoadingAction(true);
    setError(null);
    try {
      const result = await apiService.testYandexDiskConnectionById(connection.id, '/_payplanner-test');
      if (!isCurrent()) return;
      setConnectionTest(result);
      setActiveTab('logs');
      toast.success('Подключение Я.Диска проверено.', 'Я.Диск');
    } catch (testError) {
      if (isCurrent()) showError(extractYandexDiskErrorMessage(testError, 'Не удалось проверить подключение Я.Диска.'));
    } finally {
      if (isCurrent()) setLoadingAction(false);
    }
  };

  useEffect(() => () => {
    capacityRequest.current?.abort();
    capacityRequest.current = null;
  }, [capacityOwner.scope]);

  const checkCapacity = async () => {
    if (!connectionId || !canCheckCapacity) return;
    const read = capacityOwner.capture();
    const operation = capacityOwner.begin('check-capacity');
    if (!read || !operation) return;
    const request = new AbortController();
    capacityRequest.current = request;
    const timeoutMessage = 'Яндекс.Диск долго не отвечает. Повторите проверку свободного места.';
    const timeout = window.setTimeout(() => request.abort(new Error(timeoutMessage)), capacityTimeoutMs);
    const interrupted = new Promise<never>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
    setCapacityCheck(null);
    try {
      const data = await Promise.race([apiService.getYandexDiskCapacity(connectionId, request.signal), interrupted]);
      if (operation.isCurrent() && !request.signal.aborted) setCapacityCheck({ read, data });
    } catch (capacityError) {
      if (operation.isCurrent()) {
        setCapacityCheck({
          read,
          error: extractDisplayErrorMessage(capacityError, 'Не удалось проверить свободное место на Я.Диске.'),
        });
      }
    } finally {
      window.clearTimeout(timeout);
      if (capacityRequest.current === request) capacityRequest.current = null;
      operation.finish();
    }
  };

  const openPathDialog = (draft: PathDialogDraft) => {
    const read = fileOwner.capture();
    if (!fileRequest || !read || !(draft.mode === 'move' ? canEditFile : canCreateFile)) return;
    setPathDialog({ ...draft, read, connectionId: fileRequest.connectionId, folderPath: currentPath });
  };

  const submitPathDialog = async () => {
    if (!pathDialog?.read.isCurrent() || !(pathDialog.mode === 'move' ? canEditFile : canCreateFile)) return;
    const value = normalizeTargetPath(pathDialog.value);
    if (!value) {
      setPathDialog((dialog) => (dialog ? { ...dialog, error: 'Укажите путь.' } : dialog));
      return;
    }

    const operation = fileOwner.begin('change-path');
    if (!operation) return;
    const { connectionId, folderPath } = pathDialog;
    try {
      const message = await awaitOwnedUiResult(async () => {
        if (pathDialog.mode === 'folder') {
          await apiService.createYandexDiskFolder(joinPath(folderPath, value), connectionId);
          return 'Папка создана.';
        }
        if (pathDialog.mode === 'copy') {
          await apiService.copyYandexDiskResource(pathDialog.item.path, value, false, connectionId);
          return 'Объект скопирован.';
        }
        await apiService.moveYandexDiskResource(pathDialog.item.path, value, false, connectionId);
        return 'Объект перемещен.';
      }, operation.isCurrent);
      if (!operation.isCurrent()) return;
      toast.success(message, 'Я.Диск');
      setPathDialog(null);
      refreshFiles();
    } catch (dialogError) {
      if (operation.isCurrent()) {
        setPathDialog((dialog) => dialog ? { ...dialog, error: extractYandexDiskErrorMessage(dialogError, 'Операция Я.Диска не выполнена.') } : null);
      }
    } finally {
      operation.finish();
    }
  };

  const openFilePicker = () => {
    const input = fileInputRef.current;
    const read = fileOwner.capture();
    if (!input || !fileRequest || !read || !canCreateFile || filesLoading || fileOwner.busy) return;
    filePickerRef.current = { read, connectionId: fileRequest.connectionId, folderPath: currentPath };
    input.click();
  };

  const uploadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const picker = filePickerRef.current;
    filePickerRef.current = null;
    if (!file || !picker?.read.isCurrent() || !canCreateFile) return;

    const operation = fileOwner.begin('upload-file');
    if (!operation) return;
    try {
      await awaitOwnedUiResult(
        () => apiService.uploadYandexDiskFile(joinPath(picker.folderPath, file.name), file, true, picker.connectionId),
        operation.isCurrent,
      );
      if (!operation.isCurrent()) return;
      toast.success('Файл загружен.', 'Я.Диск');
      refreshFiles();
    } catch (uploadError) {
      if (operation.isCurrent()) showError(extractYandexDiskErrorMessage(uploadError, 'Не удалось загрузить файл.'));
    } finally {
      operation.finish();
    }
  };

  const downloadFile = async (item: YandexDiskResourceDto) => {
    const read = fileOwner.capture();
    if (!fileRequest || !canExport || !read) return;
    const controller = new AbortController();
    fileContentRequests.current.add(controller);
    setError(null);
    try {
      const result = await awaitAbortableRequest(
        controller, signal => apiService.downloadYandexDiskFile(item.path, fileRequest.connectionId, signal),
        120_000, 'Скачивание файла Я.Диска заняло слишком много времени. Нажмите «Скачать» ещё раз.',
      );
      if (read.isCurrent()) downloadBlob(result.blob, result.fileName);
    } catch (downloadError) {
      if (read.isCurrent()) showError(extractYandexDiskErrorMessage(downloadError, 'Не удалось скачать файл.'));
    } finally {
      fileContentRequests.current.delete(controller);
    }
  };

  const deleteResource = async (item: YandexDiskResourceDto) => {
    if (!fileRequest || !selectedConnection || !canDeleteFile) return;
    const operation = fileOwner.begin('delete-resource');
    if (!operation) return;
    try {
      const approved = await confirm({
        title: 'Удалить объект Я.Диска?',
        description: `«${item.name}» будет удален с диска «${selectedConnection.name}».`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
      });
      if (!approved || !operation.isCurrent()) return;
      await awaitOwnedUiResult(
        () => apiService.deleteYandexDiskResource(item.path, false, fileRequest.connectionId), operation.isCurrent,
      );
      if (!operation.isCurrent()) return;
      toast.success('Объект удален.', 'Я.Диск');
      refreshFiles();
    } catch (deleteError) {
      if (operation.isCurrent()) showError(extractYandexDiskErrorMessage(deleteError, 'Не удалось удалить объект.'));
    } finally {
      operation.finish();
    }
  };

  const openTextEditor = async (item: YandexDiskResourceDto) => {
    const read = fileOwner.capture();
    if (!fileRequest || !canEditFile || item.type !== 'file' || !read) return;
    const operation = fileOwner.begin('open-editor');
    if (!operation) return;
    const controller = new AbortController();
    fileContentRequests.current.add(controller);
    setError(null);
    try {
      const { path, content } = await awaitAbortableRequest(
        controller, signal => apiService.getYandexDiskTextFile(item.path, fileRequest.connectionId, signal),
        30_000, 'Открытие файла Я.Диска заняло слишком много времени. Нажмите «Редактировать» ещё раз.',
      );
      if (operation.isCurrent()) setEditor({ read, connectionId: fileRequest.connectionId, path, content });
    } catch (editorError) {
      if (operation.isCurrent()) showError(extractYandexDiskErrorMessage(editorError, 'Не удалось открыть файл для редактирования.'));
    } finally {
      fileContentRequests.current.delete(controller);
      operation.finish();
    }
  };

  const saveTextEditor = async () => {
    if (!editor || !editor.read.isCurrent() || !canEditFile) return;
    const operation = fileOwner.begin('save-editor');
    if (!operation) return;
    try {
      await awaitOwnedUiResult(
        () => apiService.saveYandexDiskTextFile(editor.path, editor.content, true, editor.connectionId), operation.isCurrent,
      );
      if (!operation.isCurrent()) return;
      toast.success('Файл сохранен.', 'Я.Диск');
      setEditor(null);
      refreshFiles();
    } catch (editorError) {
      if (operation.isCurrent()) showError(extractYandexDiskErrorMessage(editorError, 'Не удалось сохранить файл.'));
    } finally {
      operation.finish();
    }
  };

  const saveSyncSettings = async () => {
    const isCurrent = captureView();
    if (!canEdit || !syncReady || syncLoading || savingSync || !isCurrent()) return;
    setSavingSync(true);
    setError(null);
    try {
      const updated = await apiService.updateYandexDiskCrmSyncSettings(crmSyncDraft);
      if (!isCurrent()) return;
      applySyncSettings(updated);
      toast.success('Правила синхронизации сохранены.', 'Я.Диск');
      await loadSync(false);
    } catch (syncError) {
      if (isCurrent()) showError(extractYandexDiskErrorMessage(syncError, 'Не удалось сохранить правила синхронизации.'));
    } finally {
      if (isCurrent()) setSavingSync(false);
    }
  };

  if (mode === 'form') {
    return (
      <div className={shellClassName}>
        <div className="flex w-full flex-col gap-5">
          <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <button type="button" onClick={() => { stopOAuth(); setConnectingOAuth(false); setError(null); setMode('overview'); }} className={iconButtonClass()} title="Вернуться к подключениям">
                <ArrowLeft className="h-4 w-4" />
                К подключениям
              </button>
              <div className="mt-4 flex items-center gap-2 text-sm font-semibold text-sky-700">
                <Cloud className="h-4 w-4" />
                <span>{draft.id ? 'Редактирование подключения' : 'Новое подключение'}</span>
              </div>
              <h2 className="mt-1 text-2xl font-semibold text-slate-900">{draft.id ? draft.name : 'Создание подключения Я.Диска'}</h2>
            </div>
            <button type="button" onClick={saveConnection} disabled={savingConnection || connectingOAuth || !canEdit} className={iconButtonClass()} title="Сохранить">
              {savingConnection ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Сохранить
            </button>
          </header>

          {error ? <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}

          <form
            className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void saveConnection();
            }}
          >
            <div className="grid gap-4 lg:grid-cols-2">
              <label className="space-y-1">
                <span className="text-sm font-semibold text-slate-700">Название</span>
                <input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <label className="space-y-1">
                <span className="text-sm font-semibold text-slate-700">Рабочая папка</span>
                <input value={draft.rootPath} onChange={(event) => setDraft((current) => ({ ...current, rootPath: event.target.value }))} placeholder="disk:/PayPlanner" autoComplete="off" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                <SystemCheckbox type="checkbox" checked={draft.isEnabled} onChange={(event) => setDraft((current) => ({ ...current, isEnabled: event.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-sky-600" />
                Включить подключение
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                <SystemCheckbox type="checkbox" checked={draft.isReadOnly} onChange={(event) => setDraft((current) => ({ ...current, isReadOnly: event.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-sky-600" />
                Архивный диск (только чтение)
              </label>
              <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 lg:col-span-2">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-sky-900">Подключение через Яндекс ID</div>
                    <div className="mt-1 text-xs leading-5 text-sky-700">Войдите в нужный аккаунт Яндекса и разрешите CRM работу с общим Диском. Токен сохранится автоматически.</div>
                    {oauthCallbackUrl ? <div className="mt-1 break-all text-[11px] text-sky-600">Redirect URI для приложения Яндекса: {oauthCallbackUrl}</div> : null}
                  </div>
                  <button
                    type="button"
                    onClick={connectWithYandex}
                    disabled={connectingOAuth || savingConnection || !canEdit || (!draft.id && !canCreate)}
                    className={iconButtonClass('primary')}
                    title="Подключить через Яндекс ID"
                  >
                    {connectingOAuth ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
                    {connectingOAuth ? 'Ожидаем Яндекс...' : draft.id ? 'Переподключить через Яндекс' : 'Подключить Яндекс.Диск'}
                  </button>
                </div>
              </div>
              <details className="rounded-lg border border-slate-200 bg-slate-50 p-3 lg:col-span-2">
                <summary className="cursor-pointer text-sm font-semibold text-slate-700">Ручной OAuth-токен — резервный способ</summary>
                <div className="mt-3 space-y-3">
                  <label className="space-y-1">
                    <span className="text-sm font-semibold text-slate-700">OAuth-токен</span>
                    <span className="block text-xs text-slate-600">Используйте это поле только если вход через Яндекс временно недоступен.</span>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                      <input
                        type="password"
                        aria-label="OAuth-токен"
                        value={draft.oAuthToken}
                        onChange={(event) => setDraft((current) => ({ ...current, oAuthToken: event.target.value }))}
                        placeholder={draft.id ? 'Оставьте пустым, чтобы не менять сохраненный токен' : 'Вставьте OAuth-токен Я.Диска'}
                        autoComplete="new-password"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
                      />
                    </div>
                  </label>
                  {draft.id ? (
                    <button type="button" onClick={clearToken} disabled={savingConnection || connectingOAuth || !canEdit} className={iconButtonClass('danger')} title="Очистить сохраненный токен">
                      <X className="h-4 w-4" />
                      Очистить токен
                    </button>
                  ) : null}
                </div>
              </details>
            </div>
          </form>
        </div>
      </div>
    );
  }

  function renderTabs() {
    const tabs = [
      { id: 'connections' as const, label: 'Подключения', icon: Cloud },
      { id: 'files' as const, label: 'Файлы', icon: Folder },
      { id: 'sync' as const, label: 'Синхронизация', icon: SlidersHorizontal },
      { id: 'logs' as const, label: 'Логи', icon: CheckCircle2 },
    ];

    return (
      <div className="flex flex-wrap gap-2 rounded-lg border border-slate-200 bg-white p-2 shadow-sm">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (tab.id === 'files' && activeTab !== 'files') setFilePosition(null);
                setActiveTab(tab.id);
              }}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-semibold transition ${
                active ? 'bg-sky-100 text-sky-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>
    );
  }

  function renderConnectionsTab() {
    if (loading && !overview) {
      return <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">Загружаем подключения...</div>;
    }

    if (!overview && overviewError) return null;

    if (!connections.length) {
      return (
        <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Подключений пока нет. Создайте первое подключение Я.Диска.
        </div>
      );
    }

    return (
      <section className="grid w-full gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {connections.map((connection) => (
          <article key={connection.id} className="flex min-h-[17rem] flex-col rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold text-slate-900">{connection.name}</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  {statusBadge(connection)}
                  {connection.isReadOnly && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Только чтение</span>}
                </div>
              </div>
              <Cloud className="h-5 w-5 text-sky-600" />
            </div>

            <div className="mt-4 grid gap-3 text-xs text-slate-600">
              <div>
                <div className="font-semibold uppercase text-slate-400">Рабочая папка</div>
                <div className="mt-1 break-all font-mono text-slate-800">{connection.rootPath || 'disk:/'}</div>
              </div>
              <div>
                <div className="font-semibold uppercase text-slate-400">OAuth-токен</div>
                <div className={`mt-1 ${connection.requiresReconnect ? 'text-rose-700' : 'font-mono text-slate-800'}`}>
                  {connection.requiresReconnect ? 'Токен недоступен — подключите Я.Диск заново' : (connection.tokenPreview ?? 'Не сохранен')}
                </div>
              </div>
              <div>
                <div className="font-semibold uppercase text-slate-400">Обновлено</div>
                <div className="mt-1 text-slate-800">{formatDate(connection.updatedAt, timeZoneId)}</div>
              </div>
            </div>

            <div className="mt-auto flex justify-end gap-2 pt-4">
              {cardActionButton({ label: 'Открыть файлы', icon: <Folder className="h-4 w-4" />, tone: 'success', onClick: () => { setFilePosition(null); setSelectedConnectionId(connection.id); setActiveTab('files'); }, disabled: !connection.isConfigured })}
              {cardActionButton({ label: 'Изменить', icon: <Edit3 className="h-4 w-4" />, onClick: () => openEditForm(connection), disabled: !canEdit })}
              {cardActionButton({ label: 'Проверить', icon: <TestTube2 className="h-4 w-4" />, onClick: () => void testConnection(connection), disabled: !canTestConnection || !connection.isConfigured })}
              {cardActionButton({ label: 'Удалить', icon: <Trash2 className="h-4 w-4" />, tone: 'danger', onClick: () => void deleteConnection(connection), disabled: !canDelete || loadingAction })}
            </div>
          </article>
        ))}
      </section>
    );
  }

  function renderFilesTab() {
    const pagination = listing ?? (filesLoading && filePage && filePage.request.connectionId === connectionId
      && filePage.request.path === fileRequest?.path ? filePage.data : null);
    const pageSize = pagination?.limit || filesPageSize;
    const offset = listing?.offset ?? fileRequest?.offset ?? 0;
    return (
      <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Файлы Я.Диска</h3>
            <p className="mt-1 text-sm text-slate-500">{selectedConnection ? `${selectedConnection.name}: ${currentPath}` : 'Выберите подключение'}</p>
            {archiveReadOnly && <p className="mt-1 text-sm text-slate-600">Архивный диск доступен только для чтения.</p>}
            <div role="status" className="text-xs text-slate-600">
              {capacityOwner.busy ? 'Проверяем свободное место…' : null}
              {currentCapacity && ('data' in currentCapacity ? (
                <p className="mt-1">
                  Свободно {formatSize(currentCapacity.data.availableBytes)} из {formatSize(currentCapacity.data.totalBytes)}.
                  {' '}Проверено {formatDate(currentCapacity.data.checkedAt, timeZoneId)}.
                </p>
              ) : <p className="mt-1 text-rose-700">{currentCapacity.error}</p>)}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <SystemSelect aria-label="Подключение Я.Диска" value={selectedConnection?.id ?? ''} onChange={(event) => { setFilePosition(null); setSelectedConnectionId(event.target.value || null); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              {connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
            </SystemSelect>
            <button type="button" onClick={() => openFolder(parentPath(currentPath))} disabled={!selectedConnection || currentPath === '/'} className={iconButtonClass()} title="Вверх">
              <ArrowUp className="h-4 w-4" />
              Вверх
            </button>
            <button type="button" onClick={() => openPathDialog({ mode: 'folder', value: '' })} disabled={!selectedConnection || !canCreateFile || filesLoading} className={iconButtonClass()} title="Создать папку">
              <Folder className="h-4 w-4" />
              Папка
            </button>
            <button type="button" onClick={openFilePicker} disabled={!selectedConnection || !canCreateFile || filesLoading || fileOwner.busy} className={iconButtonClass('primary')} title="Загрузить файл">
              <UploadCloud className="h-4 w-4" />
              Загрузить
            </button>
            <button type="button" onClick={refreshFiles} disabled={!selectedConnection || filesLoading} className={iconButtonClass()} title="Обновить">
              <RefreshCw className="h-4 w-4" />
              Обновить
            </button>
            <button type="button" onClick={checkCapacity} disabled={!canCheckCapacity || capacityOwner.busy} className={iconButtonClass()}>
              Проверить место
            </button>
            <input ref={fileInputRef} type="file" className="hidden" onChange={uploadFile} />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table aria-busy={filesLoading} className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Название</th>
                <th className="px-4 py-3">Размер</th>
                <th className="px-4 py-3">Изменено</th>
                <th className="px-4 py-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {listing?.items.map((item) => (
                <tr key={item.fullPath || item.path} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => { if (item.type === 'dir') openFolder(item.path); }} className="inline-flex items-center gap-2 text-left font-semibold text-sky-700">
                      {item.type === 'dir' ? <Folder className="h-4 w-4" /> : <File className="h-4 w-4" />}
                      <span>{item.name}</span>
                    </button>
                    <div className="mt-1 font-mono text-xs text-slate-400">{item.path}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{item.type === 'dir' ? '-' : formatSize(item.size)}</td>
                  <td className="px-4 py-3 text-slate-600">{formatDate(item.modified, timeZoneId)}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-2">
                      {item.type === 'file' && cardActionButton({ label: 'Скачать', icon: <Download className="h-4 w-4" />, onClick: () => void downloadFile(item), disabled: !canExport })}
                      {item.type === 'file' && cardActionButton({ label: 'Редактировать', icon: <Edit3 className="h-4 w-4" />, onClick: () => void openTextEditor(item), disabled: !canEditFile })}
                      {cardActionButton({ label: 'Копировать', icon: <Copy className="h-4 w-4" />, onClick: () => openPathDialog({ mode: 'copy', item, value: joinPath(parentPath(item.path), `copy-${item.name}`) }), disabled: !canCreateFile })}
                      {cardActionButton({ label: 'Переместить', icon: <MoveRight className="h-4 w-4" />, onClick: () => openPathDialog({ mode: 'move', item, value: item.path }), disabled: !canEditFile })}
                      {cardActionButton({ label: 'Удалить', icon: <Trash2 className="h-4 w-4" />, tone: 'danger', onClick: () => void deleteResource(item), disabled: !canDeleteFile })}
                    </div>
                  </td>
                </tr>
              ))}
              {!listing?.items.length ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-500">
                    {filesLoading ? 'Загружаем файлы…' : listing ? 'В папке пока нет файлов.' : selectedConnection ? 'Файлы недоступны.' : 'Выберите подключение Я.Диска.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {pagination && (offset > 0 || pagination.total > pageSize) ? (
          <nav aria-label="Страницы файлов Я.Диска" className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-4 py-3">
            <button type="button" className={iconButtonClass()} disabled={filesLoading || offset === 0} onClick={() => openFolder(currentPath, Math.max(0, offset - pageSize))}>
              Предыдущая страница
            </button>
            <span aria-live="polite" className="text-sm text-slate-600">
              {Math.floor(offset / pageSize) + 1} / {Math.max(1, Math.ceil(pagination.total / pageSize))}
            </span>
            <button type="button" className={iconButtonClass()} disabled={filesLoading || offset + pageSize >= pagination.total} onClick={() => openFolder(currentPath, offset + pageSize)}>
              Следующая страница
            </button>
          </nav>
        ) : null}
      </section>
    );
  }

  function renderSyncTab() {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Синхронизация CRM-документов</h3>
            <p className="mt-1 text-sm text-slate-500">Автоматическая отправка документов использует первое включенное и настроенное подключение Я.Диска.</p>
          </div>
          <button type="button" onClick={saveSyncSettings} disabled={!canEdit || !syncReady || syncLoading || savingSync} className={iconButtonClass('primary')} title="Сохранить правила синхронизации">
            {savingSync ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Сохранить
          </button>
        </div>

        <fieldset disabled={!canEdit || !syncReady} className="mt-5 grid gap-4 lg:grid-cols-2">
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
            <SystemCheckbox type="checkbox" checked={crmSyncDraft.enabled} onChange={(event) => setCrmSyncDraft((draft) => ({ ...draft, enabled: event.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-sky-600" />
            Включить синхронизацию CRM-документов
          </label>
          {[
            ['syncInvoices', 'Счета'],
            ['syncActs', 'Акты'],
            ['syncContracts', 'Договоры'],
            ['syncCaseDocuments', 'Документы дел'],
            ['syncTaskFiles', 'Файлы задач'],
          ].map(([field, label]) => (
            <label key={field} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
              <SystemCheckbox
                type="checkbox"
                checked={Boolean(crmSyncDraft[field as keyof UpdateYandexDiskCrmSyncSettingsRequest])}
                onChange={(event) => setCrmSyncDraft((draft) => ({ ...draft, [field]: event.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-sky-600"
              />
              {label}
            </label>
          ))}
          <label className="space-y-1 lg:col-span-2">
            <span className="text-sm font-semibold text-slate-700">Шаблон папки</span>
            <input value={crmSyncDraft.folderTemplate ?? ''} onChange={(event) => setCrmSyncDraft((draft) => ({ ...draft, folderTemplate: event.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </label>
          <label className="space-y-1 lg:col-span-2">
            <span className="text-sm font-semibold text-slate-700">Шаблон имени файла</span>
            <input value={crmSyncDraft.fileNameTemplate ?? ''} onChange={(event) => setCrmSyncDraft((draft) => ({ ...draft, fileNameTemplate: event.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </label>
        </fieldset>

        {crmSyncPreview ? (
          <div className="mt-5 rounded-lg border border-slate-200">
            <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">Предпросмотр путей</div>
            <div className="divide-y divide-slate-100">
              {crmSyncPreview.items.slice(0, 5).map((item) => (
                <div key={item.documentKind} className="px-4 py-3 text-sm">
                  <div className="font-semibold text-slate-900">{item.documentType}</div>
                  <div className="mt-1 break-all font-mono text-xs text-slate-500">{item.fullPath}</div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    );
  }

  function renderLogsTab() {
    return (
      <div className="space-y-4">
        {connectionTest ? (
          <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Результат проверки</h3>
                <p className="text-sm text-slate-500">{formatDate(connectionTest.checkedAt, timeZoneId)}</p>
              </div>
              <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">Успешно</span>
            </div>
            <div className="divide-y divide-slate-100">
              {connectionTest.steps.map((step) => (
                <div key={step.key} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                  <div>
                    <div className="font-semibold text-slate-900">{step.name}</div>
                    <div className="mt-1 text-slate-500">{step.message}</div>
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">OK</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-4 py-3">
            <h3 className="text-base font-semibold text-slate-900">Журнал синхронизации CRM</h3>
            <p className="text-sm text-slate-500">Последние операции отправки документов на Я.Диск.</p>
          </div>
          <div className="divide-y divide-slate-100">
            {crmSyncStatus?.recentItems.length ? crmSyncStatus.recentItems.map((item) => (
              <div key={`${item.documentKind}-${item.objectType}-${item.objectId}`} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900">{item.fileName ?? item.documentKind}</div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${item.status === 'success' ? 'bg-emerald-50 text-emerald-700' : item.status === 'failed' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>
                    {item.statusText}
                  </span>
                </div>
                <div className="mt-1 break-all font-mono text-xs text-slate-500">{item.yandexDiskPath ?? '-'}</div>
                {item.lastError ? <div className="mt-1 text-xs text-rose-600">{item.lastError}</div> : null}
              </div>
            )) : (
              <div className="px-4 py-8 text-center text-sm text-slate-500">{crmSyncStatus ? 'Событий пока нет.' : 'Журнал ещё не загружен.'}</div>
            )}
          </div>
        </section>
      </div>
    );
  }

  function renderPathDialog() {
    if (!pathDialog) return null;
    const options = {
      folder: {
        title: 'Создать папку на Я.Диске',
        description: `Папка будет создана внутри ${pathDialog.folderPath}.`,
        label: 'Название или путь папки',
        confirmLabel: 'Создать',
        placeholder: 'Новая папка',
      },
      copy: {
        title: 'Копировать объект Я.Диска',
        description: pathDialog.item ? `Исходный объект "${pathDialog.item.name}" останется на месте.` : undefined,
        label: 'Новый путь копии',
        confirmLabel: 'Копировать',
        placeholder: '/copy-file.txt',
      },
      move: {
        title: 'Переместить объект Я.Диска',
        description: pathDialog.item ? `Объект "${pathDialog.item.name}" будет перенесен на новый путь.` : undefined,
        label: 'Новый путь объекта',
        confirmLabel: 'Переместить',
        placeholder: '/archive/file.txt',
      },
    }[pathDialog.mode];

    return (
      <TextPromptModal
        open
        title={options.title}
        description={options.description}
        label={options.label}
        value={pathDialog.value}
        onValueChange={(value) => setPathDialog((dialog) => (dialog ? { ...dialog, value, error: null } : dialog))}
        onCancel={() => {
          if (!fileOwner.busy) setPathDialog(null);
        }}
        onConfirm={submitPathDialog}
        confirmLabel={options.confirmLabel}
        cancelLabel="Отмена"
        placeholder={options.placeholder}
        error={pathDialog.error ?? undefined}
        loading={fileOwner.busy}
      />
    );
  }

  return (
    <div className={shellClassName}>
      <div className="flex w-full flex-col gap-5">
        <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-sky-700">
              <Cloud className="h-4 w-4" />
              <span>Я.Диск</span>
            </div>
            <h2 className="mt-1 text-2xl font-semibold text-slate-900">Управление Я.Диском</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void loadOverview()} className={iconButtonClass()} title="Обновить">
              <RefreshCw className="h-4 w-4" />
              Обновить
            </button>
            <button type="button" onClick={openCreateForm} disabled={!canEdit} className={iconButtonClass('primary')} title="Новое подключение">
              <Plus className="h-4 w-4" />
              Новое
            </button>
          </div>
        </header>

        {overviewError ? <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{overviewError}</div> : null}
        {error ? <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}

        {renderTabs()}
        {activeTab === 'connections' ? renderConnectionsTab() : null}
        {activeTab === 'files' ? renderFilesTab() : null}
        {(activeTab === 'sync' || activeTab === 'logs') && (syncLoading || syncError) ? (
          <div className="flex flex-wrap items-center gap-2">
            {syncLoading ? <p role="status" className="text-sm text-slate-600">Загружаем данные синхронизации…</p> : null}
            {syncError ? (
              <>
                <p role="alert" className="text-sm text-rose-700">{syncError}</p>
                <button type="button" onClick={() => void loadSync(!syncReady)} disabled={savingSync}
                  className={iconButtonClass()}>Обновить данные синхронизации</button>
              </>
            ) : null}
          </div>
        ) : null}
        {activeTab === 'sync' ? renderSyncTab() : null}
        {activeTab === 'logs' ? renderLogsTab() : null}
      </div>

      {editor ? (
        <div className="fixed inset-0 z-[2100] flex items-center justify-center bg-slate-950/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h3 className="font-semibold text-slate-900">Редактирование файла</h3>
                <p className="text-xs text-slate-500">{editor.path}</p>
              </div>
              <button type="button" onClick={() => setEditor(null)} className={cardIconButtonClass()} aria-label="Закрыть">
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea value={editor.content} onChange={(event) => setEditor({ ...editor, content: event.target.value })} className="min-h-[50vh] flex-1 resize-none border-0 p-4 font-mono text-sm outline-none" />
            <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
              <button type="button" onClick={() => setEditor(null)} className={iconButtonClass()}>Отмена</button>
              <button type="button" onClick={() => void saveTextEditor()} disabled={fileOwner.busy} className={iconButtonClass('primary')}>
                <Save className="h-4 w-4" />
                Сохранить
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {renderPathDialog()}
    </div>
  );
}

export default YandexDisk;
