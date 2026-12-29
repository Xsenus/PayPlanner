import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock3, Download, FileCheck2, Loader2, Paperclip, RotateCcw, XCircle } from 'lucide-react';

import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { ApiHttpFailure, apiService } from '../../services/api';
import type { PublicWorkOrderApproval, WorkOrderApprovalDecision } from '../../types';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { getExternalWorkOrderApprovalPublicId } from '../../utils/externalWorkOrderApprovalRoute';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { sameWorkOrderSnapshot, validWorkOrderSnapshot } from '../../utils/externalWorkOrderSnapshot';

const decisionTimeoutMs = 15_000;
const statusTimeoutMs = 10_000;
const attachmentGrantTimeoutMs = 10_000;
const attachmentDownloadTimeoutMs = 120_000;

async function requestWithDeadline<T>(
  owner: AbortSignal, timeoutMs: number, request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  owner.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(owner.reason);
  owner.addEventListener('abort', cancel, { once: true });
  const timeout = window.setTimeout(() => controller.abort(new DOMException('Время ожидания истекло.', 'TimeoutError')), timeoutMs);
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  try {
    return await Promise.race([cancelled, request(controller.signal)]);
  } finally {
    window.clearTimeout(timeout);
    owner.removeEventListener('abort', cancel);
  }
}

const decisionPresentation = {
  approved: { icon: CheckCircle2, title: 'Заказ-наряд согласован', panel: 'border-emerald-200 bg-emerald-50', iconColor: 'text-emerald-600' },
  revision_requested: { icon: RotateCcw, title: 'Заказ-наряд возвращён с замечаниями', panel: 'border-amber-200 bg-amber-50', iconColor: 'text-amber-600' },
  rejected: { icon: XCircle, title: 'Заказ-наряд отклонён', panel: 'border-rose-200 bg-rose-50', iconColor: 'text-rose-600' },
};

function isFinalDecision(status: string): status is WorkOrderApprovalDecision {
  return status === 'approved' || status === 'revision_requested' || status === 'rejected';
}

function checkPublicApproval(row: PublicWorkOrderApproval, publicId: string, current?: PublicWorkOrderApproval) {
  if (row?.publicId?.toLowerCase() !== publicId.toLowerCase() || !validWorkOrderSnapshot(row.snapshot)
    || (current && (row.recipientHint !== current.recipientHint || !sameWorkOrderSnapshot(row.snapshot, current.snapshot)))) {
    throw new Error('Получен ответ по другой версии заказ-наряда.');
  }
  const open = row.status === 'pending' || row.status === 'opened';
  if (open ? Boolean(row.decision || row.decisionAt || row.decisionComment)
    : !isFinalDecision(row.status) || row.status !== row.decision) {
    throw new Error('Не удалось подтвердить состояние заказ-наряда.');
  }
}

function formatMoney(value: number, currency: string) {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: currency || 'RUB',
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function readToken(publicId: string) {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const fromLink = hash.get('token')?.trim();
  const key = `pp:external-work-order:${publicId}`;
  if (fromLink) {
    sessionStorage.setItem(key, fromLink);
    window.history.replaceState(null, '', window.location.pathname);
    return fromLink;
  }
  return sessionStorage.getItem(key) ?? '';
}

function cancelAttachmentDownloads(downloads: Map<string, AbortController>) {
  for (const controller of downloads.values()) controller.abort();
  downloads.clear();
}

export function ExternalWorkOrderApprovalPage() {
  const publicId = useMemo(() => getExternalWorkOrderApprovalPublicId(), []);
  const [token] = useState(() => readToken(publicId));
  const { capture, isCurrent } = useAsyncOperationOwner(publicId);
  const decisionInFlight = useRef<AbortController | null>(null);
  const downloadsInFlight = useRef(new Map<string, AbortController>());
  const [approval, setApproval] = useState<PublicWorkOrderApproval | null>(null);
  const [loading, setLoading] = useState(true);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [canRetryOpening, setCanRetryOpening] = useState(false);
  const [submitting, setSubmitting] = useState<WorkOrderApprovalDecision | 'check' | null>(null);
  const [decisionCheckRequired, setDecisionCheckRequired] = useState(false);
  const [otp, setOtp] = useState('');
  const [comment, setComment] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachmentDownloads, setAttachmentDownloads] = useState(() => new Map<string, string | null>());
  const tokenStorageKey = `pp:external-work-order:${publicId}`;

  useEffect(() => {
    const epoch = capture();
    document.title = 'Согласование заказ-наряда';
    if (!publicId || !token) {
      setError('Ссылка недействительна или больше недоступна.');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    const isCurrentOpening = () => active && isCurrent(epoch);
    setLoading(true);
    setError(null);
    setCanRetryOpening(false);

    void awaitAbortableRequest(
      controller,
      (signal) => apiService.openPublicWorkOrderApproval(publicId, token, signal),
      statusTimeoutMs,
      'Проверка ссылки заняла слишком много времени.',
    ).then((result) => {
      if (!isCurrentOpening()) return;
      checkPublicApproval(result, publicId);
      setApproval(result);
      if (isFinalDecision(result.status)) sessionStorage.removeItem(tokenStorageKey);
    }).catch((err) => {
      if (!isCurrentOpening()) return;
      if (err instanceof ApiHttpFailure && err.status === 404) sessionStorage.removeItem(tokenStorageKey);
      setCanRetryOpening(!(err instanceof ApiHttpFailure) || err.status === 408 || err.status === 429 || err.status >= 500);
      setError(extractDisplayErrorMessage(err, 'Не удалось открыть заказ-наряд.'));
    }).finally(() => {
      if (isCurrentOpening()) setLoading(false);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [capture, isCurrent, openAttempt, publicId, token, tokenStorageKey]);

  useEffect(() => {
    const downloads = downloadsInFlight.current;
    return () => {
      decisionInFlight.current?.abort();
      cancelAttachmentDownloads(downloads);
    };
  }, []);

  const forgetToken = () => sessionStorage.removeItem(tokenStorageKey);

  const closeUnavailable = (message: string) => {
    cancelAttachmentDownloads(downloadsInFlight.current);
    setAttachmentDownloads(new Map());
    forgetToken();
    setApproval(null);
    setError(message);
  };

  const checkDecision = async (epoch: number, signal: AbortSignal) => {
    setSubmitting('check');
    setDecisionCheckRequired(true);
    setError(null);
    try {
      const latest = await requestWithDeadline(signal, statusTimeoutMs, (requestSignal) =>
        apiService.openPublicWorkOrderApproval(publicId, token, requestSignal));
      if (!isCurrent(epoch)) return;
      if (!approval) return;
      checkPublicApproval(latest, publicId, approval);
      if (isFinalDecision(latest.status)) {
        setApproval(latest);
        forgetToken();
      } else {
        setError('Решение пока не сохранено. Можно повторить отправку.');
      }
      setDecisionCheckRequired(false);
    } catch (err) {
      if (!isCurrent(epoch)) return;
      if (err instanceof ApiHttpFailure && err.status === 404) {
        closeUnavailable(extractDisplayErrorMessage(err, 'Ссылка недействительна или больше недоступна.'));
      } else {
        setError('Не удалось проверить решение. Проверьте статус ещё раз.');
      }
    }
  };

  const retryDecisionCheck = async () => {
    if (decisionInFlight.current) return;
    const epoch = capture();
    const controller = new AbortController();
    decisionInFlight.current = controller;
    try {
      await checkDecision(epoch, controller.signal);
    } finally {
      if (decisionInFlight.current === controller) decisionInFlight.current = null;
      if (isCurrent(epoch)) setSubmitting(null);
    }
  };

  const decide = async (decision: WorkOrderApprovalDecision) => {
    if (!approval || isFinalDecision(approval.status) || decisionInFlight.current || decisionCheckRequired) return;
    if (!confirmed) {
      setError('Подтвердите, что вы проверили состав и сумму заказ-наряда.');
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      setError('Введите шестизначный код из письма.');
      return;
    }
    if (decision === 'revision_requested' && !comment.trim()) {
      setError('Опишите, что нужно исправить.');
      return;
    }

    const epoch = capture();
    const controller = new AbortController();
    decisionInFlight.current = controller;
    setError(null);
    setSubmitting(decision);
    try {
      const result = await requestWithDeadline(controller.signal, decisionTimeoutMs, (signal) =>
        apiService.decidePublicWorkOrderApproval(publicId, {
          token,
          otp,
          decision,
          comment: comment.trim(),
        }, signal));
      if (!isCurrent(epoch)) return;
      if (result?.status !== decision || result.decision !== decision
        || result.publicId?.toLowerCase() !== publicId.toLowerCase() || result.version !== approval.snapshot.version) {
        await checkDecision(epoch, controller.signal);
        return;
      }
      setApproval((current) => current ? {
        ...current,
        status: result.status,
        decision: result.decision,
        decisionComment: result.comment,
        decisionAt: result.decisionAt,
      } : current);
      forgetToken();
    } catch (err) {
      if (!isCurrent(epoch)) return;
      if (!(err instanceof ApiHttpFailure) || err.status === 408 || err.status === 409 || err.status >= 500) {
        await checkDecision(epoch, controller.signal);
      } else if (err.status === 404) {
        closeUnavailable(extractDisplayErrorMessage(err, 'Ссылка недействительна или больше недоступна.'));
      } else {
        setError(extractDisplayErrorMessage(err, 'Не удалось сохранить решение.'));
      }
    } finally {
      if (decisionInFlight.current === controller) decisionInFlight.current = null;
      if (isCurrent(epoch)) setSubmitting(null);
    }
  };

  const downloadAttachment = async (attachment: NonNullable<PublicWorkOrderApproval['snapshot']['attachments']>[number]) => {
    const attachmentId = attachment.publicId;
    const downloads = downloadsInFlight.current;
    if (downloads.has(attachmentId)) return;
    const controller = new AbortController();
    const epoch = capture();
    const isCurrentDownload = () => isCurrent(epoch) && downloads.get(attachmentId) === controller;
    downloads.set(attachmentId, controller);
    setAttachmentDownloads(current => new Map(current).set(attachmentId, null));

    let errorMessage: string | null = null;
    try {
      const grant = await awaitAbortableRequest(
        controller,
        signal => apiService.createPublicWorkOrderAttachmentGrant(publicId, attachmentId, token, signal),
        attachmentGrantTimeoutMs,
        'Не удалось вовремя получить доступ к вложению. Нажмите на файл ещё раз.',
      );
      if (!isCurrentDownload()) return;
      const blob = await awaitAbortableRequest(
        controller,
        signal => apiService.downloadPublicWorkOrderAttachment(publicId, attachmentId, grant.grantToken, signal),
        attachmentDownloadTimeoutMs,
        'Скачивание вложения заняло слишком много времени. Нажмите на файл ещё раз.',
      );
      if (isCurrentDownload()) downloadBlob(blob, attachment.fileName);
    } catch (err) {
      errorMessage = extractDisplayErrorMessage(err, 'Не удалось скачать вложение.');
    } finally {
      if (isCurrentDownload()) {
        downloads.delete(attachmentId);
        setAttachmentDownloads(current => {
          const next = new Map(current);
          if (errorMessage) next.set(attachmentId, errorMessage);
          else next.delete(attachmentId);
          return next;
        });
      }
    }
  };

  if (loading) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <div className="flex items-center gap-3 text-slate-600"><Loader2 className="h-5 w-5 animate-spin" /> Проверяем ссылку…</div>
      </main>
    );
  }

  if (!approval) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <section className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <FileCheck2 className="mx-auto h-10 w-10 text-rose-500" />
          <h1 className="mt-3 text-xl font-semibold text-slate-900">{canRetryOpening ? 'Не удалось проверить ссылку' : 'Заказ-наряд недоступен'}</h1>
          <p className="mt-2 text-sm text-slate-600" role="alert">{error}</p>
          {canRetryOpening ? (
            <button type="button" onClick={() => setOpenAttempt((current) => current + 1)}
              className="mt-4 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
              Повторить
            </button>
          ) : null}
        </section>

      </main>
    );
  }

  const snapshot = approval.snapshot;
  const status = approval.status;
  const outcome = isFinalDecision(status) ? decisionPresentation[status] : null;
  const OutcomeIcon = outcome?.icon;
  const decisionDisabled = Boolean(submitting) || decisionCheckRequired;

  return (
    <main className="min-h-screen bg-slate-50 px-3 py-5 sm:px-5">
      <div className="mx-auto max-w-4xl space-y-3">
        <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-[0.14em] text-blue-600">{snapshot.organizationName}</div>
              <h1 className="mt-1 text-xl font-semibold text-slate-950 sm:text-2xl">{snapshot.title}</h1>
              <p className="mt-1 text-sm text-slate-500">
                Версия {snapshot.version} · {snapshot.clientName || 'Клиент'} · {snapshot.caseTitle}
              </p>
            </div>
            <div className="rounded-xl bg-blue-50 px-4 py-2 text-right">
              <div className="text-xs text-blue-700">Итого</div>
              <div className="text-lg font-bold text-blue-950">{formatMoney(snapshot.totalAmount, snapshot.currency)}</div>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
            <Clock3 className="h-4 w-4" /> Ссылка действует до {formatDate(approval.expiresAt)}
          </div>
        </header>

        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">Состав услуг</div>
          <div className="divide-y divide-slate-100">
            {snapshot.items.map((item, index) => (
              <article key={`${item.serviceName}-${index}`} className="grid gap-2 p-4 sm:grid-cols-[1fr_auto]">
                <div>
                  <h2 className="font-semibold text-slate-900">{item.serviceName}</h2>
                  {item.description ? <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{item.description}</p> : null}
                  {item.dueDate ? <p className="mt-1 text-xs text-slate-500">Срок: {formatDate(item.dueDate)}</p> : null}
                </div>
                <div className="text-left sm:text-right">
                  <div className="font-semibold text-slate-900">{formatMoney(item.totalAmount, snapshot.currency)}</div>
                  <div className="text-xs text-slate-500">{item.quantity} × {formatMoney(item.unitPrice, snapshot.currency)}</div>
                </div>
              </article>
            ))}
          </div>
        </section>

        {snapshot.attachments?.length ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Paperclip className="h-4 w-4 text-blue-600" /> Документы к согласованию
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {snapshot.attachments.map((attachment) => {
                const downloadError = attachmentDownloads.get(attachment.publicId);
                const downloading = downloadError === null;
                return (
                  <div key={attachment.publicId} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => void downloadAttachment(attachment)}
                      disabled={downloading}
                      className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-slate-200 px-3 py-3 text-left hover:border-blue-300 hover:bg-blue-50/40 disabled:opacity-60">
                      {downloading
                        ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-blue-600" />
                        : <Download className="h-5 w-5 shrink-0 text-blue-600" />}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-slate-800">{attachment.fileName}</span>
                        <span className="block text-xs text-slate-500">{Math.max(1, Math.ceil(attachment.sizeBytes / 1024))} КБ · доступ на 5 минут</span>
                      </span>
                    </button>
                    {downloadError ? <p role="alert" className="mt-2 text-sm text-rose-800">{downloadError}</p> : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {outcome && OutcomeIcon ? (
          <section className={`rounded-2xl border p-5 shadow-sm ${outcome.panel}`}>
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              <OutcomeIcon className={`h-5 w-5 ${outcome.iconColor}`} />
              {outcome.title}
            </div>
            <p className="mt-1 text-sm text-slate-600">Решение зафиксировано {formatDate(approval.decisionAt)}.</p>
            {approval.decisionComment ? <p className="mt-3 whitespace-pre-wrap rounded-lg bg-white/70 p-3 text-sm text-slate-700">{approval.decisionComment}</p> : null}
          </section>
        ) : (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <h2 className="font-semibold text-slate-900">Подтверждение решения</h2>
            <p className="mt-1 text-sm text-slate-500">Код отправлен на {approval.recipientHint}. После решения изменить эту версию будет нельзя.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-[180px_1fr]">
              <label className="text-sm font-medium text-slate-700">
                Код из письма
                <input
                  value={otp}
                  disabled={decisionDisabled}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-center text-lg tracking-[0.3em] focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Замечания
                <textarea
                  value={comment}
                  disabled={decisionDisabled}
                  onChange={(event) => setComment(event.target.value)}
                  maxLength={2000}
                  rows={3}
                  placeholder="Обязательно при возврате на доработку"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </label>
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
              <SystemCheckbox type="checkbox" checked={confirmed} disabled={decisionDisabled} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300" />
              Я проверил(а) состав услуг, сроки и итоговую сумму этой версии заказ-наряда.
            </label>
            {error ? <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div> : null}
            {decisionCheckRequired ? (
              <button type="button" disabled={Boolean(submitting)} onClick={() => void retryDecisionCheck()}
                className="mt-3 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
                {submitting === 'check' ? 'Проверяем решение…' : 'Проверить статус решения'}
              </button>
            ) : null}
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => void decide('rejected')}
                disabled={decisionDisabled}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-rose-300 px-4 py-2.5 text-sm font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-50">
                {submitting === 'rejected' ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />} Отклонить
              </button>
              <button
                type="button"
                onClick={() => void decide('revision_requested')}
                disabled={decisionDisabled}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-300 px-4 py-2.5 text-sm font-semibold text-amber-800 hover:bg-amber-50 disabled:opacity-50">
                {submitting === 'revision_requested' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Вернуть с замечаниями
              </button>
              <button
                type="button"
                onClick={() => void decide('approved')}
                disabled={decisionDisabled}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {submitting === 'approved' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Согласовать
              </button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
