import { ArrowLeft, ChevronRight, ExternalLink, History, Mail, Package, Pause, Pencil, Play, Plus, RefreshCw, Search, Truck } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import type { CaseJournalDraft, CaseJournalRow } from '../../services/api';
import { isActivePostalTrackingStatus, isPostalTrackingStatus, parsePostalTracking, previewPostalReceiptTracking } from '../../utils/postalTracking';
import { formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, parseInstant, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_OPTIONS } from '../../utils/timeZoneOptions';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { JournalDocumentDownload, JournalDocumentPicker, JournalPagination, JournalPanel } from './CaseJournalShared';
import { useCaseJournal, type JournalAttempt } from './useCaseJournal';

type PostalRow = CaseJournalRow<'postal'>;
type PostalDraft = CaseJournalDraft<'postal'>;
type PostalJournal = ReturnType<typeof useCaseJournal<'postal'>>;
type PostalProps = { caseId: number; timeZoneId: string; canEdit: boolean; retainedAttempt?: JournalAttempt<'postal'> };

const manualStatuses = {
  registered: { label: 'Зарегистрировано', style: 'bg-slate-100 text-slate-700' },
  sent: { label: 'Отправлено', style: 'bg-blue-50 text-blue-700' },
  received: { label: 'Получено', style: 'bg-emerald-50 text-emerald-800' },
  error: { label: 'Ошибка', style: 'bg-rose-50 text-rose-700' },
};
const statuses = {
  ...manualStatuses,
  tracking: { label: 'Ожидает обновления', style: 'bg-slate-100 text-slate-700' },
  accepted: { label: 'Принято Почтой России', style: 'bg-blue-50 text-blue-700' },
  transit: { label: 'В пути', style: 'bg-blue-50 text-blue-700' },
  ready: { label: 'Ожидает получения', style: 'bg-teal-50 text-teal-800' },
  failedAttempt: { label: 'Неудачная попытка вручения', style: 'bg-amber-50 text-amber-900' },
  returning: { label: 'Возвращается отправителю', style: 'bg-amber-50 text-amber-900' },
  delivered: { label: 'Доставлено', style: 'bg-emerald-50 text-emerald-800' },
  returned: { label: 'Возвращено отправителю', style: 'bg-slate-100 text-slate-700' },
} satisfies Record<PostalDraft['status'], { label: string; style: string }>;
const statusOptions = (choices: Record<string, { label: string }>) =>
  Object.entries(choices).map(([value, { label }]) => <option key={value} value={value}>{label}</option>);
const manualOptions = statusOptions(manualStatuses);
const filterOptions = statusOptions(statuses);
const trackingDisclaimer = 'Статус Почты России сам по себе не подтверждает юридическое вручение.';
const control = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';

function initialDraft(previous: PostalRow | null, timeZoneId: string, quick: boolean): PostalDraft {
  const at = previous ? Math.max(Date.now(), parseInstant(previous.occurredAt).getTime()) : Date.now();
  return {
    ...(previous && { entryId: previous.entryId, expectedVersion: previous.version }),
    occurredAt: toTimeZoneDateTimeInput(new Date(at), timeZoneId),
    direction: previous?.direction ?? (quick ? 'unspecified' : 'incoming'),
    itemType: previous?.itemType ?? (quick ? 'unspecified' : 'letter'),
    correspondent: previous?.correspondent ?? '',
    trackingNumber: previous?.trackingNumber ?? '',
    subject: previous?.subject ?? '',
    status: previous?.status ?? (quick ? 'tracking' : 'registered'),
    note: '',
    documentId: previous?.documentId ?? null,
  };
}

function prepareDraft(draft: PostalDraft, previous: PostalRow | null, timeZoneId: string): PostalDraft | string {
  const correspondent = draft.correspondent.trim();
  const subject = draft.subject.trim();
  const tracked = isPostalTrackingStatus(draft.status);
  const tracking = parsePostalTracking(draft.trackingNumber ?? '');
  const note = draft.note?.trim() || null;
  if (!tracked) {
    if (draft.direction === 'unspecified' || draft.itemType === 'unspecified') return 'Выберите направление и вид отправления.';
    if (!correspondent) return draft.direction === 'incoming' ? 'Укажите отправителя.' : 'Укажите получателя.';
    if (!subject) return 'Укажите тему или содержание отправления.';
  }
  if (!tracking && (tracked || draft.trackingNumber?.trim())) {
    return 'Укажите один полный трек-номер (14 цифр или две латинские буквы, 9 цифр и две латинские буквы) или ссылку на отслеживание с pochta.ru.';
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
  return { ...draft, correspondent, subject, occurredAt, note, trackingNumber: tracking };
}

function PostalReceiptDraft({ text, onTextChange, onApply, disabled, panelId }: {
  text: string; onTextChange: (value: string) => void;
  onApply: (trackingNumber: string) => void; disabled: boolean; panelId: string;
}) {
  const preview = previewPostalReceiptTracking(text);
  const instructions = 'Вставьте строку «Трек-номер: …» или «РПО: …», без остальных данных чека.';
  const message = preview.state === 'ready' ? `Найден трек-номер: ${preview.trackingNumber}`
    : preview.state === 'ambiguous' ? 'Найдено несколько трек-номеров. Оставьте строку с нужным номером.'
    : preview.state === 'unrecognized' ? 'Не удалось однозначно найти трек-номер. Уточните строку или введите номер вручную.'
    : preview.state === 'tooLong' ? 'Текст слишком длинный. Вставьте только нужную строку.'
    : '';

  return (
    <div id={panelId} className="space-y-2 rounded-lg border border-slate-200 p-2.5">
      <div className="space-y-1">
        <label htmlFor={panelId + '-text'} className="block">Строка из чека</label>
        <span id={panelId + '-help'} className="block text-xs text-slate-600">{instructions}</span>
        <textarea id={panelId + '-text'} className={control} aria-describedby={panelId + '-help'} rows={2} value={text} disabled={disabled}
          autoComplete="off" spellCheck={false} onChange={event => onTextChange(event.target.value)} />
      </div>
      <p role="status" className="break-words text-xs text-slate-700">{message}</p>
      <button type="button" className={secondary} disabled={disabled || preview.state !== 'ready'}
        onClick={() => { if (preview.state === 'ready') onApply(preview.trackingNumber); }}>
        Подставить в черновик
      </button>
    </div>
  );
}

function PostalEditor({ caseId, timeZoneId, previous, quick, journal, onClose, onSaved }: {
  caseId: number;
  timeZoneId: string;
  previous: PostalRow | null;
  quick: boolean;
  journal: PostalJournal;
  onClose: () => void;
  onSaved: (notice: string) => void;
}) {
  const [draft, setDraft] = useState(() => initialDraft(previous, timeZoneId, quick));
  const [error, setError] = useState<string | null>(null);
  // The pasted receipt line is temporary and never part of the journal draft or API payload.
  const [receiptText, setReceiptText] = useState<string | null>(null);
  const receiptPanelId = useId();
  const trackingInput = useRef<HTMLInputElement>(null);
  const zoneHelp = useId();
  const zoneLabel = USER_TIME_ZONE_OPTIONS.find(option => option.value === timeZoneId)?.label ?? timeZoneId;
  const { saving, saveError, clearSaveError } = journal;
  // После конфликта нужно дождаться сверки. Новый статус или дата могут вывести отправление из фильтра или со страницы.
  const checking = !!previous && journal.loading;
  const checkFailed = !!previous && !!journal.error;
  const currentRows = previous ? journal.items.filter(row => row.entryId === previous.entryId) : [];
  const changed = !!previous && !checking && !checkFailed &&
    (currentRows.length !== 1 || currentRows[0].id !== previous.id || currentRows[0].version !== previous.version);
  const submitDisabled = saving || checking || checkFailed || changed || receiptText !== null;
  const tracked = isPostalTrackingStatus(draft.status);
  const preserveTime = tracked && previous?.status === draft.status;
  const occurredAt = preserveTime ? toTimeZoneDateTimeInput(previous.occurredAt, timeZoneId) : draft.occurredAt;
  const title = quick ? 'Добавить по трек-номеру' : preserveTime ? 'Изменить сведения об отправлении'
    : previous ? 'Новое событие отправления' : 'Новое отправление';
  const action = preserveTime ? 'Сохранить сведения' : previous ? 'Сохранить событие' : 'Сохранить отправление';
  const correspondentLabel = draft.direction === 'unspecified' ? 'Отправитель или получатель'
    : draft.direction === 'incoming' ? 'Отправитель' : 'Получатель';
  const noteLabel = draft.status === 'received' ? 'Подтверждение получения' : draft.status === 'error' ? 'Причина ошибки' : 'Комментарий';
  const update = (patch: Partial<PostalDraft>) => {
    setDraft(current => ({ ...current, ...patch }));
    setError(null);
    clearSaveError();
  };
  const toggleTracking = (enabled: boolean) => {
    const original = previous?.status ?? 'registered';
    const wasTracked = isPostalTrackingStatus(original);
    update({ status: enabled ? (wasTracked ? original : 'tracking') : (wasTracked ? 'registered' : original) });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitDisabled) return;
    const payload = prepareDraft({ ...draft, occurredAt }, previous, timeZoneId);
    if (typeof payload === 'string') {
      setError(payload);
      return;
    }
    if (await journal.save(payload)) {
      onSaved(preserveTime ? 'Сведения сохранены.' : previous ? 'Событие сохранено.' : 'Отправление сохранено.');
    }
  };
  const trackingLabel = quick ? 'Трек-номер или ссылка' : 'Трек-номер';
  const trackingField = (
    <label className="min-w-0 space-y-1">
      <span>{trackingLabel}{tracked ? ' *' : ''}</span>
      <input ref={trackingInput} aria-label={trackingLabel} className={control} placeholder="Номер или ссылка с pochta.ru" spellCheck={false}
        value={draft.trackingNumber ?? ''} disabled={saving || !!previous?.trackingNumber} required={tracked}
        onChange={e => update({ trackingNumber: e.target.value })} />
    </label>
  );
  const subjectField = (
    <label className={quick ? 'min-w-0 space-y-1' : 'min-w-0 space-y-1 sm:col-span-2'}>
      <span>Тема или содержание{tracked ? ' (необязательно)' : ' *'}</span>
      <input aria-label="Тема или содержание" className={control} value={draft.subject} required={!tracked} maxLength={500}
        disabled={saving} onChange={e => update({ subject: e.target.value })} />
    </label>
  );
  return (
    <form aria-label={title} onSubmit={submit} noValidate className="space-y-3">
      <div>
        <h3 className="font-semibold text-slate-900">{title}</h3>
        {!quick && <p className="mt-1 text-xs text-slate-600">
          {preserveTime ? 'Дата и статус сохранятся. Чтобы указать статус вручную, снимите отметку ниже.' : previous
            ? `Последнее событие — ${statuses[previous.status].label.toLowerCase()}, ${formatDateTimeInTimeZone(previous.occurredAt, timeZoneId)}. Предыдущая запись останется в истории.`
            : 'Укажите статус вручную. Для полученного отправления понадобится подтверждение.'}
        </p>}
      </div>
      {previous && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={tracked} disabled={saving} onChange={e => toggleTracking(e.target.checked)} />
          Использовать статус Почты России
        </label>
      )}
      {tracked && (
        <p className="rounded-lg bg-blue-50 p-2 text-xs text-blue-900">
          {previous?.trackingPaused ? 'Отслеживание остановлено. При сохранении сведений оно останется на паузе.'
            : !isActivePostalTrackingStatus(draft.status) ? 'Отслеживание завершено.'
            : journal.trackingAvailable ? 'Для автоматического обновления статуса система передаст трек-номер Почте России.'
              : 'Для автоматического обновления статуса система передаст трек-номер Почте России после подключения сервиса.'}
          {' '}{trackingDisclaimer}
        </p>
      )}
      {quick ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {trackingField}
          {subjectField}
        </div>
      ) : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {tracked && subjectField}
          <label className="min-w-0 space-y-1">
            <span>Направление{tracked ? '' : ' *'}</span>
            <SystemSelect aria-label="Направление" className={control} value={draft.direction} required={!tracked} disabled={saving}
              onChange={e => update({ direction: e.target.value as PostalDraft['direction'] })}>
              {(tracked || draft.direction === 'unspecified') && <option value="unspecified">Не указано</option>}
              <option value="incoming">Входящее</option>
              <option value="outgoing">Исходящее</option>
            </SystemSelect>
          </label>
          <label className="min-w-0 space-y-1">
            <span>Вид отправления{tracked ? '' : ' *'}</span>
            <SystemSelect aria-label="Вид отправления" className={control} value={draft.itemType} required={!tracked} disabled={saving}
              onChange={e => update({ itemType: e.target.value as PostalDraft['itemType'] })}>
              {(tracked || draft.itemType === 'unspecified') && <option value="unspecified">Не указан</option>}
              <option value="letter">Письмо</option>
              <option value="packet">Бандероль</option>
            </SystemSelect>
          </label>
          <label className="min-w-0 space-y-1">
            <span>{correspondentLabel}{tracked ? '' : ' *'}</span>
            <input aria-label={correspondentLabel} className={control} value={draft.correspondent} required={!tracked} maxLength={250}
              disabled={saving} onChange={e => update({ correspondent: e.target.value })} />
          </label>
          {trackingField}
          {!tracked && subjectField}
          <label className="min-w-0 space-y-1">
            <span>Дата и время события{preserveTime ? '' : ' *'}</span>
            <SystemDateInput aria-label="Дата и время события" aria-describedby={zoneHelp} type="datetime-local" value={occurredAt}
              disabled={saving || preserveTime} required onChange={e => update({ occurredAt: e.target.value })} />
            <span id={zoneHelp} className="block text-xs text-slate-500">{zoneLabel}</span>
          </label>
          <label className="min-w-0 space-y-1">
            <span>Статус</span>
            {tracked ? (
              <input aria-label="Статус" className={`${control} read-only:bg-slate-100`} readOnly value={statuses[draft.status].label} />
            ) : (
              <SystemSelect aria-label="Статус" className={control} value={draft.status} disabled={saving}
                onChange={e => update({ status: e.target.value as PostalDraft['status'] })}>
                {manualOptions}
              </SystemSelect>
            )}
          </label>
          <label className="min-w-0 space-y-1 sm:col-span-2">
            <span>{noteLabel}{draft.status === 'received' || draft.status === 'error' ? ' *' : ''}</span>
            <textarea aria-label={noteLabel} className={control} value={draft.note ?? ''} disabled={saving} maxLength={1000}
              required={draft.status === 'received' || draft.status === 'error'} rows={2} onChange={e => update({ note: e.target.value })} />
          </label>
        </div>
      )}

      {quick && (
        <div className="space-y-2">
          <button type="button" className={secondary} aria-expanded={receiptText !== null}
            aria-controls={receiptText === null ? undefined : receiptPanelId} disabled={saving}
            onClick={() => setReceiptText(current => current === null ? '' : null)}>
            {receiptText === null ? 'Вставить строку из чека' : 'Закрыть ввод из чека'}
          </button>
          {receiptText !== null && <PostalReceiptDraft text={receiptText} onTextChange={setReceiptText}
            disabled={saving} panelId={receiptPanelId} onApply={trackingNumber => {
              update({ trackingNumber });
              setReceiptText(null);
              trackingInput.current?.focus();
            }} />}
        </div>
      )}
      {!quick && <JournalDocumentPicker caseId={caseId} value={draft.documentId} documentName={previous?.documentName}
        disabled={saving} onChange={documentId => update({ documentId })} />}
      {checking ? (
        <p role="status" className="text-slate-600">Проверяем текущую версию отправления…</p>
      ) : checkFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2 text-amber-900">
          Не удалось сверить версию отправления. Повторите проверку перед сохранением.
          <button type="button" disabled={saving} className={secondary} onClick={journal.reload}>Повторить проверку</button>
        </div>
      ) : error || saveError || changed ? (
        <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-800">
          {changed ? 'Запись уже изменилась. Закройте форму и откройте отправление заново, чтобы сверить данные.' : error || saveError}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={saving} className={secondary} onClick={onClose}>Отмена</button>
        <button type="submit" disabled={submitDisabled} className={primary}>
          {saving ? 'Сохранение…' : action}
        </button>
      </div>
    </form>
  );
}

const postalTitles = {
  unspecified: { incoming: 'Входящее отправление', outgoing: 'Исходящее отправление', unspecified: 'Отправление' },
  letter: { incoming: 'Входящее письмо', outgoing: 'Исходящее письмо', unspecified: 'Письмо' },
  packet: { incoming: 'Входящая бандероль', outgoing: 'Исходящая бандероль', unspecified: 'Бандероль' },
};

// A pause is a new revision of the same event, including its original note and time.
function trackingChange(row: PostalRow): PostalDraft {
  const { entryId, version, occurredAt, status, direction, itemType, correspondent, trackingNumber, subject, note, documentId } = row;
  return {
    entryId, expectedVersion: version, occurredAt, status, direction, itemType, correspondent, trackingNumber, subject,
    note: note ?? null, documentId: documentId ?? null, trackingPaused: !row.trackingPaused,
  };
}

function PostalItem({ row, caseId, timeZoneId, history, saving, onHistory, onEdit, onToggle }: {
  row: PostalRow;
  caseId: number;
  timeZoneId: string;
  history: boolean;
  saving: boolean;
  onHistory: () => void;
  onEdit?: () => void;
  onToggle?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const trackingId = useId();
  const tracked = isPostalTrackingStatus(row.status);
  const Icon = row.trackingPaused ? Pause : row.itemType === 'letter' ? Mail : row.itemType === 'packet' ? Package : Truck;
  const iconStyle = row.trackingPaused ? 'bg-slate-200 text-slate-600' : 'bg-slate-100 text-blue-900';
  const badgeStyle = row.trackingPaused ? 'bg-slate-200 text-slate-700' : statuses[row.status].style;
  const title = postalTitles[row.itemType][row.direction];
  const correspondent = row.direction === 'incoming' ? 'От кого' : row.direction === 'outgoing' ? 'Кому' : 'Корреспондент';
  const summary = (
    <span className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 sm:grid-cols-[auto_5rem_minmax(0,1fr)_auto_auto] sm:gap-x-3">
      <span className={`row-span-2 rounded-lg p-1.5 sm:row-span-1 ${iconStyle}`}><Icon aria-hidden="true" className="h-4 w-4" /></span>
      <time dateTime={row.occurredAt} className="text-xs leading-5 text-slate-600">{formatDateTimeInTimeZone(row.occurredAt, timeZoneId)}</time>
      <span className="col-span-2 col-start-2 row-start-2 min-w-0 space-y-0.5 text-slate-600 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-3 sm:row-start-1">
        <span className={row.trackingPaused ? 'block font-medium text-slate-600' : 'block font-semibold text-slate-900'}>{title}</span>
        {row.correspondent && <span className="block">{correspondent}: {row.correspondent}</span>}
        {row.trackingNumber ? <span id={trackingId} className="block text-slate-700">Трек-номер: {row.trackingNumber}</span> : null}
        {row.subject && <span className="block">{row.itemType === 'packet' ? 'Содержание' : 'Тема'}: {row.subject}</span>}
        {row.trackingPaused && <span className="block text-xs text-slate-600">Отслеживание остановлено</span>}
      </span>
      <span className={`col-start-2 row-start-3 max-w-44 justify-self-start rounded-lg px-2 py-1 text-xs font-medium sm:col-start-4 sm:row-start-1 ${badgeStyle}`}>
        {statuses[row.status].label}
      </span>
      {!history ? <ChevronRight aria-hidden="true" className={`mt-1 h-4 w-4 text-slate-500 ${expanded ? 'rotate-90' : ''}`} /> : null}
    </span>
  );
  return (
    <li className={row.trackingPaused ? 'rounded-lg bg-slate-50 py-1 pr-1' : 'py-1'}>
      {history ? <div className="px-1 py-2">{summary}</div> : (
        <div className="flex flex-wrap items-center gap-x-2">
          <button type="button" aria-expanded={expanded} aria-controls={detailsId}
            className="min-w-0 flex-[1_1_27rem] rounded-lg px-1 py-2 text-left hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500"
            onClick={() => setExpanded(!expanded)}>
            {summary}
          </button>
          {onToggle && (
            <button type="button" className={`${secondary} ml-auto`} aria-describedby={trackingId} disabled={saving} onClick={onToggle}>
              {row.trackingPaused ? <Play aria-hidden="true" className="h-4 w-4" /> : <Pause aria-hidden="true" className="h-4 w-4" />}
              {row.trackingPaused ? 'Возобновить отслеживание' : 'Не отслеживать'}
            </button>
          )}
        </div>
      )}
      <div id={detailsId} hidden={!expanded && !history} className="mb-2 ml-10 space-y-2 text-sm text-slate-700 [overflow-wrap:anywhere] sm:ml-[8.5rem]">
        {expanded || history ? <>
          {row.note ? <p className="whitespace-pre-wrap">{row.note}</p> : null}
          <p className="text-xs text-slate-500">
            {tracked ? 'Отслеживание' : 'Записано вручную'} · {formatDateTimeInTimeZone(row.createdAt, timeZoneId)}{row.authorName ? ` · ${row.authorName}` : ''}
          </p>
          {row.documentId ? <JournalDocumentDownload caseId={caseId} documentId={row.documentId} documentName={row.documentName} /> : null}
          {!history ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onHistory} disabled={saving} className={secondary}><History aria-hidden="true" className="h-4 w-4" />История отправления</button>
              {onEdit ? <button type="button" onClick={onEdit} disabled={saving} className={secondary}><Pencil aria-hidden="true" className="h-4 w-4" />
                {tracked ? 'Изменить сведения' : 'Изменить статус'}
              </button> : null}
            </div>
          ) : null}
        </> : null}
      </div>
    </li>
  );
}

function PostalFilters({ journal }: { journal: PostalJournal }) {
  return (
    <fieldset disabled={journal.saving} className="grid min-w-0 items-center gap-2 sm:grid-cols-3 2xl:grid-cols-[minmax(12rem,1fr)_auto_auto_auto]">
      <label className="relative min-w-0 sm:col-span-3 2xl:col-span-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-500" />
        <input type="search" aria-label="Поиск по отправлениям" placeholder="Поиск по отправлениям…" maxLength={100}
          className={`${control} pl-8`} value={journal.search} onChange={e => journal.setSearch(e.target.value)} />
      </label>
      <SystemSelect aria-label="Фильтр по направлению" className={control} value={journal.direction} onChange={e => journal.setDirection(e.target.value)}>
        <option value="">Все направления</option>
        <option value="incoming">Входящие</option>
        <option value="outgoing">Исходящие</option>
        <option value="unspecified">Без направления</option>
      </SystemSelect>
      <SystemSelect aria-label="Фильтр по статусу" className={control} value={journal.status} onChange={e => journal.setStatus(e.target.value)}>
        <option value="">Все события</option>
        {filterOptions}
      </SystemSelect>
      <SystemSelect aria-label="Сортировка по дате" className={control} value={journal.order}
        onChange={e => journal.setOrder(e.target.value === 'asc' ? 'asc' : 'desc')}>
        <option value="desc">Сначала новые</option>
        <option value="asc">Сначала старые</option>
      </SystemSelect>
    </fieldset>
  );
}

function PostalPanel({ caseId, timeZoneId, canEdit, retainedAttempt }: PostalProps) {
  const journal = useCaseJournal('postal', caseId, canEdit, retainedAttempt);
  const { interrupted } = journal;
  const [editor, setEditor] = useState<{ previous: PostalRow | null; zone: string; quick: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const history = journal.entryId !== null;
  const editable = canEdit && !history && !interrupted && !journal.accessDenied;
  const addDisabled = journal.loading || journal.saving || !!journal.error;
  const filtered = !!(journal.search.trim() || journal.status || journal.direction);
  const edit = (previous: PostalRow | null, quick = false) => {
    setEditor({ previous, zone: timeZoneId, quick });
    setNotice('');
    journal.beginDraft();
  };
  const saveFromList = async (draft: PostalDraft) => {
    setNotice('');
    if (await journal.save(draft)) {
      setNotice(draft.trackingPaused === undefined ? 'Отправление сохранено.' : 'Режим отслеживания сохранён.');
    }
  };
  return (
    <JournalPanel title="Журнал Почта РФ" icon={Mail}
      keepOpen={!!(editor || interrupted || journal.saving || journal.accessDenied || journal.error)}
      actions={<>
        <a href="https://www.pochta.ru/tracking" target="_blank" rel="noopener noreferrer" aria-label="Отследить отправление на сайте Почты России"
          className="inline-flex items-center gap-1 text-blue-700 hover:underline">
          Отследить отправление <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
        </a>
        {!editor && editable ? (
          <>
            <button type="button" className={primary} disabled={addDisabled} onClick={() => edit(null, true)}>
              <Plus aria-hidden="true" className="h-4 w-4" />Добавить по трек-номеру
            </button>
            <button type="button" className={secondary} disabled={addDisabled} onClick={() => edit(null)}>
              <Plus aria-hidden="true" className="h-4 w-4" />Добавить отправление
            </button>
          </>
        ) : null}
        {!editor && !journal.accessDenied ? (
          <button type="button" aria-label="Обновить почтовый журнал" title="Обновить" className={secondary}
            onClick={() => { setNotice(''); journal.clearSaveError(); journal.reload(); }} disabled={journal.loading || journal.saving}>
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
          </button>
        ) : null}
      </>}>
      {!journal.accessDenied && journal.trackingAvailable === false && (
        <p role="status" className="rounded-lg bg-amber-50 p-2 text-amber-900">
          Автоматическая проверка не подключена на сервере. Записи сохраняются в журнале. После подключения Почты России будут проверяться только отправления с включённым отслеживанием.
        </p>
      )}
      {journal.accessDenied ? (
        <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">
          {journal.error || journal.saveError || 'Нет доступа к почтовому журналу.'}
        </p>
      ) : editor && canEdit ? (
        <PostalEditor caseId={caseId} timeZoneId={editor.zone} previous={editor.previous} quick={editor.quick} journal={journal}
          onClose={() => { journal.beginDraft(); setEditor(null); }}
          onSaved={message => { setEditor(null); setNotice(message); }} />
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
              <p>{interrupted.trackingPaused === undefined
                ? 'Сохранение отправления не подтверждено. Сверьте журнал или повторите тот же запрос.'
                : `Запрос на ${interrupted.trackingPaused ? 'остановку' : 'возобновление'} отслеживания ${interrupted.trackingNumber} не подтверждён. Сверьте запись в журнале.`}</p>
              {(journal.retryError || journal.saveError) && <p role="alert">{journal.retryError || journal.saveError}</p>}
              <div className="flex flex-wrap gap-2">
                {!journal.retryError && <button type="button" className={primary} disabled={journal.saving} onClick={() => void saveFromList(interrupted)}>
                  Повторить сохранение
                </button>}
                <button type="button" className={secondary} disabled={journal.saving} onClick={journal.beginDraft}>
                  Сверка завершена
                </button>
              </div>
            </div>
          ) : null}
          {!interrupted && journal.saveError && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-800">{journal.saveError}</p>}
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
                {journal.items.some(row => isPostalTrackingStatus(row.status)) && (
                  <p className="text-xs text-slate-600">{trackingDisclaimer}</p>
                )}
                <ol className="divide-y divide-slate-100 border-t border-slate-100">
                  {journal.items.map(row => (
                    <PostalItem key={row.id} row={row} caseId={caseId} timeZoneId={timeZoneId} history={history} saving={journal.saving}
                      onHistory={() => { setNotice(''); journal.setEntryId(row.entryId); }}
                      onToggle={editable && isActivePostalTrackingStatus(row.status) ? () => void saveFromList(trackingChange(row)) : undefined}
                      onEdit={editable ? () => edit(row) : undefined} />
                  ))}
                </ol>
                <JournalPagination page={journal.page} pageSize={journal.pageSize} total={journal.total}
                  onChange={page => { if (!journal.saving) journal.setPage(page); }} />
              </>
            )}
        </>
      )}
    </JournalPanel>
  );
}

export function CasePostalJournal(props: PostalProps) {
  const zone = normalizeUserTimeZoneId(props.timeZoneId);
  return <PostalPanel key={`${props.caseId}:${props.canEdit}`} {...props} timeZoneId={zone} />;
}
