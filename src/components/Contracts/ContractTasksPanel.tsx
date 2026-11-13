import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type PagedResult } from '../../services/api';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { TASK_JOURNAL_STATUS_LABELS, type TaskJournalItem } from '../../utils/taskJournalStore';
import { TablePagination } from '../ui/TablePagination';

const PAGE_SIZES = [10, 25, 50];

export function ContractTasksPanel({ contractId, onOpenTask }: { contractId: number; onOpenTask?: (id: number) => void }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [retry, setRetry] = useState(0);
  const { scope, capture } = useDocumentDeliveryOwner(JSON.stringify([contractId, page, pageSize, retry]));
  const [result, setResult] = useState<{
    scope: string;
    outcome: { data: PagedResult<TaskJournalItem> } | { error: string };
  } | null>(null);
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    void apiService.getTaskJournalItems({
      billingContractId: contractId, page, pageSize, sortBy: 'dueAt', sortDir: 'desc',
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
  }, [capture, contractId, page, pageSize, scope]);

  return (
    <section aria-labelledby="contract-tasks-heading" className="rounded border bg-white">
      <h2 id="contract-tasks-heading" className="border-b px-3 py-2 font-semibold">Задачи по договору</h2>
      {!current ? <p role="status" className="p-3 text-sm text-slate-600">Загрузка задач…</p> :
        'error' in current.outcome ? <div className="flex flex-wrap items-center gap-2 p-3 text-sm">
          <p role="alert" className="text-rose-700">{current.outcome.error}</p>
          <button type="button" className="rounded border px-2 py-1" onClick={() => setRetry(value => value + 1)}>Повторить</button>
        </div> :
        current.outcome.data.total === 0 ? (
          <p className="p-3 text-sm text-slate-600">По этому договору нет доступных задач.</p>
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
                          <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => onOpenTask(task.id)}>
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
