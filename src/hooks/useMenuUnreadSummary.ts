import { useEffect, useState } from 'react';
import { apiService, type MenuUnreadSummaryDto } from '../services/api';
import { TASK_JOURNAL_REALTIME_EVENT } from '../services/realtimeNotifications';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../utils/userNotifications';

const EMPTY_SUMMARY: MenuUnreadSummaryDto = { notifications: 0, newTasks: 0, unreadMessages: 0, newInvoices: 0 };

export function useMenuUnreadSummary(userId?: number | null, roleId?: number | null, sessionEpoch?: string | null) {
  const owner = userId ? `${userId}:${roleId ?? ''}:${sessionEpoch ?? ''}` : null;
  const [snapshot, setSnapshot] = useState<{ owner: string; summary: MenuUnreadSummaryDto } | null>(null);

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let inFlight = false;
    let reloadRequested = false;

    const refresh = async () => {
      if (inFlight) {
        reloadRequested = true;
        return;
      }
      inFlight = true;
      try {
        const summary = await apiService.getMenuUnreadSummary(controller.signal);
        if (!controller.signal.aborted && !reloadRequested) setSnapshot({ owner, summary });
      } catch {
        if (!controller.signal.aborted && !reloadRequested) setSnapshot({ owner, summary: EMPTY_SUMMARY });
      } finally {
        inFlight = false;
        if (reloadRequested && !controller.signal.aborted) {
          reloadRequested = false;
          void refresh();
        }
      }
    };
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void refresh(); }, delay);
    };
    const onNotifications = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (detail?.reason === 'role-permissions-changed' || detail?.reason === 'user-role-changed') {
        setSnapshot(null);
        if (inFlight) reloadRequested = true;
      } else if (detail?.unreadDelta) {
        const delta = detail.unreadDelta;
        setSnapshot((current) => current?.owner === owner ? {
          ...current,
          summary: { ...current.summary, notifications: Math.max(0, current.summary.notifications + delta) },
        } : current);
      }
      schedule(detail?.source === 'realtime' || detail?.reason?.startsWith('chat-') ? 800 : 0);
    };
    const onJournalChanged = () => schedule(800);

    void refresh();
    const poll = window.setInterval(() => { void refresh(); }, 60_000);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, onNotifications);
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, onJournalChanged);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, onNotifications);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, onJournalChanged);
    };
  }, [owner]);

  return owner && snapshot?.owner === owner ? snapshot.summary : EMPTY_SUMMARY;
}
