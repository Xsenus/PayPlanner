import type { CashOrderType } from '../types';

export const CASH_ORDER_NUMBER_MAX_LENGTH = 64;
export const CASH_ORDER_NUMBER_LENGTH_MESSAGE = 'Номер кассового ордера должен содержать не более 64 символов.';
export const CASH_ORDER_NUMBER_SERIES_MESSAGE = 'В номере кассового ордера должны совпадать вид и год с реквизитами ордера.';

function parseStandardCashOrderNumber(number: string) {
  const series = /^(ПКО|РКО)-(\d{4})-(\d+)$/.exec(number);
  if (!series) return null;
  const [, prefix, year, digits] = series;
  const sequence = digits.replace(/^0+/, '');
  return sequence && sequence.padStart(4, '0') === digits ? { prefix, year } : null;
}

function cashOrderPrefix(type: CashOrderType) {
  return type === 'Incoming' ? 'ПКО' : 'РКО';
}

export function matchesCashOrderSeries(number: string, type: CashOrderType, date: string): boolean {
  const series = parseStandardCashOrderNumber(number.trim());
  if (!series) return true;
  const documentYear = date.slice(0, 4);
  if (Number(series.year) < 2027 && Number(documentYear) < 2027) return true;
  return series.year === documentYear && series.prefix === cashOrderPrefix(type);
}

export function isCashOrderSeriesSuggestion(number: unknown, type: CashOrderType, date: string): number is string {
  if (typeof number !== 'string' || number.length > CASH_ORDER_NUMBER_MAX_LENGTH || number !== number.trim()) return false;
  const series = parseStandardCashOrderNumber(number);
  return series !== null && series.prefix === cashOrderPrefix(type) && series.year === date.slice(0, 4);
}
