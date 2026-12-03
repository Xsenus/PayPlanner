export const balancePartLabels = {
  opening: 'Остаток на начало',
  income: 'Фактический приход',
  expense: 'Фактический расход',
  closing: 'Остаток на конец',
} as const;

export type BalancePart = keyof typeof balancePartLabels;

export function hasBalancePeriod(from: string, to: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
    && from > '0001-01-01' && from <= to;
}
