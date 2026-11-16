import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import type { CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { ApiHttpFailure, apiService, type CaseDiskFolderPage, type CaseDiskFolderState, type YandexDiskConnectionDto } from '../../services/api';
import type { ClientCaseDocument } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatFileSize } from '../../utils/formatFileSize';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { CaseDiskFolderPicker } from './CaseDiskFolderPicker';
import { CHANGED_DISK_COPY_CONTENT_MESSAGE, CHANGED_DISK_SUBFOLDER_MESSAGE, confirmsCaseDiskBinding, confirmedCaseDiskCopyPath,
  DIFFERENT_DISK_FILE_MESSAGE, hasDifferentCaseDiskFile, invalidatesCaseDiskBinding, isChangedCaseDiskCopyContent, isChangedCaseDiskSubfolder,
  UNCONFIRMED_DISK_BINDING_MESSAGE, type CaseDiskCopyDestination } from './caseDiskCopy';

export type CaseDiskBindingStatus =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; folder: CaseDiskFolderState };

const normalizeCopySearch = (value: string) => value.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');

type BindingDestination = Pick<CaseDiskFolderState, 'connectionId' | 'path'>;

const unconfirmedBindingWrite = 'Не удалось подтвердить изменение привязки. Проверьте, какая папка сейчас связана с делом.';

function confirmsBindingWrite(value: CaseDiskFolderState | null | undefined, previousVersion: string, destination: BindingDestination) {
  return value != null && typeof value.version === 'string' && value.version.trim().length > 0
    && value.version.trim() === value.version && value.version !== previousVersion
    && value.linked === (destination.connectionId !== null)
    && value.connectionId === destination.connectionId && value.path === destination.path;
}

type FolderListing = { kind: 'ready'; page: CaseDiskFolderPage } | { kind: 'unavailable'; message: string; notFound: boolean };
export type CaseDiskFolderRequest = { caseId: number; scope: string; version: string; path: string; folderVersion?: string };

type Props = {
  caseId: number;
  timeZoneId?: string | null;
  canConfigure: boolean;
  canEdit: boolean;
  documents: ClientCaseDocument[];
  owner: CaseOperationParent;
  revision: number;
  bindingRevision?: number;
  bindingStatus: CaseDiskBindingStatus;
  requestedFolder?: CaseDiskFolderRequest;
  onFolderOpened?: (request: CaseDiskFolderRequest) => void;
  onSubfolderReplaced?: (destination: CaseDiskCopyDestination) => void;
  onBindingStatus: (status: CaseDiskBindingStatus) => void;
  onCopyStarted?: (documentId: number, fileName: string, destination: CaseDiskCopyDestination) => (() => void) | undefined;
  onCopied?: (documentId: number, destination: CaseDiskCopyDestination) => void;
};

export function CaseDiskFolder({
  caseId, timeZoneId, canConfigure, canEdit, documents, owner, revision, bindingRevision = 0,
  bindingStatus, requestedFolder, onFolderOpened, onSubfolderReplaced, onBindingStatus, onCopyStarted, onCopied,
}: Props) {
  const [open, setOpen] = useState(false);
  const folderToggle = useRef<HTMLButtonElement>(null);
  const openedFolderRequest = useRef<Props['requestedFolder']>(undefined);
  const binding = bindingStatus.kind === 'ready' ? bindingStatus.folder : null;
  const [bindingRetry, setBindingRetry] = useState(0);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [connectionId, setConnectionId] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [relativePath, setRelativePath] = useState('');
  const verifiedBinding = useRef<{ caseId: number; scope: string; version: string | null } | null>(null);
  const verifiedSubfolder = useRef<{ caseId: number; scope: string; bindingVersion: string; path: string; version: string } | null>(null);
  const pathSegments = relativePath ? relativePath.split('/') : [];
  const [offset, setOffset] = useState(0);
  const [previousOffsets, setPreviousOffsets] = useState<number[]>([]);
  const [listingFolderVersion, setListingFolderVersion] = useState<string>();
  const parentPages = useRef(new Map<string, { offset: number; previousOffsets: number[]; folderVersion?: string }>());
  const [listingRevision, setListingRevision] = useState(0);
  const copyOptions = useMemo(() => {
    const labels = documents.map(document => {
      const name = document.originalFileName?.trim() || document.documentType?.trim() || 'Документ';
      const version = document.isLatestVersion ? 'актуальная' : 'предыдущая';
      return { document, label: `${name} · версия ${document.version} (${version})` };
    });
    const counts = new Map<string, number>();
    for (const { label } of labels) {
      const key = label.toLocaleLowerCase('ru');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return labels.sort((left, right) => Number(right.document.isLatestVersion) - Number(left.document.isLatestVersion))
      .map(({ document, label }) => ({
        id: document.id,
        fileName: document.originalFileName,
        searchText: normalizeCopySearch(`${label} ${document.documentType ?? ''} №${document.id}`),
        label: (counts.get(label.toLocaleLowerCase('ru')) ?? 0) > 1 ? `${label} · №${document.id}` : label,
      }));
  }, [documents]);
  const [copySelection, setCopySelection] = useState<{ documentId: string; version: string; folderVersion?: string } | null>(null);
  const [copySearch, setCopySearch] = useState('');
  const copyQuery = normalizeCopySearch(copySearch);
  const matchingCopyOptions = copyQuery
    ? copyOptions.filter(option => option.searchText.includes(copyQuery))
    : copyOptions;
  const selectedCopyDocument = copySelection?.version === binding?.version
    ? matchingCopyOptions.find(option => String(option.id) === copySelection?.documentId) : undefined;
  const documentId = selectedCopyDocument ? String(selectedCopyDocument.id) : '';
  const [unconfirmedCopies, setUnconfirmedCopies] = useState<Set<string>>(() => new Set());
  const copyKey = JSON.stringify([caseId, binding?.version, relativePath, copySelection?.folderVersion, documentId]);
  const copyUnconfirmed = unconfirmedCopies.has(copyKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [copyReceipt, setCopyReceipt] = useState<(CaseDiskCopyDestination & { name: string; documentId: number }) | null>(null);
  const { capture, begin } = owner;
  const ownerScope = owner.scope;
  const { capture: captureBindingEpoch, isCurrent: isCurrentBindingEpoch, invalidate: invalidateBindingEpoch } =
    useAsyncOperationOwner(JSON.stringify([caseId, ownerScope, binding?.version, bindingRetry, bindingRevision]));
  const markBindingUnavailable = useCallback((message: string) => {
    invalidateBindingEpoch();
    setCopySelection(null);
    setChoosingFolder(false);
    setError('');
    setMessage('');
    setCopyReceipt(null);
    onBindingStatus({ kind: 'unavailable', message });
  }, [invalidateBindingEpoch, onBindingStatus]);
  const connectionRequest = useMemo(
    () => open && canConfigure ? { caseId, ownerScope, capture, connectionRevision } : null,
    [open, canConfigure, caseId, ownerScope, capture, connectionRevision],
  );
  const [connectionResult, setConnectionResult] = useState<{
    request: NonNullable<typeof connectionRequest>;
    result: { items: YandexDiskConnectionDto[] } | { error: string };
  } | null>(null);
  const connectionState = connectionResult?.request === connectionRequest ? connectionResult.result : null;
  const connections = connectionState && 'items' in connectionState ? connectionState.items : null;
  const listingRequest = useMemo(
    () => open && binding?.linked ? { caseId, relativePath, offset, previousOffsets, capture, binding, revision, listingRevision, listingFolderVersion } : null,
    [open, binding, caseId, relativePath, offset, previousOffsets, capture, revision, listingRevision, listingFolderVersion],
  );
  const [listingResult, setListingResult] = useState<{ request: NonNullable<typeof listingRequest>; listing: FolderListing } | null>(null);
  const listing = listingResult?.request === listingRequest ? listingResult.listing : null;
  const page = listing?.kind === 'ready' ? listing.page : null;
  const nextPageOffset = page?.nextOffset;
  const folderVersion = relativePath ? page?.folderVersion || undefined : undefined;
  const copyFolderReady = Boolean(page) && (!relativePath || Boolean(folderVersion));
  const hasCurrentCopySelection = copyFolderReady && copySelection?.folderVersion === folderVersion;
  const savedCopy = copyReceipt && copyReceipt.version === binding?.version && copyReceipt.folder === relativePath
    && (!relativePath || (copyFolderReady && copyReceipt.folderVersion === folderVersion)) ? copyReceipt : null;
  const savedCopyPath = savedCopy ? [relativePath, savedCopy.name].filter(Boolean).join('/') : null;

  useEffect(() => {
    if (!page || !relativePath) return;
    if (copySelection && (!folderVersion || copySelection.folderVersion !== folderVersion)) {
      setCopySelection(null);
      setError(copyUnconfirmed
        ? 'Результат записи в прежнюю подпапку не подтверждён. Выберите документ заново, чтобы сохранить копию в текущую папку.'
        : 'Подпапка изменилась. Выберите документ заново, чтобы сохранить копию.');
    }
    if (copyReceipt && (!folderVersion || copyReceipt.folderVersion !== folderVersion)) {
      setCopyReceipt(null);
      setMessage('');
    }
  }, [copyReceipt, copySelection, copyUnconfirmed, folderVersion, page, relativePath]);
  const connectionAvailable = connections?.some(item => item.id === connectionId) === true;
  const normalizedFolderPath = folderPath.trim().replace(/^\/+|\/+$/g, '');

  useEffect(() => {
    const operation = capture();
    if (!operation) return;
    const controller = new AbortController();
    const current = () => operation.isCurrent() && !controller.signal.aborted;
    onBindingStatus({ kind: 'loading' });
    setCopySelection(null);
    setCopySearch('');
    setMessage('');
    setCopyReceipt(null);
    void apiService.getCaseDiskFolder(caseId, controller.signal).then(value => {
      if (!current()) return;
      const previous = verifiedBinding.current;
      if (!value.linked || !value.version || previous?.caseId !== caseId
        || previous.scope !== ownerScope || previous.version !== value.version) {
        setRelativePath('');
        setOffset(0);
        setPreviousOffsets([]);
        setListingFolderVersion(undefined);
        verifiedSubfolder.current = null;
        parentPages.current.clear();
      }
      verifiedBinding.current = { caseId, scope: ownerScope, version: value.version ?? null };
      onBindingStatus({ kind: 'ready', folder: value });
      setConnectionId(value.connectionId ?? '');
      setFolderPath(value.path ?? '');
    }).catch(failure => {
      if (!current()) return;
      onBindingStatus({
        kind: 'unavailable',
        message: extractDisplayErrorMessage(failure, 'Не удалось проверить привязку папки.'),
      });
    });
    return () => controller.abort();
  }, [bindingRetry, bindingRevision, caseId, capture, onBindingStatus, ownerScope]);

  useEffect(() => {
    if (!connectionRequest) return;
    const operation = connectionRequest.capture();
    if (!operation) return;
    let active = true;
    const current = () => active && operation.isCurrent();
    void apiService.getYandexDiskConnections().then(value => {
      if (current()) setConnectionResult({ request: connectionRequest, result: {
        items: value.connections.filter(item => item.isEnabled && item.isConfigured && !item.requiresReconnect),
      } });
    }).catch(failure => {
      if (current()) setConnectionResult({ request: connectionRequest, result: {
        error: extractDisplayErrorMessage(failure, 'Не удалось загрузить подключения Яндекс.Диска.'),
      } });
    });
    return () => { active = false; };
  }, [connectionRequest]);

  useEffect(() => {
    if (!listingRequest) return;
    const operation = listingRequest.capture();
    if (!operation) return;
    const controller = new AbortController();
    const bindingEpoch = captureBindingEpoch();
    const current = () => operation.isCurrent() && isCurrentBindingEpoch(bindingEpoch) && !controller.signal.aborted;
    const { caseId, relativePath, offset, previousOffsets, binding, listingFolderVersion } = listingRequest;
    const bindingVersion = binding.version;
    if (!bindingVersion) return;
    const lastFolder = verifiedSubfolder.current;
    const previousVersion = lastFolder?.caseId === caseId && lastFolder.scope === ownerScope
      && lastFolder.bindingVersion === bindingVersion && lastFolder.path === relativePath ? lastFolder.version : undefined;
    const expectedVersion = listingFolderVersion ?? previousVersion;
    const unavailable = (message: string, notFound: boolean) => {
      if (notFound) {
        setCopySelection(null);
        setCopyReceipt(null);
        setMessage('');
      }
      setListingResult({ request: listingRequest, listing: { kind: 'unavailable', message, notFound } });
    };
    const changedFolder = 'Открытая подпапка изменилась. Выберите её заново из папки дела.';
    const reportReplacement = () => {
      if (relativePath && expectedVersion) {
        onSubfolderReplaced?.({ version: bindingVersion, folder: relativePath, folderVersion: expectedVersion });
      }
    };
    const load = expectedVersion
      ? apiService.listCaseDiskFolder(caseId, relativePath, offset, bindingVersion, controller.signal, expectedVersion)
      : apiService.listCaseDiskFolder(caseId, relativePath, offset, bindingVersion, controller.signal);
    void load.then(value => {
      if (!current()) return;
      if (expectedVersion && value.folderVersion !== expectedVersion) {
        if (value.folderVersion) reportReplacement();
        unavailable(value.folderVersion ? changedFolder : 'Не удалось подтвердить подпапку. Повторите загрузку списка.',
          Boolean(value.folderVersion));
        return;
      }
      if (relativePath && value.folderVersion) {
        verifiedSubfolder.current = { caseId, scope: ownerScope, bindingVersion,
          path: relativePath, version: value.folderVersion };
      }
      if (offset > 0 && value.items.length === 0 && value.nextOffset == null) {
        setOffset(previousOffsets.at(-1) ?? 0);
        setPreviousOffsets(previousOffsets.slice(0, -1));
        return;
      }
      setListingResult({ request: listingRequest, listing: { kind: 'ready', page: value } });
    }).catch(async failure => {
      if (!current()) return;
      const message = extractDisplayErrorMessage(failure, 'Не удалось открыть папку дела.');
      if (invalidatesCaseDiskBinding(failure)) {
        markBindingUnavailable(message);
        return;
      }
      const notFound = failure instanceof ApiHttpFailure && failure.status === 404;
      if (notFound) {
        // The list endpoint uses 404 for both a missing folder and a case the employee can no longer view.
        const bindingConfirmed = await confirmsCaseDiskBinding(caseId, bindingVersion, controller.signal);
        if (!current()) return;
        if (!bindingConfirmed) {
          markBindingUnavailable(UNCONFIRMED_DISK_BINDING_MESSAGE);
          return;
        }
      }
      const changedSubfolder = failure instanceof ApiHttpFailure && failure.status === 409 && Boolean(relativePath);
      if (isChangedCaseDiskSubfolder(failure)) reportReplacement();
      const displayMessage = changedSubfolder ? changedFolder
        : notFound && relativePath ? 'Открытая подпапка недоступна. Проверьте её расположение в папке дела.' : message;
      unavailable(displayMessage, notFound || changedSubfolder);
    });
    return () => controller.abort();
  }, [listingRequest, captureBindingEpoch, isCurrentBindingEpoch, markBindingUnavailable, onSubfolderReplaced, ownerScope]);

  const navigate = useCallback((path: string, nextOffset = 0, expectedFolderVersion?: string) => {
    setError('');
    if (nextOffset === 0) setPreviousOffsets([]);
    if (path !== relativePath) {
      verifiedSubfolder.current = null;
      setCopySelection(null);
      setCopySearch('');
      setMessage('');
      setCopyReceipt(null);
    }
    setRelativePath(path);
    setOffset(nextOffset);
    setListingFolderVersion(expectedFolderVersion);
    setListingRevision(value => value + 1);
  }, [relativePath]);

  useEffect(() => {
    if (!requestedFolder || openedFolderRequest.current === requestedFolder
      || requestedFolder.caseId !== caseId || requestedFolder.scope !== ownerScope
      || !binding?.linked || binding.version !== requestedFolder.version || !capture()) return;
    openedFolderRequest.current = requestedFolder;
    setOpen(true);
    setChoosingFolder(false);
    parentPages.current.clear();
    navigate(requestedFolder.path, 0, requestedFolder.folderVersion);
    folderToggle.current?.focus();
    onFolderOpened?.(requestedFolder);
  }, [binding, capture, caseId, navigate, onFolderOpened, ownerScope, requestedFolder]);

  function goToPreviousPage() {
    const previousOffset = previousOffsets.at(-1);
    if (previousOffset === undefined) return;
    setPreviousOffsets(history => history.slice(0, -1));
    navigate(relativePath, previousOffset, listingFolderVersion);
  }

  function goToNextPage(nextOffset: number) {
    if (!copyFolderReady) return;
    setPreviousOffsets(history => [...history, offset]);
    navigate(relativePath, nextOffset, folderVersion);
  }

  function openSubfolder(path: string) {
    parentPages.current.set(relativePath, { offset, previousOffsets, folderVersion });
    navigate(path);
  }

  function returnToParent(path: string) {
    const position = parentPages.current.get(path);
    for (const folder of parentPages.current.keys()) {
      if (folder === path || !path || folder.startsWith(`${path}/`)) parentPages.current.delete(folder);
    }
    navigate(path, position?.offset ?? 0, position?.folderVersion);
    setPreviousOffsets(position?.previousOffsets ?? []);
  }

  function refreshBinding() {
    invalidateBindingEpoch();
    setChoosingFolder(false);
    setError('');
    setMessage('');
    setCopyReceipt(null);
    onBindingStatus({ kind: 'loading' });
    setBindingRetry(value => value + 1);
  }

  async function run(action: (isCurrent: () => boolean) => Promise<void>, clearMessage = true) {
    if (busy) return;
    const operation = begin('document:caseDiskFolder');
    if (!operation) return;
    const bindingEpoch = captureBindingEpoch();
    const current = () => operation.isCurrent() && isCurrentBindingEpoch(bindingEpoch);
    setBusy(true);
    setError('');
    if (clearMessage) setMessage('');
    try {
      await action(current);
    } catch (failure) {
      if (current()) {
        const message = extractDisplayErrorMessage(failure, 'Не удалось выполнить действие.');
        if (invalidatesCaseDiskBinding(failure)) {
          markBindingUnavailable(message);
        } else {
          setError(message);
        }
      }
    } finally {
      if (operation.isCurrent()) setBusy(false);
      operation.finish();
    }
  }

  function writeBinding(version: string, destination: BindingDestination, save: () => Promise<CaseDiskFolderState>) {
    void run(async current => {
      let value: CaseDiskFolderState;
      try {
        value = await save();
      } catch (failure) {
        if (failure instanceof ApiHttpFailure && failure.status >= 400 && failure.status < 500) throw failure;
        if (current()) markBindingUnavailable(unconfirmedBindingWrite);
        return;
      }
      if (!current()) return;
      if (!confirmsBindingWrite(value, version, destination)) {
        markBindingUnavailable(unconfirmedBindingWrite);
        return;
      }
      verifiedBinding.current = { caseId, scope: ownerScope, version: value.version ?? null };
      onBindingStatus({ kind: 'ready', folder: value });
      setConnectionId(value.connectionId ?? '');
      setFolderPath(value.path ?? '');
      parentPages.current.clear();
      navigate('');
      setMessage(value.linked ? 'Папка привязана к делу.' : 'Привязка снята. Файлы остались на Диске.');
    });
  }

  async function verifyBindingAfterMissingFile(version: string, current: () => boolean) {
    if (!current()) return false;
    const confirmed = await confirmsCaseDiskBinding(caseId, version);
    if (!current()) return false;
    if (!confirmed) markBindingUnavailable(UNCONFIRMED_DISK_BINDING_MESSAGE);
    return confirmed;
  }

  function downloadFile(path: string, documentId?: number) {
    const version = binding?.version;
    if (!version || (relativePath && !folderVersion)) return;
    void run(async current => {
      try {
        const result = documentId !== undefined
          ? await apiService.downloadCaseDiskFile(caseId, path, version, undefined, folderVersion, documentId)
          : folderVersion
            ? await apiService.downloadCaseDiskFile(caseId, path, version, undefined, folderVersion)
            : await apiService.downloadCaseDiskFile(caseId, path, version);
        if (current()) downloadBlob(result.blob, result.fileName);
      } catch (failure) {
        if (!(failure instanceof ApiHttpFailure) || (failure.status !== 404 && failure.status !== 409)) throw failure;
        if (failure.status === 404 && !await verifyBindingAfterMissingFile(version, current)) return;
        if (!current()) return;
        if (failure.status === 409) setCopySelection(null);
        if (failure.status === 409 || path === savedCopyPath) {
          setCopyReceipt(null);
          setMessage('');
        }
        setError(isChangedCaseDiskCopyContent(failure) ? CHANGED_DISK_COPY_CONTENT_MESSAGE
          : failure.status === 409 ? 'Папка изменилась во время скачивания.'
            : 'Файл недоступен для скачивания. Проверьте обновлённый список папки.');
        setListingRevision(value => value + 1);
      }
    }, false);
  }

  function recordConfirmedCopy(id: number, fileName: string, version: string, message: string) {
    if (copyUnconfirmed) setUnconfirmedCopies(previous => {
      const next = new Set(previous);
      next.delete(copyKey);
      return next;
    });
    const destination = { version, folder: relativePath, folderVersion };
    setCopySelection(null);
    onCopied?.(id, destination);
    navigate(relativePath, offset, listingFolderVersion);
    setCopyReceipt({ ...destination, name: fileName, documentId: id });
    setMessage(message);
  }

  async function verifySelectedCopy(current: () => boolean) {
    const version = binding?.version;
    if (!canEdit || !version || !selectedCopyDocument || !hasCurrentCopySelection || !copyUnconfirmed) return;
    const { id, fileName } = selectedCopyDocument;
    try {
      const result = relativePath
        ? await apiService.verifyCaseDocumentOnBoundDisk(caseId, id, version, relativePath, folderVersion)
        : await apiService.verifyCaseDocumentOnBoundDisk(caseId, id, version, '');
      if (!current()) return;
      if (confirmedCaseDiskCopyPath(result, relativePath, fileName) === null) {
        setError(hasDifferentCaseDiskFile(result) ? DIFFERENT_DISK_FILE_MESSAGE
          : 'Не удалось подтвердить совпадение с исходным документом.');
        return;
      }
      recordConfirmedCopy(id, fileName, version, 'Копия совпадает с исходным документом в CRM.');
    } catch (failure) {
      if (!current()) return;
      if (isChangedCaseDiskSubfolder(failure)) {
        setCopySelection(null);
        setError(CHANGED_DISK_SUBFOLDER_MESSAGE);
        setListingRevision(value => value + 1);
        return;
      }
      if (failure instanceof ApiHttpFailure && failure.status === 404) {
        if (!await verifyBindingAfterMissingFile(version, current) || !current()) return;
        setError('Не удалось открыть исходный документ или папку. Проверьте обновлённый список.');
        setListingRevision(value => value + 1);
        return;
      }
      throw failure;
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <button ref={folderToggle} type="button" aria-expanded={open} disabled={busy} onClick={() => setOpen(value => !value)}
        className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800">
        <FolderOpen className="size-4" aria-hidden="true" /> Папка дела на Яндекс.Диске
      </button>
      {open && <div className="mt-3 space-y-3 text-sm">
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {message && <p role="status" className="text-emerald-800">{message}</p>}
        {savedCopy && savedCopyPath && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="break-all text-emerald-800">Путь внутри папки дела: {savedCopyPath}</p>
            <button type="button" disabled={busy} className="font-medium text-indigo-700 underline disabled:opacity-50"
              onClick={() => downloadFile(savedCopyPath, savedCopy.documentId)}>Скачать сохранённую копию</button>
          </div>
        )}
        {bindingStatus.kind === 'unavailable' ? (
          <div>
            <p role="alert" className="text-red-700">{bindingStatus.message}</p>
            <button type="button" className="font-medium text-indigo-700 underline" onClick={refreshBinding}>
              Повторить проверку привязки
            </button>
          </div>
        ) : bindingStatus.kind === 'loading' && <p role="status">Проверяем привязку папки…</p>}
        {binding && !binding.linked && <p className="text-slate-600">Папка к этому делу пока не привязана.</p>}
        {connectionRequest && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-slate-600">
            {!connectionState && <p role="status">Проверяем подключения Яндекс.Диска…</p>}
            {connectionState && 'error' in connectionState && <p role="alert" className="text-red-700">{connectionState.error}</p>}
            <button type="button" disabled={busy || !connectionState} className="font-medium text-indigo-700 underline disabled:opacity-50"
              onClick={() => {
                setChoosingFolder(false);
                setConnectionRevision(value => value + 1);
              }}>
              {connectionState && 'error' in connectionState ? 'Повторить загрузку подключений' : 'Обновить подключения'}
            </button>
          </div>
        )}
        {canConfigure && binding && <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          const version = binding.version;
          if (choosingFolder || !connectionAvailable || !normalizedFolderPath || !version) return;
          writeBinding(version, { connectionId, path: normalizedFolderPath },
            () => apiService.setCaseDiskFolder(caseId, connectionId, folderPath, version));
        }}>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">Подключение
              <select value={connectionAvailable ? connectionId : ''} onChange={event => {
                setConnectionId(event.target.value);
                setFolderPath('');
                setChoosingFolder(false);
              }} disabled={busy || !connections?.length}
                className="rounded-md border border-slate-300 px-2 py-1.5">
                <option value="">Выберите подключение</option>
                {connections?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <label className="grid min-w-56 flex-1 gap-1">Путь внутри подключения
              <input value={folderPath} onChange={event => setFolderPath(event.target.value)} disabled={busy || choosingFolder || !connectionAvailable} maxLength={1000}
                placeholder="Клиенты/Папка дела" className="rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
            <button type="button" disabled={busy || !connectionAvailable}
              aria-expanded={choosingFolder} className="rounded-md border px-3 py-1.5 disabled:opacity-50"
              onClick={() => setChoosingFolder(value => !value)}>{choosingFolder ? 'Закрыть выбор папки' : 'Выбрать папку'}</button>
            <button type="submit" disabled={busy || choosingFolder || !connectionAvailable || !normalizedFolderPath || !binding.version}
              className="rounded-md border px-3 py-1.5 disabled:opacity-50">Привязать</button>
            {binding.linked && <button type="button" disabled={busy || choosingFolder || !binding.version} className="rounded-md border px-3 py-1.5 disabled:opacity-50"
              onClick={() => {
                const version = binding.version;
                if (!version) return;
                writeBinding(version, { connectionId: null, path: null }, () => apiService.unbindCaseDiskFolder(caseId, version));
              }}>Снять привязку</button>}
            <button type="button" disabled={busy || choosingFolder} className="font-medium text-indigo-700 underline"
              onClick={refreshBinding}>Обновить привязку</button>
          </div>
          {choosingFolder && connectionAvailable && <CaseDiskFolderPicker key={JSON.stringify([owner.scope, caseId, connectionId])}
            caseId={caseId} connectionId={connectionId} initialPath={folderPath} capture={capture} onSelect={path => {
              setFolderPath(path);
              setChoosingFolder(false);
            }} />}
          {connections?.length === 0
            ? <p className="text-slate-600">В разделе «Яндекс.Диск» добавьте подключение или восстановите действующее.</p>
            : connections && connectionId && !connectionAvailable && (
              <p className="text-slate-600">Выбранное подключение недоступно. Выберите другое или проверьте настройки в разделе «Яндекс.Диск».</p>
            )}
        </form>}
        {binding?.linked && !binding.version && <p>Обновите страницу, чтобы открыть файлы папки.</p>}
        {binding?.linked && binding.version && <>
          <div className="flex flex-wrap items-center gap-3">
            <nav aria-label="Путь к папке на Яндекс.Диске">
              <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 break-all text-slate-600">
                <li>
                  {pathSegments.length > 0
                    ? <button type="button" disabled={busy} className="font-medium text-indigo-700 underline disabled:opacity-50"
                        onClick={() => returnToParent('')}>Папка дела</button>
                    : <span aria-current="location">Папка дела</span>}
                </li>
                {pathSegments.map((segment, index) => {
                  const path = pathSegments.slice(0, index + 1).join('/');
                  return (
                    <li key={path} className="flex items-center gap-2">
                      <span aria-hidden="true">/</span>
                      {path === relativePath
                        ? <span aria-current="location">{segment}</span>
                        : <button type="button" disabled={busy} className="font-medium text-indigo-700 underline disabled:opacity-50"
                            onClick={() => returnToParent(path)}>{segment}</button>}
                    </li>
                  );
                })}
              </ol>
            </nav>
            {relativePath && <button type="button" disabled={busy} className="font-medium text-indigo-700" onClick={() => returnToParent(pathSegments.slice(0, -1).join('/'))}>На уровень выше</button>}
            <button type="button" disabled={busy} className="font-medium text-indigo-700" onClick={() => navigate(relativePath, offset, listingFolderVersion)}>
              {listing?.kind === 'unavailable' ? 'Повторить загрузку списка' : 'Обновить список'}
            </button>
          </div>
          {!listing && <p role="status">Загружаем файлы…</p>}
          {listing?.kind === 'unavailable' && (
            <div className="space-y-1">
              <p role="alert" className="text-red-700">{listing.message}</p>
              {listing.notFound && (
                <button type="button" disabled={busy} className="font-medium text-indigo-700 underline disabled:opacity-50"
                  onClick={relativePath ? () => returnToParent('') : refreshBinding}>
                  {relativePath ? 'Вернуться в папку дела' : 'Перепроверить привязку папки'}
                </button>
              )}
            </div>
          )}
          {page && !copyFolderReady && <div className="space-y-1">
            <p role="alert" className="text-amber-800">Не удалось подтвердить подпапку. Обновите список перед скачиванием или сохранением копии.</p>
            <button type="button" disabled={busy} className="font-medium text-indigo-700 underline disabled:opacity-50"
              onClick={() => setListingRevision(value => value + 1)}>Обновить список папки</button>
          </div>}
          {page && page.items.length === 0 && <p className="text-slate-600">На этой странице нет файлов и папок.</p>}
          {page && <ul className="divide-y divide-slate-100">
            {page.items.map(item => {
              const path = relativePath ? `${relativePath}/${item.name}` : item.name;
              const modified = item.modified && formatDateTimeInTimeZone(item.modified, timeZoneId);
              const size = !item.isDirectory && item.size !== null && Number.isFinite(item.size) && item.size >= 0
                ? formatFileSize(item.size) : null;
              return <li key={item.name} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-all">
                  {item.name}
                  {!item.isDirectory && item.name === savedCopy?.name && (
                    <span className="ml-2 text-xs font-medium text-emerald-800">Сохранённая копия</span>
                  )}
                  {(size || modified) && <span className="mt-0.5 flex flex-wrap gap-x-3 break-normal text-xs text-slate-600">
                    {size && <span>{size}</span>}
                    {modified && <span>Изменено <time dateTime={item.modified ?? undefined}>{modified}</time></span>}
                  </span>}
                </span>
                {item.isDirectory ? <button type="button" disabled={busy} className="text-indigo-700" onClick={() => openSubfolder(path)}>Открыть</button>
                  : <button type="button" disabled={busy || !copyFolderReady} className="text-indigo-700 disabled:opacity-50"
                      onClick={() => downloadFile(path, savedCopy && item.name === savedCopy.name ? savedCopy.documentId : undefined)}>Скачать</button>}
              </li>;
            })}
          </ul>}
          {(offset > 0 || page?.nextOffset != null) && <div className="flex flex-wrap gap-3">
            {offset > 0 && <button type="button" disabled={busy} className="text-indigo-700" onClick={() => navigate(relativePath, 0, listingFolderVersion)}>Первая страница</button>}
            {previousOffsets.length > 0 && offset > 0 && <button type="button" disabled={busy} className="text-indigo-700" onClick={goToPreviousPage}>Назад</button>}
            {nextPageOffset != null && nextPageOffset > offset &&
              <button type="button" disabled={busy || !copyFolderReady} className="text-indigo-700 disabled:opacity-50" onClick={() => goToNextPage(nextPageOffset)}>Далее</button>}
          </div>}
          {canEdit && binding.version && documents.length > 0 && <div className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-3">
            {copyUnconfirmed && (
              <p role="alert" className="basis-full text-amber-900">
                Яндекс.Диск не подтвердил сохранение. Файл мог уже появиться в этой папке. Проверьте копию перед повтором.
              </p>
            )}
            <label className="grid min-w-0 max-w-full gap-1">Поиск документа для копирования
              <input type="search" value={copySearch} maxLength={255} disabled={busy || !page}
                className="max-w-full rounded-md border border-slate-300 px-2 py-1.5"
                onChange={event => {
                  const query = normalizeCopySearch(event.target.value);
                  setCopySearch(event.target.value);
                  if (documentId && !copyOptions.some(option => String(option.id) === documentId
                    && option.searchText.includes(query))) setCopySelection(null);
                }} />
            </label>
            {copyQuery && matchingCopyOptions.length === 0 && (
              <p role="status" className="text-slate-600">Документы по этому запросу не найдены.</p>
            )}
            <label className="grid min-w-0 max-w-full gap-1">Документ из карточки дела
              <select value={documentId} disabled={busy || !copyFolderReady} onChange={event => {
                const version = binding.version;
                const documentId = event.target.value;
                setCopySelection(copyFolderReady && version && documentId ? { documentId, version, folderVersion } : null);
              }}
                className="max-w-full rounded-md border border-slate-300 px-2 py-1.5">
                <option value="">Выберите документ</option>
                {matchingCopyOptions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {copyUnconfirmed && <button type="button" disabled={busy || !hasCurrentCopySelection || !documentId}
              className="rounded-md border px-3 py-1.5 disabled:opacity-50" onClick={() => void run(verifySelectedCopy)}>
              Проверить копию на Диске
            </button>}
            <button type="button" disabled={busy || !hasCurrentCopySelection || !documentId}
              className="rounded-md border px-3 py-1.5 disabled:opacity-50" onClick={() => void run(async current => {
                const version = binding.version;
                if (!version || !selectedCopyDocument || !hasCurrentCopySelection) return;
                const { id, fileName } = selectedCopyDocument;
                const discardRejectedCopy = onCopyStarted?.(id, fileName, { version, folder: relativePath, folderVersion });
                setCopyReceipt(null);
                try {
                  const result = relativePath
                    ? await apiService.uploadCaseDocumentToBoundDiskFolder(caseId, id, version, undefined, relativePath, folderVersion)
                    : await apiService.uploadCaseDocumentToBoundDiskFolder(caseId, id, version);
                  if (confirmedCaseDiskCopyPath(result, relativePath, fileName) === null) {
                    throw new Error('Яндекс.Диск не подтвердил сохранение.');
                  }
                } catch (failure) {
                  if (!current()) return;
                  if (failure instanceof ApiHttpFailure && failure.status < 500 && failure.status !== 408) {
                    discardRejectedCopy?.();
                  }
                  if (failure instanceof ApiHttpFailure && (failure.status === 404 || failure.status === 409)) {
                    if (failure.status === 404 && !await verifyBindingAfterMissingFile(version, current)) return;
                    if (!current()) return;
                    setCopySelection(null);
                    setError(isChangedCaseDiskSubfolder(failure) ? CHANGED_DISK_SUBFOLDER_MESSAGE
                      : failure.status === 409
                        ? 'Копия не сохранена. Папка могла измениться, или в ней уже есть файл с таким именем. Проверьте список перед новой попыткой.'
                        : 'Не удалось сохранить копию. Проверьте исходный документ и открытую папку.');
                    setListingRevision(value => value + 1);
                    return;
                  }
                  if (failure instanceof ApiHttpFailure && failure.status < 500 && failure.status !== 408) throw failure;
                  setUnconfirmedCopies(previous => new Set(previous).add(copyKey));
                  navigate(relativePath, offset, listingFolderVersion);
                  return;
                }
                if (!current()) return;
                recordConfirmedCopy(id, fileName, version, 'Документ сохранён в папке дела.');
              })}>{copyUnconfirmed ? 'Повторить сохранение копии'
                : relativePath ? 'Сохранить в открытую подпапку' : 'Сохранить в папку дела'}</button>
          </div>}
        </>}
      </div>}
    </section>
  );
}
