import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Download, Paperclip, X, type LucideIcon } from 'lucide-react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import { captureAuthSessionIdentity } from '../../services/authService';
import { downloadBlob } from '../../utils/downloadBlob';
import { useJournalPage } from './useCaseJournal';

const actionClass = 'inline-flex min-h-8 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-blue-800 hover:bg-blue-50 disabled:opacity-50';

interface JournalPanelProps {
  title: string;
  icon: LucideIcon;
  keepOpen: boolean;
  actions: ReactNode;
  children: ReactNode;
}

export function JournalPanel({ title, icon: Icon, keepOpen, actions, children }: JournalPanelProps) {
  const bodyId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const expanded = keepOpen || !collapsed;
  return (
    <section aria-label={title} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto flex items-center gap-2 font-semibold text-slate-900">
          <Icon aria-hidden="true" className="h-5 w-5 text-blue-800" />{title}
        </h2>
        {expanded && actions}
        {!keepOpen && (
          <button type="button" aria-controls={bodyId} aria-expanded={expanded}
            aria-label={`${expanded ? 'Свернуть' : 'Развернуть'} раздел «${title}»`}
            className={actionClass} onClick={() => setCollapsed(value => !value)}>
            <ChevronDown aria-hidden="true" className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      <div id={bodyId} hidden={!expanded} className="space-y-3">{children}</div>
    </section>
  );
}

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
  label?: string;
}

export function JournalPagination({ page, pageSize, total, onChange, label = 'Страницы журнала' }: PaginationProps) {
  const pages = Math.ceil(total / pageSize);
  if (pages < 2) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2 text-xs text-slate-600">
      <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} из {total}</span>
      <div className="flex items-center gap-2">
        <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} className={actionClass}>
          <ChevronLeft className="size-4" aria-hidden="true" /> Назад
        </button>
        <span>{page} / {pages}</span>
        <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)} className={actionClass}>
          Вперёд <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

interface DocumentProps {
  caseId: number;
  documentName?: string | null;
}

type PickerProps = DocumentProps & {
  value?: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
};

function DocumentChoices({ caseId, select }: {
  caseId: number;
  select: (id: number, name: string) => void;
}) {
  const load = useCallback(async (params: { search?: string; page: number; pageSize: number }, signal: AbortSignal) => {
    const result = await apiService.getCaseDocumentRegistry({ ...params, clientCaseId: caseId, latestOnly: true }, signal);
    if (result.items.some(item => item.clientCaseId !== caseId || !item.originalFileName)) {
      throw new Error('Не удалось проверить принадлежность документа делу.');
    }
    return result;
  }, [caseId]);
  const list = useJournalPage(`documents/${caseId}`, 10, load);
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white p-2">
      <input
        type="search" aria-label="Поиск документа дела" placeholder="Название, тип или статус документа"
        className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm"
        maxLength={100} value={list.search} onChange={event => list.setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
      />
      {list.loading ? <p role="status">Загружаем документы…</p> : list.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-rose-700">
          {list.error}
          <button type="button" className={actionClass} onClick={list.reload}>Повторить загрузку документов</button>
        </div>
      ) : !list.items.length ? (
        <p className="text-slate-500">{list.search.trim() ? 'Документы не найдены.' : 'К делу пока не добавлены документы.'}</p>
      ) : (
        <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto">
          {list.items.map(item => (
            <li key={item.id}>
              <button type="button" onClick={() => select(item.id, item.originalFileName)}
                className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-blue-50 [overflow-wrap:anywhere]">
                <span className="block font-medium text-blue-900">{item.originalFileName}</span>
                <span className="text-slate-500">{item.documentType} · Версия {item.version} · № {item.id}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <JournalPagination {...list} onChange={list.setPage} label="Страницы документов" />
    </div>
  );
}

export function JournalDocumentPicker({ caseId, value, documentName, onChange, disabled }: PickerProps) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<{ id: number; name: string } | null>(null);
  const label = selected && selected.id === value ? selected.name : documentName || `Документ № ${value}`;
  return (
    <fieldset disabled={disabled} className="min-w-0 text-xs text-slate-700">
      <legend className="mb-1 font-medium">Документ дела</legend>
      <div className="flex flex-wrap items-center gap-2">
        {value ? (
          <>
            <span className="[overflow-wrap:anywhere]">{label}</span>
            <button type="button" className={actionClass} aria-label="Снять привязку документа"
              onClick={() => { onChange(null); setSelected(null); }}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </>
        ) : null}
        <button type="button" aria-expanded={open} className={actionClass} onClick={() => setOpen(!open)}>
          <Paperclip className="size-4" aria-hidden="true" />
          {open ? 'Скрыть список' : value ? 'Заменить документ' : 'Выбрать документ'}
        </button>
      </div>
      {open && <DocumentChoices key={caseId} caseId={caseId} select={(id, name) => {
        setSelected({ id, name });
        onChange(id);
        setOpen(false);
      }} />}
    </fieldset>
  );
}

export function JournalDocumentDownload({ caseId, documentId, documentName }: DocumentProps & { documentId?: number | null }) {
  const owner = useDocumentDeliveryOwner(JSON.stringify(['journal-document', caseId, documentId]));
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [owner.scope]);
  if (!documentId || !captureAuthSessionIdentity().authenticated) return null;
  const download = async () => {
    const operation = owner.begin('download');
    if (!operation) return;
    setFailure(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await apiService.downloadCaseDocument(caseId, documentId, { signal: controller.signal });
      if (operation.isCurrent()) downloadBlob(result.blob, result.fileName || documentName || `case-document-${documentId}`);
    } catch {
      if (operation.isCurrent()) setFailure(owner.scope);
    } finally {
      if (request.current === controller) request.current = null;
      operation.finish();
    }
  };
  return (
    <div className="min-w-0 text-xs">
      <button type="button" className={`${actionClass} max-w-full text-left`} disabled={owner.busy} onClick={() => void download()}>
        <Download className="size-4 shrink-0" aria-hidden="true" />
        <span className="[overflow-wrap:anywhere]">
          {owner.busy ? 'Скачиваем…' : `Скачать ${documentName || `документ № ${documentId}`}`}
        </span>
      </button>
      {failure === owner.scope && <p role="alert" className="mt-1 text-rose-700">Документ недоступен. Обновите журнал и попробуйте снова.</p>}
    </div>
  );
}
