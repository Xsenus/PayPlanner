import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractTerminationConfirmation } from '../../types';
import { ContractTerminationRefundPanel } from './ContractTerminationRefundPanel';

const api = vi.hoisted(() => ({
  getContractTerminationRefund: vi.fn(), requestRefundDetails: vi.fn(), confirmRefundDetails: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: api }));
const document = { id: 17, version: 2, caseId: 51, caseTitle: 'Дело', fileName: 'Документ.pdf' };
vi.mock('./ContractTerminationEvidencePicker', () => ({
  ContractTerminationEvidencePicker: ({ onSelect }: { onSelect: (item: ContractTerminationConfirmation) => void }) => <>
    <button onClick={() => onSelect({ ...document, caseId: 52 })}>Из другого дела</button>
    <button onClick={() => onSelect(document)}>Из дела задачи</button>
  </>,
}));
const view = {
  message: 'Переплата', offer: {
    amount: 4000, version: 'v1', reconciliationVersionId: 'a', earliestDueDate: '2026-01-01',
    bankAccounts: [{ id: 31, name: 'Банк' }], accountants: [{ id: 11, name: 'Бухгалтер' }],
  },
};
const pending = {
  taskId: 5, caseId: 51, assignee: 'Исполнитель', dueAtUtc: '2026-01-02T12:00:00Z',
  requestedAtUtc: '2025-12-30T12:00:00Z', letter: 'Письмо для клиента', canConfirm: true, suggestBalanceCredit: false,
};
const props = { contractId: 12, owner: { isCurrent: () => true }, onRequest: vi.fn() };
const ask = 'Создать задачу на получение реквизитов';
const choose = 'Выбрать документ с реквизитами';
const confirm = 'Подтвердить реквизиты по документу';

describe('Запрос реквизитов при возврате', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getContractTerminationRefund.mockResolvedValue(view);
  });
  afterEach(cleanup);

  it('назначает одну задачу, сверяет дело и подтверждает документ без списания', async () => {
    let finish!: (value: typeof pending) => void;
    api.requestRefundDetails.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    api.confirmRefundDetails.mockResolvedValue({ ...pending, confirmation: document, canConfirm: false });
    render(<ContractTerminationRefundPanel {...props} />);
    const button = await screen.findByText(ask);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.requestRefundDetails).toHaveBeenCalledTimes(1);
    expect(api.requestRefundDetails).toHaveBeenCalledWith(12, 'v1', expect.any(AbortSignal));
    await act(async () => finish(pending));
    expect(await screen.findByText(pending.letter)).toBeTruthy();
    fireEvent.click(screen.getByText(choose));
    fireEvent.click(screen.getByText('Из другого дела'));
    expect(screen.queryByText(confirm)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('51');
    fireEvent.click(screen.getByText(choose));
    fireEvent.click(screen.getByText('Из дела задачи'));
    fireEvent.click(screen.getByText(confirm));
    expect(await screen.findByText(/Реквизиты подтверждены документом/)).toBeTruthy();
    expect(api.confirmRefundDetails).toHaveBeenCalledWith(12, {
      version: 'v1', taskId: 5, documentId: 17, documentVersion: 2,
    }, expect.any(AbortSignal));
    expect(props.onRequest).not.toHaveBeenCalled();
    expect(screen.queryByText(ask)).toBeNull();
    expect(screen.queryByText(confirm)).toBeNull();
  });

  it('после смены договора игнорирует старый ответ и очищает счёт', async () => {
    let finish!: (value: typeof pending) => void;
    api.requestRefundDetails.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<ContractTerminationRefundPanel {...props} />);
    fireEvent.change(await screen.findByLabelText('Расчётный счёт получателя'), { target: { value: '40817810000000000022' } });
    fireEvent.click(screen.getByText(ask));
    rerender(<ContractTerminationRefundPanel {...props} contractId={13} />);
    expect(api.requestRefundDetails.mock.calls[0][2].aborted).toBe(true);
    await act(async () => finish(pending));
    expect(screen.queryByText(pending.letter)).toBeNull();
    expect((await screen.findByLabelText('Расчётный счёт получателя') as HTMLInputElement).value).toBe('');
  });

  it('позволяет наблюдателю проверить статус без подтверждения и автоматического зачёта', async () => {
    api.getContractTerminationRefund.mockResolvedValue({
      ...view, detailsRequest: { ...pending, canConfirm: false, suggestBalanceCredit: true },
    });
    render(<ContractTerminationRefundPanel {...props} />);
    expect(await screen.findByText(/только с письменного согласия/)).toBeTruthy();
    expect(screen.queryByText(choose)).toBeNull();
    expect(screen.queryByText(confirm)).toBeNull();
    fireEvent.click(screen.getByText('Проверить подтверждение'));
    expect(await screen.findByText(pending.letter)).toBeTruthy();
    expect(api.getContractTerminationRefund).toHaveBeenCalledTimes(2);
    expect(props.onRequest).not.toHaveBeenCalled();
  });
});
