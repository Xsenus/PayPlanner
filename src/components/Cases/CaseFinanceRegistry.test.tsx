import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpFailure, apiService } from '../../services/api';
import type { CaseFinanceRegistryPage, CaseFinanceRegistryRow } from '../../types';
import { CaseFinanceRegistry } from './CaseFinanceRegistry';

vi.mock('../../services/api', () => ({
  apiService: { getCaseFinanceRegistry: vi.fn() },
  ApiHttpFailure: class extends Error {
    constructor(public readonly status: number, message: string) { super(message); }
  },
}));

const read = vi.mocked(apiService.getCaseFinanceRegistry);
const capture = () => ({ isCurrent: () => true });
const onAccessDenied = vi.fn();
const props = { caseId: 7, capture, onAccessDenied };
const a = { companyId: 1, companyName: 'ООО Первый' };
const b = { companyId: 2, companyName: 'ООО Второй' };
const legacy = { companyId: 0, companyName: 'Без компании' };
const income = { accrued: 1410, paid: 1030.5, outstanding: 379.5, actual: 1000, difference: 30.5 };
const expense = { accrued: 80, paid: 80, outstanding: 0, actual: 80, difference: 0 };
const totals = [{ ...a, income, expense }, { ...b, income: expense, expense: { ...income, actual: 1050, difference: -19.5 } }];
const first: CaseFinanceRegistryRow = {
  ...a, key: 'payment:11', kind: 'payment', documentId: 11, number: 'П-11', title: 'Первый взнос',
  date: '2026-03-01', direction: 'Income', status: 'В обработке', amount: 110, paid: 50, outstanding: 60, currency: 'RUB',
};
const second: CaseFinanceRegistryRow = {
  ...first, ...b, key: 'act:29', kind: 'act', documentId: 29, number: 'А-29', title: 'Услуги',
  direction: 'Expense', amount: 120, paid: null, outstanding: null, status: 'На согласовании',
};
const page = (items: CaseFinanceRegistryRow[], extra: Partial<CaseFinanceRegistryPage> = {}): CaseFinanceRegistryPage => ({
  page: 1, pageSize: 20, total: items.length, caseId: 7, items, limited: false, companies: [a, b, legacy], totals: [], ...extra,
});
const many = Array.from({ length: 20 }, (_, i) => ({ ...first, key: `payment:${100 + i}`, documentId: 100 + i, number: String(100 + i) }));
const button = (name: string) => screen.getByRole('button', { name });
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const date = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
function select(name: RegExp, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}

beforeEach(() => {
  read.mockReset().mockResolvedValue(page([first, second], { totals }));
  onAccessDenied.mockReset();
});

describe('case finance document registry', () => {
  it('uses the server reconciliation for each company across all pages and never adds document amounts', async () => {
    read.mockResolvedValueOnce(page(many, { total: 21, limited: true, totals }))
      .mockResolvedValueOnce(page([second], { total: 21, page: 2, limited: true, totals }));
    render(<CaseFinanceRegistry {...props} />);
    expect(screen.getByRole('status').textContent).toContain('Загрузка');
    const one = within(await screen.findByRole('table', { name: a.companyName }));
    const two = within(screen.getByRole('table', { name: b.companyName }));
    expect(one.getByText('Начислено').closest('tr')?.textContent).toMatch(/1\s*410\s*₽.*80\s*₽/u);
    expect(one.getByText('Разница').closest('tr')?.textContent).toMatch(/30,50\s*₽.*0\s*₽/u);
    expect(two.getByText('Разница').closest('tr')?.textContent).toMatch(/0\s*₽.*-19,50\s*₽/u);
    expect(screen.getByRole('note').textContent).toContain('неполной');
    expect(screen.getByText('1–20 из 21')).toBeTruthy();
    fireEvent.click(button('Вперёд'));
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryAllByRole('table')).toHaveLength(0);
    expect(await screen.findByText('21–21 из 21')).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/acts/29');
    expect(screen.getByRole('table', { name: a.companyName }).textContent).toMatch(/1\s*410/u);
    expect(read.mock.calls[1][1]).toMatchObject({ page: 2, pageSize: 20 });
    read.mockResolvedValueOnce(page([first], { pageSize: 10 }));
    select(/Строк на странице/u, '10');
    expect(read.mock.calls[2][1]).toMatchObject({ page: 1, pageSize: 10 });
    expect(await screen.findByText('1–1 из 1')).toBeTruthy();
  });

  it('uses explicit document types and destinations, with no case attribution or invented values for client documents', async () => {
    read.mockResolvedValue(page([first, second,
      { ...first, key: 'invoice:11', kind: 'invoice', number: 'С-1', title: '{"serviceId":123}' },
      { ...first, key: 'accrual:15', kind: 'accrual', number: 'Н-1', documentId: 15 },
      { ...first, key: 'contract:16', kind: 'contract', number: 'Д-16', documentId: 16 },
      { ...first, key: 'operation:11', kind: 'operation', number: 'О-11', title: 'Валютный платёж', currency: 'USD' },
      { ...first, ...legacy, key: 'poa:7', kind: 'powerOfAttorney', documentId: null, number: null, amount: null,
        date: null, title: 'Представительство', direction: null, status: null, outstanding: null, paid: null },
    ]));
    render(<CaseFinanceRegistry {...props} />);
    await screen.findByText('Представительство');
    expect(screen.getAllByRole('link').map(anchor => anchor.getAttribute('href'))).toEqual([
      '/payments/11', '/acts/29', '/invoices/11', '/payments/15', '/contracts/16',
    ]);
    const poa = within(screen.getByText('Представительство').closest('li')!);
    expect(poa.getByText(/без привязки к делу/u)).toBeTruthy();
    expect(poa.getByText('Без даты')).toBeTruthy();
    expect(poa.getByText('—')).toBeTruthy();
    expect(screen.queryByText(/serviceId/u)).toBeNull();
    expect(poa.queryByText(/Доход|Расход|₽/u)).toBeNull();
    expect(screen.getByText('Валютный платёж').closest('li')?.textContent).toContain('$');
  });

  it('applies date, search, type, legacy company and sorting on the server, blocks an invalid period and resets', async () => {
    read.mockResolvedValueOnce(page(many, { total: 21 })).mockResolvedValueOnce(page([second], { page: 2, total: 21 }))
      .mockResolvedValue(page([]));
    render(<CaseFinanceRegistry {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    await screen.findByText(second.title);
    search('  СЧ ');
    search('  СЧ-5  ');
    expect(screen.queryByText(second.title)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    await screen.findByText('По выбранным условиям записей нет.');
    expect(read.mock.calls[2][1]).toMatchObject({ page: 1, search: 'СЧ-5' });
    select(/Компания/u, legacy.companyName);
    fireEvent.click(button('Счета'));
    select(/Сортировка/u, 'Сначала крупные');
    date('Период с', '2026-03-01');
    date('Период по', '2026-03-01');
    expect(read.mock.calls.at(-1)?.[1]).toMatchObject({
      kind: 'invoice', companyId: 0, sort: 'amountDesc', page: 1, search: 'СЧ-5', from: '2026-03-01', to: '2026-03-01',
    });
    const count = read.mock.calls.length;
    date('Период с', '2026-03-02');
    expect(screen.getByRole('alert').textContent).toContain('позже');
    expect(read).toHaveBeenCalledTimes(count);
    fireEvent.click(button('Сбросить фильтры'));
    expect(await screen.findByText('Нет доступных записей по делу.')).toBeTruthy();
    expect(read.mock.calls.at(-1)?.[1]).toEqual({ page: 1, pageSize: 20, sort: 'dateDesc' });
  });

  it('does not republish a stale result for a different filter, case or session', async () => {
    let finish!: (value: CaseFinanceRegistryPage) => void;
    const pending = new Promise<CaseFinanceRegistryPage>(resolve => { finish = resolve; });
    read.mockReturnValueOnce(pending).mockResolvedValueOnce(page([second])).mockReturnValueOnce(pending);
    let valid = true;
    const owner = () => ({ isCurrent: () => valid });
    const view = render(<CaseFinanceRegistry {...props} capture={owner} />);
    fireEvent.click(button('Акты'));
    expect(read.mock.calls[0][2]?.signal?.aborted).toBe(true);
    await screen.findByText(second.title);
    view.rerender(<CaseFinanceRegistry {...props} caseId={8} capture={owner} />);
    expect(screen.queryByText(second.title)).toBeNull();
    expect(button('Все записи').getAttribute('aria-pressed')).toBe('true');
    valid = false;
    await act(async () => finish(page([first], { caseId: 8 })));
    expect(screen.queryByText(first.title)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([401, 403, 404])('clears rows, totals and company choices after HTTP %i', async status => {
    read.mockResolvedValueOnce(page([first, second], { totals })).mockRejectedValueOnce(new ApiHttpFailure(status, 'private'));
    render(<CaseFinanceRegistry {...props} />);
    await screen.findByText(first.title);
    select(/Компания/u, b.companyName);
    expect((await screen.findByRole('alert')).textContent).toContain('Нет доступа');
    expect(onAccessDenied).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Первый|Второй|private/u)).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('fails closed on another case, mismatched company, duplicate keys and invalid money, and supports retry', async () => {
    read.mockResolvedValueOnce(page([first], { caseId: 12 }))
      .mockResolvedValueOnce(page([{ ...first, companyId: 99 }]))
      .mockResolvedValueOnce(page([first, first]))
      .mockResolvedValueOnce(page([first], { totals: [{ ...a, income, expense: { ...expense, difference: NaN } }] }))
      .mockRejectedValueOnce(new ApiHttpFailure(503, 'private payload'));
    render(<CaseFinanceRegistry {...props} />);
    for (let i = 0; i < 5; i++) {
      const retry = await screen.findByRole('button', { name: 'Повторить загрузку' });
      expect(screen.queryByText(/Первый|private/u)).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
      fireEvent.click(retry);
    }
    await screen.findByText(first.title);
    expect(onAccessDenied).not.toHaveBeenCalled();
    select(/Компания/u, b.companyName);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('recovers when a page disappears from the server selection', async () => {
    read.mockResolvedValueOnce(page(many, { total: 21 })).mockResolvedValueOnce(page([], { total: 5, page: 2 }));
    render(<CaseFinanceRegistry {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(read.mock.calls[2][1].page).toBe(1);
    expect(await screen.findByText(first.title)).toBeTruthy();
  });
});
