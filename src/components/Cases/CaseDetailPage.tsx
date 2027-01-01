import { confirmedPaymentSelection, paymentExportLimit } from './caseFinancePayments';
import { buildCaseFinanceCsv } from '../../utils/caseFinanceCsv';
import {
  type CaseFinanceFilters as SummaryFinanceFilters, filterCaseFinance, financePaymentDescription, formatDocumentKind, formatFinanceStatus,
  formatFinanceType, getPaymentCalendarDate, paymentOrders, sortCasePayments,
  isPartialCasePayment, paymentDocumentOptions,
} from '../../utils/caseFinanceFilters';
import { downloadCsv } from '../../utils/csv';
import { sumLineAmounts } from '../../utils/lineItemMoney';
import { normalizeCourtSearch, parseJudicialUid } from '../../utils/courtSearch';
import { CaseTaskConversation, type CaseConversationFilters, type CaseConversationPosition, type CaseConversationSearchDraft } from './CaseTaskConversation';
import { captureCaseEditSource, caseDateInput, caseHearingInput, caseNullableTextInput, caseTextInput, caseWritSubmissionInput } from '../../utils/caseEditInput';
import { buildCaseUpdatePayload } from '../../utils/caseEditPayload';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { TablePagination } from '../ui/TablePagination';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useCaseTaskPage, CASE_TASK_PAGE_SIZES, type CaseTaskFilter } from '../../hooks/useCaseTaskPage';
import { CaseTaskActions } from './CaseTaskActions';
import { CasePaymentSummary } from './CasePaymentSummary';
import { getPaymentCalendarState, paymentCalendarStates, type PaymentCalendarState } from '../../utils/casePaymentCalendar';
import { CaseTaskRowMenu } from './CaseTaskRowMenu';
import { taskStatusClass } from '../../utils/taskStatusClass';
import { TASK_TYPE_OPTIONS } from '../Tasks/taskTypeOptions';
import { ClientPortalAccessPanel } from './ClientPortalAccessPanel';
import { CaseAppealDecisionAction } from './CaseAppealDecisionAction';
import { HearingTaskWizard } from './HearingTaskWizard';
import { CaseCourtMonitoring } from './CaseCourtMonitoring';
import { CasePreHearingActions } from './CasePreHearingActions';
import { CaseHearingPreparationChecklist } from './CaseHearingPreparationChecklist';
import { CasePositionTemplatePicker } from './CasePositionTemplatePicker';
import { CaseEnforcementJournal } from './CaseEnforcementJournal';
import { CasePostalJournal } from './CasePostalJournal';
import { CaseFinanceControls } from './CaseFinanceControls';
import { CaseInvoicesPanel } from './CaseInvoicesPanel';
import { sameFinanceFilters } from './caseFinanceFilters';
import { JournalPagination } from './CaseJournalShared';
import type { JournalAttempt } from './useCaseJournal';
import { CourtRecoveryPanel } from './CourtRecoveryPanel';
import { CourtPartiesReadError, CourtPartiesSummary } from './CourtPartiesSummary';
import { ExecutiveWritDocumentUpload } from './ExecutiveWritDocumentUpload';
import { CaseDocumentUploadStatusPanel } from './CaseDocumentUploadStatusPanel';
import { CaseYandexFolderPanel } from './CaseYandexFolderPanel';
import { MessengerDocumentDeliveryModal } from './MessengerDocumentDeliveryModal';
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  Briefcase,
  Check,
  ChevronDown,
  Clock3,
  ClipboardPlus,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileImage,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Gavel,
  Landmark,
  Link2Off,
  Loader2,
  ListFilter,
  ClipboardCheck,
  LockKeyhole,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Phone,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Send,
  Trash2,
  UploadCloud,
  UserRound,
  WalletCards,
  X,
} from 'lucide-react';

import { ApiHttpFailure, apiService, type ContactDirectoryItemDto, type LegalEntityDirectoryItem } from '../../services/api';
import { CaseParticipantContactLookup } from './CaseParticipantContactLookup';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentDeliveryOwner, type DocumentDeliveryOperation, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { useDialog } from '../../hooks/useDialog';
import { useNestedCaseOperationOwner, type CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';
import { awaitOwnedUiResult, StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { ObjectAuditHistoryCard } from '../ui/ObjectAuditHistoryCard';
import {
  ExternalWorkOrderApprovalHistoryPanel, ExternalWorkOrderApprovalPreview, ExternalWorkOrderApprovalStatusLabel,
} from './ExternalWorkOrderApprovalReview';
import { matchesSentApproval, validApprovalPage, validApprovalStatus } from '../../utils/externalWorkOrderSnapshot';
import type {
  ActResponsible,
  Client,
  ClientCase,
  ClientCaseConversationAttachment,
  ClientCaseConversationEntry,
  ClientCaseCourt,
  ClientCaseCourtComplaint,
  ClientCaseCourtEvent,
  ClientCaseCourtInstance,
  ClientCaseCourtParty,
  ClientCaseCourtSyncLog,
  ClientCaseCourtSyncRun,
  ClientCaseCourtSyncSearchResult,
  ClientCaseDocument,
  ClientCaseDocumentTemplate,
  CaseFinanceFilters,
  ClientCaseFinanceDetail,
  ClientCaseProceduralDeadline,
  ClientCaseRelatedParty,
  ClientCaseTimelineEntry,
  ClientCaseWorkOrder,
  ClientCaseWorkOrderItem,
  ExternalWorkOrderApprovalInput,
  ExternalWorkOrderApprovalPreview as WorkOrderApprovalPreview,
  ExternalWorkOrderApprovalStatus,
  DocumentStatusEntity,
  ProceduralDeadlineCalculationResult,
} from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { isCaseDocumentAccessDenied } from '../../utils/caseDocumentAccess';
import { CaseCourtEventDetails } from './CaseCourtEventDetails';
import { hasVersionTarget } from '../../utils/caseDocumentKey';
import { downloadBlob } from '../../utils/downloadBlob';
import { formatCurrencySmart } from '../../utils/formatters';
import { courtAmountToInput, hasInvalidCourtAmounts, parseCourtAmountInput } from '../../utils/courtAmounts';
import { buildCaseTaskPayload, getCaseStageTaskTemplates, isPretrialCaseStage, type CaseStageTaskTemplate } from '../../utils/caseTaskPayload';
import { useCaseTaskCreation } from './useCaseTaskCreation';
import { buildCourtCaseProcessSummary, buildCourtInstanceStage, type CourtProcessSummaryTone } from '../../utils/courtCaseSummary';
import { formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, getEffectiveScheduleTime, parseInstant, toTimeZoneDateKey, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_OPTIONS, USER_TIME_ZONE_SETTING_KEY } from '../../utils/timeZoneOptions';
import { isTaskOverdue, type TaskJournalItem } from '../../utils/taskJournalStore';

interface CaseDetailPageProps {
  caseId: number;
  navigation?: CaseDetailNavigation;
  onNavigationApplied?: (navigation: CaseDetailNavigation) => void;
  onBack: () => void;
  backLabel?: string;
  onOpenClient?: (clientId: number, caseId?: number) => void;
  onOpenLegalEntity?: (legalEntityId: number, caseId?: number) => void;
  onOpenFinance?: (caseItem: ClientCase) => void;
  onCreateInvoice?: (caseItem: ClientCase) => void;
  onCreatePayment?: (caseItem: ClientCase) => void;
  onOpenTask?: (taskId: number, position?: CaseConversationPosition) => void;
  onOpenTaskChat?: (taskId: number, position: CaseConversationPosition) => void;
  canEdit?: boolean;
  canDelete?: boolean;
  canLookupContacts?: boolean;
  canCreateContact?: boolean;
  canViewContactLegalEntities?: boolean;
  canManageContactResponsible?: boolean;
  canViewFinance?: boolean;
  canExportPayments?: boolean;
  canViewInvoices?: boolean;
  canCreateInvoices?: boolean;
  canExportFinance?: boolean;
  canViewTasks?: boolean;
  taskAccessKey?: string;
  caseAccessKey?: string;
  caseRefreshKey?: number;
  canCreateTasks?: boolean;
  canEditTasks?: boolean;
  canEditTaskBilling?: boolean;
  taskInvoiceAccessKey?: string | null;
  canExportTasks?: boolean;
  canSendMessenger?: boolean;
  canSendToYandexDisk?: boolean;
  canBindYandexDiskFolder?: boolean;
}

type CaseDetailTab = 'overview' | 'participants' | 'tasks' | 'court' | 'events' | 'enforcement' | 'postal' | 'finance' | 'workOrder' | 'documents' | 'conversation' | 'history';

export interface CaseDetailNavigation {
  tab: CaseDetailTab;
  courtOverview?: boolean;
  conversationPosition?: CaseConversationPosition;
}
type SummaryTone = 'slate' | 'emerald' | 'amber' | 'rose' | 'cyan';
type ParticipantSourceType = 'client' | 'legalEntity' | 'externalContact';
type DocumentSourceType = 'case' | 'task' | 'courtEvent' | 'workOrder' | 'invoice' | 'stage';

const INACTIVE_PROCEDURAL_DEADLINE_STATUSES = new Set(['closed', 'cancelled', 'archived']);
const UPCOMING_DEADLINE_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

function courtProcessSummaryClasses(tone: CourtProcessSummaryTone) {
  switch (tone) {
    case 'emerald':
      return 'border-emerald-200 bg-emerald-50 text-emerald-950';
    case 'blue':
      return 'border-blue-200 bg-blue-50 text-blue-950';
    case 'amber':
      return 'border-amber-200 bg-amber-50 text-amber-950';
    case 'rose':
      return 'border-rose-200 bg-rose-50 text-rose-950';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-900';
  }
}

function courtMovementStatusClasses(status?: string | null) {
  switch ((status || '').trim().toLowerCase()) {
    case 'scheduled':
      return 'border-blue-200 bg-blue-50 text-blue-800';
    case 'postponed':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'held':
    case 'completed':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'suspended':
      return 'border-violet-200 bg-violet-50 text-violet-800';
    case 'cancelled':
      return 'border-rose-200 bg-rose-50 text-rose-800';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700';
  }
}

const EMPTY_COURT_EVENT_DRAFT = {
  type: 'hearing',
  title: '',
  scheduledAt: '',
  status: 'scheduled',
  courtId: '',
  result: '',
  documentId: '',
};
type CourtEventDraft = typeof EMPTY_COURT_EVENT_DRAFT;

interface CourtInstanceDraft {
  courtId: string;
  courtName: string;
  courtCaseNumber: string;
  judicialUid: string;
  courtUrl: string;
  judgeName: string;
  courtroom: string;
  secretaryName: string;
  notes: string;
}

interface CourtComplaintDraft {
  complaintType: string;
  title: string;
  targetInstance: string;
  filedAt: string;
  filedBy: 'ours' | 'opponent' | 'unknown';
  status: string;
  clientCaseDocumentId: string;
  notes: string;
}

interface CaseEditDraft {
  originalSource: ClientCase;
  timeZoneId: string;
  title: string;
  description: string;
  status: string;
  caseNumber: string;
  caseType: string;
  stage: string;
  responsibleUserId: string;
  startDate: string;
  dueDate: string;
  feeAmount: string;
  courtClaimAmount: string;
  courtAwardedAmount: string;
  courtStateFeeAmount: string;
  priority: string;
  courtName: string;
  ourCourtRole: NonNullable<ClientCase['ourCourtRole']>;
  courtCaseNumber: string;
  courtUrl: string;
  nextHearingAt: string;
  claimant: string;
  claimantInn: string;
  claimantOgrn: string;
  defendant: string;
  defendantInn: string;
  defendantOgrn: string;
  thirdParties: string;
  representatives: string;
  judgeName: string;
  courtroom: string;
  courtSecretaryContacts: string;
  claimFiledAt: string;
  courtRegisteredAt: string;
  courtDecisionAt: string;
  courtDecisionEffectiveAt: string;
  executiveWritReceivedAt: string;
  executiveWritSubmittedAt: string;
  executiveWritSubmittedTo: 'fssp' | 'bank' | '';
  appealDeadlineAt: string;
  cassationDeadlineAt: string;
  motionDeadlineAt: string;
  objectionDeadlineAt: string;
  documentsSummary: string;
  eventHistory: string;
  strategy: string;
  isHiddenFromExecutor: boolean;
  inactivityRemindersEnabled: boolean;
  inactivityRemindersDisabledReason: string;
}

interface CaseStageDeadlineSuggestion {
  key: string;
  deadlineType: 'appeal' | 'cassation' | 'motion' | 'objection';
  title: string;
  description: string;
}

interface StageTransitionPromptState {
  previousStage: string;
  nextStage: string;
  taskTemplates: CaseStageTaskTemplate[];
  deadlineSuggestions: CaseStageDeadlineSuggestion[];
}

interface ParticipantDirectoryOption {
  key: string;
  sourceType: ParticipantSourceType;
  sourceId: number;
  label: string;
  description?: string;
}

const PARTICIPANT_DIRECTORY_PAGE_SIZE = 50;

type ParticipantDirectoryView = {
  scope: string;
  page: number;
  options: ParticipantDirectoryOption[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
};

const STATUS_LABELS: Record<string, string> = {
  Open: 'В работе',
  OnHold: 'Приостановлено',
  Closed: 'Закрыто',
  Lost: 'Проиграно',
};

const PRIORITY_LABELS: Record<string, string> = {
  low: 'Низкий',
  normal: 'Обычный',
  high: 'Высокий',
  urgent: 'Критический',
};

const TASK_STATUS_LABELS: Record<string, string> = {
  new: 'Новая',
  inProgress: 'В работе',
  waiting: 'Ожидает',
  onApproval: 'На согласовании',
  approved: 'Согласовано',
  revision: 'На доработке',
  overdueApproval: 'Согласование просрочено',
  done: 'Завершена',
  cancelled: 'Отменена',
};

const COURT_SYNC_STATUS_LABELS: Record<string, string> = {
  'external-sync-completed': 'Судебный источник проверен',
  'external-sync-error': 'Ошибка проверки судебного источника',
  'manual-check-recorded': 'Проверка записана',
  'binding-required': 'Нужна привязка суда',
  history: 'История',
};

const COURT_SOURCE_LABELS: Record<string, string> = {
  sudrf: 'ГАС «Правосудие»',
  'court-event': 'Судебное событие',
};

const DETAIL_TABS: Array<{ key: CaseDetailTab; label: string }> = [
  { key: 'overview', label: 'Обзор' },
  { key: 'participants', label: 'Участники' },
  { key: 'tasks', label: 'Задачи' },
  { key: 'court', label: 'Суд' },
  { key: 'events', label: 'События' },
  { key: 'enforcement', label: 'ФССП' },
  { key: 'postal', label: 'Почта РФ' },
  { key: 'finance', label: 'Финансы' },
  { key: 'workOrder', label: 'Заказ-наряд' },
  { key: 'documents', label: 'Документы' },
  { key: 'conversation', label: 'Переписка' },
  { key: 'history', label: 'История' },
];

const QUICK_ACCESS_HINTS: Partial<Record<CaseDetailTab, string>> = {
  participants: 'Стороны и контакты',
  tasks: 'Текущие и просроченные',
  court: 'Судебные дела и заседания',
  events: 'Журнал событий дела',
  enforcement: 'Исполнительные производства',
  postal: 'Почтовые отправления',
  finance: 'Счета и платежи',
  workOrder: 'Работы и согласование',
  documents: 'Все документы по делу',
  conversation: 'Сообщения и письма',
  history: 'Логи и действия',
};

const QUICK_ACCESS_ICONS = {
  overview: Briefcase,
  participants: UserRound,
  tasks: ClipboardCheck,
  court: Gavel,
  events: Clock3,
  enforcement: Landmark,
  postal: Mail,
  finance: WalletCards,
  workOrder: ClipboardPlus,
  documents: FileText,
  conversation: MessageSquare,
  history: ListFilter,
};

const CASE_EXTERNAL_LINKS = [
  { label: 'ЕФРСБ', hint: 'Реестр банкротств', href: 'https://bankrot.fedresurs.ru/', Icon: Database },
];

const CASE_QUICK_LINK_CLASS = 'flex min-w-0 items-center gap-2.5 rounded-lg border border-transparent px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500';

function caseDetailLayout(tab: CaseDetailTab) {
  if (tab === 'postal' || tab === 'enforcement') {
    // Measure the card after the app menu and page padding. At 930px the journal
    // retains 662px alongside the 256px shortcuts and the 12px gap.
    return {
      container: '[container-type:inline-size] [container-name:case-journal]',
      columns: '[@container_case-journal_(min-width:930px)]:grid-cols-[minmax(0,1fr)_clamp(256px,27%,280px)]',
      shortcuts: '[@container_case-journal_(min-width:930px)]:grid-cols-1',
      jump: '[@container_case-journal_(min-width:930px)]:hidden',
    };
  }
  return {
    container: '',
    columns: 'xl:grid-cols-[minmax(0,1fr)_256px] 2xl:grid-cols-[minmax(0,1fr)_280px]',
    shortcuts: 'xl:grid-cols-1',
    jump: 'xl:hidden',
  };
}

function CaseQuickAccess({ tabs, activeTab, taskHint, onSelect }: {
  tabs: Array<{ key: CaseDetailTab; label: string }>;
  activeTab: CaseDetailTab;
  taskHint?: string;
  onSelect: (tab: CaseDetailTab) => void;
}) {
  const { shortcuts } = caseDetailLayout(activeTab);
  const hintId = useId();
  return (
    <nav aria-label="Быстрый доступ к разделам дела" className="rounded-xl border border-slate-200 bg-white p-3">
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Быстрый доступ</h2>
      <div className={`grid gap-1 min-[480px]:grid-cols-2 ${shortcuts}`}>
        {tabs.filter((tab) => tab.key !== 'overview').map((tab) => {
          const Icon = QUICK_ACCESS_ICONS[tab.key];
          return (
            <button
              key={tab.key}
              type="button"
              aria-label={`Быстрый доступ: ${tab.label}`}
              aria-describedby={`${hintId}-${tab.key}`}
              aria-current={activeTab === tab.key ? 'page' : undefined}
              onClick={() => onSelect(tab.key)}
              className={`${CASE_QUICK_LINK_CLASS} ${activeTab === tab.key ? 'border-blue-200 bg-blue-50' : 'hover:bg-slate-50'}`}
            >
              <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-700" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{tab.label}</span>
                <span id={`${hintId}-${tab.key}`} className="block text-xs text-slate-500">{tab.key === 'tasks' && taskHint ? taskHint : QUICK_ACCESS_HINTS[tab.key]}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className={`mt-2 grid gap-1 border-t border-slate-100 pt-2 min-[480px]:grid-cols-2 ${shortcuts}`}>
        {CASE_EXTERNAL_LINKS.map(({ label, hint, href, Icon }) => (
          <a key={label} href={href} target="_blank" rel="noopener noreferrer" className={`${CASE_QUICK_LINK_CLASS} hover:bg-slate-50`} aria-label={`${label}, открывается в новой вкладке`}>
            <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-700" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-slate-900">{label}</span>
              <span className="block text-xs text-slate-500">{hint}</span>
            </span>
            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          </a>
        ))}
      </div>
    </nav>
  );
}

const FALLBACK_DOCUMENT_TEMPLATE_OPTIONS: ClientCaseDocumentTemplate[] = [
  { key: 'case-summary', label: 'Справка по делу', documentType: 'Карточка дела' },
  { key: 'claim', label: 'Исковое заявление', documentType: 'Иск' },
  { key: 'motion', label: 'Ходатайство', documentType: 'Ходатайство' },
  { key: 'objection', label: 'Возражение', documentType: 'Возражение' },
  { key: 'court-letter', label: 'Письмо в суд', documentType: 'Переписка' },
  { key: 'power-of-attorney', label: 'Доверенность', documentType: 'Доверенность' },
  { key: 'application', label: 'Заявление', documentType: 'Заявление' },
  { key: 'procedural-document', label: 'Процессуальный документ', documentType: 'Процессуальный документ' },
].map((template) => ({ ...template, heading: template.label }));

const FALLBACK_DOCUMENT_TYPE_OPTIONS = [
  'Карточка дела',
  'Иск',
  'Ходатайство',
  'Возражение',
  'Переписка',
  'Доверенность',
  'Исполнительный лист',
  'Заявление',
  'Процессуальный документ',
  'Доказательство',
];

const FALLBACK_DOCUMENT_STATUS_OPTIONS = [
  'Подготовлен',
  'На согласовании',
  'Согласован',
  'Подписан',
  'Отправлен',
  'Получен',
  'Архив',
];

const CASE_STATUS_OPTIONS = [
  { value: 'Open', label: 'В работе' },
  { value: 'OnHold', label: 'Приостановлено' },
  { value: 'Closed', label: 'Закрыто' },
  { value: 'Lost', label: 'Проиграно' },
];

const CASE_PRIORITY_OPTIONS = [
  { value: 'low', label: 'Низкий' },
  { value: 'normal', label: 'Обычный' },
  { value: 'high', label: 'Высокий' },
  { value: 'urgent', label: 'Критический' },
];

const CASE_TASK_FILTERS: Array<{ value: CaseTaskFilter; label: string }> = [
  { value: 'active', label: 'Активные' },
  { value: 'overdue', label: 'Просроченные' },
  { value: 'done', label: 'Закрытые' },
  { value: 'cancelled', label: 'Отменённые' },
  { value: 'all', label: 'Все' },
];

const COURT_INSTANCE_TABS = [
  { value: 'first', label: '1-я инстанция', hint: 'Городской, районный или мировой суд' },
  { value: 'appeal', label: 'Апелляция', hint: 'Апелляционная инстанция' },
  { value: 'cassation', label: 'Кассация', hint: 'Кассационная инстанция' },
  { value: 'supreme', label: 'Верховный суд', hint: 'Верховный суд РФ' },
];

const COURT_COMPLAINT_TYPES = [
  { value: 'appealComplaint', label: 'Апелляционная жалоба' },
  { value: 'privateComplaint', label: 'Частная жалоба' },
  { value: 'cassationComplaint', label: 'Кассационная жалоба' },
  { value: 'supervisoryComplaint', label: 'Жалоба в Верховный суд' },
  { value: 'other', label: 'Иная жалоба' },
];

const COURT_COMPLAINT_STATUSES = [
  { value: 'draft', label: 'Черновик' },
  { value: 'filed', label: 'Подана' },
  { value: 'accepted', label: 'Принята' },
  { value: 'returned', label: 'Возвращена' },
  { value: 'satisfied', label: 'Удовлетворена' },
  { value: 'rejected', label: 'Отклонена' },
];

const WORK_ORDER_STATUS_OPTIONS = [
  { value: 'draft', label: 'Черновик' },
  { value: 'pending_approval', label: 'На согласовании' },
  { value: 'revision_required', label: 'На доработке' },
  { value: 'approved', label: 'Согласован' },
  { value: 'invoice_created', label: 'Счет выставлен' },
  { value: 'cancelled', label: 'Отменен' },
];

interface CaseDetailViewState {
  activeTab?: CaseDetailTab;
  courtOverview?: boolean;
  taskFilter?: CaseTaskFilter;
  taskFiltersExpanded?: boolean;
  participantSourceType?: ParticipantSourceType;
  participantRole?: string;
  documentTemplateKey?: string;
  documentTypeDraft?: string;
  documentStatusDraft?: string;
}

interface DocumentPreviewState {
  document: ClientCaseDocument;
  url: string;
  contentType: string;
  fileName: string;
  htmlContent?: string;
  textContent?: string;
}

const MAX_INLINE_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const DOCUMENT_CONTENT_TIMEOUT_MS = 120_000;

interface WorkOrderHeaderDraft {
  title: string;
  status: string;
  currency: string;
  notes: string;
}

interface WorkOrderItemDraft {
  serviceName: string;
  description: string;
  executorUserId: string;
  dueDate: string;
  quantity: string;
  unitPrice: string;
}

function getCaseDetailViewStateKey(caseId: number, actor: string) {
  return `pp.case-detail.${caseId}.view.v2.${encodeURIComponent(actor)}`;
}

function isCaseDetailTab(value: unknown): value is CaseDetailTab {
  return typeof value === 'string' && DETAIL_TABS.some((tab) => tab.key === value);
}

function isCaseTaskFilter(value: unknown): value is CaseTaskFilter {
  return typeof value === 'string' && CASE_TASK_FILTERS.some((filter) => filter.value === value);
}

function isParticipantSourceType(value: unknown): value is ParticipantSourceType {
  return value === 'client' || value === 'legalEntity' || value === 'externalContact';
}

function readCaseDetailViewState(caseId: number, actor: string | null): CaseDetailViewState {
  if (!actor) return {};
  if (typeof window === 'undefined') return {};

  try {
    const raw = window.sessionStorage.getItem(getCaseDetailViewStateKey(caseId, actor));
    if (!raw) return {};

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      activeTab: isCaseDetailTab(parsed.activeTab) ? parsed.activeTab : undefined,
      courtOverview: parsed.courtOverview === true,
      taskFilter: isCaseTaskFilter(parsed.taskFilter) ? parsed.taskFilter : undefined,
      taskFiltersExpanded: typeof parsed.taskFiltersExpanded === 'boolean' ? parsed.taskFiltersExpanded : undefined,
      participantSourceType: isParticipantSourceType(parsed.participantSourceType) ? parsed.participantSourceType : undefined,
      participantRole: typeof parsed.participantRole === 'string' ? parsed.participantRole : undefined,
      documentTemplateKey: typeof parsed.documentTemplateKey === 'string' ? parsed.documentTemplateKey : undefined,
      documentTypeDraft: typeof parsed.documentTypeDraft === 'string' ? parsed.documentTypeDraft : undefined,
      documentStatusDraft: typeof parsed.documentStatusDraft === 'string' ? parsed.documentStatusDraft : undefined,
    };
  } catch {
    return {};
  }
}

function writeCaseDetailViewState(caseId: number, actor: string | null, state: CaseDetailViewState) {
  if (!actor) return;
  if (typeof window === 'undefined') return;

  try {
    window.sessionStorage.setItem(getCaseDetailViewStateKey(caseId, actor), JSON.stringify(state));
  } catch {
    /** */
  }
}

function formatMoney(value?: number | null) {
  return typeof value === 'number' ? formatCurrencySmart(value).full : '—';
}

function formatRussianCount(value: number, forms: readonly [string, string, string]): string {
  const absolute = Math.abs(value);
  const lastTwo = absolute % 100;
  const last = absolute % 10;
  const form = lastTwo >= 11 && lastTwo <= 14
    ? forms[2]
    : last === 1
      ? forms[0]
      : last >= 2 && last <= 4
        ? forms[1]
        : forms[2];

  return `${value} ${form}`;
}

const COURT_CHECK_UNCONFIRMED = 'Проверка судебного источника не подтвердилась. Проверьте журнал судебных проверок и вкладку «Документы».';

function buildCourtSyncOverviewMessage(result: ClientCaseCourtSyncRun) {
  if (result.status !== 'external-sync-completed') {
    return result.message;
  }
  if (result.conflictItems?.length || hasCourtConflicts(result)) return result.message || 'Нужно сверить расхождения с судом.';

  const parts = [
    [result.createdCourtEvents ?? 0, ['событие', 'события', 'событий'] as const],
    [result.createdCourtParties ?? 0, ['участник', 'участника', 'участников'] as const],
    [result.createdCourtActDocuments ?? 0, ['сводка судебного события', 'сводки судебных событий', 'сводок судебных событий'] as const],
    [result.createdProceduralDeadlines ?? 0, ['процессуальный срок', 'процессуальных срока', 'процессуальных сроков'] as const],
  ]
    .filter(([count]) => Number(count) > 0)
    .map(([count, forms]) => formatRussianCount(Number(count), forms as readonly [string, string, string]));
  // The same event may be listed both in the delta and in the counters.
  if (!parts.length && result.newItems?.length) {
    parts.push(formatRussianCount(result.newItems.length, ['новая запись', 'новые записи', 'новых записей']));
  }
  if (result.changedItems?.length) {
    parts.push(formatRussianCount(result.changedItems.length, ['изменённая запись', 'изменённые записи', 'изменённых записей']));
  } else {
    if (result.updatedCourtEvents) {
      parts.push(formatRussianCount(result.updatedCourtEvents, ['обновлённое событие', 'обновлённых события', 'обновлённых событий']));
    }
    if (result.updatedFields?.length) {
      parts.push(formatRussianCount(result.updatedFields.length, ['обновлённое поле', 'обновлённых поля', 'обновлённых полей']));
    }
  }
  if (result.removedItems?.length) {
    parts.push(formatRussianCount(result.removedItems.length, ['запись исчезла из источника', 'записи исчезли из источника', 'записей исчезли из источника']));
  }
  const checkedAt = formatRuDateTime(result.checkedAt);
  if ((result.pendingCourtActDocuments ?? 0) > 0) {
    parts.push(`сводки ожидают обязательных копий: ${result.pendingCourtActDocuments}; сроки и напоминания сохранены`);
  }

  if (parts.length === 0) {
    return `Судебный источник проверен: новых изменений не найдено${checkedAt ? `. Проверено ${checkedAt}` : ''}.`;
  }

  return `Судебный источник обновлён: ${parts.join(', ')}${checkedAt ? `. Проверено ${checkedAt}` : ''}.`;
}

function formatFileSize(value?: number | null) {
  if (!value || value <= 0) return '0 Б';
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`;
  return `${(value / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatRuDateTime(
  value?: string | null,
  timeZoneId: string | null | undefined = activeCaseTimeZoneId,
) {
  if (!value) return '';
  return formatDateTimeInTimeZone(value, timeZoneId) || toRuDate(value);
}

function formatCourtSchedule(
  value?: string | null,
  allDay?: boolean,
  timeZoneId: string | null | undefined = activeCaseTimeZoneId,
) {
  if (!value) return '';
  if (allDay === false) return formatRuDateTime(value, timeZoneId);

  const date = toRuDate(value);
  return allDay === true && date ? `${date} · весь день` : date;
}

function formatCourtEventSchedule(event: Pick<ClientCaseCourtEvent, 'scheduledAt' | 'allDay'>) {
  return formatCourtSchedule(event.scheduledAt, event.allDay);
}

function toDateInputValue(value?: string | null) {
  return value ? String(value).slice(0, 10) : '';
}

function parseMoneyInput(value: string, fallback = 0) {
  const normalized = value.trim().replace(',', '.');
  if (!normalized) return fallback;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildWorkOrderHeaderDraft(workOrder: ClientCaseWorkOrder | null): WorkOrderHeaderDraft {
  return {
    title: workOrder?.title ?? '',
    status: workOrder?.status ?? 'draft',
    currency: workOrder?.currency ?? 'RUB',
    notes: workOrder?.notes ?? '',
  };
}

function buildWorkOrderItemDraft(item?: ClientCaseWorkOrderItem | null): WorkOrderItemDraft {
  return {
    serviceName: item?.serviceName ?? '',
    description: item?.description ?? '',
    executorUserId: item?.executorUserId ? String(item.executorUserId) : '',
    dueDate: toDateInputValue(item?.dueDate),
    quantity: item ? String(item.quantity) : '1',
    unitPrice: item ? String(item.unitPrice) : '0',
  };
}

function buildWorkOrderItemPayload(draft: WorkOrderItemDraft) {
  return {
    serviceName: draft.serviceName.trim(),
    description: draft.description.trim() || undefined,
    executorUserId: draft.executorUserId ? Number(draft.executorUserId) : null,
    dueDate: draft.dueDate || null,
    quantity: parseMoneyInput(draft.quantity, 1),
    unitPrice: parseMoneyInput(draft.unitPrice, 0),
  };
}

type CaseFinancePayment = ClientCaseFinanceDetail['payments'][number];
type CaseFinanceRead =
  | { status: 'ready'; detail: ClientCaseFinanceDetail }
  | { status: 'denied' | 'error' };

function isFinanceAccessDenied(error: unknown) {
  return [401, 403, 404].some(status => error instanceof ApiHttpFailure
    ? error.status === status : isHttpErrorStatus(error, status));
}

function isCaseFinanceDetail(detail: ClientCaseFinanceDetail, caseId: number) {
  if (detail?.caseId !== caseId || !detail.totals || !Array.isArray(detail.invoices)
    || !Array.isArray(detail.payments) || !Array.isArray(detail.contracts)) return false;
  const { totals, filters } = detail;
  const sections = ['payments', 'contracts', 'invoices', 'powers', 'acts', 'operations'] as const;
  if (filters?.section && sections.some(key => key !== filters.section && detail[key]?.length)) return false;
  if ([totals.incomePlanned, totals.incomeOverdue, totals.expensePlanned, totals.expenseOverdue]
    .some(value => value !== undefined && !Number.isFinite(value))) return false;
  return [totals.feeAmount, totals.incomeTotal, totals.incomePaid, totals.incomeOutstanding, totals.incomeCount,
    totals.expenseTotal, totals.expensePaid, totals.expenseOutstanding, totals.expenseCount,
    totals.plannedMargin, totals.paidMargin, totals.outstandingBalance].every(Number.isFinite)
    && detail.invoices.every(invoice => Number.isSafeInteger(invoice?.id) && invoice.id > 0
      && [invoice.amount, invoice.paidAmount, invoice.outstandingAmount].every(Number.isFinite))
    && detail.contracts.every(contract => Number.isSafeInteger(contract?.id) && contract.id > 0)
    && (detail.operations === undefined ? filters?.section !== 'operations' : Array.isArray(detail.operations)
      && (filters?.section === 'operations' || detail.operations.length === 0)
      && detail.operations.every(row => Number.isSafeInteger(row?.id) && row.id !== 0 && Number.isFinite(row.amount)
        && typeof row.currency === 'string' && typeof row.direction === 'string' && typeof row.date === 'string'))
    && (detail.acts === undefined || (Array.isArray(detail.acts)
      && detail.acts.every(act => Number.isSafeInteger(act?.id) && act.id > 0 && Number.isFinite(act.amount))))
    && (detail.powers === undefined || (Array.isArray(detail.powers)
      && detail.powers.every(power => Number.isSafeInteger(power?.id) && power.id > 0 && typeof power.fileName === 'string')))
    && detail.payments.every(payment => Number.isSafeInteger(payment?.id) && payment.id > 0
      && [payment.amount, payment.paidAmount, payment.outstandingAmount].every(Number.isFinite))
    && isCurrentFinanceCalendar(detail);
}

const PAYMENT_CALENDAR_LABELS: Record<PaymentCalendarState, string> = {
  paid: 'Оплачено',
  planned: 'Ожидает',
  overdue: 'Просрочено',
  cancelled: 'Отменено',
  reversed: 'Списано сторно',
};

const PAYMENT_CALENDAR_CLASSES: Record<PaymentCalendarState, string> = {
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  planned: 'bg-blue-50 text-blue-700 border-blue-200',
  overdue: 'bg-rose-50 text-rose-700 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
  reversed: 'bg-slate-100 text-slate-600 border-slate-200',
};

function isCurrentFinanceCalendar({ payments, calendar }: ClientCaseFinanceDetail) {
  if (calendar == null) return true;
  if (calendar.paymentCount !== payments.length || ![calendar.planTotal, calendar.paidTotal,
    calendar.outstandingTotal, calendar.overdueTotal].every(Number.isFinite)) return false;

  // The API counts reversed installments in paymentCount only.
  const counts = { planned: 0, paid: 0, overdue: 0, cancelled: 0, reversed: 0 };
  for (const payment of payments) counts[getPaymentCalendarState(payment)]++;
  return calendar.paidCount === counts.paid && calendar.plannedCount === counts.planned
    && calendar.overdueCount === counts.overdue && calendar.cancelledCount === counts.cancelled;
}

function getPaymentCalendarMonthLabel(key: string) {
  if (key === 'unknown') {
    return 'Без даты';
  }

  const [year, month] = key.split('-').map(Number);
  const date = new Date(year, month - 1, 1);
  return new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' }).format(date);
}

function sumCalendarMoney(payments: CaseFinancePayment[], field: 'amount' | 'paidAmount' | 'outstandingAmount') {
  return sumLineAmounts(payments.map(payment => payment[field]), true);
}

function groupPaymentCalendar(payments: CaseFinancePayment[]) {
  const groups = new Map<string, CaseFinancePayment[]>();

  payments.forEach((payment) => {
    const key = getPaymentCalendarDate(payment).slice(0, 7) || 'unknown';
    const group = groups.get(key);
    if (group) group.push(payment);
    else groups.set(key, [payment]);
  });

  return Array.from(groups.entries()).map(([key, items]) => ({
    key,
    label: getPaymentCalendarMonthLabel(key),
    items,
    total: sumCalendarMoney(items, 'amount'),
    paid: sumCalendarMoney(items, 'paidAmount'),
    outstanding: sumCalendarMoney(items, 'outstandingAmount'),
    overdueCount: items.filter((payment) => getPaymentCalendarState(payment) === 'overdue').length,
  }));
}

function getOwnerName(caseItem: ClientCase) {
  return caseItem.client?.name || caseItem.legalEntity?.shortName || caseItem.legalEntity?.fullName || '—';
}

function getResponsibleName(caseItem: ClientCase) {
  return caseItem.responsibleUser?.fullName || caseItem.responsibleUserName || 'Ответственный владельца';
}

function normalizeDirectoryOption(value?: string | null) {
  return (value ?? '').trim();
}

function mergeDirectoryOptions(...sources: Array<Array<string | null | undefined> | undefined>) {
  const seen = new Set<string>();
  const options: string[] = [];

  sources.flatMap((source) => source ?? []).forEach((rawValue) => {
    const value = normalizeDirectoryOption(rawValue);
    if (!value) return;

    const key = value.toLowerCase();
    if (seen.has(key)) return;

    seen.add(key);
    options.push(value);
  });

  return options;
}

function buildDocumentStatusOptions(statuses: DocumentStatusEntity[], documents: ClientCaseDocument[]) {
  const activeStatusNames = statuses
    .filter((status) => status.isActive !== false)
    .sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name, 'ru'))
    .map((status) => status.name);

  return mergeDirectoryOptions(
    activeStatusNames,
    documents.map((document) => document.status),
    FALLBACK_DOCUMENT_STATUS_OPTIONS,
  );
}

function formatCaseDocumentStatus(status: string) {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'archived') return 'В архиве';
  if (normalized === 'received') return 'Получен';
  return status;
}

function buildDocumentTypeOptions(
  directoryTypes: string[],
  templates: ClientCaseDocumentTemplate[],
  documents: ClientCaseDocument[],
) {
  return mergeDirectoryOptions(
    directoryTypes,
    templates.map((template) => template.documentType),
    documents.map((document) => document.documentType),
    FALLBACK_DOCUMENT_TYPE_OPTIONS,
  ).sort((a, b) => a.localeCompare(b, 'ru'));
}

function buildDocumentSourceOptions(
  sourceType: DocumentSourceType,
  tasks: TaskJournalItem[],
  courtEvents: ClientCaseCourtEvent[],
  workOrder: ClientCaseWorkOrder | null,
  financeDetail: ClientCaseFinanceDetail | null,
) {
  if (sourceType === 'task') {
    return tasks
      .filter((task) => task.id)
      .map((task) => ({ value: String(task.id), label: task.title || `Задача #${task.id}` }));
  }

  if (sourceType === 'courtEvent') {
    return courtEvents.map((event) => ({
      value: String(event.id),
      label: `${event.title || `Событие #${event.id}`} · ${formatCourtEventSchedule(event) || 'без даты'}`,
    }));
  }

  if (sourceType === 'workOrder' && workOrder?.id) {
    return [{ value: String(workOrder.id), label: workOrder.title || `Заказ-наряд #${workOrder.id}` }];
  }

  if (sourceType === 'invoice') {
    return (financeDetail?.invoices ?? []).filter(invoice => invoice.canOpen !== false).map((invoice) => ({
      value: String(invoice.id),
      label: `Счет №${invoice.number || invoice.id}`,
    }));
  }

  return [];
}

function toDocumentKeySegment(value: string) {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/giu, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'document';
}

function buildDocumentSourceKey({
  sourceType,
  sourceId,
  sourceStage,
  fileName,
  workOrderId,
}: {
  sourceType: DocumentSourceType;
  sourceId: string;
  sourceStage: string;
  fileName: string;
  workOrderId: number | null;
}) {
  const fileSegment = toDocumentKeySegment(fileName.replace(/\.[^.]+$/u, ''));
  const numericSourceId = Number(sourceId);

  if (sourceType === 'task' && Number.isInteger(numericSourceId) && numericSourceId > 0) {
    return `task-${numericSourceId}-${fileSegment}`;
  }

  if (sourceType === 'courtEvent' && Number.isInteger(numericSourceId) && numericSourceId > 0) {
    return `court-event-${numericSourceId}`;
  }

  if (sourceType === 'workOrder' && workOrderId) {
    return `work-order-${workOrderId}`;
  }

  if (sourceType === 'invoice' && Number.isInteger(numericSourceId) && numericSourceId > 0) {
    return `invoice-${numericSourceId}`;
  }

  if (sourceType === 'stage') {
    return `stage-${toDocumentKeySegment(sourceStage)}-${fileSegment}`;
  }

  return undefined;
}

function filterCaseDocumentTemplatesByCaseType(
  templates: ClientCaseDocumentTemplate[],
  caseType: string | null | undefined,
) {
  const normalizedCaseType = (caseType ?? '').trim().toLocaleLowerCase('ru');
  return templates.filter((template) => {
    const caseTypes = template.caseTypes ?? [];
    if (caseTypes.length === 0) return true;
    if (!normalizedCaseType) return false;
    return caseTypes.some((item) => item.trim().toLocaleLowerCase('ru') === normalizedCaseType);
  });
}

function getOwnerStatus(caseItem: ClientCase) {
  return caseItem.client?.clientStatus?.name
    || caseItem.legalEntity?.clientStatus?.name
    || (caseItem.client?.isActive === false ? 'Неактивен' : 'Активен');
}

function getOwnerPhone(caseItem: ClientCase) {
  return caseItem.client?.phone || caseItem.legalEntity?.phone || '';
}

function getOwnerEmail(caseItem: ClientCase) {
  return caseItem.client?.email || caseItem.legalEntity?.email || '';
}

function getOwnerInn(caseItem: ClientCase) {
  return caseItem.client?.legalEntity?.inn || caseItem.legalEntity?.inn || '';
}

function getOwnerOrganization(caseItem: ClientCase) {
  return caseItem.client?.legalEntity?.shortName
    || caseItem.client?.legalEntity?.fullName
    || caseItem.client?.company
    || caseItem.legalEntity?.shortName
    || caseItem.legalEntity?.fullName
    || '—';
}

function getOwnerAddress(caseItem: ClientCase) {
  return getPreferredAddress(caseItem.client?.addresses)
    || caseItem.client?.address
    || getPreferredAddress(caseItem.client?.legalEntity?.addresses)
    || caseItem.client?.legalEntity?.address
    || getPreferredAddress(caseItem.legalEntity?.addresses)
    || caseItem.legalEntity?.address
    || '';
}

function getPreferredAddress(addresses?: Client['addresses']) {
  return (addresses ?? [])
    .slice()
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
    .map((address) => address.unrestrictedValue || address.value)
    .find((value) => value?.trim())?.trim() ?? '';
}

function maskSensitiveValue(value: string, visibleTail = 4) {
  const normalized = value.trim();
  if (!normalized) return '—';
  const tailLength = Math.max(0, visibleTail);
  if (tailLength === 0) return '••••••••';
  if (normalized.length <= tailLength) return '••••';
  return `${'•'.repeat(Math.min(8, normalized.length - tailLength))}${normalized.slice(-tailLength)}`;
}

function isActiveProceduralDeadline(deadline: ClientCaseProceduralDeadline) {
  return !INACTIVE_PROCEDURAL_DEADLINE_STATUSES.has((deadline.status || '').trim().toLowerCase());
}

function getOverviewTaskCounts(caseItem: ClientCase, canViewTasks: boolean) {
  const { taskSummaryVisibility: visibility, openTaskCount: open, overdueTaskCount: overdue } = caseItem;
  if (!canViewTasks || (visibility !== 'full' && visibility !== 'partial')
    || open == null || !Number.isSafeInteger(open) || open < 0
    || overdue == null || !Number.isSafeInteger(overdue) || overdue < 0 || overdue > open) return null;
  return { open, overdue, partial: visibility === 'partial' };
}

function getRiskSummary(
  status: ClientCase['status'],
  deadlines: ClientCaseProceduralDeadline[],
  tasks: ReturnType<typeof getOverviewTaskCounts>,
): { value: string; tone: SummaryTone } {
  const activeDeadlines = deadlines.filter(isActiveProceduralDeadline);
  const overdueDeadlines = activeDeadlines.filter((deadline) => deadline.isOverdue).length;

  if (tasks?.overdue || overdueDeadlines > 0) {
    const parts = [
      tasks?.overdue ? `${tasks.partial ? 'доступных задач' : 'задач'}: ${tasks.overdue}` : '',
      overdueDeadlines > 0 ? `сроков: ${overdueDeadlines}` : '',
    ].filter(Boolean);
    return { value: `Просрочено ${parts.join(', ')}`, tone: 'rose' };
  }

  const warningDeadlines = activeDeadlines.filter((deadline) => deadline.isWarning).length;
  if (warningDeadlines > 0) {
    return { value: `Скоро сроков: ${warningDeadlines}`, tone: 'amber' };
  }

  if (!tasks) return { value: 'Сводка задач недоступна', tone: 'slate' };
  if (tasks.partial) {
    return { value: 'Не все задачи доступны', tone: 'slate' };
  }

  if (status === 'Closed') return { value: 'Дело закрыто', tone: 'slate' };
  return { value: 'Просрочек нет', tone: 'emerald' };
}

function getNearestCaseDateSummary(
  caseItem: ClientCase,
  deadlines: ClientCaseProceduralDeadline[],
  now = new Date(),
  timeZoneId?: string | null,
): { value: string; tone: SummaryTone } {
  const nowTime = now.getTime();
  const todayKey = toTimeZoneDateKey(now, timeZoneId) || toDateInputValue(now.toISOString());
  const warningDateKey = toTimeZoneDateKey(new Date(nowTime + UPCOMING_DEADLINE_WARNING_MS), timeZoneId)
    || toDateInputValue(new Date(nowTime + UPCOMING_DEADLINE_WARNING_MS).toISOString());
  const caseDueDateKey = toDateInputValue(caseItem.dueDate);
  const candidates = [
    caseItem.dueDate ? {
      date: caseItem.dueDate,
      label: 'Срок дела',
      allDay: true,
      overdue: Boolean(caseDueDateKey && caseDueDateKey < todayKey),
      warning: Boolean(caseDueDateKey && caseDueDateKey >= todayKey && caseDueDateKey <= warningDateKey),
      futureOnly: false,
    } : null,
    caseItem.nextHearingAt ? {
      date: caseItem.nextHearingAt,
      label: 'Заседание',
      allDay: false,
      overdue: false,
      warning: false,
      futureOnly: true,
    } : null,
    ...deadlines
      .filter(isActiveProceduralDeadline)
      .map((deadline) => ({
        date: deadline.dueAt,
        label: deadline.deadlineTypeLabel || deadline.title || 'Процессуальный срок',
        allDay: deadline.allDay,
        overdue: deadline.isOverdue,
        warning: deadline.isWarning,
        futureOnly: false,
      })),
  ]
    .filter((candidate): candidate is { date: string; label: string; allDay: boolean; overdue: boolean; warning: boolean; futureOnly: boolean } => Boolean(candidate))
    .map((candidate) => ({ ...candidate, time: getEffectiveScheduleTime(candidate.date, candidate.allDay, timeZoneId) }))
    .filter((candidate): candidate is typeof candidate & { time: number } => candidate.time !== null);

  const upcoming = candidates
    .filter((candidate) => !candidate.overdue && (!candidate.futureOnly || candidate.time >= nowTime))
    .sort((left, right) => left.time - right.time);
  const overdue = candidates
    .filter((candidate) => candidate.overdue)
    .sort((left, right) => right.time - left.time);
  const nearest = upcoming[0] ?? overdue[0];

  if (!nearest) return { value: '—', tone: 'slate' };

  const value = `${formatCourtSchedule(nearest.date, nearest.allDay, timeZoneId)} · ${nearest.label}`;
  if (nearest.overdue) return { value, tone: 'rose' };
  if (nearest.warning || (nearest.futureOnly && nearest.time - nowTime <= UPCOMING_DEADLINE_WARNING_MS)) {
    return { value, tone: 'amber' };
  }
  return { value, tone: 'slate' };
}

function getDateTime(value?: string | null) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function getResponsibleLastViewedAt(caseItem: ClientCase) {
  return caseItem.lastViewedByResponsibleAt ?? caseItem.lastViewedAt ?? null;
}

function getLatestCaseActivityTime(caseItem: ClientCase) {
  const authoritativeActivityTime = getDateTime(caseItem.lastMeaningfulActivityAt);
  if (authoritativeActivityTime !== null) return authoritativeActivityTime;

  const dates = [
    getDateTime(caseItem.activityConfirmedAt),
    getDateTime(caseItem.lastTaskAt),
    getDateTime(getResponsibleLastViewedAt(caseItem)),
    getDateTime(caseItem.createdAt),
  ].filter((value): value is number => value !== null);

  return dates.length > 0 ? Math.max(...dates) : null;
}

function getInactivitySummary(
  caseItem: ClientCase,
  canViewTasks: boolean,
  now = new Date(),
  timeZoneId?: string | null,
): { value: string; tone: SummaryTone; hint?: string } {
  const fullTaskAccess = canViewTasks && caseItem.taskSummaryVisibility === 'full';
  const latestActivityTime = fullTaskAccess ? getLatestCaseActivityTime(caseItem) : null;
  const latestActivity = latestActivityTime === null
    ? 'Последнее действие не определено'
    : `Последнее действие: ${formatRuDateTime(new Date(latestActivityTime).toISOString(), timeZoneId ?? undefined)}`;

  if (caseItem.inactivityRemindersEnabled === false) {
    return {
      value: 'Контроль выключен',
      tone: 'slate',
      hint: caseItem.inactivityRemindersDisabledReason?.trim() || (fullTaskAccess ? latestActivity : undefined),
    };
  }

  if (caseItem.status === 'Closed' || caseItem.status === 'Lost') {
    return { value: 'Дело завершено', tone: 'slate', hint: 'Автоконтроль не требуется' };
  }

  if (!fullTaskAccess) {
    return { value: 'Сведения недоступны', tone: 'slate', hint: 'Для просмотра нужна полная сводка задач' };
  }
  const exclusionReason = caseItem.inactivityControlExclusionReason?.trim();
  if (exclusionReason) {
    if (exclusionReason === 'Сведения автоконтроля недоступны из-за ограничений доступа') {
      return { value: 'Сведения недоступны', tone: 'slate', hint: exclusionReason };
    }
    if (exclusionReason === 'Есть активная задача') {
      return { value: exclusionReason, tone: 'emerald', hint: 'Отдельная контрольная задача пока не требуется' };
    }
    if (exclusionReason.toLocaleLowerCase('ru').includes('отключ')) {
      return { value: 'Контроль выключен', tone: 'slate', hint: exclusionReason };
    }
    return { value: 'Контроль приостановлен', tone: 'slate', hint: exclusionReason };
  }

  const nextControlTime = getDateTime(caseItem.nextInactivityControlAt);
  if (nextControlTime === null) {
    return { value: 'График не рассчитан', tone: 'amber', hint: latestActivity };
  }

  const nextControlLabel = formatRuDateTime(new Date(nextControlTime).toISOString(), timeZoneId ?? undefined);
  if (nextControlTime <= now.getTime()) {
    return {
      value: 'Пора проверить',
      tone: 'amber',
      hint: `Срок контроля: ${nextControlLabel || 'не определён'} · ${latestActivity}`,
    };
  }

  return {
    value: `Проверка ${nextControlLabel || 'запланирована'}`,
    tone: 'cyan',
    hint: latestActivity,
  };
}

type CourtSyncSummaryRecord = {
  needsReview?: boolean;
  status: ClientCaseCourtSyncLog['status'];
  occurredAt?: string | null;
};

const COURT_SYNC_SUMMARY_STATUSES = new Set<ClientCaseCourtSyncLog['status']>([
  'manual-check-recorded',
  'binding-required',
  'external-sync-completed',
  'external-sync-error',
]);

function getLatestCourtSyncSummaryRecord(
  caseItem: ClientCase,
  logs: ClientCaseCourtSyncLog[],
  lastResult: ClientCaseCourtSyncRun | null,
): CourtSyncSummaryRecord | null {
  const records: CourtSyncSummaryRecord[] = logs
    .filter((entry) => COURT_SYNC_SUMMARY_STATUSES.has(entry.status))
    .map((entry) => ({ status: entry.status, occurredAt: entry.occurredAt, needsReview: hasCourtConflicts(entry) }));

  if (lastResult?.clientCaseId === caseItem.id && COURT_SYNC_SUMMARY_STATUSES.has(lastResult.status)) {
    records.unshift({ status: lastResult.status, occurredAt: lastResult.checkedAt,
      needsReview: !!lastResult.conflictItems?.length || hasCourtConflicts(lastResult) });
  }

  const sortNewestFirst = (left: CourtSyncSummaryRecord, right: CourtSyncSummaryRecord) => {
    const parseTime = (value?: string | null) => {
      const parsed = value ? Date.parse(value) : Number.NaN;
      return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    };
    return parseTime(right.occurredAt) - parseTime(left.occurredAt);
  };

  // Ручная отметка не подтверждает работу внешнего источника и не должна
  // подменять последний фактический результат автоматической проверки.
  const latestSourceResult = records
    .filter((entry) => entry.status !== 'manual-check-recorded')
    .sort(sortNewestFirst)[0];
  if (latestSourceResult) return latestSourceResult;

  return records
    .filter((entry) => entry.status === 'manual-check-recorded')
    .sort(sortNewestFirst)[0] ?? null;
}

function hasCourtConflicts(entry: { status: string; message?: string | null }) {
  // Older journal rows contain only the server's summary, without the conflict list.
  return entry.status === 'external-sync-completed' && /конфликтов\s*:\s*[1-9]\d*/iu.test(entry.message ?? '');
}

function courtCheckLabel(entry: ClientCaseCourtSyncLog) {
  return hasCourtConflicts(entry) ? 'Нужно сверить расхождения с судом'
    : COURT_SYNC_STATUS_LABELS[entry.status] ?? 'Проверка судебного источника';
}

function hasCourtBindingDetails(source: Pick<ClientCaseCourtInstance, 'courtCaseNumber' | 'judicialUid' | 'courtUrl'>): boolean {
  return Boolean(source.courtCaseNumber?.trim() || source.judicialUid?.trim() || source.courtUrl?.trim());
}

function hasStoredCourtInstanceBinding(instances: ClientCaseCourtInstance[], caseId: number): boolean {
  return instances.some((instance) => instance.id > 0 && instance.clientCaseId === caseId && hasCourtBindingDetails(instance));
}

function getCourtSyncSummary(
  caseItem: ClientCase,
  hasInstanceBinding: boolean,
  logs: ClientCaseCourtSyncLog[],
  loading: boolean,
  loadError: string | null,
  lastResult: ClientCaseCourtSyncRun | null,
  unconfirmedAfter: number | null,
): { value: string; tone: SummaryTone } {
  if (!hasCourtBindingDetails(caseItem)) {
    if (hasInstanceBinding) return { value: 'Реквизиты в инстанции', tone: 'cyan' };
    return isPretrialCaseStage(caseItem)
      ? { value: 'Не требуется', tone: 'slate' }
      : { value: 'Нет привязки', tone: 'rose' };
  }

  const latestRecord = getLatestCourtSyncSummaryRecord(caseItem, logs, lastResult);
  // An earlier success or a manual note cannot confirm a failed request.
  if (unconfirmedAfter !== null && (latestRecord?.status === 'manual-check-recorded'
    || !(Date.parse(latestRecord?.occurredAt ?? '') > unconfirmedAfter))) {
    return { value: 'Проверка не подтверждена', tone: 'amber' };
  }
  if (latestRecord) {
    const date = toRuDate(latestRecord.occurredAt);
    switch (latestRecord.status) {
      case 'external-sync-completed':
        if (latestRecord.needsReview) return { value: date ? `Расхождения от ${date}` : 'Проверьте расхождения', tone: 'amber' };
        return { value: date ? `Проверен ${date}` : 'Источник проверен', tone: 'emerald' };
      case 'manual-check-recorded':
        return { value: date ? `Отмечено ${date}` : 'Отмечено вручную', tone: 'cyan' };
      case 'binding-required':
        return { value: 'Нет полной привязки', tone: 'rose' };
      case 'external-sync-error':
        return { value: date ? `Ошибка ${date}` : 'Ошибка проверки', tone: 'rose' };
      default:
        break;
    }
  }

  if (loading) return { value: 'Проверяем статус', tone: 'slate' };
  if (loadError) return { value: 'Статус недоступен', tone: 'amber' };
  return { value: 'Нужна проверка', tone: 'amber' };
}

type CaseTimelineRead = { status: 'ready'; entries: ClientCaseTimelineEntry[] } | { status: 'denied' | 'error' };

function isCaseTimeline(value: unknown, caseId: number): value is ClientCaseTimelineEntry[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<number>();
  for (const row of value) {
    if (!row || row.clientCaseId !== caseId || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id)
      || typeof row.text !== 'string' || !row.text.trim()
      || (row.occurredAt != null && (typeof row.occurredAt !== 'string' || !Number.isFinite(parseInstant(row.occurredAt).getTime())))) {
      return false;
    }
    ids.add(row.id);
  }
  return true;
}

function toDateInput(value: string | null | undefined) {
  return value ? String(value).slice(0, 10) : '';
}

let activeCaseTimeZoneId = normalizeUserTimeZoneId();

function setActiveCaseTimeZoneId(value?: string | null) {
  activeCaseTimeZoneId = normalizeUserTimeZoneId(value);
}

function fromDateTimeInput(value: string) {
  return value ? fromTimeZoneDateTimeInput(value, activeCaseTimeZoneId) : null;
}

function getNextCourtInstance(instance: string) {
  if (instance === 'first') return 'appeal';
  if (instance === 'appeal') return 'cassation';
  return 'supreme';
}

function isCourtForInstance(court: ClientCaseCourt, instance: string) {
  return court.instance === instance || (instance === 'supreme' && court.instance === 'supervision');
}

function caseSourceMatchesCourtInstance(caseItem: ClientCase, instance?: ClientCaseCourtInstance | null) {
  const caseUrl = caseItem.courtUrl?.trim();
  const instanceUrl = instance?.courtUrl?.trim();
  return Boolean(caseUrl && instanceUrl && caseUrl === instanceUrl);
}

type CourtLinkTarget = {
  instance: ClientCaseCourtInstance | null;
  url: string;
  includesCase: boolean;
};

function savedCourtLinks(caseItem: ClientCase, selected?: ClientCaseCourtInstance): CourtLinkTarget[] {
  const links: CourtLinkTarget[] = [];
  const caseUrl = caseItem.courtUrl?.trim();
  const instanceUrl = selected?.courtUrl?.trim();
  // A virtual row (id = 0) may mirror the case URL, but has no saved instance to detach.
  if (selected && selected.id > 0 && instanceUrl) {
    links.push({ instance: selected, url: instanceUrl, includesCase: caseSourceMatchesCourtInstance(caseItem, selected) });
  }
  if (caseUrl && !links.some(link => link.includesCase)) {
    links.push({ instance: null, url: caseUrl, includesCase: true });
  }
  return links;
}

function buildCourtInstanceDraft(instance?: ClientCaseCourtInstance | null): CourtInstanceDraft {
  return {
    courtId: instance?.courtId ? String(instance.courtId) : '',
    courtName: instance?.courtName ?? '',
    courtCaseNumber: instance?.courtCaseNumber ?? '',
    judicialUid: instance?.judicialUid ?? '',
    courtUrl: instance?.courtUrl ?? '',
    judgeName: instance?.judgeName ?? '',
    courtroom: instance?.courtroom ?? '',
    secretaryName: instance?.secretaryName ?? '',
    notes: instance?.notes ?? '',
  };
}

function matchesCourtDraft<T extends CourtInstanceDraft | CourtComplaintDraft>(draft: T, initial: T) {
  return (Object.keys(initial) as (keyof T)[]).every(key => draft[key] === initial[key]);
}

function courtTransferTarget(
  result: ClientCaseCourtSyncSearchResult, source: ClientCaseCourtInstance | undefined, instances: ClientCaseCourtInstance[],
  instanceDraft: CourtInstanceDraft, complaintDraft: CourtComplaintDraft,
) {
  if (!source || (source.instance !== 'first' && source.instance !== 'appeal')
    || result.instance !== source.instance || !result.canFetch || result.providerKey !== 'sudrf'
    || (!result.higherCourtMessage && !result.previewMilestones?.some(event => [
      'Направлено в вышестоящую инстанцию', 'Зарегистрирована жалоба или представление',
      source.instance === 'first' ? 'Поступила апелляционная жалоба' : 'Поступила кассационная жалоба',
    ].includes(event.title)))) return null;

  const uid = parseJudicialUid(result.judicialUid ?? '');
  if (!uid || uid !== parseJudicialUid(source.judicialUid ?? '')
    || !matchesCourtDraft(instanceDraft, buildCourtInstanceDraft(source))
    || !matchesCourtDraft(complaintDraft, buildCourtComplaintDraft(source.instance))) return null;
  const target = instances.find(item => item.instance === getNextCourtInstance(source.instance));
  // A movement on the source site is not proof of registration in the receiving court.
  if (!target || target.clientCaseId !== source.clientCaseId || target.id || target.complaints?.length
    || Object.values(buildCourtInstanceDraft(target)).some(value => value.trim())) return null;
  return { target, uid };
}

function buildCourtComplaintDraft(instance = 'first', complaint?: ClientCaseCourtComplaint | null): CourtComplaintDraft {
  return {
    complaintType: complaint?.complaintType ?? (instance === 'cassation' ? 'supervisoryComplaint' : instance === 'appeal' ? 'cassationComplaint' : 'appealComplaint'),
    title: complaint?.title ?? '',
    targetInstance: complaint?.targetInstance ?? getNextCourtInstance(instance),
    filedAt: toDateInput(complaint?.filedAt),
    filedBy: complaint?.filedBy ?? 'unknown',
    status: complaint?.status ?? 'draft',
    clientCaseDocumentId: complaint?.clientCaseDocumentId ? String(complaint.clientCaseDocumentId) : '',
    notes: complaint?.notes ?? '',
  };
}

function buildCaseEditDraft(caseItem: ClientCase, timeZoneId = activeCaseTimeZoneId): CaseEditDraft {
  return {
    originalSource: captureCaseEditSource(caseItem),
    timeZoneId,
    title: caseItem.title ?? '',
    description: caseItem.description ?? '',
    status: caseItem.status ?? 'Open',
    caseNumber: caseItem.caseNumber ?? '',
    caseType: caseItem.caseType ?? '',
    stage: caseItem.stage ?? '',
    responsibleUserId: caseItem.responsibleUserId ? String(caseItem.responsibleUserId) : '',
    startDate: toDateInput(caseItem.startDate),
    dueDate: toDateInput(caseItem.dueDate),
    feeAmount: typeof caseItem.feeAmount === 'number' ? String(caseItem.feeAmount) : '',
    courtClaimAmount: courtAmountToInput(caseItem.courtClaimAmount),
    courtAwardedAmount: courtAmountToInput(caseItem.courtAwardedAmount),
    courtStateFeeAmount: courtAmountToInput(caseItem.courtStateFeeAmount),
    priority: caseItem.priority ?? 'normal',
    courtName: caseItem.courtName ?? '',
    ourCourtRole: caseItem.ourCourtRole ?? '',
    courtCaseNumber: caseItem.courtCaseNumber ?? '',
    courtUrl: caseItem.courtUrl ?? '',
    nextHearingAt: toTimeZoneDateTimeInput(caseItem.nextHearingAt, timeZoneId),
    claimant: caseItem.claimant ?? '',
    claimantInn: caseItem.claimantInn ?? '',
    claimantOgrn: caseItem.claimantOgrn ?? '',
    defendant: caseItem.defendant ?? '',
    defendantInn: caseItem.defendantInn ?? '',
    defendantOgrn: caseItem.defendantOgrn ?? '',
    thirdParties: caseItem.thirdParties ?? '',
    representatives: caseItem.representatives ?? '',
    judgeName: caseItem.judgeName ?? '',
    courtroom: caseItem.courtroom ?? '',
    courtSecretaryContacts: caseItem.courtSecretaryContacts ?? '',
    claimFiledAt: toDateInput(caseItem.claimFiledAt),
    courtRegisteredAt: toDateInput(caseItem.courtRegisteredAt),
    courtDecisionAt: toDateInput(caseItem.courtDecisionAt),
    courtDecisionEffectiveAt: toDateInput(caseItem.courtDecisionEffectiveAt),
    executiveWritReceivedAt: toDateInput(caseItem.executiveWritReceivedAt),
    executiveWritSubmittedAt: toDateInput(caseItem.executiveWritSubmittedAt),
    executiveWritSubmittedTo: caseItem.executiveWritSubmittedTo ?? '',
    appealDeadlineAt: toDateInput(caseItem.appealDeadlineAt),
    cassationDeadlineAt: toDateInput(caseItem.cassationDeadlineAt),
    motionDeadlineAt: toDateInput(caseItem.motionDeadlineAt),
    objectionDeadlineAt: toDateInput(caseItem.objectionDeadlineAt),
    documentsSummary: caseItem.documentsSummary ?? '',
    eventHistory: caseItem.eventHistory ?? '',
    strategy: caseItem.strategy ?? '',
    isHiddenFromExecutor: Boolean(caseItem.isHiddenFromExecutor),
    inactivityRemindersEnabled: caseItem.inactivityRemindersEnabled !== false,
    inactivityRemindersDisabledReason: caseItem.inactivityRemindersDisabledReason ?? '',
  };
}

function buildCasePatchFromEditDraft(draft: CaseEditDraft): Partial<ClientCase> {
  return {
    title: caseTextInput(draft.title, draft.originalSource.title),
    description: caseTextInput(draft.description, draft.originalSource.description),
    status: draft.status,
    caseNumber: caseTextInput(draft.caseNumber, draft.originalSource.caseNumber),
    caseType: caseTextInput(draft.caseType, draft.originalSource.caseType),
    stage: caseTextInput(draft.stage, draft.originalSource.stage),
    responsibleUserId: draft.responsibleUserId ? Number(draft.responsibleUserId) : null,
    startDate: caseDateInput(draft.startDate, draft.originalSource.startDate),
    dueDate: caseDateInput(draft.dueDate, draft.originalSource.dueDate),
    feeAmount: Number(draft.feeAmount.replace(',', '.')) || 0,
    courtClaimAmount: parseCourtAmountInput(draft.courtClaimAmount),
    courtAwardedAmount: parseCourtAmountInput(draft.courtAwardedAmount),
    courtStateFeeAmount: parseCourtAmountInput(draft.courtStateFeeAmount),
    clearCourtClaimAmount: !draft.courtClaimAmount.trim(),
    clearCourtAwardedAmount: !draft.courtAwardedAmount.trim(),
    clearCourtStateFeeAmount: !draft.courtStateFeeAmount.trim(),
    priority: draft.priority,
    courtName: caseTextInput(draft.courtName, draft.originalSource.courtName),
    ourCourtRole: draft.ourCourtRole === (draft.originalSource.ourCourtRole ?? '') ? draft.originalSource.ourCourtRole ?? null : draft.ourCourtRole,
    courtCaseNumber: caseTextInput(draft.courtCaseNumber, draft.originalSource.courtCaseNumber),
    courtUrl: caseTextInput(draft.courtUrl, draft.originalSource.courtUrl),
    nextHearingAt: caseHearingInput(draft.nextHearingAt, draft.originalSource.nextHearingAt, draft.timeZoneId),
    claimant: caseTextInput(draft.claimant, draft.originalSource.claimant),
    claimantInn: caseNullableTextInput(draft.claimantInn, draft.originalSource.claimantInn),
    claimantOgrn: caseNullableTextInput(draft.claimantOgrn, draft.originalSource.claimantOgrn),
    defendant: caseTextInput(draft.defendant, draft.originalSource.defendant),
    defendantInn: caseNullableTextInput(draft.defendantInn, draft.originalSource.defendantInn),
    defendantOgrn: caseNullableTextInput(draft.defendantOgrn, draft.originalSource.defendantOgrn),
    thirdParties: caseTextInput(draft.thirdParties, draft.originalSource.thirdParties),
    representatives: caseTextInput(draft.representatives, draft.originalSource.representatives),
    judgeName: caseTextInput(draft.judgeName, draft.originalSource.judgeName),
    courtroom: caseTextInput(draft.courtroom, draft.originalSource.courtroom),
    courtSecretaryContacts: caseTextInput(draft.courtSecretaryContacts, draft.originalSource.courtSecretaryContacts),
    claimFiledAt: caseDateInput(draft.claimFiledAt, draft.originalSource.claimFiledAt),
    courtRegisteredAt: caseDateInput(draft.courtRegisteredAt, draft.originalSource.courtRegisteredAt),
    clearCourtRegisteredAt: !draft.courtRegisteredAt,
    courtDecisionAt: caseDateInput(draft.courtDecisionAt, draft.originalSource.courtDecisionAt),
    courtDecisionEffectiveAt: caseDateInput(draft.courtDecisionEffectiveAt, draft.originalSource.courtDecisionEffectiveAt),
    clearCourtDecisionEffectiveAt: !draft.courtDecisionEffectiveAt,
    executiveWritReceivedAt: caseDateInput(draft.executiveWritReceivedAt, draft.originalSource.executiveWritReceivedAt),
    clearExecutiveWritReceivedAt: !draft.executiveWritReceivedAt,
    ...caseWritSubmissionInput(draft.executiveWritSubmittedAt, draft.executiveWritSubmittedTo, draft.originalSource),
    appealDeadlineAt: caseDateInput(draft.appealDeadlineAt, draft.originalSource.appealDeadlineAt),
    cassationDeadlineAt: caseDateInput(draft.cassationDeadlineAt, draft.originalSource.cassationDeadlineAt),
    motionDeadlineAt: caseDateInput(draft.motionDeadlineAt, draft.originalSource.motionDeadlineAt),
    objectionDeadlineAt: caseDateInput(draft.objectionDeadlineAt, draft.originalSource.objectionDeadlineAt),
    documentsSummary: caseTextInput(draft.documentsSummary, draft.originalSource.documentsSummary),
    eventHistory: caseTextInput(draft.eventHistory, draft.originalSource.eventHistory),
    strategy: caseTextInput(draft.strategy, draft.originalSource.strategy),
    isHiddenFromExecutor: draft.isHiddenFromExecutor,
    inactivityRemindersEnabled: draft.inactivityRemindersEnabled,
    inactivityRemindersDisabledReason: draft.inactivityRemindersEnabled
      ? ''
      : caseTextInput(draft.inactivityRemindersDisabledReason, draft.originalSource.inactivityRemindersDisabledReason),
  };
}



function normalizeCaseStage(value?: string | null) {
  return (value ?? '').trim().toLocaleLowerCase('ru');
}

function hasCaseStageChanged(previousStage?: string | null, nextStage?: string | null) {
  const normalizedNextStage = normalizeCaseStage(nextStage);
  return Boolean(normalizedNextStage) && normalizeCaseStage(previousStage) !== normalizedNextStage;
}

function buildCaseStageDeadlineSuggestions(caseItem: ClientCase): CaseStageDeadlineSuggestion[] {
  if (isPretrialCaseStage(caseItem)) {
    return [];
  }

  const stageText = [
    normalizeCaseStage(caseItem.stage),
    normalizeCaseStage(caseItem.caseType),
  ].filter(Boolean).join(' ');
  const hasAny = (...aliases: string[]) => aliases.some((alias) => stageText.includes(alias));
  const suggestions: CaseStageDeadlineSuggestion[] = [];

  if (hasAny('апелл') && !caseItem.appealDeadlineAt) {
    suggestions.push({
      key: 'appeal-deadline',
      deadlineType: 'appeal',
      title: 'Добавить срок апелляции',
      description: 'Проверьте дату решения суда и зафиксируйте срок подачи апелляционной жалобы.',
    });
  }

  if (hasAny('кассац') && !caseItem.cassationDeadlineAt) {
    suggestions.push({
      key: 'cassation-deadline',
      deadlineType: 'cassation',
      title: 'Добавить срок кассации',
      description: 'Проверьте судебные акты и зафиксируйте срок подачи кассационной жалобы.',
    });
  }

  if (hasAny('судеб', 'перв', 'инстанц', 'заседан', 'подготов', 'иск') && !caseItem.motionDeadlineAt) {
    suggestions.push({
      key: 'motion-deadline',
      deadlineType: 'motion',
      title: 'Добавить срок ходатайств',
      description: 'Проверьте ближайшее заседание и поставьте контрольный срок для ходатайств и процессуальных документов.',
    });
  }

  if (hasAny('судеб', 'перв', 'инстанц', 'заседан') && !caseItem.objectionDeadlineAt) {
    suggestions.push({
      key: 'objection-deadline',
      deadlineType: 'objection',
      title: 'Добавить срок возражений',
      description: 'Проверьте материалы другой стороны и поставьте срок подготовки возражений.',
    });
  }

  return suggestions.slice(0, 2);
}

function buildStageTransitionPrompt(previousStage: string | null | undefined, nextCase: ClientCase): StageTransitionPromptState | null {
  if (!hasCaseStageChanged(previousStage, nextCase.stage)) {
    return null;
  }

  return {
    previousStage: previousStage?.trim() || 'не указан',
    nextStage: nextCase.stage?.trim() || 'не указан',
    taskTemplates: getCaseStageTaskTemplates(nextCase),
    deadlineSuggestions: buildCaseStageDeadlineSuggestions(nextCase),
  };
}

type CaseConversationSource = 'case' | 'tasks' | 'all';
type RetainedConversation = {
  source?: CaseConversationSource;
  filters?: CaseConversationFilters;
  draft?: CaseConversationSearchDraft;
  returnPosition?: CaseConversationPosition;
};

function retainedCaseState(scope: string) {
  const postal: JournalAttempt<'postal'> = { current: null };
  const enforcement: JournalAttempt<'enforcement'> = { current: null };
  const conversation: RetainedConversation = {};
  return { scope, draft: { current: null as CaseEditDraft | null }, postal, enforcement, conversation };
}

export function CaseDetailPage(props: CaseDetailPageProps) {
  const { user } = useAuth();
  const [explicitAccessRevision, setExplicitAccessRevision] = useState(0);
  useEffect(() => {
    const invalidateAccess = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as UserNotificationsChangedDetail | null : null;
      if (detail?.source === 'realtime'
        && (detail.reason === 'user-role-changed' || detail.reason === 'role-permissions-changed'))
        setExplicitAccessRevision(value => value + 1);
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, invalidateAccess);
    return () => window.removeEventListener(USER_NOTIFICATIONS_EVENT, invalidateAccess);
  }, []);
  const session = captureAuthSessionIdentity();
  const viewSessionKey = JSON.stringify([session.epoch, session.actor, session.authenticated]);
  const viewed = useRef({ sessionKey: viewSessionKey, marker: { current: null as number | null } });
  if (viewed.current.sessionKey !== viewSessionKey)
    viewed.current = { sessionKey: viewSessionKey, marker: { current: null } };
  const markedViewedCaseIdRef = viewed.current.marker;
  const accessScope = JSON.stringify([props.caseId, props.caseAccessKey, props.taskAccessKey,
    user?.id, user?.role?.id, user?.departmentId, user?.department,
    props.canLookupContacts ?? false, props.canCreateContact ?? false,
    props.canViewContactLegalEntities ?? false, props.canManageContactResponsible ?? false,
    props.canEdit ?? true, props.canDelete ?? true, props.canViewFinance ?? true, props.canExportPayments ?? false, props.canExportFinance ?? false, props.canViewTasks ?? true,
    props.canViewInvoices, props.canCreateInvoices,
    props.canCreateTasks ?? true, props.canEditTasks ?? false, props.canEditTaskBilling ?? props.canEditTasks ?? false,
    props.canExportTasks ?? false, props.canSendMessenger ?? false, props.canSendToYandexDisk ?? false,
    props.canBindYandexDiskFolder ?? false, session, explicitAccessRevision]);
  // Keep pending journal requests in memory only for the same case, login and permissions.
  const retainedEditor = useRef(retainedCaseState(accessScope));
  if (retainedEditor.current.scope !== accessScope)
    retainedEditor.current = retainedCaseState(accessScope);
  const owner = useDocumentDeliveryOwner(JSON.stringify([accessScope, props.caseRefreshKey]));
  const [deniedFinanceScope, setDeniedFinanceScope] = useState<string | null>(null);
  const onFinanceAccess = useCallback((allowed: boolean) => {
    if (!allowed && retainedEditor.current.scope === accessScope) retainedEditor.current.enforcement.current = null;
    setDeniedFinanceScope(allowed ? null : accessScope);
  }, [accessScope]);
  const guard = <Args extends unknown[],>(callback: ((...args: Args) => void) | undefined) => callback
    ? (...args: Args) => { if (owner.capture()) callback(...args); } : undefined;
  if (!captureAuthSessionIdentity().authenticated) return <p className="p-3 text-sm text-slate-600">Войдите в систему, чтобы открыть дело.</p>;
  return <CaseDetailScreen key={owner.scope} {...props} screenOwner={owner} retainedEditorDraft={retainedEditor.current.draft}
    financeDenied={deniedFinanceScope === accessScope} onFinanceAccess={onFinanceAccess}
    retainedPostalAttempt={retainedEditor.current.postal} markedViewedCaseIdRef={markedViewedCaseIdRef}
    retainedEnforcementAttempt={retainedEditor.current.enforcement}
    retainedConversation={retainedEditor.current.conversation}
    canPreviewClientPortal={user?.role?.name?.toLowerCase() === 'admin'}
    onBack={() => { if (owner.capture()) props.onBack(); }}
    onOpenClient={guard(props.onOpenClient)} onOpenLegalEntity={guard(props.onOpenLegalEntity)}
    onOpenFinance={guard(props.onOpenFinance)} onCreateInvoice={guard(props.onCreateInvoice)}
    onCreatePayment={guard(props.onCreatePayment)} onOpenTask={guard(props.onOpenTask)} onOpenTaskChat={guard(props.onOpenTaskChat)} />;
}

function CaseDetailScreen({
  screenOwner,
  financeDenied,
  onFinanceAccess,
  canPreviewClientPortal,
  retainedEditorDraft,
  retainedPostalAttempt,
  retainedEnforcementAttempt,
  retainedConversation,
  markedViewedCaseIdRef,
  caseId,
  navigation,
  onNavigationApplied,
  onBack,
  backLabel = 'Реестр дел',
  onOpenClient,
  onOpenLegalEntity,
  onOpenFinance,
  onCreateInvoice,
  onCreatePayment,
  onOpenTask,
  onOpenTaskChat,
  canEdit = true,
  canDelete = true,
  canLookupContacts = false,
  canCreateContact = false,
  canViewContactLegalEntities = false,
  canManageContactResponsible = false,
  canViewFinance = true,
  canExportPayments = false,
  canViewInvoices = canViewFinance,
  canCreateInvoices = canViewFinance,
  canExportFinance = false,
  canViewTasks = true,
  taskAccessKey = 'default',
  canCreateTasks = true,
  canEditTasks = false,
  canEditTaskBilling = canEditTasks,
  taskInvoiceAccessKey,
  canExportTasks = false,
  canSendMessenger = false,
  canSendToYandexDisk = false,
  canBindYandexDiskFolder = false,
}: CaseDetailPageProps & { screenOwner: CaseOperationParent; financeDenied: boolean; onFinanceAccess: (allowed: boolean) => void;
  canPreviewClientPortal: boolean; retainedEditorDraft: { current: CaseEditDraft | null }; retainedPostalAttempt: JournalAttempt<'postal'>;
  retainedEnforcementAttempt: JournalAttempt<'enforcement'>; retainedConversation: RetainedConversation;
  markedViewedCaseIdRef: { current: number | null } }) {
  const { confirm, prompt } = useDialog();
  const { capture: captureScreen, begin: beginScreenOperation, busy: pageBusy } = screenOwner;
  const viewStateActor = useMemo(() => captureAuthSessionIdentity().actor, []);
  const initialViewState = useMemo(() => {
    const savedState = readCaseDetailViewState(caseId, viewStateActor);
    return navigation ? { ...savedState, activeTab: navigation.tab,
      courtOverview: navigation.courtOverview ?? savedState.courtOverview } : savedState;
  }, [caseId, viewStateActor, navigation]);
  const canCreateCaseTask = canViewTasks && canCreateTasks;
  const [loadedCaseItem, setCaseItem] = useState<ClientCase | null>(null);
  const [caseItemAccessKey, setCaseItemAccessKey] = useState(taskAccessKey);
  const caseItem = useMemo(() => {
    if (!loadedCaseItem || caseItemAccessKey === taskAccessKey) return loadedCaseItem;
    return { ...loadedCaseItem, taskSummaryVisibility: 'none' as const, openTaskCount: 0, completedTaskCount: 0,
      overdueTaskCount: 0, taskProgressPercent: 0, lastTaskAt: null, lastMeaningfulActivityAt: null,
      nextInactivityControlAt: null, inactivityControlExclusionReason: 'Сведения автоконтроля недоступны из-за ограничений доступа' };
  }, [loadedCaseItem, caseItemAccessKey, taskAccessKey]);
  const currentCase = useRef(caseItem);
  currentCase.current = caseItem;
  const caseReadConfirmed = useRef(false);
  const caseReadSequence = useRef(0);
  const caseMainRead = useRef<AbortController | null>(null);
  const headerPrompt = useRef<AbortController | null>(null);
  useEffect(() => () => { caseMainRead.current?.abort(); headerPrompt.current?.abort(); }, []);
  const [caseTaskBulkBusy, setCaseTaskBulkBusy] = useState(false);
  const [caseTimeZoneId, setCaseTimeZoneId] = useState(() => normalizeUserTimeZoneId());
  const [responsibles, setResponsibles] = useState<ActResponsible[]>([]);
  const documentSourceKey = JSON.stringify([caseId, taskAccessKey]);
  const [documentSourceTaskState, setDocumentSourceTaskState] = useState<{ key: string; items: TaskJournalItem[] }>({ key: documentSourceKey, items: [] });
  const documentSourceTasks = useMemo(
    () => documentSourceTaskState.key === documentSourceKey ? documentSourceTaskState.items : [],
    [documentSourceKey, documentSourceTaskState],
  );
  const [relatedParties, setRelatedParties] = useState<ClientCaseRelatedParty[]>([]);
  const [showArchivedParties, setShowArchivedParties] = useState(false);
  const [participantsLoadError, setParticipantsLoadError] = useState(false);
  const [participantReadAttempt, setParticipantReadAttempt] = useState(0);
  const [loadedDocuments, setDocuments] = useState<ClientCaseDocument[]>([]);
  const documentListReadSequence = useRef(0);
  const documents = useMemo(() => loadedDocuments.filter(document => document.clientCaseId === caseId), [loadedDocuments, caseId]);
  const [courtEvents, setCourtEvents] = useState<ClientCaseCourtEvent[]>([]);
  const [eventSearch, setEventSearch] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [eventDateFrom, setEventDateFrom] = useState('');
  const [eventDateTo, setEventDateTo] = useState('');
  const eventTypeOptions = useMemo(() => Array.from(new Map(courtEvents.map(event =>
    [event.eventType, event.eventTypeLabel || event.eventType])).entries())
    .sort((left, right) => left[1].localeCompare(right[1], 'ru')), [courtEvents]);
  const sortedCourtEvents = useMemo(() => [...courtEvents].sort((left, right) => {
    const leftTime = getEffectiveScheduleTime(left.scheduledAt, left.allDay, caseTimeZoneId) ?? -Infinity;
    const rightTime = getEffectiveScheduleTime(right.scheduledAt, right.allDay, caseTimeZoneId) ?? -Infinity;
    return leftTime === rightTime ? right.id - left.id : rightTime - leftTime;
  }), [courtEvents, caseTimeZoneId]);
  const eventPeriodInvalid = Boolean(eventDateFrom && eventDateTo && eventDateFrom > eventDateTo);
  const eventFiltersActive = Boolean(eventSearch.trim() || eventTypeFilter || eventDateFrom || eventDateTo);
  const visibleCourtEvents = useMemo(() => {
    const query = eventSearch.trim().toLocaleLowerCase('ru');
    return sortedCourtEvents.filter(event => {
      if (eventPeriodInvalid || (eventTypeFilter && event.eventType !== eventTypeFilter)) return false;
      if (query && ![event.title, event.description, event.courtName, event.resultSummary,
        event.courtCaseNumber, event.judgeName, event.courtroom]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase('ru').includes(query))) return false;
      if (!eventDateFrom && !eventDateTo) return true;
      if (!Number.isFinite(parseInstant(event.scheduledAt).getTime())) return false;
      const dateKey = event.allDay ? event.scheduledAt.slice(0, 10) : toTimeZoneDateKey(event.scheduledAt, caseTimeZoneId);
      return Boolean(dateKey) && (!eventDateFrom || dateKey >= eventDateFrom) && (!eventDateTo || dateKey <= eventDateTo);
    });
  }, [sortedCourtEvents, eventSearch, eventTypeFilter, eventDateFrom, eventDateTo, eventPeriodInvalid, caseTimeZoneId]);
  const [courtInstances, setCourtInstances] = useState<ClientCaseCourtInstance[]>([]);
  const [courtDirectory, setCourtDirectory] = useState<ClientCaseCourt[]>([]);
  const [courtParties, setCourtParties] = useState<ClientCaseCourtParty[]>([]);
  const [proceduralDeadlines, setProceduralDeadlines] = useState<ClientCaseProceduralDeadline[]>([]);
  const [courtSyncLogs, setCourtSyncLogs] = useState<ClientCaseCourtSyncLog[]>([]);
  const [courtSyncSearchResults, setCourtSyncSearchResults] = useState<ClientCaseCourtSyncSearchResult[]>([]);
  const [lastCourtSyncResult, setLastCourtSyncResult] = useState<ClientCaseCourtSyncRun | null>(null);
  const [courtSyncUnconfirmedAfter, setCourtSyncUnconfirmedAfter] = useState<number | null>(null);
  const [conversation, setConversation] = useState<ClientCaseConversationEntry[]>([]);
  const [workOrder, setWorkOrder] = useState<ClientCaseWorkOrder | null>(null);
  const workOrderReadSequence = useRef(0);
  const workOrderPublicationRead = useRef<AbortController | null>(null);
  const [participantDirectory, setParticipantDirectory] = useState<ParticipantDirectoryView>({ scope: '', page: 0, options: [], loading: false, error: null, hasMore: false });
  const caseTabContentRef = useRef<HTMLDivElement>(null);
  const caseManagementRef = useRef<HTMLDetailsElement>(null);
  const caseShortcutsRef = useRef<HTMLElement>(null);
  const invoicesOnly = !canViewFinance && canViewInvoices;
  const canOpenTab = useCallback((tab: CaseDetailTab | undefined) => {
    if (tab === 'finance') return canViewFinance || canViewInvoices;
    if (tab === 'enforcement') return canViewFinance;
    if (tab === 'tasks') return canViewTasks;
    return true;
  }, [canViewFinance, canViewInvoices, canViewTasks]);
  const [activeTab, setActiveTab] = useState<CaseDetailTab>(
    canOpenTab(initialViewState.activeTab)
      ? initialViewState.activeTab ?? 'overview'
      : 'overview',
  );
  const [courtOverview, setCourtOverview] = useState(initialViewState.courtOverview === true);
  const [loading, setLoading] = useState(true);
  const [participantsLoading, setParticipantsLoading] = useState(false);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [documentsLoadError, setDocumentsLoadError] = useState(false);
  const [courtDocumentsRequested, setCourtDocumentsRequested] = useState(false);
  const [courtEventsLoading, setCourtEventsLoading] = useState(true);
  const [courtEventsError, setCourtEventsError] = useState<string | null>(null);
  const [courtEventsReadAttempt, setCourtEventsReadAttempt] = useState(0);
  const eventJournalReadReady = !courtEventsLoading && !courtEventsError;
  const [courtInstancesLoading, setCourtInstancesLoading] = useState(true);
  const [courtInstancesError, setCourtInstancesError] = useState<string | null>(null);
  const [courtDirectoryLoading, setCourtDirectoryLoading] = useState(false);
  const [courtPartiesLoading, setCourtPartiesLoading] = useState(true);
  const [courtPartiesError, setCourtPartiesError] = useState<string | null>(null);
  const [courtPartiesReloadToken, setCourtPartiesReloadToken] = useState(0);
  const [proceduralDeadlinesLoading, setProceduralDeadlinesLoading] = useState(true);
  const [proceduralDeadlinesError, setProceduralDeadlinesError] = useState<string | null>(null);
  const [proceduralDeadlinesReadAttempt, setProceduralDeadlinesReadAttempt] = useState(0);
  const [courtSyncLogsLoading, setCourtSyncLogsLoading] = useState(true);
  const [courtSyncLogsError, setCourtSyncLogsError] = useState<string | null>(null);
  const [timelineReadAttempt, setTimelineReadAttempt] = useState(0);
  const [conversationLoading, setConversationLoading] = useState(false);
  const conversationPosition = useRef(canViewTasks && navigation?.tab === 'conversation'
    ? navigation.conversationPosition ?? retainedConversation.returnPosition : retainedConversation.returnPosition);
  const [conversationSource, setConversationSource] = useState<CaseConversationSource>(
    canViewTasks ? conversationPosition.current?.source ?? retainedConversation.source ?? 'case' : 'case',
  );
  const saveConversationReturnPosition = useCallback((position: CaseConversationPosition | undefined) => {
    if (!captureScreen()) return;
    retainedConversation.returnPosition = position
      ? { ...position, searchDraft: retainedConversation.draft ?? position.searchDraft } : undefined;
  }, [captureScreen, retainedConversation]);
  const changeConversationSource = (source: CaseConversationSource) => {
    if (source === conversationSource || !captureScreen()) return;
    conversationPosition.current = undefined;
    retainedConversation.returnPosition = undefined;
    retainedConversation.source = source;
    setConversationSource(source);
  };
  const [conversationAttempt, setConversationAttempt] = useState(0);
  const [conversationPublication, setConversationPublication] = useState(0);
  const conversationReadVersion = useRef(0);
  const sendingConversation = useRef(false);
  const [conversationError, setConversationError] = useState(false);
  const [financeFilters, setFinanceFilters] = useState<CaseFinanceFilters>();
  const [financeReadAttempt, setFinanceReadAttempt] = useState(0);
  const [workOrderLoading, setWorkOrderLoading] = useState(true);
  const [workOrderReadError, setWorkOrderReadError] = useState<string | null>(null);
  const [workOrderReadAttempt, setWorkOrderReadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [confirmedReloadToken, setConfirmedReloadToken] = useState(0);
  const [headerReloadToken, setHeaderReloadToken] = useState(0);
  const timelineRequest = useMemo(() => activeTab === 'history' && caseItem?.id === caseId
    ? { caseId, reloadToken, headerReloadToken, timelineReadAttempt } : null,
  [activeTab, caseItem?.id, caseId, reloadToken, headerReloadToken, timelineReadAttempt]);
  const [timelineResult, setTimelineResult] = useState<{ request: NonNullable<typeof timelineRequest>; value: CaseTimelineRead } | null>(null);
  const timeline = timelineResult && timelineResult.request === timelineRequest ? timelineResult.value : null;
  const workOrderSourceRequest = useMemo(() => activeTab === 'documents'
    ? { caseId, reloadToken, headerReloadToken, workOrderReadAttempt } : null,
  [activeTab, caseId, reloadToken, headerReloadToken, workOrderReadAttempt]);
  const [workOrderSourceResult, setWorkOrderSourceResult] = useState<typeof workOrderSourceRequest>(null);
  const canUseWorkOrderAsSource = workOrderSourceRequest !== null && workOrderSourceResult === workOrderSourceRequest
    && !workOrderLoading && !workOrderReadError && workOrder?.clientCaseId === caseId
    && Number.isSafeInteger(workOrder.id) && (workOrder.id ?? 0) > 0;
  // Keep the finance tab reachable so a fresh successful read can restore access.
  const canUseFinance = canViewFinance && !financeDenied;
  const createCaseInvoice = canViewInvoices && canCreateInvoices && !financeDenied
    ? onCreateInvoice : undefined;
  const financeRequest = useMemo(() => canViewFinance && caseItem?.id === caseId
    && (activeTab === 'finance' || activeTab === 'documents')
    ? { caseId, activeTab, reloadToken, headerReloadToken, financeReadAttempt,
      filters: activeTab === 'finance' ? financeFilters : undefined } : null,
  [canViewFinance, caseItem?.id, caseId, activeTab, reloadToken, headerReloadToken, financeReadAttempt, financeFilters]);
  const [financeResult, setFinanceResult] = useState<{ request: NonNullable<typeof financeRequest>; value: CaseFinanceRead } | null>(null);
  // A previous tab's response must disappear before the next read effect runs.
  const financeRead = financeResult && financeResult.request === financeRequest ? financeResult.value : null;
  const financeDetail = financeRead?.status === 'ready' ? financeRead.detail : null;
  const denyRegistryAccess = useCallback(() => {
    if (!financeRequest || !captureScreen()) return;
    onFinanceAccess(false);
    setFinanceResult({ request: financeRequest, value: { status: 'denied' } });
  }, [captureScreen, financeRequest, onFinanceAccess]);
  const [documentReloadToken, setDocumentReloadToken] = useState(0);
  const [courtSyncLogRevision, setCourtSyncLogRevision] = useState(0);
  const [creatingTask, setCreatingTask] = useState(false);
  const [savingHeader, setSavingHeader] = useState(false);
  const [reviewingPosition, setReviewingPosition] = useState(false);
  const [confirmingNextHearing, setConfirmingNextHearing] = useState(false);
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [uploadingDocument, setUploadingDocument] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);
  const [uploadingDocumentVersionId, setUploadingDocumentVersionId] = useState<number | null>(null);
  const [downloadingDocumentId, setDownloadingDocumentId] = useState<number | null>(null);
  const [previewingDocumentId, setPreviewingDocumentId] = useState<number | null>(null);
  const [sendingYandexDocumentId, setSendingYandexDocumentId] = useState<number | null>(null);
  const [documentPreview, setDocumentPreview] = useState<DocumentPreviewState | null>(null);
  const [updatingDocumentId, setUpdatingDocumentId] = useState<number | null>(null);
  const [deletingDocumentId, setDeletingDocumentId] = useState<number | null>(null);
  const [searchingCourtSync, setSearchingCourtSync] = useState(false);
  const [bindingCourtSyncSource, setBindingCourtSyncSource] = useState(false);
  const bindingTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (bindingCourtSyncSource) return;
    const trigger = bindingTrigger.current;
    bindingTrigger.current = null;
    if (trigger?.isConnected && !trigger.disabled && document.activeElement === document.body) trigger.focus();
  }, [bindingCourtSyncSource]);
  const [savingCourtInstance, setSavingCourtInstance] = useState(false);
  const [savingCourtComplaint, setSavingCourtComplaint] = useState(false);
  const [editingCourtComplaint, setEditingCourtComplaint] = useState<ClientCaseCourtComplaint | null>(null);
  const [archivingCourtComplaintId, setArchivingCourtComplaintId] = useState<number | null>(null);
  const [savingCourtParty, setSavingCourtParty] = useState(false);
  const [archivingCourtPartyId, setArchivingCourtPartyId] = useState<number | null>(null);
  const [savingProceduralDeadline, setSavingProceduralDeadline] = useState(false);
  const [calculatingProceduralDeadline, setCalculatingProceduralDeadline] = useState(false);
  const [closingProceduralDeadlineId, setClosingProceduralDeadlineId] = useState<number | null>(null);
  const [addingHistoryEntry, setAddingHistoryEntry] = useState(false);
  const [addingConversationEntry, setAddingConversationEntry] = useState(false);
  const [addingParticipant, setAddingParticipant] = useState(false);
  const [deletingParticipantId, setDeletingParticipantId] = useState<number | null>(null);
  const [restoringParticipantId, setRestoringParticipantId] = useState<number | null>(null);
  const [savingWorkOrder, setSavingWorkOrder] = useState(false);
  const [deletingWorkOrder, setDeletingWorkOrder] = useState(false);
  const [savingWorkOrderItem, setSavingWorkOrderItem] = useState(false);
  const [deletingWorkOrderItemId, setDeletingWorkOrderItemId] = useState<number | null>(null);
  const documentGenerationRequest = useRef<AbortController | null>(null);
  const [workOrderApprovalAction, setWorkOrderApprovalAction] = useState<'submit' | 'approve' | 'revision' | null>(null);
  const [workOrderApprovalComment, setWorkOrderApprovalComment] = useState('');
  const [externalApprovalAvailable, setExternalApprovalAvailable] = useState(false);
  const [externalApprovalStatus, setExternalApprovalStatus] = useState<ExternalWorkOrderApprovalStatus | null>(null);
  const [externalApprovalReady, setExternalApprovalReady] = useState(false);
  const [externalApprovalReadError, setExternalApprovalReadError] = useState<string | null>(null);
  const [externalApprovalReadAttempt, setExternalApprovalReadAttempt] = useState(0);
  const externalApprovalReadSequence = useRef(0);
  const [externalApprovalRecipientName, setExternalApprovalRecipientName] = useState<string>();
  const [externalApprovalRecipientEmail, setExternalApprovalRecipientEmail] = useState<string>();
  const [externalApprovalRecipientType, setExternalApprovalRecipientType] = useState<'client' | 'representative'>('client');
  const [externalApprovalDeliveryChannel, setExternalApprovalDeliveryChannel] = useState<'email' | 'email_and_max'>('email');
  const [externalApprovalSaving, setExternalApprovalSaving] = useState(false);
  const [unconfirmedApprovalRevocation, setUnconfirmedApprovalRevocation] = useState<ExternalWorkOrderApprovalStatus | null>(null);
  const revokeApprovalConfirmation = useRef<AbortController | null>(null);
  useEffect(() => () => revokeApprovalConfirmation.current?.abort(), [screenOwner.scope]);
  const [externalApprovalDocumentIds, setExternalApprovalDocumentIds] = useState<number[]>([]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [editPageOpen, setEditPageOpen] = useState(() => retainedEditorDraft.current !== null);
  const [caseEditDraft, setCaseEditDraftState] = useState<CaseEditDraft | null>(() => retainedEditorDraft.current);
  const setCaseEditDraft = useCallback((draft: CaseEditDraft | null) => {
    if (!captureScreen()) return;
    retainedEditorDraft.current = draft;
    setCaseEditDraftState(draft);
  }, [captureScreen, retainedEditorDraft]);
  const beginCaseOperation = useCallback((kind: string) => {
    if (!caseReadConfirmed.current || !caseItem || currentCase.current !== caseItem || caseItem.id !== caseId || caseTaskBulkBusy) return null;
    return beginScreenOperation(kind);
  }, [beginScreenOperation, caseId, caseItem, caseTaskBulkBusy]);
  const childCaseOwner = useNestedCaseOperationOwner(JSON.stringify(['case-detail-children', caseId, taskAccessKey, canEdit, canDelete, canViewFinance, canViewTasks, editPageOpen]),
    { ...screenOwner, begin: beginCaseOperation }, caseItem?.id === caseId);
  const savingCaseEdit = childCaseOwner.kind === 'case-edit:save';
  const caseTasks = useCaseTaskCreation(JSON.stringify([childCaseOwner.scope, canCreateCaseTask]));
  const generatingDocument = childCaseOwner.kind === 'document:generateDocument';
  useEffect(() => () => documentGenerationRequest.current?.abort(), [childCaseOwner.scope]);
  const participantDeletePrompt = useRef<AbortController | null>(null);
  useEffect(() => () => participantDeletePrompt.current?.abort(), [childCaseOwner.scope]);
  const workOrderPrintOwner = useDocumentDeliveryOwner(JSON.stringify([screenOwner.scope, activeTab, editPageOpen]));
  const pendingWorkOrderPrint = useRef<{ controller: AbortController; tab: Window | null } | null>(null);
  useEffect(() => {
    const cancel = () => {
      const pending = pendingWorkOrderPrint.current;
      pendingWorkOrderPrint.current = null;
      pending?.controller.abort();
      if (pending?.tab && !pending.tab.closed) pending.tab.close();
    };
    window.addEventListener('pagehide', cancel);
    return () => {
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, [workOrderPrintOwner.scope]);
  const documentReadOwner = useDocumentDeliveryOwner(JSON.stringify(['case-document-content', screenOwner.scope, editPageOpen]));
  const documentContentRead = useRef<AbortController | null>(null);
  const documentDeletePrompt = useRef<AbortController | null>(null);
  useEffect(() => () => {
    documentContentRead.current?.abort();
    documentDeletePrompt.current?.abort();
  }, [documentReadOwner.scope]);
  const [stageTransitionPrompt, setStageTransitionPrompt] = useState<StageTransitionPromptState | null>(null);
  const [statusDraft, setStatusDraft] = useState('Open');
  const [priorityDraft, setPriorityDraft] = useState('normal');
  const [stageDraft, setStageDraft] = useState('');
  const [responsibleDraft, setResponsibleDraft] = useState('');
  const [hiddenFromExecutorDraft, setHiddenFromExecutorDraft] = useState(false);
  const [inactivityRemindersDraft, setInactivityRemindersDraft] = useState(true);
  const [inactivityRemindersDisabledReasonDraft, setInactivityRemindersDisabledReasonDraft] = useState('');
  const [taskFilter, setTaskFilter] = useState<CaseTaskFilter>(initialViewState.taskFilter ?? 'active');
  const [taskFiltersExpanded, setTaskFiltersExpanded] = useState(initialViewState.taskFiltersExpanded !== false);
  const taskPage = useCaseTaskPage({
    caseId,
    enabled: canViewTasks && activeTab === 'tasks' && !editPageOpen && caseItem?.id === caseId && !error,
    filter: taskFilter,
    revision: reloadToken,
    accessKey: taskAccessKey,
  });
  const [participantSourceType, setParticipantSourceType] = useState<ParticipantSourceType>(initialViewState.participantSourceType ?? 'client');
  const [participantSourceId, setParticipantSourceId] = useState('');
  const [pendingContactId, setPendingContactId] = useState<number | null>(null);
  const [participantSearch, setParticipantSearch] = useState('');
  const participantSearchInput = useRef<HTMLInputElement>(null);
  const participantRoleInput = useRef<HTMLInputElement>(null);
  const [participantRole, setParticipantRole] = useState(initialViewState.participantRole ?? '');
  const [participantNotes, setParticipantNotes] = useState('');

  const [participantDirectoryPage, setParticipantDirectoryPage] = useState(1);
  const [participantDirectoryAttempt, setParticipantDirectoryAttempt] = useState(0);
  const debouncedParticipantSearch = useDebouncedValue(participantSearch, 300);
  const participantDirectoryEnabled = activeTab === 'participants' && canEdit && !editPageOpen;
  const participantDirectoryScope = JSON.stringify([screenOwner.scope, participantSourceType, participantSearch]);
  const participantDirectoryOwner = useDocumentDeliveryOwner(JSON.stringify([
    participantDirectoryScope, debouncedParticipantSearch, participantDirectoryPage, participantDirectoryAttempt, participantDirectoryEnabled,
  ]));
  const { capture: captureParticipantDirectory } = participantDirectoryOwner;
  const participantDirectoryCurrent = participantDirectory.scope === participantDirectoryScope;
  const participantDirectoryLoading = !participantDirectoryCurrent || participantDirectory.page !== participantDirectoryPage
    || participantDirectory.loading || participantSearch !== debouncedParticipantSearch;
  const participantDirectoryError = participantDirectoryCurrent ? participantDirectory.error : null;

  const [documentTypeDraft, setDocumentTypeDraft] = useState(initialViewState.documentTypeDraft ?? '');
  const [documentStatusDraft, setDocumentStatusDraft] = useState(initialViewState.documentStatusDraft ?? '');
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [documentSourceType, setDocumentSourceType] = useState<DocumentSourceType>('case');
  const [documentSourceId, setDocumentSourceId] = useState('');
  const documentSourceAccessRef = useRef(taskAccessKey);
  const [documentSourceStage, setDocumentSourceStage] = useState('');
  const [documentTemplates, setDocumentTemplates] = useState<ClientCaseDocumentTemplate[]>(FALLBACK_DOCUMENT_TEMPLATE_OPTIONS);
  const [documentTypeDirectoryOptions, setDocumentTypeDirectoryOptions] = useState<string[]>(FALLBACK_DOCUMENT_TYPE_OPTIONS);
  const [documentStatusDirectoryOptions, setDocumentStatusDirectoryOptions] = useState<DocumentStatusEntity[]>([]);
  const [documentTemplateKey, setDocumentTemplateKey] = useState(initialViewState.documentTemplateKey ?? FALLBACK_DOCUMENT_TEMPLATE_OPTIONS[0].key);
  const [historyDraft, setHistoryDraft] = useState('');
  const [conversationDraft, setConversationDraft] = useState('');
  const [conversationFiles, setConversationFiles] = useState<File[]>([]);
  const [deadlineTypeDraft, setDeadlineTypeDraft] = useState('motion');
  const [deadlineTitleDraft, setDeadlineTitleDraft] = useState('');
  const [deadlineDueAtDraft, setDeadlineDueAtDraft] = useState('');
  const [deadlineWarningDaysDraft, setDeadlineWarningDaysDraft] = useState('7');
  const [deadlineDocumentIdDraft, setDeadlineDocumentIdDraft] = useState('');
  const [deadlineCourtEventIdDraft, setDeadlineCourtEventIdDraft] = useState('');
  const [deadlineNotesDraft, setDeadlineNotesDraft] = useState('');
  const [deadlineCalculationPreview, setDeadlineCalculationPreview] = useState<ProceduralDeadlineCalculationResult | null>(null);
  const [activeCourtInstance, setActiveCourtInstance] = useState('first');
  const [courtEventDrafts, setCourtEventDrafts] = useState<Partial<Record<string, CourtEventDraft>>>({});
  const courtEventDraft = courtEventDrafts[activeCourtInstance] ?? EMPTY_COURT_EVENT_DRAFT;
  const [courtInstanceDraft, setCourtInstanceDraft] = useState<CourtInstanceDraft>(() => buildCourtInstanceDraft(null));
  const [courtComplaintDraft, setCourtComplaintDraft] = useState<CourtComplaintDraft>(() => buildCourtComplaintDraft('first'));
  const [courtPartyNameDraft, setCourtPartyNameDraft] = useState('');
  const [courtPartySideDraft, setCourtPartySideDraft] = useState('claimant');
  const [courtPartyRoleDraft, setCourtPartyRoleDraft] = useState('');
  const [courtPartyRepresentativeDraft, setCourtPartyRepresentativeDraft] = useState('');
  const [courtPartyNotesDraft, setCourtPartyNotesDraft] = useState('');
  const [workOrderDraft, setWorkOrderDraft] = useState<WorkOrderHeaderDraft>(() => buildWorkOrderHeaderDraft(null));
  const [newWorkOrderItemDraft, setNewWorkOrderItemDraft] = useState<WorkOrderItemDraft>(() => buildWorkOrderItemDraft(null));
  const [workOrderItemDrafts, setWorkOrderItemDrafts] = useState<Record<number, WorkOrderItemDraft>>({});

  const courtOwner = useNestedCaseOperationOwner(JSON.stringify(['case-court', activeTab, activeCourtInstance]), childCaseOwner);
  const [suggestHigherCourt, setSuggestHigherCourt] = useState(false);
  const [reviewAfterSync, setReviewAfterSync] = useState(false);
  const courtPrompt = useRef<AbortController | null>(null);
  const courtSyncRequest = useRef<AbortController | null>(null);
  const syncingCourt = courtOwner.kind === 'court:sync' || courtOwner.kind === 'court:manual-check';
  useEffect(() => () => {
    courtPrompt.current?.abort();
    courtSyncRequest.current?.abort();
  }, [courtOwner.scope]);
  const currentCourtRows = useRef({ instance: activeCourtInstance, courtInstances, courtEvents, courtParties, proceduralDeadlines, searchResults: courtSyncSearchResults });
  currentCourtRows.current = { instance: activeCourtInstance, courtInstances, courtEvents, courtParties, proceduralDeadlines, searchResults: courtSyncSearchResults };
  const courtContextIsCurrent = () => !!courtOwner.capture() && currentCourtRows.current.instance === activeCourtInstance;
  const beginCourtCommand = (kind: string) => canEdit && courtContextIsCurrent() ? courtOwner.begin(kind) : null;
  const savedCourtInstance = courtInstances.find(row => row.instance === activeCourtInstance);
  const courtSelectionReady = !courtInstancesLoading && !courtInstancesError
    && (!savedCourtInstance || (savedCourtInstance.clientCaseId === caseId
      && Number.isSafeInteger(savedCourtInstance.id) && savedCourtInstance.id >= 0));
  const courtDetachDirty = activeTab === 'court' && (Boolean(editingCourtComplaint)
    || !matchesCourtDraft(courtInstanceDraft, buildCourtInstanceDraft(savedCourtInstance))
    || !matchesCourtDraft(courtComplaintDraft, buildCourtComplaintDraft(activeCourtInstance))
    || Boolean(caseItem && (statusDraft !== (caseItem.status || 'Open') || priorityDraft !== (caseItem.priority || 'normal')
      || stageDraft !== (caseItem.stage || '') || responsibleDraft !== (caseItem.responsibleUserId ? String(caseItem.responsibleUserId) : '')
      || hiddenFromExecutorDraft !== Boolean(caseItem.isHiddenFromExecutor)
      || inactivityRemindersDraft !== (caseItem.inactivityRemindersEnabled !== false)
      || inactivityRemindersDisabledReasonDraft !== (caseItem.inactivityRemindersDisabledReason ?? ''))));
  const courtDetachReady = useRef(false);
  courtDetachReady.current = activeTab === 'court' && canEdit && courtSelectionReady && !courtDetachDirty;
  const updateCourtSearchResults = (results: ClientCaseCourtSyncSearchResult[]) => {
    currentCourtRows.current.searchResults = results;
    setCourtSyncSearchResults(results);
  };
  const pendingCourtSearch = useRef<{ target: ClientCaseCourtInstance; uid: string } | null>(null);
  const changeCourtInstance = (instance: string, result?: ClientCaseCourtSyncSearchResult) => {
    if (!courtContextIsCurrent() || childCaseOwner.busy || instance === activeCourtInstance) return;
    if (result) {
      const rows = currentCourtRows.current;
      const source = rows.courtInstances.find(item => item.instance === activeCourtInstance);
      const transfer = courtTransferTarget(result, source, rows.courtInstances, courtInstanceDraft, courtComplaintDraft);
      if (!canEdit || !caseReadConfirmed.current || courtInstancesLoading || courtInstancesError
        || !rows.searchResults.includes(result) || !transfer || transfer.target.clientCaseId !== caseId
        || transfer.target.instance !== instance || editingCourtComplaint) return;
      pendingCourtSearch.current = transfer;
      setNotice('УИД подставлен только для поиска. Укажите сайт принимающего суда и нажмите «Найти». Стадия дела не изменилась.');
    } else {
      pendingCourtSearch.current = null;
    }
    currentCourtRows.current.instance = instance;
    updateCourtSearchResults([]);
    setActiveCourtInstance(instance);
  };

  useEffect(() => {
    setActiveCaseTimeZoneId(caseTimeZoneId);
  }, [caseTimeZoneId]);

  const documentTypeOptions = useMemo(
    () => buildDocumentTypeOptions(documentTypeDirectoryOptions, filterCaseDocumentTemplatesByCaseType(documentTemplates, caseItem?.caseType), documents),
    [documentTypeDirectoryOptions, documentTemplates, caseItem?.caseType, documents],
  );
  const availableDocumentTemplates = useMemo(
    () => filterCaseDocumentTemplatesByCaseType(documentTemplates, caseItem?.caseType),
    [documentTemplates, caseItem?.caseType],
  );
  const documentStatusOptions = useMemo(
    () => buildDocumentStatusOptions(documentStatusDirectoryOptions, documents),
    [documentStatusDirectoryOptions, documents],
  );
  const documentSourceOptions = useMemo(
    () => buildDocumentSourceOptions(
      documentSourceType,
      canViewTasks ? documentSourceTasks : [],
      courtEvents,
      canUseWorkOrderAsSource ? workOrder : null,
      canUseFinance ? financeDetail : null,
    ),
    [canUseFinance, canUseWorkOrderAsSource, canViewTasks, courtEvents, documentSourceType, financeDetail, documentSourceTasks, workOrder],
  );
  const documentSourceReady = documentSourceType === 'invoice'
    ? canUseFinance && !!financeDetail && documentSourceOptions.some(option => option.value === documentSourceId)
    : documentSourceType !== 'workOrder' || canUseWorkOrderAsSource;
  const documentTypeListId = useMemo(() => `case-document-types-${caseId}`, [caseId]);

  useEffect(() => {
    const savedState = readCaseDetailViewState(caseId, viewStateActor);
    setActiveTab(
      canOpenTab(savedState.activeTab)
        ? savedState.activeTab ?? 'overview'
        : 'overview',
    );
    setTaskFilter(savedState.taskFilter ?? 'active');
    setTaskFiltersExpanded(savedState.taskFiltersExpanded !== false);
    setParticipantSourceType(savedState.participantSourceType ?? 'client');
    setParticipantRole(savedState.participantRole ?? '');
    setDocumentTypeDraft(savedState.documentTypeDraft ?? '');
    setDocumentStatusDraft(savedState.documentStatusDraft ?? '');
    setDocumentTemplateKey(savedState.documentTemplateKey ?? FALLBACK_DOCUMENT_TEMPLATE_OPTIONS[0].key);
    setParticipantSourceId('');
    setParticipantSearch('');
    setPendingContactId(null);
    setDocumentFile(null);
    setDocumentSourceType('case');
    setDocumentSourceId('');
    setDocumentSourceStage('');
    setWorkOrder(null);
    setWorkOrderReadError(null);
    setWorkOrderLoading(true);
    setEditPageOpen(retainedEditorDraft.current !== null);
    setCaseEditDraftState(retainedEditorDraft.current);
    setCourtEvents([]);
    setEventSearch('');
    setEventTypeFilter('');
    setEventDateFrom('');
    setEventDateTo('');
    setCourtEventsLoading(true);
    setCourtEventsError(null);
    setCourtDirectory([]);
    setCourtParties([]);
    setCourtPartiesLoading(true);
    setCourtPartiesError(null);
    setProceduralDeadlines([]);
    setWorkOrderDraft(buildWorkOrderHeaderDraft(null));
    setNewWorkOrderItemDraft(buildWorkOrderItemDraft(null));
    setWorkOrderItemDrafts({});
    setCourtInstances([]);
    setCourtInstancesLoading(true);
    setCourtInstancesError(null);
    pendingCourtSearch.current = null;
    setActiveCourtInstance('first');
    setCourtInstanceDraft(buildCourtInstanceDraft(null));
    setCourtComplaintDraft(buildCourtComplaintDraft('first'));
    setEditingCourtComplaint(null);
    setDeadlineTypeDraft('motion');
    setDeadlineTitleDraft('');
    setDeadlineDueAtDraft('');
    setDeadlineWarningDaysDraft('7');
    setDeadlineDocumentIdDraft('');
    setDeadlineCourtEventIdDraft('');
    setDeadlineNotesDraft('');
    setCourtEventDrafts({});
    setCourtPartyNameDraft('');
    setCourtPartySideDraft('claimant');
    setCourtPartyRoleDraft('');
    setCourtPartyRepresentativeDraft('');
    setCourtPartyNotesDraft('');
  }, [canOpenTab, caseId, viewStateActor, retainedEditorDraft]);

  useEffect(() => {
    if (!navigation || !captureScreen()) return;
    setActiveTab(canOpenTab(navigation.tab) ? navigation.tab : 'overview');
    if (navigation.courtOverview !== undefined) setCourtOverview(navigation.courtOverview);
    if (canViewTasks && navigation.tab === 'conversation' && navigation.conversationPosition) {
      retainedConversation.returnPosition = navigation.conversationPosition;
      retainedConversation.source = navigation.conversationPosition.source;
    }
    onNavigationApplied?.(navigation);
  }, [canOpenTab, canViewTasks, captureScreen, navigation, onNavigationApplied, retainedConversation]);

  const visibleDetailTabs = useMemo(
    () => DETAIL_TABS.filter(tab => canOpenTab(tab.key))
      .map(tab => invoicesOnly && tab.key === 'finance' ? { ...tab, label: 'Счета' } : tab),
    [canOpenTab, invoicesOnly],
  );

  useEffect(() => {
    if (!canOpenTab(activeTab)) {
      setActiveTab('overview');
    }
  }, [activeTab, canOpenTab]);

  useEffect(() => {
    if (!canViewTasks && documentSourceType === 'task') {
      setDocumentSourceType('case');
      setDocumentSourceId('');
    }
  }, [canViewTasks, documentSourceType]);

  useEffect(() => {
    if (documentSourceAccessRef.current !== taskAccessKey) {
      documentSourceAccessRef.current = taskAccessKey;
      if (documentSourceType === 'task') setDocumentSourceId('');
    }
  }, [documentSourceType, taskAccessKey]);

  useEffect(() => {
    if (!captureScreen()) return;
    writeCaseDetailViewState(caseId, viewStateActor, {
      activeTab,
      courtOverview,
      taskFilter,
      taskFiltersExpanded,
      participantSourceType,
      participantRole,
      documentTemplateKey,
      documentTypeDraft,
      documentStatusDraft,
    });
  }, [
    captureScreen,
    viewStateActor,
    activeTab,
    caseId,
    documentStatusDraft,
    documentTemplateKey,
    documentTypeDraft,
    participantRole,
    participantSourceType,
    taskFilter,
    taskFiltersExpanded,
    courtOverview,
  ]);

  useEffect(() => {
    const previewUrl = documentPreview?.url;
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [documentPreview?.url]);

  useEffect(() => {
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const sequence = ++caseReadSequence.current;
    caseMainRead.current?.abort();
    caseMainRead.current = readController;
    caseReadConfirmed.current = false;
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent() && sequence === caseReadSequence.current;
    setLoading(true);
    setError(null);

    Promise.all([
      apiService.getCaseV2(caseId, { signal: readController.signal }),
      typeof apiService.getUserSetting === 'function'
        ? apiService.getUserSetting(USER_TIME_ZONE_SETTING_KEY, { signal: readController.signal }).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([loadedCase, timeZoneResponse]) => {
        if (!isReadCurrent()) return;
        if (!loadedCase || loadedCase.id !== caseId) throw new Error('Не удалось подтвердить данные текущего дела.');
        currentCase.current = loadedCase;
        caseReadConfirmed.current = true;
        const nextTimeZoneId = normalizeUserTimeZoneId(timeZoneResponse?.value);
        setActiveCaseTimeZoneId(nextTimeZoneId);
        setCaseTimeZoneId(nextTimeZoneId);
        setCaseItem(loadedCase);
        setCaseItemAccessKey(taskAccessKey);
        // Refresh the hearing review only for a confirmed case, never for the outgoing card.
        setConfirmedReloadToken(reloadToken);
      })
      .catch((err) => {
        if (!isReadCurrent()) return;
        if (isHttpErrorStatus(err, 401) || isHttpErrorStatus(err, 403) || isHttpErrorStatus(err, 404)) {
          retainedEditorDraft.current = null;
          retainedPostalAttempt.current = null;
          retainedEnforcementAttempt.current = null;
          setCourtEventDrafts({});
          setCaseEditDraftState(null);
          setEditPageOpen(false);
        }
        setCaseItem(null);
        setError(err instanceof Error ? err.message : 'Не удалось загрузить карточку дела.');
      })
      .finally(() => {
        if (isReadCurrent()) setLoading(false);
      });

    return () => {
      readController.abort();
      if (caseMainRead.current === readController) caseMainRead.current = null;
    };
  }, [captureScreen, caseId, reloadToken, taskAccessKey, retainedEditorDraft, retainedPostalAttempt, retainedEnforcementAttempt]);

  useEffect(() => {
    if (caseItem?.id !== caseId) return;
    const owner = captureScreen();
    if (!owner || markedViewedCaseIdRef.current === caseId) return;
    markedViewedCaseIdRef.current = caseId;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    apiService.markCaseActivity(caseId, { confirmed: false })
      .then((activity) => {
        if (!isReadCurrent()) return;
        setCaseItem((current) => current?.id === caseId
          ? {
            ...current,
            lastViewedAt: activity.lastViewedAt,
            lastViewedByUserId: activity.lastViewedByUserId,
            lastViewedByUserName: activity.lastViewedByUserName,
            lastViewedByResponsibleAt: activity.lastViewedByResponsibleAt,
            lastViewedByResponsibleUserId: activity.lastViewedByResponsibleUserId,
            lastViewedByResponsibleUserName: activity.lastViewedByResponsibleUserName,
            activityConfirmedAt: activity.activityConfirmedAt,
            activityConfirmedByUserId: activity.activityConfirmedByUserId,
            activityConfirmedByUserName: activity.activityConfirmedByUserName,
            inactivityRemindersEnabled: activity.inactivityRemindersEnabled,
            inactivityRemindersDisabledReason: activity.inactivityRemindersDisabledReason,
            lastMeaningfulActivityAt: activity.lastMeaningfulActivityAt ?? current.lastMeaningfulActivityAt,
            nextInactivityControlAt: activity.nextInactivityControlAt === undefined
              ? current.nextInactivityControlAt
              : activity.nextInactivityControlAt,
            inactivityControlExclusionReason: activity.inactivityControlExclusionReason === undefined
              ? current.inactivityControlExclusionReason
              : activity.inactivityControlExclusionReason,
          }
          : current);
      })
      .catch(() => {
        // Фиксация просмотра не должна блокировать работу с карточкой.
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, caseId, caseItem?.id, markedViewedCaseIdRef]);

  useEffect(() => {
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    apiService.getActResponsibles({ signal: readController.signal })
      .then((items) => {
        if (isReadCurrent()) setResponsibles(items ?? []);
      })
      .catch(() => {
        if (isReadCurrent()) setResponsibles([]);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, ]);

  useEffect(() => {
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    apiService.getCaseDocumentTemplates({ signal: readController.signal })
      .then((items) => {
        if (!isReadCurrent()) return;

        const templates = (items ?? []).filter((item) => item.key && item.label && item.documentType);
        const nextTemplates = templates.length > 0 ? templates : FALLBACK_DOCUMENT_TEMPLATE_OPTIONS;
        setDocumentTemplates(nextTemplates);
        setDocumentTemplateKey((current) => nextTemplates.some((item) => item.key === current) ? current : nextTemplates[0].key);
      })
      .catch(() => {
        if (!isReadCurrent()) return;

        setDocumentTemplates(FALLBACK_DOCUMENT_TEMPLATE_OPTIONS);
        setDocumentTemplateKey((current) => FALLBACK_DOCUMENT_TEMPLATE_OPTIONS.some((item) => item.key === current)
          ? current
          : FALLBACK_DOCUMENT_TEMPLATE_OPTIONS[0].key);
      })

    return () => {
      readController.abort();
    };
  }, [captureScreen, ]);

  useEffect(() => {
    setDocumentTemplateKey((current) => (
      current && availableDocumentTemplates.some((item) => item.key === current)
        ? current
        : availableDocumentTemplates[0]?.key ?? ''
    ));
  }, [availableDocumentTemplates]);

  useEffect(() => {
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();

    const loadDocumentDictionaries = async () => {
      const [typesResult, statusesResult] = await Promise.allSettled([
        apiService.getCaseDocumentTypes({ signal: readController.signal }),
        apiService.getDocumentStatuses({ signal: readController.signal }),
      ]);

      if (!isReadCurrent()) return;

      if (typesResult.status === 'fulfilled') {
        setDocumentTypeDirectoryOptions(
          mergeDirectoryOptions(typesResult.value, FALLBACK_DOCUMENT_TYPE_OPTIONS),
        );
      } else {
        setDocumentTypeDirectoryOptions(FALLBACK_DOCUMENT_TYPE_OPTIONS);
      }

      if (statusesResult.status === 'fulfilled') {
        setDocumentStatusDirectoryOptions(statusesResult.value ?? []);
      } else {
        setDocumentStatusDirectoryOptions([]);
      }
    };

    void loadDocumentDictionaries();

    return () => {
      readController.abort();
    };
  }, [captureScreen, ]);

  useEffect(() => {
    if (!canViewTasks) {
      setDocumentSourceTaskState({ key: documentSourceKey, items: [] });
      return;
    }

    if (activeTab !== 'documents') return;

    const owner = captureScreen(); if (!owner) return;
    const controller = new AbortController();
    apiService.getTaskJournalItems({ clientCaseId: caseId, page: 1, pageSize: 50 }, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted && owner.isCurrent()) setDocumentSourceTaskState({ key: documentSourceKey, items: result.items ?? [] });
      })
      .catch(() => {
        if (!controller.signal.aborted && owner.isCurrent()) setDocumentSourceTaskState({ key: documentSourceKey, items: [] });
      });

    return () => controller.abort();
  }, [captureScreen, activeTab, canViewTasks, caseId, documentSourceKey, reloadToken, headerReloadToken]);

  useEffect(() => {
    if (activeTab !== 'participants') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setParticipantsLoading(true);
    setParticipantsLoadError(false);
    apiService.getCaseRelatedParties(caseId, showArchivedParties, { signal: readController.signal })
      .then((items) => {
        if (!isReadCurrent()) return;
        if (!Array.isArray(items) || items.some(party => !party || party.clientCaseId !== caseId || !Number.isSafeInteger(party.id) || party.id <= 0)) {
          throw new Error('Не удалось подтвердить список участников дела.');
        }
        setRelatedParties(items);
      })
      .catch(() => {
        if (isReadCurrent()) {
          setRelatedParties([]);
          setParticipantsLoadError(true);
        }
      })
      .finally(() => {
        if (isReadCurrent()) setParticipantsLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken, showArchivedParties, participantReadAttempt]);

  useEffect(() => {
    if (!participantDirectoryEnabled || participantSearch !== debouncedParticipantSearch) return;
    const owner = captureParticipantDirectory();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    const scope = participantDirectoryScope;
    const page = participantDirectoryPage;
    const search = debouncedParticipantSearch.trim() || undefined;
    setParticipantDirectory(previous => ({
      scope, page, options: page > 1 && previous.scope === scope ? previous.options : [],
      loading: true, error: null, hasMore: page > 1 && previous.scope === scope && previous.hasMore,
    }));
    const load = async () => {
      let options: ParticipantDirectoryOption[];
      let receivedCount: number;
      let pagination: { total: number; page: number; pageSize: number } | null = null;
      if (participantSourceType === 'client') {
        const result = await apiService.getClientsV2({ search, isActive: true, page, pageSize: PARTICIPANT_DIRECTORY_PAGE_SIZE }, { signal: controller.signal });
        if (!current()) return;
        if (!Array.isArray(result?.items) || result.items.length > PARTICIPANT_DIRECTORY_PAGE_SIZE) throw new Error('Invalid participant directory');
        pagination = result;
        receivedCount = result.items.length;
        options = buildParticipantDirectoryOptions({ sourceType: participantSourceType, clients: result.items, legalEntities: [], contacts: [] });
      } else if (participantSourceType === 'legalEntity') {
        const result = await apiService.getLegalEntityDirectoryPage({ search, page, pageSize: PARTICIPANT_DIRECTORY_PAGE_SIZE }, { signal: controller.signal });
        if (!current()) return;
        if (!Array.isArray(result?.items) || result.items.length > PARTICIPANT_DIRECTORY_PAGE_SIZE) throw new Error('Invalid participant directory');
        pagination = result;
        receivedCount = result.items.length;
        options = buildParticipantDirectoryOptions({ sourceType: participantSourceType, clients: [], legalEntities: result.items, contacts: [] });
      } else {
        const result = await apiService.getContacts({ scope: 'external', search, page, pageSize: PARTICIPANT_DIRECTORY_PAGE_SIZE }, { signal: controller.signal });
        if (!current()) return;
        if (!Array.isArray(result) || result.length > PARTICIPANT_DIRECTORY_PAGE_SIZE || result.some(contact => !contact || contact.sourceType !== 'external')) throw new Error('Invalid participant directory');
        receivedCount = result.length;
        options = buildParticipantDirectoryOptions({ sourceType: participantSourceType, clients: [], legalEntities: [], contacts: result });
      }
      if (receivedCount > PARTICIPANT_DIRECTORY_PAGE_SIZE
        || options.some(option => !Number.isSafeInteger(option.sourceId) || option.sourceId <= 0 || typeof option.label !== 'string')
        || new Set(options.map(option => option.key)).size !== options.length
        || (pagination && (!Number.isSafeInteger(pagination.total) || pagination.total < receivedCount
          || pagination.page !== page || pagination.pageSize !== PARTICIPANT_DIRECTORY_PAGE_SIZE))) throw new Error('Invalid participant directory');
      const hasMore = pagination ? page * PARTICIPANT_DIRECTORY_PAGE_SIZE < pagination.total : receivedCount === PARTICIPANT_DIRECTORY_PAGE_SIZE;
      setParticipantDirectory(previous => ({
        scope, page, options: Array.from(new Map([
          ...(page > 1 && previous.scope === scope ? previous.options : []), ...options,
        ].map(option => [option.key, option])).values()), loading: false, error: null, hasMore,
      }));
    };
    void load().catch(error => {
      if (!current()) return;
      const denied = isHttpErrorStatus(error, 401) || isHttpErrorStatus(error, 403);
      if (denied) { setParticipantSourceId(''); setPendingContactId(null); }
      setParticipantDirectory(previous => ({
        scope, page, options: !denied && page > 1 && previous.scope === scope ? previous.options : [],
        loading: false, error: 'Не удалось загрузить выбранный справочник участников.', hasMore: false,
      }));
    });
    return () => controller.abort();
  }, [captureParticipantDirectory, participantDirectoryEnabled, participantDirectoryScope, participantDirectoryPage, participantSourceType, participantSearch, debouncedParticipantSearch]);

  useEffect(() => {
    setCourtDocumentsRequested(activeTab === 'court');
    if (activeTab !== 'documents'
      && activeTab !== 'court'
      && !(activeTab === 'workOrder' && externalApprovalAvailable)) return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const sequence = ++documentListReadSequence.current;
    let reading = true;
    const isReadCurrent = () => reading && owner.isCurrent() && sequence === documentListReadSequence.current;
    setDocumentsLoading(true);
    setDocumentsLoadError(false);
    awaitAbortableRequest(readController, (signal) => apiService.getCaseDocuments(caseId, signal),
      10_000, 'Не удалось загрузить документы дела.')
      .then((items) => {
        if (!Array.isArray(items) || items.some(item => !item || item.clientCaseId !== caseId || !Number.isSafeInteger(item.id) || item.id <= 0))
          throw new Error('Не удалось подтвердить документы текущего дела.');
        if (isReadCurrent()) setDocuments(items);
      })
      .catch(() => {
        if (isReadCurrent()) {
          setDocuments([]);
          setDocumentsLoadError(true);
        }
      })
      .finally(() => {
        if (isReadCurrent()) setDocumentsLoading(false);
      });

    return () => {
      reading = false;
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, documentReloadToken, externalApprovalAvailable, reloadToken, headerReloadToken]);

  useEffect(() => {
    if (!editPageOpen || activeTab === 'documents' || activeTab === 'court'
      || (activeTab === 'workOrder' && externalApprovalAvailable)) return;
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const sequence = ++documentListReadSequence.current;
    let reading = true;
    const isReadCurrent = () => reading && owner.isCurrent() && sequence === documentListReadSequence.current;
    void awaitAbortableRequest(readController, (signal) => apiService.getCaseDocuments(caseId, signal),
      10_000, 'Не удалось загрузить документы дела.')
      .then((items) => { if (isReadCurrent()) setDocuments(items); })
      .catch(() => { if (isReadCurrent()) setDocuments([]); });
    return () => {
      reading = false;
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, documentReloadToken, editPageOpen, externalApprovalAvailable]);

  useEffect(() => {
    if (activeTab !== 'court' && activeTab !== 'documents') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setCourtPartiesLoading(true);
    setCourtPartiesError(null);
    apiService.getCaseCourtParties(caseId, false, { signal: readController.signal })
      .then((items) => {
        if (isReadCurrent()) setCourtParties(items ?? []);
      })
      .catch((error) => {
        if (isReadCurrent()) {
          setCourtParties([]);
          setCourtPartiesError(extractDisplayErrorMessage(error, 'Не удалось загрузить участников процесса.'));
        }
      })
      .finally(() => {
        if (isReadCurrent()) setCourtPartiesLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, courtPartiesReloadToken, reloadToken, headerReloadToken]);

  useEffect(() => {
    if (activeTab !== 'court' && activeTab !== 'documents') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setCourtDirectoryLoading(true);
    apiService.getCaseCourtDirectory(false, { signal: readController.signal })
      .then((items) => {
        if (isReadCurrent()) setCourtDirectory(items ?? []);
      })
      .catch(() => {
        if (isReadCurrent()) setCourtDirectory([]);
      })
      .finally(() => {
        if (isReadCurrent()) setCourtDirectoryLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, activeTab, reloadToken, headerReloadToken]);

  useEffect(() => {
    if (activeTab !== 'court' && activeTab !== 'documents') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setCourtInstancesLoading(true);
    setCourtInstancesError(null);
    apiService.getCaseCourtInstances(caseId, { signal: readController.signal })
      .then((items) => {
        if (isReadCurrent()) setCourtInstances(items ?? []);
      })
      .catch((err) => {
        if (isReadCurrent()) {
          setCourtInstances([]);
          setCourtInstancesError(extractDisplayErrorMessage(err, 'Не удалось загрузить судебные инстанции.'));
        }
      })
      .finally(() => {
        if (isReadCurrent()) setCourtInstancesLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken]);

  useEffect(() => {
    const selected = courtInstances.find((item) => item.instance === activeCourtInstance);
    const draft = buildCourtInstanceDraft(selected);
    const transfer = pendingCourtSearch.current;
    pendingCourtSearch.current = null;
    if (transfer && transfer.target === selected) draft.judicialUid = transfer.uid;
    setCourtInstanceDraft(draft);
    setCourtComplaintDraft(buildCourtComplaintDraft(activeCourtInstance));
    setEditingCourtComplaint(null);
    setCourtSyncSearchResults([]);
  }, [activeCourtInstance, courtInstances]);

  useEffect(() => {
    setLastCourtSyncResult(null);
    setCourtSyncUnconfirmedAfter(null);
  }, [screenOwner.scope]);

  useEffect(() => {
    if (activeTab !== 'court' && activeTab !== 'documents' && activeTab !== 'events') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    let reading = true;
    const isReadCurrent = () => reading && owner.isCurrent();
    setCourtEventsLoading(true);
    setCourtEventsError(null);
    void awaitAbortableRequest(readController, signal => apiService.getCaseCourtEvents(caseId, { signal }),
      10_000, 'Не удалось дождаться судебных событий. Повторите загрузку.')
      .then((items) => {
        if (isReadCurrent()) {
          if (!Array.isArray(items)) throw new Error('Не удалось проверить список судебных событий.');
          const current = new Map<number, ClientCaseCourtEvent>();
          for (const event of items) {
            if (!event || event.clientCaseId !== caseId) continue;
            if (!Number.isSafeInteger(event.id) || event.id <= 0
              || typeof event.title !== 'string' || typeof event.scheduledAt !== 'string'
              || (current.has(event.id) && (current.get(event.id)?.clientCaseDocumentId ?? null) !== (event.clientCaseDocumentId ?? null))) {
              throw new Error('Не удалось подтвердить события текущего дела.');
            }
            current.set(event.id, event);
          }
          if (items.length && !current.size) throw new Error('Не удалось подтвердить события текущего дела.');
          setCourtEvents([...current.values()]);
        }
      })
      .catch((err) => {
        if (isReadCurrent()) {
          setCourtEvents([]);
          setCourtEventsError(extractDisplayErrorMessage(err, 'Не удалось загрузить движение судебного дела.'));
        }
      })
      .finally(() => {
        if (isReadCurrent()) setCourtEventsLoading(false);
      });

    return () => {
      reading = false;
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken, courtEventsReadAttempt]);

  useEffect(() => {
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setProceduralDeadlinesLoading(true);
    setProceduralDeadlinesError(null);
    apiService.getCaseProceduralDeadlines(caseId, { signal: readController.signal })
      .then((items) => {
        if (!Array.isArray(items) || items.some(item => !item || item.clientCaseId !== caseId || !Number.isSafeInteger(item.id) || item.id <= 0))
          throw new Error('Не удалось подтвердить сроки текущего дела.');
        if (isReadCurrent()) setProceduralDeadlines(items);
      })
      .catch((err) => {
        if (isReadCurrent()) {
          setProceduralDeadlines([]);
          setProceduralDeadlinesError(extractDisplayErrorMessage(err, 'Не удалось проверить процессуальные сроки.'));
        }
      })
      .finally(() => {
        if (isReadCurrent()) setProceduralDeadlinesLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, caseId, reloadToken, headerReloadToken, proceduralDeadlinesReadAttempt]);

  // The journal belongs to the case. Resolving an additional court binding
  // must not cancel an in-flight read for the same case and refresh.
  const hasInstanceCourtBinding = caseItem?.id === caseId && (
    caseItem.hasStoredCourtInstanceBinding === true || hasStoredCourtInstanceBinding(courtInstances, caseId)
  );
  const hasCourtJournalSource = caseItem?.id === caseId && (hasCourtBindingDetails(caseItem) || hasInstanceCourtBinding);

  useEffect(() => {
    if (caseItem?.id !== caseId) return;

    if (!hasCourtJournalSource) {
      setCourtSyncLogs([]);
      setCourtSyncLogsError(null);
      setCourtSyncLogsLoading(false);
      return;
    }

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    setCourtSyncLogsLoading(true);
    setCourtSyncLogsError(null);
    apiService.getCaseCourtSyncLogs(caseId, { signal: readController.signal })
      .then((items) => {
        if (!isReadCurrent()) return;
        if (!Array.isArray(items) || items.some(row => row?.clientCaseId !== caseId)) {
          throw new Error('Не удалось подтвердить журнал текущего дела.');
        }
        setCourtSyncLogs(items);
      })
      .catch((err) => {
        if (isReadCurrent()) {
          setCourtSyncLogs([]);
          if (isHttpErrorStatus(err, 401) || isHttpErrorStatus(err, 403)) setLastCourtSyncResult(null);
          setCourtSyncLogsError('Не удалось получить состояние судебной проверки.');
        }
      })
      .finally(() => {
        if (isReadCurrent()) setCourtSyncLogsLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, caseId, caseItem?.id, hasCourtJournalSource, reloadToken, headerReloadToken, courtSyncLogRevision]);

  useEffect(() => {
    if (!financeRequest) return;
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent();
    apiService.getCaseFinance(financeRequest.caseId, { signal: readController.signal, filters: financeRequest.filters })
      .then((detail) => {
        if (!isReadCurrent()) return;
        const valid = isCaseFinanceDetail(detail, financeRequest.caseId)
          && sameFinanceFilters(detail.filters, financeRequest.filters);
        if (valid) onFinanceAccess(true);
        setFinanceResult({ request: financeRequest, value: valid ? { status: 'ready', detail } : { status: 'error' } });
      })
      .catch((err) => {
        if (!isReadCurrent()) return;
        const denied = isFinanceAccessDenied(err);
        if (denied) onFinanceAccess(false);
        setFinanceResult({ request: financeRequest, value: { status: denied ? 'denied' : 'error' } });
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, financeRequest, onFinanceAccess]);

  useEffect(() => () => { workOrderPublicationRead.current?.abort(); }, [caseId]);

  useEffect(() => {
    if (activeTab !== 'workOrder' && activeTab !== 'documents') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const sequence = ++workOrderReadSequence.current;
    let active = true;
    const isReadCurrent = () => active && owner.isCurrent() && sequence === workOrderReadSequence.current;
    workOrderPublicationRead.current?.abort();
    setWorkOrderLoading(true);
    setWorkOrderReadError(null);
    void awaitAbortableRequest(
      readController,
      (signal) => apiService.getCaseWorkOrder(caseId, signal),
      10_000,
      'Сервер не успел загрузить заказ-наряд.',
    )
      .then((loadedWorkOrder) => {
        if (!isReadCurrent()) return;
        if (loadedWorkOrder && loadedWorkOrder.clientCaseId !== caseId) {
          throw new Error('Не удалось подтвердить заказ-наряд текущего дела.');
        }
        setWorkOrder(loadedWorkOrder);
        setWorkOrderSourceResult(workOrderSourceRequest);
        setWorkOrderDraft(buildWorkOrderHeaderDraft(loadedWorkOrder?.id ? loadedWorkOrder : null));
        setWorkOrderItemDrafts(Object.fromEntries(
          (loadedWorkOrder?.items ?? []).map((item) => [item.id, buildWorkOrderItemDraft(item)]),
        ));
      })
      .catch((error) => {
        if (isReadCurrent()) setWorkOrderReadError(extractDisplayErrorMessage(error, 'Не удалось загрузить заказ-наряд.'));
      })
      .finally(() => {
        if (isReadCurrent()) setWorkOrderLoading(false);
      });

    return () => {
      active = false;
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken, workOrderReadAttempt, workOrderSourceRequest]);

  useEffect(() => {
    if (activeTab !== 'workOrder' && activeTab !== 'documents') return;
    const owner = captureScreen();
    if (!owner) return;
    const controller = new AbortController();
    const sequence = ++externalApprovalReadSequence.current;
    let active = true;
    const current = () => active && owner.isCurrent() && sequence === externalApprovalReadSequence.current;
    setExternalApprovalReady(false);
    setExternalApprovalReadError(null);

    void awaitAbortableRequest(controller, async (signal) => {
      const flags = await apiService.getFeatureFlags({ signal });
      if (!current()) return null;
      signal.throwIfAborted();
      const available = Boolean(flags.legal.externalWorkOrderApproval);
      setExternalApprovalAvailable(available);
      return available ? (await apiService.getExternalWorkOrderApproval(caseId, { signal })) ?? null : null;
    }, 10_000, 'Сведения о внешнем согласовании не успели загрузиться.')
      .then(status => {
        if (!current()) return;
        if (status !== null && !validApprovalStatus(status)) throw new Error('Не удалось подтвердить сведения о внешнем согласовании.');
        setExternalApprovalStatus(status);
        setExternalApprovalReady(true);
      })
      .catch(error => {
        if (current()) setExternalApprovalReadError(extractDisplayErrorMessage(error, 'Не удалось загрузить сведения о внешнем согласовании.'));
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken, externalApprovalReadAttempt]);

  useEffect(() => {
    const availableIds = new Set(documents.map((document) => document.id));
    setExternalApprovalDocumentIds((current) => current.filter((id) => availableIds.has(id)).slice(0, 10));
  }, [documents]);

  useEffect(() => {
    if (!timelineRequest) return;
    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    let active = true;
    const current = () => active && owner.isCurrent();
    void awaitAbortableRequest(readController,
      signal => apiService.getCaseTimeline(timelineRequest.caseId, { signal }),
      10_000, 'История дела долго не отвечает.')
      .then(items => {
        if (!current()) return;
        const value: CaseTimelineRead = isCaseTimeline(items, timelineRequest.caseId)
          ? { status: 'ready', entries: items } : { status: 'error' };
        setTimelineResult({ request: timelineRequest, value });
      })
      .catch(error => {
        if (!current()) return;
        const denied = [401, 403, 404].some(status => error instanceof ApiHttpFailure ? error.status === status : isHttpErrorStatus(error, status));
        setTimelineResult({ request: timelineRequest, value: { status: denied ? 'denied' : 'error' } });
      });

    return () => {
      active = false;
      readController.abort();
    };
  }, [captureScreen, timelineRequest]);

  useEffect(() => {
    if (activeTab !== 'conversation' || conversationSource !== 'case') return;

    const owner = captureScreen();
    if (!owner) return;
    const readController = new AbortController();
    const version = ++conversationReadVersion.current;
    const isReadCurrent = () => !readController.signal.aborted && owner.isCurrent() && conversationReadVersion.current === version;
    setConversationError(false);
    setConversationLoading(true);
    apiService.getCaseConversation(caseId, { signal: readController.signal })
      .then((items) => {
        if (isReadCurrent()) setConversation(items ?? []);
      })
      .catch(() => {
        if (isReadCurrent()) { setConversation([]); setConversationError(true); }
      })
      .finally(() => {
        if (isReadCurrent()) setConversationLoading(false);
      });

    return () => {
      readController.abort();
    };
  }, [captureScreen, activeTab, caseId, reloadToken, headerReloadToken, conversationSource, conversationAttempt]);

  useEffect(() => {
    if (!caseItem) return;
    setStatusDraft(caseItem.status || 'Open');
    setPriorityDraft(caseItem.priority || 'normal');
    setStageDraft(caseItem.stage || '');
    setResponsibleDraft(caseItem.responsibleUserId ? String(caseItem.responsibleUserId) : '');
    setHiddenFromExecutorDraft(Boolean(caseItem.isHiddenFromExecutor));
    setInactivityRemindersDraft(caseItem.inactivityRemindersEnabled !== false);
    setInactivityRemindersDisabledReasonDraft(caseItem.inactivityRemindersDisabledReason ?? '');
  }, [caseItem]);

  const stageTaskTemplates = useMemo(
    () => caseItem ? getCaseStageTaskTemplates(caseItem) : [],
    [caseItem],
  );

  const participantOptions = useMemo(
    () => filterParticipantDirectoryOptions(participantDirectoryCurrent ? participantDirectory.options : [], relatedParties),
    [participantDirectoryCurrent, participantDirectory.options, relatedParties],
  );

  const selectedPartyId = pendingContactId ?? Number(participantSourceId);
  const selectedPartyLink = selectedPartyId > 0 && !participantsLoading && !participantsLoadError
    ? relatedParties.find(party => party.sourceType === participantSourceType && getRelatedPartySourceId(party) === selectedPartyId)
    : undefined;

  function chooseParticipant(id: string, focusRole = false) {
    if (!captureParticipantDirectory() || participantDirectoryLoading || participantDirectoryError || pageBusy) return;
    setPendingContactId(null);
    setParticipantSourceId(id);
    if (focusRole) participantRoleInput.current?.focus();
    setError(previous => previous === 'Выберите участника дела из текущего справочника.' ? null : previous);
  }

  useEffect(() => {
    if (!pendingContactId || !participantDirectoryEnabled || !captureParticipantDirectory() || participantDirectoryLoading
      || participantDirectoryError || participantsLoading || participantsLoadError || participantSourceType !== 'externalContact') return;
    if (participantOptions.some(option => option.sourceType === 'externalContact' && option.sourceId === pendingContactId)) {
      setParticipantSourceId(String(pendingContactId));
      setPendingContactId(null);
    }
  }, [captureParticipantDirectory, participantDirectoryEnabled, participantDirectoryError, participantDirectoryLoading,
    participantOptions, participantSourceType, participantsLoadError, participantsLoading, pendingContactId]);

  function chooseParticipantContacts(search: string, savedId?: number) {
    if (!canEdit || !canLookupContacts || pageBusy || !captureParticipantDirectory() || !childCaseOwner.capture()) return;
    participantDirectoryOwner.invalidate();
    setParticipantDirectory({ scope: '', page: 0, options: [], loading: false, error: null, hasMore: false });
    setParticipantDirectoryPage(1);
    setParticipantDirectoryAttempt(value => value + 1);
    setParticipantSourceType('externalContact');
    setParticipantSearch(search);
    setParticipantSourceId('');
    setPendingContactId(savedId ?? null);
    setError(null);
  }

  const rememberStageTransition = (previousStage: string | null | undefined, nextCase: ClientCase) => {
    setStageTransitionPrompt(buildStageTransitionPrompt(previousStage, nextCase));
  };

  const refreshCaseAfterHeaderWrite = async (operation: DocumentDeliveryOperation) => {
    const sequence = ++caseReadSequence.current;
    caseMainRead.current?.abort();
    const controller = new AbortController(); caseMainRead.current = controller;
    const current = () => operation.isCurrent() && sequence === caseReadSequence.current && !controller.signal.aborted;
    try {
      const [updated, timeZoneResponse] = await awaitOwnedUiResult(() => Promise.all([
        apiService.getCaseV2(caseId, { signal: controller.signal }),
        typeof apiService.getUserSetting === 'function'
          ? apiService.getUserSetting(USER_TIME_ZONE_SETTING_KEY, { signal: controller.signal }).catch(() => null)
          : Promise.resolve(null),
      ]), current);
      if (!updated || updated.id !== caseId) throw new Error('Не удалось подтвердить данные текущего дела. Обновите карточку.');
      const nextTimeZoneId = normalizeUserTimeZoneId(timeZoneResponse?.value);
      setActiveCaseTimeZoneId(nextTimeZoneId); setCaseTimeZoneId(nextTimeZoneId);
      currentCase.current = updated;
      caseReadConfirmed.current = true;
      setCaseItem(updated);
      setCaseItemAccessKey(taskAccessKey);
      setHeaderReloadToken(value => value + 1);
      return updated;
    } finally { controller.abort(); if (caseMainRead.current === controller) caseMainRead.current = null; }
  };

  const requestCaseReload = () => {
    const operation = beginScreenOperation('case:refresh'); if (!operation) return;
    try { caseReadConfirmed.current = false; setReloadToken(value => value + 1); }
    finally { operation.finish(); }
  };

  const reportCaseError = (error: unknown, fallback: string) => {
    if (!captureScreen()) return;
    if (isHttpErrorStatus(error, 401) || isHttpErrorStatus(error, 403)) {
      retainedEditorDraft.current = null;
      retainedPostalAttempt.current = null;
      retainedEnforcementAttempt.current = null;
      setCourtEventDrafts({});
      setCaseEditDraftState(null);
      setEditPageOpen(false);
      caseReadConfirmed.current = false; currentCase.current = null; setCaseItem(null);
    }
    setError(extractDisplayErrorMessage(error, fallback));
  };

  const beginHeaderWrite = (kind: string) => {
    if (!canEdit || !caseItem || caseItem.id !== caseId) return null;
    const operation = childCaseOwner.begin(kind);
    if (operation) caseReadConfirmed.current = false;
    return operation;
  };

  const saveHeaderChanges = async () => {
    const operation = beginHeaderWrite('header:save'); if (!operation || !caseItem) return;
    const previousStage = caseItem.stage;
    setSavingHeader(true); setError(null); setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => apiService.bulkUpdateCases({
        ids: [caseItem.id], status: statusDraft, priority: priorityDraft, stage: stageDraft.trim(),
        responsibleUserId: responsibleDraft ? Number(responsibleDraft) : undefined,
        isHiddenFromExecutor: hiddenFromExecutorDraft,
        inactivityRemindersEnabled: inactivityRemindersDraft,
        inactivityRemindersDisabledReason: inactivityRemindersDraft ? '' : inactivityRemindersDisabledReasonDraft,
      }), operation.isCurrent);
      if (result?.updated !== 1) throw new Error('Не удалось подтвердить сохранение дела. Обновите карточку.');
      const updated = await refreshCaseAfterHeaderWrite(operation);
      rememberStageTransition(previousStage, updated);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось сохранить параметры дела. Обновите карточку перед следующим действием.');
    } finally { if (captureScreen()) setSavingHeader(false); operation.finish(); }
  };

  const changeHeaderInactivityReminders = async (enabled: boolean) => {
    if (!canEdit || !caseItem || caseItem.id !== caseId) return;
    const operation = childCaseOwner.begin('header:inactivity-prompt'); if (!operation) return;
    const controller = new AbortController(); headerPrompt.current = controller;
    try {
      if (enabled) { setInactivityRemindersDraft(true); setInactivityRemindersDisabledReasonDraft(''); return; }
      const reason = await awaitOwnedUiResult(() => prompt({
        title: 'Выключить автоконтроль дела', label: 'Причина выключения',
        defaultValue: inactivityRemindersDisabledReasonDraft, multiline: true,
        confirmLabel: 'Выключить', cancelLabel: 'Отмена', signal: controller.signal,
      }), () => operation.isCurrent() && !controller.signal.aborted);
      if (reason === null) return;
      if (!reason.trim()) { setError('Укажите причину выключения автоконтроля.'); return; }
      setError(null); setInactivityRemindersDisabledReasonDraft(reason.trim()); setInactivityRemindersDraft(false);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось изменить автоконтроль дела.'));
    } finally { if (headerPrompt.current === controller) headerPrompt.current = null; operation.finish(); }
  };

  const archiveCase = async () => {
    if (caseItem?.status === 'Closed') return;
    const operation = beginHeaderWrite('header:archive'); if (!operation || !caseItem) return;
    setSavingHeader(true); setError(null); setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => apiService.bulkUpdateCases({ ids: [caseItem.id], status: 'Closed' }), operation.isCurrent);
      if (result?.updated !== 1) throw new Error('Не удалось подтвердить архивирование дела. Обновите карточку.');
      await refreshCaseAfterHeaderWrite(operation);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось архивировать дело. Обновите карточку перед следующим действием.');
    } finally { if (captureScreen()) setSavingHeader(false); operation.finish(); }
  };

  const openCaseEditPage = () => {
    if (!caseItem || !canEdit || caseTaskBulkBusy || childCaseOwner.busy || !captureScreen() || !caseReadConfirmed.current) return;
    const operation = childCaseOwner.begin('case-edit:open');
    if (!operation) return;
    documentReadOwner.invalidate();
    documentContentRead.current?.abort();
    setDownloadingDocumentId(null);
    setPreviewingDocumentId(null);
    setDocumentPreview(null);
    setCaseEditDraft(buildCaseEditDraft(caseItem));
    setEditPageOpen(true);
    setError(null);
    setNotice(null);
    operation.finish();
    childCaseOwner.invalidate();
  };

  const closeCaseEditPage = () => {
    childCaseOwner.invalidate();
    setEditPageOpen(false);
    setCaseEditDraft(null);
  };

  const saveCaseFromPage = async () => {
    if (!caseItem || !caseEditDraft || !editPageOpen || !canEdit || !childCaseOwner.capture()) return;
    if (!caseEditDraft.title.trim()) {
      setError('Введите название дела.');
      return;
    }
    if (hasInvalidCourtAmounts(caseEditDraft.courtClaimAmount, caseEditDraft.courtAwardedAmount, caseEditDraft.courtStateFeeAmount)) {
      setError('Судебные суммы укажите неотрицательным числом с точностью до копеек.');
      return;
    }
    if (caseEditDraft.executiveWritSubmittedAt && (!caseEditDraft.executiveWritReceivedAt || caseEditDraft.executiveWritSubmittedAt < caseEditDraft.executiveWritReceivedAt)) {
      setError('Дата подачи исполнительного листа должна быть не раньше даты получения.');
      return;
    }
    if (caseEditDraft.executiveWritSubmittedAt && !caseEditDraft.executiveWritSubmittedTo) {
      setError('Выберите, куда подан исполнительный лист.');
      return;
    }
    if (!caseEditDraft.inactivityRemindersEnabled &&
        !caseEditDraft.inactivityRemindersDisabledReason.trim()) {
      setError('Укажите причину выключения автоконтроля.');
      return;
    }

    const operation = childCaseOwner.begin('case-edit:save'); if (!operation) return;
    caseReadConfirmed.current = false;
    setError(null);
    try {
      const previousStage = caseItem.stage;
      const patch = buildCasePatchFromEditDraft(caseEditDraft);
      const updated = await awaitOwnedUiResult(() => apiService.updateCaseV2(caseItem.id, buildCaseUpdatePayload(caseEditDraft.originalSource, patch), caseEditDraft.originalSource), operation.isCurrent);
      if (!updated || updated.id !== caseItem.id) throw new Error('Не удалось подтвердить сохранение текущего дела.');
      currentCase.current = updated;
      setCaseItem(updated);
      setCaseEditDraft(null);
      setEditPageOpen(false);
      rememberStageTransition(previousStage, updated);
      setNotice('Карточка дела обновлена.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось сохранить карточку дела. Обновите данные перед повторным сохранением.');
    } finally {
      operation.finish();
    }
  };

  const reviewPosition = async () => {
    if (!caseItem || !caseItem.strategy?.trim() || caseItem.positionReviewedAt || caseItem.status === 'Closed' || caseItem.status === 'Lost') return;
    const operation = beginHeaderWrite('header:review'); if (!operation) return;
    const current = () => operation.isCurrent() && currentCase.current?.strategy === caseItem.strategy && currentCase.current?.status === caseItem.status;
    setReviewingPosition(true); setError(null); setNotice(null);
    try {
      const review = await awaitOwnedUiResult(() => apiService.reviewCasePosition(caseItem.id, caseItem.strategy ?? ''), current);
      if (!review || typeof review.positionReviewedAt !== 'string' || !Number.isFinite(parseInstant(review.positionReviewedAt).getTime()) || typeof review.positionReviewedByName !== 'string')
        throw new Error('Не удалось подтвердить сведения о проверке позиции. Обновите карточку.');
      const updated = await refreshCaseAfterHeaderWrite(operation);
      if (updated.strategy !== caseItem.strategy) { caseReadConfirmed.current = false; throw new Error('Позиция дела изменилась. Проверьте актуальные сведения.'); }
      if (typeof updated.positionReviewedAt !== 'string' || !Number.isFinite(parseInstant(updated.positionReviewedAt).getTime())) {
        caseReadConfirmed.current = false;
        throw new Error('Не удалось подтвердить актуальную отметку проверки позиции. Обновите карточку.');
      }
      setNotice('Позиция по делу отмечена как проверенная.');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось подтвердить проверку позиции. Обновите карточку.');
    } finally { if (captureScreen()) setReviewingPosition(false); operation.finish(); }
  };

  const confirmNextHearing = async () => {
    if (!caseItem || !caseItem.nextHearingAt || caseItem.status === 'Closed' || caseItem.status === 'Lost' || !(parseInstant(caseItem.nextHearingAt).getTime() > Date.now())) return;
    const operation = beginHeaderWrite('header:hearing'); if (!operation) return;
    const current = () => operation.isCurrent() && currentCase.current?.nextHearingAt === caseItem.nextHearingAt && currentCase.current?.status === caseItem.status;
    setConfirmingNextHearing(true); setError(null); setNotice(null);
    try {
      const confirmation = await awaitOwnedUiResult(() => apiService.confirmNextHearing(caseItem.id, caseItem.nextHearingAt!), current);
      if (!confirmation || typeof confirmation.nextHearingConfirmedAt !== 'string' || typeof confirmation.nextHearingConfirmedForAt !== 'string' || !Number.isFinite(parseInstant(confirmation.nextHearingConfirmedAt).getTime()) || typeof confirmation.nextHearingConfirmedByName !== 'string'
        || parseInstant(confirmation.nextHearingConfirmedForAt).getTime() !== parseInstant(caseItem.nextHearingAt).getTime())
        throw new Error('Дата заседания изменилась или не подтверждена. Обновите карточку дела.');
      const updated = { ...currentCase.current!, ...confirmation };
      currentCase.current = updated; caseReadConfirmed.current = true; setCaseItem(updated);
      setNotice('Дата следующего заседания подтверждена.');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось подтвердить дату следующего заседания. Обновите карточку.');
    } finally { if (captureScreen()) setConfirmingNextHearing(false); operation.finish(); }
  };

  const requestCaseAccess = async () => {
    if (!Number.isSafeInteger(caseId) || caseId <= 0) return;
    const operation = beginScreenOperation('header:request-access'); if (!operation) return;
    const controller = new AbortController(); headerPrompt.current = controller;
    setRequestingAccess(true); setError(null); setNotice(null);
    try {
      const reason = await awaitOwnedUiResult(() => prompt({
        title: 'Запрос доступа к делу', label: 'Причина запроса',
        defaultValue: 'Нужно посмотреть или продолжить работу по делу.', multiline: true,
        confirmLabel: 'Отправить', cancelLabel: 'Отмена', signal: controller.signal,
      }), () => operation.isCurrent() && !controller.signal.aborted);
      if (reason === null) return;
      if (!reason.trim()) { setError('Укажите причину запроса доступа.'); return; }
      await awaitOwnedUiResult(() => apiService.requestCaseAccess(caseId, { reason: reason.trim() }), operation.isCurrent);
      setNotice('Запрос доступа отправлен. Руководитель увидит его в истории дела.');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось отправить запрос доступа.'));
    } finally {
      if (headerPrompt.current === controller) headerPrompt.current = null;
      if (operation.isCurrent()) setRequestingAccess(false);
      operation.finish();
    }
  };

  const generateDocument = async () => {
    if (!caseItem || !captureScreen()) return;
    if (!canManageDocuments) return;

    const operation = childCaseOwner.begin('document:generateDocument');
    if (!operation) return;

    const controller = new AbortController();
    documentGenerationRequest.current = controller;
    setError(null);
    setNotice(null);
    try {
      const selectedTemplate = availableDocumentTemplates.find((item) => item.key === documentTemplateKey)
        ?? availableDocumentTemplates[0];
      if (!selectedTemplate) {
        throw new Error('Нет доступных шаблонов документов для типа этого дела.');
      }

      await awaitOwnedUiResult(() => awaitAbortableRequest(controller, (signal) => apiService.generateCaseDocumentTemplate(caseItem.id, {
        templateKey: selectedTemplate.key,
        documentType: selectedTemplate.documentType,
        status: 'Подготовлен',
      }, signal), 30_000, 'Формирование документа не подтвердилось. Проверьте состояние во вкладке «Документы».'), operation.isCurrent);
      setNotice(`Документ по шаблону «${selectedTemplate.label}» сформирован.`);
      setActiveTab('documents');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось сформировать документ по делу.'));
    } finally {
      if (documentGenerationRequest.current === controller) documentGenerationRequest.current = null;
      if (operation.isCurrent()) setUploadRevision((value) => value + 1);
      operation.finish();
    }
  };

  const uploadDocument = async () => {
    if (!caseItem || !captureScreen()) return;
    if (!canManageDocuments) return;
    if (!documentSourceReady) return;
    if (!documentFile) {
      setError('Выберите файл документа для загрузки.');
      return;
    }

    const operation = childCaseOwner.begin('document:uploadDocument');
    if (!operation) return;

    setUploadingDocument(true);
    setError(null);
    try {
      const documentKey = buildDocumentSourceKey({
        sourceType: documentSourceType,
        sourceId: documentSourceId,
        sourceStage: documentSourceStage || caseItem.stage || '',
        fileName: documentFile.name,
        workOrderId: workOrder?.id ?? null,
      });
      const payload: { documentType?: string; status?: string; documentKey?: string } = {
        documentType: documentTypeDraft.trim() || undefined,
        status: documentStatusDraft.trim() || undefined,
      };
      if (documentKey) {
        payload.documentKey = documentKey;
      }
      await awaitOwnedUiResult(() => apiService.uploadCaseDocument(caseItem.id, documentFile, payload), operation.isCurrent);
      setNotice(`Документ «${documentFile.name}» загружен.`);
      setDocumentTypeDraft('');
      setDocumentStatusDraft('');
      setDocumentFile(null);
      if (documentSourceType !== 'stage') {
        setDocumentSourceId('');
      }
      setActiveTab('documents');
      setDocumentReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось загрузить документ по делу.'));
    } finally {
      if (operation.isCurrent()) {
        setUploadingDocument(false);
        setUploadRevision((value) => value + 1);
      }
      operation.finish();
    }
  };

  const downloadDocument = async (caseDocument: Pick<ClientCaseDocument, 'id' | 'originalFileName'>) => {
    if (!caseItem || !captureScreen() || !caseReadConfirmed.current) return;

    const operation = documentReadOwner.begin('document:downloadDocument');
    if (!operation) return;
    const controller = new AbortController();
    documentContentRead.current = controller;

    setDownloadingDocumentId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => awaitAbortableRequest(controller,
        (signal) => apiService.downloadCaseDocument(caseItem.id, caseDocument.id, { signal }),
        DOCUMENT_CONTENT_TIMEOUT_MS, 'Не удалось дождаться скачивания документа. Повторите попытку.',
      ), operation.isCurrent);
      downloadBlob(result.blob, result.fileName || caseDocument.originalFileName || `case-document-${caseDocument.id}`);
      setNotice(`Документ «${caseDocument.originalFileName}» подготовлен к скачиванию.`);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось скачать документ по делу.');
    } finally {
      if (operation.isCurrent()) {
        setDownloadingDocumentId(null);
      }
      if (documentContentRead.current === controller) documentContentRead.current = null;
      controller.abort();
      operation.finish();
    }
  };

  const previewDocument = async (caseDocument: ClientCaseDocument) => {
    if (!caseItem || !captureScreen() || !caseReadConfirmed.current) return;

    const operation = documentReadOwner.begin('document:previewDocument');
    if (!operation) return;
    const controller = new AbortController();
    documentContentRead.current = controller;

    setPreviewingDocumentId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      const { result, contentType, htmlContent, textContent } = await awaitOwnedUiResult(
        () => awaitAbortableRequest(controller, async (signal) => {
          const result = await apiService.downloadCaseDocument(caseItem.id, caseDocument.id, { signal });
          signal.throwIfAborted();
          const contentType = result.blob.type || caseDocument.contentType || '';
          const normalizedContentType = contentType.toLowerCase();
          const isHtml = normalizedContentType.includes('html');
          const isText = normalizedContentType.startsWith('text/') && !isHtml;
          const readableContent = (isHtml || (isText && result.blob.size <= MAX_INLINE_TEXT_PREVIEW_BYTES))
            ? await result.blob.text()
            : undefined;
          return {
            result,
            contentType,
            htmlContent: isHtml ? readableContent : undefined,
            textContent: isText ? readableContent : undefined,
          };
        }, DOCUMENT_CONTENT_TIMEOUT_MS, 'Не удалось дождаться предпросмотра документа. Повторите попытку.'),
        operation.isCurrent,
      );
      const url = URL.createObjectURL(result.blob);
      setDocumentPreview({
        document: caseDocument,
        url,
        contentType,
        fileName: result.fileName || caseDocument.originalFileName || `case-document-${caseDocument.id}`,
        htmlContent,
        textContent,
      });
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось открыть предпросмотр документа по делу.');
    } finally {
      if (operation.isCurrent()) {
        setPreviewingDocumentId(null);
      }
      if (documentContentRead.current === controller) documentContentRead.current = null;
      controller.abort();
      operation.finish();
    }
  };

  const sendDocumentToYandexDisk = async (caseDocument: ClientCaseDocument) => {
    if (!caseItem || !canSendToYandexDisk) return;

    const operation = childCaseOwner.begin('document:sendDocumentToYandexDisk');
    if (!operation) return;

    setSendingYandexDocumentId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => apiService.uploadCaseDocumentToYandexDisk(caseDocument.id), operation.isCurrent);
      setNotice(`Документ «${caseDocument.originalFileName}» отправлен на Яндекс.Диск: ${result.path}.`);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось отправить документ на Яндекс.Диск.'));
    } finally {
      if (operation.isCurrent()) {
        setSendingYandexDocumentId(null);
      }
      operation.finish();
    }
  };

  const updateDocument = async (caseDocument: ClientCaseDocument, payload: { documentType: string; status: string }) => {
    if (!caseItem || !captureScreen()) return;
    if (!canManageDocuments) return;

    const operation = childCaseOwner.begin('document:updateDocument');
    if (!operation) return;

    setUpdatingDocumentId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.updateCaseDocument(caseItem.id, caseDocument.id, {
        documentType: payload.documentType.trim() || undefined,
        status: payload.status.trim() || undefined,
      }), operation.isCurrent);
      setNotice(`Документ «${caseDocument.originalFileName}» обновлен.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось обновить документ по делу.');
    } finally {
      if (operation.isCurrent()) {
        setUpdatingDocumentId(null);
      }
      operation.finish();
    }
  };

  const uploadDocumentVersion = async (caseDocument: ClientCaseDocument, file: File | null | undefined) => {
    if (!caseItem || !file || !captureScreen()) return;
    if (!canManageDocuments || !hasVersionTarget(caseDocument) || documentsLoading || documentsLoadError
      || !documents.some(row => row.id === caseDocument.id && row.clientCaseId === caseItem.id
        && row.documentKey === caseDocument.documentKey && row.version === caseDocument.version)) return;

    const operation = childCaseOwner.begin('document:uploadDocumentVersion');
    if (!operation) return;

    setUploadingDocumentVersionId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.uploadCaseDocumentVersion(caseDocument.id, file, {
        clientCaseId: caseDocument.clientCaseId,
        documentKey: caseDocument.documentKey,
        documentType: caseDocument.documentType,
        status: caseDocument.status,
      }), operation.isCurrent);
      setNotice(`Новая версия документа «${caseDocument.originalFileName}» загружена.`);
      setDocumentReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось загрузить новую версию документа по делу.');
    } finally {
      if (operation.isCurrent()) {
        setUploadingDocumentVersionId(null);
        setUploadRevision((value) => value + 1);
      }
      operation.finish();
    }
  };

  const deleteDocument = async (caseDocument: ClientCaseDocument) => {
    if (!caseItem || !canDeleteDocuments) return;
    const operation = childCaseOwner.begin('document:delete');
    if (!operation) return;
    const controller = new AbortController();
    documentDeletePrompt.current = controller;
    setDeletingDocumentId(caseDocument.id);
    setError(null);
    setNotice(null);
    try {
      const approved = await awaitOwnedUiResult(() => confirm({
        title: 'Удалить документ?',
        description: `Документ «${caseDocument.originalFileName}» будет удален из дела.`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
        signal: controller.signal,
      }), operation.isCurrent);
      if (!approved) return;
      await awaitOwnedUiResult(() => apiService.deleteCaseDocument(caseItem.id, caseDocument.id), operation.isCurrent);
      setNotice(`Документ «${caseDocument.originalFileName}» удален.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось удалить документ по делу.');
    } finally {
      if (documentDeletePrompt.current === controller) documentDeletePrompt.current = null;
      controller.abort();
      if (operation.isCurrent()) setDeletingDocumentId(null);
      operation.finish();
    }
  };

  const addHistoryEntry = async () => {
    if (!caseItem) return;
    const text = historyDraft.trim();
    if (!text) {
      setError('Введите текст комментария по делу.');
      return;
    }

    setAddingHistoryEntry(true);
    setError(null);
    setNotice(null);
    try {
      await apiService.addCaseHistoryEntry(caseItem.id, { text });
      setHistoryDraft('');
      setNotice('Комментарий добавлен в историю дела.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось добавить комментарий в историю дела.');
    } finally {
      setAddingHistoryEntry(false);
    }
  };

  const addConversationEntry = async () => {
    if (!caseItem || !canEdit) return;
    const text = conversationDraft.trim();
    if (!text) {
      setError('Введите текст сообщения по делу.');
      return;
    }

    const owner = captureScreen();
    if (!owner || sendingConversation.current || !caseReadConfirmed.current) return;
    sendingConversation.current = true;
    setAddingConversationEntry(true);
    setError(null);
    setNotice(null);
    try {
      const items = await apiService.addCaseConversationEntry(caseItem.id, conversationFiles.length > 0 ? { text, files: conversationFiles } : { text });
      if (!owner.isCurrent()) return;
      conversationReadVersion.current += 1;
      setConversationLoading(false);
      setConversationError(false);
      setConversationPublication(value => value + 1);
      setConversation(items ?? []);
      setConversationDraft('');
      setConversationFiles([]);
      setNotice('Сообщение добавлено в переписку по делу.');
    } catch (err) {
      if (owner.isCurrent()) setError(err instanceof Error ? err.message : 'Не удалось добавить сообщение в переписку по делу.');
    } finally {
      sendingConversation.current = false;
      if (owner.isCurrent()) setAddingConversationEntry(false);
    }
  };

  const downloadConversationAttachment = async (attachment: ClientCaseConversationAttachment) => {
    if (!caseItem || !captureScreen() || !caseReadConfirmed.current) return;
    const operation = documentReadOwner.begin('document:conversation-download');
    if (!operation) return;
    const controller = new AbortController();
    documentContentRead.current = controller;

    setDownloadingDocumentId(attachment.documentId);
    setError(null);
    setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => awaitAbortableRequest(controller,
        (signal) => apiService.downloadCaseDocument(caseItem.id, attachment.documentId, { signal }),
        DOCUMENT_CONTENT_TIMEOUT_MS, 'Не удалось дождаться скачивания вложения. Повторите попытку.',
      ), operation.isCurrent);
      downloadBlob(result.blob, result.fileName || attachment.fileName || `case-conversation-attachment-${attachment.documentId}`);
      setNotice(`Файл «${attachment.fileName || result.fileName}» подготовлен к скачиванию.`);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(err instanceof Error ? err.message : 'Не удалось скачать вложение переписки.');
    } finally {
      if (documentContentRead.current === controller) documentContentRead.current = null;
      controller.abort();
      if (operation.isCurrent()) setDownloadingDocumentId(null);
      operation.finish();
    }
  };

  const performCourtSync = async (operation: DocumentDeliveryOperation, request: () => Promise<ClientCaseCourtSyncRun>) => {
    const result = await awaitOwnedUiResult(request, operation.isCurrent);
    if (!result || result.clientCaseId !== caseId) throw new Error('Не удалось подтвердить проверку текущего дела.');
    if (result.status === 'external-sync-completed') setReviewAfterSync(true);
    if (result.status !== 'manual-check-recorded') setCourtSyncUnconfirmedAfter(null);
    setLastCourtSyncResult(result);
    setNotice(result.status === 'external-sync-completed' ? null : result.message);
    setActiveTab(result.status === 'external-sync-completed' ? 'court' : 'history');
    setReloadToken((value) => value + 1);
  };

  const runCourtSync = async () => {
    if (!caseItem) return;
    const operation = beginCourtCommand('court:sync');
    if (!operation) return;
    const controller = new AbortController();
    courtSyncRequest.current = controller;
    const previous = getLatestCourtSyncSummaryRecord(caseItem, courtSyncLogs, lastCourtSyncResult);
    const previousTime = Date.parse(previous?.occurredAt ?? '');
    const checkpoint = Number.isFinite(previousTime) ? previousTime : Date.now();
    setLastCourtSyncResult(null);
    setError(null);
    setNotice(null);
    try {
      const linked = activeTab === 'court' && (activeCourtInstance === 'appeal' || activeCourtInstance === 'cassation')
        && savedCourtInstance?.id && savedCourtInstance.courtUrl?.trim() && savedCourtInstance.courtCaseNumber?.trim()
        && parseJudicialUid(savedCourtInstance.judicialUid ?? '') && !caseSourceMatchesCourtInstance(caseItem, savedCourtInstance);
      await performCourtSync(operation, () => awaitAbortableRequest(controller,
        (signal) => apiService.runCaseCourtSync(caseId, linked ? { instance: activeCourtInstance } : undefined, signal), 120_000,
        COURT_CHECK_UNCONFIRMED,
      ));
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        if (isHttpErrorStatus(err, 401) || isHttpErrorStatus(err, 403)) {
          reportCaseError(new Error(isHttpErrorStatus(err, 401) ? 'HTTP 401' : 'HTTP 403'), 'Нет доступа к проверке суда.');
          return;
        }
        setError(COURT_CHECK_UNCONFIRMED);
        setCourtSyncUnconfirmedAfter(checkpoint);
        setCourtSyncLogRevision((value) => value + 1);
        if (controller.signal.aborted) {
          setDocumentReloadToken((value) => value + 1);
          setUploadRevision((value) => value + 1);
        }
      }
    } finally {
      if (courtSyncRequest.current === controller) courtSyncRequest.current = null;
      operation.finish();
    }
  };

  const recordManualCourtCheck = async () => {
    const operation = beginCourtCommand('court:manual-check'); if (!operation) return;
    const controller = new AbortController(); courtPrompt.current = controller;
    setError(null); setNotice(null);
    try {
      const comment = await awaitOwnedUiResult(() => prompt({
        signal: controller.signal, title: 'Ручная проверка суда', label: 'Комментарий', multiline: true,
        confirmLabel: 'Сохранить', cancelLabel: 'Отмена',
      }), operation.isCurrent);
      if (comment === null) return;
      await performCourtSync(operation, () => apiService.runCaseCourtSync(caseId, { manualOnly: true, comment: comment.trim() }));
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось сохранить ручную проверку суда.');
    } finally {
      if (courtPrompt.current === controller) courtPrompt.current = null;
      controller.abort(); operation.finish();
    }
  };

  const searchCourtSyncCases = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;

    const selectedInstance = courtInstances.find((item) => item.instance === activeCourtInstance);
    const draftSourceUrl = courtInstanceDraft.courtUrl.trim();
    const caseSourceIsSelected = caseSourceMatchesCourtInstance(caseItem, selectedInstance)
      && (!draftSourceUrl || draftSourceUrl === caseItem.courtUrl?.trim());
    const sourceUrl = draftSourceUrl || (caseSourceIsSelected ? caseItem.courtUrl : '') || '';
    if (!sourceUrl.trim()) {
      setError('Укажите ссылку на судебную карточку или страницу поиска суда.');
      return;
    }

    const operation = beginCourtCommand('court:search'); if (!operation) return;
    setSearchingCourtSync(true);
    setError(null);
    setNotice(null);
    try {
      const results = await awaitOwnedUiResult(() => apiService.searchCaseCourtSyncCases(caseItem.id, {
        sourceUrl: sourceUrl.trim(),
        courtCaseNumber: courtInstanceDraft.courtCaseNumber.trim() || (caseSourceIsSelected ? caseItem.courtCaseNumber : null) || null,
        judicialUid: normalizeCourtSearch(courtInstanceDraft.judicialUid.trim() || (caseSourceIsSelected ? caseItem.judicialUid : '') || '') || null,
        courtName: courtInstanceDraft.courtName.trim() || (caseSourceIsSelected ? caseItem.courtName : null) || null,
        instance: activeCourtInstance,
      }), operation.isCurrent);
      if (!Array.isArray(results)) throw new Error('Не удалось подтвердить список судебных карточек.');
      updateCourtSearchResults(results);
      setNotice((results?.length ?? 0) > 0 ? `Найдено карточек: ${results.length}.` : 'По указанным параметрам карточки не найдены.');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        updateCourtSearchResults([]);
        reportCaseError(err, 'Не удалось найти судебную карточку.');
      }
    } finally {
      if (captureScreen()) setSearchingCourtSync(false);
      operation.finish();
    }
  };

  const bindCourtSyncCase = async (result: ClientCaseCourtSyncSearchResult) => {
    if (!caseItem || !canEdit || !courtContextIsCurrent() || result.alreadyLinked) return;
    if (!currentCourtRows.current.searchResults.includes(result)) return;
    const related = result.relatedSourceUrl;
    const bindingInstance = related ? result.instance : activeCourtInstance;
    if (result.requiresInstanceConfirmation && (related || result.instance !== bindingInstance)) {
      setError('Выберите нужную инстанцию и повторите поиск судебной карточки.');
      return;
    }
    const manualRelated = !!related && bindingInstance === activeCourtInstance;
    const existingTargetId = manualRelated && savedCourtInstance?.id ? savedCourtInstance.id : undefined;
    const initialDraft = buildCourtInstanceDraft(savedCourtInstance);
    const { courtroom, secretaryName, notes } = courtInstanceDraft;
    const details = { courtroom: courtroom.trim(), secretaryName: secretaryName.trim(), notes: notes.trim() };
    const relatedDraft = manualRelated && !existingTargetId && Object.values(details).some(Boolean) ? details : undefined;
    if (manualRelated && (courtInstanceDraft.courtId !== initialDraft.courtId
      || courtInstanceDraft.judgeName !== initialDraft.judgeName
      || (courtInstanceDraft.courtName !== initialDraft.courtName && courtInstanceDraft.courtName.trim() !== result.courtName)
      || (!relatedDraft && (courtroom !== initialDraft.courtroom || secretaryName !== initialDraft.secretaryName || notes !== initialDraft.notes)))) {
      setError('Сначала сохраните изменённые реквизиты кнопкой «Сохранить инстанцию», затем повторите поиск.');
      return;
    }
    const canBindRelated = () => {
      const rows = currentCourtRows.current;
      const previous = rows.courtInstances.find(row => row.instance === (bindingInstance === 'appeal' ? 'first' : 'appeal'));
      const target = rows.courtInstances.find(row => row.instance === bindingInstance);
      const uid = parseJudicialUid(result.judicialUid);
      return caseReadConfirmed.current && rows.searchResults.includes(result) && result.canFetch
        && result.providerKey === 'sudrf' && result.sourceType === 'sudrf' && !!uid
        && (bindingInstance === 'appeal' || bindingInstance === 'cassation')
        && previous?.clientCaseId === caseId && previous.courtUrl?.trim() === related
        && uid === parseJudicialUid(previous.judicialUid || caseItem.judicialUid || '')
        && target?.clientCaseId === caseId && (existingTargetId
          ? target.id === existingTargetId && !target.courtUrl?.trim()
          : target.id === 0 && !target.complaints?.length && !Object.values(buildCourtInstanceDraft(target)).some(value => value.trim()))
        && !editingCourtComplaint && matchesCourtDraft(courtComplaintDraft, buildCourtComplaintDraft(activeCourtInstance))
        && (bindingInstance === activeCourtInstance || (previous.instance === activeCourtInstance
          && matchesCourtDraft(courtInstanceDraft, buildCourtInstanceDraft(previous))));
    };
    if (related && !canBindRelated()) {
      setError('Проверьте несохранённые изменения и повторите поиск связанной инстанции.');
      return;
    }
    const operation = beginCourtCommand('court:bind-source'); if (!operation) return;
    const controller = new AbortController(); courtPrompt.current = controller;
    setBindingCourtSyncSource(true);
    setError(null);
    setNotice(null);
    try {
      if (related) {
        const approved = await awaitOwnedUiResult(() => confirm({
          signal: controller.signal,
          title: `Привязать отдельную карточку «${result.instanceLabel}»?`,
          description: `${result.courtName}, № ${result.courtCaseNumber}. УИД ${result.judicialUid}. ${relatedDraft ? 'Сохранятся введённые данные зала, секретаря и заметки. ' : ''}Загрузятся события и задачи по заседаниям. Основная ссылка и стадия дела сохранятся.`,
          confirmLabel: 'Привязать инстанцию',
          cancelLabel: 'Отмена',
          variant: 'primary',
        }), operation.isCurrent);
        if (!approved || !canBindRelated()) return;
      } else if (result.requiresReview || result.requiresInstanceConfirmation) {
        const replacementLabels = result.differences
          .filter((difference) => difference.kind === 'replace')
          .map((difference) => difference.label);
        const instanceWarning = result.requiresInstanceConfirmation
          ? `Сайт суда не подтвердил инстанцию. Проверьте исходную карточку. Вы выбрали «${result.instanceLabel}».` : '';
        const replacements = result.requiresReview
          ? `Судебная карточка отличается по полям: ${replacementLabels.join(', ')}. Проверьте сравнение в карточке результата перед продолжением.` : '';
        const approved = await awaitOwnedUiResult(() => confirm({
          signal: controller.signal,
          title: result.requiresReview ? 'Заменить данные дела?' : 'Подтвердить выбранную инстанцию?',
          description: [instanceWarning, replacements].filter(Boolean).join(' '),
          confirmLabel: result.requiresInstanceConfirmation
            ? (result.requiresReview ? 'Подтвердить инстанцию и замену' : 'Подтвердить инстанцию') : 'Подтвердить замену',
          cancelLabel: 'Отмена',
          variant: 'primary',
        }), operation.isCurrent);
        if (!approved || !operation.isCurrent() || !currentCourtRows.current.searchResults.includes(result)) return;
      }
      const binding = await awaitOwnedUiResult(() => apiService.bindCaseCourtSyncCase(caseItem.id, {
        instance: bindingInstance,
        ...(result.requiresInstanceConfirmation ? { confirmedInstance: bindingInstance } : {}),
        ...(related ? { relatedSourceUrl: related } : {}),
        ...(existingTargetId ? { expectedRelatedInstanceId: existingTargetId } : {}),
        ...(relatedDraft ? { relatedDraft } : {}),
        providerKey: result.providerKey,
        sourceType: result.sourceType,
        sourceUrl: result.sourceUrl,
        courtName: result.courtName,
        courtCaseNumber: result.courtCaseNumber,
        judicialUid: result.judicialUid,
        judgeName: result.differences.find((difference) => difference.field === 'judgeName')?.sourceValue
          ?? (existingTargetId ? initialDraft.judgeName : null),
        confirmDifferences: Boolean(related || result.requiresReview),
      }), operation.isCurrent);
      if (!binding?.courtInstance || binding.clientCaseId !== caseId || binding.instance !== bindingInstance
        || binding.courtInstance.clientCaseId !== caseId || binding.courtInstance.instance !== bindingInstance
        || (existingTargetId && binding.courtInstance.id !== existingTargetId)
        || (relatedDraft && ((binding.courtInstance.courtroom ?? '') !== relatedDraft.courtroom
          || (binding.courtInstance.secretaryName ?? '') !== relatedDraft.secretaryName || (binding.courtInstance.notes ?? '') !== relatedDraft.notes))
        || (related && (binding.courtInstance.courtUrl !== result.sourceUrl || !binding.courtInstance.id
          || parseJudicialUid(binding.courtInstance.judicialUid ?? '') !== parseJudicialUid(result.judicialUid))))
        throw new Error('Не удалось подтвердить привязку к текущему делу.');
      setCourtInstances((current) => {
        const exists = current.some((entry) => entry.instance === binding.courtInstance.instance);
        return exists
          ? current.map((entry) => entry.instance === binding.courtInstance.instance ? binding.courtInstance : entry)
          : [...current, binding.courtInstance];
      });
      if (bindingInstance === activeCourtInstance) setCourtInstanceDraft(buildCourtInstanceDraft(binding.courtInstance));
      if (!related) setCaseItem((current) => current
        ? {
          ...current,
          courtName: binding.courtName,
          courtCaseNumber: binding.courtCaseNumber,
          judicialUid: binding.judicialUid,
          courtUrl: binding.courtUrl,
        }
        : current);
      updateCourtSearchResults([]);
      setLastCourtSyncResult(null);
      setCourtSyncUnconfirmedAfter(null);
      if (binding.syncedFromExternalSource) setReviewAfterSync(true);
      setNotice(binding.message || 'Судебная карточка привязана к делу.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось привязать судебную карточку.');
    } finally {
      if (courtPrompt.current === controller) courtPrompt.current = null;
      controller.abort(); if (captureScreen()) setBindingCourtSyncSource(false);
      operation.finish();
    }
  };

  const detachCourtLink = async (target: CourtLinkTarget) => {
    if (!caseItem || caseItem.id !== caseId || !courtDetachReady.current) return;
    const operation = beginCourtCommand('court:detach-source');
    if (!operation) return;
    const controller = new AbortController();
    courtPrompt.current = controller;
    const isCurrent = () => operation.isCurrent() && !controller.signal.aborted
      && caseReadConfirmed.current && courtDetachReady.current && currentCase.current === caseItem
      && currentCourtRows.current.courtInstances === courtInstances;
    const instanceId = target.instance?.id ?? null;
    const scope = target.instance
      ? `Ссылка исчезнет из инстанции «${target.instance.instanceLabel}»${target.includesCase ? ' и из карточки дела' : ''}. `
      : 'Ссылка исчезнет только из карточки дела. Ссылки инстанций сохранятся. ';
    try {
      const approved = await awaitOwnedUiResult(() => confirm({
        signal: controller.signal,
        title: 'Открепить ссылку суда?',
        description: `${scope}${target.includesCase
          ? 'Мониторинг дела отключится. Новая привязка сама его не включит.'
          : 'Ссылка дела и настройки мониторинга не изменятся.'} Номер, УИД и история сохранятся. ${target.url}`,
        confirmLabel: 'Открепить',
        cancelLabel: 'Отмена',
        variant: 'danger',
      }), isCurrent);
      if (!approved) return;
      setError(null);
      setNotice(null);
      const result = await awaitOwnedUiResult(() => apiService.detachCaseCourtSyncCase(caseId, {
        expectedCaseUrl: caseItem.courtUrl?.trim() ?? '',
        instanceId,
        instanceType: target.instance?.instance ?? null,
        expectedInstanceUrl: target.instance ? target.url : null,
      }), isCurrent);
      if (!result || result.caseId !== caseId || result.instanceId !== instanceId
        || result.caseDetached !== target.includesCase || result.instanceDetached !== Boolean(target.instance)
        || typeof result.monitoringEnabled !== 'boolean' || (target.includesCase && result.monitoringEnabled)) {
        throw new Error('Не удалось подтвердить открепление ссылки. Обновите карточку дела.');
      }

      // Only update the confirmed links. A full reload would discard unrelated drafts.
      const nextRows = courtInstances.map(row => {
        const virtualMirror = result.caseDetached && row.id === 0 && row.courtUrl?.trim() === target.url;
        return row.clientCaseId === caseId && (row === target.instance || virtualMirror)
          ? { ...row, courtUrl: null } : row;
      });
      const nextCase = {
        ...caseItem,
        courtUrl: result.caseDetached ? null : caseItem.courtUrl,
        courtSyncMonitoringEnabled: result.monitoringEnabled,
        hasStoredCourtInstanceBinding: hasStoredCourtInstanceBinding(nextRows, caseId),
      };
      courtDetachReady.current = false;
      pendingCourtSearch.current = null;
      updateCourtSearchResults([]);
      currentCourtRows.current.courtInstances = nextRows;
      setCourtInstances(nextRows);
      setCourtInstanceDraft(buildCourtInstanceDraft(nextRows.find(row => row.instance === activeCourtInstance)));
      currentCase.current = nextCase;
      setCaseItem(nextCase);
      setLastCourtSyncResult(null);
      setCourtSyncUnconfirmedAfter(null);
      setCourtSyncLogRevision(value => value + 1);
      setNotice(result.caseDetached ? 'Ссылка откреплена. Мониторинг дела отключён.' : 'Ссылка инстанции откреплена.');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось открепить ссылку суда.');
      }
    } finally {
      if (courtPrompt.current === controller) courtPrompt.current = null;
      controller.abort();
      operation.finish();
    }
  };

  const saveCourtInstance = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent() || !courtSelectionReady
      || currentCourtRows.current.courtInstances !== courtInstances) return;

    const operation = beginCourtCommand('court:instance'); if (!operation) return;
    setSavingCourtInstance(true);
    setError(null);
    setNotice(null);
    try {
      const item = await awaitOwnedUiResult(() => apiService.updateCaseCourtInstance(caseItem.id, activeCourtInstance, {
        expectedInstanceId: savedCourtInstance?.id ?? 0,
        expectedCourtUrl: savedCourtInstance?.courtUrl?.trim() ?? '',
        courtId: courtInstanceDraft.courtId ? Number(courtInstanceDraft.courtId) : null,
        courtName: courtInstanceDraft.courtName.trim(),
        courtCaseNumber: courtInstanceDraft.courtCaseNumber.trim(),
        judicialUid: courtInstanceDraft.judicialUid.trim(),
        courtUrl: courtInstanceDraft.courtUrl.trim(),
        judgeName: courtInstanceDraft.judgeName.trim(),
        courtroom: courtInstanceDraft.courtroom.trim(),
        secretaryName: courtInstanceDraft.secretaryName.trim(),
        notes: courtInstanceDraft.notes.trim(),
      }), operation.isCurrent);
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || item.clientCaseId !== caseId || item.instance !== activeCourtInstance)
        throw new Error('Не удалось подтвердить данные текущего дела.');
      setCourtInstances((current) => {
        const exists = current.some((entry) => entry.instance === item.instance);
        return exists ? current.map((entry) => entry.instance === item.instance ? item : entry) : [...current, item];
      });
      setNotice(`Инстанция «${item.instanceLabel}» сохранена.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось сохранить судебную инстанцию.');
      }
    } finally {
      if (captureScreen()) setSavingCourtInstance(false);
      operation.finish();
    }
  };

  const saveCourtComplaint = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!courtComplaintDraft.title.trim()) {
      setError('Укажите название жалобы.');
      return;
    }
    if (courtComplaintDraft.complaintType === 'appealComplaint'
      && courtComplaintDraft.targetInstance === 'appeal'
      && courtComplaintDraft.filedBy !== 'unknown'
      && ['filed', 'accepted'].includes(courtComplaintDraft.status)
      && !courtComplaintDraft.filedAt) {
      setError('Укажите дату подачи апелляционной жалобы, чтобы рассчитать срок задачи.');
      return;
    }

    if (editingCourtComplaint && !currentCourtRows.current.courtInstances.find(row => row.instance === activeCourtInstance)?.complaints.includes(editingCourtComplaint)) return;
    const operation = beginCourtCommand('court:complaint'); if (!operation) return;
    setSavingCourtComplaint(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        complaintType: courtComplaintDraft.complaintType,
        title: courtComplaintDraft.title.trim(),
        targetInstance: courtComplaintDraft.targetInstance,
        filedAt: courtComplaintDraft.filedAt || null,
        filedBy: courtComplaintDraft.filedBy,
        status: courtComplaintDraft.status,
        clientCaseDocumentId: courtComplaintDraft.clientCaseDocumentId ? Number(courtComplaintDraft.clientCaseDocumentId) : null,
        notes: courtComplaintDraft.notes.trim(),
      };
      const item = editingCourtComplaint
        ? await awaitOwnedUiResult(() => apiService.updateCaseCourtComplaint(caseItem.id, activeCourtInstance, editingCourtComplaint.id, payload), operation.isCurrent)
        : await awaitOwnedUiResult(() => apiService.createCaseCourtComplaint(caseItem.id, activeCourtInstance, payload), operation.isCurrent);
      const expectedInstanceId = currentCourtRows.current.courtInstances.find(row => row.instance === activeCourtInstance)?.id;
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || item.clientCaseId !== caseId
        || (expectedInstanceId && item.courtInstanceId !== expectedInstanceId) || (editingCourtComplaint && item.id !== editingCourtComplaint.id))
        throw new Error('Не удалось подтвердить данные текущего дела.');
      setCourtInstances((current) => current.map((entry) => entry.instance === activeCourtInstance
        ? {
          ...entry,
          complaints: editingCourtComplaint
            ? entry.complaints.map((complaint) => complaint.id === item.id ? item : complaint)
            : [item, ...entry.complaints],
        }
        : entry));
      setCourtComplaintDraft(buildCourtComplaintDraft(activeCourtInstance));
      setEditingCourtComplaint(null);
      setNotice(editingCourtComplaint ? 'Жалоба обновлена.' : 'Жалоба добавлена.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось сохранить жалобу.');
      }
    } finally {
      if (captureScreen()) setSavingCourtComplaint(false);
      operation.finish();
    }
  };

  const startEditCourtComplaint = (complaint: ClientCaseCourtComplaint) => {
    if (!canEdit || !courtContextIsCurrent() || childCaseOwner.busy || !currentCourtRows.current.courtInstances.find(row => row.instance === activeCourtInstance)?.complaints.includes(complaint)) return;
    courtDetachReady.current = false;
    setEditingCourtComplaint(complaint);
    setCourtComplaintDraft(buildCourtComplaintDraft(activeCourtInstance, complaint));
  };

  const archiveCourtComplaint = async (complaint: ClientCaseCourtComplaint) => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;

    if (!currentCourtRows.current.courtInstances.find(row => row.instance === activeCourtInstance)?.complaints.includes(complaint) || complaint.clientCaseId !== caseId) return;
    const operation = beginCourtCommand('court:archive-complaint'); if (!operation) return;
    setArchivingCourtComplaintId(complaint.id);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.archiveCaseCourtComplaint(caseItem.id, activeCourtInstance, complaint.id), operation.isCurrent);
      setCourtInstances((current) => current.map((entry) => entry.instance === activeCourtInstance
        ? { ...entry, complaints: entry.complaints.filter((item) => item.id !== complaint.id) }
        : entry));
      if (editingCourtComplaint?.id === complaint.id) {
        setEditingCourtComplaint(null);
        setCourtComplaintDraft(buildCourtComplaintDraft(activeCourtInstance));
      }
      setNotice('Жалоба архивирована.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось архивировать жалобу.');
      }
    } finally {
      if (captureScreen()) setArchivingCourtComplaintId(null);
      operation.finish();
    }
  };

  const changeCourtEventDraft = (change: Partial<CourtEventDraft>) => {
    if (!canEdit || !courtContextIsCurrent() || childCaseOwner.busy || !caseReadConfirmed.current) return;
    setCourtEventDrafts(current => ({
      ...current,
      [activeCourtInstance]: { ...(current[activeCourtInstance] ?? EMPTY_COURT_EVENT_DRAFT), ...change },
    }));
  };

  const addCourtEvent = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!courtSelectionReady || courtInstances.filter(row => row.instance === activeCourtInstance).length > 1) {
      setError('Не удалось подтвердить судебную инстанцию. Обновите карточку дела.');
      return;
    }
    const scheduledAt = fromDateTimeInput(courtEventDraft.scheduledAt);
    if (!scheduledAt) {
      setError('Укажите дату судебного события.');
      return;
    }
    const selectedCourt = courtDirectory.find(court => String(court.id) === courtEventDraft.courtId
      && isCourtForInstance(court, activeCourtInstance));
    if (courtEventDraft.courtId && (courtDirectoryLoading || !selectedCourt)) {
      setError('Выберите суд текущей инстанции заново или укажите «Из карточки».');
      return;
    }

    const operation = beginCourtCommand('court:event'); if (!operation) return;
    setError(null);
    setNotice(null);
    try {
      const sameCourt = !selectedCourt || selectedCourt.id === savedCourtInstance?.courtId;
      const instance = sameCourt ? savedCourtInstance : undefined;
      const caseSource = caseSourceMatchesCourtInstance(caseItem, instance)
        && !courtInstances.some(row => row.instance !== activeCourtInstance && caseSourceMatchesCourtInstance(caseItem, row))
        ? caseItem : undefined;
      const item = await awaitOwnedUiResult(() => apiService.createCaseCourtEvent(caseItem.id, {
        eventType: courtEventDraft.type,
        title: courtEventDraft.title.trim() || undefined,
        scheduledAt,
        allDay: courtEventDraft.type !== 'hearing',
        courtId: selectedCourt?.id,
        courtInstance: activeCourtInstance,
        courtName: selectedCourt?.name || instance?.courtName || caseSource?.courtName || undefined,
        courtCaseNumber: instance?.courtCaseNumber || caseSource?.courtCaseNumber || undefined,
        courtroom: instance?.courtroom || caseSource?.courtroom || undefined,
        movementStatus: courtEventDraft.status,
        resultSummary: courtEventDraft.result.trim() || undefined,
        clientCaseDocumentId: courtEventDraft.documentId ? Number(courtEventDraft.documentId) : undefined,
      }), operation.isCurrent);
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || item.clientCaseId !== caseId)
        throw new Error('Не удалось подтвердить данные текущего дела.');
      if (item.courtInstance !== activeCourtInstance || (selectedCourt && item.courtId !== selectedCourt.id))
        throw new Error('Не удалось подтвердить событие текущей инстанции. Проверьте список событий перед повтором.');
      setCourtEvents((current) => [...current, item].sort((left, right) => Date.parse(left.scheduledAt) - Date.parse(right.scheduledAt)));
      setCourtEventDrafts(current => ({ ...current, [activeCourtInstance]: EMPTY_COURT_EVENT_DRAFT }));
      setNotice('Судебное событие добавлено.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось добавить судебное событие.');
      }
    } finally {
      operation.finish();
    }
  };

  const recordHearingOutcome = async (courtEventId: number, outcome: 'postponed' | 'considered' | 'interim', note: string): Promise<boolean> => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return false;
    if (!currentCourtRows.current.courtEvents.some(row => row.id === courtEventId && row.clientCaseId === caseId && row.canRecordHearingOutcome)) return false;
    const operation = beginCourtCommand('court:hearing-outcome'); if (!operation) return false;
    setError(null);
    setNotice(null);
    try {
      const updated = await awaitOwnedUiResult(() => apiService.recordCaseHearingOutcome(caseItem.id, courtEventId, { outcome, note: note.trim() }), operation.isCurrent);
      if (!updated || !Number.isSafeInteger(updated.id) || updated.id <= 0 || updated.clientCaseId !== caseId || updated.id !== courtEventId)
        throw new Error('Не удалось подтвердить данные текущего дела.');
      setCourtEvents((current) => current.map((item) => item.id === updated.id ? updated : item));
      setNotice('Итог заседания сохранён. Открытая задача подготовки обновлена.');
      setReloadToken((value) => value + 1);
      return true;
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось сохранить итог заседания.');
      return false;
    } finally { operation.finish(); }
  };

  const addCourtParty = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!courtPartyNameDraft.trim()) {
      setError('Укажите сторону процесса.');
      return;
    }

    const operation = beginCourtCommand('court:party'); if (!operation) return;
    setSavingCourtParty(true);
    setError(null);
    setNotice(null);
    try {
      const item = await awaitOwnedUiResult(() => apiService.createCaseCourtParty(caseItem.id, {
        displayName: courtPartyNameDraft.trim(),
        side: courtPartySideDraft,
        processRole: courtPartyRoleDraft.trim() || undefined,
        representativeName: courtPartyRepresentativeDraft.trim() || undefined,
        notes: courtPartyNotesDraft.trim() || undefined,
      }), operation.isCurrent);
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || item.clientCaseId !== caseId)
        throw new Error('Не удалось подтвердить данные текущего дела.');
      setCourtParties((current) => [...current, item].sort((left, right) => left.displayName.localeCompare(right.displayName, 'ru')));
      setCourtPartyNameDraft('');
      setCourtPartyRoleDraft('');
      setCourtPartyRepresentativeDraft('');
      setCourtPartyNotesDraft('');
      setNotice('Сторона процесса добавлена.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось добавить сторону процесса.');
      }
    } finally {
      if (captureScreen()) setSavingCourtParty(false);
      operation.finish();
    }
  };

  const archiveCourtParty = async (party: ClientCaseCourtParty) => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!currentCourtRows.current.courtParties.includes(party) || party.clientCaseId !== caseId) return;
    const operation = beginCourtCommand('court:archive-party'); if (!operation) return;
    setArchivingCourtPartyId(party.id);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.archiveCaseCourtParty(caseItem.id, party.id), operation.isCurrent);
      setCourtParties((current) => current.filter((item) => item.id !== party.id));
      setNotice('Сторона процесса архивирована.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось архивировать сторону процесса.');
      }
    } finally {
      if (captureScreen()) setArchivingCourtPartyId(null);
      operation.finish();
    }
  };

  const addProceduralDeadline = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!deadlineDueAtDraft) {
      setError('Укажите дату процессуального срока.');
      return;
    }

    const operation = beginCourtCommand('court:deadline'); if (!operation) return;
    setSavingProceduralDeadline(true);
    setError(null);
    setNotice(null);
    try {
      const item = await awaitOwnedUiResult(() => apiService.createCaseProceduralDeadline(caseItem.id, {
        deadlineType: deadlineTypeDraft,
        title: deadlineTitleDraft.trim() || undefined,
        dueAt: deadlineDueAtDraft,
        allDay: true,
        status: 'active',
        warningDaysBefore: Number(deadlineWarningDaysDraft) || 7,
        clientCaseDocumentId: deadlineDocumentIdDraft ? Number(deadlineDocumentIdDraft) : undefined,
        sourceType: deadlineCourtEventIdDraft ? 'court-event' : undefined,
        sourceId: deadlineCourtEventIdDraft ? Number(deadlineCourtEventIdDraft) : undefined,
        notes: deadlineNotesDraft.trim() || undefined,
      }), operation.isCurrent);
      if (!item || !Number.isSafeInteger(item.id) || item.id <= 0 || item.clientCaseId !== caseId)
        throw new Error('Не удалось подтвердить данные текущего дела.');
      setProceduralDeadlines((current) => [...current, item].sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt)));
      setDeadlineTitleDraft('');
      setDeadlineDueAtDraft('');
      setDeadlineDocumentIdDraft('');
      setDeadlineCourtEventIdDraft('');
      setDeadlineNotesDraft('');
      setDeadlineCalculationPreview(null);
      setNotice('Процессуальный срок добавлен.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось добавить процессуальный срок.');
      }
    } finally {
      if (captureScreen()) setSavingProceduralDeadline(false);
      operation.finish();
    }
  };

  const calculateProceduralDeadline = async () => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    const startAt = caseItem.courtDecisionAt || caseItem.claimFiledAt || caseItem.nextHearingAt || new Date().toISOString();
    const preset = deadlineTypeDraft === 'appeal'
      ? { rule: 'calendarMonths', monthsToAdd: 1, daysToAdd: 0 }
      : deadlineTypeDraft === 'cassation'
        ? { rule: 'calendarMonths', monthsToAdd: 3, daysToAdd: 0 }
        : { rule: 'workingDays', monthsToAdd: 0, daysToAdd: 5 };

    const operation = beginCourtCommand('court:calculate-deadline'); if (!operation) return;
    setCalculatingProceduralDeadline(true);
    setError(null);
    try {
      const result = await awaitOwnedUiResult(() => apiService.calculateCaseProceduralDeadline({
        startAt,
        rule: preset.rule,
        monthsToAdd: preset.monthsToAdd,
        daysToAdd: preset.daysToAdd,
        rollForwardToWorkingDay: true,
      }), operation.isCurrent);
      if (result.deadlineAt) {
        setDeadlineDueAtDraft(result.deadlineAt.slice(0, 10));
        setDeadlineCalculationPreview(result);
        setNotice('Дата процессуального срока рассчитана.');
      }
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) {
        reportCaseError(err, 'Не удалось рассчитать процессуальный срок.');
      }
    } finally {
      if (captureScreen()) setCalculatingProceduralDeadline(false);
      operation.finish();
    }
  };

  const closeProceduralDeadline = async (deadline: ClientCaseProceduralDeadline) => {
    if (!caseItem || !canEdit || !courtContextIsCurrent()) return;
    if (!currentCourtRows.current.proceduralDeadlines.includes(deadline) || deadline.clientCaseId !== caseId || !isActiveProceduralDeadline(deadline)) return;
    const operation = beginCourtCommand('court:close-deadline'); if (!operation) return;
    const controller = new AbortController(); courtPrompt.current = controller;
    setClosingProceduralDeadlineId(deadline.id);
    setError(null);
    setNotice(null);
    try {
      const reason = await awaitOwnedUiResult(() => prompt({
        signal: controller.signal,
        title: 'Закрыть процессуальный срок',
        label: 'Причина закрытия',
        defaultValue: deadline.closeReason || '',
        multiline: true,
        confirmLabel: 'Закрыть',
        cancelLabel: 'Отмена',
      }), operation.isCurrent);
      if (reason === null) return;
      const updated = await awaitOwnedUiResult(() => apiService.closeCaseProceduralDeadline(caseItem.id, deadline.id, reason.trim() || undefined), operation.isCurrent);
      if (!updated || updated.clientCaseId !== caseId || updated.id !== deadline.id)
        throw new Error('Не удалось подтвердить срок текущего дела.');
      setProceduralDeadlines((current) => current.map((item) => item.id === updated.id ? updated : item));
      setNotice('Процессуальный срок закрыт.');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) reportCaseError(err, 'Не удалось закрыть процессуальный срок.');
    } finally {
      if (courtPrompt.current === controller) courtPrompt.current = null;
      controller.abort(); if (captureScreen()) setClosingProceduralDeadlineId(null);
      operation.finish();
    }
  };

  const addParticipant = async () => {
    if (!caseItem || !canEdit || !captureScreen() || participantsLoading || participantsLoadError || participantDirectoryLoading || participantDirectoryError || !captureParticipantDirectory()) return;
    const sourceId = Number(participantSourceId);
    if (!Number.isSafeInteger(sourceId) || sourceId <= 0
      || !participantOptions.some(option => option.sourceId === sourceId && option.sourceType === participantSourceType)) {
      setError('Выберите участника дела из текущего справочника.');
      return;
    }
    const operation = childCaseOwner.begin('participant:add');
    if (!operation) return;
    setAddingParticipant(true);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.addCaseRelatedParty(caseItem.id, {
        sourceType: participantSourceType,
        sourceId,
        role: participantRole.trim() || undefined,
        notes: participantNotes.trim() || undefined,
      }), operation.isCurrent);
      setParticipantSourceId('');
      setParticipantRole('');
      setParticipantNotes('');
      setActiveTab('participants');
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось добавить участника дела.'));
    } finally {
      if (operation.isCurrent()) setAddingParticipant(false);
      operation.finish();
    }
  };

  const deleteParticipant = async (party: ClientCaseRelatedParty) => {
    if (!caseItem || !canEdit || party.clientCaseId !== caseItem.id || party.isArchived || participantsLoading || participantsLoadError) return;
    const operation = childCaseOwner.begin('participant:delete');
    if (!operation) return;
    const controller = new AbortController();
    participantDeletePrompt.current = controller;
    setDeletingParticipantId(party.id);
    setError(null);
    setNotice(null);
    try {
      const approved = await awaitOwnedUiResult(() => confirm({
        title: 'Удалить участника из дела?',
        description: `Связь с участником «${party.displayName}» будет удалена из карточки дела.`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
        signal: controller.signal,
      }), operation.isCurrent);
      if (!approved) return;
      await awaitOwnedUiResult(() => apiService.deleteCaseRelatedParty(caseItem.id, party.id), operation.isCurrent);
      setNotice(`Связь с участником «${party.displayName}» удалена.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось удалить связь с участником дела.'));
    } finally {
      if (participantDeletePrompt.current === controller) participantDeletePrompt.current = null;
      controller.abort();
      if (operation.isCurrent()) setDeletingParticipantId(null);
      operation.finish();
    }
  };

  const restoreParticipant = async (party: ClientCaseRelatedParty) => {
    if (!caseItem || !canEdit || !captureScreen() || party.clientCaseId !== caseItem.id || !party.isArchived || participantsLoading || participantsLoadError) return;
    const sourceId = getRelatedPartySourceId(party);
    const linkedSourceId = getRelatedPartySourceId({ ...party, sourceId: null });
    if (!Number.isSafeInteger(sourceId) || !sourceId || sourceId <= 0 || (linkedSourceId != null && sourceId !== linkedSourceId)) {
      setError('Не удалось однозначно определить участника. Обновите карточку дела.');
      return;
    }
    const operation = childCaseOwner.begin('participant:restore');
    if (!operation) return;
    setRestoringParticipantId(party.id);
    setError(null);
    setNotice(null);
    try {
      await awaitOwnedUiResult(() => apiService.addCaseRelatedParty(caseItem.id, {
        sourceType: party.sourceType as ParticipantSourceType,
        sourceId,
        role: party.role?.trim() || undefined,
        notes: party.notes?.trim() || undefined,
      }), operation.isCurrent);
      setNotice(`Связь с участником «${party.displayName}» восстановлена.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось восстановить связь с участником дела.'));
    } finally {
      if (operation.isCurrent()) setRestoringParticipantId(null);
      operation.finish();
    }
  };

  const refreshPublishedDocuments = async (signal: AbortSignal, owner: DocumentDeliveryRead | null) => {
    if (!owner) throw new StaleUiOperationError();
    const sequence = documentListReadSequence.current;
    const current = () => !signal.aborted && owner.isCurrent() && sequence === documentListReadSequence.current;
    try {
      const items = await awaitOwnedUiResult(() => apiService.getCaseDocuments(caseId, signal), current);
      if (!Array.isArray(items) || !items.every(item => item && item.clientCaseId === caseId && Number.isSafeInteger(item.id) && item.id > 0))
        throw new Error('Не удалось подтвердить документы текущего дела.');
      documentListReadSequence.current++;
      setDocuments(items);
      setDocumentsLoadError(false);
      setDocumentsLoading(false);
    } catch (error) {
      if (current() && isCaseDocumentAccessDenied(error)) {
        documentListReadSequence.current++;
        documentContentRead.current?.abort(new StaleUiOperationError());
        setDocumentPreview(null);
        setDocuments([]);
        setDocumentsLoadError(true);
        setDocumentsLoading(false);
      }
      throw error;
    }
  };

  const applyLoadedWorkOrder = (loadedWorkOrder: ClientCaseWorkOrder | null) => {
    setWorkOrder(loadedWorkOrder);
    setWorkOrderDraft(buildWorkOrderHeaderDraft(loadedWorkOrder?.id ? loadedWorkOrder : null));
    setWorkOrderItemDrafts(Object.fromEntries(
      (loadedWorkOrder?.items ?? []).map((item) => [item.id, buildWorkOrderItemDraft(item)]),
    ));
  };

  const saveWorkOrderHeader = async () => {
    if (!caseItem || !captureScreen() || workOrderLoading || workOrderReadError) return;

    setSavingWorkOrder(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        title: workOrderDraft.title.trim() || undefined,
        status: workOrderDraft.status,
        currency: workOrderDraft.currency.trim() || 'RUB',
        notes: workOrderDraft.notes.trim() || undefined,
      };
      const savedWorkOrder = workOrder?.id
        ? await apiService.updateCaseWorkOrder(caseItem.id, payload)
        : await apiService.createCaseWorkOrder(caseItem.id, payload);
      applyLoadedWorkOrder(savedWorkOrder);
      setNotice(workOrder?.id ? 'Заказ-наряд обновлен.' : 'Заказ-наряд создан.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить заказ-наряд.');
    } finally {
      setSavingWorkOrder(false);
    }
  };

  const deleteWorkOrder = async () => {
    if (!caseItem || !workOrder?.id) return;
    const approved = await confirm({
      title: 'Удалить заказ-наряд?',
      description: 'Заказ-наряд по делу будет удален.',
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved) return;

    setDeletingWorkOrder(true);
    setError(null);
    setNotice(null);
    try {
      await apiService.deleteCaseWorkOrder(caseItem.id);
      applyLoadedWorkOrder(null);
      setNewWorkOrderItemDraft(buildWorkOrderItemDraft(null));
      setNotice('Заказ-наряд удален.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить заказ-наряд.');
    } finally {
      setDeletingWorkOrder(false);
    }
  };

  const addWorkOrderItem = async () => {
    if (!caseItem || !workOrder?.id) return;
    const payload = buildWorkOrderItemPayload(newWorkOrderItemDraft);
    if (!payload.serviceName) {
      setError('Введите название услуги.');
      return;
    }

    setSavingWorkOrderItem(true);
    setError(null);
    setNotice(null);
    try {
      const savedWorkOrder = await apiService.addCaseWorkOrderItem(caseItem.id, payload);
      applyLoadedWorkOrder(savedWorkOrder);
      setNewWorkOrderItemDraft(buildWorkOrderItemDraft(null));
      setNotice('Услуга добавлена в заказ-наряд.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось добавить услугу в заказ-наряд.');
    } finally {
      setSavingWorkOrderItem(false);
    }
  };

  const updateWorkOrderItem = async (item: ClientCaseWorkOrderItem) => {
    if (!caseItem || !workOrder?.id) return;
    const draft = workOrderItemDrafts[item.id] ?? buildWorkOrderItemDraft(item);
    const payload = buildWorkOrderItemPayload(draft);
    if (!payload.serviceName) {
      setError('Введите название услуги.');
      return;
    }

    setSavingWorkOrderItem(true);
    setError(null);
    setNotice(null);
    try {
      const savedWorkOrder = await apiService.updateCaseWorkOrderItem(caseItem.id, item.id, payload);
      applyLoadedWorkOrder(savedWorkOrder);
      setNotice('Услуга в заказ-наряде обновлена.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обновить услугу в заказ-наряде.');
    } finally {
      setSavingWorkOrderItem(false);
    }
  };

  const deleteWorkOrderItem = async (item: ClientCaseWorkOrderItem) => {
    if (!caseItem || !workOrder?.id) return;
    const approved = await confirm({
      title: 'Удалить услугу?',
      description: `Услуга «${item.serviceName}» будет удалена из заказ-наряда.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!approved) return;

    setDeletingWorkOrderItemId(item.id);
    setError(null);
    setNotice(null);
    try {
      const savedWorkOrder = await apiService.deleteCaseWorkOrderItem(caseItem.id, item.id);
      applyLoadedWorkOrder(savedWorkOrder);
      setNotice('Услуга удалена из заказ-наряда.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить услугу из заказ-наряда.');
    } finally {
      setDeletingWorkOrderItemId(null);
    }
  };

  const createFinancialDocumentFromWorkOrder = async (kind: 'invoice' | 'act' | 'contract') => {
    if (!caseItem || workOrder?.clientCaseId !== caseItem.id || !workOrder.id || !canUseFinance) return;
    const operation = childCaseOwner.begin(`work-order:${kind}`);
    if (!operation) return;

    const actions = {
      invoice: { method: 'createCaseWorkOrderInvoice', name: 'Счет', failure: 'Не удалось создать счет на основе заказ-наряда.' },
      act: { method: 'createCaseWorkOrderAct', name: 'Акт', failure: 'Не удалось создать акт на основе заказ-наряда.' },
      contract: { method: 'createCaseWorkOrderContract', name: 'Договор', failure: 'Не удалось создать договор на основе заказ-наряда.' },
    } as const;
    const { method, name, failure } = actions[kind];

    const controller = new AbortController();
    documentGenerationRequest.current = controller;
    setError(null);
    setNotice(null);
    try {
      const result = await awaitOwnedUiResult(() => awaitAbortableRequest(controller,
        async (signal) => apiService[method](caseItem.id, undefined, signal), 30_000,
        'Создание финансового документа не подтвердилось. Проверьте состояние во вкладке «Документы».',
      ), operation.isCurrent);
      applyLoadedWorkOrder(result.workOrder);
      setNotice(`${name} №${result.number} создан на сумму ${formatMoney(result.amount ?? 0)}.`);
      setReloadToken((value) => value + 1);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError) && !(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : failure);
      }
    } finally {
      if (documentGenerationRequest.current === controller) documentGenerationRequest.current = null;
      if (operation.isCurrent()) setUploadRevision((value) => value + 1);
      operation.finish();
    }
  };

  const printWorkOrder = async () => {
    const screen = captureScreen();
    if (!screen || !caseReadConfirmed.current || !caseItem
      || caseItem.id !== caseId || workOrder?.clientCaseId !== caseId || !workOrder.id) return;
    const operation = workOrderPrintOwner.begin('work-order:print');
    if (!operation) return;
    const controller = new AbortController();
    const isCurrent = () => operation.isCurrent() && screen.isCurrent() && caseReadConfirmed.current;
    let closeCheck: number | undefined;
    setError(null);
    setNotice(null);
    try {
      const tab = window.open('', '_blank');
      pendingWorkOrderPrint.current = { controller, tab };
      if (tab) {
        tab.opener = null;
        tab.document.title = 'Подготовка заказ-наряда к печати';
        tab.document.body.textContent = 'Подготавливаем заказ-наряд к печати…';
        closeCheck = window.setInterval(() => {
          if (tab.closed) controller.abort();
        }, 500);
      }
      const html = await awaitAbortableRequest(controller,
        signal => apiService.getCaseWorkOrderPrintHtml(caseId, signal), 60_000,
        'Заказ-наряд не успел подготовиться к печати. Нажмите «Печать» ещё раз.',
      );
      if (!isCurrent() || tab?.closed) return;
      if (typeof html !== 'string' || !html.trim()) throw new Error('Сервер не вернул печатную форму заказ-наряда.');
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (tab) {
        tab.location.replace(url);
      } else {
        const link = window.document.createElement('a');
        link.href = url;
        link.download = `case-${caseId}-work-order.html`;
        window.document.body.appendChild(link);
        link.click();
        link.remove();
      }
      pendingWorkOrderPrint.current = null;
      setNotice('Печатная форма заказ-наряда подготовлена.');
    } catch (err) {
      if (isCurrent() && !(err instanceof DOMException && err.name === 'AbortError')) {
        setError(extractDisplayErrorMessage(err, 'Не удалось подготовить печатную форму заказ-наряда.'));
      }
    } finally {
      window.clearInterval(closeCheck);
      const pending = pendingWorkOrderPrint.current;
      if (pending?.controller === controller) {
        pendingWorkOrderPrint.current = null;
        if (pending.tab && !pending.tab.closed) pending.tab.close();
      }
      operation.finish();
    }
  };

  const generateWorkOrderDocument = async () => {
    if (!caseItem || workOrder?.clientCaseId !== caseItem.id || !workOrder.id || !canEdit) return;
    const operation = childCaseOwner.begin('work-order:generate');
    if (!operation) return;

    const controller = new AbortController();
    documentGenerationRequest.current = controller;
    setError(null);
    setNotice(null);
    try {
      const document = await awaitOwnedUiResult(() => awaitAbortableRequest(controller,
        (signal) => apiService.generateCaseWorkOrderDocument(caseItem.id, signal), 30_000,
        'Подготовка заказ-наряда не подтвердилась. Проверьте состояние во вкладке «Документы».',
      ), operation.isCurrent);
      setReloadToken((value) => value + 1);
      setNotice(`Заказ-наряд сохранен в документы дела: ${document.originalFileName}.`);
      setActiveTab('documents');
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError) && !(err instanceof DOMException && err.name === 'AbortError')) {
        setError(extractDisplayErrorMessage(err, 'Не удалось сохранить заказ-наряд в документы дела.'));
      }
    } finally {
      if (documentGenerationRequest.current === controller) documentGenerationRequest.current = null;
      if (operation.isCurrent()) setUploadRevision((value) => value + 1);
      operation.finish();
    }
  };

  const runWorkOrderApprovalAction = async (action: 'submit' | 'approve' | 'revision') => {
    if (!caseItem || !workOrder?.id) return;

    setWorkOrderApprovalAction(action);
    setError(null);
    setNotice(null);
    try {
      const payload = { comment: workOrderApprovalComment.trim() || undefined };
      const savedWorkOrder = action === 'submit'
        ? await apiService.submitCaseWorkOrderApproval(caseItem.id, payload)
        : action === 'approve'
          ? await apiService.approveCaseWorkOrder(caseItem.id, payload)
          : await apiService.requestCaseWorkOrderRevision(caseItem.id, payload);
      applyLoadedWorkOrder(savedWorkOrder);
      setWorkOrderApprovalComment('');
      setNotice(action === 'submit'
        ? 'Заказ-наряд отправлен на согласование.'
        : action === 'approve'
          ? 'Заказ-наряд согласован.'
          : 'Заказ-наряд возвращен на доработку.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить действие по согласованию заказ-наряда.');
    } finally {
      setWorkOrderApprovalAction(null);
    }
  };

  const sendExternalWorkOrderApproval = async (request: ExternalWorkOrderApprovalInput,
    preview: WorkOrderApprovalPreview, signal: AbortSignal) => {
    const owner = captureScreen();
    if (!caseItem || !canEdit || !owner || signal.aborted || !externalApprovalAvailable || !externalApprovalReady
      || externalApprovalSaving || unconfirmedApprovalRevocation || workOrder?.clientCaseId !== caseItem.id
      || workOrder.status === 'invoice_created') return false;
    const sequence = externalApprovalReadSequence.current;
    const current = () => !signal.aborted && owner.isCurrent() && sequence === externalApprovalReadSequence.current;

    const confirmed = await confirm({
      signal,
      title: `Отправить версию ${preview.snapshot.version}?`,
      description: `Получатель: ${preview.recipientName} (${preview.recipientEmail}). Ссылка и код подтверждения придут по email${request.deliveryChannel === 'email_and_max' ? ', ссылка также придёт в MAX' : ''}.${externalApprovalStatus ? ' Предыдущая активная ссылка будет отозвана.' : ''}`,
      confirmLabel: 'Отправить',
    });
    if (!confirmed || !current()) return false;

    setExternalApprovalSaving(true);
    setError(null);
    setNotice(null);
    const refreshStatus = () => {
      // After an uncertain or outdated response, only re-read the latest version.
      ++externalApprovalReadSequence.current;
      setExternalApprovalReady(false);
      setExternalApprovalReadAttempt(value => value + 1);
    };
    try {
      const status = await apiService.createExternalWorkOrderApproval(caseItem.id, {
        ...request,
        expectedPreviewKey: preview.previewKey,
      });
      if (!owner.isCurrent()) return true;
      if (!current() || !matchesSentApproval(request, preview, status) || status.publicId === externalApprovalStatus?.publicId) {
        if (current()) setError('Отправка не подтверждена. Проверьте актуальную версию и получателя в истории согласования.');
        refreshStatus();
        return true;
      }
      setExternalApprovalStatus(status);
      setNotice(`Версия ${status.version} отправлена на ${status.recipientEmail}.`);
      setWorkOrderLoading(true);
      setWorkOrderReadAttempt(value => value + 1);
    } catch (err) {
      if (owner.isCurrent()) {
        if (current()) setError(extractDisplayErrorMessage(err, 'Не удалось отправить заказ-наряд клиенту.'));
        refreshStatus();
      }
    } finally {
      if (owner.isCurrent()) setExternalApprovalSaving(false);
    }
    return true;
  };

  const revokeExternalWorkOrderApproval = async () => {
    const owner = captureScreen();
    const target = unconfirmedApprovalRevocation ?? externalApprovalStatus;
    if (!caseItem || !canEdit || !owner || !target || !externalApprovalAvailable || !externalApprovalReady
      || externalApprovalSaving || revokeApprovalConfirmation.current) return;
    const { publicId, version } = target;
    const controller = new AbortController();
    revokeApprovalConfirmation.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    let checking = Boolean(unconfirmedApprovalRevocation);
    try {
      if (!checking) {
        const confirmed = await confirm({
          signal: controller.signal,
          title: `Отозвать ссылку на версию ${version}?`,
          description: 'Клиент больше не сможет открыть ссылку или принять решение по этой версии.',
          confirmLabel: 'Отозвать',
          variant: 'danger',
        });
        if (!confirmed || !isCurrent()) return;
      }

      setExternalApprovalSaving(true);
      setError(null);
      setNotice(null);
      if (!checking) {
        const command = new AbortController();
        try {
          await awaitAbortableRequest(command,
            signal => apiService.revokeExternalWorkOrderApproval(caseItem.id, publicId, signal),
            15_000, 'Сервер долго не отвечает.', controller.signal);
        } catch (err) {
          if (!isCurrent()) return;
          if (!(command.signal.aborted || err instanceof TypeError
            || err instanceof ApiHttpFailure && (err.status >= 500 || [404, 408, 409].includes(err.status)))) throw err;
          checking = true;
        }
      }
      if (!isCurrent()) return;
      if (checking) {
        setUnconfirmedApprovalRevocation(target);
        const [history, latest] = await awaitAbortableRequest(new AbortController(), signal => Promise.all([
          apiService.getExternalWorkOrderApprovalHistory(caseItem.id, version + 1, signal),
          apiService.getExternalWorkOrderApproval(caseItem.id, { signal }),
        ]), 10_000, 'История согласования долго не отвечает.', controller.signal);
        if (!isCurrent()) return;
        if (!validApprovalPage(history, version + 1) || (latest && !validApprovalStatus(latest))) {
          throw new Error('Не удалось подтвердить историю согласования.');
        }
        const selected = history.items.find(item => item.version === version && item.publicId.toLowerCase() === publicId.toLowerCase());
        if (!selected) throw new Error('Не удалось найти выбранную версию в истории согласования.');
        setExternalApprovalStatus(current => {
          if (current && (!latest || current.version > latest.version) && current.version > version) return current;
          return latest && latest.version > version ? latest : selected;
        });
        setUnconfirmedApprovalRevocation(null);
        if (selected.status === 'revoked') setNotice('Внешняя ссылка отозвана.');
        else setError('История обновлена. Отзыв этой ссылки не подтверждён.');
        return;
      }
      setExternalApprovalStatus(current => current?.publicId === publicId ? { ...current, status: 'revoked' } : current);
      setNotice('Внешняя ссылка отозвана.');
    } catch (err) {
      if (isCurrent()) setError(checking ? 'Не удалось проверить отзыв ссылки. Повторите проверку состояния.'
        : extractDisplayErrorMessage(err, 'Не удалось отозвать внешнюю ссылку.'));
    } finally {
      revokeApprovalConfirmation.current = null;
      if (isCurrent()) setExternalApprovalSaving(false);
      controller.abort();
    }
  };

  const copyCaseLink = async () => {
    if (!caseItem || caseItem.id !== caseId) return;
    const operation = childCaseOwner.begin('header:copy-link'); if (!operation) return;
    const link = `${window.location.origin}/cases/${caseItem.id}`;
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('Буфер обмена недоступен. Скопируйте адрес из строки браузера.');
      await awaitOwnedUiResult(() => navigator.clipboard.writeText(link), operation.isCurrent);
      setCopiedLink(true);
    } catch (err) {
      if (operation.isCurrent() && !(err instanceof StaleUiOperationError)) setError(extractDisplayErrorMessage(err, 'Не удалось скопировать ссылку.'));
    } finally { operation.finish(); }
  };

  const createTaskForCase = async () => {
    if (!caseItem || !canCreateCaseTask) return;

    setCreatingTask(true);
    setError(null);
    try {
      if (!await caseTasks.create(buildCaseTaskPayload(caseItem, caseTimeZoneId))) return;
      setReloadToken((value) => value + 1);
      if (canViewTasks) {
        setActiveTab('tasks');
      }
      setNotice('Задача по делу создана.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать задачу по делу.');
    } finally {
      setCreatingTask(false);
    }
  };

  const createStageTaskForCase = async (template: CaseStageTaskTemplate, stageOverride?: string | null) => {
    if (!caseItem || !canCreateCaseTask) return;
    const sourceCase = stageOverride ? { ...caseItem, stage: stageOverride } : caseItem;

    setCreatingTask(true);
    setError(null);
    try {
      if (!await caseTasks.create(buildCaseTaskPayload(sourceCase, caseTimeZoneId, template))) return;
      setReloadToken((value) => value + 1);
      if (canViewTasks) {
        setActiveTab('tasks');
      }
      setNotice(`Задача по этапу «${template.stageLabel}» создана.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать задачу по этапу дела.');
    } finally {
      setCreatingTask(false);
    }
  };

  const prepareStageDeadlineSuggestion = (suggestion: CaseStageDeadlineSuggestion) => {
    setDeadlineTypeDraft(suggestion.deadlineType);
    setDeadlineTitleDraft(suggestion.title);
    setDeadlineDueAtDraft('');
    setDeadlineDocumentIdDraft('');
    setDeadlineCourtEventIdDraft('');
    setDeadlineNotesDraft(suggestion.description);
    setDeadlineCalculationPreview(null);
    setActiveTab('court');
    setStageTransitionPrompt(null);
    setNotice('Процессуальный срок подготовлен в судебном блоке. Проверьте дату и добавьте срок.');
  };

  const openOwner = () => {
    if (!caseItem) return;
    if (caseItem.clientId) {
      onOpenClient?.(caseItem.clientId, caseItem.id);
      return;
    }

    if (caseItem.legalEntityId) {
      onOpenLegalEntity?.(caseItem.legalEntityId, caseItem.id);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-[1500px] rounded-xl border border-slate-200 bg-white px-4 py-12 text-center text-slate-500 shadow-sm">
          <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Загрузка карточки дела...</span>
        </div>
      </div>
    );
  }

  if (!caseItem) {
    return (
      <div className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 lg:px-8">
        <div role="alert" className="mx-auto max-w-[900px] rounded-xl border border-rose-200 bg-rose-50 p-5 text-rose-700">
          {error ?? 'Дело не найдено.'}
          {notice ? <div className="mt-3 rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-sm text-cyan-800">{notice}</div> : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => setReloadToken((value) => value + 1)} className="rounded-lg border border-rose-200 bg-white px-4 py-2 text-sm font-semibold text-rose-700">
              Повторить загрузку
            </button>
            <button type="button" onClick={() => void requestCaseAccess()} disabled={requestingAccess || pageBusy} className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
              {requestingAccess ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
              Запросить доступ
            </button>
            <button type="button" onClick={requestCaseReload} disabled={pageBusy} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Обновить карточку</button>
            <button type="button" onClick={onBack} className="rounded-lg border border-rose-200 bg-white px-4 py-2 text-sm font-semibold text-rose-700">
              Вернуться к реестру
            </button>
          </div>
        </div>
      </div>
    );
  }

  const canShowCourtSources = activeTab === 'court' && canEdit && courtSelectionReady && caseReadConfirmed.current;
  const courtLinks = canShowCourtSources ? savedCourtLinks(caseItem, savedCourtInstance) : [];
  const courtSourceTabs = canShowCourtSources ? COURT_INSTANCE_TABS.filter(({ value }) => {
    const matches = courtInstances.filter(row => row.instance === value);
    return matches.length === 1 && matches[0].clientCaseId === caseId
      && Number.isSafeInteger(matches[0].id) && matches[0].id > 0 && Boolean(matches[0].courtUrl?.trim());
  }) : [];
  const courtMonitoringPaused = caseItem.courtSyncMonitoringEnabled === false;
  const courtLinkActions = canEdit && (courtLinks.length > 0 || courtSourceTabs.length > 0 || courtMonitoringPaused) ? (
    <section aria-label="Ссылки на судебные источники" className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
      <h3 className="text-sm font-semibold text-slate-900">Ссылки на судебные источники</h3>
      {courtLinks.length > 0 || courtSourceTabs.length > 0 ? (
        <p className="text-slate-600">Здесь можно открепить неверную ссылку на внешний источник. Само дело и его история сохранятся.</p>
      ) : null}
      {courtSourceTabs.length > 0 ? (
        <div role="group" aria-label="Инстанции с сохранёнными ссылками" className="flex flex-wrap gap-2">
          {courtSourceTabs.map(({ value, label }) => (
            <button type="button" key={value} disabled={childCaseOwner.busy || courtDetachDirty}
              aria-label={`Показать ссылку: ${label}`} aria-current={activeCourtInstance === value ? 'true' : undefined}
              className={`rounded-lg border px-3 py-2 font-semibold disabled:opacity-50 ${activeCourtInstance === value ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'}`}
              onClick={() => { if (courtDetachReady.current && caseReadConfirmed.current) changeCourtInstance(value); }}>
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {courtLinks.map(link => (
        <div key={link.instance?.id ?? 'case'} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2">
          <div className="min-w-0 flex-1 basis-40 text-slate-600">
            <div className="font-semibold">
              {link.instance ? `${link.includesCase ? 'Дело и инстанция' : 'Инстанция'} «${link.instance.instanceLabel}»` : 'Ссылка дела'}
            </div>
            <div className="break-all" dir="ltr">{link.url}</div>
          </div>
          <button type="button" disabled={childCaseOwner.busy || !caseReadConfirmed.current || courtDetachDirty}
            className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
            onClick={() => void detachCourtLink(link)}>
            <Link2Off className="h-4 w-4" aria-hidden="true" />
            {link.instance ? (link.includesCase ? 'Открепить ссылку' : 'Открепить ссылку инстанции') : 'Открепить ссылку дела'}
          </button>
        </div>
      ))}
      {(courtLinks.length > 0 || courtSourceTabs.length > 0) && courtDetachDirty ? (
        <p className="text-amber-800">Перед откреплением сохраните или отмените изменения дела, инстанции или жалобы.</p>
      ) : null}
      {courtMonitoringPaused ? (
        <p className="text-amber-800">Мониторинг отключён. Новая привязка сама его не включит. Администратор может включить мониторинг для открытого дела в разделе «Суд» → «Синхронизация» → «Без мониторинга».</p>
      ) : null}
    </section>
  ) : null;

  const progress = caseItem.taskSummaryVisibility === 'none' ? null : caseItem.taskProgressPercent ?? 0;
  const overviewTasks = getOverviewTaskCounts(caseItem, canViewTasks);
  const riskSummary = proceduralDeadlinesLoading
    ? { value: 'Проверяем сроки', tone: 'slate' as SummaryTone }
    : proceduralDeadlinesError
      ? { value: 'Сроки недоступны', tone: 'amber' as SummaryTone }
      : getRiskSummary(caseItem.status, proceduralDeadlines, overviewTasks);
  const nearestCaseDateSummary = proceduralDeadlinesLoading
    ? { value: 'Проверяем сроки', tone: 'slate' as SummaryTone }
    : proceduralDeadlinesError
      ? { value: 'Сроки недоступны', tone: 'amber' as SummaryTone }
      : getNearestCaseDateSummary(caseItem, proceduralDeadlines, new Date(), caseTimeZoneId);
  const inactivitySummary = getInactivitySummary(caseItem, canViewTasks, new Date(), caseTimeZoneId);
  const responsibleLastViewedAt = getResponsibleLastViewedAt(caseItem);
  const responsibleLastViewedByName = caseItem.lastViewedByResponsibleUserName ?? caseItem.lastViewedByUserName ?? null;
  const courtSyncSummary = courtOwner.kind === 'court:sync'
    ? { value: 'Идёт проверка', tone: 'slate' as const }
    : getCourtSyncSummary(
      caseItem,
      hasInstanceCourtBinding,
      courtSyncLogs,
      courtSyncLogsLoading,
      courtSyncLogsError,
      lastCourtSyncResult,
      courtSyncUnconfirmedAfter,
    );
  const canRevealCaseSensitiveData = canEdit && (caseItem.canRevealSensitiveData ?? true);
  const canManageDocuments = canEdit;
  const canDeleteDocuments = canManageDocuments && canDelete;

  if (editPageOpen && caseEditDraft && canEdit) {
    return (
      <CaseEditPage
        actionOwner={childCaseOwner}
        caseItem={caseItem}
        draft={caseEditDraft}
        documents={documents}
        responsibles={responsibles}
        saving={savingCaseEdit || childCaseOwner.busy}
        requiresRefresh={!caseReadConfirmed.current}
        onReload={requestCaseReload}
        error={error}
        canViewFinance={canUseFinance}
        onBack={closeCaseEditPage}
        onChange={setCaseEditDraft}
        onSave={() => void saveCaseFromPage()}
        onWritUploaded={(signal) => refreshPublishedDocuments(signal, childCaseOwner.capture())}
        uploadRevision={uploadRevision}
        onUploadAttemptSettled={() => { if (childCaseOwner.capture()) setUploadRevision(value => value + 1); }}
        onUploadPublished={async (signal) => {
          const editor = childCaseOwner.capture();
          const parent = captureScreen();
          if (signal.aborted || !editor || !parent) throw new StaleUiOperationError();
          // The order belongs to the page and can finish after closing edit.
          if (activeTab === 'workOrder') {
            const sequence = ++workOrderReadSequence.current;
            workOrderPublicationRead.current?.abort();
            const controller = new AbortController();
            workOrderPublicationRead.current = controller;
            const current = () => !controller.signal.aborted && parent.isCurrent() && sequence === workOrderReadSequence.current;
            const cancelExpiredOrderRead = () => {
              if (!(signal.reason instanceof DOMException) || signal.reason.name !== 'TimeoutError') return;
              if (current()) setWorkOrderLoading(false);
              controller.abort(signal.reason);
              if (workOrderPublicationRead.current === controller) workOrderPublicationRead.current = null;
            };
            signal.addEventListener('abort', cancelExpiredOrderRead, { once: true });
            setWorkOrderLoading(true);
            try {
              const updated = await awaitOwnedUiResult(() => apiService.getCaseWorkOrder(caseId, controller.signal), current);
              if ((updated && updated.clientCaseId !== caseId) || (!updated && workOrder?.id))
                throw new Error('Не удалось подтвердить заказ-наряд текущего дела.');
              if (!workOrder?.id || !updated) {
                applyLoadedWorkOrder(updated);
              } else {
                setWorkOrder(updated);
                setWorkOrderDraft((draft) => draft.status === workOrder.status
                  ? { ...draft, status: updated.status } : draft);
              }
            } finally {
              signal.removeEventListener('abort', cancelExpiredOrderRead);
              if (current()) setWorkOrderLoading(false);
              if (workOrderPublicationRead.current === controller) workOrderPublicationRead.current = null;
            }
          }
          await refreshPublishedDocuments(signal, editor);
        }}
      />
    );
  }

  const openedDate = toRuDate(caseItem.createdAt);
  const hearingDate = formatRuDateTime(caseItem.nextHearingAt);
  const taskHint = overviewTasks
    ? `${overviewTasks.partial ? 'Доступные задачи · ' : ''}Активные: ${overviewTasks.open}, просрочено: ${overviewTasks.overdue}`
    : undefined;

  const caseHeaderActionClass = 'flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50';
  const layout = caseDetailLayout(activeTab);

  return (
    <div className={`min-h-screen bg-slate-50 p-3 lg:p-4 ${layout.container}`}>
      {caseTasks.dialog}
      <div className={`grid items-start gap-3 ${layout.columns}`}>
        <div className="min-w-0 space-y-3">
          <header className="relative rounded-xl border border-slate-200 bg-white p-3 shadow-sm lg:p-4">
            <button type="button" onClick={onBack} disabled={caseTaskBulkBusy} className="mb-2 inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm font-medium text-slate-600 hover:bg-slate-50">
              <ArrowLeft aria-hidden="true" className="h-4 w-4" /> {backLabel}
            </button>
            <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="inline-flex max-w-full min-w-0 items-start gap-2 rounded-full bg-blue-50 px-3 py-1 text-sm font-semibold text-blue-700">
                  <Briefcase className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{caseItem.caseNumber || `#${caseItem.id}`}</span>
                </span>
                {openedDate ? <span className="text-sm text-slate-500">Открыто {openedDate}</span> : null}
                <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-700">{STATUS_LABELS[caseItem.status] ?? caseItem.status}</span>
                {caseItem.isHiddenFromExecutor ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-3 py-1 text-sm font-medium text-rose-700">
                    <LockKeyhole className="h-3.5 w-3.5" /> Скрыто от исполнителя
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                {canEdit ? (
                  <button type="button" onClick={openCaseEditPage} disabled={caseTaskBulkBusy || childCaseOwner.busy || !caseReadConfirmed.current} className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                    <Pencil className="h-4 w-4" /> Редактировать дело
                  </button>
                ) : null}
                <button type="button" onClick={requestCaseReload} disabled={pageBusy || caseTaskBulkBusy} className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  <RefreshCw className="h-4 w-4" /> Обновить
                </button>
                <details
                  key={caseItem.id}
                  className="group min-[560px]:relative"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape' || !event.currentTarget.open) return;
                    event.stopPropagation();
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary')?.focus();
                  }}
                >
                  <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
                    Действия <ChevronDown aria-hidden="true" className="h-4 w-4 group-open:rotate-180" />
                  </summary>
                  <div className="absolute inset-x-3 z-20 mt-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg min-[560px]:inset-x-auto min-[560px]:right-0 min-[560px]:w-56">
                    <button type="button" onClick={() => void copyCaseLink()} disabled={childCaseOwner.busy || !caseReadConfirmed.current} className={caseHeaderActionClass}>
                      {copiedLink ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />} {copiedLink ? 'Ссылка скопирована' : 'Ссылка'}
                    </button>
                    {canCreateCaseTask ? (
                      <button type="button" onClick={() => void createTaskForCase()} disabled={creatingTask} className={caseHeaderActionClass}>
                        {creatingTask ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPlus className="h-4 w-4" />} Создать задачу
                      </button>
                    ) : null}
                    {canEdit ? (
                      <button type="button" className={caseHeaderActionClass} onClick={(event) => {
                        const management = caseManagementRef.current;
                        const actions = event.currentTarget.closest('details');
                        if (!management || !actions) return;
                        actions.open = false;
                        management.open = true;
                        management.querySelector('summary')?.focus();
                      }}>
                        <Pencil className="h-4 w-4" /> Управление делом
                      </button>
                    ) : null}
                    <button type="button" onClick={() => void generateDocument()} disabled={generatingDocument} className={caseHeaderActionClass}>
                      {generatingDocument ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} Документ
                    </button>
                    <button type="button" onClick={() => void runCourtSync()} disabled={!canEdit || syncingCourt || childCaseOwner.busy || !caseReadConfirmed.current} aria-label="Проверить суд по делу" className={caseHeaderActionClass}>
                      {syncingCourt ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Суд
                    </button>
                    <button type="button" onClick={openOwner} className={caseHeaderActionClass}>
                      <UserRound className="h-4 w-4" /> Клиент
                    </button>
                    {canUseFinance ? (
                      <button type="button" onClick={() => onOpenFinance?.(caseItem)} disabled={!onOpenFinance} className={caseHeaderActionClass}>
                        <WalletCards className="h-4 w-4" /> Финансы
                      </button>
                    ) : null}
                    <button type="button" onClick={() => void archiveCase()} disabled={!canEdit || savingHeader || childCaseOwner.busy || !caseReadConfirmed.current || caseItem.status === 'Closed'} className={caseHeaderActionClass}>
                      {savingHeader ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />} Архив
                    </button>
                  </div>
                </details>
              </div>
            </div>
            <h1 className="mt-3 break-words text-2xl font-bold text-slate-900 lg:text-3xl">{caseItem.title || 'Без названия'}</h1>
            {caseItem.description ? <p className="mt-1.5 max-w-4xl whitespace-pre-wrap text-sm text-slate-600 [overflow-wrap:anywhere]">{caseItem.description}</p> : null}
          </header>

          {error ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}
          {notice ? <div className="rounded-xl border border-cyan-200 bg-cyan-50 px-4 py-3 text-sm text-cyan-800">{notice}</div> : null}
          {stageTransitionPrompt ? (
            <StageTransitionActions
              prompt={stageTransitionPrompt}
              canCreateTask={canCreateCaseTask}
              creatingTask={creatingTask}
              onCreateTask={(template) => void createStageTaskForCase(template, stageTransitionPrompt.nextStage)}
              onPrepareDeadline={prepareStageDeadlineSuggestion}
              onClose={() => setStageTransitionPrompt(null)}
            />
          ) : null}

          {proceduralDeadlinesError && !proceduralDeadlinesLoading ? (
            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {proceduralDeadlinesError} Нажмите «Обновить», чтобы повторить проверку.
            </div>
          ) : null}

          <nav aria-label="Разделы дела" className="flex flex-wrap gap-x-2 rounded-xl border border-slate-200 bg-white px-2">
              {visibleDetailTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  disabled={caseTaskBulkBusy}
                  aria-current={activeTab === tab.key ? 'page' : undefined}
                  onClick={() => setActiveTab(tab.key)}
                  className={`border-b-2 px-2 py-2 text-sm font-semibold ${activeTab === tab.key ? 'border-blue-600 text-blue-800' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
                  {tab.label}
                </button>
              ))}
            <button type="button" onClick={() => caseShortcutsRef.current?.focus()} className={`inline-flex items-center gap-1 border-b-2 border-transparent px-2 py-2 text-sm font-semibold text-blue-700 hover:text-blue-900 ${layout.jump}`}>
              Быстрый доступ <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </nav>

          <div ref={caseTabContentRef} tabIndex={-1} className="min-w-0 space-y-3 focus:outline-none">

            {activeTab === 'overview' ? (
              <>
                <section className="rounded-xl border border-slate-200 bg-white p-3 lg:p-4">
                  <h2 className="text-base font-semibold text-slate-900">Основная информация</h2>
                  <dl className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                    {[
                      ['Статус дела', STATUS_LABELS[caseItem.status] ?? caseItem.status],
                      ['Клиент', getOwnerName(caseItem)],
                      ['Дата начала', toRuDate(caseItem.startDate) || '—'],
                      ['Приоритет дела', PRIORITY_LABELS[caseItem.priority ?? ''] ?? caseItem.priority ?? 'Обычный'],
                      caseItem.ourCourtRole === 'respondent'
                        ? ['Истец по делу', caseItem.claimant || '—']
                        : ['Ответчик по делу', caseItem.defendant || '—'],
                      ['Срок дела', toRuDate(caseItem.dueDate) || '—'],
                      ['Ответственный', getResponsibleName(caseItem)],
                      ['Тип дела', caseItem.caseType || '—'],
                      ['Стадия дела', caseItem.stage || '—'],
                      ['Доступ', caseItem.isHiddenFromExecutor ? 'Ограничен для исполнителя' : 'По правам роли'],
                    ].map(([label, value]) => (
                      <div key={label} className="min-w-0 border-t border-slate-100 pt-2 text-sm">
                        <dt className="text-xs text-slate-500">{label}</dt>
                        <dd className="mt-0.5 font-semibold text-slate-900 [overflow-wrap:anywhere]">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
                <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 lg:p-4">
                  <h2 className="text-base font-semibold text-slate-900">Краткая информация</h2>
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    <SummaryCard label="Ближайший срок" value={nearestCaseDateSummary.value} tone={nearestCaseDateSummary.tone} />
                    <SummaryCard label="Контроль сроков" value={riskSummary.value} tone={riskSummary.tone} />
                    {canUseFinance ? (
                      <SummaryCard label="Оплачено / долг" value={`${formatMoney(caseItem.incomePaid)} / ${formatMoney(caseItem.incomeOutstanding)}`} />
                    ) : null}
                    <SummaryCard label="Автоконтроль" value={inactivitySummary.value} tone={inactivitySummary.tone} hint={inactivitySummary.hint} />
                    <SummaryCard label="Судебная проверка" value={courtSyncSummary.value} tone={courtSyncSummary.tone} />
                  </div>

                  {canUseFinance && caseItem.hasCompletePaymentVisibility === false ? (
                    <p className="text-xs text-amber-800" role="note">Финансовые суммы выше учитывают только доступные вам платежи и могут быть неполными.</p>
                  ) : null}
                  {openedDate || hearingDate ? (
                    <ul className="space-y-1.5 border-t border-slate-100 pt-2 text-sm text-slate-700" aria-label="Ключевые даты дела">
                      {openedDate ? <li className="flex flex-wrap items-baseline gap-x-2"><time dateTime={caseItem.createdAt} className="font-medium text-slate-900">{openedDate}</time> Дело открыто</li> : null}
                      {hearingDate ? <li className="flex flex-wrap items-baseline gap-x-2"><time dateTime={caseItem.nextHearingAt ?? undefined} className="font-medium text-slate-900">{hearingDate}</time> Заседание</li> : null}
                    </ul>
                  ) : null}
                </section>
                <div className="grid gap-3 2xl:grid-cols-2">
                  <InfoSection title="Сведения о суде" rows={[
                    ['Суд', caseItem.courtName || '—'],
                    ['№ в суде', caseItem.courtCaseNumber || '—'],
                    ['UID дела', caseItem.judicialUid || '—'],
                    ['Заседание', hearingDate || '—'],
                    ['Просмотр ответственным', responsibleLastViewedAt ? `${formatRuDateTime(responsibleLastViewedAt)}${responsibleLastViewedByName ? ` · ${responsibleLastViewedByName}` : ''}` : '—'],
                  ]} />
                  <InfoSection title="Участники процесса" rows={[
                    ['Наша роль', caseItem.ourCourtRole === 'claimant' ? 'Истец' : caseItem.ourCourtRole === 'respondent' ? 'Ответчик' : caseItem.ourCourtRole === 'third-party' ? 'Третье лицо' : 'Не указана'],
                    ['Истец', caseItem.claimant || '—'],
                    ['ИНН истца', caseItem.claimantInn || '—'],
                    ['ОГРН/ОГРНИП истца', caseItem.claimantOgrn || '—'],
                    ['Ответчик', caseItem.defendant || '—'],
                    ['ИНН ответчика', caseItem.defendantInn || '—'],
                    ['ОГРН/ОГРНИП ответчика', caseItem.defendantOgrn || '—'],
                    ['Третьи лица', caseItem.thirdParties || '—'],
                    ['Представители', caseItem.representatives || '—'],
                    ['Судья', caseItem.judgeName || '—'],
                  ]} />
                  <InfoSection title="Судебные суммы" rows={[
                    ['Сумма иска', caseItem.courtClaimAmount == null ? '—' : formatCurrencySmart(caseItem.courtClaimAmount).full],
                    ['Присуждено судом', caseItem.courtAwardedAmount == null ? '—' : formatCurrencySmart(caseItem.courtAwardedAmount).full],
                    ['Госпошлина', caseItem.courtStateFeeAmount == null ? '—' : formatCurrencySmart(caseItem.courtStateFeeAmount).full],
                  ]} />
                  {canUseFinance ? <CourtRecoveryPanel actionOwner={childCaseOwner} caseItem={caseItem} canView={canUseFinance} caseId={caseItem.id} canEdit={canEdit} /> : null}
                  <TextBlock title="Стратегия" value={caseItem.strategy || 'Стратегия по делу пока не заполнена.'} />
                  <section className="rounded-xl border border-slate-200 bg-white p-3">
                    <h2 className="text-sm font-semibold text-slate-900">Проверка позиции по делу</h2>
                    <p className={`mt-1 text-xs ${caseItem.positionReviewedAt ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {caseItem.positionReviewedAt
                        ? `Проверена ${formatRuDateTime(caseItem.positionReviewedAt)}${caseItem.positionReviewedByName ? ` · ${caseItem.positionReviewedByName}` : ''}`
                        : caseItem.strategy?.trim() ? 'Позиция заполнена, но ещё не подтверждена.' : 'Сначала заполните позицию в режиме редактирования.'}
                    </p>
                    {canEdit && caseItem.status !== 'Closed' && caseItem.status !== 'Lost' && !caseItem.positionReviewedAt ? (
                      <button type="button" onClick={() => void reviewPosition()} disabled={!caseItem.strategy?.trim() || reviewingPosition || childCaseOwner.busy || !caseReadConfirmed.current} className="mt-2 rounded-lg border border-blue-200 px-2.5 py-1.5 text-xs font-semibold text-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                        {reviewingPosition ? 'Сохраняем…' : 'Подтвердить проверку позиции'}
                      </button>
                    ) : null}
                    {caseItem.positionReviewedAt ? <p className="mt-1 text-xs text-slate-500">Если изменить текст позиции, подтверждение сбросится.</p> : null}
                  </section>
                  <CaseAppealDecisionAction actionOwner={childCaseOwner} clientCase={caseItem} canEdit={canEdit} onTaskCreated={() => setReloadToken((value) => value + 1)} onOpenTask={canViewTasks ? onOpenTask : undefined} />
                  <TextBlock title="Документы" value={caseItem.documentsSummary || 'Сводка документов пока не заполнена.'} />
                </div>
              </>
            ) : null}

          {activeTab === 'participants' ? (
            <div className="space-y-4">
              {canEdit ? (
              <fieldset disabled={pageBusy} className="min-w-0 rounded-xl border border-slate-200 p-4">
                <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Добавить участника</h2>
                <div className="mt-4 grid gap-3 md:grid-cols-[180px_1.4fr_1fr_auto]">
                  <label className="text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Источник</span>
                    <SystemSelect
                      aria-label="Тип участника"
                      value={participantSourceType}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (!isParticipantSourceType(next) || next === participantSourceType || pageBusy || !childCaseOwner.capture()) return;
                        participantDirectoryOwner.invalidate();
                        setParticipantSourceType(next);
                        setParticipantSearch('');
                        setPendingContactId(null);
                        setParticipantSourceId('');
                        setParticipantDirectoryPage(1);
                      }}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                      <option value="client">Клиент</option>
                      <option value="legalEntity">Юрлицо</option>
                      <option value="externalContact">Контакт</option>
                    </SystemSelect>
                  </label>
                  <div className="space-y-2 text-sm font-medium text-slate-700">
                    <label className="block">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Поиск</span>
                      <input
                        ref={participantSearchInput}
                        aria-label="Поиск участника дела"
                        value={participantSearch}
                        onChange={(event) => {
                          if (event.target.value === participantSearch || pageBusy || !childCaseOwner.capture()) return;
                          participantDirectoryOwner.invalidate();
                          setParticipantSearch(event.target.value);
                          setPendingContactId(null);
                          setParticipantSourceId('');
                          setParticipantDirectoryPage(1);
                        }}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        placeholder="ФИО, название, телефон или email"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Участник</span>
                      <SystemSelect
                        aria-label="Участник дела"
                        value={selectedPartyLink ? '' : participantSourceId}
                        onChange={(event) => chooseParticipant(event.target.value)}
                        disabled={participantDirectoryLoading || !!participantDirectoryError || participantOptions.length === 0}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400">
                        <option value="">
                          {participantDirectoryLoading
                            ? 'Загрузка справочника...'
                            : participantDirectoryError ? 'Справочник недоступен'
                            : participantOptions.length === 0
                              ? participantDirectoryCurrent && participantDirectory.hasMore ? 'В этой порции нет доступных записей' : 'Нет доступных записей'
                              : 'Выберите из справочника'}
                        </option>
                        {participantOptions.map((option) => (
                          <option key={option.key} value={option.sourceId}>
                            {option.description && (option.sourceType !== 'externalContact' || canRevealCaseSensitiveData)
                              ? `${option.label} · ${option.description}` : option.label}
                          </option>
                        ))}
                      </SystemSelect>
                    </label>
                    {participantSourceType === 'externalContact' && participantSearch.trim() && !participantSourceId
                      && !pendingContactId && participantDirectoryCurrent && !participantsLoading && !participantsLoadError
                      && !participantDirectoryLoading && !participantDirectoryError && participantOptions.length < participantDirectory.options.length ? (
                        <p role="status" className="text-xs text-slate-600">
                          Среди совпадений есть контакты, уже связанные с делом. Проверьте участников и архив связей.
                        </p>
                      ) : null}
                    {participantSearch.trim() && !participantSourceId && participantOptions.length > 0 && !pendingContactId
                      && !participantsLoading && !participantsLoadError && !participantDirectoryLoading && !participantDirectoryError ? (
                        <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-2">
                          <p role="status" className="px-1 pb-1 text-xs text-slate-600">
                            {participantOptions.length > 3 ? 'Первые три совпадения. Остальные в списке «Участник».' : 'Найдены совпадения. Выберите участника.'}
                          </p>
                          <ul aria-label="Результаты поиска участников">
                            {participantOptions.slice(0, 3).map(option => (
                              <li key={option.key}>
                                <button type="button" className="block w-full rounded-md p-1 text-left text-sm text-blue-800 [overflow-wrap:anywhere] hover:bg-blue-100 focus-visible:outline focus-visible:outline-2"
                                  onClick={() => chooseParticipant(String(option.sourceId), true)}>
                                  <span className="font-semibold">{option.label}</span>
                                  {option.description && canRevealCaseSensitiveData ? <span className="block text-xs text-slate-600">{option.description}</span> : null}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    {participantDirectoryCurrent && participantDirectory.hasMore && !participantDirectoryError ? (
                      <button type="button" aria-label="Ещё записи справочника участников" disabled={participantDirectoryLoading || pageBusy} onClick={event => {
                        if (!captureParticipantDirectory() || participantDirectoryLoading || pageBusy) return;
                        participantDirectoryOwner.invalidate();
                        // The last page removes this button. Keep keyboard navigation in the picker.
                        if (event.detail === 0) participantSearchInput.current?.focus();
                        setParticipantDirectoryPage(participantDirectoryPage + 1);
                      }} className="rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 disabled:opacity-50">Ещё записи</button>
                    ) : null}
                  </div>
                  <label className="text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Роль</span>
                    <input
                      ref={participantRoleInput}
                      aria-label="Роль участника"
                      value={participantRole}
                      onChange={(event) => setParticipantRole(event.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      placeholder="Например: должник"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void addParticipant()}
                    disabled={addingParticipant || !participantSourceId || !!selectedPartyLink || pageBusy || participantsLoading || participantsLoadError || participantDirectoryLoading || !!participantDirectoryError}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 md:self-end">
                    {addingParticipant ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserRound className="h-4 w-4" />} Добавить
                  </button>
                  <label className="text-sm font-medium text-slate-700 md:col-span-3">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Основание связи</span>
                    <input
                      aria-label="Основание связи участника"
                      value={participantNotes}
                      onChange={(event) => setParticipantNotes(event.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      placeholder="Например: доверенное лицо, представитель по доверенности, контрагент"
                    />
                  </label>
                </div>
                {canLookupContacts && participantDirectoryEnabled && !pageBusy && !participantsLoading && !participantsLoadError
                  && !participantDirectoryLoading && !participantDirectoryError && !participantSourceId && participantSearch.trim()
                  && !participantDirectory.hasMore && !pendingContactId
                  && (participantSourceType === 'externalContact' || participantOptions.length === 0) ? (
                    <CaseParticipantContactLookup key={participantDirectoryOwner.scope} search={participantSearch.trim()}
                      pageSize={PARTICIPANT_DIRECTORY_PAGE_SIZE} directoryOwner={participantDirectoryOwner}
                      externalResults={participantSourceType === 'externalContact' ? participantDirectory.options.length : null}
                      canViewLegalEntities={canViewContactLegalEntities} responsibles={canManageContactResponsible ? responsibles : undefined}
                      canCreate={canCreateContact} onChooseContacts={chooseParticipantContacts} />
                  ) : null}
                {selectedPartyLink ? (
                  <p role="status" className="mt-3 text-sm text-slate-700">
                    {selectedPartyLink.isArchived
                      ? 'Связь с этим участником в архиве. Её можно восстановить в списке участников.'
                      : 'Этот участник уже связан с делом. Выберите другую запись или измените поиск.'}
                  </p>
                ) : pendingContactId && !participantDirectoryLoading && !participantDirectoryError ? (
                  <div role="status" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-700">
                    Контакт сохранён. {participantDirectory.hasMore ? 'Загрузите ещё записи для выбора.' : 'Проверьте доступность записи в справочнике и список участников.'}
                    <button type="button" className="font-semibold text-blue-700 underline" disabled={pageBusy}
                      onClick={() => chooseParticipantContacts(participantSearch, pendingContactId)}>Проверить ещё раз</button>
                  </div>
                ) : null}
                {participantDirectoryError ? (
                  <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-rose-100 bg-rose-50 p-3 text-sm text-rose-700">
                    {participantDirectoryError}
                    <button type="button" aria-label="Повторить загрузку справочника участников" disabled={participantDirectoryLoading || pageBusy} onClick={() => {
                      if (!captureParticipantDirectory() || participantDirectoryLoading || pageBusy) return;
                      participantDirectoryOwner.invalidate();
                      setParticipantDirectoryPage(participantDirectory.options.length ? participantDirectoryPage : 1);
                      setParticipantDirectoryAttempt(participantDirectoryAttempt + 1);
                    }} className="font-semibold underline">Повторить загрузку</button>
                  </div>
                ) : null}
              </fieldset>
              ) : <p className="text-sm text-slate-600">Для изменения связей участников нужно право редактирования дела.</p>}
              {participantsLoading ? (
                <LoadingBlock label="Загрузка участников дела..." />
              ) : participantsLoadError ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                  Не удалось загрузить участников дела.
                  <button type="button" onClick={() => { if (captureScreen() && !pageBusy) setParticipantReadAttempt(value => value + 1); }} disabled={pageBusy} className="font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600">
                    Повторить загрузку участников
                  </button>
                </div>
              ) : (
                <RelatedParties
                  parties={relatedParties}
                  actionOwner={childCaseOwner}
                  busy={pageBusy}
                  canRevealContacts={canRevealCaseSensitiveData}
                  showArchived={showArchivedParties}
                  onToggleArchived={() => setShowArchivedParties((value) => !value)}
                  onOpenClient={(clientId) => onOpenClient?.(clientId, caseItem.id)}
                  onOpenLegalEntity={(legalEntityId) => onOpenLegalEntity?.(legalEntityId, caseItem.id)}
                  onDelete={canEdit ? (party) => void deleteParticipant(party) : undefined}
                  onRestore={canEdit ? (party) => void restoreParticipant(party) : undefined}
                  deletingPartyId={deletingParticipantId}
                  restoringPartyId={restoringParticipantId}
                />
              )}
            </div>
          ) : null}

          {activeTab === 'tasks' ? (
            <TaskList
              caseId={caseId}
              canEditTasks={canViewTasks && canEditTasks}
              canEditTaskBilling={canViewTasks && canEditTaskBilling}
              invoiceAccessKey={taskInvoiceAccessKey}
              billingBusy={caseTaskBulkBusy}
              onBusyChange={setCaseTaskBulkBusy}
              canExportTasks={canViewTasks && canExportTasks}
              onTasksChanged={(message) => { setNotice(message); setReloadToken((value) => value + 1); }}
              onTaskBillingChanged={(message) => { setNotice(message); taskPage.refresh(); }}
              pageData={taskPage}
              progress={progress}
              filter={taskFilter}
              onFilterChange={setTaskFilter}
              filtersExpanded={taskFiltersExpanded}
              onFiltersExpandedChange={setTaskFiltersExpanded}
              onCreateTask={createTaskForCase}
              stageTaskTemplates={stageTaskTemplates}
              onCreateStageTask={createStageTaskForCase}
              creatingTask={creatingTask}
              canCreateTask={canCreateCaseTask}
              onOpenTask={canViewTasks ? onOpenTask : undefined}
            />
          ) : null}

          {canViewFinance && activeTab === 'enforcement' ? (
            <CaseEnforcementJournal
              caseId={caseItem.id}
              retainedAttempt={retainedEnforcementAttempt}
              canEdit={canEdit}
              timeZoneId={caseTimeZoneId}
              writSubmittedAt={caseItem.executiveWritSubmittedTo === 'fssp' ? caseItem.executiveWritSubmittedAt : null}
            />
          ) : null}

          {activeTab === 'postal' ? (
            <CasePostalJournal caseId={caseItem.id} canEdit={canEdit} timeZoneId={caseTimeZoneId}
              retainedAttempt={retainedPostalAttempt} />
          ) : null}

          {activeTab === 'events' ? (
            <section className="space-y-3 rounded-xl border border-slate-200 p-3" aria-label="Журнал событий дела">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
                  Судебные события{eventJournalReadReady ? ` (${courtEvents.length})` : ''}
                </h2>
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('court')}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                    <FilePlus2 className="h-4 w-4" /> Добавить событие
                  </button>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
                <label className="min-w-0 text-xs font-medium text-slate-600">Поиск событий
                  <input type="search" value={eventSearch} onChange={event => setEventSearch(event.target.value)}
                    placeholder="Название, суд, номер дела, судья, зал" className="mt-1 w-full min-w-0 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                </label>
                <label className="min-w-0 text-xs font-medium text-slate-600">Тип события
                  <SystemSelect value={eventTypeFilter} onChange={event => setEventTypeFilter(event.target.value)} className="mt-1 w-full">
                    <option value="">Все типы</option>
                    {eventTypeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </SystemSelect>
                </label>
                <label className="min-w-0 text-xs font-medium text-slate-600">События с даты
                  <SystemDateInput type="date" value={eventDateFrom} onChange={event => setEventDateFrom(event.target.value)} className="mt-1 w-full" />
                </label>
                <label className="min-w-0 text-xs font-medium text-slate-600">События по дату
                  <SystemDateInput type="date" value={eventDateTo} onChange={event => setEventDateTo(event.target.value)} className="mt-1 w-full" />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                {eventJournalReadReady ? <span role="status">Показано {visibleCourtEvents.length} из {courtEvents.length} · судебные события</span> : null}
                {eventFiltersActive ? <button type="button" className="rounded-lg px-2 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                  onClick={() => { setEventSearch(''); setEventTypeFilter(''); setEventDateFrom(''); setEventDateTo(''); }}>Сбросить фильтры событий</button> : null}
              </div>
              {eventPeriodInvalid ? <div role="alert" className="text-sm text-amber-800">Начало периода должно быть не позже окончания.</div> : null}
              {courtEventsLoading ? (
                <LoadingBlock label="Загрузка событий дела..." />
              ) : courtEventsError ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p role="alert">{courtEventsError}</p>
                  <button type="button" disabled={pageBusy}
                    onClick={() => { if (captureScreen() && !pageBusy) setCourtEventsReadAttempt(value => value + 1); }}
                    className="font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600">
                    Повторить загрузку событий
                  </button>
                </div>
              ) : visibleCourtEvents.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">{courtEvents.length ? 'Нет судебных событий, соответствующих фильтрам.' : 'По делу пока нет событий.'}</div>
              ) : (
                <ol>
                  {visibleCourtEvents
                    .map((event) => (
                      <li key={event.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 border-b border-slate-100 py-2 last:border-b-0 sm:grid-cols-[150px_1.5rem_minmax(0,1fr)]">
                        <div className="col-start-2 row-start-1 min-w-0 pt-1 text-xs font-semibold text-slate-700 sm:col-start-1">{formatCourtEventSchedule(event) || '—'}</div>
                        <span aria-hidden="true" className="relative col-start-1 row-span-2 row-start-1 flex justify-center before:absolute before:-bottom-2 before:left-1/2 before:-top-2 before:w-px before:-translate-x-1/2 before:bg-slate-200 sm:col-start-2 sm:row-span-1">
                          <span className="relative z-10 mt-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full border border-blue-100 bg-blue-50 text-blue-600">
                            <Gavel className="h-3.5 w-3.5" />
                          </span>
                        </span>
                        <div className="col-start-2 row-start-2 min-w-0 [overflow-wrap:anywhere] sm:col-start-3 sm:row-start-1">
                          <div className="break-words font-semibold text-slate-900">{event.title}</div>
                          <div className="text-xs text-slate-500">
                            {event.eventTypeLabel}
                            {event.courtName ? ` · ${event.courtName}` : ''}
                            {event.movementStatusLabel ? ` · ${event.movementStatusLabel}` : ''}
                          </div>
                          {event.description ? <div className="mt-1 text-sm text-slate-600">{event.description}</div> : null}
                          {event.resultSummary ? <div className="mt-1 text-sm text-slate-600">Результат: {event.resultSummary}</div> : null}
                          <CourtSourceProvenance item={event} />
                          <CaseCourtEventDetails event={event} caseId={caseId} downloadBusy={documentReadOwner.busy}
                            onDownload={file => void downloadDocument(file)} />
                        </div>
                      </li>
                    ))}
                </ol>
              )}
            </section>
          ) : null}

          {activeTab === 'court' ? (
            <div className="space-y-3">
            <HearingTaskWizard key={caseId} caseId={caseId} timeZoneId={caseTimeZoneId}
              actionOwner={childCaseOwner} canView={canViewTasks} canWrite={canEdit && (canCreateCaseTask || canEditTasks)}
              revision={`${confirmedReloadToken}:${headerReloadToken}`} autoOpen={reviewAfterSync}
              onReviewed={(suggest) => { setSuggestHigherCourt(suggest); setReviewAfterSync(false); }}
              onOpenTask={canViewTasks ? onOpenTask : undefined} />
            <CasePreHearingActions
              actionOwner={childCaseOwner}
              caseItem={caseItem}
              timeZoneId={caseTimeZoneId}
              canCreateTask={canCreateCaseTask}
              onTaskCreated={() => setReloadToken((value) => value + 1)}
              onOpenTask={onOpenTask}
            />
            <CaseHearingPreparationChecklist
              actionOwner={childCaseOwner}
              caseItem={caseItem}
              timeZoneId={caseTimeZoneId}
              canEdit={canEdit}
              initialDocuments={documents}
              initialDocumentsLoading={documentsLoading}
            />
            <CourtPanel
              initialOverview={courtOverview}
              onOverviewChange={(value) => { if (courtContextIsCurrent()) setCourtOverview(value); }}
              caseItem={caseItem}
              canEdit={canEdit}
              busy={childCaseOwner.busy || !caseReadConfirmed.current}
              canViewTasks={canViewTasks}
              confirmingNextHearing={confirmingNextHearing || childCaseOwner.busy || !caseReadConfirmed.current}
              onConfirmNextHearing={() => void confirmNextHearing()}
              timeZoneId={caseTimeZoneId}
              courtDirectory={courtDirectory}
              courtInstances={courtInstances}
              courtInstancesLoading={courtInstancesLoading}
              courtInstancesError={courtInstancesError}
              activeCourtInstance={activeCourtInstance}
              courtInstanceDraft={courtInstanceDraft}
              courtComplaintDraft={courtComplaintDraft}
              editingCourtComplaint={editingCourtComplaint}
              courtEvents={courtEvents}
              courtDirectoryLoading={courtDirectoryLoading}
              courtEventsLoading={courtEventsLoading}
              courtEventsError={courtEventsError}
              documents={documents}
              documentsLoading={!courtDocumentsRequested || documentsLoading}
              documentsLoadError={documentsLoadError}
              onReloadDocuments={() => setDocumentReloadToken(value => value + 1)}
              onReloadDeadlines={() => setProceduralDeadlinesReadAttempt(value => value + 1)}
              courtParties={courtParties}
              courtPartiesLoading={courtPartiesLoading}
              courtPartiesError={courtPartiesError}
              onReloadCourtParties={() => setCourtPartiesReloadToken(value => value + 1)}
              courtEventDraft={courtEventDraft}
              courtPartyNameDraft={courtPartyNameDraft}
              courtPartySideDraft={courtPartySideDraft}
              courtPartyRoleDraft={courtPartyRoleDraft}
              courtPartyRepresentativeDraft={courtPartyRepresentativeDraft}
              courtPartyNotesDraft={courtPartyNotesDraft}
              proceduralDeadlines={proceduralDeadlines}
              proceduralDeadlinesLoading={proceduralDeadlinesLoading}
              proceduralDeadlinesError={proceduralDeadlinesError}
              deadlineTypeDraft={deadlineTypeDraft}
              deadlineTitleDraft={deadlineTitleDraft}
              deadlineDueAtDraft={deadlineDueAtDraft}
              deadlineWarningDaysDraft={deadlineWarningDaysDraft}
              deadlineDocumentIdDraft={deadlineDocumentIdDraft}
              deadlineCourtEventIdDraft={deadlineCourtEventIdDraft}
              deadlineNotesDraft={deadlineNotesDraft}
              deadlineCalculationPreview={deadlineCalculationPreview}
              logs={courtSyncLogs}
              logsLoading={courtSyncLogsLoading}
              logsError={courtSyncLogsError}
              courtSyncSearchResults={courtSyncSearchResults}
              suggestHigherCourt={suggestHigherCourt}
              lastCourtSyncResult={lastCourtSyncResult}
              savingCourtInstance={savingCourtInstance}
              courtSelectionReady={courtSelectionReady}
              savingCourtComplaint={savingCourtComplaint}
              archivingCourtComplaintId={archivingCourtComplaintId}
              savingCourtEvent={courtOwner.kind === 'court:event'}
              savingCourtParty={savingCourtParty}
              archivingCourtPartyId={archivingCourtPartyId}
              savingProceduralDeadline={savingProceduralDeadline}
              calculatingProceduralDeadline={calculatingProceduralDeadline}
              closingProceduralDeadlineId={closingProceduralDeadlineId}
              onRunCourtSync={runCourtSync}
              onRecordManualCourtCheck={recordManualCourtCheck}
              onReloadLogs={() => setReloadToken((value) => value + 1)}
              syncingCourt={syncingCourt}
              searchingCourtSync={searchingCourtSync}
              bindingCourtSyncSource={bindingCourtSyncSource}
              courtLinkActions={<>
                <CaseCourtMonitoring actionOwner={courtOwner} caseItem={caseItem} canEdit={canEdit}
                  disabled={!caseReadConfirmed.current || courtDetachDirty}
                  revision={`${reloadToken}:${headerReloadToken}:${courtSyncLogRevision}`}
                  onChanged={enabled => setCaseItem(current => current?.id === caseItem.id ? { ...current, courtSyncMonitoringEnabled: enabled } : current)} />
                {courtLinkActions}
              </>}
              onActiveCourtInstanceChange={changeCourtInstance}
              onCourtInstanceDraftChange={(value) => { if (courtContextIsCurrent() && !childCaseOwner.busy) { courtDetachReady.current = false; updateCourtSearchResults([]); setCourtInstanceDraft(value); } }}
              onSearchCourtSyncCases={() => void searchCourtSyncCases()}
              onBindCourtSyncCase={(result, trigger) => {
                bindingTrigger.current = trigger;
                void bindCourtSyncCase(result);
              }}
              onCourtComplaintDraftChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) { courtDetachReady.current = false; setCourtComplaintDraft(value); } }}
              onSaveCourtInstance={() => void saveCourtInstance()}
              onSaveCourtComplaint={() => void saveCourtComplaint()}
              onEditCourtComplaint={startEditCourtComplaint}
              onCancelCourtComplaintEdit={() => {
                if (!canEdit || !courtContextIsCurrent() || childCaseOwner.busy) return;
                setEditingCourtComplaint(null);
                setCourtComplaintDraft(buildCourtComplaintDraft(activeCourtInstance));
              }}
              onArchiveCourtComplaint={(complaint) => void archiveCourtComplaint(complaint)}
              onCourtEventDraftChange={changeCourtEventDraft}
              onAddCourtEvent={() => void addCourtEvent()}
              onRecordHearingOutcome={recordHearingOutcome}
              onCourtPartyNameChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setCourtPartyNameDraft(value); }}
              onCourtPartySideChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setCourtPartySideDraft(value); }}
              onCourtPartyRoleChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setCourtPartyRoleDraft(value); }}
              onCourtPartyRepresentativeChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setCourtPartyRepresentativeDraft(value); }}
              onCourtPartyNotesChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setCourtPartyNotesDraft(value); }}
              onAddCourtParty={() => void addCourtParty()}
              onArchiveCourtParty={(party) => void archiveCourtParty(party)}
              onDeadlineTypeChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineTypeDraft(value); }}
              onDeadlineTitleChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineTitleDraft(value); }}
              onDeadlineDueAtChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineDueAtDraft(value); }}
              onDeadlineWarningDaysChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineWarningDaysDraft(value); }}
              onDeadlineDocumentIdChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineDocumentIdDraft(value); }}
              onDeadlineCourtEventIdChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineCourtEventIdDraft(value); }}
              onDeadlineNotesChange={(value) => { if (canEdit && courtContextIsCurrent() && !childCaseOwner.busy) setDeadlineNotesDraft(value); }}
              onCalculateProceduralDeadline={() => void calculateProceduralDeadline()}
              onAddProceduralDeadline={() => void addProceduralDeadline()}
              onCloseProceduralDeadline={(deadline) => void closeProceduralDeadline(deadline)}
            />
            </div>
          ) : null}

          {invoicesOnly && activeTab === 'finance' ? (
            <CaseInvoicesPanel caseId={caseItem.id} onAccess={onFinanceAccess}
              onCreateInvoice={createCaseInvoice ? () => createCaseInvoice(caseItem) : undefined} />
          ) : null}

          {canViewFinance && activeTab === 'finance' ? (
            <FinancePanel
              caseItem={caseItem}
              read={financeRead}
              capture={captureScreen}
              onAccessDenied={denyRegistryAccess}
              canExportPayments={canUseFinance && canExportPayments}
              onRecheck={value => {
                if (!financeRequest || !captureScreen()) return;
                if (value.status === 'denied') onFinanceAccess(false);
                setFinanceResult({ request: financeRequest, value });
              }}
              filters={financeFilters}
              onApply={setFinanceFilters}
              canExport={canExportFinance}
              onDownloadPower={power => void downloadDocument({ id: power.id, originalFileName: power.fileName })}
              onRetry={() => setFinanceReadAttempt(value => value + 1)}
              onOpenFinance={canUseFinance ? onOpenFinance : undefined}
              onCreateInvoice={createCaseInvoice}
              onCreatePayment={canUseFinance ? onCreatePayment : undefined}
            />
          ) : null}

          {activeTab === 'workOrder' && externalApprovalReadError ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <p role="alert">{externalApprovalReadError}</p>
              <button type="button" className="mt-1 font-semibold underline"
                onClick={() => setExternalApprovalReadAttempt(value => value + 1)}>
                Обновить сведения о согласовании
              </button>
            </div>
          ) : null}

          {activeTab === 'workOrder' && workOrderLoading ? <LoadingBlock label="Загрузка заказ-наряда..." /> : null}
          {activeTab === 'workOrder' && !workOrderLoading && workOrderReadError ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              {workOrderReadError}
              <button type="button" onClick={() => setWorkOrderReadAttempt(value => value + 1)} className="font-semibold underline">
                Повторить загрузку заказ-наряда
              </button>
            </div>
          ) : null}
          {activeTab === 'workOrder' && !workOrderLoading && !workOrderReadError ? (
            <WorkOrderPanel
              caseId={caseId}
              workOrder={workOrder}
              draft={workOrderDraft}
              itemDrafts={workOrderItemDrafts}
              newItemDraft={newWorkOrderItemDraft}
              responsibles={responsibles}
              savingHeader={savingWorkOrder}
              deletingHeader={deletingWorkOrder}
              savingItem={savingWorkOrderItem}
              deletingItemId={deletingWorkOrderItemId}
              creatingInvoice={childCaseOwner.kind === 'work-order:invoice'}
              creatingAct={childCaseOwner.kind === 'work-order:act'}
              creatingContract={childCaseOwner.kind === 'work-order:contract'}
              printing={workOrderPrintOwner.busy}
              generatingDocument={childCaseOwner.kind === 'work-order:generate'}
              approvalAction={workOrderApprovalAction}
              approvalComment={workOrderApprovalComment}
              externalApprovalAvailable={externalApprovalAvailable}
              externalApprovalReady={externalApprovalReady}
              canEditExternalApproval={canEdit}
              captureApprovalOwner={captureScreen}
              externalApprovalStatus={externalApprovalStatus}
              externalApprovalRecipientName={externalApprovalRecipientName ?? (caseItem.client?.name || caseItem.legalEntity?.shortName || '')}
              externalApprovalRecipientEmail={externalApprovalRecipientEmail ?? (caseItem.client?.email || caseItem.legalEntity?.email || '')}
              externalApprovalRecipientType={externalApprovalRecipientType}
              externalApprovalDeliveryChannel={externalApprovalDeliveryChannel}
              externalApprovalSaving={externalApprovalSaving}
              checkingExternalApprovalRevocation={!!unconfirmedApprovalRevocation}
              documents={documents}
              externalApprovalDocumentIds={externalApprovalDocumentIds}
              onDraftChange={setWorkOrderDraft}
              onItemDraftChange={(itemId, draft) => setWorkOrderItemDrafts((current) => ({ ...current, [itemId]: draft }))}
              onNewItemDraftChange={setNewWorkOrderItemDraft}
              onApprovalCommentChange={setWorkOrderApprovalComment}
              onExternalApprovalRecipientNameChange={setExternalApprovalRecipientName}
              onExternalApprovalRecipientEmailChange={setExternalApprovalRecipientEmail}
              onExternalApprovalRecipientTypeChange={type => {
                if (type === externalApprovalRecipientType) return;
                setExternalApprovalRecipientType(type);
                setExternalApprovalRecipientName(type === 'client' ? undefined : '');
                setExternalApprovalRecipientEmail(type === 'client' ? undefined : '');
              }}
              onExternalApprovalDeliveryChannelChange={setExternalApprovalDeliveryChannel}
              onExternalApprovalDocumentIdsChange={setExternalApprovalDocumentIds}
              onSendExternalApproval={sendExternalWorkOrderApproval}
              onRevokeExternalApproval={() => void revokeExternalWorkOrderApproval()}
              onSaveHeader={() => void saveWorkOrderHeader()}
              onDeleteHeader={() => void deleteWorkOrder()}
              onCreateInvoice={canUseFinance && canViewInvoices && canCreateInvoices ? () => void createFinancialDocumentFromWorkOrder('invoice') : undefined}
              onCreateAct={canUseFinance ? () => void createFinancialDocumentFromWorkOrder('act') : undefined}
              onCreateContract={canUseFinance ? () => void createFinancialDocumentFromWorkOrder('contract') : undefined}
              onPrint={() => void printWorkOrder()}
              onGenerateDocument={canEdit ? () => void generateWorkOrderDocument() : undefined}
              onSubmitApproval={() => void runWorkOrderApprovalAction('submit')}
              onApprove={() => void runWorkOrderApprovalAction('approve')}
              onRequestRevision={() => void runWorkOrderApprovalAction('revision')}
              onAddItem={() => void addWorkOrderItem()}
              onUpdateItem={(item) => void updateWorkOrderItem(item)}
              onDeleteItem={(item) => void deleteWorkOrderItem(item)}
            />
          ) : null}

          {activeTab === 'documents' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                <div>
                  <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Документы дела</h2>
                  <div className="mt-1 text-sm text-slate-500">Версии и шаблоны хранятся в истории документов дела.</div>
                </div>
                {canManageDocuments ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    <label className="text-sm font-medium text-slate-700">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Шаблон</span>
                      <SystemSelect
                        aria-label="Шаблон документа дела"
                        value={documentTemplateKey}
                        onChange={(event) => setDocumentTemplateKey(event.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 sm:w-56">
                        {availableDocumentTemplates.map((template) => (
                          <option key={template.key} value={template.key}>{template.label}</option>
                        ))}
                      </SystemSelect>
                    </label>
                    <button type="button" onClick={() => void generateDocument()} disabled={pageBusy || generatingDocument || availableDocumentTemplates.length === 0} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                      {generatingDocument ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} Сформировать
                    </button>
                  </div>
                ) : (
                  <div className="max-w-md rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                    Документы доступны только для просмотра. Загрузка, новые версии, генерация, изменение и удаление требуют права на редактирование дела.
                  </div>
                )}
              </div>
              {caseReadConfirmed.current ? (
                <CaseYandexFolderPanel key={childCaseOwner.scope} caseId={caseItem.id} owner={childCaseOwner}
                  canBind={canEdit && canBindYandexDiskFolder} canUpload={canManageDocuments}
                  onUploadChanged={(published) => {
                    setUploadRevision((value) => value + 1);
                    if (published) setDocumentReloadToken((value) => value + 1);
                  }} />
              ) : null}
              {canManageDocuments ? (
                <fieldset disabled={pageBusy} className="rounded-xl border border-slate-200 p-4">
                  <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Загрузить файл</h2>
                  <datalist id={documentTypeListId}>
                    {documentTypeOptions.map((type) => (
                      <option key={type} value={type} />
                    ))}
                  </datalist>
                  <div className="mt-4 grid gap-3 lg:grid-cols-2 2xl:grid-cols-[1fr_180px_180px_220px_220px_auto]">
                    <label className="text-sm font-medium text-slate-700">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Файл</span>
                      <input
                        aria-label="Файл документа"
                        type="file"
                        onChange={(event) => setDocumentFile(event.target.files?.[0] ?? null)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-blue-700"
                      />
                    </label>
                    <label className="text-sm font-medium text-slate-700">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Тип</span>
                      <input
                        aria-label="Тип документа"
                        list={documentTypeListId}
                        value={documentTypeDraft}
                        onChange={(event) => setDocumentTypeDraft(event.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        placeholder="Иск"
                      />
                    </label>
                    <label className="text-sm font-medium text-slate-700">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
                      <SystemSelect
                        aria-label="Статус документа"
                        value={documentStatusDraft}
                        onChange={(event) => setDocumentStatusDraft(event.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      >
                        <option value="">По умолчанию: Подготовлен</option>
                        {documentStatusOptions.map((status) => (
                          <option key={status} value={status}>{status}</option>
                        ))}
                      </SystemSelect>
                    </label>
                    <label className="text-sm font-medium text-slate-700">
                      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Источник</span>
                      <SystemSelect
                        aria-label="Источник документа"
                        value={documentSourceType}
                        onChange={(event) => {
                          setDocumentSourceType(event.target.value as DocumentSourceType);
                          setDocumentSourceId('');
                        }}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      >
                        <option value="case">Только дело</option>
                        {canViewTasks ? <option value="task">Задача</option> : null}
                        <option value="courtEvent">Судебное событие</option>
                        <option value="workOrder" disabled={!canUseWorkOrderAsSource}>Заказ-наряд</option>
                        {canViewFinance ? <option value="invoice" disabled={!canUseFinance || !financeDetail?.invoices.some(invoice => invoice.canOpen !== false)}>Счет</option> : null}
                        <option value="stage">Этап дела</option>
                      </SystemSelect>
                    </label>
                    {documentSourceType === 'stage' ? (
                      <label className="text-sm font-medium text-slate-700">
                        <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Этап</span>
                        <input
                          aria-label="Этап документа"
                          value={documentSourceStage}
                          onChange={(event) => setDocumentSourceStage(event.target.value)}
                          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          placeholder={caseItem.stage || 'pretrial'}
                        />
                      </label>
                    ) : (
                      <label className="text-sm font-medium text-slate-700">
                        <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Объект</span>
                        <SystemSelect
                          aria-label="Объект документа"
                          value={documentSourceReady ? documentSourceId : ''}
                          onChange={(event) => setDocumentSourceId(event.target.value)}
                          disabled={documentSourceType === 'case' || documentSourceType === 'workOrder' || documentSourceOptions.length === 0}
                          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400"
                        >
                          <option value="">{documentSourceType === 'case' ? 'Не требуется' : 'Выберите объект'}</option>
                          {documentSourceOptions.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </SystemSelect>
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={() => void uploadDocument()}
                      disabled={uploadingDocument || !documentSourceReady}
                      className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 md:self-end">
                      {uploadingDocument ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} Загрузить
                    </button>
                  </div>
                </fieldset>
              ) : null}
              {canManageDocuments ? <CaseDocumentUploadStatusPanel key={caseItem.id} caseId={caseItem.id} revision={uploadRevision}
                actionOwner={childCaseOwner}
                onPublished={(signal) => refreshPublishedDocuments(signal, captureScreen())} /> : null}
              {documentsLoading ? (
                <LoadingBlock label="Загрузка документов дела..." />
              ) : documentsLoadError ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                  Не удалось загрузить документы дела.
                  <button type="button" onClick={() => setDocumentReloadToken((value) => value + 1)} className="font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600">
                    Повторить загрузку документов
                  </button>
                </div>
              ) : (
                <DocumentList
                  key={`documents-${caseItem.id}`}
                  documents={documents}
                  clientId={caseItem.clientId ?? null}
                  downloadingDocumentId={downloadingDocumentId}
                  previewingDocumentId={previewingDocumentId}
                  sendingYandexDocumentId={sendingYandexDocumentId}
                  uploadingDocumentVersionId={uploadingDocumentVersionId}
                  updatingDocumentId={updatingDocumentId}
                  deletingDocumentId={deletingDocumentId}
                  documentTypeOptions={documentTypeOptions}
                  documentStatusOptions={documentStatusOptions}
                  canEdit={canManageDocuments}
                  canDelete={canDeleteDocuments}
                  canSendMessenger={canSendMessenger}
                  canSendToYandexDisk={canSendToYandexDisk}
                  actionOwner={childCaseOwner}
                  reading={documentReadOwner.busy}
                  mutating={pageBusy}
                  onPreview={(caseDocument) => void previewDocument(caseDocument)}
                  onDownload={(caseDocument) => void downloadDocument(caseDocument)}
                  onSendToYandexDisk={(caseDocument) => void sendDocumentToYandexDisk(caseDocument)}
                  onUploadVersion={(caseDocument, file) => void uploadDocumentVersion(caseDocument, file)}
                  onUpdate={(caseDocument, payload) => void updateDocument(caseDocument, payload)}
                  onDelete={(caseDocument) => void deleteDocument(caseDocument)}
                />
              )}
            </div>
          ) : null}

          {activeTab === 'conversation' ? (
            <div className="space-y-4">
              {canViewTasks && (
                <div role="group" aria-label="Источник переписки" className="flex flex-wrap gap-2">
                  {(['case', 'tasks', 'all'] as const).map(source => (
                    <button key={source} type="button" aria-pressed={conversationSource === source}
                      onClick={() => changeConversationSource(source)}
                      className={`rounded-lg border px-3 py-2 text-sm font-medium ${conversationSource === source
                        ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                      {{ case: 'По делу', tasks: 'По задачам', all: 'Все сообщения' }[source]}
                    </button>
                  ))}
                </div>
              )}
              {conversationSource !== 'tasks' && (canEdit ? (
                <section className="rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Внутренняя переписка</h2>
                      <p className="mt-1 text-sm text-slate-500">Сообщения видны в контексте этого дела и не смешиваются с общим центром уведомлений.</p>
                    </div>
                    <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600">
                      <MessageSquare className="h-4 w-4" /> {conversationSource === 'all' ? 'Сообщение по делу' : conversation.length}
                    </span>
                  </div>
                  <textarea
                    disabled={addingConversationEntry} aria-label="Сообщение во внутреннюю переписку дела"
                    value={conversationDraft}
                    onChange={(event) => setConversationDraft(event.target.value)}
                    maxLength={2000}
                    rows={4}
                    className="mt-4 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder="Напишите короткое рабочее сообщение по делу для коллег."
                  />
                  {conversationFiles.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {conversationFiles.map((file) => (
                        <span key={`${file.name}-${file.size}-${file.lastModified}`} className="inline-flex max-w-full items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-600">
                          <FileText className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{file.name}</span>
                          <span className="shrink-0 text-slate-400">{formatFileSize(file.size)}</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      id="case-conversation-files"
                      disabled={addingConversationEntry} aria-label="Файлы к сообщению"
                      type="file"
                      multiple
                      className="sr-only"
                      onChange={(event) => setConversationFiles(Array.from(event.target.files ?? []))}
                    />
                    <label
                      htmlFor="case-conversation-files"
                      className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                      <Paperclip className="h-4 w-4" /> Файлы
                    </label>
                    {conversationFiles.length > 0 ? (
                      <button
                        type="button"
                        disabled={addingConversationEntry} onClick={() => setConversationFiles([])}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-500 hover:bg-slate-50">
                        <X className="h-4 w-4" /> Очистить
                      </button>
                    ) : null}
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-400">{conversationDraft.length}/2000</span>
                    <button
                      type="button"
                      onClick={() => void addConversationEntry()}
                      disabled={addingConversationEntry || !conversationDraft.trim()}
                      className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                      {addingConversationEntry ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Отправить
                    </button>
                  </div>
                </section>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">Переписка доступна только для просмотра.</div>
              ))}
              {canViewTasks && conversationSource !== 'case' ? (
                <CaseTaskConversation key={conversationSource} caseId={caseId}
                  initialPosition={conversationPosition.current?.source === conversationSource ? conversationPosition.current : undefined}
                  initialFilters={retainedConversation.filters} initialSearchDraft={retainedConversation.draft}
                  onFiltersApplied={filters => { if (captureScreen()) retainedConversation.filters = filters; }}
                  onSearchDraftChange={draft => {
                    if (!captureScreen()) return;
                    retainedConversation.draft = draft;
                    if (retainedConversation.returnPosition) {
                      retainedConversation.returnPosition = { ...retainedConversation.returnPosition, searchDraft: draft };
                    }
                  }}
                  onPositionApplied={filters => {
                    if (!conversationPosition.current || !captureScreen()) return;
                    retainedConversation.filters = filters;
                    retainedConversation.draft = conversationPosition.current.searchDraft;
                    retainedConversation.returnPosition = conversationPosition.current;
                    conversationPosition.current = undefined;
                  }}
                  onReturnPositionChange={saveConversationReturnPosition}
                  includeCaseMessages={conversationSource === 'all'} timeZoneId={caseTimeZoneId}
                  publication={conversationSource === 'all' ? conversationPublication : undefined}
                  onOpenTask={onOpenTask} onOpenTaskChat={onOpenTaskChat}
                  onDownloadCaseFile={file => void downloadConversationAttachment(file)} />
              ) : conversationLoading ? (
                <LoadingBlock label="Загрузка переписки по делу..." />
              ) : conversationError ? (
                <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  <p>Не удалось загрузить переписку по делу.</p>
                  <button type="button" className="mt-2 font-semibold underline" onClick={() => setConversationAttempt(attempt => attempt + 1)}>
                    Повторить загрузку переписки
                  </button>
                </div>
              ) : conversation.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">Внутренней переписки по делу пока нет.</div>
              ) : (
                <ConversationTimeline entries={conversation} downloadingDocumentId={downloadingDocumentId} onDownload={(attachment) => void downloadConversationAttachment(attachment)} />
              )}
            </div>
          ) : null}

          {activeTab === 'history' ? (
            <div className="space-y-3">
              <section className="rounded-xl border border-slate-200 p-4">
                <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Комментарий к делу</h2>
                <textarea
                  aria-label="Комментарий по истории дела"
                  value={historyDraft}
                  onChange={(event) => setHistoryDraft(event.target.value)}
                  maxLength={2000}
                  rows={4}
                  className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  placeholder="Зафиксируйте решение, звонок, внутреннее пояснение или договоренность."
                />
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-400">{historyDraft.length}/2000</span>
                  <button
                    type="button"
                    onClick={() => void addHistoryEntry()}
                    disabled={addingHistoryEntry || !historyDraft.trim()}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
                    {addingHistoryEntry ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Добавить комментарий
                  </button>
                </div>
              </section>
              {!timeline ? (
                <LoadingBlock label="Загрузка истории дела..." />
              ) : timeline.status !== 'ready' ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  <span>{timeline.status === 'denied' ? 'История дела недоступна. Проверьте доступ к делу.' : 'Не удалось загрузить историю дела.'}</span>
                  <button type="button" className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold"
                    onClick={() => { if (captureScreen()) setTimelineReadAttempt(value => value + 1); }}>
                    Повторить загрузку истории
                  </button>
                </div>
              ) : timeline.entries.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">История по делу пока не заполнена.</div>
              ) : (
                <HistoryTimeline entries={timeline.entries} />
              )}
            </div>
          ) : null}
            {canEdit ? (
              <details ref={caseManagementRef} key={caseItem.id} className="group rounded-xl border border-slate-200 bg-white p-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-slate-800 [&::-webkit-details-marker]:hidden">
                  Управление делом <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 group-open:rotate-180" />
                </summary>
                <div className="mt-3 grid items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  <label className="flex h-full flex-col justify-between gap-1 text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
                    <SystemSelect
                      aria-label="Статус дела"
                      disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                      value={statusDraft}
                      onChange={(event) => setStatusDraft(event.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                      {CASE_STATUS_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </SystemSelect>
                  </label>
                  <label className="flex h-full flex-col justify-between gap-1 text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Стадия</span>
                    <input
                      aria-label="Стадия дела"
                      disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                      value={stageDraft}
                      onChange={(event) => setStageDraft(event.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      placeholder="Например: судебное производство"
                    />
                  </label>
                  <label className="flex h-full flex-col justify-between gap-1 text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Приоритет</span>
                    <SystemSelect
                      aria-label="Приоритет дела"
                      disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                      value={priorityDraft}
                      onChange={(event) => setPriorityDraft(event.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                      {CASE_PRIORITY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </SystemSelect>
                  </label>
                  <label className="flex h-full flex-col justify-between gap-1 text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Ответственный</span>
                    <SystemSelect
                      aria-label="Ответственный по делу"
                      disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                      value={responsibleDraft}
                      onChange={(event) => setResponsibleDraft(event.target.value)}
                      className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                      <option value="">Не выбран</option>
                      {responsibles.map((responsible) => (
                        <option key={responsible.id} value={responsible.id}>{responsible.fullName}</option>
                      ))}
                    </SystemSelect>
                  </label>
                  <label className="flex h-full min-h-[58px] flex-col justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
                    <span className="mb-2 block text-xs uppercase tracking-[0.12em] text-slate-400">Доступ</span>
                    <span className="inline-flex items-center gap-2">
                      <SystemCheckbox
                        type="checkbox"
                        aria-label="Скрыть дело от исполнителя"
                        disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                        checked={hiddenFromExecutorDraft}
                        onChange={(event) => setHiddenFromExecutorDraft(event.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Скрыть от исполнителя
                    </span>
                  </label>
                  <label className="flex h-full min-h-[58px] flex-col justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
                    <span className="mb-2 block text-xs uppercase tracking-[0.12em] text-slate-400">Автоконтроль</span>
                    <span className="inline-flex items-center gap-2">
                      <SystemCheckbox
                        type="checkbox"
                        aria-label="Учитывать дело в автоконтроле"
                        disabled={!canEdit || childCaseOwner.busy || caseTaskBulkBusy || !caseReadConfirmed.current}
                        checked={inactivityRemindersDraft}
                        onChange={(event) => void changeHeaderInactivityReminders(event.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Включен
                    </span>
                    {!inactivityRemindersDraft && inactivityRemindersDisabledReasonDraft ? (
                      <span className="mt-1 text-xs font-normal text-amber-700">
                        {inactivityRemindersDisabledReasonDraft}
                      </span>
                    ) : null}
                  </label>
                  <button
                    type="button"
                    onClick={() => void saveHeaderChanges()}
                    disabled={!canEdit || savingHeader || childCaseOwner.busy || !caseReadConfirmed.current}
                    className="inline-flex h-full min-h-[58px] items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
                    {savingHeader ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить
                  </button>
                </div>
                <div className="mt-3">
                  <ClientPortalAccessPanel
                    key={caseItem.id}
                    caseItem={caseItem}
                    documents={documents}
                    canPreview={canPreviewClientPortal}
                  />
                </div>
              </details>
            ) : null}
          </div>
        </div>
        <aside ref={caseShortcutsRef} tabIndex={-1} className="min-w-0 space-y-3 focus:outline-none">
          <fieldset disabled={caseTaskBulkBusy} className="min-w-0">
            <CaseQuickAccess
              tabs={visibleDetailTabs}
              activeTab={activeTab}
              taskHint={taskHint}
              onSelect={(tab) => {
                setActiveTab(tab);
                caseTabContentRef.current?.focus();
              }}
            />
          </fieldset>
          <CaseClientDetails
            caseItem={caseItem}
            canRevealSensitive={canRevealCaseSensitiveData}
            onOpenClient={onOpenClient}
            onOpenLegalEntity={onOpenLegalEntity}
            onOpenFinance={canUseFinance ? onOpenFinance : undefined}
            onCreateInvoice={createCaseInvoice}
            onCreatePayment={canUseFinance ? onCreatePayment : undefined}
          />
        </aside>
      </div>
      {documentPreview ? (
        <DocumentPreviewModal
          preview={documentPreview}
          onClose={() => setDocumentPreview(null)}
          onDownload={() => void downloadDocument(documentPreview.document)}
        />
      ) : null}
    </div>
  );
}

function CaseEditPage({
  actionOwner,
  caseItem,
  draft,
  documents,
  responsibles,
  saving,
  requiresRefresh,
  onReload,
  error,
  canViewFinance,
  onBack,
  onChange,
  onSave,
  onWritUploaded,
  uploadRevision,
  onUploadAttemptSettled,
  onUploadPublished,
}: {
  actionOwner: CaseOperationParent;
  caseItem: ClientCase;
  draft: CaseEditDraft;
  documents: ClientCaseDocument[];
  responsibles: ActResponsible[];
  saving: boolean;
  requiresRefresh: boolean;
  onReload: () => void;
  error: string | null;
  canViewFinance: boolean;
  onBack: () => void;
  onChange: (draft: CaseEditDraft) => void;
  onSave: () => void;
  onWritUploaded: (signal: AbortSignal) => Promise<void>;
  uploadRevision: number;
  onUploadAttemptSettled: () => void;
  onUploadPublished: (signal: AbortSignal) => Promise<void>;
}) {
  const hearingTimeZoneHelpId = useId();
  const draftTimeZoneLabel = USER_TIME_ZONE_OPTIONS.find(option => option.value === draft.timeZoneId)?.label ?? draft.timeZoneId;
  const setField = <K extends keyof CaseEditDraft>(key: K, value: CaseEditDraft[K]) => {
    onChange({ ...draft, [key]: value });
  };

  return (
    <div id="case-edit-form" className="min-h-screen bg-slate-50 px-4 py-6 sm:px-6 lg:px-8">
      <div className="w-full max-w-none space-y-5">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                <ArrowLeft className="h-4 w-4" /> Карточка дела
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1 text-sm font-semibold text-blue-700">
                  <Briefcase className="h-4 w-4" /> {caseItem.caseNumber || `#${caseItem.id}`}
                </span>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-700">Редактирование</span>
              </div>
              <h1 className="mt-3 text-3xl font-bold text-slate-900">Редактирование дела</h1>
              <p className="mt-2 max-w-3xl text-sm text-slate-600">{caseItem.title || 'Без названия'}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                disabled={saving}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <X className="h-4 w-4" /> Отмена
              </button>
              <button
                type="button"
                onClick={onSave}
                disabled={saving || requiresRefresh}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить дело
              </button>
            </div>
          </div>
        </div>

        {error ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}
        {requiresRefresh && !saving ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Обновите данные дела перед следующим сохранением. Черновик останется в редакторе. <button type="button" onClick={onReload} className="ml-2 font-semibold underline">Обновить данные дела</button></div> : null}

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(360px,0.85fr)]">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Основные данные</h2>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <label className="md:col-span-2 text-sm font-medium text-slate-700">
                Название дела <span className="text-rose-500">*</span>
                <input
                  aria-label="Название дела"
                  value={draft.title}
                  onChange={(event) => setField('title', event.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </label>
              <label className="md:col-span-2 text-sm font-medium text-slate-700">
                Описание
                <textarea
                  aria-label="Описание дела"
                  value={draft.description}
                  onChange={(event) => setField('description', event.target.value)}
                  rows={3}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Номер дела
                <input value={draft.caseNumber} onChange={(event) => setField('caseNumber', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Тип дела
                <input value={draft.caseType} onChange={(event) => setField('caseType', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Статус
                <SystemSelect aria-label="Статус дела" value={draft.status} onChange={(event) => setField('status', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm">
                  {CASE_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700">
                Приоритет
                <SystemSelect aria-label="Приоритет дела" value={draft.priority} onChange={(event) => setField('priority', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm">
                  {CASE_PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </SystemSelect>
              </label>
              <label className="md:col-span-2 text-sm font-medium text-slate-700">
                Стадия
                <input value={draft.stage} onChange={(event) => setField('stage', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" placeholder="Например: судебное производство" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Ответственный
                <SystemSelect aria-label="Ответственный" value={draft.responsibleUserId} onChange={(event) => setField('responsibleUserId', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm">
                  <option value="">Не выбран</option>
                  {responsibles.map((responsible) => <option key={responsible.id} value={responsible.id}>{responsible.fullName}</option>)}
                </SystemSelect>
              </label>
              {canViewFinance ? (
                <label className="text-sm font-medium text-slate-700">
                  Сумма гонорара
                  <input aria-label="Сумма гонорара" type="number" value={draft.feeAmount} onChange={(event) => setField('feeAmount', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
                </label>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Сроки и доступ</h2>
            <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-1">
              <label className="text-sm font-medium text-slate-700">
                Дата начала
                <SystemDateInput type="date" value={draft.startDate} onChange={(event) => setField('startDate', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Срок
                <SystemDateInput type="date" value={draft.dueDate} onChange={(event) => setField('dueDate', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
              </label>
              <label className="flex min-h-[58px] items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
                <SystemCheckbox type="checkbox" checked={draft.isHiddenFromExecutor} onChange={(event) => setField('isHiddenFromExecutor', event.target.checked)} className="h-4 w-4 rounded border-slate-300 text-blue-600" />
                Скрыть от исполнителя
              </label>
              <label className="flex min-h-[58px] items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">
                <SystemCheckbox
                  type="checkbox"
                  checked={draft.inactivityRemindersEnabled}
                  onChange={(event) => {
                    setField('inactivityRemindersEnabled', event.target.checked);
                    if (event.target.checked) setField('inactivityRemindersDisabledReason', '');
                  }}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                Автоконтроль включен
              </label>
              {!draft.inactivityRemindersEnabled ? (
                <label className="text-sm font-medium text-slate-700">
                  Причина выключения автоконтроля
                  <textarea
                    required
                    aria-label="Причина выключения автоконтроля"
                    value={draft.inactivityRemindersDisabledReason}
                    onChange={(event) => setField('inactivityRemindersDisabledReason', event.target.value)}
                    className="mt-1 min-h-20 w-full rounded-lg border border-amber-200 px-3 py-2 text-sm"
                  />
                </label>
              ) : null}
            </div>
          </section>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Суд и участники процесса</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <label className="text-sm font-medium text-slate-700">Наша роль в деле
              <SystemSelect aria-label="Наша роль в деле" value={draft.ourCourtRole} onChange={(event) => setField('ourCourtRole', event.target.value as NonNullable<ClientCase['ourCourtRole']>)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm"><option value="">Не указана</option><option value="claimant">Истец</option><option value="respondent">Ответчик</option><option value="third-party">Третье лицо</option></SystemSelect>
            </label>
            <label className="text-sm font-medium text-slate-700">
              Суд
              <input value={draft.courtName} onChange={(event) => setField('courtName', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              № в суде
              <input value={draft.courtCaseNumber} onChange={(event) => setField('courtCaseNumber', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Заседание
              <SystemDateInput aria-label="Заседание" aria-describedby={hearingTimeZoneHelpId} type="datetime-local" value={draft.nextHearingAt} onChange={(event) => setField('nextHearingAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
              <span id={hearingTimeZoneHelpId} className="mt-1 block text-xs font-normal text-slate-500">Часовой пояс формы: {draftTimeZoneLabel}. Сохраняется до закрытия редактора.</span>
            </label>
            <label className="md:col-span-2 xl:col-span-3 text-sm font-medium text-slate-700">
              Ссылка на источник
              <input value={draft.courtUrl} onChange={(event) => setField('courtUrl', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Истец
              <input value={draft.claimant} onChange={(event) => setField('claimant', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">ИНН истца
              <input aria-label="ИНН истца" inputMode="numeric" maxLength={12} value={draft.claimantInn} onChange={(event) => setField('claimantInn', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">ОГРН/ОГРНИП истца
              <input aria-label="ОГРН/ОГРНИП истца" inputMode="numeric" maxLength={15} value={draft.claimantOgrn} onChange={(event) => setField('claimantOgrn', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Ответчик
              <input value={draft.defendant} onChange={(event) => setField('defendant', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">ИНН ответчика
              <input aria-label="ИНН ответчика" inputMode="numeric" maxLength={12} value={draft.defendantInn} onChange={(event) => setField('defendantInn', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">ОГРН/ОГРНИП ответчика
              <input aria-label="ОГРН/ОГРНИП ответчика" inputMode="numeric" maxLength={15} value={draft.defendantOgrn} onChange={(event) => setField('defendantOgrn', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Судья
              <input value={draft.judgeName} onChange={(event) => setField('judgeName', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Третьи лица
              <input value={draft.thirdParties} onChange={(event) => setField('thirdParties', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Представители
              <input value={draft.representatives} onChange={(event) => setField('representatives', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              Зал суда
              <input value={draft.courtroom} onChange={(event) => setField('courtroom', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="md:col-span-2 xl:col-span-3 text-sm font-medium text-slate-700">
              Контакты секретаря
              <input value={draft.courtSecretaryContacts} onChange={(event) => setField('courtSecretaryContacts', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Судебные суммы</h2>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="text-sm font-medium text-slate-700">Сумма иска, ₽
              <input aria-label="Сумма иска" inputMode="decimal" value={draft.courtClaimAmount} onChange={(event) => setField('courtClaimAmount', event.target.value)} placeholder="Не указана" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">Присуждено судом, ₽
              <input aria-label="Присуждено судом" inputMode="decimal" value={draft.courtAwardedAmount} onChange={(event) => setField('courtAwardedAmount', event.target.value)} placeholder="Не указано" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">Госпошлина, ₽
              <input aria-label="Госпошлина по делу" inputMode="decimal" value={draft.courtStateFeeAmount} onChange={(event) => setField('courtStateFeeAmount', event.target.value)} placeholder="Не указана" className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">Заполняется вручную; не влияет на гонорар и счета клиента. Пустое поле означает «не указано».</p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Процессуальные даты</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <label className="text-sm font-medium text-slate-700">Иск подан<SystemDateInput type="date" value={draft.claimFiledAt} onChange={(event) => setField('claimFiledAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
            <label className="text-sm font-medium text-slate-700">Зарегистрирован судом<SystemDateInput aria-label="Дата регистрации в суде" type="date" value={draft.courtRegisteredAt} onChange={(event) => setField('courtRegisteredAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
            <label className="text-sm font-medium text-slate-700">Решение суда<SystemDateInput type="date" value={draft.courtDecisionAt} onChange={(event) => setField('courtDecisionAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
            <label className="text-sm font-medium text-slate-700">Решение вступило в силу<SystemDateInput aria-label="Дата вступления решения в силу" type="date" value={draft.courtDecisionEffectiveAt} onChange={(event) => setField('courtDecisionEffectiveAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /><span className="mt-1 block text-xs font-normal text-slate-500">Дата указывается вручную; CRM её не рассчитывает.</span></label>
            <div><label className="text-sm font-medium text-slate-700">Исполнительный лист получен<SystemDateInput aria-label="Дата получения исполнительного листа" type="date" value={draft.executiveWritReceivedAt} onChange={(event) => setField('executiveWritReceivedAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label><div className="mt-2"><ExecutiveWritDocumentUpload actionOwner={actionOwner} caseId={caseItem.id} canUpload documents={documents} onUploaded={onWritUploaded} onAttemptSettled={onUploadAttemptSettled} /></div></div>
            <div className="md:col-span-2"><CaseDocumentUploadStatusPanel key={caseItem.id} caseId={caseItem.id} revision={uploadRevision} actionOwner={actionOwner} onPublished={onUploadPublished} /></div>
            <div className="rounded-lg border border-blue-100 bg-blue-50/40 p-3">
              <label className="text-sm font-medium text-slate-700">Исполнительный лист подан<SystemDateInput aria-label="Дата подачи исполнительного листа" type="date" value={draft.executiveWritSubmittedAt} onChange={(event) => setField('executiveWritSubmittedAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
              <label className="mt-2 block text-sm font-medium text-slate-700">Куда подан<select aria-label="Куда подан исполнительный лист" value={draft.executiveWritSubmittedTo} onChange={(event) => setField('executiveWritSubmittedTo', event.target.value as 'fssp' | 'bank' | '')} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm"><option value="">Выберите адресата</option><option value="fssp">ФССП</option><option value="bank">Банк</option></select></label>
              <p className="mt-1 text-xs text-slate-500">После сохранения задача на подачу завершится. Для отмены отметки очистите дату.</p>
            </div>
            <label className="text-sm font-medium text-slate-700">Апелляция<SystemDateInput type="date" value={draft.appealDeadlineAt} onChange={(event) => setField('appealDeadlineAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
            <label className="text-sm font-medium text-slate-700">Кассация<SystemDateInput type="date" value={draft.cassationDeadlineAt} onChange={(event) => setField('cassationDeadlineAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
            <label className="text-sm font-medium text-slate-700">Возражения<SystemDateInput type="date" value={draft.objectionDeadlineAt} onChange={(event) => setField('objectionDeadlineAt', event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" /></label>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Рабочие материалы</h2>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <div>
              <label className="text-sm font-medium text-slate-700">
                Стратегия и план действий
                <textarea value={draft.strategy} onChange={(event) => setField('strategy', event.target.value)} rows={6} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <CasePositionTemplatePicker actionOwner={actionOwner} caseId={caseItem.id} text={draft.strategy} onChange={(value) => setField('strategy', value)} />
            </div>
            <label className="text-sm font-medium text-slate-700">
              Документы
              <textarea value={draft.documentsSummary} onChange={(event) => setField('documentsSummary', event.target.value)} rows={6} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              История событий
              <textarea value={draft.eventHistory} onChange={(event) => setField('eventHistory', event.target.value)} rows={6} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
          </div>
        </section>

        <div className="sticky bottom-0 -mx-4 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-8px_20px_rgba(15,23,42,0.08)] backdrop-blur sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onBack} disabled={saving} className="h-10 rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              Отмена
            </button>
            <button type="button" onClick={onSave} disabled={saving || requiresRefresh} className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить дело
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function getTimelineEntryMeta(entry: ClientCaseTimelineEntry): { label: string; className: string } {
  const text = entry.text.toLowerCase();
  if (text.includes('комментар')) {
    return { label: 'Комментарий', className: 'bg-blue-50 text-blue-700' };
  }
  if (text.includes('статус') || text.includes('массовое изменение') || text.includes('измен')) {
    return { label: 'Изменение', className: 'bg-amber-50 text-amber-700' };
  }
  if (text.includes('суд') || text.includes('проверка судеб')) {
    return { label: 'Суд', className: 'bg-cyan-50 text-cyan-700' };
  }
  if (text.includes('документ') || text.includes('файл')) {
    return { label: 'Документ', className: 'bg-violet-50 text-violet-700' };
  }
  return { label: 'Событие', className: 'bg-slate-100 text-slate-700' };
}

function HistoryTimeline({ entries }: { entries: ClientCaseTimelineEntry[] }) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Хронология дела</h2>
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500">
          {formatRussianCount(entries.length, ['запись', 'записи', 'записей'])}
        </span>
      </div>
      <div className="space-y-0">
        {entries.map((entry, index) => {
          const meta = getTimelineEntryMeta(entry);
          return (
            <div key={entry.id} className="grid grid-cols-[28px_1fr] gap-3">
              <div className="relative flex justify-center">
                <span className="mt-1 h-3 w-3 rounded-full border-2 border-white bg-blue-500 shadow ring-2 ring-blue-100" />
                {index < entries.length - 1 ? <span className="absolute top-5 bottom-0 w-px bg-slate-200" /> : null}
              </div>
              <article className="pb-4">
                <div className="rounded-lg border border-slate-100 bg-white p-3 shadow-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${meta.className}`}>{meta.label}</span>
                    {entry.occurredAt ? <span className="text-xs text-slate-400">{formatRuDateTime(entry.occurredAt)}</span> : null}
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">{entry.text}</p>
                </div>
              </article>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ConversationTimeline({
  entries,
  downloadingDocumentId,
  onDownload,
}: {
  entries: ClientCaseConversationEntry[];
  downloadingDocumentId?: number | null;
  onDownload: (attachment: ClientCaseConversationAttachment) => void;
}) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Лента переписки</h2>
        <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
          {formatRussianCount(entries.length, ['сообщение', 'сообщения', 'сообщений'])}
        </span>
      </div>
      <div className="space-y-3">
        {entries.map((entry) => (
          <article key={entry.id} className="rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 text-blue-700">
                  <MessageSquare className="h-4 w-4" />
                </span>
                <div>
                  <div className="text-sm font-semibold text-slate-900">{entry.authorName || 'Сотрудник'}</div>
                  {entry.occurredAt ? <div className="text-xs text-slate-400">{formatRuDateTime(entry.occurredAt)}</div> : null}
                </div>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${entry.kind === 'comment' ? 'bg-slate-100 text-slate-600' : 'bg-blue-50 text-blue-700'}`}>
                {entry.kind === 'comment' ? 'Комментарий' : 'Сообщение'}
              </span>
            </div>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{entry.text}</p>
            {entry.attachments?.length ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {entry.attachments.map((attachment) => (
                  <button
                    key={attachment.documentId}
                    type="button"
                    onClick={() => onDownload(attachment)}
                    className="inline-flex max-w-full items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                    aria-label={`Скачать вложение ${attachment.fileName}`}>
                    <FileText className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 truncate">{attachment.fileName || `Документ #${attachment.documentId}`}</span>
                    <span className="shrink-0 text-slate-400">{formatFileSize(attachment.sizeBytes)}</span>
                    {downloadingDocumentId === attachment.documentId ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}

function CaseClientDetails({
  caseItem,
  canRevealSensitive,
  onOpenClient,
  onOpenLegalEntity,
  onOpenFinance,
  onCreateInvoice,
  onCreatePayment,
}: {
  caseItem: ClientCase;
  canRevealSensitive: boolean;
  onOpenClient?: (clientId: number, caseId?: number) => void;
  onOpenLegalEntity?: (legalEntityId: number, caseId?: number) => void;
  onOpenFinance?: (caseItem: ClientCase) => void;
  onCreateInvoice?: (caseItem: ClientCase) => void;
  onCreatePayment?: (caseItem: ClientCase) => void;
}) {
  const [showSensitive, setShowSensitive] = useState(false);
  const phone = getOwnerPhone(caseItem);
  const email = getOwnerEmail(caseItem);
  const inn = getOwnerInn(caseItem);
  const address = getOwnerAddress(caseItem);
  const hasSensitive = Boolean(phone || email || inn || address);
  const sensitiveVisible = canRevealSensitive && showSensitive;
  const legalEntityId = caseItem.legalEntityId ?? caseItem.client?.legalEntityId ?? caseItem.client?.legalEntity?.id ?? null;

  return (
    <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Клиент по делу</div>
          <h2 className="mt-2 break-words text-lg font-semibold text-slate-900">{getOwnerName(caseItem)}</h2>
          <div className="mt-2 inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">{getOwnerStatus(caseItem)}</div>
        </div>
        {canRevealSensitive && hasSensitive ? (
          <button
            type="button"
            onClick={() => setShowSensitive((value) => !value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100">
            {showSensitive ? 'Скрыть' : 'Показать'}
          </button>
        ) : (
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
            <LockKeyhole className="h-3.5 w-3.5" /> Скрыто по роли
          </div>
        )}
      </div>

      <dl className="mt-4 space-y-3 text-sm">
        <ClientSidebarRow label="Телефон" value={sensitiveVisible ? (phone || '—') : maskSensitiveValue(phone)} />
        <ClientSidebarRow label="Email" value={sensitiveVisible ? (email || '—') : maskSensitiveValue(email, 6)} />
        <ClientSidebarRow label="ИНН" value={sensitiveVisible ? (inn || '—') : maskSensitiveValue(inn)} />
        <ClientSidebarRow label="Адрес" value={sensitiveVisible ? (address || '—') : maskSensitiveValue(address, 0)} />
        <ClientSidebarRow label="Организация" value={getOwnerOrganization(caseItem)} />
        <ClientSidebarRow label="Ответственный" value={getResponsibleName(caseItem)} />
      </dl>

      <div className="mt-4 grid gap-2">
        {phone && sensitiveVisible ? (
          <a href={`tel:${phone}`} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
            <Phone className="h-4 w-4" /> Позвонить
          </a>
        ) : null}
        {email && sensitiveVisible ? (
          <a href={`mailto:${email}`} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
            <Mail className="h-4 w-4" /> Написать email
          </a>
        ) : null}
        {caseItem.clientId && onOpenClient ? (
          <button
            type="button"
            onClick={() => onOpenClient(caseItem.clientId!, caseItem.id)}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">
            <ExternalLink className="h-4 w-4" /> Карточка клиента
          </button>
        ) : null}
        {legalEntityId && onOpenLegalEntity ? (
          <button
            type="button"
            onClick={() => onOpenLegalEntity(legalEntityId, caseItem.id)}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
            <ExternalLink className="h-4 w-4" /> Юрлицо
          </button>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          {onCreateInvoice ? (
            <button
              type="button"
              onClick={() => onCreateInvoice(caseItem)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100">
              <FilePlus2 className="h-4 w-4" /> Счет
            </button>
          ) : null}
          {onCreatePayment ? (
            <button
              type="button"
              onClick={() => onCreatePayment(caseItem)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100">
              <WalletCards className="h-4 w-4" /> Платеж
            </button>
          ) : null}
        </div>
        {onOpenFinance ? (
          <button
            type="button"
            onClick={() => onOpenFinance(caseItem)}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
            <WalletCards className="h-4 w-4" /> Финансы дела
          </button>
        ) : null}
      </div>
    </section>
  );
}

function ClientSidebarRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{label}</dt>
      <dd className="mt-1 break-words font-medium text-slate-800">{value || '—'}</dd>
    </div>
  );
}

function InfoPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{label}</div>
      <div className="mt-1 break-words font-medium text-slate-800">{value}</div>
    </div>
  );
}

function canAttachToExternalWorkOrder(document: ClientCaseDocument) {
  const extension = document.originalFileName.toLocaleLowerCase('ru').match(/\.[^.]+$/)?.[0] ?? '';
  const contentType = document.contentType.toLocaleLowerCase('en-US');
  return [
    ['application/pdf', '.pdf'],
    ['image/jpeg', '.jpg'],
    ['image/jpeg', '.jpeg'],
    ['image/png', '.png'],
    ['text/plain', '.txt'],
    ['application/msword', '.doc'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
    ['application/vnd.ms-excel', '.xls'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ].some(([type, suffix]) => contentType === type && extension === suffix);
}

function WorkOrderPanel({
  caseId,
  workOrder,
  draft,
  itemDrafts,
  newItemDraft,
  responsibles,
  savingHeader,
  deletingHeader,
  savingItem,
  deletingItemId,
  creatingInvoice,
  creatingAct,
  creatingContract,
  printing,
  generatingDocument,
  approvalAction,
  approvalComment,
  externalApprovalAvailable,
  externalApprovalReady,
  canEditExternalApproval,
  captureApprovalOwner,
  externalApprovalStatus,
  externalApprovalRecipientName,
  externalApprovalRecipientEmail,
  externalApprovalRecipientType,
  externalApprovalDeliveryChannel,
  externalApprovalSaving,
  checkingExternalApprovalRevocation,
  documents,
  externalApprovalDocumentIds,
  onDraftChange,
  onItemDraftChange,
  onNewItemDraftChange,
  onApprovalCommentChange,
  onExternalApprovalRecipientNameChange,
  onExternalApprovalDocumentIdsChange,
  onExternalApprovalRecipientEmailChange,
  onExternalApprovalRecipientTypeChange,
  onExternalApprovalDeliveryChannelChange,
  onSendExternalApproval,
  onRevokeExternalApproval,
  onSaveHeader,
  onDeleteHeader,
  onCreateInvoice,
  onCreateAct,
  onCreateContract,
  onPrint,
  onGenerateDocument,
  onSubmitApproval,
  onApprove,
  onRequestRevision,
  onAddItem,
  onUpdateItem,
  onDeleteItem,
}: {
  caseId: number;
  workOrder: ClientCaseWorkOrder | null;
  draft: WorkOrderHeaderDraft;
  itemDrafts: Record<number, WorkOrderItemDraft>;
  newItemDraft: WorkOrderItemDraft;
  responsibles: ActResponsible[];
  savingHeader: boolean;
  deletingHeader: boolean;
  savingItem: boolean;
  deletingItemId: number | null;
  creatingInvoice: boolean;
  creatingAct: boolean;
  creatingContract: boolean;
  printing: boolean;
  generatingDocument: boolean;
  approvalAction: 'submit' | 'approve' | 'revision' | null;
  approvalComment: string;
  externalApprovalAvailable: boolean;
  externalApprovalReady: boolean;
  canEditExternalApproval: boolean;
  captureApprovalOwner: () => DocumentDeliveryRead | null;
  externalApprovalStatus: ExternalWorkOrderApprovalStatus | null;
  externalApprovalRecipientName: string;
  externalApprovalRecipientEmail: string;
  externalApprovalRecipientType: 'client' | 'representative';
  externalApprovalDeliveryChannel: 'email' | 'email_and_max';
  externalApprovalSaving: boolean;
  checkingExternalApprovalRevocation: boolean;
  documents: ClientCaseDocument[];
  externalApprovalDocumentIds: number[];
  onDraftChange: (draft: WorkOrderHeaderDraft) => void;
  onItemDraftChange: (itemId: number, draft: WorkOrderItemDraft) => void;
  onNewItemDraftChange: (draft: WorkOrderItemDraft) => void;
  onApprovalCommentChange: (value: string) => void;
  onExternalApprovalRecipientNameChange: (value: string) => void;
  onExternalApprovalDocumentIdsChange: (value: number[]) => void;
  onExternalApprovalRecipientEmailChange: (value: string) => void;
  onExternalApprovalRecipientTypeChange: (value: 'client' | 'representative') => void;
  onExternalApprovalDeliveryChannelChange: (value: 'email' | 'email_and_max') => void;
  onSendExternalApproval: (request: ExternalWorkOrderApprovalInput, preview: WorkOrderApprovalPreview, signal: AbortSignal) => Promise<boolean>;
  onRevokeExternalApproval: () => void;
  onSaveHeader: () => void;
  onDeleteHeader: () => void;
  onCreateInvoice?: () => void;
  onCreateAct?: () => void;
  onCreateContract?: () => void;
  onPrint: () => void;
  onGenerateDocument?: () => void;
  onSubmitApproval: () => void;
  onApprove: () => void;
  onRequestRevision: () => void;
  onAddItem: () => void;
  onUpdateItem: (item: ClientCaseWorkOrderItem) => void;
  onDeleteItem: (item: ClientCaseWorkOrderItem) => void;
}) {
  const [auditItemId, setAuditItemId] = useState<number | null>(null);
  const items = workOrder?.items ?? [];
  const hasWorkOrder = Boolean(workOrder?.id);
  const approvalRequest = {
    recipientName: externalApprovalRecipientName.trim(),
    recipientEmail: externalApprovalRecipientEmail.trim(),
    recipientType: externalApprovalRecipientType,
    deliveryChannel: externalApprovalDeliveryChannel,
    documentIds: externalApprovalDocumentIds,
  } satisfies ExternalWorkOrderApprovalInput;
  const approvalHistoryKey = JSON.stringify([
    workOrder?.id, externalApprovalStatus?.publicId, externalApprovalStatus?.version, externalApprovalStatus?.status,
  ]);
  const status = workOrder?.status ?? draft.status;
  const isWorkOrderLocked = status === 'pending_approval' || status === 'approved' || status === 'invoice_created';
  const canSubmitApproval = hasWorkOrder && items.length > 0 && (workOrder?.totalAmount ?? 0) > 0 && status !== 'pending_approval' && status !== 'approved' && status !== 'invoice_created';
  const canApprove = hasWorkOrder && status === 'pending_approval';
  const canRequestRevision = hasWorkOrder && (status === 'pending_approval' || status === 'approved');
  const canCreateInvoice = hasWorkOrder && status === 'approved' && items.length > 0 && (workOrder?.totalAmount ?? 0) > 0;
  const canCreateAct = hasWorkOrder && (status === 'approved' || status === 'invoice_created') && items.length > 0 && (workOrder?.totalAmount ?? 0) > 0;
  const canCreateContract = hasWorkOrder && (status === 'approved' || status === 'invoice_created') && items.length > 0 && (workOrder?.totalAmount ?? 0) > 0;
  const addDisabled = savingItem || !hasWorkOrder || isWorkOrderLocked || !newItemDraft.serviceName.trim();
  const availableExternalDocuments = documents
    .filter((document) => document.isLatestVersion
      && document.sizeBytes > 0
      && document.sizeBytes <= 25 * 1024 * 1024
      && canAttachToExternalWorkOrder(document))
    .sort((left, right) => left.originalFileName.localeCompare(right.originalFileName, 'ru'));
  const selectedApprovalDocuments = availableExternalDocuments
    .filter(document => externalApprovalDocumentIds.includes(document.id))
    .map(({ id, originalFileName, contentType, sizeBytes }) => ({ id, originalFileName, contentType, sizeBytes }));
  const invoiced = status === 'invoice_created';
  const lockMessage = status === 'pending_approval'
    ? 'Заказ-наряд на согласовании: редактирование доступно после возврата на доработку.'
    : status === 'approved'
      ? 'Согласованный заказ-наряд нельзя редактировать. Можно создать счет, акт, договор или вернуть расчет на доработку.'
      : status === 'invoice_created'
        ? 'По заказ-наряду уже создан счет: редактирование заблокировано, можно создать акт или договор.'
        : '';

  const renderExecutorOptions = () => (
    <>
      <option value="">Не назначен</option>
      {responsibles.map((responsible) => (
        <option key={responsible.id} value={responsible.id}>{responsible.fullName}</option>
      ))}
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Заказ-наряд</h2>
          <div className="mt-1 text-sm text-slate-500">Предварительный расчет услуг по делу с исполнителями, сроками и итоговой суммой.</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasWorkOrder ? (
            <button
              type="button"
              onClick={onPrint}
              disabled={printing}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {printing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Печать
            </button>
          ) : null}
          {hasWorkOrder && onGenerateDocument ? (
            <button
              type="button"
              onClick={onGenerateDocument}
              disabled={generatingDocument}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50">
              {generatingDocument ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} В документы
            </button>
          ) : null}
          {hasWorkOrder ? (
            <button
              type="button"
              onClick={onSubmitApproval}
              disabled={!canSubmitApproval || approvalAction === 'submit'}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
              {approvalAction === 'submit' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} На согласование
            </button>
          ) : null}
          {canApprove ? (
              <button
                type="button"
                onClick={onApprove}
                disabled={approvalAction === 'approve'}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                {approvalAction === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Согласовать
              </button>
          ) : null}
          {canRequestRevision ? (
            <button
              type="button"
              onClick={onRequestRevision}
              disabled={approvalAction === 'revision'}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-200 px-4 py-2 text-sm font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-50">
              {approvalAction === 'revision' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} На доработку
            </button>
          ) : null}
          {hasWorkOrder && onCreateInvoice ? (
            <button
              type="button"
              onClick={onCreateInvoice}
              disabled={!canCreateInvoice || creatingInvoice}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
              {creatingInvoice ? <Loader2 className="h-4 w-4 animate-spin" /> : <WalletCards className="h-4 w-4" />} Создать счет
            </button>
          ) : null}
          {hasWorkOrder && onCreateAct ? (
            <button
              type="button"
              onClick={onCreateAct}
              disabled={!canCreateAct || creatingAct}
              className="inline-flex items-center gap-2 rounded-lg border border-cyan-200 px-4 py-2 text-sm font-semibold text-cyan-700 hover:bg-cyan-50 disabled:opacity-50">
              {creatingAct ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Создать акт
            </button>
          ) : null}
          {hasWorkOrder && onCreateContract ? (
            <button
              type="button"
              onClick={onCreateContract}
              disabled={!canCreateContract || creatingContract}
              className="inline-flex items-center gap-2 rounded-lg border border-violet-200 px-4 py-2 text-sm font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">
              {creatingContract ? <Loader2 className="h-4 w-4 animate-spin" /> : <Briefcase className="h-4 w-4" />} Создать договор
            </button>
          ) : null}
          {hasWorkOrder ? (
            <button
              type="button"
              onClick={onDeleteHeader}
              disabled={deletingHeader || isWorkOrderLocked}
              className="inline-flex items-center gap-2 rounded-lg border border-rose-200 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
              {deletingHeader ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Удалить
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSaveHeader}
            disabled={savingHeader || isWorkOrderLocked}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
            {savingHeader ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {hasWorkOrder ? 'Сохранить' : 'Создать'}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <SummaryCard label="Статус" value={workOrder?.statusLabel || WORK_ORDER_STATUS_OPTIONS.find((item) => item.value === draft.status)?.label || 'Черновик'} />
        <SummaryCard label="Услуги" value={`${items.length} шт.`} />
        <SummaryCard label="Итого" value={formatMoney(workOrder?.totalAmount ?? 0)} tone={(workOrder?.totalAmount ?? 0) > 0 ? 'emerald' : 'slate'} />
      </div>

      {hasWorkOrder ? (
        <section className="rounded-xl border border-slate-200 p-4">
          <div className="grid gap-3 text-sm md:grid-cols-3">
            <InfoPill label="Отправил" value={workOrder?.approvalRequestedByUserName || '—'} />
            <InfoPill label="Отправлено" value={formatRuDateTime(workOrder?.approvalRequestedAt) || '—'} />
            <InfoPill label="Решение" value={workOrder?.approvalDecisionByUserName ? `${workOrder.approvalDecisionByUserName}, ${formatRuDateTime(workOrder.approvalDecisionAt)}` : '—'} />
          </div>
          {workOrder?.approvalComment ? (
            <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{workOrder.approvalComment}</div>
          ) : null}
          <label className="mt-3 block text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Комментарий к согласованию</span>
            <textarea
              value={approvalComment}
              onChange={(event) => onApprovalCommentChange(event.target.value)}
              rows={2}
              maxLength={1000}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </label>
        </section>
      ) : null}

      {workOrder && hasWorkOrder && workOrder.clientCaseId === caseId && externalApprovalAvailable ? (
        <section className="rounded-xl border border-blue-200 bg-blue-50/40 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Mail className="h-4 w-4 text-blue-600" /> Внешнее согласование с клиентом
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Клиент получит защищённую ссылку на неизменяемую версию и шестизначный код по email.
              </p>
            </div>
            {externalApprovalReady && externalApprovalStatus ? (
              <div className="rounded-lg bg-white px-3 py-2 text-xs text-slate-600 shadow-sm">
                <strong className="text-slate-900">Версия {externalApprovalStatus.version}</strong>
                <span className="mx-1">·</span>
                <ExternalWorkOrderApprovalStatusLabel status={externalApprovalStatus.status} />
              </div>
            ) : null}
          </div>

          {invoiced ? (
            <p className="mt-3 text-sm text-slate-700">По заказ-наряду уже выставлен счёт. Отправить новую версию на согласование нельзя.</p>
          ) : canEditExternalApproval ? <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-[140px_1fr_170px_1fr]">
            <select
              aria-label="Тип получателя согласования"
              disabled={externalApprovalSaving}
              value={externalApprovalRecipientType}
              onChange={(event) => onExternalApprovalRecipientTypeChange(event.target.value as 'client' | 'representative')}
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
              <option value="client">Клиент</option>
              <option value="representative">Представитель</option>
            </select>
            <input
              value={externalApprovalRecipientName}
              disabled={externalApprovalSaving}
              onChange={(event) => onExternalApprovalRecipientNameChange(event.target.value)}
              maxLength={256}
              placeholder="ФИО получателя"
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <select
              aria-label="Канал доставки согласования"
              disabled={externalApprovalSaving}
              value={externalApprovalDeliveryChannel}
              onChange={(event) => onExternalApprovalDeliveryChannelChange(event.target.value as 'email' | 'email_and_max')}
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
              <option value="email">Только email</option>
              <option value="email_and_max">Email + MAX</option>
            </select>
            <input
              type="email"
              value={externalApprovalRecipientEmail}
              disabled={externalApprovalSaving}
              onChange={(event) => onExternalApprovalRecipientEmailChange(event.target.value)}
              maxLength={320}
              placeholder="Email получателя"
              className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </div> : null}

          {canEditExternalApproval && !invoiced && availableExternalDocuments.length ? (
            <fieldset className="mt-3 rounded-lg border border-blue-100 bg-white/80 p-3">
              <legend className="px-1 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500">
                Документы клиенту · до 10
              </legend>
              <div className="mt-1 grid gap-2 md:grid-cols-2">
                {availableExternalDocuments.map((document) => {
                  const checked = externalApprovalDocumentIds.includes(document.id);
                  const limitReached = !checked && externalApprovalDocumentIds.length >= 10;
                  return (
                    <label key={document.id} className="flex min-w-0 items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={externalApprovalSaving || limitReached}
                        onChange={(event) => onExternalApprovalDocumentIdsChange(
                          event.target.checked
                            ? [...externalApprovalDocumentIds, document.id]
                            : externalApprovalDocumentIds.filter((id) => id !== document.id),
                        )}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{document.originalFileName}</span>
                        <span className="block text-xs text-slate-400">версия {document.version} · {Math.max(1, Math.ceil(document.sizeBytes / 1024))} КБ</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Наружу попадут только отмеченные файлы. Внутренние документы по умолчанию не передаются.
              </p>
            </fieldset>
          ) : null}

          {canEditExternalApproval && !invoiced ? (
            <ExternalWorkOrderApprovalPreview
              key={JSON.stringify([approvalHistoryKey, externalApprovalReady, workOrder.updatedAt, approvalRequest, selectedApprovalDocuments])}
              caseId={caseId} captureOwner={captureApprovalOwner} formatDate={formatRuDateTime}
              previousVersion={externalApprovalStatus?.version} documents={selectedApprovalDocuments}
              request={approvalRequest} saving={externalApprovalSaving} hasPreviousVersion={Boolean(externalApprovalStatus)}
              disabled={!externalApprovalReady || checkingExternalApprovalRevocation || !items.length || workOrder.totalAmount <= 0 || !approvalRequest.recipientName || !approvalRequest.recipientEmail}
              onSend={onSendExternalApproval}
            />
          ) : null}

          {checkingExternalApprovalRevocation ? (
            <button type="button" onClick={onRevokeExternalApproval} disabled={!externalApprovalReady || externalApprovalSaving || !canEditExternalApproval}
              className="mt-3 text-xs font-semibold text-blue-700 underline disabled:opacity-50">Проверить отзыв ссылки</button>
          ) : externalApprovalReady && externalApprovalStatus ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-blue-100 pt-3 text-xs text-slate-500">
              <span>
                {externalApprovalStatus.recipientName} · {externalApprovalStatus.recipientEmail} · до {formatRuDateTime(externalApprovalStatus.expiresAt)}
              </span>
              {canEditExternalApproval && (externalApprovalStatus.status === 'pending' || externalApprovalStatus.status === 'opened') ? (
                <button
                  type="button"
                  onClick={onRevokeExternalApproval}
                  disabled={externalApprovalSaving}
                  className="font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-50">
                  Отозвать ссылку
                </button>
              ) : null}
            </div>
          ) : null}
          <ExternalWorkOrderApprovalHistoryPanel key={approvalHistoryKey} caseId={caseId}
            captureOwner={captureApprovalOwner} formatDate={formatRuDateTime} />
        </section>
      ) : null}

      {lockMessage ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
          {lockMessage}
        </div>
      ) : null}

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Параметры</h3>
        <div className="mt-4 grid gap-3 md:grid-cols-[1fr_180px_120px]">
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Название</span>
            <input
              value={draft.title}
              onChange={(event) => onDraftChange({ ...draft, title: event.target.value })}
              disabled={isWorkOrderLocked}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
              placeholder="Предварительный расчет по делу"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
            <SystemSelect
              value={draft.status}
              onChange={(event) => onDraftChange({ ...draft, status: event.target.value })}
              disabled={isWorkOrderLocked}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
              {WORK_ORDER_STATUS_OPTIONS.map((status) => (
                <option key={status.value} value={status.value}>{status.label}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Валюта</span>
            <input
              value={draft.currency}
              maxLength={3}
              onChange={(event) => onDraftChange({ ...draft, currency: event.target.value.toUpperCase() })}
              disabled={isWorkOrderLocked}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm uppercase focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
          </label>
        </div>
        <label className="mt-3 block text-sm font-medium text-slate-700">
          <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Комментарий</span>
          <textarea
            value={draft.notes}
            onChange={(event) => onDraftChange({ ...draft, notes: event.target.value })}
            disabled={isWorkOrderLocked}
            rows={3}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </label>
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Добавить услугу</h3>
        {!hasWorkOrder ? (
          <FinanceEmpty label="Сначала создайте заказ-наряд, затем добавьте услуги." />
        ) : (
          <div className="mt-4 grid gap-3 xl:grid-cols-[1.3fr_1fr_180px_140px_140px_auto]">
            <WorkOrderTextInput label="Услуга" value={newItemDraft.serviceName} onChange={(value) => onNewItemDraftChange({ ...newItemDraft, serviceName: value })} disabled={isWorkOrderLocked} />
            <WorkOrderTextInput label="Описание" value={newItemDraft.description} onChange={(value) => onNewItemDraftChange({ ...newItemDraft, description: value })} disabled={isWorkOrderLocked} />
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Исполнитель</span>
              <SystemSelect value={newItemDraft.executorUserId} onChange={(event) => onNewItemDraftChange({ ...newItemDraft, executorUserId: event.target.value })} disabled={isWorkOrderLocked} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                {renderExecutorOptions()}
              </SystemSelect>
            </label>
            <WorkOrderTextInput label="Срок" type="date" value={newItemDraft.dueDate} onChange={(value) => onNewItemDraftChange({ ...newItemDraft, dueDate: value })} disabled={isWorkOrderLocked} />
            <WorkOrderTextInput label="Стоимость" type="number" value={newItemDraft.unitPrice} onChange={(value) => onNewItemDraftChange({ ...newItemDraft, unitPrice: value })} disabled={isWorkOrderLocked} />
            <button type="button" onClick={onAddItem} disabled={addDisabled} className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 xl:self-end">
              {savingItem ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} Добавить
            </button>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Услуги</h3>
        {items.length === 0 ? <FinanceEmpty label="Услуги в заказ-наряде пока не добавлены." /> : null}
        <div className="mt-3 space-y-3">
          {items.map((item) => {
            const itemDraft = itemDrafts[item.id] ?? buildWorkOrderItemDraft(item);
            return (
              <div key={item.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="grid gap-3 xl:grid-cols-[1.2fr_1fr_180px_140px_120px_120px_auto]">
                  <WorkOrderTextInput label="Услуга" value={itemDraft.serviceName} onChange={(value) => onItemDraftChange(item.id, { ...itemDraft, serviceName: value })} disabled={isWorkOrderLocked} />
                  <WorkOrderTextInput label="Описание" value={itemDraft.description} onChange={(value) => onItemDraftChange(item.id, { ...itemDraft, description: value })} disabled={isWorkOrderLocked} />
                  <label className="text-sm font-medium text-slate-700">
                    <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Исполнитель</span>
                    <SystemSelect value={itemDraft.executorUserId} onChange={(event) => onItemDraftChange(item.id, { ...itemDraft, executorUserId: event.target.value })} disabled={isWorkOrderLocked} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
                      {renderExecutorOptions()}
                    </SystemSelect>
                  </label>
                  <WorkOrderTextInput label="Срок" type="date" value={itemDraft.dueDate} onChange={(value) => onItemDraftChange(item.id, { ...itemDraft, dueDate: value })} disabled={isWorkOrderLocked} />
                  <WorkOrderTextInput label="Кол-во" type="number" value={itemDraft.quantity} onChange={(value) => onItemDraftChange(item.id, { ...itemDraft, quantity: value })} disabled={isWorkOrderLocked} />
                  <WorkOrderTextInput label="Цена" type="number" value={itemDraft.unitPrice} onChange={(value) => onItemDraftChange(item.id, { ...itemDraft, unitPrice: value })} disabled={isWorkOrderLocked} />
                  <div className="flex items-end gap-2">
                    <button type="button" onClick={() => setAuditItemId((current) => (current === item.id ? null : item.id))} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-white" aria-label={`${auditItemId === item.id ? 'Скрыть историю услуги' : 'История услуги'} ${item.serviceName}`}>
                      <Clock3 className="h-4 w-4" />
                    </button>
                    <button type="button" onClick={() => onUpdateItem(item)} disabled={savingItem || isWorkOrderLocked} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 disabled:opacity-50" aria-label="Сохранить услугу">
                      {savingItem ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    </button>
                    <button type="button" onClick={() => onDeleteItem(item)} disabled={deletingItemId === item.id || isWorkOrderLocked} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-50" aria-label="Удалить услугу">
                      {deletingItemId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">
                  <span>Текущая сумма: <b>{formatMoney(item.totalAmount)}</b></span>
                  <span>Срок: {toRuDate(item.dueDate) || '—'}</span>
                  <span>Исполнитель: {item.executorName || 'не назначен'}</span>
                </div>
                {auditItemId === item.id ? (
                  <div className="mt-3">
                    <ObjectAuditHistoryCard
                      objectType="client-case-work-order-item"
                      objectId={item.id}
                      compact
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <ObjectAuditHistoryCard
        objectType="client-case-work-order"
        objectId={workOrder?.id ?? null}
        compact
      />
    </div>
  );
}

function WorkOrderTextInput({
  label,
  value,
  onChange,
  type = 'text',
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'date' | 'number';
  disabled?: boolean;
}) {
  const fieldClassName = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100';
  return (
    <label className="text-sm font-medium text-slate-700">
      <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">{label}</span>
      {type === 'date' ? (
        <SystemDateInput
          type="date"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-label={label}
          className={fieldClassName}
        />
      ) : (
        <input
          type={type}
          step={type === 'number' ? '0.01' : undefined}
          min={type === 'number' ? '0' : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className={fieldClassName}
        />
      )}
    </label>
  );
}

type FinanceExportAccess = {
  canExportPayments: boolean;
  capture: CaseOperationParent['capture'];
  onRecheck: (value: CaseFinanceRead) => void;
};

const CaseFinanceRegistry = lazy(() => import('./CaseFinanceRegistry').then(module => ({ default: module.CaseFinanceRegistry })));

type FinancePower = NonNullable<ClientCaseFinanceDetail['powers']>[number];

function FinancePanel({
  caseItem,
  onDownloadPower,
  read,
  capture,
  onAccessDenied,
  canExportPayments,
  onRecheck,
  filters,
  onApply,
  canExport,
  onRetry,
  onOpenFinance,
  onCreateInvoice,
  onCreatePayment,
}: FinanceExportAccess & {
  caseItem: ClientCase;
  read: CaseFinanceRead | null;
  onAccessDenied: () => void;
  onDownloadPower: (power: FinancePower) => void;
  filters?: CaseFinanceFilters;
  onApply: (filters?: CaseFinanceFilters) => void;
  canExport: boolean;
  onRetry: () => void;
  onOpenFinance?: (caseItem: ClientCase) => void;
  onCreateInvoice?: (caseItem: ClientCase) => void;
  onCreatePayment?: (caseItem: ClientCase) => void;
}) {
  const [view, setView] = useState<'summary' | 'registry' | 'documents'>(filters ? 'documents' : 'summary');
  const registry = view === 'registry';
  const detail = read?.status === 'ready' ? read.detail : null;
  return (
    <section aria-label="Финансы дела" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Финансы дела</h2>
          <div className="mt-1 text-sm text-slate-500">{filters?.section === 'operations'
            ? 'Фактические операции из финансового журнала. Валюта указана в каждой строке.'
            : 'Платежи, начисления и связанные документы. Суммы в рублях.'}</div>
        </div>
        {read && read.status !== 'denied' ? <div className="flex flex-wrap items-center gap-2">
          {onCreateInvoice ? (
            <button
              type="button"
              onClick={() => onCreateInvoice(caseItem)}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50">
              <FilePlus2 className="h-4 w-4" /> Новый счет
            </button>
          ) : null}
          {onCreatePayment ? (
            <button
              type="button"
              onClick={() => onCreatePayment(caseItem)}
              className="inline-flex items-center gap-2 rounded-lg border border-cyan-200 px-4 py-2 text-sm font-semibold text-cyan-700 hover:bg-cyan-50">
              <WalletCards className="h-4 w-4" /> Новый платеж
            </button>
          ) : null}
          {onOpenFinance ? (
            <button
              type="button"
              onClick={() => onOpenFinance(caseItem)}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50">
              <WalletCards className="h-4 w-4" /> Открыть финансовый журнал
            </button>
          ) : null}
        </div> : null}
      </div>
      {read?.status === 'ready' && (
        <div className="inline-flex max-w-full flex-wrap rounded-xl border border-slate-200 bg-white p-1 text-sm font-semibold"
          role="group" aria-label="Вид финансов дела">
          <button type="button" aria-pressed={view === 'summary'} onClick={() => {
            if (view === 'summary') return;
            setView('summary');
            if (filters) onApply(undefined);
            else onRetry();
          }} className="rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
            Сводка и календарь
          </button>
          <button type="button" aria-pressed={view === 'documents'} onClick={() => setView('documents')}
            className="rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
            Документы и операции
          </button>
          <button type="button" aria-pressed={registry} onClick={() => setView('registry')}
            className="rounded-lg px-3 py-2 text-slate-600 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
            Реестр и сверка
          </button>
        </div>
      )}
      {view === 'documents' && read?.status !== 'denied' && (
        <CaseFinanceControls caseId={caseItem.id} filters={filters} onApply={onApply} onAccessChange={onRetry}
          canExport={canExport && detail?.canExport === true && hasFinanceRows(detail)} />
      )}
      {!read ? (
        <div role="status" className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-600">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Загрузка финансов по делу...
        </div>
      ) : read.status === 'ready' ? (
        registry ? (
          <Suspense fallback={<LoadingBlock label="Загрузка реестра…" />}>
            <CaseFinanceRegistry caseId={caseItem.id} capture={capture} onAccessDenied={onAccessDenied} />
          </Suspense>
        ) : view === 'documents' ? (
          <FinanceDocumentDetails key={JSON.stringify([read.detail.caseId, filters])} detail={read.detail} onDownloadPower={onDownloadPower} />
        ) : (
          <FinanceDetails detail={read.detail} canExportPayments={canExportPayments && read.detail.canExportPayments === true}
            capture={capture} onRecheck={onRecheck} />
        )
      ) : (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {read.status === 'denied' ? 'Финансы этого дела недоступны. Если права изменились, откройте вкладку заново.' : (
            <>
              Не удалось загрузить финансы дела.
              <button type="button" onClick={onRetry} className="rounded font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                Повторить загрузку финансов
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

const FINANCE_PAGE_SIZES = [12, 24, 48];
const CALENDAR_MONTH_PAGE_SIZES = [8, 12, 24];

function FinancePages<T>({ items, filters, label, unit, sizes = FINANCE_PAGE_SIZES, children }: {
  items: T[];
  filters: SummaryFinanceFilters;
  label: string;
  unit: string;
  sizes?: number[];
  children: (item: T) => ReactNode;
}) {
  const [pageSize, setPageSize] = useState(sizes[0]);
  // Restart only when the filters for this list change, keeping the chosen page size.
  const [position, setPosition] = useState({ filters, page: 1 });
  const setPage = (page: number) => setPosition({ filters, page });
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = position.filters === filters ? Math.min(position.page, totalPages) : 1;
  const start = (currentPage - 1) * pageSize;
  const end = Math.min(start + pageSize, items.length);

  return (
    <div className="mt-3 space-y-2 [overflow-wrap:anywhere]">
      {items.length > sizes[0] && (
        <nav aria-label={label}>
          <TablePagination
            page={currentPage}
            totalPages={totalPages}
            totalItems={items.length}
            pageSize={pageSize}
            pageSizeOptions={sizes}
            onPageChange={setPage}
            onPageSizeChange={size => { setPageSize(size); setPage(1); }}
            recordsLabel={`${unit} всего`}
            pageSizeLabel={`${unit} на странице`}
            className="!flex-col !items-stretch !gap-2 rounded-lg !border-0 !p-2 [&>div]:flex-wrap [&>div]:justify-between"
          />
          <span className="block px-2 text-xs text-slate-600" role="status">
            <span className="sr-only">{label}, </span>
            <span>{end === start + 1 ? end : `${start + 1}–${end}`} из {items.length}</span>
          </span>
        </nav>
      )}
      {items.slice(start, start + pageSize).map(children)}
    </div>
  );
}

function FinanceDetails({ detail, canExportPayments, capture, onRecheck }: FinanceExportAccess & { detail: ClientCaseFinanceDetail }) {
  const { totals } = detail;
  const restricted = detail.hasCompletePaymentVisibility === false;
  const searchInput = useRef<HTMLInputElement>(null);
  const [filters, setFilters] = useState<SummaryFinanceFilters>({ search: '', from: '', to: '' });
  const [order, setOrder] = useState('default');
  const selection = useMemo(() => filterCaseFinance(detail, filters), [detail, filters]);
  const documentOptions = useMemo(() => paymentDocumentOptions(detail.payments, filters.paymentDocument),
    [detail.payments, filters.paymentDocument]);
  const hasPartial = useMemo(() => detail.payments.some(isPartialCasePayment), [detail.payments]);
  const { active, invalid, contracts, invoices } = selection;
  const payments = useMemo(() => sortCasePayments(selection.payments, order), [selection.payments, order]);
  const pending = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const tooManyPayments = payments.length > paymentExportLimit;
  const exportEnabled = canExportPayments && payments.length > 0 && !tooManyPayments && !invalid && !exporting;

  useLayoutEffect(() => () => pending.current?.abort(), [detail, canExportPayments]);

  const changeFilters = (next: SummaryFinanceFilters, nextOrder = order) => {
    setOrder(nextOrder);
    pending.current?.abort();
    pending.current = null;
    setExporting(false);
    setNotice('');
    setFilters(next);
  };

  const exportPayments = async () => {
    if (!exportEnabled || pending.current) return;
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    pending.current = controller;
    setExporting(true);
    setNotice('');
    try {
      const current = await apiService.getCaseFinance(detail.caseId, { signal: controller.signal });
      if (!isCurrent()) return;
      if (!isCaseFinanceDetail(current, detail.caseId)) {
        onRecheck({ status: 'error' });
        return;
      }
      const fresh = confirmedPaymentSelection(detail, current, payments, filters, order);
      if (!fresh) {
        onRecheck({ status: 'ready', detail: current });
        setNotice(current.canExportPayments === true
          ? 'Список обновился. Проверьте платежи и повторите выгрузку.'
          : 'Выгрузка больше недоступна. Файл не создан.');
        return;
      }
      downloadCsv(`case-${detail.caseId}-payments.csv`, buildCaseFinanceCsv(fresh));
    } catch (error) {
      if (!isCurrent()) return;
      if (isFinanceAccessDenied(error)) onRecheck({ status: 'denied' });
      else setNotice('Не удалось скачать платежи. Попробуйте ещё раз.');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setExporting(false);
      }
    }
  };

  return (
    <>
      {restricted ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="note">
          Показаны только доступные вам платежи. Итоги, долг и маржа по делу могут быть неполными.
        </div>
      ) : null}

      <h3 className="text-sm font-semibold text-slate-800">Итоги по всему делу</h3>
      <div role="group" aria-label="Итоги по делу за всё время" className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Гонорар" value={formatMoney(totals.feeAmount)} />
        <SummaryCard label="Доходы" value={`${formatMoney(totals.incomeTotal)} · ${totals.incomeCount} шт.`} />
        <SummaryCard label="Оплачено" value={formatMoney(totals.incomePaid)} tone="emerald" />
        <SummaryCard label="Долг" value={formatMoney(totals.outstandingBalance)} tone={totals.outstandingBalance > 0 ? 'rose' : 'emerald'} />
        <SummaryCard label="Расходы" value={`${formatMoney(totals.expenseTotal)} · ${totals.expenseCount} шт.`} />
        <SummaryCard label="Оплачено расходов" value={formatMoney(totals.expensePaid)} />
        <SummaryCard label="Остаток расходов" value={formatMoney(totals.expenseOutstanding)} tone={totals.expenseOutstanding > 0 ? 'amber' : 'emerald'} />
        <SummaryCard label="Маржа" value={formatMoney(totals.paidMargin)} tone={totals.paidMargin >= 0 ? 'emerald' : 'rose'} />
      </div>

      <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[minmax(0,1fr)_10rem_10rem]">
          <label className="col-span-2 min-w-0 text-xs font-medium text-slate-600 lg:col-span-1">
            Поиск по финансам
            <input ref={searchInput} type="search" value={filters.search} placeholder="Номер, название, назначение или статус"
              onChange={event => changeFilters({ ...filters, search: event.target.value })}
              className="mt-1 h-10 w-full min-w-0 rounded-lg border border-slate-200 px-3 text-sm" />
          </label>
          <label className="min-w-0 text-xs font-medium text-slate-600">Период с
            <SystemDateInput type="date" aria-label={`Период с, ${toRuDate(filters.from) || 'Любая дата'}`} emptyLabel="Любая дата" value={filters.from} className="mt-1 w-full" displayClassName="text-slate-700"
              onChange={event => changeFilters({ ...filters, from: event.target.value })} />
          </label>
          <label className="min-w-0 text-xs font-medium text-slate-600">Период по
            <SystemDateInput type="date" aria-label={`Период по, ${toRuDate(filters.to) || 'Любая дата'}`} emptyLabel="Любая дата" value={filters.to} className="mt-1 w-full" displayClassName="text-slate-700"
              onChange={event => changeFilters({ ...filters, to: event.target.value })} />
          </label>
        </div>
        {(detail.payments.length > 0 || filters.partialOnly) && <div className={`grid gap-2 sm:gap-3 lg:flex lg:flex-wrap lg:items-end ${documentOptions.length ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          <div role="group" aria-label="Тип платежа" className="col-span-full inline-flex max-w-full flex-wrap justify-self-start gap-1 rounded-lg bg-slate-100 p-1">
            {(['', 'Income', 'Expense'] as const).map(kind => (
              <button type="button" key={kind} aria-pressed={(filters.kind ?? '') === kind}
                onClick={() => { if (kind !== (filters.kind ?? '')) changeFilters({ ...filters, kind }); }}
                className="min-h-8 rounded-md px-2 text-sm font-medium text-slate-700 hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm">
                {kind === 'Income' ? 'Доходы' : kind === 'Expense' ? 'Расходы' : 'Все'}
              </button>
            ))}
          </div>
          {documentOptions.length > 0 && (
            <label className="grid min-w-0 gap-1 text-xs font-medium text-slate-600">
              Документ платежа
              <SystemSelect aria-label="Документ платежа" value={filters.paymentDocument ?? 'all'}
                className="min-h-10 w-full lg:w-48"
                onChange={event => {
                  const paymentDocument = documentOptions.find(option => option.value === event.target.value)?.value;
                  changeFilters({ ...filters, paymentDocument });
                  // Clearing an obsolete selection can remove this control.
                  if (!paymentDocument && !paymentDocumentOptions(detail.payments).length) searchInput.current?.focus();
                }}>
                <option value="all">Все виды</option>
                {documentOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </SystemSelect>
            </label>
          )}
          <label className="grid min-w-0 gap-1 text-xs font-medium text-slate-600">
            Состояние платежа
            <SystemSelect aria-label="Состояние платежа" value={filters.paymentState ?? 'all'}
              className="min-h-10 w-full lg:w-48"
              onChange={event => changeFilters({ ...filters, paymentState: paymentCalendarStates.find(state => state === event.target.value) })}>
              <option value="all">Все состояния</option>
              {paymentCalendarStates.map(state => <option key={state} value={state}>{PAYMENT_CALENDAR_LABELS[state]}</option>)}
            </SystemSelect>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-medium text-slate-600">
            Порядок платежей
            <SystemSelect aria-label="Порядок платежей" value={order}
              className="min-h-10 w-full lg:w-60"
              onChange={event => changeFilters(filters, event.target.value)}>
              {Object.entries(paymentOrders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </SystemSelect>
          </label>
          {(hasPartial || filters.partialOnly) && (
            <label className="col-span-full inline-flex min-h-10 cursor-pointer items-center gap-2 justify-self-start rounded-lg px-1 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-within:ring-2 focus-within:ring-blue-600">
              <SystemCheckbox checked={filters.partialOnly ?? false}
                onChange={event => {
                  changeFilters({ ...filters, partialOnly: event.target.checked });
                  if (!hasPartial) searchInput.current?.focus();
                }} />
              Только с частичной оплатой
            </label>
          )}
        </div>}
        <p className="text-xs text-slate-500">
          Период включает обе даты. Для договоров и счетов учитывается дата документа, для платежей и календаря — плановая дата или дата документа, если плановой нет.
          Фильтры платежей действуют на список, сводку, календарь и CSV. Итоги по всему делу не меняются.
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {invalid ? (
            <p role="alert" className="text-sm text-rose-700">Дата начала периода позже даты окончания.</p>
          ) : (
            <p role="status" className="text-sm font-medium text-slate-700">
              Договоров {contracts.length} · Счетов {invoices.length} · Платежей {payments.length}
              <span className="block text-xs text-slate-600">Найдено: {payments.length} из {detail.payments.length}</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!active && !filters.search && order === 'default'}
              onClick={() => { changeFilters({ search: '', from: '', to: '' }, 'default'); searchInput.current?.focus(); }}
              className="rounded-lg px-2 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
              Сбросить фильтры
            </button>
            {canExportPayments && (
              <button type="button" disabled={!exportEnabled} aria-busy={exporting} onClick={exportPayments}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                <Download aria-hidden="true" className="h-4 w-4" /> {exporting ? 'Проверяем платежи…' : 'Платежи в CSV'}
              </button>
            )}
          </div>
        </div>
        {notice && <p role="alert" className="text-sm text-rose-700">{notice}</p>}
        {canExportPayments && tooManyPayments && (
          <p className="text-sm text-amber-800">Для выгрузки выберите не более 5 000 платежей. Уточните поиск или период.</p>
        )}
      </div>
      {!invalid && <FinanceResults detail={detail} selection={selection} filters={filters} order={order} sortedPayments={payments} />}
    </>
  );
}

function FinanceResults({ detail, selection, filters, order, sortedPayments }: {
  order: string;
  sortedPayments: CaseFinancePayment[];
  detail: ClientCaseFinanceDetail;
  selection: ReturnType<typeof filterCaseFinance>;
  filters: SummaryFinanceFilters;
}) {
  const { contracts, invoices, payments, active } = selection;
  const restricted = detail.hasCompletePaymentVisibility === false;
  const calendarSummary = active ? null : detail.calendar;
  const { search, from, to } = filters;
  const documentPage = useMemo(() => ({ search, from, to }), [search, from, to]);
  const paymentPage = useMemo(() => ({ ...filters, order }), [filters, order]);
  const calendarPayments = useMemo(() => sortCasePayments(payments, 'dateAsc'), [payments]);
  const paymentCalendarGroups = useMemo(() => groupPaymentCalendar(calendarPayments), [calendarPayments]);
  const paymentCalendarPlanTotal = calendarSummary?.planTotal ?? sumCalendarMoney(payments, 'amount');
  const paymentCalendarPaidTotal = calendarSummary?.paidTotal ?? sumCalendarMoney(payments, 'paidAmount');
  const paymentCalendarOutstandingTotal = calendarSummary?.outstandingTotal ?? sumCalendarMoney(payments, 'outstandingAmount');
  const paymentCalendarOverdueTotal = calendarSummary?.overdueTotal ?? sumCalendarMoney(
    payments.filter(payment => getPaymentCalendarState(payment) === 'overdue'), 'outstandingAmount');
  const nextPayment = calendarPayments.find(payment => getPaymentCalendarState(payment) === 'planned' && getPaymentCalendarDate(payment));
  const paymentCalendarNextDate = calendarSummary?.nextPaymentDate ?? (nextPayment && getPaymentCalendarDate(nextPayment));

  return (
    <>
      <div className="grid gap-3 xl:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Связанные договоры</h3>
          {contracts.length === 0 ? <FinanceEmpty label={active && detail.contracts.length ? 'Нет договоров по выбранным условиям.' : 'Доступные вам договоры по делу не найдены.'} /> : null}
          <FinancePages filters={documentPage} items={contracts} label="Страницы договоров" unit="Договоров">
            {contract => (
              <a key={contract.id} href={`/contracts/${contract.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-blue-700">Договор №{contract.number}</div>
                    <div className="mt-1 text-sm text-slate-600">{contract.title || 'Без названия'}</div>
                  </div>
                  <FinanceBadge label={contract.status || '—'} />
                </div>
                <div className="mt-2 text-xs text-slate-500">{toRuDate(contract.date)} · {formatMoney(contract.amount)}</div>
              </a>
            )}
          </FinancePages>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Счета</h3>
          {invoices.length === 0 ? <FinanceEmpty label={active && detail.invoices.length ? 'Нет счетов по выбранным условиям.' : restricted ? 'Нет доступных вам счетов по делу.' : 'Счета по делу пока не найдены.'} /> : null}
          <FinancePages filters={documentPage} items={invoices} label="Страницы счетов" unit="Счетов">
            {invoice => (
              <a key={`${invoice.id}-${invoice.number}`} href={`/invoices/${invoice.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-blue-700">Счет №{invoice.number}</div>
                    <div className="mt-1 text-xs text-slate-500">{toRuDate(invoice.date)}{invoice.contractNumber ? ` · договор ${invoice.contractNumber}` : ''}</div>
                  </div>
                  <FinanceBadge label={formatFinanceStatus(invoice.status)} />
                </div>
                <div className="mt-2 grid gap-2 text-sm text-slate-600 sm:grid-cols-3">
                  <span>Сумма: <b>{formatMoney(invoice.amount)}</b></span>
                  <span>Оплачено: <b>{formatMoney(invoice.paidAmount)}</b></span>
                  <span>Остаток: <b>{formatMoney(invoice.outstandingAmount)}</b></span>
                </div>
              </a>
            )}
          </FinancePages>
        </section>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <CasePaymentSummary payments={payments} restricted={restricted} />
        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Платежи и начисления</h3>
          {payments.length === 0 ? <FinanceEmpty label={active && detail.payments.length ? 'Нет платежей по выбранным условиям.' : restricted ? 'Нет доступных вам платежей по делу.' : 'Платежи по делу пока не найдены.'} /> : null}
          <FinancePages filters={paymentPage} items={sortedPayments} label="Страницы платежей" unit="Платежей">
            {payment => (
              <a key={payment.id} href={`/payments/${payment.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900">{formatDocumentKind(payment.documentKind)} · {formatFinanceType(payment.type)}</div>
                    <div className="mt-1 text-sm text-slate-600">{financePaymentDescription(payment)}</div>
                  </div>
                  <FinanceBadge label={formatFinanceStatus(payment.status)} />
                </div>
                <div className="mt-2 text-xs text-slate-500">
                  {toRuDate(payment.date)} · {formatMoney(payment.amount)} · Остаток {formatMoney(payment.outstandingAmount)}
                  {getPaymentCalendarDate(payment) !== toDateInputValue(payment.date) ? ` · план на ${toRuDate(getPaymentCalendarDate(payment))}` : ''}
                  {payment.paymentSourceName ? ` · ${payment.paymentSourceName}` : ''}
                  {payment.paymentOrderNumber ? ` · документ ${payment.paymentOrderNumber}` : ''}
                </div>
              </a>
            )}
          </FinancePages>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Календарь оплат</h3>
              <div className="mt-1 text-sm text-slate-500">{active ? 'Суммы по найденным платежам со всех страниц.' : 'Плановые и фактические оплаты по делу, сгруппированные по месяцам.'}</div>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{formatRussianCount(calendarPayments.length, ['платёж', 'платежа', 'платежей'])}</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <FinanceMiniStat label="План оплат" value={formatMoney(paymentCalendarPlanTotal)} />
            <FinanceMiniStat label="Оплачено" value={formatMoney(paymentCalendarPaidTotal)} tone="emerald" />
            <FinanceMiniStat label="Остаток" value={formatMoney(paymentCalendarOutstandingTotal)} tone={paymentCalendarOutstandingTotal > 0 ? 'rose' : 'emerald'} />
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-2">
            <FinanceMiniStat label="Следующая дата" value={toRuDate(paymentCalendarNextDate) || '—'} />
            <FinanceMiniStat label="Плановые" value={`${calendarSummary?.plannedCount ?? calendarPayments.filter((payment) => getPaymentCalendarState(payment) === 'planned').length}`} tone="cyan" />
            <FinanceMiniStat label="Просроченные" value={`${calendarSummary?.overdueCount ?? calendarPayments.filter((payment) => getPaymentCalendarState(payment) === 'overdue').length}`} tone={paymentCalendarOverdueTotal > 0 ? 'rose' : 'emerald'} />
            <FinanceMiniStat label="Просрочка" value={formatMoney(paymentCalendarOverdueTotal)} tone={paymentCalendarOverdueTotal > 0 ? 'rose' : 'emerald'} />
          </div>
          {calendarPayments.length === 0 ? <FinanceEmpty label={active && detail.payments.length ? 'Нет дат по выбранным условиям.' : restricted ? 'Нет плановых дат для доступных вам платежей.' : 'Плановых дат оплат пока нет.'} /> : null}
          <FinancePages filters={filters} items={paymentCalendarGroups} label="Страницы календаря оплат" unit="Месяцев" sizes={CALENDAR_MONTH_PAGE_SIZES}>
            {group => (
              <div key={group.key} className="overflow-hidden rounded-lg border border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2">
                  <div className="font-semibold text-slate-800">{group.label}</div>
                  <div className="flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>План: {formatMoney(group.total)}</span>
                    <span>Оплачено: {formatMoney(group.paid)}</span>
                    <span>Остаток: {formatMoney(group.outstanding)}</span>
                    {group.overdueCount > 0 ? <span className="font-semibold text-rose-700">Просрочено: {group.overdueCount}</span> : null}
                  </div>
                </div>
                {group.items.map((payment) => {
                  const state = getPaymentCalendarState(payment);
                  return (
                    <div key={`calendar-${payment.id}`} className="grid gap-2 border-t border-slate-100 p-3 text-sm md:grid-cols-[120px_1fr_auto]">
                      <div>
                        <div className="font-semibold text-slate-900">{toRuDate(getPaymentCalendarDate(payment))}</div>
                        {payment.paidDate ? <div className="mt-1 text-xs text-slate-500">Факт: {toRuDate(payment.paidDate)}</div> : null}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-700">{financePaymentDescription(payment)}</div>
                        <div className="mt-1 text-xs text-slate-500">
                          {formatDocumentKind(payment.documentKind)} · {formatFinanceType(payment.type)}
                          {payment.invoiceNumber ? ` · счет №${payment.invoiceNumber}` : ''}
                          {payment.paymentSourceName ? ` · ${payment.paymentSourceName}` : ''}
                          {payment.paymentOrderNumber ? ` · документ ${payment.paymentOrderNumber}` : ''}
                        </div>
                      </div>
                      <div className="flex flex-col items-start gap-1 md:items-end">
                        <div className="font-semibold text-slate-900">{formatMoney(payment.amount)}</div>
                        {payment.outstandingAmount > 0 ? <div className="text-xs font-medium text-rose-600">остаток {formatMoney(payment.outstandingAmount)}</div> : null}
                        <PaymentCalendarBadge state={state} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </FinancePages>
        </section>
      </div>
    </>
  );
}

function hasFinanceRows({ payments, invoices, contracts, acts = [], powers = [], operations = [] }: ClientCaseFinanceDetail) {
  return payments.length + invoices.length + contracts.length + acts.length + powers.length + operations.length > 0;
}

function FinanceList<T>({ items, label, pageSize = 12, children }: {
  items: T[];
  label: string;
  pageSize?: number;
  children: (item: T) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const current = Math.min(page, Math.max(1, Math.ceil(items.length / pageSize)));
  const start = (current - 1) * pageSize;
  return (
    <div className="mt-3 space-y-2 [overflow-wrap:anywhere]">
      <JournalPagination label={label} page={current} pageSize={pageSize} total={items.length} onChange={setPage} />
      {items.slice(start, start + pageSize).map(children)}
    </div>
  );
}

function FinanceDocumentDetails({ detail, onDownloadPower }: {
  detail: ClientCaseFinanceDetail; onDownloadPower: (power: FinancePower) => void;
}) {
  const { totals, invoices, payments, contracts, calendar: calendarSummary, filters, acts = [], powers = [] } = detail;
  const restricted = detail.hasCompletePaymentVisibility === false;
  const section = filters?.section;
  const filtered = !!(filters?.dateFrom || filters?.dateTo || filters?.search || section);
  const showPayments = !section || section === 'payments';
  const visibilityNotice = restricted && (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="note">
      Показаны только доступные вам платежи. Итоги, долг и маржа по делу могут быть неполными.
    </div>
  );
  if (filtered && !hasFinanceRows(detail)) {
    return (
      <>
        {visibilityNotice}
        <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
          По этим условиям ничего не найдено. Измените период, раздел или поисковую строку.
        </p>
      </>
    );
  }

  if (section === 'operations') {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-3">
        <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Денежные операции</h3>
        <p className="mt-1 text-xs text-slate-600">
          Здесь показаны доступные операции, связанные с делом. Они не прибавляются к платежам в сводке.
        </p>
        <FinanceList items={detail.operations ?? []} label="Страницы денежных операций">
          {row => (
            <div key={row.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2 font-semibold text-slate-900">
                <span>{row.direction}{row.category && ` · ${row.category}`}</span>
                <span>{row.amount.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {row.currency}</span>
              </div>
              <div className="mt-1 text-xs text-slate-600">
                {toRuDate(row.date)}{row.number && ` · №${row.number}`}{row.counterpartyName && ` · ${row.counterpartyName}`}
              </div>
              {row.description && <div className="mt-1 text-slate-700">{row.description}</div>}
            </div>
          )}
        </FinanceList>
      </section>
    );
  }

  const calendarPayments = [...payments].sort((left, right) =>
    getPaymentCalendarDate(left).localeCompare(getPaymentCalendarDate(right)));
  const paymentCalendarGroups = groupPaymentCalendar(calendarPayments);
  const paymentCalendarPlanTotal = calendarSummary?.planTotal ?? calendarPayments.reduce((sum, payment) => sum + payment.amount, 0);
  const paymentCalendarPaidTotal = calendarSummary?.paidTotal ?? calendarPayments.reduce((sum, payment) => sum + payment.paidAmount, 0);
  const paymentCalendarOutstandingTotal = calendarSummary?.outstandingTotal ?? calendarPayments.reduce((sum, payment) => sum + payment.outstandingAmount, 0);
  const paymentCalendarOverdueTotal = calendarSummary?.overdueTotal ?? calendarPayments
    .filter((payment) => getPaymentCalendarState(payment) === 'overdue')
    .reduce((sum, payment) => sum + payment.outstandingAmount, 0);
  const paymentCalendarNextDate = calendarSummary?.nextPaymentDate ?? calendarPayments
    .find((payment) => getPaymentCalendarState(payment) === 'planned')
    ?.plannedDate;

  return (
    <>
      {visibilityNotice}
      {showPayments && <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-800">{filtered ? 'Итоги по отобранным платежам' : 'Итоги по делу'}</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
            {!filtered && <>
              <span>Гонорар <b>{formatMoney(totals.feeAmount)}</b></span>
              <span>Долг <b>{formatMoney(totals.outstandingBalance)}</b></span>
            </>}
            <span>Маржа <b className={totals.paidMargin < 0 ? 'text-rose-700' : 'text-emerald-700'}>{formatMoney(totals.paidMargin)}</b></span>
          </div>
        </div>
        <FinanceTotalsRow label="Доходы" count={totals.incomeCount} total={totals.incomeTotal}
          paid={totals.incomePaid} planned={totals.incomePlanned} overdue={totals.incomeOverdue} outstanding={totals.incomeOutstanding} />
        <FinanceTotalsRow label="Расходы" count={totals.expenseCount} total={totals.expenseTotal}
          paid={totals.expensePaid} planned={totals.expensePlanned} overdue={totals.expenseOverdue} outstanding={totals.expenseOutstanding} />
        {filtered && <p className="text-xs text-slate-500">В итогах учтены только найденные платежи и начисления. Связанные документы показаны отдельно.</p>}
      </div>}

      {(!section || section === 'contracts' || section === 'invoices') && (
        <div className={section ? '' : 'grid gap-3 xl:grid-cols-2'}>
          {(!section || section === 'contracts') && <section className="rounded-xl border border-slate-200 bg-white p-3">
            <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Связанные договоры</h3>
            {contracts.length === 0 && <FinanceEmpty label={filtered ? 'Нет договоров по заданным условиям.' : 'Доступные вам договоры по делу не найдены.'} />}
            <FinanceList items={contracts} label="Страницы договоров">
              {contract => (
                <a key={contract.id} href={`/contracts/${contract.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-blue-700">Договор №{contract.number}</div>
                      <div className="mt-1 text-sm text-slate-600">{contract.title || 'Без названия'}</div>
                    </div>
                    <FinanceBadge label={contract.status || '—'} />
                  </div>
                  <div className="mt-2 text-xs text-slate-500">{toRuDate(contract.date)} · {formatMoney(contract.amount)}</div>
                </a>
              )}
            </FinanceList>
          </section>}

          {(!section || section === 'invoices') && <section className="rounded-xl border border-slate-200 bg-white p-3">
            <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Счета</h3>
            {invoices.length === 0 ? <FinanceEmpty label={filtered ? 'Нет счетов по заданным условиям.' : restricted ? 'Нет доступных вам счетов по делу.' : 'Счета по делу пока не найдены.'} /> : null}
            <FinanceList items={invoices} label="Страницы счетов">
              {invoice => (
                <a key={`${invoice.id}-${invoice.number}`} href={invoice.canOpen === false ? undefined : `/invoices/${invoice.id}`}
                  className="block rounded-lg border border-slate-100 bg-slate-50 p-3 [&[href]]:hover:border-blue-200 [&[href]]:hover:bg-blue-50">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className={`font-semibold ${invoice.canOpen === false ? 'text-slate-800' : 'text-blue-700'}`}>Счет №{invoice.number}</div>
                      {invoice.counterpartyName && <div className="mt-1 text-sm text-slate-600">{invoice.counterpartyName}</div>}
                      <div className="mt-1 text-xs text-slate-500">{toRuDate(invoice.date)}{invoice.contractNumber ? ` · договор ${invoice.contractNumber}` : ''}</div>
                    </div>
                    <FinanceBadge label={formatFinanceStatus(invoice.status)} />
                  </div>
                  <div className="mt-2 grid gap-2 text-sm text-slate-600 sm:grid-cols-3">
                    <span>Сумма: <b>{formatMoney(invoice.amount)}</b></span>
                    <span>Оплачено: <b>{formatMoney(invoice.paidAmount)}</b></span>
                    <span>Остаток: <b>{formatMoney(invoice.outstandingAmount)}</b></span>
                  </div>
                </a>
              )}
            </FinanceList>
          </section>}
        </div>
      )}

      {(acts.length > 0 || powers.length > 0) && (
        <div className={acts.length && powers.length ? 'grid gap-3 xl:grid-cols-2' : ''}>
          {acts.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Акты</h3>
              <FinanceList items={acts} label="Страницы актов">
                {act => (
                  <a key={act.id} href={`/acts/${act.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-blue-700">Акт №{act.number}</span>
                      <FinanceBadge label={act.status} />
                    </div>
                    {act.title && <div className="mt-1 text-sm text-slate-600">{act.title}</div>}
                    <div className="mt-1 text-xs text-slate-500">{toRuDate(act.date)} · {formatMoney(act.amount)}</div>
                  </a>
                )}
              </FinanceList>
            </section>
          )}
          {powers.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Доверенности в документах дела</h3>
              <FinanceList items={powers} label="Страницы доверенностей">
                {power => (
                  <button key={power.id} type="button" onClick={() => onDownloadPower(power)}
                    className="block w-full rounded-lg border border-slate-100 bg-slate-50 p-3 text-left hover:border-blue-200 hover:bg-blue-50">
                    <span className="flex items-center gap-2 font-semibold text-blue-700">
                      <Download className="size-4 shrink-0" aria-hidden="true" /> Скачать {power.fileName}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">Загружено {toRuDate(power.date)} · {power.status}</span>
                  </button>
                )}
              </FinanceList>
            </section>
          )}
        </div>
      )}

      {showPayments && <div className="grid gap-3 xl:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Платежи и начисления</h3>
          {payments.length === 0 ? <FinanceEmpty label={filtered ? 'Нет платежей по заданным условиям.' : restricted ? 'Нет доступных вам платежей по делу.' : 'Платежи по делу пока не найдены.'} /> : null}
          <FinanceList items={payments} label="Страницы платежей и начислений">
            {payment => (
              <a key={payment.id} href={`/payments/${payment.id}`} className="block rounded-lg border border-slate-100 bg-slate-50 p-3 hover:border-blue-200 hover:bg-blue-50">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900">{formatDocumentKind(payment.documentKind)} · {formatFinanceType(payment.type)}</div>
                    <div className="mt-1 text-sm text-slate-600">{payment.description || payment.invoiceNumber || `Платеж #${payment.id}`}</div>
                  </div>
                  <FinanceBadge label={formatFinanceStatus(payment.status)} />
                </div>
                <div className="mt-2 text-xs text-slate-500">
                  {toRuDate(payment.date)} · {formatMoney(payment.amount)}
                  {payment.counterpartyName && ` · ${payment.counterpartyName}`}
                  {payment.contractNumber && ` · договор ${payment.contractNumber}`}
                  {payment.description && payment.invoiceNumber && ` · счет №${payment.invoiceNumber}`}
                  {payment.paymentSourceName ? ` · ${payment.paymentSourceName}` : ''}
                  {payment.paymentOrderNumber ? ` · документ ${payment.paymentOrderNumber}` : ''}
                </div>
              </a>
            )}
          </FinanceList>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Календарь оплат</h3>
              <div className="mt-1 text-sm text-slate-500">Плановые и фактические оплаты по делу, сгруппированные по месяцам.</div>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{formatRussianCount(calendarPayments.length, ['платёж', 'платежа', 'платежей'])}</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <FinanceMiniStat label="План оплат" value={formatMoney(paymentCalendarPlanTotal)} />
            <FinanceMiniStat label="Оплачено" value={formatMoney(paymentCalendarPaidTotal)} tone="emerald" />
            <FinanceMiniStat label="Остаток" value={formatMoney(paymentCalendarOutstandingTotal)} tone={paymentCalendarOutstandingTotal > 0 ? 'rose' : 'emerald'} />
          </div>
          <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-2">
            <FinanceMiniStat label="Следующая дата" value={toRuDate(paymentCalendarNextDate) || '—'} />
            <FinanceMiniStat label="Плановые" value={`${calendarSummary?.plannedCount ?? calendarPayments.filter((payment) => getPaymentCalendarState(payment) === 'planned').length}`} tone="cyan" />
            <FinanceMiniStat label="Просроченные" value={`${calendarSummary?.overdueCount ?? calendarPayments.filter((payment) => getPaymentCalendarState(payment) === 'overdue').length}`} tone={paymentCalendarOverdueTotal > 0 ? 'rose' : 'emerald'} />
            <FinanceMiniStat label="Просрочка" value={formatMoney(paymentCalendarOverdueTotal)} tone={paymentCalendarOverdueTotal > 0 ? 'rose' : 'emerald'} />
          </div>
          {calendarPayments.length === 0 ? <FinanceEmpty label={filtered ? 'Нет дат оплат по заданным условиям.' : restricted ? 'Нет плановых дат для доступных вам платежей.' : 'Плановых дат оплат пока нет.'} /> : null}
          <FinanceList items={paymentCalendarGroups} pageSize={8} label="Страницы календаря оплат">
            {group => (
              <div key={group.key} className="overflow-hidden rounded-lg border border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2">
                  <div className="font-semibold text-slate-800">{group.label}</div>
                  <div className="flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>План: {formatMoney(group.total)}</span>
                    <span>Оплачено: {formatMoney(group.paid)}</span>
                    <span>Остаток: {formatMoney(group.outstanding)}</span>
                    {group.overdueCount > 0 ? <span className="font-semibold text-rose-600">Просрочено: {group.overdueCount}</span> : null}
                  </div>
                </div>
                {group.items.map((payment) => {
                  const state = getPaymentCalendarState(payment);
                  return (
                    <div key={`calendar-${payment.id}`} className="grid gap-2 border-t border-slate-100 p-3 text-sm md:grid-cols-[auto_minmax(0,1fr)_minmax(0,auto)]">
                      <div>
                        <div className="font-semibold text-slate-900">{toRuDate(getPaymentCalendarDate(payment))}</div>
                        {payment.paidDate ? <div className="mt-1 text-xs text-slate-500">Факт: {toRuDate(payment.paidDate)}</div> : null}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-700">{payment.description || payment.invoiceNumber || `Платеж #${payment.id}`}</div>
                        <div className="mt-1 text-xs text-slate-500">
                          {formatDocumentKind(payment.documentKind)} · {formatFinanceType(payment.type)}
                          {payment.invoiceNumber ? ` · счет №${payment.invoiceNumber}` : ''}
                          {payment.paymentSourceName ? ` · ${payment.paymentSourceName}` : ''}
                          {payment.paymentOrderNumber ? ` · документ ${payment.paymentOrderNumber}` : ''}
                        </div>
                      </div>
                      <div className="flex flex-col items-start gap-1 md:items-end">
                        <div className="font-semibold text-slate-900">{formatMoney(payment.amount)}</div>
                        {payment.outstandingAmount > 0 ? <div className="text-xs font-medium text-rose-600">остаток {formatMoney(payment.outstandingAmount)}</div> : null}
                        <PaymentCalendarBadge state={state} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </FinanceList>
        </section>
      </div>}
    </>
  );
}

function FinanceTotalsRow({ label, count, total, paid, planned, overdue, outstanding }: {
  label: 'Доходы' | 'Расходы'; count: number; total: number; paid: number; planned?: number; overdue?: number; outstanding: number;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2 md:grid-cols-5">
      <div className="col-span-2 md:col-span-1">
        <FinanceMiniStat label={`${label} · ${count}`} value={formatMoney(total)} tone={label === 'Доходы' ? 'emerald' : 'rose'} />
      </div>
      <FinanceMiniStat label="Оплачено" value={formatMoney(paid)} />
      <FinanceMiniStat label="Ожидается" value={formatMoney(planned)} tone={planned ? 'amber' : 'slate'} />
      <FinanceMiniStat label="Просрочено" value={formatMoney(overdue)} tone={overdue ? 'rose' : 'slate'} />
      <FinanceMiniStat label="Остаток" value={formatMoney(outstanding)} />
    </div>
  );
}

function FinanceMiniStat({ label, value, tone = 'slate' }: { label: string; value: string; tone?: SummaryTone }) {
  const toneClass = tone === 'emerald'
    ? 'bg-emerald-50 text-emerald-700'
    : tone === 'rose'
      ? 'bg-rose-50 text-rose-700'
      : tone === 'amber'
        ? 'bg-amber-50 text-amber-700'
        : 'bg-slate-50 text-slate-700';

  return (
    <div className={`rounded-lg px-3 py-2 ${toneClass}`}>
      <div className="text-xs font-semibold uppercase tracking-[0.12em]">{label}</div>
      <div className="mt-1 font-semibold">{value}</div>
    </div>
  );
}

function PaymentCalendarBadge({ state }: { state: PaymentCalendarState }) {
  return (
    <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${PAYMENT_CALENDAR_CLASSES[state]}`}>
      {PAYMENT_CALENDAR_LABELS[state]}
    </span>
  );
}

function FinanceBadge({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
      {label}
    </span>
  );
}

function FinanceEmpty({ label }: { label: string }) {
  return <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-3 text-sm text-slate-500">{label}</div>;
}

function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
      <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> {label}</span>
    </div>
  );
}

function StageTransitionActions({
  prompt,
  canCreateTask,
  creatingTask,
  onCreateTask,
  onPrepareDeadline,
  onClose,
}: {
  prompt: StageTransitionPromptState;
  canCreateTask: boolean;
  creatingTask: boolean;
  onCreateTask: (template: CaseStageTaskTemplate) => void;
  onPrepareDeadline: (suggestion: CaseStageDeadlineSuggestion) => void;
  onClose: () => void;
}) {
  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 shadow-sm">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 rounded-full bg-white px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-amber-700">
              <Clock3 className="h-3.5 w-3.5" /> Этап дела изменён
            </span>
            <span className="text-xs text-amber-800">{prompt.previousStage} → {prompt.nextStage}</span>
          </div>
          <p className="mt-2 text-sm text-amber-900">
            Проверьте типовые действия по новому этапу: можно сразу создать задачи и подготовить процессуальные сроки.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-amber-200 bg-white text-amber-700 hover:bg-amber-100"
          aria-label="Скрыть подсказки по этапу">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 grid gap-3 xl:grid-cols-2">
        <div className="rounded-lg border border-amber-200 bg-white p-3">
          <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-700">Задачи</h3>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {prompt.taskTemplates.map((template) => (
              <div key={template.key} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="font-semibold text-slate-900">{template.title}</div>
                <div className="mt-1 text-xs text-slate-600">{template.description}</div>
                {canCreateTask ? (
                  <button
                    type="button"
                    onClick={() => onCreateTask(template)}
                    disabled={creatingTask}
                    aria-label={`Создать задачу: ${template.title}`}
                    className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                    {creatingTask ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardPlus className="h-3.5 w-3.5" />} Создать задачу
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-amber-200 bg-white p-3">
          <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-amber-700">Процессуальные сроки</h3>
          {prompt.deadlineSuggestions.length > 0 ? (
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              {prompt.deadlineSuggestions.map((suggestion) => (
                <div key={suggestion.key} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="font-semibold text-slate-900">{suggestion.title}</div>
                  <div className="mt-1 text-xs text-slate-600">{suggestion.description}</div>
                  <button
                    type="button"
                    onClick={() => onPrepareDeadline(suggestion)}
                    aria-label={`Подготовить срок: ${suggestion.title}`}
                    className="mt-3 inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50">
                    <Clock3 className="h-3.5 w-3.5" /> Подготовить срок
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-2 rounded-lg border border-dashed border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Для этого этапа нет обязательной подсказки по судебному сроку. Если срок нужен, откройте вкладку «Суд» и добавьте его вручную.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function SummaryCard({ label, value, tone = 'slate', hint }: { label: string; value: string; tone?: SummaryTone; hint?: string }) {
  const toneClasses = tone === 'emerald'
    ? {
        surface: 'border-emerald-200 border-l-emerald-500 bg-emerald-50/40',
        label: 'text-emerald-700',
        value: 'text-emerald-900',
      }
    : tone === 'rose'
      ? {
          surface: 'border-rose-200 border-l-rose-500 bg-rose-50/50',
          label: 'text-rose-700',
          value: 'text-rose-900',
        }
      : tone === 'amber'
        ? {
            surface: 'border-amber-200 border-l-amber-500 bg-amber-50/50',
            label: 'text-amber-700',
            value: 'text-amber-950',
          }
        : tone === 'cyan'
          ? {
              surface: 'border-cyan-200 border-l-cyan-500 bg-cyan-50/40',
              label: 'text-cyan-700',
              value: 'text-cyan-950',
            }
          : {
              surface: 'border-slate-200 border-l-slate-300 bg-white',
              label: 'text-slate-500',
              value: 'text-slate-900',
            };
  return (
    <div role="group" aria-label={`${label}: ${value}${hint ? `. ${hint}` : ''}`} className={`min-w-0 rounded-xl border border-l-4 p-3 shadow-sm ${toneClasses.surface}`}>
      <div className={`text-[11px] font-semibold uppercase tracking-[0.12em] ${toneClasses.label}`}>{label}</div>
      <div className={`mt-1.5 break-words text-base font-bold leading-5 ${toneClasses.value}`}>{value}</div>
      {hint ? <div className={`mt-1 break-words text-xs font-medium leading-4 ${toneClasses.value} opacity-75`}>{hint}</div> : null}
    </div>
  );
}

function InfoSection({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">{title}</h2>
      <dl className="mt-4 space-y-3">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-1 text-sm sm:grid-cols-[160px_1fr]">
            <dt className="text-slate-500">{label}</dt>
            <dd className="font-medium text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function TextBlock({ title, value }: { title: string; value: string }) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">{title}</h2>
      <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{value}</p>
    </section>
  );
}

function buildParticipantDirectoryOptions({ sourceType, clients, legalEntities, contacts }: {
  sourceType: ParticipantSourceType;
  clients: Client[];
  legalEntities: LegalEntityDirectoryItem[];
  contacts: ContactDirectoryItemDto[];
}): ParticipantDirectoryOption[] {
  return sourceType === 'client'
    ? clients
      .filter((client) => client.isActive !== false)
      .map((client) => ({
        key: `client:${client.id}`,
        sourceType: 'client' as const,
        sourceId: client.id,
        label: client.name || `Клиент #${client.id}`,
        description: [client.company, client.phone, client.email].filter(Boolean).join(' · '),
      }))
    : sourceType === 'legalEntity'
      ? legalEntities.map((entity) => ({
        key: `legalEntity:${entity.id}`,
        sourceType: 'legalEntity' as const,
        sourceId: entity.id,
        label: entity.shortName || entity.fullName || `Юрлицо #${entity.id}`,
        description: [entity.inn ? `ИНН ${entity.inn}` : null, entity.phone, entity.email].filter(Boolean).join(' · '),
      }))
      : contacts
        .filter((contact) => contact.sourceType === 'external' && contact.isActive === true && !contact.auditIsDeleted
          && typeof contact.fullName === 'string' && contact.fullName.trim())
        .map((contact) => ({
          key: `externalContact:${contact.sourceId}`,
          sourceType: 'externalContact' as const,
          sourceId: contact.sourceId,
          label: contact.fullName || `Контакт #${contact.sourceId}`,
          description: [contact.organizationName, contact.phone, contact.email].filter(Boolean).join(' · '),
        }));
}

function filterParticipantDirectoryOptions(options: ParticipantDirectoryOption[], relatedParties: ClientCaseRelatedParty[]) {
  const linkedKeys = new Set(relatedParties.map(party => {
    const sourceId = getRelatedPartySourceId(party);
    return sourceId ? `${party.sourceType}:${sourceId}` : null;
  }));
  const available = options.filter(option => !linkedKeys.has(option.key)).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  if (available[0]?.sourceType !== 'externalContact') return available;

  // Count after merging pages and excluding existing links. The same label is used in both pickers.
  const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru');
  const counts = new Map<string, number>();
  for (const option of available) {
    const name = nameKey(option.label);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return available.map(option => (counts.get(nameKey(option.label)) ?? 0) > 1
    ? { ...option, label: option.label.trim() + ' · #' + option.sourceId }
    : option);
}

function getRelatedPartySourceId(party: ClientCaseRelatedParty) {
  if (party.sourceId) return party.sourceId;
  if (party.sourceType === 'client') return party.clientId ?? null;
  if (party.sourceType === 'legalEntity') return party.legalEntityId ?? null;
  if (party.sourceType === 'externalContact') return party.externalContactId ?? null;
  return null;
}

function getRelatedPartySourceLabel(party: ClientCaseRelatedParty) {
  if (party.sourceType === 'client') return 'Физическое лицо';
  if (party.sourceType === 'legalEntity') return 'Юридическое лицо';
  return 'Контакт';
}

function getRelatedPartyContactLine(party: ClientCaseRelatedParty, showContacts: boolean) {
  const values = [
    party.phone ? (showContacts ? party.phone : maskSensitiveValue(party.phone)) : null,
    party.email ? (showContacts ? party.email : maskSensitiveValue(party.email, 6)) : null,
  ].filter(Boolean);

  return values.join(' · ');
}

function RelatedParties({
  parties,
  actionOwner,
  busy,
  canRevealContacts,
  showArchived,
  onToggleArchived,
  onOpenClient,
  onOpenLegalEntity,
  onDelete,
  onRestore,
  deletingPartyId,
  restoringPartyId,
}: {
  parties: ClientCaseRelatedParty[];
  actionOwner: CaseOperationParent;
  busy: boolean;
  canRevealContacts: boolean;
  showArchived: boolean;
  onToggleArchived: () => void;
  onOpenClient?: (clientId: number) => void;
  onOpenLegalEntity?: (legalEntityId: number) => void;
  onDelete?: (party: ClientCaseRelatedParty) => void;
  onRestore?: (party: ClientCaseRelatedParty) => void;
  deletingPartyId?: number | null;
  restoringPartyId?: number | null;
}) {
  const [showContacts, setShowContacts] = useState(false);
  const [auditPartyId, setAuditPartyId] = useState<number | null>(null);
  const auditParty = parties.find((party) => party.id === auditPartyId) ?? null;
  const contactsVisible = canRevealContacts && showContacts;
  if (!actionOwner.capture()) return null;

  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <button
        type="button"
        onClick={() => { if (actionOwner.capture()) onToggleArchived(); }}
        className="mb-3 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
        {showArchived ? 'Скрыть архив' : 'Показать архив'}
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Связанные лица</h2>
        {parties.some((party) => party.phone || party.email) ? (
          <button
            type="button"
            onClick={() => { if (canRevealContacts && actionOwner.capture()) setShowContacts((value) => !value); }}
            disabled={!canRevealContacts}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400">
            {!canRevealContacts ? <LockKeyhole className="h-3.5 w-3.5" /> : null}
            {!canRevealContacts ? 'Контакты скрыты по роли' : contactsVisible ? 'Скрыть контакты' : 'Показать контакты'}
          </button>
        ) : null}
      </div>
      {parties.length === 0 ? <div className="mt-3 text-sm text-slate-500">Связанные лица пока не добавлены.</div> : null}
      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {parties.map((party) => (
          <div key={party.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
            <div className="font-semibold text-slate-900">{party.displayName}</div>
            <div className="mt-1 text-sm text-slate-500">{party.role || 'Участник'}</div>
            <div className="mt-1 text-xs text-slate-500">{getRelatedPartySourceLabel(party)}</div>
            {party.organizationName && party.organizationName !== party.displayName ? (
              <div className="mt-1 text-sm text-slate-600">{party.organizationName}</div>
            ) : null}
            {party.createdAt ? (
              <div className="mt-1 text-xs text-slate-500">Добавлен <time dateTime={party.createdAt}>{formatRuDateTime(party.createdAt)}</time></div>
            ) : null}
            {party.isArchived ? (
              <div className="mt-2 space-y-1 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <div className="inline-flex rounded-full bg-white/70 px-2 py-1 font-semibold text-amber-700">
                  Архивная связь
                </div>
                <div>
                  Архивировано: {formatRuDateTime(party.archivedAt) || 'дата не указана'}
                  {party.archivedByUserName ? ` · ${party.archivedByUserName}` : ''}
                </div>
                {party.archiveReason ? <div>Причина: {party.archiveReason}</div> : null}
              </div>
            ) : null}
            {party.phone || party.email ? (
              <div className="mt-2 text-xs text-slate-500">{getRelatedPartyContactLine(party, contactsVisible)}</div>
            ) : null}
            {party.notes ? <div className="mt-2 text-xs text-slate-500">{party.notes}</div> : null}
            <button
              type="button"
              onClick={() => { if (actionOwner.capture()) setAuditPartyId((current) => (current === party.id ? null : party.id)); }}
              aria-label={`${auditPartyId === party.id ? 'Скрыть историю' : 'История'} участника ${party.displayName}`}
              className="mt-3 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-white">
              {auditPartyId === party.id ? 'Скрыть историю' : 'История'}
            </button>
            {party.sourceType === 'client' && (party.clientId || party.sourceId) && onOpenClient ? (
              <button
                type="button"
                onClick={() => onOpenClient((party.clientId ?? party.sourceId)!)}
                aria-label={`Открыть участника ${party.displayName}`}
                className="mt-3 rounded-md border border-blue-100 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50">
                Открыть
              </button>
            ) : null}
            {party.sourceType === 'legalEntity' && (party.legalEntityId || party.sourceId) && onOpenLegalEntity ? (
              <button
                type="button"
                onClick={() => onOpenLegalEntity((party.legalEntityId ?? party.sourceId)!)}
                aria-label={`Открыть участника ${party.displayName}`}
                className="mt-3 rounded-md border border-blue-100 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50">
                Открыть
              </button>
            ) : null}
            {onRestore && party.isArchived ? (
              <button
                type="button"
                onClick={() => onRestore(party)}
                disabled={busy || restoringPartyId === party.id}
                aria-label={`Восстановить связь с участником ${party.displayName}`}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                {restoringPartyId === party.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Восстановить
              </button>
            ) : null}
            {onDelete && !party.isArchived ? (
              <button
                type="button"
                onClick={() => onDelete(party)}
                disabled={busy || deletingPartyId === party.id}
                aria-label={`Удалить связь с участником ${party.displayName}`}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-rose-100 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                {deletingPartyId === party.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Удалить
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {auditParty ? (
        <div className="mt-4">
          <ObjectAuditHistoryCard
            objectType="client-case-related-party"
            objectId={auditParty.id}
            compact
          />
        </div>
      ) : null}
    </section>
  );
}

function TaskList({
  caseId,
  canEditTasks,
  canEditTaskBilling,
  invoiceAccessKey,
  billingBusy,
  onBusyChange,
  canExportTasks,
  onTasksChanged,
  onTaskBillingChanged,
  pageData,
  progress,
  filter,
  onFilterChange,
  filtersExpanded,
  onFiltersExpandedChange,
  onCreateTask,
  stageTaskTemplates,
  onCreateStageTask,
  creatingTask,
  canCreateTask,
  onOpenTask,
}: {
  caseId: number;
  canEditTasks: boolean;
  canEditTaskBilling: boolean;
  invoiceAccessKey?: string | null;
  billingBusy: boolean;
  onBusyChange: (busy: boolean) => void;
  canExportTasks: boolean;
  onTasksChanged: (message: string) => void;
  onTaskBillingChanged: (message: string) => void;
  pageData: ReturnType<typeof useCaseTaskPage>;
  progress: number | null;
  filter: CaseTaskFilter;
  onFilterChange: (filter: CaseTaskFilter) => void;
  filtersExpanded: boolean;
  onFiltersExpandedChange: (expanded: boolean) => void;
  onCreateTask: () => void;
  stageTaskTemplates: CaseStageTaskTemplate[];
  onCreateStageTask: (template: CaseStageTaskTemplate) => void;
  creatingTask: boolean;
  canCreateTask: boolean;
  onOpenTask?: (taskId: number) => void;
}) {
  const { items: tasks, counts } = pageData;
  const filterGroupId = useId();
  const asOf = new Date();
  const paginationTotal = pageData.loading || pageData.error ? counts?.[filter] ?? 0 : pageData.total;
  const totalPages = Math.max(1, Math.ceil(paginationTotal / pageData.pageSize));
  const hasRowActions = Boolean(onOpenTask) || canEditTasks || canEditTaskBilling || canExportTasks;

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
      <div>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-blue-900"><ClipboardCheck className="h-5 w-5" aria-hidden="true" />Задачи по делу ({counts?.all ?? '—'})</h2>
            <div className="mt-1 text-sm text-slate-500">Прогресс: {progress === null ? 'недоступен' : `${progress}%`}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-label="Фильтры задач" title="Фильтры задач"
              aria-expanded={filtersExpanded} aria-controls={filtersExpanded ? filterGroupId : undefined}
              onClick={() => onFiltersExpandedChange(!filtersExpanded)}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${filtersExpanded ? 'border-blue-200 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600'}`}>
              <ListFilter className="h-4 w-4" aria-hidden="true" />
            </button>
            {filtersExpanded ? <div id={filterGroupId} className="flex flex-wrap items-center gap-2" role="group" aria-label="Фильтры списка задач">
            {CASE_TASK_FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={billingBusy}
                onClick={() => onFilterChange(option.value)}
                aria-pressed={filter === option.value}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${filter === option.value ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                {option.label} · {counts?.[option.value] ?? '—'}
              </button>
            ))}
            </div> : <span role="status" className="rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-600" aria-label={`Текущий фильтр задач: ${CASE_TASK_FILTERS.find((option) => option.value === filter)?.label}`}>
              {CASE_TASK_FILTERS.find((option) => option.value === filter)?.label} · {counts?.[filter] ?? '—'}
            </span>}
            {canCreateTask ? (
              <button
                type="button"
                onClick={() => void onCreateTask()}
                disabled={creatingTask}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
                {creatingTask ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPlus className="h-4 w-4" />} Создать
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {canCreateTask && stageTaskTemplates.length > 0 ? (
        <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-blue-700">Подсказки по этапу</h3>
              <div className="mt-1 text-sm text-slate-600">Создайте типовую задачу с уже заполненными названием, описанием, приоритетом и связью с делом.</div>
            </div>
          </div>
          <div className="mt-3 grid gap-2 lg:grid-cols-2">
            {stageTaskTemplates.map((template) => (
              <div key={template.key} className="rounded-lg border border-blue-100 bg-white p-3">
                <div className="text-xs font-semibold uppercase tracking-[0.12em] text-blue-600">{template.stageLabel}</div>
                <div className="mt-1 font-semibold text-slate-900">{template.title}</div>
                <div className="mt-1 line-clamp-2 text-sm text-slate-600">{template.description}</div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
                    {PRIORITY_LABELS[template.priority]}
                  </span>
                  <button
                    type="button"
                    onClick={() => void onCreateStageTask(template)}
                    disabled={creatingTask}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                    {creatingTask ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPlus className="h-4 w-4" />} Создать по шаблону
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {pageData.summaryError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Не удалось получить счётчики задач.
          <button type="button" onClick={pageData.refresh} className="rounded underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Повторить загрузку счётчиков</button>
        </div>
      ) : null}
      {pageData.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          Не удалось загрузить задачи дела.
          <button type="button" onClick={pageData.refresh} className="rounded underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Повторить загрузку задач</button>
        </div>
      ) : pageData.loading ? (
        <LoadingBlock label="Загрузка задач по делу..." />
      ) : tasks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 p-3 text-sm text-slate-500">По выбранному фильтру задач нет.</div>
      ) : null}
      <CaseTaskActions scopeKey={`${caseId}:${filter}:${pageData.page}:${pageData.pageSize}`} onBusyChange={onBusyChange}
        tasks={tasks} caseId={caseId} loading={pageData.loading || Boolean(pageData.error)}
        canEdit={canEditTasks} canEditBilling={canEditTaskBilling} invoiceAccessKey={invoiceAccessKey} canExport={canExportTasks} statusLabels={TASK_STATUS_LABELS} onChanged={onTasksChanged} onBillingChanged={onTaskBillingChanged}>
        {(selection) => <div className="max-w-full overflow-x-auto rounded-xl border border-slate-200 bg-white" aria-busy={pageData.loading}>
        <table aria-label="Задачи дела" className="w-full min-w-[640px] table-fixed text-left text-sm">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500">
            <tr>
              {selection.enabled ? <th scope="col" className="w-9 px-2 py-2"><SystemCheckbox
                aria-label="Выбрать все задачи на этой странице" checked={selection.allSelected}
                indeterminate={selection.selected.size > 0 && !selection.allSelected} disabled={selection.busy}
                onChange={selection.toggleAll} /></th> : null}
              <th scope="col" className="w-[29%] px-3 py-2">Задача</th>
              <th scope="col" className="w-[22%] px-3 py-2">Исполнитель</th>
              <th scope="col" className="w-[17%] px-3 py-2">Срок</th>
              <th scope="col" className="w-[18%] px-2 py-2">Статус</th>
              <th scope="col" className="w-[14%] px-2 py-2 text-[11px] tracking-normal">Результат</th>
              {hasRowActions ? <th scope="col" className="relative w-9 px-1 py-2"><span className="sr-only">Действия</span></th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {tasks.map((task) => {
              const typeOption = TASK_TYPE_OPTIONS.find((option) => option.value === task.type) ?? TASK_TYPE_OPTIONS[0];
              const TypeIcon = typeOption.icon;
              const assigneeName = task.assigneeName?.trim() || '—';
              const overdue = isTaskOverdue(task, asOf);
              const initials = assigneeName === '—' ? '' : Array.from(assigneeName.split(/\s+/).slice(0, 2)
                .map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('ru')).slice(0, 2).join('');
              return (
                <tr key={task.id} className={selection.selected.has(task.id) ? 'bg-blue-50' : 'hover:bg-slate-50 focus-within:bg-slate-50'}>
                  {selection.enabled ? <td className="px-2 py-2"><SystemCheckbox
                    aria-label={`Выбрать задачу: ${task.title}`} checked={selection.selected.has(task.id)}
                    disabled={selection.busy} onChange={() => selection.toggle(task.id)} /></td> : null}
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    <div className="flex min-w-0 items-start gap-2">
                      <span role="img" aria-label={`Тип задачи: ${typeOption.label}`} title={typeOption.label} className="mt-0.5 shrink-0 text-blue-700">
                        <TypeIcon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      {onOpenTask ? (
                        <button
                          type="button"
                          onClick={() => onOpenTask(task.id)}
                          aria-label={`Открыть задачу: ${task.title}`}
                          className="min-w-0 rounded text-left font-semibold text-blue-700 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                          {task.title}
                        </button>
                      ) : <span className="min-w-0 [overflow-wrap:anywhere]">{task.title}</span>}
                    </div>
                  </td>
                  <td className="px-2 py-2 text-xs leading-5 text-slate-700">
                    <div className="flex min-w-0 items-start gap-1.5">
                      {initials ? <span aria-hidden="true" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-[10px] font-semibold text-blue-700">{initials}</span> : null}
                      <span className="min-w-0 [overflow-wrap:anywhere]">{assigneeName}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-xs text-slate-700">
                    {formatRuDateTime(task.dueAt) || '—'}
                    {overdue && <span className="mt-1 block w-fit max-w-full rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 [overflow-wrap:anywhere]">Просрочена</span>}
                  </td>
                  <td className="px-2 py-2 text-xs [overflow-wrap:anywhere]"><span className={`inline-flex max-w-full rounded-md px-1.5 py-0.5 text-[11px] font-medium ${taskStatusClass(task.status)}`}>{TASK_STATUS_LABELS[task.status] ?? task.status}</span></td>
                  <td className="whitespace-pre-line px-2 py-2 text-xs text-slate-700 [overflow-wrap:anywhere]">{task.result?.trim() || '—'}</td>
                  {hasRowActions ? <td className="px-1 py-2"><CaseTaskRowMenu task={task} caseId={caseId}
                    disabled={selection.busy} canSelect={selection.enabled} selected={selection.selected.has(task.id)}
                    onToggle={() => selection.toggle(task.id)} canExport={canExportTasks}
                    statusLabels={TASK_STATUS_LABELS} onOpenTask={onOpenTask} /></td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>}
      </CaseTaskActions>
      {!pageData.loading && !pageData.error ? (
        <div className="text-sm text-slate-500" aria-live="polite">Показано {tasks.length} из {pageData.total}</div>
      ) : null}
      <fieldset disabled={billingBusy} className="m-0 min-w-0 max-w-full border-0 p-0"><TablePagination
        page={pageData.page}
        totalPages={totalPages}
        totalItems={paginationTotal}
        pageSize={pageData.pageSize}
        pageSizeOptions={CASE_TASK_PAGE_SIZES}
        onPageChange={pageData.setPage}
        onPageSizeChange={pageData.setPageSize}
        recordsLabel="Найдено задач"
        previousLabel="Предыдущая страница задач"
        nextLabel="Следующая страница задач"
        className="!gap-3 !p-3 [&>div:last-child]:flex-wrap"
      /></fieldset>
    </div>
  );
}

type CourtTimelineState = 'done' | 'today' | 'future' | 'unknown';
type CourtTimelineKind = 'hearing' | 'deadline' | 'milestone' | 'sync';

interface CourtTimelineEntry {
  id: string;
  label: string;
  value?: string | null;
  description?: string | null;
  allDay?: boolean;
  kind: CourtTimelineKind;
  state: CourtTimelineState;
}

const COURT_TIMELINE_STATE_LABELS: Record<CourtTimelineState, string> = {
  done: 'Прошло',
  today: 'Сегодня',
  future: 'Предстоит',
  unknown: 'Без даты',
};

const COURT_TIMELINE_STATE_CLASSES: Record<CourtTimelineState, string> = {
  done: 'bg-slate-100 text-slate-600',
  today: 'bg-amber-50 text-amber-700',
  future: 'bg-cyan-50 text-cyan-700',
  unknown: 'bg-slate-50 text-slate-500',
};

function getCourtTimelineState(value?: string | null): CourtTimelineState {
  if (!value) {
    return 'unknown';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'unknown';
  }

  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dayTime = day.getTime();
  const todayTime = today.getTime();

  if (dayTime === todayTime) {
    return 'today';
  }

  return dayTime < todayTime ? 'done' : 'future';
}

function buildCourtTimeline(
  caseItem: ClientCase, logs: ClientCaseCourtSyncLog[],
  instances: ClientCaseCourtInstance[], events: ClientCaseCourtEvent[],
): CourtTimelineEntry[] {
  const registered = new Map<string, CourtTimelineEntry>();
  for (const instance of instances) {
    if (instance.clientCaseId !== caseItem.id || !instance.id) continue;
    for (const complaint of instance.complaints) {
      if (complaint.clientCaseId !== caseItem.id || complaint.courtInstanceId !== instance.id
        || complaint.isArchived || !complaint.filedAt || !['filed', 'accepted'].includes(complaint.status)) continue;
      const id = `complaint-${complaint.id}`;
      const by = complaint.filedBy === 'ours' ? 'Наша сторона' : complaint.filedBy === 'opponent' ? 'Другая сторона' : 'Сторона не указана';
      registered.set(id, {
        id, kind: 'milestone', label: `Подача жалобы · ${complaint.title}`,
        description: `${instance.instanceLabel} → ${complaint.targetInstanceLabel} · ${by} · ${complaint.statusLabel}`,
        value: complaint.filedAt, allDay: true, state: getCourtTimelineState(complaint.filedAt),
      });
    }
  }
  for (const event of events) {
    if (event.clientCaseId !== caseItem.id || event.eventType !== 'movement'
      || !event.scheduledAt || ['archived', 'cancelled'].includes(event.movementStatus)) continue;
    const id = `movement-${event.id}`;
    registered.set(id, {
      id, kind: 'milestone', label: `Движение дела · ${event.title}`,
      description: [event.courtInstanceLabel, event.courtName, event.movementStatusLabel, event.resultSummary].filter(Boolean).join(' · '),
      value: event.scheduledAt, allDay: event.allDay, state: getCourtTimelineState(event.scheduledAt),
    });
  }
  const entries: CourtTimelineEntry[] = [
    ...registered.values(),
    {
      id: 'claim-filed',
      label: 'Подача заявления',
      value: caseItem.claimFiledAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.claimFiledAt),
    },
    {
      id: 'court-registered',
      label: 'Зарегистрировано судом',
      value: caseItem.courtRegisteredAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.courtRegisteredAt),
    },
    {
      id: 'next-hearing',
      label: 'Ближайшее заседание',
      value: caseItem.nextHearingAt,
      description: [caseItem.courtroom, caseItem.judgeName].filter(Boolean).join(' · '),
      kind: 'hearing' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.nextHearingAt),
    },
    {
      id: 'decision',
      label: 'Решение суда',
      value: caseItem.courtDecisionAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.courtDecisionAt),
    },
    {
      id: 'decision-effective',
      label: 'Решение вступило в силу',
      value: caseItem.courtDecisionEffectiveAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.courtDecisionEffectiveAt),
    },
    {
      id: 'writ-received',
      label: 'Исполнительный лист получен',
      value: caseItem.executiveWritReceivedAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.executiveWritReceivedAt),
    },
    {
      id: 'writ-submitted',
      label: caseItem.executiveWritSubmittedTo === 'bank' ? 'Исполнительный лист подан в банк' : 'Исполнительный лист подан в ФССП',
      value: caseItem.executiveWritSubmittedAt,
      kind: 'milestone' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.executiveWritSubmittedAt),
    },
    {
      id: 'appeal',
      label: 'Апелляция',
      value: caseItem.appealDeadlineAt,
      kind: 'deadline' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.appealDeadlineAt),
    },
    {
      id: 'cassation',
      label: 'Кассация',
      value: caseItem.cassationDeadlineAt,
      kind: 'deadline' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.cassationDeadlineAt),
    },
    {
      id: 'motion',
      label: 'Ходатайства',
      value: caseItem.motionDeadlineAt,
      kind: 'deadline' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.motionDeadlineAt),
    },
    {
      id: 'objection',
      label: 'Возражения',
      value: caseItem.objectionDeadlineAt,
      kind: 'deadline' as CourtTimelineKind,
      state: getCourtTimelineState(caseItem.objectionDeadlineAt),
    },
    ...logs.map((log) => ({
      id: `sync-${log.id}`,
      label: courtCheckLabel(log),
      value: log.occurredAt,
      description: log.message,
      kind: 'sync' as CourtTimelineKind,
      state: getCourtTimelineState(log.occurredAt),
    })),
  ].filter((entry) => Boolean(entry.value) || entry.kind === 'sync');

  return entries.sort((left, right) => {
    const leftTime = Date.parse(left.value ?? '');
    const rightTime = Date.parse(right.value ?? '');
    const normalizedLeft = Number.isFinite(leftTime) ? leftTime : Number.MAX_SAFE_INTEGER;
    const normalizedRight = Number.isFinite(rightTime) ? rightTime : Number.MAX_SAFE_INTEGER;
    return normalizedLeft - normalizedRight;
  });
}

function CourtTimeline({ entries }: { entries: CourtTimelineEntry[] }) {
  if (entries.length === 0) {
    return (
      <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
        Судебные даты и события по делу пока не заполнены.
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-0">
      {entries.map((entry, index) => (
        <div key={entry.id} className="grid grid-cols-[28px_1fr] gap-3">
          <div className="relative flex justify-center">
            <span className={`mt-1 h-3 w-3 rounded-full border-2 border-white shadow ring-2 ${entry.state === 'future' ? 'bg-cyan-500 ring-cyan-100' : entry.state === 'today' ? 'bg-amber-500 ring-amber-100' : 'bg-slate-400 ring-slate-100'}`} />
            {index < entries.length - 1 ? <span className="absolute top-5 bottom-0 w-px bg-slate-200" /> : null}
          </div>
          <article className="pb-4">
            <div className="rounded-lg border border-slate-100 bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${COURT_TIMELINE_STATE_CLASSES[entry.state]}`}>
                  {COURT_TIMELINE_STATE_LABELS[entry.state]}
                </span>
                <span className="font-semibold text-slate-900">{entry.label}</span>
                {entry.value ? <span className="text-xs text-slate-400">{entry.allDay ? toRuDate(entry.value) : formatRuDateTime(entry.value)}</span> : null}
              </div>
              {entry.description ? <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-600">{entry.description}</p> : null}
            </div>
          </article>
        </div>
      ))}
    </div>
  );
}

export function CourtSourceProvenance({
  item,
}: {
  item: {
    sourceType?: string | null;
    sourceUrl?: string | null;
    sourceCheckedAt?: string | null;
    sourceConfidence?: string | null;
  };
}) {
  const sourceType = item.sourceType?.trim().toLowerCase();
  if ((!sourceType || sourceType === 'manual') && !item.sourceUrl && !item.sourceCheckedAt) {
    return null;
  }

  const sourceLabel = sourceType ? COURT_SOURCE_LABELS[sourceType] ?? 'Внешний источник' : 'Внешний источник';
  const confidenceLabel = item.sourceConfidence === 'official-source'
    ? 'официальный источник'
    : item.sourceConfidence === 'manual'
      ? 'внесено вручную'
      : item.sourceConfidence || 'достоверность не указана';
  let sourceHref: string | null = null;
  if (item.sourceUrl) {
    try {
      const parsed = new URL(item.sourceUrl);
      sourceHref = parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
      sourceHref = null;
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
      <span className="rounded-full border border-cyan-200 bg-cyan-50 px-2 py-0.5 font-medium text-cyan-800">
        {sourceLabel}
      </span>
      <span>{confidenceLabel}</span>
      {item.sourceCheckedAt ? <span>· проверено {formatRuDateTime(item.sourceCheckedAt)}</span> : null}
      {sourceHref ? (
        <a href={sourceHref} target="_blank" rel="noreferrer" className="font-medium text-blue-600 hover:underline">
          Открыть источник
        </a>
      ) : null}
    </div>
  );
}

function CourtOverviewList<T>({ title, items, loading, failed, empty, onRetry, renderItem }: {
  title: string;
  items: T[];
  loading: boolean;
  failed: boolean;
  empty: string;
  onRetry: () => void;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-bold text-slate-900">{title}</h3>
        {!loading && !failed && <span className="text-xs font-semibold text-slate-500">{items.length}</span>}
      </div>
      <div className="mt-2 space-y-2">
        {loading ? (
          <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Загрузка…
          </p>
        ) : failed ? (
          <div role="alert" className="space-y-1 text-sm text-amber-900">
            <p>Не удалось загрузить данные.</p>
            <button type="button" onClick={onRetry} className="font-semibold underline">Повторить</button>
          </div>
        ) : items.length ? items.slice(0, 5).map(renderItem) : (
          <p className="text-sm text-slate-500">{empty}</p>
        )}
      </div>
    </section>
  );
}

function isArbitrationCard(value: string) {
  try {
    const url = new URL(value.trim());
    return url.origin === 'https://kad.arbitr.ru' && !url.username && !url.password
      && /^\/card\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/?$/i.test(url.pathname)
      && value.trim().length <= 1000;
  } catch {
    return false;
  }
}

function CourtPanel({
  initialOverview,
  onOverviewChange,
  caseItem,
  canEdit,
  busy,
  canViewTasks,
  confirmingNextHearing,
  onConfirmNextHearing,
  timeZoneId,
  courtDirectory,
  courtInstances,
  courtInstancesLoading,
  courtInstancesError,
  activeCourtInstance,
  courtInstanceDraft,
  courtComplaintDraft,
  editingCourtComplaint,
  courtEvents,
  courtDirectoryLoading,
  courtEventsLoading,
  courtEventsError,
  documents,
  documentsLoading,
  documentsLoadError,
  onReloadDocuments,
  onReloadDeadlines,
  courtParties,
  courtPartiesLoading,
  courtPartiesError,
  onReloadCourtParties,
  courtEventDraft,
  courtPartyNameDraft,
  courtPartySideDraft,
  courtPartyRoleDraft,
  courtPartyRepresentativeDraft,
  courtPartyNotesDraft,
  proceduralDeadlines,
  proceduralDeadlinesLoading,
  proceduralDeadlinesError,
  deadlineTypeDraft,
  deadlineTitleDraft,
  deadlineDueAtDraft,
  deadlineWarningDaysDraft,
  deadlineDocumentIdDraft,
  deadlineCourtEventIdDraft,
  deadlineNotesDraft,
  deadlineCalculationPreview,
  logs,
  logsLoading,
  logsError,
  courtSyncSearchResults,
  suggestHigherCourt,
  lastCourtSyncResult,
  savingCourtInstance,
  courtSelectionReady,
  savingCourtComplaint,
  archivingCourtComplaintId,
  savingCourtEvent,
  savingCourtParty,
  archivingCourtPartyId,
  savingProceduralDeadline,
  calculatingProceduralDeadline,
  closingProceduralDeadlineId,
  onRunCourtSync,
  onRecordManualCourtCheck,
  onReloadLogs,
  syncingCourt,
  searchingCourtSync,
  bindingCourtSyncSource,
  courtLinkActions,
  onActiveCourtInstanceChange,
  onCourtInstanceDraftChange,
  onSearchCourtSyncCases,
  onBindCourtSyncCase,
  onCourtComplaintDraftChange,
  onSaveCourtInstance,
  onSaveCourtComplaint,
  onEditCourtComplaint,
  onCancelCourtComplaintEdit,
  onArchiveCourtComplaint,
  onCourtEventDraftChange,
  onAddCourtEvent,
  onRecordHearingOutcome,
  onCourtPartyNameChange,
  onCourtPartySideChange,
  onCourtPartyRoleChange,
  onCourtPartyRepresentativeChange,
  onCourtPartyNotesChange,
  onAddCourtParty,
  onArchiveCourtParty,
  onDeadlineTypeChange,
  onDeadlineTitleChange,
  onDeadlineDueAtChange,
  onDeadlineWarningDaysChange,
  onDeadlineDocumentIdChange,
  onDeadlineCourtEventIdChange,
  onDeadlineNotesChange,
  onCalculateProceduralDeadline,
  onAddProceduralDeadline,
  onCloseProceduralDeadline,
}: {
  initialOverview: boolean;
  onOverviewChange: (value: boolean) => void;
  caseItem: ClientCase;
  canEdit: boolean;
  busy: boolean;
  canViewTasks: boolean;
  confirmingNextHearing: boolean;
  onConfirmNextHearing: () => void;
  timeZoneId: string;
  courtDirectory: ClientCaseCourt[];
  courtInstances: ClientCaseCourtInstance[];
  courtInstancesLoading: boolean;
  courtInstancesError: string | null;
  activeCourtInstance: string;
  courtInstanceDraft: CourtInstanceDraft;
  courtComplaintDraft: CourtComplaintDraft;
  editingCourtComplaint: ClientCaseCourtComplaint | null;
  courtEvents: ClientCaseCourtEvent[];
  courtDirectoryLoading: boolean;
  courtEventsLoading: boolean;
  courtEventsError: string | null;
  documents: ClientCaseDocument[];
  documentsLoading: boolean;
  documentsLoadError: boolean;
  onReloadDocuments: () => void;
  onReloadDeadlines: () => void;
  courtParties: ClientCaseCourtParty[];
  courtPartiesLoading: boolean;
  courtPartiesError: string | null;
  onReloadCourtParties: () => void;
  courtEventDraft: CourtEventDraft;
  courtPartyNameDraft: string;
  courtPartySideDraft: string;
  courtPartyRoleDraft: string;
  courtPartyRepresentativeDraft: string;
  courtPartyNotesDraft: string;
  proceduralDeadlines: ClientCaseProceduralDeadline[];
  proceduralDeadlinesLoading: boolean;
  proceduralDeadlinesError: string | null;
  deadlineTypeDraft: string;
  deadlineTitleDraft: string;
  deadlineDueAtDraft: string;
  deadlineWarningDaysDraft: string;
  deadlineDocumentIdDraft: string;
  deadlineCourtEventIdDraft: string;
  deadlineNotesDraft: string;
  deadlineCalculationPreview: ProceduralDeadlineCalculationResult | null;
  logs: ClientCaseCourtSyncLog[];
  logsLoading: boolean;
  logsError: string | null;
  courtSyncSearchResults: ClientCaseCourtSyncSearchResult[];
  suggestHigherCourt: boolean;
  lastCourtSyncResult: ClientCaseCourtSyncRun | null;
  savingCourtInstance: boolean;
  courtSelectionReady: boolean;
  savingCourtComplaint: boolean;
  archivingCourtComplaintId: number | null;
  savingCourtEvent: boolean;
  savingCourtParty: boolean;
  archivingCourtPartyId: number | null;
  savingProceduralDeadline: boolean;
  calculatingProceduralDeadline: boolean;
  closingProceduralDeadlineId: number | null;
  onRunCourtSync: () => void;
  onRecordManualCourtCheck: () => void;
  onReloadLogs: () => void;
  syncingCourt: boolean;
  searchingCourtSync: boolean;
  bindingCourtSyncSource: boolean;
  courtLinkActions: ReactNode;
  onActiveCourtInstanceChange: (value: string, result?: ClientCaseCourtSyncSearchResult) => void;
  onCourtInstanceDraftChange: (draft: CourtInstanceDraft) => void;
  onSearchCourtSyncCases: () => void;
  onBindCourtSyncCase: (result: ClientCaseCourtSyncSearchResult, trigger: HTMLButtonElement) => void;
  onCourtComplaintDraftChange: (draft: CourtComplaintDraft) => void;
  onSaveCourtInstance: () => void;
  onSaveCourtComplaint: () => void;
  onEditCourtComplaint: (complaint: ClientCaseCourtComplaint) => void;
  onCancelCourtComplaintEdit: () => void;
  onArchiveCourtComplaint: (complaint: ClientCaseCourtComplaint) => void;
  onCourtEventDraftChange: (change: Partial<CourtEventDraft>) => void;
  onAddCourtEvent: () => void;
  onRecordHearingOutcome: (courtEventId: number, outcome: 'postponed' | 'considered' | 'interim', note: string) => Promise<boolean>;
  onCourtPartyNameChange: (value: string) => void;
  onCourtPartySideChange: (value: string) => void;
  onCourtPartyRoleChange: (value: string) => void;
  onCourtPartyRepresentativeChange: (value: string) => void;
  onCourtPartyNotesChange: (value: string) => void;
  onAddCourtParty: () => void;
  onArchiveCourtParty: (party: ClientCaseCourtParty) => void;
  onDeadlineTypeChange: (value: string) => void;
  onDeadlineTitleChange: (value: string) => void;
  onDeadlineDueAtChange: (value: string) => void;
  onDeadlineWarningDaysChange: (value: string) => void;
  onDeadlineDocumentIdChange: (value: string) => void;
  onDeadlineCourtEventIdChange: (value: string) => void;
  onDeadlineNotesChange: (value: string) => void;
  onCalculateProceduralDeadline: () => void;
  onAddProceduralDeadline: () => void;
  onCloseProceduralDeadline: (deadline: ClientCaseProceduralDeadline) => void;
}) {
  const hasCourtBinding = Boolean(caseItem.courtName || caseItem.courtCaseNumber || caseItem.judicialUid || caseItem.courtUrl);
  const hasInstanceBinding = caseItem.hasStoredCourtInstanceBinding === true || hasStoredCourtInstanceBinding(courtInstances, caseItem.id);
  const isPretrialCase = isPretrialCaseStage(caseItem);
  const deadlines = [
    ['Подача заявления', caseItem.claimFiledAt],
    ['Регистрация в суде', caseItem.courtRegisteredAt],
    ['Ближайшее заседание', caseItem.nextHearingAt],
    ['Решение суда', caseItem.courtDecisionAt],
    ['Решение вступило в силу', caseItem.courtDecisionEffectiveAt],
    ['Исполнительный лист получен', caseItem.executiveWritReceivedAt],
    [caseItem.executiveWritSubmittedTo === 'bank' ? 'Исполнительный лист подан в банк' : 'Исполнительный лист подан в ФССП', caseItem.executiveWritSubmittedAt],
    ['Апелляция', caseItem.appealDeadlineAt],
    ['Кассация', caseItem.cassationDeadlineAt],
    ['Ходатайства', caseItem.motionDeadlineAt],
    ['Возражения', caseItem.objectionDeadlineAt],
  ].filter(([, value]) => Boolean(value)) as Array<[string, string]>;
  const activeProceduralDeadlines = proceduralDeadlines.filter((item) => item.status !== 'closed' && item.status !== 'cancelled' && item.status !== 'archived');
  const inactiveProceduralDeadlines = proceduralDeadlines.filter((item) => item.status === 'closed' || item.status === 'cancelled' || item.status === 'archived');
  const courtTimeline = buildCourtTimeline(caseItem, logs, courtInstances, courtEvents);
  const selectedCourtInstance = courtInstances.find((item) => item.instance === activeCourtInstance);
  const selectedCourtInstanceMeta = COURT_INSTANCE_TABS.find((item) => item.value === activeCourtInstance) ?? COURT_INSTANCE_TABS[0];
  const courtScope = JSON.stringify([caseItem.id, activeCourtInstance, selectedCourtInstance?.id, selectedCourtInstance?.courtUrl]);
  const [courtMode, setCourtMode] = useState<{ scope: string; arbitration: boolean } | null>(null);
  const kadCard = isArbitrationCard(courtInstanceDraft.courtUrl);
  const arbitration = courtMode?.scope === courtScope ? courtMode.arbitration : kadCard;
  const wrongCourtLink = arbitration !== kadCard;
  const selectedCourtEvents = courtEvents.filter((event) => event.courtInstance === activeCourtInstance);
  const selectedActiveCourtEvents = selectedCourtEvents.filter((event) => (event.movementStatus || '').trim().toLowerCase() !== 'archived');
  const selectedArchivedCourtEventsCount = selectedCourtEvents.length - selectedActiveCourtEvents.length;
  const courtDirectoryForInstance = courtDirectory.filter(court => isCourtForInstance(court, activeCourtInstance));
  const searchCourts = courtDirectoryForInstance.filter(court => court.isActive && court.url?.trim());
  const transferAvailable = canEdit && !courtInstancesLoading && !courtInstancesError && !editingCourtComplaint;
  const [courtSafeModeExpanded, setCourtSafeModeExpanded] = useState(false);
  const [editingHearingOutcomeId, setEditingHearingOutcomeId] = useState<number | null>(null);
  const [hearingOutcomeDraft, setHearingOutcomeDraft] = useState<'postponed' | 'considered' | 'interim'>('considered');
  const [hearingOutcomeNoteDraft, setHearingOutcomeNoteDraft] = useState('');
  const [savingHearingOutcome, setSavingHearingOutcome] = useState(false);
  const saveHearingOutcome = async () => {
    if (editingHearingOutcomeId === null || savingHearingOutcome) return;
    setSavingHearingOutcome(true);
    try {
      if (await onRecordHearingOutcome(editingHearingOutcomeId, hearingOutcomeDraft, hearingOutcomeNoteDraft)) {
        setEditingHearingOutcomeId(null);
      }
    } finally {
      setSavingHearingOutcome(false);
    }
  };
  const [courtEditMode, setCourtEditMode] = useState(!initialOverview);
  const changeCourtEditMode = (editing: boolean) => {
    if (busy) return;
    setCourtEditMode(editing);
    onOverviewChange(!editing);
  };
  const hasCourtInstanceData = courtInstances.some((instance) => Boolean(
    instance.courtName
    || instance.courtCaseNumber
    || instance.judicialUid
    || instance.courtUrl
    || instance.judgeName
    || instance.courtroom
    || instance.secretaryName
    || instance.notes
    || (instance.complaints?.length ?? 0),
  ));
  const hasStoredCourtData = hasCourtBinding
    || hasCourtInstanceData
    || deadlines.length > 0
    || courtEvents.length > 0
    || proceduralDeadlines.length > 0
    || logs.length > 0
    || courtParties.length > 0;
  const processSummaryLoading = courtEventsLoading || courtInstancesLoading || proceduralDeadlinesLoading;
  const processSummaryErrors = [courtEventsError, courtInstancesError, proceduralDeadlinesError]
    .filter((message): message is string => Boolean(message));
  const showPretrialSafeMode = isPretrialCase
    && !hasStoredCourtData
    && !processSummaryLoading
    && processSummaryErrors.length === 0
    && !courtSafeModeExpanded;
  const courtSyncChangeGroups = [
    {
      key: 'new',
      title: 'Новые',
      items: lastCourtSyncResult?.newItems ?? [],
      className: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    },
    {
      key: 'changed',
      title: 'Изменённые',
      items: lastCourtSyncResult?.changedItems ?? [],
      className: 'border-blue-200 bg-blue-50 text-blue-900',
    },
    {
      key: 'removed',
      title: 'Исчезли из источника',
      items: lastCourtSyncResult?.removedItems ?? [],
      className: 'border-slate-300 bg-slate-50 text-slate-800',
    },
    {
      key: 'conflict',
      title: 'Конфликты',
      items: lastCourtSyncResult?.conflictItems ?? [],
      className: 'border-amber-300 bg-amber-50 text-amber-950',
    },
  ].filter((group) => group.items.length > 0);

  const nextInstance = getNextCourtInstance(activeCourtInstance);
  const canLookForHigherCourt = transferAvailable && ['first', 'appeal'].includes(activeCourtInstance)
    && selectedCourtInstance?.clientCaseId === caseItem.id && !!selectedCourtInstance.courtUrl
    && !!parseJudicialUid(selectedCourtInstance.judicialUid || caseItem.judicialUid || '')
    && courtInstances.some(row => row.clientCaseId === caseItem.id && row.instance === nextInstance && row.id === 0)
    && matchesCourtDraft(courtInstanceDraft, buildCourtInstanceDraft(selectedCourtInstance))
    && matchesCourtDraft(courtComplaintDraft, buildCourtComplaintDraft(activeCourtInstance));
  const higherCourtPrompt = canLookForHigherCourt && suggestHigherCourt && !courtSyncSearchResults.length
    && lastCourtSyncResult?.higherCourtInstance === nextInstance
    && lastCourtSyncResult.courtUrl === selectedCourtInstance?.courtUrl;
  const higherCourtAction = canLookForHigherCourt && (higherCourtPrompt || !courtEditMode) ? (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">
      {higherCourtPrompt ? <span>Суд сообщил об обжаловании. Проверьте, зарегистрировано ли дело в следующей инстанции.</span> : null}
      <button type="button" className="rounded-lg border border-blue-200 bg-white px-3 py-2 font-medium text-blue-700 disabled:opacity-50"
        disabled={busy || searchingCourtSync || bindingCourtSyncSource || syncingCourt}
        onClick={() => { changeCourtEditMode(true); onSearchCourtSyncCases(); }}>
        {higherCourtPrompt ? (nextInstance === 'appeal' ? 'Проверить апелляцию по УИД' : 'Проверить кассацию по УИД') : 'Проверить обжалование'}
      </button>
    </div>
  ) : null;
  const syncResultNotice = lastCourtSyncResult && (lastCourtSyncResult.message || lastCourtSyncResult.status === 'external-sync-completed') ? (
    <div className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${lastCourtSyncResult.status === 'external-sync-error'
      ? 'border-rose-200 bg-rose-50 text-rose-800'
      : (lastCourtSyncResult.pendingCourtActDocuments ?? 0) > 0 || lastCourtSyncResult.conflictItems?.length || hasCourtConflicts(lastCourtSyncResult)
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
      {(lastCourtSyncResult.pendingCourtActDocuments ?? 0) > 0
        ? <Clock3 className="mt-0.5 h-4 w-4 shrink-0" /> : <Check className="mt-0.5 h-4 w-4 shrink-0" />}
      <span>{buildCourtSyncOverviewMessage(lastCourtSyncResult)}</span>
    </div>
  ) : null;

  if (showPretrialSafeMode) {
    return (
      <div className="space-y-4">
        {syncResultNotice}
        {higherCourtAction}
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-2 rounded-full bg-white px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-emerald-700">
                <Check className="h-3.5 w-3.5" /> Внесудебный режим
              </div>
              <h2 className="mt-3 text-lg font-semibold text-emerald-950">Судебные данные сейчас не обязательны</h2>
              <p className="mt-1 max-w-3xl text-sm text-emerald-900">
                Дело отмечено как внесудебное, поэтому CRM не просит заполнять суд, номер дела, инстанции, заседания и процессуальные сроки. Если дело перейдет в суд, судебный блок можно открыть вручную или сменить этап дела.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCourtSafeModeExpanded(true)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100">
              <Gavel className="h-4 w-4" /> Заполнить судебный блок
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!courtEditMode) {
    const overviewInstance = selectedCourtInstance;
    const caseSourceIsSelected = caseSourceMatchesCourtInstance(caseItem, overviewInstance);
    const overviewCourtName = overviewInstance?.courtName || (caseSourceIsSelected ? caseItem.courtName : null);
    const overviewCourtCaseNumber = overviewInstance?.courtCaseNumber || (caseSourceIsSelected ? caseItem.courtCaseNumber : null);
    const overviewJudicialUid = overviewInstance?.judicialUid || (caseSourceIsSelected ? caseItem.judicialUid : null);
    const overviewCourtUrl = overviewInstance?.courtUrl || (caseSourceIsSelected ? caseItem.courtUrl : null);
    const overviewJudgeName = overviewInstance?.judgeName || (caseSourceIsSelected ? caseItem.judgeName : null);
    const overviewEvents = selectedActiveCourtEvents
      .slice()
      .sort((left, right) => new Date(left.scheduledAt).getTime() - new Date(right.scheduledAt).getTime());
    const selectedInstanceStage = buildCourtInstanceStage(courtEvents, activeCourtInstance);
    const processHistory = courtEvents
      .slice()
      .sort((left, right) => new Date(right.scheduledAt).getTime() - new Date(left.scheduledAt).getTime())
      .slice(0, 20);
    const populatedInstances = COURT_INSTANCE_TABS.filter((tab) => {
      const instanceData = courtInstances.find((item) => item.instance === tab.value);
      const instanceUid = instanceData?.judicialUid?.trim().toLowerCase();
      const hasDistinctUid = Boolean(instanceUid && !courtInstances.some((item) => item.instance !== tab.value
        && item.judicialUid?.trim().toLowerCase() === instanceUid));
      return Boolean(
        instanceData?.courtName
        || instanceData?.courtCaseNumber
        || instanceData?.courtUrl
        || hasDistinctUid
        || instanceData?.judgeName
        || instanceData?.courtroom
        || instanceData?.secretaryName
        || instanceData?.notes
        || (instanceData?.complaints?.length ?? 0) > 0
        || courtEvents.some((event) => event.courtInstance === tab.value),
      );
    });
    const instancesPending = courtInstancesLoading || courtEventsLoading;
    const instancesUnavailable = !!(courtInstancesError || courtEventsError);
    const firstInstanceUnconfirmed = !instancesPending && !instancesUnavailable && populatedInstances.length > 0
      && !populatedInstances.some((tab) => tab.value === 'first');
    const ownerName = caseItem.client?.name || caseItem.legalEntity?.shortName || caseItem.legalEntity?.fullName || 'Владелец не указан';
    const successfulSourceChecks = logs
      .filter((log) => (log.status || '').trim().toLowerCase() === 'external-sync-completed')
      .map((log) => log.occurredAt);
    if (lastCourtSyncResult?.status === 'external-sync-completed') {
      successfulSourceChecks.push(lastCourtSyncResult.checkedAt);
    }
    const processSummary = buildCourtCaseProcessSummary(
      caseItem,
      courtEvents,
      courtInstances,
      activeProceduralDeadlines,
      { successfulSourceChecks, timeZoneId },
    );

    return (
      <div className="space-y-3">
        <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">{CASE_STATUS_OPTIONS.find((option) => option.value === caseItem.status)?.label || caseItem.status}</span>
                <span className="rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">{selectedCourtInstanceMeta.label}</span>
                {caseItem.isUnderControl ? <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">На особом контроле</span> : null}
              </div>
              <h2 className="mt-2 text-lg font-bold text-slate-950">Сводка по судебному делу</h2>
              <p className="mt-0.5 text-sm text-slate-500">Главные реквизиты, инстанции и движение дела без лишних полей.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void onRunCourtSync()} disabled={!canEdit || busy || syncingCourt} className="inline-flex items-center gap-2 rounded-lg border border-cyan-200 px-3 py-2 text-sm font-semibold text-cyan-700 hover:bg-cyan-50 disabled:opacity-50">{syncingCourt ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Проверить источник</button>
              <button disabled={busy} type="button" onClick={() => changeCourtEditMode(true)} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800"><Pencil className="h-4 w-4" /> {canEdit ? 'Редактировать данные' : 'Все судебные данные'}</button>
            </div>
          </div>
        </section>

        {syncResultNotice}
        {higherCourtAction}
        {courtLinkActions}

        <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-900">Что происходит по делу</h3>
              <p className="mt-0.5 text-xs text-slate-500">CRM определяет состояние по официальному движению, жалобам и связанным инстанциям.</p>
            </div>
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${processSummaryErrors.length > 0 ? 'bg-amber-100 text-amber-800' : processSummaryLoading ? 'bg-blue-50 text-blue-700' : processSummary.sourceCheckedAt ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}
              title={processSummary.sourceCheckedAt ? 'Дата последней подтверждённой проверки судебного источника' : 'Сводка построена по сведениям, сохранённым в карточке дела'}
            >
              {processSummaryErrors.length > 0
                ? 'Требуется обновление'
                : processSummaryLoading
                  ? 'Проверка данных'
                  : processSummary.sourceCheckedAt
                    ? `Источник проверен ${formatRuDateTime(processSummary.sourceCheckedAt)}`
                    : 'По данным карточки'}
            </span>
          </div>
          {processSummaryLoading ? (
            <div aria-label="Проверяем судебные данные" className="mt-3 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-900">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-600" />
              <div><div className="text-sm font-semibold">Проверяем судебные данные</div><p className="mt-0.5 text-xs text-blue-700">Выводы о решении, обжаловании и рисках появятся после загрузки движения, инстанций и сроков.</p></div>
            </div>
          ) : processSummaryErrors.length > 0 ? (
            <div role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
              <div className="text-sm font-semibold">Автоматическая оценка недоступна</div>
              <div className="mt-1 text-xs leading-5 text-amber-800">{processSummaryErrors.join(' ')} Нажмите «Обновить» в верхней части карточки.</div>
            </div>
          ) : (
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              {[
                ['Решение', processSummary.decision],
                ['Обжалование', processSummary.appeal],
                ['Следующее действие', processSummary.nextAction],
                ['Риск', processSummary.risk],
              ].map(([title, item]) => {
                const summaryItem = item as typeof processSummary.decision;
                return (
                  <div key={title as string} className={`rounded-lg border px-3 py-2.5 ${courtProcessSummaryClasses(summaryItem.tone)}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.1em] opacity-70">{title as string}</div>
                    <div className="mt-1 text-sm font-bold">{summaryItem.label}</div>
                    <div className="mt-1 text-xs leading-5 opacity-80">{summaryItem.detail}</div>
                    {summaryItem.date ? <div className="mt-1 text-xs font-semibold">{summaryItem.dateLabel || 'Дата'}: {formatCourtSchedule(summaryItem.date, summaryItem.allDay)}</div> : null}
                    <div className="mt-1.5 border-t border-current/10 pt-1.5 text-[11px] font-medium opacity-65">Основание: {summaryItem.basis}</div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-3">
            <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {[
                  ['Владелец', ownerName],
                  ['Номер дела', overviewCourtCaseNumber || '—'],
                  ['UID', overviewJudicialUid || '—'],
                  ['Суд', overviewCourtName || '—'],
                  ['Судья', overviewJudgeName || '—'],
                  ['Наша роль', caseItem.ourCourtRole === 'claimant' ? 'Истец' : caseItem.ourCourtRole === 'respondent' ? 'Ответчик' : caseItem.ourCourtRole === 'third-party' ? 'Третье лицо' : 'Не указана'],
                  ['Сумма иска', caseItem.courtClaimAmount == null ? '—' : formatCurrencySmart(caseItem.courtClaimAmount).full],
                  ['Присуждено судом', caseItem.courtAwardedAmount == null ? '—' : formatCurrencySmart(caseItem.courtAwardedAmount).full],
                  ['Госпошлина', caseItem.courtStateFeeAmount == null ? '—' : formatCurrencySmart(caseItem.courtStateFeeAmount).full],
                  ['Ближайшее заседание', formatRuDateTime(caseItem.nextHearingAt) || 'Не назначено'],
                  ['Истец / заявитель', caseItem.claimant || '—'],
                  ['ИНН / ОГРН истца', [caseItem.claimantInn, caseItem.claimantOgrn].filter(Boolean).join(' / ') || '—'],
                  ['Ответчик / должник', caseItem.defendant || '—'],
                  ['ИНН / ОГРН ответчика', [caseItem.defendantInn, caseItem.defendantOgrn].filter(Boolean).join(' / ') || '—'],
                  ['Последний зафиксированный итог', selectedInstanceStage.lastConfirmedResult || '—'],
                ].map(([label, value]) => <div key={label} className="min-w-0 rounded-lg bg-slate-50 px-3 py-2"><div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">{label}</div><div className={`mt-1 break-words text-sm font-semibold text-slate-800 ${label === 'UID' ? 'font-mono text-xs text-cyan-800' : ''}`}>{value}</div></div>)}
              </div>
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <span className="font-semibold">Проверка следующей даты: </span>
                {!caseItem.nextHearingAt
                  ? 'Дата пока не назначена — ожидайте сведения суда или укажите её вручную.'
                  : caseItem.nextHearingConfirmedAt && caseItem.nextHearingConfirmedForAt && Date.parse(caseItem.nextHearingConfirmedForAt) === Date.parse(caseItem.nextHearingAt)
                    ? `Подтверждена ${formatRuDateTime(caseItem.nextHearingConfirmedAt)}${caseItem.nextHearingConfirmedByName ? ` · ${caseItem.nextHearingConfirmedByName}` : ''}. При переносе отметка сбросится.`
                    : 'Дата назначена, но сотрудник ещё не подтвердил её проверку.'}
                {canEdit && caseItem.nextHearingAt && !['Closed', 'Lost'].includes(caseItem.status) && Date.parse(caseItem.nextHearingAt) > Date.now() && (!caseItem.nextHearingConfirmedAt || !caseItem.nextHearingConfirmedForAt || Date.parse(caseItem.nextHearingConfirmedForAt) !== Date.parse(caseItem.nextHearingAt)) ? (
                  <button type="button" onClick={onConfirmNextHearing} disabled={!canEdit || (confirmingNextHearing)} className="ml-2 rounded-md border border-blue-200 bg-white px-2 py-1 font-semibold text-blue-700 disabled:opacity-50">
                    {confirmingNextHearing ? 'Сохраняем…' : 'Подтвердить дату'}
                  </button>
                ) : null}
              </div>
              {overviewCourtUrl ? <a href={overviewCourtUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-blue-700 hover:underline"><ExternalLink className="h-4 w-4" /> Открыть официальную карточку суда</a> : null}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-slate-900">Инстанции и судебные карточки</h3>
                  <p className="mt-0.5 text-xs text-slate-500">Выберите инстанцию, чтобы увидеть её подтверждённые сведения и движение.</p>
                </div>
                {!instancesPending && !instancesUnavailable && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">{populatedInstances.length} заполнено</span>
                )}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
                {COURT_INSTANCE_TABS.map(tab => {
                  const selected = activeCourtInstance === tab.value;
                  const populated = populatedInstances.includes(tab);
                  const instanceData = courtInstances.find(item => item.instance === tab.value);
                  return (
                    <button key={tab.value} type="button" disabled={busy} aria-pressed={selected}
                      onClick={() => onActiveCourtInstanceChange(tab.value)}
                      className={`min-w-0 rounded-lg border px-2 py-2 text-left [overflow-wrap:anywhere] ${selected
                        ? 'border-blue-400 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
                      <span className="block text-sm font-bold">{tab.label}</span>{' '}
                      {instancesPending || instancesUnavailable || !populated ? (
                        <span className="mt-1 block text-xs font-normal text-slate-500">
                          {instancesPending ? 'Загрузка…' : instancesUnavailable ? 'Данные недоступны' : 'Не заполнено'}
                        </span>
                      ) : (
                        <>
                          <span className="mt-0.5 block text-xs opacity-75">{instanceData?.courtCaseNumber || 'Номер не указан'}</span>{' '}
                          <span className="mt-1 block text-xs font-semibold">{buildCourtInstanceStage(courtEvents, tab.value).label}</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
              {firstInstanceUnconfirmed && activeCourtInstance === 'first' ? <p role="note" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">Данные и результат первой инстанции пока не подтверждены. Если известна официальная карточка суда, добавьте её ссылку в редактировании инстанции; результат апелляции сюда не переносится.</p> : null}
              <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2"><div><div className="text-[11px] uppercase tracking-[0.1em] text-slate-400">Суд</div><div className="mt-1 text-sm font-semibold text-slate-800">{overviewCourtName || 'Не указан'}</div></div><div><div className="text-[11px] uppercase tracking-[0.1em] text-slate-400">Номер карточки</div><div className="mt-1 text-sm font-semibold text-slate-800">{overviewCourtCaseNumber || 'Не указан'}</div></div><div><div className="text-[11px] uppercase tracking-[0.1em] text-slate-400">Судья</div><div className="mt-1 text-sm font-semibold text-slate-800">{overviewJudgeName || 'Не указан'}</div></div><div><div className="text-[11px] uppercase tracking-[0.1em] text-slate-400">Стадия по событиям</div><div className="mt-1 text-sm font-semibold text-slate-800">{selectedInstanceStage.label}</div><div className="mt-0.5 text-xs text-slate-500">{selectedInstanceStage.detail}</div></div></div>
            </section>

            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5"><div><h3 className="font-bold text-slate-900">Заседания и движения</h3><p className="text-xs text-slate-500">Только актуальные события выбранной инстанции</p></div><div className="flex flex-wrap items-center justify-end gap-2"><span className="text-xs font-semibold text-slate-500">Актуальных: {overviewEvents.length}</span>{selectedArchivedCourtEventsCount > 0 ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">В истории: {selectedArchivedCourtEventsCount}</span> : null}</div></div>
              {courtEventsLoading ? <div className="flex items-center justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-blue-600" /></div> : courtEventsError ? <div role="alert" className="m-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{courtEventsError}</div> : overviewEvents.length === 0 ? <div className="p-6 text-center text-sm text-slate-500">По этой инстанции событий пока нет.</div> : <>
                <div data-testid="court-event-cards" className="divide-y divide-slate-100 xl:hidden">
                  {overviewEvents.map((event) => (
                    <article key={event.id} className="p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <time className="text-sm font-bold text-blue-700">{formatCourtEventSchedule(event) || 'Дата не указана'}</time>
                        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${courtMovementStatusClasses(event.movementStatus)}`}>{event.movementStatusLabel || event.movementStatus || 'Без статуса'}</span>
                      </div>
                      <h4 className="mt-1.5 text-sm font-bold text-slate-900">{event.title}</h4>
                      {event.resultSummary || event.description ? <p className="mt-1 text-xs leading-5 text-slate-600">{event.resultSummary || event.description}</p> : null}
                      {event.courtroom ? <div className="mt-1.5 text-xs font-semibold text-slate-500">Зал: {event.courtroom}</div> : null}
                    </article>
                  ))}
                </div>
                <div className="hidden overflow-x-auto xl:block"><table className="min-w-full text-left text-xs"><thead className="bg-slate-50 text-[11px] uppercase tracking-[0.08em] text-slate-500"><tr><th className="px-3 py-2">Дата и время</th><th className="px-3 py-2">Событие</th><th className="px-3 py-2">Статус</th><th className="px-3 py-2">Результат</th><th className="px-3 py-2">Зал</th></tr></thead><tbody className="divide-y divide-slate-100">{overviewEvents.map((event) => <tr key={event.id} className="align-top"><td className="whitespace-nowrap px-3 py-2.5 font-semibold text-slate-700">{formatCourtEventSchedule(event) || '—'}</td><td className="min-w-[220px] px-3 py-2.5 text-slate-800">{event.title}</td><td className="px-3 py-2.5 text-slate-600">{event.movementStatusLabel || event.movementStatus || '—'}</td><td className="min-w-[180px] px-3 py-2.5 text-slate-600">{event.resultSummary || event.description || '—'}</td><td className="px-3 py-2.5 text-slate-600">{event.courtroom || '—'}</td></tr>)}</tbody></table></div>
              </>}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div><h3 className="font-bold text-slate-900">Лента процессуальной истории</h3><p className="text-xs text-slate-500">Актуальные и архивные изменения всех инстанций в обратном хронологическом порядке</p></div>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">{courtEvents.length}</span>
              </div>
              {processHistory.length === 0 ? (
                <div className="mt-3 rounded-lg bg-slate-50 p-4 text-sm text-slate-500">Процессуальная история появится после синхронизации или добавления события.</div>
              ) : (
                <ol className="mt-3 space-y-0">
                  {processHistory.map((event, index) => {
                    const isArchived = (event.movementStatus || '').trim().toLowerCase() === 'archived';
                    return (
                      <li key={event.id} className={`relative grid grid-cols-[16px_minmax(0,1fr)] gap-3 pb-3 ${isArchived ? 'opacity-65' : ''}`}>
                        <div className="relative flex justify-center">
                          <span className={`mt-1.5 h-2.5 w-2.5 rounded-full ring-4 ${isArchived ? 'bg-slate-400 ring-slate-100' : 'bg-blue-500 ring-blue-50'}`} />
                          {index < processHistory.length - 1 ? <span className="absolute bottom-[-4px] top-4 w-px bg-slate-200" /> : null}
                        </div>
                        <div>
                          <div className={`flex flex-wrap items-center gap-2 text-xs font-semibold ${isArchived ? 'text-slate-500' : 'text-blue-700'}`}>
                            <span>{formatCourtEventSchedule(event) || 'Дата не указана'} · {event.courtInstanceLabel}</span>
                            {isArchived ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] uppercase tracking-wide text-slate-600">Архив источника</span> : null}
                          </div>
                          <div className={`mt-0.5 text-sm font-semibold ${isArchived ? 'text-slate-600 line-through decoration-slate-300' : 'text-slate-800'}`}>{event.title}</div>
                          {event.resultSummary || event.movementStatusLabel ? <div className="mt-0.5 text-xs text-slate-500">{event.resultSummary || event.movementStatusLabel}</div> : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>

          <aside className="min-w-0 space-y-3">
            <CourtPartiesSummary key={caseItem.id} parties={courtParties} loading={courtPartiesLoading} error={courtPartiesError} onRetry={onReloadCourtParties} />
            <CourtOverviewList title="Файлы" items={documents} loading={documentsLoading}
              failed={documentsLoadError} onRetry={onReloadDocuments} empty="Файлов пока нет."
              renderItem={document => (
                <div key={document.id} className="flex items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2">
                  <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-800">{document.originalFileName || 'Документ'}</div>
                    <div className="text-xs text-slate-500">{document.status || document.documentType || 'Файл дела'}</div>
                  </div>
                </div>
              )} />
            <CourtOverviewList title="Процессуальные сроки" items={activeProceduralDeadlines} loading={proceduralDeadlinesLoading}
              failed={!!proceduralDeadlinesError} onRetry={onReloadDeadlines} empty="Активных сроков нет."
              renderItem={deadline => (
                <div key={deadline.id} className={`rounded-lg border px-2.5 py-2 ${deadline.isOverdue
                  ? 'border-rose-200 bg-rose-50' : deadline.isWarning ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                  <div className="text-sm font-semibold text-slate-800">{deadline.title}</div>
                  <div className="mt-0.5 text-xs text-slate-500">до {formatCourtSchedule(deadline.dueAt, deadline.allDay) || '—'}</div>
                </div>
              )} />
            {canViewTasks && caseItem.taskSummaryVisibility !== 'none' ? <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm"><h3 className="font-bold text-slate-900">Работа по делу{caseItem.taskSummaryVisibility === 'partial' ? ' · доступные задачи' : ''}</h3><div className="mt-2 grid grid-cols-2 gap-2"><div className="rounded-lg bg-blue-50 p-2.5"><div className="text-[11px] text-blue-600">Активные задачи</div><div className="mt-1 text-xl font-bold text-blue-900">{caseItem.openTaskCount ?? 0}</div></div><div className="rounded-lg bg-rose-50 p-2.5"><div className="text-[11px] text-rose-600">Просрочено</div><div className="mt-1 text-xl font-bold text-rose-900">{caseItem.overdueTaskCount ?? 0}</div></div></div><p className="mt-2 text-xs text-slate-500">Файлы, задачи, участники, переписка и доступ клиента доступны в соседних вкладках карточки.</p></section> : null}
          </aside>
        </div>
      </div>
    );
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {syncResultNotice}
      {higherCourtAction}
      <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 p-3"><div><div className="text-sm font-semibold text-blue-900">{canEdit ? 'Режим редактирования судебных данных' : 'Судебные данные дела'}</div><div className="text-xs text-blue-700">{canEdit ? 'Здесь доступны привязка источника, ручные события, стороны, жалобы и процессуальные сроки.' : 'Доступен просмотр сохранённых инстанций, событий, сторон, жалоб и процессуальных сроков.'}</div></div><button type="button" onClick={() => changeCourtEditMode(false)} className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100">Вернуться к обзору</button></div>
      <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700">
        <span className="font-semibold">Следующее заседание: </span>{formatRuDateTime(caseItem.nextHearingAt) || 'не назначено'}.{' '}
        {!caseItem.nextHearingAt
          ? 'Ожидайте сведения суда или укажите дату вручную.'
          : caseItem.nextHearingConfirmedAt && caseItem.nextHearingConfirmedForAt && Date.parse(caseItem.nextHearingConfirmedForAt) === Date.parse(caseItem.nextHearingAt)
            ? `Дата подтверждена ${formatRuDateTime(caseItem.nextHearingConfirmedAt)}${caseItem.nextHearingConfirmedByName ? ` · ${caseItem.nextHearingConfirmedByName}` : ''}. При переносе отметка сбросится.`
            : 'Дата ещё не подтверждена сотрудником.'}
        {canEdit && caseItem.nextHearingAt && !['Closed', 'Lost'].includes(caseItem.status) && Date.parse(caseItem.nextHearingAt) > Date.now() && (!caseItem.nextHearingConfirmedAt || !caseItem.nextHearingConfirmedForAt || Date.parse(caseItem.nextHearingConfirmedForAt) !== Date.parse(caseItem.nextHearingAt)) ? (
          <button type="button" onClick={onConfirmNextHearing} disabled={!canEdit || (confirmingNextHearing)} className="ml-2 rounded-md border border-blue-200 px-2 py-1 font-semibold text-blue-700 disabled:opacity-50">
            {confirmingNextHearing ? 'Сохраняем…' : 'Подтвердить дату'}
          </button>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Судебный блок</h2>
          <div className="mt-1 text-sm text-slate-500">
            {hasCourtBinding
              ? 'Суд, номер дела, источник и процессуальные сроки по карточке.'
              : hasInstanceBinding ? 'Судебные реквизиты сохранены в инстанции.' : 'Судебная привязка пока не настроена.'}
          </div>
          {caseItem.judicialUid ? (
            <div className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-sm text-cyan-950">
              <span className="font-semibold uppercase tracking-[0.08em] text-cyan-700">UID дела</span>
              <span className="font-mono font-bold">{caseItem.judicialUid}</span>
              <span className="text-xs text-cyan-700">единый для всех инстанций</span>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void onRunCourtSync()}
            disabled={!canEdit || busy || syncingCourt}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-200 px-4 py-2 text-sm font-medium text-cyan-700 hover:bg-cyan-50 disabled:opacity-50">
            {syncingCourt ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Проверить источник
          </button>
          <button
            type="button"
            onClick={() => void onRecordManualCourtCheck()}
            disabled={!canEdit || busy || syncingCourt}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 px-4 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
            {syncingCourt ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Зафиксировать вручную
          </button>
        </div>
      </div>

      {lastCourtSyncResult?.status === 'external-sync-completed' && courtSyncChangeGroups.length > 0 ? (
          <section className="rounded-xl border border-slate-200 p-3">
            <div className="mb-3">
              <h2 className="text-sm font-semibold text-slate-900">Результат последней проверки</h2>
              <p className="mt-0.5 text-xs text-slate-500">Исчезнувшие и конфликтующие записи не удаляются и не перезаписываются автоматически.</p>
            </div>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
              {courtSyncChangeGroups.map((group) => (
                <div key={group.key} className={`rounded-lg border p-3 ${group.className}`}>
                  <div className="text-xs font-semibold uppercase tracking-[0.08em]">{group.title} · {group.items.length}</div>
                  <ul className="mt-2 space-y-1 text-xs">
                    {group.items.slice(0, 5).map((item) => <li key={item} className="break-words">• {item}</li>)}
                    {group.items.length > 5 ? <li>Ещё: {group.items.length - 5}</li> : null}
                  </ul>
                </div>
              ))}
            </div>
          </section>
      ) : null}

      {courtLinkActions}
      <section className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Поиск судебной карточки</h2>
            <div className="mt-1 text-sm text-slate-500">{selectedCourtInstanceMeta.label}</div>
          </div>
          <button
            type="button"
            onClick={() => void onSearchCourtSyncCases()}
            disabled={!canEdit || arbitration || wrongCourtLink || searchingCourtSync || bindingCourtSyncSource}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50">
            {searchingCourtSync ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Найти
          </button>
        </div>
        <label className="mt-3 block text-sm font-medium">
          Тип судопроизводства
          <select aria-label="Тип судопроизводства" className="mt-1 block w-full rounded-lg border border-slate-200 p-2"
            disabled={!canEdit || busy || searchingCourtSync || bindingCourtSyncSource}
            value={arbitration ? 'kad' : 'general'}
            onChange={event => setCourtMode({ scope: courtScope, arbitration: event.target.value === 'kad' })}>
            <option value="general">Суд общей юрисдикции (СОЮ)</option>
            <option value="kad">Арбитражный суд</option>
          </select>
        </label>
        {arbitration ? <p className="mt-2 text-sm text-slate-600">
          Вставьте ссылку на карточку дела из КАД Арбитр и сохраните инстанцию. Номер дела можно указать вручную.
          Поиск по УИД и автоматическая загрузка из КАД недоступны.
        </p> : <p className="mt-2 text-xs text-slate-600">
          Для поиска по УИД укажите ссылку на сайт суда выбранной инстанции.
          {suggestHigherCourt ? ' Если суд сообщил об обжаловании и указал принимающий суд, проверим также связанную карточку.' : null}
        </p>}
        {wrongCourtLink && <p role="status" className="mt-2 text-sm text-amber-800">
          {arbitration ? 'Нужна ссылка вида https://kad.arbitr.ru/Card/… с идентификатором дела.' : 'Эта ссылка относится к КАД. Выберите арбитражный суд или укажите другую ссылку.'}
        </p>}
        {!arbitration && canEdit && !courtInstanceDraft.courtUrl.trim() && !courtInstanceDraft.courtId
          && !courtInstanceDraft.courtName.trim() && searchCourts.length > 0 ? (
          <label className="mt-2 block text-sm text-slate-700">
            Сайт суда из справочника
            <SystemSelect
              value=""
              disabled={busy || courtDirectoryLoading}
              onChange={event => {
                const court = searchCourts.find(item => String(item.id) === event.target.value);
                if (court?.url) onCourtInstanceDraftChange({ ...courtInstanceDraft, courtUrl: court.url.trim() });
              }}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="">Выберите суд или укажите ссылку вручную</option>
              {searchCourts.map(court => <option key={court.id} value={court.id}>{court.name}</option>)}
            </SystemSelect>
          </label>
        ) : null}
        <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(200px,0.5fr)_minmax(240px,0.6fr)]">
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Ссылка на источник</span>
            <input disabled={!canEdit}
              value={courtInstanceDraft.courtUrl}
              onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtUrl: event.target.value })}
              placeholder={arbitration ? 'https://kad.arbitr.ru/Card/…' : 'https://...sudrf.ru/...'}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Номер дела в суде</span>
            <input disabled={!canEdit}
              value={courtInstanceDraft.courtCaseNumber}
              onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtCaseNumber: event.target.value })}
              placeholder="33а-3390/2026"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </label>
          {!arbitration && <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">UID судебного дела</span>
            <input disabled={!canEdit}
              value={courtInstanceDraft.judicialUid}
              onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, judicialUid: event.target.value })}
              placeholder="63RS0018-01-2025-003508-91"
              className="w-full rounded-lg border border-cyan-200 bg-cyan-50/40 px-3 py-2 font-mono text-sm"
            />
          </label>}
        </div>
        {arbitration && canEdit && <button type="button" disabled={!kadCard || savingCourtInstance || !courtSelectionReady}
          onClick={() => void onSaveCourtInstance()} className="mt-3 rounded-lg bg-blue-700 px-3 py-2 text-sm text-white disabled:opacity-50">
          Сохранить ссылку КАД в инстанции
        </button>}
        {!arbitration && !wrongCourtLink && courtSyncSearchResults.length > 0 ? (
          <div className="mt-3 space-y-2">
            {courtSyncSearchResults.map((result) => (
              <div key={`${result.providerKey}-${result.sourceUrl}-${result.courtCaseNumber || result.judicialUid}`} className="rounded-lg border border-blue-100 bg-blue-50/40 p-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{result.title || result.courtName || result.courtCaseNumber || 'Судебная карточка'}</span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-blue-700">{result.instanceLabel}</span>
                    </div>
                    {result.summary ? <p className="mt-1 text-sm text-slate-600">{result.summary}</p> : null}
                    {result.requiresInstanceConfirmation ? (
                      <p role="status" className="mt-1 text-sm font-medium text-amber-800">
                        Сайт суда не подтвердил инстанцию. Сверьте её с карточкой суда. Чтобы сменить инстанцию, выберите другую вкладку и повторите поиск.
                      </p>
                    ) : null}
                    {result.relatedSourceUrl ? <p className="mt-1 text-sm font-medium text-blue-800">УИД совпадает. Карточка сохранится отдельно от основного источника.</p> : null}
                    {result.higherCourtMessage ? <p role="status" className="mt-2 text-sm font-medium text-blue-800">{result.higherCourtMessage}</p> : null}
                    <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
                      {result.courtCaseNumber ? <span>№ {result.courtCaseNumber}</span> : null}
                      {result.judicialUid ? <span>UID {result.judicialUid}</span> : null}
                      {result.sourceUrl ? <span className="max-w-full truncate">{result.sourceUrl}</span> : null}
                    </div>
                    {result.previewMilestones?.length ? (
                      <div className="mt-3 rounded-lg border border-blue-100 bg-white p-3 text-xs">
                        <h4 className="font-semibold text-slate-800">Жалобы и исполнительные листы по данным суда</h4>
                        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-slate-700">
                          {result.previewMilestones.map((event) => (
                            <li key={`${event.date}-${event.title}`} className="flex gap-2">
                              <time dateTime={event.date} className="shrink-0 tabular-nums">{toRuDate(event.date)}</time>
                              <span>{event.title}</span>
                            </li>
                          ))}
                        </ul>
                        <p className="mt-2 text-slate-500">
                          До 20 последних событий. Стадию дела и получение листа нужно подтвердить отдельно.
                        </p>
                      </div>
                    ) : null}
                    {!result.relatedSourceUrl && !courtSyncSearchResults.some(row => row.relatedSourceUrl) ? (
                      <div className="text-xs">
                        {transferAvailable && courtTransferTarget(result, selectedCourtInstance, courtInstances, courtInstanceDraft, courtComplaintDraft) ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button type="button" disabled={busy || searchingCourtSync || bindingCourtSyncSource}
                              className="rounded-lg border border-blue-200 px-3 py-2 font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                              onClick={() => onActiveCourtInstanceChange(getNextCourtInstance(activeCourtInstance), result)}>
                              {activeCourtInstance === 'first' ? 'Подготовить поиск в апелляции' : 'Подготовить поиск в кассации'}
                            </button>
                            <span className="text-slate-600">Перенесётся только УИД. Суд и привязку карточки вы подтвердите отдельно.</span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {result.differences.length > 0 ? (
                      <div className={`mt-3 rounded-lg border p-3 ${result.requiresReview ? 'border-amber-200 bg-amber-50' : 'border-emerald-200 bg-emerald-50'}`}>
                        <div className={`text-xs font-semibold uppercase tracking-[0.08em] ${result.requiresReview ? 'text-amber-800' : 'text-emerald-800'}`}>
                          {result.requiresReview ? 'Требуется проверка изменений' : 'Будут заполнены пустые поля'}
                        </div>
                        <div className="mt-2 space-y-2">
                          {result.differences.map((difference) => (
                            <div key={difference.field} className="grid gap-1 text-xs sm:grid-cols-[minmax(8rem,0.7fr)_minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
                              <span className="font-semibold text-slate-700">{difference.label}</span>
                              <span className="break-words text-slate-500">{difference.currentValue || 'Не заполнено'}</span>
                              <span className="hidden text-slate-400 sm:inline">→</span>
                              <span className="break-words font-medium text-slate-900">{difference.sourceValue}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : result.requiresInstanceConfirmation ? null : (
                      <div className="mt-3 text-xs font-medium text-emerald-700">Данные карточки совпадают с делом.</div>
                    )}
                  </div>
                  {result.alreadyLinked ? (
                    <span className="text-xs font-medium text-blue-800">Уже привязана отдельно. Для обновления нажмите «Проверить источник».</span>
                  ) : <button
                    type="button"
                    onClick={event => onBindCourtSyncCase(result, event.currentTarget)}
                    disabled={!canEdit || (bindingCourtSyncSource || !result.canFetch)}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                    {bindingCourtSyncSource ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" /> : <Check className="h-4 w-4" />}
                    {result.relatedSourceUrl ? 'Привязать инстанцию' : 'Привязать'}
                  </button>}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Инстанции судов</h2>
            <div className="mt-1 text-sm text-slate-500">{arbitration || /арбитраж/i.test(courtInstanceDraft.courtName)
              ? 'Арбитражный суд' : selectedCourtInstanceMeta.hint}</div>
          </div>
          {courtInstancesLoading ? <span className="inline-flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Загрузка</span> : courtInstancesError ? <span role="alert" className="text-sm font-semibold text-amber-700">{courtInstancesError}</span> : null}
        </div>
        <div className="mt-4 grid gap-2 md:grid-cols-4">
          {COURT_INSTANCE_TABS.map((tab) => {
            const item = courtInstances.find((entry) => entry.instance === tab.value);
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => onActiveCourtInstanceChange(tab.value)}
                className={`rounded-lg border px-3 py-2 text-left text-sm transition ${activeCourtInstance === tab.value ? 'border-blue-500 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
                <span className="block font-semibold">{tab.label}</span>
                <span className="mt-1 block truncate text-xs text-slate-500">{item?.courtCaseNumber || item?.courtName || 'Не заполнено'}</span>
                {item?.judicialUid ? <span className="mt-0.5 block truncate font-mono text-[11px] text-cyan-700">UID {item.judicialUid}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="mt-4 grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
          <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
            <div className="grid gap-3 lg:grid-cols-2">
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Справочник суда</span>
                <SystemSelect
                  value={courtInstanceDraft.courtId}
                  onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtId: event.target.value })}
                  disabled={!canEdit || (courtDirectoryLoading)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50">
                  <option value="">{courtDirectoryLoading ? 'Загрузка...' : 'Без справочника'}</option>
                  {courtDirectoryForInstance.map((court) => (
                    <option key={court.id} value={court.id}>{court.name}</option>
                  ))}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Суд</span>
                <input disabled={!canEdit} value={courtInstanceDraft.courtName} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtName: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Номер дела</span>
                <input disabled={!canEdit} value={courtInstanceDraft.courtCaseNumber} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtCaseNumber: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">UID дела</span>
                <input disabled={!canEdit} value={courtInstanceDraft.judicialUid} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, judicialUid: event.target.value })} className="w-full rounded-lg border border-cyan-200 bg-cyan-50/40 px-3 py-2 font-mono text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Судья</span>
                <input disabled={!canEdit} value={courtInstanceDraft.judgeName} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, judgeName: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Зал / кабинет</span>
                <input disabled={!canEdit} value={courtInstanceDraft.courtroom} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtroom: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Секретарь / контакты</span>
                <input disabled={!canEdit} value={courtInstanceDraft.secretaryName} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, secretaryName: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700 lg:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Ссылка на карточку дела</span>
                <input disabled={!canEdit} value={courtInstanceDraft.courtUrl} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, courtUrl: event.target.value })} placeholder="https://..." className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700 lg:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Заметки</span>
                <input disabled={!canEdit} value={courtInstanceDraft.notes} onChange={(event) => onCourtInstanceDraftChange({ ...courtInstanceDraft, notes: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              {courtInstanceDraft.courtUrl && !wrongCourtLink && /^https?:\/\//i.test(courtInstanceDraft.courtUrl.trim()) ? (
                <a href={courtInstanceDraft.courtUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-sm font-semibold text-blue-700 hover:underline">
                  <ExternalLink className="h-4 w-4" /> Открыть источник
                </a>
              ) : <span className="text-sm text-slate-500">Ссылка на эту инстанцию пока не указана.</span>}
              <button type="button" onClick={() => void onSaveCourtInstance()} disabled={!canEdit || wrongCourtLink || savingCourtInstance || !courtSelectionReady} className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
                {savingCourtInstance ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить инстанцию
              </button>
            </div>
          </div>
          <div className="rounded-lg border border-slate-100 bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-800">Жалобы и частные жалобы</h3>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500">{selectedCourtInstance?.complaints.length ?? 0}</span>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Тип</span>
                <SystemSelect disabled={!canEdit} value={courtComplaintDraft.complaintType} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, complaintType: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  {COURT_COMPLAINT_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Подается в</span>
                <SystemSelect disabled={!canEdit} value={courtComplaintDraft.targetInstance} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, targetInstance: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  {COURT_INSTANCE_TABS.filter((tab) => tab.value !== 'first').map((tab) => <option key={tab.value} value={tab.value}>{tab.label}</option>)}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700 md:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Название</span>
                <input disabled={!canEdit} value={courtComplaintDraft.title} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, title: event.target.value })} placeholder="Например, частная жалоба на определение суда" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Дата подачи</span>
                <SystemDateInput disabled={!canEdit} type="date" value={courtComplaintDraft.filedAt} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, filedAt: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Кем подана жалоба</span>
                <SystemSelect disabled={!canEdit} aria-label="Кем подана жалоба" value={courtComplaintDraft.filedBy} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, filedBy: event.target.value as CourtComplaintDraft['filedBy'] })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="unknown">Не указано</option>
                  <option value="ours">Нашей стороной</option>
                  <option value="opponent">Против нас</option>
                </SystemSelect>
                <span className="mt-1 block text-xs font-normal text-slate-500">Без указанной стороны задачи по апелляции не создаются. Для возражений также нужна дата заседания апелляции.</span>
              </label>
              <label className="text-sm font-medium text-slate-700">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
                <SystemSelect disabled={!canEdit} aria-label="Статус жалобы" value={courtComplaintDraft.status} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, status: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  {COURT_COMPLAINT_STATUSES.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700 md:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Документ</span>
                <SystemSelect disabled={!canEdit} value={courtComplaintDraft.clientCaseDocumentId} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, clientCaseDocumentId: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">Без документа</option>
                  {documents.map((document) => (
                    <option key={document.id} value={document.id}>{document.originalFileName || document.documentType || `Документ #${document.id}`}</option>
                  ))}
                </SystemSelect>
              </label>
              <label className="text-sm font-medium text-slate-700 md:col-span-2">
                <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Заметка</span>
                <input disabled={!canEdit} value={courtComplaintDraft.notes} onChange={(event) => onCourtComplaintDraftChange({ ...courtComplaintDraft, notes: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void onSaveCourtComplaint()} disabled={!canEdit || (savingCourtComplaint)} className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                {savingCourtComplaint ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />} {editingCourtComplaint ? 'Сохранить жалобу' : 'Добавить жалобу'}
              </button>
              {editingCourtComplaint ? (
                <button disabled={!canEdit} type="button" onClick={onCancelCourtComplaintEdit} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  <X className="h-4 w-4" /> Отмена
                </button>
              ) : null}
            </div>
            <div className="mt-4 space-y-2">
              {(selectedCourtInstance?.complaints.length ?? 0) === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-3 text-sm text-slate-500">Жалобы по этой инстанции пока не добавлены.</div>
              ) : selectedCourtInstance?.complaints.map((complaint) => (
                <div key={complaint.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{complaint.complaintTypeLabel} · {complaint.statusLabel}</div>
                      <div className="mt-1 font-semibold text-slate-900">{complaint.title}</div>
                    </div>
                    <div className="flex gap-2">
                      <button disabled={!canEdit} type="button" onClick={() => onEditCourtComplaint(complaint)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-white">
                        <Pencil className="h-3 w-3" /> Править
                      </button>
                      <button type="button" onClick={() => void onArchiveCourtComplaint(complaint)} disabled={!canEdit || (archivingCourtComplaintId === complaint.id)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-white disabled:opacity-50">
                        {archivingCourtComplaintId === complaint.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Archive className="h-3 w-3" />} Архив
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 text-sm text-slate-600">В инстанцию: {complaint.targetInstanceLabel}{complaint.filedAt ? ` · ${toRuDate(complaint.filedAt)}` : ''} · {complaint.filedBy === 'ours' ? 'Подана нашей стороной' : complaint.filedBy === 'opponent' ? 'Подана против нас' : 'Сторона подачи не указана'}</div>
                  {complaint.clientCaseDocumentId ? <div className="mt-1 text-sm text-slate-500">Документ #{complaint.clientCaseDocumentId}</div> : null}
                  {complaint.notes ? <div className="mt-2 text-sm text-slate-500">{complaint.notes}</div> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Судебная хронология</h2>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500">
            {formatRussianCount(courtTimeline.length, ['событие', 'события', 'событий'])}
          </span>
        </div>
        <CourtTimeline entries={courtTimeline} />
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Судебные события</h2>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500">
            {formatRussianCount(selectedCourtEvents.length, ['запись', 'записи', 'записей'])}
          </span>
        </div>
        <div className="mt-5 rounded-lg border border-slate-100 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-800">Стороны процесса</h3>
            <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-500">
              {formatRussianCount(courtParties.length, ['активная', 'активные', 'активных'])}
            </span>
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2 2xl:grid-cols-[1fr_150px_160px_1fr_1fr_auto]">
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Сторона</span>
              <input disabled={!canEdit} value={courtPartyNameDraft} onChange={(event) => onCourtPartyNameChange(event.target.value)} placeholder="Например, ООО Ответчик" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Позиция</span>
              <SystemSelect disabled={!canEdit} value={courtPartySideDraft} onChange={(event) => onCourtPartySideChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="claimant">Истец</option>
                <option value="respondent">Ответчик</option>
                <option value="thirdParty">Третье лицо</option>
                <option value="applicant">Заявитель</option>
                <option value="other">Иная</option>
              </SystemSelect>
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Роль</span>
              <input disabled={!canEdit} value={courtPartyRoleDraft} onChange={(event) => onCourtPartyRoleChange(event.target.value)} placeholder="Ответчик" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Представитель</span>
              <input disabled={!canEdit} value={courtPartyRepresentativeDraft} onChange={(event) => onCourtPartyRepresentativeChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Заметка</span>
              <input disabled={!canEdit} value={courtPartyNotesDraft} onChange={(event) => onCourtPartyNotesChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <button type="button" onClick={() => void onAddCourtParty()} disabled={!canEdit || (savingCourtParty)} className="inline-flex items-center justify-center gap-2 self-end rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
              {savingCourtParty ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserRound className="h-4 w-4" />} Добавить
            </button>
          </div>
          {courtPartiesLoading ? (
            <LoadingBlock label="Загрузка сторон процесса..." />
          ) : courtPartiesError ? (
            <CourtPartiesReadError message={courtPartiesError} onRetry={onReloadCourtParties} />
          ) : courtParties.length === 0 ? (
            <div className="mt-3 rounded-lg border border-dashed border-slate-200 bg-white p-3 text-sm text-slate-500">
              Стороны процесса пока не добавлены.
            </div>
          ) : (
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {courtParties.map((party) => (
                <div key={party.id} className="rounded-lg border border-slate-100 bg-white p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{party.sideLabel}</div>
                      <div className="mt-1 font-semibold text-slate-900">{party.displayName}</div>
                    </div>
                    <button type="button" onClick={() => void onArchiveCourtParty(party)} disabled={!canEdit || (archivingCourtPartyId === party.id)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                      {archivingCourtPartyId === party.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Archive className="h-3 w-3" />} Архив
                    </button>
                  </div>
                  <div className="mt-1 text-sm text-slate-600">{party.processRole || 'Участник процесса'}</div>
                  {party.representativeName ? <div className="mt-1 text-sm text-slate-500">Представитель: {party.representativeName}</div> : null}
                  {party.notes ? <div className="mt-2 text-sm text-slate-500">{party.notes}</div> : null}
                  <CourtSourceProvenance item={party} />
                </div>
              ))}
            </div>
          )}
        </div>
        <div key={activeCourtInstance} className="mt-4 grid gap-3 lg:grid-cols-2 2xl:grid-cols-[150px_1fr_180px_150px_1fr_1fr_1fr_auto]">
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Тип</span>
            <SystemSelect disabled={!canEdit || busy} value={courtEventDraft.type} onChange={(event) => onCourtEventDraftChange({ type: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="hearing">Заседание</option>
              <option value="decision">Решение</option>
              <option value="postponement">Перенос</option>
              <option value="suspension">Приостановление</option>
              <option value="movement">Движение дела</option>
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Название</span>
            <input disabled={!canEdit || busy} value={courtEventDraft.title} onChange={(event) => onCourtEventDraftChange({ title: event.target.value })} placeholder="Например, предварительное заседание" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Дата и время</span>
            <SystemDateInput disabled={!canEdit || busy} type="datetime-local" value={courtEventDraft.scheduledAt} onChange={(event) => onCourtEventDraftChange({ scheduledAt: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
            <SystemSelect disabled={!canEdit || busy} value={courtEventDraft.status} onChange={(event) => onCourtEventDraftChange({ status: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="scheduled">Назначено</option>
              <option value="held">Проведено</option>
              <option value="postponed">Отложено</option>
              <option value="suspended">Приостановлено</option>
              <option value="completed">Завершено</option>
              <option value="cancelled">Отменено</option>
              <option value="archived">В архиве</option>
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Итог</span>
            <input disabled={!canEdit || busy} value={courtEventDraft.result} onChange={(event) => onCourtEventDraftChange({ result: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Документ</span>
            <SystemSelect disabled={!canEdit || busy} value={courtEventDraft.documentId} onChange={(event) => onCourtEventDraftChange({ documentId: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="">Без документа</option>
              {documents.map((document) => (
                <option key={document.id} value={document.id}>
                  {document.originalFileName || document.documentType || `Документ #${document.id}`}
                </option>
              ))}
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Суд</span>
            <SystemSelect value={courtEventDraft.courtId} onChange={(event) => onCourtEventDraftChange({ courtId: event.target.value })} disabled={!canEdit || busy || courtDirectoryLoading} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50">
              <option value="">{courtDirectoryLoading ? 'Загрузка...' : 'Из карточки'}</option>
              {courtEventDraft.courtId && !courtDirectoryForInstance.some(court => String(court.id) === courtEventDraft.courtId) ? (
                <option value={courtEventDraft.courtId} disabled>{courtDirectoryLoading ? 'Загрузка...' : 'Выберите суд заново'}</option>
              ) : null}
              {courtDirectoryForInstance.map((court) => (
                <option key={court.id} value={court.id}>
                  {court.name}
                </option>
              ))}
            </SystemSelect>
          </label>
          <button type="button" onClick={() => void onAddCourtEvent()} disabled={!canEdit || busy || !courtSelectionReady || (Boolean(courtEventDraft.courtId) && courtDirectoryLoading)} className="inline-flex items-center justify-center gap-2 self-end rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
            {savingCourtEvent ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gavel className="h-4 w-4" />} Добавить
          </button>
        </div>
        {courtEventsLoading ? (
          <LoadingBlock label="Загрузка судебных событий..." />
        ) : courtEventsError ? (
          <div role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {courtEventsError}
          </div>
        ) : selectedCourtEvents.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
            Судебные события пока не добавлены.
          </div>
        ) : (
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {selectedCourtEvents.map((event) => (
              <div key={event.id} className={`rounded-lg border p-3 ${event.isOverdue ? 'border-rose-200 bg-rose-50' : 'border-slate-100 bg-slate-50'}`}>
                <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{event.eventTypeLabel || event.eventType} · {event.movementStatusLabel || event.movementStatus}</div>
                <div className="mt-2 font-semibold text-slate-900">{event.title}</div>
                <div className="mt-1 text-sm text-slate-600">{formatCourtEventSchedule(event) || '—'} · {event.courtInstanceLabel}</div>
                {event.previousScheduledAt ? <div className="mt-1 text-xs font-medium text-amber-800">Перенесено: {formatCourtSchedule(event.previousScheduledAt, event.previousAllDay ?? undefined)} → {formatCourtEventSchedule(event)}</div> : null}
                {event.courtName ? <div className="mt-2 text-sm text-slate-500">{event.courtName}{event.courtCaseNumber ? ` · ${event.courtCaseNumber}` : ''}</div> : null}
                {event.clientCaseDocumentId ? <div className="mt-2 text-sm text-slate-500">Документ #{event.clientCaseDocumentId}</div> : null}
                {event.resultSummary ? <div className="mt-2 text-sm text-slate-500">{event.resultSummary}</div> : null}
                {event.hearingOutcome ? (
                  <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900">
                    <div className="font-semibold">Итог юриста: {event.hearingOutcome === 'postponed' ? 'отложено' : event.hearingOutcome === 'considered' ? 'рассмотрено по существу' : 'промежуточное решение'}</div>
                    {event.hearingOutcomeNote ? <div className="mt-1 whitespace-pre-wrap">{event.hearingOutcomeNote}</div> : null}
                    {event.hearingOutcomeRecordedByUserName ? <div className="mt-1 text-emerald-700">Записал(а): {event.hearingOutcomeRecordedByUserName}</div> : null}
                  </div>
                ) : null}
                {canEdit && event.canRecordHearingOutcome ? (
                  editingHearingOutcomeId === event.id ? (
                    <div className="mt-3 space-y-2 rounded-lg border border-blue-200 bg-white p-2">
                      <label className="block text-xs font-medium text-slate-700">Результат заседания
                        <SystemSelect disabled={!canEdit} value={hearingOutcomeDraft} onChange={(change) => setHearingOutcomeDraft(change.target.value as 'postponed' | 'considered' | 'interim')} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
                          <option value="postponed">Отложено</option>
                          <option value="considered">Рассмотрено по существу</option>
                          <option value="interim">Принято промежуточное решение</option>
                        </SystemSelect>
                      </label>
                      <label className="block text-xs font-medium text-slate-700">Пояснение
                        <textarea disabled={!canEdit} value={hearingOutcomeNoteDraft} onChange={(change) => setHearingOutcomeNoteDraft(change.target.value)} maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
                      </label>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => void saveHearingOutcome()} disabled={!canEdit || (savingHearingOutcome)} className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{savingHearingOutcome ? 'Сохраняем…' : 'Сохранить итог'}</button>
                        <button type="button" onClick={() => setEditingHearingOutcomeId(null)} disabled={!canEdit || (savingHearingOutcome)} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600">Отмена</button>
                      </div>
                    </div>
                  ) : (
                    <button disabled={!canEdit} type="button" onClick={() => { setEditingHearingOutcomeId(event.id); setHearingOutcomeDraft(event.hearingOutcome ?? 'considered'); setHearingOutcomeNoteDraft(event.hearingOutcomeNote ?? ''); }} className="mt-2 rounded-lg border border-blue-200 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50">
                      {event.hearingOutcome ? 'Изменить итог' : 'Зафиксировать результат'}
                    </button>
                  )
                ) : null}
                <CourtSourceProvenance item={event} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Процессуальные сроки 2.0</h2>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500">
            {formatRussianCount(activeProceduralDeadlines.length, ['активный', 'активных', 'активных'])}
          </span>
        </div>
        <div className="mt-4 grid gap-3 lg:grid-cols-2 2xl:grid-cols-[160px_1fr_150px_120px_1fr_1fr_auto_auto]">
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Тип</span>
            <SystemSelect disabled={!canEdit} value={deadlineTypeDraft} onChange={(event) => onDeadlineTypeChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="appeal">Апелляция</option>
              <option value="cassation">Кассация</option>
              <option value="motion">Ходатайство</option>
              <option value="objection">Возражения</option>
              <option value="document">Документ</option>
              <option value="manual">Ручной срок</option>
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Название</span>
            <input disabled={!canEdit} value={deadlineTitleDraft} onChange={(event) => onDeadlineTitleChange(event.target.value)} placeholder="Например, подать жалобу" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Дата</span>
            <SystemDateInput disabled={!canEdit} type="date" value={deadlineDueAtDraft} onChange={(event) => onDeadlineDueAtChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Предупр.</span>
            <input disabled={!canEdit} type="number" min="0" max="365" value={deadlineWarningDaysDraft} onChange={(event) => onDeadlineWarningDaysChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Заметка</span>
            <input disabled={!canEdit} value={deadlineNotesDraft} onChange={(event) => onDeadlineNotesChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Событие</span>
            <SystemSelect disabled={!canEdit} value={deadlineCourtEventIdDraft} onChange={(event) => onDeadlineCourtEventIdChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="">Без связи</option>
              {courtEvents.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.title || `Событие #${event.id}`}
                </option>
              ))}
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Документ</span>
            <SystemSelect disabled={!canEdit} value={deadlineDocumentIdDraft} onChange={(event) => onDeadlineDocumentIdChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <option value="">Без документа</option>
              {documents.map((document) => (
                <option key={document.id} value={document.id}>
                  {document.originalFileName || document.documentType || `Документ #${document.id}`}
                </option>
              ))}
            </SystemSelect>
          </label>
          <button type="button" onClick={() => void onAddProceduralDeadline()} disabled={!canEdit || (savingProceduralDeadline)} className="inline-flex items-center justify-center gap-2 self-end rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
            {savingProceduralDeadline ? <Loader2 className="h-4 w-4 animate-spin" /> : <Clock3 className="h-4 w-4" />} Добавить
          </button>
          <button type="button" onClick={() => void onCalculateProceduralDeadline()} disabled={!canEdit || (calculatingProceduralDeadline)} className="inline-flex items-center justify-center gap-2 self-end rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {calculatingProceduralDeadline ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Рассчитать
          </button>
        </div>
        {deadlineCalculationPreview ? (
          <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
            <div className="font-semibold">
              Расчет срока: {toRuDate(deadlineCalculationPreview.startAt) || '—'} → {toRuDate(deadlineCalculationPreview.deadlineAt) || '—'}
            </div>
            <div className="mt-1 text-sky-800">
              {deadlineCalculationPreview.explanation || 'Дата рассчитана по выбранному типу процессуального срока.'}
            </div>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-semibold text-sky-700">
              {deadlineCalculationPreview.rawDeadlineAt ? (
                <span className="rounded-full bg-white px-2 py-1">Базовая дата: {toRuDate(deadlineCalculationPreview.rawDeadlineAt)}</span>
              ) : null}
              <span className="rounded-full bg-white px-2 py-1">Пропущено нерабочих дней: {deadlineCalculationPreview.skippedNonWorkingDays ?? 0}</span>
              <span className="rounded-full bg-white px-2 py-1">Перенос: {deadlineCalculationPreview.rollForwardDays ?? 0} дн.</span>
            </div>
          </div>
        ) : null}
        {proceduralDeadlinesLoading ? (
          <LoadingBlock label="Загрузка процессуальных сроков..." />
        ) : proceduralDeadlinesError ? (
          <div role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {proceduralDeadlinesError} Нажмите «Обновить» в верхней части карточки.
          </div>
        ) : activeProceduralDeadlines.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
            Отдельные процессуальные сроки пока не добавлены.
          </div>
        ) : (
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {activeProceduralDeadlines.map((deadline) => (
              <div key={deadline.id} className={`rounded-lg border p-3 ${deadline.isOverdue ? 'border-rose-200 bg-rose-50' : deadline.isWarning ? 'border-amber-200 bg-amber-50' : 'border-slate-100 bg-slate-50'}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{deadline.deadlineTypeLabel || deadline.deadlineType}</div>
                  <button type="button" onClick={() => void onCloseProceduralDeadline(deadline)} disabled={!canEdit || (closingProceduralDeadlineId === deadline.id)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-white disabled:opacity-50">
                    {closingProceduralDeadlineId === deadline.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Закрыть
                  </button>
                </div>
                <div className="mt-2 font-semibold text-slate-900">{deadline.title}</div>
                <div className="mt-1 text-sm text-slate-600">{formatCourtSchedule(deadline.dueAt, deadline.allDay) || '—'} · {deadline.statusLabel}</div>
                {deadline.notes ? <div className="mt-2 text-sm text-slate-500">{deadline.notes}</div> : null}
                <CourtSourceProvenance item={deadline} />
              </div>
            ))}
          </div>
        )}
        {inactiveProceduralDeadlines.length > 0 ? (
          <div className="mt-4 text-sm text-slate-500">
            Закрыто и в архиве: {inactiveProceduralDeadlines.length}
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Процессуальные сроки</h2>
        {deadlines.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
            Сроки и заседания по делу пока не заполнены.
          </div>
        ) : (
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {deadlines.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">{label}</div>
                <div className="mt-2 font-semibold text-slate-900">{toRuDate(value) || '—'}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 p-4">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Журнал судебных проверок</h2>
        {logsLoading ? (
          <LoadingBlock label="Загрузка журнала судебных проверок..." />
        ) : logsError ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>{logsError}</span>
            <button type="button" onClick={onReloadLogs} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-800 hover:bg-amber-100">
              Повторить
            </button>
          </div>
        ) : logs.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
            Проверок судебного источника по делу пока не было.
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {logs.map((log) => (
              <div key={log.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="rounded-full bg-white px-2 py-1 font-semibold text-slate-700">
                    {courtCheckLabel(log)}
                  </span>
                  <span>{toRuDate(log.occurredAt) || 'Дата не определена'}</span>
                  {log.actorName ? <span>Инициатор: {log.actorName}</span> : null}
                </div>
                <div className="mt-2 text-sm text-slate-700">{log.message}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </fieldset>
  );
}

function DocumentList({
  documents,
  clientId,
  downloadingDocumentId,
  previewingDocumentId,
  sendingYandexDocumentId,
  uploadingDocumentVersionId,
  updatingDocumentId,
  deletingDocumentId,
  documentTypeOptions,
  documentStatusOptions,
  canEdit,
  canDelete,
  canSendMessenger,
  canSendToYandexDisk,
  actionOwner,
  reading,
  mutating,
  onPreview,
  onDownload,
  onSendToYandexDisk,
  onUploadVersion,
  onUpdate,
  onDelete,
}: {
  documents: ClientCaseDocument[];
  clientId: number | null;
  downloadingDocumentId: number | null;
  previewingDocumentId: number | null;
  sendingYandexDocumentId: number | null;
  uploadingDocumentVersionId: number | null;
  updatingDocumentId: number | null;
  deletingDocumentId: number | null;
  documentTypeOptions: string[];
  documentStatusOptions: string[];
  canEdit: boolean;
  canDelete: boolean;
  canSendMessenger: boolean;
  canSendToYandexDisk: boolean;
  actionOwner: CaseOperationParent;
  reading: boolean;
  mutating: boolean;
  onPreview: (caseDocument: ClientCaseDocument) => void;
  onDownload: (caseDocument: ClientCaseDocument) => void;
  onSendToYandexDisk: (caseDocument: ClientCaseDocument) => void;
  onUploadVersion: (caseDocument: ClientCaseDocument, file: File | null | undefined) => void;
  onUpdate: (caseDocument: ClientCaseDocument, payload: { documentType: string; status: string }) => void;
  onDelete: (caseDocument: ClientCaseDocument) => void;
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [latestOnly, setLatestOnly] = useState(false);
  const [dateSortDirection, setDateSortDirection] = useState<'asc' | 'desc'>('desc');
  const [deliveryDocument, setDeliveryDocument] = useState<ClientCaseDocument | null>(null);
  const openMessengerDelivery = (document: ClientCaseDocument) => {
    const operation = canSendMessenger ? actionOwner.begin('document:messenger') : null;
    if (!operation) return;
    setDeliveryDocument(document);
    operation.finish();
  };
  const versionSummaries = useMemo(() => buildDocumentVersionSummaries(documents), [documents]);

  const documentTypes = useMemo(
    () => Array.from(new Set(documents.map((document) => document.documentType).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')),
    [documents],
  );
  const documentStatuses = useMemo(
    () => Array.from(new Set(documents.map((document) => document.status).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru')),
    [documents],
  );
  const visibleDocuments = useMemo(() => {
    const query = normalizeDocumentFilter(searchTerm);
    return documents.filter((document) => {
      if (latestOnly && !document.isLatestVersion) return false;
      if (typeFilter !== 'all' && document.documentType !== typeFilter) return false;
      if (statusFilter !== 'all' && document.status !== statusFilter) return false;
      if (!query) return true;

      return [
        document.originalFileName,
        document.documentType,
        document.status,
        document.uploadedByName,
        document.documentKey,
        document.templateLabel,
      ].some((value) => normalizeDocumentFilter(value).includes(query));
    });
  }, [documents, latestOnly, searchTerm, statusFilter, typeFilter]);

  const sortedDocuments = useMemo(() => visibleDocuments
    .map((document) => ({ document, timestamp: getDocumentUploadTimestamp(document.uploadedAt) }))
    .sort((left, right) => {
      if (left.timestamp === null && right.timestamp === null) return left.document.id - right.document.id;
      if (left.timestamp === null) return 1;
      if (right.timestamp === null) return -1;
      const dateDifference = left.timestamp - right.timestamp;
      return (dateSortDirection === 'desc' ? -dateDifference : dateDifference) || left.document.id - right.document.id;
    }), [dateSortDirection, visibleDocuments]);

  if (documents.length === 0) {
    return <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">Документы по делу пока не загружены.</div>;
  }

  return (
    <div className="space-y-3">
      <section className="rounded-lg bg-slate-50 p-3">
        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-[minmax(220px,1fr)_180px_180px_auto]">
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Поиск</span>
            <input
              aria-label="Поиск документов дела"
              type="search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
              placeholder="Файл, тип, статус, шаблон, автор"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Тип</span>
            <SystemSelect
              aria-label="Фильтр документов по типу"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
              <option value="all">Все типы</option>
              {documentTypes.map((type) => (
                <option key={type} value={type}>{type}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="text-sm font-medium text-slate-700">
            <span className="mb-1 block text-xs uppercase tracking-[0.12em] text-slate-400">Статус</span>
            <SystemSelect
              aria-label="Фильтр документов по статусу"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100">
              <option value="all">Все статусы</option>
              {documentStatuses.map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="flex items-end gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 lg:self-end">
            <SystemCheckbox
              type="checkbox"
              checked={latestOnly}
              onChange={(event) => setLatestOnly(event.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            Только актуальные версии
          </label>
        </div>
        <div className="mt-3 text-xs text-slate-500" aria-live="polite">
          Показано {visibleDocuments.length} из {documents.length}
        </div>
      </section>

      {visibleDocuments.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-500">
          По текущим фильтрам документов нет.
        </div>
      ) : (
        <div className="max-w-full overflow-x-auto rounded-xl border border-slate-200">
          <table aria-label="Документы дела" className="w-full min-w-[640px] table-fixed text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-500">
              <tr>
                <th scope="col" className="px-3 py-2">Название документа</th>
                <th scope="col" aria-sort={dateSortDirection === 'desc' ? 'descending' : 'ascending'} className="w-[16%] px-3 py-2">
                  <button
                    type="button"
                    aria-label="Сортировать документы по дате"
                    title={dateSortDirection === 'desc' ? 'Сначала новые документы' : 'Сначала старые документы'}
                    onClick={() => setDateSortDirection((current) => current === 'desc' ? 'asc' : 'desc')}
                    className="inline-flex items-center gap-1 rounded text-left hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    Дата
                    <ArrowDown className={`h-3.5 w-3.5 ${dateSortDirection === 'asc' ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                </th>
                <th scope="col" className="w-[17%] px-3 py-2">Тип документа</th>
                <th scope="col" className="w-[15%] px-3 py-2">Автор</th>
                <th scope="col" className="w-[10%] px-3 py-2">Размер</th>
                <th scope="col" className="relative w-12 px-2 py-2"><span className="sr-only">Действия</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {sortedDocuments.map(({ document, timestamp }) => (
                <DocumentTableRow
                  key={JSON.stringify([document.id, document.documentKey, document.version])}
                  document={document}
                  uploadedAtTimestamp={timestamp}
                  versionSummary={versionSummaries.get(documentVersionGroupKey(document))}
                  downloading={downloadingDocumentId === document.id}
                  previewing={previewingDocumentId === document.id}
                  sendingToYandex={sendingYandexDocumentId === document.id}
                  uploadingVersion={uploadingDocumentVersionId === document.id}
                  updating={updatingDocumentId === document.id}
                  deleting={deletingDocumentId === document.id}
                  documentTypeOptions={documentTypeOptions}
                  documentStatusOptions={documentStatusOptions}
                  canEdit={canEdit}
                  canDelete={canDelete}
                  onPreview={onPreview}
                  onDownload={onDownload}
                  onSendToYandexDisk={canSendToYandexDisk ? onSendToYandexDisk : undefined}
                  reading={reading}
                  mutating={mutating}
                  onSendMessenger={clientId && canSendMessenger ? openMessengerDelivery : undefined}
                  onUploadVersion={onUploadVersion}
                  onUpdate={onUpdate}
                  onDelete={onDelete}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deliveryDocument && clientId && actionOwner.capture() ? (
        <MessengerDocumentDeliveryModal
          document={deliveryDocument}
          clientId={clientId}
          onClose={() => setDeliveryDocument(null)}
        />
      ) : null}
    </div>
  );
}

function normalizeDocumentFilter(value?: string | null) {
  return (value ?? '').trim().normalize('NFC').toLowerCase().normalize('NFC');
}

type DocumentVersionSummary = {
  count: number;
  latestVersion: number;
  versions: number[];
};

function documentVersionGroupKey(document: ClientCaseDocument) {
  if (Number.isSafeInteger(document.versionGroupId) && (document.versionGroupId ?? 0) > 0) {
    return `group:${document.versionGroupId}`;
  }
  return document.documentKey && !/[^\x20-\x7e]/u.test(document.documentKey)
    ? `key:${document.documentKey.toLowerCase()}`
    : `id:${document.id}`;
}

function buildDocumentVersionSummaries(documents: ClientCaseDocument[]) {
  const groups = new Map<string, ClientCaseDocument[]>();
  documents.forEach((document) => {
    const key = documentVersionGroupKey(document);
    const group = groups.get(key) ?? [];
    group.push(document);
    groups.set(key, group);
  });

  const result = new Map<string, DocumentVersionSummary>();
  groups.forEach((group, key) => {
    const versions = Array.from(new Set(group.map((document) => document.version)))
      .sort((a, b) => a - b);
    result.set(key, {
      count: versions.length,
      latestVersion: Math.max(...versions),
      versions,
    });
  });

  return result;
}

function getDocumentUploadTimestamp(value?: string | null): number | null {
  const normalized = value?.trim();
  if (!normalized) return null;
  const timestamp = parseInstant(normalized).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

type DocumentTableRowProps = Parameters<typeof DocumentCard>[0] & {
  uploadedAtTimestamp: number | null;
};

function getCaseDocumentFormatPresentation(contentType?: string | null) {
  const mimeType = (contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  if (mimeType === 'application/pdf') {
    return { Icon: FileText, label: 'PDF', className: 'text-rose-600' };
  }
  if (['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-word.document.macroenabled.12'].includes(mimeType)) {
    return { Icon: FileText, label: 'Word', className: 'text-blue-600' };
  }
  if (mimeType.startsWith('image/')) {
    return { Icon: FileImage, label: 'Изображение', className: 'text-violet-600' };
  }
  if (['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'].includes(mimeType)) {
    return { Icon: FileSpreadsheet, label: 'Таблица', className: 'text-emerald-600' };
  }
  if (['application/zip', 'application/x-7z-compressed', 'application/x-rar-compressed', 'application/vnd.rar', 'application/x-tar', 'application/gzip'].includes(mimeType)) {
    return { Icon: Archive, label: 'Архив', className: 'text-amber-600' };
  }
  if (mimeType.startsWith('text/')) {
    return { Icon: FileText, label: 'Текстовый файл', className: 'text-slate-500' };
  }
  return { Icon: FileText, label: 'Файл', className: 'text-slate-400' };
}

function DocumentTableRow({ uploadedAtTimestamp, ...cardProps }: DocumentTableRowProps) {
  const { document, previewing, deleting, onPreview } = cardProps;
  const [expanded, setExpanded] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const actionsButtonRef = useRef<HTMLButtonElement | null>(null);
  const displayName = document.originalFileName?.trim() || `Документ №${document.id}`;
  const documentType = document.documentType?.trim() || '';
  const normalizedDocumentType = documentType.toLocaleLowerCase('ru-RU');
  const { Icon: FormatIcon, label: formatLabel, className: formatClassName } = getCaseDocumentFormatPresentation(document.contentType);
  const detailsId = `case-document-details-${document.clientCaseId}-${document.id}`;
  const actionsLabel = `Сведения и действия документа ${displayName}`;
  const closeDetailsOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (!expanded || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    setExpanded(false);
    actionsButtonRef.current?.focus();
  };

  return (
    <Fragment>
      <tr aria-label={`Документ ${displayName}`} className="align-top hover:bg-slate-50/60">
        <td className="px-3 py-2">
          <div className="flex min-w-0 items-start gap-2">
            <span role="img" aria-label={`Формат файла: ${formatLabel}`} title={formatLabel} className={`mt-0.5 shrink-0 ${formatClassName}`}>
              <FormatIcon className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => onPreview(document)}
                disabled={previewing || deleting}
                aria-label={`Открыть предпросмотр документа ${displayName}`}
                className="block w-full min-w-0 rounded text-left font-semibold text-blue-700 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-wait disabled:opacity-50"
              >
                {displayName}
              </button>
              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-500">
                <span>v{document.version}</span>
                <span className={document.isLatestVersion ? 'text-emerald-700' : 'text-amber-700'}>
                  {document.isLatestVersion ? 'Актуальная' : 'Не актуальная версия'}
                </span>
                <span>{formatCaseDocumentStatus(document.status)}</span>
              </div>
            </div>
          </div>
        </td>
        <td className="px-3 py-2 text-xs text-slate-500">
          {uploadedAtTimestamp === null ? '—' : formatRuDateTime(document.uploadedAt) || '—'}
        </td>
        <td className="px-3 py-2 text-xs [overflow-wrap:anywhere]">
          {documentType ? (
            <span className={`inline-block max-w-full rounded px-2 py-1 font-medium ${normalizedDocumentType === 'судебный акт'
              ? 'bg-emerald-50 text-emerald-700'
              : normalizedDocumentType === 'договор'
                ? 'bg-slate-100 text-slate-700'
                : 'bg-blue-50 text-blue-700'}`}>
              {documentType}
            </span>
          ) : '—'}
        </td>
        <td className="px-3 py-2 text-xs text-slate-500 [overflow-wrap:anywhere]">
          {document.uploadedByName?.trim() || '—'}
        </td>
        <td className="px-3 py-2 text-xs text-slate-500">{formatFileSize(document.sizeBytes)}</td>
        <td className="px-2 py-2">
          <button
            ref={actionsButtonRef}
            type="button"
            aria-label={actionsLabel}
            aria-expanded={expanded}
            aria-controls={detailsId}
            title="Сведения и действия"
            onKeyDown={closeDetailsOnEscape}
            onClick={() => {
              setHasOpened(true);
              setExpanded((current) => !current);
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>
        </td>
      </tr>
      <tr hidden={!expanded} className={expanded ? 'bg-slate-50/60' : 'hidden'}>
        <td colSpan={6} className="p-3">
          <div
            id={detailsId}
            role="region"
            aria-label={actionsLabel}
            onKeyDown={closeDetailsOnEscape}
          >
            {hasOpened ? <DocumentCard {...cardProps} /> : null}
          </div>
        </td>
      </tr>
    </Fragment>
  );
}

function DocumentCard({
  document,
  versionSummary,
  downloading,
  previewing,
  sendingToYandex,
  uploadingVersion,
  updating,
  deleting,
  documentTypeOptions,
  documentStatusOptions,
  canEdit,
  canDelete,
  reading,
  mutating,
  onPreview,
  onDownload,
  onSendToYandexDisk,
  onSendMessenger,
  onUploadVersion,
  onUpdate,
  onDelete,
}: {
  document: ClientCaseDocument;
  versionSummary?: DocumentVersionSummary;
  downloading: boolean;
  previewing: boolean;
  sendingToYandex: boolean;
  uploadingVersion: boolean;
  updating: boolean;
  deleting: boolean;
  documentTypeOptions: string[];
  documentStatusOptions: string[];
  canEdit: boolean;
  canDelete: boolean;
  reading: boolean;
  mutating: boolean;
  onPreview: (caseDocument: ClientCaseDocument) => void;
  onDownload: (caseDocument: ClientCaseDocument) => void;
  onSendToYandexDisk?: (caseDocument: ClientCaseDocument) => void;
  onSendMessenger?: (caseDocument: ClientCaseDocument) => void;
  onUploadVersion: (caseDocument: ClientCaseDocument, file: File | null | undefined) => void;
  onUpdate: (caseDocument: ClientCaseDocument, payload: { documentType: string; status: string }) => void;
  onDelete: (caseDocument: ClientCaseDocument) => void;
}) {
  const [documentType, setDocumentType] = useState(document.documentType);
  const [status, setStatus] = useState(document.status);

  useEffect(() => {
    setDocumentType(document.documentType);
    setStatus(document.status);
  }, [document.documentType, document.status]);

  const documentTypeListId = `case-document-card-types-${document.id}`;
  const statusOptions = mergeDirectoryOptions([document.status], documentStatusOptions);
  const versionLabel = versionSummary && versionSummary.count > 1
    ? `История версий: ${versionSummary.versions.map((version) => `v${version}`).join(', ')} · последняя v${versionSummary.latestVersion}`
    : null;

  return (
    <div className="min-w-0 rounded-xl border border-slate-200 p-3">
      <div className="flex items-start gap-3">
        <FileText className="mt-1 h-5 w-5 shrink-0 text-blue-600" />
        <div className="min-w-0 flex-1 break-words">
          <div className="font-semibold text-slate-900">{document.originalFileName}</div>
          <div className="mt-1 text-sm text-slate-500">
            {document.documentType} · v{document.version} · {formatCaseDocumentStatus(document.status)}
          </div>
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">
              Версия {document.version}
            </span>
            {document.isLatestVersion ? (
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700">Актуальная</span>
            ) : (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">Не актуальная версия</span>
            )}
          </div>
          {versionLabel ? (
            <div className="mt-2 text-xs text-slate-500">{versionLabel}</div>
          ) : null}
          {document.templateLabel ? (
            <div className="mt-1 text-xs text-blue-600">Шаблон: {document.templateLabel}</div>
          ) : null}
          <CourtSourceProvenance item={document} />
          <div className="mt-2 text-xs text-slate-400">
            {document.uploadedByName || '—'} · {formatRuDateTime(document.uploadedAt) || '—'}
          </div>
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        <datalist id={documentTypeListId}>
          {documentTypeOptions.map((type) => (
            <option key={type} value={type} />
          ))}
        </datalist>
        <label className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
          Тип
          <input
            aria-label={`Тип документа ${document.originalFileName}`}
            list={documentTypeListId}
            value={documentType}
            onChange={(event) => setDocumentType(event.target.value)}
            disabled={!canEdit}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm normal-case tracking-normal text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-500"
          />
        </label>
        <label className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
          Статус
          <SystemSelect
            aria-label={`Статус документа ${document.originalFileName}`}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            disabled={!canEdit}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm normal-case tracking-normal text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-500"
          >
            {statusOptions.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </SystemSelect>
        </label>
      </div>
      <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))] gap-2">
        {canEdit ? (
          <button
            type="button"
            onClick={() => onUpdate(document, { documentType, status })}
            disabled={mutating || updating || deleting}
            aria-label={`Сохранить документ ${document.originalFileName}`}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50">
            {updating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onPreview(document)}
          disabled={reading || previewing || deleting}
          aria-label={`Предпросмотр документа ${document.originalFileName}`}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-200 px-3 py-2 text-sm font-medium text-cyan-700 hover:bg-cyan-50 disabled:opacity-50">
          {previewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />} Просмотр
        </button>
        <button
          type="button"
          onClick={() => onDownload(document)}
          disabled={reading || downloading || deleting}
          aria-label={`Скачать документ ${document.originalFileName}`}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Скачать
        </button>
        {onSendToYandexDisk ? (
        <button
          type="button"
          onClick={() => onSendToYandexDisk(document)}
          disabled={mutating || sendingToYandex || deleting}
          aria-label={`Отправить документ ${document.originalFileName} на Яндекс.Диск`}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-sky-200 px-3 py-2 text-sm font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50">
          {sendingToYandex ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />} Я.Диск
        </button>
        ) : null}
        {onSendMessenger ? (
          <button
            type="button"
            onClick={() => onSendMessenger(document)}
            disabled={mutating || deleting}
            aria-label={`Отправить документ ${document.originalFileName} в мессенджер`}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-violet-200 px-3 py-2 text-sm font-medium text-violet-700 hover:bg-violet-50 disabled:opacity-50">
            <Send className="h-4 w-4" /> Мессенджер
          </button>
        ) : null}
        {canEdit && hasVersionTarget(document) ? (
          <label
            className={`inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 ${uploadingVersion || updating || deleting ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
          >
            {uploadingVersion ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />} Новая версия
            <input
              aria-label={`Загрузить новую версию документа ${document.originalFileName}`}
              type="file"
              className="sr-only"
              disabled={uploadingVersion || updating || deleting}
              onChange={(event) => {
                onUploadVersion(document, event.currentTarget.files?.[0]);
                event.currentTarget.value = '';
              }}
            />
          </label>
        ) : canEdit ? (
          <span className="text-xs text-slate-600">Новая версия недоступна. Проверьте ключ исходного документа.</span>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            onClick={() => onDelete(document)}
            disabled={mutating || updating || deleting}
            aria-label={`Удалить документ ${document.originalFileName}`}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Удалить
          </button>
        ) : null}
      </div>
    </div>
  );
}

function canPreviewInline(contentType: string) {
  const normalized = contentType.toLowerCase();
  return normalized.startsWith('image/')
    || normalized.includes('pdf')
    || normalized.includes('html')
    || normalized.startsWith('text/');
}

function DocumentPreviewModal({
  preview,
  onClose,
  onDownload,
}: {
  preview: DocumentPreviewState;
  onClose: () => void;
  onDownload: () => void;
}) {
  const contentType = preview.contentType.toLowerCase();
  const isImage = contentType.startsWith('image/');
  const isHtml = contentType.includes('html') && preview.htmlContent !== undefined;
  const isText = contentType.startsWith('text/') && !contentType.includes('html') && preview.textContent !== undefined;
  const inlinePreview = canPreviewInline(contentType) && !contentType.startsWith('text/');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 px-4 py-6">
      <section className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Предпросмотр документа</div>
            <h2 className="mt-1 truncate text-lg font-semibold text-slate-900">{preview.fileName}</h2>
            <div className="mt-1 text-sm text-slate-500">
              {preview.document.documentType} · v{preview.document.version} · {preview.document.status}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <Download className="h-4 w-4" /> Скачать
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть предпросмотр"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 bg-slate-100 p-4">
          {isImage ? (
            <div className="flex h-full min-h-[480px] items-center justify-center overflow-auto rounded-lg bg-white">
              <img src={preview.url} alt={preview.fileName} className="max-h-full max-w-full object-contain" />
            </div>
          ) : isHtml ? (
            <iframe
              title={`Предпросмотр ${preview.fileName}`}
              srcDoc={preview.htmlContent}
              sandbox=""
              referrerPolicy="no-referrer"
              className="h-[70vh] w-full rounded-lg border border-slate-200 bg-white"
            />
          ) : isText ? (
            <pre className="h-[70vh] w-full overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-800">
              {preview.textContent}
            </pre>
          ) : inlinePreview ? (
            <iframe
              title={`Предпросмотр ${preview.fileName}`}
              src={preview.url}
              className="h-[70vh] w-full rounded-lg border border-slate-200 bg-white"
            />
          ) : (
            <div className="flex min-h-[360px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center">
              <FileText className="h-10 w-10 text-slate-400" />
              <h3 className="mt-3 text-base font-semibold text-slate-900">Для этого формата доступно скачивание</h3>
              <p className="mt-2 max-w-md text-sm text-slate-500">
                Браузер не умеет надежно показывать этот файл внутри CRM. Скачайте документ и откройте его в профильной программе.
              </p>
              <button
                type="button"
                onClick={onDownload}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800">
                <Download className="h-4 w-4" /> Скачать документ
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
