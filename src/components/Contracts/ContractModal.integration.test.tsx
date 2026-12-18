import { StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Contract } from '../../types';
import { ContractModal } from './ContractModal';
import { apiService } from '../../services/api';

const { profileTimeZoneIdRef, getNextContractNumberMock, getContractRulesSettingsMock } = vi.hoisted(() => ({
  profileTimeZoneIdRef: { current: 'Europe/Samara' },
  getNextContractNumberMock: vi.fn(),
  getContractRulesSettingsMock: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: { id: 3 } } }) }));
vi.mock('../../hooks/useRolePermissions', () => ({ useRolePermissions: () => ({ contracts: { canView: true, canEdit: true, viewScope: 'all' } }) }));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: () => profileTimeZoneIdRef.current,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getNextContractNumber: getNextContractNumberMock,
    getContractRulesSettings: getContractRulesSettingsMock,
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../Clients/ClientStatusBadge', () => ({
  ClientStatusBadge: () => null,
}));

vi.mock('../ui/CounterpartyPickerModal', () => ({
  CounterpartyPickerModal: () => null,
}));

describe('ContractModal', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T22:30:00.000Z'));
    profileTimeZoneIdRef.current = 'Europe/Samara';
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([]);
    getNextContractNumberMock.mockResolvedValue({
      number: 'Д-1',
      autoGenerateWhenEmpty: true,
      allowManualNumberEdit: true,
    });
    getContractRulesSettingsMock.mockResolvedValue({
      autoGenerateWhenEmpty: true,
      allowManualNumberEdit: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });


  const sample: Contract = {
    id: 41, number: 'Д-ТЕСТ', title: 'Тест', date: '2026-06-01', billingMode: 'Actual',
    status: 'Concluded', isOpenEnded: true, createdAt: '2026-06-01',
    invoiceAmountTotal: 0, actAmountTotal: 0, paymentAmountTotal: 0, clients: [{ id: 51, name: 'Контрагент' }],
  };

  it('не предлагает запрещённый переход, объясняет путь и сохраняет введённые правки', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<ContractModal open mode="edit" contract={sample} onClose={onClose} onSubmit={onSubmit} submitting={false} />);
    const title = screen.getByLabelText('Название');
    fireEvent.change(title, { target: { value: 'Новый заголовок' } });
    const status = within(screen.getByText('Статус документа').closest('label')!).getByRole('combobox');
    fireEvent.click(status);
    const list = await screen.findByRole('listbox');
    expect(within(list).queryByRole('option', { name: 'Расторгнут' })).toBeNull();
    const hint = document.getElementById(status.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toMatch(/разделе «Договоры».*«Расторгнуть»/);
    fireEvent.click(within(list).getByRole('option', { name: 'На согласовании' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect((title as HTMLInputElement).value).toBe('Новый заголовок');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ title: 'Новый заголовок', status: 'OnApproval' });
  });

  it.each(['Terminated', 'Cancelled'] as const)('для закрытого договора %s не обещает повторное расторжение и сохраняет реквизиты', async status => {
    const details = { startDate: '2026-06-01', terminationDate: '2026-06-08', terminationReason: 'По соглашению',
      terminationTerms: 'Согласованные условия', terminationFinancialTerms: 'Без доплаты' };
    const contract: Contract = { ...sample, status, ...(status === 'Terminated' ? details : { cancelledAt: '2026-06-09', cancelledReason: 'По заявлению' }) };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ContractModal open mode="edit" contract={contract} onClose={vi.fn()} onSubmit={onSubmit} submitting={false} />);
    const select = within(screen.getByText('Статус документа').closest('label')!).getByRole('combobox');
    expect((select as HTMLButtonElement).value).toBe(status);
    expect(select.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ status, clientCardBaseline: { status, version: sample.createdAt } });
    for (const field of ['startDate', 'terminationDate', 'terminationReason', 'terminationTerms', 'terminationFinancialTerms', 'cancelledAt', 'cancelledReason']) {
      expect(onSubmit.mock.calls[0][0]).not.toHaveProperty(field);
    }
  });

  it('после конфликта не сбрасывает введённые правки и не повторяет запрос', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Договор изменился. Ваши правки не записаны.'));
    const onClose = vi.fn();
    render(<ContractModal open mode="edit" contract={sample} onClose={onClose} onSubmit={onSubmit} submitting={false} />);
    const title = screen.getByLabelText('Название') as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Черновик сотрудника' } });
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await screen.findByText('Договор изменился. Ваши правки не записаны.');
    expect(title.value).toBe('Черновик сотрудника');
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(['stale', 'ordinary'])('caller ownership result: %s preserves correct error visibility', async kind => {
    const error = kind === 'stale' ? new StaleUiOperationError() : new Error('Обычная ошибка документа');
    const submit = vi.fn().mockRejectedValue(error);
    render(<ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={submit} submitting={false} defaultClients={[{ id: 51, name: 'Контрагент' }]} />);
    await waitFor(() => expect((screen.getByLabelText('Номер договора') as HTMLInputElement).value).toBe('Д-1'));
    fireEvent.change(screen.getByLabelText('Сумма договора'), { target: { value: '1000' } }); fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    await waitFor(() => expect(Boolean(screen.queryByText(error.message))).toBe(kind === 'ordinary'));
  });
  it('сохраняет введённую дату при смене часового пояса открытой формы', async () => {
    const props = {
      open: true,
      mode: 'create' as const,
      contract: null,
      onClose: vi.fn(),
      onSubmit: vi.fn().mockResolvedValue(undefined),
      submitting: false,
    };
    const { rerender } = render(<ContractModal {...props} />);
    const dateInput = screen.getByLabelText('Дата договора') as HTMLInputElement;

    expect(dateInput.value).toBe('2026-06-05');
    fireEvent.change(dateInput, { target: { value: '2026-06-10' } });

    profileTimeZoneIdRef.current = 'America/New_York';
    rerender(<ContractModal {...props} />);

    await waitFor(() => expect(dateInput.value).toBe('2026-06-10'));
  });

  it('передаёт выбранного продавца вместе с новым договором без отдельного сохранения', async () => {
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([
      { id: 41, shortName: 'Своя компания', isDefault: true, branches: [{ id: 42, name: 'Офис', kind: 'Office' }] },
    ]);
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={onSubmit} submitting={false}
      defaultClients={[{ id: 51, name: 'Контрагент' }]} />);

    fireEvent.change(await screen.findByLabelText('Подразделение-продавец'), { target: { value: '42' } });
    fireEvent.change(screen.getByLabelText('Сумма договора'), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ sellerCompanyId: 41, sellerBranchId: 42, amount: 25000, clients: [{ clientId: 51 }] });
  });
});
