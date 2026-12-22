// Runs inside the browser. Observe causal order without comparing browser and Node clocks.
export function installTaskNotificationRefreshObserver(apiOrigin) {
  window.__taskUploadNotificationRevision = 0;
  window.__taskUploadUnreadSummaryStartedRevision = 0;
  window.__taskUploadUnreadSummaryRefreshRevision = 0;
  // Both events schedule the same menu read in useMenuUnreadSummary.
  const expectRefresh = () => {
    window.__taskUploadNotificationRevision++;
  };
  window.__taskUploadNotificationIds = new Set();
  window.addEventListener('payplanner:user-notifications-changed', event => {
    expectRefresh();
    const id = event?.detail?.notificationId;
    if (Number.isSafeInteger(id) && id > 0) window.__taskUploadNotificationIds.add(id);
  });
  window.addEventListener('payplanner:task-journal-realtime-changed', expectRefresh);
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const revision = window.__taskUploadNotificationRevision;
    let isUnreadSummary = false;
    try {
      const input = args[0];
      const url = new URL(input && typeof input === 'object' && 'url' in input ? input.url : String(input), window.location.href);
      isUnreadSummary = url.origin === apiOrigin && url.pathname === '/api/notifications/inbox/unread-summary'
        && (args[1]?.method ?? input?.method ?? 'GET').toUpperCase() === 'GET';
    } catch {
      // Unsupported fetch inputs still go through the original browser implementation.
    }
    if (isUnreadSummary) {
      window.__taskUploadUnreadSummaryStartedRevision = Math.max(window.__taskUploadUnreadSummaryStartedRevision, revision);
    }
    const response = await originalFetch(...args);
    if (isUnreadSummary && response.status === 200) {
      try {
        await response.clone().arrayBuffer();
        window.__taskUploadUnreadSummaryRefreshRevision = Math.max(window.__taskUploadUnreadSummaryRefreshRevision, revision);
      } catch {
        // A failed body is not a completed refresh. Return the original response for normal app handling.
      }
    }
    return response;
  };
}
