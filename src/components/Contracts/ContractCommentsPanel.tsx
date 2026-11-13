import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService, type ContractCommentDto, type PagedResult } from '../../services/api';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

const MAXIMUM_TEXT_LENGTH = 4000;

export function ContractCommentsPanel({ contractId, canPost, onOpenDiscussion }: {
  contractId: number;
  canPost: boolean;
  onOpenDiscussion?: () => void;
}) {
  const preview = onOpenDiscussion !== undefined;
  const headingId = useId();
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const timeZoneId = useUserTimeZone();
  const owner = useDocumentDeliveryOwner(JSON.stringify([contractId, canPost]));
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [postError, setPostError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    key: string;
    outcome: { data: PagedResult<ContractCommentDto> } | { error: string };
  } | null>(null);
  const { capture, scope } = owner;
  const key = JSON.stringify([scope, page, revision]);
  const outcome = result?.key === key ? result.outcome : null;

  useEffect(() => {
    if (preview && composerOpen && canPost) inputRef.current?.focus();
  }, [preview, composerOpen, canPost]);

  useEffect(() => {
    const read = capture();
    if (!read) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && read.isCurrent();
    void apiService.getContractComments(contractId, page, { signal: controller.signal }).then(data => {
      if (!isCurrent()) return;
      if (data.items.some(comment => comment.contractId !== contractId)) {
        throw new Error('CRM вернула комментарии другого договора.');
      }
      setResult({ key, outcome: { data } });
    }).catch(error => {
      if (isCurrent()) setResult({ key, outcome: { error: extractDisplayErrorMessage(error, 'Не удалось загрузить комментарии.') } });
    });
    return () => controller.abort();
  }, [capture, contractId, key, page]);

  const postComment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const content = text.trim();
    if (!canPost || !content || content.length > MAXIMUM_TEXT_LENGTH) return;
    const operation = owner.begin('contract-comment');
    if (!operation) return;
    setPostError(null);
    try {
      const comment = await apiService.createContractComment(contractId, content);
      if (!operation.isCurrent()) return;
      if (comment.contractId !== contractId || !(comment.id > 0)) {
        throw new Error('CRM не подтвердила сохранение комментария.');
      }
      setText('');
      setPage(1);
      setRevision(value => value + 1);
    } catch (error) {
      if (operation.isCurrent()) setPostError(extractDisplayErrorMessage(error, 'Не удалось сохранить комментарий.'));
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded border bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {preview ? <h3 id={headingId} className="font-semibold">Примечания к договору</h3>
          : <h2 id={headingId} className="font-semibold">Комментарии к договору</h2>}
        {preview && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-blue-700">
            {canPost && !composerOpen && (
              <button type="button" onClick={() => setComposerOpen(true)} className="hover:underline">Добавить примечание</button>
            )}
            <button type="button" onClick={onOpenDiscussion} className="hover:underline">Все комментарии</button>
          </div>
        )}
      </div>
      {canPost && (!preview || composerOpen) && (
        <form className="space-y-2" onSubmit={event => void postComment(event)}>
          <label htmlFor={inputId} className="block text-sm font-medium">Новый комментарий</label>
          <textarea
            id={inputId}
            ref={inputRef}
            rows={3}
            maxLength={MAXIMUM_TEXT_LENGTH}
            value={text}
            disabled={owner.busy}
            onChange={event => setText(event.target.value)}
            className="w-full rounded border border-slate-300 p-2 text-sm"
          />
          {postError && <p role="alert" className="text-sm text-rose-700">{postError}</p>}
          <button type="submit" disabled={owner.busy || !text.trim()} className="rounded bg-emerald-600 px-3 py-2 text-sm text-white disabled:opacity-60">
            {owner.busy ? 'Сохранение…' : 'Добавить комментарий'}
          </button>
        </form>
      )}
      {!outcome ? (
        <p role="status" className="text-sm text-slate-600">Загрузка комментариев…</p>
      ) : 'error' in outcome ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-rose-700">{outcome.error}</p>
          <button type="button" className="rounded border px-2 py-1" onClick={() => setRevision(value => value + 1)}>Повторить</button>
        </div>
      ) : outcome.data.items.length === 0 ? (
        <p className="text-sm text-slate-600">Комментариев пока нет.</p>
      ) : (
        <>
          <ul className="divide-y border-y border-slate-200">
            {(preview ? outcome.data.items.slice(0, 3) : outcome.data.items).map(comment => (
              <li key={comment.id} className="space-y-1 py-3 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium">{comment.authorName || 'Неизвестный автор'}</span>
                  <time dateTime={comment.createdAt} className="text-xs text-slate-600">{formatDateTimeInTimeZone(comment.createdAt, timeZoneId)}</time>
                </div>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{comment.text}</p>
              </li>
            ))}
          </ul>
          {!preview && outcome.data.total > outcome.data.pageSize && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button type="button" disabled={outcome.data.page <= 1} onClick={() => setPage(outcome.data.page - 1)} className="rounded border px-2 py-1 disabled:opacity-60">Новые</button>
              <span>Страница {outcome.data.page} из {Math.ceil(outcome.data.total / outcome.data.pageSize)}</span>
              <button type="button" disabled={outcome.data.page * outcome.data.pageSize >= outcome.data.total} onClick={() => setPage(outcome.data.page + 1)} className="rounded border px-2 py-1 disabled:opacity-60">Старые</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
