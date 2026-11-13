import { useEffect, useState } from 'react';
import { ApiHttpFailure, apiService } from '../../services/api';
import { internalChatApi } from '../../services/internalChatApi';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import type { CaseConversationFeedPage, CaseTaskConversationMessage, ClientCaseConversationAttachment } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';

const CHAT_NOTIFICATION_TYPES = new Set(['chatMessage', 'chatMention', 'chatReply']);
const CONVERSATION_REFRESH_INTERVAL = 30_000;

type TaskConversationRequest = {
  before?: string | number;
  publication?: number;
  search?: string;
  task?: Pick<CaseTaskConversationMessage, 'taskId' | 'taskTitle'>;
};

export function CaseTaskConversation({ caseId, includeCaseMessages = false, publication, onOpenTask, onDownloadCaseFile }: {
  caseId: number;
  includeCaseMessages?: boolean;
  publication?: number;
  onOpenTask?: (id: number) => void;
  onDownloadCaseFile?: (file: ClientCaseConversationAttachment) => void;
}) {
  const [messages, setMessages] = useState<CaseConversationFeedPage['items']>([]);
  const [nextBefore, setNextBefore] = useState<string | number | null>(null);
  const [request, setRequest] = useState<TaskConversationRequest>({});
  const [searchInput, setSearchInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [refreshAvailable, setRefreshAvailable] = useState(false);
  const { capture, begin, busy } = useDocumentDeliveryOwner(`case-task-conversation:${caseId}`);
  const allSources = includeCaseMessages && !request.task;
  const before = allSources && request.publication !== publication ? undefined : request.before;

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    setLoading(true);
    setReadError(null);
    if (!before) setRefreshAvailable(false);
    const options = { search: request.search, signal: controller.signal };
    const load = allSources
      ? apiService.getCaseConversationFeed(caseId, {
          ...options, before: typeof before === 'string' ? before : undefined,
        })
      : apiService.getCaseTaskConversation(caseId, {
          ...options, beforeId: typeof before === 'number' ? before : undefined, taskId: request.task?.taskId,
        }).then((page) => ({
          items: page.items.map((message) => ({ id: message.id, taskMessage: message })),
          nextBefore: page.nextBeforeId,
        }));
    load
      .then((page) => {
        if (!current()) return;
        setMessages((previous) => before ? [...previous, ...page.items] : page.items);
        setNextBefore(page.nextBefore ?? null);
      })
      .catch((error: unknown) => {
        if (!current()) return;
        setMessages([]);
        setNextBefore(null);
        setReadError(error instanceof ApiHttpFailure && error.status === 409
          ? 'Переписка изменилась. Загрузите её с начала.'
          : 'Не удалось загрузить переписку.');
      })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [allSources, before, caseId, capture, publication, request]);

  useEffect(() => {
    let pending: number | undefined;
    const refresh = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine || !capture()) return;
      if (before) {
        setRefreshAvailable(true);
        return;
      }
      setRequest({ search: request.search, task: request.task });
    };
    const schedule = () => {
      if (loading || pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        refresh();
      }, 300);
    };
    const onNotification = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (detail?.source !== 'realtime') return;
      if (detail.reason === 'reconnected' || (
        detail.taskJournalItemId && CHAT_NOTIFICATION_TYPES.has(detail.notificationType ?? '')
        && (!request.task || request.task.taskId === detail.taskJournalItemId)
      )) schedule();
    };
    const interval = window.setInterval(() => {
      if (!before) schedule();
    }, CONVERSATION_REFRESH_INTERVAL);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, onNotification);
    window.addEventListener('online', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(pending);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, onNotification);
      window.removeEventListener('online', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [before, capture, loading, request]);

  const loadFirstPage = (filters: Omit<TaskConversationRequest, 'before'>) => {
    setMessages([]);
    setNextBefore(null);
    setLoading(true);
    setReadError(null);
    setRefreshAvailable(false);
    setRequest({ search: filters.search, task: filters.task });
  };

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
    <section aria-label={includeCaseMessages ? 'Вся переписка' : 'Переписка по задачам'} className="space-y-3 rounded-xl border border-slate-200 p-3">
      <form role="search" aria-label="Поиск в переписке" className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          loadFirstPage({ search: searchInput.trim() || undefined, task: request.task });
        }}>
        <input type="search" value={searchInput} maxLength={120}
          aria-label="Текст сообщения, автор или имя файла"
          placeholder="Текст, автор или имя файла"
          onChange={(event) => setSearchInput(event.target.value)}
          className="min-w-0 flex-1 basis-48 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
        <button type="submit" className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium">Найти</button>
        {request.search ? <button type="button" className="px-2 text-sm text-blue-700 hover:underline"
          onClick={() => { setSearchInput(''); loadFirstPage({ task: request.task }); }}>Сбросить поиск</button> : null}
      </form>
      <button type="button" disabled={loading} onClick={() => loadFirstPage(request)}
        className="text-sm font-medium text-blue-700 hover:underline disabled:opacity-50">
        {refreshAvailable ? 'Проверить новые сообщения' : 'Обновить переписку'}
      </button>
      {request.task ? <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{request.task.taskTitle}</span>
        <button type="button" className="text-blue-700 hover:underline"
          onClick={() => loadFirstPage({ search: request.search })}>{includeCaseMessages ? 'Показать всю переписку' : 'Показать все задачи'}</button>
      </div> : null}
      {readError ? <div role="alert" className="text-sm text-amber-900">
        {readError}{' '}
        <button type="button" onClick={() => loadFirstPage(request)} className="font-semibold underline">Повторить загрузку</button>
      </div> : null}
      {downloadFailed ? <p role="alert" className="text-sm text-amber-900">Не удалось скачать вложение.</p> : null}
      {messages.map(({ taskMessage: message, caseMessage }) => message ? (
        <article key={`task:${message.id}`} className="space-y-2 rounded-lg border border-slate-100 p-3">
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
          {!request.task ? <button type="button" aria-label={`Только сообщения задачи «${message.taskTitle}»`}
            onClick={() => loadFirstPage({ search: request.search, task: { taskId: message.taskId, taskTitle: message.taskTitle } })}
            className="text-xs text-blue-700 hover:underline">Только эта задача</button> : null}
        </article>
      ) : caseMessage ? (
        <article key={`case:${caseMessage.id}`} className="space-y-2 rounded-lg border border-slate-100 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-semibold text-slate-800">{caseMessage.kind === 'comment' ? 'Комментарий по делу' : 'Сообщение по делу'}</span>
            <span className="text-xs text-slate-500">
              {caseMessage.authorName || 'Сотрудник'}
              {caseMessage.occurredAt ? ` · ${new Date(caseMessage.occurredAt).toLocaleString('ru-RU')}` : ''}
            </span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{caseMessage.text}</p>
          {onDownloadCaseFile ? caseMessage.attachments?.map((file) => <button key={file.documentId} type="button"
            onClick={() => onDownloadCaseFile(file)} className="mr-3 break-all text-sm text-blue-700 hover:underline">
            {file.fileName || `Вложение №${file.documentId}`}
          </button>) : null}
        </article>
      ) : null)}
      {loading ? <p role="status" className="text-sm text-slate-500">Загрузка переписки…</p> : null}
      {!loading && !readError && messages.length === 0 ? <p className="text-sm text-slate-500">
        {request.search ? 'По этому запросу ничего не найдено.' : 'Пока нет доступных сообщений.'}
      </p> : null}
      {!loading && nextBefore ? <button type="button" onClick={() => setRequest({ ...request, before: nextBefore, publication })}
        className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">Загрузить более ранние сообщения</button> : null}
    </section>
  );
}
