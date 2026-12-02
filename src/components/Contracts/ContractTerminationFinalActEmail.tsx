import { useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ClientReconciliationEmailDelivery, ContractTerminationFinalActEmail as Preview } from '../../types';
import { createClientRequestId } from '../../utils/clientRequestId';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

const status: Record<ClientReconciliationEmailDelivery['state'], string> = {
  Sending: 'Отправка началась.',
  Sent: 'Письмо принято почтовым сервером. Подпись клиента ещё нужно получить.',
  Unavailable: 'Письмо не было отправлено.',
  Uncertain: 'Результат отправки не подтверждён. Проверьте отправку перед повторной передачей акта.',
};
const action = 'font-medium text-blue-700 underline disabled:opacity-50';

export function ContractTerminationFinalActEmail({ contractId, owner, disabled }: {
  contractId: number;
  owner: DocumentDeliveryRead;
  disabled?: boolean;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [delivery, setDelivery] = useState<ClientReconciliationEmailDelivery | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [contractId, owner]);

  const run = async (operation: (signal: AbortSignal) => Promise<void>, fallback: string) => {
    if (pending.current || !owner.isCurrent() || disabled) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setBusy(true);
    try {
      await operation(controller.signal);
    } catch (failure) {
      if (owner.isCurrent() && !controller.signal.aborted) setError(extractDisplayErrorMessage(failure, fallback));
    } finally {
      if (pending.current === controller) pending.current = null;
      if (owner.isCurrent() && !controller.signal.aborted) setBusy(false);
    }
  };

  const open = () => run(async signal => {
    const result = await apiService.getContractTerminationFinalActEmailPreview(contractId, signal);
    if (!owner.isCurrent() || signal.aborted) return;
    setPreview(result.confirmation && result.recipient ? result : null);
    setDelivery(result.delivery ?? null);
  }, 'Не удалось проверить данные для отправки итогового акта.');

  const confirm = () => {
    if (!preview?.confirmation) return;
    const { confirmation } = preview;
    return run(async signal => {
      setPreview(null);
      const result = await apiService.sendContractTerminationFinalActEmail(contractId, confirmation, createClientRequestId(), signal);
      if (owner.isCurrent() && !signal.aborted) setDelivery(result);
    }, 'Не удалось проверить результат. Откройте отправку ещё раз, чтобы посмотреть статус.');
  };
  return (
    <div className="space-y-1" aria-label="Отправка итогового акта">
      {error && <p role="alert">{error}</p>}
      {delivery && <p role="status">{delivery.recipient} · {status[delivery.state]}</p>}
      {preview ? <div className="space-y-1">
        <p>Отправить итоговый акт за период с {toRuDate(preview.periodFrom)} по {toRuDate(preview.periodTo)} на {preview.recipient}?</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={action} disabled={disabled || busy} onClick={() => void confirm()}>Подтвердить отправку</button>
          <button type="button" className={action} onClick={() => setPreview(null)}>Отмена</button>
        </div>
      </div> : delivery?.state !== 'Sent' && <button type="button" className={action} disabled={disabled || busy} onClick={() => void open()}>
        {delivery?.state === 'Sending' || delivery?.state === 'Uncertain' ? 'Проверить статус отправки' : 'Отправить итоговый акт по email'}
      </button>}
    </div>
  );
}
