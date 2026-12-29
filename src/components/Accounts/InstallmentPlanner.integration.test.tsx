import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Client, InstallmentPlanInput } from '../../types';
import { InstallmentPlanner } from './InstallmentPlanner';
import { documentCopyTestSession } from '../../test/documentCopySession';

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

  it('names automatic schedules by their own heading in simultaneous planner instances', () => {
    const onApplyA = vi.fn();
    const onApplyB = vi.fn();
    const initialPlan = (total: number, date: string) => ({
      total, downPayment: 0, annualRate: 0, months: 1, startDate: date, toPay: total, overpay: 0,
      items: [{ sequence: 1, date, principal: total, payment: total, interest: 0, balance: 0 }],
    });
    render(
      <>
        <div data-testid="planner-a"><InstallmentPlanner mode="invoice" initialTotal={10000}
          initialPlan={initialPlan(10000, '2027-01-15')} onApplyPlan={onApplyA} onCancel={vi.fn()} /></div>
        <div data-testid="planner-b"><InstallmentPlanner mode="invoice" initialTotal={20000}
          initialPlan={initialPlan(20000, '2027-02-20')} onApplyPlan={onApplyB} onCancel={vi.fn()} /></div>
      </>,
    );
    const a = within(screen.getByTestId('planner-a'));
    const b = within(screen.getByTestId('planner-b'));
    const aHeading = a.getByRole('heading', { name: 'График платежей' });
    const bHeading = b.getByRole('heading', { name: 'График платежей' });
    const aTable = a.getByRole('table', { name: 'График платежей' });
    const bTable = b.getByRole('table', { name: 'График платежей' });
    expect(aHeading.id).toBeTruthy();
    expect(bHeading.id).toBeTruthy();
    expect(aHeading.id).not.toBe(bHeading.id);
    expect(aTable.getAttribute('aria-labelledby')).toBe(aHeading.id);
    expect(bTable.getAttribute('aria-labelledby')).toBe(bHeading.id);
    expect(document.getElementById(aHeading.id)).toBe(aHeading);
    expect(document.getElementById(bHeading.id)).toBe(bHeading);
    expect(within(aTable).getAllByRole('columnheader')).toHaveLength(6);
    expect(within(bTable).getAllByRole('columnheader')).toHaveLength(6);
    expect(aTable.querySelector('input[type=date]')).toHaveProperty('value', '2027-01-15');
    expect(bTable.querySelector('input[type=date]')).toHaveProperty('value', '2027-02-20');
    expect(within(aTable).getAllByRole('row')[1].textContent).toContain('10 000,00');
    expect(within(bTable).getAllByRole('row')[1].textContent).toContain('20 000,00');
    expect(onApplyA).not.toHaveBeenCalled();
    expect(onApplyB).not.toHaveBeenCalled();
    expect(calculateInstallmentMock).not.toHaveBeenCalled();
  });

  it('names a twice-monthly schedule only when it has rows', async () => {
    const user = userEvent.setup();
    const onApplyPlan = vi.fn();
    render(<InstallmentPlanner mode="invoice" initialTotal={46200.59} initialStartDate="2027-01-14"
      onApplyPlan={onApplyPlan} onCancel={vi.fn()} />);
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(screen.getByRole('combobox', { name: /Способ расчёта/ }));
    await user.click(screen.getByRole('option', { name: 'Дважды в месяц' }));
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.change(screen.getByLabelText('Сумма 1'), { target: { value: '11500' } });
    fireEvent.change(screen.getByLabelText('Сумма 2'), { target: { value: '10000' } });
    const heading = screen.getByRole('heading', { name: 'График платежей' });
    const table = screen.getByRole('table', { name: 'График платежей' });
    expect(heading.id).toBeTruthy();
    expect(table.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(document.getElementById(heading.id)).toBe(heading);
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Дата', 'Платёж', 'Остаток']);
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    expect(within(table).getByText('28.02.2027')).toBeTruthy();
    expect(within(table).getByRole('row', { name: /15.03.2027.*3 200,59/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Сумма 2'), { target: { value: '' } });
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('heading', { name: 'График платежей' })).toBe(heading);
    fireEvent.change(screen.getByLabelText('Сумма 2'), { target: { value: '10000' } });
    expect(screen.getByRole('table', { name: 'График платежей' }).getAttribute('aria-labelledby')).toBe(heading.id);
    expect(onApplyPlan).not.toHaveBeenCalled();
    expect(calculateInstallmentMock).not.toHaveBeenCalled();
  });

  describe('DOC-04 pending calculation and confirmation', () => {
    const initialPlan = {
      total: 10000, downPayment: 0, annualRate: 0, months: 1, startDate: '2027-01-15', toPay: 10000, overpay: 0,
      items: [{ sequence: 1, date: '2027-01-15', principal: 10000, payment: 10000, interest: 0, balance: 0 }],
    };
    const saveButton = () => screen.getByRole('button', { name: 'Сохранить' });
    const calculate = () => fireEvent.click(screen.getByRole('button', { name: 'Пересчитать график' }));
    const calculator = {
      mode: 'calculator' as const, clients: [{ id: 15, name: 'Тест' } as Client],
      initialClientId: 15, initialTotal: 10000, initialPlan,
    };

    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
      return { resolve, reject, promise };
    }

    it.each(['success', 'failure'] as const)('keeps a new down payment through an obsolete %s and applies the fresh result', async outcome => {
      const old = deferred<typeof initialPlan>();
      const onApplyPlan = vi.fn();
      confirmMock.mockResolvedValue(true);
      calculateInstallmentMock.mockReturnValueOnce(old.promise);
      render(<InstallmentPlanner mode="invoice" initialTotal={10000} initialPlan={initialPlan} onApplyPlan={onApplyPlan} onCancel={vi.fn()} />);
      calculate();
      expect(calculateInstallmentMock).toHaveBeenCalledOnce();
      fireEvent.change(screen.getByLabelText('Аванс'), { target: { value: '1000' } });
      await act(async () => {
        if (outcome === 'success') old.resolve(initialPlan);
        else old.reject(new Error('Устаревшая ошибка расчёта'));
      });
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(saveButton()).toHaveProperty('disabled', true);
      expect(onApplyPlan).not.toHaveBeenCalled();
      calculateInstallmentMock.mockResolvedValueOnce({
        overpay: 0, toPay: 10000, items: [{ ...initialPlan.items[0], payment: 9000, principal: 9000 }],
      });
      calculate();
      await waitFor(() => expect(saveButton()).toHaveProperty('disabled', false));
      fireEvent.click(saveButton());
      await waitFor(() => expect(onApplyPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        total: 10000, downPayment: 1000, toPay: 10000,
        items: [expect.objectContaining({ payment: 9000 })],
      })));
    });

    it('accepts a new calculator total while the obsolete request is still in flight', async () => {
      const old = deferred<typeof initialPlan>();
      const fresh = deferred<typeof initialPlan>();
      const onSavePayments = vi.fn();
      confirmMock.mockResolvedValue(true);
      calculateInstallmentMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
      render(<InstallmentPlanner {...calculator} onSavePayments={onSavePayments} />);
      calculate();
      fireEvent.change(screen.getByLabelText('Сумма счета'), { target: { value: '12000' } });
      calculate();
      expect(calculateInstallmentMock).toHaveBeenCalledTimes(2);
      await act(async () => old.resolve(initialPlan));
      expect(saveButton()).toHaveProperty('disabled', true);
      await act(async () => fresh.resolve({ ...initialPlan, total: 12000, toPay: 12000,
        items: [{ ...initialPlan.items[0], payment: 12000, principal: 12000 }] }));
      fireEvent.click(saveButton());
      await waitFor(() => expect(onSavePayments).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        clientId: 15, plan: expect.objectContaining({ total: 12000, toPay: 12000 }),
      })));
    });

    it('preserves a row date edited during calculation without requiring another calculation', async () => {
      const old = deferred<typeof initialPlan>();
      const onApplyPlan = vi.fn();
      confirmMock.mockResolvedValue(true);
      calculateInstallmentMock.mockReturnValueOnce(old.promise);
      render(<InstallmentPlanner mode="invoice" initialTotal={10000} initialPlan={initialPlan} onApplyPlan={onApplyPlan} onCancel={vi.fn()} />);
      calculate();
      const date = screen.getByRole('table').querySelector('input[type="date"]')!;
      fireEvent.change(date, { target: { value: '2027-01-18' } });
      await act(async () => old.resolve(initialPlan));
      expect(date).toHaveProperty('value', '2027-01-18');
      fireEvent.click(saveButton());
      await waitFor(() => expect(onApplyPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        startDate: '2027-01-18', items: [expect.objectContaining({ date: '2027-01-18' })],
      })));
    });

    it('requires a fresh confirmation before replacing the manual schedule after the recurring sums change', async () => {
      const approved = deferred<boolean>();
      confirmMock.mockReturnValueOnce(approved.promise).mockResolvedValueOnce(true);
      const user = userEvent.setup();
      render(<InstallmentPlanner mode="invoice" initialTotal={10000} initialPlan={initialPlan} onApplyPlan={vi.fn()} onCancel={vi.fn()} />);
      await user.click(screen.getByRole('combobox', { name: /Способ расчёта/ }));
      await user.click(screen.getByRole('option', { name: 'Дважды в месяц' }));
      fireEvent.change(screen.getByLabelText('Сумма 1'), { target: { value: '6000' } });
      fireEvent.change(screen.getByLabelText('Сумма 2'), { target: { value: '4000' } });
      const edit = screen.getByRole('button', { name: 'Изменить отдельные платежи' });
      fireEvent.click(edit);
      expect(confirmMock).toHaveBeenCalledOnce();
      fireEvent.change(screen.getByLabelText('Сумма 1'), { target: { value: '5000' } });
      await act(async () => approved.resolve(true));
      expect(screen.getByLabelText('Сумма 1')).toHaveProperty('value', '5000');
      await user.click(edit);
      expect(confirmMock).toHaveBeenCalledTimes(2);
      expect(screen.getByLabelText('Сумма платежа 1')).toHaveProperty('value', '5 000,00');
    });

    it('stops a calculator save when the selected client type is no longer available', async () => {
      const approved = deferred<boolean>();
      confirmMock.mockReturnValueOnce(approved.promise);
      const onSavePayments = vi.fn();
      const view = render(<InstallmentPlanner {...calculator} onSavePayments={onSavePayments} />);
      fireEvent.click(saveButton());
      view.rerender(<InstallmentPlanner {...calculator} allowedCounterpartyScopes={['legalEntity']} onSavePayments={onSavePayments} />);
      await act(async () => approved.resolve(true));
      expect(onSavePayments).not.toHaveBeenCalled();
      expect(saveButton()).toHaveProperty('disabled', true);
    });

    it.each(['edit', 'revocation', 'actor', 'unmount', 'refresh'] as const)('checks ownership after confirmation with %s', async change => {
      const session = documentCopyTestSession();
      try {
        const approved = deferred<boolean>();
        const onSavePayments = vi.fn();
        confirmMock.mockReturnValue(approved.promise);
        const view = render(<InstallmentPlanner {...calculator} onSavePayments={onSavePayments} />);
        fireEvent.click(saveButton());
        expect(confirmMock).toHaveBeenCalledOnce();
        if (change === 'revocation') {
          view.rerender(<InstallmentPlanner {...calculator} canSavePayments={false} onSavePayments={onSavePayments} />);
          view.rerender(<InstallmentPlanner {...calculator} onSavePayments={onSavePayments} />);
        }
        if (change === 'edit') fireEvent.change(screen.getByLabelText('Аванс'), { target: { value: '500' } });
        if (change === 'actor') session.replace('actor');
        if (change === 'unmount') view.unmount();
        if (change === 'refresh') { session.refresh(); fireEvent.click(saveButton()); }
        await act(async () => approved.resolve(true));
        expect(confirmMock).toHaveBeenCalledOnce();
        expect(onSavePayments).toHaveBeenCalledTimes(change === 'refresh' ? 1 : 0);
      } finally {
        session.restore();
      }
    });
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

  it('previews two different monthly sums and saves an editable manual plan with a balancing last payment', async () => {
    const user = userEvent.setup();
    const onApplyPlan = vi.fn();
    const props = {
      mode: 'invoice' as const, initialTotal: 46200.59, initialStartDate: '2027-01-14',
      onApplyPlan, onCancel: vi.fn(),
    };
    const { unmount } = render(<InstallmentPlanner {...props} />);
    confirmMock.mockResolvedValue(true);
    await user.click(screen.getByRole('combobox', { name: /Способ расчёта/ }));
    await user.click(screen.getByRole('option', { name: 'Дважды в месяц' }));
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(save).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Число месяца для платежа 1')).toHaveProperty('value', '15');
    expect(screen.getByLabelText('Число месяца для платежа 2')).toHaveProperty('value', '30');
    await user.type(screen.getByLabelText('Сумма 1'), '11500');
    await user.type(screen.getByLabelText('Сумма 2'), '10000');
    expect(screen.getByText('28.02.2027')).toBeTruthy();
    expect(screen.getByText('15.03.2027')).toBeTruthy();
    expect(screen.getByRole('row', { name: /15.03.2027.*3 200,59/ })).toBeTruthy();
    expect(onApplyPlan).not.toHaveBeenCalled();
    await user.click(save);
    await waitFor(() => expect(onApplyPlan).toHaveBeenCalledOnce());
    const plan = onApplyPlan.mock.calls[0][0];
    expect(plan).toMatchObject({
      isManual: true, total: 46200.59, toPay: 46200.59, months: 5,
      items: [
        { date: '2027-01-15', payment: 11500 },
        { date: '2027-01-30', payment: 10000 },
        { date: '2027-02-15', payment: 11500 },
        { date: '2027-02-28', payment: 10000 },
        { date: '2027-03-15', payment: 3200.59, balance: 0 },
      ],
    });
    expect(calculateInstallmentMock).not.toHaveBeenCalled();
    unmount();
    render(<InstallmentPlanner {...props} initialPlan={plan} />);
    expect(screen.getByLabelText('Сумма платежа 5')).toHaveProperty('value', '3 200,59');
    fireEvent.change(screen.getByLabelText('Сумма платежа 2'), { target: { value: '9500' } });
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Сумма платежа 5')).toHaveProperty('value', '3 200,59');
  });

  it('allows custom days and a manual correction without saving or posting from the calculator', async () => {
    const user = userEvent.setup();
    const onSavePayments = vi.fn();
    render(<InstallmentPlanner mode="calculator" initialTotal={27000} initialStartDate="2026-12-20"
      canSavePayments={false} clients={[]} onSavePayments={onSavePayments} />);
    await user.click(screen.getByRole('combobox', { name: /Способ расчёта/ }));
    await user.click(screen.getByRole('option', { name: 'Дважды в месяц' }));
    fireEvent.change(screen.getByLabelText('Число месяца для платежа 2'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Сумма 1'), { target: { value: '12000' } });
    fireEvent.change(screen.getByLabelText('Сумма 2'), { target: { value: '9000' } });
    await user.click(screen.getByRole('button', { name: 'Изменить отдельные платежи' }));
    expect(screen.getByLabelText('Дата платежа 1', { selector: 'input' })).toHaveProperty('value', '2026-12-25');
    expect(screen.getByLabelText('Сумма платежа 1')).toHaveProperty('value', '9 000,00');
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
    expect(onSavePayments).not.toHaveBeenCalled();
  });

  it('shows a calendar discrepancy without allowing an automatic overwrite of the stored plan', () => {
    const initialPlan = {
      total: 10000, downPayment: 0, annualRate: 0, months: 1, startDate: '2026-11-20', toPay: 10000, overpay: 0,
      items: [{ sequence: 1, date: '2026-11-20', principal: 9800, payment: 9800, interest: 0, balance: 200 }],
    };
    render(<InstallmentPlanner mode="invoice" initialTotal={10000} initialPlan={initialPlan}
      onApplyPlan={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain('По графику 9 800,00');
    expect(screen.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Сумма счета')).toHaveProperty('value', '10 000,00');
    expect(calculateInstallmentMock).not.toHaveBeenCalled();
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
