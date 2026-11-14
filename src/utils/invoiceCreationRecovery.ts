import { getDocumentCreationScope } from './documentCreationRecovery';

export {
  readPendingDocumentCreations as readPendingInvoiceCreations,
  setPendingDocumentCreation as setPendingInvoiceCreation,
} from './documentCreationRecovery';

export function getInvoiceCreationScope() {
  return getDocumentCreationScope('invoice');
}
