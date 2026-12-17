import { useState } from 'react';
import type { LegalEntityDetail, TaxRegisterBook } from '../../types';
import {
  estimateUsn, formatUsnValue, getUsnAmounts, parseUsnRate, partialYearNotice,
  usnDisclaimer, usnObjects, zeroRateNotice, type UsnObject,
} from './usnEstimate';

export type CompanyUsnRates = Pick<LegalEntityDetail, 'incomeTaxRate' | 'incomeExpenseTaxRate'>;

interface Props extends CompanyUsnRates {
  book: Pick<TaxRegisterBook, 'year' | 'isClosed' | 'totals'>;
  busy: boolean;
  ownsScreen: () => boolean;
  onExport: (estimate: ReturnType<typeof estimateUsn>) => void;
}

export function CompanyUsnEstimate({ book, incomeTaxRate, incomeExpenseTaxRate, busy, ownsScreen, onExport }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [object, setObject] = useState<UsnObject | ''>('');
  const [input, setInput] = useState('');
  const amounts = getUsnAmounts(book.totals);
  const suggested = object ? parseUsnRate(object, object === 'income' ? incomeTaxRate : incomeExpenseTaxRate) : null;
  const rate = object ? parseUsnRate(object, input) : null;
  const estimate = amounts && object && rate !== null ? estimateUsn(amounts, object, rate) : null;
  const canChange = () => !busy && ownsScreen();

  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 text-sm">
      <button
        type="button" aria-expanded={expanded} disabled={busy}
        onClick={() => { if (canChange()) setExpanded(!expanded); }}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-medium text-slate-800"
      >
        Предварительный расчёт УСН за {book.year} год
        <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>
      {expanded && (amounts ? (
        <div className="space-y-2 px-3 pb-3">
          <p className="text-xs text-slate-600">По утверждённым итогам КУДиР за весь выбранный год. Проверьте ставку для этого периода. Выбор не меняет реквизиты компании и записи книги.</p>
          {(!book.isClosed || book.year >= new Date().getFullYear()) && <p className="text-xs text-amber-800">{partialYearNotice}</p>}
          <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-end gap-2">
            <label className="grid gap-1">Объект УСН
              <select
                className="max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1"
                value={object}
                onChange={event => {
                  if (!canChange()) return;
                  const value = event.target.value;
                  setObject(value === 'income' || value === 'incomeExpense' ? value : '');
                  setInput('');
                }}
              >
                <option value="">Выберите объект</option>
                <option value="income">{usnObjects.income.name}</option>
                <option value="incomeExpense">{usnObjects.incomeExpense.name}</option>
              </select>
            </label>
            {object && <label className="grid gap-1">Ставка УСН, %
              <input
                inputMode="decimal" autoComplete="off" value={input}
                onChange={event => { if (canChange()) setInput(event.target.value); }}
                onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
                className="w-28 rounded-lg border border-slate-300 px-2 py-1"
              />
            </label>}
            {suggested !== null && suggested > 0n && (
              <button
                type="button" className="rounded-lg border border-slate-300 px-2 py-1 hover:bg-white"
                onClick={() => { if (canChange()) setInput(formatUsnValue(suggested)); }}
              >
                Применить {formatUsnValue(suggested)}% из реквизитов
              </button>
            )}
          </fieldset>
          {object && rate === null && input !== '' && (
            <p role="alert" className="text-xs text-red-700">Для обычного расчёта введите от {usnObjects[object].min} до {usnObjects[object].max}% с точностью до сотых. При специальных условиях можно ввести 0%.</p>
          )}
          {rate === 0n && <p className="text-xs text-amber-800">{zeroRateNotice}</p>}
          {estimate && (
            <>
              <dl className="flex flex-wrap gap-x-6 gap-y-1" aria-live="polite">
                <div><dt>База</dt><dd className="font-semibold">{formatUsnValue(estimate.base)} ₽</dd></div>
                <div><dt>База × ставка</dt><dd className="font-semibold">{formatUsnValue(estimate.product)} ₽</dd></div>
                {estimate.onePercent !== null && (
                  <div><dt>Годовой ориентир 1% от доходов</dt><dd className="font-semibold">{formatUsnValue(estimate.onePercent)} ₽</dd></div>
                )}
              </dl>
              {object === 'incomeExpense' && amounts.expense > amounts.income && <p className="text-xs text-slate-600">Расходы превышают доходы, поэтому база для умножения равна нулю.</p>}
            </>
          )}
          <p className="text-xs text-slate-600">{usnDisclaimer}</p>
          {estimate && (
            <button
              type="button" disabled={busy} className="rounded-lg border border-slate-300 px-2 py-1 hover:bg-white disabled:opacity-50"
              onClick={() => { if (canChange()) onExport(estimate); }}
            >
              Скачать обезличенную справку УСН (CSV)
            </button>
          )}
        </div>
      ) : (
        <p className="px-3 pb-3 text-sm text-slate-600">
          {book.totals.entries === 0 ? 'За год нет утверждённых записей.' : 'Не удалось подтвердить годовые итоги для расчёта УСН.'}
        </p>
      ))}
    </div>
  );
}
