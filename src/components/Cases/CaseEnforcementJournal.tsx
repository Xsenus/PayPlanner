import { useId, useState, type FormEvent } from 'react';
import { ChevronRight, FileText, Gavel, History, Plus, RefreshCw, Scale, Search } from 'lucide-react';

import type { CaseJournalDraft, CaseJournalRow } from '../../services/api';
import { courtAmountToInput, parseCourtAmountInput } from '../../utils/courtAmounts';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, parseInstant, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_OPTIONS } from '../../utils/timeZoneOptions';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { JournalDocumentDownload, JournalDocumentPicker, JournalPagination, JournalPanel } from './CaseJournalShared';
import { useCaseJournal, type JournalAttempt } from './useCaseJournal';

type Entry = CaseJournalRow<'enforcement'>;
type Draft = CaseJournalDraft<'enforcement'>;

interface JournalProps {
  caseId: number;
  canEdit: boolean;
  timeZoneId?: string;
  writSubmittedAt?: string | null;
  retainedAttempt?: JournalAttempt<'enforcement'>;
}

const statuses = {
  opened: { label: 'Возбуждено', color: 'bg-blue-50 text-blue-800' },
  active: { label: 'В работе', color: 'bg-indigo-50 text-indigo-800' },
  partial: { label: 'Частично исполнено', color: 'bg-amber-50 text-amber-900' },
  terminated: { label: 'Прекращено', color: 'bg-slate-100 text-slate-700' },
  completed: { label: 'Окончено', color: 'bg-emerald-50 text-emerald-800' },
} satisfies Record<Draft['status'], { label: string; color: string }>;
const statusOptions = Object.entries(statuses).map(([value, { label }]) => <option key={value} value={value}>{label}</option>);
const field = 'mt-1 block w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm font-normal text-slate-900 read-only:bg-slate-100';
const secondary = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';

function fullProceedingNumber(value: string): string | undefined {
  const number = value.toUpperCase().replace(/^\s*№/u, '').replace(/\s/gu, '').replace(/[‐‑‒–—−]/gu, '-');
  return /^\d+\/\d{2}\/\d{5}-ИП$/u.test(number) && number.length <= 80 ? number : undefined;
}

function EnforcementEditor({ caseId, previous, initialNumber, timeZoneId, saving, verification, saveError, onSave, onCancel }: {
  caseId: number;
  previous?: Entry;
  initialNumber?: string;
  timeZoneId: string;
  saving: boolean;
  verification: 'ready' | 'checking' | 'failed' | 'changed';
  saveError: string | null;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [status, setStatus] = useState<Draft['status']>(previous?.status ?? 'opened');
  const [localTime, setLocalTime] = useState(() => {
    const start = previous ? Math.max(Date.now(), parseInstant(previous.occurredAt).getTime()) : Date.now();
    return toTimeZoneDateTimeInput(new Date(start), timeZoneId);
  });
  const [documentId, setDocumentId] = useState<number | null>(null);
  const [validation, setValidation] = useState('');
  const canSubmit = !saving && verification === 'ready';
  const zoneHelp = useId();
  const zoneLabel = USER_TIME_ZONE_OPTIONS.find(zone => zone.value === timeZoneId)?.label ?? timeZoneId;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const proceedingNumber = previous?.proceedingNumber ?? text('proceedingNumber');
    const department = text('department');
    const debtor = text('debtor');
    const action = text('action');
    if (!proceedingNumber || !department || !debtor || !action) {
      return setValidation('Укажите номер производства, подразделение ФССП, должника и действие.');
    }
    if (!localTime) return setValidation('Укажите дату и время события.');
    // The picker only shows minutes. Never regress a recorded event to the start of that minute.
    const occurredAt = previous && toTimeZoneDateTimeInput(previous.occurredAt, timeZoneId) === localTime
      ? parseInstant(previous.occurredAt).toISOString()
      : fromTimeZoneDateTimeInput(localTime, timeZoneId);
    if (toTimeZoneDateTimeInput(occurredAt, timeZoneId) !== localTime) {
      return setValidation('Проверьте дату и время события в выбранном часовом поясе.');
    }
    if (previous && parseInstant(occurredAt) < parseInstant(previous.occurredAt)) {
      return setValidation('Дата и время события не могут быть раньше предыдущего события.');
    }
    const amount = parseCourtAmountInput(text('amount'));
    const balance = parseCourtAmountInput(text('balance'));
    if (amount === null || balance === null || !Number.isFinite(amount) || !Number.isFinite(balance)) {
      return setValidation('Укажите сумму и остаток от 0 до 999 999 999 999,99 ₽ с точностью до копеек.');
    }
    if (balance > amount) return setValidation('Остаток не может превышать сумму взыскания.');
    if (status === 'partial' && (balance === 0 || balance === amount)) {
      return setValidation('При частичном исполнении остаток должен быть больше нуля и меньше суммы взыскания.');
    }
    setValidation('');
    onSave({
      ...(previous && { entryId: previous.entryId, expectedVersion: previous.version }),
      proceedingNumber, department, debtor, officer: text('officer') || null,
      amount, balance, status, action, occurredAt, note: text('note') || null, documentId,
    });
  }

  return (
    <form aria-label={previous ? 'Новое событие' : 'Новое исполнительное производство'} onSubmit={submit} onInput={() => setValidation('')} noValidate className="space-y-3">
      <fieldset disabled={saving} className="grid min-w-0 gap-3 text-xs font-medium text-slate-700 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold text-slate-900">{previous ? 'Новое событие' : 'Новое исполнительное производство'}</legend>
        {previous && <p className="font-normal leading-5 text-slate-600 sm:col-span-2">
          Последнее событие — {formatDateTimeInTimeZone(previous.occurredAt, timeZoneId)}. Предыдущая запись останется в истории.
        </p>}
        <label className="min-w-0">Номер исполнительного производства<span aria-hidden="true"> *</span>
          <input name="proceedingNumber" autoFocus={!previous} required readOnly={!!previous} maxLength={80} defaultValue={previous?.proceedingNumber ?? initialNumber} className={field} />
        </label>
        <label className="min-w-0">Подразделение ФССП<span aria-hidden="true"> *</span>
          <input name="department" required maxLength={300} defaultValue={previous?.department} className={field} />
        </label>
        <label className="min-w-0">Должник<span aria-hidden="true"> *</span>
          <input name="debtor" required maxLength={250} defaultValue={previous?.debtor} className={field} />
        </label>
        <label className="min-w-0">Судебный пристав
          <input name="officer" maxLength={250} defaultValue={previous?.officer ?? ''} className={field} />
        </label>
        <label className="min-w-0">Сумма взыскания, ₽<span aria-hidden="true"> *</span>
          <input name="amount" inputMode="decimal" required defaultValue={courtAmountToInput(previous?.amount)} className={field} />
        </label>
        <label className="min-w-0">Остаток долга, ₽<span aria-hidden="true"> *</span>
          <input name="balance" inputMode="decimal" required defaultValue={courtAmountToInput(previous?.balance)} className={field} />
        </label>
        <label className="min-w-0">Статус производства<span aria-hidden="true"> *</span>
          <SystemSelect aria-label="Статус производства" value={status} required disabled={saving}
            onChange={event => { setValidation(''); setStatus(event.target.value as Draft['status']); }} className="mt-1 w-full">
            {statusOptions}
          </SystemSelect>
        </label>
        <label className="min-w-0">Дата и время события<span aria-hidden="true"> *</span>
          <SystemDateInput aria-label="Дата и время события" aria-describedby={zoneHelp} type="datetime-local" required disabled={saving}
            value={localTime} onChange={event => { setValidation(''); setLocalTime(event.target.value); }} className="mt-1 w-full" />
          <span id={zoneHelp} className="mt-1 block font-normal text-slate-500">{zoneLabel}</span>
        </label>
        <label className="min-w-0 sm:col-span-2">Действие<span aria-hidden="true"> *</span>
          <input name="action" autoFocus={!!previous} required maxLength={300} placeholder="Например, вынесено постановление" className={field} />
        </label>
        <label className="min-w-0 sm:col-span-2">Описание события
          <textarea name="note" maxLength={1000} rows={2} className={field} />
        </label>
        <div className="min-w-0 sm:col-span-2">
          <JournalDocumentPicker caseId={caseId} value={documentId} onChange={setDocumentId} disabled={saving} />
        </div>
      </fieldset>
      {validation || saveError ? <p role="alert" className="text-sm text-rose-700">{validation || saveError}</p> : null}
      {verification === 'checking' && <p role="status" className="text-slate-600">Сверяем данные с журналом ФССП…</p>}
      {verification === 'failed' && <p className="text-amber-900">Перед сохранением повторите загрузку журнала. Введённые данные останутся в форме.</p>}
      {verification === 'changed' && <p className="text-amber-900">Данные производства изменились. Скопируйте нужный текст, закройте форму и откройте актуальную запись.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={saving} onClick={onCancel} className={secondary}>Отмена</button>
        <button type="submit" disabled={!canSubmit} className={primary}>{saving ? 'Сохранение…' : 'Сохранить запись'}</button>
      </div>
    </form>
  );
}

function EnforcementEvent({ caseId, row, timeZoneId, history, onAppend, onHistory }: {
  caseId: number;
  row: Entry;
  timeZoneId: string;
  history: boolean;
  onAppend?: () => void;
  onHistory: () => void;
}) {
  const { label, color } = statuses[row.status];
  const Icon = row.documentId ? FileText : Gavel;
  const [expanded, setExpanded] = useState(history);
  const detailsId = useId();
  return (
    <li className="min-w-0 py-2">
      <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(value => !value)}
        className="grid w-full grid-cols-[1.25rem_minmax(0,1fr)_1rem] items-start gap-x-2 gap-y-1 rounded-md py-1 text-left hover:bg-slate-50 sm:grid-cols-[1.25rem_5.25rem_minmax(0,1fr)_auto_1rem]">
        <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 text-blue-800" />
        <time className="text-xs leading-5 tabular-nums text-slate-600" dateTime={row.occurredAt}>{formatDateTimeInTimeZone(row.occurredAt, timeZoneId)}</time>
        <span className="col-start-2 row-start-2 min-w-0 [overflow-wrap:anywhere] sm:col-start-3 sm:row-start-1">
          <span className="block font-semibold text-blue-950">{row.action}</span>
          <span className="block text-xs leading-5 text-slate-700">№ {row.proceedingNumber}</span>
          <span className="block text-xs leading-5 text-slate-500">{row.department}</span>
        </span>
        <span className={`col-start-2 row-start-3 justify-self-start rounded-full px-2 py-1 text-xs font-medium sm:col-start-4 sm:row-start-1 ${color}`}>{label}</span>
        <ChevronRight aria-hidden="true" className={`col-start-3 row-start-1 mt-0.5 h-4 w-4 text-slate-500 sm:col-start-5 ${expanded ? 'rotate-90' : ''}`} />
      </button>
      <div id={detailsId} hidden={!expanded} className="ml-7 space-y-2 pt-1 text-slate-700 [overflow-wrap:anywhere]">
        {expanded && <>
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt className="text-xs text-slate-500">Должник</dt><dd>{row.debtor}</dd></div>
            <div><dt className="text-xs text-slate-500">Судебный пристав</dt><dd>{row.officer || 'Не указан'}</dd></div>
            <div><dt className="text-xs text-slate-500">Сумма взыскания</dt><dd>{formatCurrencySmart(row.amount).full}</dd></div>
            <div><dt className="text-xs text-slate-500">Остаток долга</dt><dd>{formatCurrencySmart(row.balance).full}</dd></div>
          </dl>
          {row.note ? <p className="whitespace-pre-wrap">{row.note}</p> : null}
          {row.documentId ? <JournalDocumentDownload caseId={caseId} documentId={row.documentId} documentName={row.documentName} /> : null}
          <p className="text-xs text-slate-500">Запись от {formatDateTimeInTimeZone(row.createdAt, timeZoneId)}{row.authorName ? ` · ${row.authorName}` : ''}</p>
          {!history && (
            <div className="flex flex-wrap gap-2">
              {onAppend && <button type="button" className={secondary} onClick={onAppend}><Plus aria-hidden="true" className="h-4 w-4" />Добавить событие</button>}
              <button type="button" className={secondary} onClick={onHistory}><History aria-hidden="true" className="h-4 w-4" />История производства</button>
            </div>
          )}
        </>}
      </div>
    </li>
  );
}

export function CaseEnforcementJournal(props: JournalProps) {
  return <EnforcementJournalContent key={`${props.caseId}:${props.canEdit}`} {...props} />;
}

function EnforcementJournalContent({ caseId, canEdit, timeZoneId, writSubmittedAt, retainedAttempt }: JournalProps) {
  const journal = useCaseJournal('enforcement', caseId, canEdit, retainedAttempt);
  const { interrupted } = journal;
  const [editor, setEditor] = useState<{ previous?: Entry; initialNumber?: string; zone: string } | null>(null);
  const [notice, setNotice] = useState('');
  const zone = normalizeUserTimeZoneId(timeZoneId);
  const history = journal.entryId !== null;
  const filtered = !!(journal.search.trim() || journal.status || journal.allEvents);
  const initialNumber = !journal.status && !journal.total && !journal.error && !journal.loading
    ? fullProceedingNumber(journal.search) : undefined;
  const current = editor?.previous;
  // A conflict triggers a fresh read. An unavailable version is not a confirmed match.
  const verification = journal.loading ? 'checking' : journal.error ? 'failed'
    : current && !journal.items.some(row => row.entryId === current.entryId && row.id === current.id && row.version === current.version)
      ? 'changed' : 'ready';

  function begin(previous?: Entry) {
    setNotice('');
    journal.beginDraft();
    setEditor({ previous, initialNumber: previous ? undefined : initialNumber, zone });
  }

  async function save(draft: Draft) {
    if (await journal.save(draft)) {
      setEditor(null);
      setNotice('Запись добавлена в журнал ФССП.');
    }
  }

  function reload() {
    setNotice('');
    journal.reload();
  }

  return (
    <JournalPanel title="Журнал ФССП" icon={Scale}
      keepOpen={!!(editor || interrupted || journal.saving || journal.accessDenied || journal.error)}
      actions={!editor && !journal.accessDenied && (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={reload} disabled={journal.loading} className={secondary} aria-label="Обновить журнал ФССП" title="Обновить журнал ФССП">
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
            </button>
            {canEdit && !interrupted && !history && !journal.allEvents && (
              <button type="button" className={primary} disabled={journal.loading || !!journal.error} onClick={() => begin()}>
                <Plus aria-hidden="true" className="h-4 w-4" />{initialNumber ? 'Добавить по введённому номеру' : 'Добавить производство'}
              </button>
            )}
          </div>
      )}>
      <p className="text-xs leading-5 text-slate-600">
        {writSubmittedAt && !journal.accessDenied && <>Исполнительный лист подан в ФССП {toRuDate(writSubmittedAt)}. </>}
        Поиск идёт только по журналу этого дела. Сведения вносятся вручную и могут устареть. Записи в журнале не меняют платежи по делу.
        {!journal.accessDenied && !history && (
          <> <a className="font-medium text-blue-700 underline" href="https://fssp.gov.ru/iss/ip/" target="_blank" rel="noopener noreferrer">
            Проверить на сайте ФССП
          </a>. Выберите «Поиск по номеру ИП» и вставьте номер.</>
        )}
      </p>
      {notice && !history && !filtered && !journal.accessDenied && journal.page === 1 && <p role="status" className="text-emerald-800">{notice}</p>}
      {journal.error && (
        <div role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">
          {journal.error} {!journal.accessDenied && <button type="button" onClick={reload} disabled={journal.loading} className="font-semibold underline">Повторить загрузку</button>}
        </div>
      )}
      {journal.accessDenied ? (
        !journal.error && <p role="alert" className="text-rose-700">{journal.saveError || 'Нет доступа к журналу.'}</p>
      ) : editor ? (
        <EnforcementEditor caseId={caseId} previous={current} initialNumber={editor.initialNumber} timeZoneId={editor.zone} saving={journal.saving} verification={verification}
          saveError={journal.saveError} onSave={save} onCancel={() => { journal.beginDraft(); setEditor(null); }} />
      ) : (
        <>
          {history ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-slate-800 [overflow-wrap:anywhere]">История производства{journal.items[0] && ` № ${journal.items[0].proceedingNumber}`}</h3>
              <button type="button" className={secondary} onClick={() => journal.setEntryId(null)}>К журналу</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-0 flex-1 basis-48">
                <Search aria-hidden="true" className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                <input type="search" maxLength={100} aria-label="Поиск по журналу ФССП" placeholder="Номер ИП или текст записи"
                  className="w-full rounded-lg border border-slate-200 py-2 pl-8 pr-2" value={journal.search} onChange={event => journal.setSearch(event.target.value)} />
              </label>
              <SystemSelect aria-label={journal.allEvents ? 'Статус на дату события' : 'Фильтр по статусу производства'} value={journal.status} onChange={event => journal.setStatus(event.target.value)} className="w-full sm:w-52">
                <option value="">Все статусы</option>{statusOptions}
              </SystemSelect>
              <SystemSelect aria-label="Порядок событий" value={journal.order} onChange={event => journal.setOrder(event.target.value === 'asc' ? 'asc' : 'desc')} className="w-full sm:w-44">
                <option value="desc">Сначала новые</option>
                <option value="asc">Сначала старые</option>
              </SystemSelect>
              <label className="inline-flex min-h-8 items-center gap-2 text-slate-800">
                <input type="checkbox" checked={journal.allEvents} onChange={event => journal.setAllEvents(event.target.checked)} />
                Все события
              </label>
              {journal.allEvents && (
                <p className="basis-full text-xs text-slate-600">
                  Статус и остаток показаны на дату события. Чтобы добавить запись, снимите отметку «Все события».
                </p>
              )}
            </div>
          )}
          {interrupted && canEdit && !history && !journal.loading && !journal.error && (
            <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-950">
              <p>Сохранение по производству № {interrupted.proceedingNumber} не подтверждено.
                Сверьте журнал перед повтором.</p>
              <p className="break-words text-sm">{formatDateTimeInTimeZone(interrupted.occurredAt, zone)} · {interrupted.action}
                {' · '}Остаток долга {formatCurrencySmart(interrupted.balance).full}</p>
              {(journal.retryError || journal.saveError) && <p role="alert">{journal.retryError || journal.saveError}</p>}
              <div className="flex flex-wrap gap-2">
                {!journal.retryError && <button type="button" className={primary} disabled={journal.saving}
                  onClick={() => void save(interrupted)}>Повторить сохранение</button>}
                <button type="button" className={secondary} disabled={journal.saving}
                  onClick={journal.beginDraft}>Сверка завершена</button>
              </div>
            </div>
          )}
          {(journal.loading || (!journal.error && !journal.items.length)) && (
            <p role="status" className={journal.loading ? 'text-slate-500' : 'rounded-lg border border-dashed border-slate-200 p-3 text-slate-500'}>
              {journal.loading ? 'Загрузка журнала ФССП…' : history ? 'Нет доступных событий производства.' : filtered ? 'По выбранным условиям записей нет.' : 'По делу пока нет записей ФССП.'}
            </p>
          )}
          {!journal.loading && !journal.error && (
            <>
              {journal.items.length > 0 && (
                <ol className="divide-y divide-slate-100 border-y border-slate-100">
                  {journal.items.map(row => (
                    <EnforcementEvent key={row.id} caseId={caseId} row={row} timeZoneId={zone} history={history}
                      onAppend={canEdit && !interrupted && !history && !journal.allEvents ? () => begin(row) : undefined}
                      onHistory={() => journal.setEntryId(row.entryId)} />
                  ))}
                </ol>
              )}
              <JournalPagination page={journal.page} pageSize={journal.pageSize} total={journal.total} onChange={journal.setPage} />
            </>
          )}
        </>
      )}
    </JournalPanel>
  );
}
