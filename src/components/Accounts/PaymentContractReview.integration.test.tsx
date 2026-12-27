import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvoiceDocumentLinks } from './InvoiceDocumentLinks';
import { apiService, type PaymentContractRequest, type PaymentContractReviewDto, type PaymentServiceReviewDto } from '../../services/api';

const data: PaymentContractReviewDto = {
  sourceVersion: 'original', fromNumber: 'Д-1', paidAmount: 1000, moreOptions: true, latest: null,
  options: [{ id: 8, number: 'Д-2', date: '2026-12-20', version: 'target' }],
};
const request: PaymentContractRequest = {
  id: 'r1', status: 'pending', fromNumber: 'Д-1', toNumber: 'Д-2', reason: 'Проверено',
  requestedAt: '2026-12-21T00:00:00Z', decidedAt: null, decisionComment: null,
  canReview: false, canWithdraw: true, waitingForReviewer: true, outdated: false,
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
async function openLinks(allowed = true) {
  const submit = vi.fn();
  render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
    <InvoiceDocumentLinks invoiceId={91} read={async () => ({
      invoice: { id: 91, kind: 'invoice', number: 'С-1', handling: 'draft', contractIds: [7] },
      payments: [{ id: 4, kind: 'payment', number: null, handling: 'correction', contractIds: [7], canRequestPaymentReview: allowed }],
      acts: [], contracts: { 7: 'Д-1' }, truncated: false,
    })} />
  </form>);
  fireEvent.click(button('Связанные документы'));
  await screen.findByText('Платёж #4');
  return submit;
}
const show = () => fireEvent.click(button('Замена договора платежа'));

afterEach(() => { vi.restoreAllMocks(); });

describe('Payment contract review in a saved invoice', () => {
  it('does not advertise an inaccessible review or load it in the background', async () => {
    const get = vi.spyOn(apiService, 'getPaymentContractReview').mockResolvedValue(data);
    await openLinks(false);
    expect(screen.queryByText('Замена договора платежа')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('searches on Enter without invoice submit, retries one request and allows withdrawal', async () => {
    const get = vi.spyOn(apiService, 'getPaymentContractReview').mockResolvedValue(data);
    const post = vi.spyOn(apiService, 'proposePaymentContract').mockRejectedValueOnce(new Error('private')).mockResolvedValue(request);
    const decide = vi.spyOn(apiService, 'decidePaymentContract').mockResolvedValue({ ...request, status: 'withdrawn', waitingForReviewer: false });
    const submit = await openLinks();
    expect(get).not.toHaveBeenCalled();
    show();
    await screen.findByText(/Показаны первые 25/);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Д-2' } });
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false);
    await waitFor(() => expect(button('Найти').disabled).toBe(false));
    expect(get).toHaveBeenLastCalledWith(91, 4, 'Д-2', expect.any(AbortSignal));
    fireEvent.change(document.querySelector('select[aria-label="Новый договор"]')!, { target: { value: '8' } });
    expect(button('Передать на согласование').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Причина замены'), { target: { value: ' Проверено ' } });
    fireEvent.click(button('Передать на согласование'));
    await screen.findByRole('alert');
    expect(screen.queryByText('private')).toBeNull();
    fireEvent.click(button('Передать на согласование'));
    await screen.findByText(/Нет независимого/);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    expect(post.mock.calls[0]).toEqual([91, 4, {
      sourceVersion: 'original', targetContractId: 8, targetVersion: 'target', reason: 'Проверено', requestId: expect.any(String),
    }]);
    expect(screen.queryByText('Согласовать')).toBeNull();
    fireEvent.click(button('Отозвать заявку'));
    await screen.findByText('Заявка отозвана');
    expect(decide).toHaveBeenCalledWith(91, 4, 'r1', 'withdrawn', null);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([true, false])('only lets an independent reviewer approve fresh data, outdated=%s', async outdated => {
    const pending = { ...request, canReview: true, canWithdraw: false, waitingForReviewer: false, outdated };
    vi.spyOn(apiService, 'getPaymentContractReview').mockResolvedValue({ ...data, latest: pending });
    const decide = vi.spyOn(apiService, 'decidePaymentContract').mockResolvedValue({
      ...pending, status: outdated ? 'rejected' : 'approved', canReview: false, decidedAt: '2026-12-22T00:00:00Z',
    });
    const submit = await openLinks();
    show();
    await screen.findByText('На согласовании');
    expect(screen.queryByText('Отозвать заявку')).toBeNull();
    expect(button('Отклонить').disabled).toBe(true);
    if (outdated) {
      expect(button('Согласовать').disabled).toBe(true);
      fireEvent.change(screen.getByLabelText('Комментарий для автора'), { target: { value: 'Уточнить' } });
      fireEvent.click(button('Отклонить'));
      await screen.findByText('Заявка отклонена');
      expect(decide).toHaveBeenCalledWith(91, 4, 'r1', 'rejected', 'Уточнить');
    } else {
      fireEvent.click(button('Согласовать'));
      await screen.findByText('Замена согласована');
      expect(decide).toHaveBeenCalledWith(91, 4, 'r1', 'approved', null);
      fireEvent.click(button('Свернуть заявку'));
      expect(screen.getByText('Согласована замена договора')).toBeTruthy();
      expect(screen.getByText('№ Д-1 → № Д-2')).toBeTruthy();
      expect(screen.queryByRole('searchbox')).toBeNull();
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['act', 'payment'] as const)('never displays a different invoice or a missing %s after a late relink', async source => {
    const get = vi.spyOn(apiService, 'getInvoiceLinksFrom')
      .mockResolvedValueOnce({
        invoice: { id: 71, kind: 'invoice', number: 'OTHER', handling: 'draft', contractIds: [] },
        acts: [{ id: 5, kind: 'act', number: 'UNRELATED', handling: 'draft', contractIds: [] }],
        payments: [{ id: 5, kind: 'payment', number: 'PRIVATE', handling: 'correction', contractIds: [] }],
        contracts: {}, truncated: false,
      })
      .mockResolvedValueOnce({
        invoice: { id: 72, kind: 'invoice', number: 'STALE', handling: 'draft', contractIds: [] },
        acts: [], payments: [], contracts: {}, truncated: false,
      });
    render(<InvoiceDocumentLinks documentId={5} invoiceId={72} source={source} />);
    fireEvent.click(button('Связанные документы'));
    await screen.findByRole('alert');
    expect(screen.queryByText(/OTHER|UNRELATED|PRIVATE/)).toBeNull();
    fireEvent.click(button('Повторить'));
    await screen.findByRole('alert');
    expect(screen.queryByText(/STALE/)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('shows the saved approval without granting a read-only user any decision controls', async () => {
    vi.spyOn(apiService, 'getInvoiceLinksFrom').mockResolvedValue({
      invoice: { id: 71, kind: 'invoice', number: 'INV', handling: 'draft', contractIds: [] },
      payments: [{
        id: 5, kind: 'payment', number: 'P', handling: 'correction', contractIds: [6],
        approvedContractChange: { fromNumber: 'OLD', toNumber: 'NEW', decidedAt: '2026-12-23T17:50:00Z' },
      }],
      acts: [], contracts: { 6: 'OLD' }, truncated: false,
    });
    render(<InvoiceDocumentLinks documentId={5} invoiceId={71} source="payment" timeZoneId="Asia/Novosibirsk" />);
    fireEvent.click(button('Связанные документы'));
    expect(await screen.findByText('№ OLD → № NEW')).toBeTruthy();
    expect(screen.getByText('Договор № OLD')).toBeTruthy();
    expect(document.querySelector('time')?.textContent).toContain('00:50');
    expect(screen.queryByText('Замена договора платежа')).toBeNull();
    expect(screen.queryByText('Согласовать')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Печать корректировки' })).toBeNull();
  });

  it.each(['links', 'refresh'] as const)('keeps an outdated approval in history without offering print on %s', async reason => {
    const decidedAt = '2026-12-23T17:50:00Z';
    vi.spyOn(apiService, 'getInvoiceLinksFrom').mockResolvedValue({
      invoice: { id: 71, kind: 'invoice', number: 'INV', handling: 'draft', contractIds: [] },
      payments: [{
        id: 5, kind: 'payment', number: 'P', handling: 'correction', contractIds: [6],
        canPrintPaymentCorrection: true, canRequestPaymentReview: reason === 'refresh',
        approvedContractChange: { fromNumber: 'OLD', toNumber: 'NEW', decidedAt, outdated: reason === 'links' },
      }],
      acts: [], contracts: { 6: 'OLD' }, truncated: false,
    });
    vi.spyOn(apiService, 'getPaymentContractReview').mockResolvedValue({
      ...data, latest: {
        ...request, fromNumber: 'OLD', toNumber: 'NEW', status: 'approved', decidedAt, outdated: true,
        canWithdraw: false, waitingForReviewer: false,
      },
    });
    render(<InvoiceDocumentLinks documentId={5} invoiceId={71} source="payment" />);
    fireEvent.click(button('Связанные документы'));
    await screen.findByText('№ OLD → № NEW');
    if (reason === 'refresh') {
      expect(button('Печать корректировки')).toBeTruthy();
      show();
      await screen.findByText(/После отправки заявки данные изменились/);
      expect(screen.getByText('История согласования')).toBeTruthy();
      fireEvent.click(button('Свернуть заявку'));
    }
    expect(screen.queryByRole('button', { name: 'Печать корректировки' })).toBeNull();
    expect(screen.getByText('№ OLD → № NEW')).toBeTruthy();
    expect(screen.getByText('После согласования документы изменились. Печать недоступна.')).toBeTruthy();
    expect(screen.queryByText(/Платёж не изменён/)).toBeNull();
  });

  const correction = {
    invoicePaymentId: 71, paymentId: 5, invoiceNumber: 'INV', paymentNumber: 'PAY', paidAmount: 501.23,
    fromNumber: 'OLD', toNumber: 'НОВЫЙ <b>42</b>', decidedAt: '2026-12-23T17:50:00Z',
  };
  async function openPrint() {
    const popup = {
      document: document.implementation.createHTMLDocument(), print: vi.fn(), focus: vi.fn(), close: vi.fn(), closed: false,
    };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    vi.spyOn(apiService, 'getInvoiceLinksFrom').mockResolvedValue({
      invoice: { id: 71, kind: 'invoice', number: 'INV', handling: 'draft', contractIds: [] },
      payments: [{
        id: 5, kind: 'payment', number: 'PAY', handling: 'correction', contractIds: [6], canPrintPaymentCorrection: true,
        approvedContractChange: { fromNumber: correction.fromNumber, toNumber: correction.toNumber, decidedAt: correction.decidedAt },
      }],
      acts: [], contracts: { 6: 'OLD' }, truncated: false,
    });
    render(<InvoiceDocumentLinks documentId={5} invoiceId={71} source="payment" timeZoneId="Asia/Novosibirsk" />);
    fireEvent.click(button('Связанные документы'));
    fireEvent.click(await screen.findByRole('button', { name: 'Печать корректировки' }));
    return popup;
  }

  it('prints a separate sheet for an approved decision using fresh saved data and text nodes', async () => {
    const get = vi.spyOn(apiService, 'getPaymentContractPrint').mockResolvedValue(correction);
    const popup = await openPrint();
    await waitFor(() => expect(popup.print).toHaveBeenCalledOnce());
    expect(get).toHaveBeenCalledExactlyOnceWith(71, 5, expect.any(AbortSignal));
    const content = popup.document.body.textContent;
    expect(content).toContain('Согласованная замена договора');
    expect(content).toContain('Новый договор№ НОВЫЙ <b>42</b>');
    expect(popup.document.querySelector('b')).toBeNull();
    expect(content).toContain('Прежний договор№ OLD');
    expect(content).toContain('Счёт№ INV');
    expect(content).toContain('Платёж№ PAY');
    expect(content).toContain('501,23');
    expect(content).toContain('24.12.2026');
    expect(content).toContain('00:50');
    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
  });

  it.each(['income', 'invoice', 'contract', 'time', 'rights'] as const)('refuses to print when %s changed during load', async change => {
    const get = vi.spyOn(apiService, 'getPaymentContractPrint');
    if (change === 'rights') get.mockRejectedValue(new Error('private'));
    else get.mockResolvedValue({
      ...correction, paymentId: change === 'income' ? 14 : 5, invoicePaymentId: change === 'invoice' ? 9 : 71,
      toNumber: change === 'contract' ? 'Different' : correction.toNumber,
      decidedAt: change === 'time' ? '2026-12-23T17:50:01Z' : correction.decidedAt,
    });
    const popup = await openPrint();
    await screen.findByRole('alert');
    expect(screen.queryByText('private')).toBeNull();
    expect(popup.close).toHaveBeenCalledOnce();
    expect(popup.print).not.toHaveBeenCalled();
    expect(popup.document.body.textContent).not.toContain('501');
  });

  it.each(['closed', 'session', 'logout'] as const)('does not print a late decision after a change to the %s', async change => {
    let resolve!: (value: typeof correction) => void;
    const get = vi.spyOn(apiService, 'getPaymentContractPrint').mockImplementation(() => new Promise(done => { resolve = done; }));
    const key = 'pp.auth-session-epoch.v1';
    const epoch = localStorage.getItem(key);
    const token = localStorage.getItem('pp_token');
    try {
      localStorage.setItem('pp_token', `synthetic.${btoa(JSON.stringify({ sub: '7' }))}.test`);
      localStorage.setItem(key, 'initial-session');
      const popup = await openPrint();
      if (change === 'closed') {
        fireEvent.click(button('Связанные документы'));
        expect(get.mock.calls[0][2].aborted).toBe(true);
      } else if (change === 'logout') localStorage.removeItem('pp_token');
      else localStorage.setItem(key, 'different-session');
      await act(async () => resolve(correction));
      expect(popup.close).toHaveBeenCalledOnce();
      expect(popup.print).not.toHaveBeenCalled();
      expect(popup.document.body.textContent).not.toContain('501');
    } finally {
      if (token == null) localStorage.removeItem('pp_token');
      else localStorage.setItem('pp_token', token);
      if (epoch == null) localStorage.removeItem(key);
      else localStorage.setItem(key, epoch);
    }
  });

  it('discards a delayed response after close and shows the latest decision', async () => {
    let release!: (value: PaymentContractReviewDto) => void;
    const get = vi.spyOn(apiService, 'getPaymentContractReview')
      .mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
      .mockResolvedValueOnce({ ...data, latest: { ...request, status: 'approved', waitingForReviewer: false } });
    const submit = await openLinks();
    show();
    fireEvent.click(button('Свернуть заявку'));
    expect(get.mock.calls[0][3].aborted).toBe(true);
    show();
    await screen.findByText('Замена согласована');
    await act(async () => release(data));
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });
});

describe('Agreed service in payment links', () => {
  const change = { paymentId: 4, revision: 1, previousId: null, previousName: '', serviceId: 6,
    name: 'Анализ <b>дела</b>', decidedAt: '2026-12-24T16:01:00Z' };
  const state: PaymentServiceReviewDto = {
    paymentId: 4, version: 'one', originalId: null, originalName: '', applied: null,
    history: [], options: [{ id: 6, name: change.name, unit: 'шт' }], moreOptions: false, moreHistory: false,
  };
  const pending = { ...request, revision: 1, fromName: '', targetName: change.name, targetServiceId: 6 };
  async function openService(applied = false, canEdit = true) {
    const submit = vi.fn();
    render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
      <InvoiceDocumentLinks invoiceId={91} read={async () => ({
        invoice: { id: 91, kind: 'invoice', number: 'С-1', handling: 'draft', contractIds: [] },
        payments: [{ id: 4, kind: 'payment', number: null, handling: 'correction', contractIds: [],
          canReviewService: canEdit, canPrintService: true, serviceCorrection: applied ? change : null }],
        acts: [], contracts: {}, truncated: false,
      })} />
    </form>);
    fireEvent.click(button('Связанные документы'));
    await screen.findByText('Платёж #4');
    return submit;
  }

  it('keeps a single request key after a timeout and shows the waiting state', async () => {
    const get = vi.spyOn(apiService, 'getPaymentServiceReview').mockResolvedValue(state);
    const post = vi.spyOn(apiService, 'proposePaymentService').mockRejectedValueOnce(new Error('secret')).mockResolvedValue(pending);
    const submit = await openService();
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(button('Замена услуги платежа'));
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Анализ' } });
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false);
    await waitFor(() => expect(button('Найти услугу').disabled).toBe(false));
    expect(get).toHaveBeenLastCalledWith(4, 'Анализ', expect.any(AbortSignal), 0, undefined);
    fireEvent.change(document.querySelector('select[aria-label="Новая услуга"]')!, { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Причина замены услуги'), { target: { value: ' Проверено ' } });
    get.mockResolvedValue({ ...state, history: [pending] });
    fireEvent.click(button('Отправить замену услуги на согласование'));
    await screen.findByText(/Результат не подтверждён/);
    expect(screen.queryByText('secret')).toBeNull();
    fireEvent.click(button('Отправить замену услуги на согласование'));
    await screen.findByText(/ждёт назначения независимого/);
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    expect(post.mock.calls[0]).toEqual([4, { requestId: expect.any(String), version: 'one', targetServiceId: 6,
      targetName: change.name, reason: 'Проверено' }]);
    expect(button('Отозвать замену услуги')).toBeTruthy();
    expect(screen.queryByText('Согласовать услугу')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([true, false])('requires current data for approval, outdated=%s', async outdated => {
    const item = { ...pending, canWithdraw: false, canReview: true, waitingForReviewer: false, outdated };
    const get = vi.spyOn(apiService, 'getPaymentServiceReview').mockResolvedValue({ ...state, history: [item] });
    const decide = vi.spyOn(apiService, 'decidePaymentService').mockResolvedValue(item);
    const submit = await openService();
    fireEvent.click(button('Замена услуги платежа'));
    await screen.findByText('Согласовать услугу');
    expect(button('Согласовать услугу').disabled).toBe(outdated);
    expect(button('Отклонить с комментарием').disabled).toBe(true);
    if (outdated) {
      fireEvent.click(button('Согласовать услугу'));
      expect(decide).not.toHaveBeenCalled();
    } else {
      get.mockResolvedValue({ ...state, version: 'next', applied: change, history: [{ ...item, status: 'approved' }] });
      fireEvent.click(button('Согласовать услугу'));
      await screen.findByText('Печать замены услуги');
      expect(decide).toHaveBeenCalledWith(4, item.id, 'approved', null);
      expect(screen.getByText(/Услуга после согласования/).textContent).toContain(change.name);
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([true, false])('prints only the current service sheet without interpreting markup, changed=%s', async changed => {
    const popup = { document: document.implementation.createHTMLDocument(''), closed: false, close: vi.fn(), focus: vi.fn(), print: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const get = vi.spyOn(apiService, 'getPaymentServicePrint').mockResolvedValue({
      paymentId: 4, paymentNumber: '15', paymentDate: '2026-05-01', account: null, paidAmount: 1000,
      applied: { ...change, revision: changed ? 2 : 1 },
    });
    const submit = await openService(true, false);
    expect(screen.queryByText('Замена услуги платежа')).toBeNull();
    fireEvent.click(button('Печать замены услуги'));
    await waitFor(() => expect(changed ? popup.close : popup.print).toHaveBeenCalledOnce());
    expect(get).toHaveBeenCalledWith(4, 1, expect.any(AbortSignal));
    if (changed) expect(popup.print).not.toHaveBeenCalled();
    else {
      expect(popup.document.body.textContent).toContain(change.name);
      expect(popup.document.querySelector('b')).toBeNull();
    }
    expect(submit).not.toHaveBeenCalled();
  });
});
