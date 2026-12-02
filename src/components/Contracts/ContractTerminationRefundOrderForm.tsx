import { useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type { ContractTerminationRefundOrder } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

type Props = {
  contractId: number;
  order: ContractTerminationRefundOrder;
  owner: DocumentDeliveryRead;
  debitConfirmed: boolean;
  disabled?: boolean;
  onSaved: (order: ContractTerminationRefundOrder) => void;
};

const field = 'min-w-0 rounded border border-slate-300 px-2 py-1';

export function ContractTerminationRefundOrderForm({ contractId, order, owner, debitConfirmed, disabled, onSaved }: Props) {
  const [number, setNumber] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const timeZone = useUserTimeZone();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [contractId, owner]);
  const canSave = order.canRecord && !debitConfirmed && !disabled && !saving && number.trim() && orderDate;

  const save = async () => {
    if (!canSave || request.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () => owner.isCurrent() && !controller.signal.aborted;
    setSaving(true);
    setError('');
    try {
      const result = await apiService.recordContractTerminationRefundOrder(
        contractId, { taskId: order.taskId, number: number.trim(), orderDate }, controller.signal);
      if (current()) onSaved(result);
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось сохранить платёжное поручение.'));
    } finally {
      if (request.current === controller) request.current = null;
      if (current()) setSaving(false);
    }
  };

  return <div className="space-y-2 rounded border border-slate-200 p-2">
    {order.number
      ? <p>Поручение №{order.number} от {toRuDate(order.orderDate)} зарегистрировано.</p>
      : !debitConfirmed && <p>Подготовка платёжного поручения до {formatDateTimeInTimeZone(order.dueAtUtc, timeZone)}.</p>}
    <a href={'/tasks/' + order.taskId} className="text-blue-700 underline" target="_blank" rel="noreferrer">
      Задача на подготовку поручения №{order.taskId}
    </a>
    {error && <p role="alert">{error}</p>}
    {order.canRecord && !debitConfirmed && <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1">Номер поручения
        <input className={field} value={number} onChange={event => setNumber(event.target.value)}
          maxLength={32} disabled={saving || disabled} />
      </label>
      <label className="grid gap-1">Дата поручения
        <input className={field} type="date" value={orderDate} onChange={event => setOrderDate(event.target.value)}
          disabled={saving || disabled} />
      </label>
      <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50"
        disabled={!canSave} onClick={() => void save()}>Зарегистрировать поручение</button>
    </div>}
  </div>;
}
