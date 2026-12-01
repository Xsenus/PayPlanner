import { useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ClientCaseDocument, ContractTerminationCase, ContractTerminationConfirmation } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

type Props = {
  contractId: number;
  owner: DocumentDeliveryRead;
  onSelect?: (confirmation: ContractTerminationConfirmation) => void;
  onSelectCase?: (item: ContractTerminationCase) => void;
  readCases?: (search: string, page: number, signal: AbortSignal) => Promise<{ items: ContractTerminationCase[]; hasMore: boolean }>;
  signedReconciliation?: boolean;
  disputeProtocol?: boolean;
  reconciliationCorrespondence?: boolean;
  workDisputeProof?: boolean;
  onClose: () => void;
};

const signedFileTypes = ["application/pdf", "image/png", "image/jpeg", "image/tiff"];

export function ContractTerminationEvidencePicker({
  contractId, owner, onSelect, onSelectCase, readCases, signedReconciliation, disputeProtocol, reconciliationCorrespondence, workDisputeProof, onClose,
}: Props) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [cases, setCases] = useState<{ items: ContractTerminationCase[]; hasMore: boolean }>();
  const [caseId, setCaseId] = useState(0);
  const [documents, setDocuments] = useState<ClientCaseDocument[]>();
  const [choice, setChoice] = useState(0);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const live = useRef(false);
  const uploadInFlight = useRef(false);
  const reconciliationFile = Boolean(signedReconciliation || disputeProtocol || reconciliationCorrespondence);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    const load = readCases
      ? readCases(search, page, controller.signal)
      : apiService.getContractTerminationCases(contractId, search, page, controller.signal);
    void load.then(result => {
      if (current()) setCases(result);
    }).catch(error => {
      if (current()) setError(extractDisplayErrorMessage(error, 'Не удалось загрузить дела договора.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, owner, page, readCases, search]);

  useEffect(() => {
    if (!caseId || onSelectCase) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getCaseDocuments(caseId, controller.signal).then(result => {
      if (current()) setDocuments(result.filter(file => file.clientCaseId === caseId && file.sizeBytes > 0
        && (!reconciliationFile || signedFileTypes.includes(file.contentType))));
    }).catch(error => {
      if (current()) setError(extractDisplayErrorMessage(error, 'Не удалось загрузить документы дела.'));
    });
    return () => controller.abort();
  }, [attempt, caseId, onSelectCase, owner, reconciliationFile]);

  const selectedCase = cases?.items.find(item => item.id === caseId);
  const selectedDocument = documents?.find(file => file.id === choice);
  const attach = (item: ContractTerminationCase, file: ClientCaseDocument) => {
    if (!live.current || !owner.isCurrent() || file.clientCaseId !== item.id || !Number.isSafeInteger(file.id)
      || file.id <= 0 || file.sizeBytes <= 0) return;
    onSelect?.({ id: file.id, caseId: item.id, caseTitle: item.title, fileName: file.originalFileName, version: file.version });
  };

  const upload = async (file: File) => {
    if (!selectedCase?.canUpload || !owner.isCurrent() || uploadInFlight.current) return;
    uploadInFlight.current = true;
    setUploading(true);
    setError('');
    try {
      const saved = await apiService.uploadCaseDocument(selectedCase.id, file, {
        documentType: reconciliationCorrespondence ? 'Переписка по акту сверки'
          : disputeProtocol ? 'Протокол разногласий по акту сверки'
            : signedReconciliation ? 'Подписанный акт сверки'
              : workDisputeProof ? 'Согласование объёма работ' : 'Письменное подтверждение расторжения',
        status: 'Получен',
      });
      attach(selectedCase, saved);
    } catch (error) {
      if (live.current && owner.isCurrent()) setError(extractDisplayErrorMessage(error, 'Не удалось загрузить подтверждение.'));
    } finally {
      uploadInFlight.current = false;
      if (live.current) setUploading(false);
    }
  };

  const changePage = (nextPage: number, nextSearch = search) => {
    setError('');
    setCaseId(0);
    setChoice(0);
    setDocuments(undefined);
    setCases(undefined);
    setSearch(nextSearch);
    setPage(nextPage);
    setAttempt(value => value + 1);
  };

  return (
    <div className="space-y-2 border-t border-slate-200 pt-2">
      <div className="flex flex-wrap gap-2">
        <input value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); changePage(1, query.trim()); }
          }}
          aria-label="Номер или название дела" placeholder="Номер или название дела" maxLength={200}
          disabled={uploading} className="min-w-0 flex-1 rounded border px-2 py-1" />
        <button type="button" disabled={uploading} onClick={() => changePage(1, query.trim())}>Найти</button>
      </div>
      {cases?.items.length ? (
        <>
          <label className="grid gap-1">Дело
            <select disabled={uploading} value={caseId}
              onChange={event => { setCaseId(Number(event.target.value)); setChoice(0); setDocuments(undefined); setError(''); }}
              className="rounded border px-2 py-1">
              <option value={0}>Выберите дело</option>
              {cases.items.map(item => <option key={item.id} value={item.id}>{item.caseNumber ? `${item.caseNumber} · ` : ''}{item.title}</option>)}
            </select>
          </label>
          {page > 1 || cases.hasMore ? <div className="flex gap-3">
            <button type="button" disabled={uploading || page === 1} onClick={() => changePage(page - 1)}>Предыдущие дела</button>
            <button type="button" disabled={uploading || !cases.hasMore} onClick={() => changePage(page + 1)}>Следующие дела</button>
          </div> : null}
        </>
      ) : cases ? <p>Дела по договору и его клиентам среди доступных результатов отсутствуют.</p>
        : !error ? <p role="status">Загружаем дела…</p> : null}
      {selectedCase && !onSelectCase ? (
        <>
          {documents?.length ? <label className="grid gap-1">Документ дела
            <select value={choice} disabled={uploading} onChange={event => setChoice(Number(event.target.value))}
              className="rounded border px-2 py-1">
              <option value={0}>{reconciliationCorrespondence ? 'Выберите полную переписку'
                : disputeProtocol ? 'Выберите протокол разногласий'
                  : signedReconciliation ? 'Выберите подписанный акт' : 'Выберите письмо или соглашение'}</option>
              {documents.map(file => <option key={file.id} value={file.id}>{file.originalFileName} (версия {file.version})</option>)}
            </select>
          </label> : documents ? <p>В деле пока нет доступных файлов.</p>
            : !error ? <p role="status">Загружаем документы…</p> : null}
          {selectedCase.canUpload ? <label className="grid gap-1">{reconciliationCorrespondence ? 'Загрузить PDF или скан полной переписки'
            : disputeProtocol ? 'Загрузить PDF или скан протокола'
              : signedReconciliation ? 'Загрузить PDF или скан акта' : 'Загрузить письмо или соглашение'}
            <input type="file" accept={reconciliationFile ? signedFileTypes.join(',') : undefined} disabled={uploading} onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void upload(file);
            }} />
          </label> : null}
        </>
      ) : null}
      {uploading ? <p role="status">Загружаем файл…</p> : null}
      {error ? <p role="alert" className="text-red-700">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        {onSelectCase ? (
          <button type="button" className="font-medium text-blue-700 underline" disabled={!selectedCase?.canUpload}
            onClick={() => { if (owner.isCurrent() && selectedCase?.canUpload) onSelectCase(selectedCase); }}>
            Использовать выбранное дело
          </button>
        ) : (
          <button type="button" className="font-medium text-blue-700 underline" disabled={uploading || !selectedCase || !selectedDocument}
            onClick={() => { if (selectedCase && selectedDocument) attach(selectedCase, selectedDocument); }}>
            Приложить выбранный документ
          </button>
        )}
        <button type="button" disabled={uploading} onClick={onClose}>Закрыть выбор</button>
      </div>
    </div>
  );
}
