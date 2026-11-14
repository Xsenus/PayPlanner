import { useEffect, useState, type FormEvent, type Ref } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, type ContractAttachmentDto, type PagedResult } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

const MAXIMUM_BYTES = 25 * 1024 * 1024;

export function ContractAttachments({ contractId, canEdit, canExport, onOpenDocuments, savedAddendum, headingRef }: {
  contractId: number;
  canEdit: boolean;
  canExport: boolean;
  onOpenDocuments?: () => void;
  savedAddendum?: ContractAttachmentDto;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const preview = onOpenDocuments !== undefined;
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<{ file: File; key: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const owner = useDocumentDeliveryOwner(JSON.stringify([contractId, canEdit, canExport]));
  const { capture, scope } = owner;
  const readKey = JSON.stringify([scope, page, search, revision]);
  const [result, setResult] = useState<{
    key: string;
    outcome: { data: PagedResult<ContractAttachmentDto> } | { error: string };
  } | null>(null);
  const outcome = result?.key === readKey ? result.outcome : null;

  useEffect(() => {
    const read = capture();
    if (!read) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && read.isCurrent();
    const options = { signal: controller.signal };
    const request = search ? apiService.getContractAttachments(contractId, page, options, search)
      : apiService.getContractAttachments(contractId, page, options);
    void request.then(data => {
      if (current()) setResult({ key: readKey, outcome: { data } });
    }).catch(error => {
      if (current()) setResult({ key: readKey, outcome: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить список вложений.') } });
    });
    return () => controller.abort();
  }, [capture, contractId, page, readKey, search]);

  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || !selection) return;
    const operation = owner.begin('upload');
    if (!operation) return;
    const form = event.currentTarget;
    setActionError(null);
    try {
      const saved = await apiService.uploadContractAttachment(contractId, selection.file, selection.key);
      if (!operation.isCurrent()) return;
      if (!(saved.id > 0) || saved.sizeBytes !== selection.file.size) throw new Error('CRM не подтвердила сохранение файла.');
      form.reset();
      setSelection(null);
      setPage(1);
      setSearch('');
      setSearchInput('');
      setRevision(value => value + 1);
    } catch (error) {
      if (operation.isCurrent()) setActionError(extractDisplayErrorMessage(error, 'Не удалось загрузить файл.'));
    } finally {
      operation.finish();
    }
  };

  const download = async (attachment: ContractAttachmentDto) => {
    if (!canExport) return;
    const operation = owner.begin('download');
    if (!operation) return;
    setActionError(null);
    try {
      const blob = await apiService.downloadContractAttachment(contractId, attachment.id);
      if (operation.isCurrent()) downloadBlob(blob, attachment.fileName);
    } catch (error) {
      if (operation.isCurrent()) setActionError(extractDisplayErrorMessage(error, 'Не удалось скачать файл.'));
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-labelledby="contract-attachments-heading" className={preview
      ? 'space-y-2 rounded border bg-white p-3 text-sm'
      : 'space-y-2 border-t border-slate-100 pt-3 text-sm'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="contract-attachments-heading" ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="font-medium">
          {preview ? 'Последние вложения договора' : 'Вложения к договору'}
        </h3>
        {preview && (
          <button type="button" onClick={onOpenDocuments} className="font-medium text-blue-700 hover:underline">
            Все документы
          </button>
        )}
      </div>
      {savedAddendum && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-emerald-50 p-2">
          <p role="status">Проект дополнительного соглашения сохранён во вложениях.</p>
          {canExport && (
            <button type="button" disabled={owner.busy} onClick={() => void download(savedAddendum)}
              className="font-medium text-blue-700 underline disabled:opacity-60">
              Скачать сохранённый проект Word
            </button>
          )}
        </div>
      )}
      {preview && outcome && 'data' in outcome && outcome.data.total > 3 && (
        <p className="text-xs text-slate-600">Показано 3 из {outcome.data.total}</p>
      )}
      {!preview && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          setPage(1);
          setSearch(searchInput.trim());
        }}>
          <label className="grid gap-1">
            Поиск по имени файла
            <input className="rounded border px-2 py-1" type="search" maxLength={255} value={searchInput}
              onChange={event => setSearchInput(event.target.value)} />
          </label>
          <button type="submit" className="rounded border px-2 py-1">Найти файл</button>
          {search && <button type="button" className="rounded border px-2 py-1" onClick={() => {
            setPage(1);
            setSearch('');
            setSearchInput('');
          }}>Сбросить поиск файлов</button>}
        </form>
      )}
      {!preview && canEdit && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={event => void upload(event)}>
          <label className="block min-w-0">
            <span className="block pb-1 text-slate-600">Файл до 25 МБ</span>
            <input type="file" disabled={owner.busy} className="max-w-full"
              onChange={event => {
                const file = event.target.files?.[0];
                const invalid = file && (file.size === 0 || file.size > MAXIMUM_BYTES);
                setActionError(invalid ? 'Выберите непустой файл размером до 25 МБ.' : null);
                setSelection(file && !invalid ? { file, key: createClientRequestId() } : null);
              }} />
          </label>
          <button type="submit" disabled={owner.busy || !selection} className="rounded bg-emerald-600 px-3 py-2 text-white disabled:opacity-60">
            {owner.kind === 'upload' ? 'Загрузка…' : 'Прикрепить файл'}
          </button>
        </form>
      )}
      {actionError && <p role="alert" className="text-rose-700">{actionError}</p>}
      {!outcome ? <p role="status">Загрузка вложений…</p> : 'error' in outcome ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-rose-700">{outcome.error}</p>
          <button type="button" className="rounded border px-2 py-1" onClick={() => setRevision(value => value + 1)}>Повторить</button>
        </div>
      ) : outcome.data.items.length === 0 ? <p className="text-slate-600">{search ? 'Файлы с таким именем не найдены.' : 'Вложений пока нет.'}</p> : (
        <>
          <ul className="divide-y divide-slate-100">
            {(preview ? outcome.data.items.slice(0, 3) : outcome.data.items).map(item => (
              <li key={item.id} className="py-2">
                {canExport ? <button type="button" disabled={owner.busy} className="text-left font-medium text-blue-700 [overflow-wrap:anywhere] hover:underline disabled:opacity-60"
                  onClick={() => void download(item)}>{item.fileName}</button> :
                  <span className="font-medium [overflow-wrap:anywhere]">{item.fileName}</span>}
                <p className="text-xs text-slate-600">{Math.ceil(item.sizeBytes / 1024)} КБ{item.uploadedBy && ` · ${item.uploadedBy}`}</p>
              </li>
            ))}
          </ul>
          {!preview && outcome.data.total > outcome.data.pageSize && (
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
