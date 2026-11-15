import type { ActStatus, InstallmentPlanInput, InvoiceWorkflowStatus, PaymentKind, PaymentStatus } from '../types';

export const INVOICE_EDITOR_STORAGE_KEY = 'pp.invoice-editor-draft';

const PAYMENT_KINDS: readonly PaymentKind[] = ['Income', 'Expense'];
const PAYMENT_STATUSES: readonly PaymentStatus[] = ['Pending', 'Overdue', 'Completed', 'Processing', 'Cancelled'];
const INVOICE_WORKFLOW_STATUSES: readonly InvoiceWorkflowStatus[] = [
  'Draft',
  'NotSigned',
  'RequiresClientSignature',
  'OnApproval',
  'Approved',
  'ApprovalRejected',
  'NeedsCorrection',
  'OnSigning',
  'SignedByClient',
  'Paid',
  'PartiallyPaid',
  'Overdue',
  'Cancelled',
];
const ACT_STATUSES: readonly ActStatus[] = ['Created', 'Transferred', 'Signed', 'Terminated'];

export interface InvoiceEditorFormDraft {
  number: string;
  date: string;
  dueDate: string;
  amount: string;
  type: PaymentKind;
  status: PaymentStatus;
  workflowStatus: InvoiceWorkflowStatus;
  clientId: string;
  legalEntityId: string;
  expenseClientId: string;
  expenseLegalEntityId: string;
  contractId: string;
  clientCaseReference: string;
  description: string;
  isNotForAccounting: boolean;
  actReference: string;
  paidDate: string;
  responsibleIds: string[];
}

export interface InvoiceEditorLineItemDraft {
  id: string;
  name: string;
  quantity: string;
  unit: string;
  price: string;
  vatRate?: string;
  serviceCategoryId: string;
  serviceId: string;
}

export interface InvoiceEditorActDraft {
  id: number;
  number: string;
  title?: string | null;
  date: string;
  amount: number;
  invoiceNumber?: string | null;
  clientId?: number | null;
  clientName?: string | null;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  status: ActStatus;
}

export type InvoiceTaskReview = { taskIds: number[]; clientId: number | null; legalEntityId: number | null };

export function invoiceTaskReview(draft: InvoiceEditorDraftState | null): InvoiceTaskReview | null {
  if (draft?.mode !== 'create' || !draft.billingTaskIds?.length) return null;
  const taskIds = [...new Set(draft.billingTaskIds)];
  if (taskIds.some(id => !Number.isSafeInteger(id) || id <= 0)) return null;
  const clientId = Number(draft.form.clientId);
  const legalEntityId = Number(draft.form.legalEntityId);
  if (!Number.isSafeInteger(clientId) || !Number.isSafeInteger(legalEntityId) || clientId < 0 || legalEntityId < 0
    || Boolean(clientId) === Boolean(legalEntityId)) return null;
  return { taskIds, clientId: clientId || null, legalEntityId: legalEntityId || null };
}

export interface InvoiceEditorDraftState {
  createRequestId?: string;
  sellerSelection?: { companyId: number | null; branchId: number | null };
  invoiceId?: number | null;
  mode: 'create' | 'edit';
  presentation: 'modal' | 'page';
  pageViewMode: boolean;
  form: InvoiceEditorFormDraft;
  lineItems: InvoiceEditorLineItemDraft[];
  selectedActs: InvoiceEditorActDraft[];
  selectedClientCaseIds: number[];
  billingTaskIds?: number[];
  expectedBillingTaskUpdatedAtById?: Record<number, string | null>;
  installmentPlan?: InstallmentPlanInput | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function readBoolean(value: unknown): boolean {
  return value === true;
}

function readNumberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
    : [];
}

function readInstallmentPlan(value: unknown): InstallmentPlanInput | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.items)) return null;

  return {
    total: typeof value.total === 'number' && Number.isFinite(value.total) ? value.total : 0,
    downPayment: typeof value.downPayment === 'number' && Number.isFinite(value.downPayment) ? value.downPayment : 0,
    annualRate: typeof value.annualRate === 'number' && Number.isFinite(value.annualRate) ? value.annualRate : 0,
    months: typeof value.months === 'number' && Number.isFinite(value.months) ? value.months : 1,
    startDate: readString(value.startDate),
    roundingMode:
      value.roundingMode === 'down' || value.roundingMode === 'up' || value.roundingMode === 'none'
        ? value.roundingMode
        : 'none',
    roundingStep: typeof value.roundingStep === 'number' && Number.isFinite(value.roundingStep) ? value.roundingStep : null,
    toPay: typeof value.toPay === 'number' && Number.isFinite(value.toPay) ? value.toPay : 0,
    overpay: typeof value.overpay === 'number' && Number.isFinite(value.overpay) ? value.overpay : 0,
    loanAmount: typeof value.loanAmount === 'number' && Number.isFinite(value.loanAmount) ? value.loanAmount : null,
    baseMonthlyPayment:
      typeof value.baseMonthlyPayment === 'number' && Number.isFinite(value.baseMonthlyPayment)
        ? value.baseMonthlyPayment
        : null,
    roundedMonthlyPayment:
      typeof value.roundedMonthlyPayment === 'number' && Number.isFinite(value.roundedMonthlyPayment)
        ? value.roundedMonthlyPayment
        : null,
    items: value.items
      .filter(isRecord)
      .map((item, index) => ({
        sequence:
          typeof item.sequence === 'number' && Number.isFinite(item.sequence)
            ? item.sequence
            : index + 1,
        date: readString(item.date),
        principal: typeof item.principal === 'number' && Number.isFinite(item.principal) ? item.principal : 0,
        interest: typeof item.interest === 'number' && Number.isFinite(item.interest) ? item.interest : 0,
        payment: typeof item.payment === 'number' && Number.isFinite(item.payment) ? item.payment : 0,
        balance: typeof item.balance === 'number' && Number.isFinite(item.balance) ? item.balance : 0,
      })),
  };
}

function normalizeInvoiceEditorDraft(raw: unknown): InvoiceEditorDraftState | null {
  if (!isRecord(raw)) return null;

  const mode = raw.mode === 'create' || raw.mode === 'edit' ? raw.mode : null;
  if (!mode) return null;

  const presentation = raw.presentation === 'page' ? 'page' : 'modal';
  const form = isRecord(raw.form) ? raw.form : null;
  if (!form) return null;

  const type = PAYMENT_KINDS.includes(form.type as PaymentKind) ? (form.type as PaymentKind) : 'Income';
  const status = PAYMENT_STATUSES.includes(form.status as PaymentStatus) ? (form.status as PaymentStatus) : 'Pending';
  const workflowStatus = INVOICE_WORKFLOW_STATUSES.includes(form.workflowStatus as InvoiceWorkflowStatus)
    ? (form.workflowStatus as InvoiceWorkflowStatus)
    : 'Draft';

  const lineItems = Array.isArray(raw.lineItems)
    ? raw.lineItems
        .filter(isRecord)
        .map((item, index): InvoiceEditorLineItemDraft => ({
          id: readString(item.id) || `draft-line-${index}`,
          name: readString(item.name),
          quantity: readString(item.quantity),
          unit: readString(item.unit),
          price: readString(item.price),
          vatRate: readString(item.vatRate),
          serviceCategoryId: readString(item.serviceCategoryId),
          serviceId: readString(item.serviceId),
        }))
    : [];

  const selectedActs = Array.isArray(raw.selectedActs)
    ? raw.selectedActs
        .filter(isRecord)
        .map((item): InvoiceEditorActDraft | null => {
          const id = typeof item.id === 'number' && Number.isFinite(item.id) ? item.id : 0;
          if (id <= 0) return null;

          return {
            id,
            number: readString(item.number),
            title: typeof item.title === 'string' ? item.title : null,
            date: readString(item.date),
            amount: typeof item.amount === 'number' && Number.isFinite(item.amount) ? item.amount : 0,
            invoiceNumber: typeof item.invoiceNumber === 'string' ? item.invoiceNumber : null,
            clientId: typeof item.clientId === 'number' && Number.isFinite(item.clientId) ? item.clientId : null,
            clientName: typeof item.clientName === 'string' ? item.clientName : null,
            legalEntityId: typeof item.legalEntityId === 'number' && Number.isFinite(item.legalEntityId) ? item.legalEntityId : null,
            legalEntityName: typeof item.legalEntityName === 'string' ? item.legalEntityName : null,
            status: ACT_STATUSES.includes(item.status as ActStatus) ? (item.status as ActStatus) : 'Created',
          };
        })
        .filter((item): item is InvoiceEditorActDraft => item !== null)
    : [];

  return {
    sellerSelection: isRecord(raw.sellerSelection) ? {
      companyId: typeof raw.sellerSelection.companyId === 'number' && Number.isSafeInteger(raw.sellerSelection.companyId) && raw.sellerSelection.companyId > 0
        ? raw.sellerSelection.companyId : null,
      branchId: typeof raw.sellerSelection.companyId === 'number' && Number.isSafeInteger(raw.sellerSelection.companyId) && raw.sellerSelection.companyId > 0
        && typeof raw.sellerSelection.branchId === 'number' && Number.isSafeInteger(raw.sellerSelection.branchId) && raw.sellerSelection.branchId > 0
        ? raw.sellerSelection.branchId : null,
    } : undefined,
    invoiceId: typeof raw.invoiceId === 'number' && Number.isFinite(raw.invoiceId) ? raw.invoiceId : null,
    mode,
    presentation,
    createRequestId: mode === 'create' && typeof raw.createRequestId === 'string'
      && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.createRequestId)
      ? raw.createRequestId : undefined,
    pageViewMode: typeof raw.pageViewMode === 'boolean' ? raw.pageViewMode : true,
    form: {
      number: readString(form.number),
      date: readString(form.date),
      dueDate: readString(form.dueDate),
      amount: readString(form.amount),
      type,
      status,
      workflowStatus,
      clientId: readString(form.clientId),
      legalEntityId: readString(form.legalEntityId),
      expenseClientId: readString(form.expenseClientId),
      expenseLegalEntityId: readString(form.expenseLegalEntityId),
      contractId: readString(form.contractId),
      clientCaseReference: readString(form.clientCaseReference),
      description: readString(form.description),
      isNotForAccounting: readBoolean(form.isNotForAccounting),
      actReference: readString(form.actReference),
      paidDate: readString(form.paidDate),
      responsibleIds: readStringArray(form.responsibleIds),
    },
    lineItems,
    selectedActs,
    selectedClientCaseIds: readNumberArray(raw.selectedClientCaseIds),
    billingTaskIds: readNumberArray(raw.billingTaskIds),
    expectedBillingTaskUpdatedAtById: raw.expectedBillingTaskUpdatedAtById === undefined ? undefined : Object.fromEntries(
      Object.entries(isRecord(raw.expectedBillingTaskUpdatedAtById) ? raw.expectedBillingTaskUpdatedAtById : {})
        .filter((entry): entry is [string, string | null] => /^[1-9]\d*$/.test(entry[0])
          && Number.isSafeInteger(Number(entry[0])) && (typeof entry[1] === 'string' || entry[1] === null)),
    ),
    installmentPlan: readInstallmentPlan(raw.installmentPlan),
  };
}

export function storeInvoiceEditorDraft(draft: InvoiceEditorDraftState) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(INVOICE_EDITOR_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    /* ignore storage errors */
  }
}

export function peekInvoiceEditorDraft(): InvoiceEditorDraftState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(INVOICE_EDITOR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = normalizeInvoiceEditorDraft(JSON.parse(raw));
    if (!parsed) {
      clearInvoiceEditorDraft();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearInvoiceEditorDraft() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(INVOICE_EDITOR_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
}
