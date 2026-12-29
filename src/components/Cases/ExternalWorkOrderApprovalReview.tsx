import { useEffect, useId, useRef, useState } from 'react';
import { FileCheck2, History, Send } from 'lucide-react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type {
  ExternalWorkOrderApprovalHistory, ExternalWorkOrderApprovalInput,
  ExternalWorkOrderApprovalPreview as ApprovalPreview,
} from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { matchesPreview, validApprovalPage, type PreviewDocument } from '../../utils/externalWorkOrderSnapshot';

const approvalReadTimeoutMs = 10_000;

const approvalStatusLabels: Record<string, string> = {
  pending: 'Отправлено',
  opened: 'Открыто клиентом',
  approved: 'Согласовано',
  revision_requested: 'Есть замечания',
  rejected: 'Отклонено клиентом',
  revoked: 'Отозвано',
  expired: 'Срок истёк',
  locked: 'Заблокировано',
  delivery_failed: 'Не доставлено',
};

export function ExternalWorkOrderApprovalStatusLabel({ status }: { status: string }) {
  return Object.hasOwn(approvalStatusLabels, status) ? approvalStatusLabels[status] : 'Статус не подтверждён';
}

type ReviewProps = {
  caseId: number;
  captureOwner: () => DocumentDeliveryRead | null;
  formatDate: (value?: string | null) => string;
};

export function ExternalWorkOrderApprovalPreview({
  caseId, captureOwner, formatDate, request, disabled, saving, hasPreviousVersion, onSend,
  previousVersion = 0, documents = [],
}: ReviewProps & {
  request: ExternalWorkOrderApprovalInput;
  disabled: boolean;
  saving: boolean;
  hasPreviousVersion: boolean;
  previousVersion?: number;
  documents?: PreviewDocument[];
  onSend: (request: ExternalWorkOrderApprovalInput, preview: ApprovalPreview, signal: AbortSignal) => Promise<boolean>;
}) {
  const [preview, setPreview] = useState<ApprovalPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  const openPreview = async () => {
    const owner = captureOwner();
    if (!owner || pending.current || disabled || saving) return;
    const controller = new AbortController();
    pending.current = controller;
    const isCurrent = () => pending.current === controller && owner.isCurrent();
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await awaitAbortableRequest(
        controller,
        (signal) => apiService.previewExternalWorkOrderApproval(caseId, request, signal),
        approvalReadTimeoutMs,
        'Предпросмотр заказ-наряда занял слишком много времени.',
      );
      if (!isCurrent()) return;
      if (!matchesPreview(request, result, previousVersion, documents)) {
        setError('Не удалось подтвердить версию заказ-наряда, получателя или вложения. Обновите предпросмотр.');
      } else setPreview(result);
    } catch (cause) {
      if (isCurrent()) setError(extractDisplayErrorMessage(cause, 'Не удалось открыть предпросмотр заказ-наряда.'));
    } finally {
      if (isCurrent()) setLoading(false);
      if (pending.current === controller) pending.current = null;
    }
  };

  const send = async () => {
    const owner = captureOwner();
    if (!preview || !owner || pending.current || disabled || saving
      || !matchesPreview(request, preview, previousVersion, documents)) return;
    const controller = new AbortController();
    pending.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    try {
      const attempted = await onSend(request, preview, controller.signal);
      if (attempted && isCurrent()) setPreview(null);
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };

  const snapshot = preview?.snapshot;
  const money = (value: number, currency: string) => formatCurrencySmart(value, { currency }).full;
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void openPreview()} disabled={disabled || saving || loading}
          className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
          <FileCheck2 className="h-4 w-4" />{loading ? 'Загружаем…' : preview ? 'Обновить предпросмотр' : 'Предпросмотр'}
        </button>
        <button type="button" onClick={() => void send()} disabled={disabled || saving || loading || !preview}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
          <Send className="h-4 w-4" />{saving ? 'Отправляем…' : hasPreviousVersion ? 'Отправить новую версию' : 'Отправить'}
        </button>
      </div>
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
      {preview && snapshot ? (
        <section aria-label="Предпросмотр отправляемой версии" className="rounded-lg border border-blue-200 bg-white p-3 text-sm text-slate-700">
          <h4 className="font-semibold text-slate-950">Версия {snapshot.version} · {snapshot.title}</h4>
          <p className="break-words">Получатель: {preview.recipientName} · {preview.recipientEmail} · {preview.recipientType === 'representative' ? 'представитель' : 'клиент'}</p>
          <p>{[snapshot.organizationName, snapshot.clientName, snapshot.caseTitle, snapshot.caseNumber].filter(Boolean).join(' · ')}</p>
          <p className="mt-2 font-semibold">Итого: {money(snapshot.totalAmount, snapshot.currency)}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {snapshot.items.map((item, index) => (
              <li key={`${item.serviceName}-${index}`}>
                {item.serviceName} · {item.quantity} × {money(item.unitPrice, snapshot.currency)} · {money(item.totalAmount, snapshot.currency)}
                {item.description ? <p className="whitespace-pre-wrap text-slate-600">{item.description}</p> : null}
                {item.dueDate ? <p className="text-slate-600">Срок: {formatDate(item.dueDate)}</p> : null}
              </li>
            ))}
          </ul>
          {snapshot.attachments?.length ? (
            <ul aria-label="Вложения" className="mt-2 list-disc space-y-1 pl-5">
              {snapshot.attachments.map((attachment, index) => (
                <li key={`${attachment.fileName}-${index}`} className="break-all">{attachment.fileName} · {Math.max(1, Math.ceil(attachment.sizeBytes / 1024))} КБ</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function ExternalWorkOrderApprovalHistoryPanel({ caseId, captureOwner, formatDate }: ReviewProps) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<ExternalWorkOrderApprovalHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  const loadHistory = async (beforeVersion?: number) => {
    const owner = captureOwner();
    if (!owner || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const isCurrent = () => pending.current === controller && owner.isCurrent();
    setLoading(true);
    setError(null);
    try {
      const result = await awaitAbortableRequest(
        controller,
        (signal) => apiService.getExternalWorkOrderApprovalHistory(caseId, beforeVersion, signal),
        approvalReadTimeoutMs,
        'Загрузка истории согласования заняла слишком много времени.',
      );
      if (!isCurrent()) return;
      if (!validApprovalPage(result, beforeVersion, beforeVersion === undefined ? [] : history?.items)) {
        throw new Error('Не удалось подтвердить порядок версий согласования.');
      }
      setHistory((current) => ({
        items: beforeVersion === undefined ? result.items : [...(current?.items ?? []), ...result.items],
        nextBeforeVersion: result.nextBeforeVersion,
      }));
    } catch (cause) {
      if (isCurrent()) setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить историю согласования.'));
    } finally {
      if (isCurrent()) setLoading(false);
      if (pending.current === controller) pending.current = null;
    }
  };

  return (
    <div className="mt-3 border-t border-blue-100 pt-3 text-sm">
      <button type="button" aria-expanded={expanded} aria-controls={panelId} onClick={() => {
        setExpanded(!expanded);
        if (!expanded && !history) void loadHistory();
      }} className="inline-flex items-center gap-2 font-semibold text-blue-700 hover:underline">
        <History className="h-4 w-4" /> История версий
      </button>
      <div id={panelId} hidden={!expanded} className="mt-2 space-y-2">
        {loading ? <p role="status" className="text-slate-600">Загружаем историю…</p> : null}
        {error ? <p role="alert" className="text-rose-700">{error}</p> : null}
        {history?.items.length === 0 ? <p className="text-slate-600">Версий пока нет.</p> : null}
        {history?.items.length ? (
          <ol className="space-y-1 text-slate-700">
            {history.items.map((item) => (
              <li key={item.publicId} className="rounded-lg border border-blue-100 bg-white px-3 py-2">
                <p className="font-semibold text-slate-900">Версия {item.version} · <ExternalWorkOrderApprovalStatusLabel status={item.status} /></p>
                <p className="break-words">{item.recipientName} · {item.recipientEmail}</p>
                <p className="text-slate-600">Создана {formatDate(item.createdAt)} · ссылка до {formatDate(item.expiresAt)}</p>
                {item.decisionAt ? <p>Решение от {formatDate(item.decisionAt)}</p> : null}
                {item.decisionComment ? <p className="whitespace-pre-wrap break-words">{item.decisionComment}</p> : null}
              </li>
            ))}
          </ol>
        ) : null}
        {!loading && (error || history?.nextBeforeVersion != null) ? (
          <button type="button" onClick={() => void loadHistory(history?.nextBeforeVersion ?? undefined)}
            className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 font-semibold text-blue-700 hover:bg-blue-50">
            {error ? 'Повторить' : 'Ещё версии'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
