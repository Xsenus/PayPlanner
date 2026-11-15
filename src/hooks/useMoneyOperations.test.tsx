import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMoneyOperations } from './useMoneyOperations';
import type { MoneyOperation, MoneyOperationsSummary } from '../types';

const { getMoneyOperationsPagedMock } = vi.hoisted(() => ({
  getMoneyOperationsPagedMock: vi.fn(),
}));

vi.mock('../services/api', () => ({
  apiService: {
    getMoneyOperationsPaged: getMoneyOperationsPagedMock,
  },
}));

const summary: MoneyOperationsSummary = {
  startBalance: 0,
  income: 0,
  expense: 0,
  endBalance: 0,
  incomeCount: 0,
  expenseCount: 0,
  bySource: [],
};

function createOperation(id: number, counterpartyName: string): MoneyOperation {
  return {
    id,
    source: 'Bank',
    direction: 'Income',
    accountingType: 'Fact',
    amount: 100,
    currency: 'RUB',
    date: '2026-04-29',
    recognitionDate: '2026-04-29',
    accountName: 'Основной счет',
    moneyAccountId: null,
    moneyAccountName: null,
    moneyAccount: null,
    counterpartyName,
    categoryName: 'Доход',
    paymentOrderNumber: null,
    purpose: null,
    paidInvoiceNumber: null,
    paidAmount: null,
    isAdvancePayment: false,
    projectName: null,
    directionName: null,
    salesPointName: null,
    paymentPriority: null,
    paidAccountName: null,
    linkedInvoiceId: null,
    linkedInvoiceNumber: null,
    linkedInvoiceDate: null,
    matchStatus: 'None',
    matchComment: null,
    matchedAt: null,
    createdAt: '2026-04-29T10:00:00Z',
    updatedAt: null,
    isReadonly: false,
    relatedPaymentId: null,
    cashOrderId: null,
    cashOrderNumber: null,
    cashOrderStatus: null,
    canCreateCashOrder: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function MoneyOperationsProbe({ search, moneyAccountId, from }: { search: string; moneyAccountId?: number; from?: string }) {
  const { items, loading, summary: result, totalConfirmed, error } = useMoneyOperations({ source: 'Bank', search, moneyAccountId, from, page: 1, pageSize: 25 });

  return (
    <div>
      <div data-testid="loading">{loading ? 'loading' : 'ready'}</div>
      <div data-testid="items">{items.map((item) => item.counterpartyName).join(', ')}</div>
      <div data-testid="balance">{totalConfirmed ? result.endBalance : '—'}</div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

describe('useMoneyOperations', () => {
  beforeEach(() => {
    getMoneyOperationsPagedMock.mockReset();
  });

  it('keeps the latest response when an older request finishes later', async () => {
    const first = deferred<{ items: MoneyOperation[]; total: number; summary: MoneyOperationsSummary }>();
    const second = deferred<{ items: MoneyOperation[]; total: number; summary: MoneyOperationsSummary }>();

    getMoneyOperationsPagedMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { rerender } = render(<MoneyOperationsProbe search="старый" />);

    await waitFor(() => expect(getMoneyOperationsPagedMock).toHaveBeenCalledTimes(1));
    const firstSignal = getMoneyOperationsPagedMock.mock.calls[0]?.[1]?.signal as AbortSignal | undefined;
    expect(firstSignal?.aborted).toBe(false);

    rerender(<MoneyOperationsProbe search="новый" />);

    await waitFor(() => expect(getMoneyOperationsPagedMock).toHaveBeenCalledTimes(2));
    const secondSignal = getMoneyOperationsPagedMock.mock.calls[1]?.[1]?.signal as AbortSignal | undefined;
    expect(firstSignal?.aborted).toBe(true);
    expect(secondSignal?.aborted).toBe(false);

    await act(async () => {
      second.resolve({
        items: [createOperation(2, 'Новый клиент')],
        total: 1,
        summary,
      });
      await Promise.resolve();
    });

    expect(screen.getByTestId('items').textContent).toBe('Новый клиент');
    expect(screen.getByTestId('loading').textContent).toBe('ready');

    await act(async () => {
      first.resolve({
        items: [createOperation(1, 'Старый клиент')],
        total: 1,
        summary,
      });
      await Promise.resolve();
    });

    expect(screen.getByTestId('items').textContent).toBe('Новый клиент');
  });

  it('shows only the confirmed account and period and retains an error for the current read', async () => {
    type Result = { items: MoneyOperation[]; total: number; summary: MoneyOperationsSummary };
    const next = deferred<Result>();
    const retry = deferred<Result>();
    getMoneyOperationsPagedMock
      .mockResolvedValueOnce({ items: [createOperation(1, 'Старый счёт')], total: 1, summary: { ...summary, endBalance: 987 } })
      .mockReturnValueOnce(next.promise)
      .mockReturnValueOnce(retry.promise);
    const { rerender } = render(<MoneyOperationsProbe search="" moneyAccountId={7} from="2026-11-01" />);
    await waitFor(() => expect(screen.getByTestId('balance').textContent).toBe('987'));

    rerender(<MoneyOperationsProbe search="" moneyAccountId={8} from="2026-11-02" />);
    expect(screen.getByTestId('items').textContent).toBe('');
    expect(screen.getByTestId('balance').textContent).toBe('—');
    expect(screen.getByTestId('loading').textContent).toBe('loading');
    await act(async () => next.reject(new Error('Журнал временно недоступен.')));
    expect(screen.getByRole('alert').textContent).toBe('Журнал временно недоступен.');
    expect(screen.getByTestId('loading').textContent).toBe('ready');

    rerender(<MoneyOperationsProbe search="" moneyAccountId={8} from="2026-11-03" />);
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => retry.resolve({ items: [createOperation(2, 'Текущий счёт')], total: 1, summary: { ...summary, endBalance: 548 } }));
    expect(screen.getByTestId('items').textContent).toBe('Текущий счёт');
    expect(screen.getByTestId('balance').textContent).toBe('548');
  });

  it('aborts the active request when the hook unmounts', async () => {
    const pending = deferred<{ items: MoneyOperation[]; total: number; summary: MoneyOperationsSummary }>();
    getMoneyOperationsPagedMock.mockReturnValue(pending.promise);

    const { unmount } = render(<MoneyOperationsProbe search="активный" />);

    await waitFor(() => expect(getMoneyOperationsPagedMock).toHaveBeenCalledTimes(1));
    const signal = getMoneyOperationsPagedMock.mock.calls[0]?.[1]?.signal as AbortSignal | undefined;
    expect(signal?.aborted).toBe(false);

    unmount();

    expect(signal?.aborted).toBe(true);
  });
});
