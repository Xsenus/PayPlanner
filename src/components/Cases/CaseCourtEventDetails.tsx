import { useEffect, useId, useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import { apiService } from '../../services/api';
import type { ClientCaseCourtEvent, ClientCaseDocument } from '../../types';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { isCaseDocumentAccessDenied } from '../../utils/caseDocumentAccess';

type FileActions = {
  downloadBusy: boolean;
  onDownload: (document: ClientCaseDocument) => void;
};

function EventDocument({ caseId, id, downloadBusy, onDownload }: FileActions & { caseId: number; id: number }) {
  const [result, setResult] = useState<'loading' | 'denied' | 'failed' | ClientCaseDocument>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void awaitAbortableRequest(controller, signal => apiService.getCaseDocument(id, signal),
      10_000, 'Время ожидания документа истекло.')
      .then(file => {
        if (!current) return;
        if (!file || file.id !== id || file.clientCaseId !== caseId || typeof file.originalFileName !== 'string'
          || !file.originalFileName.trim() || !Number.isSafeInteger(file.version) || file.version < 1) {
          setResult('denied');
          return;
        }
        setResult(file);
      })
      .catch(error => {
        if (current) setResult(isCaseDocumentAccessDenied(error) ? 'denied' : 'failed');
      });
    return () => { current = false; controller.abort(); };
  }, [caseId, id, attempt]);

  if (result === 'loading') return <p role="status">Проверяем документ…</p>;
  if (result === 'denied') return <p role="status">Документ недоступен.</p>;
  if (result === 'failed') return (
    <div className="flex flex-wrap gap-2">
      <span role="alert">Не удалось получить сведения о документе.</span>
      <button type="button" className="font-semibold text-blue-700 underline" onClick={() => {
        setResult('loading');
        setAttempt(value => value + 1);
      }}>Повторить загрузку документа</button>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{result.originalFileName}</span>
      <span className="text-slate-600">Версия {result.version}</span>
      <button type="button" disabled={downloadBusy} aria-label={`Скачать документ ${result.originalFileName}`}
        className="inline-flex items-center gap-1 rounded px-1 py-1 font-semibold text-blue-700 hover:underline disabled:opacity-50"
        onClick={() => onDownload(result)}>
        <Download className="h-4 w-4" aria-hidden="true" />Скачать
      </button>
    </div>
  );
}

export function CaseCourtEventDetails({ event, caseId, ...actions }: FileActions & { event: ClientCaseCourtEvent; caseId: number }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  if (event.clientCaseId !== caseId) return null;
  const documentId = event.clientCaseDocumentId;
  const facts = [
    ['Инстанция', event.courtInstanceLabel],
    ['Номер дела в суде', event.courtCaseNumber],
    ['Зал', event.courtroom],
    ['Судья', event.judgeName],
    ['Секретарь', event.secretaryName],
    ['Источник', event.sourceType === 'manual' ? 'Внесено вручную' : null],
    ['Запись добавил', event.createdByUserName],
    ['Примечание к итогу', event.hearingOutcomeNote],
    ['Итог внёс', event.hearingOutcomeRecordedByUserName],
  ].filter(([, value]) => typeof value === 'string' && value.trim());
  if (!facts.length && documentId == null) return null;
  return (
    <div className="mt-1 text-xs">
      <button type="button" aria-expanded={open} aria-controls={regionId} aria-label={`Подробности события «${event.title}»`}
        onClick={() => setOpen(value => !value)}
        className="inline-flex items-center gap-1 rounded py-1 font-semibold text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-500">
        <ChevronDown className={`h-4 w-4 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        {open ? 'Скрыть подробности' : 'Подробнее'}
      </button>
      <div id={regionId} hidden={!open} className="mt-1 space-y-2 rounded-lg bg-slate-50 p-3 text-slate-700">
        {open && <>
          <dl className="grid min-w-0 gap-x-3 gap-y-1 sm:grid-cols-2">
            {facts.map(([name, value]) => <div key={name} className="min-w-0">
              <dt className="text-slate-500">{name}</dt>
              <dd className="whitespace-pre-line [overflow-wrap:anywhere]">{value}</dd>
            </div>)}
          </dl>
          {documentId != null && (Number.isSafeInteger(documentId) && documentId > 0
            ? <EventDocument key={documentId} id={documentId} caseId={caseId} {...actions} />
            : <p role="status">Документ недоступен.</p>)}
        </>}
      </div>
    </div>
  );
}
