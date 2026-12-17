export function parseJudicialUid(value: string): string | null {
  const raw = value.trim();
  const uid = raw.replace(/^(?:УИД|UID)\s*[:№]?\s*/iu, '').replace(/\s/gu, '').replace(/[‐‑‒–—−]/gu, '-');
  return /^\d{2}[A-ZА-Я]{2}\d{4}-\d{2}-\d{4}-\d{6}-\d{2}$/iu.test(uid) ? uid.toUpperCase() : null;
}

/** Normalize pasted judicial IDs without rewriting ordinary case numbers or names. */
export function normalizeCourtSearch(value: string): string {
  return parseJudicialUid(value) ?? value.trim();
}
