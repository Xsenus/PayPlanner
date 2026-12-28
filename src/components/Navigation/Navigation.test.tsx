import { StrictMode, type ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Navigation from './Navigation';
import { MESSENGER_POSITION_KEY } from './useMessengerPosition';
import { getTabHref } from '../../appRouting';
import { ALL_TABS, type Tab } from '../../types/tabs';
import { apiService } from '../../services/api';
import { refreshRolePermissions } from '../../services/permissionsService';
import type { Invoice } from '../../types';
import type { TaskJournalItem } from '../../utils/taskJournalStore';
import { emitUserNotificationsChanged } from '../../utils/userNotifications';
import { useMenuUnreadSummary } from '../../hooks/useMenuUnreadSummary';
import { defaultRestrictedRolePermissions, defaultRolePermissions, type RolePermissions } from '../../types/permissions';
import {
  PAYMENT_ADVANCE_REVIEW_CHANGED_EVENT,
  PAYMENT_ADVANCE_REVIEW_FILTER_INTENT_KEY,
} from '../../utils/paymentAdvanceReview';

const authState = vi.hoisted(() => ({
  userId: 1 as number | null,
  isAdmin: true,
  roleId: 1,
  roleName: 'admin',
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: authState.userId === null ? null : { id: authState.userId, role: { id: authState.roleId, name: authState.roleName } },
    isAdmin: () => authState.isAdmin,
  }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getPaymentsV2: vi.fn(),
    getRolePermissions: vi.fn(),
    getMenuUnreadRegister: vi.fn(),
    getMenuUnreadSummary: vi.fn(),
    readMenuUnreadRegister: vi.fn(),
    getTaskJournalItem: vi.fn(),
    getInvoice: vi.fn(),
    markTaskAssignmentRead: vi.fn(),
    markInvoiceViewed: vi.fn(),
    getNavigationSettings: vi.fn(),
    updateNavigationSettings: vi.fn(),
    getUserSetting: vi.fn(),
    upsertUserSetting: vi.fn(),
  },
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => toastMocks,
}));

const apiMock = vi.mocked(apiService);
let permissionRoleSequence = 1000;

function previewTask(id: number, title: string, description: string): TaskJournalItem {
  return {
    id, title, description, objectName: 'Проект', assigneeName: 'Исполнитель', authorName: 'Постановщик',
    dueAt: '2026-12-06T09:00:00Z', plannedDurationMinutes: 30, type: 'task', priority: 'normal', status: 'new',
    result: '', reminders: [], channels: [], tags: [], createdAt: '2026-12-05T09:00:00Z', updatedAt: '2026-12-05T09:00:00Z',
  };
}

function previewInvoice(id: number, number: string, counterpartyName: string): Invoice {
  return {
    id, number, counterpartyName, date: '2026-12-06', amount: 500, type: 'Income', status: 'Pending', isPaid: false,
    createdAt: '2026-12-06T09:00:00Z',
  };
}

function setFreshNonAdminRole(name: string) {
  authState.isAdmin = false;
  authState.roleId = ++permissionRoleSequence;
  authState.roleName = name;
}

const expandedSections = {
  tasks: true,
  contacts: true,
  accounts: true,
  money: true,
  payments: true,
  acts: true,
};

const HIDDEN_NAVIGATION_TABS = [
  'caseDetail',
  'clients',
  'legalEntities',
  'contactsExternal',
  'actCreate',
  'actDetail',
  'contractCreate',
  'contractDetail',
  'clientDetail',
  'companyProfile',
  'profile',
  'userDetail',
  'yandexDisk',
  's3Storage',
] as const satisfies readonly Tab[];

const lawyerWorkSection = {
  canView: true,
  canCreate: true,
  canEdit: true,
  canDelete: false,
  canExport: false,
  viewScope: 'own',
} as const;

const lawyerTaskSection = {
  ...lawyerWorkSection,
  canEditOthers: false,
  canCompleteOthers: false,
  canDeleteOthers: false,
} as const;

function createLawyerTemplatePermissions(): RolePermissions {
  return {
    ...defaultRestrictedRolePermissions,
    calendar: { ...lawyerWorkSection, canViewAnalytics: false, visibleUserIds: [] },
    tasks: { ...lawyerTaskSection },
    clients: { ...lawyerWorkSection },
    cases: { ...lawyerWorkSection },
    notifications: {
      canView: true,
      canCreate: false,
      canEdit: true,
      canDelete: false,
      canExport: false,
      viewScope: 'all',
    },
  };
}

function renderNavigation(onTabChange = vi.fn()) {
  window.localStorage.setItem(`pp.sidebar_expanded.${authState.userId}`, JSON.stringify(expandedSections));
  render(<Navigation activeTab="calendar" onTabChange={onTabChange} />);
  return onTabChange;
}

function findLinkByHref(tabHref: string) {
  const normalizedHref = new URL(tabHref, window.location.origin).href;
  return screen
    .getAllByRole('link')
    .find((link) => link.getAttribute('href') === tabHref || (link as HTMLAnchorElement).href === normalizedHref);
}

function visibleSectionChoices() {
  return within(screen.getByTestId('more-sections-panel')).getAllByRole('checkbox', { checked: true })
    .map((input) => input.closest('label')?.textContent);
}

async function waitForNavigationPermissions() {
  await waitFor(() => {
    expect(findLinkByHref(getTabHref('calendar'))).toBeTruthy();
  });
}

describe('Navigation links', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.clearAllMocks();
    for (const mock of Object.values(apiMock)) {
      if (vi.isMockFunction(mock)) mock.mockReset();
    }
    authState.userId = 1;
    authState.isAdmin = true;
    authState.roleId = 1;
    authState.roleName = 'admin';
    apiMock.getRolePermissions.mockResolvedValue(defaultRolePermissions);
    apiMock.getNavigationSettings.mockResolvedValue({ order: [], labels: {}, groups: [], updatedAt: null });
    apiMock.updateNavigationSettings.mockImplementation(async (order, labels, groups) => ({ order, labels, groups, updatedAt: null }));
    apiMock.getUserSetting.mockResolvedValue(null);
    apiMock.upsertUserSetting.mockResolvedValue({ key: 'navigation.sidebar.hidden-items.v1', value: '[]' });
    apiMock.getPaymentsV2.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 1,
      summary: {
        income: 0,
        expense: 0,
        balance: 0,
        incomeCount: 0,
        expenseCount: 0,
        total: 0,
      },
    });
  });

  describe('employee-owned sidebar layout', () => {
    it('does not apply a late hidden-section save failure after switching A to B and back', async () => {
      let rejectSave!: (reason: Error) => void;
      apiMock.upsertUserSetting.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
      const user = userEvent.setup();
      const view = render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitForNavigationPermissions();
      await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
      await user.click(screen.getByRole('checkbox', { name: /Отчёты/i }));
      await waitFor(() => expect(window.localStorage.getItem('pp.sidebar_hidden.1')).toContain('reports'));
      authState.userId = 2;
      view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitFor(() => expect(findLinkByHref(getTabHref('reports'))).toBeTruthy());
      authState.userId = 1;
      view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitFor(() => expect(findLinkByHref(getTabHref('reports'))).toBeUndefined());
      await act(async () => { rejectSave(new Error('late failure')); });
      expect(findLinkByHref(getTabHref('reports'))).toBeUndefined();
      expect(window.localStorage.getItem('pp.sidebar_hidden.1')).toContain('reports');
    });

    it('restores each employee hidden sections without writing the previous employee values to the new owner', async () => {
      window.localStorage.setItem('pp.sidebar_hidden.1', JSON.stringify(['calendar']));
      window.localStorage.setItem('pp.sidebar_hidden.2', JSON.stringify(['cases']));
      const writes = vi.spyOn(Storage.prototype, 'setItem');
      const view = render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitFor(() => expect(findLinkByHref(getTabHref('calendar'))).toBeUndefined());
      writes.mockClear();
      authState.userId = 2;
      view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitFor(() => expect(findLinkByHref(getTabHref('calendar'))).toBeTruthy());
      expect(findLinkByHref(getTabHref('cases'))).toBeUndefined();
      expect(writes.mock.calls.filter(([key]) => key === 'pp.sidebar_hidden.2').every(([, value]) => value === '["cases"]')).toBe(true);
      expect(window.localStorage.getItem('pp.sidebar_hidden.1')).toBe('["calendar"]');
      writes.mockRestore();
    });

    function toggleTaskSubmenu() {
      const toggle = findLinkByHref(getTabHref('tasks'))?.parentElement?.querySelector('button');
      if (!toggle) throw new Error('The visible task section must have its real expand control.');
      fireEvent.click(toggle);
    }

    it('restores A after B and reload without ever saving the previous layout under B', async () => {
      window.localStorage.setItem('pp.sidebar_collapsed.1', '1');
      window.localStorage.setItem('pp.sidebar_expanded.1', '{"tasks":false}');
      window.localStorage.setItem('pp.sidebar_collapsed.2', '0');
      window.localStorage.setItem('pp.sidebar_expanded.2', '{"tasks":true}');
      const writes = vi.spyOn(Storage.prototype, 'setItem');
      try {
        const view = render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        await waitForNavigationPermissions();
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();

        authState.userId = 2;
        view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy());
        expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy();
        const collapsedWritesB = writes.mock.calls.filter(([key]) => key === 'pp.sidebar_collapsed.2');
        expect(collapsedWritesB.length).toBeGreaterThan(0);
        expect(collapsedWritesB.every(([, value]) => value === '0')).toBe(true);
        const expandedWritesB = writes.mock.calls.filter(([key]) => key === 'pp.sidebar_expanded.2');
        expect(expandedWritesB.length).toBeGreaterThan(0);
        expect(expandedWritesB.every(([, value]) => JSON.parse(value).tasks === true)).toBe(true);
        expect(window.localStorage.getItem('pp.sidebar_collapsed.1')).toBe('1');
        expect(window.localStorage.getItem('pp.sidebar_expanded.1')).toBe('{"tasks":false}');

        authState.userId = 1;
        view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Развернуть меню' }));
        expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeFalsy();
        await waitFor(() => expect(window.localStorage.getItem('pp.sidebar_collapsed.1')).toBe('0'));
        view.unmount();
        render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        await waitForNavigationPermissions();
        expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
        expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeFalsy();
        expect(window.localStorage.getItem('pp.sidebar_collapsed.2')).toBe('0');
        expect(window.localStorage.getItem('pp.sidebar_expanded.2')).toBe('{"tasks":true}');
      } finally {
        writes.mockRestore();
      }
    });

    it('starts with defaults instead of adopting ownerless globals and persists employee toggles', async () => {
      window.localStorage.setItem('pp.sidebar_collapsed', '1');
      window.localStorage.setItem('pp.sidebar_expanded', '{"tasks":true}');
      render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitForNavigationPermissions();
      expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
      expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeFalsy();
      toggleTaskSubmenu();
      expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Свернуть меню' }));
      await waitFor(() => expect(window.localStorage.getItem('pp.sidebar_collapsed.1')).toBe('1'));
      expect(JSON.parse(window.localStorage.getItem('pp.sidebar_expanded.1') ?? '{}').tasks).toBe(true);
      expect(window.localStorage.getItem('pp.sidebar_collapsed')).toBe('1');
      expect(window.localStorage.getItem('pp.sidebar_expanded')).toBe('{"tasks":true}');
    });

    it('keeps StrictMode logout and the next employee separate from guest and previous layout', async () => {
      window.localStorage.setItem('pp.sidebar_collapsed.1', '1');
      window.localStorage.setItem('pp.sidebar_expanded.1', '{"tasks":false}');
      window.localStorage.setItem('pp.sidebar_collapsed.2', '0');
      window.localStorage.setItem('pp.sidebar_expanded.2', '{"tasks":true}');
      window.localStorage.setItem('pp.sidebar_collapsed.guest', '1');
      window.localStorage.setItem('pp.sidebar_expanded.guest', '{"tasks":true}');
      const writes = vi.spyOn(Storage.prototype, 'setItem');
      try {
        const view = render(<StrictMode><Navigation activeTab="calendar" onTabChange={vi.fn()} /></StrictMode>);
        await waitForNavigationPermissions();
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
        authState.userId = null;
        view.rerender(<StrictMode><Navigation activeTab="calendar" onTabChange={vi.fn()} /></StrictMode>);
        expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
        authState.userId = 2;
        view.rerender(<StrictMode><Navigation activeTab="calendar" onTabChange={vi.fn()} /></StrictMode>);
        await waitFor(() => expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy());
        expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
        expect(writes.mock.calls.filter(([key]) => key === 'pp.sidebar_collapsed.2').every(([, value]) => value === '0')).toBe(true);
        expect(writes.mock.calls.filter(([key]) => key === 'pp.sidebar_expanded.2').every(([, value]) => JSON.parse(value).tasks === true)).toBe(true);
        expect(writes.mock.calls.filter(([key]) => key === 'pp.sidebar_collapsed.guest' || key === 'pp.sidebar_expanded.guest')).toHaveLength(0);
        expect(window.localStorage.getItem('pp.sidebar_collapsed.guest')).toBe('1');
        expect(window.localStorage.getItem('pp.sidebar_expanded.guest')).toBe('{"tasks":true}');
      } finally {
        writes.mockRestore();
      }
    });

    it.each([null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1])('does not read or persist employee layout for invalid actor %s', async (userId) => {
      authState.userId = userId;
      window.localStorage.setItem('pp.sidebar_collapsed', '1');
      window.localStorage.setItem('pp.sidebar_expanded', '{"tasks":true}');
      const writes = vi.spyOn(Storage.prototype, 'setItem');
      try {
        render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Свернуть меню' }));
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
        expect(writes.mock.calls.filter(([key]) => key.startsWith('pp.sidebar_collapsed.') || key.startsWith('pp.sidebar_expanded.'))).toHaveLength(0);
        expect(window.localStorage.getItem('pp.sidebar_collapsed')).toBe('1');
        expect(window.localStorage.getItem('pp.sidebar_expanded')).toBe('{"tasks":true}');
      } finally {
        writes.mockRestore();
      }
    });

    it.each(['null', '[]', '{"tasks":"false"}', '{', '42'])('ignores malformed expanded layout %s without hiding navigation', async (stored) => {
      window.localStorage.setItem('pp.sidebar_collapsed.1', 'invalid');
      window.localStorage.setItem('pp.sidebar_expanded.1', stored);
      render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitForNavigationPermissions();
      expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
      expect(findLinkByHref(getTabHref('tasks'))).toBeTruthy();
      expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeFalsy();
      toggleTaskSubmenu();
      expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy();
      expect(JSON.parse(window.localStorage.getItem('pp.sidebar_expanded.1') ?? '{}').tasks).toBe(true);
    });

    it('keeps layout controls usable when only their local storage reads and writes throw', async () => {
      const originalGet = Storage.prototype.getItem;
      const originalSet = Storage.prototype.setItem;
      const isLayoutKey = (key: string) => key.startsWith('pp.sidebar_collapsed.') || key.startsWith('pp.sidebar_expanded.');
      const reads = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
        if (isLayoutKey(key)) throw new Error('Synthetic layout storage unavailable');
        return originalGet.call(this, key);
      });
      const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (isLayoutKey(key)) throw new Error('Synthetic layout storage unavailable');
        return originalSet.call(this, key, value);
      });
      try {
        render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        await waitForNavigationPermissions();
        expect(screen.getByRole('button', { name: 'Свернуть меню' })).toBeTruthy();
        toggleTaskSubmenu();
        expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Свернуть меню' }));
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
      } finally {
        reads.mockRestore();
        writes.mockRestore();
      }
    });

    it('does not reload a manually changed layout when the same employee permissions refresh', async () => {
      const view = render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
      await waitForNavigationPermissions();
      toggleTaskSubmenu();
      fireEvent.click(screen.getByRole('button', { name: 'Свернуть меню' }));
      expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
      window.localStorage.setItem('pp.sidebar_collapsed.1', '0');
      window.localStorage.setItem('pp.sidebar_expanded.1', '{"tasks":false}');
      const reads = vi.spyOn(Storage.prototype, 'getItem');
      try {
        authState.roleId = 147001;
        authState.roleName = 'employee';
        view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
        expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
        expect(reads.mock.calls.filter(([key]) => key === 'pp.sidebar_collapsed.1' || key === 'pp.sidebar_expanded.1')).toHaveLength(0);
      } finally {
        reads.mockRestore();
      }
    });
  });

  it('removes both calendar links after revocation even in a saved accounting group', async () => {
    setFreshNonAdminRole('accountant');
    const permissions = {
      ...createLawyerTemplatePermissions(),
      notes: { ...defaultRestrictedRolePermissions.notes, canView: true },
    };
    apiMock.getRolePermissions.mockResolvedValue(permissions);
    apiMock.getNavigationSettings.mockResolvedValue({
      order: ['group-accounting'], labels: { notes: 'Календарь' },
      groups: [{ id: 'group-accounting', name: 'Бухгалтерия', itemIds: ['calendar', 'notes', 'tasks'] }],
      updatedAt: null,
    });
    renderNavigation();
    const group = await screen.findByTestId('navigation-group-group-accounting');
    await waitForNavigationPermissions();
    expect(findLinkByHref(getTabHref('tasksCalendar'))).toBeTruthy();

    apiMock.getRolePermissions.mockResolvedValue({
      ...permissions, calendar: { ...permissions.calendar, canView: false },
    });
    await act(async () => { await refreshRolePermissions(authState.roleId); });
    expect(findLinkByHref(getTabHref('calendar'))).toBeUndefined();
    expect(findLinkByHref(getTabHref('tasksCalendar'))).toBeUndefined();
    expect(within(group).getByRole('link', { name: 'Календарь' }).getAttribute('href')).toBe(getTabHref('notes'));
    expect(apiMock.getNavigationSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps page padding aligned with the desktop sidebar breakpoint', async () => {
    renderNavigation();
    await waitForNavigationPermissions();

    const responsiveStyles = document.getElementById('pp-sidebar-style');
    expect(responsiveStyles?.textContent).toContain('@media (max-width: 1023px)');
    expect(responsiveStyles?.textContent).not.toContain('@media (max-width: 1024px)');
  });

  it('renders navigation destinations as real links', async () => {
    renderNavigation();
    await waitForNavigationPermissions();

    expect(screen.getByRole('complementary', { name: 'Навигация' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Навигация' })).toBeTruthy();
    expect(findLinkByHref(getTabHref('workspace'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('payroll'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('calendar'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('notifications'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('tasksApprovals'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('tasksUntriaged'))?.textContent).toContain('Неразобранные');
    expect(findLinkByHref(getTabHref('tasksCalendar'))).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Контакты$/i }).getAttribute('href')).toBe(getTabHref('contacts'));
    expect(findLinkByHref(getTabHref('accountsIncome'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('moneyEMoney'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('settings'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('yandexDisk'))).toBeFalsy();
    expect(findLinkByHref(getTabHref('s3Storage'))).toBeFalsy();
  });

  it('shows court work under tasks', async () => {
    renderNavigation();
    await waitForNavigationPermissions();
    expect(findLinkByHref(getTabHref('courtCases'))?.textContent).toContain('Суд');
    expect(screen.queryByRole('link', { name: 'Судебные дела' })).toBeNull();
  });

  it('keeps court work visible to a cases-only role', async () => {
    setFreshNonAdminRole('Сотрудник с доступом к делам');
    apiMock.getRolePermissions.mockResolvedValueOnce({
      ...defaultRestrictedRolePermissions,
      cases: { ...lawyerWorkSection },
    });
    renderNavigation();
    await waitFor(() => expect(findLinkByHref(getTabHref('courtCases'))?.textContent).toContain('Судебные дела'));
  });

  it('uses the common server order and custom section names', async () => {
    apiMock.getNavigationSettings.mockResolvedValueOnce({
      order: ['tasks', 'calendar', 'notifications'],
      labels: { tasks: 'Рабочие задачи' },
      groups: [],
      updatedAt: null,
    });

    renderNavigation();
    await screen.findByRole('link', { name: /Рабочие задачи/i });

    const navigation = screen.getByRole('navigation', { name: 'Навигация' });
    const topLevelLinks = Array.from(navigation.querySelectorAll('ul > li > div > a')).map((link) =>
      (link.textContent ?? '').trim(),
    );

    expect(topLevelLinks[0] ?? '').toContain('Рабочие задачи');
    expect(topLevelLinks[1] ?? '').toContain('Календарь');
    expect(topLevelLinks[2] ?? '').toContain('Уведомления');
  });

  it('keeps section choices in menu order while moving Messenger from the end to second place and after reload', async () => {
    setFreshNonAdminRole('Сотрудник с задачами и справочниками');
    apiMock.getRolePermissions.mockResolvedValue({
      ...defaultRestrictedRolePermissions,
      tasks: { ...lawyerTaskSection },
      dictionaries: { ...lawyerWorkSection },
    });
    apiMock.getNavigationSettings.mockResolvedValue({
      order: ['notifications', 'tasks', 'workspace', 'dictionaries'], labels: {}, groups: [], updatedAt: null,
    });
    localStorage.setItem('pp.sidebar_hidden.1', JSON.stringify(['workspace']));
    let saved: string | undefined;
    apiMock.getUserSetting.mockImplementation(async (key) => key === MESSENGER_POSITION_KEY && saved ? { key, value: saved } : null);
    apiMock.upsertUserSetting.mockImplementation(async (key, value) => {
      if (key === MESSENGER_POSITION_KEY) saved = value;
      return { key, value };
    });
    const user = userEvent.setup();
    const navigation = <Navigation activeTab="notifications" onTabChange={vi.fn()} />;
    const first = render(navigation);
    const menuOrder = () => Array.from(screen.getByRole('navigation').querySelectorAll(':scope > ul > li > div > a'),
      (link) => link.textContent?.trim());
    const initial = ['Уведомления', 'Журнал задач', 'Справочники', 'Мессенджер'];
    const moved = ['Уведомления', 'Мессенджер', 'Журнал задач', 'Справочники'];
    await waitFor(() => expect(menuOrder()).toEqual(initial));
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    expect(visibleSectionChoices()).toEqual(initial);
    const up = screen.getByRole('button', { name: 'Поднять «Мессенджер»' });
    const controls = screen.getByRole('group', { name: 'Положение мессенджера' });
    controls.scrollIntoView = vi.fn();
    await user.click(up);
    expect(visibleSectionChoices()).toEqual(['Уведомления', 'Журнал задач', 'Мессенджер', 'Справочники']);
    expect(visibleSectionChoices()).toEqual(menuOrder());
    expect(document.activeElement).toBe(up);
    expect(controls.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    await user.click(up);
    expect(menuOrder()).toEqual(moved);
    expect(visibleSectionChoices()).toEqual(moved);
    await waitFor(() => expect(saved).toBe(JSON.stringify({ anchorId: 'tasks', side: 'before' })));
    first.unmount();
    render(navigation);
    await waitFor(() => expect(menuOrder()).toEqual(moved));
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    expect(visibleSectionChoices()).toEqual(moved);
    expect(screen.getByRole('checkbox', { name: 'Рабочий стол' })).toHaveProperty('checked', false);
    expect(apiMock.updateNavigationSettings).not.toHaveBeenCalled();
  });

  it('moves Messenger by keyboard for a non-admin and restores each account order after remount', async () => {
    setFreshNonAdminRole('Пользователь мессенджера');
    apiMock.getRolePermissions.mockResolvedValue(defaultRestrictedRolePermissions);
    apiMock.getNavigationSettings.mockResolvedValue({ order: ['notifications', 'messenger'], labels: {}, groups: [], updatedAt: null });
    const saved = new Map<number, string>();
    apiMock.getUserSetting.mockImplementation(async (key) => {
      const value = authState.userId === null ? null : saved.get(authState.userId);
      return key === MESSENGER_POSITION_KEY && value ? { key, value } : null;
    });
    apiMock.upsertUserSetting.mockImplementation(async (key, value) => {
      if (key === MESSENGER_POSITION_KEY && authState.userId !== null) saved.set(authState.userId, value);
      return { key, value };
    });
    const keyboard = userEvent.setup();
    const navigation = <Navigation activeTab="messenger" onTabChange={vi.fn()} unreadSummary={{ newTasks: 2, unreadMessages: 9 }} />;
    const first = render(navigation);
    const linkOrder = () => {
      const menu = screen.getByRole('navigation', { name: 'Навигация' });
      return Array.from(menu.querySelectorAll(':scope > ul > li > div > a'), (link) => link.getAttribute('href'));
    };
    await waitFor(() => expect(linkOrder().slice(0, 2)).toEqual([getTabHref('notifications'), getTabHref('messenger')]));
    await keyboard.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const up = screen.getByRole('button', { name: 'Поднять «Мессенджер»' });
    await waitFor(() => expect(up).toHaveProperty('disabled', false));
    up.focus();
    await keyboard.keyboard('{Enter}');
    expect(linkOrder().slice(0, 2)).toEqual([getTabHref('messenger'), getTabHref('notifications')]);
    expect(findLinkByHref(getTabHref('messenger'))?.parentElement?.querySelector('[data-testid="unread-messages-nav-badge"]')?.textContent).toBe('9');
    expect(up).toHaveProperty('disabled', true);
    await waitFor(() => expect(saved.get(1)).toBe(JSON.stringify({ anchorId: 'notifications', side: 'before' })));
    expect(apiMock.upsertUserSetting).toHaveBeenCalledTimes(1);
    expect(apiMock.updateNavigationSettings).not.toHaveBeenCalled();
    expect(findLinkByHref(getTabHref('roles'))).toBeUndefined();

    const down = screen.getByRole('button', { name: 'Опустить «Мессенджер»' });
    down.focus();
    await keyboard.keyboard(' ');
    await waitFor(() => expect(saved.get(1)).toBe(JSON.stringify({ anchorId: 'notifications', side: 'after' })));
    expect(linkOrder().slice(0, 2)).toEqual([getTabHref('notifications'), getTabHref('messenger')]);
    expect(visibleSectionChoices().slice(0, 2)).toEqual(['Уведомления', 'Мессенджер']);
    expect(document.activeElement).toBe(down);
    up.focus();
    await keyboard.keyboard('{Enter}');
    await waitFor(() => expect(saved.get(1)).toBe(JSON.stringify({ anchorId: 'notifications', side: 'before' })));

    first.unmount();
    const restored = render(navigation);
    await waitFor(() => expect(linkOrder().slice(0, 2)).toEqual([getTabHref('messenger'), getTabHref('notifications')]));
    expect(findLinkByHref(getTabHref('messenger'))?.parentElement?.querySelector('[data-testid="unread-messages-nav-badge"]')?.textContent).toBe('9');
    authState.userId = 2;
    restored.rerender(<Navigation activeTab="messenger" onTabChange={vi.fn()} />);
    await waitFor(() => expect(linkOrder().slice(0, 2)).toEqual([getTabHref('notifications'), getTabHref('messenger')]));
    expect(saved.has(2)).toBe(false);
  });

  it('restores the last Messenger position in a collapsed sidebar and stops at the lower boundary', async () => {
    apiMock.getNavigationSettings.mockResolvedValue({ order: ['messenger'], labels: {}, groups: [], updatedAt: null });
    apiMock.getUserSetting.mockImplementation(async (key) => key === MESSENGER_POSITION_KEY
      ? { key, value: JSON.stringify({ anchorId: 'settings', side: 'after' }) } : null);
    localStorage.setItem('pp.sidebar_collapsed.1', '1');
    renderNavigation();
    const linkOrder = () => Array.from(screen.getByRole('navigation', { name: 'Навигация' })
      .querySelectorAll(':scope > ul > li > div > a'), (link) => link.getAttribute('href'));
    await waitFor(() => expect(linkOrder().at(-1)).toBe(getTabHref('messenger')));
    expect(screen.getByRole('button', { name: 'Развернуть меню' })).toBeTruthy();
    const messenger = findLinkByHref(getTabHref('messenger'));
    expect(messenger?.getAttribute('title')).toBe('Мессенджер');
    expect(messenger?.textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    expect(await screen.findByRole('button', { name: 'Опустить «Мессенджер»' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Поднять «Мессенджер»' })).toHaveProperty('disabled', false);
    expect(apiMock.upsertUserSetting).not.toHaveBeenCalled();
  });

  it('moves Messenger among the visible items of its folder when one is configured', async () => {
    apiMock.getNavigationSettings.mockResolvedValue({
      order: ['group-team'], labels: {}, groups: [{ id: 'group-team', name: 'Команда', itemIds: ['calendar', 'messenger', 'tasks'] }], updatedAt: null,
    });
    renderNavigation();
    const group = await screen.findByTestId('navigation-group-group-team');
    const groupedHrefs = () => Array.from(group.querySelectorAll(':scope > ul > li > div > a'), (link) => link.getAttribute('href'));
    expect(groupedHrefs()).toEqual([getTabHref('calendar'), getTabHref('messenger'), getTabHref('tasks')]);
    fireEvent.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const down = await screen.findByRole('button', { name: 'Опустить «Мессенджер»' });
    await waitFor(() => expect(down).toHaveProperty('disabled', false));
    fireEvent.click(down);
    expect(groupedHrefs()).toEqual([getTabHref('calendar'), getTabHref('tasks'), getTabHref('messenger')]);
    expect(visibleSectionChoices().slice(0, 3)).toEqual(['Календарь', 'Журнал задач', 'Мессенджер']);
    expect(down).toHaveProperty('disabled', true);
    await waitFor(() => expect(apiMock.upsertUserSetting).toHaveBeenCalledWith(
      MESSENGER_POSITION_KEY, JSON.stringify({ anchorId: 'tasks', side: 'after' }), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
  });

  it('lets a user hide and restore only available sections', async () => {
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();

    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const reportsCheckbox = screen.getByRole('checkbox', { name: /Отчёты/i });
    await user.click(reportsCheckbox);
    expect(findLinkByHref(getTabHref('reports'))).toBeFalsy();

    await waitFor(() => {
      expect(apiMock.upsertUserSetting).toHaveBeenCalledWith(
        'navigation.sidebar.hidden-items.v1',
        expect.stringContaining('reports'),
      );
    });

    await user.click(reportsCheckbox);
    expect(findLinkByHref(getTabHref('reports'))).toBeTruthy();
  });

  it('saves rapid visibility changes in order even if the first request is slow', async () => {
    let finishFirst!: (value: { key: string; value: string }) => void;
    apiMock.upsertUserSetting.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    apiMock.upsertUserSetting.mockResolvedValueOnce({ key: 'navigation.sidebar.hidden-items.v1', value: '[]' });
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const checkbox = screen.getByRole('checkbox', { name: /Отчёты/i });
    await user.click(checkbox);
    await user.click(checkbox);
    expect(findLinkByHref(getTabHref('reports'))).toBeTruthy();
    expect(apiMock.upsertUserSetting).toHaveBeenCalledTimes(1);
    await act(async () => finishFirst({ key: 'navigation.sidebar.hidden-items.v1', value: '["reports"]' }));
    await waitFor(() => expect(apiMock.upsertUserSetting).toHaveBeenCalledTimes(2));
    expect(apiMock.upsertUserSetting).toHaveBeenLastCalledWith('navigation.sidebar.hidden-items.v1', '[]');
  });

  it('does not replace a newly changed hidden section with a late settings read', async () => {
    let finishRead!: (value: { key: string; value: string }) => void;
    apiMock.getUserSetting.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    await user.click(screen.getByRole('checkbox', { name: /Отчёты/i }));
    await act(async () => finishRead({ key: 'navigation.sidebar.hidden-items.v1', value: '[]' }));
    expect(findLinkByHref(getTabHref('reports'))).toBeUndefined();
  });

  it('restores the last confirmed hidden sections when queued saves fail', async () => {
    let failFirst!: (reason: Error) => void;
    apiMock.upsertUserSetting.mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirst = reject; }));
    apiMock.upsertUserSetting.mockRejectedValueOnce(new Error('failed second save'));
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const checkbox = screen.getByRole('checkbox', { name: /Отчёты/i });
    await user.click(checkbox);
    await user.click(checkbox);
    await act(async () => failFirst(new Error('failed first save')));
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled());
    expect(findLinkByHref(getTabHref('reports'))).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem('pp.sidebar_hidden.1') ?? '[]')).toEqual([]);
  });

  it('does not send queued visibility changes after switching employees', async () => {
    let finishFirst!: (value: { key: string; value: string }) => void;
    apiMock.upsertUserSetting.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    const user = userEvent.setup();
    const view = render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
    await waitForNavigationPermissions();
    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    const checkbox = screen.getByRole('checkbox', { name: /Отчёты/i });
    await user.click(checkbox);
    await user.click(checkbox);
    authState.userId = 2;
    view.rerender(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
    await waitFor(() => expect(findLinkByHref(getTabHref('reports'))).toBeTruthy());
    await act(async () => finishFirst({ key: 'navigation.sidebar.hidden-items.v1', value: '["reports"]' }));
    expect(apiMock.upsertUserSetting).toHaveBeenCalledTimes(1);
    expect(findLinkByHref(getTabHref('reports'))).toBeTruthy();
  });

  it('lets an administrator save the common order and names', async () => {
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();

    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    await user.click(screen.getByRole('button', { name: 'Группы и порядок' }));
    const calendarName = screen.getByRole('textbox', { name: /Название раздела Календарь/i });
    await user.clear(calendarName);
    await user.type(calendarName, 'Расписание');
    const calendarDragHandle = screen.getByRole('button', { name: 'Перетащить Календарь' });
    const notificationsRow = screen.getByRole('button', { name: 'Перетащить Уведомления' }).closest('div');
    fireEvent.pointerDown(calendarDragHandle, { button: 0, buttons: 1 });
    fireEvent.pointerMove(notificationsRow!, { buttons: 1 });
    fireEvent.pointerUp(notificationsRow!, { button: 0, buttons: 0 });
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateNavigationSettings).toHaveBeenCalled());
    const [order, labels, groups] = apiMock.updateNavigationSettings.mock.calls.at(-1)!;
    expect(order[0]).toBe('workspace');
    expect(order[1]).toBe('notifications');
    expect(labels.calendar).toBe('Расписание');
    expect(groups).toEqual([]);
    expect(await screen.findByRole('link', { name: /Расписание/i })).toBeTruthy();
    expect(toastMocks.success).toHaveBeenCalledWith(
      'Порядок групп и разделов сохранён для всех пользователей.',
      'Настройки меню сохранены',
    );
  });

  it('keeps the settings open and shows a toast when saving fails', async () => {
    const user = userEvent.setup();
    apiMock.updateNavigationSettings.mockRejectedValueOnce(new Error('network error'));
    renderNavigation();
    await waitForNavigationPermissions();

    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    await user.click(screen.getByRole('button', { name: 'Группы и порядок' }));
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    const message = 'Не удалось сохранить порядок меню. Повторите попытку.';
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Группы, порядок и названия разделов' })).toBeTruthy();
    expect(toastMocks.error).toHaveBeenCalledWith(message, 'Настройки меню не сохранены');
  });

  it('lets an administrator create, position and fill a menu group', async () => {
    const user = userEvent.setup();
    renderNavigation();
    await waitForNavigationPermissions();

    await user.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    await user.click(screen.getByRole('button', { name: 'Группы и порядок' }));
    await user.click(screen.getByRole('button', { name: 'Создать группу' }));
    const groupName = screen.getByRole('textbox', { name: /Название группы Новая группа/i });
    await user.clear(groupName);
    await user.type(groupName, 'Бухгалтерия');
    const accountsGroupSelect = screen.getByRole('combobox', { name: /Группа раздела Счета/i }) as HTMLSelectElement;
    const groupValue = Array.from(accountsGroupSelect.options).find((option) => option.text === 'Бухгалтерия')?.value;
    expect(groupValue).toBeTruthy();
    await user.selectOptions(accountsGroupSelect, groupValue!);
    await user.selectOptions(screen.getByRole('combobox', { name: /Группа раздела Акты/i }), groupValue!);
    const groupDragHandle = screen.getByRole('button', { name: 'Перетащить группу Бухгалтерия' });
    const calendarRow = screen.getByRole('button', { name: 'Перетащить Календарь' }).closest('div');
    fireEvent.pointerDown(groupDragHandle, { button: 0, buttons: 1 });
    fireEvent.pointerMove(calendarRow!, { buttons: 1 });
    fireEvent.pointerUp(calendarRow!, { button: 0, buttons: 0 });
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateNavigationSettings).toHaveBeenCalled());
    const [order, , groups] = apiMock.updateNavigationSettings.mock.calls.at(-1)!;
    const group = groups.find((candidate) => candidate.name === 'Бухгалтерия');
    expect(group?.itemIds).toEqual(['accounts', 'acts']);
    expect(order[0]).toBe('workspace');
    expect(order[1]).toBe(group?.id);
    expect(order).not.toContain('accounts');
    expect(order).not.toContain('acts');
    expect(await screen.findByRole('button', { name: /Бухгалтерия/i })).toBeTruthy();
  });

  it('shows grouped sections only when they are allowed for the current role', async () => {
    setFreshNonAdminRole('Юрист');
    apiMock.getRolePermissions.mockResolvedValueOnce(createLawyerTemplatePermissions());
    apiMock.getNavigationSettings.mockResolvedValueOnce({
      order: ['group-contacts', 'reports'],
      labels: {},
      groups: [{ id: 'group-contacts', name: 'Работа с клиентами', itemIds: ['contacts'] }],
      updatedAt: null,
    });

    renderNavigation();

    const group = await screen.findByRole('button', { name: /Работа с клиентами/i });
    expect(group).toBeTruthy();
    expect(findLinkByHref(getTabHref('contacts'))).toBeTruthy();
    expect(findLinkByHref(getTabHref('legalEntities'))).toBeFalsy();
    expect(screen.queryByRole('button', { name: 'Группы и порядок' })).toBeNull();
  });

  it.each([[false, true], [true, false], [true, true]])('limits grouped accounting and management for a secretary with invoice access %s and task access %s', async (canViewAccounts, canViewTasks) => {
    setFreshNonAdminRole('Секретарь');
    apiMock.getRolePermissions.mockResolvedValueOnce({
      ...defaultRestrictedRolePermissions,
      calendar: { ...defaultRestrictedRolePermissions.calendar, canView: true },
      tasks: { ...defaultRestrictedRolePermissions.tasks, canView: canViewTasks },
      accounts: { ...defaultRestrictedRolePermissions.accounts, canView: canViewAccounts },
    });
    apiMock.getNavigationSettings.mockResolvedValueOnce({
      order: ['group-accounting', 'group-management'],
      labels: {},
      groups: [
        { id: 'group-accounting', name: 'Бухгалтерия', itemIds: ['accounts', 'tasksWithoutInvoice', 'money', 'payments', 'acts', 'contracts'] },
        { id: 'group-management', name: 'Управление', itemIds: ['users', 'roles', 'audit', 'userActivity', 'settings'] },
      ],
      updatedAt: null,
    });

    renderNavigation();
    await waitForNavigationPermissions();
    expect(apiMock.getRolePermissions).toHaveBeenCalledWith(authState.roleId);
    if (canViewAccounts) await screen.findByRole('button', { name: /Бухгалтерия/i });

    expect(Boolean(screen.queryByRole('button', { name: /Бухгалтерия/i }))).toBe(canViewAccounts);
    expect(Boolean(findLinkByHref(getTabHref('accounts')))).toBe(canViewAccounts);
    expect(Boolean(findLinkByHref(getTabHref('tasks')))).toBe(canViewTasks);
    expect(Boolean(findLinkByHref(getTabHref('tasksWithoutInvoice')))).toBe(canViewAccounts && canViewTasks);
    if (canViewAccounts && canViewTasks) {
      fireEvent.click(screen.getByRole('button', { name: /Бухгалтерия/i }));
      expect(findLinkByHref(getTabHref('tasksWithoutInvoice'))).toBeUndefined();
    }
    for (const tab of ['moneyBank', 'payments', 'acts', 'contracts', 'users', 'roles', 'audit', 'userActivity', 'settings'] as Tab[]) {
      expect(findLinkByHref(getTabHref(tab)), `secretary menu must hide ${tab}`).toBeFalsy();
    }
    expect(screen.queryByRole('button', { name: /Управление/i })).toBeNull();
    expect(apiMock.getPaymentsV2).not.toHaveBeenCalled();
  });

  it('toggles a custom group from its default expanded state', async () => {
    apiMock.getNavigationSettings.mockResolvedValueOnce({
      order: ['group-contacts'], labels: {},
      groups: [{ id: 'group-contacts', name: 'Работа с клиентами', itemIds: ['contacts'] }],
      updatedAt: null,
    });
    render(<Navigation activeTab="calendar" onTabChange={vi.fn()} />);
    const group = await screen.findByRole('button', { name: /Работа с клиентами/i });
    expect(findLinkByHref(getTabHref('contacts'))).toBeTruthy();
    fireEvent.click(group);
    expect(findLinkByHref(getTabHref('contacts'))).toBeFalsy();
    fireEvent.click(group);
    expect(findLinkByHref(getTabHref('contacts'))).toBeTruthy();
  });

  it('shows settings for a non-admin role that can view integrations only', async () => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValueOnce({
      ...defaultRolePermissions,
      integrations: { ...defaultRolePermissions.integrations, canView: true },
    });

    renderNavigation();

    await waitFor(() => {
      expect(findLinkByHref(getTabHref('settings'))).toBeTruthy();
    });
    expect(apiMock.getRolePermissions).toHaveBeenCalledWith(authState.roleId);
    expect(findLinkByHref(getTabHref('roles'))).toBeFalsy();
    expect(findLinkByHref(getTabHref('audit'))).toBeFalsy();
    expect(findLinkByHref(getTabHref('yandexDisk'))).toBeFalsy();
    expect(findLinkByHref(getTabHref('s3Storage'))).toBeFalsy();
  });

  it('shows only safe lawyer template sections in the left menu', async () => {
    setFreshNonAdminRole('Юрист');
    apiMock.getRolePermissions.mockResolvedValueOnce(createLawyerTemplatePermissions());

    renderNavigation();

    await waitForNavigationPermissions();

    const visibleTabs: Tab[] = [
      'workspace',
      'calendar',
      'notifications',
      'tasks',
      'tasksControl',
      'tasksApprovals',
      'tasksCalendar',
      'cases',
      'contacts',
      'contactsClients',
      'settings',
    ];
    const hiddenTabs: Tab[] = [
      'payroll',
      'notes',
      'reports',
      'calculator',
      'legalEntities',
      'clients',
      'contactsLegal',
      'accounts',
      'accountsIncome',
      'accountsExpense',
      'installments',
      'moneyBank',
      'moneyCash',
      'moneyCards',
      'moneyEMoney',
      'moneyTotal',
      'payments',
      'paymentsIncome',
      'paymentsExpense',
      'acts',
      'actsIncome',
      'actsExpense',
      'contracts',
      'dictionaries',
      'roles',
      'audit',
      'users',
      'userActivity',
      'yandexDisk',
      's3Storage',
    ];

    for (const tab of visibleTabs) {
      expect(findLinkByHref(getTabHref(tab)), `lawyer menu should show ${tab}`).toBeTruthy();
    }

    for (const tab of hiddenTabs) {
      expect(findLinkByHref(getTabHref(tab)), `lawyer menu should hide ${tab}`).toBeFalsy();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Ещё разделы' }));
    expect(screen.getByRole('checkbox', { name: /^Контакты/i })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Отчёты/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Группы и порядок' })).toBeNull();

    expect(apiMock.getPaymentsV2).not.toHaveBeenCalled();
  });

  it('keeps every tab either visible in navigation or explicitly whitelisted as hidden', async () => {
    renderNavigation();
    await waitForNavigationPermissions();

    const hiddenTabs = new Set<Tab>(HIDDEN_NAVIGATION_TABS);
    const visibleTabs = ALL_TABS.filter((tab) => !hiddenTabs.has(tab));
    const renderedTabs = ALL_TABS.filter((tab) => Boolean(findLinkByHref(getTabHref(tab))));

    expect(new Set(ALL_TABS).size).toBe(ALL_TABS.length);
    expect(new Set(HIDDEN_NAVIGATION_TABS).size).toBe(HIDDEN_NAVIGATION_TABS.length);
    expect(renderedTabs.sort()).toEqual(visibleTabs.sort());
  });

  it('opens the task calendar submenu inside the single page app', async () => {
    const onTabChange = renderNavigation();
    await waitForNavigationPermissions();
    const link = findLinkByHref(getTabHref('tasksCalendar'));

    expect(link).toBeTruthy();
    fireEvent.click(link!);

    expect(onTabChange).toHaveBeenCalledWith('tasksCalendar');
  });

  it('supports keyboard access for navigation links', async () => {
    const user = userEvent.setup();
    const onTabChange = renderNavigation();
    await waitForNavigationPermissions();
    const clientsLink = screen.getByRole('link', { name: /^Контакты$/i });

    clientsLink.focus();
    expect(document.activeElement).toBe(clientsLink);

    await user.keyboard('{Enter}');

    expect(onTabChange).toHaveBeenCalledWith('contacts');
  });

  it('opens the approvals submenu inside the single page app', async () => {
    const onTabChange = renderNavigation();
    await waitForNavigationPermissions();
    const link = findLinkByHref(getTabHref('tasksApprovals'));

    expect(link).toBeTruthy();
    fireEvent.click(link!);

    expect(onTabChange).toHaveBeenCalledWith('tasksApprovals');
  });

  it('keeps normal left clicks inside the single page app', async () => {
    const onTabChange = renderNavigation();
    await waitForNavigationPermissions();
    const link = screen.getByRole('link', { name: /^Контакты$/i });

    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    link.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(onTabChange).toHaveBeenCalledWith('contacts');
  });

  it('allows browser tab gestures on navigation links', async () => {
    const onTabChange = renderNavigation();
    await waitForNavigationPermissions();
    const link = findLinkByHref(getTabHref('moneyEMoney'));

    expect(link).toBeTruthy();
    link!.removeAttribute('href');

    const ctrlClickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });

    link!.dispatchEvent(ctrlClickEvent);

    expect(ctrlClickEvent.defaultPrevented).toBe(false);
    expect(onTabChange).not.toHaveBeenCalled();

    fireEvent.click(link!, { button: 1 });

    expect(onTabChange).not.toHaveBeenCalled();
  });

  it('shows compact counters on expanded, collapsed, and mobile menu entries', async () => {
    const onTabChange = vi.fn();
    const { rerender } = render(<Navigation activeTab="tasks" onTabChange={onTabChange}
      unreadSummary={{ newTasks: 4, unreadMessages: 1234, newInvoices: 100 }} />);
    expect((await screen.findByTestId('new-tasks-nav-badge')).textContent).toBe('4');
    expect(screen.getByTestId('unread-messages-nav-badge')).toHaveProperty('textContent', '99+');
    expect(screen.getByTestId('new-invoices-nav-badge')).toHaveProperty('textContent', '99+');
    expect(screen.getByRole('button', { name: /Новые счета: 100/u })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Непрочитанные сообщения: 1234/u })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Свернуть меню' }));
    await waitFor(() => expect(screen.getByTestId('unread-messages-nav-badge').className).toContain('absolute'));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle menu' }));
    expect(screen.getByTestId('new-tasks-nav-badge').closest('aside')?.className).toContain('translate-x-0');

    rerender(<Navigation activeTab="tasks" onTabChange={onTabChange} unreadSummary={{ newTasks: 0, unreadMessages: 0 }} />);
    expect(screen.queryByTestId('new-tasks-nav-badge')).toBeNull();
    expect(screen.queryByTestId('unread-messages-nav-badge')).toBeNull();
    expect(screen.queryByTestId('new-invoices-nav-badge')).toBeNull();
  });

  it('opens the counted tasks from the badge and leaves normal navigation on the label for an ordinary role', async () => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValue({ ...defaultRestrictedRolePermissions, tasks: { ...lawyerTaskSection, canCreate: false, canEdit: false } });
    const keyboard = userEvent.setup();
    const onTabChange = vi.fn();
    const onOpenUnreadRecord = vi.fn();
    apiMock.getMenuUnreadRegister.mockResolvedValue({
      items: [{ id: 25, title: 'Новая задача', unreadCount: 1 }], cutoff: 81, nextBefore: null, invoiceMode: null,
    });
    apiMock.getTaskJournalItem.mockResolvedValue(previewTask(25, 'Новая задача', 'Описание для предпросмотра'));
    render(<Navigation activeTab="calendar" onTabChange={onTabChange} onOpenUnreadRecord={onOpenUnreadRecord}
      unreadSummary={{ newTasks: 1, unreadMessages: 0, newInvoices: 2 }} />);
    await keyboard.click(await screen.findByRole('button', { name: /Новые задачи: 1/u }));
    expect(onTabChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Новые задачи' })).toBeTruthy();
    expect(await screen.findByText(/Отметить всё прочитанным.*все страницы этого списка/)).toBeTruthy();
    expect(screen.queryByTestId('new-invoices-nav-badge')).toBeNull();
    const row = await screen.findByRole('button', { name: 'Новая задача', description: 'Не прочитано' });
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(row.className).toContain('bg-slate-200');
    await keyboard.click(row);
    expect(await within(screen.getByRole('region', { name: 'Предпросмотр' })).findByText('Описание для предпросмотра')).toBeTruthy();
    expect(apiMock.getTaskJournalItem).toHaveBeenCalledWith(25, { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(apiMock.markTaskAssignmentRead).not.toHaveBeenCalled();
    expect(onOpenUnreadRecord).not.toHaveBeenCalled();
    await keyboard.click(screen.getByRole('button', { name: 'Открыть карточку' }));
    expect(onOpenUnreadRecord).toHaveBeenCalledWith('tasks', 25, expect.any(Function));
    expect(screen.queryByRole('dialog', { name: 'Новые задачи' })).toBeNull();

    const tasksLink = findLinkByHref(getTabHref('tasks'));
    expect(tasksLink).toBeTruthy();
    await keyboard.click(tasksLink!);
    expect(onTabChange).toHaveBeenCalledWith('tasks');

    await keyboard.click(screen.getByRole('button', { name: /Новые задачи: 1/u }));
    await screen.findByRole('button', { name: 'Новая задача', description: 'Не прочитано' });
    expect(apiMock.readMenuUnreadRegister).not.toHaveBeenCalled();
    apiMock.readMenuUnreadRegister.mockResolvedValue({ updatedCount: 1 });
    apiMock.getMenuUnreadRegister.mockResolvedValueOnce({ items: [], cutoff: 0, nextBefore: null, invoiceMode: null });
    await keyboard.click(screen.getByRole('button', { name: 'Отметить всё прочитанным' }));
    expect(apiMock.readMenuUnreadRegister).toHaveBeenCalledExactlyOnceWith('tasks',
      expect.objectContaining({ cutoff: 81, invoiceMode: null }), expect.any(AbortSignal));
    expect(await screen.findByText('В этом списке больше ничего нет.')).toBeTruthy();
  });

  it('marks only the previewed assignment and refreshes the server count without opening a card', async () => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValue({ ...defaultRestrictedRolePermissions, tasks: { ...lawyerTaskSection, canEdit: false } });
    const onOpen = vi.fn();
    function CountedMenu() {
      const summary = useMenuUnreadSummary(authState.userId, authState.roleId);
      return <Navigation activeTab="calendar" onTabChange={vi.fn()} onOpenUnreadRecord={onOpen} unreadSummary={summary} />;
    }
    const first = { id: 25, title: 'Первая', unreadCount: 1 };
    const second = { id: 24, title: 'Вторая', unreadCount: 2 };
    const page = { cutoff: 81, nextBefore: null, invoiceMode: null };
    apiMock.getMenuUnreadSummary
      .mockResolvedValueOnce({ notifications: 3, newTasks: 2, unreadMessages: 0 })
      .mockResolvedValue({ notifications: 1, newTasks: 1, unreadMessages: 0 });
    apiMock.getMenuUnreadRegister.mockResolvedValueOnce({ ...page, items: [first, second] })
      .mockResolvedValue({ ...page, items: [first] });
    apiMock.getTaskJournalItem.mockImplementation(async (id) => previewTask(id, id === 25 ? first.title : second.title, ''));
    let finish!: (result: { updatedCount: number }) => void;
    apiMock.markTaskAssignmentRead.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<CountedMenu />);
    fireEvent.click(await screen.findByRole('button', { name: /Новые задачи: 2/u }));
    fireEvent.click(await screen.findByRole('button', { name: second.title }));
    const preview = within(screen.getByRole('region', { name: 'Предпросмотр' }));
    await preview.findByRole('heading', { name: second.title });
    fireEvent.click(preview.getByRole('button', { name: 'Прочитано' }));
    expect(apiMock.markTaskAssignmentRead).toHaveBeenCalledExactlyOnceWith(second.id);
    expect(screen.getByRole('button', { name: 'Отметить всё прочитанным' })).toHaveProperty('disabled', true);
    expect(preview.getByRole('button', { name: 'Открыть карточку' })).toHaveProperty('disabled', true);
    await act(async () => finish({ updatedCount: 2 }));
    await screen.findByRole('button', { name: /Новые задачи: 1/u });
    expect((await screen.findByRole('button', { name: first.title })).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: second.title })).toBeNull();
    expect(apiMock.readMenuUnreadRegister).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('keeps the selected task on a failed read and reconciles an already read assignment on retry', async () => {
    apiMock.getMenuUnreadRegister.mockResolvedValueOnce({
      items: [{ id: 19, title: 'Проверка', unreadCount: 1 }], cutoff: 41, nextBefore: null, invoiceMode: null,
    }).mockResolvedValue({ items: [], cutoff: 0, nextBefore: null, invoiceMode: null });
    apiMock.getTaskJournalItem.mockResolvedValue(previewTask(19, 'Проверка', ''));
    apiMock.markTaskAssignmentRead.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ updatedCount: 0 });
    render(<Navigation activeTab="calendar" onTabChange={vi.fn()} unreadSummary={{ newTasks: 1, unreadMessages: 0 }} />);
    fireEvent.click(await screen.findByRole('button', { name: /Новые задачи: 1/u }));
    fireEvent.click(await screen.findByRole('button', { name: 'Прочитано' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось отметить задачу прочитанной');
    expect(apiMock.getMenuUnreadRegister).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Проверка' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Прочитано' }));
    await screen.findByText('В этом списке больше ничего нет.');
    expect(apiMock.markTaskAssignmentRead.mock.calls).toEqual([[19], [19]]);
    expect(apiMock.readMenuUnreadRegister).not.toHaveBeenCalled();
  });

  it.each(['unreadCreation', 'unopened'] as const)('explains %s and marks the same invoice snapshot across pages', async (invoiceMode) => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValue({ ...defaultRestrictedRolePermissions, accounts: { ...lawyerWorkSection, canCreate: false, canEdit: false } });
    const keyboard = userEvent.setup();
    const viewed = invoiceMode === 'unopened';
    const rowStatus = viewed ? 'Не просмотрен' : 'Не прочитано';
    const action = viewed ? 'Отметить всё просмотренным' : 'Отметить всё прочитанным';
    const snapshot = { cutoff: 80, invoiceMode, invoiceCreatedThrough: viewed ? '2026-12-04T02:00:00.1234567+00:00' : undefined };
    apiMock.getMenuUnreadRegister
      .mockResolvedValueOnce({ ...snapshot, nextBefore: 8, items: [{ id: 8, title: '103', unreadCount: 1 }] })
      .mockResolvedValueOnce({ ...snapshot, nextBefore: null, items: [{ id: 7, title: '102', unreadCount: 1 }] })
      .mockResolvedValueOnce({ ...snapshot, nextBefore: null, items: [] });
    apiMock.getInvoice.mockImplementation(async (id) => previewInvoice(id, id === 8 ? '103' : '102', 'ООО Контрагент'));
    apiMock.readMenuUnreadRegister.mockResolvedValue({ updatedCount: 2 });
    render(<Navigation activeTab="accounts" onTabChange={vi.fn()}
      unreadSummary={{ newTasks: 0, unreadMessages: 0, newInvoices: 2 }} />);
    await keyboard.click(await screen.findByRole('button', { name: /Новые счета: 2/u }));
    expect(await screen.findByRole('button', { name: 'Счёт №103', description: rowStatus })).toBeTruthy();
    await screen.findByRole('button', { name: 'Открыть карточку' });
    expect(screen.queryByRole('button', { name: 'Прочитано' })).toBeNull();
    expect(screen.getByText(viewed ? /Откройте карточку/ : /прочтения последнего уведомления о его создании/)).toBeTruthy();
    expect(screen.getByText(`Кнопка «${action}» действует на все страницы этого списка.`)).toBeTruthy();
    expect(apiMock.readMenuUnreadRegister).not.toHaveBeenCalled();
    await keyboard.click(screen.getByRole('button', { name: 'Дальше' }));
    expect(await screen.findByRole('button', { name: 'Счёт №102', description: rowStatus })).toBeTruthy();
    expect(apiMock.getMenuUnreadRegister).toHaveBeenLastCalledWith('invoices', { ...snapshot, before: 8 }, expect.any(AbortSignal));
    await keyboard.click(screen.getByRole('button', { name: action }));
    expect(apiMock.readMenuUnreadRegister).toHaveBeenCalledWith('invoices', expect.objectContaining(snapshot), expect.any(AbortSignal));
    expect(await screen.findByText(viewed ? 'Счета отмечены просмотренными.' : 'Список отмечен прочитанным.')).toBeTruthy();
    expect(await screen.findByText('В этом списке больше ничего нет.')).toBeTruthy();
  });

  it('reopens the same invoice page from a full card and refreshes after a late view acknowledgement', async () => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValue({ ...defaultRestrictedRolePermissions, accounts: lawyerWorkSection });
    const keyboard = userEvent.setup();
    const openRecord = vi.fn<NonNullable<ComponentProps<typeof Navigation>['onOpenUnreadRecord']>>();
    const snapshot = { cutoff: 80, invoiceMode: 'unopened' as const, invoiceCreatedThrough: '2026-12-06T09:00:00Z' };
    const firstPage = { ...snapshot, nextBefore: 8, items: [{ id: 8, title: '103', unreadCount: 1 }] };
    const secondPage = { ...snapshot, nextBefore: null, items: [{ id: 7, title: '102', unreadCount: 1 }] };
    apiMock.getMenuUnreadRegister
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage)
      .mockResolvedValueOnce(secondPage)
      .mockResolvedValueOnce({ ...secondPage, items: [{ id: 6, title: '101', unreadCount: 1 }] });
    apiMock.getInvoice.mockImplementation(async (id) => previewInvoice(id, String(95 + id), 'Контрагент ' + id));
    render(<Navigation activeTab="calendar" onTabChange={vi.fn()} onOpenUnreadRecord={openRecord}
      unreadSummary={{ newTasks: 0, unreadMessages: 0, newInvoices: 2 }} />);

    await keyboard.click(await screen.findByRole('button', { name: /Новые счета: 2/u }));
    await keyboard.click(await screen.findByRole('button', { name: 'Дальше' }));
    expect(await screen.findByText('Контрагент 7')).toBeTruthy();
    expect(apiMock.getInvoice).toHaveBeenLastCalledWith(7, { signal: expect.any(AbortSignal) });
    expect(apiMock.markInvoiceViewed).not.toHaveBeenCalled();
    expect(apiMock.readMenuUnreadRegister).not.toHaveBeenCalled();
    screen.getByRole('list', { name: 'Новые счета' }).scrollTop = 25;
    await keyboard.click(screen.getByRole('button', { name: 'Открыть карточку' }));
    expect(openRecord).toHaveBeenCalledWith('invoices', 7, expect.any(Function));
    expect(screen.queryByRole('dialog')).toBeNull();

    const reopen = openRecord.mock.calls[0][2];
    act(() => { expect(reopen?.()).toBe(true); });
    expect(await screen.findByText('Контрагент 7')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Назад' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Новые счета' }).scrollTop).toBe(25);
    expect(apiMock.getMenuUnreadRegister).toHaveBeenLastCalledWith('invoices', { ...snapshot, before: 8 }, expect.any(AbortSignal));

    act(() => emitUserNotificationsChanged({ source: 'system', reason: 'invoice-viewed' }));
    expect(await screen.findByText('Контрагент 6')).toBeTruthy();
    expect(screen.queryByText('Контрагент 7')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Счёт №102' })).toBeNull();
    expect(apiMock.getMenuUnreadRegister).toHaveBeenLastCalledWith('invoices', { ...snapshot, before: 8 }, expect.any(AbortSignal));

    await keyboard.click(screen.getByRole('button', { name: 'Открыть карточку' }));
    const reopenAfterRoleChange = openRecord.mock.calls[1][2];
    apiMock.getRolePermissions.mockResolvedValue(defaultRestrictedRolePermissions);
    await act(async () => { await refreshRolePermissions(authState.roleId); });
    act(() => { expect(reopenAfterRoleChange?.()).toBe(false); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('discards stale task previews across selection and a permission refresh without realtime', async () => {
    setFreshNonAdminRole('lawyer');
    apiMock.getRolePermissions.mockResolvedValue({ ...defaultRestrictedRolePermissions, tasks: lawyerTaskSection });
    const keyboard = userEvent.setup();
    let resolveFirst!: (task: TaskJournalItem) => void;
    let resolveSecond!: (task: TaskJournalItem) => void;
    apiMock.getTaskJournalItem
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    apiMock.getMenuUnreadRegister.mockResolvedValue({
      cutoff: 81, nextBefore: null, invoiceMode: null,
      items: [{ id: 25, title: 'Первая', unreadCount: 1 }, { id: 24, title: 'Вторая', unreadCount: 1 }],
    });
    render(<Navigation activeTab="calendar" onTabChange={vi.fn()}
      unreadSummary={{ newTasks: 2, unreadMessages: 0 }} />);
    await keyboard.click(await screen.findByRole('button', { name: /Новые задачи: 2/u }));
    await waitFor(() => expect(apiMock.getTaskJournalItem).toHaveBeenCalledTimes(1));
    const firstSignal = apiMock.getTaskJournalItem.mock.calls[0][1]?.signal;
    const row = screen.getByRole('button', { name: 'Вторая' });
    await keyboard.click(row);
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => resolveFirst(previewTask(25, 'Первая', 'Запоздалое описание')));
    expect(screen.queryByText('Запоздалое описание')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Открыть карточку' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Прочитано' })).toBeNull();

    const secondSignal = apiMock.getTaskJournalItem.mock.calls[1][1]?.signal;
    apiMock.getRolePermissions.mockResolvedValue(defaultRestrictedRolePermissions);
    await act(async () => { await refreshRolePermissions(authState.roleId); });
    expect(secondSignal?.aborted).toBe(true);
    await act(async () => resolveSecond(previewTask(24, 'Вторая', 'Больше нет доступа')));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Больше нет доступа')).toBeNull();
  });

  it('keeps chat rows as direct links without fetching a record preview', async () => {
    const keyboard = userEvent.setup();
    const openRecord = vi.fn();
    apiMock.getMenuUnreadRegister.mockResolvedValue({
      cutoff: 81, nextBefore: null, invoiceMode: null,
      items: [{ id: 12, title: 'Рабочий чат', unreadCount: 2 }],
    });
    render(<Navigation activeTab="calendar" onTabChange={vi.fn()} onOpenUnreadRecord={openRecord}
      unreadSummary={{ newTasks: 0, unreadMessages: 2 }} />);
    await keyboard.click(await screen.findByRole('button', { name: /Непрочитанные сообщения: 2/u }));
    await keyboard.click(await screen.findByRole('button', { name: 'Рабочий чат' }));
    expect(openRecord).toHaveBeenCalledExactlyOnceWith('messages', 12);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(apiMock.getTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.getInvoice).not.toHaveBeenCalled();
  });

  it('shows a payments badge for advance payments that require a decision', async () => {
    apiMock.getPaymentsV2.mockResolvedValueOnce({
      items: [],
      total: 5,
      page: 1,
      pageSize: 1,
      summary: {
        income: 0,
        expense: 0,
        balance: 0,
        incomeCount: 0,
        expenseCount: 0,
        total: 5,
      },
    });

    const onTabChange = renderNavigation();

    await waitFor(() => {
      expect(apiMock.getPaymentsV2).toHaveBeenCalledWith({
        advanceReviewStatus: 'RequiresDecision',
        page: 1,
        pageSize: 1,
        sortBy: 'createdAt',
        sortDir: 'desc',
      });
    });
    expect((await screen.findByTestId('advance-review-nav-badge')).textContent).toBe('5');

    const paymentsLink = findLinkByHref(getTabHref('payments'));
    expect(paymentsLink).toBeTruthy();
    fireEvent.click(paymentsLink!);

    expect(window.sessionStorage.getItem(PAYMENT_ADVANCE_REVIEW_FILTER_INTENT_KEY)).toBe('RequiresDecision');
    expect(onTabChange).toHaveBeenCalledWith('payments');
  });

  it('refreshes the payments badge after an advance review decision', async () => {
    apiMock.getPaymentsV2
      .mockResolvedValueOnce({
        items: [], total: 1, page: 1, pageSize: 1,
        summary: { income: 0, expense: 0, balance: 0, incomeCount: 0, expenseCount: 0, total: 1 },
      })
      .mockResolvedValueOnce({
        items: [], total: 0, page: 1, pageSize: 1,
        summary: { income: 0, expense: 0, balance: 0, incomeCount: 0, expenseCount: 0, total: 0 },
      });

    renderNavigation();
    expect((await screen.findByTestId('advance-review-nav-badge')).textContent).toBe('1');

    window.dispatchEvent(new Event(PAYMENT_ADVANCE_REVIEW_CHANGED_EVENT));

    await waitFor(() => {
      expect(screen.queryByTestId('advance-review-nav-badge')).toBeNull();
    });
    expect(apiMock.getPaymentsV2).toHaveBeenCalledTimes(2);
  });
});
