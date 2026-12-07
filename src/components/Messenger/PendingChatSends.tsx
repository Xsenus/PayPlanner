import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiHttpFailure } from '../../services/api';
import { internalChatApi, type InternalChatMessage, type InternalChatPendingSend, type InternalChatSendState } from '../../services/internalChatApi';

const readTimeoutMs = 10000;
const resumeTimeoutMs = 15000;

function isSendAccessDenied(cause: unknown): boolean {
  return cause instanceof ApiHttpFailure && (cause.status === 401 || cause.status === 403);
}

function isSendNotFound(cause: unknown): boolean {
  return cause instanceof ApiHttpFailure && cause.status === 404;
}

class ChatReadTimeout extends Error {
  constructor() {
    super('Проверка отправки заняла слишком много времени.');
  }
}

async function requestWithDeadline<T>(
  owner: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = readTimeoutMs,
): Promise<T> {
  owner.throwIfAborted();
  const request = new AbortController();
  let interrupt!: (reason: Error | DOMException) => void;
  const interrupted = new Promise<never>((_resolve, reject) => { interrupt = reject; });
  const cancel = (reason: Error | DOMException) => {
    interrupt(reason);
    request.abort();
  };
  const abort = () => cancel(new DOMException('Проверка отменена.', 'AbortError'));
  owner.addEventListener('abort', abort, { once: true });
  const timeout = window.setTimeout(() => {
    cancel(new ChatReadTimeout());
  }, timeoutMs);
  try {
    return await Promise.race([interrupted, run(request.signal)]);
  } finally {
    window.clearTimeout(timeout);
    owner.removeEventListener('abort', abort);
  }
}

type Props = {
  threadId: number;
  actorId: number;
  initialKey: string | null;
  statusRevision?: number;
  incoming: InternalChatSendState | null;
  onPublished: (key: string, message: InternalChatMessage) => void;
  onObserved?: (key: string) => void;
};

/** Discovery reads bounded metadata; only the selected send is polled. */
export function PendingChatSends({ threadId, actorId, initialKey, statusRevision = 0, incoming, onPublished, onObserved }: Props) {
  const [items, setItems] = useState<InternalChatPendingSend[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<InternalChatSendState | null>(null);
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState(false);
  const unconfirmedResumes = useRef(new Set<string>());
  const [statusError, setStatusError] = useState<{ key: string; message: string } | null>(null);
  const [listError, setListError] = useState<{ after?: string; message: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const accessDeniedRef = useRef(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const incomingKey = useRef<string | null>(null);
  const settledKeys = useRef(new Set<string>());
  const published = useRef(onPublished);
  useEffect(() => { published.current = onPublished; }, [onPublished]);
  const observed = useRef(onObserved);
  useEffect(() => { observed.current = onObserved; }, [onObserved]);

  const denyAccess = useCallback(() => {
    accessDeniedRef.current = true;
    request.current?.abort();
    listRequest.current?.abort();
    incomingKey.current = null;
    setItems([]);
    setCursor(null);
    setState(null);
    setStatusError(null);
    setListError(null);
    setAccessDenied(true);
  }, []);

  const accept = useCallback((key: string, result: InternalChatSendState) => {
    if (result.clientRequestId.toLowerCase() !== key.toLowerCase()) throw new Error('Не удалось подтвердить идентификатор отправки.');
    if (result.status === 'published') {
      if (!result.message || result.message.threadId !== threadId || result.message.authorUserId !== actorId)
        throw new Error('Не удалось подтвердить отправленное сообщение.');
      settledKeys.current.add(key.toLowerCase());
      setItems((current) => current.filter((item) => item.clientRequestId.toLowerCase() !== key.toLowerCase()));
      setState((current) => current?.clientRequestId.toLowerCase() === key.toLowerCase() ? null : current);
      published.current(key, result.message);
    } else {
      observed.current?.(key);
      setState(result);
    }
    setStatusError(null);
  }, [actorId, threadId]);

  const read = useCallback(async (key: string, resume = false, silent = false) => {
    if (accessDeniedRef.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const exactKey = key.toLowerCase();
    try {
      const check = async () => {
        try {
          return await requestWithDeadline(controller.signal, (signal) => internalChatApi.getSendStatus(threadId, key, signal));
        } catch (cause) {
          if (!isSendAccessDenied(cause) && !isSendNotFound(cause) && unconfirmedResumes.current.has(exactKey)) {
            throw new Error('Не удалось подтвердить продолжение отправки. Обновите её состояние.', { cause });
          }
          throw cause;
        }
      };
      let result: InternalChatSendState;
      if (resume && !unconfirmedResumes.current.has(exactKey)) {
        unconfirmedResumes.current.add(exactKey);
        try {
          result = await requestWithDeadline(controller.signal,
            (signal) => internalChatApi.resumeSend(threadId, key, signal), resumeTimeoutMs);
        } catch (cause) {
          if (controller.signal.aborted) throw cause;
          const uncertain = cause instanceof ChatReadTimeout || cause instanceof TypeError || cause instanceof SyntaxError
            || (cause instanceof ApiHttpFailure && (cause.status >= 500 || cause.status === 408));
          if (!uncertain) {
            unconfirmedResumes.current.delete(exactKey);
            throw cause;
          }
          // The continuation may already have published. Read the same send before offering another command.
          result = await check();
        }
      } else {
        result = await check();
      }
      if (!controller.signal.aborted) {
        accept(key, result);
        unconfirmedResumes.current.delete(exactKey);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (isSendAccessDenied(cause)) denyAccess();
        else if (isSendNotFound(cause)) {
          setItems((current) => current.filter((item) => item.clientRequestId.toLowerCase() !== exactKey));
          setState((current) => current?.clientRequestId.toLowerCase() === exactKey ? null : current);
          if (!silent || unconfirmedResumes.current.has(exactKey))
            setStatusError({ key, message: 'Отправка не найдена.' });
        }
        else if (!silent || cause instanceof ChatReadTimeout) setStatusError({
          key, message: cause instanceof Error ? cause.message : 'Не удалось получить состояние отправки.',
        });
      }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }, [accept, denyAccess, threadId]);

  const discover = useCallback(async (after?: string) => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListing(true);
    try {
      const page = await requestWithDeadline(controller.signal, (signal) =>
        internalChatApi.getPendingSends(threadId, { limit: 20, afterAttemptId: after, signal }));
      if (!controller.signal.aborted) {
        setItems((current) => Array.from(new Map([...(after ? current : []), ...page.items]
          .filter((item) => !settledKeys.current.has(item.clientRequestId.toLowerCase()))
          .map((item) => [item.clientRequestId.toLowerCase(), item])).values()));
        setCursor(page.nextAfterAttemptId ?? null);
        setListError(null);
        accessDeniedRef.current = false;
        setAccessDenied(false);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (isSendAccessDenied(cause)) denyAccess();
        else setListError({
          after, message: cause instanceof Error ? cause.message : 'Не удалось получить незавершённые отправки.',
        });
      }
    } finally {
      if (listRequest.current === controller) { listRequest.current = null; setListing(false); }
    }
  }, [denyAccess, threadId]);

  useEffect(() => {
    void discover();
    return () => { listRequest.current?.abort(); };
  }, [discover]);

  useEffect(() => {
    // This also resolves a lost success response after re-opening the chat.
    // Legacy sends have no managed header, so an absent header is quiet here.
    if (!accessDenied && initialKey) void read(initialKey, false, true);
    return () => { request.current?.abort(); };
  }, [accessDenied, initialKey, read, statusRevision]);

  useEffect(() => {
    if (accessDeniedRef.current) return;
    if (!incoming) {
      const previous = incomingKey.current;
      incomingKey.current = null;
      if (previous) setState((current) => current?.clientRequestId === previous ? null : current);
      return;
    }
    incomingKey.current = incoming.clientRequestId;
    request.current?.abort();
    setBusy(false);
    setState(incoming);
    setStatusError(null);
  }, [incoming]);

  useEffect(() => {
    if (!state?.automaticRecovery || !['waiting', 'processing', 'retrying'].includes(state.status) || busy || statusError) return;
    const next = state.retryAfter ? Date.parse(state.retryAfter) - Date.now() : 5000;
    const delay = Number.isFinite(next) ? Math.max(5000, Math.min(60000, next)) : 5000;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') void read(state.clientRequestId);
    }, delay);
    const visible = () => { if (document.visibilityState === 'visible') void read(state.clientRequestId); };
    document.addEventListener('visibilitychange', visible);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [busy, read, state, statusError]);

  if (accessDenied) return <div className="mb-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
    <p role="alert">{listError?.message ?? 'Доступ к отправкам закрыт.'}</p>
    <button type="button" disabled={listing} onClick={() => void discover()}
      className="rounded px-2 py-1 underline">Обновить список отправок</button>
  </div>;
  if (!items.length && !state && !statusError && !listError) return null;
  const canResume = state && !unconfirmedResumes.current.has(state.clientRequestId.toLowerCase())
    && ['waiting', 'retrying', 'paused'].includes(state.status);
  return <div className="mb-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900" aria-label="Незавершённые отправки">
    {items.length ? <details><summary className="cursor-pointer font-medium">Незавершённые отправки: {items.length}</summary>
      <ul className="mt-2 max-h-40 space-y-1 overflow-auto">{items.map((item) => <li key={item.clientRequestId} className="flex items-center justify-between gap-2">
        <span>{new Date(item.createdAt).toLocaleString('ru-RU')} · файлов: {item.fileCount}</span>
        <button type="button" disabled={busy} onClick={() => void read(item.clientRequestId)} className="rounded px-2 py-1 underline disabled:opacity-50">Проверить отправку</button>
      </li>)}</ul>
      {cursor && !listError ? <button type="button" disabled={listing} onClick={() => void discover(cursor)} className="mt-1 rounded px-2 py-1 underline">Показать ещё</button> : null}
    </details> : null}
    {state ? <div role="status" className="space-y-1"><p>{state.description}</p>
      {state.status === 'needsInput' ? <p>Выберите исходные файлы снова и отправьте прежний текст сообщения.</p> : null}
      <div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void read(state.clientRequestId)} className="rounded px-2 py-1 underline disabled:opacity-50">Обновить состояние</button>
        {canResume ? <button type="button" disabled={busy} onClick={() => void read(state.clientRequestId, true)} className="rounded bg-amber-100 px-2 py-1 font-medium disabled:opacity-50">Продолжить отправку</button> : null}
      </div>
    </div> : null}
    {statusError ? <p role="alert">{statusError.message}</p> : null}
    {statusError && state?.clientRequestId.toLowerCase() !== statusError.key.toLowerCase()
      ? <button type="button" disabled={busy} onClick={() => void read(statusError.key)}
        className="rounded px-2 py-1 underline">Повторить проверку</button> : null}
    {listError ? <div><p role="alert">{listError.message}</p>
      <button type="button" disabled={listing} onClick={() => void discover(listError.after)}
        className="rounded px-2 py-1 underline">Обновить список отправок</button>
    </div> : null}
  </div>;
}
