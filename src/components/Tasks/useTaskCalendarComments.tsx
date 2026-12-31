import { useRef, useState } from 'react';
import { useDialog } from '../../hooks/useDialog';
import { useDocumentDeliveryOwner, type DocumentDeliveryOperation, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import type { TaskJournalComment } from '../../utils/taskJournalStore';

type Options = {
  taskId: number | null;
  currentUserId: number | null;
  context: string;
  formatDateTime: (value: string) => string;
  onRevoked: (comment: TaskJournalComment) => void;
};

type PreviewState = {
  owner: DocumentDeliveryRead;
  preview?: Awaited<ReturnType<typeof apiService.getTaskCalendarCommentPreview>>;
  error?: string;
};

export function useTaskCalendarComments({ taskId, currentUserId, context, formatDateTime, onRevoked }: Options) {
  const { confirm } = useDialog();
  const toast = useToast();
  const { begin, capture, busy, kind } = useDocumentDeliveryOwner(JSON.stringify([taskId, currentUserId, context]));
  const [state, setState] = useState<PreviewState | null>(null);
  const read = useRef<DocumentDeliveryOperation | null>(null);
  const current = state?.owner.isCurrent() ? state : null;
  const preview = current?.preview;
  const previewIds = preview && new Set(preview.comments.map(item => item.id));

  const clearPreview = () => {
    // A new comment or a successful revocation changes which whole entries fit.
    read.current?.finish();
    read.current = null;
    setState(null);
  };

  const isAllowed = (comment: TaskJournalComment) =>
    Number.isSafeInteger(comment.id) && comment.id > 0 && comment.taskJournalItemId === taskId
    && comment.kind === 'comment' && comment.isExternalCalendarVisible === true;

  const load = async () => {
    const owner = capture();
    if (!taskId || !currentUserId || !owner) return;
    const operation = begin('preview');
    if (!operation) return;
    read.current = operation;
    setState(null);
    try {
      const result = await apiService.getTaskCalendarCommentPreview(taskId);
      if (!operation.isCurrent()) return;
      if (typeof result.truncated !== 'boolean' || !Array.isArray(result.comments) || !result.comments.every(isAllowed)) {
        setState({ owner, error: 'Не удалось проверить состав комментариев. Обновите предпросмотр.' });
        return;
      }
      setState({ owner, preview: result });
    } catch {
      if (operation.isCurrent()) setState({ owner, error: 'Не удалось загрузить предпросмотр. Проверьте доступ к задаче и повторите попытку.' });
    } finally {
      if (read.current === operation) read.current = null;
      operation.finish();
    }
  };

  const canRevoke = (comment: TaskJournalComment) =>
    Boolean(taskId && currentUserId && isAllowed(comment) && comment.authorUserId === currentUserId
      && (!comment.externalSource || comment.externalSource === 'crm'));

  const revoke = async (comment: TaskJournalComment) => {
    const owner = capture();
    if (!taskId || !owner || !canRevoke(comment)) return;
    const operation = begin('revoke');
    if (!operation) return;
    try {
      const approved = await confirm({
        title: 'Отозвать разрешение для комментария?',
        description: 'Комментарий останется в CRM. Из описания события он исчезнет после успешной синхронизации.',
        confirmLabel: 'Отозвать разрешение',
        cancelLabel: 'Отмена',
        variant: 'danger',
      });
      if (!approved || !operation.isCurrent()) return;
      const updated = await apiService.revokeTaskCalendarComment(taskId, comment.id);
      if (!operation.isCurrent()) return;
      if (updated.taskJournalItemId !== taskId || updated.id !== comment.id || updated.kind !== 'comment'
        || updated.authorUserId !== currentUserId || updated.isExternalCalendarVisible !== false) {
        setState({ owner, error: 'Сервер не подтвердил отзыв разрешения. Обновите предпросмотр.' });
        return;
      }
      clearPreview();
      onRevoked(updated);
      toast.success('Разрешение отозвано. Описание события обновится после успешной синхронизации.', 'Журнал задач');
    } catch {
      if (operation.isCurrent()) setState({ owner, error: 'Не удалось подтвердить отзыв разрешения. Обновите предпросмотр.' });
    } finally {
      operation.finish();
    }
  };

  // The history is limited to 200 rows and the preview to the description size.
  // Offer the action in either list without duplicating controls for the same row.
  const revokeButton = (comment: TaskJournalComment, inPreview = false) => {
    if (!canRevoke(comment) || (!inPreview && previewIds?.has(comment.id))) return null;
    return (
      <button type="button" disabled={busy} onClick={() => void revoke(comment)}
        className="mt-1 rounded-md bg-white px-2 py-1 text-xs font-semibold text-rose-700 ring-1 ring-rose-200 disabled:opacity-50">
        Отозвать разрешение
      </button>
    );
  };

  const panel = taskId && currentUserId ? (
    <div className="my-2 space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void load()} aria-expanded={Boolean(preview)}
          className="rounded-lg border border-cyan-200 px-3 py-1.5 font-semibold text-cyan-800 disabled:opacity-60">
          {kind === 'preview' ? 'Загружаем предпросмотр…'
            : preview || current?.error ? 'Обновить предпросмотр' : 'Предпросмотр комментариев в календаре'}
        </button>
        {preview || kind === 'preview' ? (
          <button type="button" onClick={clearPreview} disabled={kind === 'revoke'} className="px-2 text-slate-600 underline">
            Скрыть предпросмотр
          </button>
        ) : null}
      </div>
      {current?.error && <p role="alert" className="text-rose-700">{current.error}</p>}
      {preview && (
        <section aria-label="Комментарии в описании события" className="space-y-2 rounded-xl border border-cyan-200 bg-cyan-50/40 p-3">
          <p className="font-semibold">Комментариев в описании события — {preview.comments.length}</p>
          {preview.truncated ? (
            <p role="status" className="text-amber-800">Не все разрешённые комментарии поместились. Лимит описания — 7000 символов. Комментарии включаются только целиком.</p>
          ) : !preview.comments.length ? <p>Нет комментариев, разрешённых для внешнего календаря.</p> : null}
          <ul className="max-h-64 space-y-2 overflow-y-auto">
            {preview.comments.map(comment => (
              <li key={comment.id} className="rounded-lg bg-white p-2">
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="font-semibold">{comment.authorName}</span>
                  <time dateTime={comment.createdAt} className="text-slate-500">{formatDateTime(comment.createdAt)}</time>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words">{comment.text}</p>
                {revokeButton(comment, true)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  ) : null;

  return { panel, clearPreview, revokeButton };
}
