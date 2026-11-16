import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { defaultRestrictedRolePermissions } from '../../types/permissions';
import { getRolePermissions, hasConfirmedRolePermissions, refreshRolePermissions, refreshRolePermissionsAfterSignal, resetRolePermissions, setRolePermissions } from '../../services/permissionsService';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { ApiHttpFailure, apiService } from '../../services/api';
import { canAccessTab } from '../../appRouting';
import { RolePermissionsModal } from './RolePermissionsModal';
import type { Role } from './types';

const savedVersion = '"' + 'A'.repeat(64) + '"';

vi.mock('../../services/permissionsService', () => ({
  getRolePermissionsVersion: vi.fn(() => savedVersion),
  getRolePermissions: vi.fn(() => structuredClone(defaultRestrictedRolePermissions)),
  hasConfirmedRolePermissions: vi.fn(() => true),
  refreshRolePermissions: vi.fn().mockResolvedValue(undefined),
  refreshRolePermissionsAfterSignal: vi.fn().mockResolvedValue(undefined),
  resetRolePermissions: vi.fn(),
  setRolePermissions: vi.fn(),
  subscribeOnPermissionsChange: (listener: (roleId?: number) => void) => {
    const handle = (event: Event) => listener((event as CustomEvent<number>).detail);
    window.addEventListener('test:role-permissions', handle);
    return () => window.removeEventListener('test:role-permissions', handle);
  },
}));
vi.mock('../../services/api', () => ({
  ApiHttpFailure: class extends Error {
    constructor(public readonly status: number, message: string) { super(message); }
  },
  apiService: {
    getRoleCalendarVisibleUserOptions: vi.fn().mockResolvedValue([]),
    getNavigationSettings: vi.fn().mockResolvedValue({ order: ['group-accounting', 'accountingOverview', 'clients', 'contacts'], labels: {
      accountingOverview: 'Финансовый обзор',
    }, groups: [
      { id: 'group-accounting', name: 'Бухгалтерия', itemIds: ['accounts', 'acts', 'contracts', 'money', 'payments'] },
      { id: 'management', name: 'Управление', itemIds: ['users', 'roles', 'dictionaries', 'settings'] },
      { id: 'payments-plan', name: 'План платежей', itemIds: ['installments'] },
      { id: 'unsupported', name: 'Рабочая', itemIds: ['workspace'] },
    ] }),
  },
}));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRolePermissions).mockImplementation(() => structuredClone(defaultRestrictedRolePermissions));
  vi.mocked(hasConfirmedRolePermissions).mockReturnValue(true);
  vi.mocked(setRolePermissions).mockImplementation(async (_roleId, permissions) => {
    vi.mocked(getRolePermissions).mockReturnValue(permissions);
    return true;
  });
});

it('keeps role edits during refresh and requires review before replacing a different saved version', async () => {
  const user = userEvent.setup();
  const role = { id: 80, name: 'Секретарь' } as Role;
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  baseline.accounts.canView = true;
  baseline.calendar.visibleUserIds = [1, 2];
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  let finishRefresh!: (permissions: typeof baseline) => void;
  vi.mocked(refreshRolePermissionsAfterSignal).mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }));
  render(<RolePermissionsModal role={role} canEdit onClose={() => {}} />);
  const accounting = await screen.findByRole('button', { name: 'Закрыть «Бухгалтерия»' });
  await user.click(accounting);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const accountsSection = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const view = accountsSection.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  const save = screen.getByRole('button', { name: 'Сохранить права' });
  expect(view).toHaveProperty('checked', false);

  act(() => window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: 80 })));
  expect(view).toHaveProperty('checked', false);
  expect(save).toHaveProperty('disabled', false);
  const realtime = new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', reason: 'role-permissions-changed' } });
  act(() => window.dispatchEvent(realtime));
  expect(refreshRolePermissionsAfterSignal).toHaveBeenCalledExactlyOnceWith(80, realtime);
  expect(save).toHaveProperty('disabled', true);

  const latest = structuredClone(baseline);
  latest.payments.canView = true;
  latest.calendar.visibleUserIds = [2, 1];
  vi.mocked(getRolePermissions).mockReturnValue(latest);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: 80 }));
    finishRefresh(latest);
  });
  expect(screen.getByRole('alert').textContent).toContain('Сохранённые права роли изменились');
  const changes = within(screen.getByRole('table'));
  expect(within(changes.getByRole('row', { name: /^Счета / })).getAllByRole('cell').map(cell => cell.textContent))
    .toEqual(['Без изменений', 'Просмотр (запрещено)']);
  expect(within(changes.getByRole('row', { name: /^Платежи / })).getAllByRole('cell').map(cell => cell.textContent))
    .toEqual(['Просмотр (разрешено)', 'Без изменений']);
  expect(changes.queryByRole('rowheader', { name: 'Календарь' })).toBeNull();
  expect(view).toHaveProperty('checked', false);
  expect(save).toHaveProperty('disabled', true);
  expect(setRolePermissions).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Заменить черновик актуальными правами' }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(view).toHaveProperty('checked', true);
  await user.click(view);
  await user.click(save);
  expect(setRolePermissions).toHaveBeenCalledExactlyOnceWith(80, expect.objectContaining({
    accounts: expect.objectContaining({ canView: false }),
    payments: expect.objectContaining({ canView: true }),
  }), savedVersion);
});

it('checks the saved rights again on submit even when no notification arrived', async () => {
  const user = userEvent.setup();
  const role = { id: 82, name: 'Секретарь' } as Role;
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  render(<RolePermissionsModal role={role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const account = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const view = account.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(view);

  const latest = structuredClone(baseline);
  latest.payments.canView = true;
  vi.mocked(refreshRolePermissions).mockImplementationOnce(async () => {
    vi.mocked(getRolePermissions).mockReturnValue(latest);
  });
  await user.click(screen.getByRole('button', { name: 'Сохранить права' }));
  expect(await screen.findByText(/Сохранённые права роли изменились/)).toBeTruthy();
  expect(view).toHaveProperty('checked', true);
  expect(setRolePermissions).not.toHaveBeenCalled();
});

it('refreshes the current rights and keeps edits when the server rejects the version during save', async () => {
  const user = userEvent.setup();
  const role = { id: 82, name: 'Секретарь' } as Role;
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  const onClose = vi.fn();
  render(<RolePermissionsModal role={role} canEdit onClose={onClose} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const account = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const view = account.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(view);

  const latest = structuredClone(baseline);
  latest.accounts.canEdit = true;
  latest.calendar.viewScope = 'specific';
  latest.calendar.visibleUserIds = [42];
  latest.tasks.canCompleteOthers = true;
  vi.mocked(setRolePermissions).mockImplementationOnce(async () => {
    vi.mocked(getRolePermissions).mockReturnValue(latest);
    throw new ApiHttpFailure(412, 'Конфликт');
  });
  vi.mocked(refreshRolePermissions).mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
    window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: role.id }));
  });
  const save = screen.getByRole('button', { name: 'Сохранить права' });
  await user.click(save);

  expect(await screen.findByText(/Сохранённые права роли изменились/)).toBeTruthy();
  const changes = within(screen.getByRole('table'));
  expect(within(changes.getByRole('row', { name: /^Счета / })).getAllByRole('cell').map(cell => cell.textContent))
    .toEqual(['Редактирование (разрешено)', 'Просмотр (разрешено)']);
  expect(changes.getByText('Область видимости (Конкретные сотрудники)')).toBeTruthy();
  expect(changes.getByText('Добавлены календари (сотрудник №42)')).toBeTruthy();
  expect(changes.getByText('Завершение чужих задач (разрешено)')).toBeTruthy();
  expect(view).toHaveProperty('checked', true);
  expect(save).toHaveProperty('disabled', true);
  expect(refreshRolePermissions).toHaveBeenCalledTimes(2);
  expect(setRolePermissions).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it.each(['unconfirmed', 'different-rights'] as const)('keeps the proposed role rights visible after a save that needs review (%s)', async mode => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const role = { id: 82, name: 'Секретарь' } as Role;
  render(<RolePermissionsModal role={role} canEdit onClose={onClose} onSaved={onSaved} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const account = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const view = account.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(view);
  vi.mocked(setRolePermissions).mockImplementationOnce(async () => {
    if (mode === 'unconfirmed') return false;
    const actual = structuredClone(defaultRestrictedRolePermissions);
    actual.acts.canView = true;
    vi.mocked(getRolePermissions).mockReturnValue(actual);
    return true;
  });
  await user.click(screen.getByRole('button', { name: 'Сохранить права' }));
  expect(await screen.findByText(mode === 'unconfirmed'
    ? /Сервер принял изменения/ : /сервер вернул другой набор прав/)).toBeTruthy();
  expect(view).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: 'Сохранить права' })).toHaveProperty('disabled', true);
  expect(setRolePermissions).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

it('does not save if the dialog closes while its last read is pending', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  let finishRead!: () => void;
  vi.mocked(refreshRolePermissions).mockReturnValueOnce(new Promise<void>(resolve => { finishRead = resolve; }));
  render(<RolePermissionsModal role={{ id: 81, name: 'Секретарь' } as Role} canEdit onClose={onClose} />);

  await user.click(screen.getByRole('button', { name: 'Сохранить права' }));
  expect(refreshRolePermissions).toHaveBeenCalledExactlyOnceWith(81);
  await user.click(screen.getAllByRole('button', { name: 'Закрыть' })[0]);
  await act(async () => finishRead());

  expect(onClose).toHaveBeenCalledOnce();
  expect(setRolePermissions).not.toHaveBeenCalled();
});

it('keeps the role draft out of the save path while the saved rights are unconfirmed', async () => {
  const user = userEvent.setup();
  render(<RolePermissionsModal role={{ id: 81, name: 'Секретарь' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const account = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const view = account.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(view);
  vi.mocked(hasConfirmedRolePermissions).mockReturnValue(false);
  act(() => window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: 81 })));
  expect(view).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: 'Сохранить права' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Проверить права ещё раз' })).toBeTruthy();
  vi.mocked(hasConfirmedRolePermissions).mockReturnValue(true);
  act(() => window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: 81 })));
  expect(view).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: 'Сохранить права' })).toHaveProperty('disabled', false);
});

it('revokes the real permissions of a navigation group without changing other sections', async () => {
  const user = userEvent.setup();
  render(<RolePermissionsModal role={{ id: 80, name: 'Секретарь' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Клиенты и документы/ }));
  const contract = screen.getByRole('heading', { name: 'Договоры' }).closest('section')!;
  const client = screen.getByRole('heading', { name: 'Клиенты' }).closest('section')!;
  await user.click(within(contract).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  await user.click(within(client).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const accounts = screen.getByRole('heading', { name: 'Счета' }).closest('section')!;
  await user.click(within(accounts).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  const reviewToggle = screen.getByText(/^Какие разделы открыты для роли/);
  await user.click(reviewToggle);
  const review = within(reviewToggle.parentElement!);
  expect(review.getByRole('button', { name: 'Договоры' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /Основные разделы/ }));
  await user.click(review.getByRole('button', { name: 'Договоры' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Договоры' }));
  const groupButton = await screen.findByRole('button', { name: 'Закрыть «Бухгалтерия»' });
  expect(within(groupButton.parentElement!).getByText(/пропадут пункты.*План платежей/)).toBeTruthy();
  expect(within(groupButton.parentElement!).getByText('Также пропадут отдельные пункты меню: «Финансовый обзор».')).toBeTruthy();
  await user.click(groupButton);
  expect(review.queryByRole('button', { name: 'Договоры' })).toBeNull();
  expect(review.getByRole('button', { name: 'Клиенты' })).toBeTruthy();
  expect(within(groupButton.parentElement!).getByRole('status').textContent).toContain('Права разделов сняты в форме');
  expect(within(groupButton.parentElement!).queryByText(/пропадут пункты/)).toBeNull();
  expect(within(groupButton.parentElement!).queryByText(/пропадут отдельные пункты/)).toBeNull();
  expect((screen.getByRole('button', { name: 'Закрыть «Рабочая»' }) as HTMLButtonElement).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenLastCalledWith(80, expect.objectContaining({
    contracts: expect.objectContaining({ canView: false, canEdit: false }),
    accounts: expect.objectContaining({ canView: false }),
    clients: expect.objectContaining({ canView: true }),
  }), savedVersion));
});

it('removes only payment access for a secretary while keeping invoices and acts available', async () => {
  const user = userEvent.setup();
  render(<RolePermissionsModal role={{ id: 88, name: 'Секретарь' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const invoices = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const acts = within(screen.getByRole('heading', { name: 'Акты' }).closest('section')!);
  const payments = within(screen.getByRole('heading', { name: 'Платежи' }).closest('section')!);
  await user.click(invoices.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  await user.click(acts.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  await user.click(payments.getByRole('button', { name: 'Принять всё' }));
  await user.click(payments.getByRole('button', { name: 'Закрыть платежи и деньги' }));
  expect(invoices.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ })).toHaveProperty('checked', true);
  expect(acts.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ })).toHaveProperty('checked', true);
  expect(payments.getAllByRole('checkbox').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  expect(setRolePermissions).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenCalledOnce());
  const [roleId, saved] = vi.mocked(setRolePermissions).mock.calls[0];
  expect(roleId).toBe(88);
  expect(canAccessTab('accountsIncome', saved)).toBe(true);
  expect(canAccessTab('accountsExpense', saved)).toBe(true);
  expect(canAccessTab('actDetail', saved)).toBe(true);
  expect(canAccessTab('accountingOverview', saved)).toBe(true);
  expect(canAccessTab('paymentsIncome', saved)).toBe(false);
  expect(canAccessTab('paymentsExpense', saved)).toBe(false);
  expect(canAccessTab('moneyBank', saved)).toBe(false);
});

it('preserves the draft and checks saved financial rights after the write response is lost', async () => {
  const user = userEvent.setup();
  const role = { id: 88, name: 'Секретарь' } as Role;
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  baseline.accounts.canView = true;
  baseline.acts.canView = true;
  baseline.payments.canView = true;
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  vi.mocked(setRolePermissions).mockImplementationOnce(async (_id, permissions) => {
    vi.mocked(hasConfirmedRolePermissions).mockReturnValue(false);
    vi.mocked(refreshRolePermissions).mockImplementationOnce(async () => {
      vi.mocked(getRolePermissions).mockReturnValue(permissions);
      vi.mocked(hasConfirmedRolePermissions).mockReturnValue(true);
      window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: role.id }));
    });
    throw new TypeError('Failed to fetch');
  });

  render(<RolePermissionsModal role={role} canEdit onSaved={onSaved} onClose={onClose} />);
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const viewPermission = (name: string) => within(screen.getByRole('heading', { name }).closest('section')!)
    .getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(within(screen.getByRole('heading', { name: 'Платежи' }).closest('section')!)
    .getByRole('button', { name: 'Закрыть платежи и деньги' }));
  const save = screen.getByRole('button', { name: 'Сохранить права' });
  await user.click(save);
  expect(await screen.findByText('Пока не удалось подтвердить сохранённые права роли.')).toBeTruthy();
  expect(save).toHaveProperty('disabled', true);
  expect(viewPermission('Счета')).toHaveProperty('checked', true);
  expect(viewPermission('Акты')).toHaveProperty('checked', true);
  expect(viewPermission('Платежи')).toHaveProperty('checked', false);
  await user.click(screen.getByRole('button', { name: 'Проверить права ещё раз' }));
  expect(screen.queryByText('Пока не удалось подтвердить сохранённые права роли.')).toBeNull();
  expect(setRolePermissions).toHaveBeenCalledTimes(1);
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(save).toHaveProperty('disabled', false);
});

it.each([false, true])('reports a reset only after reading the saved rights (confirmed: %s)', async confirmed => {
  const role = { id: 88, name: 'Секретарь' } as Role;
  const close = vi.fn();
  const onSaved = vi.fn();
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  baseline.accounts.canView = true;
  baseline.acts.canView = true;
  const standard = structuredClone(baseline);
  standard.payments.canView = true;
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  vi.mocked(resetRolePermissions).mockResolvedValueOnce(undefined);
  vi.mocked(refreshRolePermissions).mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
    vi.mocked(hasConfirmedRolePermissions).mockReturnValue(confirmed);
    if (confirmed) vi.mocked(getRolePermissions).mockReturnValue(standard);
  });
  render(<RolePermissionsModal role={role} canEdit onClose={close} onSaved={onSaved} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Финансовый контур/ }));
  const invoices = within(screen.getByRole('heading', { name: 'Счета' }).closest('section')!);
  const invoiceView = invoices.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(invoiceView);
  expect(invoiceView).toHaveProperty('checked', false);
  const reset = screen.getByRole('button', { name: 'Сбросить к стандарту' });
  await user.click(reset);
  await waitFor(() => expect(resetRolePermissions).toHaveBeenCalledExactlyOnceWith(88, savedVersion));

  if (confirmed) {
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(invoiceView).toHaveProperty('checked', true);
  } else {
    const retry = await screen.findByRole('button', { name: 'Проверить права ещё раз' });
    expect(reset).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Сохранить права' })).toHaveProperty('disabled', true);
    expect(invoiceView).toHaveProperty('checked', false);
    expect(onSaved).not.toHaveBeenCalled();

    vi.mocked(refreshRolePermissions).mockImplementationOnce(async () => {
      vi.mocked(hasConfirmedRolePermissions).mockReturnValue(true);
      vi.mocked(getRolePermissions).mockReturnValue(standard);
      window.dispatchEvent(new CustomEvent('test:role-permissions', { detail: role.id }));
    });
    await user.click(retry);
    expect(await screen.findByText(/Сохранённые права роли изменились/)).toBeTruthy();
    expect(invoiceView).toHaveProperty('checked', false);
    expect(resetRolePermissions).toHaveBeenCalledOnce();
    expect(setRolePermissions).not.toHaveBeenCalled();
  }
  expect(close).not.toHaveBeenCalled();
});

it('does not allow group permission changes for a protected role', async () => {
  render(<RolePermissionsModal role={{ id: 1, name: 'Администратор', isSystemRole: true } as Role} canEdit onClose={() => {}} />);
  const button = await screen.findByRole('button', { name: 'Закрыть «Управление»' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});

it('keeps the form open and the proposed group changes when saving fails', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  vi.mocked(setRolePermissions).mockRejectedValueOnce(new Error('Нет связи'));
  render(<RolePermissionsModal role={{ id: 85, name: 'Секретарь' } as Role} canEdit onClose={onClose} />);
  await user.click(screen.getByRole('button', { name: /Клиенты и документы/ }));
  const contract = screen.getByRole('heading', { name: 'Договоры' }).closest('section')!;
  await user.click(within(contract).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  const groupButton = await screen.findByRole('button', { name: 'Закрыть «Бухгалтерия»' });
  await user.click(groupButton);
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  expect(await screen.findByText('Нет связи')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(within(groupButton.parentElement!).getByRole('status')).toBeTruthy();
  expect((within(contract).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }) as HTMLInputElement).checked).toBe(false);
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it('does not offer group actions if the navigation settings cannot be loaded', async () => {
  vi.mocked(apiService.getNavigationSettings).mockRejectedValueOnce(new Error('Нет связи'));
  render(<RolePermissionsModal role={{ id: 86, name: 'Секретарь' } as Role} canEdit onClose={() => {}} />);
  expect(await screen.findByText(/Не удалось загрузить группы меню/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Закрыть «Бухгалтерия»' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Календарь' })).toBeTruthy();
});

it('shows a changed menu before closing its new set of sections and retains other edits', async () => {
  const user = userEvent.setup();
  const initial = {
    order: ['group-accounting', 'accountingOverview', 'payments'], labels: {}, updatedAt: null,
    groups: [{ id: 'group-accounting', name: 'Бухгалтерия', itemIds: ['accounts'] }],
  };
  const latest = {
    ...initial,
    order: ['group-accounting', 'accountingOverview', 'accounts'],
    groups: [{ ...initial.groups[0], itemIds: ['payments'] }],
  };
  vi.mocked(apiService.getNavigationSettings)
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(latest)
    .mockRejectedValueOnce(new Error('Нет связи'))
    .mockResolvedValueOnce(latest);
  const baseline = structuredClone(defaultRestrictedRolePermissions);
  baseline.accounts.canView = true;
  baseline.payments.canView = true;
  vi.mocked(getRolePermissions).mockReturnValue(baseline);
  render(<RolePermissionsModal role={{ id: 87, name: 'Секретарь' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Клиенты и документы/ }));
  const clients = within(screen.getByRole('heading', { name: 'Клиенты' }).closest('section')!);
  await user.click(clients.getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  const button = await screen.findByRole('button', { name: 'Закрыть «Бухгалтерия»' });
  await user.click(button);
  expect(await screen.findByText(/Состав меню изменился/)).toBeTruthy();
  expect(within(button.parentElement!).getByText('Платежи')).toBeTruthy();
  expect(within(button.parentElement!).queryByRole('status')).toBeNull();
  await user.click(button);
  expect(await screen.findByText(/Не удалось проверить состав меню/)).toBeTruthy();
  expect(within(button.parentElement!).queryByRole('status')).toBeNull();
  await user.click(button);
  expect(await within(button.parentElement!).findByText('Права разделов сняты в форме')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Сохранить права' }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenCalledOnce());
  const [, saved] = vi.mocked(setRolePermissions).mock.calls[0];
  expect(saved.accounts.canView).toBe(true);
  expect(saved.payments.canView).toBe(false);
  expect(saved.clients.canView).toBe(true);
});

it('saves company profile view and edit separately without granting financial access', async () => {
  const user = userEvent.setup();
  render(<RolePermissionsModal role={{ id: 82, name: 'Сотрудник' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Администрирование прав/ }));
  const section = screen.getByRole('heading', { name: 'Профиль компании' }).closest('section')!;
  expect(within(section).getAllByRole('checkbox')).toHaveLength(2);
  await user.click(within(section).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ }));
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenLastCalledWith(82, expect.objectContaining({ companyProfile: expect.objectContaining({ canView: true, canEdit: false }), accounts: expect.objectContaining({ canView: false }), acts: expect.objectContaining({ canView: false }) }), savedVersion));
  await user.click(within(section).getByRole('checkbox', { name: /^Редактирование(?:\s|$)/ }));
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenLastCalledWith(82, expect.objectContaining({ companyProfile: expect.objectContaining({ canView: true, canEdit: true }) }), savedVersion));
});

it('saves the separate request analytics grant and clears it when viewing is revoked', async () => {
  const user = userEvent.setup();
  render(<RolePermissionsModal role={{ id: 81, name: 'Менеджер' } as Role} canEdit onClose={() => {}} />);
  await user.click(screen.getByRole('button', { name: /Клиенты и документы/ }));
  const section = screen.getByRole('heading', { name: 'Заявки' }).closest('section')!;
  const analytics = within(section).getByRole('checkbox', { name: /Аналитика заявок/ });
  expect((analytics as HTMLInputElement).disabled).toBe(true);
  const view = within(section).getByRole('checkbox', { name: /^Просмотр(?:\s|$)/ });
  await user.click(view);
  await user.click(analytics);
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenCalledWith(81, expect.objectContaining({
    requests: expect.objectContaining({ canView: true, canViewAnalytics: true, viewScope: 'own' }),
  }), savedVersion));
  await user.click(view);
  expect((analytics as HTMLInputElement).checked).toBe(false);
  expect((analytics as HTMLInputElement).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: /Сохранить/ }));
  await waitFor(() => expect(setRolePermissions).toHaveBeenLastCalledWith(81, expect.objectContaining({
    requests: expect.objectContaining({ canView: false, canViewAnalytics: false }),
  }), savedVersion));
});
