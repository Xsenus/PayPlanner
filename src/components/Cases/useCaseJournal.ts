import { useCallback, useEffect, useRef, useState } from 'react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import {
  apiService,
  type CaseJournalDraft,
  type CaseJournalKind,
  type CaseJournalPage,
  type CaseJournalRow,
} from '../../services/api';
import { captureAuthSessionIdentity } from '../../services/authService';
import { parseCourtAmountInput } from '../../utils/courtAmounts';
import { parseInstant } from '../../utils/timeZoneDate';
import { createClientRequestId } from '../../utils/clientRequestId';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { isActivePostalTrackingStatus, isPostalTrackingStatus, parsePostalTracking } from '../../utils/postalTracking';

type PageQuery = { search?: string; page: number; pageSize: number };
type PageRead<T> = { key: string; result?: CaseJournalPage<T>; error?: string; denied?: boolean };
const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0;
const hasStatus = (error: unknown, ...codes: number[]) => {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
  return codes.some(code => typeof status === 'number' ? status === code : isHttpErrorStatus(error, code));
};
const isDenied = (error: unknown) => hasStatus(error, 401, 403, 404);
const deniedMessage = 'Нет доступа к записям этого дела. Обновите страницу.';

function validRow(kind: CaseJournalKind, row: CaseJournalRow<CaseJournalKind>) {
  if (!row || !positiveId(row.id) || !positiveId(row.entryId) || !positiveId(row.version) ||
      !Number.isFinite(Date.parse(row.occurredAt)) || !Number.isFinite(Date.parse(row.createdAt)) ||
      (row.documentId != null && !positiveId(row.documentId)) ||
      ![row.authorName, row.documentName, row.note].every(value => value == null || typeof value === 'string')) return false;
  if (kind === 'postal') {
    if (!('direction' in row) || typeof row.correspondent !== 'string' || typeof row.subject !== 'string' ||
        (row.trackingPaused !== undefined && typeof row.trackingPaused !== 'boolean') ||
        (row.trackingPaused && !isActivePostalTrackingStatus(row.status)) ||
        (row.trackingNumber != null && (typeof row.trackingNumber !== 'string' ||
          parsePostalTracking(row.trackingNumber) !== row.trackingNumber))) return false;
    const tracked = isPostalTrackingStatus(row.status);
    return (tracked ? !!row.trackingNumber : ['registered', 'sent', 'received', 'error'].includes(row.status)) &&
      (['incoming', 'outgoing'].includes(row.direction) || (tracked && row.direction === 'unspecified')) &&
      (['letter', 'packet'].includes(row.itemType) || (tracked && row.itemType === 'unspecified'));
  }
  return 'amount' in row && ['opened', 'active', 'partial', 'terminated', 'completed'].includes(row.status) &&
    [row.proceedingNumber, row.department, row.debtor, row.action].every(value => typeof value === 'string' && value.trim()) &&
    (row.officer == null || typeof row.officer === 'string') &&
    eventInstant(row.occurredAt) !== null && eventInstant(row.createdAt) !== null &&
    [row.amount, row.balance].every(value => typeof value === 'number' && parseCourtAmountInput(String(value)) === value) &&
    row.balance <= row.amount && (row.status !== 'partial' || (row.balance > 0 && row.balance < row.amount));
}

// Compare instants in UTC, preserving the .NET fraction beyond JavaScript milliseconds.
function eventInstant(value: string) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,7}))?(?:Z|[+-]\d{2}:\d{2})?$/.exec(value);
  const instant = parseInstant(value);
  if (!match || !Number.isFinite(instant.getTime()) || new Date(match[1]).toISOString().slice(0, 10) !== match[1]) return null;
  return instant.toISOString().slice(0, -1) + (match[2] ?? '').slice(3).padEnd(4, '0');
}

function matchesEnforcement(row: CaseJournalRow<CaseJournalKind>, draft: CaseJournalDraft<CaseJournalKind>) {
  if (!('proceedingNumber' in row) || !('proceedingNumber' in draft)) return false;
  const text = (value?: string | null) => value?.trim() || null;
  // Number aliases are for search. The saved event retains the submitted text.
  return text(row.proceedingNumber) === text(draft.proceedingNumber) &&
    text(row.department) === text(draft.department) && text(row.debtor) === text(draft.debtor) &&
    text(row.officer) === text(draft.officer) && text(row.action) === text(draft.action) &&
    text(row.note) === text(draft.note) && (row.documentId ?? null) === (draft.documentId ?? null) &&
    row.amount === draft.amount && row.balance === draft.balance &&
    eventInstant(row.occurredAt) === eventInstant(draft.occurredAt);
}

function validEnforcementPage<K extends CaseJournalKind>(rows: readonly CaseJournalRow<K>[], status: string,
  history: boolean, allEvents: boolean, order: 'asc' | 'desc') {
  const seen = new Set<string>();
  let previousTime = '';
  return rows.every((row, index) => {
    const key = history || allEvents ? `${row.entryId}/${row.version}` : String(row.entryId);
    if (seen.has(key) || (status && row.status !== status)) return false;
    seen.add(key);
    const previous = rows[index - 1];
    if (history) return !previous || previous.version > row.version;
    const instant = eventInstant(row.occurredAt);
    if (!instant) return false;
    const ascending = previous && (previousTime === instant ? previous.id < row.id : previousTime < instant);
    previousTime = instant;
    return !previous || ascending === (order === 'asc');
  });
}

// Both the journal and the document picker use bounded server pages. Hide a previous
// query immediately, even while the next search is still being debounced.
export function useJournalPage<T extends { id: number }>(
  scope: string,
  pageSize: number,
  load: (params: PageQuery, signal: AbortSignal) => Promise<CaseJournalPage<T>>,
) {
  const [search, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<PageRead<T> | null>(null);
  const term = search.trim();
  const settled = useDebouncedValue(term, 250);
  const authenticated = captureAuthSessionIdentity().authenticated;
  const ready = authenticated && (!term || term === settled);
  const { capture, scope: key } = useDocumentDeliveryOwner(JSON.stringify([scope, term, page, pageSize, revision]));
  const reload = useCallback(() => setRevision(value => value + 1), []);
  const setSearch = useCallback((value: string) => {
    setQuery(value.slice(0, 100));
    setPage(1);
  }, []);

  useEffect(() => {
    const owner = ready && capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    setRead(previous => previous?.denied ? previous : null);
    void load({ search: term || undefined, page, pageSize }, controller.signal).then(result => {
      if (!current()) return;
      if (!result || !Array.isArray(result.items) || result.items.length > pageSize ||
          result.page !== page || result.pageSize !== pageSize || !Number.isSafeInteger(result.total) ||
          result.total < result.items.length || result.items.some(item => !item || !positiveId(item.id)) ||
          new Set(result.items.map(item => item.id)).size !== result.items.length) {
        throw new Error('Не удалось проверить список записей.');
      }
      const last = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > last) setPage(last);
      else setRead({ key, result });
    }).catch(error => {
      if (!current()) return;
      const denied = isDenied(error);
      setRead({ key, denied, error: denied ? deniedMessage : 'Не удалось загрузить список. Повторите попытку.' });
    });
    return () => controller.abort();
  }, [ready, capture, key, load, term, page, pageSize]);

  const visible = ready && read?.key === key ? read : null;
  return {
    search, setSearch, page, setPage, pageSize, reload,
    items: visible?.result?.items ?? [],
    total: visible?.result?.total ?? 0,
    trackingAvailable: visible?.result?.trackingAvailable,
    error: authenticated ? visible?.error ?? null : deniedMessage,
    loading: authenticated && !visible,
    accessDenied: !authenticated || !!read?.denied,
  };
}

const initialFilters = { status: '', direction: '', order: 'desc' as 'asc' | 'desc', entryId: null as number | null, allEvents: false };

export type JournalAttempt<K extends CaseJournalKind> = {
  current: { caseId: number; sourceRowId?: number; command: CaseJournalDraft<K> & { operationId: string } } | null;
};

export function useCaseJournal<K extends CaseJournalKind>(
  kind: K, caseId: number, canEdit: boolean, retained?: JournalAttempt<K>,
) {
  const owner = useDocumentDeliveryOwner(JSON.stringify([kind, caseId, canEdit]));
  const [filters, setFilters] = useState(initialFilters);
  const returnTo = useRef<{ filters: typeof initialFilters; search: string; page: number } | null>(null);
  const { status, direction, order, entryId, allEvents } = filters;
  const load = useCallback(async (params: PageQuery, signal: AbortSignal) => {
    const result = await apiService.getCaseJournal(caseId, kind, {
      ...params,
      status: status || undefined,
      direction: kind === 'postal' && direction ? direction : undefined,
      order,
      entryId: entryId ?? undefined,
      ...(allEvents && { allEvents: true }),
    }, signal);
    // Older servers ignore the new query parameter and return only current versions.
    if ((kind === 'postal' && result.trackingAvailable !== undefined && typeof result.trackingAvailable !== 'boolean') ||
        (result.allEvents ?? false) !== allEvents || result.items.some(row => !validRow(kind, row) ||
        (entryId !== null && row.entryId !== entryId)) ||
        (kind === 'enforcement' && !validEnforcementPage(result.items, status, entryId !== null, allEvents, order))) {
      throw new Error('Не удалось подтвердить записи журнала.');
    }
    return result;
  }, [caseId, kind, status, direction, order, entryId, allEvents]);
  const list = useJournalPage<CaseJournalRow<K>>(JSON.stringify([owner.scope, filters]), 20, load);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [writeDenied, setWriteDenied] = useState(false);
  // A reconnect remounts the screen even if case and access scope did not change.
  // Keep the original key and snapshot for explicit retries. Never POST on mount.
  const [interrupted, setInterrupted] = useState(() =>
    canEdit && retained?.current?.caseId === caseId ? retained.current.command : null);
  const attempt = useRef<string | null>(interrupted?.operationId ?? null);
  const forgetAttempt = useCallback(() => {
    if (retained) retained.current = null;
    attempt.current = null;
    setInterrupted(null);
  }, [retained]);
  useEffect(() => {
    if (!canEdit || list.accessDenied || writeDenied) forgetAttempt();
  }, [canEdit, list.accessDenied, writeDenied, forgetAttempt]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pending.current?.abort();
    attempt.current = null;
  }, [owner.scope]);

  const change = (values: Partial<typeof filters>) => {
    list.setPage(1);
    setFilters(previous => ({ ...previous, ...values }));
  };
  const setEntryId = (id: number | null) => {
    if (id === null && returnTo.current) {
      const previous = returnTo.current;
      returnTo.current = null;
      setFilters(previous.filters);
      list.setSearch(previous.search);
      list.setPage(previous.page);
      return;
    }
    if (id !== null && !entryId) returnTo.current = { filters, search: list.search, page: list.page };
    list.setSearch('');
    setFilters({ ...initialFilters, entryId: id });
  };
  const trackingChangeError = (draft: CaseJournalDraft<K>) => {
    if (kind !== 'postal' || !('trackingPaused' in draft) || draft.trackingPaused === undefined) return null;
    const current = list.items.find(row => row.entryId === draft.entryId);
    if (!current || entryId !== null) return 'Найдите отправление в журнале, чтобы сверить сведения перед повтором.';
    if (!('direction' in current) || !isActivePostalTrackingStatus(current.status) ||
        current.version !== draft.expectedVersion || current.status !== draft.status ||
        current.trackingNumber !== draft.trackingNumber || !!current.trackingPaused === draft.trackingPaused) {
      return 'Запись уже изменилась. Проверьте актуальные сведения перед новым действием.';
    }
    return null;
  };
  const enforcementRetryError = () => {
    if (!interrupted || kind !== 'enforcement') return null;
    if (!Object.is(retained?.current?.command, interrupted) || list.loading || list.error || entryId !== null || allEvents)
      return 'Сначала проверьте текущие сведения в журнале.';
    if (interrupted.entryId != null && !list.items.some(row => row.entryId === interrupted.entryId
      && row.version === interrupted.expectedVersion && row.id === retained?.current?.sourceRowId))
      return 'Исходная запись не найдена или изменилась. Сверьте номер и историю производства.';
    return null;
  };
  const save = async (draft: CaseJournalDraft<K>): Promise<boolean> => {
    if (!canEdit || list.accessDenied || writeDenied || !positiveId(caseId) || trackingChangeError(draft)) return false;
    if (kind === 'enforcement' && interrupted && (draft !== interrupted || enforcementRetryError())) return false;
    const toggle = kind === 'postal' && 'trackingPaused' in draft && draft.trackingPaused !== undefined;
    const previous = kind === 'postal' && !toggle && draft.entryId != null
      ? list.items.find(row => row.entryId === draft.entryId) : undefined;
    const expectedPause = toggle ? draft.trackingPaused
      : previous && 'direction' in previous && previous.status === draft.status ? previous.trackingPaused : undefined;
    const operation = owner.begin('journal-save');
    if (!operation) return false;
    const controller = new AbortController();
    pending.current = controller;
    setSaveError(null);
    let command: CaseJournalDraft<K> & { operationId: string } | undefined;
    try {
      // An edited retry may follow a lost acknowledgement. Keep the same key until the
      // editor closes so the server can reject a second, different untracked letter.
      attempt.current ??= interrupted?.operationId ?? createClientRequestId();
      command = Object.assign({}, draft, { operationId: attempt.current });
      if (retained && kind === 'enforcement' && !interrupted) {
        const sourceRowId = list.items.find(row => row.entryId === draft.entryId)?.id;
        retained.current = { caseId, command, sourceRowId };
      } else if (retained && kind === 'postal' && (draft.entryId == null || toggle)) retained.current = { caseId, command };
      const row = await apiService.saveCaseJournal<K>(caseId, kind, command, controller.signal);
      if (!operation.isCurrent()) return false;
      if (!validRow(kind, row) ||
          (kind === 'enforcement' && !matchesEnforcement(row, command)) ||
          (expectedPause !== undefined && (!('direction' in row) || row.trackingPaused !== expectedPause)) ||
          ('trackingNumber' in draft && draft.trackingNumber &&
            (!('trackingNumber' in row) || row.trackingNumber !== draft.trackingNumber)) ||
          (draft.entryId !== undefined && row.entryId !== draft.entryId) ||
          row.version !== (draft.expectedVersion ?? 0) + 1 || row.status !== draft.status) {
        throw new Error('Не удалось подтвердить сохранение.');
      }
      forgetAttempt();
      if (!toggle) setEntryId(null);
      list.reload();
      return true;
    } catch (error) {
      if (!operation.isCurrent()) return false;
      if (toggle && command) {
        if (isDenied(error) || isHttpErrorStatus(error, 409) || isHttpErrorStatus(error, 400)) forgetAttempt();
        else setInterrupted(command);
      }
      if (isDenied(error)) {
        setWriteDenied(true);
        setSaveError(deniedMessage);
        list.reload();
      } else if (hasStatus(error, 409)) {
        setSaveError(extractDisplayErrorMessage(error, 'Запись уже существует или изменилась. Сверьте данные с журналом.'));
        list.reload();
      } else {
        setSaveError(hasStatus(error, 400)
          ? extractDisplayErrorMessage(error, 'Проверьте заполненные поля.')
          : 'Сохранение не подтверждено. Повторите попытку с теми же данными.');
      }
      return false;
    } finally {
      if (pending.current === controller) pending.current = null;
      operation.finish();
    }
  };

  return {
    ...list, ...filters, save, saveError, saving: owner.busy, setEntryId, interrupted,
    retryError: interrupted && (enforcementRetryError() || trackingChangeError(interrupted)),
    accessDenied: list.accessDenied || writeDenied,
    clearSaveError: () => setSaveError(null),
    beginDraft: () => {
      forgetAttempt();
      setSaveError(null);
    },
    setStatus: (value: string) => change({ status: value }),
    setAllEvents: (value: boolean) => change({ allEvents: kind === 'enforcement' && value }),
    setDirection: (value: string) => change({ direction: value }),
    setOrder: (value: 'asc' | 'desc') => change({ order: value }),
  };
}
