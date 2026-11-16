import { useEffect, useRef, useState } from 'react';
import type { CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService, type CaseDiskFolderChoices } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type Props = {
  caseId: number;
  initialPath: string;
  capture: CaseOperationParent['capture'];
  onSelect: (path: string, folderVersion?: string) => void;
} & ({ connectionId: string; version?: never } | { version: string; connectionId?: never });

const trimFolderPath = (value: string) => value.trim().replace(/^\/+|\/+$/g, '');
type FolderLocation = { path: string; offsets: number[]; expectedFolderVersion?: string };

export function CaseDiskFolderPicker({ caseId, connectionId, version, initialPath, capture, onSelect }: Props) {
  const [location, setLocation] = useState<FolderLocation>(() => ({ path: trimFolderPath(initialPath), offsets: [0] }));
  const [pathInput, setPathInput] = useState(() => trimFolderPath(initialPath));
  const [pathError, setPathError] = useState('');
  const parentLocations = useRef(new Map<string, FolderLocation>());
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{
    requestKey: string;
    isCurrent: () => boolean;
    value: { page: CaseDiskFolderChoices & { folderVersion?: string | null } } | { error: string };
  } | null>(null);
  const { path, offsets, expectedFolderVersion } = location;
  const offset = offsets[offsets.length - 1];
  const requestKey = JSON.stringify([caseId, connectionId, version, path, offset, expectedFolderVersion, retry]);
  const result = loaded?.requestKey === requestKey && loaded.isCurrent() ? loaded.value : null;
  const enteredPathPending = trimFolderPath(pathInput) !== path;
  const boundToCase = version !== undefined;
  const rootLabel = boundToCase ? 'Папка дела' : 'Корень подключения';
  const pathExample = boundToCase ? 'Документы/Приложения' : 'Клиенты/Папка дела';

  useEffect(() => {
    const operation = capture();
    if (!operation) return;
    const controller = new AbortController();
    const current = () => operation.isCurrent() && !controller.signal.aborted;
    const load = version !== undefined
      ? (expectedFolderVersion
        ? apiService.listCaseDiskFolder(caseId, path, offset, version, controller.signal, expectedFolderVersion)
        : apiService.listCaseDiskFolder(caseId, path, offset, version, controller.signal)).then(page => ({
        folders: page.items.filter(item => item.isDirectory).map(item => item.name),
        nextOffset: page.nextOffset,
        folderVersion: page.folderVersion,
      }))
      : apiService.listCaseDiskFolderChoices(caseId, connectionId, path, offset, controller.signal);
    void load.then(page => {
      if (!current()) return;
      if (expectedFolderVersion && (!('folderVersion' in page) || page.folderVersion !== expectedFolderVersion)) {
        throw new Error('Открытая подпапка изменилась. Выберите её заново из родительской папки.');
      }
      setLoaded({ requestKey, isCurrent: current, value: { page } });
    }).catch(error => {
      if (current()) setLoaded({ requestKey, isCurrent: current,
        value: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить папки.') } });
    });
    return () => controller.abort();
  }, [capture, caseId, connectionId, version, path, offset, expectedFolderVersion, requestKey]);

  function browse(nextPath: string, nextOffsets = [0], folderVersion?: string) {
    setPathInput(nextPath);
    setPathError('');
    setLocation({ path: nextPath, offsets: nextOffsets, expectedFolderVersion: folderVersion });
    setRetry(value => value + 1);
  }

  function openEnteredPath() {
    const nextPath = trimFolderPath(pathInput);
    if (nextPath.length > 1000 || /[\\:\p{Cc}]/u.test(nextPath)
      || (nextPath && nextPath.split('/').some(part => !part || part !== part.trim() || part === '.' || part === '..'))) {
      setPathError(`Укажите путь внутри ${boundToCase ? 'папки дела' : 'подключения'}, например ${pathExample}.`);
      return;
    }
    if (nextPath !== path) parentLocations.current.clear();
    browse(nextPath, [0], nextPath === path ? folderVersion ?? expectedFolderVersion : undefined);
  }

  const segments = path ? path.split('/') : [];
  function returnToFolder(folder: string) {
    const saved = parentLocations.current.get(folder);
    for (const visited of parentLocations.current.keys()) {
      if (visited === folder || !folder || visited.startsWith(`${folder}/`)) parentLocations.current.delete(visited);
    }
    browse(folder, saved?.offsets, saved?.expectedFolderVersion);
  }

  const page = result && 'page' in result ? result.page : null;
  const nextOffset = page?.nextOffset;
  const folderVersion = boundToCase && path ? page?.folderVersion || undefined : undefined;
  const missingFolderVersion = Boolean(boundToCase && path && page && !folderVersion);
  const canSelectFolder = Boolean((boundToCase || path) && page && !enteredPathPending && !missingFolderVersion);
  return (
    <fieldset className="space-y-2 rounded-md border border-slate-200 p-3">
      <legend className="px-1 font-medium">Выбор папки на Яндекс.Диске</legend>
      <div className="flex flex-wrap items-center gap-3">
        <nav aria-label="Путь при выборе папки">
          <ol className="flex flex-wrap items-center gap-2 break-all">
            <li>{path ? <button type="button" className="text-indigo-700 underline"
              onClick={() => returnToFolder('')}>{rootLabel}</button> : <span aria-current="location">{rootLabel}</span>}</li>
            {segments.map((segment, index) => {
              const parent = segments.slice(0, index + 1).join('/');
              return <li key={parent} className="flex items-center gap-2">
                <span aria-hidden="true">/</span>
                {parent === path ? <span aria-current="location">{segment}</span>
                  : <button type="button" className="text-indigo-700 underline"
                      onClick={() => returnToFolder(parent)}>{segment}</button>}
              </li>;
            })}
          </ol>
        </nav>
        {path && <button type="button" className="text-indigo-700 underline"
          onClick={() => returnToFolder(segments.slice(0, -1).join('/'))}>К родительской папке</button>}
        {(boundToCase || path) && page && <button type="button"
          className="rounded-md border px-2 py-1 disabled:opacity-50" disabled={!canSelectFolder}
          onClick={() => {
            if (!canSelectFolder || !loaded?.isCurrent()) return;
            if (folderVersion) onSelect(path, folderVersion);
            else onSelect(path);
          }}>Выбрать эту папку</button>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          Открыть папку по пути
          <input className="min-w-0 rounded-md border border-slate-300 px-2 py-1" value={pathInput}
            maxLength={1000} placeholder={pathExample} aria-invalid={Boolean(pathError)}
            onChange={event => { setPathInput(event.target.value); setPathError(''); }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              openEnteredPath();
            }} />
        </label>
        <button type="button" className="rounded-md border px-2 py-1" onClick={openEnteredPath}>Перейти к папке</button>
      </div>
      {pathError ? <p role="alert" className="text-red-700">{pathError}</p>
        : enteredPathPending && <p className="text-sm text-slate-600">Сначала откройте папку по введённому пути.</p>}
      {missingFolderVersion && (
        <div role="alert">
          <p>Не удалось подтвердить выбранную подпапку.</p>
          <button type="button" className="text-indigo-700 underline" onClick={() => setRetry(value => value + 1)}>
            Повторить загрузку папки
          </button>
        </div>
      )}
      {!result && <p role="status">Загружаем папки…</p>}
      {result && 'error' in result && <div>
        <p role="alert" className="text-red-700">{result.error}</p>
        <button type="button" className="text-indigo-700 underline"
          onClick={() => setRetry(value => value + 1)}>Повторить загрузку папок</button>
      </div>}
      {page && (page.folders.length > 0 ? (
        <ul className="max-h-60 space-y-1 overflow-auto">
          {page.folders.map(name => <li key={name}>
            <button type="button" className="break-all text-left text-indigo-700 underline"
              onClick={() => {
                parentLocations.current.set(path, { ...location, expectedFolderVersion: folderVersion });
                browse(path ? `${path}/${name}` : name);
              }}>{name}</button>
          </li>)}
        </ul>
      ) : <p>На этой странице нет вложенных папок.</p>)}
      <div className="flex flex-wrap gap-3">
        {offsets.length > 1 && <button type="button" className="text-indigo-700 underline"
          onClick={() => browse(path, offsets.slice(0, -1), expectedFolderVersion)}>Предыдущая страница папок</button>}
        {nextOffset != null && nextOffset > offset && <button type="button" disabled={missingFolderVersion}
          className="text-indigo-700 underline disabled:opacity-50"
          onClick={() => browse(path, [...offsets, nextOffset], folderVersion)}>Следующая страница папок</button>}
      </div>
    </fieldset>
  );
}
