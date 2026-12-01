import { useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import type {
  ContractTerminationCase, ContractTerminationConfirmation, ContractTerminationDisputeProtocolInput, ContractTerminationReconciliationObjection,
} from '../../types';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';
import { parseDisputedAmount } from './terminationDisputedAmount';

type Props = {
  contractId: number;
  owner: DocumentDeliveryRead;
  readCases: (search: string, page: number, signal: AbortSignal) => Promise<{ items: ContractTerminationCase[]; hasMore: boolean }>;
  objection: ContractTerminationReconciliationObjection | undefined | null;
  busy: boolean;
  onSave: (input: ContractTerminationDisputeProtocolInput) => void;
  onClose: () => void;
};

function documentReference(proof: ContractTerminationConfirmation) {
  return { caseId: proof.caseId, documentId: proof.id, documentVersion: proof.version };
}

export function ContractTerminationDisputeProtocolEditor({ contractId, owner, readCases, objection, busy, onSave, onClose }: Props) {
  const [choosing, setChoosing] = useState<'signed' | 'protocol' | null>(null);
  const [signedAct, setSignedAct] = useState<ContractTerminationConfirmation | null>(null);
  const [separateProtocol, setSeparateProtocol] = useState<ContractTerminationConfirmation | null>(null);
  const [combined, setCombined] = useState(false);
  const [details, setDetails] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const protocol = combined ? signedAct : separateProtocol;
  const disputedAmount = parseDisputedAmount(amountInput);
  const ready = !busy && !choosing && confirmed && signedAct && protocol && (objection || details.trim()) && !Number.isNaN(disputedAmount);

  return (
    <section aria-label="Акт с протоколом разногласий" className="basis-full space-y-2 rounded border border-slate-200 p-2">
      {!objection ? (
        <label className="block space-y-1">
          <span>С чем не согласен клиент</span>
          <textarea className="w-full rounded border border-slate-300 px-2 py-1" rows={3} maxLength={2000}
            disabled={busy} value={details} onChange={event => setDetails(event.target.value)} />
        </label>
      ) : null}
      {objection?.disputedAmount == null ? (
        <label className="grid gap-1">Сумма разногласий, ₽
          <input className="w-full max-w-60 rounded border border-slate-300 px-2 py-1" value={amountInput}
            inputMode="decimal" maxLength={16} disabled={busy} aria-invalid={Number.isNaN(disputedAmount)}
            onChange={event => setAmountInput(event.target.value)} />
        </label>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || choosing !== null} className="text-blue-700 underline disabled:opacity-50"
          onClick={() => setChoosing('signed')}>Выбрать подписанный акт</button>
        {signedAct ? <span>{signedAct.fileName}</span> : null}
      </div>
      <label className="flex items-center gap-2">
        <SystemCheckbox disabled={busy || choosing !== null} checked={combined}
          onChange={event => { setCombined(event.target.checked); setConfirmed(false); }} />
        Акт и протокол идут одним файлом
      </label>
      {!combined ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy || choosing !== null} className="text-blue-700 underline disabled:opacity-50"
            onClick={() => setChoosing('protocol')}>Выбрать протокол</button>
          {separateProtocol ? <span>{separateProtocol.fileName}</span> : null}
        </div>
      ) : null}
      {choosing ? (
        <ContractTerminationEvidencePicker key={choosing} contractId={contractId} owner={owner} readCases={readCases}
          signedReconciliation={choosing === 'signed'} disputeProtocol={choosing === 'protocol'}
          onClose={() => setChoosing(null)} onSelect={proof => {
            if (choosing === 'signed') setSignedAct(proof);
            else setSeparateProtocol(proof);
            setChoosing(null);
            setConfirmed(false);
          }} />
      ) : null}
      <label className="flex items-center gap-2">
        <SystemCheckbox checked={confirmed} disabled={busy || !signedAct || !protocol || choosing !== null}
          onChange={event => setConfirmed(event.target.checked)} />
        Клиент подписал эту версию акта с протоколом разногласий
      </label>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50" disabled={!ready}
          onClick={() => {
            if (ready && signedAct && protocol && owner.isCurrent())
              onSave({ signedAct: documentReference(signedAct), protocol: documentReference(protocol), details: details.trim() || undefined, disputedAmount });
          }}>Сохранить акт и протокол</button>
        <button type="button" disabled={busy || choosing !== null} onClick={onClose}>Отмена</button>
      </div>
    </section>
  );
}
