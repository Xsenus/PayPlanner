const trackingStatuses = [
  'tracking', 'accepted', 'transit', 'ready', 'failedAttempt', 'returning', 'delivered', 'returned',
] as const;
export type PostalTrackingStatus = typeof trackingStatuses[number];

export function isPostalTrackingStatus(status: string): status is PostalTrackingStatus {
  return trackingStatuses.some(value => value === status);
}

export function isActivePostalTrackingStatus(status: string): boolean {
  return isPostalTrackingStatus(status) && status !== 'delivered' && status !== 'returned';
}

export function parsePostalTracking(input: string): string | null {
  let value = input.trim();
  // Check the literal origin before any URL normalization can hide a port or credentials.
  const link = /^https:\/\/(?:www\.)?pochta\.ru(\/.*)$/i.exec(value);
  if (link) {
    const route = /^\/tracking(?:#|\/|\?barcode=)(.+)$/.exec(link[1]);
    if (!route) return null;
    try {
      value = decodeURIComponent(route[1]);
    } catch {
      return null;
    }
    if (/[\r\n\t]/.test(value)) return null;
  }
  // Validate the alphabet first. Uppercasing some non-ASCII letters produces ASCII.
  const number = value.replace(/\s/g, '');
  return /^(?:[0-9]{14}|[A-Za-z]{2}[0-9]{9}[A-Za-z]{2})$/.test(number) ? number.toUpperCase() : null;
}
