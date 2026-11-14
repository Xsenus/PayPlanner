import { useEffect, useRef, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type PagedResult } from '../../services/api';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { TASK_JOURNAL_STATUS_LABELS, type TaskJournalItem } from '../../utils/taskJournalStore';
import { SystemSelect } from '../ui/SystemSelect';
import { TablePagination } from '../ui/TablePagination';

const PAGE_SIZES = [10, 25, 50];
const STATUS_OPTIONS = {
  all: 'Все статусы',
  active: 'Открытые',
  done: 'Готово',
  cancelled: 'Отменено',
} as const;
type StatusFilter = keyof typeof STATUS_OPTIONS;

export type ContractTaskListPosition = {
  scope: string;
  page: number;
  pageSize: number;
  search: string;
  status: StatusFilter;
  taskId: number;
};

export function ContractTasksPanel({ contractId, viewScope, initialPosition, onOpenTask }: {
  contractId: number;
  viewScope: string;
  initialPosition?: ContractTaskListPosition;
  onOpenTask?: (id: number, position: ContractTaskListPosition) => void;
}) {
  const [page, setPage] = useState(initialPosition?.page ?? 1);
  const [pageSize, setPageSize] = useState(initialPosition?.pageSize ?? 25);
  const [retry, setRetry] = useState(0);
  const [searchInput, setSearchInput] = useState(initialPosition?.search ?? '');
  const [search, setSearch] = useState(initialPosition?.search ?? '');
  const [status, setStatus] = useState<StatusFilter>(initialPosition?.status ?? 'all');
  const returningTo = useRef(initialPosition?.taskId);
  const returnButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { scope, capture } = useDocumentDeliveryOwner(JSON.stringify([contractId, page, pageSize, retry, search, status]));
  const [result, setResult] = useState<{
    scope: string;
    outcome: { data: PagedResult<TaskJournalItem> } | { error: string };
  } | null>(null);
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!current || returningTo.current === undefined) return;
    returningTo.current = undefined;
    if (document.activeElement === document.body) (returnButton.current ?? heading.current)?.focus();
  }, [current]);

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    void apiService.getTaskJournalItems({
      billingContractId: contractId, page, pageSize, sortBy: 'dueAt', sortDir: 'desc',
      ...(search && { search }),
      ...(status !== 'all' && { status }),
    }, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted || !owner.isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setResult({ scope, outcome: { data } });
    }).catch(error => {
      if (!controller.signal.aborted && owner.isCurrent()) {
        setResult({ scope, outcome: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить задачи договора') } });
      }
    });
    return () => controller.abort();
  }, [capture, contractId, page, pageSize, scope, search, status]);

  return (
    <section aria-labelledby="contract-tasks-heading" className="rounded border bg-white">
      <h2 id="contract-tasks-heading" ref={heading} tabIndex={-1} className="border-b px-3 py-2 font-semibold">Задачи по договору</h2>
      <form className="flex flex-wrap items-center gap-2 border-b px-3 py-2" onSubmit={event => {
        event.preventDefault();
        setPage(1);
        setSearch(searchInput.trim());
      }}>
        <input type="search" aria-label="Поиск задач договора" placeholder="Название задачи или дела"
          className="form-input min-w-0 flex-1" value={searchInput} onChange={event => setSearchInput(event.target.value)} />
        <button type="submit" className="rounded border px-3 py-2 text-sm">Найти задачи</button>
        <SystemSelect aria-label="Статус задач договора" className="form-input" value={status} onChange={event => {
          const value = event.target.value;
          if (!Object.hasOwn(STATUS_OPTIONS, value)) return;
          setPage(1);
          setStatus(value as StatusFilter);
        }}>
          {Object.entries(STATUS_OPTIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SystemSelect>
        {(searchInput || search || status !== 'all') && (
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => {
            setPage(1);
            setSearchInput('');
            setSearch('');
            setStatus('all');
          }}>Сбросить фильтры задач</button>
        )}
      </form>
      {!current ? <p role="status" className="p-3 text-sm text-slate-600">Загрузка задач…</p> :
        'error' in current.outcome ? <div className="flex flex-wrap items-center gap-2 p-3 text-sm">
          <p role="alert" className="text-rose-700">{current.outcome.error}</p>
          <button type="button" className="rounded border px-2 py-1" onClick={() => setRetry(value => value + 1)}>Повторить</button>
        </div> :
        current.outcome.data.total === 0 ? (
          <p className="p-3 text-sm text-slate-600">
            {search || status !== 'all' ? 'По выбранным фильтрам задачи не найдены.' : 'По этому договору нет доступных задач.'}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" aria-labelledby="contract-tasks-heading">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-2">Задача</th>
                    <th scope="col" className="px-3 py-2">Исполнитель</th>
                    <th scope="col" className="px-3 py-2">Срок</th>
                    <th scope="col" className="px-3 py-2">Статус</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {current.outcome.data.items.map(task => (
                    <tr key={task.id}>
                      <td className="px-3 py-2">
                        {onOpenTask ? (
                          <button type="button" ref={task.id === returningTo.current ? returnButton : undefined}
                            className="text-left font-medium text-blue-700 hover:underline" onClick={() => {
                              if (capture()) onOpenTask(task.id, { scope: viewScope, page, pageSize, search, status, taskId: task.id });
                            }}>
                            {task.title}
                          </button>
                        ) : task.title}
                        {task.clientCaseTitle && <div className="text-xs text-slate-500">{task.clientCaseTitle}</div>}
                      </td>
                      <td className="px-3 py-2">{task.assigneeName || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2">{toRuDate(task.dueAt) || '—'}</td>
                      <td className="px-3 py-2">{TASK_JOURNAL_STATUS_LABELS[task.status] ?? task.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <TablePagination
              page={page}
              totalPages={Math.ceil(current.outcome.data.total / pageSize)}
              totalItems={current.outcome.data.total}
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZES}
              onPageChange={setPage}
              onPageSizeChange={size => { setPageSize(size); setPage(1); }}
              recordsLabel="Найдено задач"
            />
          </>
        )}
    </section>
  );
}
