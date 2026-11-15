import { StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContractModal } from './ContractModal';
import { ContractCreatePage } from './ContractCreatePage';
import { apiService } from '../../services/api';

const { profileTimeZoneIdRef, getNextContractNumberMock, getContractRulesSettingsMock } = vi.hoisted(() => ({
  profileTimeZoneIdRef: { current: 'Europe/Samara' },
  getNextContractNumberMock: vi.fn(),
  getContractRulesSettingsMock: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: { id: 3 } } }) }));
vi.mock('../../hooks/useRolePermissions', () => ({ useRolePermissions: () => ({
  contracts: { canView: true, canEdit: true, viewScope: 'all' }, clients: { canView: true }, legalEntities: { canView: true },
}) }));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useUserTimeZone', () => ({
  useUserTimeZone: () => profileTimeZoneIdRef.current,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

vi.mock('../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api')>(),
  apiService: {
    getNextContractNumber: getNextContractNumberMock,
    getContractRulesSettings: getContractRulesSettingsMock,
    createContract: vi.fn(),
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../Clients/ClientStatusBadge', () => ({
  ClientStatusBadge: () => null,
}));

vi.mock('../ui/CounterpartyPickerModal', () => ({
  CounterpartyPickerModal: ({ open, onApply }: {
    open: boolean; onApply: (selection: Array<{ kind: 'client'; id: number; name: string }>) => void;
  }) => open ? <button type="button" onClick={() => onApply([{ kind: 'client', id: 51, name: 'Контрагент' }])}>Выбрать клиента</button> : null,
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


  it.each(['stale', 'ordinary'])('caller ownership result: %s preserves correct error visibility', async kind => {
    const error = kind === 'stale' ? new StaleUiOperationError() : new Error('Обычная ошибка документа');
    const submit = vi.fn().mockRejectedValue(error);
    render(<ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={submit} submitting={false} defaultClients={[{ id: 51, name: 'Контрагент' }]} />);
    await screen.findByPlaceholderText('Д-1');
    fireEvent.change(screen.getByLabelText('Сумма договора'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('Роль контрагента'), { target: { value: 'Supplier' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ counterpartyRole: 'Supplier' }));
    await waitFor(() => expect(Boolean(screen.queryByText(error.message))).toBe(kind === 'ordinary'));
  });

  it.each(['dialog', 'page'])('uses the date-specific number as a preview in the %s', async kind => {
    const submit = vi.fn().mockResolvedValue(undefined);
    vi.mocked(apiService.createContract).mockImplementation(submit);
    type Preview = Awaited<ReturnType<typeof apiService.getNextContractNumber>>;
    const preview = (number: string): Preview => ({
      number, autoGenerateWhenEmpty: true, allowManualNumberEdit: true, template: '{n}/{yyyy}',
      startNumber: 1, allocationStrategy: 'max-plus-one',
    });
    const decemberRequests: Array<{ signal: AbortSignal; finish: (value: Preview) => void }> = [];
    getNextContractNumberMock.mockImplementation((date: string, _excludeId: number | undefined, signal: AbortSignal) => date === '2026-12-31'
      ? new Promise<Preview>(resolve => { decemberRequests.push({ signal, finish: resolve }); })
      : Promise.resolve(preview(date.startsWith('2027') ? '1/2027' : 'Д-1')));
    render(kind === 'dialog'
      ? <ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={submit} submitting={false}
          defaultClients={[{ id: 51, name: 'Контрагент' }]} />
      : <ContractCreatePage onBack={vi.fn()} onCreated={vi.fn()} />);
    const number = await screen.findByPlaceholderText('Д-1');
    expect(number).toHaveProperty('value', '');
    const date = screen.getByLabelText('Дата договора');
    fireEvent.change(date, { target: { value: '2026-12-31' } });
    expect(screen.queryByPlaceholderText('Д-1')).toBeNull();
    fireEvent.change(number, { target: { value: 'Ручной-1' } });
    fireEvent.change(date, { target: { value: '2027-01-01' } });
    await screen.findByPlaceholderText('1/2027');
    expect(decemberRequests[0].signal.aborted).toBe(true);
    await act(async () => decemberRequests[0].finish(preview('900/2026')));
    expect(number).toHaveProperty('value', 'Ручной-1');
    expect(screen.queryByPlaceholderText('900/2026')).toBeNull();
    fireEvent.change(date, { target: { value: '2026-12-31' } });
    await act(async () => decemberRequests[1].finish(preview('901/2026')));
    await screen.findByPlaceholderText('901/2026');
    fireEvent.change(date, { target: { value: '2027-01-01' } });
    await screen.findByPlaceholderText('1/2027');
    fireEvent.change(date, { target: { value: '2026-12-31' } });
    expect(screen.queryByPlaceholderText('901/2026')).toBeNull();
    fireEvent.change(date, { target: { value: '2027-01-01' } });
    expect(decemberRequests[2].signal.aborted).toBe(true);
    await screen.findByPlaceholderText('1/2027');
    if (kind === 'page') {
      fireEvent.click(screen.getByRole('button', { name: 'Добавить контрагента' }));
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать клиента' }));
    }
    fireEvent.change(screen.getByLabelText('Сумма договора'), { target: { value: '1000' } });
    fireEvent.change(number, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: kind === 'dialog' ? 'Создать' : 'Сохранить' }));
    await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ number: '', date: expect.stringMatching(/^2027-01-01/) }),
    ));
  });

  it.each(['dialog', 'page'])('requires a manual number only while the selected series is exhausted in the %s', async kind => {
    const submit = vi.fn().mockResolvedValue(undefined);
    vi.mocked(apiService.createContract).mockImplementation(submit);
    getNextContractNumberMock.mockImplementation(async (date: string) => ({
      number: date.startsWith('2027') ? '' : '1/2028',
      autoGenerateWhenEmpty: true, allowManualNumberEdit: !date.endsWith('01-02'),
      automaticNumberUnavailable: date.startsWith('2027'),
    }));
    render(kind === 'dialog'
      ? <ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={submit} submitting={false}
          defaultClients={[{ id: 51, name: 'Контрагент' }]} />
      : <ContractCreatePage onBack={vi.fn()} onCreated={vi.fn()} />);
    const date = screen.getByLabelText('Дата договора');
    const number = screen.getByLabelText('Номер договора');
    const save = screen.getByRole('button', { name: kind === 'dialog' ? 'Создать' : 'Сохранить' });
    fireEvent.change(date, { target: { value: '2027-01-01' } });
    await screen.findByText(/Укажите свободный номер вручную/);
    expect(number).toHaveProperty('required', true);
    fireEvent.submit(save.closest('form')!);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(number, { target: { value: 'Д-резерв' } });
    fireEvent.change(date, { target: { value: '2027-01-02' } });
    await screen.findByText(/Проверьте настройки нумерации договоров/);
    expect(number).toHaveProperty('disabled', true);
    fireEvent.submit(save.closest('form')!);
    expect(submit).not.toHaveBeenCalled();

    fireEvent.change(date, { target: { value: '2028-01-01' } });
    await screen.findByPlaceholderText('1/2028');
    expect(number).toHaveProperty('required', false);
    expect(number).toHaveProperty('disabled', false);
    expect(number).toHaveProperty('value', 'Д-резерв');
  });

  it.each(['dialog', 'page'])('retries the original creation in the %s with its original request id', async kind => {
    const submit = vi.fn().mockRejectedValueOnce(new Error('Ответ потерян')).mockResolvedValueOnce({ id: 82 });
    if (kind === 'page') vi.mocked(apiService.createContract).mockImplementation((request) => submit(request));
    render(kind === 'dialog'
      ? <ContractModal open mode="create" contract={null} onClose={vi.fn()} onSubmit={submit} submitting={false}
          defaultClients={[{ id: 51, name: 'Контрагент' }]} />
      : <ContractCreatePage onBack={vi.fn()} onCreated={vi.fn()} />);
    await screen.findByPlaceholderText('Д-1');
    if (kind === 'page') {
      fireEvent.click(screen.getByRole('button', { name: 'Добавить контрагента' }));
      fireEvent.click(screen.getByRole('button', { name: 'Выбрать клиента' }));
    }
    const amount = screen.getByLabelText('Сумма договора');
    const save = screen.getByRole('button', { name: kind === 'dialog' ? 'Создать' : 'Сохранить' });
    fireEvent.change(amount, { target: { value: '1000' } });
    fireEvent.click(save);

    await screen.findByText('Ответ потерян');
    fireEvent.change(amount, { target: { value: '2000' } });
    fireEvent.click(save);
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toMatchObject({ amount: 1000, createRequestId: expect.any(String) });
    await screen.findByText(/Предыдущий запрос ещё не подтверждён/);
    const retry = screen.getByRole('button', { name: 'Повторить исходное сохранение' }) as HTMLButtonElement;
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.calls[1][0]).toEqual(submit.mock.calls[0][0]);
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
