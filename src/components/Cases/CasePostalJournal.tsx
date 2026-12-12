import { ArrowLeft, ChevronRight, ExternalLink, History, Mail, Package, Pencil, Plus, RefreshCw, Search } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import type { CaseJournalDraft, CaseJournalRow } from '../../services/api';
import { formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, parseInstant, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_OPTIONS } from '../../utils/timeZoneOptions';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { JournalDocumentDownload, JournalDocumentPicker, JournalPagination } from './CaseJournalShared';
import { useCaseJournal, type JournalAttempt } from './useCaseJournal';

type PostalRow = CaseJournalRow<'postal'>;
type PostalDraft = CaseJournalDraft<'postal'>;
type PostalJournal = ReturnType<typeof useCaseJournal<'postal'>>;
type PostalProps = { caseId: number; timeZoneId: string; canEdit: boolean; retainedAttempt?: JournalAttempt<'postal'> };

const statuses = {
  registered: { label: 'Зарегистрировано', style: 'bg-slate-100 text-slate-700' },
  sent: { label: 'Отправлено', style: 'bg-blue-50 text-blue-700' },
  received: { label: 'Получено', style: 'bg-emerald-50 text-emerald-800' },
  error: { label: 'Ошибка', style: 'bg-rose-50 text-rose-700' },
} satisfies Record<PostalDraft['status'], { label: string; style: string }>;
const statusOptions = Object.entries(statuses).map(([value, { label }]) => <option key={value} value={value}>{label}</option>);
const control = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';

function initialDraft(previous: PostalRow | null, timeZoneId: string): PostalDraft {
  const at = previous ? Math.max(Date.now(), parseInstant(previous.occurredAt).getTime()) : Date.now();
  return {
    ...(previous && { entryId: previous.entryId, expectedVersion: previous.version }),
    occurredAt: toTimeZoneDateTimeInput(new Date(at), timeZoneId),
    direction: previous?.direction ?? 'incoming',
    itemType: previous?.itemType ?? 'letter',
    correspondent: previous?.correspondent ?? '',
    trackingNumber: previous?.trackingNumber ?? '',
    subject: previous?.subject ?? '',
    status: previous?.status ?? 'registered',
    note: '',
    documentId: previous?.documentId ?? null,
  };
}

function prepareDraft(draft: PostalDraft, previous: PostalRow | null, timeZoneId: string): PostalDraft | string {
  const correspondent = draft.correspondent.trim();
  const subject = draft.subject.trim();
  const tracking = draft.trackingNumber?.replace(/\s/g, '');
  const note = draft.note?.trim() || null;
  if (!correspondent) return draft.direction === 'incoming' ? 'Укажите отправителя.' : 'Укажите получателя.';
  if (!subject) return 'Укажите тему или содержание отправления.';
  if (tracking && !/^(?:[0-9]{14}|[A-Za-z]{2}[0-9]{9}[A-Za-z]{2})$/.test(tracking)) {
    return 'Нужен полный трек-номер из 14 цифр или двух латинских букв, 9 цифр и двух латинских букв.';
  }
  if (!draft.occurredAt) return 'Укажите дату и время события.';
  // При событии в ту же минуту сохраняем секунды предыдущей записи.
  const occurredAt = previous && toTimeZoneDateTimeInput(previous.occurredAt, timeZoneId) === draft.occurredAt
    ? parseInstant(previous.occurredAt).toISOString()
    : fromTimeZoneDateTimeInput(draft.occurredAt, timeZoneId);
  if (toTimeZoneDateTimeInput(occurredAt, timeZoneId) !== draft.occurredAt) {
    return 'Проверьте дату и время события в часовом поясе дела.';
  }
  if (previous && parseInstant(occurredAt) < parseInstant(previous.occurredAt)) {
    return 'Дата и время не могут быть раньше последнего события по отправлению.';
  }
  if (!note && draft.status === 'received') return 'Укажите, чем подтверждено получение отправления.';
  if (!note && draft.status === 'error') return 'Укажите причину ошибки.';
  return { ...draft, correspondent, subject, occurredAt, note, trackingNumber: tracking?.toUpperCase() || null };
}

function PostalEditor({ caseId, timeZoneId, previous, journal, onClose, onSaved }: {
  caseId: number;
  timeZoneId: string;
  previous: PostalRow | null;
  journal: PostalJournal;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(previous, timeZoneId));
  const [error, setError] = useState<string | null>(null);
  const zoneHelp = useId();
  const zoneLabel = USER_TIME_ZONE_OPTIONS.find(option => option.value === timeZoneId)?.label ?? timeZoneId;
  const { saving, saveError, clearSaveError } = journal;
  // После конфликта новый статус или дата могут вывести отправление из фильтра или со страницы.
  const changed = !!previous && !journal.loading && !journal.error &&
    journal.items.find(row => row.entryId === previous.entryId)?.version !== previous.version;
  const correspondentLabel = draft.direction === 'incoming' ? 'Отправитель' : 'Получатель';
  const noteLabel = draft.status === 'received' ? 'Подтверждение получения' : draft.status === 'error' ? 'Причина ошибки' : 'Комментарий';
  const update = (patch: Partial<PostalDraft>) => {
    setDraft(current => ({ ...current, ...patch }));
    setError(null);
    clearSaveError();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || changed) return;
    const payload = prepareDraft(draft, previous, timeZoneId);
    if (typeof payload === 'string') {
      setError(payload);
      return;
    }
    if (await journal.save(payload)) onSaved();
  };
  return (
    <form aria-label={previous ? 'Новое событие отправления' : 'Новое отправление'} onSubmit={submit} noValidate className="space-y-3">
      <div>
        <h3 className="font-semibold text-slate-900">{previous ? 'Новое событие отправления' : 'Новое отправление'}</h3>
        <p className="mt-1 text-xs text-slate-600">
          {previous
            ? `Последнее событие — ${statuses[previous.status].label.toLowerCase()}, ${formatDateTimeInTimeZone(previous.occurredAt, timeZoneId)}. Предыдущая запись останется в истории.`
            : 'Укажите статус вручную. Для полученного отправления понадобится подтверждение.'}
        </p>
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="min-w-0 space-y-1">
          <span>Направление</span>
          <SystemSelect aria-label="Направление" className={control} value={draft.direction} disabled={saving}
            onChange={e => update({ direction: e.target.value as PostalDraft['direction'] })}>
            <option value="incoming">Входящее</option>
            <option value="outgoing">Исходящее</option>
          </SystemSelect>
        </label>
        <label className="min-w-0 space-y-1">
          <span>Вид отправления</span>
          <SystemSelect aria-label="Вид отправления" className={control} value={draft.itemType} disabled={saving}
            onChange={e => update({ itemType: e.target.value as PostalDraft['itemType'] })}>
            <option value="letter">Письмо</option>
            <option value="packet">Бандероль</option>
          </SystemSelect>
        </label>
        <label className="min-w-0 space-y-1">
          <span>{correspondentLabel} *</span>
          <input aria-label={correspondentLabel} className={control} value={draft.correspondent} required maxLength={250}
            disabled={saving} onChange={e => update({ correspondent: e.target.value })} />
        </label>
        <label className="min-w-0 space-y-1">
          <span>Трек-номер</span>
          <input aria-label="Трек-номер" className={control} placeholder="14 цифр или RA123456789RU" spellCheck={false}
            value={draft.trackingNumber ?? ''} disabled={saving || !!previous?.trackingNumber} maxLength={40}
            onChange={e => update({ trackingNumber: e.target.value })} />
        </label>
        <label className="min-w-0 space-y-1 sm:col-span-2">
          <span>Тема или содержание *</span>
          <input aria-label="Тема или содержание" className={control} value={draft.subject} required maxLength={500}
            disabled={saving} onChange={e => update({ subject: e.target.value })} />
        </label>
        <label className="min-w-0 space-y-1">
          <span>Дата и время события *</span>
          <SystemDateInput aria-label="Дата и время события" aria-describedby={zoneHelp} type="datetime-local" value={draft.occurredAt}
            disabled={saving} required onChange={e => update({ occurredAt: e.target.value })} />
          <span id={zoneHelp} className="block text-xs text-slate-500">{zoneLabel}</span>
        </label>
        <label className="min-w-0 space-y-1">
          <span>Статус</span>
          <SystemSelect aria-label="Статус" className={control} value={draft.status} disabled={saving}
            onChange={e => update({ status: e.target.value as PostalDraft['status'] })}>
            {statusOptions}
          </SystemSelect>
        </label>
        <label className="min-w-0 space-y-1 sm:col-span-2">
          <span>{noteLabel}{draft.status === 'received' || draft.status === 'error' ? ' *' : ''}</span>
          <textarea aria-label={noteLabel} className={control} value={draft.note ?? ''} disabled={saving} maxLength={1000}
            required={draft.status === 'received' || draft.status === 'error'} rows={2} onChange={e => update({ note: e.target.value })} />
        </label>
      </div>
      <JournalDocumentPicker caseId={caseId} value={draft.documentId} documentName={previous?.documentName}
        disabled={saving} onChange={documentId => update({ documentId })} />
      {error || saveError || changed ? (
        <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-800">
          {changed ? 'Запись уже изменилась. Закройте форму и откройте отправление заново, чтобы сверить данные.' : error || saveError}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={saving} className={secondary} onClick={onClose}>Отмена</button>
        <button type="submit" disabled={saving || !!changed} className={primary}>
          {saving ? 'Сохранение…' : previous ? 'Сохранить событие' : 'Сохранить отправление'}
        </button>
      </div>
    </form>
  );
}

function PostalItem({ row, caseId, timeZoneId, history, onHistory, onEdit }: {
  row: PostalRow;
  caseId: number;
  timeZoneId: string;
  history: boolean;
  onHistory: () => void;
  onEdit?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const incoming = row.direction === 'incoming';
  const letter = row.itemType === 'letter';
  const Icon = letter ? Mail : Package;
  const title = letter
    ? incoming ? 'Входящее письмо' : 'Исходящее письмо'
    : incoming ? 'Входящая бандероль' : 'Исходящая бандероль';
  const summary = (
    <span className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 sm:grid-cols-[auto_5rem_minmax(0,1fr)_auto_auto] sm:gap-x-3">
      <span className="row-span-2 rounded-lg bg-slate-100 p-1.5 text-blue-900 sm:row-span-1"><Icon aria-hidden="true" className="h-4 w-4" /></span>
      <time dateTime={row.occurredAt} className="text-xs leading-5 text-slate-500">{formatDateTimeInTimeZone(row.occurredAt, timeZoneId)}</time>
      <span className="col-span-2 col-start-2 row-start-2 min-w-0 space-y-0.5 text-slate-600 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-3 sm:row-start-1">
        <span className="block font-semibold text-slate-900">{title}</span>
        <span className="block">{incoming ? 'От кого' : 'Кому'}: {row.correspondent}</span>
        {row.trackingNumber ? <span className="block">Трек-номер: {row.trackingNumber}</span> : null}
        <span className="block">{letter ? 'Тема' : 'Содержание'}: {row.subject}</span>
      </span>
      <span className={`col-start-2 row-start-3 justify-self-start rounded-lg px-2 py-1 text-xs font-medium sm:col-start-4 sm:row-start-1 ${statuses[row.status].style}`}>
        {statuses[row.status].label}
      </span>
      {!history ? <ChevronRight aria-hidden="true" className={`mt-1 h-4 w-4 text-slate-500 ${expanded ? 'rotate-90' : ''}`} /> : null}
    </span>
  );
  return (
    <li className="py-1">
      {history ? <div className="px-1 py-2">{summary}</div> : (
        <button type="button" aria-expanded={expanded} aria-controls={detailsId}
          className="block w-full rounded-lg px-1 py-2 text-left hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500"
          onClick={() => setExpanded(!expanded)}>
          {summary}
        </button>
      )}
      {expanded || history ? (
        <div id={detailsId} className="mb-2 ml-10 space-y-2 text-sm text-slate-700 [overflow-wrap:anywhere] sm:ml-[8.5rem]">
          {row.note ? <p className="whitespace-pre-wrap">{row.note}</p> : null}
          <p className="text-xs text-slate-500">
            Записано вручную · {formatDateTimeInTimeZone(row.createdAt, timeZoneId)}{row.authorName ? ` · ${row.authorName}` : ''}
          </p>
          {row.documentId ? <JournalDocumentDownload caseId={caseId} documentId={row.documentId} documentName={row.documentName} /> : null}
          {!history ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onHistory} className={secondary}><History aria-hidden="true" className="h-4 w-4" />История отправления</button>
              {onEdit ? <button type="button" onClick={onEdit} className={secondary}><Pencil aria-hidden="true" className="h-4 w-4" />Изменить статус</button> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function PostalFilters({ journal }: { journal: PostalJournal }) {
  return (
    <div className="grid items-center gap-2 sm:grid-cols-3 2xl:grid-cols-[minmax(12rem,1fr)_auto_auto_auto]">
      <label className="relative min-w-0 sm:col-span-3 2xl:col-span-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-500" />
        <input type="search" aria-label="Поиск по отправлениям" placeholder="Поиск по отправлениям…" maxLength={100}
          className={`${control} pl-8`} value={journal.search} onChange={e => journal.setSearch(e.target.value)} />
      </label>
      <SystemSelect aria-label="Фильтр по направлению" className={control} value={journal.direction} onChange={e => journal.setDirection(e.target.value)}>
        <option value="">Все направления</option>
        <option value="incoming">Входящие</option>
        <option value="outgoing">Исходящие</option>
      </SystemSelect>
      <SystemSelect aria-label="Фильтр по статусу" className={control} value={journal.status} onChange={e => journal.setStatus(e.target.value)}>
        <option value="">Все события</option>
        {statusOptions}
      </SystemSelect>
      <SystemSelect aria-label="Сортировка по дате" className={control} value={journal.order}
        onChange={e => journal.setOrder(e.target.value === 'asc' ? 'asc' : 'desc')}>
        <option value="desc">Сначала новые</option>
        <option value="asc">Сначала старые</option>
      </SystemSelect>
    </div>
  );
}

function PostalPanel({ caseId, timeZoneId, canEdit, retainedAttempt }: PostalProps) {
  const journal = useCaseJournal('postal', caseId, canEdit, retainedAttempt);
  const { interrupted } = journal;
  const [editor, setEditor] = useState<{ previous: PostalRow | null; zone: string } | null>(null);
  const [notice, setNotice] = useState('');
  const history = journal.entryId !== null;
  const filtered = !!(journal.search.trim() || journal.status || journal.direction);
  const edit = (previous: PostalRow | null) => {
    setEditor({ previous, zone: timeZoneId });
    setNotice('');
    journal.beginDraft();
  };
  return (
    <section aria-label="Журнал Почта РФ" className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto flex items-center gap-2 font-semibold text-slate-900">
          <Mail aria-hidden="true" className="h-5 w-5 text-blue-800" />Журнал Почта РФ
        </h2>
        <a href="https://www.pochta.ru/tracking" target="_blank" rel="noopener noreferrer" aria-label="Отследить отправление на сайте Почты России"
          className="inline-flex items-center gap-1 text-blue-700 hover:underline">
          Отследить отправление <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </a>
        {!editor && !interrupted && canEdit && !history && !journal.accessDenied ? (
          <button type="button" className={primary} disabled={journal.loading || !!journal.error} onClick={() => edit(null)}>
            <Plus aria-hidden="true" className="h-4 w-4" />Добавить отправление
          </button>
        ) : null}
        {!editor && !journal.accessDenied ? (
          <button type="button" aria-label="Обновить почтовый журнал" title="Обновить" className={secondary}
            onClick={() => { setNotice(''); journal.reload(); }} disabled={journal.loading}>
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {journal.accessDenied ? (
        <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">
          {journal.error || journal.saveError || 'Нет доступа к почтовому журналу.'}
        </p>
      ) : editor && canEdit ? (
        <PostalEditor caseId={caseId} timeZoneId={editor.zone} previous={editor.previous} journal={journal}
          onClose={() => { journal.beginDraft(); setEditor(null); }}
          onSaved={() => { setEditor(null); setNotice(editor.previous ? 'Событие сохранено.' : 'Отправление сохранено.'); }} />
      ) : (
        <>
          {history ? (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={secondary} onClick={() => journal.setEntryId(null)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />К журналу</button>
              <h3 className="font-semibold text-slate-900">История отправления</h3>
            </div>
          ) : <PostalFilters journal={journal} />}
          {interrupted && canEdit && !journal.loading && !journal.error && !history ? (
            <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-950">
              <p>Сохранение отправления не подтверждено. Сверьте журнал или повторите тот же запрос.</p>
              {journal.saveError ? <p role="alert">{journal.saveError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary} disabled={journal.saving} onClick={async () => {
                  if (await journal.save(interrupted)) setNotice('Отправление сохранено.');
                }}>Повторить сохранение</button>
                <button type="button" className={secondary} disabled={journal.saving} onClick={journal.beginDraft}>
                  Сверка завершена
                </button>
              </div>
            </div>
          ) : null}
          {notice ? <p role="status" className="text-emerald-800">{notice}</p> : null}
          {journal.loading ? <p role="status" className="py-3 text-slate-600">Загрузка почтового журнала…</p>
            : journal.error ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2 text-amber-900">
                {journal.error}
                <button type="button" className={secondary} onClick={journal.reload}>Повторить</button>
              </div>
            ) : journal.items.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 p-3 text-slate-600">
                {history ? 'В истории нет событий.' : filtered ? 'По заданным условиям отправлений нет.' : 'По делу пока нет почтовых отправлений.'}
              </p>
            ) : (
              <>
                <ol className="divide-y divide-slate-100 border-t border-slate-100">
                  {journal.items.map(row => (
                    <PostalItem key={row.id} row={row} caseId={caseId} timeZoneId={timeZoneId} history={history}
                      onHistory={() => { setNotice(''); journal.setEntryId(row.entryId); }}
                      onEdit={canEdit && !history && !interrupted ? () => edit(row) : undefined} />
                  ))}
                </ol>
                <JournalPagination page={journal.page} pageSize={journal.pageSize} total={journal.total} onChange={journal.setPage} />
              </>
            )}
        </>
      )}
    </section>
  );
}

export function CasePostalJournal(props: PostalProps) {
  const zone = normalizeUserTimeZoneId(props.timeZoneId);
  return <PostalPanel key={`${props.caseId}:${props.canEdit}`} {...props} timeZoneId={zone} />;
}
