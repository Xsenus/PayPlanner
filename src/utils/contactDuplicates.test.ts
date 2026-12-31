// @vitest-environment node

import { describe, expect, it } from 'vitest';
import type { ContactDirectoryItemDto } from '../services/api';
import { contactDuplicatePairKey, findContactDuplicateGroups, normalizeContactPhone } from './contactDuplicates';

function contact(id: number, sourceType: ContactDirectoryItemDto['sourceType'], phone: string, email = '', contactType: ContactDirectoryItemDto['contactType'] = 'Person'): ContactDirectoryItemDto {
  return {
    sourceType,
    sourceId: id,
    category: sourceType === 'legal' ? 'organizations' : sourceType === 'client' ? 'clients' : 'external',
    contactType,
    roles: ['Client'],
    fullName: `Контакт ${id}`,
    phones: phone ? [phone] : [],
    emails: email ? [email] : [],
    hasFullProfile: sourceType !== 'external',
    isActive: true,
    syncToPhonebook: true,
  };
}

describe('contact duplicate discovery', () => {
  const company = (id: number, inn: string) => ({
    ...contact(id, id === 1 ? 'legal' : 'external', '', '', 'Organization'), inn,
  });

  it.each(['9900000120', '990000012304'])('matches valid company identifiers without exposing the number (%s)', (inn) => {
    const groups = findContactDuplicateGroups([
      company(1, inn), company(2, ` ${inn} `),
      { ...company(3, inn), linkedLegalEntityId: 1 },
      { ...company(4, inn), isActive: false },
      { ...company(5, inn), auditIsDeleted: true },
      { ...contact(6, 'client', ''), inn },
      { ...contact(7, 'external', ''), inn },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].contacts.map(item => item.sourceId)).toEqual([1, 2]);
    expect(groups[0].matches).toEqual(['ИНН']);
  });

  it.each(['0000000000', '9900000121', '990000012314', '990000012305', '99-00000120', '990000012', ''])(
    'ignores invalid or placeholder company identifiers (%s)', (inn) => {
      expect(findContactDuplicateGroups([company(1, inn), company(2, inn)])).toEqual([]);
    },
  );

  it('applies the existing group size limit to company identifiers', () => {
    const common = Array.from({ length: 21 }, (_, index) => company(index + 1, '9900000120'));
    expect(findContactDuplicateGroups(common)).toEqual([]);
  });

  it('retains the whole chain but suggests only neighbours with their own direct evidence', () => {
    const a = contact(1, 'client', '89991112233');
    const b = contact(2, 'client', '', 'shared@example.org');
    const bridge = contact(3, 'external', '79991112233', 'SHARED@example.org');
    const [group] = findContactDuplicateGroups([a, b, bridge]);
    expect(group.contacts).toEqual([a, b, bridge]);
    expect(group.suggestion).toEqual({ primary: a, duplicate: bridge, matches: ['телефон 79991112233'] });
    expect(findContactDuplicateGroups([bridge, b, a])).toEqual([group]);
  });

  it('prefers a shared valid INN over multiple weaker matches on another edge', () => {
    const weaker = { ...company(1, ''), phones: ['79991112233'], emails: ['office@example.org'] };
    const main = { ...company(3, '9900000120'), sourceType: 'legal' as const, hasFullProfile: true };
    const bridge = { ...company(2, '9900000120'), phones: weaker.phones, emails: weaker.emails };
    const [group] = findContactDuplicateGroups([weaker, main, bridge]);
    expect(group.contacts).toHaveLength(3);
    expect(group.suggestion).toEqual({ primary: main, duplicate: bridge, matches: ['ИНН'] });
  });

  it('uses distinct shared evidence, then a deterministic order even for identical names', () => {
    const first = { ...contact(1, 'client', '79991112233'), fullName: 'Контакт', phones: ['79991112233', '89991112233'] };
    const second = { ...contact(2, 'client', '79991112233', 'pair@example.org'), fullName: 'Контакт' };
    const third = { ...second, sourceId: 3 };
    const [group] = findContactDuplicateGroups([third, first, second]);
    expect(group.suggestion.primary).toBe(second);
    expect(group.suggestion.duplicate).toBe(third);
    expect([...group.suggestion.matches].sort()).toEqual(['email pair@example.org', 'телефон 79991112233']);
    expect(findContactDuplicateGroups([second, third, first])[0].suggestion).toEqual(group.suggestion);
  });

  it('counts eligible cards once and never reintroduces an over-limit INN in a smaller phone group', () => {
    const eligible = Array.from({ length: 20 }, (_, index) => ({
      ...company(index + 1, '9900000120'), phones: index < 2 ? ['79991112233'] : [],
    }));
    const directory = [
      ...eligible, eligible[0], { ...company(21, '9900000120'), isActive: false },
      { ...company(22, '9900000120'), auditIsDeleted: true },
      { ...company(23, '9900000120'), hasFullProfile: true, linkedLegalEntityId: 1 },
    ];
    const [atLimit] = findContactDuplicateGroups(directory);
    expect(atLimit.contacts).toHaveLength(20);
    expect(atLimit.suggestion.matches).toEqual(['ИНН', 'телефон 79991112233']);
    const groups = findContactDuplicateGroups([...directory, company(24, '9900000120')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].contacts).toHaveLength(2);
    expect(groups[0].suggestion.matches).toEqual(['телефон 79991112233']);
    expect(groups[0].matches).toEqual(['телефон 79991112233']);
  });

  it('normalizes Russian phone prefixes and connects candidates across all directory sources', () => {
    const groups = findContactDuplicateGroups([
      contact(1, 'client', '8 (919) 810-63-43'),
      contact(2, 'external', '+7 919 810 63 43', 'name@example.org'),
      contact(3, 'client', '', 'NAME@example.org'),
      contact(4, 'legal', '8 (919) 810-63-43', '', 'Organization'),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].contacts.map((item) => item.sourceId)).toEqual([1, 2, 3]);
    expect(groups[0].matches).toContain('телефон 79198106343');
  });

  it('ignores placeholder numbers, inactive contacts and groups larger than the safety cap', () => {
    const tooCommon = Array.from({ length: 21 }, (_, index) => contact(index + 1, 'external', '79990000001'));
    const groups = findContactDuplicateGroups([
      ...tooCommon,
      contact(99, 'client', '77777777777'),
      { ...contact(100, 'client', '79991112233'), isActive: false },
      contact(101, 'client', '79991112233'),
    ]);

    expect(groups).toEqual([]);
    expect(normalizeContactPhone('8 (919) 810-63-43')).toBe('79198106343');
  });

  it('does not suggest a linked quick card as a duplicate of its own full profile', () => {
    const groups = findContactDuplicateGroups([
      contact(1, 'client', '79991112233'),
      { ...contact(2, 'external', '79991112233'), linkedClientId: 1, hasFullProfile: true },
      contact(3, 'client', '89991112233'),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].contacts.map((item) => item.sourceId)).toEqual([1, 3]);
  });

  it('uses only enabled criteria when forming groups and explaining the direct pair', () => {
    const a = { ...company(1, '9900000120'), phones: ['89991112233'] };
    const b = { ...company(2, '9900000120'), emails: ['shared@example.org'] };
    const c = { ...company(3, ''), phones: ['79991112233'], emails: b.emails };
    const directory = [a, b, c];
    const phone = findContactDuplicateGroups(directory, { phone: true, email: false, inn: false });
    const email = findContactDuplicateGroups(directory, { phone: false, email: true, inn: false });
    const inn = findContactDuplicateGroups(directory, { phone: false, email: false, inn: true });
    expect(phone.map(group => group.contacts)).toEqual([[a, c]]);
    expect(phone[0].suggestion.matches).toEqual(['телефон 79991112233']);
    expect(email.map(group => group.contacts)).toEqual([[b, c]]);
    expect(email[0].matches).toEqual(['email shared@example.org']);
    expect(inn.map(group => group.contacts)).toEqual([[a, b]]);
    expect(inn[0].suggestion.matches).toEqual(['ИНН']);
  });

  it('excludes an unordered pair by source and id, without losing neighbours sharing the family number', () => {
    const a = contact(1, 'client', '89991112233', 'family@example.org');
    const b = contact(1, 'external', '79991112233', 'family@example.org');
    const c = contact(2, 'client', '79991112233');
    const excluded = new Set([contactDuplicatePairKey(b, a)]);
    const [group] = findContactDuplicateGroups([a, b, c], undefined, excluded);
    expect(group.contacts).toHaveLength(3);
    expect(group.matches).toEqual(['телефон 79991112233']);
    expect(group.suggestion).toEqual({ primary: a, duplicate: c, matches: group.matches });
    expect(findContactDuplicateGroups([c, b, a], undefined, excluded)).toEqual([group]);
    excluded.add(contactDuplicatePairKey(c, a));
    expect(findContactDuplicateGroups([a, b, c], undefined, excluded)[0].contacts).toEqual([b, c]);
    excluded.add(contactDuplicatePairKey(b, c));
    expect(findContactDuplicateGroups([a, b, c], undefined, excluded)).toEqual([]);
  });

  it('splits a chain across an excluded bridge and keeps shared identifiers within the directory-wide cap', () => {
    const a = contact(1, 'client', '89991112233');
    const b = contact(2, 'client', '79991112233', 'shared@example.org');
    const c = contact(3, 'client', '79991112234', 'shared@example.org');
    const d = contact(4, 'client', '89991112234');
    const rest = Array.from({ length: 17 }, (_, i) => contact(i + 5, 'client', ''));
    const directory = [a, b, c, d, ...rest].map(item => ({ ...item, phones: [...item.phones, '79991231234'] }));
    const groups = findContactDuplicateGroups(directory, undefined, new Set([contactDuplicatePairKey(b, c)]));
    expect(groups.map(group => group.contacts.map(item => item.sourceId))).toEqual([[1, 2], [3, 4]]);
    expect(groups.map(group => group.matches)).toEqual([['телефон 79991112233'], ['телефон 79991112234']]);
  });

  it('finds a duplicate spanning the full 10,000-record directory and ignores names alone', () => {
    const directory = Array.from({ length: 10_000 }, (_, index) => ({
      ...contact(index + 1, 'external', '', `contact-${index}@example.org`), fullName: 'Тёзка',
    }));
    directory[9999].emails.push(directory[0].emails[0]);
    const groups = findContactDuplicateGroups(directory);
    expect(groups).toHaveLength(1);
    expect(groups[0].contacts.map(item => item.sourceId)).toEqual([1, 10000]);
  });
});
