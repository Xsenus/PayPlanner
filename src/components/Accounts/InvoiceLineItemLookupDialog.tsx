import { SystemSelect } from '../ui/SystemSelect';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';

export interface InvoiceLineItemLookupOption {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
}

export interface InvoiceLineItemLookupFilterOption {
  value: string;
  label: string;
}

interface InvoiceLineItemLookupDialogProps {
  open: boolean;
  title: string;
  query: string;
  name: string;
  value?: string;
  options: InvoiceLineItemLookupOption[];
  searchPlaceholder: string;
  noOptionsText?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  maxWidthClassName?: string;
  applyDisabled?: boolean;
  filterLabel?: string;
  filterValue?: string;
  filterOptions?: InvoiceLineItemLookupFilterOption[];
  filterAllLabel?: string;
  onQueryChange: (value: string) => void;
  onClose: () => void;
  onSelect: (value: string) => void;
  onNameChange: (value: string) => void;
  onClear: () => void;
  onApply: () => void;
  onFilterChange?: (value: string) => void;
}

function normalizeLookupQuery(value: string): string {
  return value.trim().toLocaleLowerCase('ru');
}

export function InvoiceLineItemLookupDialog({
  open,
  title,
  query,
  name,
  value,
  options,
  searchPlaceholder,
  noOptionsText = 'Ничего не найдено',
  loading = false,
  error,
  onRetry,
  maxWidthClassName = 'max-w-3xl',
  applyDisabled,
  filterLabel,
  filterValue = '',
  filterOptions,
  filterAllLabel = 'Все категории',
  onQueryChange,
  onClose,
  onSelect,
  onNameChange,
  onClear,
  onApply,
  onFilterChange,
}: InvoiceLineItemLookupDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameFieldRef = useRef<HTMLTextAreaElement>(null);
  const trapDialogKeys = useModalFocusTrap(dialogRef, open, onClose, nameFieldRef);

  const filteredOptions = useMemo(() => {
    const normalizedQuery = normalizeLookupQuery(query);
    if (!normalizedQuery) {
      return options;
    }

    return options.filter((option) => {
      const haystack = normalizeLookupQuery(
        [option.label, option.description ?? '', ...(option.keywords ?? [])].join(' '),
      );
      return haystack.includes(normalizedQuery);
    });
  }, [options, query]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-900/50 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
        if (!event.defaultPrevented) trapDialogKeys(event);
      }} className={`flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${maxWidthClassName}`}>
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-slate-900">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            aria-label="Закрыть"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 space-y-3 overflow-y-auto px-4 py-3">
          <label className="block space-y-1 text-sm font-medium text-slate-700">
            <span>Наименование в счёте</span>
            <textarea
              ref={nameFieldRef}
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              rows={4}
              className="block w-full resize-y rounded-lg border border-slate-300 px-3 py-2 font-normal focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </label>
          <button type="button" onClick={onClear} disabled={!name && !value} className="rounded text-sm text-slate-600 underline hover:text-slate-900 disabled:opacity-50">
            Очистить наименование
          </button>
          {loading ? <p className="text-xs text-slate-500">Загрузка справочника услуг...</p> : null}
          {error ? <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{error}
            {onRetry ? <button type="button" onClick={onRetry} disabled={loading} className="ml-2 underline">Повторить загрузку услуг</button> : null}
          </div> : null}
          {filterOptions?.length && onFilterChange && filterLabel ? (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <label className="min-w-0 flex-1">
                  <span className="mb-2 block text-sm font-medium text-slate-700">{filterLabel}</span>
                  <div className="relative">
                    <SystemSelect
                      value={filterValue}
                      onChange={(event) => onFilterChange(event.target.value)}
                      disabled={loading || Boolean(error)}
                      data-testid="invoice-line-item-lookup-filter-select"
                      className="w-full appearance-none rounded-2xl border border-slate-300 bg-white px-4 py-3 pr-11 text-sm text-slate-700 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    >
                      <option value="">{filterAllLabel}</option>
                      {filterOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </SystemSelect>
                    <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                </label>
              </div>
            </div>
          ) : null}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              data-testid="invoice-line-item-lookup-query-input"
              className="w-full rounded-2xl border border-slate-300 bg-slate-50 py-3 pl-10 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div className="text-sm text-slate-500">
            Найдено: {filteredOptions.length}
            {query.trim() ? ` из ${options.length}` : ''}
          </div>

          <div className="space-y-2">
            {filteredOptions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                {noOptionsText}
              </div>
            ) : (
              filteredOptions.map((option) => {
                const isSelected = option.value === value;

                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onSelect(option.value)}
                    disabled={loading || Boolean(error)}
                    data-testid={`invoice-line-item-lookup-option-${option.value}`}
                    className={`flex w-full items-center justify-between gap-4 rounded-2xl border px-4 py-3 text-left transition ${
                      isSelected
                        ? 'border-blue-200 bg-blue-50/80'
                        : 'border-slate-200 bg-white hover:border-blue-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="whitespace-pre-wrap break-words font-medium text-slate-900">{option.label}</div>
                      {option.description ? (
                        <div className="mt-1 text-sm text-slate-500">{option.description}</div>
                      ) : null}
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-sm ${
                        isSelected
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {isSelected ? <Check className="h-4 w-4" /> : null}
                      {isSelected ? 'Выбрано' : 'Выбрать'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
          >
            Отмена
          </button>
          <button type="button" onClick={onApply} disabled={applyDisabled} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
            Применить наименование
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
