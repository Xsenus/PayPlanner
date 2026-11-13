import { useEffect, useState } from 'react';
import type { CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService, type CaseDiskFolderChoices } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type Props = {
  caseId: number;
  connectionId: string;
  capture: CaseOperationParent['capture'];
  onSelect: (path: string) => void;
};

export function CaseDiskFolderPicker({ caseId, connectionId, capture, onSelect }: Props) {
  const [location, setLocation] = useState({ path: '', offsets: [0] });
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ page: CaseDiskFolderChoices } | { error: string } | null>(null);
  const { path, offsets } = location;
  const offset = offsets[offsets.length - 1];

  useEffect(() => {
    const operation = capture();
    if (!operation) return;
    const controller = new AbortController();
    const current = () => operation.isCurrent() && !controller.signal.aborted;
    void apiService.listCaseDiskFolderChoices(caseId, connectionId, path, offset, controller.signal).then(page => {
      if (current()) setResult({ page });
    }).catch(error => {
      if (current()) setResult({ error: extractDisplayErrorMessage(error, 'Не удалось загрузить папки.') });
    });
    return () => controller.abort();
  }, [capture, caseId, connectionId, path, offset, retry]);

  function browse(nextPath: string, nextOffsets = [0]) {
    setResult(null);
    setLocation({ path: nextPath, offsets: nextOffsets });
  }

  const page = result && 'page' in result ? result.page : null;
  const nextOffset = page?.nextOffset;
  return (
    <fieldset className="space-y-2 rounded-md border border-slate-200 p-3">
      <legend className="px-1 font-medium">Выбор папки на Яндекс.Диске</legend>
      <div className="flex flex-wrap items-center gap-3">
        <span className="break-all">{path || 'Корень подключения'}</span>
        {path && <button type="button" className="text-indigo-700 underline"
          onClick={() => browse(path.split('/').slice(0, -1).join('/'))}>К родительской папке</button>}
        {path && page && <button type="button" className="rounded-md border px-2 py-1"
          onClick={() => onSelect(path)}>Выбрать эту папку</button>}
      </div>
      {!result && <p role="status">Загружаем папки…</p>}
      {result && 'error' in result && <div>
        <p role="alert" className="text-red-700">{result.error}</p>
        <button type="button" className="text-indigo-700 underline" onClick={() => {
          setResult(null);
          setRetry(value => value + 1);
        }}>Повторить загрузку папок</button>
      </div>}
      {page && (page.folders.length > 0 ? (
        <ul className="max-h-60 space-y-1 overflow-auto">
          {page.folders.map(name => <li key={name}>
            <button type="button" className="break-all text-left text-indigo-700 underline"
              onClick={() => browse(path ? `${path}/${name}` : name)}>{name}</button>
          </li>)}
        </ul>
      ) : <p>На этой странице нет вложенных папок.</p>)}
      <div className="flex flex-wrap gap-3">
        {offsets.length > 1 && <button type="button" className="text-indigo-700 underline"
          onClick={() => browse(path, offsets.slice(0, -1))}>Предыдущая страница папок</button>}
        {nextOffset != null && <button type="button" className="text-indigo-700 underline"
          onClick={() => browse(path, [...offsets, nextOffset])}>Следующая страница папок</button>}
      </div>
    </fieldset>
  );
}
