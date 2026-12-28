import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiHttpFailure, apiService } from '../../services/api';
import { internalChatApi } from '../../services/internalChatApi';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { ChatMessageText } from '../Messenger/ChatMessageText';
import type { CaseConversationFeedPage, CaseTaskConversationMessage, ClientCaseConversationAttachment } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { isCaseConversationRealtimeChange, USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

const CHAT_NOTIFICATION_TYPES = new Set(['chatMessage', 'chatMention', 'chatReply']);
const CONVERSATION_REFRESH_INTERVAL = 30_000;

type TaskConversationRequest = {
  before?: string | number;
  publication?: number;
  search?: string;
  fromDate?: string;
  toDate?: string;
  unreadOnly?: boolean;
  task?: Pick<CaseTaskConversationMessage, 'taskId' | 'taskTitle'>;
};

type FeedItem = CaseConversationFeedPage['items'][number];
type ConversationRefreshPosition = { pageCount: number; anchor?: FeedItem; publication?: number };
type ConversationPageSequence = { messageKeys: Set<string>; cursors: Set<string | number> };
type ConversationReadError = { message: string; retry: 'same' | 'refresh' | 'first' };

function messageKey({ taskMessage, caseMessage }: FeedItem) {
  if (taskMessage) return `task:${taskMessage.id}`;
  return caseMessage ? `case:${caseMessage.id}` : undefined;
}

class ConversationPageMismatch extends Error {}

type ConversationPageScope = { caseId: number; allSources: boolean; taskId?: number; unreadOnly?: boolean };

function validateConversationPage(
  sequence: ConversationPageSequence, scope: ConversationPageScope, items: FeedItem[] | undefined,
  cursor?: string | number, nextCursor?: string | number | null,
) {
  if (!Array.isArray(items) || items.length > 50) throw new ConversationPageMismatch();
  if (cursor !== undefined) sequence.cursors.add(cursor);
  if (nextCursor != null) {
    const validCursor = scope.allSources
      ? typeof nextCursor === 'string' && Boolean(nextCursor.trim())
      : typeof nextCursor === 'number' && Number.isSafeInteger(nextCursor) && nextCursor > 0
        && (typeof cursor !== 'number' || nextCursor < cursor);
    if (!validCursor || sequence.cursors.has(nextCursor)) throw new ConversationPageMismatch();
  }
  for (const item of items) {
    const message = item?.taskMessage ?? item?.caseMessage;
    if (!message || (item.taskMessage && item.caseMessage) || !Number.isSafeInteger(message.id) || message.id <= 0
      || item.id !== message.id || typeof message.text !== 'string') throw new ConversationPageMismatch();
    if (item.taskMessage) {
      if (!Number.isSafeInteger(item.taskMessage.taskId) || item.taskMessage.taskId <= 0 || !Array.isArray(item.taskMessage.attachments)) {
        throw new ConversationPageMismatch();
      }
      if (scope.taskId !== undefined && item.taskMessage.taskId !== scope.taskId) {
        throw new ConversationPageMismatch('Не удалось подтвердить сообщения выбранной задачи. Повторите загрузку.');
      }
    } else if (!scope.allSources || scope.unreadOnly || item.caseMessage?.clientCaseId !== scope.caseId) {
      throw new ConversationPageMismatch('Не удалось подтвердить сообщения выбранного дела и фильтра. Повторите загрузку.');
    }
    const key = messageKey(item);
    if (!key || sequence.messageKeys.has(key)) throw new ConversationPageMismatch();
    sequence.messageKeys.add(key);
  }
}

function findRefreshAnchor(items: FeedItem[], anchor?: FeedItem) {
  if (anchor?.taskMessage) return items.find(item => item.taskMessage?.id === anchor.taskMessage?.id);
  // Older case entries use their line position as the ID, which can change after an edit to the history.
  const original = anchor?.caseMessage;
  if (!original) return undefined;
  const matches = items.filter(({ caseMessage }) => caseMessage && caseMessage.kind === original.kind
    && caseMessage.occurredAt === original.occurredAt && caseMessage.authorName === original.authorName
    && caseMessage.text === original.text);
  return matches.find(item => item.caseMessage?.id === original.id) ?? (matches.length === 1 ? matches[0] : undefined);
}

export type CaseConversationFilters = Omit<TaskConversationRequest, 'before' | 'publication'>;
export type CaseConversationSearchDraft = { searchInput: string; taskNumber: string; fromDate: string; toDate: string };

export type CaseConversationPosition = {
  source: 'all' | 'tasks';
  messageId: number;
  pageCount: number;
  filters: Pick<TaskConversationRequest, 'search' | 'fromDate' | 'toDate' | 'unreadOnly'>;
  taskId?: number;
  searchDraft?: CaseConversationSearchDraft;
};

function filtersFromPosition({ filters, taskId }: CaseConversationPosition): CaseConversationFilters {
  return { ...filters, ...(taskId ? { task: { taskId, taskTitle: `Задача №${taskId}` } } : {}) };
}

export function CaseTaskConversation({
  caseId, includeCaseMessages = false, publication, timeZoneId, initialPosition, initialFilters, initialSearchDraft,
  onFiltersApplied, onSearchDraftChange, onPositionApplied, onReturnPositionChange, onOpenTask, onOpenTaskChat, onDownloadCaseFile,
}: {
  caseId: number;
  includeCaseMessages?: boolean;
  publication?: number;
  timeZoneId: string;
  onOpenTask?: (id: number, position: CaseConversationPosition) => void;
  initialPosition?: CaseConversationPosition;
  initialFilters?: CaseConversationFilters;
  initialSearchDraft?: CaseConversationSearchDraft;
  onFiltersApplied?: (filters: CaseConversationFilters) => void;
  onSearchDraftChange?: (draft: CaseConversationSearchDraft) => void;
  onPositionApplied?: (filters: CaseConversationFilters) => void;
  onReturnPositionChange?: (position: CaseConversationPosition | undefined) => void;
  onOpenTaskChat?: (id: number, position: CaseConversationPosition) => void;
  onDownloadCaseFile?: (file: ClientCaseConversationAttachment) => void;
}) {
  const [messages, setMessages] = useState<CaseConversationFeedPage['items']>([]);
  const [nextBefore, setNextBefore] = useState<string | number | null>(null);
  const [request, setRequest] = useState<TaskConversationRequest>(() => ({
    ...(initialPosition ? filtersFromPosition(initialPosition) : initialFilters),
  }));
  const [searchDraft, setSearchDraft] = useState<CaseConversationSearchDraft>(() => ({
    searchInput: request.search ?? '', taskNumber: request.task ? String(request.task.taskId) : '',
    fromDate: request.fromDate ?? '', toDate: request.toDate ?? '',
    ...(initialPosition ? initialPosition.searchDraft : initialSearchDraft),
  }));
  const { searchInput, taskNumber, fromDate, toDate } = searchDraft;
  const updateSearchDraft = (change: Partial<CaseConversationSearchDraft>) => {
    const next = { ...searchDraft, ...change };
    setSearchDraft(next);
    onSearchDraftChange?.(next);
  };
  const invalidPeriod = Boolean(fromDate && toDate && fromDate > toDate);
  const taskNumberText = taskNumber.trim();
  const taskId = taskNumberText ? Number(taskNumberText) : undefined;
  const invalidTaskNumber = taskId !== undefined && (!/^\d+$/.test(taskNumberText) || taskId < 1 || taskId > 2147483647);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<ConversationReadError | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [refreshAvailable, setRefreshAvailable] = useState(false);
  const queuedRefresh = useRef(false);
  const returnPosition = useRef(initialPosition);
  const pendingReturnPosition = useRef<CaseConversationPosition>();
  const taskFilterOrigin = useRef<{ taskId: number; position: CaseConversationPosition & { searchDraft: CaseConversationSearchDraft } }>();
  const refreshPosition = useRef<ConversationRefreshPosition>();
  const pageCount = useRef(0);
  const loadedSequence = useRef<ConversationPageSequence>();
  const [restoredMessage, setRestoredMessage] = useState<{ key: string; focus: boolean }>();
  const [returnStatus, setReturnStatus] = useState<'searching' | 'missing' | null>(null);
  const conversation = useRef<HTMLElement>(null);
  const restoredMessageElement = useRef<HTMLElement>(null);
  const { capture, begin, busy } = useDocumentDeliveryOwner(`case-task-conversation:${caseId}`);
  const allSources = includeCaseMessages && !request.task;
  const before = allSources && request.publication !== publication ? undefined : request.before;

  useEffect(() => {
    if (!initialPosition) return;
    onPositionApplied?.(filtersFromPosition(initialPosition));
  }, [initialPosition, onPositionApplied]);

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    setLoading(true);
    setReadError(null);
    if (!before) setRefreshAvailable(false);
    const options = {
      search: request.search, fromDate: request.fromDate, toDate: request.toDate,
      unreadOnly: request.unreadOnly, signal: controller.signal,
    };
    const scope = { caseId, allSources, taskId: request.task?.taskId, unreadOnly: request.unreadOnly };
    const loadPage = (cursor?: string | number) => allSources
      ? apiService.getCaseConversationFeed(caseId, {
          ...options, before: typeof cursor === 'string' ? cursor : undefined,
        })
      : apiService.getCaseTaskConversation(caseId, {
          ...options, beforeId: typeof cursor === 'number' ? cursor : undefined, taskId: request.task?.taskId,
        }).then(page => {
          if (!Array.isArray(page?.items)) throw new ConversationPageMismatch();
          return {
            items: page.items.map(message => ({ id: message?.id, taskMessage: message })),
            nextBefore: page.nextBeforeId,
          };
        });
    const position = returnPosition.current;
    const pendingPosition = pendingReturnPosition.current;
    const returnWasReplaced = () => (position && returnPosition.current !== position)
      || (pendingPosition && pendingReturnPosition.current !== pendingPosition);
    const refresh = refreshPosition.current?.publication === publication ? refreshPosition.current : undefined;
    refreshPosition.current = refresh;
    const load = async (startBefore: TaskConversationRequest['before']) => {
      const append = startBefore !== undefined;
      const restore = position ?? (append ? undefined : pendingPosition);
      const sequence: ConversationPageSequence = {
        messageKeys: new Set(append ? loadedSequence.current?.messageKeys : undefined),
        cursors: new Set(append ? loadedSequence.current?.cursors : undefined),
      };
      let page = await loadPage(startBefore);
      validateConversationPage(sequence, scope, page?.items, startBefore, page?.nextBefore);
      const items: CaseConversationFeedPage['items'] = [...page.items];
      let count = 1;
      if (restore || refresh) {
        const findMessage = () => restore
          ? items.find(item => item.taskMessage?.id === restore.messageId)
          : findRefreshAnchor(items, refresh?.anchor);
        const previouslyOpen = restore?.pageCount ?? refresh?.pageCount ?? 1;
        const hasAnchor = Boolean(restore || refresh?.anchor);
        let anchor = findMessage();
        while (current() && !returnWasReplaced() && page.nextBefore && (count < previouslyOpen || hasAnchor && count === previouslyOpen && !anchor)) {
          const cursor = page.nextBefore;
          page = await loadPage(cursor);
          validateConversationPage(sequence, scope, page?.items, cursor, page?.nextBefore);
          items.push(...page.items);
          count++;
          anchor = findMessage();
        }
        return { items, nextBefore: page.nextBefore, count, anchor, sequence, append };
      }
      return { items, nextBefore: page.nextBefore, count, anchor: undefined, sequence, append };
    };
    const restoringHistory = Boolean(position || pendingPosition || refresh);
    const loadWithFreshCursor = async () => {
      try {
        return await load(before);
      } catch (error) {
        if (!restoringHistory || !allSources || !current() || returnWasReplaced() || !(error instanceof ApiHttpFailure) || error.status !== 409) {
          throw error;
        }
        // A new case message can invalidate a cursor while we traverse the pages.
        return load(undefined);
      }
    };
    void loadWithFreshCursor()
      .then(({ items, nextBefore: nextCursor, count, anchor, sequence, append }) => {
        if (!current() || returnWasReplaced()) return;
        loadedSequence.current = sequence;
        pageCount.current = append ? pageCount.current + count : count;
        setMessages((previous) => append ? [...previous, ...items] : items);
        setNextBefore(nextCursor ?? null);
        const targetPosition = position ?? pendingPosition;
        const target = position ? anchor : pendingPosition
          ? items.find(item => item.taskMessage?.id === pendingPosition.messageId) : undefined;
        if (position || refresh || target) {
          returnPosition.current = undefined;
          refreshPosition.current = undefined;
          const match = target ?? anchor;
          const key = match && messageKey(match);
          setRestoredMessage(key ? { key, focus: target !== undefined } : undefined);
        }
        if (targetPosition) {
          pendingReturnPosition.current = !target && nextCursor ? { ...targetPosition, pageCount: pageCount.current } : undefined;
          onReturnPositionChange?.(pendingReturnPosition.current);
          setReturnStatus(target ? null : nextCursor ? 'searching' : 'missing');
        }
      })
      .catch((error: unknown) => {
        if (!current() || returnWasReplaced()) return;
        const status = error instanceof ApiHttpFailure ? error.status : undefined;
        if (error instanceof ConversationPageMismatch) {
          setReadError({ message: error.message || 'Не удалось подтвердить порядок сообщений. Обновите переписку.',
            retry: before && !position && !refresh ? 'refresh' : 'same' });
          return;
        }
        const transient = error instanceof TypeError || status === 408 || status === 429
          || (status !== undefined && status >= 500) || (status === 409 && allSources && restoringHistory);
        if (transient && (before || restoringHistory)) {
          setReadError({
            message: position || pendingPosition ? 'Не удалось вернуться к сообщению. Повторите загрузку.'
              : refresh ? 'Не удалось обновить переписку.' : 'Не удалось загрузить более ранние сообщения.',
            retry: 'same',
          });
          return;
        }
        returnPosition.current = undefined;
        if (position || pendingPosition) onReturnPositionChange?.(undefined);
        pendingReturnPosition.current = undefined;
        refreshPosition.current = undefined;
        pageCount.current = 0;
        loadedSequence.current = undefined;
        setRestoredMessage(undefined);
        setReturnStatus(null);
        setMessages([]);
        setNextBefore(null);
        setReadError({
          message: status === 409 ? 'Переписка изменилась. Загрузите её с начала.' : 'Не удалось загрузить переписку.',
          retry: 'first',
        });
      })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [allSources, before, caseId, capture, onReturnPositionChange, publication, request]);

  useEffect(() => {
    const element = restoredMessageElement.current;
    if (!restoredMessage || !element) return;
    if (document.activeElement?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (restoredMessage.focus) element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: restoredMessage.focus ? 'nearest' : 'start' });
  }, [restoredMessage]);

  const refreshConversation = useCallback(() => {
    const visibleRow = Array.from(conversation.current?.querySelectorAll<HTMLElement>('[data-conversation-message]') ?? [])
      .find(row => {
        const { top, bottom } = row.getBoundingClientRect();
        return bottom > 0 && top < window.innerHeight;
      });
    const anchor = visibleRow && messages.find(item => messageKey(item) === visibleRow.dataset.conversationMessage);
    refreshPosition.current = pageCount.current > 0 ? { pageCount: pageCount.current, anchor, publication } : undefined;
    queuedRefresh.current = false;
    setLoading(true);
    setRequest({ ...request, before: undefined });
  }, [messages, publication, request]);

  useEffect(() => {
    let pending: number | undefined;
    const refresh = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine || !capture()) return;
      queuedRefresh.current = false;
      if (readError && (returnPosition.current || refreshPosition.current)) return;
      if (before || pageCount.current > 1) {
        if (!readError || readError.retry !== 'first') setRefreshAvailable(true);
        return;
      }
      refreshConversation();
    };
    const flushRefresh = () => {
      if (loading || pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        refresh();
      }, 300);
    };
    const schedule = () => {
      queuedRefresh.current = true;
      flushRefresh();
    };
    const onNotification = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (detail?.source !== 'realtime') return;
      const caseMessageChanged = allSources && !request.unreadOnly && isCaseConversationRealtimeChange(detail, caseId);
      if (detail.reason === 'reconnected' || (
        detail.taskJournalItemId && CHAT_NOTIFICATION_TYPES.has(detail.notificationType ?? '')
        && (!request.task || request.task.taskId === detail.taskJournalItemId)
      ) || caseMessageChanged) schedule();
    };
    const interval = window.setInterval(() => {
      if (!before && pageCount.current <= 1) schedule();
    }, CONVERSATION_REFRESH_INTERVAL);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, onNotification);
    window.addEventListener('online', schedule);
    document.addEventListener('visibilitychange', schedule);
    if (queuedRefresh.current) flushRefresh();
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(pending);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, onNotification);
      window.removeEventListener('online', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [allSources, before, capture, caseId, loading, readError, refreshConversation, request]);

  const loadFirstPage = (filters: TaskConversationRequest, position?: CaseConversationPosition) => {
    if (taskFilterOrigin.current?.taskId !== filters.task?.taskId) taskFilterOrigin.current = undefined;
    returnPosition.current = position;
    pendingReturnPosition.current = undefined;
    onReturnPositionChange?.(position);
    refreshPosition.current = undefined;
    pageCount.current = 0;
    loadedSequence.current = undefined;
    setRestoredMessage(undefined);
    setReturnStatus(null);
    queuedRefresh.current = false;
    setMessages([]);
    setNextBefore(null);
    setLoading(true);
    setReadError(null);
    setRefreshAvailable(false);
    onFiltersApplied?.({
      search: filters.search, fromDate: filters.fromDate, toDate: filters.toDate, unreadOnly: filters.unreadOnly, task: filters.task,
    });
    setRequest({ ...filters, before: undefined });
  };

  const getMessagePosition = (messageId: number): CaseConversationPosition & { searchDraft: CaseConversationSearchDraft } => ({
    source: includeCaseMessages ? 'all' : 'tasks',
    messageId, pageCount: pageCount.current,
    filters: { search: request.search, fromDate: request.fromDate, toDate: request.toDate, unreadOnly: request.unreadOnly },
    taskId: request.task?.taskId,
    searchDraft,
  });

  const clearTaskFilter = () => {
    const origin = taskFilterOrigin.current;
    if (origin && origin.taskId === request.task?.taskId) {
      updateSearchDraft(origin.position.searchDraft);
      loadFirstPage(filtersFromPosition(origin.position), origin.position);
      return;
    }
    updateSearchDraft({ taskNumber: '' });
    loadFirstPage({ ...request, task: undefined });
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
    <section ref={conversation} aria-label={includeCaseMessages ? 'Вся переписка' : 'Переписка по задачам'} className="space-y-3 rounded-xl border border-slate-200 p-3">
      <form role="search" aria-label="Поиск в переписке" className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalidPeriod && !invalidTaskNumber) loadFirstPage({
            ...request, search: searchInput.trim() || undefined, fromDate: fromDate || undefined, toDate: toDate || undefined,
            task: taskId === undefined ? undefined : request.task?.taskId === taskId
              ? request.task : { taskId, taskTitle: `Задача №${taskId}` },
          });
        }}>
        <input type="search" value={searchInput} maxLength={120}
          aria-label="Текст сообщения, название задачи, автор, упоминание или имя файла"
          placeholder="Текст, задача, автор, @имя или файл"
          onChange={event => updateSearchDraft({ searchInput: event.target.value })}
          className="min-w-0 flex-1 basis-48 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
        <label className="grid gap-1 text-xs text-slate-700">Номер задачи
          <input type="text" inputMode="numeric" maxLength={10} value={taskNumber} aria-invalid={invalidTaskNumber || undefined}
            onChange={event => updateSearchDraft({ taskNumber: event.target.value })} className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-sm" />
        </label>
        <label className="grid gap-1 text-xs text-slate-700">С даты
          <input type="date" value={fromDate} min="0001-01-02" max={toDate || '9999-12-30'}
            onChange={event => updateSearchDraft({ fromDate: event.target.value })} className="rounded-lg border border-slate-200 px-2 py-1 text-sm" />
        </label>
        <label className="grid gap-1 text-xs text-slate-700">По дату
          <input type="date" value={toDate} min={fromDate || '0001-01-02'} max="9999-12-30"
            onChange={event => updateSearchDraft({ toDate: event.target.value })} className="rounded-lg border border-slate-200 px-2 py-1 text-sm" />
        </label>
        <button type="submit" disabled={invalidPeriod || invalidTaskNumber}
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium disabled:opacity-50">Найти</button>
        {request.search || request.fromDate || request.toDate ? <button type="button" className="px-2 text-sm text-blue-700 hover:underline"
          onClick={() => {
            updateSearchDraft({ searchInput: '', fromDate: '', toDate: '' });
            loadFirstPage({ task: request.task, unreadOnly: request.unreadOnly });
          }}>Сбросить поиск</button> : null}
      </form>
      {invalidPeriod && <p role="alert" className="text-sm text-amber-900">Дата начала должна быть не позже даты окончания.</p>}
      {invalidTaskNumber && <p role="alert" className="text-sm text-amber-900">Укажите положительный номер задачи.</p>}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 bg-white py-1">
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={request.unreadOnly ?? false}
            onChange={(event) => loadFirstPage({ ...request, unreadOnly: event.target.checked || undefined })} />
          {includeCaseMessages ? 'Непрочитанные по задачам' : 'Только непрочитанные'}
        </label>
        <button type="button" disabled={loading || Boolean(readError && (returnPosition.current || refreshPosition.current))} onClick={refreshConversation}
          className="text-sm font-medium text-blue-700 hover:underline disabled:opacity-50">
          {refreshAvailable ? 'Проверить новые сообщения' : 'Обновить переписку'}
        </button>
      </div>
      {request.task ? <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{messages[0]?.taskMessage?.taskTitle ?? request.task.taskTitle}</span>
        <button type="button" className="text-blue-700 hover:underline" onClick={clearTaskFilter}>
          {taskFilterOrigin.current?.taskId === request.task.taskId
            ? 'Вернуться к прежней переписке'
            : includeCaseMessages ? 'Показать всю переписку' : 'Показать все задачи'}
        </button>
      </div> : null}
      {downloadFailed ? <p role="alert" className="text-sm text-amber-900">Не удалось скачать вложение.</p> : null}
      {returnStatus && <p role="status" className="text-sm text-slate-500">{returnStatus === 'searching'
        ? 'Исходное сообщение пока не найдено. Поиск можно продолжить в более ранних сообщениях.'
        : 'Не удалось вернуться к сообщению. Показана доступная переписка по текущему фильтру.'}</p>}
      {messages.map(item => {
        const { taskMessage: message, caseMessage } = item;
        const key = messageKey(item);
        const restored = key !== undefined && key === restoredMessage?.key;
        return message ? (
        <article key={key} data-conversation-message={key} ref={restored ? restoredMessageElement : undefined}
          tabIndex={restored && restoredMessage?.focus ? -1 : undefined}
          className="scroll-mt-14 space-y-2 rounded-lg border border-slate-100 p-3 focus:outline focus:outline-2 focus:outline-blue-500">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            {onOpenTask ? <button type="button" onClick={() => onOpenTask(message.taskId, getMessagePosition(message.id))}
              className="text-left font-semibold text-blue-700 hover:underline">
              {message.taskTitle}
            </button> : <span className="font-semibold text-slate-800">{message.taskTitle}</span>}
            <span className="text-xs text-slate-500">
              {message.authorName || 'Сотрудник'} · {formatDateTimeInTimeZone(message.createdAt, timeZoneId)}
            </span>
          </div>
          <div data-conversation-body className="whitespace-pre-wrap break-words text-sm text-slate-700">
            <ChatMessageText text={message.text} hideUnknownMentionId
              linkParticipantIds={message.linkParticipantIds?.length ? new Set(message.linkParticipantIds) : undefined}
              peopleById={message.mentions?.length ? new Map(message.mentions.map(person => [person.userId, person])) : undefined} />
          </div>
          {message.attachments.map((file) => <button key={file.id} type="button" disabled={busy}
            onClick={() => void download(file)} className="mr-3 break-all text-sm text-blue-700 hover:underline disabled:opacity-50">
            {file.fileName}
          </button>)}
          {onOpenTaskChat || !request.task ? <div className="flex flex-wrap gap-x-3 gap-y-1">
            {onOpenTaskChat ? <button type="button" aria-label={`Открыть чат задачи «${message.taskTitle}»`}
              onClick={() => onOpenTaskChat(message.taskId, getMessagePosition(message.id))}
              className="text-xs text-blue-700 hover:underline">Открыть чат</button> : null}
            {!request.task ? <button type="button" aria-label={`Только сообщения задачи «${message.taskTitle}»`}
              onClick={() => {
                taskFilterOrigin.current = { taskId: message.taskId, position: getMessagePosition(message.id) };
                updateSearchDraft({ taskNumber: String(message.taskId) });
                loadFirstPage({ ...request, task: { taskId: message.taskId, taskTitle: message.taskTitle } });
              }}
              className="text-xs text-blue-700 hover:underline">Только эта задача</button> : null}
          </div> : null}
        </article>
      ) : caseMessage ? (
        <article key={key} data-conversation-message={key} ref={restored ? restoredMessageElement : undefined}
          className="scroll-mt-14 space-y-2 rounded-lg border border-slate-100 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-semibold text-slate-800">{caseMessage.kind === 'comment' ? 'Комментарий по делу' : 'Сообщение по делу'}</span>
            <span className="text-xs text-slate-500">
              {caseMessage.authorName || 'Сотрудник'}
              {caseMessage.occurredAt ? ` · ${formatDateTimeInTimeZone(caseMessage.occurredAt, timeZoneId)}` : ''}
            </span>
          </div>
          <p data-conversation-body className="whitespace-pre-wrap break-words text-sm text-slate-700">{caseMessage.text}</p>
          {onDownloadCaseFile ? caseMessage.attachments?.map((file) => <button key={file.documentId} type="button"
            onClick={() => onDownloadCaseFile(file)} className="mr-3 break-all text-sm text-blue-700 hover:underline">
            {file.fileName || `Вложение №${file.documentId}`}
          </button>) : null}
        </article>
      ) : null;
      })}
      {readError ? <div role="alert" className="text-sm text-amber-900">
        {readError.message}{' '}
        <button type="button" onClick={() => {
          if (readError.retry === 'refresh') refreshConversation();
          else if (readError.retry === 'same') {
            setLoading(true);
            setReadError(null);
            setRequest({ ...request });
          } else loadFirstPage(request);
        }} className="font-semibold underline">Повторить загрузку</button>
      </div> : null}
      {loading ? <p role="status" className="text-sm text-slate-500">Загрузка переписки…</p> : null}
      {!loading && !readError && messages.length === 0 ? <p className="text-sm text-slate-500">
        {request.search || request.fromDate || request.toDate ? 'По этому запросу ничего не найдено.'
          : request.unreadOnly ? 'Нет непрочитанных сообщений по задачам.' : 'Пока нет доступных сообщений.'}
      </p> : null}
      {!loading && !readError && nextBefore ? <button type="button" onClick={() => setRequest({ ...request, before: nextBefore, publication })}
        className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
        {returnStatus === 'searching' ? 'Продолжить поиск сообщения' : 'Загрузить более ранние сообщения'}
      </button> : null}
    </section>
  );
}
