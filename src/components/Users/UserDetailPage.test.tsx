import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildUpdatePayload, UserDetailPage } from './UserDetailPage';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { authService, type ContractorBalance, type User } from '../../services/authService';
import { apiService } from '../../services/api';

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, role: { name: 'admin' } },
  }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => toastMock,
}));

vi.mock('../../services/authService', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/authService')>(),
  authService: {
    getRoles: vi.fn(),
    getUser: vi.fn(),
    getUserContractorBalance: vi.fn(),
    updateUser: vi.fn(),
  },
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getMainCompanySettings: vi.fn(),
    getDict: vi.fn(),
    getUserSettingForUser: vi.fn(),
    upsertUserSettingForUser: vi.fn(),
  },
}));

vi.mock('../ui/ObjectAuditModal', () => ({
  ObjectAuditLauncher: () => null,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('UserDetailPage', () => {
  let employee: User;
  let balance: ContractorBalance;
  let testSession: ReturnType<typeof documentCopyTestSession>;

  afterEach(() => testSession.restore());
  beforeEach(() => {
    vi.clearAllMocks();
    testSession = documentCopyTestSession();
    vi.mocked(authService.getRoles).mockResolvedValue([{ id: 1, name: 'admin', description: 'Admin' }]);
    employee = {
      id: 10,
      email: 'sergey@example.test',
      fullName: 'Гордик Сергей',
      role: { id: 1, name: 'admin', description: 'Admin' },
      isActive: true,
      isApproved: true,
      createdAt: '2026-06-01T00:00:00Z',
      isEmployee: false,
      isExternalContractor: true,
      externalIdentities: [],
    };
    vi.mocked(authService.getUser).mockResolvedValue(employee);
    balance = {
      owedToMe: 2500,
      owedByMe: 0,
      paidToMe: 0,
      paidByMe: 0,
      queue: [
        {
          taskId: 77,
          taskTitle: 'ВИНОКУРОВА - ПОДГОТОВКА УТОЧНЕННОГО ИСКОВОГО ЗАЯВЛЕНИЯ',
          paymentId: 2069,
          direction: 'toMe',
          assigneeName: 'Гордик Сергей',
          authorName: 'Администратор',
          clientId: 71,
          clientName: 'Винокурова Нина Тариеловна',
          clientCaseId: 501,
          clientCaseTitle: 'ВИНОКУРОВА - РАЗДЕЛ ИМУЩЕСТВА',
          amount: 2500,
          paidAmount: 0,
          outstandingAmount: 2500,
          paymentStatus: 'Pending',
          taskStatus: 'done',
          paymentDueDate: '2026-06-30',
          paymentDate: '2026-06-29',
          paidDate: null,
          paymentSourceName: 'Юридические услуги',
          paymentAccount: 'Б/Н',
          paymentAccountDate: '2026-06-29',
          paymentOrderNumber: '2069-А',
          paymentDocumentDate: '2026-06-29',
        },
      ],
      paid: [],
    };
    vi.mocked(authService.getUserContractorBalance).mockResolvedValue(balance);
    vi.mocked(apiService.getMainCompanySettings).mockResolvedValue({ companies: [] });
    vi.mocked(apiService.getDict).mockResolvedValue([]);
    vi.mocked(apiService.getUserSettingForUser).mockResolvedValue(null);
  });

  it('отправляет пустые необязательные поля и признаки очистки дат', () => {
    const form: Parameters<typeof buildUpdatePayload>[0] = {
      email: ' audit@example.test ',
      password: '',
      fullName: ' Audit User ',
      firstName: '',
      lastName: '',
      middleName: '',
      dateOfBirth: '',
      phoneNumber: '',
      whatsApp: '',
      telegram: '',
      instagram: '',
      messenger: '',
      viber: '',
      isEmployee: true,
      isExternalContractor: false,
      departmentId: '',
      department: '',
      requiresFinancialActionReason: false,
      employmentStartDate: '',
      employmentEndDate: '',
      roleId: 1,
      isActive: true,
      companyIds: [],
    };

    expect(buildUpdatePayload(form)).toMatchObject({
      email: 'audit@example.test',
      fullName: 'Audit User',
      firstName: '',
      phoneNumber: '',
      whatsApp: '',
      clearDateOfBirth: true,
      clearEmploymentStartDate: true,
      clearEmploymentEndDate: true,
    });
  });

  const props = () => ({
    userId: 10, onBack: vi.fn(), onSaved: vi.fn(), initialSection: 'contractorBalance' as const,
    onOpenContractorPayment: vi.fn(), canOpenContractorPaymentLinks: true,
  });

  it('SAL-02 preserves the period passed on return and sends the applied dates when opening a payment', async () => {
    const view = props();
    const read = vi.mocked(authService.getUserContractorBalance);
    render(<UserDetailPage {...view} initialBalancePeriod={{ from: '2026-06-15' }} />);
    expect(await screen.findByText('Платеж #2069')).toBeTruthy();
    expect(read).toHaveBeenCalledWith(10, expect.objectContaining({ from: '2026-06-15' }));
    const end = screen.getByLabelText('Плановая дата по');
    fireEvent.change(end, { target: { value: '2026-06-14' } });
    expect(screen.getByRole('alert').textContent).toMatch(/позже окончания/);
    expect(screen.queryByText('Платеж #2069')).toBeNull();
    fireEvent.click(screen.getByText('Применить период'));
    expect(read).toHaveBeenCalledOnce();
    fireEvent.change(end, { target: { value: '2026-06-30' } });
    fireEvent.click(screen.getByText('Применить период'));
    fireEvent.click(await screen.findByText('Платеж #2069'));
    const period = { from: '2026-06-15', to: '2026-06-30' };
    expect(read).toHaveBeenLastCalledWith(10, expect.objectContaining(period));
    expect(view.onOpenContractorPayment).toHaveBeenCalledWith(2069, period);
    expect(authService.updateUser).not.toHaveBeenCalled();
  });

  it('SAL-02 ignores a late employee form and only opens payments for the confirmed employee', async () => {
    const late = deferred<User>();
    vi.mocked(authService.getUser).mockReturnValueOnce(late.promise).mockResolvedValueOnce({ ...employee, id: 11, fullName: 'Новый сотрудник' });
    const page = props();
    const view = render(<UserDetailPage {...page} />);
    view.rerender(<UserDetailPage {...page} userId={11} />);
    const payment = await screen.findByRole('button', { name: 'Платеж #2069' });
    await act(async () => late.resolve(employee));
    expect(screen.getByRole('heading', { name: 'Новый сотрудник' })).toBeTruthy();
    expect(authService.getUserContractorBalance).toHaveBeenCalledTimes(1);
    expect(authService.getUserContractorBalance).toHaveBeenCalledWith(11, { signal: expect.any(AbortSignal) });
    fireEvent.click(payment);
    expect(page.onOpenContractorPayment).toHaveBeenCalledWith(2069);
  });

  it('SAL-03 reports unresolved payment links instead of claiming there are no tasks', async () => {
    vi.mocked(authService.getUserContractorBalance).mockResolvedValueOnce({
      ...balance, queue: [], paid: [], owedToMe: 0, requiresReview: true,
    });
    render(<UserDetailPage {...props()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Часть выплат требует сверки');
    expect(screen.getByText('Нет выплат с подтверждённой связью с задачей.')).toBeTruthy();
    expect(screen.queryByText(/По этому пользователю пока нет/)).toBeNull();
    expect(screen.queryByText(/Платеж #/)).toBeNull();
  });

  it('SAL-02 blocks a mismatched employee and allows a fresh read', async () => {
    vi.mocked(authService.getUser).mockResolvedValueOnce({ ...employee, id: 12 });
    render(<UserDetailPage {...props()} />);
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку карточки' });
    expect(authService.getUserContractorBalance).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText('Платеж #2069')).toBeTruthy();
  });

  it.each(['employee', 'permission'])('SAL-02 cancels old payments on a change of %s', async change => {
    const late = deferred<ContractorBalance>();
    vi.mocked(authService.getUser).mockImplementation(async id => ({ ...employee, id }));
    const read = vi.mocked(authService.getUserContractorBalance);
    read.mockReturnValueOnce(late.promise).mockResolvedValueOnce({
      ...balance, queue: [{ ...balance.queue[0], taskTitle: 'Другая задача', paymentId: 301 }],
    });
    const page = props();
    const view = render(<UserDetailPage {...page} />);
    await screen.findByText('Загружаем расчёты по задачам…');
    const signal = read.mock.calls[0][1]?.signal;
    const allowed = change === 'employee';
    view.rerender(<UserDetailPage {...page} userId={allowed ? 11 : 10} canOpenContractorPaymentLinks={allowed} />);
    expect(await screen.findByText('Другая задача')).toBeTruthy();
    expect(signal?.aborted).toBe(true);
    await act(async () => late.resolve(balance));
    expect(screen.queryByText('Платеж #2069')).toBeNull();
    fireEvent.click(screen.getByText('Платеж #301'));
    if (allowed) expect(page.onOpenContractorPayment).toHaveBeenCalledWith(301);
    else {
      expect(screen.queryByRole('button', { name: 'Платеж #301' })).toBeNull();
      expect(page.onOpenContractorPayment).not.toHaveBeenCalled();
    }
  });

  it('SAL-02 ignores payment clicks and a pending save after login replacement', async () => {
    const late = deferred<User>();
    vi.mocked(authService.updateUser).mockReturnValueOnce(late.promise);
    const page = props();
    render(<UserDetailPage {...page} />);
    const payment = await screen.findByRole('button', { name: 'Платеж #2069' });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(authService.updateUser).toHaveBeenCalledOnce();
    testSession.replace();
    fireEvent.click(payment);
    await act(async () => late.resolve(employee));
    expect(page.onOpenContractorPayment).not.toHaveBeenCalled();
    expect(apiService.upsertUserSettingForUser).not.toHaveBeenCalled();
    expect(page.onSaved).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('SAL-02 retries only the failed balance without losing the draft or saving it', async () => {
    const read = vi.mocked(authService.getUserContractorBalance);
    read.mockRejectedValueOnce(new Error('diagnostic-403')).mockResolvedValueOnce({ ...balance, truncated: true });
    render(<UserDetailPage {...props()} initialSection="main" />);
    fireEvent.change(await screen.findByDisplayValue(employee.email), { target: { value: 'draft@example.test' } });
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Расчеты'));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку расчётов' });
    expect(screen.queryByText(/diagnostic-403|По этому пользователю пока нет задач/)).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText(/Показаны последние 200 задач/)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    expect(authService.getUser).toHaveBeenCalledOnce();
    expect(authService.updateUser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Основное'));
    expect(screen.getByDisplayValue('draft@example.test')).toBeTruthy();
  });

  it('shows contractor task, client, case and payment as regular links', async () => {
    render(
      <UserDetailPage
        userId={10}
        onBack={vi.fn()}
        onSaved={vi.fn()}
        canOpenContractorPaymentLinks
      />,
    );

    fireEvent.click(await screen.findByText('Расчеты'));

    const taskLink = await screen.findByRole('link', {
      name: 'ВИНОКУРОВА - ПОДГОТОВКА УТОЧНЕННОГО ИСКОВОГО ЗАЯВЛЕНИЯ',
    });
    const clientLink = screen.getByRole('link', { name: 'Винокурова Нина Тариеловна' });
    const caseLink = screen.getByRole('link', { name: 'ВИНОКУРОВА - РАЗДЕЛ ИМУЩЕСТВА' });
    const paymentLink = screen.getByRole('link', { name: 'Платеж #2069' });

    expect(taskLink.getAttribute('href')).toBe('/tasks/77');
    expect(taskLink.getAttribute('target')).toBe('_blank');
    expect(clientLink.getAttribute('href')).toBe('/clients/71');
    expect(clientLink.getAttribute('target')).toBe('_blank');
    expect(caseLink.getAttribute('href')).toBe('/cases/501');
    expect(caseLink.getAttribute('target')).toBe('_blank');
    expect(paymentLink.getAttribute('href')).toBe('/payments/2069?ppTab=paymentsExpense');
    expect(paymentLink.getAttribute('target')).toBe('_blank');
    expect(screen.getByText('дата платежа 29.06.2026')).toBeTruthy();
    expect(screen.getByText('источник Юридические услуги')).toBeTruthy();
    expect(screen.getByText('счет Б/Н от 29.06.2026')).toBeTruthy();
    expect(screen.getByText('документ 2069-А от 29.06.2026')).toBeTruthy();
  });

  it('opens contractor payment through the app handler from admin user profile', async () => {
    const openContractorPayment = vi.fn();

    render(
      <UserDetailPage
        userId={10}
        onBack={vi.fn()}
        onSaved={vi.fn()}
        canOpenContractorPaymentLinks
        onOpenContractorPayment={openContractorPayment}
      />,
    );

    fireEvent.click(await screen.findByText('Расчеты'));
    fireEvent.click(await screen.findByRole('button', { name: 'Платеж #2069' }));

    expect(openContractorPayment).toHaveBeenCalledWith(2069);
    expect(screen.queryByRole('link', { name: 'Платеж #2069' })).toBeNull();
  });

  it('opens the contractor balance immediately when returning from a payment', async () => {
    render(
      <UserDetailPage
        userId={10}
        onBack={vi.fn()}
        onSaved={vi.fn()}
        initialSection="contractorBalance"
        canOpenContractorPaymentLinks
      />,
    );

    expect(await screen.findByRole('link', { name: 'Платеж #2069' })).toBeTruthy();
    expect(screen.getByText('Винокурова Нина Тариеловна')).toBeTruthy();
  });

  it('explains why a contractor payment is absent from the calendar before task completion', async () => {
    vi.mocked(authService.getUserContractorBalance).mockResolvedValue({
      owedToMe: 3500,
      owedByMe: 0,
      paidToMe: 0,
      paidByMe: 0,
      queue: [
        {
          taskId: 78,
          taskTitle: 'МЕРКУЛОВ - ПОДГОТОВКА ИСКА О РАЗДЕЛЕ КВАРТИРЫ',
          paymentId: null,
          direction: 'toMe',
          assigneeName: 'Гордик Сергей',
          authorName: 'Администратор',
          clientId: 72,
          clientName: 'Меркулов Матвей Сергеевич',
          clientCaseId: 502,
          clientCaseTitle: 'МЕРКУЛОВ - РАЗДЕЛ КВАРТИРА КАЛИНИНГРАД',
          amount: 3500,
          paidAmount: 0,
          outstandingAmount: 3500,
          paymentStatus: 'WaitingForResult',
          taskStatus: 'inProgress',
          paymentDueDate: null,
          paidDate: null,
        },
      ],
      paid: [],
    });

    render(
      <UserDetailPage
        userId={10}
        onBack={vi.fn()}
        onSaved={vi.fn()}
        canOpenContractorPaymentLinks
      />,
    );

    fireEvent.click(await screen.findByText('Расчеты'));

    expect(await screen.findByText('Платеж появится в календаре после завершения задачи')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Платеж #/ })).toBeNull();
  });
});
