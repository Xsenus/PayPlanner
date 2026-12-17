import { describe, expect, it } from 'vitest';
import { estimateUsn, getUsnAmounts, parseUsnRate, usnDisclaimer, usnEstimateCsv, zeroRateNotice } from './usnEstimate';

describe('Годовой ориентир УСН', () => {
  it('разбирает только целую запись ставки выбранного объекта', () => {
    expect(parseUsnRate('income', ' 5,25 % ')).toBe(525n);
    expect(parseUsnRate('incomeExpense', '15.0%')).toBe(1500n);
    expect(parseUsnRate('income', '0%')).toBe(0n);
    expect(parseUsnRate('income', '15%')).toBeNull();
    expect(parseUsnRate('incomeExpense', '1%')).toBeNull();
    for (const invalid of [null, undefined, '', '6% или 5%', '6,000', '5.1.2', '6e0', '=-5', '-1', '101%', '1/2', '5%%'])
      expect(parseUsnRate('income', invalid)).toBeNull();
  });

  it('отклоняет пустые, неполные и противоречивые итоги', () => {
    const totals = { entries: 2, income: 0.30, expense: 0.10, taxBase: 0.20 };
    expect(getUsnAmounts(totals)).toEqual({ income: 30n, expense: 10n });
    for (const patch of [
      { entries: 0 }, { entries: NaN }, { entries: 2.5 }, { income: -1, taxBase: -1.1 },
      { expense: -0.1, taxBase: 0.4 }, { taxBase: 0.19 }, { income: 0.305, taxBase: 0.205 },
      { income: Infinity }, { income: 1e15, expense: 0, taxBase: 1e15 },
    ]) expect(getUsnAmounts({ ...totals, ...patch })).toBeNull();
  });

  it('округляет каждый результат до копеек и не подменяет произведение годовым ориентиром', () => {
    const amounts = { income: 10025n, expense: 10015n };
    const income = estimateUsn(amounts, 'income', 600n);
    expect(income).toMatchObject({ base: 10025n, product: 602n, onePercent: null });
    expect(usnEstimateCsv(2023, true, income)).not.toContain('1% от доходов');
    expect(estimateUsn(amounts, 'incomeExpense', 1500n)).toMatchObject({ base: 10n, product: 2n, onePercent: 100n });
    expect(estimateUsn({ income: 10050n, expense: 10100n }, 'incomeExpense', 1500n))
      .toMatchObject({ base: 0n, product: 0n, onePercent: 101n });
  });

  it('передаёт в справку год, только числовые итоги и оговорки о нулевой ставке', () => {
    const estimate = estimateUsn({ income: 123456n, expense: 1000n }, 'incomeExpense', 0n);
    const csv = usnEstimateCsv(2025, false, estimate);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Год;2025\r\n');
    expect(csv).toContain('Объект УСН;Доходы минус расходы');
    expect(csv).toContain('База, руб.;1224,56');
    expect(csv).toContain('База × ставка, руб.;0,00');
    expect(csv).toContain('Годовой ориентир 1% от доходов, руб.;12,35');
    expect(csv).toContain(zeroRateNotice);
    expect(csv).toContain(usnDisclaimer);
  });
});
