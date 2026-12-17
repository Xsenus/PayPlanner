import type { TaxRegisterBook } from '../../types';
import { exactMoneyCents } from '../../utils/lineItemMoney';

export const usnObjects = {
  income: { name: 'Доходы', min: 1, max: 6 },
  incomeExpense: { name: 'Доходы минус расходы', min: 5, max: 15 },
} as const;
export type UsnObject = keyof typeof usnObjects;
export const usnDisclaimer = 'Это не декларация и не сумма к оплате. Расчёт не учитывает взносы, убытки прошлых лет, льготы, авансы, НДС и особые случаи.';
export const zeroRateNotice = 'Нулевая ставка применяется при специальных условиях. Проверьте право на неё и применимость годового ориентира отдельно.';
export const partialYearNotice = 'Год не завершён или книга открыта. Итоги могут быть неполными, без прогноза на остаток года.';

/** Ставка в сотых долях процента. Не извлекаем число из произвольного текста реквизитов. */
export function parseUsnRate(object: UsnObject, text?: string | null): bigint | null {
  if (typeof text !== 'string') return null;
  const match = /^(\d{1,2})(?:[,.](\d{1,2}))?(?:[ \u00a0]*%)?$/.exec(text.trim());
  if (!match) return null;
  const rate = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  const { min, max } = usnObjects[object];
  return rate === 0n || (rate >= BigInt(min * 100) && rate <= BigInt(max * 100)) ? rate : null;
}

export function getUsnAmounts(totals: TaxRegisterBook['totals']) {
  if (!Number.isSafeInteger(totals.entries) || totals.entries <= 0) return null;
  const income = exactMoneyCents(totals.income);
  const expense = exactMoneyCents(totals.expense);
  if (income === null || expense === null || income < 0n || expense < 0n
    || income > BigInt(Number.MAX_SAFE_INTEGER) || expense > BigInt(Number.MAX_SAFE_INTEGER)
    || income - expense !== exactMoneyCents(totals.taxBase)) return null;
  return { income, expense };
}

export function estimateUsn(amounts: NonNullable<ReturnType<typeof getUsnAmounts>>, object: UsnObject, rate: bigint) {
  const { income, expense } = amounts;
  const difference = object === 'income' ? income : income - expense;
  const base = difference > 0n ? difference : 0n;
  // Все суммы в копейках. Округляем только результат каждого произведения.
  const product = (base * rate + 5000n) / 10000n;
  const onePercent = object === 'incomeExpense' ? (income + 50n) / 100n : null;
  return { income, expense, object, rate, base, product, onePercent };
}

export function formatUsnValue(value: bigint, grouped = true) {
  const units = value / 100n;
  return (grouped ? units.toLocaleString('ru-RU') : String(units)) + ',' + String(value % 100n).padStart(2, '0');
}

export function usnEstimateCsv(year: number, isClosed: boolean, estimate: ReturnType<typeof estimateUsn>) {
  const { income, expense, object, rate, base, product, onePercent } = estimate;
  // Только фиксированные подписи и проверенные числа. Строки книги и реквизиты компании не выгружаются.
  const rows = [
    ['Предварительный расчёт УСН по утверждённым записям КУДиР'],
    ['Год', year],
    ['Состояние года', isClosed ? 'Закрыт' : 'Открыт'],
    ['Объект УСН', usnObjects[object].name],
    ['Доходы, руб.', formatUsnValue(income, false)],
    ['Расходы, руб.', formatUsnValue(expense, false)],
    ['База, руб.', formatUsnValue(base, false)],
    ['Ставка, %', formatUsnValue(rate, false)],
    ['База × ставка, руб.', formatUsnValue(product, false)],
  ];
  if (onePercent !== null) rows.push(['Годовой ориентир 1% от доходов, руб.', formatUsnValue(onePercent, false)]);
  if (!isClosed || year >= new Date().getFullYear()) rows.push([partialYearNotice]);
  if (rate === 0n) rows.push([zeroRateNotice]);
  rows.push([usnDisclaimer]);
  return '\uFEFF' + rows.map(row => row.join(';')).join('\r\n');
}
