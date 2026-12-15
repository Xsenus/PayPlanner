import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface LookupSelectOption {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
}

interface LookupSelectProps {
  label?: string;
  value: string;
  options: LookupSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  title?: string;
  dictionaryLabel?: string;
  searchPlaceholder?: string;
  emptyOptionLabel?: string;
  emptyOptionDescription?: string;
  helperText?: string;
  required?: boolean;
  disabled?: boolean;
  buttonClassName?: string;
  overlayClassName?: string;
  presentation?: 'dialog' | 'inline-search';
  onSearchPendingChange?: (pending: boolean) => void;
  onDialogQueryChange?: (query: string) => void;
  dialogSearchStatus?: string;
  inlineResultLimit?: number;
  noOptionsText?: string;
}

const RUSSIAN_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

function normalizeBase(value: string) {
  return value
    .trim()
    .toLocaleLowerCase('ru')
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ');
}

function transliterateRussian(value: string) {
  return value.replace(/[а-я]/g, (char) => RUSSIAN_TO_LATIN[char] ?? char);
}

function normalizeTextVariants(value: string) {
  const normalized = normalizeBase(value);
  if (!normalized) {
    return [];
  }

  const transliterated = transliterateRussian(normalized);
  return transliterated === normalized ? [normalized] : [normalized, transliterated];
}

export function LookupSelect({
  label,
  value,
  options,
  onChange,
  placeholder = 'Не выбрано',
  title,
  dictionaryLabel = 'Справочник',
  searchPlaceholder = 'Поиск',
  emptyOptionLabel,
  emptyOptionDescription = 'Очистить значение',
  helperText,
  required = false,
  disabled = false,
  buttonClassName = '',
  overlayClassName = 'z-[2300]',
  presentation = 'dialog',
  onSearchPendingChange,
  onDialogQueryChange,
  dialogSearchStatus,
  inlineResultLimit = 10,
  noOptionsText = 'Ничего не найдено',
}: LookupSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);
  const inlineListboxId = useId();

  useEffect(() => {
    if (open && activeIndex >= 0) activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const queryVariants = normalizeTextVariants(query);
    if (queryVariants.length === 0) {
      return options;
    }

    return options.filter((option) => {
      const haystackVariants = normalizeTextVariants([
        option.label,
        option.description ?? '',
        ...(option.keywords ?? []),
      ].join(' '));

      return queryVariants.some((queryVariant) =>
        haystackVariants.some((haystackVariant) => haystackVariant.includes(queryVariant)),
      );
    });
  }, [options, query]);

  const handleOpen = () => {
    if (disabled) {
      return;
    }

    setQuery('');
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
    onSearchPendingChange?.(false);
    onDialogQueryChange?.('');
  };

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    handleClose();
  };

  const triggerLabel = selectedOption?.label ?? placeholder;
  const modalTitle = title ?? label ?? 'Справочник';

  if (presentation === 'inline-search') {
    const visibleOptions = filteredOptions.slice(0, inlineResultLimit);
    const inputValue = open ? query : selectedOption?.label ?? query;

    return (
      <div
        className="relative space-y-1"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            handleClose();
          }
        }}
      >
        {label ? (
          <label htmlFor={`${inlineListboxId}-input`} className="block text-sm font-medium text-slate-700">
            {label}{required ? ' *' : ''}
          </label>
        ) : null}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            id={`${inlineListboxId}-input`}
            type="text"
            role="combobox"
            aria-label={label ?? modalTitle}
            aria-expanded={open}
            aria-controls={inlineListboxId}
            aria-autocomplete="list"
            aria-activedescendant={open && visibleOptions[activeIndex] ? `${inlineListboxId}-option-${activeIndex}` : undefined}
            autoComplete="off"
            disabled={disabled}
            value={inputValue}
            placeholder={placeholder}
            onFocus={() => {
              setQuery('');
              setActiveIndex(-1);
              setOpen(true);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(-1);
              onSearchPendingChange?.(Boolean(selectedOption && event.target.value.trim()));
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') {
                event.stopPropagation();
                handleClose();
              } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && visibleOptions.length > 0) {
                event.preventDefault();
                setOpen(true);
                const down = event.key === 'ArrowDown';
                setActiveIndex((current) => down
                  ? (current + 1) % visibleOptions.length
                  : (current <= 0 || current >= visibleOptions.length ? visibleOptions.length - 1 : current - 1));
              } else if (event.key === 'Enter' && open && visibleOptions[activeIndex >= 0 ? activeIndex : 0]) {
                event.preventDefault();
                handleSelect(visibleOptions[activeIndex >= 0 ? activeIndex : 0].value);
              }
            }}
            className={`min-h-[42px] w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-9 text-sm text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100 ${buttonClassName}`}
          />
          {selectedOption && !open ? (
            <button
              type="button"
              onClick={() => {
                onChange('');
                setQuery('');
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              aria-label={`Очистить ${label ?? 'значение'}`}
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        {helperText ? <p className="text-xs text-slate-500">{helperText}</p> : null}

        {open ? (
          <div
            id={inlineListboxId}
            role="listbox"
            aria-label={modalTitle}
            className="absolute left-0 right-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl"
          >
            {visibleOptions.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-slate-500">{noOptionsText}</div>
            ) : (
              visibleOptions.map((option, index) => (
                <button
                  key={option.value}
                  id={`${inlineListboxId}-option-${index}`}
                  ref={index === activeIndex ? activeOptionRef : undefined}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  onClick={() => handleSelect(option.value)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition hover:bg-blue-50 focus:bg-blue-50 focus:outline-none ${index === activeIndex ? 'bg-blue-50' : ''}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-slate-900">{option.label}</span>
                    {option.description ? <span className="mt-0.5 block truncate text-xs text-slate-500">{option.description}</span> : null}
                  </span>
                  {option.value === value ? <Check className="h-4 w-4 shrink-0 text-blue-600" /> : null}
                </button>
              ))
            )}
            {filteredOptions.length > visibleOptions.length ? (
              <div className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
                Показано {visibleOptions.length} из {filteredOptions.length}. Продолжайте ввод для уточнения.
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <div className="space-y-1">
        {label ? (
          <div className="flex min-h-7 items-center justify-between gap-3">
            <span className="text-sm font-medium text-slate-700">
              {label}
              {required ? ' *' : ''}
            </span>
            <button
              type="button"
              onClick={handleOpen}
              disabled={disabled}
              className="text-xs font-medium leading-none text-blue-600 transition hover:text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400"
            >
              {dictionaryLabel}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          onClick={handleOpen}
          disabled={disabled}
          className={`flex min-h-[42px] w-full items-center justify-between gap-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm transition focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${buttonClassName}`}
        >
          <span className={`min-w-0 flex-1 truncate ${selectedOption ? 'text-slate-700' : 'text-slate-400'}`}>
            {triggerLabel}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>

        {helperText ? (
          <p className="text-xs text-slate-500">{helperText}</p>
        ) : null}
      </div>

      {open && typeof document !== 'undefined'
        ? createPortal(
          <div
            className={`fixed inset-0 flex items-center justify-center bg-slate-900/40 p-4 ${overlayClassName}`}
            role="dialog"
            aria-modal="true"
            aria-label={modalTitle}
            data-testid="lookup-select-dialog"
          >
            <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
                <h2 className="text-xl font-semibold text-slate-900">{modalTitle}</h2>
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Закрыть"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4 px-6 py-5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      onDialogQueryChange?.(event.target.value.trim());
                    }}
                    placeholder={searchPlaceholder}
                    autoFocus
                    className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-10 pr-3 text-sm text-slate-700 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div className="text-sm text-slate-500">
                  {dialogSearchStatus && filteredOptions.length > 0 ? <div role="status">{dialogSearchStatus}</div> : null}
                  Всего: {filteredOptions.length}
                  {query.trim() ? ` из ${options.length}` : ''}
                </div>

                <div className="max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                  {emptyOptionLabel ? (
                    <button
                      type="button"
                      onClick={() => handleSelect('')}
                      className="flex w-full items-center justify-between gap-4 rounded-2xl border border-slate-200 px-4 py-3 text-left transition hover:border-blue-200 hover:bg-slate-50"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900">{emptyOptionLabel}</div>
                        <div className="mt-1 text-sm text-slate-500">{emptyOptionDescription}</div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm ${
                          value
                            ? 'bg-slate-100 text-slate-700'
                            : 'bg-blue-100 text-blue-700'
                        }`}
                      >
                        {!value ? <Check className="h-4 w-4" /> : null}
                        {!value ? 'Выбрано' : 'Выбрать'}
                      </span>
                    </button>
                  ) : null}

                  {filteredOptions.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-200 px-4 py-10 text-center text-sm text-slate-500">
                      {dialogSearchStatus ?? noOptionsText}
                    </div>
                  ) : (
                    filteredOptions.map((option) => {
                      const isSelected = option.value === value;

                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => handleSelect(option.value)}
                          className="flex w-full items-center justify-between gap-4 rounded-2xl border border-slate-200 px-4 py-3 text-left transition hover:border-blue-200 hover:bg-slate-50"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900">{option.label}</div>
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

              <div className="flex items-center justify-end border-t border-slate-200 px-6 py-4">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
                >
                  Закрыть
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
        : null}
    </>
  );
}
