import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { defaultRestrictedRolePermissions } from '../../types/permissions';
import { Accounts } from './Accounts';

// Настоящие страницы счёта, платежа и хук реестра, но только синтетические данные.
// Чтение возвращает копию: изменение во второй вкладке не меняет уже показанный объект.
const rights = structuredClone(defaultRestrictedRolePermissions);
const { details, registry, savePayment, saveWorkflow, saveInvoice, cancelInvoice, unexpected, toast } = vi.hoisted(() => ({
  details: vi.fn(), registry: vi.fn(), savePayment: vi.fn(), saveWorkflow: vi.fn(), saveInvoice: vi.fn(), cancelInvoice: vi.fn(),
  unexpected: vi.fn(() => { throw new Error('Внешний или изменяющий запрос запрещён'); }),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 7, role: { id: 1 } }, isAdmin: () => false }),
}));
vi.mock('../../hooks/useRolePermissions', () => ({ useRolePermissions: () => rights }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn().mockResolvedValue(true) }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));
vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key === 'paymentReceived' ? 'Оплата получена' : undefined }),
}));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));
vi.mock('../../hooks/useInvoiceReferenceDictionaries', () => {
  const values = {
    invoiceUnits: [], services: [], serviceCategories: [], loading: false, error: null,
    capture: () => ({ isCurrent: () => true }), refresh: vi.fn(),
  };
  return { useInvoiceReferenceDictionaries: () => values };
});
vi.mock('../../hooks/useClients', () => {
  const data = { clients: [{ id: 55, name: 'Учебный клиент' }], loading: false };
  return { useClients: () => data };
});
vi.mock('../../hooks/useLegalEntities', () => ({
  useLegalEntities: () => ({ legalEntities: [], loading: false, error: null }),
}));
vi.mock('../../hooks/useFormRequirements', () => ({ useFormRequirements: () => ({ isRequired: () => false }) }));
vi.mock('../../hooks/useDictionaries', () => {
  const data = { dealTypes: [], incomeTypes: [], paymentSources: [], services: [] };
  return { useDictionaries: () => data };
});
vi.mock('../../hooks/usePersistedTableSettings', () => ({
  usePersistedTableSettings: () => ({
    columnOrder: [], orderedVisibleColumns: [], visibleColumns: [], pageSize: 15,
    getColumnWidth: () => 180, getTableWidth: () => 900,
  }),
}));
vi.mock('../Acts/ActModal', () => ({ ActModal: () => null }));
vi.mock('../../services/api', () => ({
  apiService: {
    getInvoice: details, getAccountsRegistry: registry, updateInvoiceWorkflowStatus: saveWorkflow,
    getInvoicePreview: async () => ({ text: async () => '<p>Учебный счёт</p>' }),
    getPayment: async (id: number) => {
      expect(id).toBe(529);
      return structuredClone(current.payments[0]);
    },
    getOwnCompanyOptions: async () => [], getDocumentStatuses: async () => [],
    getActResponsibles: async () => [], getLegalEntities: async () => [],
    getInvoiceRulesSettings: async () => ({ maxClientCasesPerInvoice: 3, maxActsPerInvoice: 3 }),
    getDocumentImagePrintDefaults: async () => ({ includeLogo: false, includeSeal: false, includeSignature: false }),
    getMessengerDocumentDeliveryConfiguration: async () => ({ enabled: false, providers: [] }),
    getElectronicSignatureConfiguration: async () => ({ enabled: false, preparationEnabled: false, providers: [] }),
    getCases: async () => [], getActs: async () => ({ items: [] }), getContracts: async () => ({ items: [] }),
    getClientBalance: async () => ({ clientId: 55, balance: 0 }),
    getMoneyOperationsPaged: async () => ({ items: [], total: 0, page: 1, pageSize: 20 }),
    createInvoice: unexpected, createPayment: unexpected, updatePayment: savePayment,
    updateInvoice: saveInvoice, cancelInvoice, updateInvoiceManagedPayment: unexpected, deletePayment: unexpected,
    sendInvoiceByEmail: unexpected, upsertUserSetting: unexpected,
  },
}));

function fixture(done: boolean, id = 528) {
  const entity = id === 528 ? 24 : 38;
  const common = {
    type: 'Income', date: '2026-12-01', status: done ? 'Completed' : 'Pending', isPaid: done,
    amount: 500, paidAmount: done ? 500 : 0, outstandingAmount: done ? 0 : 500,
    paidDate: done ? '2026-12-12' : null,
    createdAt: '2026-12-01T10:00:00Z', clientId: 55, clientName: 'Учебный клиент',
  };
  const invoice = { ...common, id, invoiceEntityId: entity, number: String(entity), dueDate: '2040-01-03', workflowStatus: 'Draft' };
  const payment = {
    ...common, id: id + 1, invoiceId: entity, plannedDate: invoice.dueDate, documentKind: 'Payment',
    description: 'Учебная оплата', account: invoice.number, accountDate: invoice.date,
  };
  return {
    groupKey: 'entity:' + entity, accountNumber: invoice.number, invoice, payments: [payment], acts: [],
    totalAmount: 500, dueDate: invoice.dueDate, paidDate: payment.paidDate,
    status: done ? 'paid' : 'created', type: 'Income', isOverdue: false,
  };
}

let session: ReturnType<typeof documentCopyTestSession>;
let current = fixture(false);
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  session = documentCopyTestSession();
  vi.stubGlobal('fetch', unexpected);
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(unexpected);
  rights.accounts.canView = rights.accounts.canEdit = rights.payments.canView = true;
  rights.payments.canEdit = rights.payments.canCreate = rights.accounts.canCreate = false;
  current = fixture(false);
  savePayment.mockReset().mockImplementation(unexpected);
  saveWorkflow.mockReset().mockImplementation(unexpected);
  saveInvoice.mockReset().mockImplementation(unexpected);
  cancelInvoice.mockReset().mockImplementation(unexpected);
  details.mockReset().mockImplementation(async (id: number) => {
    expect(id).toBe(current.invoice.id);
    return structuredClone(current.invoice);
  });
  registry.mockReset().mockImplementation(async (params: { invoiceId?: number; pageSize: number }) => {
    if (params.invoiceId != null) {
      expect(params).toEqual({ invoiceId: current.invoice.id, page: 1, pageSize: 1 });
    }
    return { items: [structuredClone(current)], total: 1, page: 1, pageSize: params.pageSize };
  });
});

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  session.restore();
  expect(unexpected).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

function expectPaid(paid: boolean) {
  const status = paid ? 'Оплачен' : 'Не оплачен';
  const row = screen.getByTestId('invoice-related-payment-link-529');
  expect(within(row).getByText(status)).toBeTruthy();
  expect(row.textContent?.includes('Фактическая дата:')).toBe(paid);
  expect(screen.getByTestId('invoice-page-status-badge').textContent).toBe(status);
  expect(screen.getByTestId('invoice-page-paid-amount').textContent).toMatch(paid ? /^500\D*$/ : /^0\D*$/);
  expect(screen.getByTestId('invoice-page-debt-amount').textContent).toMatch(paid ? /^0\D*$/ : /^500\D*$/);
}

async function returnToTab() {
  const visibility = (value: string) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  await act(async () => {
    window.dispatchEvent(new Event('blur'));
    visibility('hidden');
    visibility('visible');
    window.dispatchEvent(new Event('focus'));
  });
}

async function openPage() {
  const view = render(<Accounts routeInvoiceId={528} />);
  await screen.findByTestId('invoice-related-payment-link-529');
  return view;
}

async function delayedReturn() {
  const view = await openPage();
  let resolve!: (invoice: ReturnType<typeof fixture>['invoice']) => void;
  details.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  current = fixture(true);
  await returnToTab();
  expect(details).toHaveBeenCalledTimes(2);
  const signal = details.mock.calls[1][1].signal as AbortSignal;
  expect(signal).toBe(registry.mock.calls.at(-1)?.[1].signal);
  const deliver = async () => { await act(async () => { resolve(fixture(true).invoice); }); };
  return { view, signal, deliver };
}

it.each([false, true])('обновляет оплату один раз без перечитывания списка, редактирование: %s', async canEdit => {
  rights.payments.canEdit = canEdit;
  await openPage();
  expectPaid(false);
  current = fixture(true);
  await returnToTab();
  expectPaid(true);
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry.mock.calls.map(([params]) => params.invoiceId)).toEqual([undefined, 528, 528]);
});

it('вместо одного представителя показывает привязанный извне платёж', async () => {
  current.payments = [{ ...current.payments[0], id: 528, documentKind: 'Invoice' }];
  render(<Accounts routeInvoiceId={528} />);
  await screen.findByTestId('invoice-related-payment-link-528');
  current = fixture(true);
  await returnToTab();
  expectPaid(true);
  expect(screen.queryByTestId('invoice-related-payment-link-528')).toBeNull();
});

it('ждёт оба ответа и не дублирует активное чтение', async () => {
  const pending = await delayedReturn();
  await returnToTab();
  expectPaid(false);
  await pending.deliver();
  expectPaid(true);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
});

it('сохраняет несохранённый комментарий даже при переходе из редактора в просмотр и обратно', async () => {
  const pending = await delayedReturn();
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
  edit();
  const comment = () => screen.getByLabelText('Комментарий для клиента') as HTMLTextAreaElement;
  fireEvent.change(comment(), { target: { value: 'Сохранить как черновик' } });
  expect(pending.signal.aborted).toBe(true);
  await pending.deliver();
  await returnToTab();
  expect(comment().value).toBe('Сохранить как черновик');
  fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
  await screen.findByTestId('invoice-page-status-badge');
  await returnToTab();
  edit();
  expect(comment().value).toBe('Сохранить как черновик');
  expect(details).toHaveBeenCalledTimes(2);
});

it('не принимает старый ответ после перехода между счетами А → Б → А', async () => {
  const { view, signal, deliver } = await delayedReturn();
  current = fixture(false, 844);
  view.rerender(<Accounts routeInvoiceId={844} />);
  await screen.findByTestId('invoice-related-payment-link-845');
  expect(signal.aborted).toBe(true);
  current = fixture(false);
  view.rerender(<Accounts routeInvoiceId={528} />);
  await screen.findByTestId('invoice-related-payment-link-529');
  await deliver();
  expectPaid(false);
  expect(details).toHaveBeenCalledTimes(4);
});

it.each(['permissions', 'session'])('отбрасывает поздний ответ после смены %s', async mode => {
  const { view, signal, deliver } = await delayedReturn();
  if (mode === 'permissions') {
    rights.payments.canView = false;
    view.rerender(<Accounts routeInvoiceId={528} />);
    expect(signal.aborted).toBe(true);
    await screen.findByText('Недостаточно прав для просмотра платежей.');
  } else {
    session.replace();
  }
  await deliver();
  await returnToTab();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId('invoice-page-status-badge').textContent).toBe('Не оплачен');
  if (mode === 'permissions') expect(screen.queryByTestId('invoice-related-payment-link-529')).toBeNull();
});

it('не затирает открытую форму платежа и более новое подтверждение записи', async () => {
  rights.payments.canEdit = true;
  const pending = await delayedReturn();
  current = fixture(false);
  fireEvent.click(screen.getByTestId('invoice-related-payment-link-529'));
  const check = await screen.findByRole('checkbox', { name: 'Оплата получена' });
  expect(pending.signal.aborted).toBe(true);
  fireEvent.click(check);
  await returnToTab();
  expect((check as HTMLInputElement).checked).toBe(true);
  expect(details).toHaveBeenCalledTimes(2);
  expect(savePayment).not.toHaveBeenCalled();
  fireEvent.click(check);
  savePayment.mockImplementationOnce(async (id: number, body: unknown) => {
    expect(id).toBe(529);
    expect(body).toMatchObject({ invoiceId: 24, isPaid: false, status: 'Pending' });
    return structuredClone(current.payments[0]);
  });
  const button = check.closest('form')!.querySelector('button[type="submit"]')!;
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(details).toHaveBeenCalledTimes(3));
  await pending.deliver();
  expectPaid(false);
  expect(savePayment).toHaveBeenCalledOnce();
});

it.each(['счёт', 'группа'])('после ошибки (%s) ждёт ручной повтор и перечитывает оба ответа', async source => {
  await openPage();
  current = fixture(true);
  (source === 'счёт' ? details : registry).mockRejectedValueOnce(new Error('Ошибка при обновлении оплаты'));
  await returnToTab();
  await screen.findByText('Ошибка при обновлении оплаты');
  expect(screen.queryByText('Связанные оплаты пока не добавлены.')).toBeNull();
  await returnToTab();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку платежей' }));
  await screen.findByTestId('invoice-related-payment-link-529');
  expectPaid(true);
  expect(details).toHaveBeenCalledTimes(3);
  expect(registry).toHaveBeenCalledTimes(4);
});

it('прерывает ручной повтор пары при входе в редактор и не создаёт ложного конфликта', async () => {
  await openPage();
  current = fixture(true);
  details.mockRejectedValueOnce(new Error('Ошибка при обновлении оплаты'));
  await returnToTab();
  let resolve!: (invoice: ReturnType<typeof fixture>['invoice']) => void;
  details.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const retry = await screen.findByRole('button', { name: 'Повторить загрузку платежей' });
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(details).toHaveBeenCalledTimes(3);
  const signal = details.mock.calls[2][1].signal as AbortSignal;
  expect(signal).toBe(registry.mock.calls.at(-1)?.[1].signal);
  fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
  const comment = screen.getByLabelText('Комментарий для клиента') as HTMLTextAreaElement;
  fireEvent.change(comment, { target: { value: 'Сохранить как черновик' } });
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve(fixture(true).invoice); });
  expect(comment.value).toBe('Сохранить как черновик');
  expect(screen.queryByText(/Счёт изменился после начала редактирования/)).toBeNull();
  expect(screen.getByText('Ошибка при обновлении оплаты')).toBeTruthy();
  expect(registry).toHaveBeenCalledTimes(4);
});

it('не принимает старую пару и не подставляет непроверенную сумму в открытой отмене', async () => {
  const pending = await delayedReturn();
  fireEvent.click(screen.getByRole('button', { name: 'Отменен' }));
  const dialog = await screen.findByTestId('invoice-cancel-dialog');
  expect(pending.signal.aborted).toBe(true);
  await pending.deliver();
  await returnToTab();
  expectUnknownAmounts();
  expect(within(dialog).queryByText(/Что сделать с полученной оплатой/)).toBeNull();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  fireEvent.click(expectStaleCancellation(''));
  await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
  expectPaid(true);
  expect(details).toHaveBeenCalledTimes(3);
  expect(registry).toHaveBeenCalledTimes(4);
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it('после подтверждённого подписания обновляет оплату без повторной записи статуса', async () => {
  await openPage();
  saveWorkflow.mockImplementationOnce(async (id: number, status: string) => {
    expect(id).toBe(528);
    expect(status).toBe('SignedByClient');
    current.invoice.workflowStatus = status;
    return structuredClone(current.invoice);
  });
  const sign = screen.getByRole('button', { name: 'Подписан' });
  fireEvent.click(sign);
  await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  await waitFor(() => expect(sign.hasAttribute('disabled')).toBe(false));
  const reads = registry.mock.calls.length;
  current = fixture(true);
  current.invoice.workflowStatus = 'SignedByClient';
  await returnToTab();
  expectPaid(true);
  expect(screen.getByTestId('invoice-page-workflow-status-badge').textContent).toBe('Подписан клиентом');
  expect(screen.queryByText(/Счёт изменился после начала редактирования/)).toBeNull();
  expect(saveWorkflow).toHaveBeenCalledOnce();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(reads + 1);
});

it('не считает выбор статуса в редакторе подтверждённым подписанием', async () => {
  await openPage();
  fireEvent.click(screen.getByRole('button', { name: 'Редактировать счёт' }));
  const status = screen.getByText('Статус документа').closest('label')!.querySelector('select')!;
  fireEvent.change(status, { target: { value: 'SignedByClient' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
  await screen.findByTestId('invoice-page-status-badge');
  current = fixture(true);
  await returnToTab();
  expect(screen.getByTestId('invoice-page-workflow-status-badge').textContent).toBe('Подписан клиентом');
  expect(saveWorkflow).not.toHaveBeenCalled();
  expect(details).toHaveBeenCalledOnce();
});

it('не меняет карточку за открытым окном просмотра платежа', async () => {
  const pending = await delayedReturn();
  current = fixture(false);
  fireEvent.click(screen.getByTestId('invoice-related-payment-link-529'));
  await screen.findByRole('heading', { name: 'Платеж #529' });
  expect(pending.signal.aborted).toBe(true);
  await pending.deliver();
  current = fixture(true);
  await returnToTab();
  expectPaid(false);
  expect(details).toHaveBeenCalledTimes(2);
  fireEvent.click(within(screen.getByTestId('invoice-related-payment-preview')).getByText('Закрыть'));
  await returnToTab();
  expectPaid(true);
  expect(details).toHaveBeenCalledTimes(3);
});

it('после кнопки «Оплачен» принимает внешнюю корректировку, не проводя платёж повторно', async () => {
  await openPage();
  saveInvoice.mockImplementationOnce(async (id: number, body: unknown) => {
    expect(id).toBe(528);
    expect(body).toMatchObject({ status: 'Completed' });
    current = fixture(true);
    return structuredClone(current.invoice);
  });
  const button = screen.getByRole('button', { name: 'Оплачен' });
  fireEvent.click(button);
  await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  expectPaid(true);
  current = fixture(false);
  await returnToTab();
  expectPaid(false);
  expect(saveInvoice).toHaveBeenCalledOnce();
  expect(details).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Счёт изменился после начала редактирования/)).toBeNull();
});

it('после подтверждённой отмены перечитывает статус без повторной отмены', async () => {
  await openPage();
  cancelInvoice.mockImplementationOnce(async (id: number, reason: string) => {
    expect(id).toBe(528);
    expect(reason).toBe('Учебный пример');
    Object.assign(current.invoice, { status: 'Cancelled', workflowStatus: 'Cancelled', outstandingAmount: 0 });
    Object.assign(current.payments[0], { status: 'Cancelled', outstandingAmount: 0 });
    current.status = 'cancelled';
    return structuredClone(current.invoice);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Отменен' }));
  fireEvent.change(screen.getByTestId('invoice-cancel-reason'), { target: { value: 'Учебный пример' } });
  fireEvent.click(screen.getByTestId('invoice-cancel-submit'));
  await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
  const reads = registry.mock.calls.length;
  await returnToTab();
  expect(screen.getByTestId('invoice-page-status-badge').textContent).toBe('Отменен');
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(reads + 1);
  expect(cancelInvoice).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Счёт изменился после начала редактирования/)).toBeNull();
});

function pageAction(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function expectUnknownAmounts() {
  expect(screen.getByTestId('invoice-page-status-badge').textContent).toBe('Статус оплаты неизвестен');
  expect(screen.getByTestId('invoice-page-paid-amount').textContent).toBe('—');
  expect(screen.getByTestId('invoice-page-debt-amount').textContent).toBe('—');
  expect(screen.queryByText('Связанные оплаты пока не добавлены.')).toBeNull();
  expect(screen.queryByTestId('invoice-related-payment-link-529')).toBeNull();
}

function expectUnconfirmed() {
  expectUnknownAmounts();
  for (const action of ['Оплачен', 'Отменен', 'Копировать']) {
    const button = pageAction(action);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull();
  expect(pageAction('Редактировать счёт').disabled).toBe(false);
  expect(pageAction('Подписан').disabled).toBe(false);
}

it.each([false, true])('503 при возврате: нет ложного нуля, долга и действий с неподтверждённой оплатой (было оплачено: %s)', async paid => {
  rights.payments.canCreate = rights.accounts.canCreate = true;
  current = fixture(paid);
  await openPage();
  expectPaid(paid);
  current = fixture(!paid);
  registry.mockRejectedValueOnce(new Error('HTTP 503 - Реестр временно недоступен'));
  await returnToTab();
  expect(screen.getByText('Реестр временно недоступен')).toBeTruthy();
  expectUnconfirmed();
  await returnToTab();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  fireEvent.click(pageAction('Редактировать счёт'));
  expect(pageAction('Добавить платеж').disabled).toBe(true);
  expect(screen.queryByText(/Текущий статус:/)).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Сохранить' }).every(button => button.hasAttribute('disabled'))).toBe(true);
  fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
  fireEvent.click(pageAction('Повторить загрузку платежей'));
  await screen.findByTestId('invoice-related-payment-link-529');
  expectPaid(!paid);
  expect(pageAction('Отменен').disabled).toBe(false);
  expect(pageAction('Оплачен').disabled).toBe(false);
  expect(pageAction('Копировать').disabled).toBe(false);
  expect(details).toHaveBeenCalledTimes(3);
  expect(registry).toHaveBeenCalledTimes(4);
  expect(saveInvoice).not.toHaveBeenCalled();
  expect(cancelInvoice).not.toHaveBeenCalled();
});

function startCancellation() {
  fireEvent.click(pageAction('Отменен'));
  const dialog = screen.getByTestId('invoice-cancel-dialog');
  const reason = within(dialog).getByTestId('invoice-cancel-reason') as HTMLTextAreaElement;
  const submit = within(dialog).getByTestId('invoice-cancel-submit') as HTMLButtonElement;
  return { dialog, reason, submit };
}

function expectStaleCancellation(reason: string) {
  expectUnknownAmounts();
  const panel = within(screen.getByTestId('invoice-cancel-dialog'));
  expect(panel.getByTestId('invoice-cancel-reason')).toHaveProperty('value', reason);
  expect(panel.getByTestId('invoice-cancel-submit')).toHaveProperty('disabled', true);
  fireEvent.click(panel.getByTestId('invoice-cancel-submit'));
  expect(panel.queryByText('Оплачено')).toBeNull();
  expect(panel.queryByText('Не оплачено')).toBeNull();
  expect(panel.queryByText('Что отменить')).toBeNull();
  expect(panel.queryByText('Что сделать с полученной оплатой')).toBeNull();
  expect(cancelInvoice).not.toHaveBeenCalled();
  return panel.getByRole('button', { name: 'Обновить платежи' });
}

it('в открытой отмене при возврате сохраняет причину, но требует проверить поступившую оплату заново', async () => {
  await openPage();
  const { reason, submit } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Учебная причина' } });
  expect(submit.disabled).toBe(false);
  current = fixture(true);
  await returnToTab();
  const refresh = expectStaleCancellation('Учебная причина');
  expect(details).toHaveBeenCalledOnce();
  expect(registry).toHaveBeenCalledTimes(2);
  fireEvent.click(refresh);
  await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
  expectPaid(true);
  expect(screen.getByText(/Введённая причина осталась в форме/)).toBeTruthy();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  const review = startCancellation();
  expect(review.reason.value).toBe('Учебная причина');
  expect(within(review.dialog).getByText('Что сделать с полученной оплатой')).toBeTruthy();
  expect(review.submit.disabled).toBe(false);
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it('не восстанавливает старый выбор возврата денег после 503 и успешного повтора', async () => {
  current = fixture(true);
  await openPage();
  const { reason, dialog } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Тестовая услуга' } });
  fireEvent.click(screen.getByTestId('invoice-cancel-money-refund'));
  expect(screen.getByTestId('invoice-cancel-refund-source')).toBeTruthy();
  current = fixture(false);
  await returnToTab();
  registry.mockRejectedValueOnce(new Error('HTTP 503 - Реестр временно недоступен'));
  fireEvent.click(expectStaleCancellation('Тестовая услуга'));
  await within(dialog).findByText('Реестр временно недоступен');
  fireEvent.change(reason, { target: { value: 'Уточнённая причина' } });
  await returnToTab();
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  fireEvent.click(expectStaleCancellation('Уточнённая причина'));
  await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
  expectPaid(false);
  const review = startCancellation();
  expect(review.reason.value).toBe('Уточнённая причина');
  expect(within(review.dialog).queryByText('Что сделать с полученной оплатой')).toBeNull();
  expect(screen.queryByTestId('invoice-cancel-refund-source')).toBeNull();
  expect(details).toHaveBeenCalledTimes(3);
  expect(registry).toHaveBeenCalledTimes(4);
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it('при отказе от устаревшей отмены не открывает её заново по старым данным', async () => {
  await openPage();
  const { reason, dialog } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Черновик, от которого отказались' } });
  current = fixture(true);
  await returnToTab();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Не отменять' }));
  expectUnconfirmed();
  fireEvent.click(pageAction('Повторить загрузку платежей'));
  await screen.findByTestId('invoice-related-payment-link-529');
  expectPaid(true);
  expect(startCancellation().reason.value).toBe('');
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it.each(['повторный уход', 'закрытие диалога', 'смена счёта', 'смена прав'])('прерывает повторное чтение из окна отмены: %s', async mode => {
  const view = await openPage();
  const { reason } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Только для этого счёта' } });
  current = fixture(true);
  await returnToTab();
  let resolve!: (invoice: ReturnType<typeof fixture>['invoice']) => void;
  details.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const refresh = expectStaleCancellation('Только для этого счёта');
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(details).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(3);
  const signal = details.mock.calls[1][1].signal as AbortSignal;
  if (mode === 'повторный уход') {
    await returnToTab();
  } else if (mode === 'закрытие диалога') {
    fireEvent.click(pageAction('Закрыть окно отмены счёта'));
  } else if (mode === 'смена прав') {
    rights.payments.canView = false;
    view.rerender(<Accounts routeInvoiceId={528} />);
    await screen.findByText('Недостаточно прав для просмотра платежей.');
  } else {
    current = fixture(false, 844);
    view.rerender(<Accounts routeInvoiceId={844} />);
    await screen.findByTestId('invoice-related-payment-link-845');
    current = fixture(false);
    view.rerender(<Accounts routeInvoiceId={528} />);
    await screen.findByTestId('invoice-related-payment-link-529');
  }
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve(fixture(true).invoice); });
  if (mode === 'повторный уход') {
    fireEvent.click(expectStaleCancellation('Только для этого счёта'));
    await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
    expectPaid(true);
  } else {
    expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull();
    if (mode === 'закрытие диалога') {
      expectUnconfirmed();
      fireEvent.click(pageAction('Повторить загрузку платежей'));
      await screen.findByTestId('invoice-related-payment-link-529');
      expectPaid(true);
      expect(startCancellation().reason.value).toBe('');
    }
    if (mode === 'смена счёта') {
      expectPaid(false);
      expect(startCancellation().reason.value).toBe('');
    }
  }
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it('не переносит прежний выбор зачёта в новое подтверждение при сохранении оплаченного статуса', async () => {
  current = fixture(true);
  await openPage();
  const { reason } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Тестовая причина' } });
  fireEvent.click(screen.getByTestId('invoice-cancel-money-reallocate'));
  fireEvent.change(screen.getByTestId('invoice-cancel-target-payment-id'), { target: { value: '845' } });
  current = fixture(true);
  current.payments[0].paidDate = current.invoice.paidDate = '2026-12-13';
  await returnToTab();
  fireEvent.click(expectStaleCancellation('Тестовая причина'));
  await waitFor(() => expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull());
  expectPaid(true);
  const review = startCancellation();
  expect(review.reason.value).toBe('Тестовая причина');
  expect(screen.queryByTestId('invoice-cancel-target-payment-id')).toBeNull();
  expect(screen.getByTestId('invoice-cancel-money-reallocate')).toHaveProperty('checked', false);
  expect(screen.getByTestId('invoice-cancel-money-advance')).toHaveProperty('checked', true);
  fireEvent.click(screen.getByTestId('invoice-cancel-money-reallocate'));
  expect(screen.getByTestId('invoice-cancel-target-payment-id')).toHaveProperty('value', '');
  expect(cancelInvoice).not.toHaveBeenCalled();
});

function externalReversal() {
  current = fixture(false);
  Object.assign(current.invoice, {
    status: 'Processing', paidAmount: 200, outstandingAmount: 0,
    accrualReversal: {
      id: 'synthetic-posting', effectiveDate: '2026-12-13', adjustment: -300, accruedBefore: 500, adjustedAccrual: 200,
    },
  });
  Object.assign(current.payments[0], { status: 'Processing', paidAmount: 200, outstandingAmount: 300 });
}

async function retryReversal() {
  const previous = details.mock.calls.length;
  fireEvent.click(pageAction('Повторить загрузку платежей'));
  await screen.findByTestId('invoice-related-payment-link-529');
  expect(details).toHaveBeenCalledTimes(previous + 1);
  expect(screen.getByTestId('invoice-page-status-badge').textContent).toBe('Закрыт сторно');
  expect(screen.getByTestId('invoice-page-paid-amount').textContent).toMatch(/^200\D*$/);
  expect(screen.getByTestId('invoice-page-debt-amount').textContent).toMatch(/^0\D*$/);
  expect(cancelInvoice).not.toHaveBeenCalled();
  expect(saveInvoice).not.toHaveBeenCalled();
}

it.each([false, true])('после 503 одна группа при подписании не заменяет пару (группа тоже недоступна: %s)', async failAgain => {
  await openPage();
  externalReversal();
  details.mockRejectedValueOnce(new Error('HTTP 503 - Карточка недоступна'));
  await returnToTab();
  expectUnconfirmed();
  saveWorkflow.mockImplementationOnce(async (id: number, status: string) => {
    expect(id).toBe(528);
    expect(status).toBe('SignedByClient');
    current.invoice.workflowStatus = status;
    return structuredClone(current.invoice);
  });
  const normal = registry.getMockImplementation()!;
  let failed = false;
  registry.mockImplementation(async (params, options) => {
    if (failAgain && !failed && params.invoiceId) {
      failed = true;
      throw new Error('HTTP 503 - Реестр недоступен');
    }
    return normal(params, options);
  });
  fireEvent.click(pageAction('Подписан'));
  await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  expect(failed).toBe(failAgain);
  expect(screen.getByTestId('invoice-page-workflow-status-badge').textContent).toBe('Подписан клиентом');
  expectUnconfirmed();
  expect(details).toHaveBeenCalledTimes(2);
  await retryReversal();
  expect(saveWorkflow).toHaveBeenCalledOnce();
});

it.each(['доступ к платежам', 'редактирование счёта', 'редактирование платежа', 'открытая отмена'])(
  'смена прав после неподтверждённой оплаты не заменяет повторное чтение счёта: %s', async mode => {
    const view = await openPage();
    if (mode === 'открытая отмена') {
      const { reason } = startCancellation();
      fireEvent.change(reason, { target: { value: 'Тестовая причина' } });
    } else {
      registry.mockRejectedValueOnce(new Error('HTTP 503 - Реестр недоступен'));
    }
    externalReversal();
    await returnToTab();
    expectUnknownAmounts();
    const before = details.mock.calls.length;
    if (mode === 'доступ к платежам') {
      rights.payments.canView = false;
      view.rerender(<Accounts routeInvoiceId={528} />);
      await screen.findByText('Недостаточно прав для просмотра платежей.');
      expectUnknownAmounts();
      expect(screen.queryByRole('button', { name: 'Повторить загрузку платежей' })).toBeNull();
      rights.payments.canView = true;
    } else if (mode === 'редактирование счёта') {
      rights.accounts.canEdit = false;
    } else {
      rights.payments.canEdit = true;
    }
    await act(async () => view.rerender(<Accounts routeInvoiceId={528} />));
    expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull();
    expectUnknownAmounts();
    expect(details).toHaveBeenCalledTimes(before);
    await retryReversal();
  },
);

it('не предлагает продолжить отмену, если по свежему счёту действие недоступно', async () => {
  await openPage();
  const { reason } = startCancellation();
  fireEvent.change(reason, { target: { value: 'Учебная причина' } });
  Object.assign(current.invoice, { hasTerminationReplacementSchedule: true });
  await returnToTab();
  fireEvent.click(expectStaleCancellation('Учебная причина'));
  await screen.findByTestId('invoice-related-payment-link-529');
  expect(screen.queryByTestId('invoice-cancel-dialog')).toBeNull();
  expect(pageAction('Отменен').disabled).toBe(true);
  expect(screen.queryByText(/заново откройте отмену/)).toBeNull();
  expect(cancelInvoice).not.toHaveBeenCalled();
});

it.each(['status', 'workflowStatus'] as const)('external cancellation by %s on return locks invoice changes', async field => {
  await openPage();
  const getButton = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const controls = ['Редактировать счёт', 'Подписан', 'Оплачен', 'Отменен'];
  expect(controls.map(label => getButton(label).disabled)).toEqual([false, false, false, false]);
  Object.assign(current.invoice, { [field]: 'Cancelled' });
  if (field === 'status') Object.assign(current.payments[0], { status: 'Cancelled' });
  await returnToTab();
  expect(screen.getByText(/Аннулированный счёт нельзя вернуть в работу/)).toBeTruthy();
  expect(controls.map(label => getButton(label).disabled)).toEqual([true, true, true, true]);
  expect(details).toHaveBeenCalledTimes(2);
  expect(cancelInvoice).not.toHaveBeenCalled();
  expect(saveInvoice).not.toHaveBeenCalled();
  expect(saveWorkflow).not.toHaveBeenCalled();
});
