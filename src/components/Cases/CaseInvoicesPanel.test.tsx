import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PagedResult } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { Invoice } from '../../types';
import { CaseInvoicesPanel } from './CaseInvoicesPanel';

const api = vi.hoisted(() => ({
  getInvoices: vi.fn(), getInvoicesSummary: vi.fn(), getCaseFinance: vi.fn(), getPaymentsV2: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: api }));

function invoice(values: Partial<Invoice> = {}): Invoice {
  return {
    id: 508, invoiceEntityId: 92, clientCaseId: 15, number: 'А-15', date: '2026-10-12',
    amount: 15250.5, type: 'Income', clientName: 'Иванов Иван', createdAt: '2026-10-12T18:27:00Z',
    status: 'Processing', isPaid: false, paidAmount: 9244, outstandingAmount: 6006.5,
    paymentStatusName: 'Оплачен частично', description: 'Лишние сведения', ...values,
  };
}

const page = (items: Invoice[], current = 1, total = items.length): PagedResult<Invoice> =>
  ({ items, page: current, pageSize: 10, total });

function pendingRead() {
  let finish!: (result: PagedResult<Invoice>) => void;
  const request = new Promise<PagedResult<Invoice>>(resolve => { finish = resolve; });
  api.getInvoices.mockReturnValueOnce(request);
  return finish;
}

describe('CaseInvoicesPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    return documentCopyTestSession().restore;
  });

  afterEach(() => {
    expect(api.getCaseFinance).not.toHaveBeenCalled();
    expect(api.getPaymentsV2).not.toHaveBeenCalled();
    expect(api.getInvoicesSummary).not.toHaveBeenCalled();
  });

  it('shows only invoice details, opens the representative record and supports linked cases', async () => {
    api.getInvoices.mockResolvedValue(page([
      invoice(),
      invoice({ id: 509, number: 'Б-8', clientCaseId: 77, clientCaseIds: [77, 15], type: 'Expense',
        clientName: null, legalEntityName: 'ООО Восток' }),
      invoice({ id: 510, number: 'В-4', clientCaseId: null, counterpartyName: 'Контрагент',
        clientCases: [{ id: 15, title: 'Дело', status: 'Open', createdAt: '2026-01-01' }] }),
    ]));
    render(<CaseInvoicesPanel caseId={15} />);
    const link = await screen.findByRole('link', { name: 'Счёт №А-15' });
    expect(link.getAttribute('href')).toBe('/invoices/508');
    expect(api.getInvoices).toHaveBeenCalledExactlyOnceWith({ caseId: 15, page: 1, pageSize: 10 }, { signal: expect.any(AbortSignal) });
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(screen.getByText('Иванов Иван')).toBeTruthy();
    expect(screen.getByText('ООО Восток')).toBeTruthy();
    expect(screen.getByText('Контрагент')).toBeTruthy();
    expect(screen.getAllByText('12.10.2026 · Доходный')).toHaveLength(2);
    expect(screen.getByText('12.10.2026 · Расходный')).toBeTruthy();
    const text = document.body.textContent?.replace(/\s/g, '');
    expect(text).toContain('15250,50₽');
    expect(text).not.toMatch(/9244|6006|оплачен|остаток|Processing|Лишниесведения/i);
    expect(screen.queryByRole('button', { name: 'Создать счёт' })).toBeNull();
  });

  it('offers creation in the empty state only while the parent allows it', async () => {
    const create = vi.fn();
    api.getInvoices.mockResolvedValue(page([]));
    const view = render(<CaseInvoicesPanel caseId={15} onCreateInvoice={create} />);
    expect(await screen.findByText('Нет доступных счетов по делу.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Создать счёт' }));
    expect(create).toHaveBeenCalledOnce();
    view.rerender(<CaseInvoicesPanel caseId={15} />);
    expect(screen.queryByRole('button', { name: 'Создать счёт' })).toBeNull();
    expect(api.getInvoices).toHaveBeenCalledOnce();
  });

  it('requests server pages and resets to the first page on case change', async () => {
    const first = Array.from({ length: 10 }, (_, i) => invoice({ id: 100 + i, number: String(100 + i) }));
    api.getInvoices.mockResolvedValueOnce(page(first, 1, 11)).mockResolvedValueOnce(page([invoice()], 2, 11));
    const view = render(<CaseInvoicesPanel caseId={15} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    expect(screen.queryByRole('link', { name: 'Счёт №100' })).toBeNull();
    expect(await screen.findByRole('link', { name: 'Счёт №А-15' })).toBeTruthy();
    expect(api.getInvoices.mock.calls[1][0]).toEqual({ caseId: 15, page: 2, pageSize: 10 });
    const finish = pendingRead();
    view.rerender(<CaseInvoicesPanel caseId={16} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(api.getInvoices.mock.calls[2][0]).toEqual({ caseId: 16, page: 1, pageSize: 10 });
    await act(async () => finish(page([invoice({ clientCaseId: 16, number: 'А-16' })])));
    expect(screen.getByRole('link', { name: 'Счёт №А-16' })).toBeTruthy();
  });

  it('returns to the last available page after the server clamps a vanished page', async () => {
    const first = Array.from({ length: 10 }, (_, i) => invoice({ id: 100 + i, number: String(100 + i) }));
    api.getInvoices.mockResolvedValueOnce(page(first, 1, 11))
      .mockResolvedValueOnce(page([invoice({ number: 'Промежуточный' })]))
      .mockResolvedValueOnce(page([invoice({ number: 'Итоговый' })]));
    render(<CaseInvoicesPanel caseId={15} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    await screen.findByRole('link', { name: 'Счёт №Итоговый' });
    expect(api.getInvoices.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 1]);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['reload', 'case', 'unmount'])('ignores late results after %s even if the transport ignores abort', async change => {
    const finish = pendingRead();
    const view = render(<CaseInvoicesPanel caseId={15} />);
    const { signal } = api.getInvoices.mock.calls[0][1];
    const caseId = change === 'case' ? 16 : 15;
    api.getInvoices.mockResolvedValue(page([invoice({ clientCaseId: caseId, number: 'Новый' })]));
    if (change === 'case') view.rerender(<CaseInvoicesPanel caseId={16} />);
    else if (change === 'reload') fireEvent.click(screen.getByRole('button', { name: 'Обновить счета' }));
    else view.unmount();
    expect(signal.aborted).toBe(true);
    if (change !== 'unmount') await screen.findByRole('link', { name: 'Счёт №Новый' });
    await act(async () => finish(page([invoice({ number: 'Старый' })])));
    expect(screen.queryByText(/Старый/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    if (change !== 'unmount') expect(screen.getByRole('link', { name: 'Счёт №Новый' })).toBeTruthy();
  });

  it('clears previously visible data on denial, hides creation and retries without showing server details', async () => {
    api.getInvoices.mockResolvedValueOnce(page([invoice()])).mockRejectedValueOnce(new Error('HTTP 403 - private details'))
      .mockResolvedValueOnce(page([]));
    render(<CaseInvoicesPanel caseId={15} onCreateInvoice={vi.fn()} />);
    await screen.findByRole('link');
    fireEvent.click(screen.getByRole('button', { name: 'Обновить счета' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(screen.queryByText(/private details/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Создать счёт' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку счетов' }));
    expect(await screen.findByText('Нет доступных счетов по делу.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Создать счёт' })).toBeTruthy();
  });

  it.each([
    page([invoice({ clientCaseId: 99 })]), page([invoice({ id: -2 })]), page([invoice(), invoice()]),
    page([invoice({ amount: NaN })]), page([invoice()], 2, 11), { items: null },
  ])('rejects a malformed or unrelated page %#', async response => {
    api.getInvoices.mockResolvedValue(response);
    render(<CaseInvoicesPanel caseId={15} />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('Иванов Иван')).toBeNull();
  });

  it('never sends an unfiltered request for a missing case', () => {
    render(<CaseInvoicesPanel caseId={0} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(api.getInvoices).not.toHaveBeenCalled();
  });
});
