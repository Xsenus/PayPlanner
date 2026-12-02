import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Client, InstallmentPlanInput } from '../../types';
import { InstallmentPlanner } from './InstallmentPlanner';

const {
  confirmMock,
  toastErrorMock,
  toastSuccessMock,
  calculateInstallmentMock,
} = vi.hoisted(() => ({
  confirmMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  calculateInstallmentMock: vi.fn(),
}));

vi.mock('../../hooks/useClientCases', () => ({
  useClientCases: () => ({ cases: [], loading: false }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: confirmMock }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({ error: toastErrorMock, success: toastSuccessMock }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    calculateInstallment: calculateInstallmentMock,
  },
}));

describe('InstallmentPlanner integration', () => {
  beforeEach(() => {
    confirmMock.mockReset();
    toastErrorMock.mockReset();
    toastSuccessMock.mockReset();
    calculateInstallmentMock.mockReset();
  });

  it('calculates a schedule and passes it back to the invoice editor on save', async () => {
    const user = userEvent.setup();
    const onApplyPlan = vi.fn();

    confirmMock.mockResolvedValue(true);
    calculateInstallmentMock.mockResolvedValue({
      overpay: 1200,
      toPay: 11200,
      items: [
        { date: '2026-05-10', principal: 5000, interest: 600, payment: 5600, balance: 5000 },
        { date: '2026-06-10', principal: 5000, interest: 600, payment: 5600, balance: 0 },
      ],
    });

    render(
      <InstallmentPlanner
        mode="invoice"
        initialTotal={10000}
        initialStartDate="2026-05-10"
        onApplyPlan={onApplyPlan}
        onCancel={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Рассчитать график' }));

    await screen.findByText('Платежей в графике: 2');
    expect(calculateInstallmentMock).toHaveBeenCalledWith({
      total: 10000,
      downPayment: 0,
      annualRate: 0,
      months: 6,
      startDate: '2026-05-10',
      roundingMode: 'none',
      roundingStep: undefined,
    });

    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(onApplyPlan).toHaveBeenCalledTimes(1);
    });

    const appliedPlan = onApplyPlan.mock.calls[0][0];
    expect(appliedPlan).toMatchObject({
      total: 10000,
      startDate: '2026-05-10',
      items: [
        expect.objectContaining({ payment: 5600, date: '2026-05-10' }),
        expect.objectContaining({ payment: 5600, date: '2026-06-10' }),
      ],
    });
  });

  it('keeps calculator mode read-only when the role cannot create payments', async () => {
    const user = userEvent.setup();
    const onSavePayments = vi.fn();

    calculateInstallmentMock.mockResolvedValue({
      overpay: 0,
      toPay: 10000,
      items: [
        { date: '2026-05-10', principal: 5000, interest: 0, payment: 5000, balance: 5000 },
        { date: '2026-06-10', principal: 5000, interest: 0, payment: 5000, balance: 0 },
      ],
    });

    render(
      <InstallmentPlanner
        mode="calculator"
        initialTotal={10000}
        initialStartDate="2026-05-10"
        clients={[]}
        canSelectCounterparty={false}
        allowedCounterpartyScopes={[]}
        canSelectCase={false}
        canSavePayments={false}
        onSavePayments={onSavePayments}
      />,
    );

    expect(screen.getByRole('button', { name: 'Выбрать контрагента' })).toHaveProperty('disabled', true);
    expect(screen.queryByLabelText('Дело')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Рассчитать график' }));

    await screen.findByText('Платежей в графике: 2');
    expect(calculateInstallmentMock).toHaveBeenCalledTimes(1);
    expect(onSavePayments).not.toHaveBeenCalled();
  });

  it('recalculates the existing schedule from the current invoice amount', async () => {
    const user = userEvent.setup();
    const onApplyPlan = vi.fn();
    confirmMock.mockResolvedValue(true);
    const oldPlan: InstallmentPlanInput = {
      total: 78000, downPayment: 0, annualRate: 0, months: 2, startDate: '2026-11-20', toPay: 78000, overpay: 0,
      items: [
        { sequence: 1, date: '2026-11-20', principal: 39000, payment: 39000, interest: 0, balance: 39000 },
        { sequence: 2, date: '2026-12-20', principal: 39000, payment: 39000, interest: 0, balance: 0 },
      ],
    };
    calculateInstallmentMock.mockResolvedValue({
      toPay: 80500, overpay: 0, loanAmount: 80500,
      items: [
        { date: '2026-11-20', principal: 40250, payment: 40250, interest: 0, balance: 40250 },
        { date: '2026-12-20', principal: 40250, payment: 40250, interest: 0, balance: 0 },
      ],
    });
    render(<InstallmentPlanner mode="invoice" initialTotal={80500} initialPlan={oldPlan}
      onApplyPlan={onApplyPlan} onCancel={vi.fn()} />);

    expect(screen.getByLabelText('Сумма счета')).toHaveProperty('value', '80 500,00');
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(save).toHaveProperty('disabled', true);
    expect(onApplyPlan).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Пересчитать график' }));
    expect(calculateInstallmentMock).toHaveBeenCalledWith(expect.objectContaining({
      total: 80500, months: 2, startDate: '2026-11-20',
    }));
    await waitFor(() => expect(save).toHaveProperty('disabled', false));
    await user.click(save);
    await waitFor(() => expect(onApplyPlan).toHaveBeenCalledOnce());
    expect(onApplyPlan).toHaveBeenCalledWith(expect.objectContaining({
      total: 80500,
      items: [expect.objectContaining({ payment: 40250 }), expect.objectContaining({ payment: 40250 })],
    }));
  });

  it('saves exact manual amounts and dates with the invoice, without an automatic calculation', async () => {
    const user = userEvent.setup();
    const onApplyPlan = vi.fn();
    confirmMock.mockResolvedValue(true);
    const props = {
      mode: 'invoice' as const, initialTotal: 50000, initialStartDate: '2026-11-20',
      onApplyPlan, onCancel: vi.fn(),
    };
    const { unmount } = render(<InstallmentPlanner {...props} />);

    await user.click(screen.getByRole('combobox', { name: /Способ расчёта/ }));
    await user.click(screen.getByRole('option', { name: 'Вручную' }));
    await user.type(screen.getByLabelText('Сумма платежа 1'), '40 000');
    await user.type(screen.getByLabelText('Сумма платежа 2'), '9999,99');
    const secondDate = screen.getByLabelText('Дата платежа 2', { selector: 'input' });
    const save = screen.getByRole('button', { name: 'Сохранить' });
    fireEvent.change(secondDate, { target: { value: '2026-12-03' } });
    expect(save).toHaveProperty('disabled', true);
    const secondAmount = screen.getByLabelText('Сумма платежа 2');
    await user.clear(secondAmount);
    await user.type(secondAmount, '10000');
    await user.click(save);

    expect(calculateInstallmentMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onApplyPlan).toHaveBeenCalledTimes(1));
    const plan = onApplyPlan.mock.calls[0][0];
    expect(plan).toMatchObject({
      isManual: true, total: 50000, toPay: 50000, roundingMode: 'none', overpay: 0,
      items: [
        { sequence: 1, date: '2026-11-20', payment: 40000, principal: 40000, interest: 0, balance: 10000 },
        { sequence: 2, date: '2026-12-03', payment: 10000, principal: 10000, interest: 0, balance: 0 },
      ],
    });

    unmount();
    render(<InstallmentPlanner {...props} initialPlan={plan} />);
    expect(screen.getByLabelText('Сумма платежа 1')).toHaveProperty('value', '40 000,00');
    expect(screen.getByLabelText('Дата платежа 2', { selector: 'input' })).toHaveProperty('value', '2026-12-03');
  });

  it('does not attach a case from calculator mode when case access is closed', async () => {
    const user = userEvent.setup();
    const onSavePayments = vi.fn();

    confirmMock.mockResolvedValue(true);
    calculateInstallmentMock.mockResolvedValue({
      overpay: 0,
      toPay: 10000,
      items: [
        { date: '2026-05-10', principal: 10000, interest: 0, payment: 10000, balance: 0 },
      ],
    });

    render(
      <InstallmentPlanner
        mode="calculator"
        initialTotal={10000}
        initialStartDate="2026-05-10"
        initialClientId={15}
        initialClientName="Андрей"
        clients={[{ id: 15, name: 'Андрей' } as Client]}
        canSelectCounterparty
        allowedCounterpartyScopes={['client']}
        canSelectCase={false}
        canSavePayments
        onSavePayments={onSavePayments}
      />,
    );

    expect(screen.queryByLabelText('Дело')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Рассчитать график' }));
    await screen.findByText('Платежей в графике: 1');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(onSavePayments).toHaveBeenCalledTimes(1);
    });
    expect(onSavePayments.mock.calls[0][0]).toMatchObject({
      clientId: 15,
      legalEntityId: undefined,
      clientCaseId: undefined,
    });
  });
});
