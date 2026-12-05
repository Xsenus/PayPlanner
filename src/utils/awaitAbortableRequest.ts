export async function awaitAbortableRequest<T>(
  controller: AbortController,
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  let cancel!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
  });
  signal.addEventListener('abort', cancel, { once: true });
  const deadline = window.setTimeout(() => controller.abort(new Error(timeoutMessage)), timeoutMs);
  try {
    const result = await Promise.race([interrupted, request(signal)]);
    signal.throwIfAborted();
    return result;
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
  }
}
