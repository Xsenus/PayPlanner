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

const receiptTrackLabel = /^[ \t]*(?:рпо|трек[- \t]+номер)[ \t]*:[ \t]*(.*)$/iu;
const receiptLineBreak = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/u;
const maxReceiptTextLength = 2000;

export type PostalReceiptPreview =
  | { state: 'empty' | 'unrecognized' | 'ambiguous' | 'tooLong' }
  | { state: 'ready'; trackingNumber: string };

function parseReceiptLine(line: string): string | null {
  // An official link can contain an encoded line break. Do not let the legacy
  // parser concatenate the decoded fragments, even within one receipt line.
  if (line.includes('%')) {
    try {
      if (receiptLineBreak.test(decodeURIComponent(line))) return null;
    } catch {
      return null;
    }
  }
  return parsePostalTracking(line);
}

export function previewPostalReceiptTracking(input: string): PostalReceiptPreview {
  // Read only a whole number/link or an explicitly labelled line, not other numbers from a receipt.
  if (input.length > maxReceiptTextLength) return { state: 'tooLong' };
  const lines = input.split(receiptLineBreak);
  const nonempty = lines.filter(line => line.trim() !== '');
  if (nonempty.length === 0) return { state: 'empty' };
  const direct = nonempty.length === 1 ? parseReceiptLine(nonempty[0]) : null;
  if (direct) return { state: 'ready', trackingNumber: direct };

  const numbers = new Set<string>();
  let invalidLabel = false;
  for (const line of nonempty) {
    const match = receiptTrackLabel.exec(line);
    if (!match) continue;
    const trackingNumber = parseReceiptLine(match[1]);
    if (trackingNumber) numbers.add(trackingNumber);
    else invalidLabel = true;
  }
  if (numbers.size > 1) return { state: 'ambiguous' };
  const [trackingNumber] = numbers;
  return !invalidLabel && trackingNumber ? { state: 'ready', trackingNumber } : { state: 'unrecognized' };
}
