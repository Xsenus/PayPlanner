import type { Act, ClientBalanceTransaction, ClientReconciliationLateReceipt, Invoice, Payment } from "../../types";
import { toDateInputValue, toRuDate } from "../../utils/dateUtils";
import { toTimeZoneDateKey } from "../../utils/timeZoneDate";

type ReconciliationSourceKind = "invoice" | "act" | "payment" | "balance" | "accrualReconciliation" | "reversal"
  | "bankReceipt" | "bankRefund" | "offsetPayment";

export type ReconciliationRow = {
  index: number;
  date: string;
  documentNumber: string;
  documentType: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
  note: string;
  sourceKind: ReconciliationSourceKind;
  sourceId: number;
  accountedInInvoice?: boolean;
};

export type BuildReconciliationRowsOptions = {
  invoices: Invoice[];
  payments: Payment[];
  acts: Act[];
  periodFrom: string;
  periodTo: string;
  caseId: string;
  contractId: string;
  includeInvoices: boolean;
  includeActs: boolean;
  includePayments: boolean;
  includeAdvances?: boolean;
  balanceTransactions?: ClientBalanceTransaction[];
  lateReceipts?: ClientReconciliationLateReceipt[];
  sellerCompanyId?: number | null;
  includeUnassignedCompany?: boolean;
  timeZoneId?: string | null;
};

export type ReconciliationTotals = { openingBalance: number; debit: number; credit: number; balance: number };

const SOURCE_ORDER: Record<ReconciliationSourceKind, number> = {
  invoice: 1,
  act: 2,
  payment: 3,
  balance: 4,
  accrualReconciliation: 5,
  reversal: 6,
  bankReceipt: 7,
  bankRefund: 8,
  offsetPayment: 9,
};

const BALANCE_TRANSACTION_LABELS: Record<ClientBalanceTransaction["type"], string> = {
  Overpayment: "Переплата",
  CreditApplied: "Зачет аванса",
  ManualAdjustment: "Корректировка баланса",
  Refund: "Возврат",
  AdvanceFromCancelledInvoice: "Аванс по аннулированному счету",
  LateReceiptCredit: "Поступление после сторно",
  TerminationCredit: "Переплата при расторжении",
  UnallocatedAdvance: "Нераспределенный аванс",
};

const ZONED_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:?\d{2})$/i;

function normalizeDate(value: string | Date | null | undefined, timeZoneId?: string | null) {
  if (value instanceof Date) {
    return toTimeZoneDateKey(value, timeZoneId) || toDateInputValue(value);
  }

  if (typeof value === "string" && ZONED_DATE_TIME_RE.test(value)) {
    return toTimeZoneDateKey(value, timeZoneId) || toDateInputValue(value);
  }

  return toDateInputValue(value);
}

const isThroughPeriodEnd = (date: string, to: string) => Boolean(date && (!to || date <= to));

function selectedNumber(value: string) {
  if (value === "all") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function compactText(parts: Array<string | null | undefined>) {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

function getInvoiceCaseIds(invoice: Invoice) {
  const ids = new Set<number>();
  if (invoice.clientCaseId) ids.add(invoice.clientCaseId);
  invoice.clientCaseIds?.forEach((id) => ids.add(id));
  invoice.clientCases?.forEach((item) => ids.add(item.id));
  return ids;
}

function invoiceMatchesCase(invoice: Invoice, caseId: number | null) {
  if (!caseId) return true;
  return getInvoiceCaseIds(invoice).has(caseId);
}

function paymentMatchesCase(
  payment: Payment,
  caseId: number | null,
  invoiceByEntityId: Map<number, Invoice>,
) {
  if (!caseId) return true;
  if (payment.clientCaseId === caseId || payment.clientCase?.id === caseId) {
    return true;
  }
  const invoice = payment.invoiceId ? invoiceByEntityId.get(payment.invoiceId) : null;
  return invoice ? invoiceMatchesCase(invoice, caseId) : false;
}

function matchesContract(contractId: number | null | undefined, selectedId: number | null) {
  return !selectedId || contractId === selectedId;
}

function matchingKnownInvoiceParties(
  document: Pick<Invoice, "clientId" | "legalEntityId" | "sellerCompanyId" | "sellerBranchId">,
  invoice: Invoice,
) {
  const keys = ["clientId", "legalEntityId", "sellerCompanyId", "sellerBranchId"] as const;
  return keys.every(key => document[key] == null || invoice[key] == null || document[key] === invoice[key]);
}

function isCancelledWorkflow(status: string | null | undefined) {
  return status === "Cancelled" || status === "Terminated";
}

function getPaymentActualDate(payment: Payment, timeZoneId?: string | null) {
  return normalizeDate(payment.paidDate ?? payment.lastPaymentDate ?? payment.date, timeZoneId);
}

function getPaymentActualAmount(payment: Payment) {
  const paidAmount = Number(payment.paidAmount ?? 0);
  return paidAmount > 0 ? paidAmount : Number(payment.amount ?? 0);
}

function isActualPayment(payment: Payment) {
  return (
    payment.isPaid ||
    payment.status === "Completed" ||
    Number(payment.paidAmount ?? 0) > 0
  );
}

function isPaymentBackedAdvanceTransaction(transaction: ClientBalanceTransaction) {
  return (
    transaction.type === "UnallocatedAdvance" ||
    transaction.type === "AdvanceFromCancelledInvoice"
  );
}

function isDirectTerminationOffset(transaction: ClientBalanceTransaction) {
  return transaction.type === "CreditApplied" && transaction.direction === "Debit"
    && transaction.externalKey?.startsWith("termination-credit-application:") === true;
}

function isAdvanceReviewPayment(payment: Payment) {
  return (
    payment.advanceReviewStatus === "AcceptedAsAdvance" ||
    payment.advanceReviewStatus === "RequiresDecision"
  );
}

function createInvoiceRow(invoice: Invoice, timeZoneId?: string | null): Omit<ReconciliationRow, "index" | "balance"> {
  const amount = Number(invoice.amount ?? 0);
  const isExpense = invoice.type === "Expense";
  const date = normalizeDate(invoice.date || invoice.createdAt, timeZoneId);

  return {
    date,
    documentNumber: invoice.number ? `№${invoice.number}` : `ID ${invoice.id}`,
    documentType: "Счёт",
    description: compactText([
      `Счёт ${invoice.number ? `№${invoice.number}` : `ID ${invoice.id}`}`,
      toRuDate(date),
      invoice.description,
    ]),
    debit: isExpense ? 0 : amount,
    credit: isExpense ? amount : 0,
    note: invoice.workflowStatus ? `Статус документа: ${invoice.workflowStatus}` : "",
    sourceKind: "invoice",
    sourceId: invoice.id,
  };
}

function createInvoiceAdjustmentRow(
  invoice: Invoice,
  date: string,
  amount: number,
  sourceKind: "accrualReconciliation" | "reversal",
): Omit<ReconciliationRow, "index" | "balance"> {
  const isExpense = invoice.type === "Expense";
  const documentType = sourceKind === "reversal" ? "Сторно начислений" : "Уточнение начислений";
  const documentNumber = invoice.number ? `№${invoice.number}` : `ID ${invoice.id}`;
  return {
    date, documentNumber, documentType,
    description: `${documentType} по счёту ${documentNumber}`,
    debit: isExpense ? 0 : amount,
    credit: isExpense ? amount : 0,
    note: "",
    sourceKind,
    sourceId: invoice.id,
  };
}

function createActRow(
  act: Act,
  accountedInInvoice: boolean,
  timeZoneId?: string | null,
): Omit<ReconciliationRow, "index" | "balance"> {
  const amount = Number(act.amount ?? 0);
  const isExpense = act.type === "Expense";
  const date = normalizeDate(act.date || act.createdAt, timeZoneId);

  return {
    date,
    documentNumber: act.number ? `№${act.number}` : `ID ${act.id}`,
    documentType: "Акт",
    description: compactText([
      `Акт ${act.number ? `№${act.number}` : `ID ${act.id}`}`,
      toRuDate(date),
      act.title,
      act.comment,
    ]),
    debit: accountedInInvoice || isExpense ? 0 : amount,
    credit: accountedInInvoice || !isExpense ? 0 : amount,
    note: compactText([
      accountedInInvoice ? "Сумма учтена по связанному счёту" : null,
      act.workflowStatus ? `Статус документа: ${act.workflowStatus}` : null,
    ]),
    sourceKind: "act",
    sourceId: act.id,
    accountedInInvoice,
  };
}

function createPaymentRow(payment: Payment, timeZoneId?: string | null): Omit<ReconciliationRow, "index" | "balance"> {
  const amount = getPaymentActualAmount(payment);
  const isExpense = payment.type === "Expense";
  const date = getPaymentActualDate(payment, timeZoneId);
  const isAcceptedAdvance = payment.advanceReviewStatus === "AcceptedAsAdvance";
  const needsAdvanceDecision = payment.advanceReviewStatus === "RequiresDecision";
  const documentNumber = compactText([
    payment.paymentOrderNumber ? `№${payment.paymentOrderNumber}` : null,
    payment.id ? `ID ${payment.id}` : null,
  ]);

  return {
    date,
    documentNumber: documentNumber || `ID ${payment.id}`,
    documentType: isAcceptedAdvance ? "Аванс" : "Платёж",
    description: compactText([
      isAcceptedAdvance ? "Нераспределенный аванс" : null,
      needsAdvanceDecision ? "Платеж требует разбора аванса" : null,
      payment.description,
      payment.paymentSource?.name,
      payment.account ? `Счёт ${payment.account}` : null,
    ]),
    debit: isExpense ? amount : 0,
    credit: isExpense ? 0 : amount,
    note: payment.paymentDocumentDate
      ? `Дата документа: ${toRuDate(normalizeDate(payment.paymentDocumentDate, timeZoneId))}`
      : "",
    sourceKind: "payment",
    sourceId: payment.id,
  };
}

function createBalanceTransactionRow(
  transaction: ClientBalanceTransaction,
  timeZoneId?: string | null,
): Omit<ReconciliationRow, "index" | "balance"> {
  const amount = Number(transaction.amount ?? 0);
  const date = normalizeDate(transaction.createdAt, timeZoneId);
  const label = BALANCE_TRANSACTION_LABELS[transaction.type] ?? "Операция баланса";

  return {
    date,
    documentNumber: `ID ${transaction.id}`,
    documentType: label,
    description: compactText([
      label,
      transaction.description,
      transaction.paymentId ? `Платеж ID ${transaction.paymentId}` : null,
      transaction.invoiceId ? `Счет ID ${transaction.invoiceId}` : null,
    ]),
    debit: transaction.direction === "Debit" ? amount : 0,
    credit: transaction.direction === "Credit" ? amount : 0,
    note: transaction.createdByUserName ? `Ответственный: ${transaction.createdByUserName}` : "",
    sourceKind: "balance",
    sourceId: transaction.id,
  };
}

export function buildReconciliation({
  invoices,
  payments,
  acts,
  periodFrom,
  periodTo,
  caseId,
  contractId,
  includeInvoices,
  includeActs,
  includePayments,
  includeAdvances = false,
  balanceTransactions = [],
  lateReceipts = [],
  sellerCompanyId = null,
  includeUnassignedCompany = true,
  timeZoneId,
}: BuildReconciliationRowsOptions): { rows: ReconciliationRow[]; totals: ReconciliationTotals } {
  const totals: ReconciliationTotals = { openingBalance: 0, debit: 0, credit: 0, balance: 0 };
  if (periodFrom && periodTo && periodFrom > periodTo) return { rows: [], totals };

  const selectedCaseId = selectedNumber(caseId);
  const selectedContractId = selectedNumber(contractId);
  const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const invoiceByEntityId = new Map(invoices.flatMap(invoice => invoice.invoiceEntityId != null
    ? [[invoice.invoiceEntityId, invoice] as const] : []));
  const accountingInvoices = new Map<number, Invoice>();
  const paymentById = new Map(payments.map((payment) => [payment.id, payment]));
  const matchesCompany = (companyId?: number | null) =>
    !sellerCompanyId || companyId === sellerCompanyId || companyId == null && includeUnassignedCompany;
  const paidInvoiceReceipts = new Set(payments.flatMap(payment => {
    if (payment.documentKind !== "Payment" || !payment.invoiceId || isCancelledWorkflow(payment.status) || !isActualPayment(payment)) return [];
    const invoice = invoiceByEntityId.get(payment.invoiceId);
    return matchesCompany(payment.sellerCompanyId ?? invoice?.sellerCompanyId) && (!invoice || matchingKnownInvoiceParties(payment, invoice))
      ? [`${payment.invoiceId}:${payment.type}`] : [];
  }));
  const includedPaymentIds = new Set<number>();
  const history: Array<Omit<ReconciliationRow, "index" | "balance">> = [];
  const bankBalanceIds = new Set<number>();
  const directOffsets = new Map<number, ClientBalanceTransaction[]>();
  if (includePayments) {
    balanceTransactions.forEach(transaction => {
      if (!isDirectTerminationOffset(transaction) || !transaction.paymentId || !matchesCompany(transaction.sellerCompanyId)) return;
      const related = directOffsets.get(transaction.paymentId) ?? [];
      related.push(transaction);
      directOffsets.set(transaction.paymentId, related);
    });
  }

  if (includeInvoices) {
    invoices.forEach((invoice) => {
      const reversal = invoice.accrualReversal;
      if (!reversal && (isCancelledWorkflow(invoice.status) || isCancelledWorkflow(invoice.workflowStatus))) {
        return;
      }
      const date = normalizeDate(invoice.date || invoice.createdAt, timeZoneId);
      if (!date) return;
      if (!invoiceMatchesCase(invoice, selectedCaseId)) return;
      if (!matchesContract(invoice.contractId, selectedContractId) || !matchesCompany(invoice.sellerCompanyId)) return;
      // A termination remainder collects money for a service already accrued in the original Act.
      if (invoice.terminationBasisActId != null) return;
      // The invoice remains the basis for accounting when the act falls in another period.
      accountingInvoices.set(invoice.id, invoice);
      if (isThroughPeriodEnd(date, periodTo)) history.push(createInvoiceRow(invoice, timeZoneId));
      if (reversal) {
        const effectiveDate = normalizeDate(reversal.effectiveDate, timeZoneId);
        if (!isThroughPeriodEnd(effectiveDate, periodTo)) return;
        // Date any difference in the accrued basis at the documented settlement.
        // An older cancellation may have a known amount without a reliable date.
        const basisDifference = roundMoney(reversal.adjustedAccrual - reversal.adjustment - invoice.amount);
        if (basisDifference !== 0) {
          history.push(createInvoiceAdjustmentRow(invoice, effectiveDate, basisDifference, "accrualReconciliation"));
        }
        history.push(createInvoiceAdjustmentRow(invoice, effectiveDate, reversal.adjustment, "reversal"));
      }
    });
  }

  if (includeActs) {
    acts.forEach((act) => {
      if (isCancelledWorkflow(act.status) || isCancelledWorkflow(act.workflowStatus)) {
        return;
      }
      const date = normalizeDate(act.date || act.createdAt, timeZoneId);
      if (!isThroughPeriodEnd(date, periodTo)) return;
      const linkedPayment = act.invoiceId ? paymentById.get(act.invoiceId) : undefined;
      const invoice = act.invoiceId ? invoiceById.get(act.invoiceId) ?? (linkedPayment?.invoiceId
        ? invoiceByEntityId.get(linkedPayment.invoiceId) : undefined) : undefined;
      if (selectedCaseId && (!invoice || !invoiceMatchesCase(invoice, selectedCaseId))) return;
      if (!matchesContract(act.contractId ?? invoice?.contractId, selectedContractId)
        || !matchesCompany(act.sellerCompanyId ?? invoice?.sellerCompanyId)) return;
      const accountedInInvoice = invoice !== undefined && accountingInvoices.has(invoice.id)
        && (!act.type || act.type === invoice.type)
        && matchingKnownInvoiceParties(act, invoice);
      history.push(createActRow(act, accountedInInvoice, timeZoneId));
    });
  }

  if (includePayments) {
    payments.forEach((payment) => {
      if (isCancelledWorkflow(payment.status) || !isActualPayment(payment)) {
        return;
      }
      if (payment.documentKind === "Invoice" && paidInvoiceReceipts.has(`${payment.invoiceId}:${payment.type}`)) return;
      if (!includeAdvances && isAdvanceReviewPayment(payment)) {
        return;
      }
      const date = getPaymentActualDate(payment, timeZoneId);
      if (!paymentMatchesCase(payment, selectedCaseId, invoiceByEntityId)) return;
      const invoice = payment.invoiceId ? invoiceByEntityId.get(payment.invoiceId) : undefined;
      if (!matchesContract(payment.contractId ?? invoice?.contractId, selectedContractId)
        || !matchesCompany(payment.sellerCompanyId ?? invoice?.sellerCompanyId)) return;
      const paymentRow = createPaymentRow(payment, timeZoneId);
      const offsets = directOffsets.get(payment.id) ?? [];
      const offsetAmount = roundMoney(offsets.reduce((sum, entry) => sum + entry.amount, 0));
      const coversOffsets = offsetAmount > 0 && paymentRow.credit >= offsetAmount;
      if (isThroughPeriodEnd(date, periodTo)) {
        includedPaymentIds.add(payment.id);
        if (!coversOffsets) history.push(paymentRow);
        else if (paymentRow.credit > offsetAmount) {
          history.push({ ...paymentRow, credit: roundMoney(paymentRow.credit - offsetAmount) });
        }
      }
      if (!coversOffsets) return;
      offsets.forEach(entry => {
        const transfer = createBalanceTransactionRow(entry, timeZoneId);
        if (!isThroughPeriodEnd(transfer.date, periodTo)) return;
        history.push({ ...transfer, sourceKind: "offsetPayment", documentType: "Зачёт по другому договору", debit: 0, credit: entry.amount });
        if (!selectedContractId && !selectedCaseId) {
          history.push({ ...transfer, documentType: "Зачёт между договорами" });
        }
      });
    });
  }

  lateReceipts.forEach(receipt => {
    if (!matchesCompany(receipt.sellerCompanyId) || !matchesContract(receipt.contractId, selectedContractId)) return;
    const invoice = invoiceByEntityId.get(receipt.invoiceId);
    if (selectedCaseId && receipt.caseId !== selectedCaseId && (!invoice || !invoiceMatchesCase(invoice, selectedCaseId))) return;

    const balanceCredit = receipt.balanceTransactionId != null;
    if (receipt.balanceTransactionId != null) bankBalanceIds.add(receipt.balanceTransactionId);
    if (balanceCredit ? !includeAdvances : !includePayments) return;
    const number = receipt.invoiceNumber ? `№${receipt.invoiceNumber}` : `ID ${receipt.invoiceId}`;
    if (isThroughPeriodEnd(receipt.receiptDate, periodTo)) {
      history.push({
        date: receipt.receiptDate, documentNumber: `ID ${receipt.id}`, documentType: "Поступление после сторно",
        description: `Поступление по счёту ${number}`, debit: 0, credit: receipt.amount,
        note: balanceCredit ? "Зачислено на баланс клиента" : "По банковской выписке", sourceKind: "bankReceipt", sourceId: receipt.id,
      });
    }
    if (receipt.refundId != null && receipt.refundDate && isThroughPeriodEnd(receipt.refundDate, periodTo)) {
      history.push({
        date: receipt.refundDate, documentNumber: `ID ${receipt.refundId}`, documentType: "Возврат после сторно",
        description: `Возврат по счёту ${number}`, debit: receipt.amount, credit: 0,
        note: "Подтверждено выпиской", sourceKind: "bankRefund", sourceId: receipt.refundId,
      });
    }
  });

  if (includeAdvances) {
    balanceTransactions.forEach((transaction) => {
      const date = normalizeDate(transaction.createdAt, timeZoneId);
      const payment = transaction.paymentId ? paymentById.get(transaction.paymentId) : null;
      const invoice = transaction.invoiceId ? invoiceByEntityId.get(transaction.invoiceId) : null;

      // Moving a contract overpayment to the same company's client balance creates no new payment.
      if (transaction.type === "TerminationCredit" || isDirectTerminationOffset(transaction) || !isThroughPeriodEnd(date, periodTo)
        || !matchesCompany(transaction.sellerCompanyId ?? payment?.sellerCompanyId ?? invoice?.sellerCompanyId)
        || (transaction.type === "LateReceiptCredit" && bankBalanceIds.has(transaction.id))) return;
      if (selectedCaseId) {
        const caseMatched =
          (payment ? paymentMatchesCase(payment, selectedCaseId, invoiceByEntityId) : false) ||
          (invoice ? invoiceMatchesCase(invoice, selectedCaseId) : false);
        if (!caseMatched) return;
      }
      if (selectedContractId) {
        const contractMatched =
          matchesContract(payment?.contractId, selectedContractId) ||
          matchesContract(invoice?.contractId, selectedContractId);
        if (!contractMatched) return;
      }
      if (
        transaction.paymentId &&
        includedPaymentIds.has(transaction.paymentId) &&
        isPaymentBackedAdvanceTransaction(transaction)
      ) {
        return;
      }
      history.push(createBalanceTransactionRow(transaction, timeZoneId));
    });
  }

  history.sort((left, right) => left.date.localeCompare(right.date)
    || SOURCE_ORDER[left.sourceKind] - SOURCE_ORDER[right.sourceKind] || left.sourceId - right.sourceId);
  const rows: ReconciliationRow[] = [];
  for (const row of history) {
    totals.balance = roundMoney(totals.balance + row.debit - row.credit);
    if (periodFrom && row.date < periodFrom) {
      totals.openingBalance = totals.balance;
      continue;
    }
    totals.debit = roundMoney(totals.debit + row.debit);
    totals.credit = roundMoney(totals.credit + row.credit);
    rows.push({ ...row, index: rows.length + 1, balance: totals.balance });
  }
  return { rows, totals };
}
