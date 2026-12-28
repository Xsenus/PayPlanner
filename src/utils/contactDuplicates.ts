import type { ContactDirectoryItemDto } from '../services/api';

type ContactDuplicatePair = {
  primary: ContactDirectoryItemDto;
  duplicate: ContactDirectoryItemDto;
  matches: string[];
};

export type ContactDuplicateGroup = {
  contacts: ContactDirectoryItemDto[];
  matches: string[];
  suggestion: ContactDuplicatePair;
};

export const allContactDuplicateCriteria = { phone: true, email: true, inn: true };

export function contactDuplicatePairKey(a: ContactDirectoryItemDto, b: ContactDirectoryItemDto): string {
  const first = `${a.sourceType}:${a.sourceId}`;
  const second = `${b.sourceType}:${b.sourceId}`;
  return first < second ? `${first}|${second}` : `${second}|${first}`;
}

export function normalizeContactPhone(value: string): string | null {
  let digits = value.replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '8') digits = `7${digits.slice(1)}`;
  if (digits.length < 10 || /(\d)\1{6}/.test(digits)) return null;
  return digits;
}

export function normalizeContactEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (/^(noemail|test|example|unknown|нет|безпочты)@/.test(email)) return null;
  return email;
}

// Same check digits as RussianRequisitesValidator.IsValidInn. Only use values
// already visible in the directory, including 12-digit entrepreneur IDs.
function organizationInn(value: string | null | undefined): string | null {
  const digits = value?.trim();
  if (!digits || !/^\d{10}(?:\d{2})?$/.test(digits) || /^(\d)\1+$/.test(digits)) return null;
  const check = (weights: number[]) =>
    weights.reduce((sum, weight, index) => sum + weight * Number(digits[index]), 0) % 11 % 10 === Number(digits[weights.length]);
  const valid = digits.length === 10
    ? check([2, 4, 10, 3, 5, 9, 4, 6, 8])
    : check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) && check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]);
  return valid ? digits : null;
}

function compareContacts(a: ContactDirectoryItemDto, b: ContactDirectoryItemDto) {
  return a.fullName.localeCompare(b.fullName, 'ru') || a.sourceType.localeCompare(b.sourceType) || a.sourceId - b.sourceId;
}

function profileRank(contact: ContactDirectoryItemDto) {
  if (contact.sourceType !== 'external') return 0;
  return contact.hasFullProfile ? 1 : 2;
}

function comparePairs(a: ContactDuplicatePair, b: ContactDuplicatePair) {
  return Number(b.matches.includes('ИНН')) - Number(a.matches.includes('ИНН'))
    || b.matches.length - a.matches.length
    || profileRank(a.primary) - profileRank(b.primary)
    || compareContacts(a.primary, b.primary) || compareContacts(a.duplicate, b.duplicate);
}

export function findContactDuplicateGroups(
  contacts: ContactDirectoryItemDto[],
  criteria = allContactDuplicateCriteria,
  excludedPairs?: ReadonlySet<string>,
): ContactDuplicateGroup[] {
  const activeByKey = new Map(contacts.filter(contact => contact.isActive && !contact.auditIsDeleted)
    .map(contact => [`${contact.sourceType}:${contact.sourceId}`, contact]));
  const active = [...activeByKey.values()].filter(contact => !(contact.sourceType === 'external' && (
    (contact.linkedClientId && activeByKey.has(`client:${contact.linkedClientId}`))
    || (contact.linkedLegalEntityId && activeByKey.has(`legal:${contact.linkedLegalEntityId}`))
  )));
  const parent = active.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const tokens = new Map<string, number[]>();

  active.forEach((contact, index) => {
    const kind = contact.contactType === 'Organization' ? 'organization' : 'person';
    const phones = contact.phones.length > 0 ? contact.phones : contact.phone ? [contact.phone] : [];
    const emails = contact.emails.length > 0 ? contact.emails : contact.email ? [contact.email] : [];
    const keys = new Set<string>();
    const inn = criteria.inn && kind === 'organization' && organizationInn(contact.inn);
    if (inn) keys.add(`organization:inn:${inn}`);
    if (criteria.phone) phones.forEach((phone) => {
      const normalized = normalizeContactPhone(phone);
      if (normalized) keys.add(`${kind}:телефон ${normalized}`);
    });
    if (criteria.email) emails.forEach((email) => {
      const normalized = normalizeContactEmail(email);
      if (normalized) keys.add(`${kind}:email ${normalized}`);
    });
    keys.forEach((key) => {
      const indexes = tokens.get(key) ?? [];
      indexes.push(index);
      tokens.set(key, indexes);
    });
  });

  // Apply the limit once across the directory. A common switchboard number
  // must not become evidence again inside a smaller connected group.
  const evidence = active.map(() => [] as { indexes: number[]; reason: string }[]);
  for (const [token, indexes] of tokens) {
    if (indexes.length < 2 || indexes.length > 20) continue;
    const reason = token.startsWith('organization:inn:') ? 'ИНН' : token.slice(token.indexOf(':') + 1);
    for (const index of indexes) {
      // A family phone may still be evidence for other pairs. Remove only
      // the dismissed edges, before computing components and ranking pairs.
      if (excludedPairs?.size) {
        const neighbours = indexes.filter(other => other !== index
          && !excludedPairs.has(contactDuplicatePairKey(active[index], active[other])));
        if (!neighbours.length) continue;
        for (const other of neighbours) {
          if (other < index) parent[find(index)] = find(other);
        }
        evidence[index].push({ indexes: neighbours, reason });
      } else {
        if (index !== indexes[0]) parent[find(index)] = find(indexes[0]);
        evidence[index].push({ indexes, reason });
      }
    }
  }

  const grouped = new Map<number, number[]>();
  evidence.forEach((shared, index) => {
    if (!shared.length) return;
    const root = find(index);
    const members = grouped.get(root) ?? [];
    members.push(index);
    grouped.set(root, members);
  });

  const groups: ContactDuplicateGroup[] = [];
  for (const members of grouped.values()) {
    const groupMatches = new Set<string>();
    let suggestion: ContactDuplicatePair | undefined;
    for (const index of members) {
      // Only direct neighbours can be proposed. A chain may connect far more
      // than 20 cards, so avoid comparing all members of the component.
      const neighbours = new Map<number, string[]>();
      for (const { indexes, reason } of evidence[index]) {
        groupMatches.add(reason);
        for (const other of indexes) {
          if (other <= index) continue;
          const matches = neighbours.get(other) ?? [];
          matches.push(reason);
          neighbours.set(other, matches);
        }
      }
      for (const [other, matches] of neighbours) {
        const left = active[index];
        const right = active[other];
        const leftFirst = (profileRank(left) - profileRank(right) || compareContacts(left, right)) < 0;
        const pair = { primary: leftFirst ? left : right, duplicate: leftFirst ? right : left, matches };
        if (!suggestion || comparePairs(pair, suggestion) < 0) suggestion = pair;
      }
    }
    if (suggestion) {
      suggestion.matches.sort((a, b) => Number(b === 'ИНН') - Number(a === 'ИНН') || a.localeCompare(b, 'ru'));
      groups.push({
        contacts: members.map(index => active[index]).sort(compareContacts),
        matches: [...groupMatches].sort(),
        suggestion,
      });
    }
  }
  return groups.sort((a, b) => b.contacts.length - a.contacts.length || compareContacts(a.contacts[0], b.contacts[0]));
}
