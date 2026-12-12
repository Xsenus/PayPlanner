import { AuthSessionChangedError } from '../../services/authService';
import { ApiHttpFailure } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { restoredPhotoUrl } from '../../services/restoredRealtime';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  Archive,
  ArrowDown,
  BellRing,
  Check,
  Download,
  ExternalLink,
  EyeOff,
  FilePlus2,
  Hash,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Reply,
  Search,
  Send,
  Trash2,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useToast } from '../../hooks/useToast';
import { emitUserNotificationsChanged, USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import {
  internalChatApi,
  type InternalChatHistoryState,
  type InternalChatMessage,
  type InternalChatNotificationMode,
  type InternalChatPerson,
  type InternalChatSendState,
  type InternalChatThread,
} from '../../services/internalChatApi';
import {
  createNotificationsHubConnection,
  REALTIME_TASK_JOURNAL_CHANGED_EVENT,
  REALTIME_USER_NOTIFICATION_CREATED_EVENT,
  stopNotificationsHubConnection,
} from '../../services/realtimeNotifications';
import { localChatDayKey } from '../../utils/chatDateTime';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { PendingChatSends } from './PendingChatSends';

const REACTIONS = ['👍', '❤️', '👏', '✅', '👀'];
const CHAT_DRAFT_PREFIX = 'payplanner.chatDraft.v1';
const CHAT_SEND_PREFIX = 'payplanner.chatSend.v1';

function validHistoryState(value: InternalChatHistoryState): boolean {
  return Boolean(value) && Number.isSafeInteger(value.revision) && value.revision >= 0
    && Number.isSafeInteger(value.latestMessageId) && value.latestMessageId >= 0
    && (value.hiddenThroughMessageId === null || Number.isSafeInteger(value.hiddenThroughMessageId) && value.hiddenThroughMessageId >= 0);
}

function isHistoryAccessDenied(error: unknown): boolean {
  return error instanceof ApiHttpFailure && (error.status === 401 || error.status === 403);
}

type PendingChatSend = {
  id: string;
  text: string;
  replyToId: number | null;
  files: Array<{ name: string; size: number; lastModified: number }>;
  managed?: boolean;
  draftChanged?: boolean;
};

function pendingChatSendKey(userId: number, threadId: number) {
  return `${CHAT_SEND_PREFIX}.${userId}.${threadId}`;
}

function readPendingChatSend(userId: number, threadId: number): PendingChatSend | null {
  try {
    const raw = sessionStorage.getItem(pendingChatSendKey(userId, threadId));
    if (!raw) return null;
    const candidate = JSON.parse(raw) as PendingChatSend;
    return /^[0-9a-f-]{36}$/i.test(candidate.id) && typeof candidate.text === 'string'
      && (candidate.managed === undefined || typeof candidate.managed === 'boolean')
      && (candidate.draftChanged === undefined || typeof candidate.draftChanged === 'boolean')
      && (candidate.replyToId === null || Number.isSafeInteger(candidate.replyToId))
      && Array.isArray(candidate.files) && candidate.files.every((file) => typeof file.name === 'string'
        && Number.isSafeInteger(file.size) && Number.isSafeInteger(file.lastModified)) ? candidate : null;
  } catch { return null; }
}

function savePendingChatSend(userId: number, threadId: number, pending: PendingChatSend | null) {
  try {
    if (pending) sessionStorage.setItem(pendingChatSendKey(userId, threadId), JSON.stringify(pending));
    else sessionStorage.removeItem(pendingChatSendKey(userId, threadId));
  } catch { /* An unavailable tab store does not prevent sending. */ }
}

function chatDraftKey(userId: number, threadId: number) {
  return `${CHAT_DRAFT_PREFIX}.${userId}.${threadId}`;
}

function readChatDraft(userId: number, threadId: number) {
  try { return sessionStorage.getItem(chatDraftKey(userId, threadId))?.slice(0, 8000) ?? ''; }
  catch { return null; }
}

function saveChatDraft(userId: number, threadId: number, value: string) {
  try {
    if (value) sessionStorage.setItem(chatDraftKey(userId, threadId), value);
    else sessionStorage.removeItem(chatDraftKey(userId, threadId));
    return true;
  } catch { return false; }
}

function mergeChatMessages(first: InternalChatMessage[], second: InternalChatMessage[]): InternalChatMessage[] {
  const byId = new Map<number, InternalChatMessage>();
  for (const message of first) byId.set(message.id, message);
  for (const message of second) byId.set(message.id, message);
  return [...byId.values()].sort((left, right) => left.id - right.id);
}

function formatMessageTime(value: string) {
  return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function formatDay(value: string) {
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(value));
}

function formatFileSize(value: number) {
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} КБ`;
  return `${(value / 1024 / 1024).toFixed(1)} МБ`;
}

function renderInlineFormattedText(text: string, peopleById: Map<number, InternalChatPerson>, onOpenTask?: (taskId: number) => void, onOpenPerson?: (person: InternalChatPerson) => void): ReactNode {
  const mentions = text.split(/(@\[\d+\]|@\d+\b)/g);
  return mentions.map((part, partIndex) => {
    const mention = /^@(?:\[(\d+)\]|(\d+))$/.exec(part);
    if (mention) {
      const person = peopleById.get(Number(mention[1] || mention[2]));
      return person
        ? <button key={partIndex} type="button" onClick={() => onOpenPerson?.(person)} className="rounded bg-blue-100 px-1 font-semibold text-blue-800 underline-offset-2 hover:underline" title={`Открыть профиль: ${person.name}`}>@{person.name}</button>
        : <span key={partIndex} className="rounded bg-slate-100 px-1 text-slate-600">@участник #{mention[1] || mention[2]}</span>;
    }
    return <span key={partIndex}>{renderPlainFormattedText(part, onOpenTask)}</span>;
  });
}

function parseListItem(line: string) {
  const bullet = /^ {0,3}[-*] +(.+)$/.exec(line);
  if (bullet) return { kind: 'bullet' as const, text: bullet[1], start: 1 };
  const numbered = /^ {0,3}(\d{1,6})[.)] +(.+)$/.exec(line);
  if (numbered) return { kind: 'numbered' as const, text: numbered[2], start: Number(numbered[1]) };
  return null;
}

function renderFormattedText(text: string, peopleById: Map<number, InternalChatPerson>, onOpenTask?: (taskId: number) => void, onOpenPerson?: (person: InternalChatPerson) => void): ReactNode {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const firstItem = parseListItem(lines[index]);
    if (firstItem) {
      const startIndex = index;
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = parseListItem(lines[index]);
        if (!item || item.kind !== firstItem.kind) break;
        if (item.kind === 'numbered' && item.start !== firstItem.start + items.length) break;
        items.push(<li key={index}>{renderInlineFormattedText(item.text, peopleById, onOpenTask, onOpenPerson)}</li>);
        index += 1;
      }
      blocks.push(firstItem.kind === 'bullet'
        ? <ul key={startIndex} className="my-1 list-disc space-y-0.5 pl-5">{items}</ul>
        : <ol key={startIndex} start={firstItem.start} className="my-1 list-decimal space-y-0.5 pl-5">{items}</ol>);
      continue;
    }
    const line = lines[index];
    const hasNextPlainLine = index < lines.length - 1 && !parseListItem(lines[index + 1]);
    blocks.push(<span key={index}>{renderInlineFormattedText(line, peopleById, onOpenTask, onOpenPerson)}{hasNextPlainLine || !line ? <br /> : null}</span>);
    index += 1;
  }
  return blocks;
}

function renderPlainFormattedText(text: string, onOpenTask?: (taskId: number) => void): ReactNode {
  const tokens = text.split(/(https?:\/\/[^\s]+|№\s*\d+\b|#\d+\b|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return tokens.map((token, index) => {
    if (/^https?:\/\//.test(token)) return <a key={index} href={token} target="_blank" rel="noreferrer" className="underline">{token}</a>;
    if (onOpenTask && /^(?:№\s*|#)\d+$/.test(token)) {
      const taskId = Number(token.match(/\d+/)?.[0]);
      return <button key={index} type="button" onClick={() => onOpenTask(taskId)} className="font-semibold underline underline-offset-2" title={`Открыть задачу №${taskId}`}>{token}</button>;
    }
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('`') && token.endsWith('`')) return <code key={index} className="rounded bg-slate-900/10 px-1 py-0.5">{token.slice(1, -1)}</code>;
    if (token.startsWith('*') && token.endsWith('*')) return <em key={index}>{token.slice(1, -1)}</em>;
    return token;
  });
}

function threadIcon(kind: InternalChatThread['kind']) {
  return kind === 'direct' ? UserRound : kind === 'task' ? Check : Hash;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить действие.';
}

const chatAttachmentPreviewTimeoutMs = 30_000;
const chatAttachmentDownloadTimeoutMs = 120_000;
const chatTextSendTimeoutMs = 30_000;
const chatAttachmentSendBaseTimeoutMs = 120_000;
const chatAttachmentSendBytesPerSecond = 128 * 1024;
const chatHistoryReadTimeoutMs = 10_000;

function ChatAttachment({ attachment, mine, onAccessDenied }: {
  attachment: InternalChatMessage['attachments'][number];
  mine: boolean;
  onAccessDenied: () => void;
}) {
  const isImage = attachment.contentType.startsWith('image/');
  const [url, setUrl] = useState<string | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const downloadInFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isImage) return;
    const controller = new AbortController();
    let active = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setPreviewError(null);
    void awaitAbortableRequest(
      controller,
      signal => internalChatApi.getAttachmentBlob(attachment.id, signal),
      chatAttachmentPreviewTimeoutMs,
      'Предпросмотр изображения занял слишком много времени.',
    ).then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(error => {
      if (!active || error instanceof AuthSessionChangedError) return;
      if (isHistoryAccessDenied(error)) onAccessDenied();
      else setPreviewError(errorMessage(error));
    });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.id, isImage, onAccessDenied, previewAttempt]);

  useEffect(() => () => {
    downloadInFlight.current?.abort();
    downloadInFlight.current = null;
  }, []);

  const download = async () => {
    if (downloadInFlight.current) return;
    const controller = new AbortController();
    downloadInFlight.current = controller;
    setDownloadError(null);
    setDownloading(true);
    try {
      await awaitAbortableRequest(
        controller,
        signal => internalChatApi.downloadAttachment(attachment, signal),
        chatAttachmentDownloadTimeoutMs,
        'Скачивание файла заняло слишком много времени. Нажмите на файл ещё раз.',
      );
    } catch (error) {
      if (downloadInFlight.current !== controller || error instanceof AuthSessionChangedError) return;
      if (isHistoryAccessDenied(error)) onAccessDenied();
      else setDownloadError(errorMessage(error));
    } finally {
      if (downloadInFlight.current === controller) {
        downloadInFlight.current = null;
        setDownloading(false);
      }
    }
  };

  return (
    <div>
      {isImage && !url && (previewError
        ? <div className="mb-1 text-xs">
            <p role="alert">{previewError}</p>
            <button type="button" className="mt-1 underline" onClick={() => setPreviewAttempt(attempt => attempt + 1)}>
              Повторить предпросмотр
            </button>
          </div>
        : <div role="status" className="mb-1 flex h-28 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />Загрузка изображения
          </div>)}
      <button
        type="button"
        onClick={() => void download()}
        disabled={downloading}
        aria-busy={downloading}
        className={url ? 'block w-full overflow-hidden rounded-lg disabled:opacity-60'
          : `flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs disabled:opacity-60 ${mine ? 'bg-blue-500/60 text-white' : 'bg-slate-100 text-slate-700'}`}>
        {url ? <img src={url} alt={attachment.fileName} className="max-h-72 w-full object-contain" /> : <>
          <Paperclip className="h-4 w-4" /><span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
          <span>{formatFileSize(attachment.size)}</span>
          {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        </>}
      </button>
      {downloadError ? <p role="alert" className="mt-1 text-xs">{downloadError}</p> : null}
    </div>
  );
}

interface ConversationProps {
  thread: InternalChatThread;
  people: InternalChatPerson[];
  currentUserId: number;
  compact?: boolean;
  onBack?: () => void;
  onThreadChanged?: () => void;
  onMembershipChanged?: () => void;
  onOpenTask?: (taskId: number) => void;
}

type MessagePageRequest = [
  beforeId?: number,
  appendEarlier?: boolean,
  afterId?: number,
  replaceWithUnread?: boolean,
  forceBottom?: boolean,
];

function ChatConversation({ thread, people, currentUserId, compact = false, onBack, onThreadChanged, onMembershipChanged, onOpenTask }: ConversationProps) {
  const { user, isAdmin } = useAuth();
  const permissions = useRolePermissions(user?.role?.id);
  const canCreateTasks = isAdmin() || permissions.tasks.canCreate;
  const toast = useToast();
  const showError = useCallback((error: unknown) => toast.error(errorMessage(error)), [toast]);
  const [messages, setMessages] = useState<InternalChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [messagePageError, setMessagePageError] = useState<{ text: string; page: MessagePageRequest } | null>(null);
  const [historyAccessDenied, setHistoryAccessDenied] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [unreadOutsidePage, setUnreadOutsidePage] = useState(false);
  const [visibleLastMessage, setVisibleLastMessage] = useState<{ userId: number; threadId: number; messageId: number } | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [initialDraft] = useState(() => readChatDraft(currentUserId, thread.id));
  const [text, setText] = useState(initialDraft ?? '');
  const [draftReadFailed, setDraftReadFailed] = useState(initialDraft === null);
  const [draftConflict, setDraftConflict] = useState<string | null>(null);
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<InternalChatMessage | null>(null);
  const [restoredReplyId, setRestoredReplyId] = useState(() => {
    const pending = readPendingChatSend(currentUserId, thread.id);
    return initialDraft !== null && pending?.text === initialDraft ? pending.replyToId : null;
  });
  const [editing, setEditing] = useState<InternalChatMessage | null>(null);
  const editingRef = useRef<InternalChatMessage | null>(null);
  const [actionsFor, setActionsFor] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [authorUserId, setAuthorUserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [mentionedMe, setMentionedMe] = useState(false);
  const [taskSource, setTaskSource] = useState<InternalChatMessage | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [taskDueAt, setTaskDueAt] = useState('');
  const [taskAssigneeId, setTaskAssigneeId] = useState('');
  const [taskSaving, setTaskSaving] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [profilePerson, setProfilePerson] = useState<InternalChatPerson | null>(null);
  const [memberUserIds, setMemberUserIds] = useState<number[]>(thread.memberUserIds ?? []);
  const [membersSaving, setMembersSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollIntentRef = useRef<{ mode: 'bottom' | 'preserve' | 'prepend' | 'unread'; height: number; top: number; unreadId?: number } | null>(null);
  const hasLoadedMessagesRef = useRef(false);
  const lastReadMessageIdRef = useRef(thread.lastReadMessageId ?? 0);
  const readMarkerRequest = useRef<{ controller: AbortController; messageId: number; newerMessageVisible: boolean } | null>(null);
  const [readMarkerRevision, setReadMarkerRevision] = useState(0);
  const cancelReadMarker = useCallback(() => {
    readMarkerRequest.current?.controller.abort();
    readMarkerRequest.current = null;
  }, []);
  const initialUnreadCountRef = useRef(thread.unreadCount);
  const firstUnreadMessageIdRef = useRef(thread.firstUnreadMessageId);
  const draftBeforeEditRef = useRef('');
  const editRevisionRef = useRef(0);
  const editInFlightRef = useRef(false);
  const editScopeRef = useRef<{ actorId: number; threadId: number } | null>(null);
  const pendingSendRef = useRef<({ threadId: number } & PendingChatSend) | null>(null);
  const [managedSendState, setManagedSendState] = useState<InternalChatSendState | null>(null);
  const [historyState, setHistoryState] = useState<InternalChatHistoryState | null>(null);
  const [historyPending, setHistoryPending] = useState<{ cutoff: number | null; revision: number; attempted: boolean } | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyReloadSerial, setHistoryReloadSerial] = useState(0);
  const historyBusyRef = useRef(false);
  const historySyncRef = useRef(false);
  const historyRevisionRef = useRef<number | null>(null);
  const [initialSendKey, setInitialSendKey] = useState(() => readPendingChatSend(currentUserId, thread.id)?.id ?? null);
  const [sendStatusRevision, setSendStatusRevision] = useState(0);
  const loadRequestId = useRef(0);
  const messagePageRequest = useRef<AbortController | null>(null);
  const historyAccessDeniedRef = useRef(false);
  const threadMemberIdsKey = `${(thread.memberUserIds ?? []).join(',')}|${(thread.guestUserIds ?? []).join(',')}`;
  const peopleById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const otherMemberNames = (thread.memberUserIds ?? [])
    .filter((id) => id !== currentUserId)
    .map((id) => peopleById.get(id)?.name || `Участник #${id}`);
  const memberSummary = otherMemberNames.length > 3
    ? `${otherMemberNames.slice(0, 3).join(', ')} и ещё ${otherMemberNames.length - 3}`
    : otherMemberNames.join(', ');

  useLayoutEffect(() => {
    editScopeRef.current = user?.id === currentUserId && currentUserId > 0
      ? { actorId: currentUserId, threadId: thread.id } : null;
    return () => {
      editScopeRef.current = null;
      cancelReadMarker();
      messagePageRequest.current?.abort();
      messagePageRequest.current = null;
    };
  }, [cancelReadMarker, currentUserId, thread.id, user?.id]);

  useEffect(() => {
    lastReadMessageIdRef.current = Math.max(lastReadMessageIdRef.current, thread.lastReadMessageId ?? 0);
  }, [thread.lastReadMessageId]);

  useEffect(() => { editingRef.current = editing; }, [editing]);

  useEffect(() => {
    if (!editing && !draftReadFailed) setDraftSaveFailed(!saveChatDraft(currentUserId, thread.id, text));
  }, [currentUserId, draftReadFailed, editing, text, thread.id]);

  useEffect(() => {
    if (!profilePerson) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfilePerson(null);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [profilePerson]);

  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    const intent = scrollIntentRef.current;
    if (!container || !intent) return;
    if (intent.mode === 'bottom') container.scrollTop = container.scrollHeight;
    else if (intent.mode === 'unread' && intent.unreadId) {
      const target = Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find((element) => Number(element.dataset.messageId) === intent.unreadId);
      if (target) container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top;
    } else if (intent.mode === 'prepend') container.scrollTop = intent.top + container.scrollHeight - intent.height;
    else container.scrollTop = intent.top;
    scrollIntentRef.current = null;
    setShowJumpToBottom(container.scrollHeight - container.scrollTop - container.clientHeight > 96);
  }, [messages]);

  useEffect(() => {
    const messageId = messages.at(-1)?.id;
    const container = messagesContainerRef.current;
    if (typeof IntersectionObserver === 'undefined' || !messageId || !container || loading) return;
    const target = Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find((element) => Number(element.dataset.messageId) === messageId);
    if (!target) return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!active) return;
      const entry = entries.find((item) => item.target === target);
      setVisibleLastMessage(entry?.isIntersecting && entry.intersectionRatio > 0
        ? { userId: currentUserId, threadId: thread.id, messageId }
        : null);
    });
    observer.observe(target);
    return () => { active = false; observer.disconnect(); };
  }, [currentUserId, loading, messages, thread.id]);

  const resetHistoryView = useCallback(() => {
    cancelReadMarker();
    loadRequestId.current += 1;
    messagePageRequest.current?.abort();
    setMessagePageError(null);
    editRevisionRef.current += 1;
    setReplyTo(null); setRestoredReplyId(readPendingChatSend(currentUserId, thread.id)?.replyToId ?? null); setActionsFor(null); setMessages([]);
    hasLoadedMessagesRef.current = false;
    initialUnreadCountRef.current = 0; firstUnreadMessageIdRef.current = undefined;
    setHasNewer(false); setUnreadOutsidePage(false);
    setHistoryReloadSerial(value => value + 1);
  }, [cancelReadMarker, currentUserId, thread.id]);

  const hideUnavailableHistory = useCallback(() => {
    cancelReadMarker();
    historyAccessDeniedRef.current = true;
    setHistoryAccessDenied(true);
    const scope = editScopeRef.current;
    if (scope) editScopeRef.current = { ...scope };
    loadRequestId.current += 1;
    messagePageRequest.current?.abort();
    messagePageRequest.current = null;
    setMessages([]);
    setHasMore(false);
    setHasNewer(false);
    setUnreadOutsidePage(false);
    setVisibleLastMessage(null);
    hasLoadedMessagesRef.current = false;
    historyRevisionRef.current = null;
    setHistoryState(null);
    setHistoryPending(null);
    historyBusyRef.current = false;
    setHistoryBusy(false);
    setActionsFor(null);
    setReplyTo(null);
    setRestoredReplyId(null);
    setProfilePerson(null);
    setTaskSource(null);
    setMembersOpen(false);
    setManagedSendState(null);
    editRevisionRef.current += 1;
    if (editingRef.current) setText(draftBeforeEditRef.current);
    setEditing(null);
    setSending(false);
    setLoading(false);
    setLoadingEarlier(false);
    setLoadingNewer(false);
    setMessagePageError(null);
  }, [cancelReadMarker]);

  const markLatestReadIfAtBottom = useCallback(() => {
    const container = messagesContainerRef.current;
    if (historyAccessDeniedRef.current || document.visibilityState !== 'visible') return;
    if (!container || unreadOutsidePage || hasNewer || appliedSearch || authorUserId || dateFrom || dateTo || mentionedMe) return;
    if (container.scrollHeight - container.scrollTop - container.clientHeight > 96) return;
    const latestId = messages.at(-1)?.id;
    if (!latestId || latestId <= lastReadMessageIdRef.current) return;
    if (typeof IntersectionObserver !== 'undefined' && (visibleLastMessage?.userId !== currentUserId
      || visibleLastMessage.threadId !== thread.id || visibleLastMessage.messageId !== latestId)) return;
    const scope = editScopeRef.current;
    if (!scope) return;
    const pending = readMarkerRequest.current;
    if (pending) {
      if (latestId > pending.messageId) pending.newerMessageVisible = true;
      return;
    }

    const controller = new AbortController();
    const request = { controller, messageId: latestId, newerMessageVisible: false };
    readMarkerRequest.current = request;
    const isCurrent = () => editScopeRef.current === scope && readMarkerRequest.current === request;
    void awaitAbortableRequest(controller, signal => internalChatApi.markRead(thread.id, latestId, signal),
      chatHistoryReadTimeoutMs, 'Не удалось подтвердить отметку «прочитано». Прокрутите чат вниз, чтобы повторить.')
      .then(() => {
        if (!isCurrent()) return;
        lastReadMessageIdRef.current = Math.max(lastReadMessageIdRef.current, latestId);
        if (request.newerMessageVisible) setReadMarkerRevision(value => value + 1);
        emitUserNotificationsChanged({ source: 'inbox', reason: 'chat-read' });
        onThreadChanged?.();
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        if (isHistoryAccessDenied(error)) hideUnavailableHistory();
        else showError(error);
      })
      .finally(() => {
        if (readMarkerRequest.current === request) readMarkerRequest.current = null;
      });
  }, [appliedSearch, authorUserId, currentUserId, dateFrom, dateTo, hasNewer, hideUnavailableHistory, mentionedMe, messages, onThreadChanged, showError, thread.id, unreadOutsidePage, visibleLastMessage]);

  useEffect(() => { markLatestReadIfAtBottom(); }, [markLatestReadIfAtBottom, readMarkerRevision]);

  useEffect(() => {
    const retryAfterReconnect = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) markLatestReadIfAtBottom();
    };
    window.addEventListener('online', retryAfterReconnect);
    document.addEventListener('visibilitychange', retryAfterReconnect);
    return () => {
      window.removeEventListener('online', retryAfterReconnect);
      document.removeEventListener('visibilitychange', retryAfterReconnect);
    };
  }, [markLatestReadIfAtBottom]);

  const loadMessages = useCallback(async (...pageRequest: MessagePageRequest) => {
    if (!editScopeRef.current) return;
    const [beforeId, appendEarlier = false, afterId, replaceWithUnread = false, forceBottom = false] = pageRequest;
    const requestId = ++loadRequestId.current;
    messagePageRequest.current?.abort();
    const controller = new AbortController();
    messagePageRequest.current = controller;
    const container = messagesContainerRef.current;
    setMessagePageError(null);
    if (appendEarlier) setLoadingEarlier(true);
    else if (afterId !== undefined) setLoadingNewer(true);
    else if (!hasLoadedMessagesRef.current) setLoading(true);
    try {
      const page = await awaitAbortableRequest(controller, signal => internalChatApi.getMessages(thread.id, {
        beforeId,
        afterId,
        search: appliedSearch || undefined,
        authorUserId: authorUserId ? Number(authorUserId) : undefined,
        from: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
        to: dateTo ? new Date(`${dateTo}T23:59:59.999`).toISOString() : undefined,
        mentionedMe,
        signal,
      }), chatHistoryReadTimeoutMs, 'Чат долго не отвечает.');
      if (requestId !== loadRequestId.current) return;
      historyAccessDeniedRef.current = false;
      setHistoryAccessDenied(false);
      const revision = page.historyVisibilityRevision;
      const cutoff = page.historyHiddenThroughMessageId ?? null;
      const validRevision = Number.isSafeInteger(revision) && (revision ?? -1) >= 0
        && (cutoff === null || Number.isSafeInteger(cutoff) && cutoff >= 0);
      if (validRevision && revision !== undefined && historyRevisionRef.current !== null
          && revision < historyRevisionRef.current) {
        resetHistoryView();
        return;
      }
      const historyChanged = validRevision && historyRevisionRef.current !== null && historyRevisionRef.current !== revision;
      if (validRevision && revision !== undefined) {
        historyRevisionRef.current = revision;
        setHistoryState({ hiddenThroughMessageId: cutoff, revision, latestMessageId: page.items.at(-1)?.id ?? 0 });
      }
      if (historyChanged) {
        editRevisionRef.current += 1;
        setReplyTo(null); setRestoredReplyId(readPendingChatSend(currentUserId, thread.id)?.replyToId ?? null); setActionsFor(null);
        if (appendEarlier || afterId !== undefined) {
          setMessages([]); hasLoadedMessagesRef.current = false;
          initialUnreadCountRef.current = 0; firstUnreadMessageIdRef.current = undefined;
          setHistoryReloadSerial(value => value + 1);
          return;
        }
      }
      const isFiltered = Boolean(appliedSearch || authorUserId || dateFrom || dateTo || mentionedMe);
      const openingUnread = !appendEarlier && afterId === undefined && !hasLoadedMessagesRef.current && !isFiltered && initialUnreadCountRef.current > 0;
      const loadedUnreadCount = openingUnread
        ? page.items.filter((message) => message.id > lastReadMessageIdRef.current && message.authorUserId !== currentUserId && !message.deletedAt).length
        : 0;
      const unreadOutside = openingUnread && initialUnreadCountRef.current > loadedUnreadCount;
      const firstUnread = openingUnread && !unreadOutside
        ? page.items.find((message) => message.id > lastReadMessageIdRef.current && message.authorUserId !== currentUserId && !message.deletedAt)
        : undefined;
      if (unreadOutside) setUnreadOutsidePage(true);
      else if (replaceWithUnread) setUnreadOutsidePage(false);
      else if (forceBottom) setUnreadOutsidePage(false);
      else if (!appendEarlier && afterId === undefined && isFiltered) setUnreadOutsidePage(false);
      if (container) {
        const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 96;
        scrollIntentRef.current = {
          mode: firstUnread || afterId !== undefined && page.items.length > 0 ? 'unread'
            : forceBottom || !appendEarlier && afterId === undefined && (!hasLoadedMessagesRef.current || nearBottom) ? 'bottom'
            : appendEarlier ? 'prepend' : 'preserve',
          height: container.scrollHeight,
          top: container.scrollTop,
          unreadId: firstUnread?.id ?? (afterId !== undefined ? page.items[0]?.id : undefined),
        };
      }
      setLoading(false);
      setMessages((current) => !historyChanged && (appendEarlier || afterId !== undefined && !replaceWithUnread)
        ? mergeChatMessages(current, page.items)
        : page.items);
      hasLoadedMessagesRef.current = true;
      if (historyChanged || afterId === undefined || replaceWithUnread) setHasMore(page.hasMore);
      if (historyChanged) setHasNewer(false);
      else if (afterId !== undefined) setHasNewer(Boolean(page.hasNewer));
      else if (!appendEarlier && (isFiltered || forceBottom)) setHasNewer(false);
    } catch (error) {
      if (messagePageRequest.current === controller && requestId === loadRequestId.current) {
        if (isHistoryAccessDenied(error)) hideUnavailableHistory();
        else setMessagePageError({ text: errorMessage(error), page: pageRequest });
      }
    } finally {
      if (messagePageRequest.current === controller && requestId === loadRequestId.current) {
        messagePageRequest.current = null;
        setLoading(false);
        setLoadingEarlier(false);
        setLoadingNewer(false);
      }
    }
  }, [appliedSearch, authorUserId, currentUserId, dateFrom, dateTo, hideUnavailableHistory, mentionedMe, resetHistoryView, thread.id]);

  useEffect(() => {
    setMemberUserIds(threadMemberIdsKey.split('|')[0].split(',').filter(Boolean).map(Number));
  }, [threadMemberIdsKey]);

  useEffect(() => {
    if (!hasLoadedMessagesRef.current && firstUnreadMessageIdRef.current) {
      void loadMessages(undefined, false, firstUnreadMessageIdRef.current - 1, true);
    } else void loadMessages();
  }, [historyReloadSerial, loadMessages]);

  // The publication is broadcast before /resume returns. Both notifications
  // can request the same page. Let the first read finish, then read once more
  // for events that arrived in flight. Direct navigation still takes priority.
  const liveRefresh = useRef<{ requestId: number; repeat: boolean; done: Promise<void> } | null>(null);
  const refreshLatestMessages = useCallback(() => {
    const scope = editScopeRef.current;
    if (!scope) return Promise.resolve();
    const active = liveRefresh.current;
    if (active && active.requestId === loadRequestId.current) {
      active.repeat = true;
      return active.done;
    }
    const refresh = { requestId: -1, repeat: false, done: Promise.resolve() };
    liveRefresh.current = refresh;
    const run = async () => {
      try {
        do {
          refresh.repeat = false;
          const result = loadMessages();
          refresh.requestId = loadRequestId.current;
          await result;
        } while (refresh.repeat && scope === editScopeRef.current && refresh.requestId === loadRequestId.current);
      } finally {
        if (liveRefresh.current === refresh) liveRefresh.current = null;
      }
    };
    refresh.done = run();
    return refresh.done;
  }, [loadMessages]);

  const syncHistoryWhileBrowsing = useCallback(async () => {
    if (historySyncRef.current || historyBusyRef.current) return;
    const scope = editScopeRef.current;
    if (!scope) return;
    historySyncRef.current = true;
    try {
      const next = await internalChatApi.getHistoryVisibility(thread.id);
      if (editScopeRef.current !== scope || !validHistoryState(next)) return;
      if (historyRevisionRef.current !== null && next.revision < historyRevisionRef.current) return;
      const changed = historyRevisionRef.current !== null && next.revision !== historyRevisionRef.current;
      historyRevisionRef.current = next.revision;
      setHistoryState(next);
      if (changed) resetHistoryView();
    } catch (error) {
      if (editScopeRef.current === scope && isHistoryAccessDenied(error)) hideUnavailableHistory();
    }
    finally { historySyncRef.current = false; }
  }, [hideUnavailableHistory, resetHistoryView, thread.id]);

  useEffect(() => {
    const connection = createNotificationsHubConnection();
    connection.on(REALTIME_TASK_JOURNAL_CHANGED_EVENT, () => {
      if (!hasNewer) void refreshLatestMessages(); else void syncHistoryWhileBrowsing();
    });
    connection.on(REALTIME_USER_NOTIFICATION_CREATED_EVENT, () => undefined);
    void connection.start().catch(() => undefined);
    return () => { void stopNotificationsHubConnection(connection); };
  }, [hasNewer, refreshLatestMessages, syncHistoryWhileBrowsing]);

  const prepareHistoryAction = async () => {
    if (historyBusyRef.current || sending || editInFlightRef.current
        || editingRef.current && historyState?.hiddenThroughMessageId == null) return;
    const scope = editScopeRef.current;
    if (!scope) return;
    historyBusyRef.current = true; setHistoryBusy(true);
    try {
      const current = await internalChatApi.getHistoryVisibility(thread.id);
      if (editScopeRef.current !== scope) return;
      if (!validHistoryState(current)) throw new Error('Не удалось проверить состояние истории.');
      if (historyRevisionRef.current !== null && current.revision < historyRevisionRef.current)
        throw new Error('История уже изменилась. Повторите проверку.');
      const changed = historyRevisionRef.current !== null && historyRevisionRef.current !== current.revision;
      historyRevisionRef.current = current.revision; setHistoryState(current);
      if (changed) resetHistoryView();
      setHistoryPending({ cutoff: current.hiddenThroughMessageId === null ? current.latestMessageId : null,
        revision: current.revision, attempted: false });
    } catch (error) { if (editScopeRef.current === scope) showError(error); }
    finally { if (editScopeRef.current === scope) { historyBusyRef.current = false; setHistoryBusy(false); } }
  };

  const confirmHistoryAction = async () => {
    const pending = historyPending;
    const scope = editScopeRef.current;
    if (!pending || !scope || historyBusyRef.current) return;
    historyBusyRef.current = true; setHistoryBusy(true);
    try {
      const result = await internalChatApi.setHistoryVisibility(thread.id, pending.cutoff, pending.revision);
      if (editScopeRef.current !== scope) return;
      if (!validHistoryState(result) || result.revision !== pending.revision + 1 || result.hiddenThroughMessageId !== pending.cutoff)
        throw new Error('Не удалось подтвердить изменение истории.');
      historyRevisionRef.current = result.revision; setHistoryState(result); setHistoryPending(null);
      resetHistoryView(); onThreadChanged?.();
    } catch (error) {
      if (editScopeRef.current === scope) { setHistoryPending({ ...pending, attempted: true }); showError(error); }
    } finally { if (editScopeRef.current === scope) { historyBusyRef.current = false; setHistoryBusy(false); } }
  };

  const cancelHistoryAction = async () => {
    const pending = historyPending;
    const scope = editScopeRef.current;
    if (!pending || !scope || historyBusyRef.current) return;
    if (!pending.attempted) { setHistoryPending(null); return; }
    historyBusyRef.current = true; setHistoryBusy(true);
    try {
      const current = await internalChatApi.getHistoryVisibility(thread.id);
      if (editScopeRef.current !== scope) return;
      if (!validHistoryState(current)) throw new Error('Не удалось проверить состояние истории.');
      if (historyRevisionRef.current !== null && current.revision < historyRevisionRef.current)
        throw new Error('История уже изменилась. Повторите проверку.');
      historyRevisionRef.current = current.revision; setHistoryState(current); setHistoryPending(null);
      resetHistoryView(); onThreadChanged?.();
    } catch (error) { if (editScopeRef.current === scope) showError(error); }
    finally { if (editScopeRef.current === scope) { historyBusyRef.current = false; setHistoryBusy(false); } }
  };

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const awayFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight > 96;
    setShowJumpToBottom(awayFromBottom);
    if (!awayFromBottom) markLatestReadIfAtBottom();
  };

  const jumpToBottom = async () => {
    if (hasNewer || unreadOutsidePage) {
      await loadMessages(undefined, false, undefined, false, true);
      return;
    }
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
      setShowJumpToBottom(false);
      markLatestReadIfAtBottom();
    }
  };

  const groupedMessages = useMemo(() => {
    const groups: Array<{ day: string; items: InternalChatMessage[] }> = [];
    messages.forEach((message) => {
      const day = localChatDayKey(message.createdAt);
      const group = groups.at(-1);
      if (!group || group.day !== day) groups.push({ day, items: [message] });
      else group.items.push(message);
    });
    return groups;
  }, [messages]);

  const markPendingDraftChanged = () => {
    const pending = pendingSendRef.current?.threadId === thread.id
      ? pendingSendRef.current : readPendingChatSend(currentUserId, thread.id);
    if (!pending || pending.draftChanged) return;
    const changed = { ...pending, draftChanged: true };
    pendingSendRef.current = { ...changed, threadId: thread.id };
    savePendingChatSend(currentUserId, thread.id, changed);
  };

  const retryDraftRead = () => {
    const saved = readChatDraft(currentUserId, thread.id);
    if (saved === null) return;
    if (saved && text && saved !== text) {
      setDraftConflict(saved);
      return;
    }
    const pending = readPendingChatSend(currentUserId, thread.id);
    setRestoredReplyId(pending?.text === (text || saved) ? pending.replyToId : null);
    setText(text || saved);
    setDraftConflict(null);
    setDraftReadFailed(false);
  };

  const insertMarkup = (left: string, right = left) => {
    const element = textareaRef.current;
    if (!element) return;
    if (editing) editRevisionRef.current += 1;
    else markPendingDraftChanged();
    const start = element.selectionStart;
    const end = element.selectionEnd;
    setText((value) => {
      const next = `${value.slice(0, start)}${left}${value.slice(start, end)}${right}${value.slice(end)}`;
      if (!editing && !draftReadFailed) saveChatDraft(currentUserId, thread.id, next);
      return next;
    });
    window.setTimeout(() => element.focus(), 0);
  };

  const insertListMarker = (marker: string) => {
    const element = textareaRef.current;
    if (!element) return;
    if (editing) editRevisionRef.current += 1;
    else markPendingDraftChanged();
    const cursor = element.selectionStart;
    const lineStart = cursor > 0 ? text.lastIndexOf('\n', cursor - 1) + 1 : 0;
    setText((value) => {
      const next = `${value.slice(0, lineStart)}${marker}${value.slice(lineStart)}`;
      if (!editing && !draftReadFailed) saveChatDraft(currentUserId, thread.id, next);
      return next;
    });
    window.setTimeout(() => {
      element.focus();
      element.setSelectionRange(cursor + marker.length, cursor + marker.length);
    }, 0);
  };

  const insertMention = (person: InternalChatPerson) => {
    if (editing) editRevisionRef.current += 1;
    else markPendingDraftChanged();
    setText((value) => `${value}${value && !value.endsWith(' ') ? ' ' : ''}@[${person.id}] `);
    textareaRef.current?.focus();
  };

  const submit = async () => {
    if (editInFlightRef.current) return;
    if (editing) {
      if (historyState?.hiddenThroughMessageId !== null && historyState?.hiddenThroughMessageId !== undefined
          && editing.id <= historyState.hiddenThroughMessageId) {
        toast.error('Сообщение скрыто. Восстановите историю, чтобы сохранить редактирование.');
        return;
      }
      const scope = editScopeRef.current;
      if (!text.trim() || sending || !scope) return;
      const revision = editRevisionRef.current;
      editInFlightRef.current = true;
      setSending(true);
      try {
        const updated = await internalChatApi.editMessage(editing.id, text);
        if (editScopeRef.current !== scope) return;
        setMessages((current) => current.map((item) => item.id === updated.id ? updated : item));
        if (editRevisionRef.current === revision) {
          setEditing(null);
          setText(draftBeforeEditRef.current);
        }
      } catch (error) {
        if (editScopeRef.current === scope) toast.error(errorMessage(error));
      } finally {
        editInFlightRef.current = false;
        if (editScopeRef.current === scope) setSending(false);
      }
      return;
    }
    const scope = editScopeRef.current;
    if (sending || !scope || (!text.trim() && files.length === 0)) return;
    setSending(true);
    const request = new AbortController();
    let clientRequestId: string | null = null;
    try {
      const replyToId = replyTo?.id ?? restoredReplyId;
      const pending = pendingSendRef.current?.threadId === thread.id
        ? pendingSendRef.current : readPendingChatSend(currentUserId, thread.id);
      const sameAttempt = pending?.text === text && pending.replyToId === replyToId
        && pending.files.length === files.length && pending.files.every((file, index) => file.name === files[index].name
          && file.size === files[index].size && (pending.managed || file.lastModified === files[index].lastModified));
      clientRequestId = sameAttempt ? pending.id : createClientRequestId();
      const nextPending = { id: clientRequestId, text, replyToId, managed: sameAttempt ? pending.managed : undefined,
        files: files.map((file) => ({ name: file.name, size: file.size, lastModified: file.lastModified })) };
      pendingSendRef.current = { threadId: thread.id, ...nextPending };
      savePendingChatSend(currentUserId, thread.id, nextPending);
      const attachmentBytes = files.reduce((total, file) => total + file.size, 0);
      const timeoutMs = files.length
        ? chatAttachmentSendBaseTimeoutMs + Math.ceil(attachmentBytes * 1000 / chatAttachmentSendBytesPerSecond)
        : chatTextSendTimeoutMs;
      const response = await awaitAbortableRequest(
        request,
        signal => internalChatApi.sendMessage(thread.id, text, files, replyToId, [], nextPending.id, signal),
        timeoutMs,
        'Сервер долго не отвечает. Чат проверяет состояние отправки.',
      );
      let created: InternalChatMessage;
      if ('status' in response) {
        if (response.clientRequestId.toLowerCase() !== clientRequestId.toLowerCase()) throw new Error('Не удалось подтвердить идентификатор отправки. Обновите её состояние.');
        if (response.status === 'published' && response.message) created = response.message;
        else {
          const stored = readPendingChatSend(currentUserId, thread.id);
          const draftChanged = pendingSendRef.current?.id === clientRequestId && pendingSendRef.current.draftChanged
            || stored?.id === clientRequestId && stored.draftChanged;
          const durablePending = { ...nextPending, managed: true, ...(draftChanged ? { draftChanged: true } : {}) };
          const stillOpen = editScopeRef.current === scope;
          if (stored?.id === clientRequestId || (stillOpen && !stored)) savePendingChatSend(currentUserId, thread.id, durablePending);
          if (stillOpen) {
            pendingSendRef.current = { threadId: thread.id, ...durablePending };
            setManagedSendState(response);
          }
          return;
        }
      } else created = response;
      const storedPending = readPendingChatSend(currentUserId, thread.id);
      const draftChanged = pendingSendRef.current?.id === clientRequestId && pendingSendRef.current.draftChanged === true
        || storedPending?.id === clientRequestId && storedPending.draftChanged === true;
      if (pendingSendRef.current?.id === clientRequestId && pendingSendRef.current.threadId === thread.id) pendingSendRef.current = null;
      if (readPendingChatSend(currentUserId, thread.id)?.id === clientRequestId) savePendingChatSend(currentUserId, thread.id, null);
      if (editScopeRef.current !== scope) return;
      setManagedSendState((current) => current?.clientRequestId === clientRequestId ? null : current);
      if (hasNewer) {
        toast.success('Сообщение отправлено. Оно появится при переходе к новым сообщениям.');
      } else {
        scrollIntentRef.current = { mode: 'bottom', height: 0, top: 0 };
        setMessages((current) => mergeChatMessages(current, [created]));
      }
      if (!draftChanged && !editingRef.current) setText((current) => current === text ? '' : current);
      setFiles((current) => current.length === files.length && current.every((file, index) => file === files[index]) ? [] : current);
      setReplyTo((current) => (current?.id ?? null) === replyToId ? null : current);
      setRestoredReplyId((current) => current === replyToId ? null : current);
      onThreadChanged?.();
    } catch (error) {
      if (editScopeRef.current !== scope) return;
      toast.error(errorMessage(error));
      // Text sends may be visible in history without a managed receipt.
      if (request.signal.aborted && !files.length) void loadMessages();
      if (clientRequestId && readPendingChatSend(currentUserId, thread.id)?.id === clientRequestId) {
        setInitialSendKey(clientRequestId);
        setSendStatusRevision((current) => current + 1);
      }
    }
    finally { if (editScopeRef.current === scope) setSending(false); }
  };

  const refreshMessage = async () => {
    await refreshLatestMessages();
    onThreadChanged?.();
  };

  const confirmManagedSend = (key: string) => {
    const pending = readPendingChatSend(currentUserId, thread.id);
    if (pending?.id.toLowerCase() !== key.toLowerCase()) return;
    const inMemoryChanged = pendingSendRef.current?.id.toLowerCase() === key.toLowerCase() && pendingSendRef.current.draftChanged;
    const confirmed = { ...pending, managed: true, ...(inMemoryChanged ? { draftChanged: true } : {}) };
    savePendingChatSend(currentUserId, thread.id, confirmed);
    if (!pendingSendRef.current || (pendingSendRef.current.threadId === thread.id
      && pendingSendRef.current.id.toLowerCase() === key.toLowerCase())) {
      pendingSendRef.current = { threadId: thread.id, ...confirmed };
    }
  };

  const acknowledgeRecoveredSend = (key: string) => {
    const pending = readPendingChatSend(currentUserId, thread.id);
    if (pending?.id.toLowerCase() === key.toLowerCase()) {
      const changedInMemory = pendingSendRef.current?.id.toLowerCase() === key.toLowerCase() && pendingSendRef.current.draftChanged;
      if (!editing && !pending.draftChanged && !changedInMemory) setText((current) => current === pending.text ? '' : current);
      setFiles((current) => current.length === pending.files.length && current.every((file, index) =>
        file.name === pending.files[index].name && file.size === pending.files[index].size
        && file.lastModified === pending.files[index].lastModified) ? [] : current);
      setReplyTo((current) => (current?.id ?? null) === pending.replyToId ? null : current);
      setRestoredReplyId((current) => current === pending.replyToId ? null : current);
      savePendingChatSend(currentUserId, thread.id, null);
    }
    if (pendingSendRef.current?.id.toLowerCase() === key.toLowerCase()) pendingSendRef.current = null;
    setManagedSendState((current) => current?.clientRequestId.toLowerCase() === key.toLowerCase() ? null : current);
    void refreshMessage();
  };

  const setMode = async (mode: InternalChatNotificationMode) => {
    try {
      await internalChatApi.setNotificationMode(thread.id, mode);
      thread.notificationMode = mode;
      onThreadChanged?.();
    } catch (error) { toast.error(errorMessage(error)); }
  };

  const submitTask = async () => {
    const scope = editScopeRef.current;
    if (!scope || !taskSource || !taskTitle.trim() || !taskDueAt) return;
    setTaskSaving(true);
    try {
      const created = await internalChatApi.createTask(taskSource.id, {
        title: taskTitle.trim(),
        description: taskDescription.trim(),
        dueAt: new Date(taskDueAt).toISOString(),
        assigneeUserId: taskAssigneeId ? Number(taskAssigneeId) : null,
      });
      if (editScopeRef.current !== scope) return;
      setMessages((current) => mergeChatMessages(current, [created]));
      setTaskSource(null);
      setTaskTitle('');
      setTaskDescription('');
      setTaskDueAt('');
      setTaskAssigneeId('');
      toast.success('Задача создана и связана с сообщением.');
    } catch (error) { if (editScopeRef.current === scope) toast.error(errorMessage(error)); }
    finally { setTaskSaving(false); }
  };

  const saveMembers = async () => {
    setMembersSaving(true);
    try {
      if (thread.kind === 'task') await internalChatApi.updateTaskGuests(thread.id, memberUserIds.filter((id) => (thread.guestUserIds ?? []).includes(id) || !(thread.memberUserIds ?? []).includes(id)));
      else await internalChatApi.updateMembers(thread.id, memberUserIds);
      setMembersOpen(false);
      onThreadChanged?.();
      onMembershipChanged?.();
      toast.success('Участники чата обновлены.');
    } catch (error) { toast.error(errorMessage(error)); }
    finally { setMembersSaving(false); }
  };

  if (historyAccessDenied) return (
    <section className="min-w-0 flex-1 p-3">
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
        Доступ к чату закрыт.
        <button type="button" disabled={loading} onClick={() => void loadMessages()} className="font-semibold underline disabled:opacity-50">Проверить доступ</button>
        {messagePageError ? <span>{messagePageError.text}</span> : null}
        {onBack ? <button type="button" onClick={onBack} className="font-semibold underline lg:hidden">К списку чатов</button> : null}
      </div>
    </section>
  );

  return (
    <section className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-white ${compact ? 'rounded-xl border border-slate-200' : ''}`}>
      <header className="flex items-center gap-2 border-b border-slate-200 px-3 py-2.5">
        {onBack ? <button type="button" onClick={onBack} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" aria-label="К списку чатов"><ArrowLeft className="h-4 w-4" /></button> : null}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1 text-sm font-semibold text-slate-900"><span className="truncate">{thread.name}</span>{thread.kind === 'task' && thread.taskJournalItemId && onOpenTask ? <button type="button" onClick={() => onOpenTask(thread.taskJournalItemId!)} className="shrink-0 rounded p-1 text-blue-600 hover:bg-blue-50" aria-label="Открыть задачу" title="Открыть карточку задачи"><ExternalLink className="h-3.5 w-3.5" /></button> : null}</div>
          <div className="truncate text-xs text-slate-500">{thread.kind === 'task' ? `Чат задачи${memberSummary ? ` · Участники: ${memberSummary}` : ''}` : thread.kind === 'direct' ? `Личный диалог${memberSummary ? ` с ${memberSummary}` : ''}` : `Командный канал${memberSummary ? ` · Участники: ${memberSummary}` : ''}`}</div>
        </div>
        <button type="button" onClick={() => {
          if (searchOpen) {
            setSearch('');
            setAppliedSearch('');
            setAuthorUserId('');
            setDateFrom('');
            setDateTo('');
            setMentionedMe(false);
          }
          setSearchOpen((value) => !value);
        }} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Поиск"><Search className="h-4 w-4" /></button>
        {(thread.kind === 'channel' || thread.kind === 'task') && thread.role === 'owner' ? <button type="button" onClick={() => { setMemberUserIds(thread.memberUserIds ?? []); setMembersOpen(true); }} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Участники чата" title="Участники чата"><Users className="h-4 w-4" /></button> : null}
        <button type="button" onClick={() => void prepareHistoryAction()} disabled={loading || historyBusy || sending
          || editing !== null && historyState?.hiddenThroughMessageId == null || historyPending !== null}
          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
          aria-label={historyState && historyState.hiddenThroughMessageId !== null ? 'Восстановить историю' : 'Скрыть историю у себя'}
          title={historyState && historyState.hiddenThroughMessageId !== null ? 'Восстановить историю' : 'Скрыть историю у себя'}><EyeOff className="h-4 w-4" /></button>
        <select value={thread.notificationMode} onChange={(event) => void setMode(event.target.value as InternalChatNotificationMode)} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-600" aria-label="Уведомления чата">
          <option value="all">Все уведомления</option>
          <option value="mentions">Только упоминания</option>
          <option value="muted">Отключены</option>
        </select>
      </header>

      {historyState && historyState.hiddenThroughMessageId !== null && !historyPending ? <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">История скрыта только у вас. Её можно восстановить.</div> : null}
      {editing && historyState?.hiddenThroughMessageId !== null && historyState?.hiddenThroughMessageId !== undefined
        && editing.id <= historyState.hiddenThroughMessageId ? <div role="status" className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-slate-700">Редактируемое сообщение скрыто. Текст сохранён; восстановите историю, чтобы продолжить редактирование.</div> : null}
      {historyPending ? <div role="status" className="space-y-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-slate-700">
        <p>{historyPending.attempted ? 'Не удалось подтвердить изменение. Повторите действие или проверьте состояние.'
          : historyPending.cutoff === null ? 'Восстановить скрытую историю для вас?' : 'Скрыть историю только у вас? Другие участники сохранят доступ, историю можно восстановить.'}</p>
        <div className="flex gap-2"><button type="button" disabled={historyBusy} onClick={() => void confirmHistoryAction()} className="rounded bg-blue-600 px-3 py-1.5 text-white disabled:opacity-50">{historyPending.attempted ? 'Повторить подтверждение' : historyPending.cutoff === null ? 'Восстановить' : 'Скрыть у меня'}</button>
          <button type="button" disabled={historyBusy} onClick={() => void cancelHistoryAction()} className="rounded border border-slate-300 px-3 py-1.5 disabled:opacity-50">{historyPending.attempted ? 'Проверить состояние' : 'Отмена'}</button></div>
      </div> : null}

      {searchOpen ? (
        <div className="grid gap-2 border-b border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_180px_145px_145px_auto_auto]">
          <input value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') setAppliedSearch(search.trim()); }} placeholder="Текст сообщения" className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm" />
          <select value={authorUserId} onChange={(event) => setAuthorUserId(event.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm">
            <option value="">Все авторы</option>
            {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
          <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm" aria-label="Сообщения с даты" />
          <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm" aria-label="Сообщения по дату" />
          <label className="inline-flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={mentionedMe} onChange={(event) => setMentionedMe(event.target.checked)} />Упомянули меня</label>
          <button type="button" onClick={() => { if (appliedSearch === search.trim()) void loadMessages(); else setAppliedSearch(search.trim()); }} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">Найти</button>
        </div>
      ) : null}

      {messagePageError ? (
        <div role="alert" className="shrink-0 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {messagePageError.text}{' '}
          <button type="button" onClick={() => void loadMessages(...messagePageError.page)} className="font-semibold underline">Повторить загрузку сообщений</button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
      <div ref={messagesContainerRef} onScroll={handleMessagesScroll} aria-label="Сообщения чата" className={`h-full min-h-0 overflow-y-auto bg-slate-50/60 p-3 ${compact ? 'max-h-[420px]' : ''}`}>
        {unreadOutsidePage ? <button type="button" onClick={() => void loadMessages(undefined, false, lastReadMessageIdRef.current, true)} className="mx-auto mb-3 block rounded-full border border-blue-200 bg-blue-50 px-4 py-1.5 text-xs font-semibold text-blue-700">К первому непрочитанному</button> : null}
        {hasMore ? <button type="button" disabled={loadingEarlier} onClick={() => void loadMessages(messages[0]?.id, true)} className="mx-auto mb-3 block rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-600">{loadingEarlier ? 'Загрузка...' : 'Показать более ранние'}</button> : null}
        {loading ? <div className="flex h-full items-center justify-center text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Загружаем сообщения</div> : messages.length === 0 && !messagePageError ? <div className="flex h-full min-h-48 items-center justify-center text-sm text-slate-500">Сообщений пока нет. Начните обсуждение.</div> : groupedMessages.map((group) => (
          <div key={group.day}>
            <div className="sticky top-0 z-10 mx-auto my-3 w-fit rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-slate-500 shadow-sm ring-1 ring-slate-200">{formatDay(group.items[0].createdAt)}</div>
            <div className="space-y-2">
              {group.items.map((message) => {
                const mine = message.authorUserId === currentUserId;
                const deleted = Boolean(message.deletedAt);
                return (
                  <article key={message.id} data-message-id={message.id} className={`group flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div className={`relative max-w-[88%] rounded-2xl px-3 py-2 text-sm shadow-sm ${deleted ? 'border border-dashed border-slate-200 bg-white text-slate-400' : mine ? 'bg-blue-600 text-white' : message.kind === 'task-link' ? 'border border-emerald-200 bg-emerald-50 text-slate-700' : 'border border-slate-200 bg-white text-slate-700'}`}>
                      {message.isPinned ? <div className={`mb-1 flex items-center gap-1 text-[11px] font-semibold ${mine ? 'text-blue-100' : 'text-amber-700'}`}><Pin className="h-3 w-3" />Закреплено</div> : null}
                      {mine && message.noReplyReminderEnabled ? <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-blue-100" title="Первое напоминание через 24 часа, затем раз в сутки до ответа"><BellRing className="h-3 w-3" />Напомнить, если нет ответа</div> : null}
                      {!mine && !deleted ? <div className="mb-1 text-xs font-semibold text-slate-900">{message.authorName}</div> : null}
                      {message.replyToMessageId ? <div className={`mb-2 rounded-lg border-l-2 px-2 py-1 text-xs ${mine ? 'border-blue-200 bg-blue-500/40 text-blue-50' : 'border-slate-300 bg-slate-50 text-slate-500'}`} title="Ответ виден всем участникам этого чата"><strong>{message.replyAuthorName}</strong><div className="truncate">{message.replyPreview}</div></div> : null}
                      {deleted ? <span>Сообщение удалено</span> : <div className="whitespace-pre-wrap break-words">{renderFormattedText(message.text, peopleById, onOpenTask, setProfilePerson)}</div>}
                      {!deleted && message.attachments.length ? (
                        <div className="mt-2 space-y-1.5">
                          {message.attachments.map(attachment => (
                            <ChatAttachment key={attachment.id} attachment={attachment} mine={mine} onAccessDenied={hideUnavailableHistory} />
                          ))}
                        </div>
                      ) : null}
                      {message.createdTaskJournalItemId ? <button type="button" onClick={() => onOpenTask?.(message.createdTaskJournalItemId!)} className="mt-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Открыть задачу #{message.createdTaskJournalItemId}</button> : null}
                      {!deleted && message.reactions.length ? <div className="mt-2 flex flex-wrap gap-1">{message.reactions.map((reaction) => <button key={reaction.emoji} type="button" onClick={() => void internalChatApi.toggleReaction(message.id, reaction.emoji).then(refreshMessage).catch((error) => toast.error(errorMessage(error)))} className={`rounded-full px-2 py-0.5 text-xs ring-1 ${reaction.userIds.includes(currentUserId) ? 'bg-amber-100 text-amber-900 ring-amber-300' : 'bg-white text-slate-700 ring-slate-200'}`}>{reaction.emoji} {reaction.count}</button>)}</div> : null}
                      <div className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${mine && !deleted ? 'text-blue-100' : 'text-slate-400'}`} title={mine && message.readByUserIds?.length ? `Прочитали: ${message.readByUserIds.map((id) => peopleById.get(id)?.name || `Участник #${id}`).join(', ')}` : undefined}>{message.editedAt ? 'изменено · ' : ''}{formatMessageTime(message.createdAt)}{mine && (message.readByUserIds?.length ?? 0) > 0 ? ` · прочитано: ${message.readByUserIds.length}` : ''}</div>
                      {!deleted ? <button type="button" onClick={() => setActionsFor(actionsFor === message.id ? null : message.id)} className={`absolute -top-2 ${mine ? '-left-8' : '-right-8'} rounded-full bg-white p-1.5 text-slate-500 shadow ring-1 ring-slate-200`} aria-label="Действия"><MoreHorizontal className="h-4 w-4" /></button> : null}
                      {actionsFor === message.id ? <div className={`absolute top-7 z-20 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-xs text-slate-700 shadow-xl ${mine ? 'right-0 sm:right-full sm:mr-2' : 'left-0 sm:left-full sm:ml-2'}`}>
                        <button type="button" onClick={() => { setReplyTo(message); setRestoredReplyId(null); setActionsFor(null); textareaRef.current?.focus(); }} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50"><Reply className="h-3.5 w-3.5" />Ответить</button>
                        <div className="flex gap-1 border-y border-slate-100 px-2 py-2">{REACTIONS.map((emoji) => <button key={emoji} type="button" onClick={() => void internalChatApi.toggleReaction(message.id, emoji).then(refreshMessage)} className="rounded p-1 hover:bg-slate-100">{emoji}</button>)}</div>
                        <button type="button" onClick={() => void internalChatApi.setPinned(message.id, !message.isPinned).then(refreshMessage).catch((error) => toast.error(errorMessage(error)))} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50"><Pin className="h-3.5 w-3.5" />{message.isPinned ? 'Открепить' : 'Закрепить'}</button>
                        {mine && message.kind === 'user' ? <button type="button" onClick={() => { setActionsFor(null); void internalChatApi.setNoReplyReminder(message.id, !message.noReplyReminderEnabled).then((updated) => setMessages((current) => current.map((item) => item.id === updated.id ? updated : item))).catch((error) => toast.error(errorMessage(error))); }} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50" title="Первое напоминание через 24 часа, затем раз в сутки до ответа"><BellRing className="h-3.5 w-3.5" />{message.noReplyReminderEnabled ? 'Отключить напоминание' : 'Напомнить, если нет ответа'}</button> : null}
                        {canCreateTasks ? <button type="button" onClick={() => { setTaskSource(message); setTaskTitle(''); setTaskDescription(message.text.slice(0, 4000)); setActionsFor(null); }} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50"><FilePlus2 className="h-3.5 w-3.5" />Создать задачу</button> : null}
                        {mine && message.kind === 'user' ? <><button type="button" onClick={() => { editRevisionRef.current += 1; if (!editing) { markPendingDraftChanged(); draftBeforeEditRef.current = text; } setEditing(message); setText(message.text); setActionsFor(null); }} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50"><Pencil className="h-3.5 w-3.5" />Редактировать</button><button type="button" onClick={() => void internalChatApi.deleteMessage(message.id).then(refreshMessage).catch((error) => toast.error(errorMessage(error)))} className="flex w-full items-center gap-2 px-3 py-2 text-rose-600 hover:bg-rose-50"><Trash2 className="h-3.5 w-3.5" />Удалить</button></> : null}
                      </div> : null}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        ))}
        {hasNewer ? <button type="button" disabled={loadingNewer} onClick={() => void loadMessages(undefined, false, messages.at(-1)?.id)} className="mx-auto mt-3 block rounded-full border border-blue-200 bg-white px-4 py-1.5 text-xs font-semibold text-blue-700">{loadingNewer ? 'Загрузка...' : 'Показать более новые'}</button> : null}
      </div>
      {showJumpToBottom || hasNewer ? <button type="button" onClick={() => void jumpToBottom()} className="absolute bottom-3 right-5 rounded-full border border-slate-200 bg-white p-2 text-blue-700 shadow-md" aria-label="К последним сообщениям" title="К последним сообщениям"><ArrowDown className="h-4 w-4" /></button> : null}
      </div>

      <footer className="border-t border-slate-200 bg-white p-3">
        {replyTo || restoredReplyId || editing ? <div className="mb-2 flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600"><Reply className="h-3.5 w-3.5" /><span className="min-w-0 flex-1 truncate">{editing ? 'Редактирование сообщения' : replyTo ? `Ответ на сообщение ${replyTo.authorName} (виден всем участникам чата): ${replyTo.text}` : `Ответ на сообщение №${restoredReplyId} · сохранённый черновик`}</span><button type="button" onClick={() => { setReplyTo(null); setRestoredReplyId(null); if (editing) { editRevisionRef.current += 1; setEditing(null); setText(draftBeforeEditRef.current); } }} aria-label="Отменить ответ или редактирование"><X className="h-4 w-4" /></button></div> : null}
        {files.length ? <div className="mb-2 flex flex-wrap gap-1.5">{files.map((file, index) => <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-700"><Paperclip className="h-3 w-3" />{file.name}<button type="button" onClick={() => setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X className="h-3 w-3" /></button></span>)}</div> : null}
        <div className="mb-1 flex flex-wrap items-center gap-1 text-xs text-slate-500">
          <div className="w-full"><PendingChatSends threadId={thread.id} actorId={currentUserId} initialKey={initialSendKey}
            statusRevision={sendStatusRevision} incoming={managedSendState} onPublished={acknowledgeRecoveredSend} onObserved={confirmManagedSend} /></div>
          <button type="button" onClick={() => insertMarkup('**')} className="rounded px-2 py-1 font-bold hover:bg-slate-100" title="Жирный">B</button>
          <button type="button" onClick={() => insertMarkup('*')} className="rounded px-2 py-1 italic hover:bg-slate-100" title="Курсив">I</button>
          <button type="button" onClick={() => insertMarkup('`')} className="rounded px-2 py-1 font-mono hover:bg-slate-100" title="Код">&lt;/&gt;</button>
          <button type="button" onClick={() => insertListMarker('- ')} className="rounded px-2 py-1 hover:bg-slate-100" title="Маркированный список">• Список</button>
          <button type="button" onClick={() => insertListMarker('1. ')} className="rounded px-2 py-1 hover:bg-slate-100" title="Нумерованный список">1. Список</button>
          <details className="relative"><summary className="list-none rounded px-2 py-1 hover:bg-slate-100" title="Упоминание уведомит участника, но сообщение увидят все в этом чате">@</summary><div className="absolute bottom-8 left-0 z-30 max-h-48 w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl"><div className="px-2 py-1 text-[11px] text-slate-500">Сообщение увидят все участники чата</div>{people.filter((person) => thread.memberUserIds.includes(person.id)).map((person) => <button key={person.id} type="button" onClick={() => insertMention(person)} className="block w-full truncate rounded-lg px-2 py-2 text-left hover:bg-slate-50">{person.name}</button>)}</div></details>
        </div>
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2 focus-within:border-blue-300 focus-within:ring-2 focus-within:ring-blue-100">
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 10))} />
          <button type="button" onClick={() => fileInputRef.current?.click()} className="rounded-lg p-2 text-slate-500 hover:bg-white" title="Прикрепить файлы"><Paperclip className="h-4 w-4" /></button>
          <textarea ref={textareaRef} value={text} onChange={(event) => { if (editing) editRevisionRef.current += 1; else markPendingDraftChanged(); setText(event.target.value); if (!editing && !draftReadFailed) saveChatDraft(currentUserId, thread.id, event.target.value); }} onCompositionStart={() => { composingRef.current = true; }} onCompositionEnd={() => { composingRef.current = false; }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composingRef.current) { event.preventDefault(); void submit(); } }} rows={3} maxLength={8000} placeholder="Напишите сообщение…" className="max-h-48 min-h-20 min-w-0 flex-1 resize-y overflow-y-auto border-0 bg-transparent px-1 py-2 text-sm outline-none" />
          <button type="button" onClick={() => void submit()} disabled={sending || (!text.trim() && files.length === 0)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white disabled:bg-slate-300" aria-label="Отправить">{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</button>
        </div>
        {!editing && draftReadFailed
          ? <div role="alert" className="mt-1 text-xs text-amber-800">Не удалось прочитать сохранённый черновик. Текущий текст пока не сохраняется, чтобы не перезаписать прежний.{' '}
            {draftConflict !== null
              ? <div>Найден другой черновик:<pre className="my-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-amber-50 p-2 font-sans">{draftConflict}</pre><div className="flex flex-wrap gap-x-3 gap-y-1"><button type="button" onClick={() => { const pending = readPendingChatSend(currentUserId, thread.id); setRestoredReplyId(pending?.text === draftConflict ? pending.replyToId : null); setText(draftConflict); setDraftConflict(null); setDraftReadFailed(false); }} className="font-semibold underline">Заменить текущий текст сохранённым</button><button type="button" onClick={() => { setRestoredReplyId(null); setDraftConflict(null); setDraftReadFailed(false); }} className="font-semibold underline">Заменить сохранённый текущим</button></div></div>
              : <button type="button" onClick={retryDraftRead} className="font-semibold underline">Повторить чтение</button>}</div>
          : !editing && draftSaveFailed
          ? <p role="alert" className="mt-1 text-xs text-amber-800">{text
            ? 'Не удалось сохранить черновик в этой вкладке. При переходе или перезагрузке текст может потеряться.'
            : 'Не удалось очистить сохранённый черновик. Предыдущий текст может снова появиться при открытии чата.'}{' '}
            <button type="button" onClick={() => setDraftSaveFailed(!saveChatDraft(currentUserId, thread.id, text))} className="font-semibold underline">{text ? 'Повторить сохранение' : 'Повторить очистку'}</button></p>
          : text && !editing ? <p className="mt-1 text-[11px] text-slate-500">Черновик сохранён в этой вкладке до её закрытия.</p> : null}
      </footer>

      {profilePerson ? (
        <div role="dialog" aria-modal="true" aria-label={`Профиль: ${profilePerson.name}`} className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4" onClick={() => setProfilePerson(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {restoredPhotoUrl(profilePerson.photoUrl) ? <img src={restoredPhotoUrl(profilePerson.photoUrl)} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" /> : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700"><UserRound className="h-5 w-5" /></span>}
                <div className="min-w-0"><h2 className="truncate font-semibold text-slate-900">{profilePerson.name}</h2><p className="text-xs text-slate-500">Участник чата</p></div>
              </div>
              <button type="button" onClick={() => setProfilePerson(null)} aria-label="Закрыть профиль" className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            <a href={`mailto:${profilePerson.email}`} className="mt-4 block break-all text-sm text-blue-700 hover:underline">{profilePerson.email}</a>
          </div>
        </div>
      ) : null}
      {taskSource ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-md rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Задача из сообщения</h2><button type="button" onClick={() => setTaskSource(null)}><X className="h-5 w-5" /></button></div><label className="mt-4 block text-xs font-semibold text-slate-600">Название<input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} maxLength={500} placeholder="Кратко назовите задачу" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Описание<textarea value={taskDescription} onChange={(event) => setTaskDescription(event.target.value)} maxLength={4000} rows={3} className="mt-1 max-h-36 w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Срок<input type="datetime-local" value={taskDueAt} onChange={(event) => setTaskDueAt(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Исполнитель<select value={taskAssigneeId} onChange={(event) => setTaskAssigneeId(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm"><option value="">Не назначен</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><button type="button" onClick={() => void submitTask()} disabled={taskSaving || !taskTitle.trim() || !taskDueAt} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{taskSaving ? 'Создаём...' : 'Создать задачу'}</button></div></div> : null}
      {membersOpen ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-md rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Участники чата</h2><button type="button" onClick={() => setMembersOpen(false)}><X className="h-5 w-5" /></button></div>{thread.kind === 'task' ? <p className="mt-2 text-xs text-slate-600">Участники задачи отмечены автоматически. Приглашённый сотрудник получает доступ только к переписке и файлам этого чата. Снятие отметки сразу закрывает ему доступ.</p> : null}<div className="mt-3 max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2">{people.map((person) => { const selected = memberUserIds.includes(person.id); const owner = person.id === currentUserId; const automatic = thread.kind === 'task' && selected && !thread.guestUserIds?.includes(person.id); return <label key={person.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50"><input type="checkbox" checked={selected} disabled={owner || automatic} onChange={() => setMemberUserIds((current) => selected ? current.filter((id) => id !== person.id) : [...current, person.id])} /><span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-800">{person.name}{owner ? ' · постановщик' : automatic ? ' · участник задачи' : selected && thread.kind === 'task' ? ' · приглашён в чат' : ''}</span><span className="block truncate text-xs text-slate-500">{person.email}</span></span></label>; })}</div><button type="button" disabled={membersSaving} onClick={() => void saveMembers()} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{membersSaving ? 'Сохраняем...' : 'Сохранить участников'}</button></div></div> : null}
    </section>
  );
}

export function InternalMessenger({ onOpenTask, initialThreadId }: { onOpenTask?: (taskId: number) => void; initialThreadId?: number }) {
  const { user } = useAuth();
  const toast = useToast();
  const [threads, setThreads] = useState<InternalChatThread[]>([]);
  const [people, setPeople] = useState<InternalChatPerson[]>([]);
  const [activeId, setActiveId] = useState<number | null>(() => {
    if (initialThreadId) return initialThreadId;
    const value = new URLSearchParams(window.location.search).get('thread');
    return value ? Number(value) || null : null;
  });
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<'channel' | 'direct'>('channel');
  const [channelName, setChannelName] = useState('');
  const [selectedPeople, setSelectedPeople] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('');
  const [scope, setScope] = useState<'all' | 'task' | 'channel' | 'direct' | 'archive'>('all');
  const [threadActionsFor, setThreadActionsFor] = useState<number | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(320);
  const [resizing, setResizing] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextThreads, nextPeople] = await Promise.all([internalChatApi.getThreads(), internalChatApi.getPeople()]);
      setThreads(nextThreads);
      setPeople(nextPeople);
      setActiveId((current) => current && nextThreads.some((thread) => thread.id === current)
        ? current : initialThreadId ? null : nextThreads[0]?.id ?? null);
    } catch (error) { toast.error(errorMessage(error)); }
    finally { setLoading(false); }
  }, [initialThreadId, toast]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const refreshUnread = (event: Event) => {
      if ((event as CustomEvent<UserNotificationsChangedDetail>).detail?.reason === 'chat-register-read') void load();
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refreshUnread);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, refreshUnread);
  }, [load]);
  useEffect(() => {
    const connection = createNotificationsHubConnection();
    connection.on(REALTIME_TASK_JOURNAL_CHANGED_EVENT, () => { void load(); });
    connection.on(REALTIME_USER_NOTIFICATION_CREATED_EVENT, () => undefined);
    void connection.start().catch(() => undefined);
    return () => { void stopNotificationsHubConnection(connection); };
  }, [load]);
  const active = threads.find((thread) => thread.id === activeId) ?? null;
  const filtered = threads.filter((thread) =>
    (scope === 'archive' ? thread.isArchived : !thread.isArchived && (scope === 'all' || thread.kind === scope))
    && thread.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const scopes = [
    { key: 'all', label: 'Все' }, { key: 'task', label: 'Задачи' },
    { key: 'direct', label: 'Личные' }, { key: 'channel', label: 'Команды' },
    { key: 'archive', label: 'Архив' },
  ] as const;

  const changePersonalState = async (threadId: number, state: 'visible' | 'hidden' | 'archived') => {
    try {
      await internalChatApi.setPersonalState(threadId, state);
      setThreadActionsFor(null);
      if (state === 'hidden') setActiveId(null);
      emitUserNotificationsChanged({ source: 'inbox', reason: 'chat-visibility' });
      await load();
    } catch (error) { toast.error(errorMessage(error)); }
  };

  const create = async () => {
    setCreating(true);
    try {
      const thread = createKind === 'channel'
        ? await internalChatApi.createChannel(channelName, selectedPeople)
        : await internalChatApi.openDirect(selectedPeople[0]);
      setCreateOpen(false);
      setChannelName('');
      setSelectedPeople([]);
      await load();
      setActiveId(thread.id);
    } catch (error) { toast.error(errorMessage(error)); }
    finally { setCreating(false); }
  };

  if (!user) return null;
  return (
    <div ref={containerRef} className="flex h-[calc(100vh-5.5rem)] min-h-[520px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" style={{ '--messenger-sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
      <aside className={`${active ? 'hidden lg:flex' : 'flex'} w-full shrink-0 flex-col border-r border-slate-200 lg:w-[var(--messenger-sidebar-width)]`}>
        <div className="flex items-center justify-between border-b border-slate-200 p-3"><div><h1 className="font-semibold text-slate-900">Мессенджер</h1><p className="text-xs text-slate-500">Задачи, команды и личные диалоги</p></div><button type="button" onClick={() => setCreateOpen(true)} className="rounded-lg bg-blue-600 p-2 text-white" aria-label="Новый чат"><Plus className="h-4 w-4" /></button></div>
        <div className="p-3"><div className="flex items-center gap-2 rounded-lg border border-slate-200 px-2"><Search className="h-4 w-4 text-slate-400" /><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Найти чат" className="h-9 min-w-0 flex-1 border-0 text-sm outline-none" /></div></div>
        <nav className="flex gap-1 overflow-x-auto border-b border-slate-100 px-2 pb-2" aria-label="Разделы чатов">{scopes.map((item) => { const unread = threads.filter((thread) => item.key === 'archive' ? thread.isArchived : !thread.isArchived && (item.key === 'all' || thread.kind === item.key)).reduce((total, thread) => total + thread.unreadCount, 0); return <button key={item.key} type="button" onClick={() => setScope(item.key)} className={`relative shrink-0 rounded-lg px-2 py-1 text-xs ${scope === item.key ? 'bg-blue-50 font-semibold text-blue-700' : 'text-slate-600 hover:bg-slate-50'}`}>{item.label}{unread > 0 ? <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-rose-500" aria-label={`${unread} непрочитанных`} /> : null}</button>; })}</nav>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">{loading ? <div className="p-3 text-sm text-slate-500">Загрузка…</div> : filtered.length === 0 ? <div className="p-3 text-sm text-slate-500">Чатов здесь пока нет.</div> : filtered.map((thread) => { const Icon = threadIcon(thread.kind); return <div key={thread.id} className={`relative mb-1 flex items-center rounded-xl ${activeId === thread.id ? 'bg-blue-50' : 'hover:bg-slate-50'}`}><button type="button" onClick={() => setActiveId(thread.id)} className="flex min-w-0 flex-1 items-center gap-2 p-2 text-left"><span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${thread.kind === 'task' ? 'bg-emerald-100 text-emerald-700' : thread.kind === 'direct' ? 'bg-violet-100 text-violet-700' : 'bg-blue-100 text-blue-700'}`}><Icon className="h-4 w-4" /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{thread.name}</span><span className="block truncate text-xs text-slate-500">{thread.lastMessagePreview || 'Нет сообщений'}</span></span>{thread.unreadCount > 0 ? <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">{thread.unreadCount}</span> : null}</button><button type="button" onClick={() => setThreadActionsFor(threadActionsFor === thread.id ? null : thread.id)} className="shrink-0 rounded-lg p-1.5 text-slate-500 hover:bg-white" aria-label={`Действия с чатом ${thread.name}`}><MoreHorizontal className="h-4 w-4" /></button>{threadActionsFor === thread.id ? <div className="absolute right-1 top-10 z-30 w-40 rounded-lg border border-slate-200 bg-white p-1 text-xs shadow-lg">{thread.isArchived ? <button type="button" onClick={() => void changePersonalState(thread.id, 'visible')} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-slate-50"><Archive className="h-3.5 w-3.5" />Вернуть из архива</button> : <><button type="button" onClick={() => void changePersonalState(thread.id, 'hidden')} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-slate-50"><EyeOff className="h-3.5 w-3.5" />Скрыть у себя</button><button type="button" onClick={() => void changePersonalState(thread.id, 'archived')} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-slate-50"><Archive className="h-3.5 w-3.5" />В архив</button></>}</div> : null}</div>; })}</div>
      </aside>
      <div role="separator" aria-label="Изменить ширину списка чатов" aria-orientation="vertical" tabIndex={0} className={`hidden w-1.5 shrink-0 cursor-col-resize bg-slate-100 hover:bg-blue-300 lg:block ${resizing ? 'bg-blue-300' : ''}`} onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setResizing(true); }} onPointerMove={(event) => { if (resizing && containerRef.current) setSidebarWidth(Math.min(560, Math.max(240, event.clientX - containerRef.current.getBoundingClientRect().left))); }} onPointerUp={(event) => { setResizing(false); event.currentTarget.releasePointerCapture(event.pointerId); }} onKeyDown={(event) => { if (event.key === 'ArrowLeft') setSidebarWidth((current) => Math.max(240, current - 20)); if (event.key === 'ArrowRight') setSidebarWidth((current) => Math.min(560, current + 20)); }} />
      {active ? <ChatConversation key={`${user.id}:${active.id}`} thread={active} people={people} currentUserId={user.id} onBack={() => setActiveId(null)} onThreadChanged={load} onOpenTask={onOpenTask} /> : <div className="hidden flex-1 items-center justify-center text-sm text-slate-500 lg:flex"><MessageCircle className="mr-2 h-5 w-5" />Выберите чат или создайте новый</div>}
      {createOpen ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-lg rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Новый чат</h2><button type="button" onClick={() => setCreateOpen(false)}><X className="h-5 w-5" /></button></div><div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={() => { setCreateKind('channel'); setSelectedPeople([]); }} className={`rounded-xl border p-3 text-sm font-semibold ${createKind === 'channel' ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200'}`}><Users className="mx-auto mb-1 h-5 w-5" />Командный канал</button><button type="button" onClick={() => { setCreateKind('direct'); setSelectedPeople([]); }} className={`rounded-xl border p-3 text-sm font-semibold ${createKind === 'direct' ? 'border-violet-300 bg-violet-50 text-violet-700' : 'border-slate-200'}`}><UserRound className="mx-auto mb-1 h-5 w-5" />Личный диалог</button></div>{createKind === 'channel' ? <input value={channelName} onChange={(event) => setChannelName(event.target.value)} placeholder="Название канала" maxLength={200} className="mt-3 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /> : null}<div className="mt-3 max-h-64 overflow-y-auto rounded-xl border border-slate-200 p-2">{people.filter((person) => person.id !== user.id).map((person) => { const selected = selectedPeople.includes(person.id); return <label key={person.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50"><input type={createKind === 'direct' ? 'radio' : 'checkbox'} checked={selected} onChange={() => setSelectedPeople((current) => createKind === 'direct' ? [person.id] : selected ? current.filter((id) => id !== person.id) : [...current, person.id])} /><span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-800">{person.name}</span><span className="block truncate text-xs text-slate-500">{person.email}</span></span></label>; })}</div><button type="button" onClick={() => void create()} disabled={creating || selectedPeople.length === 0 || (createKind === 'channel' && !channelName.trim())} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{creating ? 'Создаём...' : 'Открыть чат'}</button></div></div> : null}
    </div>
  );
}

export function TaskChatPanel({ taskId, onOpenTask }: { taskId: number; onOpenTask?: (taskId: number) => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const [thread, setThread] = useState<InternalChatThread | null>(null);
  const [people, setPeople] = useState<InternalChatPerson[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all([internalChatApi.openTask(taskId), internalChatApi.getPeople()])
      .then(([nextThread, nextPeople]) => { if (!cancelled) { setThread(nextThread); setPeople(nextPeople); } })
      .catch((reason) => { const message = errorMessage(reason); if (!cancelled) setError(message); toast.error(message); });
    return () => { cancelled = true; };
  }, [taskId, toast]);
  if (!user) return null;
  if (error) return <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>;
  if (!thread) return <div className="flex items-center justify-center p-5 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Открываем чат задачи</div>;
  return <ChatConversation key={`${user.id}:${thread.id}`} thread={thread} people={people} currentUserId={user.id} compact onOpenTask={onOpenTask} onMembershipChanged={() => { void internalChatApi.openTask(taskId).then(setThread).catch((reason) => toast.error(errorMessage(reason))); }} />;
}
