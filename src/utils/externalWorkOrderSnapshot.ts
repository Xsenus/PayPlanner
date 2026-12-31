import type {
  ClientCaseDocument, ExternalWorkOrderApprovalHistory, ExternalWorkOrderApprovalInput,
  ExternalWorkOrderApprovalPreview as ApprovalPreview, ExternalWorkOrderApprovalStatus, ExternalWorkOrderSnapshot,
} from '../types';

const hasText = (value: string) => typeof value === 'string' && Boolean(value.trim());

export function validWorkOrderSnapshot(snapshot: ExternalWorkOrderSnapshot) {
  if (!Number.isSafeInteger(snapshot?.version) || snapshot.version < 1
    || !hasText(snapshot.title) || !hasText(snapshot.currency) || !/^[A-Z]{3}$/i.test(snapshot.currency)
    || ![snapshot.organizationName, snapshot.caseTitle, snapshot.caseNumber, snapshot.clientName].every(value => typeof value === 'string')
    || !Number.isFinite(snapshot.totalAmount) || snapshot.totalAmount <= 0 || !Array.isArray(snapshot.items) || !snapshot.items.length
    || !snapshot.items.every(item => hasText(item?.serviceName)
      && [item.quantity, item.unitPrice, item.totalAmount].every(Number.isFinite)
      && (item.description == null || typeof item.description === 'string')
      && (item.dueDate == null || (typeof item.dueDate === 'string' && Number.isFinite(Date.parse(item.dueDate)))))) return false;

  const attachments = snapshot.attachments ?? [];
  return Array.isArray(attachments) && attachments.length <= 10
    && attachments.every(file => hasText(file?.publicId) && hasText(file.fileName)
      && typeof file.contentType === 'string' && Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)
    && new Set(attachments.map(file => file.publicId.toLowerCase())).size === attachments.length;
}

// Compare only the public fields in a stable order, independent of JSON object key order.
export function sameWorkOrderSnapshot(a: ExternalWorkOrderSnapshot, b: ExternalWorkOrderSnapshot) {
  const fields = (snapshot: ExternalWorkOrderSnapshot) => [
    snapshot.version, snapshot.organizationName, snapshot.clientName, snapshot.caseTitle,
    snapshot.caseNumber, snapshot.title, snapshot.currency, snapshot.totalAmount,
    snapshot.items.map(item => [item.serviceName, item.description, item.dueDate, item.quantity, item.unitPrice, item.totalAmount]),
    (snapshot.attachments ?? []).map(file => [file.publicId.toLowerCase(), file.fileName, file.contentType, file.sizeBytes]),
  ];
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

export type PreviewDocument = Pick<ClientCaseDocument, 'id' | 'originalFileName' | 'contentType' | 'sizeBytes'>;

function sameRecipient(request: ExternalWorkOrderApprovalInput, response: Pick<ApprovalPreview, 'recipientName' | 'recipientEmail' | 'recipientType'>) {
  return hasText(response?.recipientName) && response.recipientName.trim() === request.recipientName.trim()
    && hasText(response.recipientEmail) && response.recipientEmail.trim().toLowerCase() === request.recipientEmail.trim().toLowerCase()
    && response.recipientType === request.recipientType;
}

export function validApprovalStatus(status: ExternalWorkOrderApprovalStatus) {
  return hasText(status?.publicId) && Number.isSafeInteger(status.version) && status.version > 0
    && hasText(status.recipientName) && hasText(status.recipientEmail)
    && (status.recipientType === 'client' || status.recipientType === 'representative')
    && hasText(status.status) && (!status.decision || status.decision === status.status)
    && Number.isFinite(Date.parse(status.createdAt)) && Number.isFinite(Date.parse(status.expiresAt));
}

export function matchesSentApproval(request: ExternalWorkOrderApprovalInput, preview: ApprovalPreview, status: ExternalWorkOrderApprovalStatus) {
  return validApprovalStatus(status) && sameRecipient(request, status) && status.version === preview.snapshot.version
    && status.status === 'pending' && !status.decision;
}

export function matchesPreview(request: ExternalWorkOrderApprovalInput, result: ApprovalPreview, previousVersion: number, documents: PreviewDocument[]) {
  const snapshot = result?.snapshot;
  if (!sameRecipient(request, result) || !hasText(result.previewKey)
    || !validWorkOrderSnapshot(snapshot) || snapshot.version <= previousVersion) return false;

  const attachments = snapshot.attachments ?? [];
  const ids = request.documentIds ?? [];
  if (attachments.length !== ids.length || new Set(ids).size !== ids.length) return false;
  // Preview files have new public IDs and may arrive in filename order.
  const selected = documents.filter(file => ids.includes(file.id));
  if (selected.length !== ids.length) return false;
  return attachments.every(file => {
    const index = selected.findIndex(source => source.originalFileName === file.fileName
      && source.contentType === file.contentType && source.sizeBytes === file.sizeBytes);
    if (index < 0) return false;
    selected.splice(index, 1);
    return true;
  });
}

export function validApprovalPage(page: ExternalWorkOrderApprovalHistory, beforeVersion?: number,
  previous: ExternalWorkOrderApprovalStatus[] = []) {
  if (!Array.isArray(page?.items) || page.items.length > 20) return false;
  const ids = new Set(previous.map(row => row.publicId.toLowerCase()));
  let ceiling = beforeVersion ?? Number.POSITIVE_INFINITY;
  for (const row of page.items) {
    if (!validApprovalStatus(row) || row.version >= ceiling || ids.has(row.publicId.toLowerCase())) return false;
    ids.add(row.publicId.toLowerCase());
    ceiling = row.version;
  }
  return page.nextBeforeVersion === null || (page.items.length > 0 && page.nextBeforeVersion === ceiling && ceiling > 1);
}
