import type { NavigationGroupDto, NavigationSettingsDto } from '../../services/api';
import type { MenuSectionKey, RolePermissions } from '../../types/permissions';
import { ACCOUNTING_OVERVIEW_SECTIONS } from '../../appRouting';

// Several menu entries share a permission; changes apply wherever that permission is used.
const SECTION_BY_ITEM: Record<string, MenuSectionKey[]> = {
  calendar: ['calendar'], tasks: ['tasks'], notes: ['notes'], reports: ['reports'],
  calculator: ['calculator'], legalEntities: ['legalEntities'], clients: ['clients'],
  cases: ['cases'], courtCases: ['cases'], contacts: ['clients', 'legalEntities'],
  accountingOverview: [...ACCOUNTING_OVERVIEW_SECTIONS],
  accounts: ['accounts'], installments: ['accounts'], money: ['payments'], payments: ['payments'],
  acts: ['acts'], contracts: ['contracts'], dictionaries: ['dictionaries'], roles: ['roles'],
  audit: ['audit'], settings: ['audit', 'notifications', 'integrations', 'yandexDisk', 's3Storage'],
  requests: ['requests'],
  // These pages are accessible only to the protected administrator role.
  users: [], userActivity: [], payroll: [],
};

export function navigationGroupSections(group: NavigationGroupDto) {
  const supported = (id: string) => Object.hasOwn(SECTION_BY_ITEM, id);
  const unsupported = group.itemIds.filter((id) => !supported(id));
  const sections = [...new Set(group.itemIds.flatMap((id) => supported(id) ? SECTION_BY_ITEM[id] : []))];
  return { sections, unsupported };
}

export function navigationGroupLayoutKey(settings: NavigationSettingsDto): string {
  const groupIds = new Set(settings.groups.map(group => group.id));
  const groups = settings.groups.map(group =>
    JSON.stringify([group.id, group.name, [...group.itemIds].sort()])).sort();
  const rootItems = settings.order.filter(id => !groupIds.has(id)).sort();
  return JSON.stringify([groups, rootItems]);
}

export function navigationEntriesLosingAccess(
  itemIds: string[],
  permissions: RolePermissions,
  sections: MenuSectionKey[],
): string[] {
  const revoked = new Set(sections);
  return itemIds.filter(id => {
    if (!Object.hasOwn(SECTION_BY_ITEM, id)) return false;
    const visibleSections = SECTION_BY_ITEM[id].filter(key => permissions[key].canView);
    return visibleSections.length > 0 && visibleSections.every(key => revoked.has(key));
  });
}

export function navigationGroupsLosingEntries(
  groups: NavigationGroupDto[],
  closingGroupId: string,
  permissions: RolePermissions,
  sections: MenuSectionKey[],
): NavigationGroupDto[] {
  return groups.filter(group => group.id !== closingGroupId
    && navigationEntriesLosingAccess(group.itemIds, permissions, sections).length > 0);
}

export function revokeNavigationGroup(permissions: RolePermissions, sections: MenuSectionKey[]): RolePermissions {
  const next = { ...permissions };
  for (const key of sections) {
    Object.assign(next, { [key]: {
      ...next[key], canView: false, canCreate: false, canEdit: false, canDelete: false, canExport: false,
      ...(key === 'calendar' || key === 'requests' ? { canViewAnalytics: false } : {}),
      ...(key === 'tasks' ? { canEditOthers: false, canCompleteOthers: false, canDeleteOthers: false } : {}),
    } });
  }
  return next;
}
