import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { internalChatApi } from './internalChatApi';
import { documentCopyTestSession } from '../test/documentCopySession';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  getApiBaseUrl: () => '/api',
  getAuthToken: () => null,
}));
vi.mock('./apiTransport', () => ({ apiFetch: fetchMock }));

it('cancels directory and task chat requests with their session', async () => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [] });
  const { signal } = new AbortController();
  await internalChatApi.getThreads(signal);
  await internalChatApi.getPeople(signal);
  await internalChatApi.openTask(101, signal);
  for (const route of ['threads', 'people']) {
    expect(fetchMock).toHaveBeenCalledWith(`/api/internal-chat/${route}`, expect.objectContaining({ cache: 'no-store', signal }));
  }
  expect(fetchMock).toHaveBeenCalledWith('/api/internal-chat/tasks/101', expect.objectContaining({ method: 'POST', signal }));
});

it('passes the history page cursor, search and abort signal to the chat request', async () => {
  fetchMock.mockReset();
  const page = { items: [], hasMore: false };
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => page });
  const controller = new AbortController();
  expect(await internalChatApi.getMessages(12, { beforeId: 25, search: 'draft', signal: controller.signal })).toEqual(page);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/internal-chat/threads/12/messages?beforeId=25&search=draft',
    expect.objectContaining({ signal: controller.signal }));
});

describe('internalChatApi.sendMessage', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: 7 }) });
  });

  it('sends the stable client request ID with text, reply and attachments', async () => {
    const file = new File(['document'], 'proof.txt', { type: 'text/plain' });
    const requestId = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';

    const controller = new AbortController();
    await internalChatApi.sendMessage(12, 'Ответ', [file], 4, [8], requestId, controller.signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/internal-chat/threads/12/messages');
    expect(options.method).toBe('POST');
    expect(options.signal).toBe(controller.signal);
    const body = options.body as FormData;
    expect(body.get('text')).toBe('Ответ');
    expect(body.get('clientRequestId')).toBe(requestId);
    expect(body.get('replyToMessageId')).toBe('4');
    expect(body.getAll('mentionUserIds')).toEqual(['8']);
    expect(body.get('files')).toBe(file);
    expect((options.headers as Headers).has('Content-Type')).toBe(false);
  });
});

describe('internalChatApi managed send continuation', () => {
  const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
  const waiting = { clientRequestId: key, status: 'waiting', automaticRecovery: true,
    retryAfter: null, message: null, description: 'Подготавливаются копии файлов.' };

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => waiting });
  });

  it('reads the saved send state without cache and propagates cancellation', async () => {
    const abort = new AbortController();
    expect(await internalChatApi.getSendStatus(12, key, abort.signal)).toEqual(waiting);
    expect(fetchMock).toHaveBeenCalledWith(`/api/internal-chat/threads/12/sends/${key}`,
      expect.objectContaining({ cache: 'no-store', signal: abort.signal }));
  });

  it('returns accepted multipart sends as pending state rather than a published message', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 202, json: async () => waiting });
    expect(await internalChatApi.sendMessage(12, 'Ответ', [new File(['document'], 'proof.txt')], null, [], key)).toEqual(waiting);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1].body as FormData).get('clientRequestId')).toBe(key);
  });

  it('accepts pending state when the server omits null message and retry fields', async () => {
    const paused = { clientRequestId: key, status: 'paused', automaticRecovery: false, description: 'Обработка приостановлена.' };
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => paused });
    const state = await internalChatApi.getSendStatus(12, key);
    expect(state.status).toBe('paused');
    expect(state.message).toBeUndefined();
    expect(state.retryAfter).toBeUndefined();
  });

  it('uses the bounded discovery cursor inside the selected thread', async () => {
    const page = { status: 'pending', items: [], nextAfterAttemptId: null };
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => page });
    const abort = new AbortController();
    expect(await internalChatApi.getPendingSends(12, { limit: 2, afterAttemptId: key, signal: abort.signal })).toEqual(page);
    expect(fetchMock).toHaveBeenCalledWith(`/api/internal-chat/threads/12/sends?limit=2&afterAttemptId=${key}`,
      expect.objectContaining({ cache: 'no-store', signal: abort.signal }));
  });

  it('resumes the existing identity without sending files or allocating a new identity', async () => {
    expect(await internalChatApi.resumeSend(12, key)).toEqual(waiting);
    const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/internal-chat/threads/12/sends/${key}/resume`);
    expect(options.method).toBe('POST');
    expect(options.body).toBeUndefined();
    expect((options.headers as Headers).has('Content-Type')).toBe(false);
  });

  it('preserves a friendly backend error instead of treating a failed continuation as a message', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503,
      text: async () => JSON.stringify({ message: 'Продолжение отправки временно недоступно.' }) });
    await expect(internalChatApi.resumeSend(12, key)).rejects.toMatchObject({
      status: 503, message: 'Продолжение отправки временно недоступно.',
    });
  });
});

describe('internalChatApi attachment access', () => {
  beforeEach(() => fetchMock.mockReset());

  it.each([401, 403, 404])('exposes HTTP %s when it cannot read the attachment', async (status) => {
    const blob = vi.fn();
    fetchMock.mockResolvedValue({ ok: false, status, blob });

    await expect(internalChatApi.getAttachmentBlob(7)).rejects.toMatchObject({
      status, message: 'Не удалось загрузить файл.',
    });
    expect(blob).not.toHaveBeenCalled();
  });

  it('suppresses the native download if file content finishes after cancellation', async () => {
    const controller = new AbortController();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => click.mockRestore());
    let resolve!: (content: Blob) => void;
    const blob = vi.fn(() => new Promise<Blob>(done => { resolve = done; }));
    fetchMock.mockResolvedValue({ ok: true, blob });
    const result = internalChatApi.downloadAttachment(
      { id: 7, fileName: 'Вложение.txt', contentType: 'text/plain', size: 7 }, controller.signal,
    );
    await vi.waitFor(() => expect(blob).toHaveBeenCalledOnce());
    controller.abort();
    resolve(new Blob(['fixture']));
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledWith('/api/internal-chat/attachments/7', expect.objectContaining({ signal: controller.signal }));
    expect(click).not.toHaveBeenCalled();
  });

  it('does not open a file whose content arrives after a different user signs in', async () => {
    const session = documentCopyTestSession();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:previous-session');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => { session.restore(); createUrl.mockRestore(); click.mockRestore(); });
    let resolve!: (value: Blob) => void;
    const blob = vi.fn(() => new Promise<Blob>(done => { resolve = done; }));
    fetchMock.mockResolvedValue({ ok: true, blob });
    const result = internalChatApi.downloadAttachment({ id: 7, fileName: 'Вложение.txt', contentType: 'text/plain', size: 7 });
    await vi.waitFor(() => expect(blob).toHaveBeenCalledOnce());
    session.replace('actor');
    resolve(new Blob(['fixture']));

    await expect(result).rejects.toThrow('Сессия изменилась');
    expect(createUrl).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('returns the current attachment after a token refresh for the same session', async () => {
    const session = documentCopyTestSession();
    onTestFinished(() => session.restore());
    const payload = new Blob(['fixture']);
    fetchMock.mockImplementationOnce(async () => {
      session.refresh();
      return { ok: true, blob: async () => payload };
    });

    expect(await internalChatApi.getAttachmentBlob(7)).toBe(payload);
    expect(fetchMock).toHaveBeenCalledWith('/api/internal-chat/attachments/7', expect.objectContaining({ cache: 'no-store' }));
  });
});
