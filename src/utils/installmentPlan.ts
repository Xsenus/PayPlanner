import type {
  InstallmentPlanInput,
  InstallmentPlanItemInput,
  InstallmentRequest,
  InstallmentResponse,
  InstallmentRoundingMode,
  Payment,
} from '../types';
import { toDateInputValue } from './dateUtils';
import { isPartialRemainderSourcePayment } from './invoicePayments';

export const INSTALLMENT_PAYMENT_MARKER = '[pp:installment-payment]';
export const MAX_INSTALLMENT_PAYMENTS = 60;

export interface InstallmentPaymentMetadata {
  isManual?: boolean;
  sequence: number;
  total: number;
  downPayment: number;
  annualRate: number;
  months: number;
  startDate: string;
  roundingMode: InstallmentRoundingMode;
  roundingStep?: number | null;
  toPay: number;
  overpay: number;
  loanAmount?: number | null;
  baseMonthlyPayment?: number | null;
  roundedMonthlyPayment?: number | null;
  item: InstallmentPlanItemInput;
}

function readAmountCents(value: string): number {
  const match = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(value.replace(/\s/g, ''));
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN;
}

function validInstallmentDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date > '0001-01-01'
    && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function buildTwiceMonthlyInstallmentPlan(total: string, terms: {
  startDate: string;
  firstDay: string;
  secondDay: string;
  firstAmount: string;
  secondAmount: string;
}): { plan: InstallmentPlanInput | null; error?: string } {
  const firstDay = Number(terms.firstDay);
  const secondDay = Number(terms.secondDay);
  if (![terms.firstDay, terms.secondDay].every(day => /^\d{1,2}$/.test(day))
    || firstDay < 1 || secondDay > 31 || firstDay >= secondDay) {
    return { plan: null, error: 'Укажите два числа месяца от 1 до 31 по возрастанию.' };
  }
  if (!validInstallmentDate(terms.startDate)) {
    return { plan: null, error: 'Укажите дату начала графика.' };
  }
  let remaining = readAmountCents(total);
  const amounts = [readAmountCents(terms.firstAmount), readAmountCents(terms.secondAmount)];
  if (![remaining, ...amounts].every(cents => Number.isSafeInteger(cents) && cents > 0)) {
    return { plan: null, error: 'Укажите положительные суммы с точностью до копейки.' };
  }
  const rows = [];
  const month = new Date(`${terms.startDate.slice(0, 7)}-01T00:00:00Z`);
  while (remaining > 0) {
    if (month.getUTCFullYear() > 9999) return { plan: null, error: 'Дата выходит за пределы календаря.' };
    const prefix = month.toISOString().slice(0, 7);
    // Advance from the first of each month so February cannot shift the March dates.
    month.setUTCMonth(month.getUTCMonth() + 1);
    const lastDay = new Date(month.getTime() - 1).getUTCDate();
    for (const [index, day] of [firstDay, secondDay].entries()) {
      const date = `${prefix}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
      if (date < terms.startDate) continue;
      if (rows.length === MAX_INSTALLMENT_PAYMENTS) {
        return { plan: null, error: `Нужно больше ${MAX_INSTALLMENT_PAYMENTS} платежей. Увеличьте суммы платежей.` };
      }
      const cents = Math.min(amounts[index], remaining);
      rows.push({ date, amount: (cents / 100).toFixed(2) });
      remaining -= cents;
      if (remaining === 0) break;
    }
  }
  return { plan: buildManualInstallmentPlan(total, rows).plan };
}

export function buildManualInstallmentPlan(total: string, rows: { date: string; amount: string }[]): {
  plan: InstallmentPlanInput | null;
  enteredAmount: number;
} {
  const totalCents = readAmountCents(total);
  const entries = rows.map(({ date, amount }) => ({ date, cents: readAmountCents(amount) }));
  const enteredCents = entries.reduce((sum, entry) => sum + (Number.isSafeInteger(entry.cents) ? entry.cents : 0), 0);
  const enteredAmount = enteredCents / 100;
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || enteredCents !== totalCents
    || !entries.length || entries.length > MAX_INSTALLMENT_PAYMENTS
    || entries.some(({ date, cents }) => !Number.isSafeInteger(cents) || cents <= 0 || !validInstallmentDate(date))) {
    return { plan: null, enteredAmount };
  }

  entries.sort((left, right) => left.date.localeCompare(right.date));
  let balanceCents = totalCents;
  const items = entries.map(({ date, cents }, index) => {
    balanceCents -= cents;
    return { sequence: index + 1, date, principal: cents / 100, payment: cents / 100, interest: 0, balance: balanceCents / 100 };
  });
  return {
    plan: {
      isManual: true,
      total: totalCents / 100,
      downPayment: 0,
      annualRate: 0,
      months: items.length,
      startDate: items[0].date,
      roundingMode: 'none',
      toPay: totalCents / 100,
      overpay: 0,
      loanAmount: totalCents / 100,
      items,
    },
    enteredAmount,
  };
}

function normalizeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readMetadataField(record: Record<string, unknown>, field: string): unknown {
  const pascalField = `${field.charAt(0).toUpperCase()}${field.slice(1)}`;
  return record[field] ?? record[pascalField];
}

function normalizeRoundingMode(value: unknown): InstallmentRoundingMode {
  if (value === 1 || String(value).toLowerCase() === 'down') return 'down';
  if (value === 2 || String(value).toLowerCase() === 'up') return 'up';
  return 'none';
}

export function createInstallmentPlanInput(
  request: InstallmentRequest,
  response: InstallmentResponse,
): InstallmentPlanInput {
  return {
    total: normalizeNumber(request.total),
    downPayment: normalizeNumber(request.downPayment),
    annualRate: normalizeNumber(request.annualRate),
    months: Math.max(1, Math.trunc(normalizeNumber(request.months))),
    startDate: toDateInputValue(request.startDate) || request.startDate,
    roundingMode: (request.roundingMode ?? 'none') as InstallmentRoundingMode,
    roundingStep: request.roundingStep ?? null,
    toPay: normalizeNumber(response.toPay),
    overpay: normalizeNumber(response.overpay),
    loanAmount: response.loanAmount ?? null,
    baseMonthlyPayment: response.baseMonthlyPayment ?? null,
    roundedMonthlyPayment: response.roundedMonthlyPayment ?? null,
    items: (response.items ?? []).map((item, index) => ({
      sequence: index + 1,
      date: toDateInputValue(item.date) || item.date,
      principal: normalizeNumber(item.principal),
      interest: normalizeNumber(item.interest),
      payment: normalizeNumber(item.payment),
      balance: normalizeNumber(item.balance),
    })),
  };
}

export function buildInstallmentResponseFromPlan(plan: InstallmentPlanInput): InstallmentResponse {
  return {
    overpay: normalizeNumber(plan.overpay),
    toPay: normalizeNumber(plan.toPay),
    loanAmount: plan.loanAmount ?? undefined,
    baseMonthlyPayment: plan.baseMonthlyPayment ?? undefined,
    roundedMonthlyPayment: plan.roundedMonthlyPayment ?? null,
    roundingMode: plan.roundingMode ?? 'none',
    roundingStep: plan.roundingStep ?? null,
    items: (plan.items ?? []).map((item) => ({
      date: toDateInputValue(item.date) || item.date,
      principal: normalizeNumber(item.principal),
      interest: normalizeNumber(item.interest),
      payment: normalizeNumber(item.payment),
      balance: normalizeNumber(item.balance),
    })),
  };
}

export function cloneInstallmentPlan(plan: InstallmentPlanInput | null | undefined): InstallmentPlanInput | null {
  if (!plan) return null;
  return {
    ...plan,
    items: (plan.items ?? []).map((item) => ({ ...item })),
  };
}

export function parseInstallmentPaymentMetadata(systemNotes?: string | null): InstallmentPaymentMetadata | null {
  const markerLine = (systemNotes ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith(INSTALLMENT_PAYMENT_MARKER));

  if (!markerLine) {
    return null;
  }

  const rawJson = markerLine.slice(INSTALLMENT_PAYMENT_MARKER.length).trim();
  if (!rawJson) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    const item = readMetadataField(parsed, 'item') as Record<string, unknown> | undefined;
    if (!item || typeof item !== 'object') {
      return null;
    }

    const sequence = Math.max(1, Math.trunc(normalizeNumber(readMetadataField(parsed, 'sequence'))));
    const itemDate = readMetadataField(item, 'date');
    const date = toDateInputValue(typeof itemDate === 'string' ? itemDate : '') || '';
    if (!date) {
      return null;
    }

    const startDate = readMetadataField(parsed, 'startDate');
    const roundingStep = readMetadataField(parsed, 'roundingStep');
    const loanAmount = readMetadataField(parsed, 'loanAmount');
    const baseMonthlyPayment = readMetadataField(parsed, 'baseMonthlyPayment');
    const roundedMonthlyPayment = readMetadataField(parsed, 'roundedMonthlyPayment');

    return {
      ...(readMetadataField(parsed, 'isManual') === true ? { isManual: true } : {}),
      sequence,
      total: normalizeNumber(readMetadataField(parsed, 'total')),
      downPayment: normalizeNumber(readMetadataField(parsed, 'downPayment')),
      annualRate: normalizeNumber(readMetadataField(parsed, 'annualRate')),
      months: Math.max(1, Math.trunc(normalizeNumber(readMetadataField(parsed, 'months')))),
      startDate: toDateInputValue(typeof startDate === 'string' ? startDate : '') || '',
      roundingMode: normalizeRoundingMode(readMetadataField(parsed, 'roundingMode')),
      roundingStep:
        typeof roundingStep === 'number' && Number.isFinite(roundingStep)
          ? roundingStep
          : null,
      toPay: normalizeNumber(readMetadataField(parsed, 'toPay')),
      overpay: normalizeNumber(readMetadataField(parsed, 'overpay')),
      loanAmount:
        typeof loanAmount === 'number' && Number.isFinite(loanAmount)
          ? loanAmount
          : null,
      baseMonthlyPayment:
        typeof baseMonthlyPayment === 'number' && Number.isFinite(baseMonthlyPayment)
          ? baseMonthlyPayment
          : null,
      roundedMonthlyPayment:
        typeof roundedMonthlyPayment === 'number' && Number.isFinite(roundedMonthlyPayment)
          ? roundedMonthlyPayment
          : null,
      item: {
        sequence,
        date,
        principal: normalizeNumber(readMetadataField(item, 'principal')),
        interest: normalizeNumber(readMetadataField(item, 'interest')),
        payment: normalizeNumber(readMetadataField(item, 'payment')),
        balance: normalizeNumber(readMetadataField(item, 'balance')),
      },
    };
  } catch {
    return null;
  }
}

// Calendar edits change the payment row. The marker records the original terms,
// including interest. Splitting off an unpaid remainder is not a change of terms.
export function currentInstallmentItem(payment: Payment, metadata: InstallmentPaymentMetadata): InstallmentPlanItemInput {
  const item = metadata.item;
  if (!payment.invoiceId || payment.invoiceId < 1 || payment.documentKind === 'Invoice'
    || payment.status === 'Cancelled' || isPartialRemainderSourcePayment(payment)
    || metadata.total <= 0 || metadata.toPay <= 0 || !(payment.amount > 0)
    || Math.round(item.payment * 100) !== Math.round((item.principal + item.interest) * 100)) {
    return { ...item };
  }
  const date = toDateInputValue(payment.plannedDate || payment.date);
  return {
    ...item,
    date: validInstallmentDate(date) ? date : item.date,
    payment: payment.amount,
    principal: Math.max(0, Math.round(payment.amount * 100) - Math.round(item.interest * 100)) / 100,
  };
}

export function installmentScheduleTotal(plan: InstallmentPlanInput): number {
  return plan.items.reduce((sum, item) => sum + Math.round(item.payment * 100), Math.round(plan.downPayment * 100)) / 100;
}

export function deriveInstallmentPlanFromPayments(
  payments: Payment[],
  replacedDuringTermination = false,
  invoiceEntityId?: number | null,
): InstallmentPlanInput | null {
  const metadataItems = payments
    .filter(payment => invoiceEntityId === undefined || (invoiceEntityId && invoiceEntityId > 0 && payment.invoiceId === invoiceEntityId))
    .filter(payment => payment.documentKind !== 'Invoice' && (!replacedDuringTermination || payment.status !== 'Cancelled'))
    .flatMap(payment => {
      const metadata = parseInstallmentPaymentMetadata(payment.systemNotes);
      return metadata ? [{ payment, metadata }] : [];
    })
    .sort((left, right) => left.metadata.sequence - right.metadata.sequence);

  if (metadataItems.length === 0) return null;

  const first = replacedDuringTermination
    ? metadataItems.reduce((latest, item) => item.payment.id > latest.payment.id ? item : latest).metadata
    : metadataItems[0].metadata;
  let remainingMinor = Math.round(first.toPay * 100);
  const items = replacedDuringTermination
    ? metadataItems.map(({ payment }) => ({
      date: toDateInputValue(payment.plannedDate || payment.date),
      amount: payment.amount,
      id: payment.id,
    })).sort((left, right) => left.date.localeCompare(right.date) || left.id - right.id)
      .map((item, index) => {
        remainingMinor -= Math.round(item.amount * 100);
        return { sequence: index + 1, date: item.date, payment: item.amount, principal: item.amount, interest: 0,
          balance: Math.max(0, remainingMinor) / 100 };
      })
    : metadataItems.map(({ payment, metadata }) => currentInstallmentItem(payment, metadata));

  if (!replacedDuringTermination && items.length === first.months
    && items.every((item, index) => item.sequence === index + 1)
    && items.some((item, index) => item.principal !== metadataItems[index].metadata.item.principal)) {
    let principalMinor = Math.round((first.loanAmount ?? (first.total - first.downPayment)) * 100);
    for (const item of items) {
      principalMinor -= Math.round(item.principal * 100);
      item.balance = Math.max(0, principalMinor) / 100;
    }
  }

  return {
    ...(first.isManual ? { isManual: true } : {}),
    total: first.total,
    downPayment: first.downPayment,
    annualRate: first.annualRate,
    months: first.months,
    startDate: !replacedDuringTermination && items[0].sequence === 1 ? items[0].date : first.startDate,
    roundingMode: first.roundingMode,
    roundingStep: first.roundingStep ?? null,
    toPay: first.toPay,
    overpay: first.overpay,
    loanAmount: first.loanAmount ?? null,
    baseMonthlyPayment: first.baseMonthlyPayment ?? null,
    roundedMonthlyPayment: first.roundedMonthlyPayment ?? null,
    items,
  };
}
