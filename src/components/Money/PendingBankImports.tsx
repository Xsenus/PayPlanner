import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentDeliveryOwner, type DocumentReadOwner } from '../../hooks/useDocumentDeliveryOwner';
import { useToast } from '../../hooks/useToast';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type { BankStatementImportBatchDetail } from '../../types';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { BankImportDetailDialog } from './BankImportDetailDialog';

const FIRST_CHECK_MS = 1_500;
const FORM_WAIT_MS = 3_000;
const POLL_MS = 60_000;
const REQUEST_MS = 15_000;

type QueueItem = { batch: BankStatementImportBatchDetail; claimId: string };
type Props = { scope: string; deferred?: boolean };

function occupied() {
  if (document.hidden || navigator.onLine === false) return true;
  if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return true;
  // Older editors still use a backdrop or full-page form without a dialog role.
  const selector = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"], '
    + '.fixed.inset-0, #invoice-edit-form, #act-edit-form, #payment-edit-form, #case-edit-form';
  return Array.from(document.querySelectorAll(selector)).some(element => {
    if (element.closest('[hidden], [aria-hidden="true"], .hidden, .pointer-events-none')) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function isDeliveryDenied(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return status === 401 || status === 403 || status === 404 || status === 409;
}

function request<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
  return awaitAbortableRequest(new AbortController(), read, REQUEST_MS, 'Не удалось загрузить банковскую выписку.', signal);
}

function matchesBatch(batch: BankStatementImportBatchDetail, id: number) {
  return batch?.id === id && (batch.status === 'Applied' || batch.status === 'AppliedWithErrors')
    && !batch.rolledBackAt && Array.isArray(batch.rows);
}

export function PendingBankImports({ scope, deferred }: Props) {
  const [revision, setRevision] = useState(0);
  const owner = useDocumentDeliveryOwner(JSON.stringify([scope, revision]));
  useLayoutEffect(() => {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (detail?.reason === 'user-role-changed') setRevision(value => value + 1);
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refresh);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, refresh);
  }, []);
  return deferred ? null : <DeliveryQueue key={owner.scope} capture={owner.capture} />;
}

function DeliveryQueue({ capture }: Pick<DocumentReadOwner, 'capture'>) {
  const [item, setItem] = useState<QueueItem | null>(null);
  const [loading, setLoading] = useState(false);
  const pageRead = useRef<AbortController | null>(null);
  const acknowledged = useRef(new Set<number>());
  const lifetime = useRef<AbortController | null>(null);
  const toast = useToast();
  const close = useCallback(() => {
    pageRead.current?.abort();
    pageRead.current = null;
    setLoading(false);
    setItem(null);
  }, []);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      pageRead.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (item) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    const schedule = (delay: number) => {
      if (!signal.aborted) timer = window.setTimeout(check, delay);
    };
    async function check() {
      if (signal.aborted) return;
      if (occupied()) return schedule(FORM_WAIT_MS);
      const owner = capture();
      if (!owner) return schedule(POLL_MS);
      const current = () => !signal.aborted && owner.isCurrent();
      try {
        const pending = await request(signal, s => apiService.getPendingBankStatementImports(s));
        if (!current()) return;
        for (const id of pending.batchIds.slice(0, 5)) {
          if (!Number.isSafeInteger(id) || id < 1 || acknowledged.current.has(id)) continue;
          if (occupied()) return schedule(FORM_WAIT_MS);
          // Validate the detail before reserving the slot. A failed read cannot consume a package.
          const batch = await request(signal, s => apiService.getBankStatementImport(id, 1, '', s));
          if (!current()) return;
          if (!matchesBatch(batch, id)) continue;
          if (occupied()) return schedule(FORM_WAIT_MS);
          const claim = await request(signal, s => apiService.claimBankStatementImport(id, s));
          if (!current()) return;
          if (!claim.claimId || !(Date.parse(claim.expiresAt) > Date.now())) continue;
          if (occupied()) return schedule(FORM_WAIT_MS);
          setItem({ batch, claimId: claim.claimId });
          return;
        }
      } catch {
        // A concurrent session may have acquired the lease. Re-read the authorized queue next time.
      }
      if (current()) schedule(POLL_MS);
    }
    schedule(FIRST_CHECK_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [capture, item]);

  useEffect(() => {
    // The dialog has committed. A receipt may finish after closing the dialog, but never in a new scope.
    const signal = lifetime.current?.signal;
    const owner = capture();
    if (!item || !signal || !owner || acknowledged.current.has(item.batch.id)) return;
    const { batch: { id }, claimId } = item;
    const recent = acknowledged.current;
    recent.add(id);
    if (recent.size > 32) recent.delete(recent.values().next().value!);
    const current = () => !signal.aborted && owner.isCurrent();
    const confirmView = async (retry: boolean) => {
      if (!current()) return;
      try {
        const result = await request(signal, s => apiService.markBankStatementImportSeen(id, claimId, s));
        if (!result.seen) throw new Error('Просмотр не подтверждён.');
      } catch (error) {
        if (!current()) return;
        if (isDeliveryDenied(error)) {
          setItem(previous => previous?.claimId === claimId ? null : previous);
          return;
        }
        if (retry) {
          const timer = window.setTimeout(() => void confirmView(false), FORM_WAIT_MS);
          signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
        } else {
          toast.info('Не удалось сохранить просмотр. Выписка может появиться при следующем входе.', 'Банковские выписки');
        }
      }
    };
    void confirmView(true);
  }, [capture, item, toast]);

  const loadPage = async (page: number, search: string) => {
    const owner = capture();
    if (!item || !owner) return;
    pageRead.current?.abort();
    const controller = new AbortController();
    pageRead.current = controller;
    setLoading(true);
    const current = () => !controller.signal.aborted && pageRead.current === controller && owner.isCurrent();
    try {
      const batch = await request(controller.signal, s => apiService.getBankStatementImport(item.batch.id, page, search, s));
      if (!current()) return;
      if (!matchesBatch(batch, item.batch.id)) return close();
      if (search && (batch.rowsSearch !== search || !Number.isInteger(batch.rowsMatched) || batch.rowsMatched! < 0)) {
        toast.error('Сервер не подтвердил поиск по выписке. Показаны прежние строки.', 'Банковские выписки');
        return;
      }
      setItem(previous => previous?.claimId === item.claimId ? { ...previous, batch } : previous);
    } catch (error) {
      if (!current()) return;
      if (isDeliveryDenied(error)) close();
      else toast.error('Не удалось загрузить строки выписки. Повторите поиск.', 'Банковские выписки');
    } finally {
      if (current()) {
        pageRead.current = null;
        setLoading(false);
      }
    }
  };

  return item ? <ReadOnlyImport batch={item.batch} onClose={close} loading={loading} onPageSearch={loadPage} /> : null;
}

function ReadOnlyImport(props: Pick<React.ComponentProps<typeof BankImportDetailDialog>, 'batch' | 'onClose' | 'loading' | 'onPageSearch'>) {
  const timeZoneId = useUserTimeZone();
  return <BankImportDetailDialog {...props} timeZoneId={timeZoneId} />;
}
