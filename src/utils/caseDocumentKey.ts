import type { ClientCaseDocument } from '../types';

// Match CaseDocumentKeys.IsValid on the stored key without normalizing it to another group.
// The server checks each UTF-16 char, so supplementary letters are outside the supported set.
export function hasVersionTarget({ documentKey }: Pick<ClientCaseDocument, 'documentKey'>) {
  return typeof documentKey === 'string' && documentKey.length > 0 && documentKey.length <= 73
    && !/[^\p{L}\p{Nd}_-]|[\u{10000}-\u{10ffff}]/u.test(documentKey);
}
