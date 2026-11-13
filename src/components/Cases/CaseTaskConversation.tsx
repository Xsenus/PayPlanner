import { useEffect, useState } from 'react';
import { apiService } from '../../services/api';
import { internalChatApi } from '../../services/internalChatApi';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import type { CaseTaskConversationMessage } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';

export function CaseTaskConversation({ caseId, onOpenTask }: {
  caseId: number;
  onOpenTask?: (id: number) => void;
}) {
  const [messages, setMessages] = useState<CaseTaskConversationMessage[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const [request, setRequest] = useState<{ beforeId?: number }>({});
  const [loading, setLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const { capture, begin, busy } = useDocumentDeliveryOwner(`case-task-conversation:${caseId}`);

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    setLoading(true);
    setReadFailed(false);
    apiService.getCaseTaskConversation(caseId, { beforeId: request.beforeId, signal: controller.signal })
      .then((page) => {
        if (!current()) return;
        setMessages((previous) => request.beforeId ? [...previous, ...page.items] : page.items);
        setNextBeforeId(page.nextBeforeId ?? null);
      })
      .catch(() => {
        if (!current()) return;
        setMessages([]);
        setNextBeforeId(null);
        setReadFailed(true);
      })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [caseId, capture, request]);

  const download = async (file: CaseTaskConversationMessage['attachments'][number]) => {
    const operation = begin('attachment');
    if (!operation) return;
    setDownloadFailed(false);
    try {
      const blob = await internalChatApi.getAttachmentBlob(file.id);
      if (operation.isCurrent()) downloadBlob(blob, file.fileName);
    } catch {
      if (operation.isCurrent()) setDownloadFailed(true);
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-label="Переписка по задачам" className="space-y-3 rounded-xl border border-slate-200 p-3">
      {readFailed ? <div role="alert" className="text-sm text-amber-900">
        Не удалось загрузить сообщения по задачам.{' '}
        <button type="button" onClick={() => setRequest({})} className="font-semibold underline">Повторить загрузку</button>
      </div> : null}
      {downloadFailed ? <p role="alert" className="text-sm text-amber-900">Не удалось скачать вложение.</p> : null}
      {messages.map((message) => (
        <article key={message.id} className="space-y-2 rounded-lg border border-slate-100 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            {onOpenTask ? <button type="button" onClick={() => onOpenTask(message.taskId)} className="text-left font-semibold text-blue-700 hover:underline">
              {message.taskTitle}
            </button> : <span className="font-semibold text-slate-800">{message.taskTitle}</span>}
            <span className="text-xs text-slate-500">
              {message.authorName || 'Сотрудник'} · {new Date(message.createdAt).toLocaleString('ru-RU')}
            </span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{message.text}</p>
          {message.attachments.map((file) => <button key={file.id} type="button" disabled={busy}
            onClick={() => void download(file)} className="mr-3 break-all text-sm text-blue-700 hover:underline disabled:opacity-50">
            {file.fileName}
          </button>)}
        </article>
      ))}
      {loading ? <p role="status" className="text-sm text-slate-500">Загрузка сообщений по задачам…</p> : null}
      {!loading && !readFailed && messages.length === 0 ? <p className="text-sm text-slate-500">По задачам дела пока нет доступных сообщений.</p> : null}
      {!loading && nextBeforeId ? <button type="button" onClick={() => setRequest({ beforeId: nextBeforeId })}
        className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">Загрузить более ранние сообщения</button> : null}
    </section>
  );
}
