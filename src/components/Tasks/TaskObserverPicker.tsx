import { useEffect, useState } from 'react';
import { apiService, type TaskObserverCandidate, type TaskObserverPreview, type TaskObserverQuery } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { SystemSelect } from '../ui/SystemSelect';

type Mode = 'employees' | 'leaders' | 'department';

export function TaskObserverPicker({
  draft,
  taskId,
  onAdd,
  initiallyOpen = false,
}: {
  draft: TaskObserverQuery['draft'];
  taskId?: number;
  onAdd: (items: TaskObserverCandidate[], departmentId?: number) => void;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [mode, setMode] = useState<Mode>('employees');
  const [departmentId, setDepartmentId] = useState<number>();
  const [search, setSearch] = useState('');
  const [data, setData] = useState<TaskObserverPreview>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const departmentMode = mode === 'department';

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      void apiService.previewTaskObservers({
        taskId,
        draft,
        search: departmentMode ? undefined : search.trim() || undefined,
        departmentId: departmentMode ? departmentId : undefined,
        leadersOnly: mode === 'leaders',
      }, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) setData(result);
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted) setError(extractDisplayErrorMessage(reason, 'Не удалось подобрать наблюдателей.'));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, search.trim() && !departmentMode ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, taskId, draft, search, departmentId, departmentMode, mode]);

  return (
    <div className="space-y-2">
      {!initiallyOpen && (
        <button type="button" className="rounded-md border border-slate-200 bg-white px-2 py-1 text-sm font-medium"
          aria-expanded={open} onClick={() => setOpen((current) => !current)}>
          Добавить наблюдателя
        </button>
      )}
      {open && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2">
          <div className="flex flex-wrap gap-1" aria-label="Подбор наблюдателей" role="group">
            {([
              ['employees', 'Сотрудники'], ['leaders', 'Руководители'], ['department', 'Отделы'],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={mode === key}
                className={mode === key ? 'rounded bg-blue-100 px-2 py-1 text-sm text-blue-800' : 'rounded px-2 py-1 text-sm text-slate-600'}
                onClick={() => setMode(key)}>
                {label}
              </button>
            ))}
          </div>
          {departmentMode ? (
            <SystemSelect aria-label="Отдел наблюдателей" value={departmentId ?? ''}
              onChange={(event) => setDepartmentId(Number(event.target.value) || undefined)}>
              <option value="">Выберите отдел</option>
              {data?.departments.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </SystemSelect>
          ) : (
            <input aria-label="Поиск наблюдателя" value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="w-full rounded border border-slate-300 px-2 py-1 text-sm" placeholder="Имя сотрудника" />
          )}
          {loading ? <p role="status" className="text-xs text-slate-500">Проверяем доступ…</p> : null}
          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
          {!loading && !error && data && (!departmentMode || departmentId) && (
            <>
              {data.candidates.length === 0 ? <p className="text-xs text-slate-500">Нет доступных сотрудников.</p> : departmentMode ? (
                <>
                  <ul className="max-h-32 space-y-1 overflow-auto text-sm" aria-label="Наблюдатели из отдела">
                    {data.candidates.map((item) => <li key={item.id}>{item.name}</li>)}
                  </ul>
                  <button type="button" className="rounded bg-blue-100 px-2 py-1 text-sm text-blue-900"
                    onClick={() => onAdd(data.candidates, departmentId)}>
                    Добавить сотрудников отдела ({data.candidates.length})
                  </button>
                </>
              ) : (
                <ul className="max-h-40 space-y-1 overflow-auto" aria-label="Доступные наблюдатели">
                  {data.candidates.map((item) => (
                    <li key={item.id}>
                      <button type="button" onClick={() => onAdd([item])}
                        className="w-full rounded px-2 py-1 text-left text-sm hover:bg-slate-100 focus-visible:bg-slate-100">
                        {item.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {departmentMode && data.skipped > 0 && (
                <p className="text-xs text-slate-500">Пропущено без доступа к задаче — {data.skipped}.</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
