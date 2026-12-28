import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiService, type InvoiceServiceChangeDto } from '../../services/api';
import type { Invoice, ServiceDictionaryItem } from '../../types';
import { InvoiceServiceReview } from './InvoiceServiceReview';

const lineItems = [3, 4].map(id => ({ id, sourceKey: `db:${id}`, name: 'Услуга', price: 300, quantity: 5, unit: 'шт' }));
const invoice = {
  id: 91, lineItems, acts: [{ id: 8, lineItems: lineItems.map(i => ({ ...i, invoiceLineItemId: i.id })) }],
} as Invoice;
const services = [{ id: 22, isActive: true, unit: 'шт', name: 'Консультация' }] as ServiceDictionaryItem[];
const data: InvoiceServiceChangeDto = {
  invoicePaymentId: 91, lineId: 4, sourceVersion: 'v1', name: 'Услуга', quantity: 5, unit: 'шт',
  price: 300, vatRate: null, serviceId: null, eligible: true, request: null,
  allocations: [{ actId: 8, number: 'А-8', quantity: 3 }, { actId: 9, number: 'А-9', quantity: 2 }],
};
const request: NonNullable<InvoiceServiceChangeDto['request']> = {
  id: 'r1', status: 'pending', sourceName: 'Услуга', targetName: 'Консультация', targetServiceId: 22, reason: 'Исправление',
  decisionComment: null, canReview: false, canWithdraw: true, waitingForReviewer: true, outdated: false,
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
function select(value: string, name = 'Позиция счёта') {
  fireEvent.change(document.querySelector(`select[aria-label="${name}"]`)!, { target: { value } });
}
const title = 'Замена услуги в счёте и актах';
function show() {
  const refresh = vi.fn();
  render(<InvoiceServiceReview invoice={invoice} services={services} disabled={false} onApproved={refresh} />);
  fireEvent.click(button(title));
  return refresh;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('Замена услуги в счёте и частичных актах', () => {
  it('выбирает сохранённую строку, повторяет ту же заявку и разрешает её отозвать', async () => {
    const get = vi.spyOn(apiService, 'getServiceChange').mockResolvedValue(data);
    const post = vi.spyOn(apiService, 'proposeServiceChange').mockRejectedValueOnce(new Error('private'))
      .mockImplementation(async (_, __, input) => ({ ...data, request: { ...request, id: input.requestId } }));
    const decide = vi.spyOn(apiService, 'decideServiceChange').mockImplementation(async (_, __, id) =>
      ({ ...data, request: { ...request, id, status: 'withdrawn', waitingForReviewer: false } }));
    const refresh = show();
    expect(get).not.toHaveBeenCalled();
    select('4');
    await screen.findByText('Акт № А-8 · 3 шт');
    expect(screen.getByText('Акт № А-9 · 2 шт')).toBeTruthy();
    expect(get).toHaveBeenCalledWith(91, 4, expect.any(AbortSignal));
    select('22', 'Новая услуга');
    const send = 'Передать на согласование';
    expect(button(send).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Причина замены'), { target: { value: 'Исправление' } });
    fireEvent.click(button(send));
    await screen.findByRole('alert');
    expect(screen.queryByText('private')).toBeNull();
    fireEvent.click(button(send));
    await screen.findByText(/Нет независимого/);
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    expect(post.mock.calls[0][2]).toMatchObject({ targetName: 'Консультация', targetServiceId: 22, sourceVersion: 'v1' });
    expect(screen.queryByText('Согласовать замену')).toBeNull();
    fireEvent.click(button('Отозвать заявку'));
    await screen.findByText('Заявка отозвана');
    expect(decide).toHaveBeenCalledWith(91, 4, post.mock.calls[0][2].requestId, 'withdraw', null);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('отбрасывает поздний результат первой одноимённой позиции и ошибку после закрытия', async () => {
    let finish!: (value: InvoiceServiceChangeDto) => void;
    let fail!: (reason: Error) => void;
    vi.spyOn(apiService, 'getServiceChange')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(data)
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce(data);
    show();
    select('3'); select('4');
    await screen.findByText('Акт № А-8 · 3 шт');
    await act(async () => finish({ ...data, lineId: 3, name: 'Поздний ответ' }));
    expect(screen.queryByText(/Поздний ответ/)).toBeNull();
    fireEvent.click(button('Обновить данные'));
    fireEvent.click(button('Свернуть замену услуги'));
    fireEvent.click(button(title));
    select('4');
    await screen.findByText('Акт № А-8 · 3 шт');
    await act(async () => fail(new Error('Ошибка')));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([true, false])('проверяет актуальность перед решением, устарела = %s', async outdated => {
    const review = { ...request, canReview: true, canWithdraw: false, waitingForReviewer: false, outdated };
    vi.spyOn(apiService, 'getServiceChange').mockResolvedValue({ ...data, request: review });
    const decide = vi.spyOn(apiService, 'decideServiceChange').mockResolvedValue({
      ...data, request: { ...review, status: outdated ? 'rejected' : 'approved', canReview: false },
    });
    const refresh = show();
    select('4');
    await screen.findByText('На согласовании');
    expect(button('Согласовать замену').disabled).toBe(outdated);
    expect(button('Отклонить с комментарием').disabled).toBe(true);
    if (outdated) fireEvent.change(screen.getByLabelText('Комментарий к решению'), { target: { value: 'Уточните' } });
    fireEvent.click(button(outdated ? 'Отклонить с комментарием' : 'Согласовать замену'));
    await waitFor(() => expect(decide).toHaveBeenCalledWith(91, 4, 'r1', outdated ? 'reject' : 'approve', outdated ? 'Уточните' : null));
    await screen.findByText(outdated ? 'Заявка отклонена' : 'Замена согласована');
    expect(refresh).toHaveBeenCalledTimes(outdated ? 0 : 1);
  });

  it('не предлагает менять документ без надёжной связи', () => {
    render(<InvoiceServiceReview invoice={{ ...invoice, lineItems: lineItems.map(i => ({ ...i, sourceKey: 'legacy:0' })) }}
      services={services} disabled={false} onApproved={vi.fn()} />);
    expect(screen.queryByText(title)).toBeNull();
  });
});
