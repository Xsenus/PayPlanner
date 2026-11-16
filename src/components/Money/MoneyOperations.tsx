import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar,
  Ban,
  AlertTriangle,
  ChevronDown,
  CheckCircle2,
  Copy,
  Download,
  Filter,
  GripVertical,
  HelpCircle,
  History,
  Plus,
  Pencil,
  Printer,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  WalletCards,
  UploadCloud,
  Link2,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useDialog } from '../../hooks/useDialog';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import type { AccountingMoneyPeriod } from '../Accounts/AccountingOverview';
import { useMoneyOperations, type MoneyOperationsFilters } from '../../hooks/useMoneyOperations';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import { useTabNavigation } from '../../contexts/TabContext';
import { fromInputToApiDate, toDateInputValue, todayYMDInTimeZone } from '../../utils/dateUtils';
import { createClientRequestId } from '../../utils/clientRequestId';
import { CASH_ORDER_NUMBER_MAX_LENGTH, CASH_ORDER_NUMBER_SERIES_MESSAGE, isCashOrderSeriesSuggestion, matchesCashOrderSeries } from '../../utils/cashOrderNumbers';
import { getDocumentCreationScope, readPendingDocumentCreations, setPendingDocumentCreation } from '../../utils/documentCreationRecovery';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { MoneyTransferPairDialog } from './MoneyTransferPairDialog';
import { ObjectAuditModal } from '../ui/ObjectAuditModal';
import { TableColumnSettings } from '../ui/TableColumnSettings';
import { TablePagination } from '../ui/TablePagination';
import { TableSelectCheckbox } from '../ui/TableSelectCheckbox';
import { formatMoneyOperationDate as formatDate } from './moneyOperationFormatters';
import { InvoiceAllocationHistory } from './InvoiceAllocationHistory';
import type {
  BankStatementImportBatch,
  BankStatementImportBatchDetail,
  BankStatementAutoImportRunResult,
  BankStatementImportCreatedOperation,
  MoneyAccount,
  MoneyOperation,
  MoneyOperationAccountSummary,
  MoneyOperationAccountingType,
  MoneyOperationsSummary,
  MoneyBalanceReconciliationResult,
  MoneyOperationDailyBalance,
  MoneyOperationDirection,
  MoneyOperationInvoiceCandidate,
  MoneyOperationInvoiceReversalHistory,
  MoneyOperationInvoiceReversalRequest,
  MoneyOperationJournalStatus,
  MoneyOperationSource,
  ActResponsible,
  CashBookSummary,
  CashInventory,
  CashOrder,
  CashOrderRegister,
  CashOrderType,
  IncomeType,
  PaymentKind,
} from '../../types';
import { extractDisplayErrorMessage, isHttpErrorStatus, isUncertainSaveOutcome } from '../../utils/errorUtils';
import { exactMoneyCents } from '../../utils/lineItemMoney';
import { requestPaymentAdvanceReviewFilter } from '../../utils/paymentAdvanceReview';
import { canEditMoneyAccountHistory, canUseMoneyAccountForNewOperation, initialMoneyAccount, moneyAccountLabel } from '../../utils/moneyAccountSelection';
import { formatConfirmedMoney, isCashBookCurrencyConfirmed, moneyBalanceComparisonKey, moneyBalanceCurrencyLabel } from '../../utils/moneyBalanceIdentity';

type MoneyTab = MoneyOperationSource | 'Total';

type BankStatementImportScope = {
  key: string;
  canImport: boolean;
  target: { companyId: number; moneyAccountId: number } | null;
};

type BankImportView = Pick<BankStatementImportBatchDetail,
  'rowsPage' | 'rowsSearch' | 'rowsPendingReconciliationOnly' | 'rowsNeedingAttentionOnly'>;

function checkBankImportPage(detail: BankStatementImportBatchDetail, batchId: number, page: number,
  term: string, pendingOnly: boolean, needingAttentionOnly: boolean) {
  if (detail?.id !== batchId || !Array.isArray(detail.rows)) {
    throw new Error('Сервер не подтвердил выбранную выписку. Повторите загрузку.');
  }

  const { rows, rowsTotal, rowsPageSize, rowsMatched } = detail;
  if ((detail.rowsPage ?? 1) !== page || (page > 1 && rowsPageSize == null)
    || (rowsPageSize != null && (!Number.isSafeInteger(rowsPageSize) || rowsPageSize < 1 || rowsPageSize > 100 || rows.length > rowsPageSize))
    || (rowsTotal != null && (!Number.isSafeInteger(rowsTotal) || rowsTotal < rows.length))) {
    throw new Error('Сервер не подтвердил страницу выписки. Повторите загрузку.');
  }
  const rowIds = new Set<number>();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || rowIds.has(row.id)) {
      throw new Error('Страница выписки содержит неполные или повторяющиеся строки. Повторите загрузку.');
    }
    rowIds.add(row.id);
  }

  const filtered = Boolean(term || pendingOnly || needingAttentionOnly);
  const hasMatchCount = rowsMatched != null && Number.isSafeInteger(rowsMatched)
    && rowsMatched >= rows.length && (rowsTotal == null || rowsMatched <= rowsTotal);
  if ((detail.rowsPendingReconciliationOnly ?? false) !== pendingOnly || (pendingOnly && !hasMatchCount)) {
    return 'Сервер не подтвердил отбор операций для сверки.';
  }
  if ((detail.rowsNeedingAttentionOnly ?? false) !== needingAttentionOnly || (needingAttentionOnly && !hasMatchCount)) {
    return 'Сервер не подтвердил отбор проблемных строк выписки.';
  }
  if ((detail.rowsSearch ?? '') !== term || (term && !hasMatchCount) || (!filtered && rowsMatched != null)) {
    return 'Сервер не подтвердил поиск по выписке.';
  }
  return null;
}

type BankImportRowAction = 'edit' | 'transfer' | 'invoice' | 'result' | 'history';
type BankImportRow = BankStatementImportBatchDetail['rows'][number];

type BankImportOperationEditor = {
  scope: BankStatementImportScope;
  operationId: number;
  batchId: number | null;
  page: number;
  search: string;
  pendingReconciliationOnly: boolean;
  needingAttentionOnly: boolean;
  reconcileInvoices: boolean;
};

type BankStatementAutoImportSettings = {
  enabled: boolean;
  folderPath: string;
  fileMask: string;
  lastCheckedAt?: string | null;
};

type BankStatementCategoryRule = {
  id: string;
  enabled: boolean;
  categoryName: string;
  paymentType: PaymentKind;
  keywords: string;
  incomeTypeId?: number | null;
};

type BankStatementCategoryRulesSettings = {
  rules: BankStatementCategoryRule[];
};

type CashLimitSettings = {
  enabled: boolean;
  amount: number | null;
};

const BANK_STATEMENT_AUTO_IMPORT_SETTING_KEY = 'money.bankStatement.autoImport';
const BANK_STATEMENT_CATEGORY_RULES_SETTING_KEY = 'money.bankStatement.categoryRules';
const CASH_LIMIT_SETTING_KEY = 'money.cash.limit';

const DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS: BankStatementAutoImportSettings = {
  enabled: false,
  folderPath: '',
  fileMask: '*.csv;*.txt;*.1c',
  lastCheckedAt: null,
};

const DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS: BankStatementCategoryRulesSettings = {
  rules: [],
};

const DEFAULT_CASH_LIMIT_SETTINGS: CashLimitSettings = {
  enabled: false,
  amount: null,
};

const ACCOUNTABLE_ADVANCE_CATEGORY = 'Подотчетные суммы';
const ACCOUNTABLE_ADVANCE_PURPOSE = 'Выдача денежных средств под отчет';

const SOURCE_LABELS: Record<MoneyTab, string> = {
  Bank: 'Банк',
  Cash: 'Касса',
  Card: 'Карты',
  EMoney: 'Электронные деньги',
  Total: 'Итого',
};

const SOURCE_OPERATION_SUBTITLES: Record<MoneyOperationSource, string> = {
  Bank: 'Операции по банковским счетам',
  Cash: 'Операции по кассе и наличным',
  Card: 'Операции по картам',
  EMoney: 'Операции по электронным кошелькам',
};

const SOURCE_ACCOUNT_FILTER_LABELS: Record<MoneyOperationSource, string> = {
  Bank: 'Банковский счёт',
  Cash: 'Касса',
  Card: 'Счёт',
  EMoney: 'Кошелёк',
};

const SOURCE_ALL_ACCOUNTS_LABELS: Record<MoneyOperationSource, string> = {
  Bank: 'Все счета',
  Cash: 'Все кассы',
  Card: 'Все карты',
  EMoney: 'Все кошельки',
};

const SOURCE_MODAL_LABELS: Record<MoneyOperationSource, string> = {
  Bank: 'банку',
  Cash: 'кассе',
  Card: 'картам',
  EMoney: 'Электронные деньги',
};

const MONEY_DIRECTION_FILTER_LABELS: Record<MoneyOperationDirection, string> = {
  Income: 'Приход',
  Expense: 'Расход',
  Transfer: 'Между счетами',
};

const MONEY_ACCOUNTING_FILTER_LABELS: Record<MoneyOperationAccountingType, string> = {
  Fact: 'Факт',
  Plan: 'План',
};

const MONEY_JOURNAL_STATUS_LABELS: Record<MoneyOperationJournalStatus, string> = {
  Posted: 'Проведено',
  Processing: 'В обработке',
  Error: 'Ошибка',
};

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

const MONEY_OPERATION_COLUMNS = [
  { key: 'source', label: 'Источник', defaultVisible: false, defaultWidth: 120 },
  { key: 'journalStatus', label: 'Статус', defaultVisible: true, defaultWidth: 150 },
  { key: 'date', label: 'Дата операции', defaultVisible: true, defaultWidth: 145 },
  { key: 'recognitionDate', label: 'Дата признания', defaultVisible: true, defaultWidth: 150 },
  { key: 'income', label: 'Приход', defaultVisible: true, defaultWidth: 130 },
  { key: 'expense', label: 'Расход', defaultVisible: true, defaultWidth: 130 },
  { key: 'vatRate', label: 'НДС, %', defaultVisible: false, defaultWidth: 90 },
  { key: 'vatAmount', label: 'НДС', defaultVisible: false, defaultWidth: 120 },
  { key: 'currency', label: 'Валюта', defaultVisible: true, defaultWidth: 90 },
  { key: 'accountName', label: 'Счета', defaultVisible: true, defaultWidth: 180 },
  { key: 'counterpartyName', label: 'Контрагент', defaultVisible: true, defaultWidth: 180 },
  { key: 'responsibleName', label: 'Ответственный', defaultVisible: true, defaultWidth: 170 },
  { key: 'projectName', label: 'Проект', defaultVisible: true, defaultWidth: 160 },
  { key: 'salesPointName', label: 'Точка продаж', defaultVisible: false, defaultWidth: 160 },
  { key: 'directionName', label: 'Направление', defaultVisible: false, defaultWidth: 160 },
  { key: 'paymentPriority', label: 'Приоритет в оплате', defaultVisible: false, defaultWidth: 150 },
  { key: 'purpose', label: 'Назначение', defaultVisible: true, defaultWidth: 240 },
  { key: 'paidAccountName', label: 'Опл. счета', defaultVisible: false, defaultWidth: 160 },
  { key: 'linkedContractNumber', label: 'Договор', defaultVisible: true, defaultWidth: 160 },
  { key: 'linkedActNumber', label: 'Акт', defaultVisible: true, defaultWidth: 150 },
  { key: 'categoryName', label: 'Статья', defaultVisible: true, defaultWidth: 160 },
  { key: 'matchStatus', label: 'Сверка', defaultVisible: true, defaultWidth: 180 },
  { key: 'attachmentSummary', label: 'Вложения', defaultVisible: true, defaultWidth: 180 },
  { key: 'cashOrder', label: 'Кассовый ордер', defaultVisible: true, defaultWidth: 190 },
] as const;

type MoneyOperationColumnKey = (typeof MONEY_OPERATION_COLUMNS)[number]['key'];

const DEFAULT_FORM: MoneyOperation = {
  id: 0,
  source: 'Bank',
  direction: 'Income',
  accountingType: 'Fact',
  journalStatus: 'Processing',
  moneyAccountId: null,
  moneyAccountName: null,
  moneyAccount: null,
  accountName: '',
  counterpartyName: '',
  responsibleUserId: null,
  responsibleName: null,
  incomeTypeId: null,
  categoryName: '',
  amount: 0,
  vatRate: null,
  vatAmount: null,
  currency: 'RUB',
  paymentOrderNumber: '',
  date: '',
  recognitionDate: '',
  isAdvancePayment: false,
  purpose: '',
  paidInvoiceNumber: '',
  paidAmount: 0,
  projectName: '',
  directionName: '',
  salesPointName: '',
  paymentPriority: undefined,
  paidAccountName: '',
  linkedInvoiceId: null,
  linkedInvoiceNumber: null,
  linkedInvoiceDate: null,
  matchStatus: 'None',
  matchedAt: null,
  matchComment: '',
  createdAt: new Date().toISOString(),
  updatedAt: null,
  transferTargetMoneyAccountId: null,
};

function mapMoneyOperationToForm(source: MoneyOperationSource, initialData?: MoneyOperation | null, timeZoneId?: string | null): MoneyOperation {
  const defaultForm = {
    ...DEFAULT_FORM,
    source,
    date: todayYMDInTimeZone(timeZoneId),
    createdAt: new Date().toISOString(),
  };
  if (!initialData) {
    return defaultForm;
  }

  return {
    ...defaultForm,
    ...initialData,
    source: initialData.source ?? source,
    currency: initialData.currency ?? null,
    date: toDateInputValue(initialData.date),
    recognitionDate: toDateInputValue(initialData.recognitionDate) || '',
    createdAt: initialData.createdAt ?? new Date().toISOString(),
  };
}

function formatMoney(value: number) {
  return new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

function calculateVatAmount(amount: number | null | undefined, vatRate: number | null | undefined) {
  if (!amount || amount <= 0 || vatRate === null || vatRate === undefined || vatRate <= 0) {
    return vatRate === 0 ? 0 : null;
  }

  return Math.round((amount * vatRate) / (100 + vatRate) * 100) / 100;
}

function buildUniqueOptions(values: Array<string | null | undefined>) {
  return Array.from(
    new Set(
      values
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value)),
    ),
  ).sort((a, b) => a.localeCompare(b, 'ru'));
}

type MoneyOperationCategoryOption = Pick<IncomeType, 'id' | 'name' | 'paymentType'>;

function getPaymentKindForDirection(direction: MoneyOperationDirection): PaymentKind | null {
  if (direction === 'Income') return 'Income';
  if (direction === 'Expense') return 'Expense';
  return null;
}

function findCategoryOption(
  options: MoneyOperationCategoryOption[] | undefined,
  direction: MoneyOperationDirection,
  value: string | null | undefined,
) {
  const paymentKind = getPaymentKindForDirection(direction);
  const normalizedValue = value?.trim().toLocaleLowerCase('ru');
  if (!paymentKind || !normalizedValue) return null;

  return (
    options?.find(
      (option) =>
        option.paymentType === paymentKind &&
        option.name.trim().toLocaleLowerCase('ru') === normalizedValue,
    ) ?? null
  );
}

function renderMatchStatusBadge(
  item: MoneyOperation,
  onOpenInvoice?: (invoiceId: number, type?: 'Income' | 'Expense') => void,
  onClarify?: (item: MoneyOperation) => void,
) {
  if (item.matchStatus === 'Matched') {
    if (item.linkedInvoiceId && onOpenInvoice) {
      return (
        <button
          type="button"
          onClick={() => onOpenInvoice(item.linkedInvoiceId!, item.direction === 'Expense' ? 'Expense' : 'Income')}
          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100 hover:text-emerald-800"
          title={item.matchComment ?? 'Открыть связанный счёт'}>
          <CheckCircle2 className="h-3.5 w-3.5" />
          {item.linkedInvoiceNumber ? `Счёт ${item.linkedInvoiceNumber}` : 'Сверено'}
        </button>
      );
    }

    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700"
        title={item.matchComment ?? undefined}>
        <CheckCircle2 className="h-3.5 w-3.5" />
        {item.linkedInvoiceNumber ? `Счёт ${item.linkedInvoiceNumber}` : 'Сверено'}
      </span>
    );
  }

  if (item.matchStatus === 'ClarificationRequired') {
    const title = item.matchComment ?? 'Нужно проверить назначение и привязать счёт';
    if (onClarify && !isProtectedMoneyOperation(item) && item.id > 0) {
      return (
        <button
          type="button"
          onClick={() => onClarify(item)}
          className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700 transition hover:bg-amber-100 hover:text-amber-800"
          title={title}>
          <AlertTriangle className="h-3.5 w-3.5" />
          Уточнить
        </button>
      );
    }

    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700"
        title={title}>
        <AlertTriangle className="h-3.5 w-3.5" />
        Уточнить
      </span>
    );
  }

  if (item.matchStatus === 'Ignored') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600"
        title={item.matchComment ?? undefined}>
        <Ban className="h-3.5 w-3.5" />
        Не учитывать
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-500">
      Не сверено
    </span>
  );
}

function renderJournalStatusBadge(item: MoneyOperation) {
  const status = item.journalStatus ?? 'Posted';
  const label = MONEY_JOURNAL_STATUS_LABELS[status];

  if (status === 'Error') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700"
        title={item.matchComment ?? 'Операция требует проверки'}>
        <AlertTriangle className="h-3.5 w-3.5" />
        {label}
      </span>
    );
  }

  if (status === 'Processing') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700"
        title={item.matchComment ?? undefined}>
        <HelpCircle className="h-3.5 w-3.5" />
        {label}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
      <CheckCircle2 className="h-3.5 w-3.5" />
      {label}
    </span>
  );
}

function isAppliedToInvoice(item: MoneyOperation) {
  return Boolean((item.linkedInvoiceId || item.isInvoiceLinkProtected) && item.matchStatus === 'Matched');
}

function isUnallocatedAdvanceMoneyOperation(item: MoneyOperation) {
  return (
    item.source === 'Bank' &&
    item.direction === 'Income' &&
    item.accountingType === 'Fact' &&
    item.amount > 0 &&
    !item.linkedInvoiceId &&
    !item.isInvoiceLinkProtected &&
    item.matchStatus !== 'Ignored'
  );
}

type BalanceCheckSource = Pick<MoneyOperationsSummary | MoneyOperationAccountSummary, 'startBalance' | 'income' | 'expense' | 'endBalance'>;
function hasConfirmedDailyBalance(item: MoneyOperationDailyBalance | MoneyBalanceReconciliationResult) {
  return Number.isInteger(item.companyId) && (item.companyId ?? 0) > 0
    && Number.isInteger(item.moneyAccountId) && (item.moneyAccountId ?? 0) > 0
    && Boolean(item.balanceKey?.trim()) && Boolean(item.currency?.trim());
}
function sameConfirmedBalanceIdentity(current: MoneyOperationDailyBalance, saved: MoneyBalanceReconciliationResult) {
  return hasConfirmedDailyBalance(current) && hasConfirmedDailyBalance(saved)
    && current.companyId === saved.companyId && current.moneyAccountId === saved.moneyAccountId
    && current.source === saved.source && current.currency?.trim().toUpperCase() === saved.currency?.trim().toUpperCase();
}
type DailyBalanceCheckSource = Pick<
  MoneyOperationDailyBalance,
  'openingBalance' | 'income' | 'expense' | 'closingBalance' | 'incomeCount' | 'expenseCount' | 'isBalanced' | 'currency'
>;
type ReconciliationNotification = {
  key: string;
  title: string;
  description: string;
  tone: 'rose' | 'amber';
};

function getBalanceCheck(source: BalanceCheckSource) {
  if (source.startBalance === null || source.income === null || source.expense === null || source.endBalance === null) return null;
  const expectedEndBalance = Math.round((source.startBalance + source.income - source.expense) * 100) / 100;
  const difference = Math.round((source.endBalance - expectedEndBalance) * 100) / 100;

  return {
    expectedEndBalance,
    difference,
    isBalanced: Math.abs(difference) < 0.01,
  };
}

function renderBalanceCheckBadge(source: BalanceCheckSource, currency = '₽') {
  const check = getBalanceCheck(source);
  if (!check) return null;

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ${
        check.isBalanced ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
      }`}
      title={`Расчетный остаток: ${formatMoney(check.expectedEndBalance)} ${currency}`}>
      <span>{check.isBalanced ? 'Сверка сходится' : `Расхождение: ${formatMoney(check.difference)} ${currency}`}</span>
    </div>
  );
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function getSavedBalanceDrift(current: DailyBalanceCheckSource, saved?: MoneyBalanceReconciliationResult | null) {
  if (!saved) {
    return null;
  }

  const amountDifference =
    Math.abs(roundMoney(current.openingBalance - saved.openingBalance)) +
    Math.abs(roundMoney(current.income - saved.income)) +
    Math.abs(roundMoney(current.expense - saved.expense)) +
    Math.abs(roundMoney(current.closingBalance - saved.closingBalance));
  const countDifference =
    current.incomeCount !== saved.incomeCount ||
    current.expenseCount !== saved.expenseCount ||
    current.isBalanced !== saved.isBalanced;

  return {
    isActual: amountDifference < 0.01 && !countDifference && saved.issueCount === 0,
    amountDifference: roundMoney(amountDifference),
  };
}

function renderSavedBalanceReconciliationBadge(
  current: DailyBalanceCheckSource,
  saved?: MoneyBalanceReconciliationResult | null,
  timeZoneId?: string | null,
) {
  if (!saved) {
    return <span className="text-xs text-slate-400">Нет</span>;
  }

  const drift = getSavedBalanceDrift(current, saved);
  if (!drift?.isActual) {
    return (
      <span
        className="inline-flex rounded-full bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700"
        title={`Сохранено ${formatDate(saved.checkedAt, timeZoneId)}. Изменение сумм: ${formatMoney(drift?.amountDifference ?? 0)} ${moneyBalanceCurrencyLabel(current.currency)}`}>
        Изменилось
      </span>
    );
  }

  return (
    <span
      className="inline-flex rounded-full bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700"
      title={`Сохранено ${formatDate(saved.checkedAt, timeZoneId)}`}>
      Актуально
    </span>
  );
}

function isProtectedMoneyOperation(item: MoneyOperation): boolean {
  return Boolean(item.isReadonly || item.isInternalTransfer);
}

function canReviewTransferPair(item: MoneyOperation) {
  return !item.isReadonly && item.id > 0 && Boolean(item.moneyAccountId)
    && (item.isInternalTransfer || (item.accountingType === 'Fact'
      && (item.direction === 'Income' || item.direction === 'Expense')
      && !item.linkedInvoiceId && !item.isInvoiceLinkProtected && item.matchStatus !== 'Matched' && !item.isAdvancePayment));
}

function getOperationOriginBadge(item: MoneyOperation) {
  if (item.isInternalTransfer) {
    return {
      label: 'Внутренний перевод',
      title: 'Списание и зачисление связаны. Чтобы вернуть деньги, оформите обратный перевод.',
      className: 'bg-slate-100 text-slate-600',
    };
  }

  if (item.isReadonly) {
    return {
      label: 'Из графика',
      title: 'Строка построена из платежного графика. Редактируйте исходный платеж или счет.',
      className: 'bg-slate-100 text-slate-500',
    };
  }

  if (isAppliedToInvoice(item)) {
    return {
      label: 'Зачтено в счет',
      title: 'Операция уже зачтена в счет. Удаление и перенос заблокированы, чтобы не задвоить оплату.',
      className: 'bg-blue-50 text-blue-700',
    };
  }

  if (item.isAdvancePayment && isUnallocatedAdvanceMoneyOperation(item)) {
    return {
      label: 'Аванс без счета',
      title: 'Поступление не связано со счетом. Проверьте его как нераспределенный аванс.',
      className: 'bg-rose-50 text-rose-700',
    };
  }

  if (item.cashOrderId) {
    return {
      label: 'Кассовый ордер',
      title: 'Операция связана с кассовым ордером.',
      className: 'bg-emerald-50 text-emerald-700',
    };
  }

  return null;
}

function parseBankStatementAutoImportSettings(value?: string | null): BankStatementAutoImportSettings {
  if (!value) return DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS;

  try {
    const parsed = JSON.parse(value) as Partial<BankStatementAutoImportSettings>;

    return {
      enabled: Boolean(parsed.enabled),
      folderPath: typeof parsed.folderPath === 'string' ? parsed.folderPath : '',
      fileMask: typeof parsed.fileMask === 'string' && parsed.fileMask.trim() ? parsed.fileMask : '*.csv;*.txt;*.1c',
      lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
    };
  } catch {
    return DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS;
  }
}

function serializeBankStatementAutoImportSettings(settings: BankStatementAutoImportSettings) {
  return JSON.stringify({
    enabled: settings.enabled,
    folderPath: settings.folderPath.trim(),
    fileMask: settings.fileMask.trim() || '*.csv;*.txt;*.1c',
    lastCheckedAt: settings.lastCheckedAt ?? null,
  });
}

function createEmptyBankStatementCategoryRule(): BankStatementCategoryRule {
  return {
    id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    enabled: true,
    categoryName: '',
    paymentType: 'Expense',
    keywords: '',
    incomeTypeId: null,
  };
}

function parseBankStatementCategoryRulesSettings(value?: string | null): BankStatementCategoryRulesSettings {
  if (!value) return DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS;

  try {
    const parsed = JSON.parse(value) as Partial<BankStatementCategoryRulesSettings>;
    const rules = Array.isArray(parsed.rules)
      ? parsed.rules
          .map((rule, index) => {
            const source = rule as Partial<BankStatementCategoryRule>;
            return {
              id: typeof source.id === 'string' && source.id.trim() ? source.id : `saved-rule-${index}`,
              enabled: source.enabled !== false,
              categoryName: typeof source.categoryName === 'string' ? source.categoryName : '',
              paymentType: source.paymentType === 'Income' ? ('Income' as PaymentKind) : ('Expense' as PaymentKind),
              keywords: typeof source.keywords === 'string' ? source.keywords : '',
              incomeTypeId: typeof source.incomeTypeId === 'number' && source.incomeTypeId > 0 ? source.incomeTypeId : null,
            };
          })
          .filter((rule) => rule.categoryName.trim() || rule.keywords.trim() || rule.incomeTypeId)
      : [];
    return { rules };
  } catch {
    return DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS;
  }
}

function serializeBankStatementCategoryRulesSettings(settings: BankStatementCategoryRulesSettings) {
  return JSON.stringify({
    rules: settings.rules
      .map((rule) => ({
        id: rule.id,
        enabled: rule.enabled,
        categoryName: rule.categoryName.trim(),
        paymentType: rule.paymentType,
        keywords: rule.keywords.trim(),
        incomeTypeId: rule.incomeTypeId ?? null,
      }))
      .filter((rule) => rule.categoryName && rule.keywords),
  });
}

function parseCashLimitSettings(value?: string | null): CashLimitSettings {
  if (!value) return DEFAULT_CASH_LIMIT_SETTINGS;

  try {
    const parsed = JSON.parse(value) as Partial<CashLimitSettings>;
    const amount = typeof parsed.amount === 'number' && Number.isFinite(parsed.amount) && parsed.amount > 0
      ? parsed.amount
      : null;
    return {
      enabled: Boolean(parsed.enabled) && amount !== null,
      amount,
    };
  } catch {
    return DEFAULT_CASH_LIMIT_SETTINGS;
  }
}

function serializeCashLimitSettings(settings: CashLimitSettings) {
  const amount = settings.amount && settings.amount > 0 ? settings.amount : null;
  return JSON.stringify({
    enabled: Boolean(settings.enabled && amount),
    amount,
  });
}

function getBankImportStatusLabel(status: string) {
  switch (status) {
    case 'Applied':
      return 'Загружено';
    case 'AppliedWithErrors':
      return 'Загружено с ошибками';
    case 'RolledBack':
      return 'Откат выполнен';
    case 'RollbackBlocked':
      return 'Откат частичный';
    case 'Created':
      return 'Создано';
    case 'Skipped':
      return 'Пропущено';
    case 'Error':
      return 'Ошибка';
    case 'ClarificationRequired':
      return 'Требует уточнения';
    case 'Pending':
      return 'Ожидает проведения банком';
    case 'RollbackSkipped':
      return 'Откат пропущен';
    default:
      return status || '—';
  }
}

function getBankImportStatusClassName(status: string) {
  switch (status) {
    case 'Applied':
    case 'Created':
      return 'bg-emerald-50 text-emerald-700';
    case 'AppliedWithErrors':
    case 'RollbackBlocked':
    case 'Skipped':
    case 'RollbackSkipped':
    case 'ClarificationRequired':
      return 'bg-amber-50 text-amber-700';
    case 'RolledBack':
      return 'bg-slate-100 text-slate-600';
    case 'Error':
      return 'bg-red-50 text-red-700';
    default:
      return 'bg-slate-100 text-slate-600';
  }
}

function mapCashOrderToForm(order: CashOrder): CashOrder {
  return {
    ...order,
    date: toDateInputValue(order.date),
    currency: order.currency ?? '',
    account: order.account || '',
    payerName: order.payerName || '',
    receiverName: order.receiverName || '',
    basis: order.basis || '',
    appendix: order.appendix || '',
    comment: order.comment || '',
    cancelledReason: order.cancelledReason || '',
  };
}

const cashOrderEditableFields = [
  'type', 'number', 'date', 'amount', 'currency', 'account', 'payerName', 'receiverName', 'basis', 'appendix', 'comment',
] as const satisfies ReadonlyArray<keyof CashOrder>;

function formatCashOrderOrigin(order: CashOrder) {
  if (order.originType === 'payment' || order.paymentId) {
    return order.paymentId ? `Платеж #${order.paymentId}` : 'Платеж';
  }

  if (order.originType === 'moneyOperation' || order.moneyOperationId) {
    return order.moneyOperationId ? `Операция денег #${order.moneyOperationId}` : 'Операция денег';
  }

  if (order.originType === 'inventory') {
    return 'Инвентаризация кассы';
  }

  return 'Ручной ордер';
}

function CashOrderModal({
  order,
  moneyAccounts,
  open,
  timeZoneId,
  isSaving,
  onClose,
  onSave,
  onPostOrder,
  onCancelOrder,
  onDeleteOrder,
  onCopy,
  onDownloadPdf,
  onDownloadWord,
  onPrint,
  canCreate,
  canEdit,
  canDelete,
  canViewAudit,
}: {
  order: CashOrder | null;
  moneyAccounts: MoneyAccount[];
  open: boolean;
  timeZoneId?: string | null;
  isSaving: boolean;
  onClose: () => void;
  onSave: (payload: CashOrder) => Promise<void>;
  onPostOrder: (order: CashOrder) => Promise<void>;
  onCancelOrder: (order: CashOrder, reason?: string) => Promise<void>;
  onDeleteOrder: (order: CashOrder) => Promise<void>;
  onCopy: (order: CashOrder) => Promise<void>;
  onDownloadPdf: (id: number) => Promise<void>;
  onDownloadWord: (id: number) => Promise<void>;
  onPrint: (id: number) => void;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canViewAudit: boolean;
}) {
  const [form, setForm] = useState<CashOrder | null>(order ? mapCashOrderToForm(order) : null);
  const [numberPreview, setNumberPreview] = useState<{ order: CashOrder; type: CashOrderType; date: string; number: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const savingRef = useRef(false);

  useEffect(() => {
    if (open && order) {
      setForm(mapCashOrderToForm(order));
      setError(null);
      setConfirmingCancel(false);
      setConfirmingDelete(false);
      setHelpOpen(false);
      setHistoryOpen(false);
      setCancelReason(order.cancelledReason ?? '');
    }
  }, [open, order]);

  const previewType = form?.type;
  const previewDate = form?.date;
  const automaticNumber = form?.number.trim() === '';
  useEffect(() => {
    setNumberPreview(null);
    if (!open || !order || order.id > 0 || !canCreate || !automaticNumber || !previewType || !previewDate) return;
    const controller = new AbortController();
    void apiService.getNextCashOrderNumber(previewType, previewDate, controller.signal).then(next => {
      if (!controller.signal.aborted && next.type === previewType && next.date.slice(0, 10) === previewDate && next.number
        && isCashOrderSeriesSuggestion(next.number, previewType, previewDate)) {
        setNumberPreview({ order, type: previewType, date: previewDate, number: next.number });
      }
    }).catch(error => {
      if (!controller.signal.aborted && isHttpErrorStatus(error, 409)) {
        setNumberPreview({ order, type: previewType, date: previewDate, number: null });
      }
    });
    return () => controller.abort();
  }, [automaticNumber, canCreate, open, order, previewDate, previewType]);

  if (!open || !order || !form) return null;

  const isCancelled = form.status === 'Cancelled';
  const isDraft = form.status === 'Draft';
  const isPersisted = form.id > 0;
  const currentNumberPreview = !isPersisted && numberPreview?.order === order
    && numberPreview.type === form.type && numberPreview.date === form.date ? numberPreview : null;
  const manualNumberRequired = currentNumberPreview?.number === null;
  const savedYear = Number(order.date.slice(0, 4));
  const editedYear = form.date ? Number(form.date.slice(0, 4)) : savedYear;
  const seriesLocked = isPersisted && savedYear >= 2027;
  const changesSeries = isPersisted && (savedYear >= 2027 || editedYear >= 2027)
    && (savedYear !== editedYear || order.type !== form.type);
  const statusLabel = isCancelled ? 'Отменён' : isDraft ? 'Черновик' : 'Проведён';
  const statusClassName = isCancelled
    ? 'bg-rose-50 text-rose-700'
    : isDraft
      ? 'bg-amber-50 text-amber-700'
      : 'bg-emerald-50 text-emerald-700';
  const title = `${form.type === 'Incoming' ? 'Приходный кассовый ордер' : 'Расходный кассовый ордер'} ${form.number || 'Новый'}`;
  const clientLabel = form.clientName ?? '—';
  const paymentLabel = form.paymentId ? `#${form.paymentId}` : '—';
  const invoiceLabel = form.invoiceId ? `#${form.invoiceId}` : '—';
  const operationLabel = form.moneyOperationId ? `#${form.moneyOperationId}` : '—';
  const originLabel = formatCashOrderOrigin(form);
  const createdByLabel = form.createdByUserName || (form.createdByUserId ? `#${form.createdByUserId}` : '—');
  const updatedByLabel = form.updatedByUserName || (form.updatedByUserId ? `#${form.updatedByUserId}` : '—');
  const canSaveCurrentOrder = isPersisted ? canEdit : canCreate;
  const savedForm = mapCashOrderToForm(order);
  const hasUnsavedChanges = isPersisted && cashOrderEditableFields.some(field => savedForm[field] !== form[field]);
  const basisNeedsSave = savedForm.basis !== form.basis;

  const setField = <K extends keyof CashOrder>(key: K, value: CashOrder[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSave = async () => {
    if (savingRef.current || isSaving) return;
    setError(null);
    if (!canSaveCurrentOrder) {
      setError('У вас нет прав на сохранение кассового ордера.');
      return;
    }

    if (!form.date) {
      setError('Укажите дату кассового ордера.');
      return;
    }

    if (changesSeries) {
      setError('У сохранённого кассового ордера нельзя менять год или вид, если это затрагивает годовую серию с 2027 года.');
      return;
    }

    if (!isPersisted) {
      if (manualNumberRequired && !form.number.trim()) {
        setError('Укажите свободный номер кассового ордера вручную.');
        return;
      }
      if (!matchesCashOrderSeries(form.number, form.type, form.date)) {
        setError(CASH_ORDER_NUMBER_SERIES_MESSAGE);
        return;
      }
    }

    if (form.amount <= 0) {
      setError('Сумма кассового ордера должна быть больше нуля.');
      return;
    }

    if (!isPersisted && !form.selectedMoneyAccountId) {
      setError('Выберите кассу для нового ордера.');
      return;
    }

    savingRef.current = true;
    try {
      const editableFields = { ...form };
      delete editableFields.printedBasis;
      await onSave({
        ...editableFields,
        date: fromInputToApiDate(form.date) ?? form.date,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить кассовый ордер.');
    } finally {
      savingRef.current = false;
    }
  };

  const handlePost = async () => {
    if (isSaving || savingRef.current || !canEdit || hasUnsavedChanges) return;
    setError(null);
    savingRef.current = true;
    try {
      await onPostOrder(order);
    } catch (err) {
      setError(extractDisplayErrorMessage(err, 'Не удалось провести кассовый ордер.'));
    } finally {
      savingRef.current = false;
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Кассовый документ</div>
            <h2 className="text-xl font-semibold text-slate-900">{title}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              <span>{formatDate(form.date)}</span>
              <span>•</span>
              <span>{formatMoney(form.amount)} {moneyBalanceCurrencyLabel(form.currency ?? null)}</span>
              <span
                className={['rounded-full px-2 py-0.5 text-xs font-medium', statusClassName].join(' ')}>
                {statusLabel}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 disabled:opacity-50"
            aria-label="Закрыть карточку кассового ордера">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}

          <fieldset className="grid min-w-0 gap-4 md:grid-cols-3" disabled={isSaving} aria-label="Реквизиты кассового ордера">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Тип
              <SystemSelect
                value={form.type}
                disabled={isCancelled || seriesLocked}
                onChange={(event) => setField('type', event.target.value as CashOrderType)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100">
                <option value="Incoming">Приходный кассовый ордер (ПКО)</option>
                <option value="Outgoing">Расходный кассовый ордер (РКО)</option>
              </SystemSelect>
            </label>
            <div className="flex flex-col items-start gap-1 text-sm text-slate-600">
              <label className="flex w-full flex-col gap-1">
                Номер ордера
                <input
                  value={form.number}
                  readOnly={isPersisted || isCancelled || !canSaveCurrentOrder}
                  maxLength={CASH_ORDER_NUMBER_MAX_LENGTH}
                  required={manualNumberRequired}
                  placeholder={isPersisted ? undefined : manualNumberRequired
                    ? 'Введите номер' : currentNumberPreview?.number ?? 'При сохранении'}
                  onChange={(event) => setField('number', event.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-2 read-only:bg-slate-100"
                />
              </label>
              {manualNumberRequired && <p role="status">
                В этой годовой серии больше нет свободного автоматического номера. Укажите свободный номер вручную.
              </p>}
              {!isPersisted && !isCancelled && canSaveCurrentOrder && form.number.trim() && (
                <button type="button" onClick={() => {
                  setField('number', '');
                  setError(null);
                }} className="text-sm text-indigo-700 underline">
                  Присвоить номер автоматически
                </button>
              )}
            </div>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Дата
              <SystemDateInput
                type="date"
                value={form.date}
                disabled={isCancelled}
                onChange={(event) => setField('date', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
              {seriesLocked && <span className="text-xs text-slate-500">Дата должна остаться в {savedYear} году.</span>}
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Сумма
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.amount}
                disabled={isCancelled}
                onChange={(event) => setField('amount', Number(event.target.value) || 0)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Валюта
              <input
                value={form.currency ?? ''}
                disabled={isCancelled || Boolean(form.hasLinkedCashAccount)}
                onChange={(event) => setField('currency', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Счёт / касса
              {isPersisted ? (
                <input value={form.account ?? ''} disabled={isCancelled || Boolean(form.hasLinkedCashAccount)}
                  onChange={(event) => setField('account', event.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100" />
              ) : (
                <SystemSelect value={form.selectedMoneyAccountId ?? ''} disabled={isCancelled}
                  onChange={(event) => {
                    const selected = moneyAccounts.find(account => account.id === Number(event.target.value));
                    setForm(prev => prev ? { ...prev, selectedMoneyAccountId: selected?.id ?? null,
                      account: selected?.name ?? '', currency: selected?.currency?.trim() ?? '' } : prev);
                  }} className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100">
                  <option value="">Выберите кассу</option>
                  {moneyAccounts.filter(account => account.source === 'Cash' && canUseMoneyAccountForNewOperation(account))
                    .map(account => <option key={account.id} value={account.id}>{moneyAccountLabel(account)}</option>)}
                </SystemSelect>
              )}
            </label>
            {isPersisted && form.hasLinkedCashAccount && (
              <p className="text-xs text-slate-500 md:col-span-3">Касса и валюта закреплены за ордером.</p>
            )}
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Плательщик
              <input
                value={form.payerName ?? ''}
                disabled={isCancelled}
                onChange={(event) => setField('payerName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Получатель
              <input
                value={form.receiverName ?? ''}
                disabled={isCancelled}
                onChange={(event) => setField('receiverName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
          </fieldset>

          <fieldset className="mt-4 grid min-w-0 gap-4 md:grid-cols-2" disabled={isSaving} aria-label="Основание и примечания">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Основание
              <textarea
                value={form.basis ?? ''}
                disabled={isCancelled}
                onChange={(event) => setField('basis', event.target.value)}
                rows={4}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Приложение
              <textarea
                value={form.appendix ?? ''}
                disabled={isCancelled}
                onChange={(event) => setField('appendix', event.target.value)}
                rows={4}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Комментарий
              <textarea
                value={form.comment ?? ''}
                disabled={isCancelled}
                onChange={(event) => setField('comment', event.target.value)}
                rows={4}
                className="rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-100"
              />
            </label>
            {order.printedBasis && (
              <div className="text-sm text-slate-600 md:col-span-2">
                <div className="font-medium">Основание в печатной форме</div>
                {basisNeedsSave
                  ? <p role="status" className="mt-1">Сохраните ордер, чтобы обновить основание для печати.</p>
                  : <p className="mt-1 break-words">{order.printedBasis}</p>}
              </div>
            )}
          </fieldset>

          {isCancelled && (
            <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
              <div className="font-semibold">Документ отменён</div>
              <div className="mt-1">
                {form.cancelledAt ? `Дата отмены: ${formatDate(form.cancelledAt, timeZoneId)}.` : null}
                {form.cancelledReason ? ` Причина: ${form.cancelledReason}` : ' Причина не указана.'}
              </div>
            </div>
          )}

          <div className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 md:grid-cols-4">
            <div>
              <div className="text-xs uppercase text-slate-400">Источник</div>
              <div className="mt-1 font-medium text-slate-800">{originLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Клиент</div>
              <div className="mt-1 font-medium text-slate-800">{clientLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Связанный платёж</div>
              <div className="mt-1 font-medium text-slate-800">{paymentLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Связанный счёт</div>
              <div className="mt-1 font-medium text-slate-800">{invoiceLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Операция денег</div>
              <div className="mt-1 font-medium text-slate-800">{operationLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Создан</div>
              <div className="mt-1 font-medium text-slate-800">{formatDate(form.createdAt, timeZoneId)}</div>
              <div className="mt-0.5 text-xs text-slate-500">{createdByLabel}</div>
            </div>
            <div>
              <div className="text-xs uppercase text-slate-400">Обновлён</div>
              <div className="mt-1 font-medium text-slate-800">{form.updatedAt ? formatDate(form.updatedAt, timeZoneId) : '—'}</div>
              <div className="mt-0.5 text-xs text-slate-500">{updatedByLabel}</div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {confirmingCancel && (
              <input
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                placeholder="Причина отмены"
                className="min-w-64 rounded-lg border border-rose-200 px-3 py-2 text-sm text-slate-700"
              />
            )}
            <button
              type="button"
              onClick={() => onPrint(form.id)}
              disabled={!isPersisted || isSaving || hasUnsavedChanges}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
              <Printer className="h-4 w-4" />
              Печать
            </button>
            {canViewAudit ? (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                disabled={!isPersisted}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <History className="h-4 w-4" />
                История
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">
              <HelpCircle className="h-4 w-4" />
              Справка
            </button>
            <button
              type="button"
              onClick={() => void onDownloadPdf(form.id)}
              disabled={!isPersisted || isSaving || hasUnsavedChanges}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <Download className="h-4 w-4" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => void onDownloadWord(form.id)}
              disabled={!isPersisted || isSaving || hasUnsavedChanges}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              <Download className="h-4 w-4" />
              Word
            </button>
            <button
              type="button"
              onClick={() => void onCopy(form)}
              disabled={!isPersisted || isSaving || !canEdit}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50">
              <Copy className="h-4 w-4" />
              Копировать
            </button>
            {isDraft && isPersisted && (
              <button
                type="button"
                onClick={() => void handlePost()}
                disabled={isSaving || !canEdit || hasUnsavedChanges}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                <CheckCircle2 className="h-4 w-4" />
                Провести
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (!confirmingCancel) {
                  setConfirmingCancel(true);
                  return;
                }

                void onCancelOrder(form, cancelReason.trim() || undefined);
              }}
              disabled={!isPersisted || isCancelled || isSaving || !canEdit}
              className="inline-flex items-center gap-2 rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50">
              <Ban className="h-4 w-4" />
              {confirmingCancel ? 'Подтвердить отмену' : 'Отменить'}
            </button>
            {confirmingCancel && (
              <button
                type="button"
                onClick={() => setConfirmingCancel(false)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">
                Назад
              </button>
            )}
            {isDraft && isPersisted && (
              <button
                type="button"
                onClick={() => {
                  if (!confirmingDelete) {
                    setConfirmingDelete(true);
                    return;
                  }

                  void onDeleteOrder(form);
                }}
                disabled={isSaving || !canDelete}
                className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                <Trash2 className="h-4 w-4" />
                {confirmingDelete ? 'Подтвердить удаление' : 'Удалить'}
              </button>
            )}
            {confirmingDelete && (
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">
                Не удалять
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasUnsavedChanges && (
              <p role="status" className="text-xs text-slate-600">
                Сохраните изменения перед {isDraft ? 'проведением, ' : ''}печатью или скачиванием.
              </p>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              Закрыть
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isCancelled || isSaving || !canSaveCurrentOrder}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              <Save className="h-4 w-4" />
              {isSaving ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        </div>
      </div>
      <ObjectAuditModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        objectType="cash-order"
        objectId={form.id}
        createdAt={form.createdAt}
        updatedAt={form.updatedAt}
        title={`История кассового ордера ${form.number || 'Новый'}`}
        subtitle="Здесь видны создание, изменения, отмена и удаление кассового ордера."
      />
      {helpOpen && (
        <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-950/45 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Справка</p>
                <h3 className="mt-1 text-lg font-semibold text-slate-900">Как работает кассовый ордер</h3>
              </div>
              <button
                type="button"
                onClick={() => setHelpOpen(false)}
                className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50"
                aria-label="Закрыть справку">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 px-6 py-5 text-sm leading-6 text-slate-600">
              <p>
                Приходный кассовый ордер фиксирует поступление наличных в кассу, Расходный кассовый ордер фиксирует
                выдачу наличных из кассы. Проведённые ордера
                участвуют в кассовой книге, оборотах и остатках.
              </p>
              <ul className="list-disc space-y-2 pl-5">
                <li>Черновик можно сохранить, удалить или провести позже.</li>
                <li>Проведённый ордер можно печатать, скачать в PDF, копировать или отменить.</li>
                <li>Отменённый ордер остаётся в журнале для истории, но не участвует в остатках кассы.</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

function CashOrdersPanel({
  from,
  to,
  search,
  accountName,
  moneyAccountId,
  refreshKey,
  onCreate,
  onOpen,
  onPrint,
  canCreate,
  canExport,
}: {
  from: string;
  to: string;
  search: string;
  accountName: string;
  moneyAccountId?: number;
  refreshKey: number;
  onCreate: () => void;
  onOpen: (cashOrderId: number) => void;
  onPrint: (cashOrderId: number) => void;
  canCreate: boolean;
  canExport: boolean;
}) {
  const [orders, setOrders] = useState<CashOrder[]>([]);
  const [cashBook, setCashBook] = useState<CashBookSummary | null>(null);
  const [registerSummary, setRegisterSummary] = useState<CashOrderRegister | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState<CashOrderType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'Draft' | 'Posted' | 'Cancelled'>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cashBookError, setCashBookError] = useState<string | null>(null);
  const pageSize = 10;
  const queryScopeKey = JSON.stringify([accountName, moneyAccountId, from, search, statusFilter, to, typeFilter]);
  const queryScopeKeyRef = useRef(queryScopeKey);

  const openPrintHtml = (html: string) => {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const handlePrintCashBook = async () => {
    try {
      if (moneyAccountId != null && cashBook?.moneyAccountId !== moneyAccountId) throw new Error('Обновите сервер для печати выбранной кассы.');
      const html = await apiService.getCashBookPrintHtml({ from, to, accountName: accountName || undefined, moneyAccountId });
      if (moneyAccountId != null && !html.includes(`<meta name="payplanner-account-id" content="${moneyAccountId}">`)) throw new Error('Сервер не подтвердил выбранную кассу для печати.');
      openPrintHtml(html);
    } catch (err) {
      setCashBookError(extractDisplayErrorMessage(err, 'Не удалось открыть печатную форму кассовой книги.'));
    }
  };

  const handlePrintRegister = async () => {
    try {
      if (moneyAccountId != null && registerSummary?.moneyAccountId !== moneyAccountId) throw new Error('Обновите сервер для печати выбранной кассы.');
      const html = await apiService.getCashOrderRegisterPrintHtml({
        from,
        to,
        accountName: accountName || undefined,
        moneyAccountId,
        type: typeFilter === 'all' ? undefined : typeFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        search,
      });
      if (moneyAccountId != null && !html.includes(`<meta name="payplanner-account-id" content="${moneyAccountId}">`)) throw new Error('Сервер не подтвердил выбранную кассу для печати.');
      openPrintHtml(html);
    } catch (err) {
      setError(extractDisplayErrorMessage(err, 'Не удалось открыть печатную форму журнала регистрации.'));
    }
  };

  useEffect(() => {
    if (queryScopeKeyRef.current !== queryScopeKey) {
      queryScopeKeyRef.current = queryScopeKey;
      if (page !== 1) {
        setPage(1);
        return;
      }
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setCashBookError(null);
    setCashBook(null);
    setRegisterSummary(null);

    Promise.allSettled([
      apiService.getCashOrderRegister({
        from,
        to,
        type: typeFilter === 'all' ? undefined : typeFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        search,
        accountName: accountName || undefined,
        moneyAccountId,
        page,
        pageSize,
      }, { signal: controller.signal }),
      apiService.getCashBook(
        { from, to, accountName: accountName || undefined, moneyAccountId },
        { signal: controller.signal },
      ),
    ])
      .then(([registerResult, bookResult]) => {
        if (controller.signal.aborted) return;
        if (registerResult.status === 'fulfilled' && (moneyAccountId == null || registerResult.value.moneyAccountId === moneyAccountId)) {
          setOrders(registerResult.value.items);
          setTotal(registerResult.value.total);
          setRegisterSummary(registerResult.value);
        } else {
          setOrders([]);
          setTotal(0);
          setError(registerResult.status === 'fulfilled' ? 'Обновите сервер для просмотра выбранной кассы.'
            : extractDisplayErrorMessage(registerResult.reason, 'Не удалось загрузить кассовые ордера.'));
        }
        if (bookResult.status === 'fulfilled' && (moneyAccountId == null || bookResult.value.moneyAccountId === moneyAccountId)) {
          setCashBook(bookResult.value);
        } else {
          setCashBookError(bookResult.status === 'fulfilled' ? 'Обновите сервер для просмотра выбранной кассы.'
            : extractDisplayErrorMessage(bookResult.reason, 'Не удалось загрузить кассовую книгу.'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [accountName, from, moneyAccountId, page, queryScopeKey, refreshKey, search, statusFilter, to, typeFilter]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const formatCashBookAmount = (amount: number) => formatConfirmedMoney(amount, cashBook?.currencyStatus, cashBook?.currency);
  const formatRegisterSummaryAmount = (amount: number | null) => {
    if (registerSummary?.amountsAvailable !== true || typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
    if (registerSummary.currencyStatus === 'empty' && amount === 0) return formatMoney(amount);
    if (registerSummary.currencyStatus !== 'single' || !registerSummary.currency?.trim()) return '—';
    return `${formatMoney(amount)} ${moneyBalanceCurrencyLabel(registerSummary.currency)}`;
  };

  return (
    <div className="mt-6 min-w-0 rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Кассовые ордера</h2>
          <p className="text-sm text-slate-500">Приходные и расходные кассовые ордера по выбранному периоду кассы</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={onCreate}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700">
              <Plus className="h-4 w-4" />
              Создать ордер
            </button>
          )}
          <button
            type="button"
            onClick={() => void handlePrintCashBook()}
            disabled={!canExport || !cashBook || !isCashBookCurrencyConfirmed(cashBook.currencyStatus, cashBook.currency)}
            className="inline-flex items-center gap-2 rounded-lg border border-amber-200 px-3 py-1.5 text-sm font-medium text-amber-700 hover:bg-amber-50">
            <Printer className="h-4 w-4" />
            Кассовая книга
          </button>
          <button
            type="button"
            onClick={() => void handlePrintRegister()}
            disabled={!canExport || (moneyAccountId != null && registerSummary?.moneyAccountId !== moneyAccountId)}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-50">
            <Printer className="h-4 w-4" />
            Журнал
          </button>
          {([
            { key: 'all', label: 'Все' },
            { key: 'Incoming', label: 'Приходный кассовый ордер' },
            { key: 'Outgoing', label: 'Расходный кассовый ордер' },
          ] as const).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTypeFilter(item.key)}
              className={[
                'rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
                typeFilter === item.key
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ].join(' ')}>
              {item.label}
            </button>
          ))}
          <span className="mx-1 h-6 w-px bg-slate-200" aria-hidden="true" />
          {([
            { key: 'all', label: 'Все статусы' },
            { key: 'Draft', label: 'Черновики' },
            { key: 'Posted', label: 'Проведён' },
            { key: 'Cancelled', label: 'Отменён' },
          ] as const).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setStatusFilter(item.key)}
              className={[
                'rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
                statusFilter === item.key
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50',
              ].join(' ')}>
              {item.label}
            </button>
          ))}
          <div className="ml-2 text-sm text-slate-500">Всего: {total}</div>
        </div>
      </div>
      {moneyAccountId != null && (
        <p className="px-4 py-2 text-xs text-amber-700">Показаны только ордера с подтверждённой принадлежностью к выбранной кассе. Ордера без подтверждённой кассы в остатки не входят.</p>
      )}

      {registerSummary && (
        <div className="grid gap-3 border-b border-slate-200 px-4 py-3 md:grid-cols-5">
          <div className="rounded-lg bg-emerald-50 px-3 py-2">
            <div className="text-xs uppercase text-emerald-700/70">Приходные ордера</div>
            <div className="mt-1 text-base font-semibold text-emerald-700">
              {registerSummary.incomingCount} на {formatRegisterSummaryAmount(registerSummary.incomingAmount)}
            </div>
          </div>
          <div className="rounded-lg bg-rose-50 px-3 py-2">
            <div className="text-xs uppercase text-rose-700/70">Расходные ордера</div>
            <div className="mt-1 text-base font-semibold text-rose-700">
              {registerSummary.outgoingCount} на {formatRegisterSummaryAmount(registerSummary.outgoingAmount)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2">
            <div className="text-xs uppercase text-slate-500">Черновики</div>
            <div className="mt-1 text-base font-semibold text-slate-800">{registerSummary.draftCount}</div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2">
            <div className="text-xs uppercase text-slate-500">Проведено</div>
            <div className="mt-1 text-base font-semibold text-slate-800">{registerSummary.postedCount}</div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2">
            <div className="text-xs uppercase text-slate-500">Отменено</div>
            <div className="mt-1 text-base font-semibold text-slate-800">{registerSummary.cancelledCount}</div>
          </div>
        </div>
      )}

      {cashBookError && <p role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{cashBookError}</p>}
      {cashBook && (
        <div
          data-testid="cash-book-summary"
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-b border-slate-200 bg-slate-50/60 p-3 sm:p-4 md:grid-cols-4">
          <div className="min-w-0 md:col-span-4">
            <div className="inline-flex max-w-full items-center rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600">
              Касса: {cashBook.accountName || accountName || 'Все кассы'}
            </div>
          </div>
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
            <div className="text-xs uppercase text-slate-400">Остаток на начало</div>
            <div className="mt-1 text-lg font-semibold text-amber-600">{formatCashBookAmount(cashBook.openingBalance)}</div>
            <div className="mt-1 text-xs text-slate-400">{formatDate(cashBook.from)}</div>
          </div>
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
            <div className="text-xs uppercase text-slate-400">Приход</div>
            <div className="mt-1 text-lg font-semibold text-emerald-600">{formatCashBookAmount(cashBook.income)}</div>
            <div className="mt-1 text-xs text-slate-400">Приходных ордеров: {cashBook.incomingCount}</div>
          </div>
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
            <div className="text-xs uppercase text-slate-400">Расход</div>
            <div className="mt-1 text-lg font-semibold text-rose-600">{formatCashBookAmount(cashBook.expense)}</div>
            <div className="mt-1 text-xs text-slate-400">Расходных ордеров: {cashBook.outgoingCount}</div>
          </div>
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
            <div className="text-xs uppercase text-slate-400">Остаток на конец</div>
            <div className="mt-1 text-lg font-semibold text-amber-600">{formatCashBookAmount(cashBook.closingBalance)}</div>
            <div className="mt-1 text-xs text-slate-400">{formatDate(cashBook.to)}</div>
          </div>
          {cashBook.days.length > 0 && (
            <div className="min-w-0 md:col-span-4">
              <div
                data-testid="cash-book-days-scroll"
                className="max-w-full overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="bg-white text-xs uppercase text-slate-400">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">День</th>
                      <th className="px-3 py-2 text-right font-medium">Начало</th>
                      <th className="px-3 py-2 text-right font-medium">Приход</th>
                      <th className="px-3 py-2 text-right font-medium">Расход</th>
                      <th className="px-3 py-2 text-right font-medium">Конец</th>
                      <th className="px-3 py-2 text-right font-medium">Документы</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cashBook.days.map((day) => (
                      <tr key={day.date}>
                        <td className="px-3 py-2 font-medium text-slate-800">{formatDate(day.date)}</td>
                        <td className="px-3 py-2 text-right">{formatCashBookAmount(day.openingBalance)}</td>
                        <td className="px-3 py-2 text-right text-emerald-600">{formatCashBookAmount(day.income)}</td>
                        <td className="px-3 py-2 text-right text-rose-600">{formatCashBookAmount(day.expense)}</td>
                        <td className="px-3 py-2 text-right font-medium">{formatCashBookAmount(day.closingBalance)}</td>
                        <td className="px-3 py-2 text-right text-slate-500">
                          Приходных ордеров: {day.incomingCount}, расходных: {day.outgoingCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] table-fixed text-sm">
          <colgroup>
            <col style={{ width: 140 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 220 }} />
            <col style={{ width: 190 }} />
            <col style={{ width: 260 }} />
            <col style={{ width: 90 }} />
          </colgroup>
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Номер</th>
              <th className="px-3 py-2 text-left font-medium">Дата</th>
              <th className="px-3 py-2 text-left font-medium">Тип</th>
              <th className="px-3 py-2 text-left font-medium">Сумма</th>
              <th className="px-3 py-2 text-left font-medium">Плательщик</th>
              <th className="px-3 py-2 text-left font-medium">Источник</th>
              <th className="px-3 py-2 text-left font-medium">Основание</th>
              <th className="px-3 py-2 text-left font-medium">Действия</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  Загрузка кассовых ордеров...
                </td>
              </tr>
            ) : error ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-red-500">
                  {error}
                </td>
              </tr>
            ) : orders.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  За выбранный период кассовых ордеров нет.
                </td>
              </tr>
            ) : (
              orders.map((order) => (
                <tr key={order.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    <button
                      type="button"
                      onClick={() => onOpen(order.id)}
                      className="text-left text-blue-700 hover:text-blue-900 hover:underline">
                      {order.number}
                    </button>
                  </td>
                  <td className="px-3 py-2">{formatDate(order.date)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={[
                        'inline-flex rounded-full px-2 py-1 text-xs font-medium',
                        order.type === 'Incoming'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700',
                      ].join(' ')}>
                      {order.type === 'Incoming' ? 'Приходный кассовый ордер' : 'Расходный кассовый ордер'}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-medium">{formatMoney(order.amount)} {moneyBalanceCurrencyLabel(order.currency ?? null)}</td>
                  <td className="px-3 py-2 text-slate-700">{order.payerName ?? order.clientName ?? '—'}</td>
                  <td className="px-3 py-2 text-slate-700">{formatCashOrderOrigin(order)}</td>
                  <td className="px-3 py-2">
                    <div className="line-clamp-2 text-slate-700" title={order.basis ?? undefined}>
                      {order.basis ?? '—'}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() => onOpen(order.id)}
                      className="mr-2 rounded-md border border-blue-200 p-2 text-blue-700 hover:bg-blue-50"
                      aria-label="Открыть карточку кассового ордера"
                      title="Открыть карточку кассового ордера">
                      <ReceiptText className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onPrint(order.id)}
                      className="rounded-md border border-emerald-200 p-2 text-emerald-700 hover:bg-emerald-50"
                      aria-label="Печать кассового ордера"
                      title="Печать кассового ордера">
                      <Printer className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <TablePagination
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        pageSizeOptions={[pageSize]}
        onPageChange={setPage}
        onPageSizeChange={() => undefined}
        recordsLabel="Найдено ордеров"
        pageSizeLabel="Строк на странице"
        previousLabel="Назад"
        nextLabel="Вперед"
      />
    </div>
  );
}

type InvoiceCandidatePagePosition = { operation: MoneyOperation | null; cursor: string | null; previousCursors: (string | null)[] };
type InvoiceDistributionShare = { invoiceId: number; amount: number; expectedOutstanding: number };
type InvoiceDistributionRow = {
  candidate: MoneyOperationInvoiceCandidate;
  amount: string;
  needsReview?: boolean;
  previousOutstanding?: number;
};
type MoneyOperationDraft = MoneyOperation & {
  expectedInvoiceOutstanding?: number;
  invoiceDistribution?: InvoiceDistributionShare[];
  invoiceReversal?: MoneyOperationInvoiceReversalRequest;
};
const MAX_INVOICES_PER_DISTRIBUTION = 20;

class UnconfirmedInvoiceReconciliation extends Error {
  constructor(
    readonly operationId: number,
    readonly shares: Pick<InvoiceDistributionShare, 'invoiceId' | 'amount'>[],
    readonly overpayment = 0n,
  ) {
    super('Не удалось подтвердить сверку. Проверьте сохранённый результат.');
  }
}

async function confirmSavedDistribution(
  operationId: number,
  shares: Pick<InvoiceDistributionShare, 'invoiceId' | 'amount'>[],
  expectedOverpayment = 0n,
) {
  const request = new AbortController();
  const timeout = window.setTimeout(() => request.abort(), 8000);
  try {
    const history = await apiService.getMoneyOperationInvoiceAllocations(operationId, request.signal);
    if (request.signal.aborted || history?.invoiceId !== Math.min(...shares.map(share => share.invoiceId))
      || exactMoneyCents(history.overpayment ?? 0) !== expectedOverpayment || !Array.isArray(history.items)) return false;
    const totals = new Map<number, bigint>();
    const paymentIds = new Set<number>();
    for (const item of history.items) {
      const cents = exactMoneyCents(item.amount);
      if (!item.invoiceId || item.currency !== 'RUB' || cents === null || cents <= 0n
        || !Number.isSafeInteger(item.paymentId) || item.paymentId <= 0 || paymentIds.has(item.paymentId)) return false;
      paymentIds.add(item.paymentId);
      totals.set(item.invoiceId, (totals.get(item.invoiceId) ?? 0n) + cents);
    }
    return totals.size === shares.length && shares.every(share => totals.get(share.invoiceId) === exactMoneyCents(share.amount));
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

function BankImportReconciliationResult({ operation, canViewInvoices, showReversals, onClose }: {
  operation: MoneyOperation; canViewInvoices: boolean; showReversals: boolean; onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const timeZoneId = useUserTimeZone();
  const handleKeyDown = useModalFocusTrap(dialogRef, true, onClose, closeRef);
  const title = showReversals ? 'История сверки' : 'Результат сверки';
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={handleKeyDown}
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
          <button ref={closeRef} type="button" onClick={onClose}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm">К выписке</button>
        </div>
        <p className="mt-2 text-sm text-slate-700">
          {operation.direction === 'Income' ? 'Поступление' : 'Списание'} · {formatMoney(operation.amount)} {moneyBalanceCurrencyLabel(operation.currency ?? null)}
          {' · '}{formatDate(operation.date)}
        </p>
        {showReversals ? (
          <InvoiceReversalHistory operationId={operation.id} timeZoneId={timeZoneId} showEmpty />
        ) : operation.linkedInvoiceId && !operation.isInvoiceLinkProtected ? (
          <InvoiceAllocationHistory operationId={operation.id} invoiceId={operation.linkedInvoiceId} timeZoneId={timeZoneId}
            getInvoiceHref={canViewInvoices ? id =>
              `/invoices/${id}?ppTab=${operation.direction === 'Expense' ? 'accountsExpense' : 'accountsIncome'}` : undefined} />
        ) : <p className="mt-3 text-sm text-slate-600">Распределение по счетам недоступно.</p>}
      </div>
    </div>, document.body,
  );
}

function InvoiceReversalHistory({ operationId, timeZoneId, showEmpty = false }: {
  operationId: number; timeZoneId?: string | null; showEmpty?: boolean;
}) {
  const [history, setHistory] = useState<MoneyOperationInvoiceReversalHistory | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    apiService.getMoneyOperationInvoiceReversals(operationId, request.signal)
      .then(result => {
        if (request.signal.aborted) return;
        if (Array.isArray(result?.items)) setHistory(result);
        else setFailed(true);
      })
      .catch(err => {
        if (!request.signal.aborted && (showEmpty || !isHttpErrorStatus(err, 404))) setFailed(true);
      });
    return () => request.abort();
  }, [operationId, showEmpty]);

  if (failed) return <p role="status" className="mt-3 text-sm text-slate-600">Не удалось загрузить отменённые распределения.</p>;
  if (showEmpty && !history) return <p role="status" className="mt-3 text-sm text-slate-600">Загружаем историю сверки…</p>;
  if (showEmpty && history?.items.length === 0) return <p className="mt-3 text-sm text-slate-600">Доступных отменённых распределений нет.</p>;
  if (!history?.items.length) return null;
  return (
    <section aria-label="Отменённые распределения" className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">
      <h3 className="font-semibold text-slate-900">Отменённые распределения</h3>
      <ul className="mt-2 max-h-56 divide-y divide-slate-100 overflow-auto">
        {history.items.map(item => (
          <li key={item.requestId} className="space-y-1 py-2">
            <p>{formatDateTimeInTimeZone(item.reversedAtUtc, timeZoneId)} · сотрудник №{item.actorUserId}</p>
            <p className="whitespace-pre-wrap break-words">{item.reason}</p>
            <ul>
              {item.shares.map(share => <li key={share.invoiceId}>Счёт {share.invoiceNumber || `№${share.invoiceId}`} · {formatMoney(share.amount)} ₽</li>)}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MoneyOperationModal({
  source,
  initialData,
  moneyAccounts,
  preferredMoneyAccountId,
  responsibles,
  categoryOptions,
  open,
  onClose,
  onSave,
  onReloadDistributionOperation,
  isSaving,
  preserveBankFact = false,
  reconcileImportedInvoices = false,
}: {
  source: MoneyOperationSource;
  initialData?: MoneyOperation | null;
  moneyAccounts?: MoneyAccount[];
  preferredMoneyAccountId?: number | null;
  responsibles?: ActResponsible[];
  categoryOptions?: MoneyOperationCategoryOption[];
  open: boolean;
  onClose: (refreshReason: 'unconfirmed' | 'changed' | null) => void;
  onReloadDistributionOperation: (signal: AbortSignal) => Promise<void>;
  onSave: (payload: MoneyOperationDraft, verification?: UnconfirmedInvoiceReconciliation) => Promise<void>;
  isSaving: boolean;
  preserveBankFact?: boolean;
  reconcileImportedInvoices?: boolean;
}) {
  const timeZoneId = useUserTimeZone();
  const [form, setForm] = useState<MoneyOperation>(() => mapMoneyOperationToForm(source, initialData, timeZoneId));
  const operationDateDrafts = useRef<Partial<Record<MoneyOperationAccountingType, string>>>({});
  const dateHelpId = useId();
  const [showRecognitionDate, setShowRecognitionDate] = useState(Boolean(initialData?.recognitionDate));
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedReconciliation, setUnconfirmedReconciliation] = useState<UnconfirmedInvoiceReconciliation | null>(null);
  const [invoiceCandidates, setInvoiceCandidates] = useState<MoneyOperationInvoiceCandidate[]>([]);
  const [selectedInvoiceCandidate, setSelectedInvoiceCandidate] = useState<MoneyOperationInvoiceCandidate | null>(null);
  const [distribution, setDistribution] = useState<InvoiceDistributionRow[] | null>(null);
  const [distributionConflict, setDistributionConflict] = useState(false);
  const [reloadingDistributionOperation, setReloadingDistributionOperation] = useState(false);
  const distributionOperationRead = useRef<AbortController | null>(null);
  useEffect(() => () => {
    distributionOperationRead.current?.abort();
    distributionOperationRead.current = null;
  }, [open, source, initialData]);
  const distributionRefreshes = useRef(new Map<number, AbortController>());
  const [distributionRefreshing, setDistributionRefreshing] = useState<ReadonlySet<number>>(new Set());
  const [distributionRefreshErrors, setDistributionRefreshErrors] = useState<Record<number, string>>({});
  const openedForm = useRef<MoneyOperation | null>(null);
  const [invoiceSelectionNeedsConfirmation, setInvoiceSelectionNeedsConfirmation] = useState(false);
  const [invoiceCandidatesLoading, setInvoiceCandidatesLoading] = useState(false);
  const [invoiceCandidateSearch, setInvoiceCandidateSearch] = useState('');
  const [appliedInvoiceCandidateSearch, setAppliedInvoiceCandidateSearch] = useState('');
  const [invoiceCandidateSearchVersion, setInvoiceCandidateSearchVersion] = useState(0);
  const [invoiceCandidatesError, setInvoiceCandidatesError] = useState<string | null>(null);
  const [invoiceCandidatePageRequest, setInvoiceCandidatePageRequest] = useState<InvoiceCandidatePagePosition>({ operation: initialData ?? null, cursor: null, previousCursors: [] });
  const [invoiceCandidatePageShown, setInvoiceCandidatePageShown] = useState<(InvoiceCandidatePagePosition & { hasMore: boolean; nextCursor: string | null }) | null>(null);
  const operationDialogRef = useRef<HTMLDivElement>(null);
  const operationCloseRef = useRef<HTMLButtonElement>(null);
  const invoiceReconciliationHeadingRef = useRef<HTMLHeadingElement>(null);
  const [reversalSaving, setReversalSaving] = useState(false);
  const reconciliationSaving = reloadingDistributionOperation || reversalSaving || (isSaving && (distribution !== null || reconcileImportedInvoices));
  const closeOperation = () => {
    if (!reconciliationSaving) onClose(distributionConflict ? 'changed' : unconfirmedReconciliation ? 'unconfirmed' : null);
  };
  const handleOperationKeyDown = useModalFocusTrap(operationDialogRef, open, closeOperation,
    reconcileImportedInvoices ? invoiceReconciliationHeadingRef : operationCloseRef);
  const editorSession = useRef<{ source: MoneyOperationSource; initialData?: MoneyOperation | null } | null>(null);
  const activeMoneyAccounts = useMemo(
    () => (moneyAccounts ?? []).filter(canUseMoneyAccountForNewOperation),
    [moneyAccounts],
  );
  const sourceMoneyAccounts = useMemo(
    () => (moneyAccounts ?? []).filter(account => account.source === source
      && (canUseMoneyAccountForNewOperation(account) || account.id === initialData?.moneyAccountId)),
    [moneyAccounts, source, initialData?.moneyAccountId],
  );
  const existingMoneyAccount = initialData?.moneyAccountId
    ? moneyAccounts?.find(account => account.id === initialData.moneyAccountId)
    : undefined;
  const historicalReadOnly = Boolean(initialData && (!existingMoneyAccount || !canEditMoneyAccountHistory(existingMoneyAccount)));
  const matchingAccountAvailable = Boolean(existingMoneyAccount && canUseMoneyAccountForNewOperation(existingMoneyAccount));
  const invoiceCandidatesMatchContext = !initialData || (form.direction === initialData.direction
    && form.moneyAccountId === initialData.moneyAccountId);
  const appliedInvoiceLocked = Boolean(initialData && (isAppliedToInvoice(initialData) || initialData.isInvoiceLinkProtected));
  const financialFieldsLocked = appliedInvoiceLocked || Boolean(initialData && !matchingAccountAvailable);
  const hasImportedBankFacts = preserveBankFact || initialData?.hasImportedBankFacts === true;
  const bankFactFieldsLocked = financialFieldsLocked || hasImportedBankFacts;
  const isPlannedOperation = form.accountingType === 'Plan';
  const operationDateLabel = isPlannedOperation ? 'Плановая дата операции' : 'Дата движения денег';
  const recognitionDateLabel = form.direction === 'Transfer' ? 'Дата признания'
    : `Дата признания ${form.direction === 'Income' ? 'дохода' : 'расхода'}`;
  const operationCurrency = form.currency?.trim().toUpperCase() || null;
  const invoiceCurrencyConfirmed = operationCurrency === 'RUB';
  const invoiceMatchingLocked = financialFieldsLocked || !invoiceCurrencyConfirmed;
  const canDistribute = Boolean(initialData && initialData.id > 0 && initialData.source === 'Bank' && initialData.accountingType === 'Fact'
    && !initialData.linkedInvoiceId && !initialData.isAdvancePayment && !initialData.isInternalTransfer
    && (initialData.matchStatus == null || initialData.matchStatus === 'None' || initialData.matchStatus === 'ClarificationRequired')
    && (initialData.direction === 'Income' || initialData.direction === 'Expense') && !invoiceMatchingLocked);
  const hasDraftEdits = openedForm.current !== null && JSON.stringify(form) !== JSON.stringify(openedForm.current);
  const distributionActive = distribution !== null;
  useEffect(() => {
    setDistributionRefreshing(new Set());
    setDistributionRefreshErrors({});
    const requests = distributionRefreshes.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [open, initialData, distributionActive, source]);
  const distributionPreview = distribution?.map(row => {
    const text = row.amount.trim();
    const amount = Number(text.replace(',', '.'));
    const cents = /^\d+(?:[,.]\d{1,2})?$/.test(text) && amount > 0 ? exactMoneyCents(amount) : null;
    const outstanding = exactMoneyCents(row.candidate.outstandingAmount);
    const remainder = cents !== null && outstanding !== null ? outstanding - cents : null;
    return { amount, cents, outstanding, remainder, invalid: text !== '' && cents === null };
  }) ?? [];
  const distributedCents = distributionPreview.reduce((sum, row) => sum + (row.cents ?? 0n), 0n);
  const hasInvalidDistributionAmount = distributionPreview.some(row => row.invalid);
  const operationCents = exactMoneyCents(initialData?.amount ?? 0);
  const distributionRowsToReview = distribution?.filter(row => row.needsReview) ?? [];
  const canFillDistributionAmounts = !hasInvalidDistributionAmount && distributionRowsToReview.length === 0;
  const distributionValid = canDistribute && !hasDraftEdits && distribution != null && distribution.length >= 2
    && operationCents === distributedCents && distribution.every((row, index) => {
      const { remainder } = distributionPreview[index];
      return !row.needsReview && remainder !== null && remainder >= 0n;
    });
  const needsInvoicePreview = Boolean(initialData && form.linkedInvoiceId != null
    && form.linkedInvoiceId !== initialData.linkedInvoiceId && !selectedInvoiceCandidate);
  const requiresInvoiceSelection = reconcileImportedInvoices && !selectedInvoiceCandidate;
  const validInvoiceId = Number.isInteger(form.linkedInvoiceId) && (form.linkedInvoiceId ?? 0) > 0
    && (form.linkedInvoiceId ?? 0) <= 2147483647;
  const transferTargetAccounts = useMemo(
    () => activeMoneyAccounts.filter((account) => account.id !== form.moneyAccountId),
    [activeMoneyAccounts, form.moneyAccountId],
  );
  const modalCategoryOptions = useMemo(() => {
    const paymentKind = getPaymentKindForDirection(form.direction);
    return paymentKind
      ? (categoryOptions ?? []).filter((option) => option.paymentType === paymentKind)
      : [];
  }, [categoryOptions, form.direction]);

  useEffect(() => {
    if (!open) {
      editorSession.current = null;
      return;
    }
    if (open) {
      if (editorSession.current?.source === source && editorSession.current.initialData === initialData) return;
      editorSession.current = { source, initialData };
      const nextForm = mapMoneyOperationToForm(source, initialData, timeZoneId);
      openedForm.current = nextForm;
      operationDateDrafts.current = {};
      setShowRecognitionDate(Boolean(nextForm.recognitionDate));
      const defaultAccount = initialMoneyAccount(sourceMoneyAccounts, preferredMoneyAccountId);
      setForm(
        !initialData && defaultAccount
          ? {
              ...nextForm,
              moneyAccountId: defaultAccount.id,
              moneyAccountName: defaultAccount.name,
              accountName: defaultAccount.name,
              source: defaultAccount.source,
              currency: defaultAccount.currency ?? null,
            }
          : nextForm,
      );
      setError(null);
      setUnconfirmedReconciliation(null);
      setInvoiceCandidateSearch('');
      setAppliedInvoiceCandidateSearch('');
      setInvoiceCandidatesError(null);
      setInvoiceCandidates([]);
      setSelectedInvoiceCandidate(null);
      setDistribution(null);
      setDistributionConflict(false);
      setReloadingDistributionOperation(false);
      setInvoiceSelectionNeedsConfirmation(false);
      setInvoiceCandidatePageRequest(previous => previous.operation === initialData && previous.cursor === null && previous.previousCursors.length === 0
        ? previous : { operation: initialData ?? null, cursor: null, previousCursors: [] });
      setInvoiceCandidatePageShown(null);
    }
  }, [initialData, open, preferredMoneyAccountId, source, sourceMoneyAccounts, timeZoneId]);

  useEffect(() => {
    if (!open || !initialData?.id || initialData.id < 0 || invoiceCandidatePageRequest.operation !== initialData || !['Income', 'Expense'].includes(initialData.direction)
        || !invoiceCurrencyConfirmed || !invoiceCandidatesMatchContext || initialData.isInvoiceLinkProtected || isAppliedToInvoice(initialData) || !matchingAccountAvailable) {
      setInvoiceCandidates([]);
      setInvoiceCandidatesLoading(false);
      setInvoiceCandidatesError(null);
      setInvoiceCandidatePageShown(null);
      return;
    }

    let cancelled = false;
    const cancellation = new AbortController();
    setInvoiceCandidatesError(null);
    setInvoiceCandidatesLoading(true);
    apiService
      .getMoneyOperationInvoiceCandidatePage(initialData.id, appliedInvoiceCandidateSearch || undefined, invoiceCandidatePageRequest.cursor || undefined, cancellation.signal)
      .then((page) => {
        if (cancelled) return;
        const exactId = /^id:(\d+)$/.exec(appliedInvoiceCandidateSearch)?.[1];
        if (!page || !Array.isArray(page.items) || page.items.length > 10 || typeof page.hasMore !== 'boolean'
            || (page.search ?? null) !== (appliedInvoiceCandidateSearch || null)
            || (page.cursor ?? null) !== invoiceCandidatePageRequest.cursor
            || (page.hasMore && (!page.nextCursor || page.nextCursor === page.cursor))
            || (exactId && (page.hasMore || page.items.length > 1
              || page.items.some(candidate => candidate.invoiceId !== Number(exactId))))) {
          throw new Error('Unsupported invoice candidate page response');
        }
        setInvoiceCandidates(page.items);
        setInvoiceCandidatePageShown({ ...invoiceCandidatePageRequest, hasMore: page.hasMore, nextCursor: page.nextCursor });
      })
      .catch(() => {
        if (!cancelled) {
          setInvoiceCandidatesError('Не удалось загрузить страницу счетов. Повторите переход или начните поиск сначала.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInvoiceCandidatesLoading(false);
        }
      });

    return () => {
      cancelled = true;
      cancellation.abort();
    };
  }, [appliedInvoiceCandidateSearch, invoiceCandidatePageRequest, invoiceCandidateSearchVersion, initialData, invoiceCandidatesMatchContext, invoiceCurrencyConfirmed, matchingAccountAvailable, open, source]);

  if (!open) return null;

  const searchInvoiceCandidates = (term = invoiceCandidateSearch) => {
    setInvoiceCandidates([]);
    setInvoiceCandidatePageShown(null);
    setInvoiceCandidatePageRequest({ operation: initialData ?? null, cursor: null, previousCursors: [] });
    setAppliedInvoiceCandidateSearch(term.trim());
    setInvoiceCandidateSearchVersion(version => version + 1);
  };

  const refreshDistributionInvoice = async (row: InvoiceDistributionRow) => {
    if (!initialData || !row.needsReview) return;
    const { invoiceId } = row.candidate;
    const requests = distributionRefreshes.current;
    if (requests.has(invoiceId)) return;
    const request = new AbortController();
    requests.set(invoiceId, request);
    setDistributionRefreshing(new Set(requests.keys()));
    setDistributionRefreshErrors(previous => ({ ...previous, [invoiceId]: '' }));
    try {
      const search = `id:${invoiceId}`;
      const page = await apiService.getMoneyOperationInvoiceCandidatePage(initialData.id, search, undefined, request.signal);
      if (request.signal.aborted) return;
      if (page?.search !== search || page.cursor != null || page.hasMore !== false || !Array.isArray(page.items)
        || page.items.length > 1 || (page.items.length === 1 && page.items[0].invoiceId !== invoiceId)) {
        throw new Error('Unsupported invoice candidate page response');
      }
      const candidate = page.items[0];
      if (!candidate || !Number.isFinite(candidate.outstandingAmount) || candidate.outstandingAmount <= 0
        || exactMoneyCents(candidate.outstandingAmount) === null) {
        if (!candidate) setInvoiceCandidates(items => items.filter(item => item.invoiceId !== invoiceId));
        setDistributionRefreshErrors(previous => ({ ...previous, [invoiceId]: 'Счёт больше недоступен для сверки. Уберите его и выберите другой.' }));
        return;
      }
      setInvoiceCandidates(items => items.map(item => item.invoiceId === invoiceId
        ? { ...candidate, matchReason: item.matchReason, score: item.score } : item));
      setDistribution(rows => rows?.map(item => item.needsReview && item.candidate === row.candidate
        ? { ...item, candidate, needsReview: false, previousOutstanding: item.candidate.outstandingAmount } : item) ?? null);
    } catch {
      if (!request.signal.aborted)
        setDistributionRefreshErrors(previous => ({ ...previous, [invoiceId]: 'Не удалось обновить остаток. Повторите попытку.' }));
    } finally {
      if (requests.get(invoiceId) === request) {
        requests.delete(invoiceId);
        setDistributionRefreshing(new Set(requests.keys()));
      }
    }
  };

  const setField = <K extends keyof MoneyOperation>(key: K, value: MoneyOperation[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  const handleAccountingTypeChange = (accountingType: MoneyOperationAccountingType) => {
    if (accountingType === form.accountingType) return;
    operationDateDrafts.current[form.accountingType] = form.date;
    const date = operationDateDrafts.current[accountingType] ?? '';
    setForm((previous) => ({ ...previous, accountingType, date }));
    setError(null);
  };
  const setAmount = (amount: number) => {
    setForm((prev) => ({
      ...prev,
      amount,
      vatAmount: calculateVatAmount(amount, prev.vatRate),
    }));
  };
  const setVatRate = (vatRate: number | null) => {
    setForm((prev) => ({
      ...prev,
      vatRate,
      vatAmount: calculateVatAmount(prev.amount, vatRate),
    }));
  };

  const handleDirectionChange = (direction: MoneyOperationDirection) => {
    if (direction !== form.direction) setSelectedInvoiceCandidate(null);
    setForm((prev) => {
      const selectedCategory = findCategoryOption(categoryOptions, direction, prev.categoryName);
      const resetInvoiceSelection = direction === 'Transfer'
        || (direction !== prev.direction && prev.linkedInvoiceId !== initialData?.linkedInvoiceId);
      return {
        ...prev,
        direction,
        incomeTypeId: direction === 'Transfer' ? null : selectedCategory?.id ?? null,
        categoryName: direction === 'Transfer' ? '' : prev.categoryName,
        linkedInvoiceId: resetInvoiceSelection ? null : prev.linkedInvoiceId,
        paidInvoiceNumber: resetInvoiceSelection ? '' : prev.paidInvoiceNumber,
        paidAccountName: resetInvoiceSelection ? '' : prev.paidAccountName,
        paidAmount: resetInvoiceSelection ? 0 : prev.paidAmount,
        matchStatus: resetInvoiceSelection && prev.matchStatus === 'Matched' ? 'None' : prev.matchStatus,
        matchComment: resetInvoiceSelection ? '' : prev.matchComment,
      };
    });
  };

  const applyAccountableAdvancePreset = () => {
    setSelectedInvoiceCandidate(null);
    setForm((prev) => {
      const selectedCategory = findCategoryOption(categoryOptions, 'Expense', ACCOUNTABLE_ADVANCE_CATEGORY);

      return {
        ...prev,
        direction: 'Expense',
        isAdvancePayment: true,
        incomeTypeId: selectedCategory?.id ?? null,
        categoryName: ACCOUNTABLE_ADVANCE_CATEGORY,
        purpose: prev.purpose?.trim() ? prev.purpose : ACCOUNTABLE_ADVANCE_PURPOSE,
        linkedInvoiceId: null,
        paidInvoiceNumber: '',
        paidAccountName: '',
        paidAmount: 0,
        matchStatus: prev.matchStatus === 'Matched' ? 'None' : prev.matchStatus,
      };
    });
  };

  const handleCategoryChange = (value: string) => {
    setForm((prev) => {
      const selectedCategory = findCategoryOption(categoryOptions, prev.direction, value);
      return {
        ...prev,
        categoryName: value,
        incomeTypeId: selectedCategory?.id ?? null,
      };
    });
  };

  const handleMoneyAccountChange = (value: string) => {
    const accountId = Number(value);
    const account = sourceMoneyAccounts.find((item) => item.id === accountId);
    if ((account?.id ?? null) !== form.moneyAccountId) setSelectedInvoiceCandidate(null);
    setForm((prev) => {
      const resetInvoiceSelection = (account?.id ?? null) !== prev.moneyAccountId
        && prev.linkedInvoiceId !== initialData?.linkedInvoiceId;
      return {
        ...prev,
        moneyAccountId: account?.id ?? null,
        moneyAccountName: account?.name ?? null,
        accountName: account?.name ?? '',
        source: account?.source ?? source,
        currency: account?.id === prev.moneyAccountId ? prev.currency : account?.currency ?? null,
        transferTargetMoneyAccountId:
          prev.transferTargetMoneyAccountId === account?.id ? null : prev.transferTargetMoneyAccountId,
        linkedInvoiceId: resetInvoiceSelection ? null : prev.linkedInvoiceId,
        paidInvoiceNumber: resetInvoiceSelection ? '' : prev.paidInvoiceNumber,
        paidAccountName: resetInvoiceSelection ? '' : prev.paidAccountName,
        paidAmount: resetInvoiceSelection ? 0 : prev.paidAmount,
        matchStatus: resetInvoiceSelection && prev.matchStatus === 'Matched' ? 'None' : prev.matchStatus,
        matchComment: resetInvoiceSelection ? '' : prev.matchComment,
      };
    });
  };

  const draftCannotBeSaved = distributionActive ? !distributionValid
    : requiresInvoiceSelection || needsInvoicePreview || Boolean(selectedInvoiceCandidate && invoiceSelectionNeedsConfirmation);
  const submitDisabled = isSaving || reloadingDistributionOperation
    || (!distributionConflict && (historicalReadOnly || (!unconfirmedReconciliation && draftCannotBeSaved)));

  const handleSubmit = async () => {
    if (isSaving || distributionOperationRead.current) return;
    if (distributionConflict) {
      const request = new AbortController();
      distributionOperationRead.current = request;
      const timeout = window.setTimeout(() => request.abort(), 8000);
      setReloadingDistributionOperation(true);
      setError(null);
      try {
        await onReloadDistributionOperation(request.signal);
      } catch (err) {
        if (distributionOperationRead.current === request) {
          setError(request.signal.aborted ? 'Не удалось обновить операцию. Повторите попытку.'
            : extractDisplayErrorMessage(err, 'Не удалось обновить операцию. Повторите попытку.'));
        }
      } finally {
        window.clearTimeout(timeout);
        if (distributionOperationRead.current === request) {
          distributionOperationRead.current = null;
          setReloadingDistributionOperation(false);
        }
      }
      return;
    }
    if (unconfirmedReconciliation) {
      setError(null);
      try {
        await onSave(form, unconfirmedReconciliation);
      } catch (err) {
        setError(extractDisplayErrorMessage(err, 'Не удалось проверить результат сверки.'));
      }
      return;
    }
    if (distribution !== null) {
      if (!distributionValid) return;
      setError(null);
      try {
        await onSave({ ...form, invoiceDistribution: distribution.map((row, index) => ({
          invoiceId: row.candidate.invoiceId,
          amount: distributionPreview[index].amount,
          expectedOutstanding: row.candidate.outstandingAmount,
        })) });
      } catch (err) {
        if (err instanceof UnconfirmedInvoiceReconciliation) setUnconfirmedReconciliation(err);
        if (isHttpErrorStatus(err, 409)) setDistributionConflict(true);
        if (isHttpErrorStatus(err, 412)) {
          setDistributionRefreshErrors({});
          setDistribution(rows => rows?.map(row => ({ ...row, needsReview: true })) ?? null);
        }
        setError(extractDisplayErrorMessage(err, 'Не удалось распределить операцию.'));
      }
      return;
    }
    if (requiresInvoiceSelection || needsInvoicePreview || selectedInvoiceCandidate && invoiceSelectionNeedsConfirmation) return;
    setError(null);
    if (historicalReadOnly) {
      setError('Историческая операция доступна только для просмотра. Её счёт и принадлежность сохраняются.');
      return;
    }
    if (form.direction === 'Transfer' && isPlannedOperation) {
      setError('Перевод между счетами можно сохранить только как факт.');
      return;
    }
    if (!form.date) {
      setError(isPlannedOperation ? 'Укажите плановую дату операции.' : 'Укажите дату движения денег.');
      return;
    }
    if (!Number.isFinite(form.amount) || form.amount <= 0) {
      setError('Сумма денежной операции должна быть больше нуля.');
      return;
    }

    if (!sourceMoneyAccounts.some(account => account.id === form.moneyAccountId)) {
      setError('Выберите денежный счёт своей компании.');
      return;
    }

    if (form.direction === 'Transfer') {
      if (!form.moneyAccountId || !transferTargetAccounts.some(account => account.id === form.transferTargetMoneyAccountId)) {
        setError('Выберите счёт списания и счёт зачисления для перевода.');
        return;
      }

      if (form.moneyAccountId === form.transferTargetMoneyAccountId) {
        setError('Для перевода выберите два разных денежных счёта.');
        return;
      }
    }

    try {
      await onSave({
        ...form,
        expectedInvoiceOutstanding: selectedInvoiceCandidate && form.linkedInvoiceId === selectedInvoiceCandidate.invoiceId
          ? selectedInvoiceCandidate.outstandingAmount
          : undefined,
        date: fromInputToApiDate(form.date) ?? form.date,
        recognitionDate: fromInputToApiDate(form.recognitionDate) ?? '',
      });
    } catch (err) {
      if (err instanceof UnconfirmedInvoiceReconciliation) setUnconfirmedReconciliation(err);
      if (isHttpErrorStatus(err, 412)) {
        setInvoiceSelectionNeedsConfirmation(true);
        if (selectedInvoiceCandidate) {
          const query = `id:${selectedInvoiceCandidate.invoiceId}`;
          setInvoiceCandidateSearch(query);
          searchInvoiceCandidates(query);
        } else {
          searchInvoiceCandidates(appliedInvoiceCandidateSearch);
        }
      }
      const message = extractDisplayErrorMessage(err, 'Не удалось сохранить операцию.');
      setError(message);
    }
  };

  const handleSelectInvoiceCandidate = (candidate: MoneyOperationInvoiceCandidate) => {
    if (distribution !== null) {
      const selected = distribution.find(row => row.candidate.invoiceId === candidate.invoiceId);
      if (selected) {
        if (selected.needsReview) void refreshDistributionInvoice(selected);
        return;
      }
      setDistribution(rows => {
        if (!rows || rows.length >= MAX_INVOICES_PER_DISTRIBUTION
          || rows.some(row => row.candidate.invoiceId === candidate.invoiceId)) return rows;
        return [...rows, { candidate, amount: '' }];
      });
      return;
    }
    setSelectedInvoiceCandidate(candidate);
    if (invoiceSelectionNeedsConfirmation) setError(null);
    setInvoiceSelectionNeedsConfirmation(false);
    setForm((prev) => ({
      ...prev,
      linkedInvoiceId: candidate.invoiceId,
      paidInvoiceNumber: candidate.invoiceNumber,
      paidAccountName: candidate.invoiceNumber,
      matchStatus: 'Matched',
      matchComment: prev.matchComment || `Выбрано из кандидатов сверки: счёт ${candidate.invoiceNumber}.`,
    }));
  };

  const title = reconcileImportedInvoices ? 'Сверка операции из выписки' : initialData
    ? `Редактировать операцию по ${SOURCE_MODAL_LABELS[source]}`
    : `Добавить операцию по ${SOURCE_MODAL_LABELS[source]}`;
  const isAccountableAdvance = form.direction === 'Expense' && form.isAdvancePayment;
  const counterpartyLabel =
    form.direction === 'Income'
      ? 'Покупатель'
      : form.direction === 'Transfer'
        ? 'Получатель'
        : isAccountableAdvance
          ? 'Подотчётное лицо'
          : 'Поставщик';
  const counterpartyPlaceholder = isAccountableAdvance ? 'Сотрудник или получатель' : 'Контрагент';

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div ref={operationDialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={handleOperationKeyDown}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 p-3">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">{title}</h2>
            <p className="text-sm text-slate-500">{reconcileImportedInvoices
              ? 'Выберите счёт и проверьте сумму перед подтверждением.'
              : 'Заполните основные параметры операции.'}</p>
          </div>
          <button
            type="button"
            onClick={closeOperation}
            disabled={reconciliationSaving}
            ref={operationCloseRef}
            className="text-slate-400 hover:text-slate-600"
            aria-label="Закрыть форму денежной операции">
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
        <fieldset disabled={historicalReadOnly || reconciliationSaving || distributionConflict || unconfirmedReconciliation !== null} className="m-0 min-w-0 space-y-3 border-0 p-3">
          {hasImportedBankFacts && <p className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-blue-800">
            Сумма, дата, направление и денежный счёт взяты из выписки. Дату признания можно указать отдельно.
          </p>}
          {historicalReadOnly && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Историческая операция доступна только для просмотра. Её счёт и принадлежность сохраняются.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2">
              <span className="text-sm text-slate-500">Операция</span>
              <SystemSelect aria-label="Количество денежных операций" disabled={preserveBankFact}
                className="border-none bg-transparent text-sm font-medium text-slate-700 focus:outline-none">
                <option>1 операция</option>
                <option>2 операции</option>
              </SystemSelect>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2">
              <span className="text-sm text-slate-500">Учёт</span>
              <SystemSelect
                value={form.accountingType}
                aria-label="Тип учёта денежной операции"
                disabled={bankFactFieldsLocked}
                onChange={(event) => handleAccountingTypeChange(event.target.value as MoneyOperationAccountingType)}
                className="border-none bg-transparent text-sm font-medium text-slate-700 focus:outline-none">
                <option value="Fact">Факт</option>
                <option value="Plan">План</option>
              </SystemSelect>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-sm font-medium text-slate-700">
            {(['Income', 'Expense', 'Transfer'] as MoneyOperationDirection[]).map((direction) => (
              <label key={direction} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="direction"
                  disabled={bankFactFieldsLocked}
                  checked={form.direction === direction}
                  onChange={() => handleDirectionChange(direction)}
                />
                {direction === 'Income' ? 'Приход' : direction === 'Expense' ? 'Расход' : 'Между счетами'}
              </label>
            ))}
          </div>

          {form.direction !== 'Transfer' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="money-accountable-advance-preset"
                disabled={financialFieldsLocked || (preserveBankFact && form.direction !== 'Expense')}
                aria-pressed={isAccountableAdvance}
                onClick={applyAccountableAdvancePreset}
                className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
                  isAccountableAdvance
                    ? 'border-amber-300 bg-amber-100 text-amber-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}>
                Выдача под отчёт
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              {SOURCE_ACCOUNT_FILTER_LABELS[source]}
                <SystemSelect
                  aria-label={SOURCE_ACCOUNT_FILTER_LABELS[source]}
                  value={form.moneyAccountId ?? ''}
                  disabled={bankFactFieldsLocked || sourceMoneyAccounts.length === 0}
                  onChange={(event) => handleMoneyAccountChange(event.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none">
                  <option value="">Выберите денежный счёт</option>
                  {sourceMoneyAccounts.map((account) => (
                    <option key={account.id} value={account.id} disabled={!canUseMoneyAccountForNewOperation(account)}>
                      {moneyAccountLabel(account)}
                    </option>
                  ))}
                </SystemSelect>
              {sourceMoneyAccounts.length === 0 && (
                <span className="text-xs text-amber-700">Нет доступных действующих счетов собственной компании. Обратитесь к администратору.</span>
              )}
            </label>
            {form.direction === 'Transfer' && (
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                Куда перевести
                <SystemSelect
                  value={form.transferTargetMoneyAccountId ?? ''}
                  onChange={(event) =>
                    setField('transferTargetMoneyAccountId', event.target.value ? Number(event.target.value) : null)
                  }
                  className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none">
                  <option value="">Выберите счёт зачисления</option>
                  {transferTargetAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {moneyAccountLabel(account)}
                    </option>
                  ))}
                </SystemSelect>
              </label>
            )}
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              {counterpartyLabel}
              <input
                data-testid="money-operation-counterparty"
                value={form.counterpartyName ?? ''}
                onChange={(event) => setField('counterpartyName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder={counterpartyPlaceholder}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Ответственный
              <SystemSelect
                value={form.responsibleUserId ?? ''}
                onChange={(event) => {
                  const nextId = event.target.value ? Number(event.target.value) : null;
                  const selected = (responsibles ?? []).find((item) => item.id === nextId);
                  setField('responsibleUserId', nextId);
                  setField('responsibleName', selected?.fullName ?? null);
                }}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none">
                <option value="">Без ответственного</option>
                {(responsibles ?? []).map((responsible) => (
                  <option key={responsible.id} value={responsible.id}>
                    {responsible.fullName}
                  </option>
                ))}
              </SystemSelect>
            </label>
            {form.direction !== 'Transfer' && (
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                {form.direction === 'Income' ? 'Статья прихода' : 'Статья расхода'}
                <input
                  value={form.categoryName ?? ''}
                  onChange={(event) => handleCategoryChange(event.target.value)}
                  list={`money-operation-category-options-${source}`}
                  className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                  placeholder="Статья"
                />
                <datalist id={`money-operation-category-options-${source}`}>
                  {modalCategoryOptions.map((option) => (
                    <option key={`${option.paymentType}-${option.id}`} value={option.name} />
                  ))}
                </datalist>
              </label>
            )}
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Номер ПП
              <input
                value={form.paymentOrderNumber ?? ''}
                disabled={preserveBankFact}
                onChange={(event) => setField('paymentOrderNumber', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder="Например 873864"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Сумма, {operationCurrency ?? 'валюта не указана'}
              <input
                type="number"
                value={form.amount}
                onChange={(event) => setAmount(Number(event.target.value))}
                disabled={bankFactFieldsLocked}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              НДС, %
              <SystemSelect
                value={form.vatRate ?? ''}
                onChange={(event) => setVatRate(event.target.value === '' ? null : Number(event.target.value))}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none">
                <option value="">Без НДС</option>
                <option value="0">0%</option>
                <option value="5">5%</option>
                <option value="7">7%</option>
                <option value="10">10%</option>
                <option value="20">20%</option>
              </SystemSelect>
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Сумма НДС
              <input
                type="number"
                value={form.vatAmount ?? ''}
                readOnly
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              {operationDateLabel}
              <SystemDateInput
                type="date"
                aria-label={operationDateLabel}
                aria-describedby={`${dateHelpId}-operation`}
                value={form.date}
                disabled={bankFactFieldsLocked}
                onChange={(event) => setField('date', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              />
              <span id={`${dateHelpId}-operation`} className="text-xs text-slate-500">{hasImportedBankFacts
                ? 'Фактическая дата из банковской выписки.'
                : isPlannedOperation ? 'Когда ожидается поступление или списание.' : 'Когда деньги поступили или были списаны.'}</span>
            </label>
            {showRecognitionDate ? (
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                {recognitionDateLabel}
                <SystemDateInput
                  type="date"
                  autoFocus={!initialData?.recognitionDate}
                  value={form.recognitionDate ?? ''}
                  onChange={(event) => setField('recognitionDate', event.target.value)}
                  aria-label={recognitionDateLabel}
                  aria-describedby={dateHelpId}
                  className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                />
                <span id={dateHelpId} className="text-xs text-slate-500">Необязательно. Укажите, к какому дню относится операция в учёте.</span>
              </label>
            ) : (
              <button type="button" onClick={() => setShowRecognitionDate(true)}
                className="self-start justify-self-start text-left text-sm font-medium text-blue-700 underline">
                Указать дату признания
              </button>
            )}
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <SystemCheckbox
                type="checkbox"
                data-testid="money-advance-checkbox"
                checked={form.isAdvancePayment}
                onChange={(event) => setField('isAdvancePayment', event.target.checked)}
              />
              {form.direction === 'Expense' ? 'Выдача под отчёт / аванс' : 'Авансовый платёж'}
            </label>
          </div>

          <label className="flex flex-col gap-1 text-sm text-slate-600">
            Назначение
            <textarea
              value={form.purpose ?? ''}
              onChange={(event) => setField('purpose', event.target.value)}
              className="min-h-[90px] rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              placeholder="Назначение платежа"
            />
          </label>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Оплаченные счета
              <input
                value={form.paidInvoiceNumber ?? ''}
                onChange={(event) => setField('paidInvoiceNumber', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder="Номер счёта"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              На сумму
              <input
                type="number"
                value={form.paidAmount ?? 0}
                onChange={(event) => setField('paidAmount', Number(event.target.value))}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              />
            </label>
            {(form.direction === 'Income' || form.direction === 'Expense') && (
              <div className="md:col-span-2 rounded-xl border border-blue-100 bg-blue-50/60 p-4">
                <h3 ref={invoiceReconciliationHeadingRef} tabIndex={-1}
                  className="mb-3 flex items-center gap-2 text-sm font-semibold text-blue-900">
                  <Link2 className="h-4 w-4" aria-hidden="true" />
                  {form.direction === 'Expense' ? 'Сверка с расходным счётом' : 'Сверка с доходным счётом'}
                </h3>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-[180px_1fr_180px]">
                  <label className="flex flex-col gap-1 text-sm text-slate-600">
                    ID счёта
                    <input
                      type="number"
                      min={1}
                      value={form.linkedInvoiceId ?? ''}
                      onChange={(event) => {
                        const invoiceId = event.target.value === '' ? null : Number(event.target.value);
                        setSelectedInvoiceCandidate(null);
                        setForm(prev => ({ ...prev, linkedInvoiceId: invoiceId,
                          matchStatus: invoiceId && !initialData ? 'Matched' : prev.matchStatus === 'Matched' ? 'None' : prev.matchStatus }));
                      }}
                      disabled={distributionActive || invoiceMatchingLocked || Boolean(initialData && !invoiceCandidatesMatchContext)}
                      className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                      placeholder="Например 33"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-slate-600">
                    Комментарий сверки
                    <input
                      value={form.matchComment ?? ''}
                      onChange={(event) => setField('matchComment', event.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                      placeholder="Что уточнить или почему привязали"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-slate-600">
                    Статус
                    <SystemSelect
                      value={form.matchStatus ?? (form.linkedInvoiceId ? 'Matched' : 'None')}
                      onChange={(event) => {
                        const value = event.target.value as MoneyOperation['matchStatus'];
                        setField('matchStatus', value);
                        if (value !== 'Matched') {
                          setSelectedInvoiceCandidate(null);
                          setField('linkedInvoiceId', null);
                        }
                      }}
                      disabled={distributionActive || financialFieldsLocked}
                      className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none">
                      <option value="None">Не сверено</option>
                      <option value="ClarificationRequired">Уточнить</option>
                      <option value="Matched" disabled={!form.linkedInvoiceId || !invoiceCurrencyConfirmed || needsInvoicePreview}>
                        Сверено
                      </option>
                      <option value="Ignored">Не учитывать</option>
                    </SystemSelect>
                  </label>
                </div>
                {canDistribute && (
                  <button type="button" disabled={isSaving || (!distributionActive && hasDraftEdits)}
                    onClick={() => { setDistribution(distributionActive ? null : []); setError(null); }}
                    className="mt-3 rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm text-blue-900 disabled:opacity-50">
                    {distributionActive ? 'Вернуться к сверке с одним счётом' : 'Распределить по нескольким счетам'}
                  </button>
                )}
                {canDistribute && hasDraftEdits && (
                  <p role="status" className="mt-2 text-xs text-slate-700">Сначала сохраните изменения операции, затем откройте её для распределения.</p>
                )}
                {distribution && (
                  <section aria-label="Распределение по счетам" className="mt-3 space-y-2 rounded-lg border border-blue-100 bg-white p-3 text-sm">
                    <p>Выберите от 2 до {MAX_INVOICES_PER_DISTRIBUTION} счетов и укажите сумму для каждого.</p>
                    <p className="text-slate-700">Сумма операции <strong className="tabular-nums">{formatMoney(form.amount)} ₽</strong></p>
                    {distributionRowsToReview.length > 1 && (
                      <button type="button" disabled={distributionRefreshing.size > 0}
                        onClick={() => { void Promise.all(distributionRowsToReview.map(refreshDistributionInvoice)); }}
                        className="rounded-lg border border-blue-200 px-3 py-2 text-blue-800 disabled:opacity-60">
                        Обновить остатки выбранных счетов
                      </button>
                    )}
                    {distribution.map((row, index) => {
                      const preview = distributionPreview[index];
                      const invoiceId = row.candidate.invoiceId;
                      const invoiceName = distribution.some(item => item.candidate.invoiceId !== invoiceId
                        && item.candidate.invoiceNumber === row.candidate.invoiceNumber)
                        ? `${row.candidate.invoiceNumber} · ID ${invoiceId}` : row.candidate.invoiceNumber;
                      const available = operationCents === null ? 0n : operationCents - (distributedCents - (preview.cents ?? 0n));
                      const fillCents = preview.outstanding === null || available < preview.outstanding ? available : preview.outstanding;
                      const fillAmount = Number(fillCents) / 100;
                      const canFill = canFillDistributionAmounts && preview.outstanding !== null && fillCents > 0n
                        && fillCents !== preview.cents && exactMoneyCents(fillAmount) === fillCents;
                      const aboveOutstanding = preview.remainder !== null && preview.remainder < 0n;
                      const descriptionId = `${dateHelpId}-distribution-${invoiceId}`;
                      let feedback = null;
                      if (row.needsReview) {
                        feedback = <div className="space-y-1">
                          <button type="button" onClick={() => void refreshDistributionInvoice(row)}
                            aria-label={`Обновить остаток счёта ${invoiceName}`}
                            disabled={distributionRefreshing.has(invoiceId)}
                            className="rounded-lg border border-blue-200 px-2 py-1 text-blue-800 disabled:opacity-60">
                            {distributionRefreshing.has(invoiceId) ? 'Обновляем…' : 'Обновить остаток'}
                          </button>
                          {distributionRefreshErrors[invoiceId] && <p role="status" className="text-amber-800">{distributionRefreshErrors[invoiceId]}</p>}
                        </div>;
                      } else if (preview.invalid) {
                        feedback = <p className="text-red-700">Введите сумму больше нуля с точностью до копейки.</p>;
                      } else if (aboveOutstanding) {
                        feedback = <p className="text-red-700">Сумма выше остатка счёта.</p>;
                      } else if (preview.remainder !== null) {
                        feedback = <p className="font-medium text-slate-800">
                          {preview.remainder === 0n ? 'Счёт будет полностью оплачен'
                            : `Останется к оплате ${formatMoney(Number(preview.remainder) / 100)} ₽`}
                        </p>;
                      }
                      return (
                        <div key={row.candidate.invoiceId} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-2">
                          <label className="flex flex-col gap-1">
                            Сумма для счёта {invoiceName}
                            <input inputMode="decimal" value={row.amount} maxLength={22}
                              aria-invalid={preview.invalid || aboveOutstanding}
                              aria-describedby={descriptionId}
                              onChange={event => setDistribution(rows => rows?.map((item, i) => i === index
                                ? { ...item, amount: event.target.value } : item) ?? null)}
                              className="w-36 rounded-lg border border-slate-200 px-3 py-2" />
                          </label>
                          <div id={descriptionId} className="space-y-1 text-slate-600">
                            <p>
                              {row.candidate.clientName || row.candidate.counterpartyName || 'Контрагент не указан'}
                              {row.candidate.invoiceDate && ` · Счёт от ${formatDate(row.candidate.invoiceDate)}`}
                            </p>
                            <p>{row.needsReview ? 'Прежний остаток' : 'Остаток по счёту'} {formatMoney(row.candidate.outstandingAmount)} ₽</p>
                            {!row.needsReview && row.previousOutstanding !== undefined
                              && row.previousOutstanding !== row.candidate.outstandingAmount && (
                              <p role="status">До обновления {formatMoney(row.previousOutstanding)} ₽</p>
                            )}
                            {feedback}
                          </div>
                          <button type="button" aria-label={`Заполнить сумму для счёта ${invoiceName}`}
                            disabled={!canFill}
                            onClick={() => setDistribution(rows => rows?.map(item => item.candidate.invoiceId === invoiceId
                              ? { ...item, amount: fillAmount.toFixed(2).replace('.', ',') } : item) ?? null)}
                            className="rounded-lg border border-blue-200 px-3 py-2 text-blue-800 disabled:opacity-60">
                            Заполнить сумму
                          </button>
                          <button type="button" aria-label={`Убрать счёт ${invoiceName}`}
                            disabled={distributionRefreshing.has(invoiceId)}
                            onClick={() => setDistribution(rows => rows?.filter(item => item.candidate.invoiceId !== row.candidate.invoiceId) ?? null)}
                            className="rounded-lg border border-slate-200 px-3 py-2 disabled:opacity-60">Убрать</button>
                        </div>
                      );
                    })}
                    {hasInvalidDistributionAmount ? (
                      <p role="status" className="font-medium text-red-700">Исправьте суммы, чтобы увидеть итог распределения.</p>
                    ) : operationCents !== null && (
                      <p role="status" className="font-medium">
                        {distributedCents > operationCents ? 'Сверх суммы операции' : 'Осталось распределить'}
                        {' '}{formatMoney(Number(distributedCents > operationCents
                          ? distributedCents - operationCents : operationCents - distributedCents) / 100)} ₽
                      </p>
                    )}
                  </section>
                )}
                {needsInvoicePreview && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-blue-800">
                    <button type="button" disabled={invoiceMatchingLocked || invoiceCandidatesLoading || !validInvoiceId}
                      onClick={() => {
                        const query = `id:${form.linkedInvoiceId}`;
                        setInvoiceCandidateSearch(query);
                        searchInvoiceCandidates(query);
                      }}
                      className="rounded-lg border border-blue-200 bg-white px-3 py-2 disabled:opacity-50">
                      Найти по ID
                    </button>
                    <span>{validInvoiceId
                      ? 'Найдите счёт и выберите его в списке, чтобы проверить остаток перед сохранением.'
                      : 'Укажите положительный целый ID счёта.'}</span>
                  </div>
                )}
                {form.linkedInvoiceNumber && (
                  <p className="mt-2 text-xs text-blue-700">
                    Сейчас привязано: счёт {form.linkedInvoiceNumber}
                    {form.linkedInvoiceDate ? ` от ${formatDate(form.linkedInvoiceDate)}` : ''}
                  </p>
                )}
                {appliedInvoiceLocked && (
                  <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {initialData?.isInvoiceLinkProtected
                      ? 'Связь с документом сохранена. Его реквизиты недоступны; можно изменить описание или категорию своей операции.'
                      : 'Операция уже зачтена в счёте. Чтобы изменить сумму или связь со счётом, нужна отдельная операция сторно.'}
                  </p>
                )}
                {initialData && !initialData.isInvoiceLinkProtected && isAppliedToInvoice(initialData) && initialData.linkedInvoiceId && (
                  <InvoiceAllocationHistory key={`${initialData.id}:${initialData.linkedInvoiceId}`} operationId={initialData.id}
                    invoiceId={initialData.linkedInvoiceId} timeZoneId={timeZoneId}
                    reverseAllowed={Boolean(initialData.updatedAt)}
                    reversalDisabled={isSaving || historicalReadOnly || hasDraftEdits}
                    onReverse={async (reason, requestId) => {
                      if (!initialData.updatedAt) return;
                      setReversalSaving(true);
                      try {
                        await onSave({ ...form, invoiceReversal: { reason, requestId, expectedUpdatedAt: initialData.updatedAt } });
                      } finally {
                        setReversalSaving(false);
                      }
                    }} />
                )}
                {initialData && initialData.source === 'Bank' && initialData.id > 0 && (
                  <InvoiceReversalHistory key={initialData.id} operationId={initialData.id} timeZoneId={timeZoneId} />
                )}
                {!invoiceCurrencyConfirmed && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Для новой сверки с рублёвым счётом нужна подтверждённая валюта RUB. Текущая валюта операции: {operationCurrency ?? 'не указана'}.
                </p>}
                <div className="mt-4 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-blue-900/70">
                      Подходящие счета
                    </p>
                    {invoiceCandidatesLoading && <span className="text-xs text-blue-700">Ищем кандидатов...</span>}
                  </div>
                  {Boolean(initialData?.id && initialData.id > 0) && (
                    <div role="search" aria-label="Поиск счетов для сверки" className="flex flex-wrap gap-2">
                      <input type="search" aria-label="Поиск счёта по номеру, договору или контрагенту"
                        placeholder="Номер счёта, договор или контрагент" maxLength={200}
                        value={invoiceCandidateSearch} disabled={invoiceMatchingLocked || !invoiceCandidatesMatchContext}
                        onChange={event => setInvoiceCandidateSearch(event.target.value)}
                        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); searchInvoiceCandidates(); } }}
                        className="min-w-0 flex-[1_1_16rem] rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm" />
                      <button type="button" disabled={invoiceMatchingLocked || !invoiceCandidatesMatchContext}
                        onClick={() => searchInvoiceCandidates()} className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm disabled:opacity-50">Найти счёт</button>
                      {appliedInvoiceCandidateSearch && <button type="button" disabled={invoiceMatchingLocked || !invoiceCandidatesMatchContext}
                        onClick={() => { setInvoiceCandidateSearch(''); searchInvoiceCandidates(''); }}
                        className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm disabled:opacity-50">Сбросить поиск счетов</button>}
                    </div>
                  )}
                  <p className="text-xs text-blue-700">На странице до 10 счетов. Используйте страницы или уточните поисковый запрос. Выберите счёт вручную.</p>
                  {!distributionActive && invoiceSelectionNeedsConfirmation && selectedInvoiceCandidate && (
                    <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <p>Счёт {selectedInvoiceCandidate.invoiceNumber}. Остаток при выборе {formatMoney(selectedInvoiceCandidate.outstandingAmount)} ₽.</p>
                      <p>Проверьте текущий остаток и выберите счёт заново.</p>
                    </div>
                  )}
                  {invoiceCandidatesError && <p role="alert" className="text-xs text-red-700">{invoiceCandidatesError}</p>}
                  {(invoiceCandidatePageShown || invoiceCandidatesError) && invoiceCandidatesMatchContext && (
                    <div role="group" aria-label="Страницы счетов для сверки" className="flex flex-wrap items-center gap-2 text-xs text-blue-800">
                      <span>Страница {invoiceCandidatePageShown ? invoiceCandidatePageShown.previousCursors.length + 1 : 1}</span>
                      <button type="button" disabled={invoiceCandidatesLoading || !invoiceCandidatePageShown?.previousCursors.length}
                        onClick={() => { if (!invoiceCandidatePageShown) return; const history = invoiceCandidatePageShown.previousCursors;
                          setInvoiceCandidatePageRequest({ operation: invoiceCandidatePageShown.operation, cursor: history[history.length - 1], previousCursors: history.slice(0, -1) }); }}
                        className="rounded-lg border border-blue-200 bg-white px-3 py-2 disabled:opacity-50">Назад к счетам</button>
                      <button type="button" disabled={invoiceCandidatesLoading || !invoiceCandidatePageShown?.hasMore}
                        onClick={() => { if (!invoiceCandidatePageShown?.nextCursor) return;
                          setInvoiceCandidatePageRequest({ operation: invoiceCandidatePageShown.operation, cursor: invoiceCandidatePageShown.nextCursor,
                            previousCursors: [...invoiceCandidatePageShown.previousCursors, invoiceCandidatePageShown.cursor] }); }}
                        className="rounded-lg border border-blue-200 bg-white px-3 py-2 disabled:opacity-50">Далее по счетам</button>
                      {(Boolean(invoiceCandidatePageShown?.previousCursors.length) || invoiceCandidatesError) && <button type="button"
                        disabled={invoiceCandidatesLoading} onClick={() => searchInvoiceCandidates(appliedInvoiceCandidateSearch)}
                        className="rounded-lg border border-blue-200 bg-white px-3 py-2 disabled:opacity-50">Сначала по счетам</button>}
                    </div>
                  )}
                  {!invoiceCandidatesMatchContext && (
                    <p className="text-xs text-blue-700">
                      После смены направления или денежного счёта сохраните операцию и откройте её снова для выбора подходящего счёта.
                    </p>
                  )}
                  {invoiceCurrencyConfirmed && invoiceCandidatesMatchContext && !invoiceCandidatesLoading && !invoiceCandidatesError && invoiceCandidates.length === 0 && (
                    <p className="rounded-lg border border-dashed border-blue-200 bg-white/70 px-3 py-2 text-xs text-blue-700">
                      {invoiceSelectionNeedsConfirmation && selectedInvoiceCandidate
                        && appliedInvoiceCandidateSearch === `id:${selectedInvoiceCandidate.invoiceId}`
                        ? 'Счёт больше недоступен для сверки. Сбросьте поиск и выберите другой.'
                        : `${appliedInvoiceCandidateSearch ? 'По запросу счета не найдены.' : 'Подходящих счетов не найдено.'} ${initialData ? 'Можно найти счёт по ID.' : 'Можно указать ID вручную.'}`}
                    </p>
                  )}
                  {invoiceCandidatesMatchContext && invoiceCandidates.map((candidate) => {
                    const distributionRow = distribution?.find(row => row.candidate.invoiceId === candidate.invoiceId);
                    const displayedCandidate = distributionRow?.candidate ?? candidate;
                    const isSelected = distributionActive ? Boolean(distributionRow && !distributionRow.needsReview)
                      : form.linkedInvoiceId === candidate.invoiceId && !needsInvoicePreview
                      && (!selectedInvoiceCandidate || !invoiceSelectionNeedsConfirmation
                        && selectedInvoiceCandidate.outstandingAmount === candidate.outstandingAmount);
                    const operationCents = Math.round(form.amount * 100);
                    const outstandingCents = Math.round(candidate.outstandingAmount * 100);
                    const remainingCents = outstandingCents - operationCents;
                    return (
                      <button
                        type="button"
                        key={`${candidate.invoiceId}-${candidate.paymentId}`}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectInvoiceCandidate(candidate)}
                        disabled={invoiceMatchingLocked || invoiceCandidatesLoading
                          || Boolean(distribution && (!canDistribute || distribution.length >= MAX_INVOICES_PER_DISTRIBUTION && !distributionRow))}
                        className={`w-full rounded-lg border bg-white px-3 py-2 text-left transition hover:border-blue-400 ${
                          isSelected ? 'border-blue-500 ring-2 ring-blue-100' : 'border-blue-100'
                        } disabled:cursor-not-allowed disabled:opacity-60`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            Счёт {displayedCandidate.invoiceNumber}
                            {displayedCandidate.invoiceDate ? ` от ${formatDate(displayedCandidate.invoiceDate)}` : ''}
                            {distributionActive && ` · ID ${candidate.invoiceId}`}
                          </span>
                          <span className="text-sm font-semibold text-blue-700">
                            Остаток {formatMoney(displayedCandidate.outstandingAmount)} ₽
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                          <span>{displayedCandidate.clientName || displayedCandidate.counterpartyName || 'Контрагент не указан'}</span>
                          {candidate.matchReason && <span>{candidate.matchReason}</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
                          <span>Сумма счёта {formatMoney(displayedCandidate.amount)} ₽</span>
                          <span>Уже оплачено {formatMoney(displayedCandidate.paidAmount)} ₽</span>
                          {!distributionActive && operationCents > 0 && (remainingCents >= 0 ? (
                            <span>Остаток после привязки {formatMoney(remainingCents / 100)} ₽</span>
                          ) : (
                            <span className="font-medium text-amber-800">
                              {form.direction === 'Income' && candidate.clientId
                                ? `Переплата ${formatMoney(-remainingCents / 100)} ₽`
                                : `Сумма операции выше остатка на ${formatMoney(-remainingCents / 100)} ₽`}
                            </span>
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Проект
              <input
                value={form.projectName ?? ''}
                onChange={(event) => setField('projectName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder="Без проекта"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Направление
              <input
                value={form.directionName ?? ''}
                onChange={(event) => setField('directionName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder="Без направления"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Точка продаж
              <input
                value={form.salesPointName ?? ''}
                onChange={(event) => setField('salesPointName', event.target.value)}
                className="rounded-lg border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                placeholder="Без точки продаж"
              />
            </label>
          </div>
        </fieldset>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-3">
          {error && <div role="alert" className="text-sm text-red-500">{error}</div>}
          {distributionConflict && <p className="text-sm text-slate-600">При обновлении черновик распределения будет сброшен.</p>}
          {!error && !distributionConflict && <span />}
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitDisabled}
            className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
            {unconfirmedReconciliation ? (isSaving ? 'Проверяем результат…' : 'Проверить результат сверки')
              : distributionConflict ? (reloadingDistributionOperation ? 'Обновляем операцию…' : 'Обновить операцию')
              : isSaving ? 'Сохранение...' : distributionActive ? 'Подтвердить распределение'
              : reconcileImportedInvoices ? 'Подтвердить сверку' : 'Сохранить'}
          </button>
          <button
            type="button"
            onClick={closeOperation}
            disabled={reconciliationSaving}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:border-slate-300">
            {unconfirmedReconciliation ? 'Закрыть' : 'Отменить'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export type MoneyJournalPosition = MoneyOperationsFilters & {
  view: 'total' | 'cashflow';
  showFilters: boolean;
  showAdvancedSearch: boolean;
};

export function MoneyOperations({
  source,
  onOpenInvoice,
  overviewPeriod,
  initialPosition,
  onBackToAccountingOverview,
}: {
  source: MoneyTab;
  onOpenInvoice?: (invoiceId: number, type?: 'Income' | 'Expense', position?: MoneyJournalPosition) => void;
  overviewPeriod?: AccountingMoneyPeriod;
  initialPosition?: MoneyJournalPosition;
  onBackToAccountingOverview?: () => void;
}) {
  const { user } = useAuth();
  const profileTimeZoneId = useUserTimeZone();
  const permissions = useRolePermissions(user?.role?.id);
  const canExportJournal = permissions.payments.canExport;
  const canCreateMoneyOperations = permissions.payments.canCreate;
  const canEditMoneyOperations = permissions.payments.canEdit;
  const canDeleteMoneyOperations = permissions.payments.canDelete;
  const canViewFullMoneyBalance = permissions.payments.canView && permissions.payments.viewScope === 'all';
  const canOpenLinkedAccounts = permissions.accounts?.canView === true;
  const canOpenLinkedClients = permissions.clients?.canView === true;
  const canViewAudit = permissions.audit?.canView === true;
  const { setActiveTab } = useTabNavigation();
  const toast = useToast();
  const { confirm } = useDialog();
  const [showFilters, setShowFilters] = useState(initialPosition?.showFilters ?? false);
  const [showAdvancedSearch, setShowAdvancedSearch] = useState(initialPosition?.showAdvancedSearch ?? false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [search, setSearch] = useState(initialPosition?.search ?? '');
  const [manualSearchTerm, setManualSearchTerm] = useState<string | null>(null);
  const [expenseSlice, setExpenseSlice] = useState(initialPosition ? initialPosition.expenseSlice : overviewPeriod?.expenseSlice);
  const [turnoverCurrency, setTurnoverCurrency] = useState(initialPosition ? initialPosition.turnoverCurrency : overviewPeriod?.turnoverCurrency);
  const turnoverFilterLabel = turnoverCurrency ? `Оборот без внутренних переводов · ${turnoverCurrency}` : null;
  const [directionFilter, setDirectionFilter] = useState<'all' | MoneyOperationDirection>(
    initialPosition ? initialPosition.direction ?? 'all' : expenseSlice ? 'Expense' : overviewPeriod?.direction ?? 'all',
  );
  const [accountingTypeFilter, setAccountingTypeFilter] = useState<'all' | MoneyOperationAccountingType>(
    initialPosition ? initialPosition.accountingType ?? 'all' : overviewPeriod ? 'Fact' : 'all',
  );
  const [totalSourceFilter, setTotalSourceFilter] = useState<'all' | MoneyOperationSource>(initialPosition?.source ?? 'all');
  const [moneyAccountId, setMoneyAccountId] = useState<number | ''>(
    (initialPosition ? initialPosition.moneyAccountId : overviewPeriod?.moneyAccountId) ?? '',
  );
  const [moneyAccounts, setMoneyAccounts] = useState<MoneyAccount[]>([]);
  const [responsibles, setResponsibles] = useState<ActResponsible[]>([]);
  const [accountName, setAccountName] = useState(initialPosition?.accountName ?? '');
  const [categoryName, setCategoryName] = useState(initialPosition?.categoryName ?? '');
  const [categoryDictionaryOptions, setCategoryDictionaryOptions] = useState<MoneyOperationCategoryOption[]>([]);
  const [balanceRead, setBalanceRead] = useState<{
    scope: string;
    data: { summaries: MoneyOperationAccountSummary[]; daily: MoneyOperationDailyBalance[] } | null;
  } | null>(null);
  const [balanceReconciliationResults, setBalanceReconciliationResults] = useState<MoneyBalanceReconciliationResult[]>([]);
  const [reconciliationLoadStatus, setReconciliationLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reconciliationReloadVersion, setReconciliationReloadVersion] = useState(0);
  const [balanceReconciliationRunning, setBalanceReconciliationRunning] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingOperation, setEditingOperation] = useState<MoneyOperation | null>(null);
  const [totalTab, setTotalTab] = useState<'total' | 'cashflow'>(initialPosition?.view ?? (overviewPeriod ? 'cashflow' : 'total'));
  const [confirmDelete, setConfirmDelete] = useState<MoneyOperation | null>(null);
  const [transferPair, setTransferPair] = useState<{
    operation: MoneyOperation;
    scope: BankStatementImportScope;
    batch?: BankStatementImportBatchDetail;
  } | null>(null);
  const [importReconciliationResult, setImportReconciliationResult] = useState<{
    operation: MoneyOperation;
    scope: BankStatementImportScope;
    showReversals: boolean;
  } | null>(null);
  const [pendingUnallocatedAdvanceOperation, setPendingUnallocatedAdvanceOperation] = useState<MoneyOperation | null>(null);
  const [selectedOperationIds, setSelectedOperationIds] = useState<number[]>([]);
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);
  const [page, setPage] = useState(initialPosition?.page ?? 1);
  const [cashOrdersRefreshKey, setCashOrdersRefreshKey] = useState(0);
  const [cashOrderModalOpen, setCashOrderModalOpen] = useState(false);
  const [selectedCashOrder, setSelectedCashOrder] = useState<CashOrder | null>(null);
  const cashOrderCreateAttempt = useRef<{ draft: CashOrder; requestId: string } | null>(null);
  const [cashOrderSaving, setCashOrderSaving] = useState(false);
  const cashOrderOpenRequest = useRef(0);
  const cashOrderRecoveryScope = source === 'Cash' && permissions.payments.canView ? getDocumentCreationScope('cash-order') : null;
  const pendingCashOrderCreations = readPendingDocumentCreations(cashOrderRecoveryScope);
  const cashOrderRecoveryOwner = useDocumentDeliveryOwner(JSON.stringify([
    cashOrderRecoveryScope, user?.role?.id, permissions.payments.viewScope, cashOrderModalOpen, modalOpen,
  ]));
  const [, refreshCashOrderRecovery] = useState(0);
  const [cashOrderRecoveryMessage, setCashOrderRecoveryMessage] = useState<{ scope: string; text: string } | null>(null);
  const { begin: beginCashOrderCreation, capture: captureCashOrderView, busy: creatingCashOrderFromOperation } =
    useDocumentDeliveryOwner(JSON.stringify([
      'money-journal-cash-order', user?.id, source, moneyAccountId, modalOpen,
      permissions.payments.canView, permissions.payments.viewScope, canCreateMoneyOperations,
    ]));
  const [bankStatementImporting, setBankStatementImporting] = useState(false);
  const [moneyOperationsExporting, setMoneyOperationsExporting] = useState(false);
  const [moneyOperationsExcelExporting, setMoneyOperationsExcelExporting] = useState(false);
  const [moneyOperationsPdfExporting, setMoneyOperationsPdfExporting] = useState(false);
  const [moneyOperationsPrinting, setMoneyOperationsPrinting] = useState(false);
  const [journalActionsOpen, setJournalActionsOpen] = useState(false);
  const [bankStatementImportResult, setBankStatementImportResult] = useState<{
    batchId?: number | null;
    fileName?: string | null;
    rowsRead: number;
    created: number;
    skipped: number;
    errors: string[];
    operations: BankStatementImportCreatedOperation[];
  } | null>(null);
  const [showBankImportsJournal, setShowBankImportsJournal] = useState(false);
  const [bankImportsRefreshKey, setBankImportsRefreshKey] = useState(0);
  const [bankImportBatches, setBankImportBatches] = useState<BankStatementImportBatch[]>([]);
  const [bankImportBatchesLoading, setBankImportBatchesLoading] = useState(false);
  const [selectedBankImport, setSelectedBankImport] = useState<BankStatementImportBatchDetail | null>(null);
  const [bankImportRowSearch, setBankImportRowSearch] = useState('');
  const bankImportVisibleRowsTotal = selectedBankImport?.rowsMatched ?? selectedBankImport?.rowsTotal;
  const [bankImportDetailsLoading, setBankImportDetailsLoading] = useState(false);
  const [bankImportRefreshReason, setBankImportRefreshReason] = useState<'saved' | 'unconfirmed' | 'changed' | null>(null);
  const [bankImportOpeningOperationId, setBankImportOpeningOperationId] = useState<number | null>(null);
  const [bankImportRollbackLoading, setBankImportRollbackLoading] = useState(false);
  const [bankImportReprocessLoading, setBankImportReprocessLoading] = useState(false);
  const [bankAutoImportSettings, setBankAutoImportSettings] = useState<BankStatementAutoImportSettings>(
    DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS,
  );
  const [bankAutoImportLoading, setBankAutoImportLoading] = useState(false);
  const [bankAutoImportSaving, setBankAutoImportSaving] = useState(false);
  const [bankAutoImportRunning, setBankAutoImportRunning] = useState(false);
  const [bankAutoImportRunResult, setBankAutoImportRunResult] = useState<BankStatementAutoImportRunResult | null>(null);
  const [showBankCategoryRules, setShowBankCategoryRules] = useState(false);
  const [bankCategoryRulesSettings, setBankCategoryRulesSettings] = useState<BankStatementCategoryRulesSettings>(
    DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS,
  );
  const [bankCategoryRulesLoading, setBankCategoryRulesLoading] = useState(false);
  const [bankCategoryRulesSaving, setBankCategoryRulesSaving] = useState(false);
  const [cashLimitSettings, setCashLimitSettings] = useState<CashLimitSettings>(DEFAULT_CASH_LIMIT_SETTINGS);
  const [cashLimitLoading, setCashLimitLoading] = useState(false);
  const [cashLimitSaving, setCashLimitSaving] = useState(false);
  const [cashInventories, setCashInventories] = useState<CashInventory[]>([]);
  const [cashInventoryTotal, setCashInventoryTotal] = useState(0);
  const [cashInventoryLoading, setCashInventoryLoading] = useState(false);
  const [cashInventoryLoadFailed, setCashInventoryLoadFailed] = useState(false);
  const [cashInventorySaving, setCashInventorySaving] = useState(false);
  const [cashInventoryActualBalance, setCashInventoryActualBalance] = useState('');
  const [cashInventoryComment, setCashInventoryComment] = useState('');
  const [cashInventoryCreateCorrection, setCashInventoryCreateCorrection] = useState(true);
  const [advanceReviewMonitor, setAdvanceReviewMonitor] = useState({
    count: 0,
    amount: 0,
    loading: false,
    error: null as string | null,
  });
  const bankStatementInputRef = useRef<HTMLInputElement | null>(null);
  const moneyAccountFilterRef = useRef<HTMLDivElement | null>(null);
  const bankImportInFlightRef = useRef(false);
  const bankImportDetailRequestRef = useRef(0);
  const bankImportDetailAbortRef = useRef<AbortController | null>(null);
  const bankImportHistoryAbortRef = useRef<AbortController | null>(null);
  const bankImportViewsRef = useRef(new Map<number, BankImportView>());
  const bankImportOperationEditorRef = useRef<BankImportOperationEditor | null>(null);
  const bankImportDialogRef = useRef<HTMLDivElement>(null);
  const bankImportCloseRef = useRef<HTMLButtonElement>(null);
  const bankImportRefreshRef = useRef<HTMLButtonElement>(null);
  const bankImportReturnFocus = useRef<{
    scope: BankStatementImportScope; batchId: number; rowId: number; rowNumber: number; action: BankImportRowAction;
  } | null>(null);
  const bankStatementPickerScopeRef = useRef<BankStatementImportScope | null>(null);
  const bankImportScopeRef = useRef<BankStatementImportScope>({ key: '', canImport: false, target: null });
  const bankImportMountedRef = useRef(true);
  const journalActionsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bankImportMountedRef.current = true;
    return () => {
      bankImportMountedRef.current = false;
      bankImportDetailRequestRef.current += 1;
      bankImportDetailAbortRef.current?.abort();
      bankStatementPickerScopeRef.current = null;
    };
  }, []);

  const currentYear = new Date().getFullYear();
  const [from, setFrom] = useState(initialPosition?.from ?? overviewPeriod?.from ?? `${currentYear}-01-01`);
  const [to, setTo] = useState(initialPosition?.to ?? overviewPeriod?.to ?? `${currentYear}-12-31`);
  const balanceReadScope = JSON.stringify([user?.id, source, from, to, canViewFullMoneyBalance, permissions.payments]);
  const currentBalanceRead = balanceRead?.scope === balanceReadScope ? balanceRead : null;
  const accountSummaries = useMemo(() => currentBalanceRead?.data?.summaries ?? [], [currentBalanceRead]);
  const dailyBalances = useMemo(() => currentBalanceRead?.data?.daily ?? [], [currentBalanceRead]);
  const balanceDataStatus = source === 'Total' || currentBalanceRead?.data ? 'ready'
    : currentBalanceRead ? 'error' : 'loading';
  const reconciliationScopeRef = useRef({ key: '' });
  const reconciliationScopeKey = JSON.stringify([user?.id, source, from, to, moneyAccountId, accountName, canViewFullMoneyBalance, canEditMoneyOperations]);
  if (reconciliationScopeRef.current.key !== reconciliationScopeKey) {
    reconciliationScopeRef.current = { key: reconciliationScopeKey };
  }

  const handleCurrentYear = () => {
    const year = new Date().getFullYear();
    setFrom(`${year}-01-01`);
    setTo(`${year}-12-31`);
  };

  const debouncedSearch = useDebouncedValue(search, 300);
  const effectiveSearch = manualSearchTerm === search ? manualSearchTerm : debouncedSearch;
  const applySearch = () => {
    setManualSearchTerm(search);
  };
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applySearch();
    }
  };
  const {
    columnOrder,
    orderedVisibleColumns,
    visibleColumns,
    pageSize,
    setPageSize,
    draggingColumn,
    toggleColumn,
    moveColumn,
    handleColumnDragStart,
    handleColumnDragOver,
    handleColumnDrop,
    handleColumnDragEnd,
    handleResizeStart,
    getColumnWidth,
    getTableWidth,
    resetTableSettings,
  } = usePersistedTableSettings<MoneyOperationColumnKey>({
    storageKey: `pp.money_operations_table_settings.${user?.id ?? 'guest'}.v2`,
    settingsKey: 'money_operations_table_settings_v2',
    columns: MONEY_OPERATION_COLUMNS.map((column) => ({
      key: column.key,
      defaultVisible: column.defaultVisible,
      defaultWidth: column.defaultWidth,
    })),
    defaultPageSize: 25,
    minPageSize: 10,
    maxPageSize: 100,
    minColumnWidth: 110,
  });

  const apiSource = source === 'Total' ? (totalSourceFilter === 'all' ? undefined : totalSourceFilter) : source;
  const effectivePageSize = pageSize;
  const journalFilters = {
    from,
    to,
    source: apiSource,
    direction: directionFilter === 'all' ? undefined : directionFilter,
    accountingType: accountingTypeFilter === 'all' ? undefined : accountingTypeFilter,
    moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
    accountName: accountName || undefined,
    categoryName: categoryName.trim() || undefined,
    expenseSlice,
    turnoverCurrency,
    search: effectiveSearch,
    page,
    pageSize: effectivePageSize,
  };
  // The API applies these filters to historic movements as well as the selected period.
  const showFilteredCashFlow = Boolean(turnoverCurrency || expenseSlice || journalFilters.direction
    || journalFilters.categoryName || journalFilters.search || accountingTypeFilter === 'Plan');
  const { items, total, totalConfirmed, summary, loading, error, reload } = useMoneyOperations(journalFilters);
  const openLinkedInvoice = canOpenLinkedAccounts && onOpenInvoice
    ? (id: number, type?: 'Income' | 'Expense') => {
      if (overviewPeriod) {
        onOpenInvoice(id, type, { ...journalFilters, search, view: totalTab, showFilters, showAdvancedSearch });
      } else {
        onOpenInvoice(id, type);
      }
    }
    : undefined;
  const reloadJournalRef = useRef(reload);
  reloadJournalRef.current = reload;
  const categoryOptions = useMemo(
    () => buildUniqueOptions([...categoryDictionaryOptions.map((item) => item.name), ...items.map((item) => item.categoryName)]),
    [categoryDictionaryOptions, items],
  );
  const totalPages = useMemo(
    () => (effectivePageSize > 0 ? Math.max(1, Math.ceil(total / effectivePageSize)) : 1),
    [effectivePageSize, total],
  );
  useEffect(() => {
    if (!permissions.payments.canView) {
      setAdvanceReviewMonitor({ count: 0, amount: 0, loading: false, error: null });
      return;
    }

    let cancelled = false;
    setAdvanceReviewMonitor((current) => ({ ...current, loading: true, error: null }));

    apiService.getPaymentsV2({
      advanceReviewStatus: 'RequiresDecision',
      page: 1,
      pageSize: 1,
    })
      .then((response) => {
        if (cancelled) {
          return;
        }
        setAdvanceReviewMonitor({
          count: response.total,
          amount: response.summary?.income ?? response.summary?.total ?? 0,
          loading: false,
          error: null,
        });
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setAdvanceReviewMonitor({
          count: 0,
          amount: 0,
          loading: false,
          error: extractDisplayErrorMessage(error, 'Не удалось загрузить контроль авансов.'),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [permissions.payments.canView]);

  const openAdvanceReviewPayments = () => {
    requestPaymentAdvanceReviewFilter('RequiresDecision');
    setActiveTab('payments');
  };

  const moneyColumnsByKey = useMemo(
    () =>
      Object.fromEntries(MONEY_OPERATION_COLUMNS.map((column) => [column.key, column])) as Record<
        MoneyOperationColumnKey,
        (typeof MONEY_OPERATION_COLUMNS)[number]
      >,
    [],
  );
  const visibleMoneyColumns = useMemo(
    () => orderedVisibleColumns.map((key) => moneyColumnsByKey[key]).filter(Boolean),
    [moneyColumnsByKey, orderedVisibleColumns],
  );
  const selectionEnabled = source === 'Bank';
  const selectedOperationIdSet = useMemo(() => new Set(selectedOperationIds), [selectedOperationIds]);
  const selectableOperationIds = useMemo(
    () =>
      selectionEnabled && canDeleteMoneyOperations
        ? items.filter((item) => !isProtectedMoneyOperation(item) && item.id > 0 && !isAppliedToInvoice(item)).map((item) => item.id)
        : [],
    [canDeleteMoneyOperations, items, selectionEnabled],
  );
  const selectedOperationsCount = selectedOperationIds.length;
  const moneyTableColumnCount = visibleMoneyColumns.length + 1 + (selectionEnabled ? 1 : 0);
  const allVisibleOperationsSelected =
    selectableOperationIds.length > 0 && selectableOperationIds.every((id) => selectedOperationIdSet.has(id));
  const someVisibleOperationsSelected =
    selectableOperationIds.some((id) => selectedOperationIdSet.has(id)) && !allVisibleOperationsSelected;
  useEffect(() => {
    if (!selectionEnabled || !canDeleteMoneyOperations) {
      setSelectedOperationIds([]);
      return;
    }

    const availableIds = new Set(selectableOperationIds);
    setSelectedOperationIds((current) => current.filter((id) => availableIds.has(id)));
  }, [canDeleteMoneyOperations, selectableOperationIds, selectionEnabled]);
  const selectedAccountSummaries = useMemo(
    () => moneyAccountId === '' ? [] : accountSummaries.filter((account) => account.moneyAccountId === moneyAccountId),
    [moneyAccountId, accountSummaries],
  );
  const visibleDailyBalances = useMemo(
    () => moneyAccountId !== ''
      ? dailyBalances.filter((item) => item.moneyAccountId === moneyAccountId)
      : accountName
        ? dailyBalances.filter((item) => item.moneyAccountId == null && item.accountName === accountName)
        : dailyBalances,
    [accountName, dailyBalances, moneyAccountId],
  );
  const cashLimitCheck = useMemo(() => {
    if (source !== 'Cash' || !cashLimitSettings.enabled || !cashLimitSettings.amount || !canViewFullMoneyBalance || balanceDataStatus !== 'ready') {
      return { exceedances: [], checked: 0, unchecked: 0 };
    }

    const exceedances: Array<MoneyOperationDailyBalance & { excess: number }> = [];
    let checked = 0;
    let unchecked = 0;
    for (const item of visibleDailyBalances) {
      if (!hasConfirmedDailyBalance(item) || item.currency?.trim().toUpperCase() !== 'RUB') {
        unchecked++;
        continue;
      }
      checked++;
      if (item.closingBalance > cashLimitSettings.amount) {
        exceedances.push({ ...item, excess: item.closingBalance - cashLimitSettings.amount });
      }
    }
    return { exceedances, checked, unchecked };
  }, [balanceDataStatus, canViewFullMoneyBalance, cashLimitSettings.amount, cashLimitSettings.enabled, source, visibleDailyBalances]);
  const cashLimitExceedances = cashLimitCheck.exceedances;
  const visibleBalanceReconciliationResults = useMemo(
    () => moneyAccountId !== ''
      ? balanceReconciliationResults.filter((item) => item.moneyAccountId === moneyAccountId)
      : accountName
        ? balanceReconciliationResults.filter((item) => item.moneyAccountId == null && item.accountName === accountName)
        : balanceReconciliationResults,
    [accountName, balanceReconciliationResults, moneyAccountId],
  );
  const balanceReconciliationByKey = useMemo(
    () =>
      new Map(
        visibleBalanceReconciliationResults.flatMap((item) => {
          if (!hasConfirmedDailyBalance(item)) return [];
          const key = moneyBalanceComparisonKey(item);
          return key === null ? [] : [[key, item] as const];
        }),
      ),
    [visibleBalanceReconciliationResults],
  );
  const latestBalanceReconciliation = useMemo(
    () =>
      visibleBalanceReconciliationResults
        .filter(hasConfirmedDailyBalance)
        .sort((left, right) => new Date(right.checkedAt).getTime() - new Date(left.checkedAt).getTime())[0] ?? null,
    [visibleBalanceReconciliationResults],
  );
  const reconciliationNotifications = useMemo<ReconciliationNotification[]>(() => {
    if (source === 'Total') {
      return [];
    }

    const notifications: ReconciliationNotification[] = [];
    const staleRows = visibleDailyBalances
      .filter(hasConfirmedDailyBalance)
      .map((item) => {
        const saved = balanceReconciliationByKey.get(moneyBalanceComparisonKey(item) ?? '');
        const drift = saved && sameConfirmedBalanceIdentity(item, saved) ? getSavedBalanceDrift(item, saved) : null;
        return saved && drift && !drift.isActual ? { item, drift } : null;
      })
      .filter((item): item is { item: MoneyOperationDailyBalance; drift: { amountDifference: number; isActual: boolean } } =>
        Boolean(item),
      );

    if (staleRows.length > 0) {
      const byCurrency = new Map<string, { count: number; difference: number }>();
      for (const row of staleRows) {
        const currency = moneyBalanceCurrencyLabel(row.item.currency);
        const group = byCurrency.get(currency) ?? { count: 0, difference: 0 };
        group.count++;
        group.difference += row.drift.amountDifference;
        byCurrency.set(currency, group);
      }
      for (const [currency, group] of byCurrency) {
        notifications.push({
          key: `amount-${currency}`,
          title: 'Сумма изменилась',
          description: `${group.count} дн. требуют повторной сверки. Разница: ${formatMoney(group.difference)} ${currency}.`,
          tone: 'rose',
        });
      }
    }

    const operationsWithUnknownAccount = items.filter(
      (item) => item.source === source && !item.accountName?.trim() && !item.moneyAccountName?.trim(),
    );
    if (operationsWithUnknownAccount.length > 0) {
      notifications.push({
        key: 'unknown-account',
        title: 'Неизвестный счет',
        description: `${operationsWithUnknownAccount.length} опер. без счета в текущей выборке.`,
        tone: 'amber',
      });
    }

    const operationsWithoutPurpose = items.filter(
      (item) => item.source === source && item.source === 'Bank' && !item.purpose?.trim(),
    );
    if (operationsWithoutPurpose.length > 0) {
      notifications.push({
        key: 'purpose',
        title: 'Пустое назначение платежа',
        description: `${operationsWithoutPurpose.length} банк. опер. требуют назначения платежа.`,
        tone: 'amber',
      });
    }

    const duplicateGroups = new Map<string, MoneyOperation[]>();
    items
      .filter((item) => item.source === source && item.id > 0)
      .forEach((item) => {
        const duplicateKey = [
          item.source,
          item.direction,
          toDateInputValue(item.date),
          roundMoney(item.amount),
          item.paymentOrderNumber?.trim() || item.counterpartyName?.trim() || '',
          item.purpose?.trim() || '',
        ].join('|');
        duplicateGroups.set(duplicateKey, [...(duplicateGroups.get(duplicateKey) ?? []), item]);
      });
    const duplicateCount = Array.from(duplicateGroups.values()).filter((group) => group.length > 1).length;
    if (duplicateCount > 0) {
      notifications.push({
        key: 'duplicate',
        title: 'Дубликаты операций',
        description: `${duplicateCount} похож. групп в текущей выборке.`,
        tone: 'amber',
      });
    }

    return notifications;
  }, [balanceReconciliationByKey, items, source, visibleDailyBalances]);
  const selectedMoneyAccount = useMemo(
    () => (moneyAccountId === '' ? null : moneyAccounts.find((account) => account.id === moneyAccountId) ?? null),
    [moneyAccountId, moneyAccounts],
  );
  const bankImportBusy = bankStatementImporting || bankAutoImportRunning;
  const bankAutoImportErrors = bankAutoImportRunResult?.errors ?? [];
  const canImportBankStatements = Boolean(user?.id && permissions.payments.canView && canCreateMoneyOperations);
  const bankImportTarget = source === 'Bank' && selectedMoneyAccount?.source === 'Bank'
    && canUseMoneyAccountForNewOperation(selectedMoneyAccount)
    ? { companyId: selectedMoneyAccount.companyId!, moneyAccountId: selectedMoneyAccount.id }
    : null;
  const bankImportScopeKey = `${user?.id ?? ''}|${source}|${moneyAccountId}|${canImportBankStatements}|${bankImportTarget?.companyId ?? ''}|${bankImportTarget?.moneyAccountId ?? ''}|${JSON.stringify(permissions.payments)}`;
  // Keep each selection generation distinct, including A -> B -> A while a picker/request is open.
  if (bankImportScopeRef.current.key !== bankImportScopeKey) {
    bankImportScopeRef.current = { key: bankImportScopeKey, canImport: canImportBankStatements, target: bankImportTarget };
    bankImportViewsRef.current.clear();
  }
  const requireBankImportScope = () => {
    const scope = bankImportScopeRef.current;
    if (!scope.canImport) {
      toast.error('У вас нет прав на импорт операций денег.', 'Выписка банка');
      return null;
    }
    if (!scope.target) {
      toast.error('Выберите действующий банковский счёт своей компании в заголовке.', 'Выписка банка');
      moneyAccountFilterRef.current?.querySelector<HTMLButtonElement>('[role="combobox"]')?.focus();
      return null;
    }
    return scope;
  };
  const isCurrentBankImportScope = (scope: BankStatementImportScope) =>
    bankImportMountedRef.current && bankImportScopeRef.current === scope;
  const activeTransferPair = transferPair?.scope === bankImportScopeRef.current ? transferPair : null;
  const activeImportReconciliationResult = importReconciliationResult?.scope === bankImportScopeRef.current
    && (!importReconciliationResult.showReversals || canOpenLinkedAccounts) ? importReconciliationResult : null;
  const closeBankImportDetail = () => {
    bankImportReturnFocus.current = null;
    if (selectedBankImport) {
      const views = bankImportViewsRef.current;
      const { id, rowsPage, rowsSearch, rowsPendingReconciliationOnly, rowsNeedingAttentionOnly } = selectedBankImport;
      views.delete(id);
      views.set(id, { rowsPage, rowsSearch, rowsPendingReconciliationOnly, rowsNeedingAttentionOnly });
      if (views.size > 5) views.delete(views.keys().next().value!);
    }
    bankImportDetailRequestRef.current += 1;
    bankImportDetailAbortRef.current?.abort();
    setSelectedBankImport(null);
    setBankImportRefreshReason(null);
    setBankImportRowSearch('');
    setBankImportDetailsLoading(false);
    setBankImportOpeningOperationId(null);
  };
  const bankImportVisible = Boolean(selectedBankImport) && !modalOpen && !activeTransferPair && !activeImportReconciliationResult;
  const handleBankImportKeyDown = useModalFocusTrap(bankImportDialogRef, bankImportVisible, closeBankImportDetail, bankImportCloseRef);
  useEffect(() => {
    const pending = bankImportReturnFocus.current;
    if (!pending || !bankImportVisible || bankImportDetailsLoading || bankImportOpeningOperationId !== null) return;
    if (pending.scope !== bankImportScopeRef.current || pending.batchId !== selectedBankImport?.id) {
      bankImportReturnFocus.current = null;
      return;
    }
    const active = document.activeElement;
    if (active !== document.body && active !== bankImportCloseRef.current && active !== bankImportRefreshRef.current) {
      bankImportReturnFocus.current = null;
      return;
    }
    if (bankImportRefreshReason) {
      bankImportRefreshRef.current?.focus();
      return;
    }
    bankImportReturnFocus.current = null;
    const rows = Array.from(bankImportDialogRef.current?.querySelectorAll<HTMLTableRowElement>('[data-bank-import-row]') ?? []);
    const findAction = (row: HTMLTableRowElement | undefined) => {
      const actions = Array.from(row?.querySelectorAll<HTMLButtonElement>('[data-bank-import-action]:not(:disabled)') ?? []);
      return actions.find(button => button.dataset.bankImportAction === pending.action)
        ?? actions.find(button => button.dataset.bankImportAction === 'result') ?? actions[0];
    };
    const originalRow = rows.find(row => row.dataset.bankImportRow === String(pending.rowId));
    const nextRows = rows.filter(row => Number(row.dataset.bankImportRowNumber) > pending.rowNumber);
    const previousRows = rows.filter(row => Number(row.dataset.bankImportRowNumber) < pending.rowNumber).reverse();
    (findAction(originalRow) ?? nextRows.map(findAction).find(Boolean)
      ?? previousRows.map(findAction).find(Boolean) ?? bankImportCloseRef.current)?.focus();
  }, [bankImportDetailsLoading, bankImportOpeningOperationId, bankImportRefreshReason, bankImportVisible, selectedBankImport]);
  useEffect(() => {
    if (!canOpenLinkedAccounts) {
      bankImportHistoryAbortRef.current?.abort();
      setImportReconciliationResult(current => current?.showReversals ? null : current);
    }
  }, [canOpenLinkedAccounts]);
  useEffect(() => {
    bankImportReturnFocus.current = null;
    bankImportDetailRequestRef.current += 1;
    bankImportDetailAbortRef.current?.abort();
    setSelectedBankImport(null);
    setBankImportRefreshReason(null);
    setImportReconciliationResult(null);
    setBankImportRowSearch('');
    setBankImportDetailsLoading(false);
    setBankImportOpeningOperationId(null);
    if (bankImportOperationEditorRef.current) {
      bankImportOperationEditorRef.current = null;
      setModalOpen(false);
      setEditingOperation(null);
      setPendingUnallocatedAdvanceOperation(null);
    }
    setBankStatementImportResult(null);
  }, [bankImportScopeKey]);
  const handleChooseBankStatementFile = () => {
    if (bankImportInFlightRef.current) return;
    const scope = requireBankImportScope();
    if (!scope) return;
    bankStatementPickerScopeRef.current = scope;
    bankStatementInputRef.current?.click();
  };
  const selectMoneyAccount = (value: string) => {
    if (bankImportInFlightRef.current) return;
    const account = moneyAccounts.find((item) => String(item.id) === value);
    setMoneyAccountId(account?.id ?? '');
    setAccountName(account?.name ?? value);
  };
  const moneyAccountOptions = useMemo(
    () =>
      moneyAccounts.length > 0
        ? moneyAccounts.map((account) => ({
            id: account.id as number | null,
            source: account.source,
            accountName: account.name,
            label: moneyAccountLabel(account),
          }))
        : Array.from(new Map(accountSummaries.map((account) => [JSON.stringify([account.source, account.accountName]), {
            id: null,
            source: account.source,
            accountName: account.accountName,
            label: account.accountName,
          }])).values()),
    [accountSummaries, moneyAccounts],
  );
  const visibleMoneyAccountOptions = useMemo(
    () =>
      source === 'Total'
        ? moneyAccountOptions
        : moneyAccountOptions.filter((account) => account.source === source),
    [moneyAccountOptions, source],
  );
  const activeMoneyFilters = useMemo(() => {
    const filters: Array<{ key: string; label: string; value: string; onClear: () => void }> = [];

    if (accountName || moneyAccountId !== '') {
      filters.push({
        key: 'accountName',
        label: 'Счет',
        value: accountName || selectedMoneyAccount?.name || `№${moneyAccountId}`,
        onClear: () => {
          if (bankImportInFlightRef.current) return;
          setMoneyAccountId('');
          setAccountName('');
        },
      });
    }
    if (directionFilter !== 'all') {
      filters.push({
        key: 'direction',
        label: 'Движение',
        value: MONEY_DIRECTION_FILTER_LABELS[directionFilter],
        onClear: () => { setDirectionFilter('all'); setExpenseSlice(undefined); },
      });
    }
    if (accountingTypeFilter !== 'all') {
      filters.push({
        key: 'accountingType',
        label: 'Учет',
        value: MONEY_ACCOUNTING_FILTER_LABELS[accountingTypeFilter],
        onClear: () => { setAccountingTypeFilter('all'); setExpenseSlice(undefined); setTurnoverCurrency(undefined); },
      });
    }
    if (categoryName.trim()) {
      filters.push({
        key: 'categoryName',
        label: 'Статья',
        value: categoryName.trim(),
        onClear: () => setCategoryName(''),
      });
    }
    if (expenseSlice) {
      filters.push({
        key: 'expenseSlice',
        label: 'Структура расходов',
        value: `${expenseSlice.expenseCategory ?? 'Без категории'} · ${expenseSlice.expenseCurrency}`,
        onClear: () => setExpenseSlice(undefined),
      });
    }
    if (turnoverFilterLabel) {
      filters.push({
        key: 'turnoverCurrency',
        label: 'Динамика операций',
        value: turnoverFilterLabel,
        onClear: () => setTurnoverCurrency(undefined),
      });
    }
    if (source === 'Total' && totalSourceFilter !== 'all') {
      filters.push({
        key: 'source',
        label: 'Источник',
        value: SOURCE_LABELS[totalSourceFilter],
        onClear: () => setTotalSourceFilter('all'),
      });
    }

    return filters;
  }, [accountName, accountingTypeFilter, categoryName, directionFilter, expenseSlice, moneyAccountId, selectedMoneyAccount?.name, source, totalSourceFilter, turnoverFilterLabel]);

  useEffect(() => {
    if (!modalOpen || responsibles.length > 0) {
      return;
    }

    let cancelled = false;
    apiService
      .getActResponsibles()
      .then((items) => {
        if (!cancelled) {
          setResponsibles(items ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResponsibles([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [modalOpen, responsibles.length]);

  useEffect(() => {
    if (source === 'Total') {
      setMoneyAccountId('');
      setAccountName('');
      setMoneyAccounts([]);
      setBalanceRead(null);
      return;
    }

    let cancelled = false;
    if (!overviewPeriod) {
      setMoneyAccountId('');
      setAccountName('');
    }

    setBalanceRead(null);
    Promise.all([
      apiService.getMoneyOperationAccountSummaries({ from, to, source }),
      apiService.getMoneyOperationDailyBalances({ from, to, source }),
      apiService.getMoneyAccounts({ activeOnly: false }),
    ])
      .then(([accounts, balances, moneyAccountItems]) => {
        if (!cancelled) {
          setBalanceRead({ scope: balanceReadScope, data: { summaries: accounts, daily: balances } });
          setMoneyAccounts(moneyAccountItems);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBalanceRead({ scope: balanceReadScope, data: null });
          setMoneyAccounts([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [balanceReadScope, from, overviewPeriod, source, to]);

  useEffect(() => {
    let cancelled = false;
    setBalanceReconciliationResults([]);
    if (source === 'Total' || !canViewFullMoneyBalance) {
      setReconciliationLoadStatus('ready');
      return;
    }
    setReconciliationLoadStatus('loading');
    apiService.getMoneyBalanceReconciliationResults({ from, to, source })
      .then((results) => {
        if (!cancelled) {
          setBalanceReconciliationResults(results);
          setReconciliationLoadStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setReconciliationLoadStatus('error');
      });
    return () => { cancelled = true; };
  }, [canViewFullMoneyBalance, from, reconciliationReloadVersion, source, to]);

  useEffect(() => {
    let cancelled = false;

    Promise.all([apiService.getIncomeTypes('Income', true), apiService.getIncomeTypes('Expense', true)])
      .then(([incomeTypes, expenseTypes]) => {
        if (!cancelled) {
          const uniqueOptions = new Map<string, MoneyOperationCategoryOption>();
          [...incomeTypes, ...expenseTypes].forEach((item) => {
            uniqueOptions.set(`${item.paymentType}-${item.id}`, {
              id: item.id,
              name: item.name,
              paymentType: item.paymentType,
            });
          });
          setCategoryDictionaryOptions(
            Array.from(uniqueOptions.values()).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCategoryDictionaryOptions([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (source !== 'Bank') {
      setShowBankImportsJournal(false);
      setBankImportBatches([]);
      setSelectedBankImport(null);
      return;
    }
    if (!showBankImportsJournal) {
      return;
    }

    let cancelled = false;
    setBankImportBatchesLoading(true);

    apiService
      .getBankStatementImports({ page: 1, pageSize: 5 })
      .then((response) => {
        if (!cancelled) {
          setBankImportBatches(response.items ?? []);
        }
      })
      .catch((loadError) => {
        if (!cancelled) {
          setBankImportBatches([]);
          const message = extractDisplayErrorMessage(loadError, 'Не удалось загрузить журнал импортов.');
          toast.error(message, 'Выписка банка');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBankImportBatchesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [bankImportsRefreshKey, showBankImportsJournal, source, toast]);

  useEffect(() => {
    if (source !== 'Bank') {
      setBankAutoImportSettings(DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS);
      return;
    }

    let cancelled = false;
    setBankAutoImportLoading(true);

    apiService
      .getUserSetting(BANK_STATEMENT_AUTO_IMPORT_SETTING_KEY)
      .then((setting) => {
        if (!cancelled) {
          setBankAutoImportSettings(parseBankStatementAutoImportSettings(setting?.value ?? ''));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBankAutoImportSettings(DEFAULT_BANK_STATEMENT_AUTO_IMPORT_SETTINGS);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBankAutoImportLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source]);

  useEffect(() => {
    if (source !== 'Bank') {
      setShowBankCategoryRules(false);
      setBankCategoryRulesSettings(DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS);
      return;
    }

    let cancelled = false;
    setBankCategoryRulesLoading(true);

    apiService
      .getUserSetting(BANK_STATEMENT_CATEGORY_RULES_SETTING_KEY)
      .then((setting) => {
        if (!cancelled) {
          setBankCategoryRulesSettings(parseBankStatementCategoryRulesSettings(setting?.value ?? ''));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBankCategoryRulesSettings(DEFAULT_BANK_STATEMENT_CATEGORY_RULES_SETTINGS);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBankCategoryRulesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source]);

  useEffect(() => {
    if (source !== 'Cash') {
      setCashLimitSettings(DEFAULT_CASH_LIMIT_SETTINGS);
      return;
    }

    let cancelled = false;
    setCashLimitLoading(true);

    apiService
      .getUserSetting(CASH_LIMIT_SETTING_KEY)
      .then((setting) => {
        if (!cancelled) {
          setCashLimitSettings(parseCashLimitSettings(setting?.value ?? ''));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCashLimitSettings(DEFAULT_CASH_LIMIT_SETTINGS);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCashLimitLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source]);

  useEffect(() => {
    if (source !== 'Cash') {
      setCashInventories([]);
      setCashInventoryTotal(0);
      setCashInventoryLoadFailed(false);
      return;
    }

    let cancelled = false;
    setCashInventoryLoading(true);
    setCashInventoryLoadFailed(false);

    apiService
      .getCashInventories({
        from,
        to,
        accountName: accountName || undefined,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
        page: 1,
        pageSize: 8,
      })
      .then((response) => {
        if (!cancelled) {
          if (moneyAccountId !== '' && response.moneyAccountId !== moneyAccountId)
            throw new Error('Сервер не подтвердил выбранную кассу для истории инвентаризаций.');
          setCashInventories(response.items);
          setCashInventoryTotal(response.total);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setCashInventories([]);
          setCashInventoryTotal(0);
          setCashInventoryLoadFailed(true);
          const message = extractDisplayErrorMessage(error, 'Не удалось загрузить историю инвентаризаций кассы.');
          toast.error(message, 'Касса');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCashInventoryLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accountName, cashOrdersRefreshKey, from, moneyAccountId, source, to, toast]);

  const saveBankAutoImportSettings = async (nextSettings = bankAutoImportSettings) => {
    setBankAutoImportSaving(true);
    try {
      const normalizedSettings = parseBankStatementAutoImportSettings(
        serializeBankStatementAutoImportSettings(nextSettings),
      );
      const setting = await apiService.upsertUserSetting(
        BANK_STATEMENT_AUTO_IMPORT_SETTING_KEY,
        serializeBankStatementAutoImportSettings(normalizedSettings),
      );
      setBankAutoImportSettings(parseBankStatementAutoImportSettings(setting.value));
      toast.success('Настройки автоподгрузки выписки сохранены.', 'Выписка банка');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить настройки автоподгрузки выписки.');
      toast.error(message, 'Выписка банка');
    } finally {
      setBankAutoImportSaving(false);
    }
  };

  const updateBankAutoImportSettings = (patch: Partial<BankStatementAutoImportSettings>) => {
    setBankAutoImportSettings((current) => ({ ...current, ...patch }));
  };

  const saveBankCategoryRulesSettings = async (nextSettings = bankCategoryRulesSettings) => {
    setBankCategoryRulesSaving(true);
    try {
      const normalizedSettings = parseBankStatementCategoryRulesSettings(
        serializeBankStatementCategoryRulesSettings(nextSettings),
      );
      const setting = await apiService.upsertUserSetting(
        BANK_STATEMENT_CATEGORY_RULES_SETTING_KEY,
        serializeBankStatementCategoryRulesSettings(normalizedSettings),
      );
      setBankCategoryRulesSettings(parseBankStatementCategoryRulesSettings(setting.value));
      toast.success('Правила распознавания выписки сохранены.', 'Выписка банка');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить правила распознавания выписки.');
      toast.error(message, 'Выписка банка');
    } finally {
      setBankCategoryRulesSaving(false);
    }
  };

  const addBankCategoryRule = () => {
    setBankCategoryRulesSettings((current) => ({
      rules: [...current.rules, createEmptyBankStatementCategoryRule()],
    }));
    setShowBankCategoryRules(true);
  };

  const updateBankCategoryRule = (id: string, patch: Partial<BankStatementCategoryRule>) => {
    setBankCategoryRulesSettings((current) => ({
      rules: current.rules.map((rule) =>
        rule.id === id
          ? {
              ...rule,
              ...patch,
              incomeTypeId: patch.paymentType && patch.paymentType !== rule.paymentType ? null : patch.incomeTypeId ?? rule.incomeTypeId,
            }
          : rule,
      ),
    }));
  };

  const removeBankCategoryRule = (id: string) => {
    setBankCategoryRulesSettings((current) => ({
      rules: current.rules.filter((rule) => rule.id !== id),
    }));
  };

  const updateCashLimitSettings = (patch: Partial<CashLimitSettings>) => {
    setCashLimitSettings((current) => ({ ...current, ...patch }));
  };

  const saveCashLimitSettings = async (nextSettings = cashLimitSettings) => {
    setCashLimitSaving(true);
    try {
      const normalizedSettings = parseCashLimitSettings(serializeCashLimitSettings(nextSettings));
      const setting = await apiService.upsertUserSetting(
        CASH_LIMIT_SETTING_KEY,
        serializeCashLimitSettings(normalizedSettings),
      );
      setCashLimitSettings(parseCashLimitSettings(setting.value));
      toast.success('Лимит кассы сохранён.', 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить лимит кассы.');
      toast.error(message, 'Касса');
    } finally {
      setCashLimitSaving(false);
    }
  };

  const handleCreateCashInventory = async () => {
    if (!canEditMoneyOperations) {
      toast.error('У вас нет прав на изменение операций кассы.', 'Касса');
      return;
    }

    const actualBalance = Number(cashInventoryActualBalance);
    if (cashInventoryActualBalance.trim() === '' || !Number.isFinite(actualBalance) || actualBalance < 0) {
      toast.error('Укажите фактический остаток кассы.', 'Касса');
      return;
    }

    const inventoryAccountName = accountName || selectedMoneyAccount?.name || '';
    if (!inventoryAccountName.trim() || !selectedMoneyAccount || selectedMoneyAccount.source !== 'Cash'
      || !canUseMoneyAccountForNewOperation(selectedMoneyAccount)) {
      toast.error('Выберите доступную кассу перед инвентаризацией.', 'Касса');
      return;
    }

    setCashInventorySaving(true);
    try {
      await apiService.createCashInventory({
        date: to,
        accountName: inventoryAccountName,
        moneyAccountId: selectedMoneyAccount.id,
        actualBalance,
        comment: cashInventoryComment.trim() || null,
        createCorrection: cashInventoryCreateCorrection,
      });
      setCashInventoryActualBalance('');
      setCashInventoryComment('');
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      toast.success('Инвентаризация кассы сохранена.', 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить инвентаризацию кассы.');
      toast.error(message, 'Касса');
    } finally {
      setCashInventorySaving(false);
    }
  };

  const handleRunBankAutoImport = async () => {
    if (bankImportInFlightRef.current) return;
    const scope = requireBankImportScope();
    if (!scope?.target) return;

    bankStatementPickerScopeRef.current = null;
    bankImportInFlightRef.current = true;
    setBankAutoImportRunning(true);
    try {
      const result = await apiService.runBankStatementAutoImport(scope.target);
      if (!isCurrentBankImportScope(scope)) return;
      setBankAutoImportRunResult(result);
      setBankAutoImportSettings((current) => ({
        ...current,
        lastCheckedAt: result.checkedAt,
      }));
      setBankImportsRefreshKey((value) => value + 1);
      if (result.created > 0) {
        await reloadJournalRef.current();
      }
      if (!isCurrentBankImportScope(scope)) return;
      const summary = `Проверено файлов: ${result.filesFound}. Создано операций: ${result.created}. Пропущено: ${result.skipped}.`;
      const errors = result.errors ?? [];
      if (errors.length > 0) {
        const status = result.created > 0
          ? 'Подгрузка завершена частично. Созданные операции сохранены.'
          : 'Подгрузка завершена с ошибками.';
        const message = `${status} ${summary} Ошибок: ${errors.length}.`;
        if (result.created > 0) toast.info(message, 'Выписка банка');
        else toast.error(message, 'Выписка банка');
      } else toast.success(summary, 'Выписка банка');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось запустить автоподгрузку выписок.');
      if (isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      bankImportInFlightRef.current = false;
      if (bankImportMountedRef.current) setBankAutoImportRunning(false);
    }
  };

  const handleRunBalanceReconciliation = async () => {
    if (source === 'Total') {
      return;
    }

    if (!canEditMoneyOperations || !canViewFullMoneyBalance) {
      toast.error('Для сохранения общей сверки нужны право изменения и полный доступ к платежам.', 'Сверка остатков');
      return;
    }

    if (accountName && moneyAccountId === '') {
      toast.error('Выберите подтверждённый счёт для сверки или откройте все счета.', 'Сверка остатков');
      return;
    }

    const requestScope = reconciliationScopeRef.current;
    setBalanceReconciliationRunning(true);
    try {
      const result = await apiService.runMoneyBalanceReconciliation({
        from,
        to,
        source,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
      });
      if (!bankImportMountedRef.current) return;
      if (reconciliationScopeRef.current !== requestScope) {
        setReconciliationReloadVersion((version) => version + 1);
        return;
      }
      setBalanceReconciliationResults((current) => {
        const rows = new Map(current.map((item) => [item.id, item]));
        result.items.forEach((item) => rows.set(item.id, item));
        return Array.from(rows.values());
      });
      toast.success(
        `Сверка сохранена: создано ${result.created}, обновлено ${result.updated}, замечаний ${result.issueCount}.`,
        'Сверка остатков',
      );
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось запустить сверку остатков.');
      if (bankImportMountedRef.current && reconciliationScopeRef.current === requestScope) toast.error(message, 'Сверка остатков');
    } finally {
      if (bankImportMountedRef.current) setBalanceReconciliationRunning(false);
    }
  };

  const totalRows = useMemo(() => {
    const bySource = new Map(summary.bySource.map((row) => [row.source, row]));

    const rows = ([
      { key: 'Bank', label: 'Банк' },
      { key: 'Cash', label: 'Касса' },
      { key: 'Card', label: 'Карты' },
      { key: 'EMoney', label: 'Электронные деньги' },
    ] as const).map((row) => {
      const data = bySource.get(row.key) ?? {
        startBalance: 0,
        income: 0,
        expense: 0,
        endBalance: 0,
      };
      return {
        label: row.label,
        start: data.startBalance ?? 0,
        income: data.income ?? 0,
        expense: data.expense ?? 0,
        end: data.endBalance ?? 0,
      };
    });

    const total = rows.reduce(
      (acc, row) => ({
        start: acc.start + row.start,
        income: acc.income + row.income,
        expense: acc.expense + row.expense,
        end: acc.end + row.end,
      }),
      { start: 0, income: 0, expense: 0, end: 0 },
    );

    return { rows, total };
  }, [summary.bySource]);
  const summaryCurrency = summary.currencyStatus === 'single' && summary.currency?.trim() ? moneyBalanceCurrencyLabel(summary.currency) : null;
  const validSummaryAmounts = (values: (number | null | undefined)[]) => values.every((value) => typeof value === 'number' && Number.isFinite(value));
  const summaryAvailable = totalConfirmed && Boolean(summaryCurrency)
    && validSummaryAmounts([summary.startBalance, summary.income, summary.expense, summary.endBalance])
    && summary.bySource.every((row) => validSummaryAmounts([row.startBalance, row.income, row.expense, row.endBalance]));
  const formatSummaryAmount = (amount: number | null) => summaryAvailable && amount !== null
    ? `${formatMoney(amount)} ${summaryCurrency}`
    : totalConfirmed && summary.currencyStatus === 'empty' && amount === 0 ? '0,00' : '—';

  const journalActionBusy =
    moneyOperationsExporting
    || moneyOperationsPdfExporting
    || moneyOperationsExcelExporting
    || moneyOperationsPrinting;

  useEffect(() => {
    if (!journalActionsOpen) {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (journalActionsRef.current && target && !journalActionsRef.current.contains(target)) {
        setJournalActionsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [journalActionsOpen]);

  const handleExportCsv = async () => {
    if (!canExportJournal) {
      toast.error('У роли нет права на выгрузку денежного журнала.', 'Журнал денег');
      return;
    }

    setMoneyOperationsExporting(true);
    try {
      const { blob, fileName } = await apiService.exportMoneyOperationsCsv({
        from,
        to,
        source: apiSource,
        direction: directionFilter === 'all' ? undefined : directionFilter,
        accountingType: accountingTypeFilter === 'all' ? undefined : accountingTypeFilter,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
        accountName: accountName || undefined,
        categoryName: categoryName.trim() || undefined,
        ...expenseSlice,
        turnoverCurrency,
        search: effectiveSearch,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || 'money-operations.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success('Журнал экспортирован в CSV.', 'Журнал денег');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось экспортировать журнал в CSV.');
      toast.error(message, 'Журнал денег');
    } finally {
      setMoneyOperationsExporting(false);
    }
  };

  const handleExportPdf = async () => {
    if (!canExportJournal) {
      toast.error('У роли нет права на выгрузку денежного журнала.', 'Журнал денег');
      return;
    }

    setMoneyOperationsPdfExporting(true);
    try {
      const { blob, fileName } = await apiService.exportMoneyOperationsPdf({
        from,
        to,
        source: apiSource,
        direction: directionFilter === 'all' ? undefined : directionFilter,
        accountingType: accountingTypeFilter === 'all' ? undefined : accountingTypeFilter,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
        accountName: accountName || undefined,
        categoryName: categoryName.trim() || undefined,
        ...expenseSlice,
        turnoverCurrency,
        search: effectiveSearch,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || 'money-operations.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success('Журнал экспортирован в PDF.', 'Журнал денег');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось экспортировать журнал в PDF.');
      toast.error(message, 'Журнал денег');
    } finally {
      setMoneyOperationsPdfExporting(false);
    }
  };

  const handleExportExcel = async () => {
    if (!canExportJournal) {
      toast.error('У роли нет права на выгрузку денежного журнала.', 'Журнал денег');
      return;
    }

    setMoneyOperationsExcelExporting(true);
    try {
      const { blob, fileName } = await apiService.exportMoneyOperationsExcel({
        from,
        to,
        source: apiSource,
        direction: directionFilter === 'all' ? undefined : directionFilter,
        accountingType: accountingTypeFilter === 'all' ? undefined : accountingTypeFilter,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
        accountName: accountName || undefined,
        categoryName: categoryName.trim() || undefined,
        ...expenseSlice,
        turnoverCurrency,
        search: effectiveSearch,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || 'money-operations.xls';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success('Журнал экспортирован в Excel.', 'Журнал денег');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось экспортировать журнал в Excel.');
      toast.error(message, 'Журнал денег');
    } finally {
      setMoneyOperationsExcelExporting(false);
    }
  };

  const handlePrintJournal = async () => {
    if (!canExportJournal) {
      toast.error('У роли нет права на печать денежного журнала.', 'Журнал денег');
      return;
    }

    setMoneyOperationsPrinting(true);
    try {
      const html = await apiService.getMoneyOperationsPrintHtml({
        from,
        to,
        source: apiSource,
        direction: directionFilter === 'all' ? undefined : directionFilter,
        accountingType: accountingTypeFilter === 'all' ? undefined : accountingTypeFilter,
        moneyAccountId: moneyAccountId === '' ? undefined : moneyAccountId,
        accountName: accountName || undefined,
        categoryName: categoryName.trim() || undefined,
        ...expenseSlice,
        turnoverCurrency,
        search: effectiveSearch,
      });
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось открыть печатную форму журнала.');
      toast.error(message, 'Журнал денег');
    } finally {
      setMoneyOperationsPrinting(false);
    }
  };

  const handlePrintCashOrder = async (cashOrderId: number) => {
    try {
      const html = await apiService.getCashOrderPrintHtml(cashOrderId);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось открыть печатную форму кассового ордера.');
      toast.error(message, 'Касса');
    }
  };

  const handleOpenCashOrder = async (cashOrderId: number) => {
    const owner = captureCashOrderView();
    if (!owner) return;
    const request = ++cashOrderOpenRequest.current;
    const isCurrent = () => owner.isCurrent() && request === cashOrderOpenRequest.current;
    try {
      const order = await apiService.getCashOrder(cashOrderId);
      if (!isCurrent()) return;
      setSelectedCashOrder(order);
      setCashOrderModalOpen(true);
    } catch (error) {
      if (!isCurrent()) return;
      const message = extractDisplayErrorMessage(error, 'Не удалось открыть карточку кассового ордера.');
      toast.error(message, 'Касса');
    }
  };

  const dismissCashOrderRecovery = (requestId: string) => {
    setPendingDocumentCreation(cashOrderRecoveryScope, requestId, false);
    setCashOrderRecoveryMessage(null);
    refreshCashOrderRecovery(revision => revision + 1);
  };

  const recoverCashOrderCreation = async (requestId: string) => {
    if (!cashOrderRecoveryScope || cashOrderModalOpen || modalOpen) return;
    const operation = cashOrderRecoveryOwner.begin('recover');
    if (!operation) return;
    const request = ++cashOrderOpenRequest.current;
    const isCurrent = () => operation.isCurrent() && request === cashOrderOpenRequest.current;
    setCashOrderRecoveryMessage(null);
    try {
      const saved = await apiService.getCashOrderCreationResult(requestId);
      if (!isCurrent()) return;
      if (!saved) {
        setCashOrderRecoveryMessage({ scope: cashOrderRecoveryScope, text: 'Сохранение пока не подтверждено. Результат можно проверить ещё раз.' });
        return;
      }
      dismissCashOrderRecovery(requestId);
      setSelectedCashOrder(saved);
      setCashOrderModalOpen(true);
      setCashOrdersRefreshKey(value => value + 1);
    } catch (error) {
      if (!isCurrent()) return;
      setCashOrderRecoveryMessage({
        scope: cashOrderRecoveryScope,
        text: isHttpErrorStatus(error, 404) ? 'Сохранённый ордер недоступен или уже удалён.'
          : extractDisplayErrorMessage(error, 'Не удалось проверить сохранение ордера.'),
      });
    } finally {
      operation.finish();
    }
  };

  const handleCreateStandaloneCashOrder = () => {
    if (!canCreateMoneyOperations) {
      toast.error('У вас нет прав на создание кассового ордера.', 'Касса');
      return;
    }

    cashOrderOpenRequest.current += 1;
    const cashAccountName = accountName || selectedMoneyAccount?.name || '';
    const draft: CashOrder = {
      id: 0,
      // Пустой номер позволяет серверу назначить следующий номер ПКО/РКО при создании.
      number: '',
      type: 'Incoming',
      status: 'Draft',
      date: todayYMDInTimeZone(profileTimeZoneId),
      amount: 0,
      currency: selectedMoneyAccount && (!accountName || selectedMoneyAccount.name === accountName)
        ? selectedMoneyAccount.currency?.trim() || '' : '',
      clientId: null,
      clientName: null,
      paymentId: null,
      moneyOperationId: null,
      invoiceId: null,
      account: cashAccountName,
      selectedMoneyAccountId: selectedMoneyAccount?.source === 'Cash' && canUseMoneyAccountForNewOperation(selectedMoneyAccount)
        && (!accountName || selectedMoneyAccount.name === accountName) ? selectedMoneyAccount.id : null,
      payerName: '',
      receiverName: cashAccountName,
      basis: '',
      appendix: '',
      comment: '',
      cancelledAt: null,
      cancelledReason: null,
      createdAt: new Date().toISOString(),
      updatedAt: null,
    };

    setSelectedCashOrder(draft);
    setCashOrderModalOpen(true);
  };

  const handleSaveCashOrder = async (payload: CashOrder) => {
    const canSaveCashOrder = payload.id > 0 ? canEditMoneyOperations : canCreateMoneyOperations;
    if (!canSaveCashOrder) {
      toast.error('У вас нет прав на сохранение кассового ордера.', 'Касса');
      return;
    }

    setCashOrderSaving(true);
    try {
      const isNewOrder = payload.id <= 0;
      let updated: CashOrder;
      let recovered = false;
      if (isNewOrder) {
        if (!selectedCashOrder) throw new Error('Снова откройте карточку кассового ордера.');
        if (cashOrderCreateAttempt.current?.draft !== selectedCashOrder) {
          cashOrderCreateAttempt.current = { draft: selectedCashOrder, requestId: createClientRequestId() };
        }
        const { recoveredCreate, ...order } = await apiService.createCashOrder({
          ...payload, createRequestId: cashOrderCreateAttempt.current.requestId,
        });
        updated = order;
        recovered = recoveredCreate === true;
        cashOrderCreateAttempt.current = null;
      } else {
        updated = await apiService.updateCashOrder(payload.id, payload);
      }
      setSelectedCashOrder(updated);
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      const message = recovered ? 'Открыт ранее сохранённый ордер. Проверьте его реквизиты.'
        : isNewOrder ? 'Кассовый ордер создан.' : 'Кассовый ордер сохранён.';
      toast.success(message, 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить кассовый ордер.');
      toast.error(message, 'Касса');
      throw new Error(message);
    } finally {
      setCashOrderSaving(false);
    }
  };

  const handleCancelCashOrder = async (order: CashOrder, reason?: string) => {
    if (!canEditMoneyOperations) {
      toast.error('У вас нет прав на отмену кассового ордера.', 'Касса');
      return;
    }

    setCashOrderSaving(true);
    try {
      const cancelled = await apiService.cancelCashOrder(order.id, reason);
      setSelectedCashOrder(cancelled);
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      toast.success('Кассовый ордер отменён.', 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось отменить кассовый ордер.');
      toast.error(message, 'Касса');
      throw new Error(message);
    } finally {
      setCashOrderSaving(false);
    }
  };

  const handlePostCashOrder = async (order: CashOrder) => {
    if (!canEditMoneyOperations) {
      toast.error('У вас нет прав на проведение кассового ордера.', 'Касса');
      return;
    }

    setCashOrderSaving(true);
    try {
      const posted = await apiService.postCashOrder(order.id, order.updatedAt ?? order.createdAt);
      setSelectedCashOrder(posted);
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      toast.success('Кассовый ордер проведён.', 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось провести кассовый ордер.');
      toast.error(message, 'Касса');
      throw new Error(message);
    } finally {
      setCashOrderSaving(false);
    }
  };

  const handleDeleteCashOrder = async (order: CashOrder) => {
    if (!canDeleteMoneyOperations) {
      toast.error('У вас нет прав на удаление кассового ордера.', 'Касса');
      return;
    }

    setCashOrderSaving(true);
    try {
      await apiService.deleteCashOrder(order.id);
      setSelectedCashOrder(null);
      setCashOrderModalOpen(false);
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      toast.success('Черновик кассового ордера удалён.', 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось удалить кассовый ордер.');
      toast.error(message, 'Касса');
      throw new Error(message);
    } finally {
      setCashOrderSaving(false);
    }
  };

  const handleCopyCashOrder = async (order: CashOrder) => {
    if (!canEditMoneyOperations) {
      toast.error('У вас нет прав на копирование кассового ордера.', 'Касса');
      return;
    }

    setCashOrderSaving(true);
    try {
      const copied = await apiService.copyCashOrder(order.id);
      setSelectedCashOrder(copied);
      setCashOrdersRefreshKey((value) => value + 1);
      await reload();
      toast.success(`Создана копия кассового ордера ${copied.number}.`, 'Касса');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось скопировать кассовый ордер.');
      toast.error(message, 'Касса');
      throw new Error(message);
    } finally {
      setCashOrderSaving(false);
    }
  };

  const handleDownloadCashOrderPdf = async (cashOrderId: number) => {
    try {
      const blob = await apiService.downloadCashOrderPdf(cashOrderId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedCashOrder?.number ?? `cash-order-${cashOrderId}`}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось скачать PDF кассового ордера.');
      toast.error(message, 'Касса');
      throw new Error(message);
    }
  };

  const handleDownloadCashOrderWord = async (cashOrderId: number) => {
    try {
      const blob = await apiService.downloadCashOrderWord(cashOrderId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedCashOrder?.number ?? `cash-order-${cashOrderId}`}.docx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось скачать Word кассового ордера.');
      toast.error(message, 'Касса');
      throw new Error(message);
    }
  };

  const handleCreateCashOrder = async (item: MoneyOperation) => {
    if (!canCreateMoneyOperations) {
      toast.error('У вас нет прав на создание кассового ордера.', 'Касса');
      return;
    }

    if (!item.relatedPaymentId && item.id <= 0) return;

    const creation = beginCashOrderCreation('create');
    if (!creation) return;
    const request = ++cashOrderOpenRequest.current;
    try {
      const order = item.relatedPaymentId
        ? await apiService.createCashOrderFromPayment(item.relatedPaymentId)
        : await apiService.createCashOrderFromMoneyOperation(item.id);
      if (!creation.isCurrent()) return;
      if (permissions.payments.canView && !cashOrderModalOpen && request === cashOrderOpenRequest.current) {
        setSelectedCashOrder(order);
        setCashOrderModalOpen(true);
      }
      toast.success(`Создан кассовый ордер ${order.number}.`, 'Касса');
      setCashOrdersRefreshKey((value) => value + 1);
      await reloadJournalRef.current();
    } catch (error) {
      if (!creation.isCurrent()) return;
      const message = extractDisplayErrorMessage(error, 'Не удалось создать кассовый ордер.');
      toast.error(message, 'Касса');
    } finally {
      creation.finish();
    }
  };

  const handleBankStatementFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const scope = bankStatementPickerScopeRef.current;
    bankStatementPickerScopeRef.current = null;
    if (!file || bankImportInFlightRef.current) return;
    if (!scope?.target || !isCurrentBankImportScope(scope)) {
      toast.error('Выбранный счёт или права изменились. Нажмите «Загрузить выписку» и выберите файл заново.', 'Выписка банка');
      return;
    }

    bankImportInFlightRef.current = true;
    setBankStatementImporting(true);
    setBankStatementImportResult(null);
    try {
      const result = await apiService.importBankStatement(file, scope.target);
      if (!isCurrentBankImportScope(scope)) return;
      setBankStatementImportResult({
        batchId: result.batchId ?? null,
        rowsRead: result.rowsRead,
        created: result.created,
        skipped: result.skipped,
        errors: result.errors ?? [],
        operations: result.operations ?? [],
      });
      toast.success(`Создано операций: ${result.created}. Пропущено: ${result.skipped}.`, 'Выписка банка');
      await reloadJournalRef.current();
      if (!isCurrentBankImportScope(scope)) return;
      setShowBankImportsJournal(true);
      setBankImportsRefreshKey((value) => value + 1);
      if (result.batchId) {
        await handleOpenBankImport(result.batchId, scope);
      }
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось загрузить банковскую выписку.');
      if (isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      bankImportInFlightRef.current = false;
      if (bankImportMountedRef.current) setBankStatementImporting(false);
    }
  };

  const handleOpenImportedOperation = async (
    operationId: number, batch?: BankStatementImportBatchDetail, action: BankImportRowAction = 'edit', originRow?: BankImportRow,
  ) => {
    const readOnly = action === 'result' || action === 'history';
    if (!permissions.payments.canView || (!readOnly && !canEditMoneyOperations) || operationId <= 0
      || (action === 'history' && !canOpenLinkedAccounts)) return;
    const scope = bankImportScopeRef.current;
    const request = ++bankImportDetailRequestRef.current;
    bankImportDetailAbortRef.current?.abort();
    const abort = new AbortController();
    bankImportDetailAbortRef.current = abort;
    if (action === 'history') bankImportHistoryAbortRef.current = abort;
    setBankImportDetailsLoading(false);
    setBankImportOpeningOperationId(operationId);
    try {
      const operation = await apiService.getMoneyOperation(operationId, abort.signal);
      if (abort.signal.aborted || request !== bankImportDetailRequestRef.current || !isCurrentBankImportScope(scope)) return;
      if (!operation || operation.id !== operationId || operation.source !== 'Bank') {
        throw new Error('Операция недоступна для уточнения. Обновите карточку выписки.');
      }
      if (batch?.moneyAccountId != null && operation.moneyAccountId !== batch.moneyAccountId) {
        throw new Error('Счёт операции изменился. Обновите карточку выписки перед уточнением.');
      }
      const rememberRow = () => {
        bankImportReturnFocus.current = batch && originRow
          ? { scope, batchId: batch.id, rowId: originRow.id, rowNumber: originRow.rowNumber, action }
          : null;
      };
      if (readOnly) {
        if ((action === 'result' && operation.matchStatus !== 'Matched')
          || (action === 'history' && operation.accountingType !== 'Fact')
          || operation.isInternalTransfer || operation.isReadonly
          || (operation.direction !== 'Income' && operation.direction !== 'Expense')) {
          throw new Error('Состояние сверки изменилось. Обновите карточку выписки.');
        }
        rememberRow();
        setImportReconciliationResult({ operation, scope, showReversals: action === 'history' });
        return;
      }
      if (action === 'invoice' && (operation.isInternalTransfer || operation.accountingType !== 'Fact'
        || (operation.direction !== 'Income' && operation.direction !== 'Expense'))) {
        throw new Error('Для сверки со счётом выберите фактическое поступление или списание.');
      }
      if (action === 'invoice' && (isAppliedToInvoice(operation) || operation.isInvoiceLinkProtected)) {
        throw new Error('Операция уже сверена. Чтобы посмотреть привязку, нажмите «Открыть операцию».');
      }
      if (action === 'invoice' && operation.currency?.trim().toUpperCase() !== 'RUB') {
        throw new Error('Для сверки со счётом нужна подтверждённая валюта RUB.');
      }
      if (action === 'transfer' || operation.isInternalTransfer) {
        if (!canReviewTransferPair(operation)) {
          throw new Error('Для подтверждения перевода нужна фактическая операция с денежным счётом. Сверенные счета и авансы разбираются отдельно.');
        }
        rememberRow();
        setTransferPair({ operation, scope, batch });
        return;
      }
      if (isProtectedMoneyOperation(operation)) {
        throw new Error('Операция недоступна для уточнения. Обновите карточку выписки.');
      }
      rememberRow();
      bankImportOperationEditorRef.current = { scope, operationId, batchId: batch?.id ?? null,
        page: batch?.rowsPage ?? 1, search: batch?.rowsSearch ?? '',
        pendingReconciliationOnly: batch?.rowsPendingReconciliationOnly ?? false,
        needingAttentionOnly: batch?.rowsNeedingAttentionOnly ?? false, reconcileInvoices: action === 'invoice' };
      setEditingOperation(operation);
      setModalOpen(true);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось открыть импортированную операцию.');
      if (!abort.signal.aborted && request === bankImportDetailRequestRef.current && isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      if (bankImportHistoryAbortRef.current === abort) bankImportHistoryAbortRef.current = null;
      if (bankImportDetailAbortRef.current === abort) bankImportDetailAbortRef.current = null;
      if (request === bankImportDetailRequestRef.current && isCurrentBankImportScope(scope)) setBankImportOpeningOperationId(null);
    }
  };

  const handleOpenBankImport = async (batchId: number, scope = bankImportScopeRef.current, page = 1, search = '',
    pendingOnly = false, needingAttentionOnly = false, restoringView = false) => {
    const request = ++bankImportDetailRequestRef.current;
    bankImportDetailAbortRef.current?.abort();
    const abort = new AbortController();
    bankImportDetailAbortRef.current = abort;
    setBankImportOpeningOperationId(null);
    setBankImportDetailsLoading(true);
    try {
      const term = search.trim();
      const detail = needingAttentionOnly ? await apiService.getBankStatementImport(batchId, page, term, abort.signal, false, true)
        : pendingOnly ? await apiService.getBankStatementImport(batchId, page, term, abort.signal, true)
        : term ? await apiService.getBankStatementImport(batchId, page, term, abort.signal)
        : page === 1 ? await apiService.getBankStatementImport(batchId) : await apiService.getBankStatementImport(batchId, page);
      if (abort.signal.aborted || request !== bankImportDetailRequestRef.current || !isCurrentBankImportScope(scope)) return;
      const unconfirmedSelection = checkBankImportPage(detail, batchId, page, term, pendingOnly, needingAttentionOnly);
      if (unconfirmedSelection) {
        if (!restoringView) throw new Error(`${unconfirmedSelection} Обновите приложение и повторите действие.`);
        bankImportViewsRef.current.delete(batchId);
        toast.info('Сохранённый поиск и отбор сброшены. Загружаем все строки выписки.', 'Выписка банка');
        await handleOpenBankImport(batchId, scope);
        return;
      }
      const total = detail.rowsMatched ?? detail.rowsTotal;
      const lastPage = total !== undefined && detail.rowsPageSize
        ? Math.max(1, Math.ceil(total / detail.rowsPageSize)) : page;
      if (page > lastPage) {
        await handleOpenBankImport(batchId, scope, lastPage, term, pendingOnly, needingAttentionOnly, restoringView);
        return;
      }
      if (selectedBankImport?.id !== batchId) setBankImportRowSearch(term);
      setSelectedBankImport(detail);
      setBankImportRefreshReason(null);
    } catch (openError) {
      const message = extractDisplayErrorMessage(openError, 'Не удалось открыть импорт выписки.');
      if (!abort.signal.aborted && request === bankImportDetailRequestRef.current && isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      if (bankImportDetailAbortRef.current === abort) bankImportDetailAbortRef.current = null;
      if (request === bankImportDetailRequestRef.current && isCurrentBankImportScope(scope)) setBankImportDetailsLoading(false);
    }
  };

  const reopenBankImport = (batchId: number) => {
    const view = bankImportViewsRef.current.get(batchId);
    return handleOpenBankImport(batchId, bankImportScopeRef.current, view?.rowsPage, view?.rowsSearch ?? '',
      view?.rowsPendingReconciliationOnly, view?.rowsNeedingAttentionOnly, Boolean(view));
  };

  const refreshBankImportAfterReconciliation = (editor: BankImportOperationEditor, reason: 'saved' | 'unconfirmed' | 'changed') => {
    if (editor.batchId == null || !isCurrentBankImportScope(editor.scope)) return;
    setBankImportRefreshReason(reason);
    return handleOpenBankImport(editor.batchId, editor.scope, editor.page, editor.search,
      editor.pendingReconciliationOnly, editor.needingAttentionOnly);
  };

  const refreshAfterTransferChange = (pair: NonNullable<typeof activeTransferPair>, reason: 'saved' | 'unconfirmed') => {
    if (!isCurrentBankImportScope(pair.scope)) return;
    void reload();
    const batch = pair.batch;
    if (batch) {
      setBankImportRefreshReason(reason);
      void handleOpenBankImport(batch.id, pair.scope, batch.rowsPage ?? 1, batch.rowsSearch ?? '',
        batch.rowsPendingReconciliationOnly, batch.rowsNeedingAttentionOnly);
    }
  };

  const handleRollbackBankImport = async (batchId: number) => {
    const scope = bankImportScopeRef.current;
    const beforeConfirmation = bankImportDetailRequestRef.current;
    if (!canEditMoneyOperations) {
      toast.error('У вас нет прав на откат импорта выписки.', 'Выписка банка');
      return;
    }

    const approved = await confirm({
      title: 'Откатить импорт выписки?',
      description: 'Будут удалены только несверенные операции без связанных кассовых ордеров.',
      confirmLabel: 'Откатить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved || !isCurrentBankImportScope(scope) || beforeConfirmation !== bankImportDetailRequestRef.current) return;

    const request = ++bankImportDetailRequestRef.current;
    bankImportDetailAbortRef.current?.abort();
    setBankImportDetailsLoading(false);
    setBankImportRollbackLoading(true);
    try {
      const result = await apiService.rollbackBankStatementImport(batchId);
      if (!isCurrentBankImportScope(scope)) return;
      toast.success(
        `Откат импорта: удалено операций ${result.deletedOperations}, пропущено строк ${result.skippedRows}.`,
        'Выписка банка',
      );
      await reload();
      if (!isCurrentBankImportScope(scope)) return;
      setBankImportsRefreshKey((value) => value + 1);
      if (selectedBankImport?.id === batchId && request === bankImportDetailRequestRef.current) {
        await handleOpenBankImport(batchId, scope, 1, selectedBankImport.rowsSearch ?? '', selectedBankImport.rowsPendingReconciliationOnly,
          selectedBankImport.rowsNeedingAttentionOnly);
      }
    } catch (rollbackError) {
      const message = extractDisplayErrorMessage(rollbackError, 'Не удалось откатить импорт выписки.');
      if (isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      setBankImportRollbackLoading(false);
    }
  };

  const handleReprocessBankImport = async (batchId: number) => {
    const scope = bankImportScopeRef.current;
    if (!canCreateMoneyOperations) {
      toast.error('У вас нет прав на повторную обработку выписки.', 'Выписка банка');
      return;
    }

    const request = ++bankImportDetailRequestRef.current;
    bankImportDetailAbortRef.current?.abort();
    setBankImportDetailsLoading(false);
    setBankImportReprocessLoading(true);
    try {
      const result = await apiService.reprocessBankStatementImport(batchId);
      if (!isCurrentBankImportScope(scope)) return;
      setBankStatementImportResult({
        batchId: result.batchId ?? null,
        rowsRead: result.rowsRead,
        created: result.created,
        skipped: result.skipped,
        errors: result.errors ?? [],
        operations: result.operations ?? [],
      });
      toast.success(`Повторная обработка: создано ${result.created}, пропущено ${result.skipped}.`, 'Выписка банка');
      await reload();
      if (!isCurrentBankImportScope(scope)) return;
      setBankImportsRefreshKey((value) => value + 1);
      if (request === bankImportDetailRequestRef.current) {
        const currentBatch = selectedBankImport?.id === batchId ? selectedBankImport : null;
        await handleOpenBankImport(batchId, scope, 1, currentBatch?.rowsSearch ?? '', currentBatch?.rowsPendingReconciliationOnly,
          currentBatch?.rowsNeedingAttentionOnly);
      }
    } catch (reprocessError) {
      const message = extractDisplayErrorMessage(reprocessError, 'Не удалось повторно обработать импорт выписки.');
      if (isCurrentBankImportScope(scope)) toast.error(message, 'Выписка банка');
    } finally {
      setBankImportReprocessLoading(false);
    }
  };

  const renderCell = (item: MoneyOperation, columnKey: MoneyOperationColumnKey) => {
    switch (columnKey) {
      case 'date':
        return formatDate(item.date);
      case 'source':
        return SOURCE_LABELS[item.source];
      case 'journalStatus':
        return renderJournalStatusBadge(item);
      case 'recognitionDate':
        return item.recognitionDate ? formatDate(item.recognitionDate) : '—';
      case 'income':
        return (
          <span className="text-emerald-600">
            {item.direction === 'Income' ? `${formatMoney(item.amount)} ${moneyBalanceCurrencyLabel(item.currency ?? null)}` : '—'}
          </span>
        );
      case 'expense':
        return (
          <span className="text-red-600">
            {item.direction === 'Expense' ? `${formatMoney(item.amount)} ${moneyBalanceCurrencyLabel(item.currency ?? null)}` : '—'}
          </span>
        );
      case 'vatRate':
        return item.vatRate === null || item.vatRate === undefined ? '—' : `${formatMoney(item.vatRate)}%`;
      case 'vatAmount':
        return item.vatAmount === null || item.vatAmount === undefined ? '—' : `${formatMoney(item.vatAmount)} ${moneyBalanceCurrencyLabel(item.currency ?? null)}`;
      case 'currency':
        return moneyBalanceCurrencyLabel(item.currency ?? null);
      case 'accountName':
        return item.accountName && canOpenLinkedAccounts ? (
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className="text-blue-600 underline-offset-2 hover:underline">
            {item.accountName}
          </button>
        ) : (
          item.accountName ?? '—'
        );
      case 'counterpartyName':
        return item.counterpartyName ?? '—';
      case 'responsibleName':
        return item.responsibleName ?? '—';
      case 'projectName':
        return item.projectName && canOpenLinkedClients ? (
          <button
            type="button"
            onClick={() => setActiveTab('clients')}
            className="text-blue-600 underline-offset-2 hover:underline">
            {item.projectName}
          </button>
        ) : (
          item.projectName ?? '—'
        );
      case 'salesPointName':
        return item.salesPointName ?? '—';
      case 'directionName':
        return item.directionName ?? '—';
      case 'paymentPriority':
        return item.paymentPriority ?? '—';
      case 'purpose':
        return (
          <div className="line-clamp-3 text-slate-700" title={item.purpose ?? undefined}>
            {item.purpose ?? '—'}
          </div>
        );
      case 'paidAccountName':
        return item.linkedInvoiceId && openLinkedInvoice ? (
          <button
            type="button"
            onClick={() => openLinkedInvoice(item.linkedInvoiceId!, item.direction === 'Expense' ? 'Expense' : 'Income')}
            className="text-blue-600 underline-offset-2 hover:underline">
            {item.paidAccountName || item.linkedInvoiceNumber || `Счёт ${item.linkedInvoiceId}`}
          </button>
        ) : (
          item.paidAccountName ?? '—'
        );
      case 'linkedContractNumber':
        return item.linkedContractNumber ?? '—';
      case 'linkedActNumber':
        return item.linkedActNumber ?? '—';
      case 'matchStatus':
        return renderMatchStatusBadge(item, openLinkedInvoice, handleEdit);
      case 'attachmentSummary':
        return item.attachmentSummary ? (
          <div className="line-clamp-2 text-slate-700" title={item.attachmentSummary}>
            {item.attachmentSummary}
          </div>
        ) : (
          '—'
        );
      case 'categoryName':
        return item.categoryName ?? '—';
      case 'cashOrder':
        if (item.cashOrderNumber) {
          return (
            <button
              type="button"
              onClick={() => item.cashOrderId && void handleOpenCashOrder(item.cashOrderId)}
              className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
              title="Открыть карточку кассового ордера">
              <ReceiptText className="h-3.5 w-3.5" />
              <span className="inline-flex flex-col items-start leading-tight">
                <span>{item.cashOrderNumber}</span>
                {item.cashOrderDate && (
                  <span className="text-[11px] font-normal text-emerald-600">
                    {formatDate(item.cashOrderDate)}
                  </span>
                )}
              </span>
            </button>
          );
        }

        if (item.canCreateCashOrder) {
          return (
            <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">
              Нет приходного кассового ордера
            </span>
          );
        }

        return '—';
      default:
        return '—';
    }
  };

  const pageFiltersKey = JSON.stringify([
    accountName,
    accountingTypeFilter,
    categoryName,
    effectiveSearch,
    directionFilter,
    expenseSlice,
    turnoverCurrency,
    from,
    moneyAccountId,
    pageSize,
    source,
    to,
    totalSourceFilter,
  ]);
  const previousPageFilters = useRef(pageFiltersKey);
  useEffect(() => {
    if (previousPageFilters.current === pageFiltersKey) return;
    previousPageFilters.current = pageFiltersKey;
    setPage(1);
  }, [pageFiltersKey]);

  useEffect(() => {
    if (totalConfirmed && page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalConfirmed, totalPages]);

  const reloadDistributionOperation = async (signal: AbortSignal) => {
    if (!editingOperation || !canEditMoneyOperations) return;
    const scope = bankImportScopeRef.current;
    const importEditor = bankImportOperationEditorRef.current;
    const operation = await apiService.getMoneyOperation(editingOperation.id, signal);
    if (signal.aborted) throw new Error('Не удалось обновить операцию. Повторите попытку.');
    if (!isCurrentBankImportScope(scope) || bankImportOperationEditorRef.current !== importEditor) return;
    if (operation?.id !== editingOperation.id || operation.source !== 'Bank' || isProtectedMoneyOperation(operation)
      || (importEditor && operation.moneyAccountId !== editingOperation.moneyAccountId)
      || (importEditor?.reconcileInvoices && (operation.accountingType !== 'Fact'
        || (operation.direction !== 'Income' && operation.direction !== 'Expense')))) {
      throw new Error('Операция больше недоступна в этой форме. Закройте её и обновите список.');
    }
    if (importEditor?.reconcileInvoices && (isAppliedToInvoice(operation) || operation.isInvoiceLinkProtected)) {
      bankImportOperationEditorRef.current = null;
      setModalOpen(false);
      setEditingOperation(null);
      setImportReconciliationResult({ operation, scope, showReversals: false });
      void refreshBankImportAfterReconciliation(importEditor, 'changed');
      return;
    }
    setEditingOperation(operation);
  };

  const savePreparedMoneyOperation = async (prepared: MoneyOperationDraft, verification?: UnconfirmedInvoiceReconciliation) => {
    const importEditor = bankImportOperationEditorRef.current;
    const scope = bankImportScopeRef.current;
    const isCurrentImportEditor = () => isCurrentBankImportScope(scope) && (!importEditor
      || (bankImportOperationEditorRef.current === importEditor && editingOperation?.id === importEditor.operationId));
    if (!isCurrentImportEditor()) return;
    if (editingOperation ? !canEditMoneyOperations : !canCreateMoneyOperations) {
      toast.error('У вас нет прав на сохранение операции денег.', 'Деньги');
      return;
    }

    setSaving(true);
    try {
      if (verification) {
        if (editingOperation?.id !== verification.operationId) return;
        const confirmed = await confirmSavedDistribution(verification.operationId, verification.shares, verification.overpayment);
        if (!isCurrentImportEditor()) return;
        if (!confirmed) throw verification;
        await reload();
        if (!isCurrentImportEditor()) return;
        toast.success(verification.shares.length > 1 ? 'Операция распределена по счетам.' : 'Операция сверена со счётом.', 'Деньги');
      } else if (editingOperation && prepared.invoiceReversal) {
        const result = await apiService.reverseMoneyOperationInvoiceDistribution(editingOperation.id, prepared.invoiceReversal);
        if (result?.operationId !== editingOperation.id || result.requestId !== prepared.invoiceReversal.requestId
          || !result.reversedAtUtc) {
          throw new Error('Не удалось подтвердить отмену. Повторите запрос с той же причиной.');
        }
        if (!isCurrentImportEditor()) return;
        await reload();
        if (!isCurrentImportEditor()) return;
        toast.success('Распределение отменено. Операцию можно сверить заново.', 'Деньги');
      } else if (editingOperation && prepared.invoiceDistribution) {
        const operationId = editingOperation.id;
        const shares = prepared.invoiceDistribution;
        let confirmed = false;
        try {
          const result = await apiService.distributeMoneyOperationInvoices(operationId, {
            expectedUpdatedAt: editingOperation.updatedAt ?? null,
            shares,
          });
          confirmed = result?.operationId === operationId && Array.isArray(result.shares)
            && result.shares.length === shares.length
            && shares.every(share => result.shares.some(saved => saved?.invoiceId === share.invoiceId && saved.amount === share.amount));
        } catch (error) {
          if (!isUncertainSaveOutcome(error)) throw error;
        }
        if (!isCurrentImportEditor()) return;
        if (!confirmed && !await confirmSavedDistribution(operationId, shares)) {
          throw new UnconfirmedInvoiceReconciliation(operationId, shares);
        }
        if (!isCurrentImportEditor()) return;
        await reload();
        if (!isCurrentImportEditor()) return;
        toast.success('Операция распределена по счетам.', 'Деньги');
      } else if (editingOperation) {
        const operationId = editingOperation.id;
        const reconcileInvoice = importEditor?.reconcileInvoices === true;
        let expectedResult: UnconfirmedInvoiceReconciliation | undefined;
        if (reconcileInvoice) {
          const amount = exactMoneyCents(editingOperation.amount);
          const outstandingAmount = prepared.expectedInvoiceOutstanding ?? NaN;
          const outstanding = exactMoneyCents(outstandingAmount);
          const invoiceId = prepared.linkedInvoiceId;
          if (!invoiceId || !Number.isSafeInteger(invoiceId) || invoiceId <= 0
            || amount === null || outstanding === null || amount <= 0n || outstanding <= 0n) {
            throw new Error('Проверьте сумму операции и остаток по выбранному счёту перед сверкой.');
          }
          const coversOutstanding = amount >= outstanding;
          expectedResult = new UnconfirmedInvoiceReconciliation(
            operationId, [{ invoiceId, amount: coversOutstanding ? outstandingAmount : editingOperation.amount }],
            coversOutstanding ? amount - outstanding : 0n,
          );
        }
        try {
          await apiService.updateMoneyOperation(operationId, {
            ...prepared,
            updatedAt: editingOperation.updatedAt ?? null,
          });
        } catch (error) {
          if (!reconcileInvoice || !isUncertainSaveOutcome(error)) throw error;
        }
        if (!isCurrentImportEditor()) return;
        // The write response identifies the link but does not contain the allocated amounts or overpayment.
        if (expectedResult) {
          const confirmed = await confirmSavedDistribution(operationId, expectedResult.shares, expectedResult.overpayment);
          if (!isCurrentImportEditor()) return;
          if (!confirmed) throw expectedResult;
        }
        await reload();
        if (!isCurrentImportEditor()) return;
        toast.success(importEditor?.reconcileInvoices ? 'Операция сверена со счётом.' : 'Операция обновлена.', 'Деньги');
      } else if (prepared.direction === 'Transfer') {
        await apiService.createMoneyOperationTransfer({
          sourceMoneyAccountId: prepared.moneyAccountId ?? 0,
          targetMoneyAccountId: prepared.transferTargetMoneyAccountId ?? 0,
          amount: prepared.amount,
          currency: prepared.currency ?? null,
          date: prepared.date,
          recognitionDate: prepared.recognitionDate,
          paymentOrderNumber: prepared.paymentOrderNumber ?? null,
          purpose: prepared.purpose ?? null,
          responsibleUserId: prepared.responsibleUserId ?? null,
        });
        toast.success('Перевод между счетами создан.', 'Деньги');
        if (source !== 'Total' && page !== 1) {
          setPage(1);
        } else {
          await reload();
        }
      } else {
        await apiService.createMoneyOperation({
          ...prepared,
          id: 0,
          createdAt: new Date().toISOString(),
        });
        toast.success('Операция создана.', 'Деньги');
        if (source !== 'Total' && page !== 1) {
          setPage(1);
        } else {
          await reload();
        }
      }
      if (importEditor && isCurrentImportEditor()) {
        await refreshBankImportAfterReconciliation(importEditor, 'saved');
      }
      if (!isCurrentImportEditor()) return;
      bankImportOperationEditorRef.current = null;
      setModalOpen(false);
      setEditingOperation(null);
    } catch (error) {
      if (!isCurrentImportEditor()) return;
      const message = extractDisplayErrorMessage(error, prepared.invoiceReversal
        ? 'Не удалось отменить распределение.' : 'Не удалось сохранить операцию.');
      toast.error(message, 'Деньги');
      if (editingOperation && isHttpErrorStatus(error, 409)) {
        await reload();
      }
      throw error;
    } finally {
      setSaving(false);
    }
  };

  const prepareMoneyOperationForSave = (payload: MoneyOperationDraft): MoneyOperationDraft => {
    const normalizedRecognitionDate =
      payload.recognitionDate && payload.recognitionDate.trim() !== '' ? payload.recognitionDate : null;
    const normalizedDate = fromInputToApiDate(payload.date) ?? payload.date;
    const normalizedPaidAmount = Number.isFinite(payload.paidAmount ?? NaN) ? payload.paidAmount : null;
    const normalizedLinkedInvoiceId =
      Number.isFinite(payload.linkedInvoiceId ?? NaN) && (payload.linkedInvoiceId ?? 0) > 0
        ? payload.linkedInvoiceId
        : null;
    const selectedCategory = findCategoryOption(categoryDictionaryOptions, payload.direction, payload.categoryName);

    return {
      ...payload,
      source: apiSource ?? payload.source,
      date: normalizedDate,
      recognitionDate: normalizedRecognitionDate,
      paidAmount: normalizedPaidAmount,
      incomeTypeId: selectedCategory?.id ?? payload.incomeTypeId ?? null,
      categoryName: selectedCategory ? null : payload.categoryName,
      linkedInvoiceId: normalizedLinkedInvoiceId,
      matchStatus: payload.matchStatus ?? (normalizedLinkedInvoiceId ? 'Matched' : 'None'),
    };
  };

  const handleSave = async (payload: MoneyOperationDraft, verification?: UnconfirmedInvoiceReconciliation) => {
    if (verification || payload.invoiceDistribution || payload.invoiceReversal) {
      await savePreparedMoneyOperation(payload, verification);
      return;
    }
    const prepared = prepareMoneyOperationForSave(payload);
    if (isUnallocatedAdvanceMoneyOperation(prepared) && !prepared.isAdvancePayment) {
      setPendingUnallocatedAdvanceOperation(prepared);
      return;
    }

    await savePreparedMoneyOperation(prepared);
  };

  const confirmUnallocatedAdvanceOperation = async () => {
    if (!pendingUnallocatedAdvanceOperation) return;

    const prepared = {
      ...pendingUnallocatedAdvanceOperation,
      isAdvancePayment: true,
      matchStatus:
        pendingUnallocatedAdvanceOperation.matchStatus === 'Ignored'
          ? pendingUnallocatedAdvanceOperation.matchStatus
          : ('ClarificationRequired' as MoneyOperation['matchStatus']),
      matchComment:
        pendingUnallocatedAdvanceOperation.matchComment?.trim() ||
        'Поступление не связано со счетом. Проверьте его как возможный нераспределенный аванс.',
    };

    setPendingUnallocatedAdvanceOperation(null);
    try {
      await savePreparedMoneyOperation(prepared);
    } catch {
      // The save handler reports the error and keeps the operation open.
    }
  };

  const handleEdit = (item: MoneyOperation) => {
    if (!canEditMoneyOperations) return;
    if (isProtectedMoneyOperation(item) || item.id <= 0) return;
    setEditingOperation(item);
    setModalOpen(true);
  };

  const handleDelete = (item: MoneyOperation) => {
    if (!canDeleteMoneyOperations) return;
    if (isProtectedMoneyOperation(item) || item.id <= 0) return;
    setConfirmDelete(item);
  };

  const renderTransferPairAction = (item: MoneyOperation) => {
    if (!canEditMoneyOperations || !canReviewTransferPair(item)) return null;
    const label = item.isInternalTransfer ? 'Открыть внутренний перевод' : 'Связать как внутренний перевод';
    return (
      <button type="button" aria-label={label} title={label} onClick={() => setTransferPair({ operation: item, scope: bankImportScopeRef.current })}
        className="rounded-md border border-slate-200 p-2 text-slate-600 hover:bg-slate-50">
        <Link2 className="h-4 w-4" />
      </button>
    );
  };

  const toggleOperationSelection = (id: number, checked: boolean) => {
    setSelectedOperationIds((current) => {
      if (checked) {
        return current.includes(id) ? current : [...current, id];
      }

      return current.filter((itemId) => itemId !== id);
    });
  };

  const toggleVisibleOperationsSelection = (checked: boolean) => {
    setSelectedOperationIds(checked ? selectableOperationIds : []);
  };

  const confirmDeleteOperation = async () => {
    if (!confirmDelete) return;
    if (!canDeleteMoneyOperations) {
      setConfirmDelete(null);
      return;
    }

    try {
      await apiService.deleteMoneyOperation(confirmDelete.id);
      toast.success('Операция удалена.', 'Деньги');
      setConfirmDelete(null);
      if (source !== 'Total' && items.length === 1 && page > 1) {
        setPage((prev) => Math.max(1, prev - 1));
      } else {
        await reload();
      }
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось удалить операцию.');
      toast.error(message, 'Деньги');
    }
  };

  const confirmBulkDeleteOperations = async () => {
    if (selectedOperationIds.length === 0) return;
    if (!canDeleteMoneyOperations) {
      setConfirmBulkDeleteOpen(false);
      return;
    }

    const idsToDelete = [...selectedOperationIds];
    try {
      await Promise.all(idsToDelete.map((id) => apiService.deleteMoneyOperation(id)));
      toast.success(`Удалено операций: ${idsToDelete.length}.`, 'Деньги');
      setSelectedOperationIds([]);
      setConfirmBulkDeleteOpen(false);
      if (source !== 'Total' && items.length === idsToDelete.length && page > 1) {
        setPage((prev) => Math.max(1, prev - 1));
      } else {
        await reload();
      }
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось удалить выбранные операции.');
      toast.error(message, 'Деньги');
    }
  };

  return (
    <div className="px-6 py-6">
      {onBackToAccountingOverview && (
        <button type="button" onClick={onBackToAccountingOverview}
          className="mb-3 text-sm font-medium text-indigo-700 hover:underline">
          Вернуться в обзор бухгалтерии
        </button>
      )}
      {source === 'Total' ? (
        <div className="space-y-4">
          <div className="flex items-center gap-6 border-b border-slate-200">
            <button
              type="button"
              onClick={() => setTotalTab('total')}
              className={[
                'px-1 py-3 text-sm font-medium',
                totalTab === 'total' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-slate-500',
              ].join(' ')}>
              Итого
            </button>
            <button
              type="button"
              onClick={() => setTotalTab('cashflow')}
              className={[
                'px-1 py-3 text-sm font-medium',
                totalTab === 'cashflow' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-slate-500',
              ].join(' ')}>
              ОДДС
            </button>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-white px-6 py-4">
            <div>
              <div className="text-lg font-semibold text-slate-900">Обороты</div>
              <p className="text-sm text-slate-500">{turnoverFilterLabel ?? 'Свод по банку, кассе, картам и электронным кошелькам.'}</p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs font-medium uppercase tracking-wide text-slate-400">
                С
                <SystemDateInput
                  type="date"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-700 focus:border-blue-500 focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium uppercase tracking-wide text-slate-400">
                По
                <SystemDateInput
                  type="date"
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-700 focus:border-blue-500 focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={handleCurrentYear}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                <Calendar className="h-4 w-4" />
                Текущий год
              </button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-sm text-slate-500">{showFilteredCashFlow ? 'Поток до начала периода' : 'Баланс на начало'}</div>
              <div className="mt-1 text-xl font-semibold text-amber-600">{formatSummaryAmount(totalRows.total.start)}</div>
              <div className="mt-3 h-0.5 w-full rounded-full bg-amber-400"></div>
              <div className="mt-2 text-xs text-slate-400">{formatDate(from)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-sm text-slate-500">Приход за период</div>
              <div className="mt-1 text-xl font-semibold text-emerald-600">{formatSummaryAmount(totalRows.total.income)}</div>
              <div className="mt-3 h-0.5 w-full rounded-full bg-emerald-400"></div>
              <div className="mt-2 text-xs text-slate-400">Все источники</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-sm text-slate-500">Расход за период</div>
              <div className="mt-1 text-xl font-semibold text-rose-600">{formatSummaryAmount(totalRows.total.expense)}</div>
              <div className="mt-3 h-0.5 w-full rounded-full bg-rose-400"></div>
              <div className="mt-2 text-xs text-slate-400">Все источники</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-sm text-slate-500">{showFilteredCashFlow ? 'Накопленный поток на конец' : 'Общий баланс'}</div>
              <div className="mt-1 text-xl font-semibold text-blue-700">{formatSummaryAmount(totalRows.total.end)}</div>
              <div className="mt-3 h-0.5 w-full rounded-full bg-blue-500"></div>
              <div className="mt-2 text-xs text-slate-400">{formatDate(to)}</div>
            </div>
          </div>

          {totalConfirmed && !summaryAvailable && summary.currencyStatus !== 'empty' ? <p role="status" className="text-sm text-amber-800">Итоги недоступны: в выбранных операциях разные валюты или валюта не подтверждена.</p> : null}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] table-fixed text-sm">
                <colgroup>
                  <col style={{ width: '24%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '19%' }} />
                  <col style={{ width: '19%' }} />
                </colgroup>
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left font-medium">Кошелёк</th>
                    <th className="px-4 py-3 text-left font-medium">{showFilteredCashFlow ? 'Поток до начала периода' : 'Баланс на начало периода'}</th>
                    <th className="px-4 py-3 text-left font-medium">Приход</th>
                    <th className="px-4 py-3 text-left font-medium">Расход</th>
                    <th className="px-4 py-3 text-left font-medium">{showFilteredCashFlow ? 'Накопленный поток на конец' : 'Баланс на конец периода'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {totalRows.rows.map((row) => (
                    <tr key={row.label} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-medium text-slate-800">{row.label}</td>
                      <td className="px-4 py-3">{formatSummaryAmount(row.start)}</td>
                      <td className="px-4 py-3">{formatSummaryAmount(row.income)}</td>
                      <td className="px-4 py-3">{formatSummaryAmount(row.expense)}</td>
                      <td className="px-4 py-3">{formatSummaryAmount(row.end)}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-semibold">
                    <td className="px-4 py-3 text-slate-900">Итого</td>
                    <td className="px-4 py-3">{formatSummaryAmount(totalRows.total.start)}</td>
                    <td className="px-4 py-3">{formatSummaryAmount(totalRows.total.income)}</td>
                    <td className="px-4 py-3">{formatSummaryAmount(totalRows.total.expense)}</td>
                    <td className="px-4 py-3">{formatSummaryAmount(totalRows.total.end)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          {totalTab === 'cashflow' && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Журнал движений</h2>
                  {turnoverFilterLabel && (
                    <button type="button" className="mt-1 inline-flex items-center gap-1 rounded-full border border-indigo-200 px-2 py-1 text-sm text-indigo-700"
                      aria-label={`Сбросить фильтр ${turnoverFilterLabel}`}
                      onClick={() => setTurnoverCurrency(undefined)}>
                      {turnoverFilterLabel}
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                  {expenseSlice && (
                    <button type="button" className="mt-1 inline-flex items-center gap-1 rounded-full border border-indigo-200 px-2 py-1 text-sm text-indigo-700"
                      aria-label={`Сбросить фильтр ${expenseSlice.expenseCategory ?? 'Без категории'} · ${expenseSlice.expenseCurrency}`}
                      onClick={() => setExpenseSlice(undefined)}>
                      {expenseSlice.expenseCategory ?? 'Без категории'} · {expenseSlice.expenseCurrency}
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SystemSelect
                    value={totalSourceFilter}
                    onChange={(event) => setTotalSourceFilter(event.target.value as 'all' | MoneyOperationSource)}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                    <option value="all">Все источники</option>
                    <option value="Bank">Банк</option>
                    <option value="Cash">Касса</option>
                    <option value="Card">Карты</option>
                    <option value="EMoney">Электронные деньги</option>
                  </SystemSelect>
                  <SystemSelect
                    value={directionFilter}
                    onChange={(event) => { setDirectionFilter(event.target.value as 'all' | MoneyOperationDirection); setExpenseSlice(undefined); }}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                    <option value="all">Все движения</option>
                    <option value="Income">Приход</option>
                    <option value="Expense">Расход</option>
                  </SystemSelect>
                  <SystemSelect
                    value={accountingTypeFilter}
                    onChange={(event) => { setAccountingTypeFilter(event.target.value as 'all' | MoneyOperationAccountingType); setExpenseSlice(undefined); setTurnoverCurrency(undefined); }}
                    className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                    <option value="all">Факт и план</option>
                    <option value="Fact">Факт</option>
                    <option value="Plan">План</option>
                  </SystemSelect>
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="Поиск по контрагенту, назначению или документу"
                    className="min-w-[260px] rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[1100px] text-sm">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Источник</th>
                      <th className="px-3 py-2 text-left font-medium">Дата</th>
                      <th className="px-3 py-2 text-left font-medium">Сумма</th>
                      <th className="px-3 py-2 text-left font-medium">Счёт</th>
                      <th className="px-3 py-2 text-left font-medium">Контрагент</th>
                      <th className="px-3 py-2 text-left font-medium">Назначение</th>
                      <th className="px-3 py-2 text-left font-medium">Сверка</th>
                      <th className="px-3 py-2 text-right font-medium">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loading ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                          Загрузка операций...
                        </td>
                      </tr>
                    ) : error ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-red-500">
                          {error}
                        </td>
                      </tr>
                    ) : items.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                          В указанном периоде нет движений денег.
                        </td>
                      </tr>
                    ) : (
                      items.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-medium text-slate-800">{SOURCE_LABELS[item.source]}</td>
                          <td className="px-3 py-2">{formatDate(item.date)}</td>
                          <td className="px-3 py-2">
                            <span className={item.direction === 'Income' ? 'text-emerald-600' : 'text-rose-600'}>
                              {item.direction === 'Income' ? '+' : '-'} {formatMoney(item.amount)} {moneyBalanceCurrencyLabel(item.currency ?? null)}
                            </span>
                          </td>
                          <td className="px-3 py-2">{item.accountName || '—'}</td>
                          <td className="px-3 py-2">{item.counterpartyName || '—'}</td>
                          <td className="px-3 py-2">
                            <div className="line-clamp-2 text-slate-700" title={item.purpose ?? undefined}>
                              {item.purpose || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-2">{renderMatchStatusBadge(item, openLinkedInvoice, handleEdit)}</td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-2">
                              {renderTransferPairAction(item)}
                              {item.matchStatus === 'ClarificationRequired' && (
                                <button
                                  type="button"
                                  onClick={() => handleEdit(item)}
                                  disabled={isProtectedMoneyOperation(item) || item.id <= 0 || !canEditMoneyOperations}
                                  className="rounded-md border border-amber-200 p-2 text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-40"
                                  aria-label="Уточнить"
                                  title="Уточнить операцию и привязать счёт">
                                  <AlertTriangle className="h-4 w-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleEdit(item)}
                                disabled={isProtectedMoneyOperation(item) || item.id <= 0 || !canEditMoneyOperations}
                                className="rounded-md border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                                aria-label="Изменить">
                                <Pencil className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <TablePagination
                page={page}
                totalPages={totalPages}
                totalItems={total}
                pageSize={pageSize}
                pageSizeOptions={PAGE_SIZE_OPTIONS}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
                recordsLabel="Найдено движений"
                pageSizeLabel="Строк на странице"
                previousLabel="Назад"
                nextLabel="Вперед"
              />
            </div>
          )}
        </div>
      ) : (
        <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            {selectedMoneyAccount ? moneyAccountLabel(selectedMoneyAccount) : SOURCE_LABELS[source]}
          </h1>
          <p className="text-sm text-slate-500">{SOURCE_OPERATION_SUBTITLES[source]}</p>
          {selectedMoneyAccount && (
            <p className="mt-1 text-xs text-slate-400">
              {selectedMoneyAccount.bankName ? `${selectedMoneyAccount.bankName} · ` : ''}
              {selectedMoneyAccount.bankAccountNumber || selectedMoneyAccount.currency || 'RUB'}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {(
            <div ref={moneyAccountFilterRef} className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-400">
              <span>{SOURCE_ACCOUNT_FILTER_LABELS[source]}</span>
              <SystemSelect
                aria-label={`${SOURCE_ACCOUNT_FILTER_LABELS[source]} в заголовке`}
                disabled={bankImportBusy}
                value={moneyAccountId === '' ? accountName : String(moneyAccountId)}
                onChange={(event) => selectMoneyAccount(event.target.value)}
                className="min-w-52 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-700 focus:border-blue-500 focus:outline-none">
                <option value="">{SOURCE_ALL_ACCOUNTS_LABELS[source]}</option>
                {visibleMoneyAccountOptions.map((account) => (
                  <option key={`${account.source}-${account.accountName}-${account.id ?? ''}`} value={account.id ?? account.accountName}>
                    {account.label}
                  </option>
                ))}
              </SystemSelect>
            </div>
          )}
          {source === 'Bank' && (
            <>
              <input
                ref={bankStatementInputRef}
                type="file"
                accept=".csv,.tsv,.txt,.1c,text/csv,text/tab-separated-values,text/plain"
                className="hidden"
                onChange={handleBankStatementFileSelected}
              />
              <button
                className="flex items-center gap-2 rounded-lg border border-blue-500 px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                disabled={bankImportBusy || !canImportBankStatements}
                onClick={handleChooseBankStatementFile}>
                <UploadCloud className="h-4 w-4" />
                {bankStatementImporting ? 'Загружаем...' : 'Загрузить выписку'}
              </button>
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">
                <label className="inline-flex items-center gap-2">
                  <SystemCheckbox
                    type="checkbox"
                    role="switch"
                    checked={bankAutoImportSettings.enabled}
                    disabled={bankAutoImportLoading || bankAutoImportSaving || !canCreateMoneyOperations}
                    onChange={(event) => updateBankAutoImportSettings({ enabled: event.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="font-medium">Автоподгрузка</span>
                </label>
                <button
                  type="button"
                  onClick={() => void saveBankAutoImportSettings()}
                  disabled={bankAutoImportLoading || bankAutoImportSaving || !canCreateMoneyOperations}
                  className="rounded-md border border-blue-200 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60">
                  {bankAutoImportSaving ? 'Сохранение...' : 'Сохранить'}
                </button>
              </div>
              <button
                type="button"
                aria-label={showBankImportsJournal ? 'Скрыть журнал импортов выписки' : 'Открыть журнал импортов выписки'}
                onClick={() => setShowBankImportsJournal((value) => !value)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50">
                Журнал импортов
                <ChevronDown className={`h-4 w-4 transition-transform ${showBankImportsJournal ? 'rotate-180' : ''}`} />
              </button>
              <button
                type="button"
                aria-label={showBankCategoryRules ? 'Скрыть правила распознавания выписки' : 'Открыть правила распознавания выписки'}
                onClick={() => setShowBankCategoryRules((value) => !value)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50">
                <SlidersHorizontal className="h-4 w-4" />
                Правила
              </button>
              <div className="text-xs text-slate-500">CSV, TSV, TXT, выгрузка 1С</div>
            </>
          )}
        </div>
      </div>

      {source === 'Bank' && canImportBankStatements && (
        <details className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          <summary className="cursor-pointer font-medium">Как загрузить и сверить выписку</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Выберите банковский счёт нужной компании вверху страницы.</li>
            <li>Нажмите «Загрузить выписку» и выберите файл банка. CRM покажет, сколько операций создано, сколько строк пропущено и где есть ошибки.</li>
            <li>Откройте нужную загрузку в «Журнале импортов» или продолжите в окне, которое открылось после загрузки. Включите «Только операции к сверке».</li>
            <li>Нажмите «Сверить со счётом» в нужной строке. Для поступления выберите доходный счёт, для списания — расходный.</li>
            <li>Сверьте контрагента, дату движения денег и сумму. Нажмите «Подтвердить сверку» или распределите сумму по нескольким счетам, если платежом оплачено несколько документов.</li>
          </ol>
        </details>
      )}

      {source === 'Bank' && bankAutoImportSettings.enabled && (
        <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-3">
          <div className="grid gap-3 md:grid-cols-[1fr_220px_auto_auto]">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Папка выписок
              <input
                value={bankAutoImportSettings.folderPath}
                onChange={(event) => updateBankAutoImportSettings({ folderPath: event.target.value })}
                placeholder="C:\\BankStatements"
                className="rounded-lg border border-blue-100 bg-white px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Маска файлов
              <input
                value={bankAutoImportSettings.fileMask}
                onChange={(event) => updateBankAutoImportSettings({ fileMask: event.target.value })}
                placeholder="*.csv;*.txt;*.1c"
                className="rounded-lg border border-blue-100 bg-white px-3 py-2"
              />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void saveBankAutoImportSettings()}
                disabled={bankAutoImportLoading || bankAutoImportSaving || !canCreateMoneyOperations}
                className="inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">
                {bankAutoImportSaving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void handleRunBankAutoImport()}
                disabled={bankAutoImportLoading || bankAutoImportSaving || bankImportBusy || !canImportBankStatements}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-blue-200 bg-white px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60">
                <RefreshCw className={`h-4 w-4 ${bankAutoImportRunning ? 'animate-spin' : ''}`} />
                {bankAutoImportRunning ? 'Проверяем...' : 'Проверить'}
              </button>
            </div>
          </div>
          <div className="mt-2 text-xs text-blue-700">
            {bankAutoImportSettings.lastCheckedAt
              ? `Последняя проверка: ${formatDate(bankAutoImportSettings.lastCheckedAt, profileTimeZoneId)}`
              : 'Ожидает первой проверки.'}
          </div>
          {bankAutoImportRunResult && (
            <div
              role={bankAutoImportErrors.length > 0 ? 'alert' : 'status'}
              aria-label="Результат подгрузки выписок"
              aria-atomic="true"
              className={`mt-3 rounded-lg border bg-white px-3 py-2 text-xs text-slate-600 ${bankAutoImportErrors.length > 0 ? 'border-amber-200' : 'border-blue-100'}`}>
              {bankAutoImportErrors.length > 0 && (
                <div className="mb-1 font-medium text-amber-900">
                  {bankAutoImportRunResult.created > 0
                    ? 'Подгрузка завершена частично. Созданные операции сохранены.'
                    : 'Подгрузка завершена с ошибками.'}
                </div>
              )}
              <div className="font-medium text-slate-800">
                Проверено файлов: {bankAutoImportRunResult.filesFound}. Создано операций: {bankAutoImportRunResult.created}.
                Пропущено: {bankAutoImportRunResult.skipped}.
              </div>
              {bankAutoImportErrors.length > 0 && (
                <div className="mt-2 text-xs text-amber-900">
                  <div className="font-medium">Ошибок: {bankAutoImportErrors.length}</div>
                  <ul className="mt-1 max-h-24 list-disc space-y-0.5 overflow-y-auto pl-4">
                    {bankAutoImportErrors.slice(0, 5).map((error, index) => (
                      <li key={index} className="break-words">{error}</li>
                    ))}
                  </ul>
                  {bankAutoImportErrors.length > 5 && (
                    <div className="mt-1">Ещё ошибок: {bankAutoImportErrors.length - 5}</div>
                  )}
                </div>
              )}
              {bankAutoImportRunResult.files.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-2">
                  {bankAutoImportRunResult.files.slice(0, 4).map((file) => (
                    <span key={`${file.fileName}-${file.batchId ?? 'skip'}`} className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-700">
                      {file.fileName}: +{file.created} / {file.skipped}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {source === 'Cash' && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
          <div className="grid gap-3 md:grid-cols-[auto_240px_auto_1fr]">
            <label className="flex items-center gap-2 text-sm font-medium text-amber-900">
              <SystemCheckbox
                type="checkbox"
                role="switch"
                checked={cashLimitSettings.enabled}
                disabled={cashLimitLoading || cashLimitSaving}
                onChange={(event) => updateCashLimitSettings({ enabled: event.target.checked })}
                className="h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
              />
              Лимит кассы
            </label>
            <label className="flex flex-col gap-1 text-sm text-amber-900">
              Сумма лимита, ₽
              <input
                type="number"
                min="0"
                step="100"
                value={cashLimitSettings.amount ?? ''}
                onChange={(event) =>
                  updateCashLimitSettings({
                    amount: event.target.value ? Number(event.target.value) : null,
                  })
                }
                placeholder="0"
                className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm text-slate-700"
              />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void saveCashLimitSettings()}
                disabled={cashLimitLoading || cashLimitSaving}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60">
                <Save className="h-4 w-4" />
                {cashLimitSaving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
            <div className="flex items-end text-sm text-amber-900">
              {cashLimitSettings.enabled && cashLimitSettings.amount
                ? !canViewFullMoneyBalance
                  ? 'Проверка лимита недоступна: у вас ограничен доступ к платежам.'
                  : balanceDataStatus === 'loading'
                    ? 'Загрузка остатков для проверки лимита…'
                    : balanceDataStatus === 'error'
                      ? 'Не удалось загрузить остатки для проверки лимита.'
                      : cashLimitExceedances.length > 0
                        ? `Превышений за период: ${cashLimitExceedances.length}`
                        : cashLimitCheck.checked > 0
                          ? 'Превышений за период нет.'
                          : 'Нет подтверждённых рублёвых остатков для проверки.'
                : 'Лимит выключен.'}
            </div>
          </div>

          {cashLimitSettings.enabled && cashLimitSettings.amount && cashLimitCheck.unchecked > 0 && (
            <div className="mt-2 text-sm text-amber-900">
              Не проверено строк: {cashLimitCheck.unchecked}. Лимит применяется только к рублёвым остаткам с подтверждённой кассой и компанией.
            </div>
          )}

          {cashLimitSettings.enabled && cashLimitSettings.amount && cashLimitExceedances.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-amber-200 bg-white">
              <table className="w-full min-w-[620px] text-sm">
                <thead className="text-xs uppercase text-amber-700">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Дата</th>
                    <th className="px-3 py-2 text-left font-medium">Касса</th>
                    <th className="px-3 py-2 text-right font-medium">Остаток</th>
                    <th className="px-3 py-2 text-right font-medium">Превышение</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-100">
                  {cashLimitExceedances.slice(0, 8).map((item) => (
                    <tr key={`${item.companyId}-${item.moneyAccountId}-${item.date}-${item.currency?.trim().toUpperCase()}`}>
                      <td className="px-3 py-2 font-medium text-slate-800">{formatDate(item.date)}</td>
                      <td className="px-3 py-2 text-slate-600">{item.accountName}</td>
                      <td className="px-3 py-2 text-right text-amber-700">{formatMoney(item.closingBalance)} ₽</td>
                      <td className="px-3 py-2 text-right text-rose-600">{formatMoney(item.excess)} ₽</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {cashLimitExceedances.length > 8 && (
                <div className="border-t border-amber-100 px-3 py-2 text-xs text-amber-700">
                  Показаны первые 8 дней из {cashLimitExceedances.length}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {source === 'Cash' && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Инвентаризация кассы</h2>
              <p className="text-xs text-slate-500">
                Фиксация фактического остатка и расхождения с учетным остатком по выбранной кассе.
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 px-3 py-2 text-right">
              <div className="text-xs uppercase text-slate-400">Учетный остаток</div>
              <div className="text-sm text-slate-700">Рассчитывается по проведённым ордерам при сохранении</div>
            </div>
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-[180px_1fr_auto]">
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Фактический остаток
              <input
                type="number"
                min="0"
                step="100"
                value={cashInventoryActualBalance}
                disabled={!canEditMoneyOperations}
                onChange={(event) => setCashInventoryActualBalance(event.target.value)}
                placeholder="0"
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-slate-600">
              Комментарий
              <input
                value={cashInventoryComment}
                disabled={!canEditMoneyOperations}
                onChange={(event) => setCashInventoryComment(event.target.value)}
                placeholder="Причина расхождения или примечание"
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
              />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void handleCreateCashInventory()}
                disabled={cashInventorySaving || !canEditMoneyOperations}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60">
                <History className="h-4 w-4" />
                {cashInventorySaving ? 'Сохранение...' : 'Провести'}
              </button>
            </div>
          </div>

          <label className="mt-3 inline-flex items-center gap-2 text-sm text-slate-600">
            <SystemCheckbox
              type="checkbox"
              checked={cashInventoryCreateCorrection}
              disabled={!canEditMoneyOperations}
              onChange={(event) => setCashInventoryCreateCorrection(event.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-500"
            />
            Создать корректирующий приходный/расходный кассовый ордер при расхождении
          </label>

          <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Номер</th>
                  <th className="px-3 py-2 text-left font-medium">Дата</th>
                  <th className="px-3 py-2 text-left font-medium">Касса</th>
                  <th className="px-3 py-2 text-right font-medium">Учетный</th>
                  <th className="px-3 py-2 text-right font-medium">Фактический</th>
                  <th className="px-3 py-2 text-right font-medium">Расхождение</th>
                  <th className="px-3 py-2 text-left font-medium">Коррекция</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashInventoryLoading ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                      Загрузка инвентаризаций...
                    </td>
                  </tr>
                ) : cashInventoryLoadFailed ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                      Не удалось загрузить историю инвентаризаций. Проверьте доступ или повторите позже.
                    </td>
                  </tr>
                ) : cashInventories.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                      Инвентаризации за период еще не проводились.
                    </td>
                  </tr>
                ) : (
                  cashInventories.map((inventory) => (
                    <tr key={inventory.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-medium text-slate-800">{inventory.number}</td>
                      <td className="px-3 py-2 text-slate-600">{formatDate(inventory.date)}</td>
                      <td className="px-3 py-2 text-slate-600">{inventory.accountName}</td>
                      <td className="px-3 py-2 text-right">{formatMoney(inventory.accountingBalance)} ₽</td>
                      <td className="px-3 py-2 text-right">{formatMoney(inventory.actualBalance)} ₽</td>
                      <td className={`px-3 py-2 text-right ${inventory.difference === 0 ? 'text-slate-500' : inventory.difference > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {formatMoney(inventory.difference)} ₽
                      </td>
                      <td className="px-3 py-2">
                        {inventory.correctionCashOrderId ? (
                          <button
                            type="button"
                            onClick={() => void handleOpenCashOrder(inventory.correctionCashOrderId!)}
                            className="text-blue-600 underline-offset-2 hover:underline">
                            {inventory.correctionCashOrderNumber || `Ордер ${inventory.correctionCashOrderId}`}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {cashInventoryTotal > cashInventories.length && (
            <div className="mt-2 text-xs text-slate-500">
              Показаны последние {cashInventories.length} из {cashInventoryTotal} инвентаризаций.
            </div>
          )}
        </div>
      )}

      {source === 'Bank' && showBankCategoryRules && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Правила распознавания выписки</h2>
              <p className="text-xs text-slate-500">Ключевые слова назначений, которые будут применяться при следующем импорте.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={addBankCategoryRule}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                <Plus className="h-4 w-4" />
                Добавить
              </button>
              <button
                type="button"
                onClick={() => void saveBankCategoryRulesSettings()}
                disabled={bankCategoryRulesLoading || bankCategoryRulesSaving}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">
                <Save className="h-4 w-4" />
                {bankCategoryRulesSaving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Вкл</th>
                  <th className="px-3 py-2 text-left font-medium">Тип</th>
                  <th className="px-3 py-2 text-left font-medium">Категория</th>
                  <th className="px-3 py-2 text-left font-medium">Статья</th>
                  <th className="px-3 py-2 text-left font-medium">Ключевые слова</th>
                  <th className="px-3 py-2 text-right font-medium">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bankCategoryRulesSettings.rules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                      Правила ещё не добавлены.
                    </td>
                  </tr>
                ) : (
                  bankCategoryRulesSettings.rules.map((rule) => {
                    const ruleCategoryOptions = categoryDictionaryOptions.filter(
                      (option) => option.paymentType === rule.paymentType,
                    );
                    return (
                      <tr key={rule.id} className="align-top">
                        <td className="px-3 py-2">
                          <SystemCheckbox
                            type="checkbox"
                            checked={rule.enabled}
                            onChange={(event) => updateBankCategoryRule(rule.id, { enabled: event.target.checked })}
                            className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                            aria-label={`Включить правило ${rule.categoryName || rule.id}`}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <SystemSelect
                            value={rule.paymentType}
                            onChange={(event) =>
                              updateBankCategoryRule(rule.id, { paymentType: event.target.value as PaymentKind })
                            }
                            className="w-32 rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700">
                            <option value="Income">Приход</option>
                            <option value="Expense">Расход</option>
                          </SystemSelect>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            value={rule.categoryName}
                            onChange={(event) => updateBankCategoryRule(rule.id, { categoryName: event.target.value })}
                            placeholder="Например, Хостинг"
                            className="w-52 rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <SystemSelect
                            value={rule.incomeTypeId ?? ''}
                            onChange={(event) =>
                              updateBankCategoryRule(rule.id, {
                                incomeTypeId: event.target.value ? Number(event.target.value) : null,
                              })
                            }
                            className="w-56 rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700">
                            <option value="">Только текстовая категория</option>
                            {ruleCategoryOptions.map((option) => (
                              <option key={`${option.paymentType}-${option.id}`} value={option.id}>
                                {option.name}
                              </option>
                            ))}
                          </SystemSelect>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            value={rule.keywords}
                            onChange={(event) => updateBankCategoryRule(rule.id, { keywords: event.target.value })}
                            placeholder="хостинг; cloud; vps"
                            className="w-full min-w-64 rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeBankCategoryRule(rule.id)}
                            aria-label={`Удалить правило ${rule.categoryName || rule.id}`}
                            className="rounded-md border border-rose-200 p-2 text-rose-600 hover:bg-rose-50">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {source === 'Bank' && bankStatementImportResult && (
        <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-medium">
              Импорт выписки: прочитано {bankStatementImportResult.rowsRead}, создано {bankStatementImportResult.created}, пропущено {bankStatementImportResult.skipped}
            </div>
            {bankStatementImportResult.batchId && (
              <button
                type="button"
                onClick={() => void reopenBankImport(bankStatementImportResult.batchId!)}
                aria-label={`Открыть импорт выписки ${bankStatementImportResult.fileName || `#${bankStatementImportResult.batchId}`}`}
                className="rounded-md border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50">
                Открыть импорт
              </button>
            )}
          </div>
          {bankStatementImportResult.errors.length > 0 && (
            <div className="mt-2 max-h-24 overflow-y-auto text-xs text-blue-800">
              {bankStatementImportResult.errors.slice(0, 5).map((error) => (
                <div key={error}>{error}</div>
              ))}
              {bankStatementImportResult.errors.length > 5 && (
                <div>Ещё ошибок: {bankStatementImportResult.errors.length - 5}</div>
              )}
            </div>
          )}
          {bankStatementImportResult.operations.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-blue-100 bg-white/70">
              <table className="w-full min-w-[640px] text-xs">
                <thead className="text-blue-700">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Дата</th>
                    <th className="px-3 py-2 text-left font-medium">Тип</th>
                    <th className="px-3 py-2 text-left font-medium">Сумма</th>
                    <th className="px-3 py-2 text-left font-medium">Контрагент</th>
                    <th className="px-3 py-2 text-left font-medium">Документ</th>
                    <th className="px-3 py-2 text-right font-medium">Действия</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-100 text-blue-950">
                  {bankStatementImportResult.operations.slice(0, 5).map((operation) => (
                    <tr key={`${operation.id}-${operation.date}-${operation.amount}`}>
                      <td className="px-3 py-2">{formatDate(operation.date)}</td>
                      <td className="px-3 py-2">
                        {operation.direction === 'Income' ? 'Приход' : 'Расход'}
                      </td>
                      <td className="px-3 py-2">{formatMoney(operation.amount)} {moneyBalanceCurrencyLabel(operation.currency ?? null)}</td>
                      <td className="px-3 py-2">{operation.counterpartyName || '—'}</td>
                      <td className="px-3 py-2">{operation.paymentOrderNumber || '—'}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          className="rounded-md border border-blue-200 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                          aria-label={`Открыть операцию импорта ${operation.id}`}
                          disabled={!canEditMoneyOperations || bankImportOpeningOperationId !== null}
                          onClick={() => void handleOpenImportedOperation(operation.id)}>
                          Открыть
                        </button>
                        {operation.matchStatus !== 'Matched' && (
                          <button type="button"
                            className="ml-2 rounded-md border border-blue-200 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                            aria-label={`Сверить перевод по операции импорта ${operation.id}`}
                            disabled={!canEditMoneyOperations || bankImportOpeningOperationId !== null}
                            onClick={() => void handleOpenImportedOperation(operation.id, undefined, 'transfer')}>
                            Сверить перевод
                          </button>
                        )}
                        {operation.matchStatus !== 'Matched' && (
                          <button type="button" className="ml-2 rounded-md border border-blue-200 px-2 py-1 text-xs font-medium text-blue-700 disabled:opacity-50"
                            aria-label={`Сверить со счётом операцию импорта ${operation.id}`}
                            disabled={!canEditMoneyOperations || bankImportOpeningOperationId !== null}
                            onClick={() => void handleOpenImportedOperation(operation.id, undefined, 'invoice')}>
                            Сверить со счётом
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {bankStatementImportResult.operations.length > 5 && (
                <div className="border-t border-blue-100 px-3 py-2 text-xs text-blue-700">
                  Ещё создано операций: {bankStatementImportResult.operations.length - 5}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {source === 'Bank' && showBankImportsJournal && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Журнал импортов выписки</h2>
              <p className="text-xs text-slate-500">Последние загрузки, строки и безопасный откат несверенных операций.</p>
            </div>
            <button
              type="button"
              onClick={() => setBankImportsRefreshKey((value) => value + 1)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              disabled={bankImportBatchesLoading}>
              <RefreshCw className={`h-4 w-4 ${bankImportBatchesLoading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead className="text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Файл</th>
                  <th className="px-3 py-2 text-left font-medium">Статус</th>
                  <th className="px-3 py-2 text-left font-medium">Строки</th>
                  <th className="px-3 py-2 text-left font-medium">Дата</th>
                  <th className="px-3 py-2 text-right font-medium">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bankImportBatchesLoading ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      Загрузка журнала...
                    </td>
                  </tr>
                ) : bankImportBatches.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      Импортов пока нет.
                    </td>
                  </tr>
                ) : (
                  bankImportBatches.map((batch) => (
                    <tr key={batch.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-800">{batch.fileName || `Импорт #${batch.id}`}</div>
                        <div className="text-xs text-slate-400">ID {batch.id}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${getBankImportStatusClassName(batch.status)}`}>
                          {getBankImportStatusLabel(batch.status)}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        <div>Создано: {batch.createdRows}</div>
                        <div className="text-xs text-slate-400">
                          Пропущено: {batch.skippedRows}, ошибок: {batch.errorRows}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-slate-600">{formatDate(batch.createdAt, profileTimeZoneId)}</td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void reopenBankImport(batch.id)}
                            aria-label={`Открыть импорт выписки ${batch.fileName || `#${batch.id}`}`}
                            className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            disabled={bankImportDetailsLoading}>
                            Открыть
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRollbackBankImport(batch.id)}
                            aria-label={`Откатить импорт выписки ${batch.fileName || `#${batch.id}`} из списка`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-60"
                            disabled={bankImportRollbackLoading || batch.status === 'RolledBack' || !canEditMoneyOperations}>
                            <RotateCcw className="h-3.5 w-3.5" />
                            Откатить
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_260px]">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-sm text-slate-500">Баланс на начало</div>
            <div className="text-lg font-semibold text-amber-700">{formatSummaryAmount(summary.startBalance)}</div>
            <div className="mt-3 h-0.5 w-full rounded-full bg-amber-400"></div>
            <div className="mt-2 text-xs text-slate-400">{formatDate(from)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-sm text-slate-500">Приход Факт</div>
            <div className="text-lg font-semibold text-cyan-700">{formatSummaryAmount(summary.income)}</div>
            <div className="mt-3 h-0.5 w-full rounded-full bg-cyan-400"></div>
            <div className="mt-2 text-xs text-slate-400">Всего поступлений: {totalConfirmed ? summary.incomeCount : '—'}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-sm text-slate-500">Расход Факт</div>
            <div className="text-lg font-semibold text-red-500">{formatSummaryAmount(summary.expense)}</div>
            <div className="mt-3 h-0.5 w-full rounded-full bg-red-400"></div>
            <div className="mt-2 text-xs text-slate-400">Всего списаний: {totalConfirmed ? summary.expenseCount : '—'}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-sm text-slate-500">Баланс на конец</div>
            <div className="text-lg font-semibold text-amber-700">{formatSummaryAmount(summary.endBalance)}</div>
            <div className="mt-3 h-0.5 w-full rounded-full bg-amber-400"></div>
            <div className="mt-2 text-xs text-slate-400">{formatDate(to)}</div>
          </div>
        </div>

        {totalConfirmed && !summaryAvailable && summary.currencyStatus !== 'empty' ? <p role="status" className="text-sm text-amber-800">Итоги недоступны: в выбранных операциях разные валюты или валюта не подтверждена.</p> : null}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
            <div>
              <div className="text-sm font-medium text-slate-800">
                {canViewFullMoneyBalance ? 'Сверка остатков' : 'Движение доступных операций'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {canViewFullMoneyBalance
                  ? 'Начало + приход - расход = конец'
                  : 'Доступ к платежам ограничен: общий остаток может отличаться от показанного.'}
              </div>
            </div>
            {canViewFullMoneyBalance && summaryAvailable && renderBalanceCheckBadge(summary, summaryCurrency ?? '')}
          </div>
          {permissions.payments.canView ? (
            <div className="rounded-lg border border-rose-100 bg-rose-50 px-3 py-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-rose-800">Контроль авансов</div>
                  <div className="mt-1 text-xs text-rose-700/80">
                    {advanceReviewMonitor.loading
                      ? 'Проверяем платежи на разбор...'
                      : advanceReviewMonitor.error
                        ? advanceReviewMonitor.error
                        : advanceReviewMonitor.count > 0
                          ? `На разборе: ${advanceReviewMonitor.count} на ${formatMoney(advanceReviewMonitor.amount)} ₽`
                          : 'Нет платежей, требующих решения по авансу'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={openAdvanceReviewPayments}
                disabled={advanceReviewMonitor.loading}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-md border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Открыть разбор
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={handleCurrentYear}
            className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <Calendar className="h-4 w-4" />
            Текущий год
          </button>
          {canCreateMoneyOperations && (
            <button
              type="button"
              onClick={() => {
                setEditingOperation(null);
                setModalOpen(true);
              }}
              className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <Plus className="h-4 w-4" />
              Добавить
            </button>
          )}
          <button
            type="button"
            onClick={() => void reload()}
            disabled={loading}
            className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Обновить
          </button>
          {canExportJournal ? (
            <div ref={journalActionsRef} className="relative">
              <button
                type="button"
                onClick={() => setJournalActionsOpen((prev) => !prev)}
                disabled={journalActionBusy}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                aria-haspopup="menu"
                aria-expanded={journalActionsOpen}>
                {journalActionBusy ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {journalActionBusy ? 'Выполняется...' : 'Экспорт и печать'}
                <ChevronDown className={`h-4 w-4 transition-transform ${journalActionsOpen ? 'rotate-180' : ''}`} />
              </button>
              {journalActionsOpen && (
                <div
                  role="menu"
                  className="absolute right-0 z-20 mt-2 w-52 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setJournalActionsOpen(false);
                      void handleExportCsv();
                    }}
                    disabled={moneyOperationsExporting}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                    <Download className={`h-4 w-4 ${moneyOperationsExporting ? 'animate-pulse' : ''}`} />
                    {moneyOperationsExporting ? 'Экспорт CSV...' : 'CSV'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setJournalActionsOpen(false);
                      void handleExportPdf();
                    }}
                    disabled={moneyOperationsPdfExporting}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                    <Download className={`h-4 w-4 ${moneyOperationsPdfExporting ? 'animate-pulse' : ''}`} />
                    {moneyOperationsPdfExporting ? 'Экспорт PDF...' : 'PDF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setJournalActionsOpen(false);
                      void handleExportExcel();
                    }}
                    disabled={moneyOperationsExcelExporting}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                    <Download className={`h-4 w-4 ${moneyOperationsExcelExporting ? 'animate-pulse' : ''}`} />
                    {moneyOperationsExcelExporting ? 'Экспорт Excel...' : 'Excel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setJournalActionsOpen(false);
                      void handlePrintJournal();
                    }}
                    disabled={moneyOperationsPrinting}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                    <Printer className={`h-4 w-4 ${moneyOperationsPrinting ? 'animate-pulse' : ''}`} />
                    {moneyOperationsPrinting ? 'Подготовка печати...' : 'Печать'}
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {reconciliationNotifications.length > 0 && (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-800">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            Уведомления сверки
          </div>
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
            {reconciliationNotifications.map((notification) => (
              <div
                key={notification.key}
                className={`rounded-lg border bg-white px-3 py-2 ${
                  notification.tone === 'rose' ? 'border-rose-200' : 'border-amber-200'
                }`}>
                <div className={notification.tone === 'rose' ? 'text-sm font-semibold text-rose-700' : 'text-sm font-semibold text-amber-700'}>
                  {notification.title}
                </div>
                <div className="mt-1 text-xs text-slate-600">{notification.description}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {canViewFullMoneyBalance && reconciliationLoadStatus === 'error' && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>Не удалось загрузить сохранённую сверку.</span>
          <button type="button" onClick={() => setReconciliationReloadVersion((version) => version + 1)}
            className="font-medium underline hover:no-underline">
            Повторить загрузку сверки
          </button>
        </div>
      )}

      {visibleDailyBalances.length > 0 && (
        <div className="mt-6 rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div>
              <div className="text-sm font-semibold text-slate-800">
                {canViewFullMoneyBalance ? 'Дневная сверка остатков' : 'Дневное движение доступных операций'}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {canViewFullMoneyBalance
                  ? 'Начало дня + приход - расход = конец дня'
                  : 'Общий остаток и сохранённая сверка доступны только при полном доступе к платежам.'}
                {latestBalanceReconciliation && (
                  <span className="ml-2 text-slate-400">
                    · сохранено {formatDate(latestBalanceReconciliation.checkedAt, profileTimeZoneId)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <div className="text-xs text-slate-500">
                {accountName || SOURCE_LABELS[source]} · {formatDate(from)} - {formatDate(to)}
              </div>
              {canViewFullMoneyBalance && (
                <button
                  type="button"
                  onClick={() => void handleRunBalanceReconciliation()}
                  disabled={balanceReconciliationRunning || reconciliationLoadStatus !== 'ready'}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                  <CheckCircle2 className={`h-4 w-4 ${balanceReconciliationRunning ? 'animate-pulse' : ''}`} />
                  {balanceReconciliationRunning ? 'Сверка...' : 'Запустить сверку'}
                </button>
              )}
            </div>
          </div>
          {visibleDailyBalances.some((item) => !hasConfirmedDailyBalance(item)) && (
            <div className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-900">
              Некоторые остатки не показаны: данные компании, счёта или валюты не подтверждены.
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">День</th>
                  <th className="px-4 py-2 text-left font-medium">Счет</th>
                  <th className="px-4 py-2 text-right font-medium">Начало</th>
                  <th className="px-4 py-2 text-right font-medium">Приход</th>
                  <th className="px-4 py-2 text-right font-medium">Расход</th>
                  <th className="px-4 py-2 text-right font-medium">Конец</th>
                  <th className="px-4 py-2 text-right font-medium">{canViewFullMoneyBalance ? 'Сверка' : 'Расчёт'}</th>
                  <th className="px-4 py-2 text-right font-medium">Сохранено</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleDailyBalances.slice(0, 12).map((item, index) => {
                  const confirmed = hasConfirmedDailyBalance(item);
                  const candidate = confirmed ? balanceReconciliationByKey.get(
                    moneyBalanceComparisonKey(item) ?? '',
                  ) : undefined;
                  const savedResult = candidate && sameConfirmedBalanceIdentity(item, candidate) ? candidate : undefined;

                  return (
                    <tr key={confirmed ? moneyBalanceComparisonKey(item) ?? `${item.source}-${item.accountName}-${item.date}-${index}` : `${item.source}-${item.accountName}-${item.date}-${index}`} className="hover:bg-slate-50">
                      <td className="px-4 py-2 text-slate-700">{formatDate(item.date)}</td>
                      <td className="px-4 py-2 text-slate-700">{item.accountName}</td>
                      <td className="px-4 py-2 text-right text-amber-600">{confirmed ? `${formatMoney(item.openingBalance)} ${moneyBalanceCurrencyLabel(item.currency)}` : '—'}</td>
                      <td className="px-4 py-2 text-right text-emerald-600">
                        {confirmed ? `${formatMoney(item.income)} ${moneyBalanceCurrencyLabel(item.currency)}` : '—'}
                        {confirmed && <div className="text-[11px] text-slate-400">{item.incomeCount}</div>}
                      </td>
                      <td className="px-4 py-2 text-right text-rose-600">
                        {confirmed ? `${formatMoney(item.expense)} ${moneyBalanceCurrencyLabel(item.currency)}` : '—'}
                        {confirmed && <div className="text-[11px] text-slate-400">{item.expenseCount}</div>}
                      </td>
                      <td className="px-4 py-2 text-right font-medium text-amber-600">{confirmed ? `${formatMoney(item.closingBalance)} ${moneyBalanceCurrencyLabel(item.currency)}` : '—'}</td>
                      <td className="px-4 py-2 text-right">
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                            !confirmed ? 'bg-slate-100 text-slate-600' : item.isBalanced ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                          }`}>
                          {!confirmed ? 'Не подтверждено' : canViewFullMoneyBalance
                            ? item.isBalanced ? 'Сходится' : 'Расхождение'
                            : 'По доступным операциям'}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right">
                        {confirmed && canViewFullMoneyBalance && reconciliationLoadStatus === 'ready'
                          ? renderSavedBalanceReconciliationBadge(item, savedResult, profileTimeZoneId)
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {visibleDailyBalances.length > 12 && (
            <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
              Показаны первые 12 дней из {visibleDailyBalances.length}
            </div>
          )}
        </div>
      )}

      <div className="mt-6 rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <button type="button" className="rounded-lg bg-blue-600 p-2 text-white" aria-label="Журнал денег">
              <WalletCards className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              aria-label={settingsOpen ? 'Скрыть настройки таблицы' : 'Показать настройки таблицы'}
              className={`rounded-lg border p-2 transition-colors ${
                settingsOpen
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}>
              <SlidersHorizontal className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowAdvancedSearch((prev) => !prev)}
              aria-label={showAdvancedSearch ? 'Скрыть расширенный поиск' : 'Показать расширенный поиск'}
              className={`rounded-lg border p-2 transition-colors ${
                showAdvancedSearch
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 text-slate-500 hover:bg-slate-50'
              }`}>
              <Search className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-3">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowFilters((prev) => !prev)}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50">
                <Filter className="h-4 w-4" />
                Фильтр
                <ChevronDown className="h-4 w-4" />
              </button>
              {showFilters && (
                <div className="absolute right-0 top-12 z-10 w-80 rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
                  <div className="grid gap-3 text-sm text-slate-600">
                    <label className="flex flex-col gap-1">
                      {SOURCE_ACCOUNT_FILTER_LABELS[source]}
                      <SystemSelect
                        disabled={bankImportBusy}
                        value={moneyAccountId === '' ? accountName : String(moneyAccountId)}
                        onChange={(event) => {
                          selectMoneyAccount(event.target.value);
                        }}
                        className="rounded-lg border border-slate-200 px-3 py-2">
                        <option value="">{SOURCE_ALL_ACCOUNTS_LABELS[source]}</option>
                        {moneyAccountOptions.map((account) => (
                          <option
                            key={`${account.source}-${account.accountName}-${account.id ?? ''}`}
                            value={account.id ?? account.accountName}>
                            {account.label}
                          </option>
                        ))}
                      </SystemSelect>
                    </label>
                    {selectedAccountSummaries.map((account) => (
                      <div key={`${account.moneyAccountId}-${account.currency ?? 'unknown'}`} className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-slate-600">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-medium text-slate-800">
                            Остаток: {account.endBalance === null ? '—' : formatConfirmedMoney(account.endBalance, account.currencyStatus, account.currency)}
                          </div>
                          {account.currencyStatus === 'single' && account.currency && renderBalanceCheckBadge(account, moneyBalanceCurrencyLabel(account.currency))}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2">
                          <span className="text-emerald-600">Приход: {account.income === null ? '—' : formatConfirmedMoney(account.income, account.currencyStatus, account.currency)}</span>
                          <span className="text-rose-600">Расход: {account.expense === null ? '—' : formatConfirmedMoney(account.expense, account.currencyStatus, account.currency)}</span>
                        </div>
                      </div>
                    ))}
                    <label className="flex flex-col gap-1">
                      Приход/Расход
                      <SystemSelect
                        value={directionFilter}
                        onChange={(event) => { setDirectionFilter(event.target.value as 'all' | MoneyOperationDirection); setExpenseSlice(undefined); }}
                        className="rounded-lg border border-slate-200 px-3 py-2">
                        <option value="all">Все</option>
                        <option value="Income">Приход</option>
                        <option value="Expense">Расход</option>
                      </SystemSelect>
                    </label>
                    <label className="flex flex-col gap-1">
                      Учет
                      <SystemSelect
                        value={accountingTypeFilter}
                        onChange={(event) => { setAccountingTypeFilter(event.target.value as 'all' | MoneyOperationAccountingType); setExpenseSlice(undefined); setTurnoverCurrency(undefined); }}
                        className="rounded-lg border border-slate-200 px-3 py-2">
                        <option value="all">Факт и план</option>
                        <option value="Fact">Факт</option>
                        <option value="Plan">План</option>
                      </SystemSelect>
                    </label>
                    <label className="flex flex-col gap-1">
                      Статья
                      <input
                        value={categoryName}
                        onChange={(event) => { setCategoryName(event.target.value); setExpenseSlice(undefined); }}
                        list="money-operation-category-filter-options"
                        className="rounded-lg border border-slate-200 px-3 py-2"
                        placeholder="Например: услуги"
                      />
                      <datalist id="money-operation-category-filter-options">
                        {categoryOptions.map((option) => (
                          <option key={option} value={option} />
                        ))}
                      </datalist>
                    </label>
                    <div className="flex items-center justify-between pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (bankImportInFlightRef.current) return;
                          setMoneyAccountId('');
                          setAccountName('');
                          setCategoryName('');
                          setExpenseSlice(undefined);
                          setTurnoverCurrency(undefined);
                          setDirectionFilter('all');
                          setAccountingTypeFilter('all');
                          setShowFilters(false);
                        }}
                        className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50">
                        Сбросить
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowFilters(false)}
                        className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white hover:bg-blue-700">
                        Применить
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Поиск по контрагенту..."
              className="min-w-[220px] rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowAdvancedSearch((prev) => !prev)}
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50"
              title="Расширенный поиск">
              <SlidersHorizontal className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={applySearch}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
              Найти
            </button>
          </div>
        </div>

        {activeMoneyFilters.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
            <span className="text-xs font-medium uppercase tracking-wide text-slate-400">Активные фильтры</span>
            {activeMoneyFilters.map((filter) => (
              <button
                key={filter.key}
                type="button"
                onClick={filter.onClear}
                aria-label={`Сбросить фильтр ${filter.value}`}
                className="inline-flex items-center gap-2 rounded-full border border-blue-100 bg-white px-3 py-1.5 text-sm text-slate-700 shadow-sm transition hover:border-blue-200 hover:bg-blue-50">
                <span className="text-slate-400">{filter.label}:</span>
                <span className="font-medium">{filter.value}</span>
                <X className="h-3.5 w-3.5 text-slate-400" />
              </button>
            ))}
          </div>
        )}

        {showAdvancedSearch && (
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-4">
            <div className="grid gap-4 md:grid-cols-4">
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                Контрагент
                <input className="rounded-lg border border-slate-200 px-3 py-2" placeholder="Название или ИНН" />
              </label>
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                Назначение
                <input className="rounded-lg border border-slate-200 px-3 py-2" placeholder="Поиск по словам" />
              </label>
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                Сумма
                <SystemSelect className="rounded-lg border border-slate-200 px-3 py-2">
                  <option>Равно</option>
                  <option>Больше</option>
                  <option>Меньше</option>
                </SystemSelect>
              </label>
              <label className="flex flex-col gap-1 text-sm text-slate-600">
                Поиск
                <SystemSelect className="rounded-lg border border-slate-200 px-3 py-2">
                  <option>Приход и Расход</option>
                  <option>Приход</option>
                  <option>Расход</option>
                </SystemSelect>
              </label>
            </div>
          </div>
        )}

        {settingsOpen && (
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-4">
            <TableColumnSettings
              columns={MONEY_OPERATION_COLUMNS.map((column) => ({
                key: column.key,
                label: column.label,
              }))}
              columnOrder={columnOrder}
              visibleColumns={visibleColumns}
              draggingColumn={draggingColumn}
              onToggleColumn={toggleColumn}
              onMoveColumn={moveColumn}
              onDragStart={handleColumnDragStart}
              onDragOver={handleColumnDragOver}
              onDrop={handleColumnDrop}
              onDragEnd={handleColumnDragEnd}
              onReset={resetTableSettings}
              footer={
                <div className="flex items-center gap-2 text-sm text-slate-600">
                  <span>Строк на странице</span>
                  <SystemSelect
                    value={pageSize}
                    onChange={(event) => setPageSize(Number(event.target.value) || pageSize)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700">
                    {PAGE_SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </SystemSelect>
                </div>
              }
            />
          </div>
        )}

        {selectionEnabled && selectedOperationsCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-blue-50 px-4 py-3">
            <div className="text-sm font-medium text-blue-900">
              Выбрано операций: {selectedOperationsCount}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedOperationIds([])}
                className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">
                Снять выбор
              </button>
              <button
                type="button"
                onClick={() => setConfirmBulkDeleteOpen(true)}
                disabled={!canDeleteMoneyOperations}
                className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50">
                <Trash2 className="h-4 w-4" />
                Удалить выбранные
              </button>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[1500px] table-fixed text-sm"
            style={{ width: getTableWidth((selectionEnabled ? 48 : 0) + 140, 1500), minWidth: '100%' }}
          >
            <colgroup>
              {selectionEnabled && <col style={{ width: 48 }} />}
              {orderedVisibleColumns.map((columnKey) => (
                <col key={columnKey} style={{ width: getColumnWidth(columnKey) }} />
              ))}
              <col style={{ width: 140 }} />
            </colgroup>
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                {selectionEnabled && (
                  <th className="px-3 py-2 text-left font-medium">
                    <TableSelectCheckbox
                      aria-label="Выбрать операции на странице"
                      checked={allVisibleOperationsSelected}
                      indeterminate={someVisibleOperationsSelected}
                      disabled={selectableOperationIds.length === 0 || !canDeleteMoneyOperations}
                      onChange={(event) => toggleVisibleOperationsSelection(event.target.checked)}
                    />
                  </th>
                )}
                {visibleMoneyColumns.map((column) => (
                  <th
                    key={column.key}
                    style={{ width: getColumnWidth(column.key) }}
                    className={`relative px-3 py-2 text-left font-medium ${
                      draggingColumn === column.key ? 'bg-blue-50 text-blue-700' : ''
                    }`}
                    onDragOver={handleColumnDragOver}
                    onDrop={(event) => handleColumnDrop(column.key, event)}>
                    <button
                      type="button"
                      className="inline-flex min-w-0 items-center gap-2 rounded p-1 text-left text-slate-700 transition-colors cursor-grab active:cursor-grabbing"
                      draggable
                      onDragStart={(event) => handleColumnDragStart(column.key, event)}
                      onDragEnd={handleColumnDragEnd}
                      title="Перетащите, чтобы изменить порядок">
                      <GripVertical className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate">{column.label}</span>
                    </button>
                    <div
                      role="separator"
                      aria-label={`Изменить ширину колонки ${column.label}`}
                      className="absolute right-0 top-0 z-10 h-full w-3 cursor-col-resize"
                      onMouseDown={(event) => handleResizeStart(column.key, event)}
                      onDragStart={(event) => event.preventDefault()}
                    />
                  </th>
                ))}
                <th className="px-3 py-2 text-left font-medium">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={moneyTableColumnCount} className="px-4 py-10 text-center text-slate-500">
                    Загрузка операций...
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={moneyTableColumnCount} className="px-4 py-10 text-center text-red-500">
                    {error}
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={moneyTableColumnCount} className="px-4 py-10 text-center text-slate-500">
                    В указанном периоде нет операций. Добавить операцию или импортировать из банка
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    {selectionEnabled && (
                      <td className="px-3 py-2 align-top">
                        <TableSelectCheckbox
                          aria-label={`Выбрать операцию ${item.id}`}
                          checked={selectedOperationIdSet.has(item.id)}
                          disabled={!canDeleteMoneyOperations || isProtectedMoneyOperation(item) || item.id <= 0 || isAppliedToInvoice(item)}
                          onChange={(event) => toggleOperationSelection(item.id, event.target.checked)}
                        />
                      </td>
                    )}
                    {visibleMoneyColumns.map((column) => (
                      <td
                        key={column.key}
                        style={{ width: getColumnWidth(column.key) }}
                        className="max-w-0 overflow-hidden px-3 py-2 align-top">
                        {renderCell(item, column.key)}
                      </td>
                    ))}
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        {(() => {
                          const badge = getOperationOriginBadge(item);
                          return badge ? (
                            <span
                              className={`rounded-full px-2 py-1 text-xs font-medium ${badge.className}`}
                              title={badge.title}>
                              {badge.label}
                            </span>
                          ) : null;
                        })()}
                        {renderTransferPairAction(item)}
                        {item.canCreateCashOrder && canCreateMoneyOperations && (
                          <button
                            type="button"
                            onClick={() => handleCreateCashOrder(item)}
                            disabled={creatingCashOrderFromOperation}
                            className="rounded-md border border-amber-200 p-2 text-amber-700 hover:bg-amber-50 disabled:opacity-40"
                            aria-label={item.direction === 'Expense' ? 'Создать расходный кассовый ордер' : 'Создать приходный кассовый ордер'}
                            title={item.direction === 'Expense' ? 'Создать расходный кассовый ордер' : 'Создать приходный кассовый ордер'}>
                            <ReceiptText className="h-4 w-4" />
                          </button>
                        )}
                        {item.cashOrderId && (
                          <button
                            type="button"
                            onClick={() => void handleOpenCashOrder(item.cashOrderId!)}
                            className="rounded-md border border-emerald-200 p-2 text-emerald-700 hover:bg-emerald-50"
                            aria-label="Открыть карточку кассового ордера"
                            title="Открыть карточку кассового ордера">
                            <ReceiptText className="h-4 w-4" />
                          </button>
                        )}
                        {item.matchStatus === 'ClarificationRequired' && (
                          <button
                            type="button"
                            onClick={() => handleEdit(item)}
                            disabled={isProtectedMoneyOperation(item) || item.id <= 0 || !canEditMoneyOperations}
                            className="rounded-md border border-amber-200 p-2 text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label="Уточнить"
                            title="Уточнить операцию и привязать счёт">
                            <AlertTriangle className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleEdit(item)}
                            disabled={isProtectedMoneyOperation(item) || item.id <= 0 || !canEditMoneyOperations}
                          className="rounded-md border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                          aria-label="Изменить">
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          disabled={isProtectedMoneyOperation(item) || item.id <= 0 || isAppliedToInvoice(item) || !canDeleteMoneyOperations}
                          className="rounded-md border border-red-200 p-2 text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                          aria-label="Удалить"
                          title={isAppliedToInvoice(item) ? 'Операция уже зачтена в счёте' : 'Удалить'}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <TablePagination
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        recordsLabel="Найдено записей"
        pageSizeLabel="Строк на странице"
        previousLabel="Назад"
        nextLabel="Вперед"
      />

      {pendingCashOrderCreations.length > 0 && (
        <div className="mt-6 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
          <p>Есть попытки создания кассовых ордеров, сохранение которых ещё не подтверждено.</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-2">
            {pendingCashOrderCreations.map((requestId, index) => (
              <li key={requestId}>
                <button type="button" className="font-medium text-indigo-700 hover:underline disabled:opacity-60"
                  disabled={cashOrderRecoveryOwner.busy || cashOrderModalOpen || modalOpen}
                  onClick={() => void recoverCashOrderCreation(requestId)}>
                  {pendingCashOrderCreations.length === 1 ? 'Проверить сохранение ордера' : `Проверить сохранение ордера ${index + 1}`}
                </button>
                <button type="button" className="ml-2 text-slate-600 hover:underline disabled:opacity-60"
                  disabled={cashOrderRecoveryOwner.busy || cashOrderModalOpen || modalOpen}
                  aria-label={pendingCashOrderCreations.length === 1 ? 'Скрыть напоминание' : `Скрыть напоминание ${index + 1}`}
                  onClick={() => dismissCashOrderRecovery(requestId)}>
                  Скрыть
                </button>
              </li>
            ))}
          </ul>
          {cashOrderRecoveryMessage?.scope === cashOrderRecoveryScope && <p role="status">{cashOrderRecoveryMessage?.text}</p>}
        </div>
      )}

      {source === 'Cash' && (
        <CashOrdersPanel
          from={from}
          to={to}
          search={effectiveSearch}
          accountName={accountName}
          moneyAccountId={moneyAccountId === '' ? undefined : moneyAccountId}
          refreshKey={cashOrdersRefreshKey}
          onCreate={handleCreateStandaloneCashOrder}
          onOpen={(cashOrderId) => void handleOpenCashOrder(cashOrderId)}
          onPrint={handlePrintCashOrder}
          canCreate={canCreateMoneyOperations}
          canExport={canExportJournal}
        />
      )}

      <CashOrderModal
        order={selectedCashOrder}
        moneyAccounts={moneyAccounts}
        open={cashOrderModalOpen}
        timeZoneId={profileTimeZoneId}
        isSaving={cashOrderSaving}
        onClose={() => {
          cashOrderOpenRequest.current += 1;
          cashOrderCreateAttempt.current = null;
          setCashOrderModalOpen(false);
          setSelectedCashOrder(null);
        }}
        onSave={handleSaveCashOrder}
        onPostOrder={handlePostCashOrder}
        onCancelOrder={handleCancelCashOrder}
        onDeleteOrder={handleDeleteCashOrder}
        onCopy={handleCopyCashOrder}
        onDownloadPdf={handleDownloadCashOrderPdf}
        onDownloadWord={handleDownloadCashOrderWord}
        onPrint={handlePrintCashOrder}
        canCreate={canCreateMoneyOperations}
        canEdit={canEditMoneyOperations}
        canDelete={canDeleteMoneyOperations}
        canViewAudit={canViewAudit}
      />

      {selectedBankImport &&
        createPortal(
          <div aria-hidden={modalOpen || Boolean(activeTransferPair || activeImportReconciliationResult) || undefined}
            style={modalOpen || activeTransferPair || activeImportReconciliationResult ? { display: 'none' } : undefined}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
            <div ref={bankImportDialogRef} role="dialog" aria-modal="true" aria-labelledby="bank-import-dialog-title"
              onKeyDown={handleBankImportKeyDown}
              className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-3 py-3 sm:px-6">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Импорт банковской выписки</p>
                  <h2 id="bank-import-dialog-title" className="break-all text-lg font-semibold text-slate-900">{selectedBankImport.fileName}</h2>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>ID {selectedBankImport.id}</span>
                    <span>•</span>
                    <span>{formatDate(selectedBankImport.createdAt, profileTimeZoneId)}</span>
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 font-medium ${getBankImportStatusClassName(selectedBankImport.status)}`}>
                      {getBankImportStatusLabel(selectedBankImport.status)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleReprocessBankImport(selectedBankImport.id)}
                    aria-label={`Повторить обработку импорта выписки ${selectedBankImport.fileName || `#${selectedBankImport.id}`}`}
                    className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={
                      bankImportReprocessLoading ||
                      bankImportOpeningOperationId !== null ||
                      !canCreateMoneyOperations ||
                      !(selectedBankImport.hasReprocessableRows ?? selectedBankImport.rows.some((row) => ['Skipped', 'Error', 'RolledBack'].includes(row.status)))
                    }>
                    <RefreshCw className="h-4 w-4" />
                    Повторить
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRollbackBankImport(selectedBankImport.id)}
                    aria-label={`Откатить импорт выписки ${selectedBankImport.fileName || `#${selectedBankImport.id}`} из карточки`}
                    className="inline-flex items-center gap-2 rounded-lg border border-amber-200 px-3 py-2 text-sm font-medium text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={bankImportRollbackLoading || bankImportOpeningOperationId !== null || selectedBankImport.status === 'RolledBack' || !canEditMoneyOperations}>
                    <RotateCcw className="h-4 w-4" />
                    Откатить
                  </button>
                  <button
                    type="button"
                    ref={bankImportCloseRef}
                    onClick={closeBankImportDetail}
                    className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50"
                    aria-label="Закрыть импорт">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <dl aria-label="Реквизиты выписки" className="grid gap-2 border-b border-slate-100 px-3 py-2 text-sm sm:grid-cols-3 sm:px-6">
                <div className="min-w-0">
                  <dt className="text-xs text-slate-400">Компания</dt>
                  <dd className="break-words text-slate-800">{selectedBankImport.companyName?.trim() || 'Не определена'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-slate-400">Счёт</dt>
                  <dd className="break-words text-slate-800">{selectedBankImport.moneyAccountName?.trim() || 'Не определён'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-slate-400">Период выписки</dt>
                  <dd className="flex flex-wrap gap-x-1 text-slate-800">
                    {selectedBankImport.periodFrom ? <span>с {formatDate(selectedBankImport.periodFrom.slice(0, 10))}</span> : null}
                    {selectedBankImport.periodTo ? <span>по {formatDate(selectedBankImport.periodTo.slice(0, 10))}</span> : null}
                    {!selectedBankImport.periodFrom && !selectedBankImport.periodTo ? 'Не указан' : null}
                  </dd>
                </div>
              </dl>

              <div className="grid grid-cols-4 gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2 sm:px-6">
                <div className="min-w-0 rounded-xl bg-white p-2">
                  <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Прочитано строк</div>
                  <div className="mt-1 break-all text-sm font-semibold text-slate-900 sm:text-lg">{selectedBankImport.rowsRead}</div>
                </div>
                <div className="min-w-0 rounded-xl bg-white p-2">
                  <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Создано</div>
                  <div className="mt-1 break-all text-sm font-semibold text-emerald-600 sm:text-lg">{selectedBankImport.createdRows}</div>
                </div>
                <div className="min-w-0 rounded-xl bg-white p-2">
                  <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Пропущено</div>
                  <div className="mt-1 break-all text-sm font-semibold text-amber-600 sm:text-lg">{selectedBankImport.skippedRows}</div>
                </div>
                <div className="min-w-0 rounded-xl bg-white p-2">
                  <div className="text-[11px] leading-tight text-slate-400 sm:text-xs">Ошибки</div>
                  <div className="mt-1 break-all text-sm font-semibold text-red-600 sm:text-lg">{selectedBankImport.errorRows}</div>
                </div>
              </div>

              <form aria-label="Поиск по строкам выписки" className="space-y-1 border-b border-slate-100 px-3 py-2 sm:px-6"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, 1, bankImportRowSearch,
                    selectedBankImport.rowsPendingReconciliationOnly, selectedBankImport.rowsNeedingAttentionOnly);
                }}>
                <div className="flex flex-wrap gap-2">
                  <input type="search" aria-label="Поиск по строкам выписки" maxLength={200} value={bankImportRowSearch}
                    onChange={(event) => setBankImportRowSearch(event.target.value)}
                    placeholder="Контрагент, назначение, номер поручения или комментарий"
                    className="min-w-0 basis-full flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm sm:basis-auto" />
                  <button type="submit" disabled={bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                    className="rounded-lg border border-blue-200 px-3 py-2 text-sm text-blue-700 disabled:opacity-50">Найти</button>
                  {bankImportRowSearch || selectedBankImport.rowsSearch ? (
                    <button type="button" disabled={bankImportRollbackLoading || bankImportReprocessLoading}
                      onClick={() => {
                        setBankImportRowSearch('');
                        void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, 1, '',
                          selectedBankImport.rowsPendingReconciliationOnly, selectedBankImport.rowsNeedingAttentionOnly);
                      }}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Сбросить поиск</button>
                  ) : null}
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <SystemCheckbox type="checkbox" checked={selectedBankImport.rowsPendingReconciliationOnly === true}
                    disabled={bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                    onChange={event => void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, 1, selectedBankImport.rowsSearch ?? '', event.target.checked)} />
                  Только операции к сверке
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <SystemCheckbox type="checkbox" checked={selectedBankImport.rowsNeedingAttentionOnly === true}
                    disabled={bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                    onChange={event => void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, 1,
                      selectedBankImport.rowsSearch ?? '', false, event.target.checked)} />
                  Только проблемные строки без операции
                </label>
                {selectedBankImport.rowsNeedingAttentionOnly ? (
                  <p className="text-xs text-slate-600">Проверьте статус и причину в строке. Для сверки со счётом сначала нужна денежная операция.</p>
                ) : canEditMoneyOperations && (
                  <p className="text-xs text-slate-600">
                    Нажмите «Сверить со счётом» в нужной строке. Для поступления выберите доходный счёт, для списания — расходный.
                    Дата в строке взята из выписки. В списке подходящих счетов рядом с номером показана дата самого счёта.
                  </p>
                )}
                {selectedBankImport.rowsSearch ? <p className="break-words text-xs text-slate-500">
                  Поиск: «{selectedBankImport.rowsSearch}». Найдено: {selectedBankImport.rowsMatched} из {selectedBankImport.rowsTotal}.
                </p> : null}
                {selectedBankImport.rowsPendingReconciliationOnly && !selectedBankImport.rowsSearch && (
                  <p className="text-xs text-slate-500">К сверке: {selectedBankImport.rowsMatched} из {selectedBankImport.rowsTotal} строк.</p>
                )}
                {selectedBankImport.rowsNeedingAttentionOnly && !selectedBankImport.rowsSearch && (
                  <p className="text-xs text-slate-500">Требуют внимания: {selectedBankImport.rowsMatched} из {selectedBankImport.rowsTotal} строк.</p>
                )}
                {bankImportDetailsLoading ? <p role="status" className="text-xs text-slate-500">Загружаем строки выписки…</p> : null}
                {bankImportRefreshReason && !bankImportDetailsLoading && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
                    <p role="status">{bankImportRefreshReason === 'saved'
                      ? 'Изменения сохранены. Обновите выписку, чтобы увидеть результат.'
                      : bankImportRefreshReason === 'changed'
                        ? 'Операция изменилась. Обновите выписку перед следующим действием со строкой.'
                        : 'Результат сверки не подтверждён. Обновите выписку перед следующим действием со строкой.'}</p>
                    <button type="button" ref={bankImportRefreshRef}
                      onClick={() => void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current,
                        selectedBankImport.rowsPage ?? 1, selectedBankImport.rowsSearch ?? '',
                        selectedBankImport.rowsPendingReconciliationOnly, selectedBankImport.rowsNeedingAttentionOnly)}
                      className="rounded-lg border border-amber-300 bg-white px-3 py-2">Обновить строки выписки</button>
                  </div>
                )}
                {bankImportOpeningOperationId !== null ? <p role="status" className="text-xs text-slate-500">Открываем денежную операцию…</p> : null}
              </form>

              <div className="min-h-0 flex-1 overflow-auto px-3 py-3 sm:px-6">
                <table className="w-full min-w-[920px] text-sm">
                  <thead className="sticky top-0 bg-white text-xs uppercase text-slate-400">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Строка</th>
                      <th className="px-3 py-2 text-left font-medium">Загрузка и сверка</th>
                      <th className="px-3 py-2 text-left font-medium">Дата</th>
                      <th className="px-3 py-2 text-left font-medium">Сумма</th>
                      <th className="px-3 py-2 text-left font-medium">Контрагент</th>
                      <th className="px-3 py-2 text-left font-medium">Назначение</th>
                      <th className="px-3 py-2 text-left font-medium">Комментарий</th>
                      <th className="px-3 py-2 text-right font-medium">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedBankImport.rows.map((row) => (
                      <tr key={row.id} data-bank-import-row={row.id} data-bank-import-row-number={row.rowNumber} className="hover:bg-slate-50">
                        <td className="px-3 py-2 text-slate-500">{row.rowNumber}</td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getBankImportStatusClassName(row.status)}`}>
                            {getBankImportStatusLabel(row.status)}
                          </span>
                          {row.isInternalTransfer ? (
                            <div className="mt-1 text-xs font-medium text-emerald-700">Внутренний перевод</div>
                          ) : row.operationMatchStatus ? (
                            <div className={`mt-1 text-xs font-medium ${row.operationMatchStatus === 'Matched' ? 'text-emerald-700' : 'text-slate-700'}`}>
                              {row.operationMatchStatus === 'Matched' ? 'Сверено'
                                : row.operationMatchStatus === 'ClarificationRequired' ? 'Требует сверки'
                                  : row.operationMatchStatus === 'Ignored' ? 'Не учитывать' : 'Не сверено'}
                              {row.operationMatchStatus === 'Matched' && row.linkedInvoiceNumber && (
                                <div className="break-all font-normal">Счёт {row.linkedInvoiceNumber}</div>
                              )}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <div>{formatDate(row.date)}</div>
                          {row.paymentOrderNumber ? <div className="mt-1 break-all text-xs text-slate-500">Поручение №{row.paymentOrderNumber}</div> : null}
                        </td>
                        <td className="px-3 py-2">
                          <div>{formatMoney(row.amount)} {moneyBalanceCurrencyLabel(row.currency ?? null)}</div>
                          {row.moneyOperationId != null && row.moneyOperationId > 0 && !row.isInternalTransfer &&
                            (row.direction === 'Income' || row.direction === 'Expense') && (
                              <div className="mt-1 text-xs text-slate-600">
                                {row.direction === 'Income' ? 'Поступление' : 'Списание'}
                              </div>
                            )}
                        </td>
                        <td className="px-3 py-2">{row.counterpartyName || '—'}</td>
                        <td className="px-3 py-2">
                          <div className="line-clamp-2" title={row.purpose ?? undefined}>
                            {row.purpose || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-slate-500">{row.message || '—'}</td>
                        <td className="px-3 py-2 text-right">
                          {bankImportRefreshReason ? <span className="text-xs text-slate-500">Требуется обновление</span>
                            : row.moneyOperationId != null && row.moneyOperationId > 0 ? (
                            <div className="flex flex-wrap justify-end gap-1">
                              <button type="button" data-bank-import-action="edit" aria-label={`Открыть денежную операцию строки ${row.rowNumber}`}
                                disabled={!canEditMoneyOperations || bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                                onClick={() => void handleOpenImportedOperation(row.moneyOperationId!, selectedBankImport, 'edit', row)}
                                className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">Открыть операцию</button>
                              {row.operationMatchStatus === 'Matched' && !row.isInternalTransfer && (
                                <button type="button" data-bank-import-action="result" aria-label={`Результат сверки строки ${row.rowNumber}`}
                                  disabled={bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                                  onClick={() => void handleOpenImportedOperation(row.moneyOperationId!, selectedBankImport, 'result', row)}
                                  className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">
                                  Результат сверки
                                </button>
                              )}
                              {(row.isInternalTransfer || row.operationMatchStatus !== 'Matched') && <button type="button" data-bank-import-action="transfer"
                                aria-label={`${row.isInternalTransfer ? 'Открыть перевод' : 'Сверить перевод'} по строке ${row.rowNumber}`}
                                disabled={!canEditMoneyOperations || bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                                onClick={() => void handleOpenImportedOperation(row.moneyOperationId!, selectedBankImport, 'transfer', row)}
                                className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">{row.isInternalTransfer ? 'Открыть перевод' : 'Сверить перевод'}</button>}
                              {row.operationMatchStatus !== 'Matched' && !row.isInternalTransfer && <button type="button" data-bank-import-action="invoice" aria-label={`Сверить со счётом строку ${row.rowNumber}`}
                                disabled={!canEditMoneyOperations || bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                                onClick={() => void handleOpenImportedOperation(row.moneyOperationId!, selectedBankImport, 'invoice', row)}
                                className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">Сверить со счётом</button>}
                              {canOpenLinkedAccounts && row.operationMatchStatus !== 'Matched' && !row.isInternalTransfer && (
                                <button type="button" data-bank-import-action="history" aria-label={`История сверки строки ${row.rowNumber}`}
                                  disabled={bankImportDetailsLoading || bankImportOpeningOperationId !== null || bankImportRollbackLoading || bankImportReprocessLoading}
                                  onClick={() => void handleOpenImportedOperation(row.moneyOperationId!, selectedBankImport, 'history', row)}
                                  className="rounded-lg border border-blue-200 px-3 py-1 text-xs font-medium text-blue-700 disabled:opacity-50">История сверки</button>
                              )}
                            </div>
                          ) : <span className="text-xs text-slate-400">Операция не создана</span>}
                        </td>
                      </tr>
                    ))}
                    {selectedBankImport.rows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-3 py-8 text-center text-slate-500">
                          {selectedBankImport.rowsPendingReconciliationOnly ? 'Операции к сверке не найдены.'
                            : selectedBankImport.rowsNeedingAttentionOnly ? 'Проблемные строки без операции не найдены.' : 'Строки импорта не найдены.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {bankImportVisibleRowsTotal !== undefined && selectedBankImport.rowsPage !== undefined && selectedBankImport.rowsPageSize !== undefined
                && bankImportVisibleRowsTotal > selectedBankImport.rowsPageSize ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 text-sm sm:px-6">
                    <span>Страница {selectedBankImport.rowsPage} из {Math.ceil(bankImportVisibleRowsTotal / selectedBankImport.rowsPageSize)} · строк: {bankImportVisibleRowsTotal}</span>
                    <div className="flex gap-2">
                      <button type="button" disabled={bankImportDetailsLoading || bankImportRollbackLoading || bankImportReprocessLoading || selectedBankImport.rowsPage <= 1}
                        onClick={() => void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, selectedBankImport.rowsPage! - 1,
                          selectedBankImport.rowsSearch ?? '', selectedBankImport.rowsPendingReconciliationOnly, selectedBankImport.rowsNeedingAttentionOnly)}
                        className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50">Назад</button>
                      <button type="button" disabled={bankImportDetailsLoading || bankImportRollbackLoading || bankImportReprocessLoading || selectedBankImport.rowsPage * selectedBankImport.rowsPageSize >= bankImportVisibleRowsTotal}
                        onClick={() => void handleOpenBankImport(selectedBankImport.id, bankImportScopeRef.current, selectedBankImport.rowsPage! + 1,
                          selectedBankImport.rowsSearch ?? '', selectedBankImport.rowsPendingReconciliationOnly, selectedBankImport.rowsNeedingAttentionOnly)}
                        className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50">Далее</button>
                    </div>
                  </div>
                ) : null}
            </div>
          </div>,
          document.body,
        )}

      {activeTransferPair && canEditMoneyOperations && (
        <MoneyTransferPairDialog key={activeTransferPair.operation.id} operation={activeTransferPair.operation}
          onClose={resultUnconfirmed => {
            setTransferPair(null);
            if (resultUnconfirmed) refreshAfterTransferChange(activeTransferPair, 'unconfirmed');
          }}
          onSaved={() => {
            if (!isCurrentBankImportScope(activeTransferPair.scope)) return;
            setTransferPair(null);
            toast.success(activeTransferPair.operation.isInternalTransfer ? 'Подтверждение снято.' : 'Внутренний перевод подтверждён.', 'Деньги');
            refreshAfterTransferChange(activeTransferPair, 'saved');
          }}
        />
      )}
      {activeImportReconciliationResult && (
        <BankImportReconciliationResult operation={activeImportReconciliationResult.operation} canViewInvoices={canOpenLinkedAccounts}
          showReversals={activeImportReconciliationResult.showReversals}
          onClose={() => setImportReconciliationResult(null)} />
      )}
      <MoneyOperationModal
        source={apiSource ?? 'Bank'}
        initialData={editingOperation}
        moneyAccounts={moneyAccounts}
        preferredMoneyAccountId={moneyAccountId === '' ? undefined : moneyAccountId}
        responsibles={responsibles}
        categoryOptions={categoryDictionaryOptions}
        open={modalOpen}
        onClose={refreshReason => {
          const importEditor = bankImportOperationEditorRef.current;
          if (importEditor) setPendingUnallocatedAdvanceOperation(null);
          bankImportOperationEditorRef.current = null;
          setModalOpen(false);
          setEditingOperation(null);
          if (refreshReason) {
            void reload();
            if (importEditor) void refreshBankImportAfterReconciliation(importEditor, refreshReason);
          }
        }}
        onSave={handleSave}
        onReloadDistributionOperation={reloadDistributionOperation}
        isSaving={saving}
        preserveBankFact={bankImportOperationEditorRef.current !== null}
        reconcileImportedInvoices={bankImportOperationEditorRef.current?.reconcileInvoices}
      />
      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title="Удалить операцию?"
        description="Действие необратимо. Вы уверены, что хотите удалить операцию?"
        confirmLabel="Удалить"
        cancelLabel="Отмена"
        variant="danger"
        onConfirm={confirmDeleteOperation}
        onCancel={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={confirmBulkDeleteOpen}
        title="Удалить выбранные операции?"
        description={`Будет удалено операций: ${selectedOperationsCount}. Действие необратимо.`}
        confirmLabel="Удалить выбранные"
        cancelLabel="Отмена"
        variant="danger"
        onConfirm={confirmBulkDeleteOperations}
        onCancel={() => setConfirmBulkDeleteOpen(false)}
      />
      <ConfirmDialog
        open={Boolean(pendingUnallocatedAdvanceOperation)}
        title="Нераспределенный аванс"
        description="Банковское поступление не связано со счетом. Если сохранить его сейчас, оно будет отмечено как аванс без счета и останется в денежном журнале на проверке до привязки или разборки."
        confirmLabel="Отметить как аванс"
        cancelLabel="Вернуться к операции"
        variant="primary"
        onConfirm={confirmUnallocatedAdvanceOperation}
        onCancel={() => setPendingUnallocatedAdvanceOperation(null)}
      />
        </>
      )}
    </div>
  );
}
