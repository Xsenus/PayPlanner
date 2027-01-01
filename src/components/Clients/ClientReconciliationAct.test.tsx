import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClientReconciliationAct } from "./ClientReconciliationAct";
import { ClientReconciliationVersions } from "./ClientReconciliationVersions";
import { buildReconciliation } from "./clientReconciliationActUtils";
import { apiService } from "../../services/api";
import type { Act, Client, ClientBalanceTransaction, Contract, Invoice, Payment } from "../../types";

const actor = vi.hoisted(() => ({ id: 7 }));
vi.mock("../../contexts/AuthContext", () => ({
  useAuth: () => ({ user: actor.id > 0 ? { id: actor.id } : null }),
}));

function seedDraft(draft: Record<string, unknown>) {
  window.localStorage.setItem("pp.client_reconciliation_act.7.1.v2", JSON.stringify({ ownerId: 7, clientId: 1, draft }));
}

vi.mock("../../services/api", () => ({
  apiService: {
    getCasesV1: vi.fn(),
    getContracts: vi.fn(),
    getInvoices: vi.fn(),
    getPaymentsV2: vi.fn(),
    getActs: vi.fn(),
    getClientBalanceTransactions: vi.fn(),
    getReconciliationCompanyParty: vi.fn(),
    getReconciliationCompanyOptions: vi.fn(),
    getClientReconciliationLateReceipts: vi.fn(),
    getClientReconciliationVersions: vi.fn(),
    saveClientReconciliationVersion: vi.fn(),
    downloadClientReconciliationVersion: vi.fn(),
    getClientReconciliationEmailPreview: vi.fn(),
    sendClientReconciliationEmail: vi.fn(),
    getReconciliationSignatureCases: vi.fn(),
    getCaseDocuments: vi.fn(),
    recordReconciliationSignature: vi.fn(),
    downloadCaseDocument: vi.fn(),
  },
}));

const apiMock = vi.mocked(apiService);

function invoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 10,
    number: "15",
    date: "2026-01-10",
    amount: 10000,
    type: "Income",
    status: "Pending",
    isPaid: false,
    clientId: 1,
    clientCaseId: 7,
    contractId: 5,
    createdAt: "2026-01-10T08:00:00Z",
    ...overrides,
  } as Invoice;
}

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 20,
    date: "2026-01-12",
    plannedDate: "2026-01-12",
    amount: 3000,
    type: "Income",
    status: "Completed",
    description: "Оплата по счёту",
    isPaid: true,
    paidAmount: 3000,
    outstandingAmount: 0,
    hasPartialPayment: false,
    notes: "",
    systemNotes: "",
    rescheduleCount: 0,
    clientId: 1,
    clientCaseId: 7,
    contractId: 5,
    createdAt: "2026-01-12T08:00:00Z",
    ...overrides,
  } as Payment;
}

function act(overrides: Partial<Act> = {}): Act {
  return {
    id: 30,
    number: "4",
    date: "2026-01-20",
    amount: 2000,
    type: "Income",
    status: "Created",
    clientId: 1,
    contractId: 5,
    invoiceId: 10,
    createdAt: "2026-01-20T08:00:00Z",
    ...overrides,
  } as Act;
}

function balanceTransaction(
  overrides: Partial<ClientBalanceTransaction> = {},
): ClientBalanceTransaction {
  return {
    id: 40,
    clientId: 1,
    invoiceId: null,
    paymentId: null,
    amount: 3000,
    type: "UnallocatedAdvance",
    direction: "Credit",
    description: "Нераспределенный аванс по платежу",
    createdAt: "2026-01-12T08:00:00Z",
    createdByUserName: "Администратор",
    ...overrides,
  } as ClientBalanceTransaction;
}

describe("buildReconciliation", () => {
  it("keeps the original act accrual and credits later receipts on the termination remainder invoice", () => {
    const options = {
      invoices: [invoice({ id: 90, invoiceEntityId: 50, amount: 60000, terminationBasisActId: 30, date: "2026-02-05" })],
      acts: [act({ amount: 100000, invoiceId: null, status: "Signed" })],
      payments: [payment({ amount: 40000, paidAmount: 40000, paidDate: "2026-01-12" })],
      periodFrom: "2026-01-01", periodTo: "2026-02-28", caseId: "", contractId: "5",
      includeInvoices: true, includeActs: true, includePayments: true,
    };
    expect(buildReconciliation(options).totals).toEqual({ openingBalance: 0, debit: 100000, credit: 40000, balance: 60000 });
    const receipt = payment({ id: 91, invoiceId: 50, documentKind: "Payment", amount: 60000, paidAmount: 60000, paidDate: "2026-03-01" });
    const later = buildReconciliation({ ...options, payments: [...options.payments, receipt],
      periodFrom: "2026-03-01", periodTo: "2026-03-31" });
    expect(later.totals).toEqual({ openingBalance: 60000, debit: 0, credit: 60000, balance: 0 });
  });

  it.each([false, true])("counts direct termination offset once with advances set to %s", includeAdvances => {
    const options = {
      invoices: [invoice({ amount: 70000 }), invoice({ id: 11, contractId: 6, amount: 50000 })],
      payments: [payment({ amount: 100000, paidAmount: 100000 }),
        payment({ id: 21, contractId: 6, amount: 30000, paidAmount: 30000 })],
      acts: [],
      periodFrom: "2026-01-01", periodTo: "2026-01-31", caseId: "", contractId: "",
      includeInvoices: true, includeActs: true, includePayments: true, includeAdvances,
      balanceTransactions: [
        balanceTransaction({ id: 51, type: "TerminationCredit", amount: 30000 }),
        balanceTransaction({ id: 52, type: "CreditApplied", direction: "Debit", paymentId: 21, amount: 30000,
          createdAt: "2026-01-20T08:00:00Z", externalKey: "termination-credit-application:saved-process:21" }),
      ],
    };
    const all = buildReconciliation(options);
    expect(all.totals.balance).toBe(20000);
    expect(all.rows.filter(row => row.documentType === "Зачёт между договорами")).toHaveLength(1);
    const destination = buildReconciliation({ ...options, contractId: "6" });
    expect(destination.totals).toEqual({ openingBalance: 0, debit: 50000, credit: 30000, balance: 20000 });
    expect(destination.rows.find(row => row.sourceKind === "offsetPayment")?.date).toBe("2026-01-20");
    const beforeTransfer = buildReconciliation({ ...options, contractId: "6", periodTo: "2026-01-19" });
    expect(beforeTransfer.totals).toEqual({ openingBalance: 0, debit: 50000, credit: 0, balance: 50000 });
  });

  it("carries the incoming bank fact into opening balance and the later refund into turnover", () => {
    const { rows, totals } = buildReconciliation({
      invoices: [], payments: [], acts: [], periodFrom: "2026-02-01", periodTo: "2026-02-28",
      caseId: "7", contractId: "5", includeInvoices: true, includeActs: true, includePayments: true,
      sellerCompanyId: 100, includeUnassignedCompany: false,
      lateReceipts: [
        { id: 70, invoiceId: 1, invoiceNumber: "15", contractId: 5, caseId: 7, sellerCompanyId: 100,
          receiptDate: "2026-01-31", amount: 8000, refundId: 72, refundDate: "2026-02-03" },
        { id: 71, invoiceId: 2, invoiceNumber: "16", contractId: 5, caseId: 7, sellerCompanyId: 101,
          receiptDate: "2026-01-31", amount: 12000 },
      ],
    });
    expect(rows).toMatchObject([{ sourceKind: "bankRefund", sourceId: 72, date: "2026-02-03", debit: 8000, credit: 0 }]);
    expect(totals).toEqual({ openingBalance: -8000, debit: 8000, credit: 0, balance: 0 });
  });

  it("shows a credited receipt by its bank date once and excludes another company's documents", () => {
    const { rows, totals } = buildReconciliation({
      invoices: [invoice({ sellerCompanyId: 101 })],
      payments: [payment({ sellerCompanyId: 101 })],
      acts: [act({ sellerCompanyId: 101 })],
      periodFrom: "2026-02-01", periodTo: "2026-02-28", caseId: "7", contractId: "5",
      includeInvoices: true, includeActs: true, includePayments: true, includeAdvances: true,
      sellerCompanyId: 100, includeUnassignedCompany: false,
      lateReceipts: [{ id: 70, invoiceId: 10, invoiceNumber: "15", contractId: 5, caseId: 7, sellerCompanyId: 100,
        receiptDate: "2026-01-31", amount: 8000, balanceTransactionId: 20 }],
      balanceTransactions: [{ id: 20, invoiceId: 10, type: "LateReceiptCredit", direction: "Credit", amount: 8000,
        sellerCompanyId: 100, description: "Зачисление", createdAt: "2026-02-04T00:00:00Z" }],
    });
    expect(rows).toEqual([]);
    expect(totals).toEqual({ openingBalance: -8000, debit: 0, credit: 0, balance: -8000 });
  });
  it("shows partial acts without repeating the invoice amount in the balance", () => {
    const { rows } = buildReconciliation({
      invoices: [invoice()],
      acts: [
        act({ creationMode: "Partial" }),
        act({ id: 31, amount: 8000, creationMode: "Partial", date: "2026-01-25" }),
      ],
      payments: [payment()],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "7",
      contractId: "5",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    });

    expect(rows.map((row) => row.documentType)).toEqual(["Счёт", "Платёж", "Акт", "Акт"]);
    expect(rows.map((row) => row.balance)).toEqual([10000, 7000, 7000, 7000]);
    expect(rows.slice(2)).toMatchObject([
      { debit: 0, credit: 0, accountedInInvoice: true },
      { debit: 0, credit: 0, accountedInInvoice: true },
    ]);
  });

  it("keeps a standalone act with the same document number as an invoice", () => {
    const { rows } = buildReconciliation({
      invoices: [invoice()],
      acts: [act({ number: "15", invoiceNumber: "15", invoiceId: null })],
      payments: [],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: false,
    });

    expect(rows.map((row) => row.balance)).toEqual([10000, 12000]);
    expect(rows[1]).toMatchObject({ debit: 2000, accountedInInvoice: false });
  });

  it("uses the invoice month in the combined report and the act month in an acts-only report", () => {
    const options = {
      invoices: [invoice()],
      acts: [act({ date: "2026-02-03", amount: 10000 })],
      payments: [payment({ date: "2026-02-04" })],
      periodFrom: "2026-02-01",
      periodTo: "2026-02-28",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    };

    const { rows: january } = buildReconciliation({ ...options, periodFrom: "2026-01-01", periodTo: "2026-01-31" });
    const { rows: february, totals } = buildReconciliation(options);
    const { rows: bothMonths } = buildReconciliation({ ...options, periodFrom: "2026-01-01" });
    const { rows: actsOnly } = buildReconciliation({ ...options, includeInvoices: false });

    expect(january).toMatchObject([{ sourceKind: "invoice", debit: 10000, balance: 10000 }]);
    expect(february).toMatchObject([
      { sourceKind: "act", date: "2026-02-03", debit: 0, credit: 0, accountedInInvoice: true },
      { sourceKind: "payment", credit: 3000, balance: 7000 },
    ]);
    expect(totals).toEqual({ openingBalance: 10000, debit: 0, credit: 3000, balance: 7000 });
    expect(bothMonths.at(-1)?.balance).toBe(7000);
    expect(actsOnly[0]).toMatchObject({ sourceKind: "act", debit: 10000, accountedInInvoice: false });
  });

  it("keeps the separate storno date and carries the prior invoice and receipt into opening balance", () => {
    const options = {
      invoices: [invoice({
        invoiceEntityId: 900,
        amount: 100000,
        accrualReversal: { id: "posting", effectiveDate: "2026-02-05", adjustment: -60000, accruedBefore: 100000, adjustedAccrual: 40000 },
      })],
      acts: [act({ date: "2026-02-03", amount: 40000 })],
      payments: [
        payment({ id: 10, invoiceId: 900, documentKind: "Invoice", amount: 100000, paidAmount: 40000 }),
        payment({ invoiceId: 900, documentKind: "Payment", amount: 40000, paidAmount: 40000, contractId: null, clientCaseId: null }),
      ],
      periodFrom: "2026-02-01",
      periodTo: "2026-02-28",
      caseId: "7",
      contractId: "5",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    };
    const february = buildReconciliation(options);
    expect(february.rows).toMatchObject([
      { sourceKind: "act", accountedInInvoice: true, balance: 60000 },
      { sourceKind: "reversal", date: "2026-02-05", debit: -60000, credit: 0, balance: 0 },
    ]);
    expect(february.totals).toEqual({ openingBalance: 60000, debit: -60000, credit: 0, balance: 0 });
    const january = buildReconciliation({ ...options, periodFrom: "2026-01-01", periodTo: "2026-01-31" });
    expect(january.rows.map(row => row.sourceId)).toEqual([10, 20]);
    expect(january.totals).toEqual({ openingBalance: 0, debit: 100000, credit: 40000, balance: 60000 });
    const emptyPeriod = buildReconciliation({ ...options, periodFrom: "2026-01-14", periodTo: "2026-01-31" });
    expect(emptyPeriod.rows).toEqual([]);
    expect(emptyPeriod.totals).toEqual({ openingBalance: 60000, debit: 0, credit: 0, balance: 60000 });
  });

  it.each(["Income", "Expense"] as const)("explains the existing accrual difference and records only the storno in its own row for %s", (type) => {
    const { rows, totals } = buildReconciliation({
      invoices: [invoice({
        type,
        amount: 100000,
        accrualReversal: { id: "posting", effectiveDate: "2026-02-05", adjustment: -40000, accruedBefore: 90000, adjustedAccrual: 50000 },
      })],
      payments: [payment({ id: 10, documentKind: "Invoice", type, amount: 100000, paidAmount: 50000 })],
      acts: [],
      periodFrom: "2026-01-01",
      periodTo: "2026-02-28",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    });
    expect(rows.map(row => row.sourceKind)).toEqual(["invoice", "payment", "accrualReconciliation", "reversal"]);
    const accrualSide = type === "Expense" ? "credit" : "debit";
    expect(rows.map(row => row[accrualSide])).toEqual([100000, 0, -10000, -40000]);
    expect(totals).toEqual({ openingBalance: 0, debit: 50000, credit: 50000, balance: 0 });
  });

  it("keeps the balance at 63,000 when partial acts explicitly link to a receipt under the invoice", () => {
    const { rows, totals } = buildReconciliation({
      invoices: [invoice({ amount: 100000, invoiceEntityId: 900 })],
      acts: [
        act({ invoiceId: 20, amount: 80000, creationMode: "Partial" }),
        act({ id: 31, invoiceId: 10, amount: 20000, creationMode: "Partial" }),
      ],
      payments: [payment({ invoiceId: 900, documentKind: "Payment", amount: 37000, paidAmount: 37000 })],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    });
    expect(rows.filter(row => row.sourceKind === "act").map(row => row.accountedInInvoice)).toEqual([true, true]);
    expect(totals).toEqual({ openingBalance: 0, debit: 100000, credit: 37000, balance: 63000 });
  });

  it.each([
    { reason: "cancelled", linkedInvoice: invoice({ status: "Cancelled" }) },
    { reason: "excluded by contract", linkedInvoice: invoice({ contractId: 6 }) },
  ])("counts the act when its invoice is $reason", ({ linkedInvoice }) => {
    const { rows } = buildReconciliation({
      invoices: [linkedInvoice],
      acts: [act()],
      payments: [],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "5",
      includeInvoices: true,
      includeActs: true,
      includePayments: false,
    });

    expect(rows).toMatchObject([{ sourceKind: "act", debit: 2000, balance: 2000 }]);
  });

  it("shows an accepted unallocated payment as an advance without duplicating the balance transaction", () => {
    const { rows } = buildReconciliation({
      invoices: [invoice()],
      acts: [],
      payments: [
        payment({
          advanceReviewStatus: "AcceptedAsAdvance",
        }),
      ],
      balanceTransactions: [
        balanceTransaction({
          paymentId: 20,
          amount: 3000,
        }),
      ],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
      includeAdvances: true,
    });

    expect(rows.map((row) => row.documentType)).toEqual(["Счёт", "Аванс"]);
    expect(rows.map((row) => row.balance)).toEqual([10000, 7000]);
    expect(rows[1].description).toContain("Нераспределенный аванс");
  });

  it("includes accepted advance balance transactions when payments are hidden", () => {
    const { rows } = buildReconciliation({
      invoices: [invoice()],
      acts: [],
      payments: [
        payment({
          advanceReviewStatus: "AcceptedAsAdvance",
        }),
      ],
      balanceTransactions: [
        balanceTransaction({
          paymentId: 20,
          amount: 3000,
        }),
      ],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: false,
      includeAdvances: true,
    });

    expect(rows.map((row) => row.documentType)).toEqual(["Счёт", "Нераспределенный аванс"]);
    expect(rows.map((row) => row.balance)).toEqual([10000, 7000]);
  });

  it("hides advance review payments when advances are disabled", () => {
    const { rows } = buildReconciliation({
      invoices: [invoice()],
      acts: [],
      payments: [
        payment({
          advanceReviewStatus: "AcceptedAsAdvance",
        }),
      ],
      balanceTransactions: [
        balanceTransaction({
          paymentId: 20,
          amount: 3000,
        }),
      ],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
      includeAdvances: false,
    });

    expect(rows.map((row) => row.documentType)).toEqual(["Счёт"]);
    expect(rows.map((row) => row.balance)).toEqual([10000]);
  });

  it("does not include cancelled documents and unpaid planned payments", () => {
    const { rows } = buildReconciliation({
      invoices: [
        invoice(),
        invoice({
          id: 11,
          number: "16",
          status: "Cancelled",
          amount: 5000,
        }),
      ],
      acts: [],
      payments: [
        payment(),
        payment({
          id: 21,
          status: "Pending",
          isPaid: false,
          paidAmount: 0,
          amount: 4000,
        }),
      ],
      periodFrom: "2026-01-01",
      periodTo: "2026-01-31",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
    });

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.sourceId)).toEqual([10, 20]);
  });

  it("uses the profile time zone when fallback dates are UTC instants", () => {
    const { rows } = buildReconciliation({
      invoices: [
        invoice({
          date: "",
          createdAt: "2026-01-09T21:30:00Z",
        }),
      ],
      acts: [
        act({
          date: "",
          createdAt: "2026-01-09T21:30:00Z",
        }),
      ],
      payments: [
        payment({
          date: "",
          paidDate: "2026-01-09T21:30:00Z",
          paymentDocumentDate: "2026-01-09T21:30:00Z",
        }),
      ],
      periodFrom: "2026-01-10",
      periodTo: "2026-01-10",
      caseId: "all",
      contractId: "all",
      includeInvoices: true,
      includeActs: true,
      includePayments: true,
      timeZoneId: "Europe/Samara",
    });

    expect(rows.map((row) => row.date)).toEqual(["2026-01-10", "2026-01-10", "2026-01-10"]);
    expect(rows.map((row) => row.sourceKind)).toEqual(["invoice", "act", "payment"]);
    expect(rows[0].description).toContain("10.01.2026");
    expect(rows[2].note).toContain("10.01.2026");
  });
});

describe("ClientReconciliationAct", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The default period must include the 2026 invoices, payments and bank operations in this fixture.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 12));
    actor.id = 7;
    window.localStorage.clear();
    apiMock.getCasesV1.mockResolvedValue([
      {
        id: 7,
        clientId: 1,
        title: "БАНКРОТСТВО",
        status: "Open",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ]);
    apiMock.getContracts.mockResolvedValue({
      items: [
        {
          id: 5,
          number: "1-2026",
          date: "2026-01-05",
          billingMode: "Fixed",
          isOpenEnded: true,
          invoiceAmountTotal: 10000,
          actAmountTotal: 0,
          paymentAmountTotal: 0,
          clients: [],
          createdAt: "2026-01-05T00:00:00Z",
        } as Contract,
      ],
      total: 1,
      page: 1,
      pageSize: 500,
    });
    apiMock.getInvoices.mockResolvedValue({
      items: [invoice()],
      total: 1,
      page: 1,
      pageSize: 500,
    });
    apiMock.getPaymentsV2.mockResolvedValue({
      items: [payment()],
      total: 1,
      page: 1,
      pageSize: 500,
      summary: {
        income: 3000,
        expense: 0,
        balance: 3000,
        incomeCount: 1,
        expenseCount: 0,
        total: 1,
      },
    });
    apiMock.getActs.mockResolvedValue({
      items: [act()],
      total: 1,
      page: 1,
      pageSize: 500,
    });
    apiMock.getClientBalanceTransactions.mockResolvedValue([]);
    apiMock.getReconciliationCompanyOptions.mockResolvedValue([{ id: 100, shortName: "ЭлитПраво" }]);
    apiMock.getClientReconciliationLateReceipts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 200 });
    apiMock.getReconciliationCompanyParty.mockResolvedValue({
      id: 100,
      shortName: "ЭлитПраво",
      fullName: "ООО ЭлитПраво",
      inn: "1234567890",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps separate saved drafts for A → B → A on the same client, preserving ownerless v1 data", async () => {
    const oldKey = "pp.client_reconciliation_act.1.v1";
    const oldValue = JSON.stringify({ number: "Без владельца", contractId: "5" });
    window.localStorage.setItem(oldKey, oldValue);
    const form = (clientId = 1) => <ClientReconciliationAct clientId={clientId} clientName="Клиент" client={null} />;
    const editor = () => screen.getByLabelText<HTMLInputElement>("Номер акта");
    const save = (number: string) => {
      fireEvent.change(editor(), { target: { value: number } });
      fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    };
    const view = render(form());
    expect(editor().value).not.toBe("Без владельца");
    save("Акт первого");
    actor.id = 8;
    view.rerender(form());
    expect(editor().value).not.toBe("Акт первого");
    expect(editor().value).not.toBe("Без владельца");
    save("Акт второго");
    actor.id = 7;
    view.rerender(form());
    expect(editor().value).toBe("Акт первого");
    view.rerender(form(2));
    expect(editor().value).not.toBe("Акт первого");
    actor.id = 8;
    view.rerender(form());
    expect(editor().value).toBe("Акт второго");
    actor.id = 0;
    view.rerender(form());
    expect(screen.queryByLabelText("Номер акта")).toBeNull();
    actor.id = 7;
    view.rerender(form());
    expect(editor().value).toBe("Акт первого");
    await screen.findAllByText("По данным ООО ЭлитПраво");
    expect(window.localStorage.getItem(oldKey)).toBe(oldValue);
    expect(apiMock.saveClientReconciliationVersion).not.toHaveBeenCalled();
    expect(apiMock.sendClientReconciliationEmail).not.toHaveBeenCalled();
  });

  it("ignores a mismatched draft envelope and never assigns it on mount", async () => {
    const key = "pp.client_reconciliation_act.7.1.v2";
    const value = JSON.stringify({ ownerId: 8, clientId: 1, draft: { number: "Чужой номер" } });
    window.localStorage.setItem(key, value);
    render(<ClientReconciliationAct clientId={1} clientName="Клиент" client={null} />);
    await screen.findAllByText("По данным ООО ЭлитПраво");
    expect(screen.queryByDisplayValue("Чужой номер")).toBeNull();
    expect(window.localStorage.getItem(key)).toBe(value);
    expect(apiMock.saveClientReconciliationVersion).not.toHaveBeenCalled();
    expect(apiMock.sendClientReconciliationEmail).not.toHaveBeenCalled();
  });

  it("renders the reconciliation table with CRM operations", async () => {
    render(
      <ClientReconciliationAct
        clientId={1}
        clientName="ООО Ромашка"
        client={
          {
            id: 1,
            name: "ООО Ромашка",
            legalEntity: {
              id: 2,
              shortName: "ООО Ромашка",
              inn: "9876543210",
              clientsCount: 1,
            },
          } as Client
        }
      />,
    );

    await screen.findByText("Продажа (№15 от 10.01.2026)");

    expect(screen.getByTestId("client-reconciliation-act")).toBeTruthy();
    expect(screen.getByText("Акт сверки")).toBeTruthy();
    expect(screen.getByTestId("reconciliation-accounting-table")).toBeTruthy();
    expect(screen.getAllByText("По данным ООО ЭлитПраво").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/ООО Ромашка/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Сальдо начальное").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Обороты за период").length).toBeGreaterThan(0);
    expect(screen.getByText("Продажа (№15 от 10.01.2026)")).toBeTruthy();
    expect(screen.getAllByText("Оплата (от 12.01.2026)").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Акт к счёту (№4 от 20.01.2026)")).toHaveLength(2);
    expect(screen.getAllByText("7 000,00").length).toBeGreaterThan(0);
    expect(screen.getByText(/задолженность ООО Ромашка перед ООО ЭлитПраво/)).toBeTruthy();
  });

  it("loads the bank history and statement issuer for the selected company", async () => {
    apiMock.getReconciliationCompanyOptions.mockResolvedValue([
      { id: 100, shortName: "ЭлитПраво" }, { id: 101, shortName: "Вторая компания" },
    ]);
    apiMock.getReconciliationCompanyParty.mockImplementation(async (_clientId, options) => options?.companyId === 101
      ? { id: 101, shortName: "Вторая компания" } : { id: 100, shortName: "ЭлитПраво" });
    apiMock.getClientReconciliationLateReceipts.mockImplementation(async (_clientId, companyId) => {
      const items = companyId === 101 ? [
        { id: 52, invoiceId: 88, invoiceNumber: "80", contractId: 5, caseId: 7, sellerCompanyId: 101,
          receiptDate: "2026-01-17", amount: 8000, refundId: 53, refundDate: "2026-01-26" },
      ] : [];
      return { items, total: items.length, page: 1, pageSize: 200 };
    });
    render(<ClientReconciliationAct clientId={1} clientName="ООО Ромашка" client={null} />);
    const selector = await screen.findByLabelText("Компания", { selector: "select" });
    fireEvent.change(selector, { target: { value: "101" } });

    await screen.findByText("По данным Вторая компания");
    expect(await screen.findAllByText(/Возврат после сторно/)).not.toHaveLength(0);
    expect(screen.queryByText(/По данным ЭлитПраво/)).toBeNull();
    expect(apiMock.getClientReconciliationLateReceipts).toHaveBeenCalledWith(1, 101, 1, expect.any(AbortSignal));
  });

  it("saves, sends and attaches the signed copy to the same archived version", async () => {
    seedDraft({
      companyId: 100, contractId: "5", periodFrom: "2026-01-01", periodTo: "2026-02-28",
    });
    apiMock.getInvoices.mockResolvedValue({
      items: [invoice({
        sellerCompanyId: 100, invoiceEntityId: 88,
        accrualReversal: { id: "posting", effectiveDate: "2026-01-15", adjustment: -7000, accruedBefore: 10000, adjustedAccrual: 3000 },
      })], total: 1, page: 1, pageSize: 200,
    });
    apiMock.getPaymentsV2.mockResolvedValue({
      items: [payment({ sellerCompanyId: 100, invoiceId: 88 })], total: 1, page: 1, pageSize: 200,
      summary: { income: 3000, expense: 0, balance: 3000, incomeCount: 1, expenseCount: 0, total: 1 },
    });
    apiMock.getClientReconciliationLateReceipts.mockResolvedValue({
      items: [{ id: 52, invoiceId: 88, invoiceNumber: "15", contractId: 5, sellerCompanyId: 100,
        receiptDate: "2026-01-17", amount: 8000, refundId: 53, refundDate: "2026-02-03" }],
      total: 1, page: 1, pageSize: 200,
    });
    const version = {
      id: "11111111-2222-3333-4444-555555555555", contractId: 5, receiptId: 52, refundId: 53,
      periodFrom: "2026-01-01", periodTo: "2026-02-28", preparedAtUtc: "2026-02-04T12:00:00Z",
    };
    const delivery = {
      state: "Sent" as const, recipient: "client@example.test", requestedAtUtc: "2026-02-04T12:01:00Z",
    };
    const signature = {
      documentId: 42, documentVersion: 2, documentCaseId: 7, recordedAtUtc: "2026-02-10T12:00:00Z", taskId: 51,
    };
    apiMock.getClientReconciliationVersions.mockResolvedValueOnce([]).mockResolvedValue([{ ...version, emailDelivery: delivery, signature }]);
    apiMock.saveClientReconciliationVersion.mockResolvedValue(version);
    apiMock.getClientReconciliationEmailPreview.mockResolvedValue({
      recipient: delivery.recipient, periodFrom: version.periodFrom, periodTo: version.periodTo,
    });
    apiMock.sendClientReconciliationEmail.mockResolvedValue(delivery);
    apiMock.getReconciliationSignatureCases.mockResolvedValue({
      items: [{ id: 7, title: "Дело клиента", canUpload: true }], hasMore: false,
    });
    apiMock.getCaseDocuments.mockResolvedValue([{
      id: 42, clientCaseId: 7, version: 2, documentKey: "signed", documentType: "Подписанный акт сверки", status: "Получен",
      originalFileName: "signed.pdf", contentType: "application/pdf", sizeBytes: 100, uploadedAt: "2026-02-10T11:50:00Z",
    } as import("../../types").ClientCaseDocument]);
    apiMock.recordReconciliationSignature.mockResolvedValue(signature);
    const file = new Blob(["%PDF-test"], { type: "application/pdf" });
    const signedFile = new Blob(["%PDF-signed-test"], { type: "application/pdf" });
    apiMock.downloadClientReconciliationVersion.mockResolvedValue(file);
    apiMock.downloadCaseDocument.mockResolvedValue({ blob: signedFile, fileName: "signed.pdf" });
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:final-act");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const props = {
      clientId: 1, clientName: "ООО Ромашка", client: null, canViewVersions: true,
      canSaveVersion: true, canSendVersion: true, canRecordSignature: true, canReadSignature: true,
    };
    const { unmount } = render(<ClientReconciliationAct {...props} />);
    const save = await screen.findByRole("button", { name: "Сохранить итоговый PDF" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Проверил операции/ }));
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await screen.findByRole("button", { name: "Скачать PDF" });
    expect(apiMock.saveClientReconciliationVersion).toHaveBeenCalledWith(1, expect.objectContaining({
      reviewed: true, companyId: 100, contractId: 5, receiptId: 52, refundId: 53,
      rows: expect.arrayContaining([
        expect.objectContaining({ sourceKind: "bankReceipt", credit: 8000, date: "2026-01-17" }),
        expect.objectContaining({ sourceKind: "bankRefund", debit: 8000, date: "2026-02-03" }),
      ]),
    }));

    fireEvent.click(screen.getByRole("button", { name: "Отправить по email" }));
    await screen.findByRole("dialog", { name: "Отправить итоговый акт" });
    expect(screen.getByText(/будет отправлен на client@example.test/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(apiMock.sendClientReconciliationEmail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Отправить по email" }));
    await screen.findByRole("dialog", { name: "Отправить итоговый акт" });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    await screen.findByText(/Письмо принято почтовым сервером/);
    expect(apiMock.sendClientReconciliationEmail).toHaveBeenCalledWith(1, 100, 5, version.id, expect.any(String), delivery.recipient, undefined);
    expect(screen.queryByRole("button", { name: "Отправить по email" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Приложить подписанный акт" }));
    const signedCase = await screen.findByRole("option", { name: "Дело клиента" });
    fireEvent.change(signedCase.closest("select")!, { target: { value: "7" } });
    const signedDocument = await screen.findByRole("option", { name: "signed.pdf (версия 2)" });
    fireEvent.change(signedDocument.closest("select")!, { target: { value: "42" } });
    fireEvent.click(screen.getByRole("button", { name: "Приложить выбранный документ" }));
    const saveSigned = await screen.findByRole("button", { name: "Сохранить подписанный экземпляр" }) as HTMLButtonElement;
    expect(saveSigned.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /клиент подписал эту версию акта без разногласий/ }));
    fireEvent.click(saveSigned);
    await screen.findByText(/Подписанный экземпляр приложен/);
    expect(apiMock.recordReconciliationSignature).toHaveBeenCalledWith(1, 100, 5, version.id, 7, 42, 2);

    unmount();
    render(<ClientReconciliationAct {...props} canSaveVersion={false} canSendVersion={false} canRecordSignature={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Скачать PDF" }));
    await waitFor(() => expect(createObjectUrl).toHaveBeenCalledWith(file));
    expect(apiMock.downloadClientReconciliationVersion).toHaveBeenCalledWith(1, 100, 5, version.id);
    expect(screen.getByText(/Письмо принято почтовым сервером/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скачать подписанный экземпляр" }));
    await waitFor(() => expect(createObjectUrl).toHaveBeenCalledWith(signedFile));
    expect(apiMock.downloadCaseDocument).toHaveBeenCalledWith(7, 42);
    expect(screen.queryByRole("button", { name: "Сохранить итоговый PDF" })).toBeNull();
  });

  it("shows that an overdue signature is on management review and still accepts the signed copy", async () => {
    apiMock.getClientReconciliationVersions.mockResolvedValue([{
      id: "11111111-2222-3333-4444-555555555555", contractId: 5, receiptId: 52, refundId: 53,
      periodFrom: "2026-01-01", periodTo: "2026-02-28", preparedAtUtc: "2026-02-04T12:00:00Z",
      emailDelivery: { state: "Sent", recipient: "client@example.test", requestedAtUtc: "2026-02-04T12:01:00Z" },
      signature: { taskId: 51, dueAtUtc: "2026-02-11T12:00:00Z", escalatedAtUtc: "2026-02-12T12:00:00Z" },
    }]);
    render(<ClientReconciliationVersions clientId={1} companyId={100} contractId={5} canSave={false} canSend
      canRecordSignature canReadSignature statement={null} />);

    expect(await screen.findByText(/Срок подписи истёк. Задача передана на контроль/)).toBeTruthy();
    expect(screen.queryByText(/Подпись ожидается до/)).toBeNull();
    expect(screen.getByRole("button", { name: "Приложить подписанный акт" })).toBeTruthy();
  });

  it("exports the accounting reconciliation act as Excel HTML", async () => {
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:act");
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let downloadedFileName = "";
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function click(this: HTMLAnchorElement) {
        downloadedFileName = this.download;
      });

    render(
      <ClientReconciliationAct
        clientId={1}
        clientName="ООО Ромашка"
        client={
          {
            id: 1,
            name: "ООО Ромашка",
            legalEntity: {
              id: 2,
              shortName: "ООО Ромашка",
              inn: "9876543210",
              clientsCount: 1,
            },
          } as Client
        }
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText("По данным ООО ЭлитПраво").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /Excel/i }));

    expect(createObjectUrl).toHaveBeenCalled();
    const blob = createObjectUrl.mock.calls
      .map(([value]) => value)
      .find((value): value is Blob => value instanceof Blob && value.type === "application/vnd.ms-excel;charset=utf-8");
    if (!blob) {
      throw new Error("Excel export blob was not created");
    }
    expect(blob.type).toBe("application/vnd.ms-excel;charset=utf-8");
    const html = await blob.text();
    expect(html).toContain("По данным ООО ЭлитПраво");
    expect(html).toContain("Продажа (№15 от 10.01.2026)");
    expect(html).toContain("Акт к счёту (№4 от 20.01.2026)");
    expect(html).toContain("7 000,00");
    expect(downloadedFileName).toMatch(/akt-sverki-.+\.xls/);

    clickSpy.mockRestore();
    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
  });

  it("loads older invoice pages and uses the same opening balance and storno in the report and Excel", async () => {
    seedDraft({
      periodFrom: "2026-02-01",
      periodTo: "2026-02-28",
    });
    apiMock.getInvoices
      .mockResolvedValueOnce({
        items: [invoice({ id: 11, number: "16", date: "2026-03-01" })],
        total: 2, page: 1, pageSize: 1,
      })
      .mockResolvedValueOnce({
        items: [invoice({
          accrualReversal: { id: "posting", effectiveDate: "2026-02-05", adjustment: -7000, accruedBefore: 10000, adjustedAccrual: 3000 },
        })],
        total: 2, page: 2, pageSize: 1,
      });
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:reconciliation");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<ClientReconciliationAct clientId={1} clientName="ООО Ромашка" client={null} />);
    const lines = await screen.findAllByText("Сторно начислений (№15 от 05.02.2026)");
    expect(lines).toHaveLength(2);
    expect(apiMock.getInvoices).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }), expect.anything());
    const opening = screen.getAllByText("Сальдо начальное")[0].closest("tr");
    expect(opening?.cells[1].textContent?.trim()).toBe("7 000,00");
    expect(lines[0].closest("tr")?.cells[2].textContent?.trim()).toBe("-7 000,00");
    expect(screen.getByText(/задолженности нет/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Excel/i }));
    const blob = createObjectUrl.mock.calls.map(([value]) => value).find(
      (value): value is Blob => value instanceof Blob && value.type === "application/vnd.ms-excel;charset=utf-8",
    );
    if (!blob) throw new Error("Excel export blob was not created");
    const exported = new DOMParser().parseFromString(await blob.text(), "text/html");
    const exportedRows = [...exported.querySelectorAll("tr")];
    expect(exportedRows.find(row => row.cells[0]?.textContent === "Сальдо начальное")?.cells[1].textContent).toBe("7 000,00");
    expect(exportedRows.find(row => row.cells[1]?.textContent?.includes("Сторно начислений"))?.cells[2].textContent).toBe("-7 000,00");
    expect(exported.body.textContent).toContain("задолженности нет");

    const writePrint = vi.fn();
    const print = vi.fn();
    vi.spyOn(window, "open").mockReturnValue({
      document: { open: vi.fn(), write: writePrint, close: vi.fn() },
      focus: vi.fn(),
      print,
    } as unknown as Window);
    fireEvent.click(screen.getByRole("button", { name: /PDF/i }));
    const printed = new DOMParser().parseFromString(String(writePrint.mock.calls[0]?.[0]), "text/html");
    const printedRows = [...printed.querySelectorAll("tr")];
    expect(printedRows.find(row => row.cells[0]?.textContent === "Сальдо начальное")?.cells[1].textContent).toBe("7 000,00");
    expect(printedRows.find(row => row.cells[1]?.textContent?.includes("Сторно начислений"))?.cells[2].textContent).toBe("-7 000,00");
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
  });

  it("blocks export if pagination returns the same operation twice", async () => {
    apiMock.getInvoices
      .mockResolvedValueOnce({ items: [invoice()], total: 2, page: 1, pageSize: 1 })
      .mockResolvedValueOnce({ items: [invoice()], total: 2, page: 2, pageSize: 1 });

    render(<ClientReconciliationAct clientId={1} clientName="ООО Ромашка" client={null} />);
    expect(await screen.findByText(/список операций изменился во время загрузки/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Excel/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /PDF/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("toggles advance rows in the reconciliation act and exports them when enabled", async () => {
    apiMock.getPaymentsV2.mockResolvedValueOnce({
      items: [
        payment({
          advanceReviewStatus: "AcceptedAsAdvance",
          description: "Аванс клиента без счета",
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 500,
      summary: {
        income: 3000,
        expense: 0,
        balance: 3000,
        incomeCount: 1,
        expenseCount: 0,
        total: 1,
      },
    });
    apiMock.getClientBalanceTransactions.mockResolvedValueOnce([
      balanceTransaction({
        paymentId: 20,
        amount: 3000,
        description: "Аванс клиента без счета",
      }),
    ]);

    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:advance-act");
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(
      <ClientReconciliationAct
        clientId={1}
        clientName="ООО Ромашка"
        client={
          {
            id: 1,
            name: "ООО Ромашка",
            legalEntity: {
              id: 2,
              shortName: "ООО Ромашка",
              inn: "9876543210",
              clientsCount: 1,
            },
          } as Client
        }
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Аванс (от 12.01.2026)").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByLabelText("Авансы и корректировки"));

    await waitFor(() => {
      expect(screen.queryByText("Аванс (от 12.01.2026)")).toBeNull();
    });

    fireEvent.click(screen.getByLabelText("Авансы и корректировки"));
    await waitFor(() => {
      expect(screen.getAllByText("Аванс (от 12.01.2026)").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /Excel/i }));

    const blob = createObjectUrl.mock.calls
      .map(([value]) => value)
      .find((value): value is Blob => value instanceof Blob);
    if (!blob) {
      throw new Error("Excel export blob was not created");
    }
    const html = await blob.text();
    expect(html).toContain("Аванс (от 12.01.2026)");

    clickSpy.mockRestore();
    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
  });

  it("prints the reconciliation act with the fixed PDF layout", async () => {
    apiMock.getInvoices.mockResolvedValueOnce({
      items: [invoice({ amount: 10000 })],
      total: 1,
      page: 1,
      pageSize: 500,
    });
    apiMock.getPaymentsV2.mockResolvedValueOnce({
      items: [payment({ amount: 10000, paidAmount: 10000 })],
      total: 1,
      page: 1,
      pageSize: 500,
      summary: {
        income: 10000,
        expense: 0,
        balance: 10000,
        incomeCount: 1,
        expenseCount: 0,
        total: 1,
      },
    });

    render(
      <ClientReconciliationAct
        clientId={1}
        clientName="Петров Петр Петрович"
        client={
          {
            id: 1,
            name: "Петров Петр Петрович",
            legalEntity: {
              id: 2,
              shortName: "Петров Петр Петрович",
              inn: "9876543210",
              clientsCount: 1,
            },
          } as Client
        }
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText("По данным ООО ЭлитПраво").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: /PDF/i }));

    const printWindow = vi.mocked(window.open).mock.results.at(-1)?.value as Window;
    const writtenHtml = vi.mocked(printWindow.document.write).mock.calls[0][0] as string;
    expect(writtenHtml).toContain("@page { size: A4 landscape; margin: 0; }");
    expect(writtenHtml).toContain("width: 265mm");
    expect(writtenHtml).toContain("По данным ООО ЭлитПраво, руб.");
    expect(writtenHtml).toContain("Продажа (№15 от 10.01.2026)");
    expect(writtenHtml).toContain("Акт к счёту (№4 от 20.01.2026)");
    expect(writtenHtml).toContain("10 000,00");
    expect(writtenHtml).toContain("<strong>на ");
    expect(writtenHtml).toContain("задолженности нет</strong>");
    expect(writtenHtml).toContain("(Петров П.П.)");
    expect(writtenHtml).toContain("(ООО ЭлитПраво)");
    expect(writtenHtml).not.toContain("(ООО Э.)");
    expect(writtenHtml).not.toContain("Покупка (№15 от 10.01.2026)");
  });
});
