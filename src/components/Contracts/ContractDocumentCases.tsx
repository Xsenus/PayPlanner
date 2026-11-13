import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type ContractDocumentCaseDto, type PagedResult } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

export function ContractDocumentCases({ contractId, onOpenDocuments }: {
  contractId: number;
  onOpenDocuments: (caseId: number) => void;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const { scope, capture } = useDocumentDeliveryOwner(JSON.stringify([contractId, page, retry]));
  const [result, setResult] = useState<{
    scope: string;
    outcome: { data: PagedResult<ContractDocumentCaseDto> } | { error: string };
  } | null>(null);
  const outcome = result?.scope === scope ? result.outcome : null;

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractDocumentCases(contractId, page, { signal: controller.signal }).then(data => {
      if (current()) setResult({ scope, outcome: { data } });
    }).catch(error => {
      if (current()) setResult({ scope, outcome: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить связанные дела.') } });
    });
    return () => controller.abort();
  }, [capture, contractId, page, scope]);

  return (
    <section aria-labelledby="contract-document-cases-heading" className="space-y-2 border-t border-slate-100 pt-3 text-sm">
      <h3 id="contract-document-cases-heading" className="font-medium">Документы связанных дел</h3>
      {!outcome ? <p role="status" className="text-slate-600">Загрузка дел…</p> :
        'error' in outcome ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-rose-700">{outcome.error}</p>
            <button type="button" className="rounded border px-2 py-1" onClick={() => setRetry(value => value + 1)}>Повторить</button>
          </div>
        ) : outcome.data.items.length === 0 ? (
          <p className="text-slate-600">Нет доступных дел, привязанных к договору.</p>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {outcome.data.items.map(item => (
                <li key={item.id} className="py-2">
                  <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => {
                    if (capture()) onOpenDocuments(item.id);
                  }}>
                    {item.title || `Дело № ${item.caseNumber || item.id}`}
                    {item.title && item.caseNumber ? ` · № ${item.caseNumber}` : ''}
                  </button>
                </li>
              ))}
            </ul>
            {outcome.data.total > outcome.data.pageSize && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={outcome.data.page <= 1} onClick={() => setPage(outcome.data.page - 1)} className="rounded border px-2 py-1 disabled:opacity-60">Предыдущая</button>
                <span>Страница {outcome.data.page} из {Math.ceil(outcome.data.total / outcome.data.pageSize)}</span>
                <button type="button" disabled={outcome.data.page * outcome.data.pageSize >= outcome.data.total} onClick={() => setPage(outcome.data.page + 1)} className="rounded border px-2 py-1 disabled:opacity-60">Следующая</button>
              </div>
            )}
          </>
        )}
    </section>
  );
}
