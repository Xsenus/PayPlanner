import { useEffect, useId, useRef, useState } from 'react';
import { File as FileIcon, Folder } from 'lucide-react';

import { useNestedCaseOperationOwner, type CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService, type CaseYandexDiskListingDto, type CaseYandexDiskResourceDto } from '../../services/api';
import { isCaseFolderBindingVersion } from '../../services/caseDocumentUploadAttempts';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { awaitOwnedUiResult, StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { CaseYandexFolderBindingForm } from './CaseYandexFolderBindingForm';

const pageSize = 100;
const buttonClass = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const bindingChanged = 'Привязка папки дела изменилась. Откройте папку заново.';
const folderReadTimeout = 'Яндекс.Диск не ответил. Повторите открытие папки.';
const fileDownloadTimeout = 'Яндекс.Диск не ответил. Повторите скачивание файла.';

type View =
  | { state: 'closed' }
  | { state: 'loading' }
  | { state: 'ready'; listing: CaseYandexDiskListingDto }
  | { state: 'error'; message: string; retry?: { path: string; offset: number; bindingVersion?: string } };

function childResourcePath(parent: string, item: CaseYandexDiskResourceDto) {
  const { name } = item;
  if (!name || name === '.' || name === '..'
    || name.includes('/') || name.includes('\\') || name.includes(':') || /\p{Cc}/u.test(name)) return null;
  const path = parent ? `${parent}/${name}` : name;
  return path.length <= 2048 && path === item.path ? path : null;
}

function folderError(error: unknown) {
  if (isHttpErrorStatus(error, 401)) return 'Сессия истекла. Войдите снова.';
  if (isHttpErrorStatus(error, 403)) return 'Нет доступа к папке дела.';
  if (isHttpErrorStatus(error, 404)) return 'Папка дела не привязана или недоступна.';
  if (isHttpErrorStatus(error, 409)) return bindingChanged;
  return 'Не удалось загрузить папку Яндекс.Диска.';
}

type UploadProps = { caseId: number; owner: CaseOperationParent; onUploadChanged: (published: boolean) => void };

function CaseYandexFolderUpload({ caseId, owner, onUploadChanged, onFileSelected, version }: UploadProps & {
  onFileSelected: () => void;
  version: string;
}) {
  const uploadOwner = useNestedCaseOperationOwner(`case-folder-upload:${version}`, owner);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');

  const upload = async () => {
    if (!file) return;
    const operation = uploadOwner.begin('case-folder-upload');
    if (!operation) return;
    setError('');
    let published = false;
    try {
      await awaitOwnedUiResult(() => apiService.uploadCaseDocument(caseId, file, { caseFolderBindingVersion: version }), operation.isCurrent);
      published = true;
      if (input.current) input.current.value = '';
      setFile(null);
    } catch (cause) {
      if (operation.isCurrent() && !(cause instanceof StaleUiOperationError))
        setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить документ в папку дела.'));
    } finally {
      if (operation.isCurrent()) onUploadChanged(published);
      operation.finish();
    }
  };

  return (
    <form className="space-y-2 border-t border-slate-100 pt-3" onSubmit={(event) => {
      event.preventDefault();
      void upload();
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" aria-label="Файл для папки дела" disabled={uploadOwner.busy}
          className="max-w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setError('');
            onFileSelected();
          }} />
        <button type="submit" className={buttonClass} disabled={!file || uploadOwner.busy}>
          {uploadOwner.kind === 'case-folder-upload' ? 'Загружаем…' : 'Загрузить в папку дела'}
        </button>
      </div>
      <p role="status" className="sr-only">
        {uploadOwner.kind === 'case-folder-upload' && !error ? 'Загрузка файла идёт. Дождитесь результата.' : null}
      </p>
      {error ? <p role="alert" className="text-sm text-amber-900">{error}</p> : null}
    </form>
  );
}

export function CaseYandexFolderPanel({ caseId, owner, canBind, canUpload, onUploadChanged }: UploadProps & { canBind: boolean; canUpload: boolean }) {
  const titleId = useId();
  const pending = useRef<AbortController | null>(null);
  const pendingDownload = useRef<AbortController | null>(null);
  const [view, setView] = useState<View>({ state: 'closed' });
  const [downloading, setDownloading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [uploadConfirmed, setUploadConfirmed] = useState(false);
  const [bindingOpen, setBindingOpen] = useState(false);
  const [bindingSaved, setBindingSaved] = useState(false);
  useEffect(() => () => {
    pending.current?.abort();
    pendingDownload.current?.abort();
  }, []);

  const clearDownload = () => {
    pendingDownload.current?.abort();
    pendingDownload.current = null;
    setDownloading(false);
    setFileError('');
  };

  const close = () => {
    pending.current?.abort();
    pending.current = null;
    clearDownload();
    setUploadConfirmed(false);
    setView({ state: 'closed' });
  };

  const load = async (path = '', offset = 0, bindingVersion?: string, keepListing = false) => {
    const read = owner.capture();
    if (!read) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const current = () => pending.current === controller && read.isCurrent();
    setBindingSaved(false);
    if (!keepListing) setUploadConfirmed(false);
    if (!keepListing || view.state === 'error') {
      clearDownload();
      setView({ state: 'loading' });
    }
    const retryPage = { path, offset, bindingVersion };
    const fail = (message: string, retry?: { path: string; offset: number; bindingVersion?: string }) => {
      clearDownload();
      if (!retry) setUploadConfirmed(false);
      setView({ state: 'error', message, retry });
    };
    try {
      const result = await awaitAbortableRequest(controller, async (signal) => {
        const version = bindingVersion ?? (await apiService.getCaseYandexDiskFolder(caseId, signal)).version;
        signal.throwIfAborted();
        if (!current() || !version) return null;
        const listing = await apiService.listCaseYandexDiskFolder(caseId, path, pageSize, offset, signal);
        return { version, listing };
      }, 30_000, folderReadTimeout);
      if (!current() || controller.signal.aborted) return;
      if (!result) {
        fail('Не удалось подтвердить привязку папки дела.');
        return;
      }
      const { version, listing } = result;
      if (listing.bindingVersion !== version) {
        fail(bindingChanged);
        return;
      }
      const { page } = listing;
      if (page.path !== path || page.offset !== offset || page.limit !== pageSize) {
        fail('Не удалось подтвердить страницу папки дела.');
        return;
      }
      setView({ state: 'ready', listing });
    } catch (error) {
      if (!current()) return;
      if (controller.signal.aborted) {
        if (error instanceof Error && error.message === folderReadTimeout) fail(folderReadTimeout, retryPage);
      } else if (keepListing && ![401, 403, 404, 409].some(status => isHttpErrorStatus(error, status))) {
        fail('Не удалось обновить список файлов папки.', retryPage);
      } else {
        fail(folderError(error));
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };

  const download = async (path: string, version: string) => {
    const read = owner.capture();
    if (!read || pendingDownload.current) return;
    const controller = new AbortController();
    pendingDownload.current = controller;
    const current = () => pendingDownload.current === controller && read.isCurrent();
    setDownloading(true);
    setFileError('');
    try {
      const file = await awaitAbortableRequest(controller,
        (signal) => apiService.downloadCaseYandexDiskFile(caseId, version, path, signal), 120_000, fileDownloadTimeout);
      if (current() && !controller.signal.aborted) downloadBlob(file.blob, file.fileName);
    } catch (error) {
      if (!current()) return;
      if (controller.signal.aborted) {
        if (error instanceof Error && error.message === fileDownloadTimeout) setFileError(fileDownloadTimeout);
        return;
      }
      if ([401, 403, 409].some(status => isHttpErrorStatus(error, status))) {
        setUploadConfirmed(false);
        setView({ state: 'error', message: folderError(error) });
      } else {
        setFileError(isHttpErrorStatus(error, 404) ? 'Файл больше недоступен.' : 'Не удалось скачать файл.');
      }
    } finally {
      if (pendingDownload.current === controller) {
        pendingDownload.current = null;
        if (read.isCurrent()) setDownloading(false);
      }
    }
  };

  if (!owner.capture()) return null;
  const listing = view.state === 'ready' ? view.listing : null;
  const page = listing?.page;
  const checkedAt = listing?.checkedAt;
  const formattedCheckTime = typeof checkedAt === 'string' ? formatDateTimeInTimeZone(checkedAt) : '';
  const editingBinding = canBind && bindingOpen;

  return (
    <section aria-labelledby={titleId} className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="text-sm font-semibold text-slate-900">Папка дела на Яндекс.Диске</h2>
        <div className="flex flex-wrap gap-2">
          {canBind && !editingBinding ? (
            <button type="button" className={buttonClass} onClick={() => {
              close();
              setBindingSaved(false);
              setBindingOpen(true);
            }}>Настроить привязку папки</button>
          ) : null}
          {!editingBinding && (view.state === 'closed' ? (
            <button type="button" className={buttonClass} onClick={() => void load()}>Открыть папку</button>
          ) : (
            <button type="button" className={buttonClass} onClick={close}>Закрыть папку</button>
          ))}
        </div>
      </div>
      {editingBinding ? (
        <CaseYandexFolderBindingForm caseId={caseId} owner={owner} onClose={() => setBindingOpen(false)} onSaved={() => {
          setBindingOpen(false);
          setBindingSaved(true);
        }} />
      ) : null}
      {bindingSaved ? <p role="status" className="mt-3 text-sm text-emerald-800">Папка привязана.</p> : null}
      {uploadConfirmed ? <p role="status" className="mt-3 text-sm text-emerald-800">Документ добавлен в дело.</p> : null}
      {view.state === 'loading' ? <p role="status" className="mt-3 text-sm text-slate-600">Загружаем папку…</p> : null}
      {view.state === 'error' ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-amber-900">{view.message}</p>
          <button type="button" className={buttonClass}
            onClick={() => void load(view.retry?.path, view.retry?.offset, view.retry?.bindingVersion, uploadConfirmed)}>
            {uploadConfirmed ? 'Обновить список файлов папки' : 'Открыть заново'}
          </button>
        </div>
      ) : null}
      {listing && page ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            {page.path ? (
              <button type="button" className={buttonClass} onClick={() => void load(page.path.slice(0, Math.max(0, page.path.lastIndexOf('/'))), 0, listing.bindingVersion)}>
                На уровень выше
              </button>
            ) : null}
            <p className="break-all whitespace-pre-wrap text-sm text-slate-600">{page.path || 'Корневая папка дела'}</p>
            {formattedCheckTime ? (
              <p className="text-sm text-slate-600">Папка проверена <time dateTime={checkedAt}>{formattedCheckTime}</time></p>
            ) : null}
          </div>
          {page.items.length ? (
            <ul className="divide-y divide-slate-100">
              {page.items.map((item) => {
                const child = childResourcePath(page.path, item);
                const name = item.name.trim() ? item.name : 'Имя состоит из пробелов';
                return (
                  <li key={item.path} className="flex items-start gap-2 py-2 text-sm text-slate-700">
                    {item.type === 'dir' ? <Folder aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />
                      : <FileIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />}
                    {child && item.type === 'dir' ? (
                      <button type="button" className="break-all whitespace-pre-wrap text-left font-medium text-blue-700 hover:underline"
                        onClick={() => void load(child, 0, listing.bindingVersion)}>{name}</button>
                    ) : child && item.type === 'file' ? (
                      <button type="button" className="break-all whitespace-pre-wrap text-left font-medium text-blue-700 hover:underline disabled:text-slate-500"
                        aria-label={`Скачать файл ${name}`} disabled={downloading}
                        onClick={() => void download(child, listing.bindingVersion)}>{name}</button>
                    ) : <span className="break-all whitespace-pre-wrap">{name}</span>}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-slate-600">{page.offset === 0 ? 'Папка пуста.' : 'На этой странице нет файлов и папок.'}</p>}
          {downloading ? <p role="status" className="text-sm text-slate-600">Скачиваем файл…</p> : null}
          {fileError ? <p role="alert" className="text-sm text-amber-900">{fileError}</p> : null}
          {page.offset > 0 || page.total > page.limit ? (
            <nav aria-label="Страницы папки дела" className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              <button type="button" className={buttonClass} disabled={page.offset === 0}
                onClick={() => void load(page.path, Math.max(0, page.offset - page.limit), listing.bindingVersion)}>Предыдущая страница</button>
              <button type="button" className={buttonClass} disabled={page.offset + page.limit >= page.total}
                onClick={() => void load(page.path, page.offset + page.limit, listing.bindingVersion)}>Следующая страница</button>
            </nav>
          ) : null}
          {page.isReadOnly
            ? <p className="border-t border-slate-100 pt-3 text-sm text-slate-600">Архивная папка доступна только для чтения.</p>
            : null}
          {canUpload && !page.isReadOnly && !page.path && isCaseFolderBindingVersion(listing.bindingVersion) ? (
            <CaseYandexFolderUpload key={listing.bindingVersion} caseId={caseId} owner={owner}
              version={listing.bindingVersion} onFileSelected={() => setUploadConfirmed(false)} onUploadChanged={(published) => {
                onUploadChanged(published);
                if (published) {
                  setUploadConfirmed(true);
                  void load(page.path, page.offset, listing.bindingVersion, true);
                }
              }} />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
