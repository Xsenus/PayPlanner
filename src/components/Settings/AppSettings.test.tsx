import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultRestrictedRolePermissions, defaultRolePermissions, type RolePermissions } from '../../types/permissions';
import { AppSettings } from './AppSettings';
import { apiService } from '../../services/api';

vi.mock('./CalendarSyncProviderSettings', () => ({
  CalendarSyncProviderSettings: () => <div>Настройки календарей mock</div>,
}));

vi.mock('../Security/SecurityCenter', () => ({
  SecurityCenter: ({ admin, initialSessionId }: { admin?: boolean; initialSessionId?: string }) =>
    <div>{admin ? 'Журнал администратора' : 'Личная защита'} · {initialSessionId ?? 'все сеансы'}</div>,
}));

const authMockState = vi.hoisted(() => ({
  isAdmin: true,
}));

const permissionsMockState = vi.hoisted(() => ({
  permissions: undefined as unknown,
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      role: authMockState.isAdmin ? { id: 1, name: 'admin' } : { id: 2, name: 'Юрист' },
    },
    isAdmin: () => authMockState.isAdmin,
  }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => permissionsMockState.permissions,
}));

const confirmSettings = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: confirmSettings,
  }),
}));

vi.mock('../../hooks/useToast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { useToast: () => toast };
});

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: () => 'Asia/Novosibirsk',
}));

vi.mock('./MainCompanySettings', () => ({
  MainCompanySettings: () => <div>Компании</div>,
}));

vi.mock('./MoneyAccountSettings', () => ({
  MoneyAccountSettings: () => <div>Счета денег</div>,
}));

vi.mock('./BankDirectorySettings', () => ({
  BankDirectorySettings: () => <div>Банки</div>,
}));

vi.mock('./CaseDocumentTemplateSettings', () => ({
  CaseDocumentTemplateSettings: () => <div>Редактор шаблонов дел</div>,
}));

vi.mock('./ContractDocumentTemplateSettings', () => ({
  ContractDocumentTemplateSettings: () => null,
}));

vi.mock('./ProceduralDeadlineCalendarSettings', () => ({
  ProceduralDeadlineCalendarSettings: () => <div>Календарь процессуальных сроков</div>,
}));

vi.mock('./NotificationSettings', () => ({
  NotificationSettings: ({ canEdit }: { canEdit: boolean }) => <div data-can-edit={String(canEdit)}>Настройки уведомлений mock</div>,
}));

vi.mock('./DatabaseMaintenanceSettings', () => ({
  DatabaseMaintenanceSettings: () => <div>Обслуживание базы данных mock</div>,
}));

vi.mock('./StorageCapacityRecoverySettings', () => ({
  StorageCapacityRecoverySettings: ({ releasedMarkers }: { releasedMarkers?: boolean }) => <div>{releasedMarkers ? 'Очистка маркеров mock' : 'Сверка резервов mock'}</div>,
}));
vi.mock('./StorageCasePublicationQueueSettings', () => ({
  StorageCasePublicationQueueSettings: () => <div>Очередь документов mock</div>,
}));

vi.mock('../YandexDisk/YandexDisk', () => ({
  YandexDisk: () => <div>Я.Диск mock</div>,
}));

vi.mock('../S3Storage/S3Storage', () => ({
  S3Storage: () => <div>S3 mock</div>,
}));

function buildPermissions(overrides: Partial<RolePermissions> = {}): RolePermissions {
  return {
    ...defaultRestrictedRolePermissions,
    ...overrides,
    calendar: { ...defaultRestrictedRolePermissions.calendar, ...overrides.calendar },
    tasks: { ...defaultRestrictedRolePermissions.tasks, ...overrides.tasks },
    notes: { ...defaultRestrictedRolePermissions.notes, ...overrides.notes },
    reports: { ...defaultRestrictedRolePermissions.reports, ...overrides.reports },
    calculator: { ...defaultRestrictedRolePermissions.calculator, ...overrides.calculator },
    legalEntities: { ...defaultRestrictedRolePermissions.legalEntities, ...overrides.legalEntities },
    clients: { ...defaultRestrictedRolePermissions.clients, ...overrides.clients },
    cases: { ...defaultRestrictedRolePermissions.cases, ...overrides.cases },
    accounts: { ...defaultRestrictedRolePermissions.accounts, ...overrides.accounts },
    acts: { ...defaultRestrictedRolePermissions.acts, ...overrides.acts },
    payments: { ...defaultRestrictedRolePermissions.payments, ...overrides.payments },
    contracts: { ...defaultRestrictedRolePermissions.contracts, ...overrides.contracts },
    dictionaries: { ...defaultRestrictedRolePermissions.dictionaries, ...overrides.dictionaries },
    notifications: { ...defaultRestrictedRolePermissions.notifications, ...overrides.notifications },
    roles: { ...defaultRestrictedRolePermissions.roles, ...overrides.roles },
    audit: { ...defaultRestrictedRolePermissions.audit, ...overrides.audit },
    integrations: { ...defaultRestrictedRolePermissions.integrations, ...overrides.integrations },
    yandexDisk: { ...defaultRestrictedRolePermissions.yandexDisk, ...overrides.yandexDisk },
    s3Storage: { ...defaultRestrictedRolePermissions.s3Storage, ...overrides.s3Storage },
  };
}

describe('AppSettings', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    authMockState.isAdmin = true;
    permissionsMockState.permissions = defaultRolePermissions;

    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('/tasks/settings')) {
        return Response.json({ executorCompletionAllowedUserIds: [], completionApprovalRequiredUserIds: [] });
      }
      if (String(input).includes('/tasks/automation/case-control/diagnostics')) return Response.json(null);
      if (String(input).includes('/tasks/assignees') || String(input).includes('/tasks/observer-manager-roles')) {
        return Response.json([]);
      }
      if (String(input).includes('/invoices/document-template-settings')) {
      return Response.json(String(input).includes('/history') ? [] : { activeTemplateKey: '', templates: [] });
    }
    if (String(input).includes('/integrations/dadata/settings')) {
        return new Response(JSON.stringify({
          apiKeyConfigured: true,
          secretConfigured: true,
          apiKeyMasked: '••••6314',
          secretMasked: '••••2906',
          canEdit: true,
          updatedAt: '2026-06-24T08:30:00Z',
        }), {
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response('{}', {
        headers: { 'content-type': 'application/json' },
      });
    }));
  });

  it('loads planning print preferences only for an administrator opening the task journal', async () => {
    const load = vi.spyOn(apiService, 'getTaskPlanningPrintSettings').mockResolvedValue({ showGeneratedAt: false });
    const registry = vi.spyOn(apiService, 'getCasesRegistryPrintSettings').mockResolvedValue({ showGeneratedAt: true });
    try {
      const view = render(<AppSettings initialSection="general" />);
      expect(load).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /Журнал задач/ }));
      const toggle = await screen.findByRole('checkbox', { name: 'Показывать дату и время формирования в планинге' });
      expect(toggle).toHaveProperty('checked', false);
      expect(registry).not.toHaveBeenCalled();
      authMockState.isAdmin = false;
      view.rerender(<AppSettings initialSection="tasks" />);
      expect(screen.queryByRole('region', { name: 'Печать планинга задач' })).toBeNull();
      expect(load).toHaveBeenCalledOnce();
    } finally {
      registry.mockRestore();
      load.mockRestore();
    }
  });

  it('loads registry print settings only in case documents and removes them on losing the administrator role', async () => {
    const load = vi.spyOn(apiService, 'getCasesRegistryPrintSettings').mockResolvedValue({ showGeneratedAt: true });
    try {
      const view = render(<AppSettings initialSection="general" />);
      expect(load).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Документы дел' }));
      expect(await screen.findByRole('checkbox', { name: /Показывать строку «Сформировано»/ })).toBeTruthy();
      expect(screen.getByText('Редактор шаблонов дел')).toBeTruthy();
      authMockState.isAdmin = false;
      view.rerender(<AppSettings initialSection="general" />);
      expect(screen.queryByRole('region', { name: 'Печать реестра дел' })).toBeNull();
      expect(load).toHaveBeenCalledOnce();
    } finally {
      load.mockRestore();
    }
  });

  describe('contract rules', () => {
    const numbering = { autoGenerateWhenEmpty: false, allowManualNumberEdit: true };
    const signature = { name: /Требовать подпись клиента на актах оказанных услуг при расторжении/ };
    const save = () => screen.getByRole('button', { name: 'Сохранить правила договоров' });
    const open = () => {
      const view = render(<AppSettings initialSection="general" />);
      fireEvent.click(screen.getByRole('button', { name: 'Договоры' }));
      return view;
    };

    beforeEach(() => {
      vi.spyOn(apiService, 'getContractNumberingSettings').mockResolvedValue({
        startNumber: 1, allocationStrategy: 'max-plus-one', template: '{N}',
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      confirmSettings.mockReset();
    });

    it('defaults only the missing signature rule to enabled and preserves numbering when an administrator turns it off', async () => {
      vi.spyOn(apiService, 'getContractRulesSettings').mockResolvedValue(numbering);
      const write = vi.spyOn(apiService, 'updateContractRulesSettings').mockImplementation(async input => input);
      open();
      const toggle = await screen.findByRole('checkbox', signature);
      expect(toggle).toHaveProperty('checked', true);
      expect(screen.getByRole('checkbox', { name: /Автоматически заполнять номер/ })).toHaveProperty('checked', false);
      fireEvent.click(toggle);
      confirmSettings.mockResolvedValueOnce(false);
      fireEvent.click(save());
      await waitFor(() => expect(save()).toHaveProperty('disabled', false));
      expect(write).not.toHaveBeenCalled();
      confirmSettings.mockResolvedValueOnce(true);
      fireEvent.click(save());
      expect(await screen.findByText('Правила договоров сохранены')).toBeTruthy();
      expect(write).toHaveBeenCalledExactlyOnceWith({ ...numbering, requireSignedServiceActsOnTermination: false });
      expect(toggle).toHaveProperty('checked', false);
    });

    it('retries failed reads without offering defaults and preserves an explicitly disabled rule while editing numbering', async () => {
      const existing = { ...numbering, requireSignedServiceActsOnTermination: false };
      const load = vi.spyOn(apiService, 'getContractRulesSettings').mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValue(existing);
      const write = vi.spyOn(apiService, 'updateContractRulesSettings').mockImplementation(async input => input);
      open();
      expect(await screen.findByText('Нет связи')).toBeTruthy();
      expect(screen.queryByRole('checkbox', signature)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Сохранить правила договоров' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку правил договоров' }));
      expect(await screen.findByRole('checkbox', signature)).toHaveProperty('checked', false);
      expect(load).toHaveBeenCalledTimes(2);
      expect(write).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('checkbox', { name: /Автоматически заполнять номер/ }));
      confirmSettings.mockResolvedValueOnce(true);
      fireEvent.click(save());
      await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith({ ...existing, autoGenerateWhenEmpty: true }));
    });

    it('does not claim a disabled signature requirement was saved if the server omitted it', async () => {
      vi.spyOn(apiService, 'getContractRulesSettings').mockResolvedValue(numbering);
      vi.spyOn(apiService, 'updateContractRulesSettings').mockResolvedValue(numbering);
      open();
      fireEvent.click(await screen.findByRole('checkbox', signature));
      confirmSettings.mockResolvedValueOnce(true);
      fireEvent.click(save());
      expect(await screen.findByText(/Сервер не подтвердил все изменения/)).toBeTruthy();
      expect(screen.getByRole('checkbox', signature)).toHaveProperty('checked', true);
      expect(screen.queryByText('Правила договоров сохранены')).toBeNull();
    });

    it('discards a pending confirmation when the administrator role is lost', async () => {
      let approve!: (value: boolean) => void;
      confirmSettings.mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve; }));
      vi.spyOn(apiService, 'getContractRulesSettings').mockResolvedValue(numbering);
      const write = vi.spyOn(apiService, 'updateContractRulesSettings');
      const view = open();
      fireEvent.click(await screen.findByRole('checkbox', signature));
      fireEvent.click(save());
      authMockState.isAdmin = false;
      view.rerender(<AppSettings initialSection="general" />);
      await act(async () => { approve(true); });
      expect(screen.queryByRole('checkbox', signature)).toBeNull();
      expect(write).not.toHaveBeenCalled();
    });
  });

  describe('service of unpaid processing installments', () => {
    const rules = {
      maxClientCasesPerInvoice: 2, maxActsPerInvoice: 3,
      installmentCaseMode: 'PerInstallment' as const, closePaymentAfterSave: true,
    };
    const option = { name: 'Заполнять пустую услугу взноса «В обработке» из счёта' };
    const save = () => screen.getByRole('button', { name: 'Сохранить правила счетов и платежей' });
    const success = 'Правила счетов и платежей сохранены';

    beforeEach(() => {
      vi.spyOn(apiService, 'getInvoiceNumberingSettings').mockResolvedValue({ startNumber: 1, allocationStrategy: 'max-plus-one' });
      confirmSettings.mockResolvedValue(true);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      confirmSettings.mockReset();
    });

    it('defaults an omitted rule to off and saves both explicit choices with the other rules intact', async () => {
      vi.spyOn(apiService, 'getInvoiceRulesSettings').mockResolvedValue(rules);
      const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings').mockImplementation(async input => input);
      render(<AppSettings initialSection="general" />);
      const toggle = await screen.findByRole('checkbox', option);
      expect(toggle).toHaveProperty('checked', false);
      expect(screen.getByText(/по которому ещё не было оплат/)).toBeTruthy();
      expect(screen.getByText(/проведённые и сторнированные платежи/)).toBeTruthy();

      fireEvent.click(toggle);
      confirmSettings.mockResolvedValueOnce(false);
      fireEvent.click(save());
      await waitFor(() => expect(save()).toHaveProperty('disabled', false));
      expect(write).not.toHaveBeenCalled();
      expect(toggle).toHaveProperty('checked', true);
      fireEvent.click(save());
      expect(await screen.findByText(success)).toBeTruthy();
      expect(write).toHaveBeenCalledExactlyOnceWith({ ...rules, fillEmptyProcessingInstallmentService: true });
      expect(toggle).toHaveProperty('checked', true);

      fireEvent.click(toggle);
      expect(screen.queryByText(success)).toBeNull();
      fireEvent.click(save());
      expect(await screen.findByText(success)).toBeTruthy();
      expect(write).toHaveBeenNthCalledWith(2, { ...rules, fillEmptyProcessingInstallmentService: false });
      expect(toggle).toHaveProperty('checked', false);
    });

    it.each([false, true])('does not confirm a change from %s when an older server omits the field', async initial => {
      vi.spyOn(apiService, 'getInvoiceRulesSettings').mockResolvedValue({ ...rules, fillEmptyProcessingInstallmentService: initial });
      const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings').mockResolvedValue(rules);
      render(<AppSettings initialSection="general" />);
      const toggle = await screen.findByRole('checkbox', option);
      expect(toggle).toHaveProperty('checked', initial);
      fireEvent.click(toggle);
      fireEvent.click(save());
      expect(await screen.findByText(/Сервер не подтвердил настройку заполнения услуги взноса/)).toBeTruthy();
      expect(write).toHaveBeenCalledExactlyOnceWith({ ...rules, fillEmptyProcessingInstallmentService: !initial });
      expect(screen.queryByText(success)).toBeNull();
    });

    it('displays the actual server choice when the server ignored an explicit reset', async () => {
      const enabled = { ...rules, fillEmptyProcessingInstallmentService: true };
      vi.spyOn(apiService, 'getInvoiceRulesSettings').mockResolvedValue(enabled);
      vi.spyOn(apiService, 'updateInvoiceRulesSettings').mockResolvedValue(enabled);
      render(<AppSettings initialSection="general" />);
      const toggle = await screen.findByRole('checkbox', option);
      fireEvent.click(toggle);
      fireEvent.click(save());
      expect(await screen.findByText(/Сервер не подтвердил настройку заполнения услуги взноса/)).toBeTruthy();
      expect(toggle).toHaveProperty('checked', true);
      expect(screen.queryByText(success)).toBeNull();
    });

    it('keeps a failed choice available for retry and does not save on the failed read', async () => {
      vi.spyOn(apiService, 'getInvoiceRulesSettings')
        .mockResolvedValueOnce({ ...rules, fillEmptyProcessingInstallmentService: 'false' as unknown as boolean })
        .mockResolvedValue({ ...rules, fillEmptyProcessingInstallmentService: false });
      const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings')
        .mockRejectedValueOnce(new Error('Нет связи с сервером'))
        .mockImplementation(async input => input);
      render(<AppSettings initialSection="general" />);
      expect(await screen.findByText(/Не удалось проверить правила счетов и платежей/)).toBeTruthy();
      expect(screen.queryByRole('checkbox', option)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку правил счетов и платежей' }));
      const toggle = await screen.findByRole('checkbox', option);
      expect(write).not.toHaveBeenCalled();
      fireEvent.click(toggle);
      fireEvent.click(save());
      expect(await screen.findByText('Нет связи с сервером')).toBeTruthy();
      expect(screen.queryByText(success)).toBeNull();
      expect(toggle).toHaveProperty('checked', true);
      fireEvent.click(save());
      expect(await screen.findByText(success)).toBeTruthy();
      expect(write).toHaveBeenNthCalledWith(2, { ...rules, fillEmptyProcessingInstallmentService: true });
    });

    it('stops before writing if administrator access is lost during confirmation', async () => {
      let approve!: (value: boolean) => void;
      confirmSettings.mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve; }));
      vi.spyOn(apiService, 'getInvoiceRulesSettings').mockResolvedValue(rules);
      const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings');
      const view = render(<AppSettings initialSection="general" />);
      fireEvent.click(await screen.findByRole('checkbox', option));
      fireEvent.click(save());
      authMockState.isAdmin = false;
      view.rerender(<AppSettings initialSection="general" />);
      await act(async () => { approve(true); });
      expect(screen.queryByRole('checkbox', option)).toBeNull();
      expect(write).not.toHaveBeenCalled();
    });
  });

  it('retries an unavailable rule read without writing the default payment options', async () => {
    const load = vi.spyOn(apiService, 'getInvoiceRulesSettings')
      .mockRejectedValueOnce(new Error('Нет связи'))
      .mockResolvedValue({ maxClientCasesPerInvoice: 2, maxActsPerInvoice: 3, installmentCaseMode: 'PerInstallment' });
    const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings');
    try {
      render(<AppSettings initialSection="general" />);
      await screen.findByText('Нет связи');
      expect(screen.queryByText('Дело в платеже рассрочки')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку правил счетов и платежей' }));
      const label = await screen.findByText('Дело в платеже рассрочки');
      expect(label.closest('label')?.querySelector('select')?.value).toBe('PerInstallment');
      expect(load).toHaveBeenCalledTimes(2);
      expect(write).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
      write.mockRestore();
    }
  });

  it.each([false, true])('saves invoice rules with reviewer changes only when selected (%s)', async (editReviewers) => {
    const people = vi.spyOn(apiService, 'getActResponsibles')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([{ id: 7, fullName: 'Сотрудник' }, { id: 11, fullName: 'Руководитель' }]);
    const existing = { maxClientCasesPerInvoice: 3, maxActsPerInvoice: 2, installmentCaseMode: 'FromInvoice' as const, closePaymentAfterSave: false };
    const numbering = vi.spyOn(apiService, 'getInvoiceNumberingSettings').mockResolvedValue({ startNumber: 1, allocationStrategy: 'max-plus-one' });
    const load = vi.spyOn(apiService, 'getInvoiceRulesSettings').mockResolvedValue(existing);
    const write = vi.spyOn(apiService, 'updateInvoiceRulesSettings').mockImplementation(async input => input);
    try {
      render(<AppSettings initialSection="general" />);
      const caseLabel = await screen.findByText('Дело в платеже рассрочки');
      const caseSelect = caseLabel.closest('label')!.querySelector('select')!;
      const closeSelect = screen.getByText('После подтверждённой полной оплаты').closest('label')!.querySelector('select')!;
      expect(caseSelect.value).toBe('FromInvoice');
      expect(closeSelect.value).toBe('keep');
      expect(people).not.toHaveBeenCalled();
      if (editReviewers) {
        fireEvent.click(screen.getByRole('button', { name: 'Настроить согласование актов' }));
        fireEvent.click(await screen.findByRole('button', { name: /Не удалось загрузить сотрудников/ }));
        for (const [label, value] of [['Согласующий сотрудник', '7'], ['Замещающий руководитель', '11']]) {
          const select = (await screen.findByText(label)).closest('label')!.querySelector('select')!;
          fireEvent.change(select, { target: { value } });
          expect(select.value).toBe(value);
        }
      }
      fireEvent.change(caseSelect, { target: { value: 'WhenInvoiceEmpty' } });
      fireEvent.change(closeSelect, { target: { value: 'close' } });
      const save = screen.getByRole('button', { name: 'Сохранить правила счетов и платежей' });
      expect(load).toHaveBeenCalledOnce();
      confirmSettings.mockResolvedValueOnce(false);
      fireEvent.click(save);
      await waitFor(() => expect(confirmSettings).toHaveBeenCalledOnce());
      await waitFor(() => expect(save).toHaveProperty('disabled', false));
      expect(write).not.toHaveBeenCalled();
      confirmSettings.mockResolvedValueOnce(true);
      fireEvent.click(save);
      await waitFor(() => expect(write).toHaveBeenCalledWith({
        ...existing, installmentCaseMode: 'WhenInvoiceEmpty', closePaymentAfterSave: true,
        ...(editReviewers ? { correctionReviewerUserId: 7, correctionManagerUserId: 11 } : {}),
      }));
      expect(await screen.findByText('Правила счетов и платежей сохранены')).toBeTruthy();
    } finally {
      people.mockRestore();
      numbering.mockRestore();
      load.mockRestore();
      write.mockRestore();
      confirmSettings.mockReset();
    }
  });

  it('opens the administrator security journal from an audit session link and clears the filter on navigation', async () => {
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=security-center#security-session=s%2B1');
    render(<AppSettings />);
    expect(await screen.findByText('Журнал администратора · s+1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Авторизация и вход' }));
    expect(window.location.hash).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Центр безопасности' }));
    expect(await screen.findByText('Журнал администратора · все сеансы')).toBeTruthy();
  });

  it('does not expose the security administrator panel via the URL to an audit-capable role', () => {
    authMockState.isAdmin = false;
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=security-center#security-session=current');
    render(<AppSettings />);
    expect(screen.queryByRole('button', { name: 'Центр безопасности' })).toBeNull();
    expect(screen.queryByText(/Журнал администратора/)).toBeNull();
  });

  it.each([
    { name: 'administrator', admin: true, view: false, edit: false, allowed: true, canEdit: 'true' },
    { name: 'read-only notification role', admin: false, view: true, edit: false, allowed: true, canEdit: 'false' },
    { name: 'role without notification access', admin: false, view: false, edit: false, allowed: false, canEdit: null },
  ])('respects permissions for the notification help settings link: $name', async ({ admin, view, edit, allowed, canEdit }) => {
    authMockState.isAdmin = admin;
    permissionsMockState.permissions = buildPermissions({
      notifications: { ...defaultRestrictedRolePermissions.notifications, canView: view, canEdit: edit },
      integrations: { ...defaultRestrictedRolePermissions.integrations, canView: true },
    });
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');

    render(<AppSettings />);

    if (allowed) {
      expect((await screen.findByText('Настройки уведомлений mock')).getAttribute('data-can-edit')).toBe(canEdit);
    } else {
      expect(await screen.findByRole('tab', { name: /DaData/ })).toBeTruthy();
      expect(screen.queryByText('Настройки уведомлений mock')).toBeNull();
    }
  });

  it('opens the calendar tab from a direct URL without loading DaData credentials', async () => {
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=integrations&integrationTab=calendars#completed-task-calendar');
    render(<AppSettings />);
    expect(await screen.findByText('Настройки календарей mock')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Календари/ }).getAttribute('aria-selected')).toBe('true');
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/integrations/dadata/settings'))).toBe(false);
  });

  it('persists the integration tab and restores it on browser history navigation', async () => {
    render(<AppSettings initialSection="integrations" />);
    fireEvent.click(screen.getByRole('tab', { name: /Календари/ }));
    expect(new URLSearchParams(window.location.search).get('integrationTab')).toBe('calendars');
    expect(screen.getByText('Настройки календарей mock')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /DaData/ }));
    expect(new URLSearchParams(window.location.search).get('integrationTab')).toBe('dadata');
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=integrations&integrationTab=calendars');
    fireEvent(window, new PopStateEvent('popstate'));
    await waitFor(() => expect(screen.getByText('Настройки календарей mock')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Основные компании' }));
    expect(new URLSearchParams(window.location.search).has('integrationTab')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Ключи интеграций/ }));
    expect(screen.getByText('Настройки календарей mock')).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('integrationTab')).toBe('calendars');
  });

  it('falls back safely for an unknown integration tab', async () => {
    window.history.replaceState(null, '', '/?settingsSection=integrations&integrationTab=unknown');
    render(<AppSettings />);
    expect(await screen.findByPlaceholderText('Сохранён: ••••6314')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /DaData/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('does not grant integration access through a direct calendar URL', async () => {
    authMockState.isAdmin = false;
    permissionsMockState.permissions = buildPermissions({ notifications: { ...defaultRestrictedRolePermissions.notifications, canView: true } });
    window.history.replaceState(null, '', '/?settingsSection=integrations&integrationTab=calendars');
    render(<AppSettings />);
    expect(await screen.findByText('Настройки уведомлений mock')).toBeTruthy();
    expect(screen.queryByText('Настройки календарей mock')).toBeNull();
    expect(screen.queryByRole('tab', { name: /Календари/ })).toBeNull();
  });

  it('keeps the settings menu in its own scroll area', () => {
    render(<AppSettings initialSection="companies" />);

    const sidebar = screen.getByTestId('settings-sidebar');
    const menuScroll = screen.getByTestId('settings-sidebar-scroll');

    expect(sidebar.className).toContain('flex-col');
    expect(sidebar.className).toContain('p-3');
    expect(sidebar.className).toContain('lg:max-h-[calc(100vh-8rem)]');
    expect(sidebar.className).toContain('lg:overflow-hidden');
    expect(menuScroll.className).toContain('min-h-0');
    expect(menuScroll.className).toContain('flex-1');
    expect(menuScroll.className).toContain('space-y-2');
    expect(menuScroll.className).toContain('overflow-y-auto');
    expect(menuScroll.className).toContain('overscroll-contain');
  });

  it('uses compact spacing for the settings workspace', () => {
    const { container } = render(<AppSettings initialSection="companies" />);

    expect(container.firstElementChild?.className).toContain('p-3');
    expect(container.firstElementChild?.className).toContain('lg:p-4');
    expect(screen.getByTestId('settings-workspace').className).toContain('lg:grid-cols-[280px_minmax(0,1fr)]');
    expect(screen.getByTestId('settings-workspace').className).toContain('min-w-0');
    expect(screen.getByTestId('settings-content').className).toContain('min-w-0');
    expect(screen.getByTestId('settings-content').className).toContain('space-y-3');
  });

  it('shows storage recovery only to administrators', () => {
    render(<AppSettings initialSection="storage-capacity" />);
    expect(screen.getByRole('button', { name: 'Хранилище файлов' })).toBeTruthy();
    expect(screen.getByText('Сверка резервов mock')).toBeTruthy();
    expect(screen.getByText('Очистка маркеров mock')).toBeTruthy();
    expect(screen.getByText('Очередь документов mock')).toBeTruthy();
  });

  it('uses the selected CRM theme for every settings menu group', () => {
    const { container } = render(<AppSettings initialSection="companies" />);

    const sidebar = screen.getByTestId('settings-sidebar');
    const groups = Array.from(sidebar.querySelectorAll('.pp-settings-group'));
    const activeItem = screen.getByRole('button', { name: /Основные компании/i });

    expect(sidebar.className).toContain('pp-settings-sidebar');
    expect(groups).toHaveLength(3);
    expect(groups.every((group) => group.querySelector('.pp-settings-group-header'))).toBe(true);
    expect(groups.every((group) => group.querySelector('.pp-settings-group-icon'))).toBe(true);
    expect(activeItem.className).toContain('pp-settings-nav-item-active');
    expect(container.innerHTML).not.toMatch(/(?:border|bg|text)-(?:sky|violet|emerald)-(?:50|100|200|600|700|900)/);
  });

  it('shows masked DaData credentials in password inputs', async () => {
    render(<AppSettings initialSection="integrations" />);

    const tokenInput = await screen.findByPlaceholderText('Сохранён: ••••6314') as HTMLInputElement;
    const secretInput = await screen.findByPlaceholderText('Сохранён: ••••2906') as HTMLInputElement;

    expect(tokenInput.type).toBe('password');
    expect(secretInput.type).toBe('password');
    expect(tokenInput.value).toBe('');
    expect(secretInput.value).toBe('');
    expect(screen.queryByDisplayValue(/60b3fe73/i)).toBeNull();
    expect(screen.queryByDisplayValue(/56fe56f/i)).toBeNull();
  });

  it('shows only permitted settings sections for a restricted notification role', async () => {
    authMockState.isAdmin = false;
    permissionsMockState.permissions = buildPermissions({
      notifications: {
        ...defaultRestrictedRolePermissions.notifications,
        canView: true,
        canEdit: true,
      },
    });

    render(<AppSettings initialSection="yandex-disk" />);

    expect(await screen.findByText('Настройки уведомлений mock')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Уведомления/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Журнал задач/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Ключи интеграций/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Я\.Диск/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /S3-хранилища/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Обслуживание базы данных/i })).toBeNull();
    expect(screen.queryByText('Я.Диск mock')).toBeNull();
    expect(screen.queryByText('S3 mock')).toBeNull();
  });

  it('shows only database maintenance settings for a restricted audit role', async () => {
    authMockState.isAdmin = false;
    permissionsMockState.permissions = buildPermissions({
      audit: {
        ...defaultRestrictedRolePermissions.audit,
        canView: true,
      },
    });

    render(<AppSettings initialSection="storage-capacity" />);

    expect(await screen.findByText('Обслуживание базы данных mock')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Обслуживание/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Ключи интеграций/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Уведомления/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Я\.Диск/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /S3-хранилища/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Версия и обновления/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Хранилище файлов/i })).toBeNull();
    expect(screen.queryByText('Очередь документов mock')).toBeNull();
    expect(screen.queryByText('Сверка резервов mock')).toBeNull();
    expect(screen.queryByText('Очистка маркеров mock')).toBeNull();
    expect(screen.queryByText('Настройки уведомлений mock')).toBeNull();
    expect(screen.queryByText('Я.Диск mock')).toBeNull();
    expect(screen.queryByText('S3 mock')).toBeNull();
  });
});
