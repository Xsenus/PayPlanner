import { useState } from 'react';
import type { ContractTerminationOffsetTarget } from '../../types';
import { formatCurrencySmart } from '../../utils/formatters';

type Props = {
  targets: ContractTerminationOffsetTarget[];
  selectedId?: number;
  query?: string;
  loading: boolean;
  disabled?: boolean;
  hasMore?: boolean;
  onSearch: (query: string) => void;
  onSelect: (invoicePaymentId: number) => void;
};

export function ContractTerminationOffsetPicker({ targets, selectedId, query, loading, disabled, hasMore, onSearch, onSelect }: Props) {
  const [search, setSearch] = useState(query ?? '');
  const term = search.trim();
  const canSearch = !disabled && !loading && term !== query;
  return <>
    <label className="grid gap-1">Номер договора или счёта
      <input className="rounded border border-slate-300 px-2 py-1" disabled={disabled} value={search} maxLength={120}
        onChange={event => setSearch(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (canSearch) onSearch(term);
        }} />
    </label>
    <button type="button" className="justify-self-start font-medium text-blue-700 underline disabled:opacity-50"
      disabled={!canSearch} onClick={() => onSearch(term)}>Найти договор или счёт</button>
    <label className="grid gap-1">Счёт по другому договору
      <select className="rounded border border-slate-300 px-2 py-1" value={selectedId ?? ''}
        disabled={disabled || loading} onChange={event => onSelect(Number(event.target.value))}>
        <option value="">Выберите счёт</option>
        {targets.map(item => <option key={item.invoicePaymentId} value={item.invoicePaymentId}>
          Договор № {item.contractNumber}, счёт № {item.invoiceNumber}, остаток {formatCurrencySmart(item.outstanding).full}
        </option>)}
      </select>
    </label>
    {loading ? <p role="status">Ищем счета…</p> : query !== undefined && !targets.length ? <p>Подходящих счетов пока нет.</p> : null}
    {hasMore ? <p>Уточните номер, чтобы найти счёт в длинном списке.</p> : null}
  </>;
}
