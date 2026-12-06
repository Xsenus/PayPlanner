export async function awaitAbortableRequest<T>(
  controller: AbortController,
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  ownerSignal?: AbortSignal,
): Promise<T> {
  const { signal } = controller;
  ownerSignal?.throwIfAborted();
  signal.throwIfAborted();
  let cancel!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
  });
  signal.addEventListener('abort', cancel, { once: true });
  const cancelWithOwner = () => controller.abort(ownerSignal?.reason);
  ownerSignal?.addEventListener('abort', cancelWithOwner, { once: true });
  const deadline = window.setTimeout(() => controller.abort(new Error(timeoutMessage)), timeoutMs);
  try {
    const result = await Promise.race([interrupted, request(signal)]);
    signal.throwIfAborted();
    return result;
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
    ownerSignal?.removeEventListener('abort', cancelWithOwner);
  }
}
