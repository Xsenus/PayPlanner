import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { apiService } from '../../services/api';
import type { ContractTerminationCheck } from '../../types';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { toRuDate } from '../../utils/dateUtils';
import { validateContractTerminationCheck } from '../../utils/contracts';
import { createClientRequestId } from '../../utils/clientRequestId';
import { exactMoneyCents } from '../../utils/lineItemMoney';
import { clearDebtClosureRecovery, readDebtClosureRecovery, writeDebtClosureRecovery,
  type DebtClosureInstallmentEvidence, type DebtClosureRecovery } from '../../utils/contractDebtClosureRecovery';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';

export type ContractTerminationInput = {
  date: string;
  terms: string;
  reason: string | null;
  financialTerms: string | null;
  financialReviewVersion?: string;
  settlement?: { agreedAmount: number; settlementVersion: string; overpaymentToOffset?: number };
};

export type ClosedTerminationStatus = 'Terminated' | 'Cancelled';

type Props = {
  contractId: number;
  number: string;
  initialDate: string;
  requiresReason: boolean;
  canCancelInstallments: boolean;
  owner: DocumentDeliveryRead;
  debtClosureRecovery: DebtClosureRecovery | null;
  recoveryKey: string | null;
  onDebtClosureRecovery: (recovery: DebtClosureRecovery | null) => void;
  onClose: () => void;
  onOpenClosedContract: (status: ClosedTerminationStatus) => Promise<void>;
  onSubmit: (input: ContractTerminationInput) => Promise<void>;
};

const documentLinkClass = 'font-medium text-indigo-700 underline';
const invoiceHref = (invoice: { id: number; direction: string }) =>
  `/invoices/${invoice.id}?ppTab=${invoice.direction === 'Expense' ? 'accountsExpense' : 'accountsIncome'}`;

type TerminationInvoice = NonNullable<ContractTerminationCheck['invoices']>[number];
type FinancialReviewRow = Pick<TerminationInvoice, 'id' | 'paid' | 'outstanding' | 'cancelledOutstanding'>
  & { dueDate?: string; lastPaidDate?: string | null };
type Installment = NonNullable<TerminationInvoice['installments']>[number];
type SettlementOutcome = {
  additionalPayment: number;
  refund: number;
  offset: number;
  debtToCancel: number;
  debtKeptOnInvoices: number;
  additionalDebt: number;
};
type ReviewedCancellation = Pick<TerminationInvoice, 'paid' | 'outstanding' | 'cancelledOutstanding' | 'installments'> & { version: string };
type CancellationEvidence = DebtClosureRecovery['evidence'];

function debtClosureNotice(number: string, recovery: DebtClosureRecovery) {
  if (recovery.partial) {
    return `По счёту ${number} закрыто ${formatCurrencySmart(recovery.evidence.requested).full} задолженности${recovery.scope === 'DirectInvoiceRemainder' ? '' : ' по рассрочке'}.`;
  }
  if (recovery.scope === 'DirectInvoiceRemainder') return `Неоплаченный остаток по счёту ${number} закрыт.`;
  return recovery.scope === 'InstallmentRemainders'
    ? `Неоплаченные остатки по счёту ${number} закрыты.` : `Неоплаченные взносы по счёту ${number} отменены.`;
}

function nonnegativeCents(amount: number | undefined) {
  const cents = typeof amount === 'number' ? exactMoneyCents(amount) : null;
  const result = cents === null ? NaN : Number(cents);
  return Number.isSafeInteger(result) && result >= 0 ? result : NaN;
}

function inputCents(value: string) {
  const parts = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!parts) return NaN;
  const cents = BigInt(parts[1] + (parts[2] ?? '').padEnd(2, '0'));
  const amount = Number(cents);
  // The API expects a number. Reject an amount if JSON would send a different cent value.
  return Number.isSafeInteger(amount) && exactMoneyCents(amount / 100) === cents ? amount : NaN;
}

function centsInputValue(amount: number) {
  const digits = String(amount).padStart(3, '0');
  const fraction = digits.slice(-2).replace(/0+$/, '');
  return fraction ? `${digits.slice(0, -2)}.${fraction}` : digits.slice(0, -2);
}

const wholeRubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });
const rublesWithCents = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', minimumFractionDigits: 2 });
function moneyFromCents(amount: number) {
  if (!Number.isSafeInteger(amount)) return '—';
  const fraction = Math.abs(amount % 100);
  if (!fraction) return wholeRubles.format(amount / 100);
  return rublesWithCents.formatToParts(Math.trunc(amount / 100))
    .map(part => part.type === 'fraction' ? String(fraction).padStart(2, '0') : part.value).join('');
}

function confirmsInstallmentClosure(installments: Installment[] | undefined, expected: DebtClosureInstallmentEvidence[] | undefined) {
  if (expected === undefined) return true;
  if (!Array.isArray(expected) || expected.length === 0 || !installments || installments.length < expected.length) return false;
  const remaining = new Map(installments.map(item => [item.id, item]));
  const compareBalances = expected.some(proof => proof?.balance !== undefined);
  const expectedNewRows = new Map<string, number>();
  for (const proof of expected) {
    const current = proof && remaining.get(proof.id);
    if (!current || current.dueDate !== proof.dueDate || nonnegativeCents(current.paid) !== proof.paidCents
      || nonnegativeCents(current.outstanding) !== proof.outstandingAfterCents) return false;
    remaining.delete(proof.id);
    if (!compareBalances) continue;
    if (!proof.balance) return false;
    const { amountCents, cancelledCents, closesCents } = proof.balance;
    if (![amountCents, cancelledCents, closesCents].every(value => Number.isSafeInteger(value) && value >= 0)) return false;
    const amount = nonnegativeCents(current.amount);
    const cancelled = nonnegativeCents(current.cancelledAmount);
    if (amount === amountCents && cancelled === cancelledCents + closesCents) continue;
    // Closing part of a payment can reduce its original row and add a cancelled row on the same date.
    if (closesCents <= 0 || amount !== amountCents - closesCents || cancelled !== cancelledCents) return false;
    const key = JSON.stringify([proof.dueDate, closesCents]);
    expectedNewRows.set(key, (expectedNewRows.get(key) ?? 0) + 1);
  }
  for (const item of remaining.values()) {
    if (item.paid !== 0 || item.outstanding !== 0 || item.cancelledAmount <= 0 || item.amount !== item.cancelledAmount) return false;
    if (!compareBalances) continue;
    const key = JSON.stringify([item.dueDate, nonnegativeCents(item.cancelledAmount)]);
    const count = expectedNewRows.get(key);
    if (!count) return false;
    if (count === 1) expectedNewRows.delete(key);
    else expectedNewRows.set(key, count - 1);
  }
  return expectedNewRows.size === 0;
}

function confirmsDebtClosure(invoice: TerminationInvoice | undefined, expected: CancellationEvidence) {
  if (!invoice?.ownershipConfirmed || invoice.direction !== 'Income' || invoice.id !== expected.invoiceId) return false;
  const cents = [invoice.paid, expected.paidBefore, invoice.outstanding, expected.outstandingBefore,
    invoice.cancelledOutstanding, expected.cancelledBefore, expected.requested]
    .map(nonnegativeCents);
  if (!cents.every(amount => Number.isSafeInteger(amount) && amount >= 0)) return false;
  const [paid, paidBefore, outstanding, outstandingBefore, cancelled, cancelledBefore, requested] = cents;
  return requested > 0 && paid === paidBefore && cancelled - cancelledBefore === requested
    && outstandingBefore - outstanding === requested && confirmsInstallmentClosure(invoice.installments, expected.installments);
}

function compareInstallments(previous: Installment[] | undefined, current: Installment[] | undefined) {
  if (!previous || !current) return [];
  const remaining = new Map(previous.map(item => [item.id, item]));
  const changes: { id: number; before?: Installment; after?: Installment }[] = [];
  for (const after of current) {
    const before = remaining.get(after.id);
    remaining.delete(after.id);
    if (!before || before.dueDate !== after.dueDate || before.amount !== after.amount || before.paid !== after.paid
      || before.outstanding !== after.outstanding || before.cancelledAmount !== after.cancelledAmount
      || before.hasReceivedMoney !== after.hasReceivedMoney) {
      changes.push({ id: after.id, before, after });
    }
  }
  for (const [id, before] of remaining) changes.push({ id, before });
  return changes;
}

function InstallmentReviewTable({ installmentChanges, caption = 'Изменившиеся взносы' }: {
  installmentChanges: ReturnType<typeof compareInstallments>;
  caption?: string;
}) {
  if (!installmentChanges.length) return null;
  const money = (value: number) => formatCurrencySmart(value).full;
  const installmentAmountChanged = installmentChanges.some(({ before, after }) => before && after && before.amount !== after.amount);
  const installmentCancelledChanged = installmentChanges.some(({ before, after }) => before && after && before.cancelledAmount !== after.cancelledAmount);
  const installmentReceiptChanged = installmentChanges.some(({ before, after }) => before && after && before.hasReceivedMoney !== after.hasReceivedMoney);
  const receiptLabel = (item: Installment | undefined) => item?.hasReceivedMoney === true ? 'Да'
    : item?.hasReceivedMoney === false ? 'Нет' : '—';
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-right tabular-nums">
        <caption className="text-left font-semibold">{caption}</caption>
        <thead><tr>
          <th scope="col" className="p-1 text-left">Дата взноса</th>
          {installmentAmountChanged && <th scope="col" className="p-1">Сумма до и после</th>}
          <th scope="col" className="p-1">Оплачено до и после</th>
          {installmentReceiptChanged && <th scope="col" className="p-1">Поступление до и после</th>}
          {installmentCancelledChanged && <th scope="col" className="p-1">Закрыто до и после</th>}
          <th scope="col" className="p-1">Остаток до и после</th>
        </tr></thead>
        <tbody>{installmentChanges.map(({ id, before, after }) => (
          <tr key={id} className="border-t border-amber-200">
            <th scope="row" className="p-1 text-left font-normal">
              {before && after && before.dueDate !== after.dueDate
                ? `${toRuDate(before.dueDate)} → ${toRuDate(after.dueDate)}`
                : toRuDate(after?.dueDate ?? before?.dueDate)}
              {!before && ' · добавлен'}
              {!after && ' · исключён из графика'}
            </th>
            {installmentAmountChanged && <td className="p-1">{before ? money(before.amount) : '—'} → {after ? money(after.amount) : '—'}</td>}
            <td className="p-1">{before ? money(before.paid) : '—'} → {after ? money(after.paid) : '—'}</td>
            {installmentReceiptChanged && <td className="p-1">{receiptLabel(before)} → {receiptLabel(after)}</td>}
            {installmentCancelledChanged && <td className="p-1">{before ? money(before.cancelledAmount) : '—'} → {after ? money(after.cancelledAmount) : '—'}</td>}
            <td className="p-1">{before ? money(before.outstanding) : '—'} → {after ? money(after.outstanding) : '—'}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function compareReviewedSchedules(previous: TerminationInvoice[] | undefined, current: TerminationInvoice[]) {
  const previousById = new Map(previous?.map(invoice => [invoice.id, invoice]));
  return current.flatMap(invoice => {
    const before = previousById.get(invoice.id);
    if (!invoice.ownershipConfirmed || !before?.ownershipConfirmed || before.direction !== invoice.direction) return [];
    const changes = compareInstallments(before.installments, invoice.installments);
    return changes.length > 0 ? [{ invoice, changes }] : [];
  });
}

function compareFinancialReviewRows<T extends FinancialReviewRow>(previous: FinancialReviewRow[] = [], current: T[] = []) {
  const remaining = new Map(previous.map(item => [item.id, item]));
  const changes = current.flatMap(after => {
    const before = remaining.get(after.id);
    remaining.delete(after.id);
    return !before || before.paid !== after.paid || before.outstanding !== after.outstanding
      || (before.cancelledOutstanding ?? 0) !== (after.cancelledOutstanding ?? 0)
      || before.dueDate !== after.dueDate || (before.lastPaidDate ?? null) !== (after.lastPaidDate ?? null)
      ? [{ before, after }] : [];
  });
  return { changes, noLongerVisible: remaining.size };
}

const closableInvoiceAmount = (invoice: TerminationInvoice | undefined) =>
  invoice?.closableDirectOutstanding || invoice?.closableInstallmentOutstanding || invoice?.cancellableInstallmentAmount || 0;

function confirmsClosableInstallments(invoice: TerminationInvoice): boolean {
  if (invoice.closableDirectOutstanding) return true;
  const schedule = invoice.installments;
  if (!schedule?.length) return false;
  const unpaidOnly = !invoice.closableInstallmentOutstanding;
  if (unpaidOnly && schedule.some(item => item.outstanding > 0 && item.hasReceivedMoney === undefined)) return false;
  const eligible = schedule.reduce((sum, item) =>
    sum + (unpaidOnly && item.hasReceivedMoney ? 0 : nonnegativeCents(item.outstanding)), 0);
  return eligible === nonnegativeCents(closableInvoiceAmount(invoice));
}

function invoiceClosureLimitCents(invoice: TerminationInvoice, agreementLimit: number | null, requireConfirmedSchedule: boolean): number {
  const available = nonnegativeCents(Math.min(invoice.outstanding, closableInvoiceAmount(invoice)));
  if (!invoice.installmentCancellationVersion || !Number.isSafeInteger(available) || available <= 0) return 0;
  if (requireConfirmedSchedule && !confirmsClosableInstallments(invoice)) return 0;
  return agreementLimit === null ? available : Math.min(available, agreementLimit);
}

function previewInstallmentClosure(invoice: TerminationInvoice, amount: number, unpaidOnly: boolean) {
  const schedule = invoice.installments ?? [];
  if (unpaidOnly && schedule.some(item => item.outstanding > 0 && item.hasReceivedMoney === undefined)) return [];
  let remaining = amount;
  const affected = [];
  // The API returns the schedule in ascending effective due date and payment ID.
  for (const installment of schedule.slice().reverse()) {
    if (remaining === 0) break;
    if (unpaidOnly && installment.hasReceivedMoney) continue;
    const before = nonnegativeCents(installment.outstanding);
    if (!Number.isSafeInteger(before) || before <= 0) continue;
    const closed = Math.min(remaining, before);
    affected.push({ ...installment, closed, after: before - closed });
    remaining -= closed;
  }
  return remaining === 0 ? affected : [];
}

export function ContractTerminationDialog({
  contractId, number, initialDate, requiresReason, canCancelInstallments, owner,
  debtClosureRecovery, recoveryKey, onDebtClosureRecovery, onClose, onOpenClosedContract, onSubmit,
}: Props) {
  const headingId = useId();
  const settlementNoticeId = useId();
  const offsetHintId = useId();
  const container = useRef<HTMLDivElement>(null);
  const submitting = useRef(false);
  const closureReviewRequest = useRef<AbortController | null>(null);
  const openedReviewDocument = useRef(false);
  const [date, setDate] = useState(initialDate);
  const [terms, setTerms] = useState('');
  const [reason, setReason] = useState('');
  const [financialTerms, setFinancialTerms] = useState('');
  const [agreedAmount, setAgreedAmount] = useState('');
  const [previousAgreedAmount, setPreviousAgreedAmount] = useState('');
  const [overpaymentMode, setOverpaymentMode] = useState<'refund' | 'offset' | 'split'>('refund');
  const [offsetAmount, setOffsetAmount] = useState('');
  const [settlementBeforeRefresh, setSettlementBeforeRefresh] = useState<{
    version: string; paidCents: number; outstandingCents: number; cancelledCents: number;
    outcome: SettlementOutcome | null;
    invoices: TerminationInvoice[];
  } | null>(null);
  const [checkResult, setCheck] = useState<ContractTerminationCheck | null>(null);
  const closedStatus = checkResult?.contractStatus === 'Terminated' || checkResult?.contractStatus === 'Cancelled'
    ? checkResult.contractStatus : null;
  const check = closedStatus ? null : checkResult;
  const [reviewedFinancialCheck, setReviewedFinancialCheck] = useState<ContractTerminationCheck | null>(null);
  const [checkError, setCheckError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [cancellationInvoiceId, setCancellationInvoiceId] = useState<number | null>(null);
  const [reviewedCancellation, setReviewedCancellation] = useState<ReviewedCancellation | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [cancellationAmount, setCancellationAmount] = useState('');
  const closureToVerify = useRef(debtClosureRecovery);
  const [unconfirmedCancellation, setUnconfirmedCancellation] = useState<CancellationEvidence | null>(null);
  const [notice, setNotice] = useState('');

  const close = () => { if (!submitting.current) onClose(); };
  const trapFocus = useModalFocusTrap(container, true, close);
  const refreshCheck = () => {
    openedReviewDocument.current = false;
    setCheck(null);
    setCheckError('');
    setAttempt(value => value + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationCheck(contractId, controller.signal).then(result => {
      if (!current()) return;
      const value = validateContractTerminationCheck(result, contractId);
      const closure = closureToVerify.current;
      if (closure) {
        const invoice = value.invoices?.find(item => item.id === closure.evidence.invoiceId);
        if (invoice && confirmsDebtClosure(invoice, closure.evidence)) {
          setNotice(debtClosureNotice(invoice.number || `№ ${invoice.id}`, closure));
          setUnconfirmedCancellation(null);
          closureToVerify.current = null;
          clearDebtClosureRecovery(recoveryKey, closure.attemptId);
          onDebtClosureRecovery(null);
        } else {
          setUnconfirmedCancellation(closure.evidence);
        }
      }
      if (value.financialReviewVersion) setReviewedFinancialCheck(previous => previous ?? value);
      setCheck(value);
    }).catch(error => {
      if (current()) setCheckError(extractDisplayErrorMessage(error, 'Не удалось проверить неоплаченные счета договора.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, owner, onDebtClosureRecovery, recoveryKey]);

  useEffect(() => () => closureReviewRequest.current?.abort(), [contractId, owner]);

  async function openClosedContract() {
    if (!closedStatus || submitting.current || !owner.isCurrent()) return;
    submitting.current = true;
    setBusy(true);
    setSubmitError('');
    try {
      await onOpenClosedContract(closedStatus);
    } catch (error) {
      if (owner.isCurrent()) setSubmitError(extractDisplayErrorMessage(error, 'Не удалось открыть актуальную карточку договора. Повторите попытку.'));
    } finally {
      submitting.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const settlement = difference !== null && check?.settlementVersion
      ? { agreedAmount: amountCents / 100, settlementVersion: check.settlementVersion,
        ...(overpaymentCents > 0 && overpaymentMode !== 'refund' && { overpaymentToOffset: offsetCents / 100 }) }
      : undefined;
    if (cancellationInvoiceId !== null || unconfirmedCancellation || closureToVerify.current || submitting.current || !owner.isCurrent() || !check || !date || !terms.trim()
      || (requiresReason && !reason.trim()) || (requiresFinancialTerms && !financialTerms.trim())
      || settlementNeedsReview || invalidOffset || (agreedAmount.trim() && !settlement)) return;
    submitting.current = true;
    setBusy(true);
    setSubmitError('');
    try {
      await onSubmit({
        date, terms: terms.trim(), reason: reason.trim() || null, financialTerms: financialTerms.trim() || null,
        financialReviewVersion: check.financialReviewVersion ?? undefined, settlement,
      });
    } catch (error) {
      if (owner.isCurrent()) {
        setSubmitError(extractDisplayErrorMessage(error, 'Не удалось оформить расторжение.'));
        rememberSettlement();
        refreshCheck();
      }
    } finally {
      submitting.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  }

  async function cancelInstallments() {
    const reason = cancellationReason.trim();
    if (!check || !cancellation || !reason || !validCancellationAmount || invalidAgreedAmount || settlementNeedsReview || cancellationNeedsReview || unconfirmedCancellation
      || closureToVerify.current || scheduleUnconfirmed || !canCancelInstallments || submitting.current || !owner.isCurrent()) return;
    const evidence: CancellationEvidence = {
      invoiceId: cancellation.id, requested: amountToClose / 100,
      outstandingBefore: cancellation.outstanding, paidBefore: cancellation.paid, cancelledBefore: cancellation.cancelledOutstanding,
      ...(expectedInstallments ? { installments: expectedInstallments } : {}),
    };
    let attemptId: string;
    try { attemptId = createClientRequestId(); }
    catch (error) {
      setSubmitError(extractDisplayErrorMessage(error, 'Не удалось подготовить проверку закрытия остатка.'));
      return;
    }
    const recovery = { attemptId, evidence, scope: cancellation.scope, partial: partialClose };
    submitting.current = true;
    setBusy(true);
    setSubmitError('');
    setNotice('');
    let refreshAfterWrite = false;
    try {
      // The selected invoice can be unchanged while another invoice changes the agreement's debt limit.
      if (check.financialReviewVersion) {
        const controller = new AbortController();
        closureReviewRequest.current = controller;
        const result = await apiService.getContractTerminationCheck(contractId, controller.signal);
        if (controller.signal.aborted || !owner.isCurrent()) return;
        const fresh = validateContractTerminationCheck(result, contractId);
        if (!fresh.financialReviewVersion || fresh.contractId !== check.contractId) {
          throw new Error('Не удалось подтвердить актуальный расчёт по этому договору.');
        }
        if (fresh.financialReviewVersion !== check.financialReviewVersion || fresh.settlementVersion !== check.settlementVersion) {
          rememberSettlement();
          openedReviewDocument.current = false;
          setCheck(fresh);
          return;
        }
      }
      if (!writeDebtClosureRecovery(recoveryKey, recovery)) {
        const pending = readDebtClosureRecovery(recoveryKey);
        if (pending) {
          closureToVerify.current = pending;
          onDebtClosureRecovery(pending);
          refreshAfterWrite = true;
        }
        return;
      }
      closureToVerify.current = recovery;
      onDebtClosureRecovery(recovery);
      refreshAfterWrite = true;
      const updated = await apiService.cancelInvoice(cancellation.id, reason, 'Reject', null, null, null,
        cancellation.scope,
        { expectedUnpaidInstallmentAmount: cancellation.amount, expectedContractId: contractId,
          expectedInstallmentCancellationVersion: cancellation.version,
          ...(check.financialReviewVersion && { expectedContractFinancialReviewVersion: check.financialReviewVersion,
            ...(difference !== null ? { contractAgreedAmount: amountCents / 100 } : {}) }),
          ...(partialClose ? { installmentAmountToClose: amountToClose / 100 } : {}) });
      if (updated?.id !== cancellation.id) throw new Error('CRM не подтвердила результат закрытия остатка.');
      if (owner.isCurrent()) {
        rememberSettlement();
        setCancellationInvoiceId(null);
        setCancellationReason('');
      }
    } catch (error) {
      if (owner.isCurrent() && !closureReviewRequest.current?.signal.aborted) {
        if (!refreshAfterWrite) {
          setSubmitError(extractDisplayErrorMessage(error, 'Не удалось перепроверить счета договора. Повторите попытку.'));
          return;
        }
        rememberSettlement();
        const conflict = isHttpErrorStatus(error, 409);
        const rejected = [400, 401, 403, 404, 422].some(status => isHttpErrorStatus(error, status));
        if (conflict || rejected) {
          const message = extractDisplayErrorMessage(error, 'Не удалось закрыть неоплаченную сумму.');
          setSubmitError(conflict ? `${message} Проверьте обновлённый остаток перед подтверждением.` : message);
          closureToVerify.current = null;
          clearDebtClosureRecovery(recoveryKey, attemptId);
          onDebtClosureRecovery(null);
        }
        if (!conflict) setCancellationInvoiceId(null);
      }
    } finally {
      closureReviewRequest.current = null;
      submitting.current = false;
      if (owner.isCurrent()) {
        setBusy(false);
        if (refreshAfterWrite) refreshCheck();
      }
    }
  }

  const inputClass = 'rounded-lg border border-slate-300 px-3 py-2 text-slate-900';
  const invoices = check?.invoices ?? [];
  const hasRestrictedInvoices = check?.invoiceCount !== undefined && invoices.length < check.invoiceCount;
  const selectedInvoice = invoices.find(invoice => invoice.id === cancellationInvoiceId);
  const invoiceToReview = checkResult?.invoices?.find(invoice => invoice.id === unconfirmedCancellation?.invoiceId
    && invoice.direction === 'Income' && invoice.ownershipConfirmed);
  const direct = selectedInvoice?.closableDirectOutstanding ?? 0;
  const installment = selectedInvoice?.closableInstallmentOutstanding ?? 0;
  const closable = closableInvoiceAmount(selectedInvoice);
  const cancellation = selectedInvoice && selectedInvoice.installmentCancellationVersion && closable > 0 ? {
    id: selectedInvoice.id, number: selectedInvoice.number || `№ ${selectedInvoice.id}`,
    amount: closable, outstanding: selectedInvoice.outstanding, paid: selectedInvoice.paid,
    cancelledOutstanding: selectedInvoice.cancelledOutstanding ?? 0, version: selectedInvoice.installmentCancellationVersion,
    scope: direct > 0 ? 'DirectInvoiceRemainder' as const : installment > 0 ? 'InstallmentRemainders' as const : 'UnpaidInstallmentsOnly' as const,
  } : null;
  const standalonePayments = check?.standalonePayments ?? [];
  const hasPaymentsToReview = standalonePayments.some(payment => payment.requiresInvoiceLinkReview);
  const reviewCurrentCheck = () => {
    if (submitting.current || !owner.isCurrent()) return;
    rememberSettlement();
    refreshCheck();
  };
  useEffect(() => {
    const updateOnReturn = () => {
      if (openedReviewDocument.current && check && !submitting.current) reviewCurrentCheck();
    };
    window.addEventListener('focus', updateOnReturn);
    return () => window.removeEventListener('focus', updateOnReturn);
  });
  const markReviewDocumentOpened = () => { openedReviewDocument.current = true; };
  const hasSettlementData = Boolean(check?.settlementVersion) && invoices.length > 0 && invoices.length === check?.invoiceCount && check.hasStandalonePayments === false
    && !check.hasStandaloneOutstanding && !check.requiresSettlementReconciliation
    && invoices.every(invoice => invoice.direction === 'Income' && invoice.ownershipConfirmed);
  const money = (value: number) => formatCurrencySmart(value).full;
  const paidCents = invoices.reduce((sum, invoice) => sum + nonnegativeCents(invoice.paid), 0);
  const outstandingCents = invoices.reduce((sum, invoice) => sum + nonnegativeCents(invoice.outstanding), 0);
  const cancelledCents = invoices.reduce((sum, invoice) => sum + nonnegativeCents(invoice.cancelledOutstanding ?? 0), 0);
  const reviewTotalsSafe = [paidCents, outstandingCents, cancelledCents].every(Number.isSafeInteger);
  const canCalculate = hasSettlementData && reviewTotalsSafe;
  const amountCents = inputCents(agreedAmount);
  const difference = canCalculate && Number.isSafeInteger(amountCents) && amountCents <= 999_999_999_999_900
    ? amountCents - paidCents : null;
  const overpaymentCents = Math.max(0, -(difference ?? 0));
  const offsetCents = overpaymentMode === 'offset' ? overpaymentCents : overpaymentMode === 'split' ? inputCents(offsetAmount) : 0;
  const invalidOffset = overpaymentCents > 0 && (
    (overpaymentMode === 'offset' && nonnegativeCents(offsetCents / 100) !== offsetCents)
    || (overpaymentMode === 'split' && (!Number.isSafeInteger(offsetCents) || offsetCents <= 0 || offsetCents >= overpaymentCents)));
  const remainingDebt = Math.max(0, difference ?? 0);
  const debtToCancel = Math.max(0, outstandingCents - remainingDebt);
  const debtKeptOnInvoices = Math.min(outstandingCents, remainingDebt);
  const additionalDebt = Math.max(0, remainingDebt - outstandingCents);
  const settlementOutcome: SettlementOutcome | null = difference === null || invalidOffset ? null : {
    additionalPayment: remainingDebt,
    refund: overpaymentCents > 0 ? overpaymentCents - offsetCents : 0,
    offset: overpaymentCents > 0 ? offsetCents : 0,
    debtToCancel,
    debtKeptOnInvoices,
    additionalDebt,
  };
  const compensationNotice = settlementOutcome?.refund
    ? settlementOutcome.offset ? 'Возврат и зачёт нужно оформить отдельными операциями.' : 'Возврат нужно оформить отдельной операцией.'
    : settlementOutcome?.offset ? 'Зачёт нужно оформить отдельной операцией.' : null;
  const hasPendingDebtClosure = difference !== null && debtToCancel > 0;
  const agreementLimit = difference === null ? null : debtToCancel;
  const requireConfirmedSchedule = check?.contractId !== undefined;
  const availableClosureCents = canCancelInstallments && hasPendingDebtClosure
    ? invoices.reduce((sum, invoice) => Math.min(debtToCancel, sum + invoiceClosureLimitCents(invoice, agreementLimit, requireConfirmedSchedule)), 0)
    : 0;
  const cancellationCents = cancellation ? nonnegativeCents(cancellation.amount) : 0;
  const cancellationScheduleConfirmed = !selectedInvoice || !requireConfirmedSchedule || confirmsClosableInstallments(selectedInvoice);
  const cancellationLimit = selectedInvoice ? invoiceClosureLimitCents(selectedInvoice, agreementLimit, requireConfirmedSchedule) : 0;
  const amountToClose = inputCents(cancellationAmount);
  const validCancellationAmount = Number.isSafeInteger(amountToClose) && amountToClose > 0 && amountToClose <= cancellationLimit;
  const partialClose = validCancellationAmount && amountToClose < cancellationCents;
  const cancellationConflict = cancellationLimit === 0;
  const cancellationNeedsReview = cancellation !== null && cancellation.version !== reviewedCancellation?.version;
  const installmentChanges = cancellationNeedsReview
    ? compareInstallments(reviewedCancellation?.installments, selectedInvoice?.installments)
    : [];
  const installmentPreview = selectedInvoice && cancellation && validCancellationAmount && cancellation.scope !== 'DirectInvoiceRemainder'
    ? previewInstallmentClosure(selectedInvoice, amountToClose, cancellation.scope === 'UnpaidInstallmentsOnly')
    : [];
  const previewBalances = new Map(installmentPreview.map(item => [item.id, item]));
  const expectedInstallments = installmentPreview.length ? selectedInvoice?.installments?.map(item => ({
    id: item.id, dueDate: item.dueDate, paidCents: nonnegativeCents(item.paid),
    outstandingAfterCents: previewBalances.get(item.id)?.after ?? nonnegativeCents(item.outstanding),
    balance: {
      amountCents: nonnegativeCents(item.amount), cancelledCents: nonnegativeCents(item.cancelledAmount),
      closesCents: previewBalances.get(item.id)?.closed ?? 0,
    },
  })) : undefined;
  const scheduleUnconfirmed = cancellation !== null && cancellation.scope !== 'DirectInvoiceRemainder' && validCancellationAmount
    && (expectedInstallments?.some(item => [item.paidCents, item.outstandingAfterCents,
      item.balance.amountCents, item.balance.cancelledCents].some(value => !Number.isSafeInteger(value)))
      || (check?.contractId !== undefined && !expectedInstallments));
  const invalidAgreedAmount = Boolean(agreedAmount.trim()) && difference === null;
  const financialReviewChanged = Boolean(check?.financialReviewVersion && reviewedFinancialCheck?.financialReviewVersion
    && check.financialReviewVersion !== reviewedFinancialCheck.financialReviewVersion);
  const calculatedSettlementChanged = difference !== null && settlementBeforeRefresh !== null
    && check?.settlementVersion !== settlementBeforeRefresh.version;
  const settlementNeedsReview = financialReviewChanged || calculatedSettlementChanged;
  const manualReviewChanged = financialReviewChanged && !calculatedSettlementChanged;
  const invoiceReview = manualReviewChanged
    ? compareFinancialReviewRows(reviewedFinancialCheck?.invoices, check?.invoices) : null;
  const paymentReview = manualReviewChanged
    ? compareFinancialReviewRows(reviewedFinancialCheck?.standalonePayments, check?.standalonePayments) : null;
  const manualReviewRows: { key: string; label: string; before?: FinancialReviewRow; after: FinancialReviewRow; isInvoice: boolean }[] = [
    ...(invoiceReview?.changes ?? []).map(({ before, after }) => ({
      key: `invoice:${after.id}`, label: `Счёт ${after.number || `№ ${after.id}`}`, before, after, isInvoice: true,
    })),
    ...(paymentReview?.changes ?? []).map(({ before, after }) => ({
      key: `payment:${after.id}`, label: `Платёж ${after.reference || `№ ${after.id}`}`, before, after, isInvoice: false,
    })),
  ];
  const unseenReviewRows = (invoiceReview?.noLongerVisible ?? 0) + (paymentReview?.noLongerVisible ?? 0);
  const showClosedDebt = manualReviewRows.some(({ isInvoice, before, after }) =>
    isInvoice && (before?.cancelledOutstanding ?? 0) !== (after.cancelledOutstanding ?? 0));
  const showChangedDueDate = manualReviewRows.some(({ before, after, isInvoice }) =>
    !isInvoice && before && before.dueDate !== after.dueDate);
  const showChangedPaidDate = manualReviewRows.some(({ before, after, isInvoice }) =>
    !isInvoice && before && (before.lastPaidDate ?? null) !== (after.lastPaidDate ?? null));
  const confirmFinancialReview = () => {
    setReviewedFinancialCheck(check?.financialReviewVersion ? check : null);
    setSettlementBeforeRefresh(null);
    setSubmitError('');
  };
  const calculatedInvoiceReview = calculatedSettlementChanged && settlementBeforeRefresh
    ? compareFinancialReviewRows(settlementBeforeRefresh.invoices, invoices) : null;
  const compareSettlementTotals = calculatedInvoiceReview?.noLongerVisible === 0;
  const previousOutcome = compareSettlementTotals ? settlementBeforeRefresh?.outcome : null;
  const changedSettlementAmounts = previousOutcome && settlementOutcome
    ? ([
      ['Доплата', previousOutcome.additionalPayment, settlementOutcome.additionalPayment],
      ['Возврат', previousOutcome.refund, settlementOutcome.refund],
      ['Зачёт', previousOutcome.offset, settlementOutcome.offset],
      ['Долг к отмене', previousOutcome.debtToCancel, settlementOutcome.debtToCancel],
      ['Остаток по счетам после закрытия', previousOutcome.debtKeptOnInvoices, settlementOutcome.debtKeptOnInvoices],
      ['Доплата сверх текущего долга', previousOutcome.additionalDebt, settlementOutcome.additionalDebt],
    ] as const).filter(([, previous, current]) => previous !== current)
    : [];
  const changedInvoices = calculatedInvoiceReview?.changes ?? [];
  const schedulesBeforeReview = calculatedSettlementChanged ? settlementBeforeRefresh?.invoices
    : manualReviewChanged ? reviewedFinancialCheck?.invoices : undefined;
  const scheduleReview = schedulesBeforeReview && compareReviewedSchedules(schedulesBeforeReview, invoices).map(({ invoice, changes }) => (
    <InstallmentReviewTable key={invoice.id} installmentChanges={changes}
      caption={'Изменения графика по счёту ' + (invoice.number || ('№ ' + invoice.id))} />
  ));
  const changedClosedDebt = changedInvoices.some(({ before, after }) =>
    (before?.cancelledOutstanding ?? 0) !== (after.cancelledOutstanding ?? 0));
  function rememberSettlement() {
    const version = check?.settlementVersion;
    if (!version || !agreedAmount.trim() || ![paidCents, outstandingCents, cancelledCents].every(Number.isSafeInteger)) return;
    setSettlementBeforeRefresh(previous => {
      if (previous && previous.version !== version) return previous;

      return {
        version, paidCents, outstandingCents, cancelledCents, outcome: settlementOutcome,
        invoices,
      };
    });
  }
  const requiresFinancialTerms = Boolean(previousAgreedAmount || (hasSettlementData && !reviewTotalsSafe)
    || check?.requiresSettlementReconciliation || check?.hasStandaloneOutstanding
    || (check?.hasUnpaidInvoices && difference === null));
  return createPortal(
    <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/50 p-4">
      <div ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={headingId}
        onKeyDown={trapFocus} className="max-h-full w-full max-w-2xl overflow-auto rounded-xl bg-white p-5 shadow-xl">
        <h2 id={headingId} className="text-lg font-semibold">Расторжение договора № {number}</h2>
        <form onSubmit={event => void submit(event)} className="mt-4 space-y-4">
          {closedStatus && (
            <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
              {closedStatus === 'Terminated'
                ? 'Договор уже расторгнут. В сохранённом соглашении можно посмотреть утверждённые условия.'
                : 'Договор уже аннулирован. Откройте актуальную карточку договора.'}
            </p>
          )}
          <fieldset disabled={busy || Boolean(closedStatus)} className="space-y-3">
            <label className="grid gap-1 text-sm">Дата расторжения
              <input type="date" required value={date} onChange={event => setDate(event.target.value)} className={inputClass} />
            </label>
            <label className="grid gap-1 text-sm">Условия расторжения
              <textarea required maxLength={2000} rows={2} value={terms} onChange={event => setTerms(event.target.value)} className={inputClass} />
            </label>
            <label className="grid gap-1 text-sm">{requiresReason ? 'Причина расторжения' : 'Причина расторжения (необязательно)'}
              <textarea required={requiresReason} maxLength={1000} rows={2} value={reason} onChange={event => setReason(event.target.value)} className={inputClass} />
            </label>
            {closedStatus ? null : check ? (
              <div className={`flex flex-wrap items-baseline justify-between gap-2 rounded-lg p-3 text-sm ${check.hasUnpaidInvoices ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
                <span>{hasRestrictedInvoices
                  ? 'Полный остаток по договору недоступен. Часть счетов скрыта по правам доступа.'
                  : check.hasUnpaidInvoices
                    ? `Счетов с неоплаченным остатком: ${check.unpaidInvoiceCount}. Остаток: ${money(check.unpaidInvoiceAmount)}.`
                    : 'По договору нет счетов с неоплаченным остатком.'}</span>
                <button type="button" className="font-medium underline" onClick={reviewCurrentCheck}>Обновить счета и платежи</button>
              </div>
            ) : checkError ? (
              <div className="space-y-1 text-sm">
                <p role="alert" className="text-red-700">{checkError}</p>
                <button type="button" className="font-medium text-indigo-700 underline" onClick={refreshCheck}>Проверить счета ещё раз</button>
              </div>
            ) : <p role="status" className="text-sm text-slate-600">Проверяем счета договора…</p>}
            {!closedStatus && !check && debtClosureRecovery && (
              <p role="status" className="text-sm text-slate-600">
                Проверяем закрытие остатка. Если проверка прервалась, её можно повторить из этой вкладки без новой операции.
              </p>
            )}
            {!check && agreedAmount.trim() && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
                <label className="grid gap-1">Согласованная итоговая сумма по договору
                  <input value={agreedAmount} readOnly className={inputClass} />
                </label>
                {!closedStatus && <p className="text-slate-600">Сумма сохранена в черновике. Расчёт появится после проверки счетов.</p>}
              </div>
            )}
            {!closedStatus && !check && cancellationInvoiceId !== null && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
                <p className="font-medium">Черновик закрытия остатка</p>
                <label className="grid gap-1">Сумма к закрытию
                  <input value={cancellationAmount} readOnly className={inputClass} />
                </label>
                <label className="grid gap-1">Причина закрытия
                  <textarea rows={2} value={cancellationReason} readOnly className={inputClass} />
                </label>
                <button type="button" className="underline" onClick={() => setCancellationInvoiceId(null)}>Назад к расчёту</button>
              </div>
            )}
            {hasSettlementData && !reviewTotalsSafe && (
              <p role="status" className="text-sm text-amber-950">
                Итог по счетам превышает предел точного расчёта. Сверьте суммы и укажите финансовые условия вручную.
              </p>
            )}
            {canCalculate && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
                <p>По счетам уже оплачено <strong>{moneyFromCents(paidCents)}</strong>.</p>
                <p>Текущий долг по счетам <strong>{moneyFromCents(outstandingCents)}</strong>.</p>
                <label className="grid gap-1">Согласованная итоговая сумма по договору
                  <input inputMode="decimal" maxLength={18} value={agreedAmount} disabled={cancellationInvoiceId !== null}
                    onChange={event => {
                      setPreviousAgreedAmount('');
                      setAgreedAmount(event.target.value);
                    }} className={inputClass} />
                </label>
                {invalidAgreedAmount && <p className="text-red-700">Введите сумму с точностью до копеек.</p>}
                {difference !== null && (
                  <div role="status" className="space-y-1">
                    <p>{difference > 0 ? `К доплате ${moneyFromCents(difference)}`
                      : difference < 0 ? `Переплата ${moneyFromCents(overpaymentCents)}` : 'Доплаты и возврата по этому расчёту нет.'}</p>
                    {overpaymentCents > 0 && !invalidOffset && <>
                      {offsetCents < overpaymentCents && <p>К возврату {moneyFromCents(overpaymentCents - offsetCents)}</p>}
                      {offsetCents > 0 && <p>К зачёту {moneyFromCents(offsetCents)}</p>}
                    </>}
                    {cancelledCents > 0 && <p>По счетам уже закрыто {moneyFromCents(cancelledCents)} неоплаченного долга.</p>}
                    {hasPendingDebtClosure && <>
                      <p>По соглашению подлежит отмене {moneyFromCents(debtToCancel)} текущего долга.</p>
                      <p>После закрытия этой суммы к оплате по счетам останется {moneyFromCents(debtKeptOnInvoices)}.</p>
                      {availableClosureCents < debtToCancel && (
                        <p className="text-amber-900">
                          В этом окне можно закрыть {moneyFromCents(availableClosureCents)}. Отдельно нужно сверить {moneyFromCents(debtToCancel - availableClosureCents)}.
                        </p>
                      )}
                    </>}
                    {additionalDebt > 0 && (
                      <p>Доплата сверх текущего долга по счетам {moneyFromCents(additionalDebt)}. Эта сумма попадёт в соглашение.
                        Если нужен счёт по этому договору, выставьте его до расторжения и перепроверьте расчёт.</p>
                    )}
                  </div>
                )}
                {overpaymentCents > 0 && <>
                  <label className="grid gap-1">Что сделать с переплатой по соглашению
                    <select value={overpaymentMode} className={inputClass}
                      onChange={event => setOverpaymentMode(event.target.value as typeof overpaymentMode)}>
                      <option value="refund">Вернуть клиенту</option>
                      <option value="offset">Зачесть</option>
                      <option value="split" disabled={overpaymentCents < 2}>Часть вернуть, часть зачесть</option>
                    </select>
                  </label>
                  {overpaymentMode === 'split' && <label className="grid gap-1">Сумма к зачёту
                    <input value={offsetAmount} inputMode="decimal" maxLength={18} className={inputClass}
                      aria-invalid={invalidOffset} aria-describedby={offsetHintId} disabled={overpaymentCents < 2}
                      onChange={event => setOffsetAmount(event.target.value)} />
                  </label>}
                  {(overpaymentMode === 'split' || overpaymentCents < 2) && (
                    <p id={offsetHintId} className={invalidOffset ? 'text-red-700' : 'text-slate-600'}>
                      {overpaymentCents < 2
                        ? 'Переплата составляет одну копейку. Выберите возврат или зачёт всей суммы.'
                        : `Можно зачесть от ${money(0.01)} до ${moneyFromCents(overpaymentCents - 1)} с точностью до копеек.`}
                    </p>
                  )}
                  {overpaymentMode === 'offset' && invalidOffset && (
                    <p className="text-red-700">Полную сумму зачёта нельзя передать с точностью до копейки. Измените условия расчёта.</p>
                  )}
                </>}
                {calculatedSettlementChanged && settlementBeforeRefresh && (
                  <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                    <p role="status">Данные счетов обновились. Проверьте новый расчёт, прежде чем сохранять соглашение.</p>
                    {compareSettlementTotals && (settlementBeforeRefresh.paidCents !== paidCents || settlementBeforeRefresh.outstandingCents !== outstandingCents) && (
                      <dl className="grid grid-cols-2 gap-x-3 tabular-nums">
                        <dt>Оплачено до обновления</dt><dd>{moneyFromCents(settlementBeforeRefresh.paidCents)}</dd>
                        <dt>Оплачено сейчас</dt><dd>{moneyFromCents(paidCents)}</dd>
                        <dt>Долг до обновления</dt><dd>{moneyFromCents(settlementBeforeRefresh.outstandingCents)}</dd>
                        <dt>Долг сейчас</dt><dd>{moneyFromCents(outstandingCents)}</dd>
                      </dl>
                    )}
                    {compareSettlementTotals && settlementBeforeRefresh.cancelledCents !== cancelledCents && (
                      <dl className="grid grid-cols-2 gap-x-3 tabular-nums">
                        <dt>Закрыто долга до обновления</dt><dd>{moneyFromCents(settlementBeforeRefresh.cancelledCents)}</dd>
                        <dt>Закрыто долга сейчас</dt><dd>{moneyFromCents(cancelledCents)}</dd>
                      </dl>
                    )}
                    {changedSettlementAmounts.length > 0 && (
                      <table className="w-full text-left tabular-nums">
                        <caption className="pb-1 text-left font-semibold">Изменения по соглашению</caption>
                        <thead><tr>
                          <th scope="col" className="p-1">Сумма</th>
                          <th scope="col" className="p-1">До обновления</th>
                          <th scope="col" className="p-1">Сейчас</th>
                        </tr></thead>
                        <tbody>{changedSettlementAmounts.map(([label, previous, current]) => (
                          <tr key={label} className="border-t border-amber-200">
                            <th scope="row" className="p-1 font-medium">{label}</th>
                            <td className="p-1">{moneyFromCents(previous)}</td>
                            <td className="p-1">{moneyFromCents(current)}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    )}
                    {changedInvoices.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left tabular-nums">
                          <caption className="pb-1 text-left font-semibold">Изменения по счетам</caption>
                          <thead><tr>
                            <th scope="col" className="p-1">Счёт</th>
                            <th scope="col" className="p-1">Оплата до обновления</th>
                            <th scope="col" className="p-1">Оплата сейчас</th>
                            <th scope="col" className="p-1">Остаток до обновления</th>
                            <th scope="col" className="p-1">Остаток сейчас</th>
                            {changedClosedDebt && <>
                              <th scope="col" className="p-1">Закрыто до обновления</th>
                              <th scope="col" className="p-1">Закрыто сейчас</th>
                            </>}
                          </tr></thead>
                          <tbody>{changedInvoices.map(({ after, before }) => (
                            <tr key={after.id} className="border-t border-amber-200">
                              <th scope="row" className="p-1 font-medium">
                                {after.number || `№ ${after.id}`}
                                {!before && <span className="block text-xs font-normal">Появился в расчёте</span>}
                              </th>
                              <td className="p-1">{before ? money(before.paid) : '—'}</td>
                              <td className="p-1">{money(after.paid)}</td>
                              <td className="p-1">{before ? money(before.outstanding) : '—'}</td>
                              <td className="p-1">{money(after.outstanding)}</td>
                              {changedClosedDebt && <>
                                <td className="p-1">{before ? money(before.cancelledOutstanding ?? 0) : '—'}</td>
                                <td className="p-1">{money(after.cancelledOutstanding ?? 0)}</td>
                              </>}
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>
                    )}
                    {calculatedInvoiceReview && calculatedInvoiceReview.noLongerVisible > 0 && (
                      <p>Счетов, которые больше не входят в расчёт: {calculatedInvoiceReview.noLongerVisible}.</p>
                    )}
                    {scheduleReview}
                    <button type="button" className="font-semibold underline disabled:opacity-50" disabled={invalidOffset} onClick={confirmFinancialReview}>Подтвердить новый расчёт</button>
                  </div>
                )}
              </div>
            )}
            {invoices.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-right text-sm">
                  <caption className="px-3 pt-2 text-left font-semibold">Счета договора</caption>
                  <thead className="text-slate-600">
                    <tr>
                      <th scope="col" className="px-3 py-2 text-left">Счёт</th>
                      <th scope="col" className="px-3 py-2">Сумма</th>
                      <th scope="col" className="px-3 py-2">Оплачено</th>
                      <th scope="col" className="px-3 py-2">Уже отменено</th>
                      <th scope="col" className="px-3 py-2">Остаток</th>
                      {canCancelInstallments && <th scope="col" className="px-3 py-2">Действия</th>}
                    </tr>
                  </thead>
                  <tbody>{invoices.map(invoice => {
                    const closableAmount = closableInvoiceAmount(invoice);
                    const limitCents = invoiceClosureLimitCents(invoice, agreementLimit, requireConfirmedSchedule);
                    return (
                      <tr key={invoice.id} className="border-t border-slate-100">
                        <th scope="row" className="px-3 py-2 text-left font-normal">
                          <a href={invoiceHref(invoice)}
                            onClick={markReviewDocumentOpened}
                            target="_blank" rel="noopener noreferrer" className={documentLinkClass}>
                            {invoice.number || `№ ${invoice.id}`}
                          </a>
                          {invoice.direction === 'Expense' && <span className="block text-xs text-slate-600">Расходный</span>}
                        </th>
                        <td className="px-3 py-2">{money(invoice.amount)}</td>
                        <td className="px-3 py-2">{money(invoice.paid)}</td>
                        <td className="px-3 py-2">{money(invoice.cancelledOutstanding ?? 0)}</td>
                        <td className="px-3 py-2">{money(invoice.outstanding)}</td>
                        {canCancelInstallments && <td className="px-3 py-2">
                          {closableAmount > 0 && invoice.installmentCancellationVersion && (<>
                            <button type="button" disabled={cancellationInvoiceId !== null || invalidAgreedAmount || settlementNeedsReview || !!unconfirmedCancellation || limitCents === 0} className="text-indigo-700 underline disabled:opacity-50"
                              onClick={() => {
                                const version = invoice.installmentCancellationVersion;
                                if (!version) return;
                                setCancellationInvoiceId(invoice.id);
                                setReviewedCancellation({ version, paid: invoice.paid, outstanding: invoice.outstanding,
                                  cancelledOutstanding: invoice.cancelledOutstanding, installments: invoice.installments });
                                setCancellationAmount(centsInputValue(limitCents));
                                setCancellationReason(reason);
                                setSubmitError('');
                                setNotice('');
                              }}>{invoice.closableDirectOutstanding ? 'Закрыть остаток счёта'
                                : invoice.closableInstallmentOutstanding ? 'Закрыть остатки взносов' : 'Отменить взносы'}</button>
                            {requireConfirmedSchedule && !confirmsClosableInstallments(invoice) ? (
                              <p className="mt-1 text-xs text-amber-900">Не удалось сверить остаток по графику. Обновите счета и платежи.</p>
                            ) : hasPendingDebtClosure && <p className="mt-1 text-xs text-slate-600">
                              По соглашению можно закрыть до {moneyFromCents(limitCents)}
                            </p>}
                          </>)}
                        </td>}
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
            {invoices.map(invoice => {
              const installments = invoice.installments;
              if (!installments?.length) return null;
              const totals = installments.reduce((sum, installment) => ({
                amount: sum.amount + Number(exactMoneyCents(installment.amount)!),
                paid: sum.paid + nonnegativeCents(installment.paid),
                outstanding: sum.outstanding + nonnegativeCents(installment.outstanding),
                cancelled: sum.cancelled + nonnegativeCents(installment.cancelledAmount),
              }), { amount: 0, paid: 0, outstanding: 0, cancelled: 0 });

              return (
                <details key={invoice.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                    <summary className="cursor-pointer font-medium">График взносов по счёту {invoice.number || `№ ${invoice.id}`}</summary>
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full whitespace-nowrap text-right">
                        <thead className="text-slate-600"><tr>
                          <th scope="col" className="p-2 text-left">Дата взноса</th>
                          <th scope="col" className="p-2">Сумма</th>
                          <th scope="col" className="p-2">Оплачено</th>
                          <th scope="col" className="p-2">Остаток</th>
                          <th scope="col" className="p-2">Отменено</th>
                        </tr></thead>
                        <tbody>{installments.map(installment => (
                          <tr key={installment.id} className="border-t border-slate-100">
                            <th scope="row" className="p-2 text-left font-normal">{toRuDate(installment.dueDate)}</th>
                            <td className="p-2">{money(installment.amount)}</td>
                            <td className="p-2">{money(installment.paid)}</td>
                            <td className="p-2">{money(installment.outstanding)}</td>
                            <td className="p-2">{money(installment.cancelledAmount)}</td>
                          </tr>
                        ))}</tbody>
                        <tfoot className="border-t border-slate-200 font-semibold">
                          <tr>
                            <th scope="row" className="p-2 text-left">Итого по графику</th>
                            <td className="p-2">{moneyFromCents(totals.amount)}</td>
                            <td className="p-2">{moneyFromCents(totals.paid)}</td>
                            <td className="p-2">{moneyFromCents(totals.outstanding)}</td>
                            <td className="p-2">{moneyFromCents(totals.cancelled)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                </details>
              );
            })}
            {cancellation && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                {!cancellationScheduleConfirmed ? (
                  <p role="alert">Не удалось сверить остаток по графику выбранного счёта. Обновите счета и платежи.</p>
                ) : cancellationConflict ? (
                  <p role="alert">По соглашению можно отменить не больше {moneyFromCents(debtToCancel)} текущего долга. По счёту {cancellation.number} эта операция закрывает {money(cancellation.amount)}. Вернитесь к списку счетов и проверьте, какой остаток можно закрыть целиком.</p>
                ) : !validCancellationAmount ? (
                  <>
                    <p role="alert">Введите сумму больше нуля и не больше {moneyFromCents(cancellationLimit)} с точностью до копеек.</p>
                    <button type="button" className="font-medium underline" onClick={() => setCancellationAmount(centsInputValue(cancellationLimit))}>
                      Подставить текущий предел
                    </button>
                  </>
                ) : partialClose ? (
                  <p>По счёту {cancellation.number} будет закрыто {moneyFromCents(amountToClose)} из {money(cancellation.amount)} задолженности.
                    {cancellation.scope === 'DirectInvoiceRemainder' ? '' : ' Сумма уменьшится начиная с последних взносов.'} Внесённые оплаты сохранятся. Отмена применяется сразу.</p>
                ) : <p>По счёту {cancellation.number} {cancellation.scope === 'DirectInvoiceRemainder' ? 'будет закрыт неоплаченный остаток'
                  : cancellation.scope === 'InstallmentRemainders' ? 'будут закрыты неоплаченные остатки взносов'
                    : 'будут отменены взносы без оплат'} на {money(cancellation.amount)}. Внесённые оплаты сохранятся. Отмена применяется сразу.</p>}
                {validCancellationAmount && selectedInvoice && (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
                    <dt>Оплата останется на счёте</dt>
                    <dd>{money(selectedInvoice.paid)}</dd>
                    <dt>Остаток по счёту после закрытия</dt>
                    <dd>{moneyFromCents(Math.max(0, nonnegativeCents(cancellation.outstanding) - amountToClose))}</dd>
                  </dl>
                )}
                {installmentPreview.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full whitespace-nowrap text-right tabular-nums">
                      <caption className="text-left font-semibold">Что изменится в графике</caption>
                      <thead><tr>
                        <th scope="col" className="p-1 text-left">Дата взноса</th>
                        <th scope="col" className="p-1">Оплачено</th>
                        <th scope="col" className="p-1">К закрытию</th>
                        <th scope="col" className="p-1">Останется к оплате</th>
                      </tr></thead>
                      <tbody>{installmentPreview.map(item => (
                        <tr key={item.id} className="border-t border-amber-200">
                          <th scope="row" className="p-1 text-left font-normal">{toRuDate(item.dueDate)}</th>
                          <td className="p-1">{money(item.paid)}</td>
                          <td className="p-1">{moneyFromCents(item.closed)}</td>
                          <td className="p-1">{moneyFromCents(item.after)}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                {cancellationNeedsReview && (
                  <div className="space-y-1">
                    <p role="status">Данные счёта изменились. Проверьте, сколько останется к оплате.</p>
                    {reviewedCancellation && (
                      <dl className="grid grid-cols-2 gap-x-3 tabular-nums">
                        <dt>Оплачено до и после обновления</dt>
                        <dd>{money(reviewedCancellation.paid)} → {money(cancellation.paid)}</dd>
                        <dt>Остаток до и после обновления</dt>
                        <dd>{money(reviewedCancellation.outstanding)} → {money(cancellation.outstanding)}</dd>
                        {(reviewedCancellation.cancelledOutstanding ?? 0) !== cancellation.cancelledOutstanding && <>
                          <dt>Закрыто долга до и после обновления</dt>
                          <dd>{money(reviewedCancellation.cancelledOutstanding ?? 0)} → {money(cancellation.cancelledOutstanding)}</dd>
                        </>}
                      </dl>
                    )}
                    <InstallmentReviewTable installmentChanges={installmentChanges} />
                    <button type="button" className="font-semibold underline disabled:opacity-50" disabled={!validCancellationAmount}
                      onClick={() => setReviewedCancellation({ ...cancellation, installments: selectedInvoice?.installments })}>Подтвердить расчёт по счёту</button>
                  </div>
                )}
                {!cancellationConflict && <label className="grid gap-1">Сумма к закрытию по счёту {cancellation.number}
                  <input inputMode="decimal" maxLength={18} value={cancellationAmount} aria-invalid={!validCancellationAmount}
                    onChange={event => setCancellationAmount(event.target.value)} className={inputClass} />
                </label>}
                {!cancellationConflict && <label className="grid gap-1">{cancellation.scope === 'DirectInvoiceRemainder' ? 'Причина закрытия остатка' : 'Причина отмены взносов'}
                  <textarea rows={2} maxLength={1000} value={cancellationReason}
                    onChange={event => setCancellationReason(event.target.value)} className={inputClass} />
                </label>}
                {scheduleUnconfirmed && <p role="alert" className="text-sm text-amber-900">
                  Не удалось подтвердить график взносов. Обновите расчёт перед отменой.
                </p>}
                <div className="flex gap-3">
                  <button type="button" onClick={() => setCancellationInvoiceId(null)} className="rounded-lg border px-3 py-2">Назад к расчёту</button>
                  <button type="button" disabled={!validCancellationAmount || invalidAgreedAmount || settlementNeedsReview || cancellationNeedsReview || scheduleUnconfirmed || !cancellationReason.trim()} onClick={() => void cancelInstallments()}
                    className="rounded-lg bg-orange-700 px-3 py-2 font-semibold text-white disabled:opacity-50">
                    {busy ? 'Закрываем остаток…'
                      : cancellation.scope === 'DirectInvoiceRemainder' ? 'Подтвердить закрытие остатка' : 'Подтвердить отмену взносов'}
                  </button>
                </div>
              </div>
            )}
            {check && cancellationInvoiceId !== null && !cancellation && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                <p role="status">{!selectedInvoice ? 'Выбранный счёт больше не отображается в расчёте по договору.'
                  : selectedInvoice.outstanding === 0 ? 'По выбранному счёту больше нет неоплаченного остатка.'
                    : 'Остаток по выбранному счёту нужно сверить отдельно. Закрытие из окна расторжения недоступно.'}</p>
                {selectedInvoice && (
                  <>
                    <p>Оплачено {money(selectedInvoice.paid)}. Закрыто неоплаченного долга {money(selectedInvoice.cancelledOutstanding ?? 0)}.
                      Остаток к оплате {money(selectedInvoice.outstanding)}.</p>
                    <a href={invoiceHref(selectedInvoice)} onClick={markReviewDocumentOpened}
                      target="_blank" rel="noopener noreferrer" className={documentLinkClass}>Открыть счёт для сверки</a>
                  </>
                )}
                <button type="button" className="underline" onClick={() => setCancellationInvoiceId(null)}>Назад к расчёту</button>
              </div>
            )}
            {unconfirmedCancellation && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <p role="alert">Не удалось подтвердить закрытие остатка{invoiceToReview && ` по счёту ${invoiceToReview.number}`}.
                  {closedStatus ? ' Откройте счёт для сверки.' : ' Сверьте счёт перед новой операцией.'}</p>
                {check && (
                  <button type="button" className="font-semibold underline" onClick={reviewCurrentCheck}>
                    Повторить проверку закрытия
                  </button>
                )}
                {invoiceToReview ? (
                  <>
                    {unconfirmedCancellation.installments !== undefined
                      && !confirmsInstallmentClosure(invoiceToReview.installments, unconfirmedCancellation.installments)
                      && <p>График взносов отличается от подтверждённого расчёта.</p>}
                    <p>Запрошено к закрытию {money(unconfirmedCancellation.requested)}. Остаток до запроса {money(unconfirmedCancellation.outstandingBefore)}.</p>
                    <p>Текущий остаток {money(invoiceToReview.outstanding)}. Всего отменено {money(invoiceToReview.cancelledOutstanding ?? 0)}.</p>
                    <p>До запроса оплачено {money(unconfirmedCancellation.paidBefore)}, отменено {money(unconfirmedCancellation.cancelledBefore)}. Сейчас оплачено {money(invoiceToReview.paid)}.</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <a href={invoiceHref(invoiceToReview)} onClick={markReviewDocumentOpened}
                        target="_blank" rel="noopener noreferrer" className={documentLinkClass}>
                        Открыть счёт для сверки
                      </a>
                      <button type="button" className="font-semibold underline" onClick={() => {
                        const pending = closureToVerify.current;
                        if (!owner.isCurrent() || !pending) return;
                        closureToVerify.current = null;
                        setUnconfirmedCancellation(null);
                        clearDebtClosureRecovery(recoveryKey, pending.attemptId);
                        onDebtClosureRecovery(null);
                      }}>
                        Остаток проверен
                      </button>
                    </div>
                  </>
                ) : checkResult && <p>Счёт недоступен в расчёте. Проверьте его в журнале счетов.</p>}
              </div>
            )}
            {invoices.some(invoice => !invoice.ownershipConfirmed) && (
              <p className="text-sm text-amber-900">Есть счета, у которых нужно сверить привязку платежей.</p>
            )}
            {check?.hasStandalonePayments && (
              <p className="text-sm text-amber-900">Есть оплаты, которые не вошли в расчёт по счетам договора. Сверьте их перед расчётом доплаты или возврата.</p>
            )}
            {check?.requiresSettlementReconciliation && (
              <p className="text-sm text-amber-900">По счетам этого договора уже оформлялся возврат или перенос оплаты в аванс. Сверьте проведённые операции и укажите оставшиеся суммы в финансовых условиях.</p>
            )}
            {check?.hasStandaloneOutstanding && (
              <p className="text-sm text-amber-900">Есть остатки по платежам, которые не вошли в расчёт по счетам договора. Сверьте их привязку и укажите в финансовых условиях, какие суммы остаются к оплате.</p>
            )}
            {check?.hasRestrictedStandalonePayments && (
              <p className="text-sm text-amber-900">Часть платежей вне расчёта скрыта по правам доступа. Для полной сверки обратитесь к сотруднику, у которого есть доступ к этим платежам.</p>
            )}
            {standalonePayments.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full whitespace-nowrap text-right text-sm">
                  <caption className="px-3 pt-2 text-left font-semibold">Платежи вне расчёта по счетам договора</caption>
                  <thead className="text-slate-600"><tr>
                    <th scope="col" className="px-3 py-2 text-left">Платёж</th>
                    <th scope="col" className="px-3 py-2">Срок</th>
                    <th scope="col" className="px-3 py-2">Оплачено</th>
                    <th scope="col" className="px-3 py-2">Последняя оплата</th>
                    <th scope="col" className="px-3 py-2">Остаток по платежу</th>
                  </tr></thead>
                  <tbody>{standalonePayments.map(payment => (
                    <tr key={payment.id} className="border-t border-slate-100">
                      <th scope="row" className="px-3 py-2 text-left font-normal">
                        <a href={`/payments/${payment.id}?ppTab=${payment.direction === 'Expense' ? 'paymentsExpense' : 'paymentsIncome'}`}
                          onClick={markReviewDocumentOpened}
                          target="_blank" rel="noopener noreferrer" className={documentLinkClass}>
                          {payment.reference || `№ ${payment.id}`}
                        </a>
                        <span className="block text-xs text-slate-600">{payment.direction === 'Expense' ? 'Расходный' : 'Доходный'}</span>
                        {payment.requiresInvoiceLinkReview && <span className="block text-xs text-amber-900">Проверьте связь со счётом</span>}
                        {payment.referencedInvoice && (
                          <a href={invoiceHref(payment.referencedInvoice)} onClick={markReviewDocumentOpened} target="_blank" rel="noopener noreferrer"
                            className={`block text-xs ${documentLinkClass}`}>Открыть указанный счёт для сверки</a>
                        )}
                      </th>
                      <td className="px-3 py-2">{toRuDate(payment.dueDate)}</td>
                      <td className="px-3 py-2">{money(payment.paid)}</td>
                      <td className="px-3 py-2">{payment.lastPaidDate ? toRuDate(payment.lastPaidDate) : '—'}</td>
                      <td className="px-3 py-2">{money(payment.outstanding)}</td>
                    </tr>
                  ))}</tbody>
                </table>
                {hasPaymentsToReview && (
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-slate-200 px-3 py-2 text-sm text-amber-900">
                    <p>У отмеченных платежей проверьте связь со счётом перед тем, как учитывать их отдельно.</p>
                    <button type="button" className="font-medium underline" onClick={reviewCurrentCheck}>Перепроверить после сверки</button>
                  </div>
                )}
              </div>
            )}
            {!canCalculate && agreedAmount.trim() && check && (
              <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
                <p>По обновлённым данным автоматический расчёт недоступен. Сверьте оплаты и заполните финансовые условия вручную.</p>
                <button type="button" className="font-semibold underline" onClick={() => {
                  setPreviousAgreedAmount(agreedAmount.trim());
                  setAgreedAmount('');
                  setOffsetAmount('');
                  setOverpaymentMode('refund');
                  setSettlementBeforeRefresh(null);
                  setSubmitError('');
                }}>Перейти к ручному расчёту</button>
              </div>
            )}
            {previousAgreedAmount && <p className="text-sm text-slate-600">Ранее введённая итоговая сумма: {previousAgreedAmount} ₽. Укажите проверенные суммы в финансовых условиях.</p>}
            <label className="grid gap-1 text-sm">{requiresFinancialTerms ? 'Финансовые условия' : 'Финансовые условия (необязательно)'}
              <textarea required={requiresFinancialTerms} maxLength={2000} rows={2} value={financialTerms}
                onChange={event => setFinancialTerms(event.target.value)} className={inputClass} />
            </label>
            {manualReviewChanged && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <p role="status">Счета или платежи изменились. Сверьте обновлённые данные и проверьте введённые финансовые условия.</p>
                {manualReviewRows.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left tabular-nums">
                      <caption className="pb-1 text-left font-semibold">
                        {showChangedDueDate || showChangedPaidDate ? 'Изменения при сверке' : 'Изменения сумм при сверке'}
                      </caption>
                      <thead><tr>
                        <th scope="col" className="p-1">Документ</th>
                        <th scope="col" className="p-1">Оплачено до и после</th>
                        <th scope="col" className="p-1">Остаток до и после</th>
                        {showClosedDebt && <th scope="col" className="p-1">Закрыто долга до и после</th>}
                        {showChangedDueDate && <th scope="col" className="p-1">Срок до и после</th>}
                        {showChangedPaidDate && <th scope="col" className="p-1">Дата последней оплаты до и после</th>}
                      </tr></thead>
                      <tbody>{manualReviewRows.map(({ key, label, before, after, isInvoice }) => (
                        <tr key={key} className="border-t border-amber-200">
                          <th scope="row" className="p-1 font-medium">{label}
                            {!before && <span className="block text-xs font-normal">Появился в сверке</span>}
                          </th>
                          <td className="p-1">{before ? money(before.paid) : '—'} → {money(after.paid)}</td>
                          <td className="p-1">{before ? money(before.outstanding) : '—'} → {money(after.outstanding)}</td>
                          {showClosedDebt && <td className="p-1">{isInvoice
                            ? `${before ? money(before.cancelledOutstanding ?? 0) : '—'} → ${money(after.cancelledOutstanding ?? 0)}`
                            : '—'}</td>}
                          {showChangedDueDate && <td className="p-1">{isInvoice ? '—'
                            : `${toRuDate(before?.dueDate) || '—'} → ${toRuDate(after.dueDate) || '—'}`}</td>}
                          {showChangedPaidDate && <td className="p-1">{isInvoice ? '—'
                            : `${toRuDate(before?.lastPaidDate) || '—'} → ${toRuDate(after.lastPaidDate) || '—'}`}</td>}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
                {unseenReviewRows > 0 && <p>Документов, которые больше не видны в сверке: {unseenReviewRows}.</p>}
                {scheduleReview}
                <button type="button" className="font-medium underline" onClick={confirmFinancialReview}>Подтвердить сверку</button>
              </div>
            )}
            <p className="text-sm text-slate-600">Финансовые условия сохраняются в договоре. Возврат и зачёт оформляются отдельно.</p>
          </fieldset>
          {submitError && <p role="alert" className="text-sm text-red-700">{submitError}</p>}
          {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
          {(hasPendingDebtClosure || compensationNotice) && (
            <div id={settlementNoticeId} className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
              {hasPendingDebtClosure && <p>
                При оформлении расторжения {moneyFromCents(debtToCancel)} будут указаны в соглашении как долг к отмене.
                Пока остаток не закрыт отдельной операцией, по счетам числится {moneyFromCents(outstandingCents)}.
              </p>}
              {compensationNotice && <p>Суммы попадут в соглашение. {compensationNotice}</p>}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={close} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">Отмена</button>
            {closedStatus ? (
              <button type="button" disabled={busy} onClick={() => void openClosedContract()}
                className="rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {busy ? 'Открываем договор…' : closedStatus === 'Terminated' ? 'Открыть сохранённое соглашение' : 'Обновить карточку договора'}
              </button>
            ) : (
              <button type="submit" aria-describedby={hasPendingDebtClosure || compensationNotice ? settlementNoticeId : undefined}
                disabled={busy || !check || settlementNeedsReview || invalidAgreedAmount || invalidOffset || cancellationInvoiceId !== null || !!unconfirmedCancellation} className="rounded-lg bg-orange-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {busy && cancellationInvoiceId === null ? 'Оформляем расторжение…' : 'Оформить расторжение'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
