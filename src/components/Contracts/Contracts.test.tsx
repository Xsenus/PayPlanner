import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRolePermissions } from '../../types/permissions';
import type { Contract } from '../../types';
import { Contracts } from './Contracts';

const { useRolePermissionsMock } = vi.hoisted(() => ({
  useRolePermissionsMock: vi.fn(),
}));

function createPersistedTableSettings(
  columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>,
  defaultPageSize: number,
) {
  const orderedKeys = columns
    .filter((column) => column.defaultVisible !== false)
    .map((column) => column.key);

  return {
    columnOrder: orderedKeys,
    orderedVisibleColumns: orderedKeys,
    visibleColumns: orderedKeys,
    pageSize: defaultPageSize,
    setPageSize: vi.fn(),
    draggingColumn: null,
    toggleColumn: vi.fn(),
    moveColumn: vi.fn(),
    handleColumnDragStart: vi.fn(),
    handleColumnDragOver: vi.fn(),
    handleColumnDrop: vi.fn(),
    handleColumnDragEnd: vi.fn(),
    handleResizeStart: vi.fn(),
    getColumnWidth: (key: string) =>
      columns.find((column) => column.key === key)?.defaultWidth ?? 180,
    getTableWidth: (extraWidth = 0, minimumWidth = 0) =>
      Math.max(
        minimumWidth,
        orderedKeys.reduce(
          (sum, key) => sum + (columns.find((column) => column.key === key)?.defaultWidth ?? 180),
          extraWidth,
        ),
      ),
    resetTableSettings: vi.fn(),
  };
}

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 7, role: { id: 1 } } }),
}));

vi.mock('../../contexts/TabContext', () => ({
  useTabNavigation: () => ({ setActiveTab: vi.fn() }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ confirm: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: useRolePermissionsMock,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
}));

vi.mock('../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: () => undefined }),
}));

vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

vi.mock('../../hooks/useDocumentStatusSettings', () => ({
  useDocumentStatusSettings: () => [],
}));

vi.mock('../../hooks/usePersistedTableSettings', () => ({
  usePersistedTableSettings: ({
    columns,
    defaultPageSize,
  }: {
    columns: Array<{ key: string; defaultWidth?: number; defaultVisible?: boolean }>;
    defaultPageSize: number;
  }) => createPersistedTableSettings(columns, defaultPageSize),
}));

vi.mock('../ui/LookupSelect', () => ({
  LookupSelect: ({
    label,
    value,
    onChange,
    emptyOptionLabel,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    emptyOptionLabel?: string;
  }) => (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{emptyOptionLabel ?? 'Все'}</option>
      </select>
    </label>
  ),
}));

vi.mock('../ui/TableColumnSettings', () => ({
  TableColumnSettings: () => <div data-testid="table-column-settings" />,
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getContracts: vi.fn(),
    getContractCreationResult: vi.fn(),
    getClientsV1: vi.fn(),
    deleteContract: vi.fn(),
    updateContractStatus: vi.fn(),
  },
}));

import { apiService } from '../../services/api';

const concludedContract: Contract = {
  id: 17,
  number: 'DOG-17',
  title: 'Договор с клиентом',
  date: '2026-06-17',
  startDate: '2026-06-18',
  description: 'Проверка статуса договора',
  billingMode: 'Fixed',
  status: 'Concluded',
  isOpenEnded: false,
  amount: 21000,
  validUntil: '2026-12-31',
  createdAt: '2026-06-17T08:00:00Z',
  updatedAt: '2026-06-17T09:00:00Z',
  invoiceAmountTotal: 0,
  activeIncomeInvoiceAmountTotal: 0,
  actAmountTotal: 0,
  paymentAmountTotal: 0,
  clients: [
    {
      id: 77,
      name: 'Баннова Мария Александровна',
    },
  ],
};

describe('Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useRolePermissionsMock.mockReturnValue(defaultRolePermissions);
    vi.mocked(apiService.getClientsV1).mockResolvedValue([]);
    vi.mocked(apiService.getContracts).mockResolvedValue({
      items: [concludedContract],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });

  it('opens the original contract for termination without recording a quick status change', async () => {
    const open = vi.fn();
    useRolePermissionsMock.mockReturnValue({
      ...defaultRolePermissions, contracts: { ...defaultRolePermissions.contracts, canEdit: true },
    });
    render(<Contracts initialFilters={{ counterpartyRole: 'Unspecified' }}
      onBackToAccountingOverview={() => undefined} onOpenContract={open} />);

    fireEvent.click(await screen.findByTitle('Изменить статус договора'));
    fireEvent.click(screen.getByRole('button', { name: /^Расторгнут Расторжение/ }));
    expect(screen.getByText(/В карточке нажмите «Расторгнуть»/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть карточку договора' }));

    expect(open).toHaveBeenCalledExactlyOnceWith(concludedContract.id, expect.objectContaining({ counterpartyRole: 'Unspecified' }));
    expect(apiService.updateContractStatus).not.toHaveBeenCalled();
  });

  it('checks an interrupted creation after remount and opens the confirmed contract', async () => {
    const requestId = '7d7841ac-ef92-4f4a-bbf9-463d5a57f2ef';
    const token = `header.${btoa(JSON.stringify({ sub: '7' }))}.signature`;
    const key = `pp.contract-creation.v1:7:contract-journal-test:${requestId}`;
    const otherKey = `pp.contract-creation.v1:8:contract-journal-test:${requestId}`;
    localStorage.setItem('pp_token', token);
    localStorage.setItem('pp.auth-session-epoch.v1', 'contract-journal-test');
    sessionStorage.setItem(key, '1');
    sessionStorage.setItem(otherKey, '1');
    const open = vi.fn();
    vi.mocked(apiService.getContractCreationResult).mockResolvedValueOnce(undefined).mockResolvedValueOnce(concludedContract);
    try {
      const first = render(<Contracts onOpenContract={open} />);
      expect(screen.getByRole('button', { name: 'Проверить сохранение договора' })).toBeTruthy();
      first.unmount();

      render(<Contracts onOpenContract={open} />);
      const check = screen.getByRole('button', { name: 'Проверить сохранение договора' });
      fireEvent.click(check);
      await screen.findByText('Сохранение пока не подтверждено. Результат можно проверить ещё раз.');
      expect(open).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(key)).toBe('1');

      fireEvent.click(check);
      await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(concludedContract.id, undefined));
      expect(apiService.getContractCreationResult).toHaveBeenNthCalledWith(1, requestId);
      expect(apiService.getContractCreationResult).toHaveBeenNthCalledWith(2, requestId);
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(sessionStorage.getItem(otherKey)).toBe('1');
    } finally {
      localStorage.removeItem('pp_token');
      localStorage.removeItem('pp.auth-session-epoch.v1');
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(otherKey);
    }
  });

  it('ignores a recovery response after the session changes', async () => {
    const requestId = '7d7841ac-ef92-4f4a-bbf9-463d5a57f2ef';
    const key = `pp.contract-creation.v1:7:old-session:${requestId}`;
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: '7' }))}.signature`);
    localStorage.setItem('pp.auth-session-epoch.v1', 'old-session');
    sessionStorage.setItem(key, '1');
    let respond!: (value: Contract) => void;
    vi.mocked(apiService.getContractCreationResult).mockReturnValueOnce(new Promise<Contract>(resolve => { respond = resolve; }));
    try {
      const open = vi.fn();
      const journal = render(<Contracts onOpenContract={open} />);
      fireEvent.click(screen.getByRole('button', { name: 'Проверить сохранение договора' }));
      localStorage.setItem('pp.auth-session-epoch.v1', 'new-session');
      journal.rerender(<Contracts onOpenContract={open} />);
      await act(async () => respond(concludedContract));
      expect(open).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Проверить сохранение договора' })).toBeNull();
      expect(sessionStorage.getItem(key)).toBe('1');
    } finally {
      localStorage.removeItem('pp_token');
      localStorage.removeItem('pp.auth-session-epoch.v1');
      sessionStorage.removeItem(key);
    }
  });

  it('shows the concluded contract status and sends it to the API filter', async () => {
    render(<Contracts />);

    expect(await screen.findByText('DOG-17')).toBeTruthy();
    expect(screen.getAllByText('Подписан клиентом').length).toBeGreaterThanOrEqual(2);

    fireEvent.change(screen.getByLabelText('Статус'), {
      target: { value: 'Concluded' },
    });

    await waitFor(() => {
      expect(apiService.getContracts).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'Concluded' }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('loads the journal with the dates and status supplied by the accounting overview', async () => {
    const filters = { from: '2026-06-01', to: '2026-06-30', status: 'Concluded' } as const;
    render(<Contracts initialFilters={filters} />);
    expect(await screen.findByText('DOG-17')).toBeTruthy();
    expect(screen.getByLabelText('Статус')).toHaveProperty('value', 'Concluded');
    expect(apiService.getContracts).toHaveBeenCalledWith(
      expect.objectContaining({ ...filters, page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(vi.mocked(apiService.getContracts).mock.calls.every(([request]) => request?.status === 'Concluded')).toBe(true);
  });

  it('shows the counterparty role for each contract and sends the missing-role filter', async () => {
    vi.mocked(apiService.getContracts).mockResolvedValueOnce({
      items: [
        { ...concludedContract, counterpartyRole: 'Client' },
        { ...concludedContract, id: 18, number: 'DOG-18', counterpartyRole: 'Supplier' },
        { ...concludedContract, id: 19, number: 'DOG-19', counterpartyRole: null },
        { ...concludedContract, id: 20, number: 'DOG-20' },
      ],
      total: 4, page: 1, pageSize: 20,
    }).mockResolvedValueOnce({
      items: [{ ...concludedContract, id: 19, number: 'DOG-19', counterpartyRole: null }],
      total: 1, page: 1, pageSize: 20,
    });

    render(<Contracts />);

    expect(await screen.findByRole('cell', { name: 'Поставщик' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: /Роль контрагента/ })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Клиент' })).toBeTruthy();
    expect(screen.getAllByRole('cell', { name: 'Не указана' })).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Роль контрагента'), { target: { value: 'Unspecified' } });

    expect(await screen.findByText('DOG-19')).toBeTruthy();
    expect(screen.queryByText('DOG-18')).toBeNull();
    expect(apiService.getContracts).toHaveBeenLastCalledWith(
      expect.objectContaining({ counterpartyRole: 'Unspecified', page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('returns to the last available page when a contract leaves the restored role filter', async () => {
    vi.mocked(apiService.getContracts).mockResolvedValueOnce({
      items: [], total: 39, page: 3, pageSize: 20,
    }).mockResolvedValueOnce({
      items: [concludedContract], total: 39, page: 2, pageSize: 20,
    });
    const open = vi.fn();
    render(<Contracts initialPosition={{
      from: '2026-06-01', to: '2026-06-30', counterpartyRole: 'Unspecified',
      search: '', clientFilter: 'all', sort: { key: 'date', direction: 'desc' }, page: 3, pageSize: 20,
    }} onBackToAccountingOverview={() => undefined} onOpenContract={open} />);

    fireEvent.click(await screen.findByText('DOG-17'));
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(vi.mocked(apiService.getContracts).mock.calls.map(([request]) => [request?.page, request?.counterpartyRole]))
      .toEqual([[3, 'Unspecified'], [2, 'Unspecified']]);
    expect(open).toHaveBeenCalledWith(17, expect.objectContaining({ page: 2, counterpartyRole: 'Unspecified' }));
  });

  it('opens contracts without a role across all dates and preserves that selection when opening a contract', async () => {
    const open = vi.fn();
    render(<Contracts initialFilters={{ counterpartyRole: 'Unspecified' }}
      onBackToAccountingOverview={() => undefined} onOpenContract={open} />);

    fireEvent.click(await screen.findByText('DOG-17'));
    expect(screen.getByLabelText('Роль контрагента')).toHaveProperty('value', 'Unspecified');
    expect(screen.getByLabelText('С даты')).toHaveProperty('value', '');
    expect(screen.getByLabelText('По дату')).toHaveProperty('value', '');
    expect(apiService.getContracts).toHaveBeenCalledWith(
      expect.objectContaining({ from: undefined, to: undefined, dateBasis: undefined, counterpartyRole: 'Unspecified', page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(open).toHaveBeenCalledWith(17, expect.objectContaining({ from: '', to: '', counterpartyRole: 'Unspecified' }));
  });

  it('shows and sorts by the event date supplied by the overview and can switch to contract dates', async () => {
    const filters = { from: '2026-06-01', to: '2026-06-30', dateBasis: 'terminated' } as const;
    vi.mocked(apiService.getContracts).mockResolvedValue({
      items: [{ ...concludedContract, status: 'Terminated', terminationDate: '2026-06-27' }], total: 1, page: 1, pageSize: 20,
    });
    render(<Contracts initialFilters={filters} />);
    expect(await screen.findByText('DOG-17')).toBeTruthy();
    const dateBasis = screen.getByLabelText('Отбор по дате');
    expect(dateBasis).toHaveProperty('value', 'terminated');
    expect(apiService.getContracts).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...filters, status: undefined, page: 1, sortBy: 'activityDate', sortDir: 'desc' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByRole('cell', { name: '27.06.2026' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Дата расторжения' }));
    expect(apiService.getContracts).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...filters, sortBy: 'activityDate', sortDir: 'asc' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    fireEvent.change(dateBasis, { target: { value: '' } });
    await waitFor(() => expect(apiService.getContracts).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: filters.from, to: filters.to, dateBasis: undefined, sortBy: 'date' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
  });

  it('restores a journal position on the first request and resets the page when dates change', async () => {
    vi.mocked(apiService.getContracts).mockResolvedValue({ items: [concludedContract], total: 50, page: 2, pageSize: 20 });
    const open = vi.fn();
    render(<Contracts initialPosition={{
      from: '2026-06-01', to: '2026-06-30', search: 'DOG', clientFilter: 'all', sort: { key: 'number', direction: 'asc' },
      page: 2, pageSize: 20,
    }} onBackToAccountingOverview={() => undefined} onOpenContract={open} />);
    fireEvent.click(await screen.findByText('DOG-17'));
    expect(apiService.getContracts).toHaveBeenNthCalledWith(1, expect.objectContaining({ page: 2, search: 'DOG', sortBy: 'number' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(open).toHaveBeenCalledWith(17, expect.objectContaining({ page: 2, search: 'DOG' }));
    fireEvent.change(screen.getByLabelText('С даты'), { target: { value: '2026-06-02' } });
    expect(apiService.getContracts).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-06-02', page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('describes full invoicing in the journal separately from the contract status', async () => {
    vi.mocked(apiService.getContracts).mockResolvedValue({
      items: [{ ...concludedContract, invoiceAmountTotal: 31000, activeIncomeInvoiceAmountTotal: 21000 }],
      page: 1, pageSize: 20, total: 1,
    });
    render(<Contracts />);
    expect(await screen.findByText(/Выставлена вся сумма/)).toBeTruthy();
    expect(screen.queryByText('Исполнен')).toBeNull();
  });

  it('keeps client links and client filter closed when clients section is hidden', async () => {
    useRolePermissionsMock.mockReturnValue({
      ...defaultRolePermissions,
      clients: {
        ...defaultRolePermissions.clients,
        canView: false,
      },
    });
    const onOpenClient = vi.fn();

    render(<Contracts onOpenClient={onOpenClient} />);

    expect(await screen.findByText('DOG-17')).toBeTruthy();
    expect(screen.getByText('Баннова Мария Александровна')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Баннова Мария Александровна/ })).toBeNull();
    expect(screen.queryByLabelText('Клиент')).toBeNull();
    expect(apiService.getClientsV1).not.toHaveBeenCalled();
    expect(onOpenClient).not.toHaveBeenCalled();
  });
});
