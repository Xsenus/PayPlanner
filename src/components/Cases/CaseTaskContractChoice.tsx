import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import type { TaskBillingContractOption } from '../../utils/taskJournalStore';

export interface Choice {
  contracts: TaskBillingContractOption[];
  title: string;
  current: () => boolean;
  finish: (contract: TaskBillingContractOption | null) => void;
}

export function ContractChoice({ choice }: { choice: Choice }) {
  const dialog = useRef<HTMLDivElement>(null);
  const keyDown = useModalFocusTrap(dialog, true, () => choice.finish(null));
  return createPortal(
    <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-950/40 p-4">
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="Выбор договора по делу" onKeyDown={keyDown}
        className="max-h-[85vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <h2 className="text-lg font-bold text-slate-900">По какому договору создать задачу?</h2>
        <p className="break-words text-sm text-slate-600">{choice.title}</p>
        {choice.contracts.map(contract => (
          <button key={contract.id} type="button" onClick={() => choice.finish(contract)}
            className="block w-full rounded-xl border border-slate-200 p-3 text-left text-sm hover:border-blue-500">
            <span className="block break-words font-semibold">№{contract.number} · {contract.title}</span>
            {contract.billingMode === 'Actual' ? 'По факту · учесть для будущего счёта' : 'В рамках фиксированной суммы'}
          </button>
        ))}
        <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => choice.finish(null)}>Отмена</button>
      </div>
    </div>, document.body);
}
