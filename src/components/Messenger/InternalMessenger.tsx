import { AuthSessionChangedError } from '../../services/authService';
import { ApiHttpFailure } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { restoredPhotoUrl } from '../../services/restoredRealtime';
import { ChatMessageText } from './ChatMessageText';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  ArrowLeft,
  ArrowDown,
  BellRing,
  Download,
  ExternalLink,
  EyeOff,
  FilePlus2,
  Info,
  Loader2,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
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
import { MessengerThreadList } from './MessengerThreadList';
import { PersonAvatar, ThreadAvatar } from './ChatAvatars';
import { ChatDetails, NotificationSelect } from './ChatDetails';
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

const chatMessageLimit = 8000;
type ChatDraft = { text: string; replyToId: number | null };

type ChatPosition = { id: number; offset: number; revision: number };

function readChatPosition(key: string): ChatPosition | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value && Number.isSafeInteger(value.id) && value.id > 0 &&
        Number.isSafeInteger(value.revision) && value.revision >= 0 && Number.isFinite(value.offset)) return value;
  } catch { /* A blocked or invalid storage entry must not prevent opening the chat. */ }
  return null;
}

function saveChatPosition(key: string, position: ChatPosition | null) {
  try {
    if (position) sessionStorage.setItem(key, JSON.stringify(position));
    else sessionStorage.removeItem(key);
  } catch { /* Reading history also works without session storage. */ }
}

function readChatDraft(userId: number, threadId: number): ChatDraft | null {
  try {
    const key = chatDraftKey(userId, threadId);
    const text = sessionStorage.getItem(key)?.slice(0, chatMessageLimit) ?? '';
    const stored = text && sessionStorage.getItem(key + '.reply');
    let target = Number(stored);
    if (stored?.startsWith('{')) {
      try {
        const reply = JSON.parse(stored);
        if (reply?.text === text && Number.isSafeInteger(reply.id)) target = reply.id;
      } catch { /* Keep the draft text when old metadata cannot be read. */ }
    }
    if (target && Number.isSafeInteger(target) && target > 0 && target <= 2147483647) return { text, replyToId: target };
    // Older drafts recorded their reply only when sending was attempted.
    const pending = readPendingChatSend(userId, threadId);
    return { text, replyToId: pending?.text === text && !pending.draftChanged ? pending.replyToId : null };
  } catch { return null; }
}

function saveChatDraft(userId: number, threadId: number, text: string, replyToId: number | null) {
  try {
    const key = chatDraftKey(userId, threadId);
    // Keep the plain-text key readable by older clients. Bind the reply to this
    // draft without storing the quoted message or its author's details.
    const replyKey = `${key}.reply`;
    const previousReply = sessionStorage.getItem(replyKey);
    const nextReply = text && replyToId ? JSON.stringify({ text, id: replyToId }) : null;
    if (previousReply !== null && previousReply !== nextReply) sessionStorage.removeItem(replyKey);
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
    if (nextReply !== null && previousReply !== nextReply) sessionStorage.setItem(replyKey, nextReply);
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
          : `flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs disabled:opacity-60 ${mine ? 'bg-white text-blue-900' : 'bg-slate-100 text-slate-700'}`}>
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
  initialMessageId?: number;
  compact?: boolean;
  onBack?: () => void;
  onArchive?: () => void;
  onThreadChanged?: () => void;
  onMembershipChanged?: () => void;
  onOpenTask?: (taskId: number) => void;
}

type MessagePageRequest = {
  beforeId?: number;
  afterId?: number;
  replaceWithUnread?: boolean;
  forceBottom?: boolean;
  refresh?: boolean;
};

function ChatConversation({ thread, people, currentUserId, initialMessageId, compact = false, onBack, onArchive, onThreadChanged, onMembershipChanged, onOpenTask }: ConversationProps) {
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
  const chatLayout = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const detailsPanel = useRef<HTMLDivElement>(null);
  const [roomForDetails, setRoomForDetails] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(true);
  const [mobileDetails, setMobileDetails] = useState(false);
  const detailsVisible = !compact && (roomForDetails ? detailsExpanded : mobileDetails);
  const historyCovered = detailsVisible && !roomForDetails;

  // Use the available width, including changes to the resizable list and CRM navigation.
  useLayoutEffect(() => {
    const layout = chatLayout.current;
    if (!layout || compact || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const wide = layout.clientWidth >= 780;
      setRoomForDetails(wide);
      if (wide) setMobileDetails(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => observer.disconnect();
  }, [compact, historyAccessDenied]);

  useLayoutEffect(() => {
    if (historyCovered) detailsPanel.current?.focus();
  }, [historyCovered]);

  const closeDetails = () => {
    if (roomForDetails) setDetailsExpanded(false);
    else setMobileDetails(false);
    requestAnimationFrame(() => detailsButton.current?.focus());
  };

  const [hasMore, setHasMore] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [unreadOutsidePage, setUnreadOutsidePage] = useState(false);
  const [visibleLastMessage, setVisibleLastMessage] = useState<{ userId: number; threadId: number; messageId: number } | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [initialDraft] = useState(() => readChatDraft(currentUserId, thread.id));
  const [text, setText] = useState(initialDraft?.text ?? '');
  const [draftReadFailed, setDraftReadFailed] = useState(initialDraft === null);
  const [draftConflict, setDraftConflict] = useState<ChatDraft | null>(null);
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<InternalChatMessage | null>(null);
  const [draftReplyId, setDraftReplyId] = useState(initialDraft?.replyToId ?? null);
  const [editing, setEditing] = useState<InternalChatMessage | null>(null);
  const editingRef = useRef<InternalChatMessage | null>(null);
  const [actionsFor, setActionsFor] = useState<number | null>(null);
  const actionMenu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (actionsFor) actionMenu.current?.scrollIntoView?.({ block: 'nearest' });
  }, [actionsFor]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [authorUserId, setAuthorUserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [mentionedMe, setMentionedMe] = useState(false);
  const filter = useMemo(() => ({ appliedSearch, authorUserId, dateFrom, dateTo, mentionedMe }),
    [appliedSearch, authorUserId, dateFrom, dateTo, mentionedMe]);
  const activeFilter = useRef(filter);
  const visibleMessages = useRef(messages);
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
  const scrollIntentRef = useRef<{ mode: 'bottom' | 'preserve' | 'prepend' | 'unread' | 'message'; height: number; top: number; messageId?: number; offset?: number } | null>(null);
  const requestedMessage = useRef(initialMessageId);
  const [messageLocation, setMessageLocation] = useState<number | 'unavailable'>();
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
  const renderedHistory = useRef({ messages, historyState });
  useLayoutEffect(() => { renderedHistory.current = { messages, historyState }; }, [messages, historyState]);
  const [historyPending, setHistoryPending] = useState<{ cutoff: number | null; revision: number; attempted: boolean } | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyReloadSerial, setHistoryReloadSerial] = useState(0);
  const historyBusyRef = useRef(false);
  const historySyncRef = useRef(false);
  const positionKey = `payplanner.chatPosition.v1.${currentUserId}.${thread.id}`;
  const historyRevisionRef = useRef<number | null>(null);
  const [initialSendKey, setInitialSendKey] = useState(() => readPendingChatSend(currentUserId, thread.id)?.id ?? null);
  const [sendStatusRevision, setSendStatusRevision] = useState(0);
  const loadRequestId = useRef(0);
  const messagePageRequest = useRef<AbortController | null>(null);
  const historyAccessDeniedRef = useRef(false);
  const threadMemberIdsKey = `${(thread.memberUserIds ?? []).join(',')}|${(thread.guestUserIds ?? []).join(',')}`;
  const peopleById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const members = thread.memberUserIds ?? [];
  const otherMembers = members.filter(id => id !== currentUserId);
  const memberNames = otherMembers.slice(0, 3).map(id => peopleById.get(id)?.name || `Участник #${id}`).join(', ');
  const memberSummary = otherMembers.length > 3 ? `${memberNames} и ещё ${otherMembers.length - 3}` : memberNames;
  const threadLabel = thread.kind === 'task' ? 'Чат задачи' : thread.kind === 'direct' ? 'Личный диалог' : 'Командный канал';

  // Snapshot the first visible row once, before React removes the old chat.
  // Do not retain messages or use positions from filtered history.
  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    return () => {
      const revision = historyRevisionRef.current;
      const query = activeFilter.current;
      if (!container || !hasLoadedMessagesRef.current || historyAccessDeniedRef.current || revision === null ||
          query.appliedSearch || query.authorUserId || query.dateFrom || query.dateTo || query.mentionedMe) return;
      if (container.scrollHeight - container.scrollTop - container.clientHeight <= 96) {
        saveChatPosition(positionKey, null);
        return;
      }
      const viewport = container.getBoundingClientRect();
      for (const row of container.querySelectorAll<HTMLElement>('[data-message-id]')) {
        const bounds = row.getBoundingClientRect();
        if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
          saveChatPosition(positionKey, { id: Number(row.dataset.messageId), offset: viewport.top - bounds.top, revision });
          return;
        }
      }
    };
  }, [positionKey]);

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

  useLayoutEffect(() => {
    if (!editing && !draftReadFailed) setDraftSaveFailed(!saveChatDraft(currentUserId, thread.id, text, draftReplyId));
  }, [currentUserId, draftReadFailed, draftReplyId, editing, text, thread.id]);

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
    visibleMessages.current = messages;
    const intent = scrollIntentRef.current;
    if (!container || !intent) return;
    if (intent.mode === 'bottom') container.scrollTop = container.scrollHeight;
    else if (intent.mode === 'unread' || intent.mode === 'message') {
      const target = Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find((element) => Number(element.dataset.messageId) === intent.messageId);
      if (target) {
        if (intent.mode === 'message') target.focus({ preventScroll: true });
        container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top + (intent.offset ?? 0);
      }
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
    saveChatPosition(positionKey, null);
    cancelReadMarker();
    loadRequestId.current += 1;
    messagePageRequest.current?.abort();
    setMessagePageError(null);
    setMessageLocation(undefined);
    editRevisionRef.current += 1;
    setReplyTo(null); setActionsFor(null); setMessages([]);
    hasLoadedMessagesRef.current = false;
    initialUnreadCountRef.current = 0; firstUnreadMessageIdRef.current = undefined;
    setHasNewer(false); setUnreadOutsidePage(false);
    setHistoryReloadSerial(value => value + 1);
  }, [cancelReadMarker, positionKey]);

  const hideUnavailableHistory = useCallback(() => {
    saveChatPosition(positionKey, null);
    cancelReadMarker();
    historyAccessDeniedRef.current = true;
    setMobileDetails(false);
    setHistoryAccessDenied(true);
    const scope = editScopeRef.current;
    if (scope) editScopeRef.current = { ...scope };
    loadRequestId.current += 1;
    messagePageRequest.current?.abort();
    messagePageRequest.current = null;
    setMessages([]);
    setMessageLocation(undefined);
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
  }, [cancelReadMarker, positionKey]);

  // The filter controls change before the replacement page arrives. Do not
  // scroll, paginate or acknowledge results belonging to the previous query.
  useLayoutEffect(() => {
    if (activeFilter.current === filter) return;
    activeFilter.current = filter;
    loadRequestId.current += 1;
    messagePageRequest.current?.abort();
    scrollIntentRef.current = null;
    hasLoadedMessagesRef.current = false;
    const readSinceRefresh = lastReadMessageIdRef.current > (thread.lastReadMessageId ?? 0);
    initialUnreadCountRef.current = readSinceRefresh ? 0 : thread.unreadCount;
    firstUnreadMessageIdRef.current = thread.firstUnreadMessageId;
    setLoading(true);
    setMessages([]);
    setVisibleLastMessage(null);
    setActionsFor(null);
    setHasMore(false);
    setHasNewer(false);
    setUnreadOutsidePage(false);
    setShowJumpToBottom(false);
  }, [filter, thread.firstUnreadMessageId, thread.lastReadMessageId, thread.unreadCount]);

  const markLatestReadIfAtBottom = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!hasLoadedMessagesRef.current || historyCovered || historyAccessDeniedRef.current || document.visibilityState !== 'visible') return;
    if (requestedMessage.current !== undefined || messageLocation !== undefined) return;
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
  }, [appliedSearch, authorUserId, currentUserId, dateFrom, dateTo, hasNewer, hideUnavailableHistory, historyCovered, mentionedMe, messageLocation, messages, onThreadChanged, showError, thread.id, unreadOutsidePage, visibleLastMessage]);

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

  const loadMessages = useCallback(async (pageRequest: MessagePageRequest = {}) => {
    const scope = editScopeRef.current;
    if (!scope || activeFilter.current !== filter) return;
    const { appliedSearch, authorUserId, dateFrom, dateTo, mentionedMe } = filter;
    const isFiltered = Boolean(appliedSearch || authorUserId || dateFrom || dateTo || mentionedMe);
    const { beforeId, forceBottom, refresh } = pageRequest;
    const appendEarlier = beforeId !== undefined;
    const unreadId = firstUnreadMessageIdRef.current;
    const targetId = !hasLoadedMessagesRef.current && !isFiltered && !forceBottom ? requestedMessage.current : undefined;
    const openAtUnread = targetId === undefined && !hasLoadedMessagesRef.current && !isFiltered && !forceBottom
      && unreadId && unreadId > lastReadMessageIdRef.current;
    const resume = targetId === undefined && !hasLoadedMessagesRef.current && !isFiltered && !forceBottom && !openAtUnread
      && initialUnreadCountRef.current === 0 && !appendEarlier && pageRequest.afterId === undefined
      ? readChatPosition(positionKey) : null;
    let afterId = targetId !== undefined ? targetId - 1 : openAtUnread ? unreadId - 1 : resume ? resume.id - 1 : pageRequest.afterId;
    const replaceWithUnread = openAtUnread || Boolean(resume) || pageRequest.replaceWithUnread;
    const requestId = ++loadRequestId.current;
    messagePageRequest.current?.abort();
    const controller = new AbortController();
    messagePageRequest.current = controller;
    const isCurrent = () => editScopeRef.current === scope && requestId === loadRequestId.current && messagePageRequest.current === controller;
    const container = messagesContainerRef.current;
    setMessagePageError(null);
    if (appendEarlier) setLoadingEarlier(true);
    else if (pageRequest.afterId !== undefined) setLoadingNewer(true);
    else if (!hasLoadedMessagesRef.current) setLoading(true);
    try {
      const fetchPage = () => awaitAbortableRequest(controller, signal => internalChatApi.getMessages(thread.id, {
        beforeId,
        afterId,
        search: appliedSearch || undefined,
        authorUserId: authorUserId ? Number(authorUserId) : undefined,
        from: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
        to: dateTo ? new Date(`${dateTo}T23:59:59.999`).toISOString() : undefined,
        mentionedMe,
        signal,
      }), chatHistoryReadTimeoutMs, 'Чат долго не отвечает.');
      let page = await fetchPage();
      if (!isCurrent()) return;
      const locatedId = targetId !== undefined && targetId > (page.historyHiddenThroughMessageId ?? 0)
        && page.items.some(item => item.id === targetId && item.threadId === thread.id && !item.deletedAt)
        ? targetId : undefined;
      if (targetId !== undefined && locatedId === undefined) {
        // Не публикуем промежуточную страницу с соседними сообщениями вместо запрошенного.
        const revision = page.historyVisibilityRevision;
        afterId = undefined;
        page = await fetchPage();
        if (!isCurrent()) return;
        if (revision !== undefined && (page.historyVisibilityRevision ?? -1) < revision)
          throw new Error('История изменилась. Повторите загрузку сообщений.');
      }
      if (requestedMessage.current !== undefined) {
        const hiddenThrough = page.historyHiddenThroughMessageId ?? 0;
        page = { ...page, items: page.items.filter(item => item.threadId === thread.id && item.id > hiddenThrough) };
      }
      historyAccessDeniedRef.current = false;
      setHistoryAccessDenied(false);
      const revision = page.historyVisibilityRevision;
      const cutoff = page.historyHiddenThroughMessageId ?? null;
      const validRevision = Number.isSafeInteger(revision) && (revision ?? -1) >= 0
        && (cutoff === null || Number.isSafeInteger(cutoff) && cutoff >= 0);
      if (resume && (!validRevision || resume.revision !== revision || page.items[0]?.id !== resume.id)) {
        resetHistoryView();
        return;
      }
      if (validRevision && revision !== undefined && historyRevisionRef.current !== null
          && revision < historyRevisionRef.current) {
        resetHistoryView();
        return;
      }
      const historyChanged = validRevision && historyRevisionRef.current !== null && historyRevisionRef.current !== revision;
      if (validRevision && revision !== undefined) {
        historyRevisionRef.current = revision;
        setHistoryState({ hiddenThroughMessageId: cutoff, revision, latestMessageId: page.items.at(-1)?.id ?? 0 });
        if (cutoff !== null) {
          // A draft may have been closed while the user hid the conversation in another tab.
          const pending = readPendingChatSend(currentUserId, thread.id);
          setDraftReplyId(id => id !== null && id <= cutoff
            && (pending?.replyToId !== id || pending.draftChanged) ? null : id);
        }
      }
      if (historyChanged) {
        editRevisionRef.current += 1;
        setReplyTo(null); setActionsFor(null);
        if (appendEarlier || afterId !== undefined) {
          setMessageLocation(undefined);
          setMessages([]); hasLoadedMessagesRef.current = false;
          initialUnreadCountRef.current = 0; firstUnreadMessageIdRef.current = undefined;
          setHistoryReloadSerial(value => value + 1);
          return;
        }
      }
      if (targetId !== undefined) setMessageLocation(locatedId ?? 'unavailable');
      else if (!appendEarlier && (afterId === undefined || replaceWithUnread)) {
        requestedMessage.current = undefined;
        setMessageLocation(undefined);
      }
      const replacePage = replaceWithUnread || locatedId !== undefined;
      // A realtime read only covers the last page. Keep the older, contiguous part of
      // the current view only when the server confirms the same visibility boundary.
      const rendered = renderedHistory.current;
      const first = page.items[0]?.id;
      const keepEarlier = refresh && !isFiltered && !historyChanged && targetId === undefined
        && page.hasMore && validRevision && rendered.historyState?.revision === revision
        && (rendered.historyState?.hiddenThroughMessageId ?? null) === cutoff
        && rendered.messages.length > 0 && first !== undefined
        && rendered.messages.every(item => item.threadId === thread.id && item.id > (cutoff ?? 0))
        && page.items.every(item => item.threadId === thread.id && item.id > (cutoff ?? 0));
      if (keepEarlier && first > rendered.messages[rendered.messages.length - 1].id) {
        // More than one page arrived. Do not mark the gap as read or move the reader.
        setHasNewer(true);
        return;
      }
      const overlap = keepEarlier ? rendered.messages.findIndex(item => item.id === first) : -1;
      const openingUnread = !appendEarlier && afterId === undefined && !hasLoadedMessagesRef.current && !isFiltered && initialUnreadCountRef.current > 0;
      const loadedUnreadCount = openingUnread
        ? page.items.filter((message) => message.id > lastReadMessageIdRef.current && message.authorUserId !== currentUserId && !message.deletedAt).length
        : 0;
      const unreadOutside = openingUnread && initialUnreadCountRef.current > loadedUnreadCount;
      const firstUnread = openingUnread && !unreadOutside
        ? page.items.find((message) => message.id > lastReadMessageIdRef.current && message.authorUserId !== currentUserId && !message.deletedAt)
        : undefined;
      if (unreadOutside) setUnreadOutsidePage(true);
      else if (replacePage) setUnreadOutsidePage(false);
      else if (forceBottom) setUnreadOutsidePage(false);
      else if (!appendEarlier && afterId === undefined && isFiltered) setUnreadOutsidePage(false);
      if (container || locatedId !== undefined) {
        const nearBottom = container && container.scrollHeight - container.scrollTop - container.clientHeight < 96;
        scrollIntentRef.current = {
          mode: locatedId !== undefined ? 'message' : firstUnread || afterId !== undefined && page.items.length > 0 ? 'unread'
            : forceBottom || !appendEarlier && afterId === undefined && (!hasLoadedMessagesRef.current || nearBottom) ? 'bottom'
            : appendEarlier ? 'prepend' : 'preserve',
          height: container?.scrollHeight ?? 0,
          top: container?.scrollTop ?? 0,
          offset: resume?.offset,
          messageId: locatedId ?? firstUnread?.id ?? (afterId !== undefined ? page.items[0]?.id : undefined),
        };
      }
      setLoading(false);
      setMessages((current) => {
        if (!historyChanged && (appendEarlier || afterId !== undefined && !replacePage))
          return mergeChatMessages(current, page.items);
        if (overlap > 0) return [...rendered.messages.slice(0, overlap), ...page.items];
        return page.items;
      });
      hasLoadedMessagesRef.current = true;
      if (overlap <= 0 && (historyChanged || afterId === undefined || replacePage)) setHasMore(page.hasMore);
      if (historyChanged) setHasNewer(false);
      else if (afterId !== undefined) setHasNewer(Boolean(page.hasNewer));
      else if (!appendEarlier && (isFiltered || forceBottom)) setHasNewer(false);
    } catch (error) {
      if (isCurrent()) {
        if (isHistoryAccessDenied(error)) hideUnavailableHistory();
        else setMessagePageError({ text: errorMessage(error), page: pageRequest });
      }
    } finally {
      if (isCurrent()) {
        messagePageRequest.current = null;
        setLoading(false);
        setLoadingEarlier(false);
        setLoadingNewer(false);
      }
    }
  }, [currentUserId, filter, hideUnavailableHistory, positionKey, resetHistoryView, thread.id]);

  useEffect(() => {
    setMemberUserIds(threadMemberIdsKey.split('|')[0].split(',').filter(Boolean).map(Number));
  }, [threadMemberIdsKey]);

  useEffect(() => {
    void loadMessages();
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
          const result = loadMessages({ refresh: true });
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
      if (!hasNewer && requestedMessage.current === undefined) void refreshLatestMessages();
      else void syncHistoryWhileBrowsing();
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

  const applyConfirmedHistory = (state: InternalChatHistoryState) => {
    historyRevisionRef.current = state.revision;
    setHistoryState(state);
    setHistoryPending(null);
    resetHistoryView();
    emitUserNotificationsChanged({ source: 'system', reason: 'chat-visibility', objectType: 'internalChat', objectId: thread.id });
    onThreadChanged?.();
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
      applyConfirmedHistory(result);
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
      applyConfirmedHistory(current);
    } catch (error) { if (editScopeRef.current === scope) showError(error); }
    finally { if (editScopeRef.current === scope) { historyBusyRef.current = false; setHistoryBusy(false); } }
  };

  const showAttachmentMessage = (messageId: number) => {
    if (historyCovered) setMobileDetails(false);
    requestAnimationFrame(() => {
      const target = messagesContainerRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'center' });
    });
  };

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const awayFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight > 96;
    setShowJumpToBottom(awayFromBottom);
    if (!awayFromBottom) markLatestReadIfAtBottom();
  };

  const jumpToBottom = async () => {
    if (hasNewer || unreadOutsidePage || messageLocation !== undefined) {
      await loadMessages({ forceBottom: true });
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

  const resolveDraft = (saved?: ChatDraft) => {
    if (saved) {
      setReplyTo(null);
      setDraftReplyId(saved.replyToId);
      setText(saved.text);
    }
    setDraftConflict(null);
    setDraftReadFailed(false);
  };

  const retryDraftRead = () => {
    const saved = readChatDraft(currentUserId, thread.id);
    if (saved === null) return;
    if (saved.text && text && (saved.text !== text || saved.replyToId !== draftReplyId)) {
      setDraftConflict(saved);
      return;
    }
    resolveDraft(saved.text ? saved : undefined);
  };

  const cancelReplyOrEdit = () => {
    if (editing) {
      editRevisionRef.current += 1;
      setEditing(null);
      setText(draftBeforeEditRef.current);
    } else {
      markPendingDraftChanged();
      setReplyTo(null);
      setDraftReplyId(null);
    }
  };

  const changeText = (next: string) => {
    if (next.length > chatMessageLimit) {
      toast.error('Сообщение не может быть длиннее 8000 символов.');
      return false;
    }
    if (editing) editRevisionRef.current += 1;
    else markPendingDraftChanged();
    setText(next);
    return true;
  };

  const insertMarkup = (left: string, right = left) => {
    const element = textareaRef.current;
    if (!element) return;
    const start = element.selectionStart;
    const end = element.selectionEnd;
    if (!changeText(`${text.slice(0, start)}${left}${text.slice(start, end)}${right}${text.slice(end)}`)) return;
    window.setTimeout(() => element.focus(), 0);
  };

  const insertListMarker = (marker: string) => {
    const element = textareaRef.current;
    if (!element) return;
    const cursor = element.selectionStart;
    const lineStart = cursor > 0 ? text.lastIndexOf('\n', cursor - 1) + 1 : 0;
    if (!changeText(`${text.slice(0, lineStart)}${marker}${text.slice(lineStart)}`)) return;
    window.setTimeout(() => {
      element.focus();
      element.setSelectionRange(cursor + marker.length, cursor + marker.length);
    }, 0);
  };

  const insertMention = (person: InternalChatPerson) => {
    if (changeText(`${text}${text && !text.endsWith(' ') ? ' ' : ''}@[${person.id}] `)) textareaRef.current?.focus();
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
      const replyToId = draftReplyId;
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
      if (!draftChanged && !editingRef.current) {
        setText((current) => current === text ? '' : current);
        setReplyTo(null);
        setDraftReplyId(null);
      }
      setFiles((current) => current.length === files.length && current.every((file, index) => file === files[index]) ? [] : current);
      onThreadChanged?.();
    } catch (error) {
      if (editScopeRef.current !== scope) return;
      toast.error(errorMessage(error));
      // Text sends may be visible in history without a managed receipt.
      if (request.signal.aborted && !files.length) void refreshLatestMessages();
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
      if (!editing && !pending.draftChanged && !changedInMemory) {
        setText((current) => current === pending.text ? '' : current);
        setReplyTo((current) => current?.id === pending.replyToId ? null : current);
        setDraftReplyId((current) => current === pending.replyToId ? null : current);
      }
      setFiles((current) => current.length === pending.files.length && current.every((file, index) =>
        file.name === pending.files[index].name && file.size === pending.files[index].size
        && file.lastModified === pending.files[index].lastModified) ? [] : current);
      savePendingChatSend(currentUserId, thread.id, null);
    }
    if (pendingSendRef.current?.id.toLowerCase() === key.toLowerCase()) pendingSendRef.current = null;
    setManagedSendState((current) => current?.clientRequestId.toLowerCase() === key.toLowerCase() ? null : current);
    void refreshMessage();
  };

  const setMode = async (mode: InternalChatNotificationMode) => {
    const scope = editScopeRef.current;
    try {
      await internalChatApi.setNotificationMode(thread.id, mode);
      if (scope !== editScopeRef.current) return;
      if (compact) onMembershipChanged?.();
      else onThreadChanged?.();
    } catch (error) {
      if (scope !== editScopeRef.current) return;
      if (isHistoryAccessDenied(error)) hideUnavailableHistory();
      else showError(error);
    }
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
    <div ref={chatLayout} className="relative flex min-h-0 min-w-0 flex-1">
    <section className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white ${compact ? 'rounded-xl border border-slate-200' : ''} ${historyCovered ? 'invisible' : ''}`}>
      <header className={`flex shrink-0 items-center border-b border-slate-100 px-2 py-2 sm:gap-1 sm:px-3 ${compact ? 'flex-wrap gap-1' : ''}`}>
        {onBack ? <button type="button" onClick={onBack} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" aria-label="К списку чатов"><ArrowLeft className="h-4 w-4" /></button> : null}
        {!compact && <div className="mr-1 hidden sm:block">
          <ThreadAvatar thread={thread} currentUserId={currentUserId} peopleById={peopleById} />
        </div>}
        <div className={compact ? "min-w-32 flex-1" : "min-w-0 flex-1"}>
          <div className="flex min-w-0 items-center gap-1 text-sm font-semibold text-slate-900"><span className="truncate" title={thread.name}>{thread.name}</span>{thread.kind === 'task' && thread.taskJournalItemId && onOpenTask ? <button type="button" onClick={() => onOpenTask(thread.taskJournalItemId!)} className="shrink-0 rounded p-1 text-blue-600 hover:bg-blue-50" aria-label="Открыть задачу" title="Открыть карточку задачи"><ExternalLink className="h-3.5 w-3.5" /></button> : null}</div>
          <div className="truncate text-xs text-slate-500" title={memberSummary}>
            {compact && memberSummary ? `${threadLabel} · Участники: ${memberSummary}`
              : thread.kind === 'direct' ? threadLabel : `${threadLabel} · ${members.length} чел.`}
          </div>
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
        }} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Поиск" title="Поиск по сообщениям" aria-expanded={searchOpen}><Search className="h-4 w-4" /></button>
        {(thread.kind === 'channel' || thread.kind === 'task') && thread.role === 'owner' ? <button type="button" onClick={() => { setMemberUserIds(thread.memberUserIds ?? []); setMembersOpen(true); }} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Участники чата" title="Участники чата"><Users className="h-4 w-4" /></button> : null}
        <button type="button" onClick={() => void prepareHistoryAction()} disabled={loading || historyBusy || sending
          || editing !== null && historyState?.hiddenThroughMessageId == null || historyPending !== null}
          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
          aria-label={historyState && historyState.hiddenThroughMessageId !== null ? 'Восстановить историю' : 'Скрыть историю у себя'}
          title={historyState && historyState.hiddenThroughMessageId !== null ? 'Восстановить историю' : 'Скрыть историю у себя'}><EyeOff className="h-4 w-4" /></button>
        {compact ? <NotificationSelect mode={thread.notificationMode} onChange={setMode} /> : (
          <button type="button" ref={detailsButton} aria-expanded={detailsVisible} title="Информация о чате"
            aria-label="Информация о чате" onClick={() => {
              if (roomForDetails) setDetailsExpanded(value => !value);
              else setMobileDetails(true);
            }}
            className={`flex items-center gap-2 rounded-lg p-2 hover:bg-blue-50 ${detailsVisible ? 'text-blue-700' : 'text-slate-600'}`}>
            {roomForDetails && thread.kind !== 'direct' && (
              <span className="flex -space-x-1.5" aria-hidden="true">
                {otherMembers.slice(0, 4).map(id => (
                  <PersonAvatar key={id} person={peopleById.get(id)} size="h-7 w-7 ring-2 ring-white" />
                ))}
              </span>
            )}
            <Info className="h-4 w-4" />
          </button>
        )}
      </header>

      {historyState && historyState.hiddenThroughMessageId !== null && !historyPending ? <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">История скрыта только у вас. Её можно восстановить.</div> : null}
      {editing && historyState?.hiddenThroughMessageId !== null && historyState?.hiddenThroughMessageId !== undefined
        && editing.id <= historyState.hiddenThroughMessageId ? <div role="status" className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-slate-700">Редактируемое сообщение скрыто. Текст сохранён; восстановите историю, чтобы продолжить редактирование.</div> : null}
      {historyPending ? <div role="status" className="space-y-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-slate-700">
        <p>{historyPending.attempted ? 'Не удалось подтвердить изменение. Повторите действие или проверьте состояние.'
          : historyPending.cutoff === null ? 'Восстановить скрытую историю для вас?' : 'Скрыть историю только у вас? Другие участники сохранят доступ, историю можно восстановить.'}</p>
        {!historyPending.attempted && <p>{historyPending.cutoff === null
          ? 'Сохранённые уведомления снова появятся. Напоминания о сообщениях без ответа возобновятся.'
          : 'Уведомления об этих сообщениях скроются. Напоминания об ответе приостановятся до восстановления истории.'}</p>}
        <div className="flex gap-2"><button type="button" disabled={historyBusy} onClick={() => void confirmHistoryAction()} className="rounded bg-blue-600 px-3 py-1.5 text-white disabled:opacity-50">{historyPending.attempted ? 'Повторить подтверждение' : historyPending.cutoff === null ? 'Восстановить' : 'Скрыть у меня'}</button>
          <button type="button" disabled={historyBusy} onClick={() => void cancelHistoryAction()} className="rounded border border-slate-300 px-3 py-1.5 disabled:opacity-50">{historyPending.attempted ? 'Проверить состояние' : 'Отмена'}</button></div>
      </div> : null}

      {searchOpen ? (
        <div className="grid max-h-[40%] shrink-0 gap-2 overflow-y-auto border-b border-slate-200 bg-slate-50 p-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr))] [&>*]:min-w-0">
          <input value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') setAppliedSearch(search.trim()); }} aria-label="Текст сообщения" placeholder="Текст сообщения" className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm" />
          <select aria-label="Автор сообщения" value={authorUserId} onChange={(event) => setAuthorUserId(event.target.value)} className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm">
            <option value="">Все авторы</option>
            {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
          <label className="flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-600 focus-within:ring-2 focus-within:ring-blue-300">С
            <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="min-w-0 flex-1 bg-transparent" aria-label="Сообщения с даты" />
          </label>
          <label className="flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-600 focus-within:ring-2 focus-within:ring-blue-300">По
            <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="min-w-0 flex-1 bg-transparent" aria-label="Сообщения по дату" />
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={mentionedMe} onChange={(event) => setMentionedMe(event.target.checked)} />Упомянули меня</label>
          <button type="button" onClick={() => { if (appliedSearch === search.trim()) void loadMessages(); else setAppliedSearch(search.trim()); }} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">Найти</button>
        </div>
      ) : null}

      {messagePageError ? (
        <div role="alert" className="shrink-0 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {messagePageError.text}{' '}
          <button type="button" onClick={() => void loadMessages(messagePageError.page)} className="font-semibold underline">Повторить загрузку сообщений</button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
      <div ref={messagesContainerRef} onScroll={handleMessagesScroll} aria-label="Сообщения чата" className={`h-full min-h-0 overflow-x-hidden overflow-y-auto bg-white p-3 ${compact ? 'max-h-[420px]' : ''}`}>
        {messageLocation === 'unavailable' && <p role="status" className="mb-2 text-xs text-slate-600">
          Выбранное сообщение недоступно. Показана доступная переписка.
        </p>}
        {unreadOutsidePage ? <button type="button" onClick={() => void loadMessages({ afterId: lastReadMessageIdRef.current, replaceWithUnread: true })} className="mx-auto mb-3 block rounded-full border border-blue-200 bg-blue-50 px-4 py-1.5 text-xs font-semibold text-blue-700">К первому непрочитанному</button> : null}
        {hasMore ? <button type="button" disabled={loadingEarlier} onClick={() => void loadMessages({ beforeId: messages[0]?.id })} className="mx-auto mb-3 block rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-600">{loadingEarlier ? 'Загрузка...' : 'Показать более ранние'}</button> : null}
        {loading ? <div className="flex h-full items-center justify-center text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Загружаем сообщения</div> : messages.length === 0 && !messagePageError ? <div className="flex h-full min-h-48 items-center justify-center text-sm text-slate-500">Сообщений пока нет. Начните обсуждение.</div> : groupedMessages.map((group) => (
          <div key={group.day}>
            <div className="mx-auto my-3 w-fit rounded-full bg-slate-100 px-3 py-1 text-[11px] font-medium text-slate-600">{formatDay(group.items[0].createdAt)}</div>
            <div className="space-y-2">
              {group.items.map((message) => {
                const mine = message.authorUserId === currentUserId;
                const deleted = Boolean(message.deletedAt);
                return (
                  <article key={message.id} data-message-id={message.id} tabIndex={-1}
                    aria-label={messageLocation === message.id ? 'Сообщение из переписки дела' : undefined}
                    className={`group flex gap-2 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 ${mine ? 'justify-end pl-8' : 'justify-start pr-8'} ${messageLocation === message.id ? 'ring-2 ring-blue-500' : ''}`}>
                    {!mine && !deleted && message.kind === 'user' && !compact && (
                      <PersonAvatar person={message.authorUserId ? peopleById.get(message.authorUserId) : undefined} name={message.authorName} />
                    )}
                    <div className={`relative min-w-0 max-w-[min(100%,38rem)] rounded-2xl px-3 py-2 text-sm [overflow-wrap:anywhere] ${deleted
                      ? 'border border-dashed border-slate-200 bg-white text-slate-500'
                      : mine ? 'rounded-br-md bg-blue-50 text-blue-950'
                      : message.kind === 'task-link' ? 'border border-emerald-200 bg-emerald-50 text-slate-700'
                      : 'rounded-tl-md bg-slate-50 text-slate-800'}`}>
                      {message.isPinned ? <div className={`mb-1 flex items-center gap-1 text-[11px] font-semibold ${mine ? 'text-blue-700' : 'text-amber-700'}`}><Pin className="h-3 w-3" />Закреплено</div> : null}
                      {mine && message.noReplyReminderEnabled ? <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-blue-700" title="Первое напоминание через 24 часа, затем раз в сутки до ответа"><BellRing className="h-3 w-3" />Напомнить, если нет ответа</div> : null}
                      {!mine && !deleted ? <div className="mb-1 text-xs font-semibold text-blue-700">{message.authorName}</div> : null}
                      {message.replyToMessageId ? <div className={`mb-2 rounded-lg border-l-2 px-2 py-1 text-xs ${mine ? 'border-blue-400 bg-white/70 text-blue-900' : 'border-slate-300 bg-slate-50 text-slate-500'}`} title="Ответ виден всем участникам этого чата"><strong>{message.replyAuthorName}</strong><div className="truncate">{message.replyPreview}</div></div> : null}
                      {deleted ? <span>Сообщение удалено</span> : <div className="whitespace-pre-wrap leading-relaxed"><ChatMessageText text={message.text} peopleById={peopleById} onOpenTask={onOpenTask} onOpenPerson={setProfilePerson} /></div>}
                      {!deleted && message.attachments.length ? (
                        <div className="mt-2 space-y-1.5">
                          {message.attachments.map(attachment => (
                            <ChatAttachment key={attachment.id} attachment={attachment} mine={mine} onAccessDenied={hideUnavailableHistory} />
                          ))}
                        </div>
                      ) : null}
                      {message.createdTaskJournalItemId ? <button type="button" onClick={() => onOpenTask?.(message.createdTaskJournalItemId!)} className="mt-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Открыть задачу #{message.createdTaskJournalItemId}</button> : null}
                      {!deleted && message.reactions.length ? <div className="mt-2 flex flex-wrap gap-1">{message.reactions.map((reaction) => <button key={reaction.emoji} type="button" onClick={() => void internalChatApi.toggleReaction(message.id, reaction.emoji).then(refreshMessage).catch((error) => toast.error(errorMessage(error)))} className={`rounded-full px-2 py-0.5 text-xs ring-1 ${reaction.userIds.includes(currentUserId) ? 'bg-amber-100 text-amber-900 ring-amber-300' : 'bg-white text-slate-700 ring-slate-200'}`}>{reaction.emoji} {reaction.count}</button>)}</div> : null}
                      <div className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${mine && !deleted ? 'text-blue-700' : 'text-slate-500'}`} title={mine && message.readByUserIds?.length ? `Прочитали: ${message.readByUserIds.map((id) => peopleById.get(id)?.name || `Участник #${id}`).join(', ')}` : undefined}>{message.editedAt ? 'изменено · ' : ''}{formatMessageTime(message.createdAt)}{mine && (message.readByUserIds?.length ?? 0) > 0 ? ` · прочитано: ${message.readByUserIds.length}` : ''}</div>
                      {!deleted ? <button type="button" onClick={() => setActionsFor(actionsFor === message.id ? null : message.id)} className={`absolute top-1 ${mine ? '-left-8' : '-right-8'} rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-800 focus:text-slate-800`} aria-label="Действия" aria-expanded={actionsFor === message.id}><MoreHorizontal className="h-4 w-4" /></button> : null}
                      {actionsFor === message.id && !deleted ? <div ref={actionMenu} className={`relative z-20 mt-1 max-h-52 w-52 max-w-full overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 text-xs text-slate-700 shadow-xl ${mine ? 'ml-auto' : ''}`}>
                        <button type="button" onClick={() => { markPendingDraftChanged(); setReplyTo(message); setDraftReplyId(message.id); setActionsFor(null); textareaRef.current?.focus(); }} className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50"><Reply className="h-3.5 w-3.5" />Ответить</button>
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
        {hasNewer ? <button type="button" disabled={loadingNewer} onClick={() => void loadMessages({ afterId: messages.at(-1)?.id })} className="mx-auto mt-3 block rounded-full border border-blue-200 bg-white px-4 py-1.5 text-xs font-semibold text-blue-700">{loadingNewer ? 'Загрузка...' : 'Показать более новые'}</button> : null}
      </div>
      {showJumpToBottom || hasNewer || messageLocation !== undefined ? <button type="button" onClick={() => void jumpToBottom()} className="absolute bottom-3 right-5 rounded-full border border-slate-200 bg-white p-2 text-blue-700 shadow-md" aria-label="К последним сообщениям" title="К последним сообщениям"><ArrowDown className="h-4 w-4" /></button> : null}
      </div>

      <footer className="relative border-t border-slate-100 bg-white p-2">
        {replyTo || draftReplyId || editing ? <div className="mb-2 flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600"><Reply className="h-3.5 w-3.5" /><span className="min-w-0 flex-1 truncate">{editing ? 'Редактирование сообщения' : replyTo ? `Ответ на сообщение ${replyTo.authorName} (виден всем участникам чата): ${replyTo.text}` : `Ответ на сообщение №${draftReplyId} · сохранённый черновик`}</span><button type="button" onClick={cancelReplyOrEdit} aria-label="Отменить ответ или редактирование"><X className="h-4 w-4" /></button></div> : null}
        {files.length ? <div className="mb-2 flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">{files.map((file, index) => <span key={`${file.name}-${index}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-700"><Paperclip className="h-3 w-3 shrink-0" /><span className="truncate">{file.name}</span><button type="button" aria-label={`Убрать файл ${file.name}`} onClick={() => setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X className="h-3 w-3" /></button></span>)}</div> : null}
        <div className="mb-1 flex flex-wrap items-center gap-1 text-xs text-slate-500">
          <div className="w-full"><PendingChatSends threadId={thread.id} actorId={currentUserId} initialKey={initialSendKey}
            statusRevision={sendStatusRevision} incoming={managedSendState} onPublished={acknowledgeRecoveredSend} onObserved={confirmManagedSend} /></div>
          <button type="button" onClick={() => insertMarkup('**')} className="rounded px-2 py-1 font-bold hover:bg-slate-100" title="Жирный">B</button>
          <button type="button" onClick={() => insertMarkup('*')} className="rounded px-2 py-1 italic hover:bg-slate-100" title="Курсив">I</button>
          <button type="button" onClick={() => insertMarkup('`')} className="rounded px-2 py-1 font-mono hover:bg-slate-100" title="Код">&lt;/&gt;</button>
          <button type="button" onClick={() => insertListMarker('- ')} className="rounded px-2 py-1 hover:bg-slate-100" title="Маркированный список">• Список</button>
          <button type="button" onClick={() => insertListMarker('1. ')} className="rounded px-2 py-1 hover:bg-slate-100" title="Нумерованный список">1. Список</button>
          <details><summary className="cursor-pointer list-none rounded px-2 py-1 font-semibold text-blue-700 hover:bg-blue-50" aria-label="Упомянуть участника" title="Упоминание уведомит участника, но сообщение увидят все в этом чате">@</summary><div className="absolute bottom-full right-2 z-30 max-h-48 w-64 max-w-[95%] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl"><div className="px-2 py-1 text-[11px] text-slate-500">Сообщение увидят все участники чата</div>{people.filter((person) => thread.memberUserIds.includes(person.id)).map((person) => <button key={person.id} type="button" onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); insertMention(person); }} className="block w-full truncate rounded-lg px-2 py-2 text-left hover:bg-slate-50">{person.name}</button>)}</div></details>
        </div>
        <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2 focus-within:border-blue-300 focus-within:ring-2 focus-within:ring-blue-100">
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 10))} />
          <button type="button" onClick={() => fileInputRef.current?.click()} className="rounded-lg p-2 text-slate-500 hover:bg-white" title="Прикрепить файлы"><Paperclip className="h-4 w-4" /></button>
          <textarea ref={textareaRef} value={text} onChange={(event) => changeText(event.target.value)} onCompositionStart={() => { composingRef.current = true; }} onCompositionEnd={() => { composingRef.current = false; }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composingRef.current) { event.preventDefault(); void submit(); } }} rows={3} maxLength={chatMessageLimit} placeholder="Напишите сообщение…" className="max-h-48 min-h-20 min-w-0 flex-1 resize-y overflow-y-auto border-0 bg-transparent px-1 py-2 text-sm outline-none" />
          <button type="button" onClick={() => void submit()} disabled={sending || (!text.trim() && files.length === 0)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white disabled:bg-slate-300" aria-label="Отправить">{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</button>
        </div>
        {!editing && draftReadFailed
          ? <div role="alert" className="mt-1 text-xs text-amber-800">Не удалось прочитать сохранённый черновик. Текущий текст пока не сохраняется, чтобы не перезаписать прежний.{' '}
            {draftConflict !== null
              ? <div>Найден другой черновик:
                {draftConflict.replyToId ? <div>Ответ на сообщение №{draftConflict.replyToId}</div> : null}
                <pre className="my-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-amber-50 p-2 font-sans">{draftConflict.text}</pre>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <button type="button" onClick={() => resolveDraft(draftConflict)} className="font-semibold underline">Заменить текущий текст сохранённым</button>
                  <button type="button" onClick={() => resolveDraft()} className="font-semibold underline">Заменить сохранённый текущим</button>
                </div>
              </div>
              : <button type="button" onClick={retryDraftRead} className="font-semibold underline">Повторить чтение</button>}</div>
          : !editing && draftSaveFailed
          ? <p role="alert" className="mt-1 text-xs text-amber-800">{text
            ? 'Не удалось сохранить черновик в этой вкладке. При переходе или перезагрузке текст может потеряться.'
            : 'Не удалось очистить сохранённый черновик. Предыдущий текст может снова появиться при открытии чата.'}{' '}
            <button type="button" onClick={() => setDraftSaveFailed(!saveChatDraft(currentUserId, thread.id, text, draftReplyId))} className="font-semibold underline">{text ? 'Повторить сохранение' : 'Повторить очистку'}</button></p>
          : text && !editing ? <p className="mt-1 text-[11px] text-slate-500">Черновик сохранён в этой вкладке до её закрытия.</p> : null}
      </footer>

      {taskSource ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-md rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Задача из сообщения</h2><button type="button" onClick={() => setTaskSource(null)}><X className="h-5 w-5" /></button></div><label className="mt-4 block text-xs font-semibold text-slate-600">Название<input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} maxLength={500} placeholder="Кратко назовите задачу" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Описание<textarea value={taskDescription} onChange={(event) => setTaskDescription(event.target.value)} maxLength={4000} rows={3} className="mt-1 max-h-36 w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Срок<input type="datetime-local" value={taskDueAt} onChange={(event) => setTaskDueAt(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label><label className="mt-3 block text-xs font-semibold text-slate-600">Исполнитель<select value={taskAssigneeId} onChange={(event) => setTaskAssigneeId(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm"><option value="">Не назначен</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><button type="button" onClick={() => void submitTask()} disabled={taskSaving || !taskTitle.trim() || !taskDueAt} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{taskSaving ? 'Создаём...' : 'Создать задачу'}</button></div></div> : null}
      {membersOpen ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-md rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Участники чата</h2><button type="button" onClick={() => setMembersOpen(false)}><X className="h-5 w-5" /></button></div>{thread.kind === 'task' ? <p className="mt-2 text-xs text-slate-600">Участники задачи отмечены автоматически. Приглашённый сотрудник получает доступ только к переписке и файлам этого чата. Снятие отметки сразу закрывает ему доступ.</p> : null}<div className="mt-3 max-h-72 overflow-y-auto rounded-xl border border-slate-200 p-2">{people.map((person) => { const selected = memberUserIds.includes(person.id); const owner = person.id === currentUserId; const automatic = thread.kind === 'task' && selected && !thread.guestUserIds?.includes(person.id); return <label key={person.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50"><input type="checkbox" checked={selected} disabled={owner || automatic} onChange={() => setMemberUserIds((current) => selected ? current.filter((id) => id !== person.id) : [...current, person.id])} /><span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-800">{person.name}{owner ? ' · постановщик' : automatic ? ' · участник задачи' : selected && thread.kind === 'task' ? ' · приглашён в чат' : ''}</span><span className="block truncate text-xs text-slate-500">{person.email}</span></span></label>; })}</div><button type="button" disabled={membersSaving} onClick={() => void saveMembers()} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{membersSaving ? 'Сохраняем...' : 'Сохранить участников'}</button></div></div> : null}
    </section>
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
    {detailsVisible && onArchive && (
      <div ref={detailsPanel} tabIndex={-1}
        className={roomForDetails ? 'w-64 shrink-0 border-l border-slate-100' : 'absolute inset-0 z-40 focus:outline-none'}
        onKeyDown={event => { if (event.key === 'Escape' && !profilePerson) closeDetails(); }}>
        <ChatDetails thread={thread} currentUserId={currentUserId} people={peopleById} messages={messages}
          onProfile={setProfilePerson} onMessage={showAttachmentMessage} onClose={closeDetails}
          onMode={setMode} onArchive={onArchive} />
      </div>
    )}
    </div>
  );
}

// No target allows the default conversation. An invalid or inaccessible link
// must leave the list open instead of reading another conversation.
function requestedThreadId(initialThreadId?: number): number | undefined {
  if (initialThreadId !== undefined) return initialThreadId;
  const values = new URLSearchParams(window.location.search).getAll('thread');
  if (!values.length) return undefined;
  if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0])) return 0;
  const id = Number(values[0]);
  return Number.isSafeInteger(id) ? id : 0;
}

function useChatDirectory(initialThreadId?: number, taskId?: number) {
  const [threads, setThreads] = useState<InternalChatThread[]>([]);
  const [people, setPeople] = useState<InternalChatPerson[]>([]);
  // undefined is the initial selection, null is an explicit return to the list.
  const [activeId, setActiveId] = useState<number | null | undefined>(initialThreadId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const currentRequest = useRef<AbortController | null>(null);
  const previousRead = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const refreshQueued = useRef(false);

  const load = useCallback(async function readDirectory() {
    if (!mounted.current) return;
    refreshQueued.current = false;
    // A hub event may arrive during a read after publishing. Check access
    // immediately, but let one superseded GET pair finish without applying it.
    // Task panels also open a task chat, so never overlap their requests.
    if (currentRequest.current) {
      if (taskId === undefined) {
        previousRead.current?.abort();
        previousRead.current = currentRequest.current;
      } else {
        currentRequest.current.abort();
      }
    }
    const controller = new AbortController();
    currentRequest.current = controller;
    try {
      const [nextThreads, nextPeople] = await awaitAbortableRequest(controller, signal => Promise.all([
        taskId === undefined ? internalChatApi.getThreads(signal)
          : internalChatApi.openTask(taskId, signal).then(thread => [thread]),
        internalChatApi.getPeople(signal),
      ]), chatHistoryReadTimeoutMs, 'Сервер долго не отвечает.');
      if (currentRequest.current !== controller) return;
      if (taskId !== undefined && (nextThreads[0].kind !== 'task' || nextThreads[0].taskJournalItemId !== taskId)) {
        throw new Error('Не удалось подтвердить чат задачи.');
      }
      setThreads(nextThreads);
      setPeople(nextPeople);
      setError(null);
      setActiveId(current => current === undefined ? nextThreads.find(thread => !thread.isArchived)?.id ?? null
        : nextThreads.some(thread => thread.id === current) ? current : null);
    } catch (reason) {
      controller.abort();
      if (currentRequest.current !== controller) return;
      refreshQueued.current = false;
      previousRead.current?.abort();
      if (taskId !== undefined || isHistoryAccessDenied(reason)) {
        setThreads([]);
        setPeople([]);
      }
      setError(taskId === undefined && isHistoryAccessDenied(reason) ? 'Чаты недоступны.' : errorMessage(reason));
    } finally {
      if (previousRead.current === controller) previousRead.current = null;
      if (currentRequest.current === controller) {
        currentRequest.current = null;
        setLoading(false);
        if (refreshQueued.current) void readDirectory();
      }
    }
  }, [taskId]);

  // Publishing and marking the same message read can both refresh the list.
  // Finish the current pair of reads and fetch the latest state once. Explicit
  // reloads and real-time access changes still supersede the current request.
  const refresh = useCallback(() => {
    if (!mounted.current) return;
    if (currentRequest.current) refreshQueued.current = true;
    else void load();
  }, [load]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshQueued.current = false;
      previousRead.current?.abort();
      previousRead.current = null;
      currentRequest.current?.abort();
      currentRequest.current = null;
    };
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { threads, people, activeId, setActiveId, loading, error, load, refresh };
}

function DirectoryError({ error, retry }: { error: string; retry: () => void }) {
  return <div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
    <span>{error}</span>{' '}<button type="button" className="font-semibold underline" onClick={retry}>Повторить загрузку чатов</button>
  </div>;
}

interface MessengerProps {
  onOpenTask?: (taskId: number) => void;
  initialThreadId?: number;
}

export function InternalMessenger({ onOpenTask, initialThreadId }: MessengerProps) {
  const { user } = useAuth();
  if (!user) return null;
  const requestedId = requestedThreadId(initialThreadId);
  return <MessengerSession key={`${user.id}:${requestedId}`} currentUserId={user.id}
    initialThreadId={requestedId} onOpenTask={onOpenTask} />;
}

function MessengerSession({ currentUserId, onOpenTask, initialThreadId }: MessengerProps & { currentUserId: number }) {
  const toast = useToast();
  const { threads, people, activeId, setActiveId, loading, error, load, refresh } = useChatDirectory(initialThreadId);
  const [listRevision, setListRevision] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [createKind, setCreateKind] = useState<'channel' | 'direct'>('channel');
  const [channelName, setChannelName] = useState('');
  const [selectedPeople, setSelectedPeople] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);
  const [preferredWidth, setSidebarWidth] = useState(340);
  const [maxSidebarWidth, setMaxSidebarWidth] = useState(560);
  const sidebarWidth = Math.min(preferredWidth, maxSidebarWidth);
  const [resizing, setResizing] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    // Keep the composer reachable even with the CRM navigation expanded.
    const measure = () => setMaxSidebarWidth(Math.min(560, Math.max(240, container.clientWidth - 370)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const refreshUnread = (event: Event) => {
      if ((event as CustomEvent<UserNotificationsChangedDetail>).detail?.reason === 'chat-register-read') refresh();
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refreshUnread);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, refreshUnread);
  }, [refresh]);
  useEffect(() => {
    const connection = createNotificationsHubConnection();
    connection.on(REALTIME_TASK_JOURNAL_CHANGED_EVENT, () => { void load(); });
    connection.on(REALTIME_USER_NOTIFICATION_CREATED_EVENT, () => undefined);
    void connection.start().catch(() => undefined);
    return () => { void stopNotificationsHubConnection(connection); };
  }, [load]);
  const active = threads.find((thread) => thread.id === activeId) ?? null;
  const changePersonalState = async (threadId: number, state: 'visible' | 'hidden' | 'archived') => {
    try {
      await internalChatApi.setPersonalState(threadId, state);
      if (state === 'hidden') setActiveId(current => current === threadId ? null : current);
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
      setListRevision(value => value + 1);
      setActiveId(thread.id);
    } catch (error) { toast.error(errorMessage(error)); }
    finally { setCreating(false); }
  };

  return (
    <div ref={containerRef} className="flex h-[calc(100dvh-5.5rem)] min-h-80 min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" style={{ '--messenger-sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
      {!loading && !error && !active && initialThreadId !== undefined && !threads.some(item => item.id === initialThreadId) && (
        <p role="status" className="p-3 text-xs text-slate-600">Чат по ссылке недоступен. Выберите другой чат.</p>
      )}
      <MessengerThreadList key={listRevision} threads={threads} people={people} currentUserId={currentUserId}
        activeId={active?.id ?? null} loading={loading} loadFailed={Boolean(error)} accessDenied={error === 'Чаты недоступны.'}
        onRetry={load} onSelect={setActiveId}
        onCreate={kind => { setCreateKind(kind); setSelectedPeople([]); setCreateOpen(true); }}
        onPersonalState={changePersonalState} />
      <div role="separator" aria-label="Изменить ширину списка чатов" aria-orientation="vertical"
        aria-valuemin={240} aria-valuemax={maxSidebarWidth} aria-valuenow={sidebarWidth} tabIndex={0}
        className={`hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-slate-100 hover:bg-blue-300 lg:block ${resizing ? 'bg-blue-300' : ''}`}
        onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setResizing(true); }}
        onPointerMove={event => {
          if (!resizing || !containerRef.current) return;
          setSidebarWidth(Math.min(maxSidebarWidth, Math.max(240, event.clientX - containerRef.current.getBoundingClientRect().left)));
        }}
        onLostPointerCapture={() => setResizing(false)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft') setSidebarWidth(Math.max(240, sidebarWidth - 20));
          if (event.key === 'ArrowRight') setSidebarWidth(Math.min(maxSidebarWidth, sidebarWidth + 20));
        }}
      />
      {active ? <ChatConversation key={active.id} thread={active} people={people} currentUserId={currentUserId}
        onBack={() => setActiveId(null)}
        onArchive={() => void changePersonalState(active.id, active.isArchived ? 'visible' : 'archived')} onThreadChanged={refresh} onOpenTask={onOpenTask} /> : <div className="hidden flex-1 items-center justify-center text-sm text-slate-500 lg:flex"><MessageCircle className="mr-2 h-5 w-5" />Выберите чат или создайте новый</div>}
      {createOpen ? <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"><div role="dialog" aria-modal="true" aria-label="Новый чат" className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl"><div className="flex items-center justify-between"><h2 className="font-semibold text-slate-900">Новый чат</h2><button type="button" aria-label="Закрыть создание чата" onClick={() => setCreateOpen(false)}><X className="h-5 w-5" /></button></div><div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={() => { setCreateKind('channel'); setSelectedPeople([]); }} className={`rounded-xl border p-3 text-sm font-semibold ${createKind === 'channel' ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-slate-200'}`}><Users className="mx-auto mb-1 h-5 w-5" />Командный канал</button><button type="button" onClick={() => { setCreateKind('direct'); setSelectedPeople([]); }} className={`rounded-xl border p-3 text-sm font-semibold ${createKind === 'direct' ? 'border-violet-300 bg-violet-50 text-violet-700' : 'border-slate-200'}`}><UserRound className="mx-auto mb-1 h-5 w-5" />Личный диалог</button></div>{createKind === 'channel' ? <input value={channelName} onChange={(event) => setChannelName(event.target.value)} placeholder="Название канала" maxLength={200} className="mt-3 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /> : null}<div className="mt-3 max-h-64 overflow-y-auto rounded-xl border border-slate-200 p-2">{people.filter((person) => person.id !== currentUserId).map((person) => { const selected = selectedPeople.includes(person.id); return <label key={person.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50"><input type={createKind === 'direct' ? 'radio' : 'checkbox'} checked={selected} onChange={() => setSelectedPeople((current) => createKind === 'direct' ? [person.id] : selected ? current.filter((id) => id !== person.id) : [...current, person.id])} /><span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-800">{person.name}</span><span className="block truncate text-xs text-slate-500">{person.email}</span></span></label>; })}</div><button type="button" onClick={() => void create()} disabled={creating || selectedPeople.length === 0 || (createKind === 'channel' && !channelName.trim())} className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-300">{creating ? 'Создаём...' : 'Открыть чат'}</button></div></div> : null}
    </div>
  );
}

interface TaskChatPanelProps {
  initialMessageId?: number;
  taskId: number;
  onOpenTask?: (taskId: number) => void;
}

export function TaskChatPanel({ taskId, initialMessageId, onOpenTask }: TaskChatPanelProps) {
  const { user } = useAuth();
  if (!user) return null;
  return <TaskChatSession key={`${user.id}:${taskId}`} currentUserId={user.id} taskId={taskId} initialMessageId={initialMessageId} onOpenTask={onOpenTask} />;
}

function TaskChatSession({ currentUserId, taskId, initialMessageId, onOpenTask }: TaskChatPanelProps & { currentUserId: number }) {
  const { threads: [thread], people, error, load } = useChatDirectory(undefined, taskId);
  if (error) return <DirectoryError error={error} retry={load} />;
  if (!thread) return <div className="flex items-center justify-center p-5 text-sm text-slate-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Открываем чат задачи</div>;
  if (thread.kind !== 'task' || thread.taskJournalItemId !== taskId) return <p role="alert">Чат задачи недоступен.</p>;
  const target = initialMessageId !== undefined && Number.isSafeInteger(initialMessageId) && initialMessageId > 0
    && initialMessageId <= 2147483647 ? initialMessageId : undefined;
  return <ChatConversation key={`${thread.id}:${target ?? ''}`} thread={thread} people={people} currentUserId={currentUserId}
    initialMessageId={target} compact onOpenTask={onOpenTask} onMembershipChanged={load} />;
}
