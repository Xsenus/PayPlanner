import { actTitleError, suggestedActTitle } from '../../utils/actTitle';
import { discountedUnitPrice, hasStorableLineItemPrecision, lineItemPrecisionError, roundedLineTotal } from '../../utils/lineItemMoney';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemDateInput } from '../ui/SystemDateInput';
import { DocumentSellerPicker } from '../Documents/DocumentSellerPicker';
import { DocumentImagePrintDialog } from '../Documents/DocumentImagePrintDialog';
import type { DocumentImagePrintOptions } from '../../types/documentImagePrint';
import { VatRateSelect } from '../Documents/VatRateSelect';
import { SystemSelect } from '../ui/SystemSelect';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ban, Check, ChevronDown, Copy, Download, FileText, Link2, List, Loader2, Pencil, Plus, Printer, Send, Trash2, UploadCloud, UserRoundSearch, X } from 'lucide-react';
import type {
  Act,
  ActInput,
  ActStatus,
  ActResponsible,
  Client,
  ClientCase,
  Contract,
  ContractClient,
  ContractInput,
  Invoice,
  InvoiceInput,
  InstallmentPlanInput,
  InvoiceLineItem,
  InvoiceWorkflowStatus,
  LegalEntitySummary,
  MoneyOperation,
  Payment,
  PaymentKind,
  PaymentStatus,
  ServiceDictionaryItem,
} from '../../types';
import { fromInputToApiDate, todayYMDInTimeZone, toDateInputValue } from '../../utils/dateUtils';
import { useTranslation } from '../../hooks/useTranslation';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentMenuLayout } from '../../hooks/useDocumentMenuLayout';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { emitUserNotificationsChanged } from '../../utils/userNotifications';
import { acknowledgeCreatedAct, actCreateSuccessMessage, type ActCreateOptions } from '../../services/actCreateAttempts';
import { useActCreateRecovery } from '../Acts/ActCreateRecovery';
import { ActNumberPreview } from '../Acts/ActNumberPreview';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import { awaitOwnedUiResult, StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useInvoiceReferenceDictionaries } from '../../hooks/useInvoiceReferenceDictionaries';
import { useInvoiceFinancialReads } from '../../hooks/useInvoiceFinancialReads';
import { useInvoiceCreationCredit } from '../../hooks/useInvoiceCreationCredit';
import { moneyBalanceCurrencyLabel } from '../../utils/moneyBalanceIdentity';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import { formatCurrencySmart } from '../../utils/formatters';
import { downloadBlob } from '../../utils/downloadBlob';
import { ClientStatusBadge } from '../Clients/ClientStatusBadge';
import type { PinInvoice } from '../../utils/pinInvoice';
import type { InvoiceEditorDraftState } from '../../utils/invoiceEditorBridge';
import { storeInvoiceEditorDraft, taskInvoiceDescription } from '../../utils/invoiceEditorBridge';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { createClientRequestId } from '../../utils/clientRequestId';
import { CaseModal } from '../Clients/CaseModal';
import { ContractModal } from '../Contracts/ContractModal';
import { InvoiceLineItemLookupDialog } from './InvoiceLineItemLookupDialog';
import { InvoiceServiceReview } from './InvoiceServiceReview';
import { InvoiceDocumentLinks } from './InvoiceDocumentLinks';
import { LookupSelect } from '../ui/LookupSelect';
import { InstallmentPlanner } from './InstallmentPlanner';
import { cloneInstallmentPlan, deriveInstallmentPlanFromPayments, installmentScheduleTotal, parseInstallmentPaymentMetadata } from '../../utils/installmentPlan';
import { getContractBillingModeLabel, getContractEffectiveAmount } from '../../utils/contracts';
import { ObjectAuditLauncher } from '../ui/ObjectAuditModal';
import { CounterpartyPickerModal, type CounterpartyKind, type CounterpartySelection } from '../ui/CounterpartyPickerModal';
import { MessengerDocumentDeliveryModal } from '../Cases/MessengerDocumentDeliveryModal';
import { ElectronicSignatureModal } from '../Documents/ElectronicSignatureModal';
import { useDocumentStatusSettings } from '../../hooks/useDocumentStatusSettings';
import { getDocumentStatusLabels } from '../../utils/documentStatusSettings';
import {
  filterRepresentativeInvoiceWhenInstallmentsExist,
  getStatusSourcePaymentsForInvoice,
  isAnnulledInvoice,
  isGeneratedInstallmentPayment,
  isInvoiceManagedPayment,
} from '../../utils/invoicePayments';
import {
  buildInvoiceAmountReconciliation,
  type InvoiceAmountReconciliation,
} from '../../utils/invoiceAmountReconciliation';
import { getAppliedClientBalanceAmount } from '../../utils/systemNotes';
import { buildInvoiceDocumentFileName } from '../../utils/invoiceDocumentFileName';

const EMPTY_RELATED_PAYMENTS: Payment[] = [];

type FormState = {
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
};

type LineItem = {
  id: string;
  taskDescription?: string;
  sourceLineId?: number | null;
  name: string;
  quantity: string;
  unit: string;
  price: string;
  vatRate?: string;
  serviceCategoryId: string;
  serviceId: string;
};

type DraftActForm = {
  number: string;
  title: string;
  date: string;
  amount: string;
  comment: string;
};

const DEFAULT_INVOICE_WORKFLOW_STATUS_LABELS: Record<InvoiceWorkflowStatus, string> = {
  Draft: 'Черновик',
  NotSigned: 'Не подписан',
  RequiresClientSignature: 'Требуется подпись клиента',
  OnApproval: 'На согласовании',
  Approved: 'Согласован',
  ApprovalRejected: 'Отказ в согласовании',
  NeedsCorrection: 'Требует исправления',
  OnSigning: 'На подписании',
  SignedByClient: 'Подписан клиентом',
  Paid: 'Оплачен',
  PartiallyPaid: 'Частично оплачен',
  Overdue: 'Просрочен',
  Cancelled: 'Аннулирован',
};

const INVOICE_OFFER_TEMPLATE_KEY = 'invoice-offer';
const INVOICE_ORDER_TEMPLATE_KEY = 'invoice-order';

const INVOICE_WORKFLOW_STATUS_CLASSES: Record<InvoiceWorkflowStatus, string> = {
  Draft: 'bg-slate-100 text-slate-700 border border-slate-200',
  NotSigned: 'bg-slate-100 text-slate-700 border border-slate-200',
  RequiresClientSignature: 'bg-amber-100 text-amber-800 border border-amber-200',
  OnApproval: 'bg-cyan-100 text-cyan-700 border border-cyan-200',
  Approved: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  ApprovalRejected: 'bg-rose-100 text-rose-700 border border-rose-200',
  NeedsCorrection: 'bg-orange-100 text-orange-700 border border-orange-200',
  OnSigning: 'bg-violet-100 text-violet-700 border border-violet-200',
  SignedByClient: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  Paid: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  PartiallyPaid: 'bg-blue-100 text-blue-700 border border-blue-200',
  Overdue: 'bg-rose-100 text-rose-700 border border-rose-200',
  Cancelled: 'bg-rose-100 text-rose-700 border border-rose-200',
};

type InvoiceCounterpartyPickerMode = 'main' | 'expense';

type LineItemLookupState = { lineItemId: string; ownerScope: string } | null;
type InvoiceCancellationScope = 'All' | 'UnpaidInstallmentsOnly';
type InvoiceCancellationMoneyAction = 'Reject' | 'LeaveAsAdvance' | 'Refund' | 'Reallocate';
type InvoiceCancellationRefundSource = 'Bank' | 'Cash' | 'Card' | 'EMoney';
type InvoiceAmountReconciliationDecision = 'save' | 'manage' | 'cancel';

const LINE_ITEM_GRID_WITH_VAT =
  'md:grid-cols-[minmax(24rem,2.7fr)_minmax(5.5rem,0.55fr)_minmax(6.5rem,0.7fr)_minmax(8.5rem,0.85fr)_minmax(6.5rem,0.7fr)_minmax(8.5rem,0.85fr)_2.75rem]';
const LINE_ITEM_GRID_WITHOUT_VAT =
  'md:grid-cols-[minmax(24rem,2.7fr)_minmax(5.5rem,0.55fr)_minmax(6.5rem,0.7fr)_minmax(8.5rem,0.85fr)_minmax(8.5rem,0.85fr)_2.75rem]';
const movementAmountFormatter = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function initialVatColumnVisible(rows: LineItem[], storageKey: string | null): boolean {
  if (rows.some(row => row.vatRate)) return true;
  try {
    return storageKey !== null && localStorage.getItem(storageKey) === 'true';
  } catch {
    return false;
  }
}

function lineVatLabel(rate: string | undefined): string {
  if (!rate) return 'Ставка НДС не задана';
  return rate === 'none' ? 'Без НДС' : `НДС ${rate}%`;
}

function formatMoneyValue(value: string | number | null | undefined): string {
  const parsed = parseMoneyInput(value);
  if (!Number.isFinite(parsed)) return '0,00';
  const [integer, decimal] = parsed.toFixed(2).split('.');
  return `${groupThousands(integer)},${decimal}`;
}

function normalizeMoneyInput(value: string | number | null | undefined): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }

  const raw = String(value ?? '')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .replace(/[^\d.]/g, '');

  if (!raw) return '';

  const dotIndex = raw.indexOf('.');
  if (dotIndex < 0) return raw;

  return `${raw.slice(0, dotIndex + 1)}${raw.slice(dotIndex + 1).replace(/\./g, '')}`;
}

function groupThousands(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function parseMoneyInput(value: string | number | null | undefined): number {
  const normalized = normalizeMoneyInput(value);
  if (!normalized || normalized === '.') return 0;

  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hasLinePrecisionError(value: string, field: 'price' | 'quantity'): boolean {
  const normalized = normalizeMoneyInput(value);
  if (!normalized || normalized === '.') return false;
  // Number can discard a non-zero digit at the end of a long decimal.
  const fraction = normalized.split('.')[1] ?? '';
  if (/[1-9]/.test(fraction.slice(field === 'price' ? 2 : 4))) return true;
  const number = Number(normalized);
  return field === 'price' ? !hasStorableLineItemPrecision(1, number) : !hasStorableLineItemPrecision(number, 0);
}

function formatMoneyInputValue(value: string): string {
  const normalized = normalizeMoneyInput(value);
  if (!normalized) return '';

  const [integerPartRaw, decimalPart] = normalized.split('.', 2);
  const integerPart = groupThousands((integerPartRaw || '0').replace(/^0+(?=\d)/, '') || '0');

  return decimalPart === undefined ? integerPart : `${integerPart}${value.includes(',') ? ',' : '.'}${decimalPart}`;
}

function formatMoneyDisplayValue(value: string | number | null | undefined): string {
  return formatMoneyValue(value);
}

function calculateLineItemAmountValue(
  quantity: string | number | null | undefined,
  price: string | number | null | undefined,
  roundLine = false,
): string {
  const parsedQuantity = parseMoneyInput(quantity);
  const parsedPrice = parseMoneyInput(price);
  return formatMoneyDisplayValue(roundLine ? roundedLineTotal(parsedQuantity, parsedPrice) : parsedQuantity * parsedPrice);
}

function InvoicePriceOptions({ rows, total, apply, pending, showVatColumn }: {
  pending: { current: boolean };
  showVatColumn: () => void;
  rows: LineItem[];
  total: (items: LineItem[]) => string;
  apply: (items: LineItem[]) => void;
}) {
  const [discount, setDiscount] = useState(false);
  const [percent, setPercent] = useState('');
  const [vat, setVat] = useState(false);
  const [rate, setRate] = useState('');
  const [undo, setUndo] = useState<{ before: LineItem[]; after: LineItem[] } | null>(null);
  const editing = vat || discount;
  useLayoutEffect(() => {
    pending.current = editing;
    return () => { pending.current = false; };
  }, [editing, pending]);
  let invalidPrice = false;
  const preview = editing ? rows.map(row => {
    const next = discount && !hasLinePrecisionError(row.price, 'price') ? discountedUnitPrice(parseMoneyInput(row.price), percent) : null;
    if (discount && (!row.price.trim() || next === null)) invalidPrice = true;
    return {
      ...row,
      price: next === null ? row.price : formatMoneyValue(next),
      vatRate: vat ? rate : row.vatRate,
    };
  }) : rows;
  const valid = editing && !invalidPrice && (!vat || !!rate) && rows.length > 0;
  const reset = () => {
    setDiscount(false); setPercent(''); setVat(false); setRate('');
  };
  return (
    <div className="mb-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={discount} onChange={event => setDiscount(event.target.checked)} />
          Скидка
        </label>
        {discount && (
          <label className="flex items-center gap-1">
            <input type="text" inputMode="decimal" aria-label="Скидка в процентах" placeholder="0,00" value={percent}
              onChange={event => setPercent(event.target.value)}
              className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 text-right tabular-nums" /> %
          </label>
        )}
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={vat} onChange={event => {
            setVat(event.target.checked);
            if (event.target.checked) showVatColumn();
          }} />
          Общая ставка НДС
        </label>
        {vat && <div className="w-40"><VatRateSelect value={rate} onChange={setRate} /></div>}
        {editing && <button type="button" disabled={!valid} onClick={() => {
          if (!valid) return;
          setUndo({ before: rows, after: preview });
          apply(preview); reset();
        }} className="rounded-lg bg-blue-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">
          Применить ко всем позициям
        </button>}
        {editing && <button type="button" onClick={reset} className="text-slate-600 underline">Сбросить выбор</button>}
        {!editing && undo?.after === rows && (
          <button type="button" onClick={() => { apply(undo.before); setUndo(null); }} className="text-blue-700 underline">
            Вернуть прежние цены и ставки
          </button>
        )}
      </div>
      {discount && <p className="text-xs text-slate-600">От 0,01 до 99,99 %. Скидка уменьшит текущую цену каждой единицы с округлением до копейки. Сохраняется итоговая цена.</p>}
      {invalidPrice && percent && <p role="alert" className="text-xs text-amber-800">Проверьте процент и цены. Положительная цена не должна стать нулевой.</p>}
      {vat && <p className="text-xs text-slate-600">Ставка заменит ставки всех текущих позиций. НДС уже входит в цену. Для счёта без налога выберите «Без НДС». Нулевая ставка указывается отдельно.</p>}
      {valid && <p className="font-medium tabular-nums">К оплате после применения {total(preview)} ₽</p>}
    </div>
  );
}

function normalizeLookupName(value: string | null | undefined): string {
  return String(value ?? '').trim().toLocaleLowerCase('ru');
}

function getLegalEntityDisplayName(entity: LegalEntitySummary): string {
  return entity.shortName?.trim() || entity.fullName?.trim() || `Юр. лицо #${entity.id}`;
}

function normalizeLineItems(source?: InvoiceLineItem[] | null, fallbackAmount?: number): LineItem[] {
  if (source && source.length > 0) {
    return source.map((item, index) => ({
      id: `${Date.now()}-${index}`,
      sourceLineId: item.id ?? null,
      name: item.name ?? '',
      quantity: String(item.quantity ?? 0),
      unit: item.unit ?? 'шт',
      price: formatMoneyValue(item.price),
      vatRate: item.vatRate ?? '',
      serviceCategoryId: '',
      serviceId: item.serviceId ? String(item.serviceId) : '',
    }));
  }

  return [
    {
      id: `${Date.now()}-base`,
      name: '',
      quantity: '1',
      unit: 'шт',
      price: formatMoneyValue(fallbackAmount ?? 0),
      vatRate: '',
      serviceCategoryId: '',
      serviceId: '',
    },
  ];
}

// Relate an edited row to saved act lines by persisted identity only. Equal labels,
// amounts or positions do not establish a link between documents.
function InvoiceActServiceChanges({ invoice, rows }: { invoice: Invoice; rows: LineItem[] }) {
  const changes = useMemo(() => {
    const saved = new Map<number, InvoiceLineItem>();
    const duplicates = new Set<number>();
    for (const entry of invoice.lineItems ?? []) {
      if (!entry.id || (entry.sourceKey && entry.sourceKey !== `db:${entry.id}`)) continue;
      if (saved.has(entry.id)) duplicates.add(entry.id);
      saved.set(entry.id, entry);
    }
    const current = new Map<number, LineItem>();
    for (const row of rows) {
      if (!row.sourceLineId) continue;
      if (current.has(row.sourceLineId)) duplicates.add(row.sourceLineId);
      current.set(row.sourceLineId, row);
    }
    const missingIdentity = rows.some(row => row.sourceLineId === undefined);
    const result: { actId: number; number: string; service: string; proposed: string; quantity: number; unit: string; counted: boolean }[] = [];
    for (const act of invoice.acts ?? []) {
      for (const line of act.lineItems ?? []) {
        const id = line.invoiceLineItemId;
        if (!id || duplicates.has(id) || (line.sourceKey && line.sourceKey !== `db:${id}`)) continue;
        const original = saved.get(id);
        if (!original) continue;
        const row = current.get(id);
        if (!row) {
          // Older resumed forms do not carry source IDs. Never infer a deletion from them.
          if (missingIdentity) continue;
        } else if (row.name.trim() === original.name.trim()
          && (Number(row.serviceId) || null) === (original.serviceId ?? null)
          && (row.unit.trim() || 'шт') === original.unit
          && parseMoneyInput(row.quantity) === original.quantity && parseMoneyInput(row.price) === original.price
          && (row.vatRate ?? '') === (original.vatRate ?? '')) continue;
        result.push({
          actId: act.id, number: act.number, service: line.name, quantity: line.quantity, unit: line.unit,
          proposed: !row ? 'Позиция удалена из формы' : row.name.trim() !== original.name.trim()
            ? `Предложено — ${row.name.trim() || 'без названия'}`
            : 'Изменены параметры позиции',
          counted: act.countsTowardInvoice !== false && act.status !== 'Terminated',
        });
      }
    }
    return result;
  }, [invoice.acts, invoice.lineItems, rows]);
  if (!changes.length) return null;
  return (
    <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role="status">
      <p className="font-semibold">Изменения затрагивают услуги в актах</p>
      <p className="mt-1">Показаны доступные вам акты. Для замены нужна корректировка. Документы ещё не изменены.</p>
      <ul className="mt-2 max-h-40 space-y-2 overflow-y-auto [overflow-wrap:anywhere]">
        {changes.map((item, index) => (
          <li key={`${item.actId}-${index}`}>
            <p className="font-medium">Акт № {item.number || item.actId} · {item.service} · {item.quantity} {item.unit}</p>
            <p>{item.proposed}{!item.counted && ' · Эта версия не учитывается в остатке'}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

type ActOption = Pick<Act, 'id' | 'number' | 'title' | 'date' | 'amount' | 'invoiceNumber' | 'clientId' | 'clientName' | 'legalEntityId' | 'legalEntityName' | 'status'>;
type ClientCaseOption = Pick<ClientCase, 'id' | 'clientId' | 'legalEntityId' | 'title' | 'status' | 'createdAt'>;

interface InvoiceModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  invoice: Invoice | null;
  resumeDraft?: InvoiceEditorDraftState | null;
  pinInvoice?: PinInvoice;
  onClose: () => void;
  onBack?: () => void;
  onOpenClient?: (clientId: number) => void;
  onOpenContract?: (contractId: number) => void;
  onOpenActPage?: (actId: number, options?: { invoiceId?: number | null }) => void;
  onOpenPayment?: (paymentId: number, paymentType?: PaymentKind) => void;
  onSubmit: (payload: InvoiceInput) => Promise<void>;
  submitting: boolean;
  errorMessage?: string | null;
  clients: Client[];
  legalEntities?: LegalEntitySummary[];
  allowedCounterpartyScopes?: CounterpartyKind[];
  legalEntitiesLoading?: boolean;
  legalEntitiesError?: string | null;
  onClientCreated?: (client: Client) => void;
  responsibles: ActResponsible[];
  lookupsLoading: boolean;
  lookupsError?: string | null;
  onRetryLookups?: () => void;
  defaultClientId?: number;
  defaultLegalEntityId?: number;
  defaultExpenseClientId?: number;
  defaultExpenseLegalEntityId?: number;
  defaultClientCaseId?: number;
  defaultResponsibleId?: number;
  defaultType?: PaymentKind;
  lockType?: boolean;
  presentation?: 'modal' | 'page';
  relatedPayments?: Payment[];
  paymentsLoading?: boolean;
  paymentsError?: string | null;
  onRetryPayments?: () => Promise<void> | void;
  invoicePairStale?: boolean;
  onInvoicePairStale?: () => void;
  onInvoiceReturn?: (request: AbortController, onConfirmed: () => void) => Promise<void>;
  onStatusConfirmed?: (changes: Partial<Pick<Invoice, 'status' | 'workflowStatus'>>) => void;
  onRefreshRequested?: () => Promise<void> | void;
  onAddRelatedPayment?: () => void;
  onEditRelatedPayment?: (payment: Payment) => void;
  onDeleteRelatedPayment?: (payment: Payment) => Promise<void> | void;
  onClientCaseCreated?: (clientCase: ClientCase) => void;
  onCreateActPage?: (
    initialValues?: Partial<ActInput> & { amount?: number | null },
    options?: { invoiceId?: number | null; invoiceSeed?: Invoice | null },
  ) => void;
}

function normalizeInvoiceToForm(
  invoice: Invoice | null,
  defaultClientId?: number,
  defaultLegalEntityId?: number,
  defaultResponsibleId?: number,
  defaultType?: PaymentKind,
  defaultExpenseClientId?: number,
  defaultExpenseLegalEntityId?: number,
  timeZoneId?: string | null,
): FormState {
  const today = todayYMDInTimeZone(timeZoneId);
  const resolvedType: PaymentKind = defaultType ?? 'Income';
  if (!invoice) {
    return {
      number: '',
      date: today,
      dueDate: '',
      amount: '',
      type: resolvedType,
      status: 'Pending',
      workflowStatus: 'Draft',
      clientId: defaultLegalEntityId ? '' : defaultClientId ? String(defaultClientId) : '',
      legalEntityId: defaultLegalEntityId ? String(defaultLegalEntityId) : '',
      expenseClientId: resolvedType === 'Expense' && defaultExpenseClientId ? String(defaultExpenseClientId) : '',
      expenseLegalEntityId: resolvedType === 'Expense' && defaultExpenseLegalEntityId ? String(defaultExpenseLegalEntityId) : '',
      contractId: '',
      clientCaseReference: '',
      description: '',
      isNotForAccounting: false,
      actReference: '',
      paidDate: '',
      responsibleIds: defaultResponsibleId ? [String(defaultResponsibleId)] : [],
    };
  }

  return {
    number: invoice.number ?? '',
    date: toDateInputValue(invoice.date) || today,
    dueDate: toDateInputValue(invoice.dueDate) || '',
    amount: invoice.amount !== undefined && invoice.amount !== null ? String(invoice.amount) : '',
    type: invoice.type ?? resolvedType,
    status: invoice.status ?? 'Pending',
    workflowStatus: invoice.workflowStatus ?? 'Draft',
    clientId: invoice.legalEntityId || defaultLegalEntityId ? '' : invoice.clientId ? String(invoice.clientId) : defaultClientId ? String(defaultClientId) : '',
    legalEntityId: invoice.legalEntityId ? String(invoice.legalEntityId) : defaultLegalEntityId ? String(defaultLegalEntityId) : '',
    expenseClientId: invoice.expenseClientId
      ? String(invoice.expenseClientId)
      : invoice.expenseLegalEntityId || defaultExpenseLegalEntityId
        ? ''
        : (invoice.type ?? resolvedType) === 'Expense' && defaultExpenseClientId
          ? String(defaultExpenseClientId)
          : '',
    expenseLegalEntityId: invoice.expenseLegalEntityId ? String(invoice.expenseLegalEntityId) : (invoice.type ?? resolvedType) === 'Expense' && defaultExpenseLegalEntityId ? String(defaultExpenseLegalEntityId) : '',
    contractId: invoice.contractId ? String(invoice.contractId) : '',
    clientCaseReference: invoice.clientCaseReference ?? '',
    description: invoice.description ?? '',
    isNotForAccounting: Boolean(invoice.isNotForAccounting),
    actReference: invoice.actReference ?? '',
    paidDate: toDateInputValue(invoice.paidDate) || '',
    responsibleIds: (invoice.responsibles ?? []).map((item) => String(item.id)).slice(0, 1),
  };
}

function normalizeInvoiceClientCaseIds(invoice: Invoice | null, defaultClientCaseId?: number): number[] {
  const rawIds = invoice?.clientCaseIds?.length
    ? invoice.clientCaseIds
    : invoice?.clientCaseId
      ? [invoice.clientCaseId]
      : defaultClientCaseId
        ? [defaultClientCaseId]
        : [];

  return Array.from(new Set(rawIds.filter((value): value is number => typeof value === 'number' && value > 0)));
}

function isInvoicePosition(row: LineItem): boolean {
  const quantity = parseMoneyInput(row.quantity);
  const price = parseMoneyInput(row.price);
  return !!row.name.trim() && Number.isFinite(quantity) && Number.isFinite(price) && quantity >= 0 && price >= 0;
}

function isBillingTaskLine(row: LineItem): boolean {
  return /^billing-task-[1-9]\d*$/.test(row.id);
}

function retainedBillingTasks(draft: InvoiceEditorDraftState | null, rows: readonly { id: string }[]) {
  const ids = draft?.billingTaskIds;
  if (!ids?.length || draft?.mode !== 'create') return ids;
  const present = new Set(rows.map(row => row.id));
  return ids.filter(id => present.has(`billing-task-${id}`));
}

type InvoiceEditorContent = Pick<InvoiceEditorDraftState,
  'form' | 'lineItems' | 'selectedActs' | 'selectedClientCaseIds' | 'sellerSelection'>;

// Compare saved values, not temporary row IDs or money input formatting.
function invoiceEditorContentKey(content: InvoiceEditorContent): string {
  return JSON.stringify({
    form: { ...content.form, amount: parseMoneyInput(content.form.amount) },
    lineItems: content.lineItems.map(row => ({
      name: row.name, quantity: parseMoneyInput(row.quantity), unit: row.unit, price: parseMoneyInput(row.price),
      vatRate: row.vatRate ?? '', serviceId: row.serviceId,
    })),
    acts: content.selectedActs.map(row => row.id),
    cases: content.selectedClientCaseIds,
    seller: content.sellerSelection ?? { companyId: null, branchId: null },
  });
}

const INVOICE_DRAFT_CONFLICT = 'Счёт изменился после начала редактирования. Ваши правки сохранены в форме.';

function invoiceEditorPlanKey(plan: InstallmentPlanInput | null): string {
  return JSON.stringify(plan && {
    isManual: plan.isManual === true,
    total: plan.total, downPayment: plan.downPayment, annualRate: plan.annualRate, months: plan.months,
    startDate: plan.startDate, roundingMode: plan.roundingMode ?? 'none', roundingStep: plan.roundingStep ?? null,
    toPay: plan.toPay, overpay: plan.overpay, loanAmount: plan.loanAmount ?? null,
    baseMonthlyPayment: plan.baseMonthlyPayment ?? null, roundedMonthlyPayment: plan.roundedMonthlyPayment ?? null,
    items: plan.items.map(row => ({ sequence: row.sequence, date: row.date, principal: row.principal,
      interest: row.interest, payment: row.payment, balance: row.balance })),
  });
}

function normalizeInvoiceClientCases(invoice: Invoice | null): ClientCaseOption[] {
  if (invoice?.clientCases?.length) {
    return invoice.clientCases.map((item) => ({
      id: item.id,
      clientId: item.clientId,
      legalEntityId: item.legalEntityId,
      title: item.title,
      status: item.status,
      createdAt: item.createdAt,
    }));
  }

  if (invoice?.clientCaseId) {
    const { clientId, legalEntityId } = resolveInvoiceCaseOwner(invoice);
    return [
      {
        id: invoice.clientCaseId,
        clientId,
        legalEntityId,
        title: invoice.clientCaseTitle ?? '',
        status: '',
        createdAt: invoice.createdAt,
      },
    ];
  }

  return [];
}

function parsePositiveId(value?: string | number | null): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function resolveInvoiceCaseOwner(source: FormState | Invoice) {
  const expenseClientId = parsePositiveId(source.expenseClientId);
  const expenseLegalEntityId = parsePositiveId(source.expenseLegalEntityId);
  const usesExpenseOwner = source.type === 'Expense' && Boolean(expenseClientId || expenseLegalEntityId);
  const clientId = usesExpenseOwner ? expenseClientId : parsePositiveId(source.clientId);
  const legalEntityId = usesExpenseOwner ? expenseLegalEntityId : parsePositiveId(source.legalEntityId);
  const key = clientId ? `client:${clientId}` : legalEntityId ? `legal:${legalEntityId}` : '';
  return { clientId, legalEntityId, key, usesExpenseOwner };
}

function isClientCaseLinkedToOwner(
  clientCase: Pick<ClientCaseOption, 'clientId' | 'legalEntityId'>,
  ownerClientId: number | null,
  ownerLegalEntityId: number | null,
): boolean {
  return (clientCase.clientId ?? null) === ownerClientId
    && (clientCase.legalEntityId ?? null) === ownerLegalEntityId;
}

function filterClientCaseIdsForOwner(
  ids: number[],
  options: ClientCaseOption[],
  ownerClientId: number | null,
  ownerLegalEntityId: number | null,
): number[] {
  if (!ownerClientId && !ownerLegalEntityId) {
    return [];
  }

  const optionsById = new Map(options.map((option) => [option.id, option]));
  const result: number[] = [];
  ids.forEach((id) => {
    if (!Number.isFinite(id) || id <= 0 || result.includes(id)) {
      return;
    }

    const option = optionsById.get(id);
    if (option && isClientCaseLinkedToOwner(option, ownerClientId, ownerLegalEntityId)) {
      result.push(id);
    } else if (!option) {
      result.push(id);
    }
  });

  return result;
}

function normalizeInvoiceActs(invoice: Invoice | null): ActOption[] {
  if (invoice?.acts?.length) {
    // The invoice editor manages links to originals. The history remains in
    // the document panel and the server preserves every version on save.
    return invoice.acts.filter(item => !item.originalActId).map((item) => ({
      id: item.id,
      number: item.number,
      title: item.title ?? undefined,
      date: item.date,
      amount: item.amount,
      invoiceNumber: invoice.number,
      clientId: item.clientId ?? undefined,
      clientName: item.clientName ?? undefined,
      legalEntityId: item.legalEntityId ?? undefined,
      legalEntityName: item.legalEntityName ?? undefined,
      status: item.status,
    }));
  }

  if (invoice?.actId) {
    return [
      {
        id: invoice.actId,
        number: invoice.actNumber ?? invoice.number,
        title: invoice.actTitle ?? undefined,
        date: invoice.date,
        amount: invoice.amount,
        invoiceNumber: invoice.actNumber ?? invoice.number,
        clientId: invoice.clientId ?? undefined,
        clientName: invoice.clientName ?? undefined,
        legalEntityId: invoice.legalEntityId ?? undefined,
        legalEntityName: invoice.legalEntityName ?? undefined,
        status: (invoice.actStatus ?? 'Created') as ActStatus,
      },
    ];
  }

  return [];
}

function actLabel(act: ActOption | null): string {
  if (!act) return '';
  const parts: string[] = [];
  if (act.number) parts.push(`№${act.number}`);
  if (act.title) parts.push(act.title);
  return parts.join(' · ');
}

function clientCaseLabel(clientCase: ClientCaseOption | null): string {
  if (!clientCase) return '';
  return clientCase.title?.trim() || `Дело #${clientCase.id}`;
}

function clientCaseStatusLabel(statusRaw?: string | null): string {
  const status = (statusRaw ?? '').trim();
  const normalized = status.toLowerCase();

  if (!normalized) return 'Без статуса';
  if (normalized.includes('open')) return 'Открыто';
  if (normalized.includes('onhold') || normalized.includes('hold')) return 'Приостановлено';
  if (normalized.includes('closed')) return 'Закрыто';
  if (normalized.includes('lost') || normalized.includes('проигр')) return 'Проиграно';
  if (normalized.includes('в работе') || normalized.includes('актив')) return 'Открыто';
  if (normalized.includes('ожид')) return 'Приостановлено';
  if (normalized.includes('закры')) return 'Закрыто';

  return status;
}

function sortContractsByRecency(source: Contract[]): Contract[] {
  return [...source].sort((left, right) => {
    const leftDate = Date.parse(left.date ?? '');
    const rightDate = Date.parse(right.date ?? '');
    if (Number.isFinite(leftDate) && Number.isFinite(rightDate) && leftDate !== rightDate) {
      return rightDate - leftDate;
    }
    return right.id - left.id;
  });
}

function formatDate(value?: string | null): string {
  if (!value) return '';
  const normalized = toDateInputValue(value);
  if (!normalized) return value;
  const [y, m, d] = normalized.split('-');
  return `${d}.${m}.${y}`;
}

function moneyOperationSourceLabel(source?: MoneyOperation['source'] | null): string {
  switch (source) {
    case 'Cash':
      return 'Касса';
    case 'Card':
      return 'Карты';
    case 'EMoney':
      return 'Электронные деньги';
    case 'Bank':
    default:
      return 'Банк';
  }
}

function moneyOperationDirectionLabel(direction?: MoneyOperation['direction'] | null): string {
  switch (direction) {
    case 'Expense':
      return 'Расход';
    case 'Transfer':
      return 'Перевод';
    case 'Income':
    default:
      return 'Приход';
  }
}

function moneyOperationMatchStatusLabel(status?: MoneyOperation['matchStatus']): string | null {
  switch (status) {
    case 'Matched':
      return 'Сверено';
    case 'ClarificationRequired':
      return 'Уточнить';
    case 'Ignored':
      return 'Не сверять';
    default:
      return null;
  }
}

function resolveRelatedPaymentExpectedDate(payment: Payment): string {
  return payment.date ?? payment.plannedDate ?? '';
}

function resolveRelatedPaymentActualDate(payment: Payment): string {
  return payment.paidDate ?? payment.lastPaymentDate ?? '';
}

function formatContractSidebarLabel(contract: Contract | null): string {
  if (!contract) return 'Без договора';
  const number = contract.number?.trim() || `#${contract.id}`;
  const dateLabel = formatDate(contract.date) || 'без даты';
  return `Договор №${number} от ${dateLabel}`;
}

function formatRelatedPaymentLinkLabel(payment: Payment): string {
  const sourceLabel = payment.paymentSource?.name?.trim();
  const amountLabel = formatCurrencySmart(payment.amount ?? 0).short;
  return sourceLabel
    ? `${amountLabel} · ${sourceLabel}`
    : amountLabel;
}

function getInstallmentPlanLastDate(plan: InstallmentPlanInput | null | undefined): string {
  if (!plan?.items?.length) return '';

  return plan.items.reduce<string>((latest, item) => {
    const normalized = toDateInputValue(item.date);
    if (!normalized) return latest;
    if (!latest || normalized > latest) return normalized;
    return latest;
  }, '');
}

type StatusTimelineEntry = {
  key: string;
  title: string;
  description: string;
  sourceLabel: string;
  timestampLabel: string;
  sortValue: number;
  isCurrent: boolean;
};

type InvoiceStatusSnapshot = {
  status: PaymentStatus;
  reason: string;
  totalAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  sourcePayments: Payment[];
  timeline: StatusTimelineEntry[];
};

function resolvePaidAmount(payment: Payment): number {
  if (Number.isFinite(payment.paidAmount) && payment.paidAmount > 0) {
    return payment.paidAmount;
  }

  return payment.status === 'Completed' ? Math.max(payment.amount ?? 0, 0) : 0;
}

function resolveOutstandingAmount(payment: Payment): number {
  if (payment.status === 'Completed' || payment.status === 'Cancelled') {
    return 0;
  }

  if (Number.isFinite(payment.outstandingAmount) && payment.outstandingAmount > 0) {
    return payment.outstandingAmount;
  }

  return Math.max((payment.amount ?? 0) - resolvePaidAmount(payment), 0);
}

function paymentHasReceivedMoney(payment: Payment): boolean {
  return (
    resolvePaidAmount(payment) > 0
    || Boolean(payment.isPaid)
    || Boolean(payment.paidDate)
    || Boolean(payment.lastPaymentDate)
    || payment.status === 'Completed'
  );
}

function paymentSourceLabel(payment: Payment): string {
  const description = payment.description?.trim();
  if (description) return description;
  if (payment.documentKind === 'Invoice' && payment.account) return `Счет №${payment.account}`;
  if (payment.account) return `Платеж по счету №${payment.account}`;
  return `Платеж #${payment.id}`;
}

function deriveInvoiceStatusFromPayments(
  payments: Payment[],
  fallbackStatus: PaymentStatus,
  fallbackDueDate?: string | null,
  fallbackAmount?: string | number | null,
  fallbackPaidAmount?: string | number | null,
  todayKey: string = todayYMDInTimeZone(),
): PaymentStatus {
  const sourcePayments = getStatusSourcePaymentsForInvoice(payments);

  if (sourcePayments.length === 0) {
    if (fallbackStatus === 'Completed' || fallbackStatus === 'Cancelled' || fallbackStatus === 'Overdue') {
      return fallbackStatus;
    }

    const fallbackAmountValue = parseMoneyInput(fallbackAmount);
    const fallbackPaidAmountValue = Math.min(parseMoneyInput(fallbackPaidAmount), Math.max(fallbackAmountValue, 0));
    if (fallbackPaidAmountValue > 0 && fallbackPaidAmountValue < fallbackAmountValue) {
      return 'Processing';
    }

    const normalizedDueDate = toDateInputValue(fallbackDueDate ?? null);
    if (normalizedDueDate && normalizedDueDate < todayKey) {
      return 'Overdue';
    }

    return 'Pending';
  }

  if (sourcePayments.every((payment) => payment.status === 'Cancelled')) {
    return 'Cancelled';
  }

  if (sourcePayments.every((payment) => payment.status === 'Completed')) {
    return 'Completed';
  }

  if (sourcePayments.some((payment) => payment.status === 'Overdue')) {
    return 'Overdue';
  }

  const hasProgress = sourcePayments.some(
    (payment) =>
      payment.status === 'Completed'
      || payment.hasPartialPayment
      || resolvePaidAmount(payment) > 0,
  );

  return hasProgress ? 'Processing' : 'Pending';
}

function invoiceStatusLabel(status: PaymentStatus): string {
  switch (status) {
    case 'Completed':
      return 'Оплачен';
    case 'Processing':
      return 'Частично оплачен';
    case 'Overdue':
      return 'Просрочен';
    case 'Cancelled':
      return 'Отменен';
    case 'Pending':
    default:
      return 'Не оплачен';
  }
}

function deriveInvoiceWorkflowStatus(status: PaymentStatus, amount: number, fallback: InvoiceWorkflowStatus): InvoiceWorkflowStatus {
  void amount;
  switch (status) {
    case 'Cancelled':
      return 'Cancelled';
    default:
      return fallback;
  }
}

function parseStatusTimelineEntry(note: string, payment: Payment, index: number): StatusTimelineEntry | null {
  const trimmed = note.trim().replace(/^[•*-]\s*/u, '');
  if (!trimmed) return null;

  if (!/статус|оплач|остаток|срок|планов|дата платежа|перенес|перенос|частич/iu.test(trimmed)) {
    return null;
  }

  const match = trimmed.match(/^(\d{2})\.(\d{2})\.(\d{4}) \((\d{2}):(\d{2}):(\d{2})\)\s*[—-]\s*(.+?):\s*(.+)$/u);
  if (match) {
    const [, day, month, year, hour, minute, second, author, message] = match;
    const sortValue = Date.UTC(
      Number.parseInt(year, 10),
      Number.parseInt(month, 10) - 1,
      Number.parseInt(day, 10),
      Number.parseInt(hour, 10),
      Number.parseInt(minute, 10),
      Number.parseInt(second, 10),
    );

    return {
      key: `${payment.id}-${index}-${sortValue}`,
      title: message,
      description: author,
      sourceLabel: paymentSourceLabel(payment),
      timestampLabel: `${day}.${month}.${year} ${hour}:${minute}`,
      sortValue,
      isCurrent: false,
    };
  }

  const fallbackTimestamp = Date.parse(payment.lastPaymentDate ?? payment.paidDate ?? payment.createdAt ?? '') || 0;
  return {
    key: `${payment.id}-${index}-${trimmed}`,
    title: trimmed,
    description: 'Системное изменение по связанному платежу',
    sourceLabel: paymentSourceLabel(payment),
    timestampLabel: formatDate(payment.lastPaymentDate ?? payment.paidDate ?? payment.createdAt) || 'Без даты',
    sortValue: fallbackTimestamp,
    isCurrent: false,
  };
}

function buildInvoiceStatusSnapshot(
  payments: Payment[],
  fallbackStatus: PaymentStatus,
  fallbackDueDate?: string | null,
  fallbackAmount?: string | number | null,
  fallbackPaidAmount?: string | number | null,
  fallbackOutstandingAmount?: string | number | null,
  todayKey?: string,
  accrualReversal?: Invoice['accrualReversal'],
): InvoiceStatusSnapshot {
  const sourcePayments = getStatusSourcePaymentsForInvoice(payments);
  const status = deriveInvoiceStatusFromPayments(payments, fallbackStatus, fallbackDueDate, fallbackAmount, fallbackPaidAmount, todayKey);
  const fallbackAmountValue = parseMoneyInput(fallbackAmount);
  const fallbackPaidAmountValue = Math.min(parseMoneyInput(fallbackPaidAmount), Math.max(fallbackAmountValue, 0));
  const fallbackOutstandingAmountValue = parseMoneyInput(fallbackOutstandingAmount);
  const aggregatedTotalFromPayments = sourcePayments.reduce((sum, payment) => {
    const paymentAmount = Math.max(payment.amount ?? 0, 0);
    const resolvedAmount = Math.max(paymentAmount, resolvePaidAmount(payment) + resolveOutstandingAmount(payment));
    return sum + resolvedAmount;
  }, 0);

  const totalAmount = accrualReversal?.adjustedAccrual ?? (sourcePayments.length > 0
    ? Math.max(fallbackAmountValue, aggregatedTotalFromPayments)
    : (fallbackAmountValue > 0 ? fallbackAmountValue : aggregatedTotalFromPayments));
  const paidAmount = accrualReversal ? parseMoneyInput(fallbackPaidAmount) : sourcePayments.length > 0
    ? sourcePayments.reduce((sum, payment) => sum + resolvePaidAmount(payment), 0)
    : status === 'Completed'
      ? totalAmount
      : fallbackPaidAmountValue;
  const sourceOutstandingAmount = sourcePayments.reduce((sum, payment) => sum + resolveOutstandingAmount(payment), 0);
  const hasCancelledRelatedPayments = payments.some((payment) => payment.status === 'Cancelled');
  const amountBasedOutstandingAmount = Math.max(totalAmount - paidAmount, 0);
  const outstandingAmount = accrualReversal ? fallbackOutstandingAmountValue : status === 'Completed' || status === 'Cancelled'
    ? 0
    : hasCancelledRelatedPayments && sourceOutstandingAmount <= 0
      ? 0
      : sourceOutstandingAmount > 0
        ? sourceOutstandingAmount
      : sourcePayments.length > 0
        ? amountBasedOutstandingAmount
        : fallbackOutstandingAmountValue > 0
          ? fallbackOutstandingAmountValue
          : amountBasedOutstandingAmount;

  let reason = 'Связанные платежи по счету еще не созданы.';
  if (accrualReversal) {
    reason = `По счёту проведено сторно на ${formatCurrencySmart(Math.abs(accrualReversal.adjustment)).full}. Начисления после сторно ${formatCurrencySmart(totalAmount).full}.`;
  } else if (status === 'Completed') {
    reason = 'Все связанные платежи проведены, остатка к оплате нет.';
  } else if (status === 'Cancelled') {
    reason = 'Все связанные платежи по счету отменены.';
  } else if (status === 'Overdue') {
    reason = paidAmount > 0 && totalAmount > 0
      ? `По счету есть оплаты на ${formatCurrencySmart(paidAmount).short}, но остаток ${formatCurrencySmart(outstandingAmount).short} уже просрочен.`
      : 'Срок оплаты истек, а связанные платежи по счету еще не закрыты.';
  } else if (status === 'Processing') {
    reason = totalAmount > 0
      ? `По счету оплачено ${formatCurrencySmart(paidAmount).short} из ${formatCurrencySmart(totalAmount).short}. Остаток ${formatCurrencySmart(outstandingAmount).short} еще не закрыт.`
      : 'По счету есть частичная оплата, но он еще не закрыт полностью.';
  } else if (sourcePayments.length > 0) {
    reason = 'Связанные платежи созданы, но оплаты по счету пока не поступили.';
  }

  const historyEntries = payments
    .flatMap((payment) =>
      (payment.systemNotes ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, index) => parseStatusTimelineEntry(line, payment, index))
        .filter((entry): entry is StatusTimelineEntry => entry !== null),
    )
    .sort((left, right) => right.sortValue - left.sortValue);

  const currentEntry: StatusTimelineEntry = {
    key: `current-${status}-${paidAmount}-${outstandingAmount}`,
    title: accrualReversal && outstandingAmount === 0 ? 'Счёт закрыт сторно' : `Текущий статус: ${invoiceStatusLabel(status)}`,
    description: reason,
    sourceLabel: sourcePayments.length > 0
      ? `Связанных платежей: ${sourcePayments.length}`
      : 'Статус пока определяется по самому счету',
    timestampLabel: historyEntries[0]?.timestampLabel ?? 'Сейчас',
    sortValue: historyEntries[0]?.sortValue ?? Date.now(),
    isCurrent: true,
  };

  return {
    status,
    reason,
    totalAmount,
    paidAmount,
    outstandingAmount,
    sourcePayments,
    timeline: [currentEntry, ...historyEntries],
  };
}


export function InvoiceModal({
  open,
  mode,
  invoice,
  resumeDraft,
  pinInvoice,
  onClose,
  onBack,
  onOpenClient,
  onOpenContract,
  onOpenActPage,
  onOpenPayment,
  onSubmit,
  submitting,
  errorMessage,
  clients,
  legalEntities = [],
  allowedCounterpartyScopes,
  responsibles = [],
  lookupsLoading,
  lookupsError,
  onRetryLookups,
  defaultClientId: suppliedDefaultClientId,
  defaultLegalEntityId: suppliedDefaultLegalEntityId,
  defaultExpenseClientId: suppliedDefaultExpenseClientId,
  defaultExpenseLegalEntityId: suppliedDefaultExpenseLegalEntityId,
  defaultClientCaseId: suppliedDefaultClientCaseId,
  defaultResponsibleId,
  defaultType,
  lockType = false,
  presentation = 'modal',
  relatedPayments: suppliedRelatedPayments = EMPTY_RELATED_PAYMENTS,
  paymentsLoading = false,
  paymentsError = null,
  onRetryPayments,
  invoicePairStale = false,
  onInvoicePairStale,
  onInvoiceReturn,
  onStatusConfirmed,
  onRefreshRequested,
  onAddRelatedPayment,
  onEditRelatedPayment,
  onDeleteRelatedPayment,
  onClientCaseCreated,
  onCreateActPage,
}: InvoiceModalProps) {
  const { user: currentUser } = useAuth();
  const isAdmin = (currentUser?.role?.name ?? '').toLowerCase() === 'admin';
  const permissions = useRolePermissions(currentUser?.role?.id);
  const canViewPayments = isAdmin || permissions.payments.canView;
  const relatedPayments = canViewPayments ? suppliedRelatedPayments : EMPTY_RELATED_PAYMENTS;
  const canExport = isAdmin || permissions.accounts.canExport;
  const exportHelpId = useId();
  const { t } = useTranslation();
  const { confirm, prompt } = useDialog();
  const toast = useToast();
  const profileTimeZoneId = useUserTimeZone();
  const profileTimeZoneIdRef = useRef(profileTimeZoneId);
  profileTimeZoneIdRef.current = profileTimeZoneId;
  const defaultDate = todayYMDInTimeZone(profileTimeZoneId);
  const defaultDateRef = useRef(defaultDate);
  const typeOptions: PaymentKind[] = ['Income', 'Expense'];
  const typeBadgeClasses: Record<PaymentKind, string> = {
    Income: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
    Expense: 'bg-rose-100 text-rose-700 border border-rose-200',
  };
  const isTypeLocked = lockType && mode === 'create';
  // Defaults may seed a new invoice, but never fill the other half of a saved owner.
  const seedSupplier = mode === 'create' && !invoice?.clientId && !invoice?.legalEntityId;
  const seedExpense = mode === 'create' && !invoice?.expenseClientId && !invoice?.expenseLegalEntityId;
  const defaultLegalEntityId = seedSupplier ? suppliedDefaultLegalEntityId : undefined;
  const defaultClientId = seedSupplier && !defaultLegalEntityId ? suppliedDefaultClientId : undefined;
  const defaultExpenseLegalEntityId = seedExpense ? suppliedDefaultExpenseLegalEntityId : undefined;
  const defaultExpenseClientId = seedExpense && !defaultExpenseLegalEntityId ? suppliedDefaultExpenseClientId : undefined;
  const defaultClientCaseId = mode === 'create' ? suppliedDefaultClientCaseId : undefined;
  const [form, setForm] = useState<FormState>(() =>
    normalizeInvoiceToForm(invoice, defaultClientId, defaultLegalEntityId, defaultResponsibleId, defaultType, defaultExpenseClientId, defaultExpenseLegalEntityId, profileTimeZoneId),
  );
  const [lineItems, setLineItems] = useState<LineItem[]>([]);
  const lineErrorId = useId();
  const linePrecisionErrors = useMemo(() => lineItems.map(item => ({
    price: hasLinePrecisionError(item.price, 'price'),
    quantity: hasLinePrecisionError(item.quantity, 'quantity'),
  })), [lineItems]);
  const hasPrecisionErrors = linePrecisionErrors.some(error => error.price || error.quantity);
  const vatColumnKey = currentUser?.id ? `pp.accounts.${currentUser.id}.invoiceVatColumn.v1` : null;
  const [vatColumnVisible, setVatColumnVisible] = useState(false);
  const lineItemGrid = vatColumnVisible ? LINE_ITEM_GRID_WITH_VAT : LINE_ITEM_GRID_WITHOUT_VAT;
  const toggleVatColumn = (visible: boolean) => {
    setVatColumnVisible(visible);
    try {
      if (vatColumnKey) localStorage.setItem(vatColumnKey, JSON.stringify(visible));
    } catch {
      // Без хранилища выбор действует до закрытия счёта.
    }
  };
  const priceOptionsPending = useRef(false);
  const hasVatRates = useMemo(() => lineItems.some((item) => Boolean(item.vatRate)), [lineItems]);
  const roundLineAmounts = hasVatRates;
  const [lineItemLookupState, setLineItemLookupState] = useState<LineItemLookupState>(null);
  const [lineItemLookupQuery, setLineItemLookupQuery] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [sellerSelection, setSellerSelection] = useState<{ companyId: number | null; branchId: number | null }>({ companyId: null, branchId: null });
  const [createRetry, setCreateRetry] = useState<{
    owner: DocumentDeliveryRead; kind: 'create' | 'copy'; payload: InvoiceInput;
  } | null>(null);
  const [clientPickerOpen, setClientPickerOpen] = useState(false);
  const [clientPickerMode, setClientPickerMode] = useState<InvoiceCounterpartyPickerMode>('main');
  const canSelectCounterparty = allowedCounterpartyScopes === undefined || allowedCounterpartyScopes.length > 0;
  const [selectedActs, setSelectedActs] = useState<ActOption[]>(() => normalizeInvoiceActs(invoice));
  const protectedActIds = useMemo(() => new Set(
    invoice?.acts?.filter(act => act.invoiceLinkReadOnly).map(act => act.id),
  ), [invoice?.acts]);
  const [actOptions, setActOptions] = useState<ActOption[]>(() => normalizeInvoiceActs(invoice));
  const [clientCaseOptions, setClientCaseOptions] = useState<ClientCaseOption[]>(() => normalizeInvoiceClientCases(invoice));
  const [selectedClientCaseIds, setSelectedClientCaseIds] = useState<number[]>(() => normalizeInvoiceClientCaseIds(invoice, defaultClientCaseId));
  const [caseDropdownOpen, setCaseDropdownOpen] = useState(false);
  const [createCaseOpen, setCreateCaseOpen] = useState(false);
  const [createActOpen, setCreateActOpen] = useState(false);
  const [requestedPageViewMode, setPageViewMode] = useState<boolean>(presentation === 'page' && mode === 'edit');
  const annulledInvoicePage = presentation === 'page' && mode === 'edit'
    && (invoice?.status === 'Cancelled' || invoice?.workflowStatus === 'Cancelled');
  const readOnlyInvoicePage = presentation === 'page' && mode === 'edit'
    && !isAdmin && (!permissions.accounts.canView || !permissions.accounts.canEdit);
  const pageViewMode = annulledInvoicePage || readOnlyInvoicePage || requestedPageViewMode;
  const [createActError, setCreateActError] = useState<string | null>(null);
  const [draftAct, setDraftAct] = useState<DraftActForm>({
    number: '',
    title: '',
    date: defaultDate,
    amount: '',
    comment: '',
  });
  const [contractOptions, setContractOptions] = useState<Contract[]>([]);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [contractsError, setContractsError] = useState<string | null>(null);
  const [contractsLoadedClientId, setContractsLoadedClientId] = useState('');
  const [createContractOpen, setCreateContractOpen] = useState(false);
  const [createContractSubmitting, setCreateContractSubmitting] = useState(false);
  const [createContractError, setCreateContractError] = useState<string | null>(null);
  const [contractPreviewOpen, setContractPreviewOpen] = useState(false);
  const [contractPreviewSeed, setContractPreviewSeed] = useState<Contract | null>(null);
  const [contractPreviewDetails, setContractPreviewDetails] = useState<Contract | null>(null);
  const [contractPreviewLoading, setContractPreviewLoading] = useState(false);
  const [contractPreviewError, setContractPreviewError] = useState<string | null>(null);
  const [paymentPreviewOpen, setPaymentPreviewOpen] = useState(false);
  const [paymentPreviewSeed, setPaymentPreviewSeed] = useState<Payment | null>(null);
  const [paymentPreviewDetails, setPaymentPreviewDetails] = useState<Payment | null>(null);
  const [paymentPreviewLoading, setPaymentPreviewLoading] = useState(false);
  const [paymentPreviewError, setPaymentPreviewError] = useState<string | null>(null);
  const [clientCasesLoading, setClientCasesLoading] = useState(false);
  const [clientCasesError, setClientCasesError] = useState<string | null>(null);
  const [clientCasesLoadedOwnerKey, setClientCasesLoadedOwnerKey] = useState('');
  const clientCasesLoadGeneration = useRef(0);
  const [actsLoading, setActsLoading] = useState(false);
  const [actsError, setActsError] = useState<string | null>(null);
  const [invoiceRules, setInvoiceRules] = useState({ maxClientCasesPerInvoice: 1, maxActsPerInvoice: 1 });
  const [numberEditedManually, setNumberEditedManually] = useState(false);
  const [numberPreviewFailure, setNumberPreviewFailure] = useState<{ scope: string; message: string } | null>(null);
  const [numberPreviewReload, setNumberPreviewReload] = useState(0);
  const contractPreviewRequestRef = useRef(0);
  const paymentPreviewRequestRef = useRef(0);
  const visibleRelatedPayments = useMemo(
    () => filterRepresentativeInvoiceWhenInstallmentsExist(relatedPayments),
    [relatedPayments],
  );
  const [storedDisplayPayments, setDisplayPayments] = useState<Payment[]>(visibleRelatedPayments);
  const displayPayments = canViewPayments ? storedDisplayPayments : EMPTY_RELATED_PAYMENTS;
  const [amountReconciliationDialog, setAmountReconciliationDialog] = useState<InvoiceAmountReconciliation | null>(null);
  const [installmentPlan, setInstallmentPlan] = useState<InstallmentPlanInput | null>(() =>
    cloneInstallmentPlan(deriveInstallmentPlanFromPayments(visibleRelatedPayments, invoice?.hasTerminationReplacementSchedule, invoice?.invoiceEntityId ?? null)));
  const [installmentModalOpen, setInstallmentModalOpen] = useState(false);
  const installmentPlanAtOpen = useRef<string | null>(null);
  const [installmentPlanTouched, setInstallmentPlanTouched] = useState(false);
  const [documentPreviewHtml, setDocumentPreviewHtml] = useState('');
  const [documentPreviewLoading, setDocumentPreviewLoading] = useState(false);
  const [documentPreviewError, setDocumentPreviewError] = useState<string | null>(null);
  const [printMenuOpen, setPrintMenuOpen] = useState(false);
  const printButtonRef = useRef<HTMLButtonElement>(null);
  const printRequestGeneration = useRef(0);
  const canReadPrint = isAdmin || permissions.accounts.canView;
  const printOwner = useDocumentDeliveryOwner(JSON.stringify([open, invoice?.id, currentUser?.id, currentUser?.role?.id,
    canReadPrint, canExport, permissions.accounts.viewScope]));
  const captureView = printOwner.capture;
  const openedInvoiceId = open && mode === 'edit' && currentUser?.id && canReadPrint ? invoice?.id : undefined;
  useEffect(() => {
    if (!openedInvoiceId) return;
    const owner = captureView();
    if (!owner) return;
    const controller = new AbortController();
    const markViewed = async () => {
      const changed = await apiService.markInvoiceViewed(openedInvoiceId, controller.signal);
      if (changed && owner.isCurrent() && !controller.signal.aborted) {
        emitUserNotificationsChanged({ source: 'system', reason: 'invoice-viewed' });
      }
    };
    void markViewed().catch(() => undefined);
    return () => controller.abort();
  }, [openedInvoiceId, captureView]);
  const printScope = printOwner.scope;
  const printScopeRef = useRef(printScope);
  printScopeRef.current = printScope;
  const [imagePrintRequest, setImagePrintRequest] = useState<{
    documentId: number; scope: string; generation: number; format: 'print' | 'word' | 'pdf'; templateKey?: string; useDefaults: boolean;
    initialOptions: DocumentImagePrintOptions; owner: DocumentDeliveryRead;
  } | null>(null);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const printMenuLayout = useDocumentMenuLayout(printMenuOpen && open && canReadPrint && canExport, 24);
  const downloadMenuLayout = useDocumentMenuLayout(downloadMenuOpen && open && canReadPrint && canExport, 28);
  const [messengerDeliveryOpen, setMessengerDeliveryOpen] = useState<string | null>(null);
  const [electronicSignatureOpen, setElectronicSignatureOpen] = useState<string | null>(null);
  useEffect(() => { setImagePrintRequest(null); setPrintMenuOpen(false); setDownloadMenuOpen(false); }, [printScope]);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [resumeCancelReason, setResumeCancelReason] = useState(false);
  const [cancelScope, setCancelScope] = useState<InvoiceCancellationScope>('All');
  const [cancelMoneyAction, setCancelMoneyAction] = useState<InvoiceCancellationMoneyAction>('LeaveAsAdvance');
  const [cancelTargetPaymentId, setCancelTargetPaymentId] = useState('');
  const [cancelRefundSource, setCancelRefundSource] = useState<InvoiceCancellationRefundSource>('Bank');
  const [cancelRefundDate, setCancelRefundDate] = useState(defaultDate);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const lastErrorToastRef = useRef<string | null>(null);
  const lastLocalErrorToastRef = useRef<string | null>(null);
  const lastAutoResponsibleIdRef = useRef<string>('');
  const lastAutoContractClientIdRef = useRef<string>('');
  const contractOptionsRevisionRef = useRef(0);
  const downloadMenuRef = useRef<HTMLDivElement | null>(null);
  const relatedPaymentsSectionRef = useRef<HTMLElement | null>(null);
  const lineItemsViewport = useRef<HTMLDivElement | null>(null);
  const scrollToAddedItem = useRef(false);
  const amountReconciliationResolverRef = useRef<((decision: InvoiceAmountReconciliationDecision) => void) | null>(null);

  useEffect(() => () => {
    amountReconciliationResolverRef.current?.('cancel');
    amountReconciliationResolverRef.current = null;
  }, []);

  const calculateLineItemsTotal = useCallback(
    (items: LineItem[]) => {
      const roundLines = items.some((item) => Boolean(item.vatRate));
      const total = items.reduce((sum, item) => {
        const value = parseMoneyInput(item.quantity) * parseMoneyInput(item.price);
        return sum + (roundLines ? roundedLineTotal(parseMoneyInput(item.quantity), parseMoneyInput(item.price)) : value);
      }, 0);
      return formatMoneyDisplayValue(total);
    },
    [],
  );

  const referenceScope = JSON.stringify([invoice?.id, mode, presentation, currentUser?.id, currentUser?.role?.id, isAdmin, permissions.accounts]);
  const { invoiceUnits, services, serviceCategories, loading: referencesLoading, error: referencesError,
    refresh: refreshReferences, capture: captureReferenceOwner } = useInvoiceReferenceDictionaries({ enabled: open && canReadPrint, ownerScope: referenceScope });
  const referencesReady = open && canReadPrint && !referencesLoading && !referencesError;
  const canEditInvoiceItems = canReadPrint && (isAdmin || (mode === 'edit' ? permissions.accounts.canEdit : permissions.accounts.canCreate));
  const referenceView = useRef({ scope: referenceScope, ready: referencesReady, services, loading: referencesLoading, error: referencesError, editable: canEditInvoiceItems && !pageViewMode && !submitting });
  referenceView.current = { scope: referenceScope, ready: referencesReady, services, loading: referencesLoading, error: referencesError, editable: canEditInvoiceItems && !pageViewMode && !submitting };
  const capturePrintOwner = printOwner.capture;
  const canChangeCurrentInvoiceItems = useCallback(() => open && referenceView.current.scope === referenceScope && referenceView.current.editable
    && Boolean(capturePrintOwner()) && Boolean(captureReferenceOwner()), [capturePrintOwner, captureReferenceOwner, open, referenceScope]);
  const canUseCurrentReferences = useCallback(() => canChangeCurrentInvoiceItems() && referenceView.current.ready && referenceView.current.services === services,
    [canChangeCurrentInvoiceItems, services]);
  const currentLineItemLookup = useRef(lineItemLookupState);
  currentLineItemLookup.current = lineItemLookupState;
  const isCurrentLineItemLookup = () => Boolean(lineItemLookupState && currentLineItemLookup.current === lineItemLookupState
    && lineItemLookupState.ownerScope === referenceScope && referenceView.current.scope === referenceScope && open && capturePrintOwner() && captureReferenceOwner());
  useEffect(() => { setLineItemLookupState(null); setLineItemLookupQuery(''); }, [referenceScope]);
  const referenceRetry = useRef<{ scope: string } | null>(null);
  const retryReferences = async () => {
    if (!open || referenceView.current.scope !== referenceScope || !captureReferenceOwner() || !capturePrintOwner()
      || referenceView.current.loading || !referenceView.current.error || referenceRetry.current?.scope === referenceScope) return;
    const attempt = { scope: referenceScope }; referenceRetry.current = attempt;
    try { await refreshReferences(); }
    finally { if (referenceRetry.current === attempt) referenceRetry.current = null; }
  };
  const documentStatusSettings = useDocumentStatusSettings({ enabled: open && canReadPrint, ownerScope: referenceScope });
  const invoiceWorkflowStatusLabels = useMemo(
    () => getDocumentStatusLabels(documentStatusSettings, 'invoice', DEFAULT_INVOICE_WORKFLOW_STATUS_LABELS),
    [documentStatusSettings],
  );
  const unitOptions = useMemo(() => referencesReady ? invoiceUnits.map((item) => item.name).filter((name) => Boolean(name?.trim())) : [], [invoiceUnits, referencesReady]);
  const sortedServiceCategories = useMemo(
    () => referencesReady ? [...serviceCategories].sort((left, right) => left.name.localeCompare(right.name, 'ru')) : [],
    [serviceCategories, referencesReady],
  );
  const sortedServices = useMemo(
    () => referencesReady ? [...services].sort((left, right) => left.name.localeCompare(right.name, 'ru')) : [],
    [services, referencesReady],
  );
  const serviceCategoryById = useMemo(() => {
    const map = new Map<number, string>();
    for (const category of sortedServiceCategories) {
      map.set(category.id, category.name);
    }
    return map;
  }, [sortedServiceCategories]);
  const servicesByCategoryId = useMemo(() => {
    const map = new Map<string, ServiceDictionaryItem[]>();
    for (const service of sortedServices) {
      const key = service.categoryId ? String(service.categoryId) : '';
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(service);
      } else {
        map.set(key, [service]);
      }
    }
    return map;
  }, [sortedServices]);
  const activeLineItemLookup = useMemo(() => {
    if (!lineItemLookupState || lineItemLookupState.ownerScope !== referenceScope) {
      return null;
    }

    return lineItems.find((item) => item.id === lineItemLookupState.lineItemId) ?? null;
  }, [lineItemLookupState, lineItems, referenceScope]);
  const lineItemCategoryFilterOptions = useMemo(
    () =>
      sortedServiceCategories.map((category) => ({
        value: String(category.id),
        label: category.name,
      })),
    [sortedServiceCategories],
  );
  const lineItemServiceLookupOptions = useMemo(() => {
    if (!activeLineItemLookup) {
      return [];
    }

    const source = activeLineItemLookup.serviceCategoryId
      ? servicesByCategoryId.get(activeLineItemLookup.serviceCategoryId) ?? []
      : sortedServices;

    return source.map((service) => {
      const categoryLabel = service.categoryId ? serviceCategoryById.get(service.categoryId) : null;
      const descriptionParts = [
        categoryLabel ? `Категория: ${categoryLabel}` : null,
        service.unit?.trim() ? `Ед.: ${service.unit.trim()}` : null,
        service.defaultPrice !== undefined && service.defaultPrice !== null
          ? `Цена по умолчанию: ${formatCurrencySmart(service.defaultPrice).full}`
          : null,
        service.description?.trim() || null,
      ].filter(Boolean);

      return {
        value: String(service.id),
        label: service.name,
        description: descriptionParts.join(' · ') || undefined,
        keywords: [
          service.name,
          categoryLabel ?? '',
          service.unit ?? '',
          service.description ?? '',
          service.defaultPrice !== undefined && service.defaultPrice !== null ? String(service.defaultPrice) : '',
        ],
      };
    });
  }, [activeLineItemLookup, serviceCategoryById, servicesByCategoryId, sortedServices]);

  const getServiceTemplateById = useCallback((serviceId: string | null | undefined) => {
    if (!serviceId) return null;
    return sortedServices.find((item) => String(item.id) === serviceId) ?? null;
  }, [sortedServices]);

  const findServiceTemplate = useCallback((name: string, serviceCategoryId?: string) => {
    const normalizedName = normalizeLookupName(name);
    if (!normalizedName) return null;

    const exactMatches = sortedServices.filter(item =>
      normalizeLookupName(item.name) === normalizedName
      && (!serviceCategoryId || String(item.categoryId ?? '') === serviceCategoryId));
    return exactMatches.length === 1 ? exactMatches[0] : null;
  }, [sortedServices]);

  const resolveLineItemTemplate = useCallback((
    item: Pick<LineItem, 'name' | 'serviceCategoryId' | 'serviceId'>,
    nameOverride?: string,
    serviceCategoryIdOverride?: string,
  ) => {
    const effectiveName = nameOverride ?? item.name;
    const effectiveCategoryId = serviceCategoryIdOverride ?? item.serviceCategoryId;
    const selectedTemplate = getServiceTemplateById(item.serviceId);
    const selectedTemplateMatchesCategory = !effectiveCategoryId
      || String(selectedTemplate?.categoryId ?? '') === effectiveCategoryId;

    if (
      selectedTemplate
      && selectedTemplateMatchesCategory
      && normalizeLookupName(effectiveName)
      && normalizeLookupName(effectiveName) === normalizeLookupName(selectedTemplate.name)
    ) {
      return selectedTemplate;
    }

    const exactMatch = findServiceTemplate(effectiveName, effectiveCategoryId);
    if (exactMatch) {
      return exactMatch;
    }

    return selectedTemplate && selectedTemplateMatchesCategory ? selectedTemplate : null;
  }, [findServiceTemplate, getServiceTemplateById]);

  const handleLineItemPriceChange = (id: string, rawValue: string) => {
    updateLineItem(id, { price: formatMoneyInputValue(rawValue) });
  };

  const handleLineItemPriceBlur = (id: string, rawValue: string) => {
    if (hasLinePrecisionError(rawValue, 'price')) return;
    const formatted = rawValue.trim() ? formatMoneyDisplayValue(rawValue) : '';
    updateLineItem(id, { price: formatted || formatMoneyDisplayValue(0) });
  };

  const handleLineItemCategoryChange = (id: string, serviceCategoryId: string) => {
    if (!isCurrentLineItemLookup() || !canUseCurrentReferences() || (serviceCategoryId && !sortedServiceCategories.some(category => String(category.id) === serviceCategoryId))) return;
    const currentLineItem = lineItems.find((item) => item.id === id);
    const template = currentLineItem ? resolveLineItemTemplate(currentLineItem, currentLineItem.name, serviceCategoryId) : null;
    const patch: Partial<LineItem> = {
      serviceCategoryId,
      serviceId: template ? String(template.id) : '',
    };

    if (template?.unit?.trim()) {
      patch.unit = template.unit.trim();
    }

    if (template?.defaultPrice !== undefined && template?.defaultPrice !== null) {
      patch.price = formatMoneyDisplayValue(template.defaultPrice);
    }

    updateLineItem(id, patch);
  };

  const openLineItemLookup = (lineItemId: string) => {
    if (!canChangeCurrentInvoiceItems()) return;
    const currentLineItem = lineItems.find((item) => item.id === lineItemId);
    setLineItemLookupQuery(currentLineItem?.name ?? '');
    setLineItemLookupState({ lineItemId, ownerScope: referenceScope });
  };

  const closeLineItemLookup = () => {
    if (!isCurrentLineItemLookup()) return;
    setLineItemLookupState(null);
    setLineItemLookupQuery('');
  };

  const handleLineItemServiceSelect = (serviceId: string) => {
    if (!isCurrentLineItemLookup() || !canUseCurrentReferences()) return;
    const currentLineItemId = lineItemLookupState?.lineItemId;
    if (!currentLineItemId) {
      return;
    }

    const selectedService = sortedServices.find((service) => String(service.id) === serviceId);
    if (!selectedService) {
      return;
    }

    const patch: Partial<LineItem> = {
      name: selectedService.name,
      serviceCategoryId: selectedService.categoryId ? String(selectedService.categoryId) : '',
      serviceId: String(selectedService.id),
    };

    if (selectedService.unit?.trim()) {
      patch.unit = selectedService.unit.trim();
    }

    if (selectedService.defaultPrice !== undefined && selectedService.defaultPrice !== null) {
      patch.price = formatMoneyDisplayValue(selectedService.defaultPrice);
    }

    updateLineItem(currentLineItemId, patch);
    closeLineItemLookup();
  };

  const applyCustomLineItemServiceName = () => {
    if (!isCurrentLineItemLookup() || !canChangeCurrentInvoiceItems()) return;
    const currentLineItemId = lineItemLookupState?.lineItemId;
    const trimmedQuery = lineItemLookupQuery.trim();
    if (!currentLineItemId || !trimmedQuery) {
      return;
    }

    const currentLineItem = lineItems.find((item) => item.id === currentLineItemId);
    if (!currentLineItem) {
      return;
    }

    const currentCatalogue = canUseCurrentReferences();
    const keepCustom = mode === 'edit' && !currentLineItem.serviceId && trimmedQuery === currentLineItem.name.trim();
    const template = currentCatalogue && !keepCustom ? resolveLineItemTemplate(currentLineItem, trimmedQuery) : null;
    const patch: Partial<LineItem> = {
      name: trimmedQuery,
      serviceId: template ? String(template.id) : currentCatalogue ? '' : currentLineItem.serviceId,
    };

    if (template?.categoryId) {
      patch.serviceCategoryId = String(template.categoryId);
    }

    if (template?.unit?.trim()) {
      patch.unit = template.unit.trim();
    }

    if (template?.defaultPrice !== undefined && template?.defaultPrice !== null) {
      patch.price = formatMoneyDisplayValue(template.defaultPrice);
    }

    updateLineItem(currentLineItemId, patch);
    closeLineItemLookup();
  };

  const clearLineItemServiceName = () => {
    if (!isCurrentLineItemLookup() || !canChangeCurrentInvoiceItems()) return;
    const currentLineItemId = lineItemLookupState?.lineItemId;
    if (!currentLineItemId) {
      return;
    }

    updateLineItem(currentLineItemId, { name: '', serviceId: '' });
    closeLineItemLookup();
  };

  const [actDropdownOpen, setActDropdownOpen] = useState(false);

  useEffect(() => {
    if (presentation !== 'page' || !pageViewMode || !invoice?.id) {
      setDocumentPreviewHtml('');
      setDocumentPreviewError(null);
      setDocumentPreviewLoading(false);
      return;
    }

    let active = true;
    const loadPreview = async () => {
      setDocumentPreviewLoading(true);
      setDocumentPreviewError(null);
      try {
        const blob = await apiService.getInvoicePreview(invoice.id);
        const html = await blob.text();
        if (!active) return;
        setDocumentPreviewHtml(html);
      } catch (err) {
        if (!active) return;
        setDocumentPreviewError(err instanceof Error ? err.message : 'Не удалось загрузить печатный шаблон счета.');
        setDocumentPreviewHtml('');
      } finally {
        if (active) {
          setDocumentPreviewLoading(false);
        }
      }
    };

    void loadPreview();

    return () => {
      active = false;
    };
  }, [invoice?.id, invoice?.auditUpdatedAt, pageViewMode, presentation]);

  useEffect(() => {
    if (!downloadMenuOpen) return undefined;

    const handlePointerDown = (event: MouseEvent) => {
      if (!downloadMenuRef.current) return;
      if (!downloadMenuRef.current.contains(event.target as Node)) {
        setDownloadMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDownloadMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [downloadMenuOpen]);

  const isIncome = form.type === 'Income';
  const isPageMode = presentation === 'page';
  const selectedClient = useMemo(
    () => clients.find((client) => String(client.id) === form.clientId) ?? null,
    [clients, form.clientId],
  );
  const canSendToDisk = canReadPrint && canExport && (isAdmin || Boolean(permissions.yandexDisk.canView && permissions.yandexDisk.canCreate));
  const deliveryScope = JSON.stringify([printScope, invoice?.auditUpdatedAt,
    invoice?.clientId, invoice?.expenseClientId, selectedClient?.email, isAdmin, canSendToDisk, permissions.yandexDisk.viewScope]);
  const delivery = useDocumentDeliveryOwner(deliveryScope);
  const leaveInvoiceCard = (leave: () => void) => {
    financialReads.cancel();
    editorDraftOwner.invalidate();
    printOwner.invalidate();
    delivery.invalidate();
    caseCreation.invalidate();
    invoiceWriteOwner.invalidate();
    leave();
  };
  const yandexDiskUploading = delivery.kind === 'disk';
  useEffect(() => { setMessengerDeliveryOpen(null); setElectronicSignatureOpen(null); }, [delivery.scope]);
  const selectedLegalEntity = useMemo(
    () => legalEntities.find((entity) => String(entity.id) === form.legalEntityId) ?? null,
    [legalEntities, form.legalEntityId],
  );
  const selectedExpenseClient = useMemo(
    () => clients.find((client) => String(client.id) === form.expenseClientId) ?? null,
    [clients, form.expenseClientId],
  );
  const selectedExpenseLegalEntity = useMemo(
    () => legalEntities.find((entity) => String(entity.id) === form.expenseLegalEntityId) ?? null,
    [legalEntities, form.expenseLegalEntityId],
  );
  const { clientId: caseOwnerClientIdNumber, legalEntityId: caseOwnerLegalEntityIdNumber,
    key: caseOwnerKey, usesExpenseOwner } = resolveInvoiceCaseOwner(form);
  const canReadCaseOptions = (isAdmin || permissions.cases.canView)
    && (isAdmin || permissions.accounts.canView || mode === 'create' && permissions.accounts.canCreate);
  const { epoch: caseReadEpoch, actor: caseReadActor, authenticated: caseReadAuthenticated } = captureAuthSessionIdentity();
  const caseReadSession = useMemo(() => ({ epoch: caseReadEpoch, actor: caseReadActor, authenticated: caseReadAuthenticated }), [caseReadEpoch, caseReadActor, caseReadAuthenticated]);
  const caseReadScope = JSON.stringify([open, mode, invoice?.id, presentation, caseOwnerKey, form.type,
    currentUser?.id, currentUser?.role?.id, currentUser?.role?.name, canReadCaseOptions,
    permissions.cases.viewScope, permissions.accounts.viewScope, caseReadSession]);
  const { capture: captureCaseReadOwner, isCurrent: isCaseReadOwnerCurrent } = useAsyncOperationOwner(caseReadScope);
  const caseReadOwnerAtRender = captureCaseReadOwner();
  // Clear fetched names/errors before painting a different permission or login context.
  // Selected IDs and the invoice's saved links are not rewritten here.
  useLayoutEffect(() => {
    setClientCaseOptions([]);
    setClientCasesLoading(false);
    setClientCasesError(null);
    setClientCasesLoadedOwnerKey('');
    setCaseDropdownOpen(false);
  }, [caseReadScope]);
  const canCreateRelatedCase = (isAdmin || permissions.cases.canCreate)
    && (isAdmin || (mode === 'edit' ? permissions.accounts.canEdit : permissions.accounts.canCreate));
  const caseCreation = useDocumentDeliveryOwner(JSON.stringify([open, mode, invoice?.id, presentation, createCaseOpen,
    caseOwnerKey, form.type, currentUser?.id, currentUser?.role?.id, currentUser?.role?.name,
    canCreateRelatedCase, permissions.cases.viewScope, permissions.accounts.viewScope]));
  const selectedResponsibleSource = usesExpenseOwner
    ? selectedExpenseClient ?? selectedExpenseLegalEntity
    : selectedClient ?? selectedLegalEntity;
  const counterpartyBalanceOwnerLabel = form.legalEntityId ? 'юрлица' : 'клиента';
  const selectedCounterpartyName = selectedClient?.name ?? (selectedLegalEntity ? getLegalEntityDisplayName(selectedLegalEntity) : '');
  const selectedExpenseCounterpartyName = selectedExpenseClient?.name
    ?? (selectedExpenseLegalEntity ? getLegalEntityDisplayName(selectedExpenseLegalEntity) : '');

  const selectedCounterpartyPickerValue = useMemo<CounterpartySelection[]>(() => {
    if (clientPickerMode === 'expense') {
      if (selectedExpenseClient) {
        return [{
          kind: 'client',
          id: selectedExpenseClient.id,
          name: selectedExpenseClient.name,
          subtitle: selectedExpenseClient.company ?? null,
          client: selectedExpenseClient,
        }];
      }

      if (selectedExpenseLegalEntity) {
        return [{
          kind: 'legalEntity',
          id: selectedExpenseLegalEntity.id,
          name: getLegalEntityDisplayName(selectedExpenseLegalEntity),
          subtitle: [selectedExpenseLegalEntity.inn ? `ИНН ${selectedExpenseLegalEntity.inn}` : '', selectedExpenseLegalEntity.kpp ? `КПП ${selectedExpenseLegalEntity.kpp}` : '']
            .filter(Boolean)
            .join(' · ') || selectedExpenseLegalEntity.fullName || null,
          legalEntity: selectedExpenseLegalEntity,
        }];
      }

      return [];
    }

    if (selectedClient) {
      return [{
        kind: 'client',
        id: selectedClient.id,
        name: selectedClient.name,
        subtitle: selectedClient.company ?? null,
        client: selectedClient,
      }];
    }

    if (selectedLegalEntity) {
      return [{
        kind: 'legalEntity',
        id: selectedLegalEntity.id,
        name: getLegalEntityDisplayName(selectedLegalEntity),
        subtitle: [selectedLegalEntity.inn ? `ИНН ${selectedLegalEntity.inn}` : '', selectedLegalEntity.kpp ? `КПП ${selectedLegalEntity.kpp}` : '']
          .filter(Boolean)
          .join(' · ') || selectedLegalEntity.fullName || null,
        legalEntity: selectedLegalEntity,
      }];
    }

    return [];
  }, [clientPickerMode, selectedClient, selectedExpenseClient, selectedExpenseLegalEntity, selectedLegalEntity]);
  const counterpartyLabel = isIncome ? 'Клиент' : 'Поставщик';
  const counterpartyObjectLabel = isIncome ? 'клиента' : 'поставщика';
  const counterpartyBlockTitle = isIncome ? 'Клиент и договор' : 'Поставщик и договор';
  const counterpartyPlaceholder = isIncome ? 'Выберите клиента' : 'Выберите поставщика';
  const counterpartyOpenCardLabel = isIncome ? 'Открыть карточку клиента' : 'Открыть карточку поставщика';
  const relatedInstallmentPlan = useMemo(
    () => cloneInstallmentPlan(deriveInstallmentPlanFromPayments(visibleRelatedPayments, invoice?.hasTerminationReplacementSchedule, invoice?.invoiceEntityId ?? null)),
    [invoice?.hasTerminationReplacementSchedule, invoice?.invoiceEntityId, visibleRelatedPayments],
  );
  const editorDraftOwner = useDocumentDeliveryOwner(JSON.stringify([open, mode, presentation,
    invoice?.invoiceEntityId ?? invoice?.id ?? null, currentUser?.id, currentUser?.role?.id, currentUser?.role?.name,
    permissions.accounts, permissions.payments, defaultClientId, defaultLegalEntityId,
    defaultExpenseClientId, defaultExpenseLegalEntityId, defaultClientCaseId]));
  const canReadFinancialContext = isAdmin || (mode === 'edit' ? permissions.accounts.canView : permissions.accounts.canCreate);
  const canReadCounterpartyBalance = isAdmin || permissions.payments.viewScope === 'all'
    && (form.legalEntityId ? permissions.legalEntities.canView : permissions.clients.canView);
  const creationCredit = useInvoiceCreationCredit({
    owner: editorDraftOwner,
    enabled: open && mode === 'create' && isIncome && canViewPayments && canReadCounterpartyBalance
      && (isAdmin || permissions.accounts.canView && permissions.accounts.canCreate && permissions.payments.canEdit)
      && (form.status === 'Pending' || form.status === 'Overdue') && !form.paidDate,
    clientId: form.clientId ? Number(form.clientId) : null,
    legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
    sellerCompanyId: sellerSelection.companyId, sellerBranchId: sellerSelection.branchId,
    invoiceAmount: parseMoneyInput(form.amount),
  });
  const retry = createRetry?.owner.isCurrent() ? createRetry : null;
  const pendingCreate = retry?.kind === 'create' ? retry.payload : null;
  const pendingCopy = retry?.kind === 'copy' ? retry.payload : null;
  const financialReads = useInvoiceFinancialReads({
    owner: { scope: JSON.stringify([editorDraftOwner.scope, invoice?.auditUpdatedAt, permissions.clients, permissions.legalEntities]), capture: editorDraftOwner.capture },
    balanceEnabled: open && mode === 'edit' && canReadFinancialContext && canViewPayments && canReadCounterpartyBalance && !pageViewMode && isIncome,
    movementsEnabled: open && canReadFinancialContext && canViewPayments && mode === 'edit' && !pageViewMode,
    clientId: form.clientId ? Number(form.clientId) : null, legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
    invoiceId: invoice?.invoiceEntityId ?? invoice?.id ?? null,
    paymentId: mode === 'edit' && invoice && Number(form.clientId || 0) === Number(invoice.clientId || 0)
      && Number(form.legalEntityId || 0) === Number(invoice.legalEntityId || 0) ? invoice.id : undefined,
  });
  const linkedMoneyOperations = financialReads.movements;
  const linkedMoneyOperationsLoading = financialReads.movementsLoading;
  const linkedMoneyOperationsError = financialReads.movementsError;
  const counterpartyBalanceLoading = financialReads.balanceLoading;
  const positiveCounterpartyBalance = Math.max(financialReads.balance?.balance ?? 0, 0);
  const showCounterpartyBalanceNotice = isIncome && (counterpartyBalanceLoading || positiveCounterpartyBalance > 0 || Boolean(financialReads.balanceError));
  const editorSource = useMemo<InvoiceEditorContent>(() => ({
    form: normalizeInvoiceToForm(invoice, defaultClientId, defaultLegalEntityId, defaultResponsibleId, defaultType,
      defaultExpenseClientId, defaultExpenseLegalEntityId, profileTimeZoneIdRef.current),
    lineItems: normalizeLineItems(invoice?.lineItems, invoice?.amount),
    selectedActs: normalizeInvoiceActs(invoice),
    selectedClientCaseIds: normalizeInvoiceClientCaseIds(invoice, defaultClientCaseId),
    sellerSelection: { companyId: null, branchId: null },
  }), [invoice, defaultClientId, defaultLegalEntityId, defaultResponsibleId, defaultType,
    defaultExpenseClientId, defaultExpenseLegalEntityId, defaultClientCaseId]);
  const editorSourceKey = useMemo(() => invoiceEditorContentKey(editorSource), [editorSource]);
  const editorContentKey = useMemo(() => invoiceEditorContentKey({ form, lineItems, selectedActs, selectedClientCaseIds, sellerSelection }),
    [form, lineItems, selectedActs, selectedClientCaseIds, sellerSelection]);
  const serverPlanKey = useMemo(() => invoiceEditorPlanKey(relatedInstallmentPlan), [relatedInstallmentPlan]);
  const localPlanKey = useMemo(() => invoiceEditorPlanKey(installmentPlan), [installmentPlan]);
  const planConfirmed = canViewPayments && !paymentsLoading && !paymentsError && !invoicePairStale;
  const installmentReadBlocked = mode === 'edit' && !planConfirmed;
  const expectedInstallmentPayments = useMemo(() => relatedPayments
    .filter(row => invoice?.invoiceEntityId && row.invoiceId === invoice.invoiceEntityId && row.id !== invoice.id)
    .map(row => ({
      id: row.id, date: toDateInputValue(row.date), plannedDate: toDateInputValue(row.plannedDate || row.date),
      amount: row.amount, paidAmount: row.paidAmount ?? 0, isPaid: row.isPaid, status: row.status,
      paidDate: toDateInputValue(row.paidDate) || null, lastPaymentDate: toDateInputValue(row.lastPaymentDate) || null,
    }))
    .sort((left, right) => left.id - right.id),
  [invoice?.id, invoice?.invoiceEntityId, relatedPayments]);
  const installmentReadKey = useMemo(() => JSON.stringify([serverPlanKey, expectedInstallmentPayments]),
    [serverPlanKey, expectedInstallmentPayments]);
  const hydratedEditor = useRef<{ scope: string; source: string; plan: string } | null>(null);
  const resumeDraftConsumed = useRef(false);
  const activeResumeDraft = useRef<InvoiceEditorDraftState | null>(null);
  const sameDraftOwner = hydratedEditor.current?.scope === editorDraftOwner.scope;
  const metadataConflict = sameDraftOwner && mode === 'edit' && hydratedEditor.current!.source !== editorSourceKey
    && editorContentKey !== hydratedEditor.current!.source && editorContentKey !== editorSourceKey;
  const planConflict = sameDraftOwner && mode === 'edit' && planConfirmed && installmentPlanTouched
    && hydratedEditor.current!.plan !== serverPlanKey && localPlanKey !== serverPlanKey;
  const editorConflict = Boolean(metadataConflict || planConflict);
  const editorReadsReady = !canViewPayments || planConfirmed;
  const invoiceAnnulled = mode === 'edit' && ((!!invoice && isAnnulledInvoice(invoice)) || isAnnulledInvoice(form));
  const draftState = { source: editorSourceKey, plan: serverPlanKey, conflict: editorConflict, ready: editorReadsReady, invoiceAnnulled,
    installmentReadKey: installmentReadBlocked ? null : installmentReadKey };
  const latestEditorDraft = useRef(draftState);
  latestEditorDraft.current = draftState;
  const captureEditorDraft = editorDraftOwner.capture;
  const canCreateInvoice = isAdmin || permissions.accounts.canCreate;
  const numberPreviewEnabled = open && mode === 'create' && !numberEditedManually && canCreateInvoice;
  const numberPreviewScope = JSON.stringify([editorDraftOwner.scope, form.date, numberPreviewEnabled, numberPreviewReload]);
  const { capture: captureNumberPreview, isCurrent: isNumberPreviewCurrent } = useAsyncOperationOwner(numberPreviewScope);
  const numberPreviewError = numberPreviewFailure?.scope === numberPreviewScope ? numberPreviewFailure.message : null;
  const canEditInvoice = (isAdmin || permissions.accounts.canEdit) && !invoiceAnnulled;
  const canDeleteInvoice = isAdmin || permissions.accounts.canDelete;
  const invoiceWriteOwner = useDocumentDeliveryOwner(JSON.stringify([editorDraftOwner.scope, invoice?.id, invoice?.invoiceEntityId,
    currentUser?.requiresFinancialActionReason, invoice?.cancelledAt]));
  const invoiceWrites = useRef(new Map<string, { operation: NonNullable<ReturnType<typeof invoiceWriteOwner.begin>> }>());
  const [, renderInvoiceWrites] = useState(0);
  const invoiceWriteMounted = useRef(true);
  useEffect(() => { invoiceWriteMounted.current = true; return () => { invoiceWriteMounted.current = false; }; }, []);
  const currentWriteKey = String(invoice?.id ?? 'new');
  const invoiceWriteBusy = invoiceWrites.current.has(currentWriteKey);
  const beginInvoiceWrite = (kind: string, allowed: boolean) => {
    if (!open || !allowed || submitting || invoiceWrites.current.has(currentWriteKey)) return null;
    const operation = invoiceWriteOwner.begin(kind);
    if (!operation) return null;
    const entry = { operation };
    invoiceWrites.current.set(currentWriteKey, entry); renderInvoiceWrites(value => value + 1);
    return { ...operation, finish: () => {
      if (invoiceWrites.current.get(currentWriteKey) !== entry) return;
      invoiceWrites.current.delete(currentWriteKey); operation.finish();
      if (invoiceWriteMounted.current) renderInvoiceWrites(value => value + 1);
    } };
  };
  useLayoutEffect(() => {
    setCancelDialogOpen(false); setCancelError(null); setCancelSubmitting(false);
    setCancelReason(''); setResumeCancelReason(false);
    setInstallmentModalOpen(false);
  }, [invoiceWriteOwner.scope]);
  const canRefreshOnReturn = open && mode === 'edit' && isPageMode && pageViewMode && canReadPrint
    && planConfirmed && !invoiceWriteBusy && !submitting && !cancelDialogOpen && !installmentModalOpen && !paymentPreviewOpen
    && !editorConflict && !installmentPlanTouched && editorContentKey === editorSourceKey;
  const returnRequest = useRef<AbortController | null>(null);
  const [returnPending, setReturnPending] = useState(false);
  const stopReturnRead = useCallback(() => {
    if (!returnRequest.current) return;
    returnRequest.current.abort();
    returnRequest.current = null;
    setReturnPending(false);
  }, []);
  const readReturnedInvoice = useCallback(async () => {
    if (!onInvoiceReturn || returnRequest.current) return;
    const request = new AbortController();
    returnRequest.current = request;
    setReturnPending(true);
    try {
      await onInvoiceReturn(request, () => {
        if (request.signal.aborted || returnRequest.current !== request) return;
        // Только принятая пара чтений позволяет заново открыть отмену.
        // Варианты заново определяет штатное открытие, переносим только причину.
        if (cancelDialogOpen) {
          setCancelDialogOpen(false);
          setResumeCancelReason(true);
        }
      });
    } finally {
      if (returnRequest.current === request) {
        returnRequest.current = null;
        setReturnPending(false);
      }
    }
  }, [onInvoiceReturn, cancelDialogOpen]);
  // Ручной повтор пары после ошибки тоже не должен догонять другой экран или черновик.
  useLayoutEffect(() => stopReturnRead, [stopReturnRead, onInvoiceReturn, invoiceWriteOwner.scope, pageViewMode,
    editorContentKey, localPlanKey, invoiceWriteBusy, submitting, cancelDialogOpen, installmentModalOpen, paymentPreviewOpen]);
  useLayoutEffect(() => {
    const watchCancellation = cancelDialogOpen && !cancelSubmitting && !invoiceWriteBusy && !submitting;
    if ((!canRefreshOnReturn && !watchCancellation) || !onInvoiceReturn) return;
    let away = document.visibilityState === 'hidden';
    const leave = () => {
      away = true;
      if (watchCancellation) {
        stopReturnRead();
        onInvoicePairStale?.();
      }
    };
    const resume = () => {
      if (!away || document.visibilityState !== 'visible') return;
      away = false;
      if (!watchCancellation) void readReturnedInvoice();
    };
    const changed = () => document.visibilityState === 'hidden' ? leave() : resume();
    if (watchCancellation && away) leave();
    window.addEventListener('blur', leave);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', changed);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', changed);
    };
  }, [canRefreshOnReturn, onInvoiceReturn, readReturnedInvoice, invoiceWriteOwner.scope, cancelDialogOpen,
    cancelSubmitting, invoiceWriteBusy, submitting, stopReturnRead, onInvoicePairStale]);
  // Подтверждённое действие в просмотре не является несохранённой правкой.
  // Синхронизируем только подтверждённые поля, которые меняет само действие.
  const syncConfirmedStatus = (updated: Invoice, changes: Partial<Pick<Invoice, 'status' | 'workflowStatus'>>) => {
    if (!pageViewMode || !invoice || updated?.id !== invoice.id || updated.invoiceEntityId !== invoice.invoiceEntityId
      || editorConflict || installmentPlanTouched || editorContentKey !== editorSourceKey) return;
    onStatusConfirmed?.(changes);
  };
  const refreshAfterInvoiceWrite = async (operation: { isCurrent: () => boolean }) => {
    if (!operation.isCurrent()) throw new StaleUiOperationError();
    await awaitOwnedUiResult(async () => {
      await onRefreshRequested?.();
      if (!operation.isCurrent()) throw new StaleUiOperationError();
      await financialReads.refreshAfterWrite();
    }, operation.isCurrent);
  };

  const applyEditorContent = useCallback((content: InvoiceEditorContent) => {
    setForm(content.form);
    setSellerSelection(content.sellerSelection ?? { companyId: null, branchId: null });
    setLineItems(content.lineItems);
    setVatColumnVisible(initialVatColumnVisible(content.lineItems, vatColumnKey));
    setSelectedActs(content.selectedActs);
    setSelectedClientCaseIds(content.selectedClientCaseIds);
    lastAutoContractClientIdRef.current = content.form.contractId ? content.form.clientId : '';
  }, [vatColumnKey]);
  const reloadCurrentEditor = async () => {
    if (!open || !canReadPrint || submitting || !latestEditorDraft.current.ready) return;
    const operation = editorDraftOwner.begin('reload-draft');
    if (!operation) return;
    const source = editorSourceKey; const plan = serverPlanKey;
    try {
      const accepted = await confirm({ title: 'Загрузить актуальный счёт?',
        description: 'Несохранённые правки будут заменены данными счёта, полученными с сервера.',
        confirmLabel: 'Загрузить', cancelLabel: 'Оставить мои правки' });
      if (!accepted || !operation.isCurrent() || !latestEditorDraft.current.ready
        || latestEditorDraft.current.source !== source || latestEditorDraft.current.plan !== plan) return;
      hydratedEditor.current = { scope: editorDraftOwner.scope, source, plan };
      applyEditorContent(editorSource);
      setInstallmentPlan(cloneInstallmentPlan(relatedInstallmentPlan));
      setInstallmentPlanTouched(false);
      setLocalError(null);
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить актуальный счёт.'));
    } finally { operation.finish(); }
  };
  const selectedResponsibleId = form.responsibleIds[0] ?? '';
  const contractOwnerKey = form.clientId ? `client:${form.clientId}` : `legal:${form.legalEntityId}`;
  const contractListIsCurrent = contractsLoadedClientId === contractOwnerKey;
  const submittedLines = useMemo(() => lineItems.filter(isInvoicePosition), [lineItems]);
  const canClearCompanyContract = mode === 'create' && !form.clientId && !!form.legalEntityId && !!form.contractId
    && !lineItems.some(isBillingTaskLine);
  // A manual invoice can consist of an amount alone. Once it lists services or tasks,
  // a priced row must never count in the total while being left out of the payload.
  const incompleteInvoiceLine = mode === 'create' && submittedLines.length !== lineItems.length
    && lineItems.some(row => !isInvoicePosition(row) && (isBillingTaskLine(row) || row.name.trim()
      || (submittedLines.length > 0 && parseMoneyInput(row.price) !== 0)));
  // A failed or paginated lookup is not evidence that the stored link was removed.
  const selectedContract = useMemo(
    () => contractListIsCurrent ? contractOptions.find((contract) => String(contract.id) === form.contractId) ?? null : null,
    [contractListIsCurrent, contractOptions, form.contractId],
  );
  const linkedContractLabel = selectedContract ? formatContractSidebarLabel(selectedContract) : 'Договор из счёта';
  const selectedContractPreview = contractPreviewDetails ?? contractPreviewSeed;
  const selectedPaymentPreview = paymentPreviewDetails ?? paymentPreviewSeed;
  const selectedPaymentPreviewInstallment = selectedPaymentPreview
    ? parseInstallmentPaymentMetadata(selectedPaymentPreview.systemNotes)
    : null;
  const selectedPaymentPreviewExpectedDate = selectedPaymentPreview
    ? resolveRelatedPaymentExpectedDate(selectedPaymentPreview)
    : '';
  const selectedPaymentPreviewActualDate = selectedPaymentPreview
    ? resolveRelatedPaymentActualDate(selectedPaymentPreview)
    : '';
  const defaultContractClients = useMemo<ContractClient[]>(
    () =>
      selectedClient
        ? [
            {
              id: selectedClient.id,
              name: selectedClient.name,
              company: selectedClient.company,
              clientStatusId: selectedClient.clientStatusId ?? null,
              clientStatus: selectedClient.clientStatus ?? null,
            },
          ]
        : [],
    [selectedClient],
  );
  const responsibleOptions = useMemo(() => {
    const options = [...responsibles];
    const hasSelectedResponsible = options.some(
      (responsible) => String(responsible.id) === selectedResponsibleId,
    );

    if (!hasSelectedResponsible && selectedResponsibleId) {
      const fallbackLabel =
        invoice?.responsibles?.find((responsible) => String(responsible.id) === selectedResponsibleId)
          ?.fullName
        ?? (selectedResponsibleSource?.responsibleUserId
          && String(selectedResponsibleSource.responsibleUserId) === selectedResponsibleId
            ? selectedResponsibleSource.responsibleUserName
            : null)
        ?? `#${selectedResponsibleId}`;

      options.push({
        id: Number(selectedResponsibleId),
        fullName: fallbackLabel,
      });
    }

    return options
      .sort((left, right) => left.fullName.localeCompare(right.fullName, 'ru', { sensitivity: 'base' }))
      .map((responsible) => ({
        value: String(responsible.id),
        label: responsible.fullName,
      }));
  }, [
    invoice?.responsibles,
    responsibles,
    selectedResponsibleSource?.responsibleUserId,
    selectedResponsibleSource?.responsibleUserName,
    selectedResponsibleId,
  ]);
  const selectedClientCasesSummary = useMemo(() => {
    if (!selectedClientCaseIds.length) return '';
    return selectedClientCaseIds
      .map((id) => {
        const match = clientCaseOptions.find((item) => item.id === id) ?? null;
        return clientCaseLabel(match ?? {
          id,
          clientId: caseOwnerClientIdNumber,
          legalEntityId: caseOwnerLegalEntityIdNumber,
          title: '',
          status: '',
          createdAt: '',
        });
      })
      .join(', ');
  }, [clientCaseOptions, caseOwnerClientIdNumber, caseOwnerLegalEntityIdNumber, selectedClientCaseIds]);
  const selectedActsSummary = useMemo(
    () => selectedActs.map((item) => actLabel(item)).filter(Boolean).join(', '),
    [selectedActs],
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;

    async function loadInvoiceRules() {
      try {
        const response = await apiService.getInvoiceRulesSettings();
        if (!cancelled) {
          setInvoiceRules({
            maxClientCasesPerInvoice: Math.max(1, response.maxClientCasesPerInvoice || 1),
            maxActsPerInvoice: Math.max(1, response.maxActsPerInvoice || 1),
          });
        }
      } catch {
        if (!cancelled) {
          setInvoiceRules({ maxClientCasesPerInvoice: 1, maxActsPerInvoice: 1 });
        }
      }
    }

    void loadInvoiceRules();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    let cancelled = false;

    async function loadContractsByOwner() {
      if (!open || (!form.clientId && !form.legalEntityId)) {
        setContractOptions([]);
        setContractsError(null);
        setContractsLoadedClientId('');
        return;
      }

      const clientId = Number.parseInt(form.clientId, 10);
      const legalEntityId = Number.parseInt(form.legalEntityId, 10);
      const hasClientId = Number.isFinite(clientId) && clientId > 0;
      const hasLegalEntityId = Number.isFinite(legalEntityId) && legalEntityId > 0;
      if (!hasClientId && !hasLegalEntityId) {
        setContractOptions([]);
        setContractsError(null);
        setContractsLoadedClientId('');
        return;
      }

      const requestRevision = contractOptionsRevisionRef.current;
      const requestOwnerKey = hasClientId ? `client:${clientId}` : `legal:${legalEntityId}`;
      setContractsLoading(true);
      setContractsError(null);
      setContractsLoadedClientId('');
      try {
        const response = await apiService.getContracts({
          clientId: hasClientId ? clientId : undefined,
          legalEntityId: !hasClientId && hasLegalEntityId ? legalEntityId : undefined,
          page: 1,
          pageSize: 200,
          sortBy: 'createdAt',
          sortDir: 'desc',
        });
        if (!cancelled && requestRevision === contractOptionsRevisionRef.current) {
          setContractOptions(sortContractsByRecency(response.items ?? []));
          setContractsLoadedClientId(requestOwnerKey);
        }
      } catch (error) {
        if (!cancelled && requestRevision === contractOptionsRevisionRef.current) {
          setContractOptions([]);
          setContractsLoadedClientId(requestOwnerKey);
          setContractsError(error instanceof Error ? error.message : 'Не удалось загрузить договоры');
        }
      } finally {
        if (!cancelled) setContractsLoading(false);
      }
    }

    void loadContractsByOwner();
    return () => {
      cancelled = true;
      contractOptionsRevisionRef.current += 1;
    };
  }, [open, form.clientId, form.legalEntityId, invoice?.id]);

  useEffect(() => {
    if (!open || mode !== 'create' || !form.clientId || form.contractId || !contractListIsCurrent || contractOptions.length === 0) {
      return;
    }

    if (lastAutoContractClientIdRef.current === form.clientId) {
      return;
    }

    const latestContract = contractOptions[0];
    if (!latestContract) {
      return;
    }

    setForm((prev) => (
      prev.clientId === form.clientId && !prev.contractId
        ? { ...prev, contractId: String(latestContract.id) }
        : prev
    ));
    lastAutoContractClientIdRef.current = form.clientId;
  }, [contractListIsCurrent, contractOptions, form.clientId, form.contractId, mode, open]);

  const handleCreateContractFromInvoice = useCallback(async (payload: ContractInput) => {
    setCreateContractSubmitting(true);
    setCreateContractError(null);
    try {
      const revision = contractOptionsRevisionRef.current;
      const created = await apiService.createContract(payload);
      if (revision !== contractOptionsRevisionRef.current) {
        toast.success('Договор создан. Счёт изменился, поэтому договор не выбран.', 'Договоры');
        return;
      }
      contractOptionsRevisionRef.current += 1;
      setContractOptions((prev) => {
        const next = [created, ...prev.filter((contract) => contract.id !== created.id)];
        return sortContractsByRecency(next);
      });
      setContractsLoadedClientId(contractOwnerKey);
      setForm((prev) => ({ ...prev, contractId: String(created.id) }));
      lastAutoContractClientIdRef.current = form.clientId;
      setCreateContractOpen(false);
      toast.success('Договор создан и выбран в счете.', 'Договоры');
    } catch (error) {
      setCreateContractError(extractDisplayErrorMessage(error, 'Не удалось создать договор'));
    } finally {
      setCreateContractSubmitting(false);
    }
  }, [contractOwnerKey, form.clientId, toast]);

  useEffect(() => {
    let cancelled = false;

    async function loadClientCasesByClient() {
      const generation = ++clientCasesLoadGeneration.current;
      const owner = captureCaseReadOwner();
      const current = () => !cancelled && generation === clientCasesLoadGeneration.current
        && isCaseReadOwnerCurrent(owner) && isAuthSessionIdentityCurrent(caseReadSession);
      if (!open || !caseOwnerKey || !canReadCaseOptions || !caseReadSession.authenticated) {
        setClientCaseOptions([]);
        setClientCasesError(null);
        setClientCasesLoadedOwnerKey('');
        return;
      }

      const clientId = caseOwnerClientIdNumber ?? undefined;
      const legalEntityId = caseOwnerLegalEntityIdNumber ?? undefined;
      if ((!clientId || !Number.isFinite(clientId) || clientId <= 0)
        && (!legalEntityId || !Number.isFinite(legalEntityId) || legalEntityId <= 0)) {
        setClientCaseOptions([]);
        setClientCasesError(null);
        setClientCasesLoadedOwnerKey('');
        return;
      }

      setClientCasesLoading(true);
      setClientCasesError(null);
      setClientCasesLoadedOwnerKey('');
      try {
        const response = await apiService.getCases({
          clientId: clientId && clientId > 0 ? clientId : undefined,
          legalEntityId: legalEntityId && legalEntityId > 0 ? legalEntityId : undefined,
        });
        if (current()) {
          if (!Array.isArray(response) || !response.every(item => item && Number.isInteger(item.id) && item.id > 0
            && isClientCaseLinkedToOwner(item, caseOwnerClientIdNumber, caseOwnerLegalEntityIdNumber)))
            throw new Error('Не удалось подтвердить принадлежность списка дел. Откройте счёт повторно.');
          const nextOptions = [...(response ?? [])].sort(
            (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
          );
          setClientCaseOptions(nextOptions);
          setClientCasesLoadedOwnerKey(caseOwnerKey);
        }
      } catch (error) {
        if (current()) {
          setClientCaseOptions([]);
          setClientCasesLoadedOwnerKey('');
          setClientCasesError(error instanceof Error ? error.message : 'Не удалось загрузить дела');
        }
      } finally {
        if (current()) setClientCasesLoading(false);
      }
    }

    void loadClientCasesByClient();
    return () => {
      cancelled = true;
    };
  }, [open, caseOwnerClientIdNumber, caseOwnerLegalEntityIdNumber, caseOwnerKey, caseReadScope,
    captureCaseReadOwner, isCaseReadOwnerCurrent, caseReadSession, canReadCaseOptions]);

  useEffect(() => {
    if (!open) {
      return;
    }

    setSelectedClientCaseIds((prev) => {
      const next = filterClientCaseIdsForOwner(
        prev,
        clientCaseOptions,
        caseOwnerClientIdNumber,
        caseOwnerLegalEntityIdNumber,
      );

      return next.length === prev.length && next.every((id, index) => id === prev[index])
        ? prev
        : next;
    });
  }, [
    caseOwnerClientIdNumber,
    caseOwnerKey,
    caseOwnerLegalEntityIdNumber,
    clientCaseOptions,
    clientCasesLoadedOwnerKey,
    open,
  ]);

  useLayoutEffect(() => {
    if (!open) {
      hydratedEditor.current = null;
      activeResumeDraft.current = null;
      return;
    }
    const previous = hydratedEditor.current;
    const newOwner = previous?.scope !== editorDraftOwner.scope;
    if (!newOwner) {
      if (previous.source === editorSourceKey) return;
      // Keep the entire draft when server values differ; never merge financial links by guesswork.
      if (editorContentKey !== previous.source && editorContentKey !== editorSourceKey) return;
      hydratedEditor.current = { ...previous, source: editorSourceKey };
      if (editorContentKey === editorSourceKey) return;
      applyEditorContent(editorSource);
      return;
    }
    const restoredDraft = !resumeDraftConsumed.current && resumeDraft?.mode === mode
      && (resumeDraft.invoiceId ?? null) === (invoice?.id ?? null) ? resumeDraft : null;
    const origin = pinInvoice?.baseline(restoredDraft);
    hydratedEditor.current = {
      scope: editorDraftOwner.scope,
      source: origin?.source ?? editorSourceKey,
      plan: origin?.plan ?? serverPlanKey,
    };
    resumeDraftConsumed.current = true;
    activeResumeDraft.current = restoredDraft;
    applyEditorContent(restoredDraft ? { ...restoredDraft,
      form: { ...restoredDraft.form, workflowStatus: restoredDraft.form.workflowStatus ?? 'Draft' },
    } : editorSource);
    setActOptions(normalizeInvoiceActs(invoice));
    setClientCaseOptions(normalizeInvoiceClientCases(invoice));
    setClientCasesLoadedOwnerKey('');
    setCaseDropdownOpen(false);
    setCreateCaseOpen(false);
    setActDropdownOpen(false);
    setActsError(null);
    setClientCasesError(null);
    setCreateActError(null);
    setLocalError(null);
    setInstallmentPlan(cloneInstallmentPlan(origin?.planTouched
      ? restoredDraft?.installmentPlan ?? null
      : restoredDraft?.installmentPlan ?? relatedInstallmentPlan));
    setInstallmentModalOpen(false);
    setInstallmentPlanTouched(origin?.planTouched ?? Boolean(restoredDraft?.installmentPlan));
    setNumberEditedManually(Boolean(restoredDraft?.form?.number));
    setPageViewMode(presentation === 'page' && mode === 'edit' ? restoredDraft?.pageViewMode ?? true : false);
  }, [open, editorDraftOwner.scope, editorSource, editorSourceKey, editorContentKey, serverPlanKey,
    applyEditorContent, resumeDraft, pinInvoice, invoice, relatedInstallmentPlan, presentation, mode]);

  useEffect(() => {
    if (!open || invoice || activeResumeDraft.current) {
      defaultDateRef.current = defaultDate;
      return;
    }

    setForm((current) => (
      current.date === defaultDateRef.current ? { ...current, date: defaultDate } : current
    ));
    setDraftAct((current) => (
      current.date === defaultDateRef.current ? { ...current, date: defaultDate } : current
    ));
    setCancelRefundDate((current) => (
      current === defaultDateRef.current ? defaultDate : current
    ));
    defaultDateRef.current = defaultDate;
  }, [defaultDate, invoice, open, editorDraftOwner.scope]);

  useEffect(() => {
    if (!open || !planConfirmed || hydratedEditor.current?.scope !== editorDraftOwner.scope) return;
    if (installmentPlanTouched) {
      if (localPlanKey === serverPlanKey) hydratedEditor.current.plan = serverPlanKey;
      return;
    }
    hydratedEditor.current.plan = serverPlanKey;
    setInstallmentPlan(cloneInstallmentPlan(relatedInstallmentPlan));
  }, [open, planConfirmed, editorDraftOwner.scope, relatedInstallmentPlan, installmentPlanTouched, localPlanKey, serverPlanKey]);

  // Не показываем старые строки или ложную пустую группу рядом с уже обновлёнными суммами.
  useLayoutEffect(() => {
    setDisplayPayments((prev) => (
      prev.length === visibleRelatedPayments.length
        && prev.every((payment, index) => payment === visibleRelatedPayments[index])
        ? prev
        : visibleRelatedPayments
    ));
  }, [visibleRelatedPayments]);

  useEffect(() => {
    if (!open || mode !== 'create') return;

    const nextAutoResponsibleId = selectedResponsibleSource?.responsibleUserId
      ? String(selectedResponsibleSource.responsibleUserId)
      : defaultResponsibleId
        ? String(defaultResponsibleId)
        : '';

    setForm((prev) => {
      const currentResponsibleId = prev.responsibleIds[0] ?? '';
      const shouldReplace =
        !currentResponsibleId || currentResponsibleId === lastAutoResponsibleIdRef.current;

      if (!shouldReplace) {
        lastAutoResponsibleIdRef.current = nextAutoResponsibleId;
        return prev;
      }

      lastAutoResponsibleIdRef.current = nextAutoResponsibleId;
      if (currentResponsibleId === nextAutoResponsibleId) {
        return prev;
      }

      return {
        ...prev,
        responsibleIds: nextAutoResponsibleId ? [nextAutoResponsibleId] : [],
      };
    });
  }, [defaultResponsibleId, mode, open, selectedResponsibleSource?.responsibleUserId]);

  useEffect(() => {
    if (!errorMessage) {
      lastErrorToastRef.current = null;
      return;
    }

    if (lastErrorToastRef.current === errorMessage) {
      return;
    }

    toast.error(
      errorMessage,
      mode === 'edit' ? 'Не удалось обновить счет' : 'Не удалось создать счет',
    );
    lastErrorToastRef.current = errorMessage;
  }, [errorMessage, mode, toast]);

  useEffect(() => {
    if (!localError) {
      lastLocalErrorToastRef.current = null;
      return;
    }

    if (lastLocalErrorToastRef.current === localError) {
      return;
    }

    toast.error(localError, 'Проверьте данные счета');
    lastLocalErrorToastRef.current = localError;
  }, [localError, toast]);

  useEffect(() => {
    if (!numberPreviewEnabled || !/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return;
    const owner = captureEditorDraft();
    if (!owner) return;
    const epoch = captureNumberPreview();
    const requestedDate = form.date;
    let cancelled = false;
    const current = () => !cancelled && owner.isCurrent() && isNumberPreviewCurrent(epoch);
    setNumberPreviewFailure(null);
    setForm((previous) => {
      if (!current() || previous.date !== requestedDate || !previous.number) return previous;
      return { ...previous, number: '' };
    });

    async function loadNextNumber() {
      try {
        const next = await apiService.getNextInvoiceNumber(fromInputToApiDate(requestedDate) ?? requestedDate);
        if (!current()) return;
        if (next.year !== Number(requestedDate.slice(0, 4)) || !next.nextNumber?.trim()) {
          throw new Error('Не удалось подтвердить номер счёта для выбранной даты.');
        }
        setForm((previous) => {
          if (!current() || previous.date !== requestedDate) return previous;
          return { ...previous, number: next.nextNumber.trim() };
        });
      } catch (error) {
        if (current()) {
          setNumberPreviewFailure({
            scope: numberPreviewScope,
            message: extractDisplayErrorMessage(error, 'Не удалось подобрать номер счёта.'),
          });
        }
      }
    }

    void loadNextNumber();
    return () => {
      cancelled = true;
    };
  }, [numberPreviewEnabled, numberPreviewScope, form.date, captureEditorDraft, captureNumberPreview, isNumberPreviewCurrent]);

  const closeContractPreview = useCallback(() => {
    contractPreviewRequestRef.current += 1;
    setContractPreviewOpen(false);
    setContractPreviewSeed(null);
    setContractPreviewDetails(null);
    setContractPreviewLoading(false);
    setContractPreviewError(null);
  }, []);

  const openContractPreview = useCallback(async (contractIdRaw: string | number | null | undefined, seed?: Contract | null) => {
    const contractId = typeof contractIdRaw === 'number'
      ? contractIdRaw
      : Number.parseInt(String(contractIdRaw ?? ''), 10);

    if (!Number.isFinite(contractId) || contractId <= 0) {
      return;
    }

    setContractPreviewOpen(true);
    setContractPreviewSeed(seed ?? null);
    setContractPreviewDetails(null);
    setContractPreviewError(null);

    const requestId = contractPreviewRequestRef.current + 1;
    contractPreviewRequestRef.current = requestId;
    setContractPreviewLoading(true);

    try {
      const freshContract = await apiService.getContract(contractId);
      if (contractPreviewRequestRef.current !== requestId) return;
      setContractPreviewDetails(freshContract);
    } catch (error) {
      if (contractPreviewRequestRef.current !== requestId) return;
      setContractPreviewError(extractDisplayErrorMessage(error, 'Не удалось загрузить договор.'));
    } finally {
      if (contractPreviewRequestRef.current === requestId) {
        setContractPreviewLoading(false);
      }
    }
  }, []);

  const closePaymentPreview = useCallback(() => {
    paymentPreviewRequestRef.current += 1;
    setPaymentPreviewOpen(false);
    setPaymentPreviewSeed(null);
    setPaymentPreviewDetails(null);
    setPaymentPreviewLoading(false);
    setPaymentPreviewError(null);
  }, []);

  const openPaymentPreview = useCallback(async (payment: Payment) => {
    setPaymentPreviewOpen(true);
    setPaymentPreviewSeed(payment);
    setPaymentPreviewDetails(null);
    setPaymentPreviewError(null);

    if (!(typeof payment.id === 'number' && payment.id > 0)) {
      setPaymentPreviewLoading(false);
      return;
    }

    const requestId = paymentPreviewRequestRef.current + 1;
    paymentPreviewRequestRef.current = requestId;
    setPaymentPreviewLoading(true);

    try {
      const freshPayment = await apiService.getPayment(payment.id);
      if (paymentPreviewRequestRef.current !== requestId) return;
      setPaymentPreviewDetails(freshPayment);
    } catch (error) {
      if (paymentPreviewRequestRef.current !== requestId) return;
      setPaymentPreviewError(extractDisplayErrorMessage(error, 'Не удалось загрузить платеж.'));
    } finally {
      if (paymentPreviewRequestRef.current === requestId) {
        setPaymentPreviewLoading(false);
      }
    }
  }, []);

  const openInvoiceManagedPaymentEditor = useCallback((payment: Payment) => {
    if (onEditRelatedPayment) {
      onEditRelatedPayment(payment);
      return;
    }
    void openPaymentPreview(payment);
  }, [onEditRelatedPayment, openPaymentPreview]);

  useEffect(() => {
    if (!open) {
      closeContractPreview();
      closePaymentPreview();
    }
  }, [closeContractPreview, closePaymentPreview, open]);

  useEffect(() => {
    const total = calculateLineItemsTotal(lineItems);
    setForm((prev) => (prev.amount === total ? prev : { ...prev, amount: total }));
  }, [lineItems, calculateLineItemsTotal]);

  useEffect(() => {
    if (!unitOptions.length || !canUseCurrentReferences()) return;
    setLineItems((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        if (item.unit.trim()) return item;
        changed = true;
        return { ...item, unit: unitOptions[0] };
      });
      return changed ? next : prev;
    });
  }, [unitOptions, canUseCurrentReferences]);

  useEffect(() => {
    if (!sortedServices.length || !canUseCurrentReferences()) return;

    setLineItems((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        // A catalogue refresh cannot establish a new link on a saved line.
        const template = mode === 'edit' ? getServiceTemplateById(item.serviceId) : resolveLineItemTemplate(item);
        const nextCategoryId = item.serviceCategoryId || (template?.categoryId ? String(template.categoryId) : '');
        const nextServiceId = item.serviceId || (template ? String(template.id) : '');
        if (item.serviceCategoryId === nextCategoryId && item.serviceId === nextServiceId) return item;
        changed = true;
        return {
          ...item,
          serviceCategoryId: nextCategoryId,
          serviceId: nextServiceId,
        };
      });
      return changed ? next : prev;
    });
  }, [mode, getServiceTemplateById, resolveLineItemTemplate, sortedServices.length, canUseCurrentReferences]);

  const updateLineItem = (id: string, patch: Partial<LineItem>) => {
    setLineItems((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...patch } : item));
      setForm((current) => ({ ...current, amount: calculateLineItemsTotal(next) }));
      return next;
    });
  };

  useEffect(() => {
    if (!scrollToAddedItem.current) return;
    scrollToAddedItem.current = false;
    const viewport = lineItemsViewport.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [lineItems.length]);

  const addLineItem = () => {
    scrollToAddedItem.current = true;
    setLineItems((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${prev.length}`,
        sourceLineId: null,
        name: '',
        quantity: '1',
        unit: unitOptions[0] || 'шт',
        price: formatMoneyDisplayValue(0),
        vatRate: '',
        serviceCategoryId: '',
        serviceId: '',
      },
    ]);
  };

  const removeLineItem = async (id: string) => {
    const owner = captureEditorDraft();
    const row = lineItems.find(item => item.id === id);
    if (!owner || !row) return;
    const taskLine = mode === 'create' && isBillingTaskLine(row);
    const accepted = await confirm({
      title: 'Удалить позицию',
      description: taskLine
        ? 'Задача останется без счёта. После удаления проверьте описание счёта и выбранные дела.'
        : 'Точно ли хотите удалить позицию?',
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!accepted || !owner.isCurrent()) return;

    setLineItems((prev) => {
      if (!prev.includes(row) || (prev.length === 1 && mode !== 'create')) return prev;
      const next = prev.length === 1 ? normalizeLineItems() : prev.filter(item => item.id !== id);
      const previousDescription = taskLine && row.taskDescription ? taskInvoiceDescription(prev) : '';
      setForm(current => ({
        ...current,
        amount: calculateLineItemsTotal(next),
        description: previousDescription && previousDescription === current.description
          ? taskInvoiceDescription(next) : current.description,
      }));
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;

    async function loadActsByClient() {
      if (!open || (!form.clientId && !form.legalEntityId)) {
        setActOptions([]);
        setActsError(null);
        return;
      }

      setActsLoading(true);
      try {
        const response = await apiService.getActs({
          page: 1,
          pageSize: 200,
          sortBy: 'date',
          sortDir: 'desc',
          clientId: form.clientId ? Number(form.clientId) : undefined,
          legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : undefined,
        });
        if (cancelled) return;

        const items = response.items ?? [];
        setActOptions(items.map((act) => ({
          id: act.id,
          number: act.number,
          title: act.title ?? undefined,
          date: act.date,
          amount: act.amount,
          invoiceNumber: act.invoiceNumber ?? undefined,
          clientId: act.clientId ?? undefined,
          clientName: act.clientName ?? undefined,
          legalEntityId: act.legalEntityId ?? undefined,
          legalEntityName: act.legalEntityName ?? undefined,
          status: act.status,
        })));
        setActsError(null);
      } catch (err) {
        if (cancelled) return;
        setActsError(err instanceof Error ? err.message : 'Не удалось загрузить акты');
        setActOptions([]);
      } finally {
        if (!cancelled) {
          setActsLoading(false);
        }
      }
    }

    void loadActsByClient();
    return () => {
      cancelled = true;
    };
  }, [form.clientId, form.legalEntityId, open]);

  const handleActSelect = (act: ActOption) => {
    if (!selectedActs.some((item) => item.id === act.id) && selectedActs.length >= invoiceRules.maxActsPerInvoice) {
      toast.error(`В счёте можно выбрать не более ${invoiceRules.maxActsPerInvoice} акта(ов).`, 'Ограничение счёта');
      return;
    }

    setSelectedActs((prev) => (prev.some((item) => item.id === act.id) ? prev : [...prev, act]));
  };

  const removeSelectedAct = (actId: number) => {
    if (protectedActIds.has(actId)) return;
    setSelectedActs((prev) => prev.filter((item) => item.id !== actId));
  };

  const toggleAct = (act: ActOption) => {
    if (selectedActs.some((item) => item.id === act.id)) {
      removeSelectedAct(act.id);
      return;
    }

    handleActSelect(act);
  };

  const resetCasesIfOwnerChanges = (changes: Partial<FormState>) => {
    if (resolveInvoiceCaseOwner({ ...form, ...changes }).key === caseOwnerKey) return;
    setSelectedClientCaseIds([]);
    setClientCaseOptions([]);
    setClientCasesLoadedOwnerKey('');
    setCaseDropdownOpen(false);
    setCreateCaseOpen(false);
  };

  const handleTypeSelect = (nextType: PaymentKind) => {
    if (isTypeLocked) return;
    resetCasesIfOwnerChanges({ type: nextType });
    setForm((prev) => ({
      ...prev,
      type: nextType,
      expenseClientId: nextType === 'Income' ? '' : prev.expenseClientId,
      expenseLegalEntityId: nextType === 'Income' ? '' : prev.expenseLegalEntityId,
    }));
  };

  const openClientPicker = (mode: InvoiceCounterpartyPickerMode = 'main') => {
    if (!canSelectCounterparty) return;
    setClientPickerMode(mode);
    setClientPickerOpen(true);
  };

  const handleClientPick = (client: Client) => {
    const nextClientId = String(client.id);
    const clientChanged = form.clientId !== nextClientId;
    if (clientChanged || form.legalEntityId) {
      lastAutoContractClientIdRef.current = '';
      setSelectedActs([]);
      setActOptions([]);
      resetCasesIfOwnerChanges({ clientId: nextClientId, legalEntityId: '' });
      setCaseDropdownOpen(false);
      setActDropdownOpen(false);
    }
    setForm((prev) => ({
      ...prev,
      clientId: nextClientId,
      legalEntityId: '',
      contractId: clientChanged || prev.legalEntityId ? '' : prev.contractId,
    }));
    setClientPickerOpen(false);
  };

  const handleLegalEntityPick = (entity: LegalEntitySummary) => {
    const nextLegalEntityId = String(entity.id);
    const legalEntityChanged = form.legalEntityId !== nextLegalEntityId;
    setLocalError(null);
    if (legalEntityChanged || form.clientId) {
      lastAutoContractClientIdRef.current = '';
      setSelectedActs([]);
      setActOptions([]);
      resetCasesIfOwnerChanges({ clientId: '', legalEntityId: nextLegalEntityId });
      setCaseDropdownOpen(false);
      setActDropdownOpen(false);
    }
    setForm((prev) => ({
      ...prev,
      clientId: '',
      legalEntityId: nextLegalEntityId,
      contractId: legalEntityChanged || prev.clientId ? '' : prev.contractId,
    }));
    setClientPickerOpen(false);
  };

  const handleExpenseClientChange = (nextClientId: string) => {
    resetCasesIfOwnerChanges({ expenseClientId: nextClientId, expenseLegalEntityId: '' });
    setForm((prev) => ({
      ...prev,
      expenseClientId: nextClientId,
      expenseLegalEntityId: '',
    }));
  };

  const handleExpenseLegalEntityPick = (entity: LegalEntitySummary | null) => {
    const nextLegalEntityId = entity ? String(entity.id) : '';
    resetCasesIfOwnerChanges({ expenseClientId: '', expenseLegalEntityId: nextLegalEntityId });
    setForm((prev) => ({
      ...prev,
      expenseClientId: '',
      expenseLegalEntityId: nextLegalEntityId,
    }));
    setClientPickerOpen(false);
  };

  const handleClientCaseSelect = (clientCase: ClientCaseOption) => {
    if (!selectedClientCaseIds.includes(clientCase.id) && selectedClientCaseIds.length >= invoiceRules.maxClientCasesPerInvoice) {
      toast.error(`В счёте можно выбрать не более ${invoiceRules.maxClientCasesPerInvoice} дела(дел).`, 'Ограничение счёта');
      return;
    }

    setSelectedClientCaseIds((prev) => (prev.includes(clientCase.id) ? prev : [...prev, clientCase.id]));
  };

  const removeSelectedClientCase = (clientCaseId: number) => {
    setSelectedClientCaseIds((prev) => prev.filter((id) => id !== clientCaseId));
  };

  const toggleClientCase = (clientCaseId: number) => {
    if (selectedClientCaseIds.includes(clientCaseId)) {
      removeSelectedClientCase(clientCaseId);
      return;
    }

    const clientCase = clientCaseOptions.find((item) => item.id === clientCaseId);
    if (clientCase) {
      handleClientCaseSelect(clientCase);
    }
  };

  const handleCreateClientCase = async (patch: Partial<ClientCase>) => {
    const operation = open && createCaseOpen && canCreateRelatedCase ? caseCreation.begin('case') : null;
    if (!operation) throw new StaleUiOperationError();
    try {
      if (!caseOwnerClientIdNumber && !caseOwnerLegalEntityIdNumber) {
        throw new Error(isIncome ? 'Сначала выберите клиента' : 'Сначала выберите клиента, к которому относится расход');
      }

      const created = await awaitOwnedUiResult(() => apiService.createCase({
        clientId: caseOwnerClientIdNumber,
        legalEntityId: caseOwnerLegalEntityIdNumber,
        title: patch.title?.trim() ?? '',
        description: patch.description?.trim(),
        status: patch.status ?? 'Open',
        caseNumber: patch.caseNumber?.trim() ?? '',
        caseType: patch.caseType?.trim() ?? '',
        stage: patch.stage?.trim() ?? '',
        responsibleUserId: patch.responsibleUserId ?? null,
        startDate: patch.startDate ?? null,
        dueDate: patch.dueDate ?? null,
        feeAmount: patch.feeAmount ?? 0,
        priority: patch.priority ?? 'normal',
        courtName: patch.courtName?.trim() ?? '',
        courtCaseNumber: patch.courtCaseNumber?.trim() ?? '',
        courtUrl: patch.courtUrl?.trim() ?? '',
        nextHearingAt: patch.nextHearingAt ?? null,
        claimant: patch.claimant?.trim() ?? '',
        defendant: patch.defendant?.trim() ?? '',
        thirdParties: patch.thirdParties?.trim() ?? '',
        representatives: patch.representatives?.trim() ?? '',
        judgeName: patch.judgeName?.trim() ?? '',
        courtroom: patch.courtroom?.trim() ?? '',
        courtSecretaryContacts: patch.courtSecretaryContacts?.trim() ?? '',
        claimFiledAt: patch.claimFiledAt ?? null,
        appealDeadlineAt: patch.appealDeadlineAt ?? null,
        motionDeadlineAt: patch.motionDeadlineAt ?? null,
        objectionDeadlineAt: patch.objectionDeadlineAt ?? null,
        documentsSummary: patch.documentsSummary?.trim() ?? '',
        eventHistory: patch.eventHistory?.trim() ?? '',
        strategy: patch.strategy?.trim() ?? '',
      }), operation.isCurrent);
      if (!created || !Number.isInteger(created.id) || created.id <= 0
        || !isClientCaseLinkedToOwner(created, caseOwnerClientIdNumber, caseOwnerLegalEntityIdNumber))
        throw new Error('Не удалось подтвердить принадлежность созданного дела. Откройте список дел повторно.');

      // A list requested before this successful creation must not erase the new case.
      ++clientCasesLoadGeneration.current;
      setClientCasesLoading(false);
      setClientCaseOptions((prev) => {
        const next = [created, ...prev.filter((item) => item.id !== created.id)];
        return next.sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
      });
      onClientCaseCreated?.(created);
      setSelectedClientCaseIds((prev) => {
        if (prev.includes(created.id)) return prev;
        if (prev.length >= invoiceRules.maxClientCasesPerInvoice) {
          toast.error(`В счёте можно выбрать не более ${invoiceRules.maxClientCasesPerInvoice} дела(дел).`, 'Ограничение счёта');
          return prev;
        }

        return [...prev, created.id];
      });
      setCaseDropdownOpen(false);
      setCreateCaseOpen(false);
    } finally { operation.finish(); }
  };

  const inlineActScope = JSON.stringify([open, createActOpen, mode, invoice?.id, currentUser?.id, currentUser?.role, currentUser?.departmentId,
    permissions.acts, form.type, form.clientId, form.legalEntityId, form.expenseClientId, form.expenseLegalEntityId]);
  const inlineActOwner = useDocumentDeliveryOwner(inlineActScope);
  const creatingAct = inlineActOwner.busy;
  const submitInlineAct = async (payload: ActInput, options?: ActCreateOptions) => {
    const operation = open && createActOpen && (isAdmin || permissions.acts.canCreate) ? inlineActOwner.begin('create') : null;
    if (!operation) throw new StaleUiOperationError();
    setCreateActError(null);
    try {
      const created = await apiService.createAct(payload, options);
      if (!operation.isCurrent()) throw new StaleUiOperationError();
      if (invoice?.id && created.invoiceId !== invoice.id) {
        throw new Error(`Акт №${created.number} ранее сохранён для другого счёта. Откройте его в журнале актов.`);
      }
      const option: ActOption = {
        id: created.id,
        number: created.number,
        title: created.title ?? undefined,
        date: created.date,
        amount: created.amount,
        invoiceNumber: created.invoiceNumber ?? undefined,
        clientId: created.clientId ?? undefined,
        clientName: created.clientName ?? undefined,
        legalEntityId: created.legalEntityId ?? undefined,
        legalEntityName: created.legalEntityName ?? undefined,
        status: created.status,
      };

      setActOptions((prev) => [option, ...prev.filter((item) => item.id !== option.id)]);
      setSelectedActs((prev) => {
        if (prev.some((item) => item.id === option.id)) return prev;
        if (prev.length >= invoiceRules.maxActsPerInvoice) {
          toast.error(`В счёте можно выбрать не более ${invoiceRules.maxActsPerInvoice} акта(ов).`, 'Ограничение счёта');
          return prev;
        }

        return [...prev, option];
      });
      setActDropdownOpen(false);
      setCreateActOpen(false);
      setDraftAct({
        number: '',
        title: '',
        date: form.date || defaultDate,
        amount: form.amount,
        comment: '',
      });
      toast.success(actCreateSuccessMessage(created));
      acknowledgeCreatedAct(created);
      return created;
    } catch (err) {
      if (!operation.isCurrent()) throw new StaleUiOperationError();
      setCreateActError(err instanceof Error ? err.message : 'Не удалось создать акт');
      throw err;
    } finally {
      operation.finish();
    }
  };
  const actTitleRef = useRef<HTMLInputElement>(null);
  const actTitleErrorId = useId();
  const inlineTitleError = actTitleError(draftAct.title);
  const restoreInlineActDraft = (command: ActInput) => {
    if ((command.invoiceId ?? null) !== (invoice?.id ?? null)) throw new Error('Откройте создание акта из исходного счёта, чтобы исправить этот черновик.');
    setDraftAct({ number: '', title: command.title ?? '', date: command.date.slice(0, 10), amount: String(command.amount), comment: command.comment ?? '' });
  };
  const inlineActCreation = useActCreateRecovery(open && createActOpen && !onCreateActPage, inlineActOwner.scope, submitInlineAct, restoreInlineActDraft);
  const handleCreateAct = async () => {
    if (openActCreatePage()) return;
    if (inlineActCreation.blocked || inlineActCreation.busy) return;
    if (inlineTitleError) {
      actTitleRef.current?.focus();
      return;
    }
    const actAmount = parseMoneyInput(draftAct.amount || form.amount);
    if (!Number.isFinite(actAmount) || actAmount < 0) {
      setCreateActError(t('invoiceAmount') ?? 'Введите корректную сумму');
      return;
    }
    const linkedInvoiceId = typeof invoice?.id === 'number' && invoice.id > 0 ? invoice.id : undefined;
    const shouldBuildFromInvoice = Boolean(linkedInvoiceId && (invoice?.lineItems?.length ?? 0) > 0);
    try {
      await inlineActCreation.submit({
        number: '',
        title: draftAct.title.trim() || undefined,
        date: fromInputToApiDate(draftAct.date) ?? draftAct.date,
        amount: shouldBuildFromInvoice ? 0 : actAmount,
        creationMode: shouldBuildFromInvoice ? 'Full' : 'Manual',
        invoiceId: linkedInvoiceId,
        invoiceNumber: form.number.trim() || undefined,
        clientId: form.clientId ? Number(form.clientId) : null,
        legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
        contractId: form.contractId ? Number(form.contractId) : undefined,
        responsibleId: selectedResponsibleId ? Number(selectedResponsibleId) : undefined,
        counterpartyInn: invoice?.counterpartyInn?.trim() || undefined,
        status: 'Created',
        comment: draftAct.comment.trim() || undefined,
      });
    } catch { /* The creation panel keeps the original attempt available. */ }
  };

  const handleChange = (field: keyof FormState) => (
    event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => {
    const value = event.target.value;
    if (field === 'number') {
      setNumberEditedManually(true);
    }
    setForm((prev) => {
      if (field === 'date') {
        const number = mode === 'create' && !numberEditedManually && value !== prev.date ? '' : prev.number;
        const dueDate = !installmentPlan && !hasGeneratedRelatedPayments && (!prev.dueDate || prev.dueDate === prev.date)
          ? value
          : prev.dueDate;
        return { ...prev, date: value, dueDate, number };
      }

      return { ...prev, [field]: value };
    });
  };

  const handleBooleanChange = (field: keyof Pick<FormState, 'isNotForAccounting'>) => (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    setForm((prev) => ({ ...prev, [field]: event.target.checked }));
  };

  const handleResponsibleChange = (value: string) => {
    setForm((prev) => ({
      ...prev,
      responsibleIds: value ? [value] : [],
    }));
  };

  const statusSnapshot = useMemo(
    () => buildInvoiceStatusSnapshot(
      relatedPayments,
      form.status,
      form.dueDate,
      form.amount,
      invoice?.paidAmount,
      invoice?.outstandingAmount,
      defaultDate,
      invoice?.accrualReversal,
    ),
    [defaultDate, form.amount, form.dueDate, form.status, invoice?.accrualReversal, invoice?.outstandingAmount, invoice?.paidAmount, relatedPayments],
  );
  const hasGeneratedRelatedPayments = useMemo(
    () => relatedPayments.some((payment) => isGeneratedInstallmentPayment(payment)),
    [relatedPayments],
  );
  const dueDateLockedByInstallmentPlan = Boolean(installmentPlan) || hasGeneratedRelatedPayments;
  const cancellationInstallmentStats = useMemo(() => {
    const generated = relatedPayments.filter((payment) => isGeneratedInstallmentPayment(payment));
    const active = generated.filter((payment) => payment.status !== 'Cancelled');
    const paid = active.filter(paymentHasReceivedMoney);
    const unpaid = active.filter((payment) => !paymentHasReceivedMoney(payment));

    return {
      generatedCount: generated.length,
      paidCount: paid.length,
      unpaidCount: unpaid.length,
      paidAmount: paid.reduce((sum, payment) => sum + resolvePaidAmount(payment), 0),
      unpaidAmount: unpaid.reduce((sum, payment) => sum + resolveOutstandingAmount(payment), 0),
      canPreservePaidInstallments: paid.length > 0 && unpaid.length > 0,
    };
  }, [relatedPayments]);
  const cancelDialogHasReceivedMoney = statusSnapshot.paidAmount > 0 || cancellationInstallmentStats.paidCount > 0;

  const effectiveInvoiceStatus = statusSnapshot.status;
  const installmentPlanAmountMismatch = useMemo(() => {
    if (!installmentPlan) return false;
    return Math.abs(parseMoneyInput(form.amount) - installmentPlan.total) > 0.009;
  }, [form.amount, installmentPlan]);
  const scheduledTotal = installmentPlan ? installmentScheduleTotal(installmentPlan) : 0;
  const scheduleMismatch = installmentPlan && scheduledTotal !== installmentPlan.toPay;
  const requiresFinancialActionReason = Boolean(currentUser?.requiresFinancialActionReason);

  const requestFinancialActionReason = useCallback(async (actionName: string): Promise<string | null | undefined> => {
    const owner = captureEditorDraft();
    if (!owner) return undefined;
    if (!requiresFinancialActionReason) {
      return null;
    }

    const reason = await prompt({
      title: 'Причина изменения',
      description: 'Причина будет сохранена в журнале.',
      label: `Укажите причину ${actionName}`,
      multiline: true,
      confirmLabel: 'Продолжить',
      cancelLabel: 'Отмена',
    });
    if (!owner.isCurrent() || reason === null) {
      return undefined;
    }

    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      setLocalError('Причина обязательна для записи в журнал.');
      return undefined;
    }

    return normalizedReason;
  }, [prompt, requiresFinancialActionReason, captureEditorDraft]);

  const requestAmountReconciliationDecision = useCallback((
    details: InvoiceAmountReconciliation,
  ): Promise<InvoiceAmountReconciliationDecision> => {
    setAmountReconciliationDialog(details);
    return new Promise((resolve) => {
      amountReconciliationResolverRef.current = resolve;
    });
  }, []);

  const resolveAmountReconciliationDecision = useCallback((decision: InvoiceAmountReconciliationDecision) => {
    amountReconciliationResolverRef.current?.(decision);
    amountReconciliationResolverRef.current = null;
    setAmountReconciliationDialog(null);
  }, []);

  const focusRelatedPaymentsAfterAmountMismatch = useCallback((details: InvoiceAmountReconciliation) => {
    setLocalError(
      details.direction === 'increase'
        ? `Сумма счета больше выставленных платежей на ${formatCurrencySmart(details.difference).full}. Добавьте недостающий платеж или сохраните счет без изменения платежей.`
        : `Сумма счета меньше выставленных платежей на ${formatCurrencySmart(details.difference).full}. Удалите или отредактируйте лишние платежи вручную.`,
    );
    relatedPaymentsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    if (details.direction === 'increase' && onAddRelatedPayment) {
      onAddRelatedPayment();
    }
  }, [onAddRelatedPayment]);

  type BuildInvoicePayloadOptions = {
    statusOverride?: PaymentStatus;
    planOverride?: InstallmentPlanInput | null;
    dueDateOverride?: string | null;
    replaceInstallmentPlan?: boolean;
    includeActLinks?: boolean;
  };

  const buildInvoicePayload = useCallback((
    options: BuildInvoicePayloadOptions = {},
  ): InvoiceInput => {
    if (!open || !captureEditorDraft()) throw new StaleUiOperationError();
    if (latestEditorDraft.current.conflict) throw new Error(INVOICE_DRAFT_CONFLICT);
    if (hasPrecisionErrors) throw new Error(lineItemPrecisionError);
    const { statusOverride, planOverride, dueDateOverride, replaceInstallmentPlan, includeActLinks = true } = options;
    const safeAmount = parseMoneyInput(form.amount);
    const clientCaseIds = filterClientCaseIdsForOwner(
      selectedClientCaseIds,
      clientCaseOptions,
      caseOwnerClientIdNumber,
      caseOwnerLegalEntityIdNumber,
    );
    const actIds = includeActLinks
      ? selectedActs.map((item) => item.id).filter((id) => Number.isFinite(id) && id > 0)
      : [];
    const effectiveInstallmentPlan = planOverride === undefined ? installmentPlan : planOverride;
    const effectiveDueDate = dueDateOverride === undefined ? form.dueDate : (dueDateOverride ?? '');
    const shouldReplaceInstallmentPlan =
      replaceInstallmentPlan
      ?? (mode === 'create'
        ? Boolean(effectiveInstallmentPlan)
        : installmentPlanTouched);
    if (shouldReplaceInstallmentPlan && installmentReadBlocked) {
      throw new Error('Перед изменением графика подтвердите актуальные платежи по счёту.');
    }

    if (incompleteInvoiceLine) {
      throw new Error('Заполните наименование, количество и цену каждой позиции или удалите лишнюю строку.');
    }
    const billingTaskIds = retainedBillingTasks(activeResumeDraft.current, submittedLines);
    if (mode === 'create' && form.legalEntityId && form.contractId && !billingTaskIds?.length) {
      throw new Error('В счёте организации не осталось позиций из задач. Для ручных услуг выберите «Без договора» в поле «Договор».');
    }
    return {
      ...(mode === 'create' && form.type !== 'Expense'
        ? { sellerCompanyId: sellerSelection.companyId, sellerBranchId: sellerSelection.branchId } : {}),
      number: form.number.trim() || String(invoice?.number ?? ''),
      date: fromInputToApiDate(form.date) ?? form.date,
      dueDate: effectiveDueDate ? fromInputToApiDate(effectiveDueDate) ?? effectiveDueDate : undefined,
      amount: safeAmount,
      type: form.type,
      status: statusOverride ?? form.status,
      workflowStatus: statusOverride ? deriveInvoiceWorkflowStatus(statusOverride, safeAmount, form.workflowStatus) : form.workflowStatus,
      clientId: form.clientId ? Number(form.clientId) : null,
      legalEntityId: form.legalEntityId ? Number(form.legalEntityId) : null,
      expenseClientId: form.type === 'Expense' && form.expenseClientId ? Number(form.expenseClientId) : null,
      expenseLegalEntityId: form.type === 'Expense' && form.expenseLegalEntityId ? Number(form.expenseLegalEntityId) : null,
      contractId: form.contractId ? Number(form.contractId) : undefined,
      serviceId: mode === 'edit' ? invoice?.serviceId : undefined,
      clientCaseId: clientCaseIds[0] ?? null,
      clientCaseIds,
      billingTaskIds,
      clientCaseReference: form.clientCaseReference.trim() ? form.clientCaseReference.trim() : undefined,
      description: form.description.trim() ? form.description.trim() : undefined,
      isNotForAccounting: form.isNotForAccounting,
      actReference: form.actReference.trim() ? form.actReference.trim() : undefined,
      actId: actIds[0] ?? null,
      actIds,
      paidDate: form.paidDate ? fromInputToApiDate(form.paidDate) ?? form.paidDate : undefined,
      responsibleIds: form.responsibleIds.slice(0, 1).map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0),
      lineItems: submittedLines
        .map((item) => ({
          serviceId: item.serviceId ? Number(item.serviceId) : undefined,
          name: item.name.trim(),
          quantity: parseMoneyInput(item.quantity),
          unit: item.unit.trim() || 'шт',
          price: parseMoneyInput(item.price),
          vatRate: item.vatRate ? item.vatRate : null,
        })),
      replaceInstallmentPlan: shouldReplaceInstallmentPlan || undefined,
      ...(mode === 'edit' && shouldReplaceInstallmentPlan ? { expectedInstallmentPayments } : {}),
      installmentPlan: shouldReplaceInstallmentPlan
        ? (effectiveInstallmentPlan ? cloneInstallmentPlan(effectiveInstallmentPlan) : null)
        : undefined,
    };
  }, [
    open,
    captureEditorDraft,
    caseOwnerClientIdNumber,
    caseOwnerLegalEntityIdNumber,
    clientCaseOptions,
    form,
    installmentPlan,
    installmentPlanTouched,
    installmentReadBlocked,
    expectedInstallmentPayments,
    invoice?.number,
    incompleteInvoiceLine,
    submittedLines,
    invoice?.serviceId,
    hasPrecisionErrors,
    mode,
    selectedActs,
    selectedClientCaseIds,
    sellerSelection,
  ]);

  const resolveInstallmentDueDateForSave = useCallback(async (
    planOverride?: InstallmentPlanInput | null,
  ): Promise<{ cancelled: boolean; dueDateOverride?: string }> => {
    const owner = captureEditorDraft();
    const source = editorSourceKey; const remotePlan = serverPlanKey;
    const effectivePlan = planOverride === undefined ? installmentPlan : planOverride;
    const expectedDueDate = getInstallmentPlanLastDate(effectivePlan);

    if (!expectedDueDate) {
      return { cancelled: false };
    }

    const currentDueDate = toDateInputValue(form.dueDate);
    if (currentDueDate === expectedDueDate) {
      return { cancelled: false, dueDateOverride: expectedDueDate };
    }

    const currentDueDateLabel = formatDate(currentDueDate) || 'не указан';
    const expectedDueDateLabel = formatDate(expectedDueDate);
    const accepted = await confirm({
      title: 'Срок оплаты по рассрочке',
      description:
        `Срок оплаты счета (${currentDueDateLabel}) не совпадает с последней датой платежа по рассрочке (${expectedDueDateLabel}). `
        + `Установить срок оплаты ${expectedDueDateLabel} и продолжить сохранение?`,
      confirmLabel: 'Установить и сохранить',
      cancelLabel: 'Отмена',
    });

    if (!accepted || !owner?.isCurrent() || latestEditorDraft.current.conflict || !latestEditorDraft.current.ready
      || latestEditorDraft.current.source !== source || latestEditorDraft.current.plan !== remotePlan) {
      return { cancelled: true };
    }

    setForm((prev) => (prev.dueDate === expectedDueDate ? prev : { ...prev, dueDate: expectedDueDate }));
    return { cancelled: false, dueDateOverride: expectedDueDate };
  }, [confirm, form.dueDate, installmentPlan, captureEditorDraft, editorSourceKey, serverPlanKey]);

  const buildInvoiceEditorDraft = useCallback((): InvoiceEditorDraftState => ({
    sellerSelection,
    invoiceId: invoice?.id ?? null,
    mode,
    presentation: isPageMode ? 'page' : 'modal',
    pageViewMode,
    form,
    lineItems,
    selectedActs,
    selectedClientCaseIds,
    billingTaskIds: retainedBillingTasks(activeResumeDraft.current, lineItems),
    installmentPlan,
  }), [form, installmentPlan, invoice?.id, isPageMode, lineItems, mode, pageViewMode, selectedActs, selectedClientCaseIds, sellerSelection]);

  useLayoutEffect(() => {
    if (!open || !pinInvoice || !currentUser?.id || submitting || pageViewMode) return;
    const origin = hydratedEditor.current;
    if (!origin || origin.scope !== editorDraftOwner.scope) return;
    return pinInvoice.register(currentUser.id, () => ({
      draft: buildInvoiceEditorDraft(),
      source: origin.source,
      plan: origin.plan,
      planTouched: installmentPlanTouched,
    }));
  }, [open, pinInvoice, currentUser?.id, submitting, pageViewMode, editorDraftOwner.scope, buildInvoiceEditorDraft, installmentPlanTouched]);

  const saveNavigationDraft = useCallback(() => {
    if (!readOnlyInvoicePage) storeInvoiceEditorDraft(buildInvoiceEditorDraft(), currentUser?.id);
  }, [readOnlyInvoicePage, buildInvoiceEditorDraft, currentUser?.id]);

  const openActCreatePage = useCallback(() => {
    if (!onCreateActPage) {
      return false;
    }

    const linkedInvoiceId = typeof invoice?.id === 'number' && invoice.id > 0 ? invoice.id : null;
    const resolvedClientId =
      form.type === 'Expense'
        ? (form.expenseClientId ? Number(form.expenseClientId) : form.clientId ? Number(form.clientId) : null)
        : (form.clientId ? Number(form.clientId) : form.expenseClientId ? Number(form.expenseClientId) : null);
    const resolvedLegalEntityId =
      form.type === 'Expense'
        ? (form.expenseLegalEntityId ? Number(form.expenseLegalEntityId) : form.legalEntityId ? Number(form.legalEntityId) : null)
        : (form.legalEntityId ? Number(form.legalEntityId) : form.expenseLegalEntityId ? Number(form.expenseLegalEntityId) : null);

    if (isPageMode) {
      saveNavigationDraft();
    }
    onCreateActPage(
      {
        title: draftAct.title.trim() || suggestedActTitle(form.description),
        date: draftAct.date || form.date || defaultDate,
        amount: parseMoneyInput(draftAct.amount || form.amount),
        creationMode: linkedInvoiceId ? 'Full' : 'Manual',
        invoiceId: linkedInvoiceId,
        invoiceNumber: form.number.trim() || undefined,
        clientId: resolvedClientId,
        legalEntityId: resolvedLegalEntityId,
        contractId: form.contractId ? Number(form.contractId) : null,
        responsibleId: selectedResponsibleId ? Number(selectedResponsibleId) : null,
        status: 'Created',
        comment: draftAct.comment.trim() || undefined,
      },
      {
        invoiceId: linkedInvoiceId,
        invoiceSeed: invoice ?? null,
      },
    );

    return true;
  }, [
    saveNavigationDraft,
    draftAct.amount,
    draftAct.comment,
    draftAct.date,
    draftAct.title,
    form.amount,
    form.clientId,
    form.contractId,
    form.date,
    form.description,
    form.expenseClientId,
    form.expenseLegalEntityId,
    form.legalEntityId,
    form.number,
    form.type,
    invoice,
    isPageMode,
    onCreateActPage,
    selectedResponsibleId,
    defaultDate,
  ]);

  const handleOpenClientCard = (clientId: number) => {
    saveNavigationDraft();
    onOpenClient?.(clientId);
  };

  const handleOpenActPage = useCallback((act: ActOption) => {
    if (!onOpenActPage || !(act.id > 0)) {
      return;
    }

    saveNavigationDraft();
    onOpenActPage(act.id, {
      invoiceId: invoice?.id ?? null,
    });
  }, [saveNavigationDraft, invoice?.id, onOpenActPage]);

  const paymentsReadError = paymentsError || (mode === 'edit' && !canViewPayments ? 'Недостаточно прав для просмотра платежей.'
    : invoicePairStale ? 'После возвращения к счёту нужно заново проверить оплату.' : null);
  const paymentsReadBlocked = mode === 'edit' && canViewPayments && !planConfirmed;
  const paymentSummaryBlocked = invoicePairStale || paymentsReadBlocked;
  const paymentActionsBlocked = paymentSummaryBlocked || cancelDialogOpen;
  const copyBlocked = paymentActionsBlocked || returnPending || submitting || invoiceWriteBusy || !canReadPrint || !canCreateInvoice;
  const retryPayments = onRetryPayments ?? (onInvoiceReturn ? readReturnedInvoice : undefined);
  const renderPaymentsError = () => cancelDialogOpen ? null : <div role="alert" className="space-y-2 text-sm text-red-700">
    <p>{paymentsReadError}</p>
    {retryPayments ? <button type="button" disabled={paymentsLoading || returnPending}
      onClick={() => { void Promise.resolve(retryPayments()).catch(() => undefined); }}
      className="rounded-lg border border-red-200 px-2 py-1 text-xs font-semibold disabled:opacity-60">Повторить загрузку платежей</button> : null}
  </div>;
  const sendCreation = async (kind: 'create' | 'copy', payload: InvoiceInput, operation: DocumentDeliveryRead) => {
    const owner = invoiceWriteOwner.capture();
    if (!owner || !operation.isCurrent()) throw new StaleUiOperationError();
    try {
      await awaitOwnedUiResult<Invoice | void>(
        () => kind === 'copy' ? apiService.createInvoice(payload) : onSubmit(payload),
        operation.isCurrent,
      );
      setCreateRetry(null);
    } catch (error) {
      if (!operation.isCurrent() || error instanceof StaleUiOperationError) throw error;
      const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
      const rejected = [400, 401, 403, 404, 409, 422].some(code =>
        typeof status === 'number' ? status === code : isHttpErrorStatus(error, code));
      // A timeout, a busy server (423), or an incomplete receipt can follow a commit.
      // Keep this exact command until the user explicitly asks to send it again.
      setCreateRetry(rejected ? null : { owner, kind, payload });
      if (payload.creationCredit && (status === 409 || isHttpErrorStatus(error, 409))) void creationCredit.refresh();
      throw error;
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (priceOptionsPending.current) {
      toast.error('Примените скидку и ставку НДС к позициям или сбросьте выбор перед сохранением.');
      return;
    }
    const write = beginInvoiceWrite('save', mode === 'edit' ? canReadPrint && canEditInvoice : canCreateInvoice);
    if (!write) return;
    try {
      setLocalError(null);
      if (!open || !captureEditorDraft()) return;
      if (latestEditorDraft.current.conflict) {
        setLocalError(INVOICE_DRAFT_CONFLICT);
        return;
      }
      const draftOwner = captureEditorDraft();
      const sourceAtSubmit = editorSourceKey; const planAtSubmit = serverPlanKey;
      const stillCurrentDraft = () => write.isCurrent() && draftOwner?.isCurrent() && latestEditorDraft.current.ready && !latestEditorDraft.current.conflict
        && latestEditorDraft.current.source === sourceAtSubmit && latestEditorDraft.current.plan === planAtSubmit;
      if (pendingCreate) {
        try {
          await sendCreation('create', pendingCreate, write);
        } catch (err) {
          if (stillCurrentDraft() && !(err instanceof StaleUiOperationError)) {
            setLocalError(extractDisplayErrorMessage(err, 'Сохранение пока не подтверждено. Повторите исходную попытку.'));
          }
        }
        return;
      }
      if (paymentsReadBlocked) {
        setLocalError('Сначала дождитесь загрузки платежей по счёту или повторите её после ошибки.');
        return;
      }

      const number = form.number.trim();
      if (!number) {
        setLocalError(numberPreviewError ?? t('invoiceNumber') ?? 'Номер счёта обязателен');
        return;
      }
      if (!form.date) {
        setLocalError(t('invoiceDate') ?? 'Дата обязательна');
        return;
      }
      if (!form.clientId && !form.legalEntityId) {
        setLocalError(`Выберите ${counterpartyObjectLabel}`);
        return;
      }

      const parsedAmount = parseMoneyInput(form.amount);
      if (Number.isNaN(parsedAmount) || parsedAmount < 0) {
        setLocalError(t('invoiceAmount') ?? 'Введите корректную сумму');
        return;
      }
      if (creationCredit.selected && !creationCredit.command) {
        setLocalError('Проверьте сумму зачёта. Она должна укладываться в остаток на балансе и сумму счёта.');
        return;
      }

      if (hasPrecisionErrors) {
        setLocalError(lineItemPrecisionError);
        return;
      }

      if (installmentPlanAmountMismatch) {
        setLocalError('Сумма счета изменилась после настройки рассрочки. Пересчитайте график.');
        return;
      }

      if (selectedClientCaseIds.length > invoiceRules.maxClientCasesPerInvoice) {
        setLocalError(`В счёте можно указать не более ${invoiceRules.maxClientCasesPerInvoice} дела(дел).`);
        return;
      }

      if (selectedActs.length > invoiceRules.maxActsPerInvoice) {
        setLocalError(`В счёте можно указать не более ${invoiceRules.maxActsPerInvoice} акта(ов).`);
        return;
      }

      const amountReconciliation = buildInvoiceAmountReconciliation(relatedPayments, invoice?.amount, parsedAmount);
      if (amountReconciliation) {
        const decision = await requestAmountReconciliationDecision(amountReconciliation);
        if (!stillCurrentDraft()) return;
        if (decision === 'cancel') {
          return;
        }

        if (decision === 'manage') {
          focusRelatedPaymentsAfterAmountMismatch(amountReconciliation);
          return;
        }
      }

      const currentOwnerKey = form.clientId
        ? `client:${form.clientId}`
        : form.legalEntityId
          ? `legal:${form.legalEntityId}`
          : '';
      const originalOwnerKey = invoice?.clientId
        ? `client:${invoice.clientId}`
        : invoice?.legalEntityId
          ? `legal:${invoice.legalEntityId}`
          : '';
      if (
        mode === 'edit'
        && invoice
        && currentOwnerKey
        && originalOwnerKey
        && currentOwnerKey !== originalOwnerKey
        && hasGeneratedRelatedPayments
      ) {
        const accepted = await confirm({
          title: 'Смена контрагента счета',
          description:
            'У счета есть сформированные платежи. При смене контрагента они тоже будут перепривязаны. Продолжить?',
          confirmLabel: 'Да, изменить',
          cancelLabel: 'Отмена',
        });

        if (!accepted || !stillCurrentDraft()) {
          return;
        }
      }

      const dueDateResolution = await resolveInstallmentDueDateForSave();
      if (dueDateResolution.cancelled || !stillCurrentDraft()) {
        return;
      }

      try {
        const payload = buildInvoicePayload({ dueDateOverride: dueDateResolution.dueDateOverride });
        payload.number = number;
        if (mode === 'create') {
          if (creationCredit.command) payload.creationCredit = creationCredit.command;
          else payload.clientRequestId = createClientRequestId();
        }

        if (
          mode === 'edit'
          && invoice
          && (
            payload.status !== invoice.status
            || payload.workflowStatus !== (invoice.workflowStatus ?? form.workflowStatus)
          )
        ) {
          const reason = await requestFinancialActionReason('изменения статуса счета');
          if (reason === undefined) {
            return;
          }
          payload.actionReason = reason;
        }

        if (!stillCurrentDraft()) return;
        if (mode === 'create') await sendCreation('create', payload, write);
        else await onSubmit(payload);
      } catch (err) {
        if (!stillCurrentDraft() || err instanceof StaleUiOperationError) return;
        if (!errorMessage) {
          setLocalError(
            extractDisplayErrorMessage(
              err,
              mode === 'edit' ? 'Не удалось сохранить счет' : 'Не удалось создать счет',
            ),
          );
        }
      }
    } finally { write.finish(); }
  };

  const handleOpenInstallmentCalculator = () => {
    if (!open || invoiceWriteBusy || submitting || installmentReadBlocked || !invoiceWriteOwner.capture() || !(mode === 'edit' ? canReadPrint && canEditInvoice : canCreateInvoice)) return;
    installmentPlanAtOpen.current = latestEditorDraft.current.installmentReadKey;
    setInstallmentModalOpen(true);
  };

  const handleApplyInstallmentPlan = async (plan: InstallmentPlanInput | null) => {
    const operation = beginInvoiceWrite('installment', mode === 'edit' ? canReadPrint && canEditInvoice : canCreateInvoice);
    if (!operation) return;
    const nextPlan = cloneInstallmentPlan(plan);
    const nextDueDate = getInstallmentPlanLastDate(nextPlan);
    try {
      if (mode === 'edit' && invoice?.id) {
        if (!latestEditorDraft.current.installmentReadKey || latestEditorDraft.current.conflict
          || installmentPlanAtOpen.current !== latestEditorDraft.current.installmentReadKey) {
          toast.error('График изменился. Закройте расчёт и откройте его заново, чтобы проверить платежи.');
          return;
        }
        const payload = buildInvoicePayload({ planOverride: nextPlan, dueDateOverride: nextDueDate || undefined, replaceInstallmentPlan: true });
        await awaitOwnedUiResult(() => apiService.updateInvoice(invoice.id, payload), operation.isCurrent);
        await refreshAfterInvoiceWrite(operation);
      }
      if (!operation.isCurrent()) return;
      setInstallmentPlan(nextPlan); setInstallmentPlanTouched(true); setLocalError(null);
      if (nextDueDate) setForm(prev => prev.dueDate === nextDueDate ? prev : { ...prev, dueDate: nextDueDate });
      setInstallmentModalOpen(false);
      toast.success(nextPlan
        ? mode === 'create'
          ? `График сохранен в форме счета: ${nextPlan.items.length} платежей. Чтобы создать платежи, сохраните счет.`
          : `График рассрочки сохранен: ${nextPlan.items.length} платежей.`
        : mode === 'create' ? 'График удален из формы счета.' : 'График рассрочки удален.');
    } catch (error) {
      if (!operation.isCurrent() || error instanceof StaleUiOperationError) return;
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить график рассрочки.');
      setLocalError(message); toast.error(message);
    } finally { operation.finish(); }
  };

  const invoiceLink = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const invoiceId = invoice?.id ? `/${invoice.id}` : '';
    return `${window.location.origin}/invoices${invoiceId}`;
  }, [invoice?.id]);

  const openPendingDocumentWindow = () => {
    if (typeof window === 'undefined') return;
    const previewWindow = window.open('', '_blank', 'width=1180,height=900');
    if (!previewWindow) {
      throw new Error('Браузер заблокировал окно печати. Разрешите всплывающие окна и повторите.');
    }

    previewWindow.document.open();
    previewWindow.document.write(`
      <!doctype html>
      <html lang="ru">
        <head>
          <meta charset="utf-8" />
          <title>Подготавливаем документ…</title>
          <style>
            body {
              margin: 0;
              font-family: Arial, sans-serif;
              background: #f8fafc;
              color: #0f172a;
              display: flex;
              align-items: center;
              justify-content: center;
              min-height: 100vh;
            }
            .box {
              padding: 24px 28px;
              border: 1px solid #cbd5e1;
              border-radius: 16px;
              background: #ffffff;
              box-shadow: 0 10px 25px rgba(15, 23, 42, 0.08);
              font-size: 15px;
            }
          </style>
        </head>
        <body>
          <div class="box">Подготавливаем печатную форму…</div>
        </body>
      </html>
    `);
    previewWindow.document.close();

    return previewWindow;
  };

  const printPdfInWindow = (pdf: Blob, previewWindow: Window | null | undefined, owner: DocumentDeliveryRead) => {
    if (!previewWindow || previewWindow.closed) {
      throw new Error('Окно печати было закрыто до загрузки документа. Повторите ещё раз.');
    }
    if (pdf.type !== 'application/pdf') {
      throw new Error('Не удалось получить PDF для печати счёта.');
    }

    // Navigating the popup itself discards its initial document and load handler.
    const doc = previewWindow.document;
    const frame = doc.createElement('iframe');
    frame.title = 'Печатная форма счёта';
    frame.style.cssText = 'width:100vw;height:100vh;border:0;display:block';
    const href = URL.createObjectURL(pdf);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      URL.revokeObjectURL(href);
    };
    frame.onload = () => {
      frame.onload = null;
      if (previewWindow.closed || !owner.isCurrent()) {
        if (!previewWindow.closed) previewWindow.close();
        release();
        return;
      }
      try {
        previewWindow.focus();
        frame.contentWindow?.print();
      } catch {
        // A restricted PDF viewer can still print from its toolbar.
        doc.title = 'Счёт — выберите «Печать» в окне PDF';
      }
    };
    previewWindow.addEventListener('pagehide', release, { once: true });
    window.setTimeout(release, 60_000);
    doc.title = 'Печать счёта';
    frame.src = href;
    doc.body.replaceChildren(frame);
  };

  const deferClose = useCallback((callback: () => void) => {
    window.setTimeout(callback, 160);
  }, []);

  const requestDocumentCopy = (format: 'print' | 'word' | 'pdf', combined?: boolean, templateKey?: string) => {
    if (!invoice?.id) {
      toast.error('Сначала сохраните счёт, затем можно подготовить документ.');
      return;
    }
    if (!canExport || !canReadPrint) return;
    const owner = printOwner.capture();
    if (!owner) return;
    (format === 'print' ? printButtonRef.current : downloadMenuRef.current?.querySelector('button'))?.focus();
    setPrintMenuOpen(false);
    setDownloadMenuOpen(false);
    setImagePrintRequest({ documentId: invoice.id, scope: printScope, owner, generation: ++printRequestGeneration.current, format, templateKey, useDefaults: combined === undefined,
      initialOptions: { includeLogo: true, includeSeal: combined ?? false, includeSignature: combined ?? false } });
  };

  const handlePrintDocument = (templateKey?: string, combined = true) => requestDocumentCopy('print', combined, templateKey);

  const confirmDocumentCopy = async (images: DocumentImagePrintOptions, signal: AbortSignal) => {
    const request = imagePrintRequest;
    if (!request || !request.owner.isCurrent() || request.documentId !== invoice?.id || !canReadPrint || !canExport || request.scope !== printScopeRef.current) throw new Error('Документ или права изменились. Откройте карточку повторно.');
    const requireCurrentCopy = () => {
      signal.throwIfAborted();
      if (!request.owner.isCurrent() || request.scope !== printScopeRef.current) throw new Error('Документ или права изменились. Откройте карточку повторно.');
    };
    let previewWindow: Window | null | undefined;
    const closePendingWindow = () => { if (previewWindow && !previewWindow.closed) previewWindow.close(); };
    try {
      requireCurrentCopy();
      if (request.format === 'print') previewWindow = openPendingDocumentWindow();
      signal.addEventListener('abort', closePendingWindow, { once: true });
      const options = { ...images, ...(request.templateKey ? { templateKey: request.templateKey } : {}), signal };
      const blob = request.format === 'print'
        ? await apiService.prepareDocumentPrint('invoices', request.documentId, options)
        : await apiService.downloadInvoiceDocument(request.documentId, request.format, options);
      requireCurrentCopy();
      if (request.format === 'print') {
        printPdfInWindow(blob, previewWindow, request.owner);
      } else {
        downloadBlob(blob, buildInvoiceDocumentFileName(invoice.number, invoice.date, request.format, request.templateKey));
      }
    } catch (cause) {
      closePendingWindow();
      throw cause;
    } finally {
      signal.removeEventListener('abort', closePendingWindow);
    }
  };

  const handleUploadDocumentToYandexDisk = async () => {
    if (!open || !canSendToDisk) return;
    if (!invoice?.id) {
      toast.error('Сначала сохраните счёт, затем можно отправить документ на Яндекс.Диск.');
      return;
    }

    const operation = delivery.begin('disk');
    if (!operation) return;
    try {
      const result = await apiService.uploadInvoiceDocumentToYandexDisk(invoice.id, 'pdf');
      if (operation.isCurrent()) toast.success(`Счёт отправлен на Яндекс.Диск: ${result.path}.`, 'Я.Диск');
    } catch (err) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(err, 'Не удалось отправить счёт на Яндекс.Диск.'), 'Я.Диск');
    } finally {
      operation.finish();
    }
  };


  const openCancelInvoiceDialog = () => {
    if (!invoice?.id) {
      toast.error('Сначала сохраните счёт, затем можно аннулировать его.');
      return;
    }

    if (!resumeCancelReason) setCancelReason('');
    setResumeCancelReason(false);
    if (returnRequest.current) onInvoicePairStale?.();
    setCancelScope(cancellationInstallmentStats.canPreservePaidInstallments ? 'UnpaidInstallmentsOnly' : 'All');
    setCancelMoneyAction(cancelDialogHasReceivedMoney ? 'LeaveAsAdvance' : 'Reject');
    setCancelTargetPaymentId('');
    setCancelRefundSource('Bank');
    setCancelRefundDate(defaultDate);
    setCancelError(null);
    setCancelDialogOpen(true);
  };

  const handleCancelInvoiceSubmit = async () => {
    if (paymentSummaryBlocked || !open || !canReadPrint || !canEditInvoice || submitting || invoiceWriteBusy || !invoiceWriteOwner.capture()) return;
    if (!invoice?.id) {
      setCancelError('Сначала сохраните счёт, затем можно аннулировать его.');
      return;
    }

    const reason = cancelReason.trim();
    if (!reason) {
      setCancelError('Укажите причину отмены.');
      return;
    }

    const isUnpaidOnly = cancelScope === 'UnpaidInstallmentsOnly';
    let receivedMoneyAction: InvoiceCancellationMoneyAction = 'Reject';
    let targetPaymentId: number | null = null;
    let refundSource: InvoiceCancellationRefundSource | null = null;
    let refundDate: string | null = null;

    if (!isUnpaidOnly && cancelDialogHasReceivedMoney) {
      receivedMoneyAction = cancelMoneyAction;
      if (receivedMoneyAction === 'Reallocate') {
        const parsedTargetPaymentId = Number(cancelTargetPaymentId);
        if (!Number.isInteger(parsedTargetPaymentId) || parsedTargetPaymentId <= 0) {
          setCancelError('Для зачёта укажите положительный ID счёта.');
          return;
        }
        targetPaymentId = parsedTargetPaymentId;
      }

      if (receivedMoneyAction === 'Refund') {
        refundSource = cancelRefundSource;
        refundDate = cancelRefundDate || defaultDate;
      }
    }

    const operation = beginInvoiceWrite('cancel', canReadPrint && canEditInvoice);
    if (!operation) return;
    setCancelSubmitting(true);
    setCancelError(null);
    try {
      const updated = await awaitOwnedUiResult(() => apiService.cancelInvoice(
        invoice.id,
        reason,
        receivedMoneyAction,
        targetPaymentId,
        refundSource,
        refundDate,
        cancelScope,
      ), operation.isCurrent);
      setForm((prev) => ({
        ...prev,
        status: updated.status,
        workflowStatus: updated.workflowStatus ?? prev.workflowStatus,
      }));
      syncConfirmedStatus(updated, {
        status: updated.status, ...(updated.workflowStatus ? { workflowStatus: updated.workflowStatus } : {}),
      });
      await refreshAfterInvoiceWrite(operation);
      setCancelDialogOpen(false);
      toast.success(
        isUnpaidOnly
          ? 'Неоплаченные платежи графика отменены, оплаченные оставлены.'
          : 'Счёт аннулирован.',
        'Счёт обновлён',
      );
    } catch (err) {
      if (!operation.isCurrent() || err instanceof StaleUiOperationError) return;
      const message = extractDisplayErrorMessage(err, 'Не удалось отменить счёт.');
      setCancelError(message);
      toast.error(message);
    } finally {
      if (operation.isCurrent()) setCancelSubmitting(false);
      operation.finish();
    }
  };

  const canRequestRestore = annulledInvoicePage && !readOnlyInvoicePage && !!invoice?.cancelledAt
    && invoice.status === 'Cancelled' && invoice.workflowStatus === 'Cancelled' && invoice.type === 'Income'
    && !invoice.isPaid && !invoice.paidAmount && !invoice.acts?.length && !invoice.actId && !invoice.hasTerminationReplacementSchedule;
  const handleRestoreInvoice = async () => {
    if (!invoice?.cancelledAt || editorConflict) return;
    const operation = beginInvoiceWrite('restore', canRequestRestore);
    if (!operation) return;
    try {
      const reason = await prompt({
        title: `Восстановить счёт №${invoice.number}?`,
        description: 'Система проверит историю отмены и связи. При успешной проверке тот же счёт вернётся в черновики без проведения оплаты. Причина сохранится в журнале.',
        label: 'Причина восстановления', multiline: true, confirmLabel: 'Проверить и восстановить', cancelLabel: 'Отмена',
      });
      if (!operation.isCurrent() || reason === null || !latestEditorDraft.current.invoiceAnnulled
        || latestEditorDraft.current.conflict || latestEditorDraft.current.source !== editorSourceKey) return;
      if (!reason.trim() || reason.trim().length > 1000) {
        toast.error('Укажите причину восстановления длиной до 1000 символов.');
        return;
      }
      const updated = await awaitOwnedUiResult(
        () => apiService.restoreInvoice(invoice.id, invoice.cancelledAt!, reason.trim()), operation.isCurrent);
      if (updated.id !== invoice.id || updated.invoiceEntityId !== invoice.invoiceEntityId
        || updated.workflowStatus !== 'Draft' || isAnnulledInvoice(updated)) {
        throw new Error('Не удалось подтвердить восстановление. Обновите карточку.');
      }
      toast.success('Счёт восстановлен в черновик.');
      await refreshAfterInvoiceWrite(operation);
    } catch (err) {
      if (!operation.isCurrent() || err instanceof StaleUiOperationError) return;
      toast.error(extractDisplayErrorMessage(err, 'Не удалось подтвердить восстановление счёта. Обновите карточку.'));
    } finally {
      operation.finish();
    }
  };

  const handlePageAction = async (action: 'send' | 'markNotSigned' | 'sendToSigning' | 'markSigned' | 'copy' | 'paid' | 'cancel' | 'delete') => {
    if (action === 'send') {
      if (!open || !canReadPrint || !canExport || !invoice?.id) return;
      const operation = delivery.begin('email');
      if (!operation) return;
      try {
        const accepted = await confirm({ title: 'Отправить счёт', description: 'Сформировать документ WORD и отправить на email клиента?', confirmLabel: 'Отправить', cancelLabel: 'Отмена', variant: 'primary' });
        if (!accepted || !operation.isCurrent()) return;
        await apiService.sendInvoiceByEmail(invoice.id, { format: 'word', email: selectedClient?.email || undefined });
        if (operation.isCurrent()) toast.success(selectedClient?.email ? `Документ WORD отправлен на ${selectedClient.email}.` : 'Документ WORD отправлен клиенту по email.', 'Счет отправлен');
      } catch (err) {
        if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(err, 'Не удалось выполнить отправку счёта.'));
      } finally { operation.finish(); }
      return;
    }
    if ((action === 'paid' || action === 'copy') && (paymentActionsBlocked || returnPending)) return;
    if (action === 'cancel') {
      if (paymentActionsBlocked || !open || !canReadPrint || !canEditInvoice || submitting || invoiceWriteBusy || !invoiceWriteOwner.capture()) return;
      openCancelInvoiceDialog();
      return;
    }

    const operation = beginInvoiceWrite(action, canReadPrint && (action === 'copy' ? canCreateInvoice : action === 'delete' ? canDeleteInvoice : canEditInvoice));
    if (!operation) return;
    const sourceAtAction = editorSourceKey;
    const planAtAction = serverPlanKey;
    const currentPayload = () => operation.isCurrent() && latestEditorDraft.current.ready && !latestEditorDraft.current.conflict
      && latestEditorDraft.current.source === sourceAtAction && latestEditorDraft.current.plan === planAtAction;
    try {
      const actionMeta = {
        send: { title: 'Отправить счёт', message: 'Сформировать документ WORD и отправить на email клиента?', confirmLabel: 'Отправить' },
        copy: { title: 'Копия счёта', message: 'Создать копию текущего счёта?', confirmLabel: 'Копировать' },
        paid: { title: 'Отметить оплаченным', message: 'Отметить счёт как оплаченный?', confirmLabel: 'Оплачен' },
        delete: { title: 'Удалить счёт', message: 'Удалить счёт без возможности восстановления?', confirmLabel: 'Удалить' },
        markNotSigned: { title: 'Отметить неподписанным', message: 'Перевести счёт в статус “не подписан”?', confirmLabel: 'Не подписан' },
        sendToSigning: { title: 'Отправить на подписание', message: 'Перевести счёт в статус “на подписании”?', confirmLabel: 'На подписание' },
        markSigned: { title: 'Отметить подписанным', message: 'Отметить счёт как подписанный клиентом?', confirmLabel: 'Подписан' },
      }[action];

      const accepted = (action === 'copy' && Boolean(pendingCopy)) || await confirm({
        title: actionMeta.title,
        description: actionMeta.message,
        confirmLabel: actionMeta.confirmLabel,
        cancelLabel: 'Отмена',
        variant: action === 'delete' ? 'danger' : 'primary',
      });
      if (!accepted || !operation.isCurrent() || (action === 'copy' || action === 'paid') && !currentPayload()) return;

      if (action === 'markNotSigned' || action === 'sendToSigning' || action === 'markSigned') {
        if (!invoice?.id) {
          throw new Error('Сначала сохраните счёт, затем можно менять статус подписания.');
        }

        const workflowStatus: InvoiceWorkflowStatus =
          action === 'sendToSigning'
            ? 'OnSigning'
            : action === 'markSigned'
              ? 'SignedByClient'
              : 'NotSigned';
        const reason = await requestFinancialActionReason('смены статуса документа');
        if (reason === undefined || !operation.isCurrent() || latestEditorDraft.current.invoiceAnnulled) return;

        const updated = await awaitOwnedUiResult(() => apiService.updateInvoiceWorkflowStatus(
          invoice.id,
          workflowStatus,
          reason,
        ), operation.isCurrent);

        setForm((prev) => ({
          ...prev,
          workflowStatus: updated.workflowStatus ?? prev.workflowStatus,
        }));
        if (updated.workflowStatus) syncConfirmedStatus(updated, { workflowStatus: updated.workflowStatus });
        await refreshAfterInvoiceWrite(operation);
        toast.success(
          action === 'sendToSigning'
            ? 'Счёт отправлен на подписание.'
            : action === 'markSigned'
              ? 'Счёт отмечен подписанным.'
              : 'Счёт отмечен неподписанным.',
          'Статус счёта обновлён',
        );
        return;
      }

      if (action === 'copy') {
        const payload = pendingCopy ?? buildInvoicePayload({
          replaceInstallmentPlan: Boolean(installmentPlan ?? relatedInstallmentPlan),
          includeActLinks: false,
        });
        if (!pendingCopy) {
          payload.clientRequestId = createClientRequestId();
          payload.number = `${form.number || 'Счёт'} (копия)`;
          delete payload.expectedInstallmentPayments;
        }
        if (!operation.isCurrent()) return;
        await sendCreation('copy', payload, operation);
        try {
          await refreshAfterInvoiceWrite(operation);
        } catch (error) {
          if (operation.isCurrent() && !(error instanceof StaleUiOperationError)) {
            toast.error('Копия создана. Обновите список счетов, чтобы увидеть изменения.');
          }
          return;
        }
        toast.success('Создана копия текущего счета.', 'Копия создана');
        return;
      }

      if (action === 'paid' && invoice?.id) {
        const nextStatus: PaymentStatus = 'Completed';
        const payload = buildInvoicePayload({ statusOverride: nextStatus });
        const reason = await requestFinancialActionReason('изменения статуса оплаты');
        if (reason === undefined || !currentPayload()) {
          return;
        }
        payload.actionReason = reason;
        const updated = await awaitOwnedUiResult(() => apiService.updateInvoice(invoice.id, payload), operation.isCurrent);
        setForm((prev) => ({ ...prev, status: nextStatus }));
        if (updated?.status === nextStatus) syncConfirmedStatus(updated, { status: nextStatus });
        setDisplayPayments((prev) => prev.map((payment) => (
          payment.documentKind === 'Invoice'
            ? {
                ...payment,
                status: nextStatus,
                paidDate: nextStatus === 'Completed'
                  ? (form.paidDate || payment.paidDate || defaultDate)
                  : undefined,
              }
            : payment
        )));
        await refreshAfterInvoiceWrite(operation);
        toast.success('Статус счета обновлен: оплачен.', 'Счет обновлен');
        return;
      }

      if (action === 'delete' && invoice?.id) {
        await awaitOwnedUiResult(() => apiService.deleteInvoice(invoice.id), operation.isCurrent);
        await refreshAfterInvoiceWrite(operation);
        toast.success('Счет удален.');
        const closeOwner = invoiceWriteOwner.capture();
        deferClose(() => { if (closeOwner?.isCurrent()) leaveInvoiceCard(onClose); });
        return;
      }
    } catch (err) {
      if (!operation.isCurrent() || err instanceof StaleUiOperationError) return;
      toast.error(err instanceof Error ? err.message : 'Не удалось выполнить действие по счету.');
    } finally { operation.finish(); }
  };

  const amountValue = parseMoneyInput(form.amount);
  const namedLineItems = lineItems.filter((item) => item.name.trim());
  const printableAmount = formatCurrencySmart(amountValue).full;
  const statusMeta: Record<PaymentStatus, { label: string; className: string }> = {
    Pending: { label: 'Создан', className: 'bg-slate-100 text-slate-700 border border-slate-200' },
    Processing: { label: 'Частично оплачен', className: 'bg-blue-100 text-blue-700 border border-blue-200' },
    Completed: { label: 'Оплачен', className: 'bg-emerald-100 text-emerald-700 border border-emerald-200' },
    Cancelled: { label: 'Отменен', className: 'bg-rose-100 text-rose-700 border border-rose-200' },
    Overdue: { label: 'Просрочен', className: 'bg-amber-100 text-amber-700 border border-amber-200' },
  };
  const relatedPaymentStatusMeta: Record<PaymentStatus, string> = {
    Pending: 'bg-slate-100 text-slate-700',
    Processing: 'bg-blue-100 text-blue-700',
    Completed: 'bg-emerald-100 text-emerald-700',
    Cancelled: 'bg-rose-100 text-rose-700',
    Overdue: 'bg-amber-100 text-amber-700',
  };
  const relatedPaymentStatusLabel: Record<PaymentStatus, string> = {
    Pending: t('pending') ?? 'Ожидается',
    Processing: t('processingStatus') ?? 'Частично оплачено',
    Completed: t('completedStatus') ?? 'Оплачен',
    Cancelled: t('cancelledStatus') ?? 'Отменён',
    Overdue: t('overdue') ?? 'Просрочен',
  };
  const invoiceStatusMeta: Record<PaymentStatus, { label: string; className: string }> = {
    Pending: { label: 'Не оплачен', className: 'bg-slate-100 text-slate-700 border border-slate-200' },
    Processing: { label: 'Частично оплачен', className: 'bg-blue-100 text-blue-700 border border-blue-200' },
    Completed: { label: 'Оплачен', className: 'bg-emerald-100 text-emerald-700 border border-emerald-200' },
    Cancelled: { label: 'Отменен', className: 'bg-slate-100 text-slate-700 border border-slate-200' },
    Overdue: { label: 'Просрочен', className: 'bg-rose-100 text-rose-700 border border-rose-200' },
  };
  const invoicePaymentStatusLabel: Record<PaymentStatus, string> = {
    Pending: 'Не оплачен',
    Processing: 'Частично оплачен',
    Completed: 'Оплачен',
    Cancelled: t('cancelledStatus') ?? 'Отменён',
    Overdue: t('overdue') ?? 'Просрочен',
  };
  const showOutstandingDebt = !paymentSummaryBlocked && statusSnapshot.outstandingAmount > 0;
  const currentStatusMeta = paymentSummaryBlocked
    ? { ...invoiceStatusMeta.Pending, label: paymentsLoading ? 'Проверяем оплату' : 'Статус оплаты неизвестен' }
    : invoice?.accrualReversal && statusSnapshot.outstandingAmount === 0
      ? { ...invoiceStatusMeta.Completed, label: 'Закрыт сторно' }
      : invoiceStatusMeta[effectiveInvoiceStatus] ?? invoiceStatusMeta.Pending;
  const currentWorkflowStatus = form.workflowStatus;
  const currentWorkflowStatusMeta = {
    label: invoiceWorkflowStatusLabels[currentWorkflowStatus] ?? DEFAULT_INVOICE_WORKFLOW_STATUS_LABELS[currentWorkflowStatus],
    className: INVOICE_WORKFLOW_STATUS_CLASSES[currentWorkflowStatus] ?? INVOICE_WORKFLOW_STATUS_CLASSES.Draft,
  };
  void statusMeta;
  void relatedPaymentStatusLabel;
  const canManageRelatedPayments = mode === 'edit' && !!invoice?.invoiceEntityId;
  const canShowRelatedPaymentActions = mode === 'edit' && !!onAddRelatedPayment;
  const createCaseStub = useMemo<ClientCase>(() => ({
    id: 0,
    clientId: caseOwnerClientIdNumber,
    legalEntityId: caseOwnerLegalEntityIdNumber,
    title: '',
    description: '',
    status: 'Open',
    createdAt: new Date().toISOString(),
  }), [caseOwnerClientIdNumber, caseOwnerLegalEntityIdNumber]);
  const statusHistorySection = (
    <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Статус счета</p>
          <span
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-slate-200 px-2 text-xs font-semibold text-slate-700"
            title="Количество связанных платежей"
          >
            {statusSnapshot.sourcePayments.length}
          </span>
        </div>
        <div className="flex justify-center">
          <span className={`inline-flex min-w-[180px] items-center justify-center rounded-full px-4 py-2 text-sm font-semibold ${currentStatusMeta.className}`}>
            {currentStatusMeta.label}
          </span>
        </div>
        <p className="text-center text-sm text-slate-600">{statusSnapshot.reason}</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white px-3 py-3 text-center">
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Оплачено</div>
            <div className="mt-1 font-semibold text-slate-900">{formatCurrencySmart(statusSnapshot.paidAmount).full}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white px-3 py-3 text-center">
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Остаток</div>
            <div className="mt-1 font-semibold text-slate-900">{formatCurrencySmart(statusSnapshot.outstandingAmount).full}</div>
          </div>
        </div>
      </div>

      <div className="mt-4 border-t border-slate-200 pt-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Хроника статуса</p>
            <p className="mt-1 text-xs text-slate-500">Изменения собираются по связанным платежам и самому счету.</p>
          </div>
          <span
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-slate-200 px-2 text-xs font-semibold text-slate-700"
            title="Количество записей в хронике"
          >
            {statusSnapshot.timeline.length}
          </span>
        </div>

        <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
          {statusSnapshot.timeline.map((entry) => (
            <div
              key={entry.key}
              className={`rounded-xl border px-3 py-3 ${
                entry.isCurrent
                  ? 'border-blue-200 bg-blue-50/80'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900">{entry.title}</p>
                  <p className="mt-1 text-sm text-slate-600">{entry.description}</p>
                </div>
                <span className="whitespace-nowrap text-xs text-slate-400">{entry.timestampLabel}</span>
              </div>
              <p className="mt-2 text-xs text-slate-500">{entry.sourceLabel}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
  const auditInfoSection = mode === 'edit' && invoice ? (
    <ObjectAuditLauncher
      objectType="payment"
      objectId={invoice.id}
      createdAt={invoice.createdAt}
      createdByUserName={invoice.auditCreatedByUserName}
      updatedAt={invoice.auditUpdatedAt}
      updatedByUserName={invoice.auditUpdatedByUserName}
      isDeleted={invoice.auditIsDeleted}
      deletedAt={invoice.auditDeletedAt}
      deletedByUserName={invoice.auditDeletedByUserName}
      triggerTitle="Аудит счета"
      triggerDescription="Паспорт счета и история изменений открываются в отдельном окне."
      title="История счета"
      subtitle="Здесь собраны базовые audit-данные и все изменения по выбранному счету."
    />
  ) : null;
  const documentsSection = (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <header className="flex flex-col gap-1 border-b border-slate-200 pb-3">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {t('invoiceDocumentsTitle') ?? 'Связанные документы'}
        </span>
      </header>
      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="font-medium text-slate-700">{t('cases') ?? 'Дела'}</span>
              <p className="mt-1 text-xs text-slate-500">
                Выберите дело клиента, к которому относится счёт.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                title="Выбрать дело"
                aria-label="Выбрать дело"
                onClick={() => {
                  if (!canReadCaseOptions || !caseReadSession.authenticated || !isCaseReadOwnerCurrent(caseReadOwnerAtRender)
                    || !isAuthSessionIdentityCurrent(caseReadSession)) return;
                  setCaseDropdownOpen((prev) => !prev);
                  setActDropdownOpen(false);
                }}
                disabled={!caseOwnerKey || !canReadCaseOptions || !caseReadSession.authenticated}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <List className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="Создать дело"
                aria-label="Создать дело"
                onClick={() => { if (canCreateRelatedCase && !caseCreation.busy) setCreateCaseOpen(true); }}
                disabled={!caseOwnerKey || !canCreateRelatedCase || caseCreation.busy}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="min-h-[136px] rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            {!caseOwnerKey ? (
              <div className="flex min-h-[108px] items-center justify-center text-center text-xs text-slate-500">
                {isIncome ? 'Сначала выберите клиента.' : 'Сначала выберите клиента, к которому относится расход.'}
              </div>
            ) : selectedClientCaseIds.length === 0 ? (
              <div className="flex min-h-[108px] items-center justify-center text-center text-xs text-slate-500">
                Дела еще не добавлены в счет.
              </div>
            ) : (
              <div className="space-y-2">
                {selectedClientCaseIds.map((id) => {
                  const selectedCase = clientCaseOptions.find((item) => item.id === id) ?? null;
                  return (
                    <div
                      key={id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-blue-200 bg-white px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-900">
                          {clientCaseLabel(selectedCase ?? {
                            id,
                            clientId: caseOwnerClientIdNumber,
                            legalEntityId: caseOwnerLegalEntityIdNumber,
                            title: '',
                            status: '',
                            createdAt: '',
                          })}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">{clientCaseStatusLabel(selectedCase?.status)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSelectedClientCase(id)}
                        className="rounded-full p-1 text-slate-500 transition hover:bg-slate-100"
                        aria-label={t('clear') ?? 'Очистить'}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {caseDropdownOpen && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Выберите дело</span>
                <button
                  type="button"
                  onClick={() => setCaseDropdownOpen(false)}
                  className="rounded-full p-1 text-slate-500 hover:bg-slate-100"
                  aria-label={t('clear') ?? 'Очистить'}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="max-h-56 overflow-auto p-2">
                {clientCasesLoading ? (
                  <div className="flex items-center gap-2 px-2 py-3 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> {t('loading') ?? 'Загрузка...'}
                  </div>
                ) : clientCasesError ? (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-600">{clientCasesError}</div>
                ) : clientCaseOptions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">
                    У выбранного клиента пока нет дел.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {clientCaseOptions.map((clientCase) => {
                      const checked = selectedClientCaseIds.includes(clientCase.id);
                      return (
                        <button
                          key={clientCase.id}
                          type="button"
                          onClick={() => toggleClientCase(clientCase.id)}
                          className={`flex w-full items-start gap-3 rounded-xl border px-3 py-2 text-left transition ${
                            checked ? 'border-blue-200 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <span className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border ${
                            checked ? 'border-blue-500 bg-blue-500 text-white' : 'border-slate-300 bg-white text-transparent'
                          }`}>
                            <Check className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-slate-900">{clientCaseLabel(clientCase)}</span>
                            <span className="mt-1 block text-xs text-slate-500">{clientCaseStatusLabel(clientCase.status)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">Комментарий по делу</span>
            <textarea
              value={form.clientCaseReference}
              onChange={handleChange('clientCaseReference')}
              rows={2}
              placeholder="Например: дело ожидает подтверждения документов"
              className="min-h-[96px] resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
            />
          </label>
        </div>

        <div className="space-y-3 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="font-medium text-slate-700">{t('acts') ?? 'Акты'}</span>
              <p className="mt-1 text-xs text-slate-500">
                Выберите акт {isIncome ? 'клиента' : 'поставщика'} из списка или создайте новый.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                title="Выбрать акт"
                aria-label="Выбрать акт"
                onClick={() => {
                  setActDropdownOpen((prev) => !prev);
                  setCaseDropdownOpen(false);
                }}
                disabled={!form.clientId && !form.legalEntityId}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <List className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="Создать акт"
                aria-label="Создать акт"
                onClick={() => {
                  if (openActCreatePage()) {
                    return;
                  }
                  setDraftAct((prev) => ({
                    ...prev,
                    date: form.date || prev.date,
                    amount: form.amount || prev.amount,
                  }));
                  setCreateActError(null);
                  setCreateActOpen(true);
                }}
                disabled={!form.clientId && !form.legalEntityId}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="min-h-[136px] rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            {!form.clientId && !form.legalEntityId ? (
              <div className="flex min-h-[108px] items-center justify-center text-center text-xs text-slate-500">
                Сначала выберите {counterpartyObjectLabel}.
              </div>
            ) : selectedActs.length === 0 ? (
              <div className="flex min-h-[108px] items-center justify-center text-center text-xs text-slate-500">
                Акты еще не добавлены в счет.
              </div>
            ) : (
              <div className="space-y-2">
                {selectedActs.map((act) => (
                  <div
                    key={act.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-white px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-900">{actLabel(act)}</div>
                      <div className="mt-1 text-xs text-slate-500">
                        {formatDate(act.date)} · {formatCurrencySmart(act.amount ?? 0).full}
                      </div>
                    </div>
                    {protectedActIds.has(act.id) ? (
                      <span className="text-xs text-slate-600">Связь с актом защищена</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => removeSelectedAct(act.id)}
                        className="rounded-full p-1 text-slate-500 transition hover:bg-slate-100"
                        aria-label={t('clear') ?? 'Очистить'}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {actDropdownOpen && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Выберите акт</span>
                <button
                  type="button"
                  onClick={() => setActDropdownOpen(false)}
                  className="rounded-full p-1 text-slate-500 hover:bg-slate-100"
                  aria-label={t('clear') ?? 'Очистить'}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="max-h-56 overflow-auto p-2">
                {actsLoading ? (
                  <div className="flex items-center gap-2 px-2 py-3 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> {t('loading') ?? 'Загрузка...'}
                  </div>
                ) : actsError ? (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-600">{actsError}</div>
                ) : actOptions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">
                    У выбранного {counterpartyObjectLabel} пока нет актов.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {actOptions.map((act) => {
                      const checked = selectedActs.some((item) => item.id === act.id);
                      return (
                        <button
                          key={act.id}
                          type="button"
                          onClick={() => toggleAct(act)}
                          disabled={protectedActIds.has(act.id)}
                          className={`flex w-full items-start gap-3 rounded-xl border px-3 py-2 text-left transition ${
                            checked ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <span className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-md border ${
                            checked ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 bg-white text-transparent'
                          }`}>
                            <Check className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-slate-900">{actLabel(act)}</span>
                            <span className="mt-1 block text-xs text-slate-500">
                              {formatDate(act.date)} · {formatCurrencySmart(act.amount ?? 0).full}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('invoiceManualActLabel') ?? 'Комментарий по акту'}</span>
            <textarea
              value={form.actReference}
              onChange={handleChange('actReference')}
              rows={2}
              placeholder={t('invoiceActManualPlaceholder') ?? 'Например: акт будет подписан позже'}
              className="min-h-[96px] resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
            />
          </label>
        </div>
      </div>
    </section>
  );
  const lineItemLookupQueryTrimmed = lineItemLookupQuery.trim();
  const activeLineItemCategoryLabel = activeLineItemLookup?.serviceCategoryId
    ? serviceCategoryById.get(Number(activeLineItemLookup.serviceCategoryId)) ?? `Выбранная категория #${activeLineItemLookup.serviceCategoryId}`
    : 'Все категории';
  const activeLineItemSelectedServiceId = activeLineItemLookup
    ? String(resolveLineItemTemplate(activeLineItemLookup)?.id ?? '')
    : '';
  const canApplyCustomServiceName = Boolean(lineItemLookupState)
    && Boolean(lineItemLookupQueryTrimmed)
    && !lineItemServiceLookupOptions.some(
      (option) => normalizeLookupName(option.label) === normalizeLookupName(lineItemLookupQueryTrimmed),
    );

  if (!open) return null;

  const content = (
    <div className={`relative w-full overflow-hidden rounded-2xl bg-white ${isPageMode ? 'max-w-none border border-slate-200 shadow-sm' : 'max-w-[85rem] shadow-2xl'}`}>
      <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
        <div className="flex items-center gap-3">
          {isPageMode && (
            <button
              type="button"
              onClick={() => leaveInvoiceCard(onBack ?? onClose)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" />
              Назад
            </button>
          )}
          <div>
            <h2 className="text-xl font-semibold text-slate-900">
              {isPageMode && pageViewMode
                ? `Счёт №${form.number || '—'} от ${formatDate(form.date) || '—'}`
                : mode === 'edit'
                ? t('invoiceEdit') ?? 'Редактировать счёт'
                : t('invoiceCreate') ?? 'Создать счёт'}
            </h2>
            <p className="text-sm text-slate-500">
              {isPageMode && pageViewMode
                ? 'Просмотр счёта с действиями и документом для печати/отправки'
                : t('invoiceModalSubtitle') ?? 'Укажите параметры счёта'}
            </p>
          </div>
        </div>
        {isPageMode && mode === 'edit' && (
          <div className="flex items-center gap-2">
            <span className={`rounded-full px-3 py-1 text-sm font-semibold ${currentStatusMeta.className}`}>{currentStatusMeta.label}</span>
            <span
              data-testid="invoice-header-workflow-status-badge"
              title="Статус документа"
              className={`rounded-full px-3 py-1 text-sm font-semibold ${currentWorkflowStatusMeta.className}`}
            >
              {currentWorkflowStatusMeta.label}
            </span>
            {pageViewMode ? (
              <button
                type="button"
                onClick={() => setPageViewMode(false)}
                disabled={annulledInvoicePage || readOnlyInvoicePage}
                className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-2 text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Редактировать счёт"
                title="Редактировать счёт"
              >
                <Pencil className="h-4 w-4" />
              </button>
            ) : (
              <>
                <button
                  type="submit"
                  form="invoice-edit-form"
                  disabled={submitting || paymentsReadBlocked || editorConflict || invoiceAnnulled}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  {mode === 'edit' ? 'Сохранить' : t('invoiceCreate') ?? 'Создать счёт'}
                </button>
                <button
                  type="button"
                  onClick={() => setPageViewMode(true)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-100"
                >
                  {t('cancel') ?? 'Отмена'}
                </button>
              </>
            )}
          </div>
        )}
        {!isPageMode && (
          <button
            type="button"
            onClick={() => leaveInvoiceCard(onClose)}
            className="rounded-full p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
            aria-label={t('close') ?? 'Закрыть'}
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {annulledInvoicePage && (
        <div className="mx-3 my-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <p>Аннулированный счёт нельзя вернуть в работу сменой статуса. Для восстановления нужны подтверждённая история отмены и отсутствие связанных оплат, актов, рассрочек и платных задач.</p>
          {canRequestRestore && (
            <button type="button" disabled={submitting || invoiceWriteBusy || editorConflict} onClick={() => void handleRestoreInvoice()}
              className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50">
              Восстановить счёт
            </button>
          )}
        </div>
      )}

      {retry && (
        <div className="mx-3 my-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p role="status">
            {pendingCopy ? 'Создание копии' : 'Сохранение счёта'} №{retry.payload.number}
            {retry.payload.creationCredit ? ` с зачётом ${formatCurrencySmart(retry.payload.creationCredit.amount).full}` : ''} пока не подтверждено.
            {' '}При повторе отправятся те же данные.
          </p>
          {pendingCopy ? (
            <button type="button" onClick={() => void handlePageAction('copy')}
              disabled={copyBlocked}
              className="rounded border border-amber-300 px-2 py-1 font-medium disabled:opacity-60">
              Повторить создание копии
            </button>
          ) : (
            <button type="submit" form="invoice-edit-form" disabled={submitting || invoiceWriteBusy || !canCreateInvoice}
              className="rounded border border-amber-300 px-2 py-1 font-medium disabled:opacity-60">
              Повторить сохранение счёта
            </button>
          )}
        </div>
      )}

      {editorConflict && <div role="alert" className="mx-3 my-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <p>{INVOICE_DRAFT_CONFLICT}</p>
        <p>Чтобы не перезаписать чужие изменения, сохранение приостановлено. Скопируйте нужные правки и загрузите актуальный счёт.</p>
        <button type="button" disabled={submitting || editorDraftOwner.busy || !editorReadsReady}
          onClick={() => { void reloadCurrentEditor(); }}
          className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-xs font-semibold disabled:opacity-60">Загрузить актуальный счёт</button>
      </div>}

      {isPageMode && pageViewMode ? (
        <div className="space-y-4 bg-slate-100 px-4 py-4">
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <section className="min-w-0 rounded-xl border border-slate-300 bg-white p-3">
              {canReadPrint && namedLineItems.length > 0 && (
                <div className="mb-4">
                  <h3 className="mb-2 px-1 text-sm font-semibold text-slate-900">Позиции счета · {namedLineItems.length}</h3>
                  <div role="region" aria-label="Позиции счета" tabIndex={0}
                    className="max-h-[min(20rem,45vh)] overflow-y-auto rounded-lg border border-slate-200 focus-visible:ring-2 focus-visible:ring-blue-400">
                    <ol className="divide-y divide-slate-200">
                      {namedLineItems.map((item, index) => (
                        <li key={item.id} className="flex items-start gap-3 px-3 py-2 text-sm">
                          <span className="shrink-0 text-slate-500">{index + 1}.</span>
                          <div className="min-w-0 [overflow-wrap:anywhere]">
                            <p className="whitespace-pre-wrap font-medium text-slate-800">{item.name}</p>
                            <p className="mt-1 text-xs text-slate-600">
                              {item.quantity} {item.unit} × {item.price} = {calculateLineItemAmountValue(item.quantity, item.price, roundLineAmounts)} ₽
                              {hasVatRates && ` · ${lineVatLabel(item.vatRate)}`}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>
              )}
              {open && invoice?.type === 'Income' && canEditInvoiceItems && !invoiceAnnulled
                && (isAdmin || (permissions.acts?.canView && permissions.acts.canEdit)) && !!invoice.acts?.length && (
                <InvoiceServiceReview key={JSON.stringify([referenceScope, caseReadEpoch, permissions.acts, editorSourceKey])}
                  invoice={invoice} services={referencesReady ? services : []}
                  disabled={!editorReadsReady || invoiceWriteBusy || submitting || returnPending || editorConflict
                    || installmentPlanTouched || editorContentKey !== editorSourceKey || cancelDialogOpen || installmentModalOpen}
                  onApproved={async () => {
                    if (onInvoiceReturn) await readReturnedInvoice();
                    else await onRefreshRequested?.();
                  }} />
              )}
              <div className="mb-3 flex items-center justify-between gap-3 px-1">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Печатный шаблон счета</h3>
                </div>
                {documentPreviewLoading ? (
                  <span className="inline-flex items-center gap-2 text-xs text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Загружаем шаблон…
                  </span>
                ) : null}
              </div>

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                {documentPreviewError ? (
                  <div className="flex min-h-[22rem] items-center justify-center px-6 text-center text-sm text-rose-600">
                    {documentPreviewError}
                  </div>
                ) : documentPreviewHtml ? (
                  <iframe
                    title={`Печатный шаблон счета ${form.number || ''}`.trim()}
                    srcDoc={documentPreviewHtml}
                    sandbox="allow-same-origin"
                    className="h-[min(72rem,75vh)] w-full bg-white"
                  />
                ) : (
                  <div className="flex min-h-[22rem] items-center justify-center px-6 text-center text-sm text-slate-500">
                    Подготовка печатного шаблона…
                  </div>
                )}
              </div>
            </section>

            <aside className="space-y-3">
              <div className="rounded-lg border border-slate-300 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xl font-semibold">{printableAmount}</span>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span data-testid="invoice-page-status-badge" title="Статус оплаты" className={`rounded px-3 py-1 text-sm font-semibold ${currentStatusMeta.className}`}>{currentStatusMeta.label}</span>
                    <span data-testid="invoice-page-workflow-status-badge" title="Статус документа" className={`rounded px-3 py-1 text-sm font-semibold ${currentWorkflowStatusMeta.className}`}>{currentWorkflowStatusMeta.label}</span>
                  </div>
                </div>
                <div data-testid="invoice-page-payment-summary" className="mt-3 grid grid-cols-2 gap-2">
                  <div className={`rounded-lg border px-3 py-2 text-center ${showOutstandingDebt ? 'border-rose-200 bg-rose-50' : 'border-slate-200 bg-slate-50'}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Долг</div>
                    <div data-testid="invoice-page-debt-amount" className={`mt-1 text-sm font-semibold tabular-nums ${showOutstandingDebt ? 'text-rose-700' : 'text-slate-700'}`}>
                      {paymentSummaryBlocked ? '—' : formatCurrencySmart(statusSnapshot.outstandingAmount).short}
                    </div>
                  </div>
                  <div className={`rounded-lg border px-3 py-2 text-center ${paymentSummaryBlocked ? 'border-slate-200 bg-slate-50' : 'border-emerald-200 bg-emerald-50'}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Выплачено</div>
                    <div data-testid="invoice-page-paid-amount" className={`mt-1 text-sm font-semibold tabular-nums ${paymentSummaryBlocked ? 'text-slate-700' : 'text-emerald-700'}`}>
                      {paymentSummaryBlocked ? '—' : formatCurrencySmart(statusSnapshot.paidAmount).short}
                    </div>
                  </div>
                </div>
                {returnPending && !paymentSummaryBlocked && !cancelDialogOpen && (
                  <p role="status" className="mt-2 text-sm text-slate-600">Обновляем данные об оплате…</p>
                )}
                {resumeCancelReason && !paymentSummaryBlocked && !returnPending && !invoice?.hasTerminationReplacementSchedule && (
                  <p role="status" className="mt-2 text-sm text-slate-700">
                    Проверьте оплату и заново откройте отмену кнопкой «Отменен».
                    {cancelReason.trim() && ' Введённая причина осталась в форме.'}
                  </p>
                )}
                {invoice?.hasTerminationReplacementSchedule ? (
                  <p className="mt-2 text-sm text-slate-600">
                    График обновлён при расторжении. Оплату можно отметить по новому платежу или связать с банковским поступлением.
                  </p>
                ) : null}
                {invoice?.terminationBasisActId != null ? (
                  <p className="mt-2 text-sm text-slate-600">
                    Счёт на остаток по подписанному акту. Здесь можно отметить полную оплату,
                    а банковское поступление можно связать со счётом в разделе «Деньги».
                  </p>
                ) : null}
                {invoice?.accrualReversal ? (
                  <p className="mt-2 text-sm text-slate-700">
                    Сторно {formatCurrencySmart(invoice.accrualReversal.adjustment).full}.
                    Начисления после сторно {formatCurrencySmart(invoice.accrualReversal.adjustedAccrual).full}.
                  </p>
                ) : null}
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm">
                <div className="mb-2 flex items-center gap-2 font-medium"><Link2 className="h-4 w-4" />Ссылка на счет</div>
                <a href={invoiceLink} className="break-all text-blue-600 underline">{invoiceLink || '—'}</a>
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm">
                <div className="mb-3 flex items-center gap-2 font-medium">
                  <List className="h-4 w-4" />
                  Договор и оплаты
                </div>
                <div className="space-y-3">
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Договор</div>
                    {form.contractId && contractsLoading && !selectedContract ? (
                      <div className="inline-flex items-center gap-2 text-sm text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Загружаем договор...
                      </div>
                    ) : (selectedContract || form.contractId) ? (
                      <button
                        type="button"
                        onClick={() => { void openContractPreview(form.contractId, selectedContract); }}
                        data-testid="invoice-related-contract-link"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left transition hover:border-blue-200 hover:bg-blue-50/40"
                      >
                        <div className="font-medium text-blue-700 underline decoration-blue-300 underline-offset-2">
                          {linkedContractLabel}
                        </div>
                        {selectedContract?.title?.trim() ? (
                          <div className="mt-1 text-xs text-slate-600">{selectedContract.title}</div>
                        ) : (
                          <div className="mt-1 text-xs text-slate-500">Открыть карточку договора</div>
                        )}
                      </button>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-slate-500">
                        Договор не выбран.
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Оплаты</div>
                    {paymentsReadError ? renderPaymentsError() : paymentsLoading ? (
                      <div className="inline-flex items-center gap-2 text-sm text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Загружаем оплаты...
                      </div>
                    ) : displayPayments.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-slate-500">
                        Связанные оплаты пока не добавлены.
                      </div>
                    ) : (
                      <div role="region" aria-label="Связанные оплаты" tabIndex={0} className="max-h-[min(32rem,60vh)] space-y-2 overflow-y-auto">
                        {displayPayments.map((payment) => {
                          const installmentMeta = parseInstallmentPaymentMetadata(payment.systemNotes);
                          const appliedClientBalanceAmount = getAppliedClientBalanceAmount(payment.systemNotes);
                          const expectedPaymentDate = resolveRelatedPaymentExpectedDate(payment);
                          const actualPaymentDate = resolveRelatedPaymentActualDate(payment);
                          const installmentSequenceLabel = installmentMeta
                            ? `${installmentMeta.sequence}/${Math.max(installmentMeta.months, installmentMeta.sequence)}`
                            : null;

                          return (
                            <button
                              key={payment.id}
                              type="button"
                              onClick={() => {
                                if (onEditRelatedPayment) {
                                  closePaymentPreview();
                                  setLocalError(null);
                                  onEditRelatedPayment(payment);
                                  return;
                                }
                                void openPaymentPreview(payment);
                              }}
                              title={`Открыть платеж #${payment.id}`}
                              data-testid={`invoice-related-payment-link-${payment.id}`}
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-left transition hover:border-blue-200 hover:bg-blue-50/40"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-sm font-semibold text-blue-700 underline decoration-blue-300 underline-offset-2">
                                    {formatRelatedPaymentLinkLabel(payment)}
                                  </div>
                                  <div className="mt-0.5 truncate text-xs text-slate-600">
                                    {payment.description?.trim() || 'Без описания'}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                                    <span>Ожидаемая дата: {formatDate(expectedPaymentDate) || '—'}</span>
                                    {actualPaymentDate ? (
                                      <span>Фактическая дата: {formatDate(actualPaymentDate) || actualPaymentDate}</span>
                                    ) : null}
                                    {payment.account ? <span>Счёт: {payment.account}</span> : null}
                                  </div>
                                </div>
                                <span
                                  className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    relatedPaymentStatusMeta[payment.status] ?? relatedPaymentStatusMeta.Pending
                                  }`}
                                >
                                  {invoicePaymentStatusLabel[payment.status] ?? invoicePaymentStatusLabel.Pending}
                                </span>
                              </div>
                              {(installmentMeta || appliedClientBalanceAmount > 0) ? (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                {installmentMeta ? (
                                  <span className="inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700">
                                    Рассрочка {installmentSequenceLabel}
                                  </span>
                                ) : null}
                                {appliedClientBalanceAmount > 0 ? (
                                  <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                                    Зачтено с баланса: {formatCurrencySmart(appliedClientBalanceAmount).full}
                                  </span>
                                ) : null}
                              </div>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm leading-6">
                <p>
                  <span className="text-slate-500">{counterpartyLabel}:</span>{' '}
                  {selectedClient && onOpenClient ? (
                    <button
                      type="button"
                      onClick={() => handleOpenClientCard(selectedClient.id)}
                      className="text-blue-600 underline hover:text-blue-700"
                    >
                      {selectedClient.name}
                    </button>
                  ) : (
                    selectedClient?.name || '—'
                  )}
                </p>
                {!isIncome && (
                  <p>
                    <span className="text-slate-500">Клиент расхода:</span>{' '}
                    {selectedExpenseClient && onOpenClient ? (
                      <button
                        type="button"
                        onClick={() => handleOpenClientCard(selectedExpenseClient.id)}
                        className="text-blue-600 underline hover:text-blue-700"
                      >
                        {selectedExpenseClient.name}
                      </button>
                    ) : (
                      selectedExpenseClient?.name || '—'
                    )}
                  </p>
                )}
                <p><span className="text-slate-500">{t('cases') ?? 'Дела'}:</span> {selectedClientCasesSummary || '—'}</p>
                <p><span className="text-slate-500">Комментарий по делу:</span> {form.clientCaseReference || '—'}</p>
                <p>
                  <span className="text-slate-500">{t('acts') ?? 'Акты'}:</span>{' '}
                  {selectedActs.length === 0 ? '—' : onOpenActPage ? (
                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 align-middle">
                      {selectedActs.map((act, index) => (
                        <Fragment key={act.id}>
                          {index > 0 ? <span className="text-slate-400">,</span> : null}
                          <button
                            type="button"
                            onClick={() => handleOpenActPage(act)}
                            data-testid={`invoice-related-act-link-${act.id}`}
                            className="text-blue-600 underline hover:text-blue-700"
                          >
                            {actLabel(act) || `Акт #${act.id}`}
                          </button>
                        </Fragment>
                      ))}
                    </span>
                  ) : (
                    selectedActsSummary || '—'
                  )}
                </p>
                <p><span className="text-slate-500">{t('invoiceManualActLabel') ?? 'Комментарий по акту'}:</span> {form.actReference || '—'}</p>
                <p><span className="text-slate-500">Дата выставления:</span> {formatDate(form.date) || '—'}</p>
                <p><span className="text-slate-500">Срок оплаты:</span> {formatDate(form.dueDate) || '—'}</p>
                <p><span className="text-slate-500">Комментарий для клиента:</span> {form.description || '—'}</p>
                <p><span className="text-slate-500">Не для бухгалтерии:</span> {form.isNotForAccounting ? 'Да' : 'Нет'}</p>
                <p><span className="text-slate-500">Дата оплаты:</span> {formatDate(form.paidDate) || '—'}</p>
              </div>

              {auditInfoSection}
            </aside>
          </div>

          <div className="flex flex-wrap items-start gap-2 rounded-lg border border-slate-300 bg-white p-2 [&_button]:h-10 [&_button]:whitespace-nowrap">
            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
            <button type="button" onClick={() => void handlePageAction('send')} disabled={delivery.busy || !canReadPrint || !canExport} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-60"><Send className="h-4 w-4" />Отправить</button>
            {isAdmin && invoice && (invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId) ? (
              <button type="button" onClick={() => { if (canReadPrint && canExport && delivery.capture()) setMessengerDeliveryOpen(delivery.scope); }} className="inline-flex items-center justify-center gap-2 rounded border border-violet-200 bg-white px-3 py-2 text-sm text-violet-700"><Send className="h-4 w-4" />Мессенджер</button>
            ) : null}
            {isAdmin && invoice && (invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId) ? (
              <button type="button" onClick={() => { if (canReadPrint && canExport && delivery.capture()) setElectronicSignatureOpen(delivery.scope); }} className="inline-flex items-center justify-center gap-2 rounded border border-blue-200 bg-white px-3 py-2 text-sm text-blue-700"><FileText className="h-4 w-4" />Э-подпись</button>
            ) : null}
            </div>
            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setPrintMenuOpen((prev) => !prev);
                  setDownloadMenuOpen(false);
                }}
                aria-expanded={printMenuOpen}
                aria-describedby={canReadPrint && !canExport ? exportHelpId : undefined}
                ref={printButtonRef}
                disabled={!canReadPrint || !canExport}
                className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Printer className="h-4 w-4" />Печать<ChevronDown className="h-4 w-4" />
              </button>
              {printMenuOpen ? (
                <div ref={printMenuLayout} className="absolute bottom-full left-0 z-30 mb-2 max-h-[70dvh] overflow-y-auto w-[24rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                  {[
                    { label: 'Счет', templateKey: undefined },
                    { label: 'Счет-договор', templateKey: INVOICE_OFFER_TEMPLATE_KEY },
                    { label: 'Заказ', templateKey: INVOICE_ORDER_TEMPLATE_KEY },
                  ].map((document) => (
                    <div key={document.label} className="rounded-lg px-1 py-1">
                      <div className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{document.label}</div>
                      <div className="grid grid-cols-2 gap-1">
                        <button type="button" onClick={() => requestDocumentCopy('print', undefined, document.templateKey)} className="col-span-2 rounded-md px-2 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50">
                          По настройкам документа
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPrintMenuOpen(false);
                            void handlePrintDocument(document.templateKey, false);
                          }}
                          className="rounded-md px-2 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                        >
                          Без подписи и печати
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPrintMenuOpen(false);
                            void handlePrintDocument(document.templateKey, true);
                          }}
                          className="rounded-md px-2 py-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50"
                        >
                          С подписью и печатью
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void handleUploadDocumentToYandexDisk()}
              disabled={delivery.busy || !canSendToDisk}
              className="inline-flex items-center justify-center gap-2 rounded border border-sky-200 bg-white px-3 py-2 text-sm text-sky-700 disabled:opacity-60"
            >
              {yandexDiskUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              Я.Диск
            </button>
            <div className="relative" ref={downloadMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setDownloadMenuOpen((prev) => !prev);
                  setPrintMenuOpen(false);
                }}
                aria-expanded={downloadMenuOpen}
                aria-describedby={canReadPrint && !canExport ? exportHelpId : undefined}
                disabled={!canReadPrint || !canExport}
                className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Download className="h-4 w-4" />Скачать<ChevronDown className="h-4 w-4" />
              </button>
              {downloadMenuOpen ? (
                <div ref={downloadMenuLayout} className="absolute bottom-full left-0 z-20 mb-2 max-h-[70dvh] overflow-y-auto w-[28rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                  {[
                    { label: 'Счет', templateKey: undefined, tone: 'text-slate-700' },
                    { label: 'Счет-договор', templateKey: INVOICE_OFFER_TEMPLATE_KEY, tone: 'text-emerald-700' },
                    { label: 'Заказ', templateKey: INVOICE_ORDER_TEMPLATE_KEY, tone: 'text-amber-800' },
                  ].map((document) => (
                    <div key={document.label} className="rounded-lg px-1 py-1">
                      <div className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{document.label}</div>
                      <div className="grid grid-cols-2 gap-1">
                        {[
                          ...(['pdf', 'word'] as const).map(format => ({ signed: undefined, label: `${format === 'pdf' ? 'PDF' : 'Word'} по настройкам` })),
                          ...(['pdf', 'word'] as const).flatMap((format) => ([
                          { signed: false, label: `${format === 'pdf' ? 'PDF' : 'Word'} без подписи и печати` },
                          { signed: true, label: `${format === 'pdf' ? 'PDF' : 'Word'} с подписью и печатью` },
                          ])),
                        ].map((variant) => (
                          <button
                            key={variant.label}
                            type="button"
                            onClick={() => void requestDocumentCopy(
                              variant.label.startsWith('PDF') ? 'pdf' : 'word',
                              variant.signed,
                              document.templateKey,
                            )}
                            aria-label={`${document.label}: ${variant.label}`}
                            className={`rounded-md px-2 py-2 text-left text-sm hover:bg-slate-50 ${variant.signed === undefined ? 'font-medium text-blue-700 hover:bg-blue-50' : variant.signed ? 'font-medium text-emerald-700 hover:bg-emerald-50' : document.tone}`}
                          >
                            {variant.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            </div>
            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
              <button type="button" onClick={() => void handlePageAction('markNotSigned')} disabled={submitting || invoiceWriteBusy || !canReadPrint || !canEditInvoice} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm"><Ban className="h-4 w-4" />Не подписан</button>
              <button type="button" onClick={() => void handlePageAction('sendToSigning')} disabled={submitting || invoiceWriteBusy || !canReadPrint || !canEditInvoice} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm"><Send className="h-4 w-4" />На подписание</button>
              <button type="button" onClick={() => void handlePageAction('markSigned')} disabled={submitting || invoiceWriteBusy || !canReadPrint || !canEditInvoice} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm"><Check className="h-4 w-4" />Подписан</button>
            </div>
            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
              <button type="button" onClick={() => void handlePageAction('copy')} disabled={Boolean(pendingCopy) || copyBlocked} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"><Copy className="h-4 w-4" />Копировать</button>
              <button type="button" onClick={() => void handlePageAction('paid')} disabled={paymentActionsBlocked || returnPending || submitting || invoiceWriteBusy || !canReadPrint || !canEditInvoice || invoice?.hasTerminationReplacementSchedule} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"><Check className="h-4 w-4" />Оплачен</button>
              <button type="button" onClick={() => void handlePageAction('cancel')} disabled={paymentActionsBlocked || submitting || invoiceWriteBusy || !canReadPrint || !canEditInvoice || invoice?.hasTerminationReplacementSchedule} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"><Ban className="h-4 w-4" />Отменен</button>
              <button type="button" onClick={() => void handlePageAction('delete')} disabled={submitting || invoiceWriteBusy || !canReadPrint || !canDeleteInvoice} className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm"><Trash2 className="h-4 w-4" />Удалить</button>
            </div>
            {canReadPrint && !canExport ? (
              <p id={exportHelpId} className="basis-full px-1 text-sm text-slate-600">
                Для печати и скачивания счёта нужно право «Экспорт» в разделе «Счета».
              </p>
            ) : null}
          </div>
        </div>
      ) : (
      <form id="invoice-edit-form" onSubmit={handleSubmit} className={`${isPageMode ? 'px-6 py-5' : 'max-h-[75vh] overflow-y-auto px-6 py-5'} space-y-6`}>
        {invoiceAnnulled && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Счёт аннулирован. Сохранение недоступно. Скопируйте нужные правки перед закрытием.
          </p>
        )}
        <fieldset disabled={submitting || invoiceWriteBusy || Boolean(pendingCreate)} className="contents">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_420px] xl:items-start">
            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5">
                          <header className="flex flex-col gap-1 border-b border-slate-200 pb-3">
                            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {t('invoiceMainDetailsTitle') ?? 'Основные параметры'}
                            </span>
              
                          </header>

                          <div className="mt-4 space-y-4">
                            <div className="flex flex-col gap-2">
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <span className="font-medium text-slate-700">{t('invoiceType') ?? 'Тип счёта'}</span>
                                {lockType && mode === 'edit' && (
                                  <span className="text-xs text-slate-500">
                                    {t('invoiceTypeEditHint') ?? 'Можно изменить тип, если счёт попал не в ту группу.'}
                                  </span>
                                )}
                              </div>
                              <div>
                                {isTypeLocked ? (
                                  <span
                                    className={`inline-flex items-center gap-2 self-start rounded-full px-4 py-1 text-sm font-semibold ${
                                      typeBadgeClasses[form.type]
                                    }`}
                                  >
                                    {form.type === 'Income'
                                      ? t('invoiceTypeIncome') ?? 'Доходные счета'
                                      : t('invoiceTypeExpense') ?? 'Расходные счета'}
                                  </span>
                                ) : (
                                  <div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-slate-200 bg-white/80 p-1">
                                    {typeOptions.map((option) => {
                                      const active = option === form.type;
                                      return (
                                        <button
                                          key={option}
                                          type="button"
                                          onClick={() => handleTypeSelect(option)}
                                          className={`rounded-full px-4 py-1 text-sm font-medium transition-colors ${
                                            active
                                              ? 'bg-blue-600 text-white shadow'
                                              : 'bg-transparent text-slate-600 hover:bg-slate-100'
                                          }`}
                                        >
                                          {option === 'Income'
                                            ? t('invoiceTypeIncomeShort') ?? t('invoiceTypeIncome') ?? 'Доходные'
                                            : t('invoiceTypeExpenseShort') ?? t('invoiceTypeExpense') ?? 'Расходные'}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div className="flex flex-col gap-1">
                                <label className="flex flex-col gap-1 text-sm">
                                  <span className="flex min-h-7 items-center font-medium text-slate-700">{t('invoiceNumber') ?? 'Номер счёта'}</span>
                                  <input
                                    type="text"
                                    value={form.number}
                                    onChange={handleChange('number')}
                                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                    required
                                  />
                                </label>
                                {numberPreviewError ? (
                                  <div role="alert" className="space-y-1 text-xs text-red-700">
                                    <p>{numberPreviewError}</p>
                                    <button
                                      type="button"
                                      onClick={() => setNumberPreviewReload((value) => value + 1)}
                                      className="rounded-lg border border-red-200 px-2 py-1 font-semibold"
                                    >
                                      Повторить подбор номера
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                              <label className="flex flex-col gap-1 text-sm">
                                <span className="flex min-h-7 items-center justify-between gap-2 font-medium text-slate-700">
                                  {t('invoiceAmount') ?? 'Сумма'}
                                  <button
                                    type="button"
                                    onClick={handleOpenInstallmentCalculator}
                                    disabled={installmentReadBlocked}
                                    title={installmentReadBlocked ? 'Для изменения графика нужны актуальные платежи по счёту.' : undefined}
                                    className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-50"
                                  >
                                    {installmentPlan ? 'Изменить рассрочку' : (t('invoiceInstallmentButton') ?? 'Рассрочка')}
                                  </button>
                                </span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={formatMoneyDisplayValue(form.amount)}
                                  readOnly
                                  className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-right text-sm tabular-nums text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                  placeholder="0,00"
                                />
                                {installmentPlan ? (
                                  <span className={`text-xs ${installmentPlanAmountMismatch || scheduleMismatch ? 'text-amber-700' : 'text-slate-500'}`}>
                                    {installmentPlanAmountMismatch
                                      ? 'Сумма изменилась, пересчитайте рассрочку.'
                                      : scheduleMismatch
                                        ? `По графику ${formatCurrencySmart(scheduledTotal).full}, по условиям рассрочки ${formatCurrencySmart(installmentPlan.toPay).full}. Проверьте платежи.`
                                        : `Настроено платежей: ${installmentPlan.items.length}, к оплате ${formatCurrencySmart(installmentPlan.toPay).short}.`}
                                  </span>
                                ) : null}
                              </label>
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <label className="flex flex-col gap-1 text-sm">
                                <span className="flex min-h-7 items-center font-medium text-slate-700">{t('invoiceStatus') ?? 'Статус'}</span>
                                <SystemSelect
                                  value={form.status}
                                  onChange={handleChange('status')}
                                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                >
                                  <option value="Pending">{t('invoicePendingBadge') ?? t('pending') ?? 'Ожидается'}</option>
                                  <option value="Completed">{t('invoicePaidBadge') ?? t('completedStatus') ?? 'Оплачен'}</option>
                                  <option value="Overdue">{t('invoiceOverdueBadge') ?? t('overdue') ?? 'Просрочен'}</option>
                                  <option value="Processing">Частично оплачен</option>
                                  {form.status === 'Cancelled' && <option value="Cancelled">{t('cancelledStatus') ?? 'Отменён'}</option>}
                                </SystemSelect>
                              </label>

                              <label className="flex flex-col gap-1 text-sm">
                                <span className="flex min-h-7 items-center font-medium text-slate-700">Статус документа</span>
                                <SystemSelect
                                  value={form.workflowStatus}
                                  onChange={handleChange('workflowStatus')}
                                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                >
                                  <option value="Draft">Черновик</option>
                                  <option value="NotSigned">Не подписан</option>
                                  <option value="RequiresClientSignature">Требуется подпись клиента</option>
                                  <option value="OnApproval">На согласовании</option>
                                  <option value="Approved">Согласован</option>
                                  <option value="ApprovalRejected">Отказ в согласовании</option>
                                  <option value="NeedsCorrection">Требует исправления</option>
                                  <option value="OnSigning">На подписании</option>
                                  <option value="SignedByClient">Подписан клиентом</option>
                                  {form.workflowStatus === 'Cancelled' && <option value="Cancelled">Аннулирован</option>}
                                </SystemSelect>
                                <span className="text-xs font-normal text-slate-500">Для аннулирования используйте действие «Отмена счёта» с указанием причины.</span>
                              </label>

                              <LookupSelect
                                label={t('invoiceResponsible') ?? 'Ответственный'}
                                value={selectedResponsibleId}
                                onChange={handleResponsibleChange}
                                options={responsibleOptions}
                                placeholder={t('actResponsibleNotSelected') ?? 'Не указан'}
                                title="Выбор ответственного"
                                searchPlaceholder="Поиск ответственного"
                                emptyOptionLabel={t('actResponsibleNotSelected') ?? 'Не указан'}
                                helperText={
                                  selectedClient?.responsibleUserName
                                    ? `По клиенту: ${selectedClient.responsibleUserName}`
                                    : undefined
                                }
                                disabled={lookupsLoading}
                                buttonClassName="bg-white"
                              />
                            </div>

                            {mode === 'edit' && invoice?.id && isIncome ? (
                              <div className="text-sm">
                                <DocumentSellerPicker
                                  kind="invoice"
                                  documentId={invoice.id}
                                  companyId={invoice.sellerCompanyId}
                                  branchId={invoice.sellerBranchId}
                                  frozen={invoice.sellerFrozen}
                                  snapshotInfo={invoice.sellerSnapshotInfo}
                                  timeZoneId={profileTimeZoneId}
                                  canEdit
                                />
                              </div>
                            ) : null}

                            {mode === 'create' && isIncome ? (
                              <div className="text-sm">
                                <DocumentSellerPicker kind="invoice" documentId={0} draft canEdit={!submitting}
                                  companyId={sellerSelection.companyId} branchId={sellerSelection.branchId} onChanged={setSellerSelection} />
                              </div>
                            ) : null}

                            {mode === 'create' && (creationCredit.available > 0 || creationCredit.selected || creationCredit.error) && (
                              <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm">
                                {creationCredit.error ? (
                                  <div className="space-y-1">
                                    <p role="alert">{extractDisplayErrorMessage(creationCredit.error, 'Не удалось проверить переплату.')}</p>
                                    <button type="button" onClick={() => void creationCredit.refresh()} className="font-medium text-blue-700 underline">
                                      Повторить проверку переплаты
                                    </button>
                                  </div>
                                ) : !creationCredit.loading && <p>Доступная переплата у продавца счёта {formatCurrencySmart(creationCredit.available).full}.</p>}
                                <label className="flex items-center gap-2 font-medium">
                                  <SystemCheckbox type="checkbox" checked={creationCredit.selected}
                                    disabled={!creationCredit.selected && creationCredit.maximum === 0}
                                    onChange={event => {
                                      try { creationCredit.select(event.target.checked); }
                                      catch (err) { setLocalError(extractDisplayErrorMessage(err, 'Не удалось подготовить зачёт.')); }
                                    }} />
                                  Использовать переплату с баланса
                                </label>
                                {creationCredit.selected && (
                                  <div className="space-y-1">
                                    <label className="flex items-center gap-2">
                                      Сумма зачёта
                                      <input inputMode="decimal" value={creationCredit.amount} onChange={event => creationCredit.setAmount(event.target.value)}
                                        className="w-36 rounded border border-slate-300 px-2 py-1" />
                                    </label>
                                    {creationCredit.remaining !== null && <p>Останется оплатить {formatCurrencySmart(creationCredit.remaining).full}.</p>}
                                  </div>
                                )}
                              </div>
                            )}

                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">Комментарий для клиента</span>
                              <textarea
                                value={form.description}
                                onChange={handleChange('description')}
                                rows={3}
                                className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                placeholder="Этот комментарий будет напечатан ниже таблицы счета."
                              />
                            </label>

                            <label className="inline-flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-700">
                              <SystemCheckbox
                                type="checkbox"
                                checked={form.isNotForAccounting}
                                onChange={handleBooleanChange('isNotForAccounting')}
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                              />
                              <span>
                                <span className="block font-medium text-slate-800">Счет не для бухгалтерии</span>
                                <span className="mt-1 block text-xs text-slate-500">
                                  Внутренняя отметка для сотрудников. Она не исключает поступления из расчёта налогов.
                                </span>
                              </span>
                            </label>
                          </div>
                        </section>

              {documentsSection}

              <section ref={relatedPaymentsSectionRef} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
                          <header className="mb-3 flex flex-wrap items-center gap-3">
                            <span className="mr-auto text-xs font-semibold uppercase tracking-wide text-slate-500">Позиции счета</span>
                            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700"
                              title="Показать или скрыть колонку ставок НДС. Для счетов без ставок браузер запомнит ваш выбор.">
                              <SystemCheckbox checked={vatColumnVisible} onChange={event => toggleVatColumn(event.target.checked)} />
                              НДС
                            </label>
                            <button
                              type="button"
                              onClick={addLineItem}
                              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                            >
                              + Добавить
                            </button>
                          </header>
                          {canEditInvoiceItems && !invoiceAnnulled && !editorConflict && (
                            <InvoicePriceOptions key={referenceScope} pending={priceOptionsPending} rows={lineItems} total={calculateLineItemsTotal}
                              apply={setLineItems} showVatColumn={() => setVatColumnVisible(true)} />
                          )}
                          {mode === 'edit' && invoice && !editorConflict && permissions.acts?.canView && !!invoice.acts?.length && (
                            <InvoiceActServiceChanges invoice={invoice} rows={lineItems} />
                          )}
                          {!vatColumnVisible && hasVatRates && (
                            <p role="status" className="mb-2 text-xs font-medium text-slate-700">
                              Колонка НДС скрыта в редакторе. Выбранные ставки видны под суммами позиций и сохранятся в счёте и стандартном PDF.
                            </p>
                          )}
                          {referencesLoading ? <p className="mb-2 text-xs text-slate-500">Загрузка справочников позиций...</p> : null}
                          {referencesError ? <div role="alert" className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                            {extractDisplayErrorMessage(new Error(referencesError), 'Не удалось загрузить справочники позиций.')}
                            <button type="button" onClick={() => { void retryReferences(); }} disabled={referencesLoading} className="ml-2 underline">Повторить загрузку услуг</button>
                          </div> : null}
                          <div ref={lineItemsViewport} role="region" aria-label="Позиции счета" tabIndex={0}
                            className="-mx-1 max-h-[min(32rem,55vh)] overflow-x-auto overflow-y-auto px-1 pb-1 focus-visible:ring-2 focus-visible:ring-blue-400">
                            <div className={`space-y-3 ${vatColumnVisible ? 'md:min-w-[64rem]' : 'md:min-w-[56rem]'}`}>
                              <div className={`sticky top-0 z-10 hidden items-center gap-3 bg-white px-1 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 md:grid ${lineItemGrid}`}>
                                <span>Наименование</span>
                                <span className="text-center">Кол-во</span>
                                <span>Ед.</span>
                                <span className="text-right">Цена</span>
                                {vatColumnVisible && <span>НДС</span>}
                                <span className="text-right">Сумма</span>
                                <span className="sr-only">Действия</span>
                              </div>
                              {lineItems.map((item, index) => {
                                const errors = linePrecisionErrors[index];
                                const errorId = `${lineErrorId}-${index}`;
                                const lineItemTotal = calculateLineItemAmountValue(item.quantity, item.price, roundLineAmounts);

                                return (
                                  <div
                                    key={item.id}
                                    className={`grid gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-3 md:items-start md:rounded-none md:border-0 md:bg-transparent md:p-0 ${lineItemGrid}`}
                                  >
                                    <div className="min-w-0 space-y-1">
                                      <button
                                        type="button"
                                        data-testid="invoice-line-item-service-trigger"
                                        onClick={() => openLineItemLookup(item.id)}
                                        disabled={!canEditInvoiceItems || submitting}
                                        aria-label="Наименование услуги"
                                        title={item.name || 'Выберите наименование услуги'}
                                        className="flex min-h-[3.25rem] w-full items-center justify-between gap-3 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-left text-sm transition hover:border-blue-300 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-100 md:min-h-10 md:py-2"
                                      >
                                        <span className="min-w-0 flex-1">
                                          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">Услуга</span>
                                          <span className={`mt-1 block whitespace-pre-wrap font-medium [overflow-wrap:anywhere] md:mt-0 ${item.name.trim() ? 'text-slate-700' : 'text-slate-400'}`}>
                                            {item.name.trim() || 'Выберите наименование услуги'}
                                          </span>
                                        </span>
                                        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                                      </button>
                                    </div>

                                    <label className="space-y-1">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">Кол-во</span>
                                      <input
                                        type="text"
                                        inputMode="decimal"
                                        value={item.quantity}
                                        onChange={(event) => updateLineItem(item.id, { quantity: event.target.value })}
                                        placeholder="Кол-во"
                                        aria-label="Количество"
                                        aria-invalid={errors.quantity || undefined}
                                        aria-describedby={errors.quantity ? `${errorId}-quantity` : undefined}
                                        className="w-full rounded-lg border border-slate-300 px-2 py-2 text-center text-sm"
                                      />
                                      {errors.quantity && <span id={`${errorId}-quantity`} className="block text-xs text-red-700">До 4 знаков после запятой</span>}
                                    </label>

                                    <label className="space-y-1">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">Ед.</span>
                                      <input
                                        type="text"
                                        data-testid="invoice-line-item-unit-input"
                                        list="invoice-line-item-units"
                                        value={item.unit}
                                        onChange={(event) => updateLineItem(item.id, { unit: event.target.value })}
                                        placeholder="Ед."
                                        aria-label="Единица измерения"
                                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                                      />
                                    </label>

                                    <label className="space-y-1">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">Цена</span>
                                      <input
                                        type="text"
                                        data-testid="invoice-line-item-price-input"
                                        inputMode="decimal"
                                        value={item.price}
                                        onChange={(event) => handleLineItemPriceChange(item.id, event.target.value)}
                                        onBlur={(event) => handleLineItemPriceBlur(item.id, event.target.value)}
                                        placeholder="0,00"
                                        aria-label="Цена"
                                        aria-invalid={errors.price || undefined}
                                        aria-describedby={errors.price ? `${errorId}-price` : undefined}
                                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-right text-sm tabular-nums"
                                      />
                                      {errors.price && <span id={`${errorId}-price`} className="block text-xs text-red-700">До 2 знаков после запятой</span>}
                                    </label>

                                    {vatColumnVisible && (
                                      <label className="space-y-1">
                                        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">НДС</span>
                                        <VatRateSelect value={item.vatRate ?? ''} onChange={(value) => updateLineItem(item.id, { vatRate: value })} />
                                      </label>
                                    )}

                                    <div className="space-y-1">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:hidden">Сумма</span>
                                      <output
                                        aria-label="Сумма позиции"
                                        className="inline-flex min-h-10 w-full items-center justify-end rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-right text-sm font-medium tabular-nums text-slate-700"
                                      >
                                        {lineItemTotal}
                                      </output>
                                      {!vatColumnVisible && hasVatRates && (
                                        <p className="text-right text-xs text-slate-600">{lineVatLabel(item.vatRate)}</p>
                                      )}
                                    </div>

                                    <div className="flex items-end justify-end md:justify-start">
                                      <button
                                        type="button"
                                        onClick={() => { void removeLineItem(item.id); }}
                                        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-rose-200 bg-white text-rose-500 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                                        aria-label="Удалить"
                                        title="Удалить позицию"
                                      >
                                        <X className="h-4 w-4" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                          <datalist id="invoice-line-item-units">
                            {unitOptions.map((unit) => (
                              <option key={unit} value={unit} />
                            ))}
                          </datalist>
                          <div className="mt-3 text-right text-sm font-semibold text-slate-700">Итого: {formatMoneyDisplayValue(form.amount)}</div>
                        </section>

              <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
                <header className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Платежи по счёту
                    </span>
                    <p className="mt-1 text-sm text-slate-500">
                      Здесь отображаются связанные календарные платежи и оплаты по текущему счёту.
                    </p>
                  </div>
                  {canShowRelatedPaymentActions && (
                    <button
                      type="button"
                      onClick={onAddRelatedPayment}
                      disabled={paymentSummaryBlocked}
                      className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-60"
                    >
                      <Plus className="h-4 w-4" />
                      Добавить платеж
                    </button>
                  )}
                </header>

                {!canManageRelatedPayments ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                    Сначала сохраните счёт, после этого здесь можно будет создавать и редактировать связанные платежи.
                  </div>
                ) : paymentsReadError ? renderPaymentsError() : paymentsLoading ? (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('loading') ?? 'Загрузка...'}
                  </div>
                ) : displayPayments.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                    Связанные платежи пока не добавлены.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {displayPayments.map((payment) => {
                      const invoiceManagedPayment = isInvoiceManagedPayment(payment);
                      const installmentMeta = parseInstallmentPaymentMetadata(payment.systemNotes);
                      const appliedClientBalanceAmount = getAppliedClientBalanceAmount(payment.systemNotes);
                      const canEditInvoiceManagedPayment = false;
                      const canEditRelatedPayment = Boolean(onEditRelatedPayment);
                      const canDeleteRelatedPayment = Boolean(onDeleteRelatedPayment) && !invoiceManagedPayment;
                      const expectedPaymentDate = resolveRelatedPaymentExpectedDate(payment);
                      const actualPaymentDate = resolveRelatedPaymentActualDate(payment);
                      const installmentSequenceLabel = installmentMeta
                        ? `${installmentMeta.sequence}/${Math.max(installmentMeta.months, installmentMeta.sequence)}`
                        : null;

                      return (
                        <div
                          key={payment.id}
                          className="flex items-start gap-3 rounded-lg border border-slate-200 px-3 py-2"
                        >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-semibold text-slate-900">
                              {formatCurrencySmart(payment.amount ?? 0).full}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                relatedPaymentStatusMeta[payment.status] ?? relatedPaymentStatusMeta.Pending
                              }`}
                            >
                              {invoicePaymentStatusLabel[payment.status] ?? invoicePaymentStatusLabel.Pending}
                            </span>
                            {installmentMeta ? (
                              <span className="inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700">
                                Рассрочка {installmentSequenceLabel}
                              </span>
                            ) : null}
                            {appliedClientBalanceAmount > 0 ? (
                              <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                                Зачтено с баланса: {formatCurrencySmart(appliedClientBalanceAmount).full}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 truncate text-xs text-slate-600">
                            {payment.description?.trim() || 'Без описания'}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                            <span>Ожидаемая дата: {formatDate(expectedPaymentDate) || '—'}</span>
                            {actualPaymentDate ? (
                              <span>Фактическая дата: {formatDate(actualPaymentDate) || actualPaymentDate}</span>
                            ) : null}
                            {payment.account && <span>Счёт: {payment.account}</span>}
                          </div>
                        </div>
                        {(canEditRelatedPayment || canDeleteRelatedPayment) && (
                          <div className="flex shrink-0 items-center gap-1">
                            {canEditInvoiceManagedPayment && (
                              <button
                                type="button"
                                onClick={() => openInvoiceManagedPaymentEditor(payment)}
                                data-testid={`invoice-related-payment-edit-${payment.id}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition hover:bg-slate-50"
                                title={t('edit') ?? 'Редактировать'}
                                aria-label={t('edit') ?? 'Редактировать'}
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                            )}
                            {canEditRelatedPayment && (
                              <button
                                type="button"
                                onClick={() => onEditRelatedPayment?.(payment)}
                                data-testid={`invoice-related-payment-edit-${payment.id}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition hover:bg-slate-50"
                                title={t('edit') ?? 'Редактировать'}
                                aria-label={t('edit') ?? 'Редактировать'}
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                            )}
                            {canDeleteRelatedPayment && (
                              <button
                                type="button"
                                onClick={() => {
                                  void onDeleteRelatedPayment?.(payment);
                                }}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-red-600 transition hover:bg-red-50"
                                title={t('delete') ?? 'Удалить'}
                                aria-label={t('delete') ?? 'Удалить'}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {financialReads.movementsEnabled && (linkedMoneyOperationsLoading || linkedMoneyOperationsError || linkedMoneyOperations.length > 0 || financialReads.page > 1) && (
              <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
                <header className="mb-3 flex flex-col gap-1">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Движения денег
                  </span>
                  <p className="text-sm text-slate-500">
                    Банк, касса, карты и электронные кошельки, связанные с этим счётом.
                  </p>
                </header>

                {linkedMoneyOperationsError ? (
                  <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <p>{linkedMoneyOperationsError}</p>
                    <button type="button" onClick={() => { void financialReads.retryMovements(); }}
                      className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-xs font-semibold">Повторить загрузку движений денег</button>
                  </div>
                ) : linkedMoneyOperationsLoading ? (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t('loading') ?? 'Загрузка...'}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {linkedMoneyOperations.map((operation) => {
                      const amount = `${movementAmountFormatter.format(operation.amount)} ${moneyBalanceCurrencyLabel(operation.currency)}`;
                      const statusLabel = moneyOperationMatchStatusLabel(operation.matchStatus);
                      const sourceLabel = moneyOperationSourceLabel(operation.source);
                      const directionLabel = moneyOperationDirectionLabel(operation.direction);
                      const purpose = operation.purpose?.trim()
                        || operation.counterpartyName?.trim()
                        || operation.paidInvoiceNumber?.trim()
                        || 'Без назначения';

                      return (
                        <div
                          key={`${operation.isReadonly ? 'payment' : 'operation'}-${operation.id}`}
                          className="rounded-xl border border-slate-200 px-4 py-3"
                        >
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-slate-900">{amount}</span>
                                <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                                  operation.direction === 'Expense'
                                    ? 'bg-rose-50 text-rose-700'
                                    : operation.direction === 'Transfer'
                                      ? 'bg-violet-50 text-violet-700'
                                      : 'bg-emerald-50 text-emerald-700'
                                }`}>
                                  {directionLabel}
                                </span>
                                <span className="inline-flex rounded-full border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600">
                                  {sourceLabel}
                                </span>
                                {statusLabel ? (
                                  <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                                    {statusLabel}
                                  </span>
                                ) : null}
                                {operation.isReadonly ? (
                                  <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                                    Платёж
                                  </span>
                                ) : null}
                              </div>
                              <div className="mt-1 line-clamp-2 text-sm text-slate-600">{purpose}</div>
                            </div>
                            <div className="shrink-0 text-left text-xs text-slate-500 sm:text-right">
                              <div>{formatDate(operation.date) || 'Без даты'}</div>
                              {operation.accountName?.trim() ? <div>{operation.accountName.trim()}</div> : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {!linkedMoneyOperationsLoading && linkedMoneyOperations.length === 0 && !linkedMoneyOperationsError && financialReads.page > 1
                  ? <p className="text-sm text-slate-500">На этой странице движений денег нет.</p> : null}
                {(financialReads.page > 1 || financialReads.hasNext) && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>{financialReads.total !== null && linkedMoneyOperations.length > 0
                    ? `Показаны ${(financialReads.page - 1) * financialReads.pageSize + 1}–${(financialReads.page - 1) * financialReads.pageSize + linkedMoneyOperations.length} из ${financialReads.total}`
                    : `Страница ${financialReads.page}`}</span>
                  <div className="flex gap-2">
                    <button type="button" aria-label="Предыдущая страница движений денег" disabled={linkedMoneyOperationsLoading || financialReads.page === 1}
                      onClick={() => financialReads.movePage(-1)} className="rounded-lg border px-2 py-1 disabled:opacity-50">Назад</button>
                    <button type="button" aria-label="Следующая страница движений денег" disabled={linkedMoneyOperationsLoading || !financialReads.hasNext}
                      onClick={() => financialReads.movePage(1)} className="rounded-lg border px-2 py-1 disabled:opacity-50">Далее</button>
                  </div>
                </div>}
              </section>
              )}
            </div>

            <div className="space-y-6">
              <section className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                          <header className="flex flex-col gap-1 border-b border-slate-200 pb-3">
                            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {counterpartyBlockTitle}
                            </span>
              
                          </header>
                          <div className="mt-4 grid grid-cols-1 gap-4">
                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">{counterpartyLabel}</span>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={selectedCounterpartyName}
                                  readOnly
                                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm bg-slate-50"
                                  placeholder={counterpartyPlaceholder}
                                />
                                <button
                                  type="button"
                                  aria-label={`Открыть выбор: ${counterpartyObjectLabel}`}
                                  onClick={() => openClientPicker('main')}
                                  disabled={!canSelectCounterparty}
                                  className="inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  <UserRoundSearch className="h-4 w-4" />
                                </button>
                              </div>
                              {lookupsLoading && (
                                <span className="text-xs text-slate-500">{t('loading') ?? 'Загрузка...'}</span>
                              )}
                              {lookupsError && (
                                <span className="text-xs text-rose-600">{lookupsError}
                                  {onRetryLookups ? <button type="button" onClick={() => { if (open && printOwner.capture() && !lookupsLoading) onRetryLookups(); }} disabled={lookupsLoading} className="ml-2 underline">Повторить загрузку справочников</button> : null}
                                </span>
                              )}
                              {(selectedClient?.clientStatus || selectedClient?.responsibleUserName || selectedLegalEntity) && (
                                <div className="mt-2 space-y-1 rounded-xl border border-slate-100 bg-slate-50 p-2">
                                  {selectedLegalEntity && (
                                    <p className="text-xs text-slate-600">
                                      Юрлицо: {getLegalEntityDisplayName(selectedLegalEntity)}
                                      {selectedLegalEntity.inn ? `, ИНН ${selectedLegalEntity.inn}` : ''}
                                    </p>
                                  )}
                                  {selectedClient?.clientStatus && (
                                    <ClientStatusBadge status={selectedClient.clientStatus} />
                                  )}
                                  {selectedClient?.responsibleUserName && (
                                    <p className="text-xs text-slate-600">
                                      Ответственный: {selectedClient.responsibleUserName}
                                    </p>
                                  )}
                                  {selectedClient?.clientStatus?.description && (
                                    <p className="text-xs text-slate-500">{selectedClient.clientStatus.description}</p>
                                  )}
                                </div>
                              )}
                              {showCounterpartyBalanceNotice && (
                                financialReads.balanceError ? <div role="alert" className="mt-2 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                                  <p>{financialReads.balanceError}</p>
                                  <button type="button" onClick={() => { void financialReads.retryBalance(); }}
                                    className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-xs font-semibold">Повторить загрузку баланса</button>
                                </div> : <div className="mt-2 rounded-xl border border-emerald-100 bg-emerald-50 p-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                      <div className="text-sm font-medium text-emerald-900">{counterpartyBalanceLoading ? 'Баланс контрагента' : `Доступно на балансе ${counterpartyBalanceOwnerLabel}`}</div>
                                      <div className="mt-0.5 text-xs text-emerald-700">
                                        Эти деньги можно зачесть в счет оплаты после создания связанного платежа.
                                      </div>
                                    </div>
                                    <div className="text-base font-semibold tabular-nums text-emerald-800">
                                      {counterpartyBalanceLoading ? 'проверяем...' : formatMoneyDisplayValue(positiveCounterpartyBalance)}
                                    </div>
                                  </div>
                                </div>
                              )}
                              {selectedClient && onOpenClient && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenClientCard(selectedClient.id)}
                                  className="inline-flex w-fit items-center text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline"
                                >
                                  {counterpartyOpenCardLabel}
                                </button>
                              )}
                            </label>

                            {!isIncome && (
                              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                                <label className="flex flex-col gap-1 text-sm">
                                  <span className="font-medium text-slate-700">Контрагент и дело расхода (опционально)</span>
                                  <div className="flex gap-2">
                                    <input
                                      type="text"
                                      value={selectedExpenseCounterpartyName}
                                      readOnly
                                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                      placeholder="Не выбрано - расход только по поставщику"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => openClientPicker('expense')}
                                      disabled={lookupsLoading || !canSelectCounterparty}
                                      className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                                      aria-label="Открыть выбор контрагента расхода"
                                    >
                                      <UserRoundSearch className="h-4 w-4" />
                                    </button>
                                  </div>
                                  <span className="text-xs text-slate-500">
                                    Аналитика расходов, долгов и рентабельности дела.
                                  </span>
                                </label>
                                {(selectedExpenseClient?.clientStatus || selectedExpenseClient?.responsibleUserName || selectedExpenseLegalEntity) && (
                                  <div className="mt-2 space-y-1 rounded-xl border border-amber-100 bg-white/80 p-2">
                                    {selectedExpenseLegalEntity && (
                                      <p className="text-xs text-slate-600">
                                        Юрлицо: {getLegalEntityDisplayName(selectedExpenseLegalEntity)}
                                        {selectedExpenseLegalEntity.inn ? `, ИНН ${selectedExpenseLegalEntity.inn}` : ''}
                                      </p>
                                    )}
                                    {selectedExpenseClient?.clientStatus && (
                                      <ClientStatusBadge status={selectedExpenseClient.clientStatus} />
                                    )}
                                    {selectedExpenseClient?.responsibleUserName && (
                                      <p className="text-xs text-slate-600">
                                        Ответственный: {selectedExpenseClient?.responsibleUserName}
                                      </p>
                                    )}
                                    {selectedExpenseClient?.clientStatus?.description && (
                                      <p className="text-xs text-slate-500">{selectedExpenseClient?.clientStatus?.description}</p>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">Договор</span>
                              <div className="flex items-stretch gap-2">
                                <SystemSelect
                                  value={form.contractId}
                                  onChange={handleChange('contractId')}
                                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                  disabled={(!form.clientId && !canClearCompanyContract) || contractsLoading}
                                >
                                  <option value="">Без договора</option>
                                  {form.contractId && !selectedContract && (
                                    <option value={form.contractId}>{linkedContractLabel}</option>
                                  )}
                                  {contractListIsCurrent && contractOptions.filter(contract =>
                                    !canClearCompanyContract || String(contract.id) === form.contractId).map((contract) => (
                                    <option key={contract.id} value={String(contract.id)}>
                                      {contract.number}{contract.title ? ` — ${contract.title}` : ''}
                                    </option>
                                  ))}
                                </SystemSelect>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCreateContractError(null);
                                    setCreateContractOpen(true);
                                  }}
                                  disabled={!form.clientId}
                                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                                  aria-label="Добавить договор"
                                  title="Добавить договор"
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>
                              {contractsLoading && <span className="text-xs text-slate-500">Загрузка договоров...</span>}
                              {contractsError && <span className="text-xs text-rose-600">{contractsError}</span>}
                              {canClearCompanyContract && (
                                <span className="text-xs text-slate-600">В счёте нет позиций из задач. Для ручных услуг выберите «Без договора».</span>
                              )}
                              {!canClearCompanyContract && form.contractId && contractListIsCurrent && !contractsLoading && !selectedContract && (
                                <span className="text-xs text-slate-600">Договора нет в списке. Текущая связь сохранится.</span>
                              )}
                              {!form.clientId && !form.legalEntityId && (
                                <span className="text-xs text-slate-500">
                                  Сначала выберите {counterpartyObjectLabel}, затем можно будет быстро создать договор.
                                </span>
                              )}
                            </label>
                            {open && mode === 'edit' && invoice?.id && (
                              <InvoiceDocumentLinks key={JSON.stringify([invoice.id, currentUser?.id, currentUser?.role?.id,
                                permissions.accounts, permissions.acts, permissions.payments, permissions.contracts])} invoiceId={invoice.id}
                                timeZoneId={profileTimeZoneId} read={(id, signal) => apiService.getInvoiceDocumentLinks(id, signal)} />
                            )}

                          </div>
                        </section>

              <section className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                          <header className="flex flex-col gap-1 border-b border-slate-200 pb-3">
                            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {t('invoiceScheduleTitle') ?? 'Сроки и оплата'}
                            </span>
              
                          </header>
                          <div className="mt-4 grid grid-cols-1 gap-4">
                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">{t('invoiceDate') ?? 'Дата выставления'}</span>
                              <SystemDateInput
                                type="date"
                                value={form.date}
                                onChange={handleChange('date')}
                                className="rounded-lg border border-slate-300 px-3 py-2 text-center text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                                required
                              />
                            </label>

                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">{t('invoiceDueDate') ?? 'Срок оплаты'}</span>
                              <SystemDateInput
                                type="date"
                                value={form.dueDate}
                                onChange={handleChange('dueDate')}
                                disabled={dueDateLockedByInstallmentPlan}
                                className={`rounded-lg border border-slate-300 px-3 py-2 text-center text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 ${dueDateLockedByInstallmentPlan ? 'bg-slate-100 text-slate-500' : ''}`}
                              />
                              {dueDateLockedByInstallmentPlan ? (
                                <span className="text-xs leading-5 text-amber-600">
                                  Действует рассрочка - корректировка срока оплаты только вручную по каждому платежу.
                                </span>
                              ) : null}
                            </label>

                            <label className="flex flex-col gap-1 text-sm">
                              <span className="font-medium text-slate-700">{t('invoicePaidDate') ?? 'Дата оплаты'}</span>
                              <SystemDateInput
                                type="date"
                                value={form.paidDate}
                                onChange={handleChange('paidDate')}
                                className="rounded-lg border border-slate-300 px-3 py-2 text-center text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                              />
                            </label>
                          </div>
                          {auditInfoSection}
                          {!paymentSummaryBlocked && statusHistorySection}
                        </section>

            </div>
          </div>

          {!(isPageMode && mode === 'edit') && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={submitting || paymentsReadBlocked || editorConflict || invoiceAnnulled}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === 'edit' ? 'Сохранить' : t('invoiceCreate') ?? 'Создать счёт'}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isPageMode && mode === 'edit') {
                    setPageViewMode(true);
                    return;
                  }
                  leaveInvoiceCard(onClose);
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-100"
              >
                {t('cancel') ?? 'Отмена'}
              </button>
            </div>
          )}
        </fieldset>
      </form>
      )}

      {contractPreviewOpen && selectedContractPreview && (
        <div className="fixed inset-0 z-[2240] flex items-center justify-center bg-slate-900/60 p-4">
          <div data-testid="invoice-related-contract-preview" className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">
                  {formatContractSidebarLabel(selectedContractPreview)}
                </h3>
                <p className="mt-1 text-sm text-slate-500">Просмотр связанного договора по счету.</p>
              </div>
              <button
                type="button"
                onClick={closeContractPreview}
                className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label={t('close') ?? 'Закрыть'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-4">
              {contractPreviewError && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  {contractPreviewError}
                </div>
              )}

              {contractPreviewLoading && (
                <div className="inline-flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Обновляем данные договора...
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Тип расчетов</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {getContractBillingModeLabel(selectedContractPreview.billingMode)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Сумма договора</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {getContractEffectiveAmount(selectedContractPreview) !== null
                      ? formatCurrencySmart(getContractEffectiveAmount(selectedContractPreview) ?? 0).full
                      : '—'}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Название</div>
                <div className="mt-2 text-sm leading-6 text-slate-700">
                  {selectedContractPreview.title?.trim() || 'Без названия'}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Дата договора</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {formatDate(selectedContractPreview.date) || '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Срок действия</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedContractPreview.isOpenEnded
                      ? 'До исполнения обязательств'
                      : (formatDate(selectedContractPreview.validUntil) || '—')}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Клиенты</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedContractPreview.clients?.length
                      ? selectedContractPreview.clients.map((client) => client.name).join(', ')
                      : (selectedClient?.name || '—')}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Связанные документы</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {`Счетов: ${selectedContractPreview.invoiceIds?.length ?? 0}, актов: ${selectedContractPreview.actIds?.length ?? 0}, платежей: ${selectedContractPreview.paymentIds?.length ?? 0}`}
                  </div>
                </div>
              </div>

              {selectedContractPreview.description?.trim() ? (
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Описание</div>
                  <div className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">
                    {selectedContractPreview.description}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex justify-end border-t border-slate-200 px-5 py-4">
              {onOpenContract && selectedContractPreview.id > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    closeContractPreview();
                    onOpenContract(selectedContractPreview.id);
                  }}
                  className="mr-auto rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 transition hover:bg-blue-100"
                >
                  Открыть полный договор
                </button>
              ) : null}
              <button
                type="button"
                onClick={closeContractPreview}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentPreviewOpen && selectedPaymentPreview && (
        <div className="fixed inset-0 z-[2250] flex items-center justify-center bg-slate-900/60 p-4">
          <div data-testid="invoice-related-payment-preview" className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">Платеж #{selectedPaymentPreview.id}</h3>
                <p className="mt-1 text-sm text-slate-500">Просмотр связанного платежа по счету.</p>
              </div>
              <button
                type="button"
                onClick={closePaymentPreview}
                className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label={t('close') ?? 'Закрыть'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-4">
              {paymentPreviewError && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  {paymentPreviewError}
                </div>
              )}

              {paymentPreviewLoading && (
                <div className="inline-flex items-center gap-2 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Обновляем данные платежа...
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Сумма</div>
                  <div className="mt-2 text-xl font-semibold text-slate-900">
                    {formatCurrencySmart(selectedPaymentPreview.amount ?? 0).full}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Статус</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${
                        relatedPaymentStatusMeta[selectedPaymentPreview.status] ?? relatedPaymentStatusMeta.Pending
                      }`}
                    >
                      {invoicePaymentStatusLabel[selectedPaymentPreview.status] ?? invoicePaymentStatusLabel.Pending}
                    </span>
                    <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">
                      {selectedPaymentPreview.type === 'Expense' ? 'Расходный платеж' : 'Доходный платеж'}
                    </span>
                    {selectedPaymentPreviewInstallment ? (
                      <span className="inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">
                        Рассрочка {selectedPaymentPreviewInstallment.sequence}/{Math.max(selectedPaymentPreviewInstallment.months, selectedPaymentPreviewInstallment.sequence)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Описание</div>
                <div className="mt-2 text-sm leading-6 text-slate-700">
                  {selectedPaymentPreview.description?.trim() || 'Без описания'}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Ожидаемая дата</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {formatDate(selectedPaymentPreviewExpectedDate) || '—'}
                  </div>
                </div>
                {selectedPaymentPreviewActualDate ? (
                  <div className="rounded-xl border border-slate-200 px-4 py-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Фактическая дата</div>
                    <div className="mt-2 text-sm font-medium text-slate-900">
                      {formatDate(selectedPaymentPreviewActualDate) || selectedPaymentPreviewActualDate}
                    </div>
                  </div>
                ) : null}
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Счет</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedPaymentPreview.account || form.number || '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Клиент</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedPaymentPreview.client?.name
                      || (selectedPaymentPreview.type === 'Expense' ? selectedExpenseClient?.name : selectedClient?.name)
                      || '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Дело</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedPaymentPreview.clientCase?.title || selectedClientCasesSummary || '—'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Связь с договором</div>
                  <div className="mt-2 text-sm font-medium text-slate-900">
                    {selectedPaymentPreview.contractId
                      ? `ID ${selectedPaymentPreview.contractId}`
                      : (form.contractId ? linkedContractLabel : '—')}
                  </div>
                </div>
              </div>

              {selectedPaymentPreview.notes?.trim() ? (
                <div className="rounded-xl border border-slate-200 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Комментарий</div>
                  <div className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">
                    {selectedPaymentPreview.notes}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex justify-end border-t border-slate-200 px-5 py-4">
              {onOpenPayment && selectedPaymentPreview.id > 0 && !isInvoiceManagedPayment(selectedPaymentPreview) ? (
                <button
                  type="button"
                  onClick={() => {
                    closePaymentPreview();
                    onOpenPayment(selectedPaymentPreview.id, selectedPaymentPreview.type);
                  }}
                  className="mr-auto rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 transition hover:bg-blue-100"
                >
                  Открыть полный платеж
                </button>
              ) : null}
              <button
                type="button"
                onClick={closePaymentPreview}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}

      <InvoiceLineItemLookupDialog
        open={!!lineItemLookupState && lineItemLookupState.ownerScope === referenceScope && canEditInvoiceItems && !pageViewMode}
        title="Выбор наименования услуги"
        description={
          activeLineItemCategoryLabel === 'Все категории'
            ? 'Выберите категорию и подходящую услугу из справочника или введите своё наименование вручную.'
            : `Категория: ${activeLineItemCategoryLabel}. Можно выбрать из найденных услуг или ввести своё наименование.`
        }
        query={lineItemLookupQuery}
        value={activeLineItemSelectedServiceId}
        options={lineItemServiceLookupOptions}
        searchPlaceholder="Поиск наименования"
        maxWidthClassName="max-w-4xl"
        filterLabel="Категория услуги"
        filterValue={activeLineItemLookup?.serviceCategoryId ?? ''}
        filterOptions={lineItemCategoryFilterOptions}
        filterAllLabel="Все категории"
        filterHelperText="Категория сохраняется у позиции счёта и сразу фильтрует подходящие шаблоны услуги."
        clearActionLabel="Очистить наименование"
        clearActionDescription="Оставить позицию без выбранного шаблона услуги."
        customActionLabel={canApplyCustomServiceName ? `Использовать: ${lineItemLookupQueryTrimmed}` : undefined}
        customActionDescription={canApplyCustomServiceName ? 'Сохранить введённый текст как наименование позиции.' : undefined}
        noOptionsText="Подходящие услуги не найдены"
        loading={referencesLoading}
        error={referencesError ? extractDisplayErrorMessage(new Error(referencesError), 'Не удалось загрузить услуги.') : null}
        onRetry={() => { void retryReferences(); }}
        onQueryChange={(value) => { if (isCurrentLineItemLookup()) setLineItemLookupQuery(value); }}
        onClose={closeLineItemLookup}
        onSelect={handleLineItemServiceSelect}
        onClear={clearLineItemServiceName}
        onSelectCustomQuery={canApplyCustomServiceName ? applyCustomLineItemServiceName : undefined}
        onFilterChange={(value) => {
          if (!lineItemLookupState?.lineItemId) {
            return;
          }
          handleLineItemCategoryChange(lineItemLookupState.lineItemId, value);
        }}
      />

      <CounterpartyPickerModal
        open={clientPickerOpen}
        title={clientPickerMode === 'expense' ? 'Выбор контрагента расхода' : `Выбор ${counterpartyObjectLabel}`}
        initialScope={
          clientPickerMode === 'expense'
            ? (form.expenseLegalEntityId ? 'legalEntity' : 'client')
            : (form.legalEntityId ? 'legalEntity' : 'client')
        }
        selected={selectedCounterpartyPickerValue}
        allowedScopes={allowedCounterpartyScopes}
        counterpartyRole={
          clientPickerMode === 'expense'
            ? 'client'
            : form.type === 'Expense'
              ? 'supplier'
              : 'client'
        }
        allowEmpty={clientPickerMode === 'expense'}
        emptyLabel="Без контрагента расхода"
        overlayClassName="z-[1600]"
        onClose={() => setClientPickerOpen(false)}
        onSelect={(selection) => {
          if (!selection) {
            if (clientPickerMode === 'expense') {
              handleExpenseLegalEntityPick(null);
            }
            return;
          }
          if (clientPickerMode === 'expense') {
            if (selection.kind === 'client') {
              handleExpenseClientChange(String(selection.id));
              setClientPickerOpen(false);
            } else if (selection.kind === 'legalEntity' && selection.legalEntity) {
              handleExpenseLegalEntityPick(selection.legalEntity);
            }
          } else if (selection.kind === 'client' && selection.client) {
            handleClientPick(selection.client);
          } else if (selection.kind === 'legalEntity' && selection.legalEntity) {
            handleLegalEntityPick(selection.legalEntity);
          }
        }}
      />
      {installmentModalOpen && (
        <div className="fixed inset-0 z-[2200] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="max-h-[calc(100vh-2rem)] w-full max-w-6xl overflow-y-auto rounded-3xl bg-slate-50 p-4 shadow-2xl sm:p-6">
            <InstallmentPlanner
              mode="invoice"
              initialPlan={installmentPlan}
              initialTotal={parseMoneyInput(form.amount)}
              initialStartDate={form.date}
              initialClientId={form.clientId ? Number(form.clientId) : undefined}
              initialCaseId={selectedClientCaseIds[0]}
              initialClientName={selectedClient?.name ?? undefined}
              initialInvoiceNumber={form.number.trim() || invoice?.number || undefined}
              initialCaseName={selectedClientCasesSummary || undefined}
              onApplyPlan={handleApplyInstallmentPlan}
              onCancel={() => setInstallmentModalOpen(false)}
            />
          </div>
        </div>
      )}

      {cancelDialogOpen && (
        <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-900/60 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="invoice-cancel-dialog-title"
            data-testid="invoice-cancel-dialog"
            className="max-h-[calc(100vh-2rem)] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 id="invoice-cancel-dialog-title" className="text-lg font-semibold text-slate-900">Отмена счёта</h3>
                {!paymentSummaryBlocked && (
                  <p className="mt-1 text-sm text-slate-500">Выберите, что сделать с платежами и уже полученными деньгами.</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!cancelSubmitting) setCancelDialogOpen(false);
                }}
                disabled={cancelSubmitting}
                className="rounded-full p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
                aria-label="Закрыть окно отмены счёта"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-5 px-5 py-4">
              {paymentSummaryBlocked ? (
                <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                  <p>Оплата могла измениться. Обновите платежи и заново проверьте условия отмены. Введённая причина сохранится.</p>
                  {paymentsError && <p>{paymentsError}</p>}
                  {onInvoiceReturn && (
                    <button type="button" onClick={() => void readReturnedInvoice()}
                      disabled={returnPending || paymentsLoading || cancelSubmitting}
                      className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-medium disabled:opacity-60">
                      Обновить платежи
                    </button>
                  )}
                </div>
              ) : <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Оплачено</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">{formatCurrencySmart(statusSnapshot.paidAmount).short}</div>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">Не оплачено</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">{formatCurrencySmart(statusSnapshot.outstandingAmount).short}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">График</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    {cancellationInstallmentStats.generatedCount > 0
                      ? `${cancellationInstallmentStats.paidCount} оплач., ${cancellationInstallmentStats.unpaidCount} не оплач.`
                      : 'Нет рассрочки'}
                  </div>
                </div>
              </div>}

              <label className="block text-sm">
                <span className="mb-1 block font-medium text-slate-700">Причина отмены</span>
                <textarea
                  data-testid="invoice-cancel-reason"
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  rows={3}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  placeholder="Например: клиент отказался от оставшихся платежей"
                />
              </label>

              {!paymentSummaryBlocked && <fieldset className="space-y-3">
                <legend className="text-sm font-semibold text-slate-900">Что отменить</legend>
                {cancellationInstallmentStats.canPreservePaidInstallments ? (
                  <>
                    <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 text-sm transition ${cancelScope === 'UnpaidInstallmentsOnly' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                      <input
                        type="radio"
                        name="invoice-cancel-scope"
                        value="UnpaidInstallmentsOnly"
                        checked={cancelScope === 'UnpaidInstallmentsOnly'}
                        onChange={() => setCancelScope('UnpaidInstallmentsOnly')}
                        className="mt-1"
                      />
                      <span>
                        <span className="block font-medium text-slate-900">Только неоплаченные платежи графика</span>
                        <span className="mt-1 block text-slate-600">
                          Оплаченные платежи останутся оплаченными. Счёт не будет полностью аннулирован.
                        </span>
                      </span>
                    </label>
                    <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 text-sm transition ${cancelScope === 'All' ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                      <input
                        type="radio"
                        name="invoice-cancel-scope"
                        value="All"
                        checked={cancelScope === 'All'}
                        onChange={() => setCancelScope('All')}
                        className="mt-1"
                      />
                      <span>
                        <span className="block font-medium text-slate-900">Весь счёт и все платежи</span>
                        <span className="mt-1 block text-slate-600">
                          Счёт будет аннулирован, а полученную оплату нужно перенести, зачесть или вернуть.
                        </span>
                      </span>
                    </label>
                  </>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-700">
                    Будет аннулирован весь счёт. Вариант с сохранением оплаченных платежей появляется, когда в графике есть и оплаченные, и неоплаченные платежи.
                  </div>
                )}
              </fieldset>}

              {!paymentSummaryBlocked && cancelScope === 'All' && cancelDialogHasReceivedMoney && (
                <fieldset className="space-y-3">
                  <legend className="text-sm font-semibold text-slate-900">Что сделать с полученной оплатой</legend>
                  <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 text-sm transition ${cancelMoneyAction === 'LeaveAsAdvance' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name="invoice-cancel-money-action"
                      data-testid="invoice-cancel-money-advance"
                      checked={cancelMoneyAction === 'LeaveAsAdvance'}
                      onChange={() => setCancelMoneyAction('LeaveAsAdvance')}
                      className="mt-1"
                    />
                    <span>
                      <span className="block font-medium text-slate-900">Оставить авансом контрагента</span>
                      <span className="mt-1 block text-slate-600">Деньги останутся на балансе контрагента для будущих счетов.</span>
                    </span>
                  </label>
                  <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 text-sm transition ${cancelMoneyAction === 'Reallocate' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name="invoice-cancel-money-action"
                      data-testid="invoice-cancel-money-reallocate"
                      checked={cancelMoneyAction === 'Reallocate'}
                      onChange={() => setCancelMoneyAction('Reallocate')}
                      className="mt-1"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-slate-900">Зачесть на другой счёт</span>
                      <span className="mt-1 block text-slate-600">Укажите ID счёта этого же контрагента.</span>
                      {cancelMoneyAction === 'Reallocate' && (
                        <input
                          data-testid="invoice-cancel-target-payment-id"
                          value={cancelTargetPaymentId}
                          onChange={(event) => setCancelTargetPaymentId(event.target.value.replace(/[^\d]/g, ''))}
                          className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                          placeholder="ID счёта"
                          inputMode="numeric"
                        />
                      )}
                    </span>
                  </label>
                  <label className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 text-sm transition ${cancelMoneyAction === 'Refund' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                    <input
                      type="radio"
                      name="invoice-cancel-money-action"
                      data-testid="invoice-cancel-money-refund"
                      checked={cancelMoneyAction === 'Refund'}
                      onChange={() => setCancelMoneyAction('Refund')}
                      className="mt-1"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-slate-900">Оформить возврат денег</span>
                      <span className="mt-1 block text-slate-600">Будет создан расход денег на сумму полученной оплаты.</span>
                      {cancelMoneyAction === 'Refund' && (
                        <span className="mt-2 grid gap-2 sm:grid-cols-2">
                          <SystemSelect
                            data-testid="invoice-cancel-refund-source"
                            value={cancelRefundSource}
                            onChange={(event) => setCancelRefundSource(event.target.value as InvoiceCancellationRefundSource)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                          >
                            {(['Bank', 'Cash', 'Card', 'EMoney'] as InvoiceCancellationRefundSource[]).map((source) => (
                              <option key={source} value={source}>{moneyOperationSourceLabel(source)}</option>
                            ))}
                          </SystemSelect>
                          <SystemDateInput
                            data-testid="invoice-cancel-refund-date"
                            type="date"
                            value={cancelRefundDate}
                            onChange={(event) => setCancelRefundDate(event.target.value)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                          />
                        </span>
                      )}
                    </span>
                  </label>
                </fieldset>
              )}

              {cancelError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  {cancelError}
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-200 px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setCancelDialogOpen(false)}
                disabled={cancelSubmitting}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Не отменять
              </button>
              <button
                type="button"
                onClick={() => void handleCancelInvoiceSubmit()}
                disabled={paymentSummaryBlocked || cancelSubmitting || invoiceWriteBusy || submitting || !canReadPrint || !canEditInvoice}
                data-testid="invoice-cancel-submit"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {cancelSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                Продолжить
              </button>
            </div>
          </div>
        </div>
      )}

      {amountReconciliationDialog && (
        <div className="fixed inset-0 z-[2450] flex items-center justify-center bg-slate-900/50 px-4 py-6">
          <div className="w-full max-w-xl overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Сверка суммы счета и платежей</h3>
                <p className="mt-1 text-sm text-slate-500">
                  Найдено расхождение между суммой счета, выставленными платежами и оплатами.
                </p>
              </div>
              <button
                type="button"
                onClick={() => resolveAmountReconciliationDecision('cancel')}
                className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                aria-label="Закрыть"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-4 text-sm text-slate-700">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Сумма счета</div>
                  <div className="mt-1 text-base font-semibold text-slate-900">
                    {formatCurrencySmart(amountReconciliationDialog.invoiceAmount).full}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Выставлено платежей</div>
                  <div className="mt-1 text-base font-semibold text-slate-900">
                    {formatCurrencySmart(amountReconciliationDialog.plannedAmount).full}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Получено оплат</div>
                  <div className="mt-1 text-base font-semibold text-slate-900">
                    {formatCurrencySmart(amountReconciliationDialog.paidAmount).full}
                  </div>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-amber-700">Расхождение</div>
                  <div className="mt-1 text-base font-semibold text-amber-900">
                    {formatCurrencySmart(amountReconciliationDialog.difference).full}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-blue-800">
                {amountReconciliationDialog.direction === 'increase'
                  ? 'Сумма счета стала больше суммы выставленных платежей. Можно добавить платежи на недостающую сумму или сохранить только счет.'
                  : 'Сумма счета стала меньше суммы выставленных платежей или оплат. Лишние платежи нужно удалить или отредактировать вручную.'}
              </div>
              <p className="text-xs leading-5 text-slate-500">
                При сохранении платеж из строки счета повторно не создается. Связанные платежи остаются как есть, пока вы не измените их отдельно.
              </p>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-200 px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => resolveAmountReconciliationDecision('cancel')}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Вернуться
              </button>
              <button
                type="button"
                onClick={() => resolveAmountReconciliationDecision('manage')}
                className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
              >
                {amountReconciliationDialog.direction === 'increase' ? 'Добавить платежи' : 'Редактировать платежи'}
              </button>
              <button
                type="button"
                onClick={() => resolveAmountReconciliationDecision('save')}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
              >
                Сохранить только счет
              </button>
            </div>
          </div>
        </div>
      )}

      <CaseModal
        key={caseCreation.scope}
        isOpen={createCaseOpen && canCreateRelatedCase}
        onClose={() => { if (caseCreation.capture()) { caseCreation.invalidate(); setCreateCaseOpen(false); } }}
        caseData={createCaseStub}
        onSave={handleCreateClientCase}
        overlayClassName="z-[2300]"
        responsibles={responsibles}
      />

      {imagePrintRequest && invoice && open && canReadPrint && canExport && imagePrintRequest.scope === printScope && imagePrintRequest.documentId === invoice.id ? (
        <DocumentImagePrintDialog key={`${invoice.id}:${imagePrintRequest.generation}`} owner={imagePrintRequest.owner}
          documentName={`${imagePrintRequest.templateKey === INVOICE_OFFER_TEMPLATE_KEY ? 'Счёт-договор' : imagePrintRequest.templateKey === INVOICE_ORDER_TEMPLATE_KEY ? 'Заказ' : 'Счёт'} № ${invoice.number || invoice.id}`}
          initialOptions={imagePrintRequest.initialOptions}
          defaultsSource={imagePrintRequest.useDefaults ? { section: 'invoices', documentId: invoice.id } : undefined}
          notice={imagePrintRequest.format === 'print' ? 'Подготовка печатной копии закрепляет реквизиты по выбранному для документа правилу. Отмена в системном окне печати не отменяет подготовку копии.' : undefined}
          confirmLabel={imagePrintRequest.format === 'print' ? 'Печатать' : `Скачать ${imagePrintRequest.format === 'word' ? 'Word' : 'PDF'}`}
          onConfirm={confirmDocumentCopy} onClose={() => setImagePrintRequest(null)} />
      ) : null}

      {messengerDeliveryOpen === delivery.scope && open && canReadPrint && canExport && isAdmin && invoice && (invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId) ? (
        <MessengerDocumentDeliveryModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={(invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId)!}
          document={{
            id: invoice.id,
            originalFileName: `invoice-${invoice.number || invoice.id}.pdf`,
            documentType: 'Счёт',
            version: 1,
            sizeBytes: 0,
            sourceType: 'invoice',
          }}
          preparePdf={() => apiService.downloadInvoiceDocument(invoice.id, 'pdf')}
          onClose={() => setMessengerDeliveryOpen(null)}
        />
      ) : null}
      {electronicSignatureOpen === delivery.scope && open && canReadPrint && canExport && isAdmin && invoice && (invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId) ? (
        <ElectronicSignatureModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={(invoice.type === 'Expense' ? invoice.expenseClientId : invoice.clientId)!}
          documentId={invoice.id}
          documentName={`Счёт ${invoice.number || invoice.id}`}
          documentType="invoice"
          preparePdf={(signal) => apiService.downloadInvoiceDocument(invoice.id, 'pdf', { signal })}
          onClose={() => setElectronicSignatureOpen(null)}
        />
      ) : null}

      {createActOpen && !onCreateActPage && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900">{t('actCreate') ?? 'Создать акт'}</h3>
              <button type="button" onClick={() => setCreateActOpen(false)} className="rounded-full p-1 text-slate-500 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            {inlineActCreation.panel}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-1 block font-medium text-slate-700">{t('actNumber') ?? 'Номер акта'}</span>
                <ActNumberPreview date={draftAct.date} ownerScope={inlineActOwner.scope} enabled={open && createActOpen} />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-slate-700">{t('actDate') ?? 'Дата'}</span>
                <SystemDateInput type="date" value={draftAct.date} onChange={(e) => setDraftAct((prev) => ({ ...prev, date: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium text-slate-700">{t('actTitle') ?? 'Название'}</span>
                <input
                  ref={actTitleRef}
                  aria-invalid={inlineTitleError ? true : undefined}
                  aria-describedby={inlineTitleError ? actTitleErrorId : undefined}
                  value={draftAct.title}
                  onChange={(e) => setDraftAct((prev) => ({ ...prev, title: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                {inlineTitleError && <span id={actTitleErrorId} className="mt-1 block text-xs text-rose-700">{inlineTitleError}</span>}
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-slate-700">{t('invoiceAmount') ?? 'Сумма'}</span>
                <input value={draftAct.amount} onChange={(e) => setDraftAct((prev) => ({ ...prev, amount: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium text-slate-700">{t('actComment') ?? 'Комментарий'}</span>
                <textarea value={draftAct.comment} onChange={(e) => setDraftAct((prev) => ({ ...prev, comment: e.target.value }))} rows={2} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
            </div>
            {createActError && <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{createActError}</div>}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setCreateActOpen(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">{t('cancel') ?? 'Отмена'}</button>
              <button type="button" onClick={() => void handleCreateAct()} disabled={creatingAct || inlineActCreation.busy || inlineActCreation.blocked} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-60">
                {creatingAct && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('actCreate') ?? 'Создать акт'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ContractModal
        open={createContractOpen}
        mode="create"
        contract={null}
        onClose={() => {
          if (createContractSubmitting) return;
          setCreateContractOpen(false);
          setCreateContractError(null);
        }}
        onSubmit={handleCreateContractFromInvoice}
        submitting={createContractSubmitting}
        errorMessage={createContractError}
        defaultClients={defaultContractClients}
        overlayClassName="z-[2300]"
      />
    </div>
  );

  if (isPageMode) {
    return <div className="w-full px-4 py-6 sm:px-6 lg:px-8">{content}</div>;
  }

  return (
    <div className="fixed inset-0 z-[1400] flex items-center justify-center bg-slate-900/60 px-4 py-8">
      {content}
    </div>
  );
}
