import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { DialogContext, type AlertOptions, type ConfirmOptions, type DialogContextValue, type DialogVariant, type PromptOptions } from './dialogContextCore';

interface ConfirmRequest extends ConfirmOptions {
  resolve: (result: boolean) => void;
}

interface AlertRequest extends AlertOptions {
  resolve: () => void;
}

interface PromptRequest extends PromptOptions {
  value: string;
  resolve: (result: string | null) => void;
}

function toConfirmOptions(options: ConfirmOptions | string): ConfirmOptions {
  if (typeof options === 'string') {
    return { title: 'Подтверждение', description: options, variant: 'primary' };
  }
  return options;
}

function toAlertOptions(options: AlertOptions | string): AlertOptions {
  if (typeof options === 'string') {
    return { title: 'Уведомление', description: options, variant: 'primary' };
  }
  return options;
}

function toPromptOptions(options: PromptOptions | string): PromptOptions {
  if (typeof options === 'string') {
    return { title: 'Введите значение', label: options };
  }
  return options;
}

function variantButtonClass(variant: DialogVariant): string {
  switch (variant) {
    case 'danger':
    case 'error':
      return 'bg-red-600 hover:bg-red-700';
    case 'success':
      return 'bg-emerald-600 hover:bg-emerald-700';
    default:
      return 'bg-blue-600 hover:bg-blue-700';
  }
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [alertRequest, setAlertRequest] = useState<AlertRequest | null>(null);
  const [promptRequest, setPromptRequest] = useState<PromptRequest | null>(null);
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  const confirmCancelButtonRef = useRef<HTMLButtonElement>(null);
  const alertDialogRef = useRef<HTMLDivElement>(null);
  const alertButtonRef = useRef<HTMLButtonElement>(null);
  const promptDialogRef = useRef<HTMLFormElement>(null);
  const promptInitialFocusRef = useRef<HTMLElement | null>(null);
  const ownedConfirmations = useRef(new Set<() => void>());
  const ownedPrompts = useRef(new Set<() => void>());
  useEffect(() => {
    const pending = ownedConfirmations.current;
    const prompts = ownedPrompts.current;
    return () => { for (const abandon of [...pending, ...prompts]) abandon(); };
  }, []);

  const confirm = useCallback((options: ConfirmOptions | string) => {
    return new Promise<boolean>((resolve) => {
      const parsed = toConfirmOptions(options);
      const signal = parsed.signal;
      if (!signal) { setConfirmRequest({ ...parsed, resolve }); return; }
      if (signal.aborted) { resolve(false); return; }
      let settled = false;
      const abandon = () => cancel();
      const settle = (approved: boolean) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        ownedConfirmations.current.delete(abandon);
        resolve(approved);
      };
      const cancel = () => {
        settle(false);
        setConfirmRequest(current => current === request ? null : current);
      };
      const request: ConfirmRequest = { ...parsed, resolve: settle };
      ownedConfirmations.current.add(abandon);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      setConfirmRequest(request);
    });
  }, []);

  const alert = useCallback((options: AlertOptions | string) => {
    return new Promise<void>((resolve) => {
      setAlertRequest({ ...toAlertOptions(options), resolve });
    });
  }, []);

  const prompt = useCallback((options: PromptOptions | string) => {
    return new Promise<string | null>((resolve) => {
      const promptOptions = toPromptOptions(options);
      const signal = promptOptions.signal;
      if (!signal) {
        setPromptRequest({ ...promptOptions, value: promptOptions.defaultValue ?? '', resolve });
        return;
      }
      if (signal.aborted) { resolve(null); return; }
      let settled = false;
      const abandon = () => cancel();
      const settle = (result: string | null) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        ownedPrompts.current.delete(abandon);
        resolve(result);
      };
      const cancel = () => {
        settle(null);
        // Editing clones the request; the resolver identifies its original owner.
        setPromptRequest(current => current?.resolve === settle ? null : current);
      };
      const request: PromptRequest = {
        ...promptOptions,
        value: promptOptions.defaultValue ?? '',
        resolve: settle,
      };
      ownedPrompts.current.add(abandon);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) { cancel(); return; }
      setPromptRequest(request);
    });
  }, []);

  const value = useMemo<DialogContextValue>(() => ({ confirm, alert, prompt }), [alert, confirm, prompt]);

  const cancelConfirmRequest = () => {
    setConfirmRequest((current) => {
      current?.resolve(false);
      return null;
    });
  };

  const acceptConfirmRequest = () => {
    setConfirmRequest((current) => {
      current?.resolve(true);
      return null;
    });
  };

  const closeAlertRequest = () => {
    setAlertRequest((current) => {
      current?.resolve();
      return null;
    });
  };

  const cancelPromptRequest = () => {
    if (!promptRequest) return;
    promptRequest.resolve(null);
    setPromptRequest(null);
  };

  const handleConfirmKeyDown = useModalFocusTrap(
    confirmDialogRef,
    confirmRequest !== null,
    cancelConfirmRequest,
    confirmCancelButtonRef,
  );
  const handleAlertKeyDown = useModalFocusTrap(
    alertDialogRef,
    alertRequest !== null,
    closeAlertRequest,
    alertButtonRef,
  );
  const handlePromptKeyDown = useModalFocusTrap(
    promptDialogRef,
    promptRequest !== null,
    cancelPromptRequest,
    promptInitialFocusRef,
  );

  const handlePromptSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!promptRequest) return;
    promptRequest.resolve(promptRequest.value);
    setPromptRequest(null);
  };

  return (
    <DialogContext.Provider value={value}>
      {children}
      {confirmRequest
        ? createPortal(
            <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-900/40 p-4">
              <div
                ref={confirmDialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={confirmRequest.title}
                onKeyDown={handleConfirmKeyDown}
                className="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-2xl bg-white shadow-xl">
                <div className="shrink-0 border-b border-slate-200 px-6 py-4">
                  <h2 className="text-lg font-semibold text-slate-900">{confirmRequest.title}</h2>
                </div>
                <div className="min-h-0 space-y-3 overflow-y-auto px-6 py-4">
                  {confirmRequest.description ? <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">{confirmRequest.description}</p> : null}
                  {confirmRequest.content}
                </div>
                <div className="flex shrink-0 items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
                  <button
                    ref={confirmCancelButtonRef}
                    type="button"
                    onClick={cancelConfirmRequest}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">
                    {confirmRequest.cancelLabel ?? 'Отмена'}
                  </button>
                  <button
                    type="button"
                    onClick={acceptConfirmRequest}
                    className={`rounded-lg px-4 py-2 text-sm font-semibold text-white ${variantButtonClass(confirmRequest.variant ?? 'primary')}`}>
                    {confirmRequest.confirmLabel ?? 'Подтвердить'}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {alertRequest
        ? createPortal(
            <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-900/40 p-4">
              <div
                ref={alertDialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={alertRequest.title ?? 'Уведомление'}
                onKeyDown={handleAlertKeyDown}
                className="w-full max-w-md rounded-2xl bg-white shadow-xl">
                <div className="border-b border-slate-200 px-6 py-4">
                  <h2 className="text-lg font-semibold text-slate-900">{alertRequest.title ?? 'Уведомление'}</h2>
                </div>
                <div className="px-6 py-4">
                  <p className="text-sm text-slate-600">{alertRequest.description}</p>
                </div>
                <div className="flex items-center justify-end border-t border-slate-200 px-6 py-4">
                  <button
                    ref={alertButtonRef}
                    type="button"
                    onClick={closeAlertRequest}
                    className={`rounded-lg px-4 py-2 text-sm font-semibold text-white ${variantButtonClass(alertRequest.variant ?? 'primary')}`}>
                    {alertRequest.confirmLabel ?? 'ОК'}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {promptRequest
        ? createPortal(
            <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-900/40 p-4">
              <form
                ref={promptDialogRef}
                onSubmit={handlePromptSubmit}
                onKeyDown={handlePromptKeyDown}
                role="dialog"
                aria-modal="true"
                aria-label={promptRequest.title}
                className="w-full max-w-md rounded-2xl bg-white shadow-xl">
                <div className="border-b border-slate-200 px-6 py-4">
                  <h2 className="text-lg font-semibold text-slate-900">{promptRequest.title}</h2>
                </div>
                <div className="space-y-3 px-6 py-4">
                  {promptRequest.description ? <p className="text-sm text-slate-600">{promptRequest.description}</p> : null}
                  <label className="block">
                    <span className="mb-2 block text-sm font-medium text-slate-700">{promptRequest.label ?? 'Значение'}</span>
                    {promptRequest.multiline ? (
                      <textarea
                        ref={(element) => {
                          promptInitialFocusRef.current = element;
                        }}
                        value={promptRequest.value}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          setPromptRequest((current) => (current ? { ...current, value: nextValue } : current));
                        }}
                        placeholder={promptRequest.placeholder}
                        rows={4}
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    ) : (
                      <input
                        ref={(element) => {
                          promptInitialFocusRef.current = element;
                        }}
                        type={promptRequest.inputType ?? 'text'}
                        value={promptRequest.value}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          setPromptRequest((current) => (current ? { ...current, value: nextValue } : current));
                        }}
                        placeholder={promptRequest.placeholder}
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    )}
                  </label>
                </div>
                <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
                  <button
                    type="button"
                    onClick={cancelPromptRequest}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">
                    {promptRequest.cancelLabel ?? 'Отмена'}
                  </button>
                  <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
                    {promptRequest.confirmLabel ?? 'Подтвердить'}
                  </button>
                </div>
              </form>
            </div>,
            document.body,
          )
        : null}
    </DialogContext.Provider>
  );
}
