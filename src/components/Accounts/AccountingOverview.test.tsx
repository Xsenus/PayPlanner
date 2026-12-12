import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountingOverview } from './AccountingOverview';

const api = vi.hoisted(() => ({ getActsSummary: vi.fn(), getInvoicesSummary: vi.fn() }));
vi.mock('../../services/api', () => ({ apiService: api }));
vi.mock('../../hooks/useDocumentDeliveryOwner', () => {
  const capture = () => ({ isCurrent: () => true });
  return { useDocumentDeliveryOwner: () => ({ capture }) };
});

const empty = { amount: 0, count: 0 };
const sample = { count: 2, amount: 279.36 };
const invoice = { total: sample, pending: sample, paid: empty, overdue: empty };
const acts = { created: empty, transferred: empty, signed: sample, terminated: empty, totalCount: 2, totalAmount: 279.36 };
const period = { from: '2026-02-01', to: '2026-02-28' };
const props = { ...period, scope: 'user-1', invoices: true, acts: true, onOpen: vi.fn() };
const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Сводка по документам' }));
const section = (name: string) => within(screen.getByRole('region', { name }));

describe('Сводка по документам', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getActsSummary.mockResolvedValue(acts);
    api.getInvoicesSummary.mockResolvedValue(invoice);
  });
  afterEach(cleanup);

  it('по запросу загружает только доступные журналы и различает направления счетов', async () => {
    render(<AccountingOverview {...props} acts={false} />);
    expect(api.getInvoicesSummary).not.toHaveBeenCalled();
    toggle();
    expect(await section('Доходные счета').findByText('Начислено · 2')).toBeTruthy();
    expect(await section('Расходные счета').findByText('Начислено · 2')).toBeTruthy();
    expect(api.getActsSummary).not.toHaveBeenCalled();
    for (const type of ['Income', 'Expense']) {
      expect(api.getInvoicesSummary).toHaveBeenCalledWith({ ...period, type }, { signal: expect.any(AbortSignal) });
    }
    fireEvent.click(screen.getByText('Открыть журнал «Расходные счета»'));
    expect(props.onOpen).toHaveBeenCalledWith('accountsExpense');
  });

  it('повторяет только запрос с неполными данными и сохраняет период', async () => {
    api.getInvoicesSummary.mockResolvedValueOnce({ ...invoice, pending: undefined });
    render(<AccountingOverview {...props} />);
    toggle();
    expect(await section('Акты').findByText('Подписаны · 2')).toBeTruthy();
    const income = section('Доходные счета');
    expect(await income.findByRole('alert')).toBeTruthy();
    expect(income.queryByText(/Начислено/)).toBeNull();
    fireEvent.click(income.getByText('Повторить загрузку'));
    expect(await income.findByText('Начислено · 2')).toBeTruthy();
    expect(api.getInvoicesSummary).toHaveBeenLastCalledWith({ ...period, type: 'Income' }, { signal: expect.any(AbortSignal) });
    expect(api.getInvoicesSummary).toHaveBeenCalledTimes(3);
    expect(api.getActsSummary).toHaveBeenCalledTimes(1);
  });

  it('отменяет устаревшие запросы и убирает закрытые для роли сводки', async () => {
    let finish!: (value: typeof acts) => void;
    api.getActsSummary.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<AccountingOverview {...props} invoices={false} />);
    toggle();
    rerender(<AccountingOverview {...props} invoices={false} from="2026-02-12" />);
    expect(api.getActsSummary.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => finish({ ...acts, signed: empty }));
    expect(await screen.findByText('Подписаны · 2')).toBeTruthy();
    expect(api.getInvoicesSummary).not.toHaveBeenCalled();
    rerender(<AccountingOverview {...props} scope="user-2" invoices={false} acts={false} />);
    expect(screen.queryByText('Подписаны · 2')).toBeNull();
    expect(screen.queryByText('Сводка по документам')).toBeNull();
  });
});
