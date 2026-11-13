import type { ContractCounterpartyRole } from '../../types';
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
      <option value="">Не указана</option>
      <option value="Client">Клиент</option>
      <option value="Supplier">Поставщик</option>
    </SystemSelect>
  </label>;
}
