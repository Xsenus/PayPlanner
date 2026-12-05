export function isCaseDocumentAccessDenied(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('status' in error && typeof error.status === 'number') {
    return error.status === 401 || error.status === 403 || error.status === 404;
  }
  return /^HTTP\s+(401|403|404)\b/i.test(error.message);
}
