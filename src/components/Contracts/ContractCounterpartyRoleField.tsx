import type { ContractCounterpartyRole } from '../../types';
import { CONTRACT_COUNTERPARTY_ROLE_LABELS } from '../../utils/contracts';
import { SystemSelect } from '../ui/SystemSelect';

export function ContractCounterpartyRoleField({ value, onChange, disabled }: {
  value?: ContractCounterpartyRole | null;
  onChange: (role: ContractCounterpartyRole | null) => void;
  disabled?: boolean;
}) {
  return <label className="flex flex-col gap-1 text-sm text-slate-700">
    <span className="font-medium">Роль контрагента</span>
    <SystemSelect value={value ?? ''} disabled={disabled} className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
      onChange={event => {
        const role = event.target.value;
        onChange(role === 'Client' || role === 'Supplier' ? role : null);
      }}>
      <option value="">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Unspecified}</option>
      <option value="Client">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Client}</option>
      <option value="Supplier">{CONTRACT_COUNTERPARTY_ROLE_LABELS.Supplier}</option>
    </SystemSelect>
  </label>;
}
