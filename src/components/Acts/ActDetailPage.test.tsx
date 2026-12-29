import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ActDetailPage } from './ActDetailPage';
import { apiService } from '../../services/api';
import { configureDocumentDeliveryTestApi } from '../../test/documentDeliveryFixtures';
import { documentCopyTestSession } from '../../test/documentCopySession';

const {
  actModalSpy,
  getActMock,
  getClientsMock,
  getActResponsiblesMock,
  getDocumentStatusesMock,
  updateActMock,
  updateActWorkflowStatusMock,
  createActCorrectionMock,
  downloadActDocumentMock,
  sendActByEmailMock,
  dialogConfirmMock,
  dialogPromptMock,
  rolePermissionsMock,
  authState,
  deliveryToastSuccess,
  deliveryToastError,
} = vi.hoisted(() => ({
  deliveryToastSuccess: vi.fn(),
  deliveryToastError: vi.fn(),
  actModalSpy: vi.fn(),
  getActMock: vi.fn(),
  getClientsMock: vi.fn(),
  getActResponsiblesMock: vi.fn(),
  getDocumentStatusesMock: vi.fn(),
  updateActMock: vi.fn(),
  updateActWorkflowStatusMock: vi.fn(),
  createActCorrectionMock: vi.fn(),
  downloadActDocumentMock: vi.fn(),
  sendActByEmailMock: vi.fn(),
  dialogConfirmMock: vi.fn(),
  dialogPromptMock: vi.fn(),
  authState: { user: { id: 1, role: { id: 1 } } },
  rolePermissionsMock: {
    acts: {
      canView: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      viewScope: 'all',
    },
    accounts: {
      canView: true,
    },
    yandexDisk: { canView: true, canCreate: true },
    clients: {
      canView: true,
      canEdit: false,
      viewScope: 'all',
    },
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => rolePermissionsMock,
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: dialogConfirmMock,
    prompt: dialogPromptMock,
  }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: deliveryToastSuccess,
    error: deliveryToastError,
  }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getOwnCompanyOptions: vi.fn().mockResolvedValue([]),
    getMessengerRecipients: vi.fn(),
    getMessengerDocumentDeliveryHistory: vi.fn(),
    prepareFinancialDocumentMessengerDelivery: vi.fn(),
    queueMessengerDocumentDelivery: vi.fn(),
    prepareElectronicSignatureEnvelope: vi.fn(),
    getMessengerDocumentDeliveryConfiguration: vi.fn().mockResolvedValue({ enabled: false, providers: [] }),
    getElectronicSignatureConfiguration: vi.fn().mockResolvedValue({ enabled: false, preparationEnabled: false, defaultSignatureType: 'qualified', defaultSigningOrder: 'sequential', defaultArchiveRetentionYears: 10, providers: [] }),
    getElectronicSignatureRecipients: vi.fn().mockResolvedValue([]),
    getElectronicSignatureHistory: vi.fn().mockResolvedValue([]),
    getDocumentImagePrintDefaults: vi.fn().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false }),
    getAct: getActMock,
    getInvoiceLinksFrom: vi.fn(),
    getClients: getClientsMock,
    getActResponsibles: getActResponsiblesMock,
    getDocumentStatuses: getDocumentStatusesMock,
    updateAct: updateActMock,
    updateActWorkflowStatus: updateActWorkflowStatusMock,
    createActCorrection: createActCorrectionMock,
    deleteAct: vi.fn(),
    downloadActDocument: downloadActDocumentMock,
    sendActByEmail: sendActByEmailMock,
    uploadActDocumentToYandexDisk: vi.fn(),
  },
}));

vi.mock('./ActModal', () => ({
  ActModal: (props: Record<string, unknown>) => {
    actModalSpy(props);
    return props.open ? <div data-testid="act-modal-page">{String(props.presentation)}</div> : null;
  },
}));

vi.mock('../Clients/ClientStatusBadge', () => ({
  ClientStatusBadge: () => null,
}));

vi.mock('../ui/ObjectAuditModal', () => ({
  ObjectAuditLauncher: () => null,
}));

const withoutActImages = () => ({
  includeLogo: false, includeSeal: false, includeSignature: false, signal: expect.any(AbortSignal),
});

describe('ActDetailPage', () => {
  beforeEach(() => {
    configureDocumentDeliveryTestApi('act', 0, 0, false);
    vi.mocked(apiService.getDocumentImagePrintDefaults).mockReset().mockResolvedValue({ includeLogo: false, includeSeal: false, includeSignature: false });
    vi.clearAllMocks();
    dialogConfirmMock.mockResolvedValue(true);
    dialogPromptMock.mockResolvedValue('Уточнение суммы');
    authState.user = { id: 1, role: { id: 1 } };
    rolePermissionsMock.acts.canView = true;
    rolePermissionsMock.acts.canEdit = true;
    rolePermissionsMock.acts.canDelete = true;
    rolePermissionsMock.acts.canExport = true;
    rolePermissionsMock.acts.viewScope = 'all';
    rolePermissionsMock.accounts.canView = true;
    rolePermissionsMock.yandexDisk.canView = true;
    rolePermissionsMock.yandexDisk.canCreate = true;
    vi.mocked(apiService.uploadActDocumentToYandexDisk).mockReset().mockResolvedValue({ success: true, path: '/CRM/act.pdf' });
    rolePermissionsMock.clients.canView = true;
    rolePermissionsMock.clients.viewScope = 'all';
    getDocumentStatusesMock.mockResolvedValue([]);
    createActCorrectionMock.mockResolvedValue({
      id: 40,
      number: '40-К1',
      date: '2026-04-12',
      amount: 10_000,
      status: 'Created',
      workflowStatus: 'Draft',
      lineItems: [],
    });
    downloadActDocumentMock.mockReset().mockResolvedValue(new Blob(['<html><body><div>Preview</div></body></html>'], { type: 'text/html' }));
    sendActByEmailMock.mockResolvedValue({
      sent: true,
      recipient: 'client@example.com',
      fileName: 'act-31.doc',
      format: 'word',
    });
  });


  it.each(['document', 'role', 'view'].flatMap(change => ['success', 'error'].map(outcome => ({ change, outcome }))))(
    'shared status caller: refuses late $outcome after $change', async ({ change, outcome }) => {
      const session = documentCopyTestSession(); try {
        let finish!: (value: unknown[]) => void; let fail!: (error: Error) => void;
        getDocumentStatusesMock.mockReset().mockResolvedValue([]).mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
        getActMock.mockImplementation(async id => ({ id, number: String(id), date: '2026-04-14', amount: 1000, type: 'Income', status: 'Created', workflowStatus: 'Draft', lineItems: [] }));
        const view = render(<ActDetailPage actId={32} onBack={vi.fn()} />); await waitFor(() => expect(getDocumentStatusesMock).toHaveBeenCalledOnce());
        const signal = getDocumentStatusesMock.mock.calls[0][0].signal as AbortSignal;
        if (change === 'role') authState.user = { id: 1, role: { id: 8 } };
        if (change === 'view') rolePermissionsMock.acts.canView = false;
        view.rerender(<ActDetailPage actId={change === 'document' ? 33 : 32} onBack={vi.fn()} />);
        await act(async () => { if (outcome === 'error') fail(new Error('HTTP 403 прежнего статуса')); else finish([{ id: 701, code: 'Draft', name: 'Прежний закрытый статус', description: '', colorHex: '#ffffff', isActive: true, useForInvoices: true, useForActs: true, useForContracts: true, sortOrder: 1, createdAt: '2026-11-02' }]); });
        expect(signal.aborted).toBe(true); expect(screen.queryByText('Прежний закрытый статус')).toBeNull(); expect(getDocumentStatusesMock).toHaveBeenCalledTimes(change === 'view' ? 1 : 2);
      } finally { session.restore(); }
    });
  it('reads the saved document chain only on demand from the visible act', async () => {
    getActMock.mockResolvedValue({
      id: 35, number: '35', date: '2026-04-14', amount: 100, status: 'Created', type: 'Income',
      clientId: 7, invoiceId: 618, invoiceNumber: 'INV-618', lineItems: [],
    });
    getClientsMock.mockResolvedValue({ items: [] });
    getActResponsiblesMock.mockResolvedValue({ items: [] });
    const read = vi.mocked(apiService.getInvoiceLinksFrom).mockResolvedValue({
      invoice: { id: 618, kind: 'invoice', number: 'INV-618', handling: 'draft', contractIds: [] },
      acts: [{ id: 35, kind: 'act', number: '35', handling: 'draft', contractIds: [] }],
      payments: [{ id: 29, kind: 'payment', number: 'P-29', handling: 'correction', contractIds: [] }],
      contracts: {}, truncated: false,
    });
    render(<ActDetailPage actId={35} onBack={vi.fn()} />);
    const toggle = await screen.findByRole('button', { name: 'Связанные документы' });
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(await screen.findByText('Платёж № P-29')).toBeTruthy();
    expect(screen.getByText('Открытый документ')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('act', 35, expect.any(AbortSignal));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not open linked client or invoice when related sections are hidden by role', async () => {
    rolePermissionsMock.accounts.canView = false;
    rolePermissionsMock.clients.canView = false;

    getActMock.mockResolvedValue({
      id: 35,
      number: '35',
      date: '2026-04-14',
      amount: 11_000,
      status: 'Created',
      type: 'Income',
      clientId: 7,
      clientName: 'Клиент без доступа',
      invoiceId: 618,
      invoiceNumber: 'INV-618',
      lineItems: [],
    });
    getClientsMock.mockResolvedValue({ items: [] });
    getActResponsiblesMock.mockResolvedValue({ items: [] });

    const onOpenClient = vi.fn();
    const onOpenInvoice = vi.fn();

    render(
      <ActDetailPage
        actId={35}
        onBack={vi.fn()}
        onOpenClient={onOpenClient}
        onOpenInvoice={onOpenInvoice}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Клиент без доступа')).toBeTruthy();
    });

    expect(getClientsMock).not.toHaveBeenCalled();
    expect(screen.getByText('Счет №INV-618')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Связанные документы' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Счет №INV-618/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Клиент без доступа' })).toBeNull();
    expect(onOpenClient).not.toHaveBeenCalled();
    expect(onOpenInvoice).not.toHaveBeenCalled();
  });

  it('renders act preview in page layout and keeps old act data stable', async () => {
    getActMock.mockResolvedValue({
      id: 30,
      number: '30',
      date: '2026-04-08',
      amount: 18_000,
      status: 'Created',
      type: 'Income',
      clientId: 7,
      lineItems: [
        null,
        {
          id: 1,
          sourceKey: 'line-1',
          name: 'Юридическая услуга',
          quantity: '1',
          unit: 'усл.ед.',
          price: '18000',
        },
      ],
    });
    getClientsMock.mockResolvedValue({
      items: [
        {
          id: 7,
          name: 'Тестовый клиент',
          email: '',
          phone: '',
          company: '',
          address: '',
          notes: '',
          createdAt: '2026-04-01T00:00:00Z',
          isActive: true,
        },
      ],
    });
    getActResponsiblesMock.mockResolvedValue({ items: [] });

    render(<ActDetailPage actId={30} onBack={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Печатный шаблон акта')).toBeTruthy();
    });

    expect(await screen.findByText('Тестовый клиент')).toBeTruthy();
    expect(screen.getByText((_, node) => node?.textContent === 'Позиции: 1')).toBeTruthy();
    expect(screen.queryByText(/ИНН/i)).toBeNull();
    expect(screen.queryByText('Позиции акта')).toBeNull();
    await waitFor(() => {
      expect(downloadActDocumentMock).toHaveBeenCalledWith(30, 'html', withoutActImages());
    });
  });

  it('opens the act editor in page mode instead of an overlay modal', async () => {
    getActMock.mockResolvedValue({
      id: 31,
      number: '31',
      date: '2026-04-09',
      amount: 21_000,
      status: 'Created',
      type: 'Expense',
      clientId: 7,
      invoiceId: 618,
      lineItems: [],
    });
    getClientsMock.mockResolvedValue({
      items: [
        {
          id: 7,
          name: 'Поставщик услуг',
          email: '',
          phone: '',
          company: '',
          address: '',
          notes: '',
          createdAt: '2026-04-01T00:00:00Z',
          isActive: true,
        },
      ],
    });
    getActResponsiblesMock.mockResolvedValue({ items: [] });

    render(<ActDetailPage actId={31} onBack={vi.fn()} onOpenInvoice={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Поставщик услуг')).toBeTruthy();
    });

    screen.getByRole('button', { name: 'Редактировать акт' }).click();

    await waitFor(() => {
      expect(screen.getByTestId('act-modal-page')).toBeTruthy();
    });
    expect(screen.getByTestId('act-modal-page').textContent).toBe('page');
    expect(actModalSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'edit',
      presentation: 'page',
    }));
  });

  it.each(['allowed', 'export', 'disk-view', 'disk-create'] as const)('uses act image defaults for Yandex Disk and respects %s', async access => {
    getActMock.mockResolvedValue({ id: 32, number: '32', date: '2026-04-10', amount: 100, status: 'Created', type: 'Income', lineItems: [] });
    getClientsMock.mockResolvedValue({ items: [] }); getActResponsiblesMock.mockResolvedValue({ items: [] });
    if (access === 'export') rolePermissionsMock.acts.canExport = false;
    if (access === 'disk-view') rolePermissionsMock.yandexDisk.canView = false;
    if (access === 'disk-create') rolePermissionsMock.yandexDisk.canCreate = false;
    render(<ActDetailPage actId={32} onBack={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Я.Диск' });
    expect((button as HTMLButtonElement).disabled).toBe(access !== 'allowed');
    fireEvent.click(button);
    if (access === 'allowed') await waitFor(() => expect(apiService.uploadActDocumentToYandexDisk).toHaveBeenCalledExactlyOnceWith(32, 'pdf'));
    else expect(apiService.uploadActDocumentToYandexDisk).not.toHaveBeenCalled();
  });

  describe('canonical delivery image defaults', () => {
    it.each(['Мессенджер', 'Э-подпись'])('does not send from %s after a rejected act PDF and permits only an explicit retry', async channel => {
      Object.assign(authState.user.role, { name: 'admin' });
      const pdfRequest = channel === 'Э-подпись' ? [32, 'pdf', { signal: expect.any(AbortSignal) }] : [32, 'pdf'];
      const pdf = configureDocumentDeliveryTestApi('act', 32, 11);
      downloadActDocumentMock.mockClear().mockResolvedValueOnce(new Blob(['<p>preview</p>'], { type: 'text/html' })).mockRejectedValueOnce(new Error('PDF недоступен')).mockResolvedValueOnce(pdf);
      getActMock.mockResolvedValue({ id: 32, clientId: 11, number: '32', date: '2026-04-10', amount: 100, status: 'Created', type: 'Income', lineItems: [] });
      getClientsMock.mockResolvedValue({ items: [] }); getActResponsiblesMock.mockResolvedValue({ items: [] });
      render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      if (channel === 'Мессенджер') { await screen.findAllByText(/Получатель PDF/); fireEvent.click(screen.getByLabelText(/Подтверждаю выбранный документ/)); }
      else { fireEvent.click(await screen.findByText('Подписант PDF')); fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/)); }
      const name = channel === 'Мессенджер' ? 'Подготовить и отправить' : 'Подготовить неизменяемую версию';
      fireEvent.click(screen.getByRole('button', { name })); await screen.findByText('PDF недоступен');
      expect(downloadActDocumentMock.mock.calls.filter(([, format]) => format === 'pdf')).toEqual([pdfRequest]);
      expect(apiService.prepareFinancialDocumentMessengerDelivery).not.toHaveBeenCalled(); expect(apiService.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled(); expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(channel === 'Мессенджер' ? apiService.queueMessengerDocumentDelivery : apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledOnce());
      expect(downloadActDocumentMock.mock.calls.filter(([, format]) => format === 'pdf')).toEqual([pdfRequest, pdfRequest]);
    });
    it.each(['Мессенджер', 'Э-подпись'])('prepares the act PDF for %s without overriding saved image choices', async channel => {
      Object.assign(authState.user.role, { name: 'admin' });
      const pdfRequest = channel === 'Э-подпись' ? [32, 'pdf', { signal: expect.any(AbortSignal) }] : [32, 'pdf'];
      const pdf = configureDocumentDeliveryTestApi('act', 32, 11);
      downloadActDocumentMock.mockClear().mockResolvedValueOnce(new Blob(['<p>preview</p>'], { type: 'text/html' })).mockResolvedValueOnce(pdf);
      getActMock.mockResolvedValue({ id: 32, clientId: 11, number: '32', date: '2026-04-10', amount: 100, status: 'Created', type: 'Income', lineItems: [] });
      getClientsMock.mockResolvedValue({ items: [] }); getActResponsiblesMock.mockResolvedValue({ items: [] });
      render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      expect(downloadActDocumentMock.mock.calls.filter(([, format]) => format === 'pdf')).toHaveLength(0);
      if (channel === 'Мессенджер') {
        await screen.findAllByText(/Получатель PDF/);
        expect((screen.getByRole('button', { name: /Подготовить и отправить/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранный документ/));
        fireEvent.click(screen.getByRole('button', { name: /Подготовить и отправить/ }));
        await waitFor(() => expect(apiService.queueMessengerDocumentDelivery).toHaveBeenCalledExactlyOnceWith(102));
        expect(apiService.prepareFinancialDocumentMessengerDelivery).toHaveBeenCalledExactlyOnceWith('act', 32, pdf, expect.objectContaining({ recipientBindingId: 8, confirmRecipientAndDocument: true }));
      } else {
        fireEvent.click(await screen.findByText('Подписант PDF'));
        fireEvent.click(screen.getByLabelText(/Подтверждаю выбранную неизменяемую PDF-версию/));
        fireEvent.click(screen.getByRole('button', { name: 'Подготовить неизменяемую версию' }));
        await waitFor(() => expect(apiService.prepareElectronicSignatureEnvelope).toHaveBeenCalledExactlyOnceWith('act', 32, pdf, expect.objectContaining({ clientId: 11, signerAccountIds: [7], confirmSnapshotAndSigners: true }), expect.any(AbortSignal)));
        expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
      }
      expect(downloadActDocumentMock.mock.calls.filter(([, format]) => format === 'pdf')).toEqual([pdfRequest]);
    });
  });

  describe('delivery ownership', () => {
    it.each(['Мессенджер', 'Э-подпись'].flatMap(channel => ['document', 'user', 'role', 'scope', 'admin'].map(change => ({ channel, change }))))('closes $channel and discards confirmation after $change', async ({ channel, change }) => {
      Object.assign(authState.user.role, { name: 'admin' });
      getActMock.mockImplementation(async id => ({ id, number: String(id), date: '2026-04-10', amount: 100, status: 'Created', type: 'Income', clientId: 11, lineItems: [] }));
      const view = render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: channel }));
      const title = channel === 'Мессенджер' ? 'Отправка документа в мессенджер' : 'Электронная подпись';
      expect(await screen.findByLabelText(title)).toBeTruthy(); changeOwner(change);
      if (change === 'admin') Object.assign(authState.user.role, { name: 'employee' });
      view.rerender(<ActDetailPage actId={change === 'document' ? 33 : 32} onBack={vi.fn()} />);
      await waitFor(() => expect(screen.queryByLabelText(title)).toBeNull());
      Object.assign(authState.user, { id: 1, role: { id: 1, name: 'admin' } }); rolePermissionsMock.acts.viewScope = 'all';
      view.rerender(<ActDetailPage actId={32} onBack={vi.fn()} />);
      expect(screen.queryByLabelText(title)).toBeNull();
    });
    const deferred = <T,>() => {
      let resolve!: (value: T) => void; let reject!: (error: Error) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      return { promise, resolve, reject };
    };
    beforeEach(() => {
      getActMock.mockImplementation(async id => ({ id, number: String(id), date: '2026-04-10', amount: 100, status: 'Created', type: 'Income', lineItems: [] }));
      getClientsMock.mockResolvedValue({ items: [] }); getActResponsiblesMock.mockResolvedValue({ items: [] });
      sendActByEmailMock.mockReset().mockResolvedValue(undefined);
    });
    const changeOwner = (change: string) => {
      if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
      if (change === 'role') authState.user = { id: 1, role: { id: 2 } };
      if (change === 'export') rolePermissionsMock.acts.canExport = false;
      if (change === 'view') rolePermissionsMock.acts.canView = false;
      if (change === 'scope') rolePermissionsMock.acts.viewScope = 'own';
    };
    it.each(['document', 'user', 'role', 'export', 'view', 'scope', 'unmount'] as const)('rejects a pending email confirmation after %s', async change => {
      const pending = deferred<boolean>(); dialogConfirmMock.mockReturnValueOnce(pending.promise);
      const view = render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }));
      expect(dialogConfirmMock).toHaveBeenCalledOnce(); changeOwner(change);
      if (change === 'unmount') view.unmount(); else view.rerender(<ActDetailPage actId={change === 'document' ? 33 : 32} onBack={vi.fn()} />);
      await act(async () => pending.resolve(true));
      expect(sendActByEmailMock).not.toHaveBeenCalled(); expect(deliveryToastSuccess).not.toHaveBeenCalled();
    });
    it.each(['email-success', 'email-error', 'disk-success', 'disk-error'] as const)('ignores %s after a scope change', async action => {
      const pending = deferred<never>(); const send = action.startsWith('email') ? sendActByEmailMock : vi.mocked(apiService.uploadActDocumentToYandexDisk);
      send.mockReturnValueOnce(pending.promise);
      const view = render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: action.startsWith('email') ? 'Отправить' : 'Я.Диск' }));
      await waitFor(() => expect(send).toHaveBeenCalledOnce()); rolePermissionsMock.acts.viewScope = 'own';
      view.rerender(<ActDetailPage actId={32} onBack={vi.fn()} />);
      await act(async () => { if (action.endsWith('error')) pending.reject(new Error('stale delivery failure')); else pending.resolve({ path: '/old' } as never); });
      expect(deliveryToastSuccess).not.toHaveBeenCalled(); expect(deliveryToastError).not.toHaveBeenCalled();
      expect(screen.queryByText('stale delivery failure')).toBeNull();
    });
    it('serializes email confirmation with disk delivery', async () => {
      const pending = deferred<boolean>(); dialogConfirmMock.mockReturnValueOnce(pending.promise);
      render(<ActDetailPage actId={32} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Отправить' }));
      const disk = screen.getByRole('button', { name: 'Я.Диск' });
      expect((disk as HTMLButtonElement).disabled).toBe(true); fireEvent.click(disk);
      await act(async () => pending.resolve(true));
      expect(sendActByEmailMock).toHaveBeenCalledExactlyOnceWith(32, { format: 'word', email: undefined });
      expect(apiService.uploadActDocumentToYandexDisk).not.toHaveBeenCalled();
      expect(deliveryToastSuccess).toHaveBeenCalledOnce();
    });
  });

  it('sends act document by email from the action bar', async () => {
    getActMock.mockResolvedValue({
      id: 32,
      number: '32',
      date: '2026-04-10',
      amount: 24_000,
      status: 'Created',
      type: 'Income',
      clientId: 7,
      lineItems: [],
    });
    getClientsMock.mockResolvedValue({
      items: [
        {
          id: 7,
          name: 'Клиент для отправки',
          email: 'client@example.com',
          phone: '',
          company: '',
          address: '',
          notes: '',
          createdAt: '2026-04-01T00:00:00Z',
          isActive: true,
        },
      ],
    });
    getActResponsiblesMock.mockResolvedValue({ items: [] });

    render(<ActDetailPage actId={32} onBack={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Клиент для отправки')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

    await waitFor(() => {
      expect(sendActByEmailMock).toHaveBeenCalledWith(32, {
        format: 'word',
        email: 'client@example.com',
      });
    });
  });

  it('creates a correction act and reloads the correction chain', async () => {
    getActMock
      .mockResolvedValueOnce({
        id: 34,
        number: '34',
        date: '2026-04-12',
        amount: 10_000,
        status: 'Signed',
        workflowStatus: 'Signed',
        type: 'Income',
        clientId: 7,
        lineItems: [],
        correctionActs: [],
      })
      .mockResolvedValueOnce({
        id: 34,
        number: '34',
        date: '2026-04-12',
        amount: 10_000,
        status: 'Signed',
        workflowStatus: 'Signed',
        type: 'Income',
        clientId: 7,
        lineItems: [],
        correctionActs: [
          {
            id: 40,
            number: '34-К1',
            date: '2026-04-13',
            amount: 10_000,
            workflowStatus: 'Draft',
          },
        ],
      });
    getClientsMock.mockResolvedValue({
      items: [
        {
          id: 7,
          name: 'Клиент с корректировкой',
          email: '',
          phone: '',
          company: '',
          address: '',
          notes: '',
          createdAt: '2026-04-01T00:00:00Z',
          isActive: true,
        },
      ],
    });
    getActResponsiblesMock.mockResolvedValue({ items: [] });
    dialogPromptMock.mockResolvedValueOnce('Уточнение суммы');

    render(<ActDetailPage actId={34} onBack={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Клиент с корректировкой')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Корректировка' }));

    await waitFor(() => {
      expect(createActCorrectionMock).toHaveBeenCalledWith(34, 'Уточнение суммы');
    });
    await waitFor(() => {
      expect(screen.getByText('Корректировочные акты')).toBeTruthy();
      expect(screen.getByText(/№34-К1/)).toBeTruthy();
    });
  });

  it('opens status change modal from the status badge and updates act status', async () => {
    getActMock.mockResolvedValue({
      id: 33,
      number: '33',
      date: '2026-04-11',
      amount: 26_000,
      status: 'Created',
      workflowStatus: 'Draft',
      type: 'Income',
      clientId: 7,
      lineItems: [],
    });
    getClientsMock.mockResolvedValue({
      items: [
        {
          id: 7,
          name: 'Клиент для статуса',
          email: '',
          phone: '',
          company: '',
          address: '',
          notes: '',
          createdAt: '2026-04-01T00:00:00Z',
          isActive: true,
        },
      ],
    });
    getActResponsiblesMock.mockResolvedValue({ items: [] });
    updateActWorkflowStatusMock.mockResolvedValue({
      id: 33,
      number: '33',
      date: '2026-04-11',
      amount: 26_000,
      status: 'Transferred',
      workflowStatus: 'OnSigning',
      type: 'Income',
      clientId: 7,
      lineItems: [],
    });

    render(<ActDetailPage actId={33} onBack={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Клиент для статуса')).toBeTruthy();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить статус документа акта №33' })[0]);

    expect(screen.getByRole('heading', { name: 'Смена статуса документа' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /На подписании/ }));
    fireEvent.click(screen.getByRole('button', { name: /Изменить статус акта на «На подписании»/ }));

    await waitFor(() => {
      expect(updateActWorkflowStatusMock).toHaveBeenCalledWith(33, 'OnSigning', null);
    });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Смена статуса документа' })).toBeNull();
    });
  });

  describe('image print dialog', () => {
    it.each((['print', 'word'] as const).flatMap(format => (['login', 'refresh'] as const).map(mode => ({ format, mode }))))('copy session expansion handles act $format after $mode', async ({ format, mode }) => {
      const session = documentCopyTestSession(); let finish!: (blob: Blob) => void;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
        downloadActDocumentMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const dialog = open(format); fireEvent.click(dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : 'Скачать Word' }));
        expect(downloadActDocumentMock).toHaveBeenCalledOnce();
        if (mode === 'login') session.replace(); else session.refresh();
        await act(async () => finish(new Blob(['current copy'])));
        if (format === 'print') {
          const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
          if (mode === 'login') { expect(popup.close).toHaveBeenCalledOnce(); expect(popup.location.href).toBe(''); }
          else expect(popup.location.href).toContain('blob:');
        } else expect(click).toHaveBeenCalledTimes(mode === 'login' ? 0 : 1);
      } finally { click.mockRestore(); session.restore(); }
    });

    it.each(['login', 'scope', 'refresh'] as const)('copy session expansion checks delayed act PDF load printing on %s', async mode => {
      const session = documentCopyTestSession();
      try {
        const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
        const dialog = open('print'); fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
        const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
        await waitFor(() => expect(typeof popup.onload).toBe('function'));
        if (mode === 'login') session.replace();
        if (mode === 'refresh') session.refresh();
        if (mode === 'scope') { rolePermissionsMock.acts.viewScope = 'own'; view.rerender(<ActDetailPage actId={35} onBack={vi.fn()} />); }
        act(() => popup.onload!.call(popup, new Event('load')));
        expect(popup.print).toHaveBeenCalledTimes(mode === 'refresh' ? 1 : 0);
        expect(popup.close).toHaveBeenCalledTimes(mode === 'refresh' ? 0 : 1);
      } finally { session.restore(); }
    });

    it('copy session expansion closes the act dialog on a same-user replacement login', async () => {
      const session = documentCopyTestSession();
      try {
        const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded(); open('pdf');
        session.replace(); view.rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { session.restore(); }
    });

    it('copy session expansion refuses to open act defaults from a former login', async () => {
      const session = documentCopyTestSession();
      try {
        render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded(); session.replace();
        fireEvent.click(screen.getByRole('button', { name: 'Скачать' }));
        const choice = screen.queryByRole('button', { name: 'PDF по настройкам' }); if (choice) fireEvent.click(choice);
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull(); expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
      } finally { session.restore(); }
    });
    it('copy session fences a late act PDF before auth rerender', async () => {
      const session = documentCopyTestSession(); let finish!: (blob: Blob) => void;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      try {
        render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
        downloadActDocumentMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        const dialog = open('pdf'); fireEvent.click(dialog.getByRole('button', { name: 'Скачать PDF' }));
        expect(downloadActDocumentMock).toHaveBeenCalledOnce(); session.replace();
        await act(async () => finish(new Blob(['late copy'])));
        expect(click).not.toHaveBeenCalled();
      } finally { click.mockRestore(); session.restore(); }
    });
    beforeEach(() => {
      getActMock.mockImplementation(async (id: number) => ({ id, number: String(id), date: '2026-04-14', amount: 100,
        status: 'Created', type: 'Income', clientId: 7, lineItems: [] }));
      getClientsMock.mockResolvedValue({ items: [] });
      getActResponsiblesMock.mockResolvedValue({ items: [] });
      downloadActDocumentMock.mockResolvedValue(Object.assign(new Blob(['<html>Preview</html>']), { text: async () => '<html>Preview</html>' }));
    });
    const loaded = async () => {
      await waitFor(() => expect(downloadActDocumentMock).toHaveBeenCalledWith(35, 'html', withoutActImages()));
      downloadActDocumentMock.mockClear();
    };
    const open = (format: 'print' | 'word' | 'pdf') => {
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? 'Печать' : 'Скачать' }));
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? 'С подписью и печатью' : `${format === 'word' ? 'Word' : 'PDF'} без подписи и печати` }));
      return within(screen.getByRole('dialog', { name: 'Изображения в документе' }));
    };

    it.each(['print', 'word', 'pdf'] as const)('loads act document defaults for %s before preparing its copy', async format => {
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockResolvedValueOnce({ includeLogo: true, includeSeal: false, includeSignature: true });
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? 'Печать' : 'Скачать' }));
      fireEvent.click(screen.getByRole('button', { name: format === 'print' ? 'По настройкам документа' : `${format === 'word' ? 'Word' : 'PDF'} по настройкам` }));
      const dialog = within(screen.getByRole('dialog', { name: 'Изображения в документе' }));
      const label = format === 'print' ? 'Печатать' : `Скачать ${format === 'word' ? 'Word' : 'PDF'}`;
      await waitFor(() => expect((dialog.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(false));
      expect(apiService.getDocumentImagePrintDefaults).toHaveBeenCalledExactlyOnceWith('acts', 35, expect.any(AbortSignal));
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByLabelText('Печать')); fireEvent.click(dialog.getByRole('button', { name: label }));
      await waitFor(() => expect(downloadActDocumentMock).toHaveBeenCalledExactlyOnceWith(35, format === 'print' ? 'pdf' : format,
        { includeLogo: true, includeSeal: true, includeSignature: true, signal: expect.any(AbortSignal) }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
      expect(updateActMock).not.toHaveBeenCalled();
    });

    it.each(['switch', 'revoke', 'hide'] as const)('aborts an act document defaults read on %s', async change => {
      let finish!: (value: { includeLogo: boolean; includeSeal: boolean; includeSignature: boolean }) => void;
      vi.mocked(apiService.getDocumentImagePrintDefaults).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      fireEvent.click(screen.getByRole('button', { name: 'Скачать' })); fireEvent.click(screen.getByRole('button', { name: 'PDF по настройкам' }));
      const signal = vi.mocked(apiService.getDocumentImagePrintDefaults).mock.calls[0][2]!;
      if (change === 'revoke') rolePermissionsMock.acts.canExport = false;
      if (change === 'hide') rolePermissionsMock.acts.canView = false;
      view.rerender(<ActDetailPage actId={change === 'switch' ? 36 : 35} onBack={vi.fn()} />);
      expect(signal.aborted).toBe(true);
      await act(async () => finish({ includeLogo: true, includeSeal: true, includeSignature: true }));
      expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      if (change === 'switch') {
        await waitFor(() => expect(downloadActDocumentMock).toHaveBeenCalledExactlyOnceWith(36, 'html', withoutActImages()));
      } else {
        expect(downloadActDocumentMock).not.toHaveBeenCalled();
      }
      expect(updateActMock).not.toHaveBeenCalled();
    });

    it('does not read act document defaults for an explicit old menu choice', async () => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded(); open('word');
      expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
    });

    it.each(['print', 'word', 'pdf'] as const)('confirms independent images for %s without changing the act', async format => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      const dialog = open(format);
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByLabelText('Логотип'));
      if (format === 'print') fireEvent.click(dialog.getByLabelText('Подпись'));
      else fireEvent.click(dialog.getByLabelText('Печать'));
      fireEvent.click(dialog.getByRole('button', { name: format === 'print' ? 'Печатать' : `Скачать ${format === 'word' ? 'Word' : 'PDF'}` }));
      await waitFor(() => expect(downloadActDocumentMock).toHaveBeenCalledExactlyOnceWith(35, format === 'print' ? 'pdf' : format,
        { includeLogo: true, includeSeal: true, includeSignature: false, signal: expect.any(AbortSignal) }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
      expect(updateActMock).not.toHaveBeenCalled();
    });

    it('cancels before confirmation without fetching a document', async () => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      fireEvent.click(open('word').getByRole('button', { name: 'Отмена' }));
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
    });

    it('retains image choices after an error and retries with a new request', async () => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      downloadActDocumentMock.mockRejectedValueOnce(new Error('Синтетический отказ')).mockResolvedValueOnce(new Blob(['act']));
      const dialog = open('word'); fireEvent.click(dialog.getByLabelText('Подпись'));
      fireEvent.click(dialog.getByRole('button', { name: 'Скачать Word' }));
      await dialog.findByRole('alert');
      expect((dialog.getByLabelText('Подпись') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(dialog.getByRole('button', { name: 'Скачать Word' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull());
      expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
      expect(downloadActDocumentMock.mock.calls[1][2].signal).not.toBe(downloadActDocumentMock.mock.calls[0][2].signal);
    });

    it('aborts print and closes only its pending window immediately on cancellation', async () => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      let resolve!: (value: Blob) => void; const pending = new Promise<Blob>(done => { resolve = done; });
      downloadActDocumentMock.mockReturnValueOnce(pending);
      const dialog = open('print'); fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      const signal = downloadActDocumentMock.mock.calls[0][2].signal as AbortSignal;
      const popup = vi.mocked(window.open).mock.results.at(-1)!.value as Window;
      fireEvent.click(dialog.getByRole('button', { name: 'Отмена' }));
      expect(signal.aborted).toBe(true); expect(popup.close).toHaveBeenCalled();
      await act(async () => { resolve(new Blob(['late'])); await pending; });
      expect(popup.location.href).toBe(''); expect(popup.print).not.toHaveBeenCalled();
    });

    it.each(['switch', 'unmount', 'revoke'] as const)('fences a late download on %s', async change => {
      const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      let resolve!: (value: Blob) => void; const pending = new Promise<Blob>(done => { resolve = done; });
      downloadActDocumentMock.mockReturnValueOnce(pending);
      fireEvent.click(open('word').getByRole('button', { name: 'Скачать Word' }));
      const signal = downloadActDocumentMock.mock.calls[0][2].signal as AbortSignal;
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
      try {
        if (change === 'unmount') view.unmount();
        else {
          if (change === 'revoke') rolePermissionsMock.acts.canExport = false;
          view.rerender(<ActDetailPage actId={change === 'switch' ? 36 : 35} onBack={vi.fn()} />);
        }
        expect(signal.aborted).toBe(true);
        await act(async () => { resolve(new Blob(['late'])); await pending; });
        expect(click).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog', { name: 'Изображения в документе' })).toBeNull();
      } finally { click.mockRestore(); }
    });

    it('does not fetch preview or allow export without export permission', async () => {
      rolePermissionsMock.acts.canExport = false;
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      expect((await screen.findByRole('button', { name: 'Печать' }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole('group', { name: 'Изображения в предпросмотре акта' })).toBeNull();
      expect((screen.getByRole('button', { name: 'Скачать' }) as HTMLButtonElement).disabled).toBe(true);
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
      expect(document.querySelector('iframe')).toBeNull();
    });

    it('explains that expense acts do not use our company images', async () => {
      getActMock.mockResolvedValue({ id: 35, number: '35', date: '2026-04-14', amount: 100, status: 'Created', type: 'Expense', lineItems: [] });
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      expect(open('print').getByText('В расходном акте изображения нашей компании не используются.')).toBeTruthy();
    });

    it('does not fetch when the print window is blocked', async () => {
      render(<ActDetailPage actId={35} onBack={vi.fn()} />); await loaded();
      vi.mocked(window.open).mockReturnValueOnce(null);
      const dialog = open('print'); fireEvent.click(dialog.getByRole('button', { name: 'Печатать' }));
      await dialog.findByRole('alert'); expect(downloadActDocumentMock).not.toHaveBeenCalled();
    });
  });

  describe('independent optional catalogs and access boundaries', () => {
    const sourceAct = (id = 35, clientName = 'Разрешённый клиент') => ({
      id, number: String(id), date: '2026-04-14', amount: 11_000,
      status: 'Created', workflowStatus: 'Draft', type: 'Income',
      clientId: 7, clientName, invoiceId: 618, invoiceNumber: 'INV-618', lineItems: [],
    });
    const sourceClient = (id = 7, name = 'Клиент из справочника') => ({
      id, name, email: '', phone: '', company: '', address: '', notes: '',
      createdAt: '2026-04-01T00:00:00Z', isActive: true,
    });
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
      return { promise, resolve, reject };
    };
    const editorProps = () => actModalSpy.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    const openEditor = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать акт' }));
      await screen.findByTestId('act-modal-page');
      return editorProps();
    };

    beforeEach(() => {
      getActMock.mockReset().mockResolvedValue(sourceAct());
      getClientsMock.mockReset().mockResolvedValue({ items: [] });
      getActResponsiblesMock.mockReset().mockResolvedValue({ items: [] });
      updateActMock.mockReset();
    });

    describe('DOC-07 act status conflicts', () => {
      const cancelled = () => ({ ...sourceAct(), status: 'Terminated', workflowStatus: 'Cancelled' });
      const conflict = 'Акт нельзя восстановить. По одной или нескольким позициям счёта не хватает остатка. Проверьте действующие акты.';
      const rejection = () => new Error('HTTP 409 Conflict at /api/acts/35/workflow-status - ' + conflict);
      const badge = async (id = 35) => (await screen.findAllByRole('button', { name: 'Изменить статус документа акта №' + id }))[0];
      const dialog = { name: 'Смена статуса документа' };
      const submit = async () => {
        fireEvent.click(await badge());
        const form = within(screen.getByRole('dialog', dialog));
        fireEvent.click(form.getByRole('button', { name: /^На подписании/ }));
        fireEvent.change(form.getByRole('textbox'), { target: { value: 'Сверено' } });
        fireEvent.click(form.getByRole('button', { name: 'Изменить статус акта на «На подписании»' }));
        return form;
      };

      it('retains the cancellation and reason, with only the server message on 409', async () => {
        getActMock.mockResolvedValue(cancelled());
        updateActWorkflowStatusMock.mockRejectedValueOnce(rejection());
        render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        const form = await submit();
        await form.findByText(conflict);
        expect(form.queryByText(/HTTP 409|workflow-status/)).toBeNull();
        expect(form.getByDisplayValue('Сверено')).toBeTruthy();
        expect(updateActWorkflowStatusMock).toHaveBeenCalledExactlyOnceWith(35, 'OnSigning', 'Сверено');
        expect(getActMock).toHaveBeenCalledOnce();
        expect(deliveryToastSuccess).not.toHaveBeenCalled();
        fireEvent.click(form.getByRole('button', { name: 'Отмена' }));
        expect((await badge()).textContent).toBe('Аннулирован');
        for (const name of ['Передан', 'Подписан клиентом', 'Не подписан']) {
          expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
        }
      });

      it.each([['Передан', 'OnSigning'], ['Подписан клиентом', 'Signed'], ['Не подписан', 'NotSigned']])(
        'refreshes a stale act after %s fails without repeating the write', async (name, status) => {
          getActMock.mockResolvedValueOnce(sourceAct()).mockResolvedValue(cancelled());
          updateActWorkflowStatusMock.mockRejectedValueOnce(rejection());
          render(<ActDetailPage actId={35} onBack={vi.fn()} />);
          fireEvent.click(await screen.findByRole('button', { name }));
          await screen.findByText(conflict);
          await waitFor(() => expect(screen.getAllByRole('button', { name: 'Изменить статус документа акта №35' })[0].textContent).toBe('Аннулирован'));
          expect(getActMock).toHaveBeenCalledTimes(2);
          expect(updateActWorkflowStatusMock).toHaveBeenCalledExactlyOnceWith(35, status, null);
          expect(deliveryToastSuccess).not.toHaveBeenCalled();
        },
      );

      it.each(['success', 'conflict', 'refresh'])('ignores late %s after switching acts', async outcome => {
        const result = deferred<ReturnType<typeof sourceAct>>();
        if (outcome === 'refresh') {
          getActMock.mockResolvedValueOnce(sourceAct()).mockReturnValueOnce(result.promise);
          updateActWorkflowStatusMock.mockRejectedValueOnce(rejection());
        } else {
          getActMock.mockResolvedValueOnce(cancelled());
          updateActWorkflowStatusMock.mockReturnValueOnce(result.promise);
        }
        const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await submit();
        if (outcome === 'refresh') await waitFor(() => expect(getActMock).toHaveBeenCalledTimes(2));
        getActMock.mockResolvedValue(sourceAct(36));
        rerender(<ActDetailPage actId={36} onBack={vi.fn()} />);
        const next = await badge(36);
        expect(screen.queryByRole('dialog', dialog)).toBeNull();
        fireEvent.click(next);
        const form = within(screen.getByRole('dialog', dialog));
        fireEvent.change(form.getByRole('textbox'), { target: { value: 'Новая причина' } });
        await act(async () => {
          if (outcome === 'conflict') result.reject(rejection());
          else result.resolve(sourceAct());
        });
        expect((await badge(36)).textContent).toBe('Черновик');
        expect(form.getByDisplayValue('Новая причина')).toBeTruthy();
        expect(screen.queryByText(conflict)).toBeNull();
        expect(deliveryToastSuccess).not.toHaveBeenCalled();
      });

      it('does not submit a quick action confirmed after the session changed', async () => {
        const session = documentCopyTestSession();
        try {
          const accepted = deferred<boolean>();
          dialogConfirmMock.mockReturnValueOnce(accepted.promise);
          render(<ActDetailPage actId={35} onBack={vi.fn()} />);
          fireEvent.click(await screen.findByRole('button', { name: 'Передан' }));
          expect(dialogConfirmMock).toHaveBeenCalledOnce();
          session.replace();
          await act(async () => { accepted.resolve(true); });
          expect(updateActWorkflowStatusMock).not.toHaveBeenCalled();
        } finally { session.restore(); }
      });
    });

    describe('CMP-03 act image preview', () => {
      const group = { name: 'Изображения в предпросмотре акта' };
      const noImages = 'Без изображений';
      const asSent = 'Как при отправке';
      const retry = { name: 'Повторить предпросмотр' };
      const current = '<p>Текущий акт</p>';
      const branded = '<p>По настройкам отправки</p>';
      const htmlBlob = (html: string, text = async () => html) =>
        Object.assign(new Blob([html], { type: 'text/html' }), { text });
      const option = (name: string) => within(screen.getByRole('group', group)).getByRole('button', { name });
      const readSignal = (index: number) => downloadActDocumentMock.mock.calls[index][2].signal as AbortSignal;
      const preview = async (html: string, id = 35) => {
        const frame = await screen.findByTitle('Печатный шаблон акта ' + id);
        expect(frame.getAttribute('srcdoc')).toBe(html);
        expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
      };
      const selectAsSent = () => {
        fireEvent.click(option(asSent));
        expect(document.querySelector('iframe')).toBeNull();
        expect(option(asSent).getAttribute('aria-pressed')).toBe('true');
        expect(option(noImages).getAttribute('aria-pressed')).toBe('false');
        expect(downloadActDocumentMock).toHaveBeenLastCalledWith(35, 'html', { signal: expect.any(AbortSignal) });
      };

      beforeEach(() => {
        getActMock.mockImplementation(async (id: number) => sourceAct(id));
        downloadActDocumentMock.mockReset().mockResolvedValue(htmlBlob(current));
      });

      it('switches to delivery defaults and back without writing, issuing or sending a copy', async () => {
        const pending = deferred<Blob>();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        try {
          render(<ActDetailPage actId={35} onBack={vi.fn()} />);
          await preview(current);
          expect(option(noImages).getAttribute('aria-pressed')).toBe('true');
          expect(option(asSent).getAttribute('aria-pressed')).toBe('false');
          fireEvent.click(option(noImages));
          expect(downloadActDocumentMock).toHaveBeenCalledExactlyOnceWith(35, 'html', withoutActImages());
          downloadActDocumentMock.mockReturnValueOnce(pending.promise);
          selectAsSent();
          fireEvent.click(option(asSent));
          expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
          await act(async () => pending.resolve(htmlBlob(branded)));
          await preview(branded);
          fireEvent.click(option(noImages));
          await preview(current);
          expect(option(noImages).getAttribute('aria-pressed')).toBe('true');
          expect(downloadActDocumentMock.mock.calls).toEqual([
            [35, 'html', withoutActImages()],
            [35, 'html', { signal: expect.any(AbortSignal) }],
            [35, 'html', withoutActImages()],
          ]);
          expect(getActMock).toHaveBeenCalledOnce();
          expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
          expect(updateActMock).not.toHaveBeenCalled();
          expect(updateActWorkflowStatusMock).not.toHaveBeenCalled();
          expect(sendActByEmailMock).not.toHaveBeenCalled();
          expect(apiService.uploadActDocumentToYandexDisk).not.toHaveBeenCalled();
          expect(apiService.prepareFinancialDocumentMessengerDelivery).not.toHaveBeenCalled();
          expect(apiService.queueMessengerDocumentDelivery).not.toHaveBeenCalled();
          expect(apiService.prepareElectronicSignatureEnvelope).not.toHaveBeenCalled();
          expect(window.open).not.toHaveBeenCalled();
          expect(click).not.toHaveBeenCalled();
        } finally {
          click.mockRestore();
        }
      });

      it('keeps expense images under the delivery rules without requesting our company images', async () => {
        getActMock.mockResolvedValueOnce({ ...sourceAct(), type: 'Expense' });
        render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await preview(current);
        selectAsSent();
        await preview(current);
        expect(screen.getByText('В расходном акте изображения нашей компании не печатаются.')).toBeTruthy();
        expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
        expect(apiService.getDocumentImagePrintDefaults).not.toHaveBeenCalled();
      });

      it.each(['view', 'export'])('immediately removes visible images after losing %s', async permission => {
        const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await preview(current);
        downloadActDocumentMock.mockResolvedValueOnce(htmlBlob(branded));
        selectAsSent();
        await preview(branded);
        if (permission === 'view') rolePermissionsMock.acts.canView = false;
        else rolePermissionsMock.acts.canExport = false;
        view.rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
        expect(screen.queryByRole('group', group)).toBeNull();
        expect(document.querySelector('iframe')).toBeNull();
        expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
      });

      it('does not publish the pending preview after Back when the parent keeps the page mounted', async () => {
        const pending = deferred<Blob>();
        const onBack = vi.fn();
        render(<ActDetailPage actId={35} onBack={onBack} />);
        await preview(current);
        downloadActDocumentMock.mockReturnValueOnce(pending.promise);
        selectAsSent();
        fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
        expect(onBack).toHaveBeenCalledOnce();
        await act(async () => pending.resolve(htmlBlob(branded)));
        expect(document.querySelector('iframe')).toBeNull();
        expect(screen.queryByRole('button', retry)).toBeNull();
      });

      it.each(['success', 'error'])('ignores late HTML decoding %s after switching away and back', async outcome => {
        const oldText = deferred<string>();
        const read = vi.fn(() => oldText.promise);
        render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await preview(current);
        downloadActDocumentMock.mockResolvedValueOnce(htmlBlob('', read));
        selectAsSent();
        await waitFor(() => expect(read).toHaveBeenCalledOnce());
        fireEvent.click(option(noImages));
        expect(readSignal(1).aborted).toBe(true);
        await preview(current);
        downloadActDocumentMock.mockResolvedValueOnce(htmlBlob(branded));
        fireEvent.click(option(asSent));
        await preview(branded);
        await act(async () => {
          if (outcome === 'success') oldText.resolve('<p>Прежняя версия</p>');
          else oldText.reject(new Error('Прежний отказ'));
        });
        await preview(branded);
        expect(screen.queryByRole('button', retry)).toBeNull();
        expect(downloadActDocumentMock).toHaveBeenCalledTimes(4);
      });

      it.each(['denied', 'empty'])('reports a %s preview safely and retries only the selected variant on demand', async failure => {
        render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await preview(current);
        if (failure === 'empty') downloadActDocumentMock.mockResolvedValueOnce(htmlBlob('   '));
        else downloadActDocumentMock.mockRejectedValueOnce(new Error('HTTP 403 /api/acts/35/document private-details'));
        selectAsSent();
        await screen.findByText('Не удалось загрузить печатную форму акта.');
        expect(document.body.textContent).not.toContain('private-details');
        expect(document.querySelector('iframe')).toBeNull();
        expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
        downloadActDocumentMock.mockResolvedValueOnce(htmlBlob(branded));
        fireEvent.click(screen.getByRole('button', retry));
        await preview(branded);
        expect(downloadActDocumentMock).toHaveBeenCalledTimes(3);
        expect(downloadActDocumentMock).toHaveBeenLastCalledWith(35, 'html', { signal: expect.any(AbortSignal) });
        expect(readSignal(2)).not.toBe(readSignal(1));
        expect(screen.queryByRole('button', retry)).toBeNull();
      });

      it.each(['document', 'user', 'role', 'scope', 'view', 'export', 'unmount'] as const)(
        'aborts the pending delivery preview on %s and never reuses its images',
        async change => {
          const pending = deferred<Blob>();
          const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
          await preview(current);
          downloadActDocumentMock.mockReturnValueOnce(pending.promise);
          selectAsSent();
          const nextId = change === 'document' ? 36 : 35;
          if (change === 'user') authState.user = { id: 8, role: { id: 1 } };
          if (change === 'role') authState.user = { id: 1, role: { id: 2 } };
          if (change === 'scope') rolePermissionsMock.acts.viewScope = 'own';
          if (change === 'export') rolePermissionsMock.acts.canExport = false;
          if (change === 'view') rolePermissionsMock.acts.canView = false;
          if (change === 'unmount') view.unmount();
          else view.rerender(<ActDetailPage actId={nextId} onBack={vi.fn()} />);
          expect(readSignal(1).aborted).toBe(true);
          if (change === 'view' || change === 'export' || change === 'unmount') {
            expect(screen.queryByRole('group', group)).toBeNull();
            expect(document.querySelector('iframe')).toBeNull();
            expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
            if (change !== 'unmount') {
              rolePermissionsMock.acts.canView = true;
              rolePermissionsMock.acts.canExport = true;
              view.rerender(<ActDetailPage actId={nextId} onBack={vi.fn()} />);
            }
          }
          if (change !== 'unmount') {
            await preview(current, nextId);
            expect(option(noImages).getAttribute('aria-pressed')).toBe('true');
            expect(downloadActDocumentMock).toHaveBeenCalledTimes(3);
            expect(downloadActDocumentMock).toHaveBeenLastCalledWith(nextId, 'html', withoutActImages());
          }
          await act(async () => pending.resolve(htmlBlob(branded)));
          if (change === 'unmount') expect(document.querySelector('iframe')).toBeNull();
          else await preview(current, nextId);
        },
      );

      it.each(['updatedAt', 'auditUpdatedAt'])('resets the preview when the same act changes %s', async version => {
        const pending = deferred<Blob>();
        render(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await preview(current);
        downloadActDocumentMock.mockReturnValueOnce(pending.promise);
        selectAsSent();
        updateActWorkflowStatusMock.mockResolvedValueOnce({
          ...sourceAct(), [version]: '2026-10-29T11:15:00Z', status: 'Transferred', workflowStatus: 'OnSigning',
        });
        const revised = '<p>Новая версия</p>';
        downloadActDocumentMock.mockResolvedValueOnce(htmlBlob(revised));
        fireEvent.click(screen.getByRole('button', { name: 'Передан' }));
        await preview(revised);
        expect(updateActWorkflowStatusMock).toHaveBeenCalledExactlyOnceWith(35, 'OnSigning', null);
        expect(readSignal(1).aborted).toBe(true);
        expect(option(noImages).getAttribute('aria-pressed')).toBe('true');
        expect(downloadActDocumentMock).toHaveBeenLastCalledWith(35, 'html', withoutActImages());
        await act(async () => pending.resolve(htmlBlob(branded)));
        await preview(revised);
      });

      it.each(['login', 'actor', 'logout', 'refresh'] as const)(
        'checks a pending response against the live session before React rerenders on %s',
        async change => {
          const session = documentCopyTestSession();
          try {
            const pending = deferred<Blob>();
            const view = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
            await preview(current);
            downloadActDocumentMock.mockReturnValueOnce(pending.promise);
            selectAsSent();
            if (change === 'refresh') session.refresh();
            else session.replace(change);
            await act(async () => pending.resolve(htmlBlob(branded)));
            if (change === 'refresh') {
              await preview(branded);
              expect(downloadActDocumentMock).toHaveBeenCalledTimes(2);
            } else {
              expect(document.querySelector('iframe')).toBeNull();
              expect(screen.queryByRole('button', retry)).toBeNull();
              if (change === 'login') {
                view.rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
                await preview(current);
                expect(downloadActDocumentMock).toHaveBeenLastCalledWith(35, 'html', withoutActImages());
              }
            }
          } finally {
            session.restore();
          }
        },
      );
    });

    it('keeps invoice-linked editing and source IDs without client view or client edit rights', async () => {
      rolePermissionsMock.clients.canView = false;
      const onOpenInvoice = vi.fn();
      render(<ActDetailPage actId={35} onBack={vi.fn()} onOpenInvoice={onOpenInvoice} />);

      const props = await openEditor();

      expect(getClientsMock).not.toHaveBeenCalled();
      expect(props.act).toMatchObject({ id: 35, clientId: 7, invoiceId: 618 });
      expect(props.clients).toEqual([]);
      expect(props.canViewInvoices).toBe(true);
      expect(props.onOpenInvoice).toBe(onOpenInvoice);
      expect(rolePermissionsMock.clients.canEdit).toBe(false);
    });

    it('preserves the allowed act and independent responsibles when the client catalog returns 403', async () => {
      const responsible = { id: 4, fullName: 'Ответственный по акту', name: 'Ответственный по акту' };
      getClientsMock.mockRejectedValue(new Error('HTTP 403 Forbidden at /api/clients - Справочник клиентов недоступен.'));
      getActResponsiblesMock.mockResolvedValue({ items: [responsible] });
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);

      await screen.findByText('Разрешённый клиент');
      expect((await screen.findByRole('status')).textContent).toContain('Недостаточно прав для выполнения действия.');
      const props = await openEditor();

      expect(props.act).toMatchObject({ id: 35, clientId: 7, invoiceId: 618 });
      expect(props.clients).toEqual([]);
      expect(props.responsibles).toEqual([expect.objectContaining({ id: 4 })]);
      expect(props.lookupsLoading).toBe(false);
      expect(props.lookupsError).toContain('Недостаточно прав для выполнения действия.');
      expect(props.lookupsError).not.toContain('/api/clients');
      expect(downloadActDocumentMock).toHaveBeenCalledWith(35, 'html', withoutActImages());
    });

    it('opens the allowed act before a slow client catalog and retains the editor act when it arrives', async () => {
      const clients = deferred<{ items: ReturnType<typeof sourceClient>[] }>();
      getClientsMock.mockReturnValue(clients.promise);
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);

      const initialProps = await openEditor();
      expect(initialProps.lookupsLoading).toBe(true);
      expect(initialProps.clients).toEqual([]);
      await act(async () => { clients.resolve({ items: [sourceClient()] }); });

      await waitFor(() => expect(editorProps().lookupsLoading).toBe(false));
      expect(screen.getByTestId('act-modal-page')).toBeTruthy();
      expect(editorProps().act).toBe(initialProps.act);
      expect(editorProps().act).toMatchObject({ clientId: 7, invoiceId: 618 });
      expect(editorProps().clients).toEqual([expect.objectContaining({ id: 7 })]);
      expect(getActMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the client catalog and editable act when the responsible catalog fails', async () => {
      getClientsMock.mockResolvedValue({ items: [sourceClient()] });
      getActResponsiblesMock.mockRejectedValue(new Error('Ответственные недоступны.'));
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);

      await screen.findByRole('status');
      const props = await openEditor();

      expect(props.act).toMatchObject({ id: 35, clientId: 7, invoiceId: 618 });
      expect(props.clients).toEqual([expect.objectContaining({ id: 7 })]);
      expect(props.responsibles).toEqual([]);
      expect(props.lookupsError).toContain('Ответственные недоступны.');
    });

    it.each([403, 404])('does not retain the previous act or fall back to catalogs when the new act returns %s', async (status) => {
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      await screen.findByText('Разрешённый клиент');
      await waitFor(() => expect(getClientsMock).toHaveBeenCalledTimes(1));
      getActMock.mockRejectedValueOnce(new Error(`HTTP ${status} - Новый акт недоступен.`));
      getClientsMock.mockClear();
      getActResponsiblesMock.mockClear();
      downloadActDocumentMock.mockClear();

      rerender(<ActDetailPage actId={36} onBack={vi.fn()} />);

      expect(screen.queryByText('Разрешённый клиент')).toBeNull();
      expect(await screen.findByText(status === 403 ? 'Недостаточно прав для выполнения действия.' : 'Новый акт недоступен.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Редактировать акт' })).toBeNull();
      expect(screen.queryByTestId('act-modal-page')).toBeNull();
      expect(screen.queryByText('Печатный шаблон акта')).toBeNull();
      expect(getClientsMock).not.toHaveBeenCalled();
      expect(getActResponsiblesMock).not.toHaveBeenCalled();
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
    });

    it.each(['success', 'failure'])('ignores a late old route %s after the next act has loaded', async (outcome) => {
      const oldAct = deferred<ReturnType<typeof sourceAct>>();
      getActMock.mockReturnValueOnce(oldAct.promise).mockResolvedValueOnce(sourceAct(36, 'Текущий клиент'));
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      rerender(<ActDetailPage actId={36} onBack={vi.fn()} />);
      await screen.findByText('Текущий клиент');

      await act(async () => {
        if (outcome === 'success') oldAct.resolve(sourceAct(35, 'Старый клиент'));
        else oldAct.reject(new Error('Ошибка старого маршрута'));
      });

      expect(screen.getByText('Текущий клиент')).toBeTruthy();
      expect(screen.queryByText('Старый клиент')).toBeNull();
      expect(screen.queryByText('Ошибка старого маршрута')).toBeNull();
      expect((await openEditor()).act).toMatchObject({ id: 36, clientId: 7, invoiceId: 618 });
    });

    it('ignores a previous actor response for the same act ID', async () => {
      const oldAct = deferred<ReturnType<typeof sourceAct>>();
      getActMock.mockReturnValueOnce(oldAct.promise).mockResolvedValueOnce(sourceAct(35, 'Клиент текущего сотрудника'));
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      authState.user = { id: 2, role: { id: 2 } };
      rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
      await screen.findByText('Клиент текущего сотрудника');

      await act(async () => { oldAct.resolve(sourceAct(35, 'Клиент прежнего сотрудника')); });

      expect(screen.queryByText('Клиент прежнего сотрудника')).toBeNull();
      expect((await openEditor()).act).toMatchObject({ clientName: 'Клиент текущего сотрудника' });
      expect(getClientsMock).toHaveBeenCalledTimes(1);
    });

    it('ignores previous actor catalog responses for the same act ID', async () => {
      const oldClients = deferred<{ items: ReturnType<typeof sourceClient>[] }>();
      getClientsMock.mockReturnValueOnce(oldClients.promise).mockResolvedValueOnce({ items: [sourceClient(8, 'Новый справочник')] });
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      await waitFor(() => expect(getClientsMock).toHaveBeenCalledTimes(1));
      authState.user = { id: 2, role: { id: 2 } };
      rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
      await waitFor(() => expect(getClientsMock).toHaveBeenCalledTimes(2));
      await openEditor();

      await act(async () => { oldClients.resolve({ items: [sourceClient(9, 'Старый справочник')] }); });

      expect(editorProps().clients).toEqual([expect.objectContaining({ id: 8, name: 'Новый справочник' })]);
      expect(editorProps().act).toMatchObject({ id: 35, clientId: 7, invoiceId: 618 });
    });

    it('clears revoked client catalogs without losing the open act editor or accepting the old response', async () => {
      const clients = deferred<{ items: ReturnType<typeof sourceClient>[] }>();
      getClientsMock.mockReturnValue(clients.promise);
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const initialProps = await openEditor();
      rolePermissionsMock.clients.canView = false;
      rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);

      expect(screen.getByTestId('act-modal-page')).toBeTruthy();
      expect(editorProps().clients).toEqual([]);
      expect(editorProps().act).toBe(initialProps.act);
      await act(async () => { clients.resolve({ items: [sourceClient()] }); });

      expect(editorProps().clients).toEqual([]);
      expect(editorProps().act).toMatchObject({ clientId: 7, invoiceId: 618 });
      expect(getActMock).toHaveBeenCalledTimes(1);
      expect(getClientsMock).toHaveBeenCalledTimes(1);
    });

    it('does not reveal a pending act after its view permission is revoked', async () => {
      const pendingAct = deferred<ReturnType<typeof sourceAct>>();
      getActMock.mockReturnValue(pendingAct.promise);
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      rolePermissionsMock.acts.canView = false;
      rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
      await screen.findByText('Нет доступа к акту.');

      await act(async () => { pendingAct.resolve(sourceAct()); });

      expect(screen.getByText('Нет доступа к акту.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Редактировать акт' })).toBeNull();
      expect(getActMock).toHaveBeenCalledTimes(1);
      expect(getClientsMock).not.toHaveBeenCalled();
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
    });

    it('closes the editor when act editing rights are revoked and retains the current read-only source IDs', async () => {
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const initialProps = await openEditor();
      rolePermissionsMock.acts.canEdit = false;
      rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);

      expect(screen.queryByTestId('act-modal-page')).toBeNull();
      await screen.findByText('Разрешённый клиент');
      expect(screen.queryByRole('button', { name: 'Редактировать акт' })).toBeNull();
      expect(initialProps.act).toMatchObject({ clientId: 7, invoiceId: 618 });
      expect(getActMock).toHaveBeenCalledTimes(2);
    });

    it.each([['route', 'success'], ['route', 'failure'], ['actor', 'success'], ['actor', 'failure']])('ignores a previous save after a %s change (%s) without changing the next editor', async (boundary, outcome) => {
      const savedAct = deferred<ReturnType<typeof sourceAct>>();
      updateActMock.mockReturnValue(savedAct.promise);
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const firstProps = await openEditor();
      let submit!: Promise<void>;
      act(() => { submit = (firstProps.onSubmit as (payload: unknown) => Promise<void>)({ clientId: 7, invoiceId: 618 }); });
      expect(editorProps().submitting).toBe(true);

      const nextId = boundary === 'route' ? 36 : 35;
      if (boundary === 'actor') authState.user = { id: 2, role: { id: 2 } };
      getActMock.mockResolvedValue(sourceAct(nextId, 'Следующий акт'));
      rerender(<ActDetailPage actId={nextId} onBack={vi.fn()} />);
      const nextProps = await openEditor();
      expect(nextProps.submitting).toBe(false);
      await act(async () => {
        if (outcome === 'success') savedAct.resolve(sourceAct(35, 'Устаревшее сохранение'));
        else savedAct.reject(new Error('Ошибка старого сохранения'));
        await submit;
      });

      expect(screen.getByTestId('act-modal-page')).toBeTruthy();
      expect(editorProps().act).toBe(nextProps.act);
      expect(editorProps().act).toMatchObject({ id: nextId, clientId: 7, invoiceId: 618 });
      expect(editorProps().submitting).toBe(false);
      expect(editorProps().errorMessage).toBeNull();
      expect(updateActMock).toHaveBeenCalledTimes(1);
    });

    it.each([401, 403, 404] as const)('invalidates the parent act and preview after the editor reports mandatory GET %s', async (status) => {
      const onBack = vi.fn();
      render(<ActDetailPage actId={35} onBack={onBack} />);
      const props = await openEditor();
      const unavailable = props.onActUnavailable as (id: number, status: 401 | 403 | 404) => void;

      await act(async () => {
        unavailable(35, status);
        await (props.onSubmit as (payload: unknown) => Promise<void>)({ clientId: 7, invoiceId: 618 });
        (props.onBack as () => void)();
      });

      expect(screen.queryByText('Разрешённый клиент')).toBeNull();
      expect(screen.queryByTestId('act-modal-page')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Редактировать акт' })).toBeNull();
      expect(screen.queryByText('Печатный шаблон акта')).toBeNull();
      expect(document.querySelector('iframe')).toBeNull();
      expect(updateActMock).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'К списку актов' }));
      expect(onBack).toHaveBeenCalledTimes(1);
    });

    it.each(['route', 'actor'] as const)('ignores an old editor denial and submit after a %s change', async (boundary) => {
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const props = await openEditor();
      const nextId = boundary === 'route' ? 36 : 35;
      if (boundary === 'actor') authState.user = { id: 2, role: { id: 2 } };
      getActMock.mockResolvedValue(sourceAct(nextId, 'Текущий разрешённый акт'));
      rerender(<ActDetailPage actId={nextId} onBack={vi.fn()} />);
      await screen.findByText('Текущий разрешённый акт');

      await act(async () => {
        (props.onActUnavailable as (id: number, status: number) => void)(35, 403);
        await (props.onSubmit as (payload: unknown) => Promise<void>)({ clientId: 7, invoiceId: 618 });
      });

      expect(screen.getByText('Текущий разрешённый акт')).toBeTruthy();
      expect(screen.queryByText('Нет доступа к акту.')).toBeNull();
      expect((await openEditor()).act).toMatchObject({ id: nextId, clientId: 7, invoiceId: 618 });
      expect(updateActMock).not.toHaveBeenCalled();
    });

    it.each(['route-aba', 'reopen'] as const)('rejects an earlier editor callback and submit after a %s cycle', async (cycle) => {
      const { rerender } = render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const previous = await openEditor();
      if (cycle === 'route-aba') {
        getActMock.mockResolvedValue(sourceAct(36, 'Промежуточный акт'));
        rerender(<ActDetailPage actId={36} onBack={vi.fn()} />);
        await screen.findByText('Промежуточный акт');
        getActMock.mockResolvedValue(sourceAct());
        rerender(<ActDetailPage actId={35} onBack={vi.fn()} />);
        await screen.findByText('Разрешённый клиент');
      } else {
        act(() => { (previous.onBack as () => void)(); });
        await screen.findByText('Разрешённый клиент');
      }
      const current = await openEditor();

      await act(async () => {
        (previous.onActUnavailable as (id: number, status: number) => void)(35, 403);
        await (previous.onSubmit as (payload: unknown) => Promise<void>)({ clientId: 7, invoiceId: 618 });
      });

      expect(screen.getByTestId('act-modal-page')).toBeTruthy();
      expect(editorProps().act).toBe(current.act);
      expect(editorProps().errorMessage).toBeNull();
      expect(updateActMock).not.toHaveBeenCalled();
    });

    it('does not restore a cached preview when its late response arrives after editor access denial', async () => {
      const preview = deferred<Blob>();
      downloadActDocumentMock.mockReturnValue(preview.promise);
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);
      const props = await openEditor();
      await act(async () => { (props.onActUnavailable as (id: number, status: number) => void)(35, 404); });
      await act(async () => { preview.resolve(new Blob(['<html>OLD PRIVATE PREVIEW</html>'], { type: 'text/html' })); });

      expect(screen.queryByText('Разрешённый клиент')).toBeNull();
      expect(screen.queryByText('Печатный шаблон акта')).toBeNull();
      expect(document.querySelector('iframe')).toBeNull();
      expect(screen.getByRole('button', { name: 'К списку актов' })).toBeTruthy();
    });

    it('does not show or fetch optional catalogs for a response belonging to another act ID', async () => {
      getActMock.mockResolvedValue(sourceAct(36));
      render(<ActDetailPage actId={35} onBack={vi.fn()} />);

      await screen.findByText('Акт не найден.');

      expect(screen.queryByRole('button', { name: 'Редактировать акт' })).toBeNull();
      expect(getClientsMock).not.toHaveBeenCalled();
      expect(getActResponsiblesMock).not.toHaveBeenCalled();
      expect(downloadActDocumentMock).not.toHaveBeenCalled();
    });
  });
});
