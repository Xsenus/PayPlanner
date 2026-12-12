import { useEffect, useRef, useState, type FormEvent } from 'react';

import type { CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService, type CaseYandexDiskBindingOptionsDto } from '../../services/api';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { isHttpErrorStatus } from '../../utils/errorUtils';
import { SystemSelect } from '../ui/SystemSelect';

type BindingView =
  | { state: 'loading' }
  | { state: 'editing'; options: CaseYandexDiskBindingOptionsDto }
  | { state: 'saving' }
  | { state: 'error'; message: string };

const optionsTimeout = 'Сведения о привязке папки не успели загрузиться.';
const bindingTimeout = 'Сохранение привязки не подтвердилось. Обновите сведения о привязке.';

function isRelativeSubfolder(path: string) {
  return path.length > 0 && path.length <= 2048 && !path.includes('\\') && !path.includes(':') && !/\p{Cc}/u.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..');
}

function bindingError(error: unknown, saving: boolean) {
  if (isHttpErrorStatus(error, 401)) return 'Сессия истекла. Войдите снова.';
  if (isHttpErrorStatus(error, 403)) return 'Нет права изменять привязку папки дела.';
  if (isHttpErrorStatus(error, 404)) return 'Дело, подключение или папка недоступны.';
  if (isHttpErrorStatus(error, 409)) return 'Привязка или подключение изменились. Обновите сведения и подтвердите выбор заново.';
  if (isHttpErrorStatus(error, 400)) return 'Проверьте относительный путь к существующей папке.';
  return saving
    ? 'Не удалось подтвердить изменение. Обновите сведения о привязке.'
    : 'Не удалось загрузить сведения о привязке папки.';
}

export function CaseYandexFolderBindingForm({ caseId, owner, onClose, onSaved }: {
  caseId: number;
  owner: CaseOperationParent;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { capture, begin, busy } = owner;
  const [view, setView] = useState<BindingView>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [connectionId, setConnectionId] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const pendingSave = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const controller = pendingSave.current;
    pendingSave.current = null;
    controller?.abort();
  }, []);

  useEffect(() => {
    const read = capture();
    if (!read) return;
    const controller = new AbortController();
    let active = true;
    const current = () => active && read.isCurrent();
    void awaitAbortableRequest(controller, signal => apiService.getCaseYandexDiskBindingOptions(caseId, signal),
      10_000, optionsTimeout).then((options) => {
      if (!current()) return;
      if (!Array.isArray(options?.connections)
        || (options.version !== null && (typeof options.version !== 'string' || !options.version))) {
        throw new Error('Incomplete binding options');
      }
      setView({ state: 'editing', options });
    }).catch(error => {
      if (current()) setView({ state: 'error', message: controller.signal.aborted ? optionsTimeout : bindingError(error, false) });
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, capture, caseId]);

  const reload = () => {
    setConnectionId('');
    setFolderPath('');
    setView({ state: 'loading' });
    setAttempt(value => value + 1);
  };
  const options = view.state === 'editing' ? view.options : null;
  const valid = !!options?.connections.some(connection => connection.id === connectionId) && isRelativeSubfolder(folderPath);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!options || !valid || pendingSave.current) return;
    const operation = begin('case-yandex-folder:bind');
    if (!operation) return;
    const controller = new AbortController();
    pendingSave.current = controller;
    setView({ state: 'saving' });
    const current = () => pendingSave.current === controller && operation.isCurrent();
    try {
      const binding = await awaitAbortableRequest(controller, signal => apiService.bindCaseYandexDiskFolder(caseId, {
        connectionId, folderPath, expectedVersion: options.version,
      }, signal), 30_000, bindingTimeout);
      if (!current()) return;
      if (!binding?.version || binding.version === options.version) throw new Error('Unconfirmed case folder binding');
      onSaved();
    } catch (error) {
      if (current()) setView({ state: 'error', message: controller.signal.aborted ? bindingTimeout : bindingError(error, true) });
    } finally {
      if (pendingSave.current === controller) pendingSave.current = null;
      operation.finish();
    }
  };

  if (!capture()) return null;
  return (
    <form aria-label="Привязка папки Яндекс.Диска" className="mt-3 space-y-3 border-t border-slate-100 pt-3" onSubmit={(event) => void save(event)}>
      {view.state === 'loading' ? <p role="status" className="text-sm text-slate-600">Загружаем сведения о привязке…</p> : null}
      {view.state === 'saving' ? <p role="status" className="text-sm text-slate-600">Проверяем и сохраняем привязку…</p> : null}
      {view.state === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-amber-900">{view.message}</p>
          <button type="button" className="text-sm font-medium text-blue-700 underline" onClick={reload}>Обновить сведения о привязке</button>
        </div>
      ) : null}
      {options ? (
        options.connections.length ? (
          <>
            {options.version ? <p className="text-sm text-slate-700">У дела уже есть привязанная папка.</p> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm font-medium text-slate-700">
                Подключение Яндекс.Диска
                <SystemSelect aria-label="Подключение Яндекс.Диска" value={connectionId}
                  onChange={(event) => setConnectionId(event.target.value)} required
                  className="min-w-0 rounded-lg border border-slate-200 px-3 py-2">
                  <option value="" disabled>Выберите подключение</option>
                  {options.connections.map(connection => (
                    <option key={connection.id} value={connection.id}>{connection.name} · {connection.rootPath}</option>
                  ))}
                </SystemSelect>
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-700">
                Путь к существующей папке
                <input value={folderPath} onChange={(event) => setFolderPath(event.target.value)} maxLength={2048} required
                  className="min-w-0 rounded-lg border border-slate-200 px-3 py-2" />
              </label>
            </div>
            <p className="text-sm text-slate-600">Укажите путь внутри выбранного подключения, например Клиенты/Дело 15.</p>
          </>
        ) : <p className="text-sm text-slate-600">Нет доступных подключений для привязки папки.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Закрыть настройки папки
        </button>
        {options?.connections.length ? (
          <button type="submit" disabled={!valid || busy} className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
            {options.version ? 'Заменить привязку' : 'Привязать папку'}
          </button>
        ) : null}
      </div>
    </form>
  );
}
