import { useEffect, useMemo, useRef, useState } from 'react';
import { GitMerge, Loader2, Search, X } from 'lucide-react';
import {
  apiService,
  type ContactDirectoryItemDto,
  type ContactMergePreviewDto,
  type ContactMergeRequestDto,
} from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { findContactDuplicateGroups } from '../../utils/contactDuplicates';
import { useDocumentDeliveryOwner, type DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';

type Props = { onClose: () => void; onMerged: () => void; ownerScope?: string; readOwner?: DocumentReadOwner; enabled?: boolean };

function keyOf(contact: ContactDirectoryItemDto) {
  return `${contact.sourceType}:${contact.sourceId}`;
}

function kindLabel(contact: ContactDirectoryItemDto) {
  if (contact.sourceType === 'client') return 'Клиент';
  if (contact.sourceType === 'legal') return 'Организация';
  return contact.hasFullProfile ? 'Быстрый контакт с полной карточкой' : 'Быстрый контакт';
}

const pageSize = 50;

function contactOption(contact: ContactDirectoryItemDto, matchedDetail?: string) {
  const detail = matchedDetail ?? (contact.phone || contact.phones[0] || contact.email || contact.emails[0]);
  return `${contact.fullName} · ${kindLabel(contact)} #${contact.sourceId}${detail ? ` · ${detail}` : ''}`;
}

function indexContact(contact: ContactDirectoryItemDto) {
  const label = contactOption(contact);
  const phones = [...new Set([contact.phone ?? '', ...contact.phones])].filter(Boolean).map(value => {
    const digits = value.replace(/\D/g, '');
    const alternate = digits.replace(/^[78](?=\d{10}$)/, prefix => prefix === '8' ? '7' : '8');
    return { value, digits, alternate };
  });
  const emails = [...new Set([contact.email ?? '', ...contact.emails])].filter(Boolean)
    .map(value => ({ value, text: value.toLocaleLowerCase('ru') }));
  return { key: keyOf(contact), contact, label, text: label.toLocaleLowerCase('ru'), phones, emails };
}

function useContactPicker(index: ReturnType<typeof indexContact>[], selected?: ContactDirectoryItemDto) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const matches = useMemo<{ key: string; label: string }[]>(() => {
    const query = search.trim().toLocaleLowerCase('ru');
    if (!query) return index;
    const digits = /^[+\d().\s-]+$/.test(query) ? query.replace(/\D/g, '') : '';
    const found: { key: string; label: string }[] = [];
    for (const row of index) {
      if (row.text.includes(query)) {
        found.push(row);
        continue;
      }
      const phone = digits ? row.phones.find(item => item.digits.includes(digits) || item.alternate.includes(digits)) : undefined;
      const detail = phone?.value ?? row.emails.find(item => item.text.includes(query))?.value;
      if (detail) found.push({ key: row.key, label: contactOption(row.contact, detail) });
    }
    return found;
  }, [index, search]);

  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const start = currentPage * pageSize;
  const end = Math.min(start + pageSize, matches.length);
  const options = matches.slice(start, end);
  const pinned = selected && !options.some(option => option.key === keyOf(selected));
  if (selected && pinned) options.unshift({ key: keyOf(selected), label: contactOption(selected) });
  return {
    options, pinned, start, end, total: matches.length, search,
    changeSearch(value: string) { setSearch(value); setPage(0); },
    previous() { if (start > 0) setPage(currentPage - 1); },
    next() { if (end < matches.length) setPage(currentPage + 1); },
  };
}

const russianPlural = new Intl.PluralRules('ru');

function groupSize(count: number) {
  const form = russianPlural.select(count);
  return `${count} ${form === 'one' ? 'запись' : form === 'few' ? 'записи' : 'записей'}`;
}

export function ContactMergeModal(props: Props) {
  const key = JSON.stringify([props.ownerScope, props.readOwner?.scope, props.enabled, captureAuthSessionIdentity()]);
  return <ContactMergeScreen key={key} {...props} />;
}

function ContactMergeScreen({ onClose, onMerged, ownerScope, readOwner, enabled = true }: Props) {
  const dialogOwner = useDocumentDeliveryOwner(JSON.stringify([ownerScope, readOwner?.scope, enabled]));
  const [closed, setClosed] = useState(false);
  const captureParent = readOwner?.capture;
  const captureDialog = dialogOwner.capture;
  const captureCurrent = () => {
    const local = enabled && !closed ? captureDialog() : null;
    const parent = captureParent?.();
    return local && (!captureParent || parent) ? { isCurrent: () => local.isCurrent() && (!parent || parent.isCurrent()) } : null;
  };
  const { confirm } = useDialog();
  const toast = useToast();
  const [contacts, setContacts] = useState<ContactDirectoryItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [primaryKey, setPrimaryKey] = useState('');
  const [duplicateKey, setDuplicateKey] = useState('');
  const [previewState, setPreview] = useState<{ scope: string; value: ContactMergePreviewDto } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const pairOwner = useDocumentDeliveryOwner(JSON.stringify([dialogOwner.scope, primaryKey, duplicateKey]));
  const { capture: capturePair, scope: pairScope } = pairOwner;
  const merging = pairOwner.busy;
  const preview = previewState?.scope === pairScope && capturePair() && captureCurrent() ? previewState.value : null;
  const [readRetry, setReadRetry] = useState(0);
  const [previewRetry, setPreviewRetry] = useState(0);
  const [readError, setReadError] = useState(false);
  const previewRequestId = useRef(0);
  const pendingConfirmation = useRef<AbortController | null>(null);
  useEffect(() => () => pendingConfirmation.current?.abort(), [pairScope, closed]);

  useEffect(() => {
    const local = enabled && !closed ? captureDialog() : null; const parent = captureParent?.();
    if (!local || (captureParent && !parent)) return;
    const controller = new AbortController();
    const current = () => local.isCurrent() && (!parent || parent.isCurrent()) && !controller.signal.aborted;
    setLoading(true); setError(null); setReadError(false);
    void apiService.getContacts({ scope: 'all', includeLinkedProfiles: true }, { signal: controller.signal }).then((items) => {
      if (current()) setContacts(items.filter((item) => item.isActive && !item.auditIsDeleted));
    }).catch((cause) => {
      if (current()) { setContacts([]); setReadError(true); setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить контакты')); }
    }).finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [enabled, closed, captureDialog, captureParent, readRetry]);

  const groups = useMemo(() => findContactDuplicateGroups(contacts), [contacts]);
  const byKey = useMemo(() => new Map(contacts.map((item) => [keyOf(item), item])), [contacts]);
  const primary = byKey.get(primaryKey);
  const duplicate = byKey.get(duplicateKey);
  const searchIndex = useMemo(() => contacts.map(indexContact), [contacts]);
  const primaryPicker = useContactPicker(searchIndex, primary);
  const duplicatePicker = useContactPicker(searchIndex, duplicate);
  const differentKinds = Boolean(primary && duplicate && primary.contactType !== duplicate.contactType);
  const differentSources = Boolean(primary && duplicate && primary.sourceType !== duplicate.sourceType);
  const reverseMixedPair = primary?.sourceType === 'external'
    && (duplicate?.sourceType === 'client' || duplicate?.sourceType === 'legal');
  const unsupportedMixedPair = differentSources && !(reverseMixedPair || (duplicate?.sourceType === 'external'
    && (primary?.sourceType === 'client' || primary?.sourceType === 'legal')));
  const sameRecord = Boolean(primaryKey && primaryKey === duplicateKey);

  useEffect(() => {
    const requestId = ++previewRequestId.current;
    const local = capturePair(); const parent = captureParent?.(); const dialog = captureDialog();
    setPreview(null); setPreviewing(false);
    if (!enabled || closed || !local || !dialog || (captureParent && !parent) || !primary || !duplicate || sameRecord || differentKinds || unsupportedMixedPair) return;
    setError(null); setPreviewing(true);
    const controller = new AbortController();
    const current = () => requestId === previewRequestId.current && local.isCurrent() && dialog.isCurrent()
      && (!parent || parent.isCurrent()) && !controller.signal.aborted;
    const request: ContactMergeRequestDto = {
      primarySourceType: primary.sourceType, primarySourceId: primary.sourceId,
      duplicateSourceType: duplicate.sourceType, duplicateSourceId: duplicate.sourceId,
    };
    void apiService.previewContactMerge(request, { signal: controller.signal }).then((result) => {
      if (current()) setPreview({ scope: pairScope, value: result });
    }).catch((cause) => {
      if (current()) setError(extractDisplayErrorMessage(cause, 'Не удалось проверить карточки'));
    }).finally(() => { if (current()) setPreviewing(false); });
    return () => controller.abort();
  }, [differentKinds, duplicate, primary, sameRecord, unsupportedMixedPair, enabled, closed, capturePair, pairScope, captureDialog, captureParent, previewRetry]);

  const chooseGroup = (group: (typeof groups)[number]) => {
    if (!captureCurrent() || merging || !groups.includes(group)) return;
    const { primary: suggestedPrimary, duplicate: suggestedDuplicate } = group.suggestion;
    setPrimaryKey(keyOf(suggestedPrimary));
    setDuplicateKey(keyOf(suggestedDuplicate));
    primaryPicker.changeSearch(suggestedPrimary.fullName);
    duplicatePicker.changeSearch(suggestedDuplicate.fullName);
  };

  const handleClose = () => {
    if (!captureCurrent() || merging) return;
    setClosed(true); dialogOwner.invalidate(); onClose();
  };
  const merge = async () => {
    const owner = captureCurrent();
    if (!owner || !primary || !duplicate || !preview?.canMerge || previewing) return;
    const operation = pairOwner.begin('merge'); if (!operation) return;
    const confirmation = new AbortController(); pendingConfirmation.current = confirmation;
    const current = () => owner.isCurrent() && operation.isCurrent();
    try {
      const approved = await confirm({
        signal: confirmation.signal,
        title: 'Объединить контакты?',
        description: `Основной останется «${primary.fullName}» (#${primary.sourceId}). «${duplicate.fullName}» (#${duplicate.sourceId}) будет архивирован; ${preview.affectedLinks} связей будут перенесены.${reverseMixedPair ? ' Для выбранного быстрого контакта будет создана новая полная карточка, к ней перейдут дела и документы.' : ''} Отменить перенос связей одной кнопкой нельзя.`,
        confirmLabel: 'Объединить и архивировать', cancelLabel: 'Отмена', variant: 'danger',
      });
      if (!approved || !current()) return;
      setError(null);
      await apiService.mergeContacts({
        primarySourceType: primary.sourceType, primarySourceId: primary.sourceId,
        duplicateSourceType: duplicate.sourceType, duplicateSourceId: duplicate.sourceId,
      });
      if (!current()) return;
      toast.success('Контакты объединены. Дубль сохранён в архиве.', 'Контакты');
      if (!current()) return; onMerged();
      if (!current()) return; dialogOwner.invalidate(); onClose();
    } catch (cause) {
      if (current()) setError(extractDisplayErrorMessage(cause, 'Не удалось объединить контакты'));
    } finally {
      if (pendingConfirmation.current === confirmation) pendingConfirmation.current = null;
      confirmation.abort(); operation.finish();
    }
  };

  if (!captureCurrent()) return null;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-slate-950/60 p-3">
      <div role="dialog" aria-modal="true" aria-label="Объединение дублей контактов" className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 p-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><GitMerge className="h-5 w-5" /> Объединение дублей</h2>
            <p className="text-sm text-slate-600">Выберите основную карточку вручную. Дубль останется в архиве, связи перейдут к основной.</p>
            <p role="status" aria-label="Результат поиска дублей" className="sr-only">{!loading && !readError ? `Групп возможных совпадений: ${groups.length}.` : ''}</p>
          </div>
          <button type="button" onClick={handleClose} disabled={merging} aria-label="Закрыть объединение" className="rounded-lg p-2 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3 overflow-y-auto p-3">
          {loading ? <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="h-4 w-4 animate-spin" /> Ищем возможные дубли…</p> : null}
          {!loading && !readError ? (
            <section className="rounded-xl border border-slate-200 p-3">
              <h3 className="text-sm font-semibold">Возможные совпадения: {groups.length}</h3>
              <p className="text-xs text-slate-500">Сравниваем телефон, email и ИНН организаций. Перед объединением проверьте обе карточки.</p>
              <div className="mt-2 flex max-h-36 flex-wrap gap-2 overflow-y-auto">
                {groups.length === 0 ? <span className="text-sm text-slate-500">Совпадений не найдено. Можно выбрать две карточки вручную.</span> : groups.map((group) => {
                  const { primary: main, duplicate: other, matches } = group.suggestion;
                  const label = (item: ContactDirectoryItemDto) => main.fullName === other.fullName
                    ? `${item.fullName} (${kindLabel(item)} #${item.sourceId})` : item.fullName;
                  return (
                    <button key={`${keyOf(main)}|${keyOf(other)}`} type="button" disabled={merging} onClick={() => chooseGroup(group)}
                      className="min-w-0 max-w-full rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-left text-xs text-blue-800 [overflow-wrap:anywhere] hover:bg-blue-100">
                      <span className="block font-semibold">Основная — {label(main)} · Дубль — {label(other)}</span>{' '}
                      <span>В группе {groupSize(group.contacts.length)} · {matches.join(', ')}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              { label: 'Основная карточка', value: primaryKey, setValue: setPrimaryKey, picker: primaryPicker },
              { label: 'Дубль в архив', value: duplicateKey, setValue: setDuplicateKey, picker: duplicatePicker },
            ] as const).map(({ label, value, setValue, picker }) => (
              <div key={label} className="min-w-0 text-sm font-semibold text-slate-700">
                {label}
                <span className="mt-1 flex items-center gap-2 rounded-lg border border-slate-300 px-2">
                  <Search className="h-4 w-4 text-slate-400" />
                  <input type="search" aria-label={`Поиск. ${label}`} value={picker.search} disabled={merging || loading || readError}
                    onChange={event => { if (captureCurrent() && !merging) picker.changeSearch(event.target.value); }}
                    placeholder="Поиск по имени, телефону или email" className="min-w-0 flex-1 py-2 outline-none" />
                </span>
                <select aria-label={label} value={value} disabled={merging || loading || readError}
                  onChange={event => {
                    const key = event.target.value;
                    if (captureCurrent() && !merging && (!key || byKey.has(key))) setValue(key);
                  }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                  <option value="">Выберите контакт</option>
                  {picker.options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                </select>
                {!loading && !readError && (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs font-normal">
                    <span aria-live="polite">
                      {picker.total ? `${picker.start + 1}–${picker.end} из ${picker.total}` : 'Контакты не найдены.'}
                      {picker.pinned && ' Выбранная карточка показана отдельно.'}
                    </span>
                    {picker.total > pageSize && (
                      <>
                        <button type="button" aria-label={`Предыдущая страница. ${label}`} disabled={merging || picker.start === 0}
                          onClick={() => { if (captureCurrent() && !merging) picker.previous(); }}
                          className="rounded border border-slate-300 px-2 py-1 disabled:opacity-50">Назад</button>
                        <button type="button" aria-label={`Следующая страница. ${label}`} disabled={merging || picker.end === picker.total}
                          onClick={() => { if (captureCurrent() && !merging) picker.next(); }}
                          className="rounded border border-slate-300 px-2 py-1 disabled:opacity-50">Далее</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          {sameRecord ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Выберите две разные карточки.</p> : null}
          {differentKinds ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Человека нельзя объединить с организацией.</p> : null}
          {unsupportedMixedPair ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Объединять можно карточки одного вида: человека с человеком или организацию с организацией.</p> : null}
          {reverseMixedPair ? <p className="rounded-lg bg-blue-50 p-2 text-sm text-blue-800">Быстрый контакт останется основным. Система создаст для него новую полную карточку и перенесёт на неё связи архивируемой карточки.</p> : null}
          {previewing ? <p role="status" className="text-sm text-slate-600">Проверяем связи и права…</p> : null}
          {preview ? (
            <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="font-semibold">Будет перенесено связей: {preview.affectedLinks}</p>
              <p className="mt-1">Телефоны: {preview.phones.join(', ') || '—'}</p>
              <p>Email: {preview.emails.join(', ') || '—'}</p>
              {preview.conflicts.map((message) => <p key={message} className="mt-1 text-rose-700">{message}</p>)}
              <p className="mt-2 text-xs text-slate-500">Различающиеся сведения, не вошедшие в основную карточку, сохраняются в архивной записи. Её можно найти в журнале удалённых объектов.</p>
            </section>
          ) : null}
          {error ? <div role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{error}
            <button type="button" disabled={merging} onClick={() => { if (!captureCurrent() || merging) return; if (readError) setReadRetry(value => value + 1); else setPreviewRetry(value => value + 1); }} className="ml-2 underline">{readError ? 'Загрузить контакты повторно' : 'Повторить проверку'}</button>
          </div> : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 p-3">
          <button type="button" onClick={handleClose} disabled={merging} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Отмена</button>
          <button type="button" onClick={() => void merge()} disabled={!preview?.canMerge || previewing || merging} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {merging ? 'Объединяем…' : 'Объединить и архивировать'}
          </button>
        </div>
      </div>
    </div>
  );
}
