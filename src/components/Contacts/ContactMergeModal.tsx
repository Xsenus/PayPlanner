import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, GitMerge, Loader2, Search, X } from 'lucide-react';
import {
  apiService,
  type ContactDirectoryItemDto,
  type ContactMergePreviewDto,
  type ContactMergeRequestDto,
} from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { contactDuplicatePairKey } from '../../utils/contactDuplicates';
import { useDocumentDeliveryOwner, type DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
import { ContactDuplicateResults } from './ContactDuplicateResults';
import { contactKindLabel } from './contactFormatters';

type Props = { onClose: () => void; onMerged: () => void; ownerScope?: string; readOwner?: DocumentReadOwner; enabled?: boolean };

function keyOf(contact: ContactDirectoryItemDto) {
  return `${contact.sourceType}:${contact.sourceId}`;
}

const pageSize = 50;

function contactOption(contact: ContactDirectoryItemDto, matchedDetail?: string) {
  const detail = matchedDetail ?? (contact.phone || contact.phones[0] || contact.email || contact.emails[0]);
  return `${contact.fullName} · ${contactKindLabel(contact)} #${contact.sourceId}${detail ? ` · ${detail}` : ''}`;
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
      if (query.startsWith('#') ? query === `#${row.contact.sourceId}` : row.text.includes(query)) {
        found.push(row);
        continue;
      }
      if (query.startsWith('#')) continue;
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

function mergeRequest(primary: ContactDirectoryItemDto, duplicate: ContactDirectoryItemDto): ContactMergeRequestDto {
  return {
    primarySourceType: primary.sourceType, primarySourceId: primary.sourceId,
    duplicateSourceType: duplicate.sourceType, duplicateSourceId: duplicate.sourceId,
  };
}

function samePreview(before: ContactMergePreviewDto, current: ContactMergePreviewDto) {
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, index) => item === b[index]);
  return before.canMerge === current.canMerge && before.affectedLinks === current.affectedLinks
    && before.primaryName === current.primaryName && before.duplicateName === current.duplicateName
    && sameList(before.phones, current.phones) && sameList(before.emails, current.emails)
    && sameList(before.conflicts, current.conflicts);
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
  const [directoryState, setDirectoryState] = useState<'loading' | 'ready' | 'error' | 'stopped'>('loading');
  const directoryRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [primaryKey, setPrimaryKey] = useState('');
  const [duplicateKey, setDuplicateKey] = useState('');
  const [previewState, setPreview] = useState<{ scope: string; value: ContactMergePreviewDto } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const pairOwner = useDocumentDeliveryOwner(JSON.stringify([dialogOwner.scope, primaryKey, duplicateKey]));
  const { capture: capturePair, scope: pairScope } = pairOwner;
  const merging = pairOwner.busy;
  const preview = previewState?.scope === pairScope && capturePair() && captureCurrent() ? previewState.value : null;
  const [readRetry, setReadRetry] = useState(0);
  const [previewRetry, setPreviewRetry] = useState(0);
  const readError = directoryState === 'error';
  const previewRequestId = useRef(0);
  const pendingConfirmation = useRef<AbortController | null>(null);
  useEffect(() => () => pendingConfirmation.current?.abort(), [pairScope, closed]);

  useEffect(() => {
    const local = enabled && !closed ? captureDialog() : null; const parent = captureParent?.();
    if (!local || (captureParent && !parent)) return;
    const controller = new AbortController();
    directoryRequest.current = controller;
    const current = () => local.isCurrent() && (!parent || parent.isCurrent()) && !controller.signal.aborted;
    setDirectoryState('loading'); setError(null);
    void apiService.getContacts({ scope: 'all', includeLinkedProfiles: true, mergeCandidates: true }, { signal: controller.signal }).then((items) => {
      if (!current()) return;
      setContacts(items.filter((item) => item.isActive && !item.auditIsDeleted));
      setDirectoryState('ready');
    }).catch((cause) => {
      if (current()) { setContacts([]); setDirectoryState('error'); setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить контакты')); }
    });
    return () => controller.abort();
  }, [enabled, closed, captureDialog, captureParent, readRetry]);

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
    void apiService.previewContactMerge(mergeRequest(primary, duplicate), { signal: controller.signal }).then((result) => {
      if (current()) setPreview({ scope: pairScope, value: result });
    }).catch((cause) => {
      if (current()) setError(extractDisplayErrorMessage(cause, 'Не удалось проверить карточки'));
    }).finally(() => { if (current()) setPreviewing(false); });
    return () => controller.abort();
  }, [differentKinds, duplicate, primary, sameRecord, unsupportedMixedPair, enabled, closed, capturePair, pairScope, captureDialog, captureParent, previewRetry]);

  const clearSelection = (onlyPair?: string) => {
    if (!captureCurrent() || merging) return;
    if (onlyPair && (!primary || !duplicate || contactDuplicatePairKey(primary, duplicate) !== onlyPair)) return;
    setPrimaryKey(''); setDuplicateKey('');
    primaryPicker.changeSearch(''); duplicatePicker.changeSearch('');
    setPreview(null); setError(null);
  };

  const choosePair = (main: ContactDirectoryItemDto, other: ContactDirectoryItemDto) => {
    if (!captureCurrent() || merging || byKey.get(keyOf(main)) !== main || byKey.get(keyOf(other)) !== other) return;
    setPrimaryKey(keyOf(main)); setDuplicateKey(keyOf(other));
    primaryPicker.changeSearch(main.fullName); duplicatePicker.changeSearch(other.fullName);
  };

  const refreshDirectory = () => {
    if (!captureCurrent() || merging || directoryState === 'loading') return;
    clearSelection();
    setContacts([]);
    setDirectoryState('loading');
    setReadRetry(value => value + 1);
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
    const current = () => owner.isCurrent() && operation.isCurrent() && !confirmation.signal.aborted;
    let checking = false;
    try {
      const approved = await confirm({
        signal: confirmation.signal,
        title: 'Объединить контакты?',
        description: `Основной останется «${preview.primaryName}» (${contactKindLabel(primary)} #${primary.sourceId}). Карточка «${preview.duplicateName}» (${contactKindLabel(duplicate)} #${duplicate.sourceId}) перейдёт в архив. Связей к переносу — ${preview.affectedLinks}.${reverseMixedPair ? ' Для выбранного быстрого контакта будет создана новая полная карточка, к ней перейдут дела и документы.' : ''} Отменить перенос связей одной кнопкой нельзя.`,
        confirmLabel: 'Объединить и архивировать', cancelLabel: 'Отмена', variant: 'danger',
      });
      if (!approved || !current()) return;
      setError(null);
      // An approval only applies to the preview the user saw. Server-side
      // authorization and conflict checks still run inside the merge itself.
      const request = mergeRequest(primary, duplicate);
      checking = true;
      setRechecking(true);
      const latest = await apiService.previewContactMerge(request, { signal: confirmation.signal });
      if (!current()) return;
      checking = false;
      setRechecking(false);
      if (!latest.canMerge || !samePreview(preview, latest)) {
        setPreview({ scope: pairScope, value: latest });
        setError(latest.canMerge
          ? 'Сведения изменились. Проверьте обновлённые данные и подтвердите объединение заново.'
          : 'Сведения изменились. Объединение недоступно.');
        return;
      }
      await apiService.mergeContacts(request);
      if (!current()) return;
      toast.success('Контакты объединены. Дубль сохранён в архиве.', 'Контакты');
      if (!current()) return; onMerged();
      if (!current()) return; dialogOwner.invalidate(); onClose();
    } catch (cause) {
      if (current()) {
        if (checking || [401, 403, 404, 409].some(status => isHttpErrorStatus(cause, status))) setPreview(null);
        setError(extractDisplayErrorMessage(cause, checking ? 'Не удалось повторно проверить карточки' : 'Не удалось объединить контакты'));
      }
    } finally {
      if (checking && current()) setRechecking(false);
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
          </div>
          <button type="button" onClick={handleClose} disabled={merging} aria-label="Закрыть объединение" className="rounded-lg p-2 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3 overflow-y-auto p-3">
          {directoryState === 'loading' && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <p role="status" className="flex items-center gap-2 text-slate-600"><Loader2 className="h-4 w-4 animate-spin" /> Ищем возможные дубли…</p>
              <button type="button" className="text-blue-700 underline" onClick={() => {
                if (!captureCurrent() || merging) return;
                directoryRequest.current?.abort();
                setDirectoryState('stopped');
              }}>Остановить загрузку</button>
            </div>
          )}
          {directoryState === 'stopped' && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <p role="status">Поиск остановлен.</p>
              <button type="button" className="text-blue-700 underline" onClick={refreshDirectory}>Запустить поиск</button>
            </div>
          )}
          <ContactDuplicateResults contacts={contacts} ready={directoryState === 'ready'} disabled={merging}
            onRefresh={refreshDirectory} onClearSelection={clearSelection}
            onChoose={({ suggestion }) => choosePair(suggestion.primary, suggestion.duplicate)} />
          {directoryState === 'ready' && (
            <div className="grid gap-3 sm:grid-cols-2">
              {([
                { label: 'Основная карточка', value: primaryKey, setValue: setPrimaryKey, picker: primaryPicker },
                { label: 'Дубль в архив', value: duplicateKey, setValue: setDuplicateKey, picker: duplicatePicker },
              ] as const).map(({ label, value, setValue, picker }) => (
                <div key={label} className="min-w-0 text-sm font-semibold text-slate-700">
                  {label}
                  <span className="mt-1 flex items-center gap-2 rounded-lg border border-slate-300 px-2">
                    <Search className="h-4 w-4 text-slate-400" />
                    <input type="search" aria-label={`Поиск. ${label}`} value={picker.search} disabled={merging}
                      onChange={event => { if (captureCurrent() && !merging) picker.changeSearch(event.target.value); }}
                      placeholder="Имя, телефон, email или #номер" className="min-w-0 flex-1 py-2 outline-none" />
                  </span>
                  <select aria-label={label} value={value} disabled={merging}
                    onChange={event => {
                      const key = event.target.value;
                      if (captureCurrent() && !merging && (!key || byKey.has(key))) setValue(key);
                    }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm">
                    <option value="">Выберите контакт</option>
                    {picker.options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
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
                </div>
              ))}
            </div>
          )}
          {primary && duplicate && !sameRecord && !differentKinds && !unsupportedMixedPair && (
            <button type="button" disabled={merging} onClick={() => choosePair(duplicate, primary)}
              className="mx-auto flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <ArrowLeftRight className="h-4 w-4" aria-hidden="true" /> Поменять карточки местами
            </button>
          )}
          {sameRecord ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Выберите две разные карточки.</p> : null}
          {differentKinds ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Человека нельзя объединить с организацией.</p> : null}
          {unsupportedMixedPair ? <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-800">Объединять можно карточки одного вида: человека с человеком или организацию с организацией.</p> : null}
          {reverseMixedPair ? <p className="rounded-lg bg-blue-50 p-2 text-sm text-blue-800">Быстрый контакт останется основным. Система создаст для него новую полную карточку и перенесёт на неё связи архивируемой карточки.</p> : null}
          {previewing ? <p role="status" className="text-sm text-slate-600">Проверяем связи и права…</p> : null}
          {preview ? (
            <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm [overflow-wrap:anywhere]">
              <p>Основная — {preview.primaryName} (#{primary?.sourceId})</p>
              <p>В архив — {preview.duplicateName} (#{duplicate?.sourceId})</p>
              <p className="font-semibold">Будет перенесено связей: {preview.affectedLinks}</p>
              <p className="mt-1">Телефоны: {preview.phones.join(', ') || '—'}</p>
              <p>Email: {preview.emails.join(', ') || '—'}</p>
              {preview.conflicts.map((message) => <p key={message} className="mt-1 text-rose-700">{message}</p>)}
              <p className="mt-2 text-xs text-slate-500">Различающиеся сведения, не вошедшие в основную карточку, сохраняются в архивной записи. Её можно найти в журнале удалённых объектов.</p>
            </section>
          ) : null}
          {error ? <div role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{error}
            <button type="button" disabled={merging} onClick={() => { if (!captureCurrent() || merging) return; if (readError) refreshDirectory(); else setPreviewRetry(value => value + 1); }} className="ml-2 underline">{readError ? 'Загрузить контакты повторно' : 'Повторить проверку'}</button>
          </div> : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 p-3">
          <button type="button" onClick={handleClose} disabled={merging} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Отмена</button>
          <button type="button" onClick={() => void merge()} disabled={!preview?.canMerge || previewing || merging} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {rechecking ? 'Сверяем данные…' : merging ? 'Объединяем…' : 'Объединить и архивировать'}
          </button>
        </div>
      </div>
    </div>
  );
}
