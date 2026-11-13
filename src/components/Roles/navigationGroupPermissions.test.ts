import { expect, it } from 'vitest';
import { defaultRolePermissions } from '../../types/permissions';
import { canAccessTab } from '../../appRouting';
import { navigationGroupsLosingEntries, navigationGroupSections, revokeNavigationGroup } from './navigationGroupPermissions';

it('resolves shared and administrative menu entries and refuses unknown items', () => {
  const result = navigationGroupSections({ id: 'g', name: 'Управление', itemIds: ['users', 'roles', 'settings', 'audit', '__proto__'] });
  expect(result.unsupported).toEqual(['__proto__']);
  expect(result.sections).toEqual(['roles', 'audit', 'notifications', 'integrations', 'yandexDisk', 's3Storage']);
});

it('clears all capabilities for affected sections without changing independent permissions', () => {
  const input = structuredClone(defaultRolePermissions);
  const result = revokeNavigationGroup(input, ['calendar', 'tasks', 'requests']);
  expect(result.calendar).toMatchObject({ canView: false, canEdit: false, canViewAnalytics: false });
  expect(result.tasks).toMatchObject({ canView: false, canCreate: false, canEditOthers: false, canCompleteOthers: false, canDeleteOthers: false });
  expect(result.requests).toMatchObject({ canView: false, canViewAnalytics: false });
  expect(result.accounts).toEqual(input.accounts);
  expect(input.tasks.canView).toBe(true);
});

it('revokes every management permission while preserving independent accounting access', () => {
  const input = structuredClone(defaultRolePermissions);
  const { sections, unsupported } = navigationGroupSections({
    id: 'management',
    name: 'Управление',
    itemIds: ['users', 'roles', 'dictionaries', 'audit', 'userActivity', 'settings'],
  });
  expect(unsupported).toEqual([]);
  const result = revokeNavigationGroup(input, sections);
  for (const section of ['roles', 'dictionaries', 'audit', 'notifications', 'integrations', 'yandexDisk', 's3Storage'] as const) {
    expect(result[section], section).toMatchObject({
      canView: false, canCreate: false, canEdit: false, canDelete: false, canExport: false,
    });
  }
  for (const section of ['accounts', 'payments', 'acts', 'contracts'] as const) {
    expect(result[section], section).toEqual(input[section]);
  }
});

it('closes the standard accounting group including the overview and preserves access to clients', () => {
  const { sections, unsupported } = navigationGroupSections({
    id: 'group-accounting', name: 'Бухгалтерия',
    itemIds: ['accountingOverview', 'accounts', 'acts', 'contracts', 'money', 'payments'],
  });
  expect(unsupported).toEqual([]);
  const result = revokeNavigationGroup(defaultRolePermissions, sections);
  expect(canAccessTab('accountingOverview', defaultRolePermissions)).toBe(true);
  expect(canAccessTab('accountingOverview', result)).toBe(false);
  for (const tab of ['accounts', 'acts', 'contracts', 'moneyBank', 'payments'] as const) {
    expect(canAccessTab(tab, result), tab).toBe(false);
  }
  expect(canAccessTab('clients', result)).toBe(true);
});

it('reports other groups losing an entry only when all its viewing permissions are revoked', () => {
  const groups = [
    { id: 'closing', name: 'Карточки клиентов', itemIds: ['clients'] },
    { id: 'contacts', name: 'Связи', itemIds: ['contacts'] },
    { id: 'clientsElsewhere', name: 'Документы', itemIds: ['clients'] },
  ];
  expect(navigationGroupsLosingEntries(groups, 'closing', defaultRolePermissions, ['clients']))
    .toEqual([groups[2]]);
  const permissions = revokeNavigationGroup(defaultRolePermissions, ['legalEntities']);
  expect(navigationGroupsLosingEntries(groups, 'closing', permissions, ['clients']))
    .toEqual(groups.slice(1));
});
