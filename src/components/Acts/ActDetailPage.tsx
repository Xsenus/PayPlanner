import { ArrowLeft, Ban, Check, ChevronDown, Download, FilePlus2, Link2, List, Loader2, Pencil, Printer, Send, Trash2, UploadCloud, UserRound } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentMenuLayout } from '../../hooks/useDocumentMenuLayout';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useDialog } from '../../hooks/useDialog';
import { useDocumentStatusSettings } from '../../hooks/useDocumentStatusSettings';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useToast } from '../../hooks/useToast';
import { useTranslation } from '../../hooks/useTranslation';
import { apiService } from '../../services/api';
import { InvoiceDocumentLinks } from '../Accounts/InvoiceDocumentLinks';
import type { Act, ActInput, ActResponsible, ActStatus, ActWorkflowStatus, Client, PaymentKind } from '../../types';
import { normalizeAct, normalizeActResponsibleArray, normalizeClientArray } from '../../utils/acts';
import { buildActDocumentFileName } from '../../utils/actDocumentFileName';
import { toDateInputValue } from '../../utils/dateUtils';
import { getDocumentStatusCodes, getDocumentStatusLabels } from '../../utils/documentStatusSettings';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { ClientStatusBadge } from '../Clients/ClientStatusBadge';
import { MessengerDocumentDeliveryModal } from '../Cases/MessengerDocumentDeliveryModal';
import { ElectronicSignatureModal } from '../Documents/ElectronicSignatureModal';
import { DocumentImagePrintDialog } from '../Documents/DocumentImagePrintDialog';
import type { DocumentImagePrintOptions } from '../../types/documentImagePrint';
import { ObjectAuditLauncher } from '../ui/ObjectAuditModal';
import { DocumentSellerPicker } from '../Documents/DocumentSellerPicker';
import { StatusChangeModal, type StatusChangeOption } from '../ui/StatusChangeModal';
import { ActModal } from './ActModal';

interface ActDetailPageProps {
  actId: number;
  onBack: () => void;
  onOpenClient?: (clientId: number) => void;
  onOpenInvoice?: (invoiceId: number, type?: PaymentKind) => void;
}

type DocumentFormat = 'word' | 'pdf';
type PageAction = 'send' | 'yandexDisk' | 'correction' | 'notSigned' | 'transferred' | 'signed' | 'cancel' | 'delete';

const ACT_WORKFLOW_STATUS_ORDER: ActWorkflowStatus[] = [
  'Draft',
  'NotSigned',
  'RequiresClientSignature',
  'OnApproval',
  'Approved',
  'ApprovalRejected',
  'NeedsCorrection',
  'OnSigning',
  'Signed',
  'Cancelled',
];

const DEFAULT_ACT_WORKFLOW_STATUS_LABELS: Record<ActWorkflowStatus, string> = {
  Draft: 'Черновик',
  NotSigned: 'Не подписан',
  RequiresClientSignature: 'Требуется подпись клиента',
  OnApproval: 'На согласовании',
  Approved: 'Согласован',
  ApprovalRejected: 'Отказ в согласовании',
  NeedsCorrection: 'Требует исправления',
  OnSigning: 'На подписании',
  Signed: 'Подписан клиентом',
  Cancelled: 'Аннулирован',
};

const ACT_WORKFLOW_STATUS_CLASSES: Record<ActWorkflowStatus, string> = {
  Draft: 'bg-slate-100 text-slate-700 border border-slate-200',
  NotSigned: 'bg-slate-100 text-slate-700 border border-slate-200',
  RequiresClientSignature: 'bg-amber-100 text-amber-800 border border-amber-200',
  OnApproval: 'bg-cyan-100 text-cyan-700 border border-cyan-200',
  Approved: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  ApprovalRejected: 'bg-rose-100 text-rose-700 border border-rose-200',
  NeedsCorrection: 'bg-orange-100 text-orange-700 border border-orange-200',
  OnSigning: 'bg-violet-100 text-violet-700 border border-violet-200',
  Signed: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  Cancelled: 'bg-rose-100 text-rose-700 border border-rose-200',
};

const ACT_WORKFLOW_STATUS_DESCRIPTIONS: Record<ActWorkflowStatus, string> = {
  Draft: 'Акт вернется в черновик, даты подписания будут очищены.',
  NotSigned: 'Акт будет отмечен как неподписанный.',
  RequiresClientSignature: 'Акт будет ожидать подпись клиента.',
  OnApproval: 'Акт будет отправлен на внутреннее согласование.',
  Approved: 'Акт будет отмечен как согласованный.',
  ApprovalRejected: 'В журнал попадет отказ в согласовании акта.',
  NeedsCorrection: 'Акт будет отмечен как требующий исправления.',
  OnSigning: 'Акт будет передан на подписание.',
  Signed: 'Акт будет отмечен как подписанный клиентом.',
  Cancelled: 'Акт будет аннулирован, будет заполнена дата аннулирования.',
};

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const normalized = toDateInputValue(value);
  if (!normalized) return value;
  const [y, m, d] = normalized.split('-');
  return `${d}.${m}.${y}`;
}

function formatMoney(value?: number | null): string {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value ?? 0));
}

function downloadBlob(fileName: string, blob: Blob) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

function openBlobInWindow(blob: Blob, targetWindow: Window | null, options?: { autoPrint?: boolean; isCurrent?: () => boolean }) {
  if (!targetWindow || targetWindow.closed) throw new Error('Разрешите всплывающее окно для печати и повторите попытку.');
  const href = URL.createObjectURL(blob);
  const nextWindow = targetWindow;
  const cleanup = () => URL.revokeObjectURL(href);
  if (options?.autoPrint) {
    nextWindow.onload = () => {
      if (options.isCurrent && !options.isCurrent()) { if (!nextWindow.closed) nextWindow.close(); cleanup(); return; }
      if (nextWindow.closed) return;
      nextWindow.focus();
      nextWindow.print();
    };
  }
  window.setTimeout(cleanup, 60_000);
  nextWindow.location.href = href;
}

function getDocumentActionErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) {
    return fallback;
  }

  const message = error.message.trim();
  if (!message) {
    return fallback;
  }

  const separatorIndex = message.lastIndexOf(' - ');
  if (separatorIndex >= 0) {
    const detail = message.slice(separatorIndex + 3).trim();
    if (detail) {
      return detail;
    }
  }

  return message;
}

function resolveCounterpartyLabel(type?: PaymentKind | null): string {
  if (type === 'Expense') {
    return 'Поставщик';
  }

  if (type === 'Income') {
    return 'Клиент';
  }

  return 'Контрагент';
}

function ActDocumentPreview({ act, capture }: { act: Act; capture: () => DocumentDeliveryRead | null }) {
  const owner = useMemo(() => capture(), [capture]);
  const [request, setRequest] = useState({ asSent: false });
  const [response, setResponse] = useState<{ request: typeof request; html: string | null } | null>(null);
  // A retry and a return to the same variant are new requests. Never show the previous frame while they load.
  const current = response?.request === request ? response : null;

  useEffect(() => {
    if (!owner?.isCurrent()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = () => !signal.aborted && owner.isCurrent();
    const load = async () => {
      try {
        // Omit every override for delivery. The server selects the act's saved images and handles expense acts.
        const blob = await apiService.downloadActDocument(act.id, 'html', request.asSent
          ? { signal }
          : { includeLogo: false, includeSeal: false, includeSignature: false, signal });
        if (!isCurrent()) return;
        const html = await blob.text();
        if (isCurrent()) setResponse({ request, html: html.trim() ? html : null });
      } catch {
        if (isCurrent()) setResponse({ request, html: null });
      }
    };
    void load();
    return () => controller.abort();
  }, [act.id, owner, request]);

  if (!owner?.isCurrent()) {
    return <p className="text-sm text-slate-600">Доступ к предпросмотру изменился. Откройте акт повторно.</p>;
  }

  return (
    <>
      <div role="group" aria-label="Изображения в предпросмотре акта" className="mb-2 flex flex-wrap gap-1.5">
        {([false, true] as const).map(asSent => (
          <button key={String(asSent)} type="button" aria-pressed={request.asSent === asSent}
            onClick={() => { if (request.asSent !== asSent) setRequest({ asSent }); }}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
            {asSent ? 'Как при отправке' : 'Без изображений'}
          </button>
        ))}
      </div>
      {request.asSent ? (
        <p className="mb-2 text-xs text-slate-600">
          {act.type === 'Expense'
            ? 'В расходном акте изображения нашей компании не печатаются.'
            : 'Изображения зависят от реквизитов, настроек и шаблона акта.'}
        </p>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50" aria-busy={!current}>
        {!current ? (
          <div aria-live="polite" className="flex min-h-[22rem] items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Загружаем шаблон...
          </div>
        ) : current.html ? (
          <iframe
            title={`Печатный шаблон акта ${act.number || ''}`.trim()}
            srcDoc={current.html}
            sandbox="allow-same-origin"
            className="h-[72rem] w-full bg-white"
          />
        ) : (
          <div className="flex min-h-[22rem] flex-col items-center justify-center gap-2 p-3 text-center text-sm">
            <p role="alert" className="text-rose-600">Не удалось загрузить печатную форму акта.</p>
            <button type="button" className="font-medium text-blue-700 underline"
              onClick={() => setRequest({ asSent: request.asSent })}>
              Повторить предпросмотр
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function ActDetailPage({ actId, onBack, onOpenClient, onOpenInvoice }: ActDetailPageProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = (user?.role?.name ?? '').toLowerCase() === 'admin';
  const { confirm, prompt } = useDialog();
  const toast = useToast();
  const permissions = useRolePermissions(user?.role?.id);
  const canView = permissions.acts.canView;
  const canExport = permissions.acts.canExport;
  const canEdit = permissions.acts.canEdit;
  const canDelete = permissions.acts.canDelete;
  const canViewLinkedAccounts = permissions.accounts.canView;
  const canViewLinkedClients = permissions.clients.canView;
  const requiresFinancialActionReason = Boolean(user?.requiresFinancialActionReason);

  const actScope = JSON.stringify([actId, user?.id, user?.role?.id, canView, canEdit, permissions.acts.viewScope]);
  const documentStatusSettings = useDocumentStatusSettings({ enabled: canView, ownerScope: actScope });
  const actScopeRef = useRef(actScope);
  actScopeRef.current = actScope;
  const clientsScope = JSON.stringify([actScope, canViewLinkedClients, permissions.clients.viewScope]);
  const clientsScopeRef = useRef(clientsScope);
  clientsScopeRef.current = clientsScope;
  const actLoadRevisionRef = useRef(0);
  const [actState, setActState] = useState<{ scope: string; value: Act | null }>({ scope: actScope, value: null });
  const act = actState.scope === actScope ? actState.value : null;
  const availableActRef = useRef(act);
  availableActRef.current = act;
  const loadedActId = act?.id ?? null;
  const setAct = useCallback((value: Act | null) => {
    if (actScopeRef.current === actScope) setActState({ scope: actScope, value });
  }, [actScope]);
  const [clientLookup, setClientLookup] = useState<{
    scope: string; items: Client[]; loading: boolean; error: string | null;
  }>({ scope: clientsScope, items: [], loading: false, error: null });
  const [responsibleLookup, setResponsibleLookup] = useState<{
    scope: string; items: ActResponsible[]; loading: boolean; error: string | null;
  }>({ scope: actScope, items: [], loading: false, error: null });
  const clients = useMemo(
    () => canViewLinkedClients && clientLookup.scope === clientsScope ? clientLookup.items : [],
    [canViewLinkedClients, clientLookup.items, clientLookup.scope, clientsScope],
  );
  const responsibles = useMemo(
    () => responsibleLookup.scope === actScope ? responsibleLookup.items : [],
    [actScope, responsibleLookup.items, responsibleLookup.scope],
  );
  const lookupsLoading = (clientLookup.scope === clientsScope && clientLookup.loading)
    || (responsibleLookup.scope === actScope && responsibleLookup.loading);
  const lookupsError = [
    canViewLinkedClients && clientLookup.scope === clientsScope ? clientLookup.error : null,
    responsibleLookup.scope === actScope ? responsibleLookup.error : null,
  ].filter(Boolean).join(' ') || null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorSubmitting, setEditorSubmitting] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [printMenuOpen, setPrintMenuOpen] = useState(false);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const printMenuLayout = useDocumentMenuLayout(printMenuOpen && canView && canExport, 22);
  const downloadMenuLayout = useDocumentMenuLayout(downloadMenuOpen && canView && canExport, 22);
  const printOwner = useDocumentDeliveryOwner(JSON.stringify([actScope, canExport, act?.updatedAt, act?.auditUpdatedAt]));
  const printScope = printOwner.scope;
  const printScopeRef = useRef(printScope);
  printScopeRef.current = printScope;
  const printGeneration = useRef(0);
  const [imagePrintRequest, setImagePrintRequest] = useState<{
    documentId: number; scope: string; generation: number; format: 'print' | DocumentFormat; useDefaults: boolean;
    initialOptions: DocumentImagePrintOptions; owner: DocumentDeliveryRead;
  } | null>(null);
  const [pageActionLoading, setPageActionLoading] = useState<PageAction | null>(null);
  const [statusChangeOpen, setStatusChangeOpen] = useState(false);
  const [messengerDeliveryOpen, setMessengerDeliveryOpen] = useState<string | null>(null);
  const [electronicSignatureOpen, setElectronicSignatureOpen] = useState<string | null>(null);
  const [statusChangeValue, setStatusChangeValue] = useState<ActWorkflowStatus>('Draft');
  const [statusChangeReason, setStatusChangeReason] = useState('');
  const statusOwner = useDocumentDeliveryOwner(JSON.stringify([
    actScope, loadedActId, actLoadRevisionRef.current, editorOpen, requiresFinancialActionReason,
  ]));
  const statusChangeSubmitting = statusOwner.kind === 'dialog';
  const [statusChangeError, setStatusChangeError] = useState<string | null>(null);

  useEffect(() => {
    setStatusChangeOpen(false);
    setStatusChangeReason('');
    setStatusChangeError(null);
  }, [statusOwner.scope]);

  const printMenuRef = useRef<HTMLDivElement | null>(null);
  const downloadMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setImagePrintRequest(null);
    setPrintMenuOpen(false);
    setDownloadMenuOpen(false);
  }, [printScope]);

  const loadActBundle = useCallback(async () => {
    const revision = ++actLoadRevisionRef.current;
    const isCurrent = () => actScopeRef.current === actScope && actLoadRevisionRef.current === revision;
    setAct(null);
    setLoading(true);
    setError(null);
    if (!canView) {
      setError('Нет доступа к акту.');
      setLoading(false);
      return;
    }
    try {
      const targetResponse = await apiService.getAct(actId);
      if (!isCurrent()) return;
      const target = normalizeAct(targetResponse);
      if (!target || target.id !== actId) {
        setAct(null);
        setError('Акт не найден.');
        return;
      }

      setAct(target);
    } catch (loadError) {
      if (!isCurrent()) return;
      setAct(null);
      setError(extractDisplayErrorMessage(loadError, 'Не удалось загрузить данные акта.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [actId, actScope, canView, setAct]);

  useEffect(() => {
    setEditorOpen(false);
    setEditorSubmitting(false);
    setEditorError(null);
    void loadActBundle();
    return () => { actLoadRevisionRef.current += 1; };
  }, [loadActBundle]);

  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled && clientsScopeRef.current === clientsScope;
    setClientLookup({ scope: clientsScope, items: [], loading: Boolean(loadedActId) && canView && canViewLinkedClients, error: null });
    if (loadedActId && canView && canViewLinkedClients) {
      void (async () => {
        try {
          const response = await apiService.getClients();
          if (isCurrent()) setClientLookup({ scope: clientsScope, items: normalizeClientArray(response), loading: false, error: null });
        } catch (lookupError) {
          if (isCurrent()) setClientLookup({
            scope: clientsScope, items: [], loading: false,
            error: extractDisplayErrorMessage(lookupError, 'Не удалось загрузить список клиентов. Данные акта доступны.'),
          });
        }
      })();
    }
    return () => { cancelled = true; };
  }, [canView, canViewLinkedClients, clientsScope, loadedActId]);

  useEffect(() => {
    let cancelled = false;
    const isCurrent = () => !cancelled && actScopeRef.current === actScope;
    setResponsibleLookup({ scope: actScope, items: [], loading: Boolean(loadedActId) && canView, error: null });
    if (loadedActId && canView) {
      void (async () => {
        try {
          const response = await apiService.getActResponsibles();
          if (isCurrent()) setResponsibleLookup({ scope: actScope, items: normalizeActResponsibleArray(response), loading: false, error: null });
        } catch (lookupError) {
          if (isCurrent()) setResponsibleLookup({
            scope: actScope, items: [], loading: false,
            error: extractDisplayErrorMessage(lookupError, 'Не удалось загрузить ответственных. Данные акта доступны.'),
          });
        }
      })();
    }
    return () => { cancelled = true; };
  }, [actScope, canView, loadedActId]);

  useEffect(() => {
    if (!printMenuOpen && !downloadMenuOpen) return undefined;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!printMenuRef.current?.contains(target) && !downloadMenuRef.current?.contains(target)) {
        setPrintMenuOpen(false);
        setDownloadMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPrintMenuOpen(false);
        setDownloadMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [downloadMenuOpen, printMenuOpen]);

  const selectedClient = useMemo(
    () => clients.find((client) => client.id === act?.clientId) ?? null,
    [act?.clientId, clients],
  );
  const canSendToDisk = canView && canExport && (isAdmin || Boolean(permissions.yandexDisk?.canView && permissions.yandexDisk?.canCreate));
  const deliveryScope = JSON.stringify([printScope, act?.id, act?.clientId, selectedClient?.email, isAdmin, canSendToDisk, permissions.yandexDisk?.viewScope]);
  const delivery = useDocumentDeliveryOwner(deliveryScope);
  // Clear the prior document before the new delivery buttons can accept a click.
  useLayoutEffect(() => { setMessengerDeliveryOpen(null); setElectronicSignatureOpen(null); }, [delivery.scope]);

  const selectedResponsibleLabel = useMemo(() => {
    if (act?.responsibleName?.trim()) {
      return act.responsibleName;
    }

    if (!act?.responsibleId) {
      return t('actResponsibleNotSelected') ?? 'Не указан';
    }

    return responsibles.find((responsible) => responsible.id === act.responsibleId)?.fullName
      ?? `#${act.responsibleId}`;
  }, [act?.responsibleId, act?.responsibleName, responsibles, t]);

  const statusMeta: Record<ActStatus, { label: string; className: string }> = {
    Created: {
      label: t('actStatusCreated') ?? 'Создан',
      className: 'bg-slate-100 text-slate-700 border border-slate-200',
    },
    Transferred: {
      label: t('actStatusTransferred') ?? 'Передано',
      className: 'bg-amber-100 text-amber-800 border border-amber-200',
    },
    Signed: {
      label: t('actStatusSigned') ?? 'Подписан клиентом',
      className: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
    },
    Terminated: {
      label: t('actStatusTerminated') ?? 'Аннулирован',
      className: 'bg-rose-100 text-rose-700 border border-rose-200',
    },
  };

  const workflowStatusLabels = useMemo(
    () => getDocumentStatusLabels(documentStatusSettings, 'act', DEFAULT_ACT_WORKFLOW_STATUS_LABELS),
    [documentStatusSettings],
  );

  const workflowStatusCodes = useMemo(
    () => getDocumentStatusCodes(documentStatusSettings, 'act', ACT_WORKFLOW_STATUS_ORDER),
    [documentStatusSettings],
  );

  const workflowStatusOptions: StatusChangeOption<ActWorkflowStatus>[] = useMemo(
    () => workflowStatusCodes.map((status) => ({
      value: status,
      label: workflowStatusLabels[status],
      description: ACT_WORKFLOW_STATUS_DESCRIPTIONS[status],
      className: ACT_WORKFLOW_STATUS_CLASSES[status],
    })),
    [workflowStatusCodes, workflowStatusLabels],
  );

  const typeMeta = useMemo(() => {
    if (act?.type === 'Income') {
      return {
        label: t('invoiceTypeIncomeShort') ?? 'Доходный',
        className: 'border border-emerald-200 bg-emerald-50 text-emerald-700',
      };
    }

    if (act?.type === 'Expense') {
      return {
        label: t('invoiceTypeExpenseShort') ?? 'Расходный',
        className: 'border border-rose-200 bg-rose-50 text-rose-700',
      };
    }

    return {
      label: 'Без типа',
      className: 'border border-slate-200 bg-slate-50 text-slate-600',
    };
  }, [act?.type, t]);
  const counterpartyLabel = useMemo(() => resolveCounterpartyLabel(act?.type), [act?.type]);

  const creationModeLabel = useMemo(() => {
    if (act?.creationMode === 'Full') return 'Полностью по счету';
    if (act?.creationMode === 'Partial') return 'Частично по счету';
    return 'Ручной акт';
  }, [act?.creationMode]);

  const lineItems = useMemo(() => (act?.lineItems ?? []).filter((item) => Boolean(item?.name || item?.sourceKey)), [act?.lineItems]);
  const currentStatusMeta = act ? (statusMeta[act.status] ?? statusMeta.Created) : statusMeta.Created;
  void currentStatusMeta;
  const currentWorkflowStatus = useMemo<ActWorkflowStatus>(() => {
    if (act?.workflowStatus) return act.workflowStatus;
    if (act?.status === 'Transferred') return 'OnSigning';
    if (act?.status === 'Signed') return 'Signed';
    if (act?.status === 'Terminated') return 'Cancelled';
    return 'Draft';
  }, [act?.status, act?.workflowStatus]);
  const currentWorkflowStatusLabel = workflowStatusLabels[currentWorkflowStatus] ?? workflowStatusLabels.Draft;
  const currentWorkflowStatusClass = ACT_WORKFLOW_STATUS_CLASSES[currentWorkflowStatus] ?? ACT_WORKFLOW_STATUS_CLASSES.Draft;
  const statusChangeTargetLabel = workflowStatusLabels[statusChangeValue] ?? statusChangeValue;
  const statusChangeSubject = act
    ? `Акт №${act.number || act.id} от ${formatDate(act.date)}`
    : 'Акт не выбран';
  const statusChangeConsequences = [
    `Статус документа изменится с «${currentWorkflowStatusLabel}» на «${statusChangeTargetLabel}».`,
    statusChangeValue === 'Cancelled'
      ? 'Основной статус акта станет аннулированным, будет заполнена дата аннулирования.'
      : 'Основной статус акта будет синхронизирован с выбранным статусом документа.',
    'Изменение сохранится сразу после подтверждения.',
  ];
  const printableAmount = formatMoney(act?.amount);
  const actLink = useMemo(() => {
    if (typeof window === 'undefined' || !act?.id) {
      return '';
    }

    const url = new URL(window.location.href);
    url.pathname = `/acts/${act.id}`;
    return `${url.origin}${url.pathname}${url.search}${url.hash}`;
  }, [act?.id]);

  const requestDocumentCopy = (format: 'print' | DocumentFormat, combined?: boolean) => {
    if (!act?.id || !canView || !canExport) return;
    const owner = printOwner.capture();
    if (!owner) return;
    (format === 'print' ? printMenuRef : downloadMenuRef).current?.querySelector('button')?.focus();
    setPrintMenuOpen(false);
    setDownloadMenuOpen(false);
    setImagePrintRequest({ documentId: act.id, scope: printScope, owner, generation: ++printGeneration.current, format, useDefaults: combined === undefined,
      initialOptions: { includeLogo: false, includeSeal: combined ?? false, includeSignature: combined ?? false } });
  };
  const handlePrintDocument = (combined: boolean) => requestDocumentCopy('print', combined);
  const handleDownloadDocument = (format: DocumentFormat, combined: boolean) => requestDocumentCopy(format, combined);

  const confirmDocumentCopy = async (images: DocumentImagePrintOptions, signal: AbortSignal) => {
    const request = imagePrintRequest;
    if (!request || !request.owner.isCurrent() || request.documentId !== act?.id || !canView || !canExport || request.scope !== printScopeRef.current)
      throw new Error('Документ или права изменились. Откройте карточку повторно.');
    let previewWindow: Window | null | undefined;
    const closePendingWindow = () => { if (previewWindow && !previewWindow.closed) previewWindow.close(); };
    try {
      signal.throwIfAborted();
      if (request.format === 'print') {
        previewWindow = window.open('', '_blank', 'width=1180,height=900');
        if (!previewWindow) throw new Error('Разрешите всплывающее окно для печати и повторите попытку.');
        previewWindow.opener = null;
      }
      signal.addEventListener('abort', closePendingWindow, { once: true });
      const blob = await apiService.downloadActDocument(request.documentId, request.format === 'print' ? 'pdf' : request.format, { ...images, signal });
      signal.throwIfAborted();
      if (!request.owner.isCurrent() || request.scope !== printScopeRef.current) throw new Error('Документ или права изменились. Откройте карточку повторно.');
      if (request.format === 'print') openBlobInWindow(blob, previewWindow ?? null, { autoPrint: true, isCurrent: request.owner.isCurrent });
      else downloadBlob(buildActDocumentFileName(act.number || String(act.id), act.date || '', request.format), blob);
    } catch (cause) {
      closePendingWindow();
      throw new Error(getDocumentActionErrorMessage(cause, 'Не удалось подготовить документ акта.'));
    } finally {
      signal.removeEventListener('abort', closePendingWindow);
    }
  };

  const handleUploadDocumentToYandexDisk = async () => {
    if (!act?.id || act.id !== actId || !canSendToDisk) return;

    const operation = delivery.begin('disk');
    if (!operation) return;
    try {
      const result = await apiService.uploadActDocumentToYandexDisk(act.id, 'pdf');
      if (!operation.isCurrent()) return;
      setError(null);
      toast.success(`Акт отправлен на Яндекс.Диск: ${result.path}.`, 'Я.Диск');
    } catch (uploadError) {
      if (operation.isCurrent()) setError(extractDisplayErrorMessage(uploadError, 'Не удалось отправить акт на Яндекс.Диск.'));
    } finally {
      operation.finish();
    }
  };

  const editorRevision = actLoadRevisionRef.current;
  const handleActSubmit = async (payload: ActInput) => {
    if (!act || !editorOpen || actScopeRef.current !== actScope || actLoadRevisionRef.current !== editorRevision || availableActRef.current?.id !== act.id || !canEdit || editorSubmitting) return;
    const revision = editorRevision;
    const isCurrent = () => actScopeRef.current === actScope && actLoadRevisionRef.current === revision;

    setEditorSubmitting(true);
    setEditorError(null);
    try {
      const updated = normalizeAct(await apiService.updateAct(act.id, payload));
      if (!isCurrent()) return;
      if (!updated) {
        throw new Error('Не удалось прочитать обновленный акт.');
      }

      setAct(updated);
      setEditorOpen(false);
      toast.success('Изменения по акту сохранены.');
    } catch (submitError) {
      if (!isCurrent()) return;
      const message = extractDisplayErrorMessage(submitError, 'Не удалось сохранить акт.');
      setEditorError(message);
      throw submitError;
    } finally {
      if (isCurrent()) setEditorSubmitting(false);
    }
  };

  const handleEditorActUnavailable = useCallback((unavailableId: number, status: 401 | 403 | 404) => {
    if (actScopeRef.current !== actScope || actLoadRevisionRef.current !== editorRevision || unavailableId !== actId) return;
    actLoadRevisionRef.current += 1;
    availableActRef.current = null;
    setAct(null);
    setLoading(false);
    setError(status === 401 ? 'Сеанс истёк. Войдите снова, чтобы открыть акт.' : status === 403 ? 'Нет доступа к акту.' : 'Акт больше недоступен или не найден.');
    setEditorOpen(false);
    setEditorSubmitting(false);
    setEditorError(null);
  }, [actId, actScope, editorRevision, setAct]);

  const handleStatusFailure = useCallback(async (operation: DocumentDeliveryRead, failure: unknown, dialog: boolean) => {
    if (!operation.isCurrent() || !act) return;
    const report = dialog ? setStatusChangeError : setError;
    report(extractDisplayErrorMessage(failure, 'Не удалось изменить статус акта.'));
    // Another user may have cancelled the act since it was opened. Never retry the write.
    if (act.status === 'Terminated' || !isHttpErrorStatus(failure, 409)) return;
    try {
      const current = normalizeAct(await apiService.getAct(act.id));
      if (operation.isCurrent() && current?.id === act.id) setAct(current);
    } catch (readError) {
      if (!operation.isCurrent()) return;
      if ([401, 403, 404].some(status => isHttpErrorStatus(readError, status))) {
        setAct(null);
        setError(extractDisplayErrorMessage(readError, 'Акт больше недоступен.'));
      }
    }
  }, [act, setAct]);

  const handleStatusAction = useCallback(async (
    targetStatus: ActStatus,
    actionKey: Extract<PageAction, 'notSigned' | 'transferred' | 'signed'>,
    title: string,
    description: string,
    confirmLabel: string,
    successMessage: string,
  ) => {
    if (!canEdit || !act || act.status === 'Terminated' || statusChangeOpen) return;
    const operation = statusOwner.begin(actionKey);
    if (!operation) return;
    try {
      const accepted = await confirm({
        title,
        description,
        confirmLabel,
        cancelLabel: 'Отмена',
        variant: 'primary',
      });
      if (!accepted || !operation.isCurrent()) return;
      void targetStatus;
      const workflowStatus: ActWorkflowStatus =
        actionKey === 'transferred'
          ? 'OnSigning'
          : actionKey === 'signed'
            ? 'Signed'
            : 'NotSigned';
      const reason = requiresFinancialActionReason
        ? (await prompt({
            title: 'Причина смены статуса акта',
            label: 'Причина',
            multiline: true,
            confirmLabel: 'Продолжить',
            cancelLabel: 'Отмена',
          }))?.trim()
        : null;
      if (!operation.isCurrent()) return;
      if (requiresFinancialActionReason && !reason) {
        toast.error('Причина обязательна и будет сохранена в журнале.');
        return;
      }

      const updated = normalizeAct(
        await apiService.updateActWorkflowStatus(act.id, workflowStatus, reason || null),
      );
      if (!operation.isCurrent()) return;
      if (updated?.id !== act.id) {
        throw new Error('Не удалось обновить статус акта.');
      }

      setAct(updated);
      setError(null);
      toast.success(successMessage);
    } catch (statusError) {
      await handleStatusFailure(operation, statusError, false);
    } finally {
      operation.finish();
    }
  }, [act, canEdit, confirm, handleStatusFailure, prompt, requiresFinancialActionReason, setAct, statusChangeOpen, statusOwner, toast]);

  const openStatusChange = useCallback(() => {
    if (!canEdit || !act) return;

    setStatusChangeValue(currentWorkflowStatus);
    setStatusChangeReason('');
    setStatusChangeError(null);
    setStatusChangeOpen(true);
  }, [act, canEdit, currentWorkflowStatus]);

  const closeStatusChange = useCallback(() => {
    if (statusChangeSubmitting) return;

    setStatusChangeOpen(false);
    setStatusChangeReason('');
    setStatusChangeError(null);
  }, [statusChangeSubmitting]);

  const submitStatusChange = useCallback(async () => {
    if (!canEdit || !act || !statusChangeOpen) return;
    const operation = statusOwner.begin('dialog');
    if (!operation) return;

    try {
      setStatusChangeError(null);
      const updated = normalizeAct(
        await apiService.updateActWorkflowStatus(act.id, statusChangeValue, statusChangeReason.trim() || null,
          ...(act.originalActId ? [act.updatedAt] : [])),
      );
      if (!operation.isCurrent()) return;
      if (updated?.id !== act.id) {
        throw new Error('Не удалось обновить статус акта.');
      }

      setAct(updated);
      setError(null);
      setStatusChangeOpen(false);
      setStatusChangeReason('');
      toast.success('Статус акта обновлен.');
    } catch (statusError) {
      await handleStatusFailure(operation, statusError, true);
    } finally {
      operation.finish();
    }
  }, [act, canEdit, handleStatusFailure, setAct, statusChangeOpen, statusChangeReason, statusChangeValue, statusOwner, toast]);

  const handleDelete = useCallback(async () => {
    if (!act) return;

    const accepted = await confirm({
      title: 'Удалить акт',
      description: 'Удалить акт без возможности восстановления?',
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!accepted) return;

    setPageActionLoading('delete');
    try {
      await apiService.deleteAct(act.id);
      toast.success('Акт удален.');
      onBack();
    } catch (deleteError) {
      setError(extractDisplayErrorMessage(deleteError, 'Не удалось удалить акт.'));
    } finally {
      setPageActionLoading(null);
    }
  }, [act, confirm, onBack, toast]);

  const handleCancelAct = useCallback(async () => {
    if (!act) return;

    const reason = await prompt({
      title: 'Аннулирование акта',
      label: 'Причина аннулирования',
      multiline: true,
      confirmLabel: 'Аннулировать',
      cancelLabel: 'Отмена',
    });
    if (!reason?.trim()) {
      toast.error('Для аннулирования акта нужна причина.');
      return;
    }

    setPageActionLoading('cancel');
    try {
      const updated = normalizeAct(await apiService.cancelAct(act.id, reason.trim()));
      if (!updated) {
        throw new Error('Не удалось прочитать аннулированный акт.');
      }

      setAct(updated);
      setError(null);
      toast.success('Акт аннулирован.');
    } catch (cancelError) {
      setError(extractDisplayErrorMessage(cancelError, 'Не удалось аннулировать акт.'));
    } finally {
      setPageActionLoading(null);
    }
  }, [act, prompt, setAct, toast]);

  const handleCreateCorrection = useCallback(async () => {
    if (!act) return;

    const accepted = await confirm({
      title: 'Создать корректировочный акт',
      description: `Будет создан черновик корректировочного акта на основании акта №${act.number || act.id}. Позиции, сумма, счет и связь с договором будут скопированы.`,
      confirmLabel: 'Создать корректировку',
      cancelLabel: 'Отмена',
      variant: 'primary',
    });
    if (!accepted) return;

    const reason = (await prompt({
      title: 'Корректировка акта',
      label: 'Причина корректировки',
      multiline: true,
      confirmLabel: 'Создать',
      cancelLabel: 'Отмена',
    }))?.trim() || null;

    setPageActionLoading('correction');
    try {
      const correction = normalizeAct(await apiService.createActCorrection(act.id, reason));
      if (!correction) {
        throw new Error('Не удалось прочитать корректировочный акт.');
      }

      setError(null);
      toast.success(`Создан корректировочный акт №${correction.number || correction.id}.`);
      await loadActBundle();
    } catch (correctionError) {
      setError(extractDisplayErrorMessage(correctionError, 'Не удалось создать корректировочный акт.'));
    } finally {
      setPageActionLoading(null);
    }
  }, [act, confirm, loadActBundle, prompt, toast]);

  const handleSend = useCallback(async () => {
    if (!act || act.id !== actId || !canView || !canExport) return;
    const operation = delivery.begin('email');
    if (!operation) return;
    try {
      const accepted = await confirm({
        title: 'Отправить акт',
        description: 'Сформировать документ WORD и отправить на email клиента?',
        confirmLabel: 'Отправить',
        cancelLabel: 'Отмена',
        variant: 'primary',
      });
      if (!accepted || !operation.isCurrent()) return;
      await apiService.sendActByEmail(act.id, {
        format: 'word',
        email: selectedClient?.email || undefined,
      });
      if (!operation.isCurrent()) return;
      setError(null);
      toast.success(
        selectedClient?.email
          ? `Документ WORD отправлен на ${selectedClient.email}.`
          : 'Документ WORD отправлен клиенту по email.',
        'Акт отправлен',
      );
    } catch (sendError) {
      if (!operation.isCurrent()) return;
      const message = extractDisplayErrorMessage(sendError, 'Не удалось выполнить отправку акта.');
      setError(message);
      toast.error(message);
    } finally {
      operation.finish();
    }
  }, [act, actId, canView, canExport, confirm, delivery, selectedClient?.email, toast]);

  const notSignedDisabled = !canEdit || currentWorkflowStatus === 'NotSigned' || act?.status === 'Terminated';
  const transferredDisabled = !canEdit || currentWorkflowStatus === 'OnSigning' || act?.status === 'Signed' || act?.status === 'Terminated';
  const signedDisabled = !canEdit || currentWorkflowStatus === 'Signed' || act?.status === 'Terminated';
  const correctionDisabled = !canEdit || Boolean(act?.originalActId) || act?.status === 'Terminated';
  const cancelDisabled = !canEdit || act?.status === 'Terminated';
  const workflowStatusBadgeClass = 'inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold transition';
  const renderWorkflowStatusControl = () => {
    const badge = (
      <span className={`${workflowStatusBadgeClass} ${currentWorkflowStatusClass}`}>
        {currentWorkflowStatusLabel}
      </span>
    );

    if (!canEdit) return badge;

    return (
      <button
        type="button"
        onClick={openStatusChange}
        disabled={statusOwner.busy}
        className="inline-flex rounded-full focus:outline-none focus:ring-2 focus:ring-blue-200"
        title="Изменить статус документа"
        aria-label={`Изменить статус документа акта №${act?.number || act?.id || ''}`.trim()}
      >
        {badge}
      </button>
    );
  };

  if (act && editorOpen) {
    return (
      <div className="min-h-screen bg-gray-50">
        <ActModal
          open
          mode="edit"
          act={act}
          onClose={() => {
            if (editorSubmitting) return;
            actLoadRevisionRef.current += 1;
            setEditorError(null);
            setEditorOpen(false);
          }}
          onBack={() => {
            if (editorSubmitting) return;
            actLoadRevisionRef.current += 1;
            setEditorError(null);
            setEditorOpen(false);
          }}
          onSubmit={handleActSubmit}
          submitting={editorSubmitting}
          errorMessage={editorError}
          clients={clients}
          responsibles={responsibles}
          lookupsLoading={lookupsLoading}
          lookupsError={lookupsError}
          presentation="page"
          onOpenInvoice={canViewLinkedAccounts ? onOpenInvoice : undefined}
          canViewInvoices={canViewLinkedAccounts}
          accessScopeKey={actScope}
          onActUnavailable={handleEditorActUnavailable}
        />
      </div>
    );
  }

  if (loading || actState.scope !== actScope) {
    return (
      <div className="p-8">
        <div className="inline-flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          Загрузка акта...
        </div>
      </div>
    );
  }

  if (!act) {
    return (
      <div className="p-8">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">
          {error ?? 'Акт не найден.'}
        </div>
        <button type="button" onClick={() => { printOwner.invalidate(); delivery.invalidate(); onBack(); }} className="mt-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">К списку актов</button>
      </div>
    );
  }

  return (
    <div className="w-full px-4 py-6 sm:px-6 lg:px-8">
      {lookupsError ? (
        <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          {lookupsError}
        </div>
      ) : null}
      <div className="relative w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col items-stretch gap-3 border-b border-slate-200 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3 sm:flex-1">
            <button
              type="button"
              onClick={() => { printOwner.invalidate(); delivery.invalidate(); statusOwner.invalidate(); onBack(); }}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" />
              Назад
            </button>

            <div className="min-w-0">
              <h2 className="break-words text-xl font-semibold text-slate-900">
                Акт №{act.number || '—'} от {formatDate(act.date)}
              </h2>
              <p className="text-sm text-slate-500">
                Просмотр акта с действиями и документом для печати/отправки
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
            {renderWorkflowStatusControl()}
            {canEdit ? (
              <button
                type="button"
                onClick={() => {
                  setEditorError(null);
                  setEditorOpen(true);
                }}
                className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-2 text-slate-700 shadow-sm hover:bg-slate-50"
                aria-label="Редактировать акт"
                title="Редактировать акт"
              >
                <Pencil className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="space-y-4 bg-slate-100 px-4 py-4">
          {error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <section className="rounded-xl border border-slate-300 bg-white p-3">
              <h3 className="mb-2 text-sm font-semibold text-slate-900">Печатный шаблон акта</h3>
              {canView && canExport && act.id === actId ? (
                <ActDocumentPreview key={printScope} act={act} capture={printOwner.capture} />
              ) : (
                <div className="flex min-h-[22rem] items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-6 text-center text-sm text-slate-500">
                  Нет права экспорта печатной формы.
                </div>
              )}
            </section>

            <aside className="space-y-3">
              <div className="rounded-lg border border-slate-300 bg-white p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xl font-semibold">{printableAmount}</span>
                  <div className="flex items-center gap-2">
                    {renderWorkflowStatusControl()}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm">
                <div className="mb-2 flex items-center gap-2 font-medium">
                  <Link2 className="h-4 w-4" />
                  Ссылка на акт
                </div>
                {actLink ? (
                  <a href={actLink} className="break-all text-blue-600 underline">
                    {actLink}
                  </a>
                ) : (
                  <span className="text-slate-500">—</span>
                )}
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm">
                <div className="mb-3 flex items-center gap-2 font-medium">
                  <List className="h-4 w-4" />
                  Документ и основание
                </div>
                <div className="space-y-3">
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Счет</div>
                    {act.invoiceId && act.invoiceNumber && canViewLinkedAccounts && onOpenInvoice ? (
                      <button
                        type="button"
                        onClick={() => onOpenInvoice(act.invoiceId as number, act.type ?? undefined)}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left transition hover:border-blue-200 hover:bg-blue-50/40"
                      >
                        <div className="font-medium text-blue-700 underline decoration-blue-300 underline-offset-2">
                          Счет №{act.invoiceNumber}
                        </div>
                        <div className="mt-1 text-xs text-slate-500">Открыть связанный счет</div>
                      </button>
                    ) : act.invoiceNumber ? (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
                        Счет №{act.invoiceNumber}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-slate-500">
                        Связанный счет не указан.
                      </div>
                    )}
                  </div>
                  {act.invoiceId && canViewLinkedAccounts && (
                    <InvoiceDocumentLinks source="act" documentId={act.id} invoiceId={act.invoiceId}
                      key={JSON.stringify([actScope, act.invoiceId, permissions.accounts, permissions.contracts, permissions.payments])} />
                  )}

                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-sm leading-6">
                    {act.originalActId ? (
                      <p>
                        <span className="text-slate-500">Корректировка к акту:</span>{' '}
                        №{act.originalActNumber || act.originalActId}
                      </p>
                    ) : null}
                    {!act.originalActId && act.correctionActs?.length ? (
                      <div className="mb-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 leading-5">
                        <div className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                          Корректировочные акты
                        </div>
                        <div className="mt-1 space-y-1">
                          {act.correctionActs.map((correction) => (
                            <div key={correction.id} className="flex items-center justify-between gap-3 text-sm">
                              <span className="font-medium text-blue-800">
                                №{correction.number || correction.id} от {formatDate(correction.date)}
                              </span>
                              <span className="shrink-0 text-blue-700">{formatMoney(correction.amount)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    <p><span className="text-slate-500">Тип:</span> {typeMeta.label}</p>
                    <p><span className="text-slate-500">Режим:</span> {creationModeLabel}</p>
                    <p><span className="text-slate-500">Дата акта:</span> {formatDate(act.date)}</p>
                    <p><span className="text-slate-500">Ответственный:</span> {selectedResponsibleLabel}</p>
                    <DocumentSellerPicker
                      kind="act"
                      documentId={act.id}
                      companyId={act.sellerCompanyId}
                      branchId={act.sellerBranchId}
                      frozen={act.sellerFrozen}
                      snapshotInfo={act.sellerSnapshotInfo}
                      canEdit={canEdit}
                    />
                    {act.cancelledAt || act.cancelledReason ? (
                      <p><span className="text-slate-500">Аннулирование:</span> {[formatDate(act.cancelledAt), act.cancelledReason?.trim()].filter(Boolean).join(' · ')}</p>
                    ) : null}
                    <p><span className="text-slate-500">Комментарий:</span> {act.comment?.trim() || '—'}</p>
                    <p><span className="text-slate-500">Позиции:</span> {lineItems.length}</p>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-300 bg-white p-3 text-sm leading-6">
                <div className="mb-3 flex items-center gap-2 font-medium">
                  <UserRound className="h-4 w-4" />
                  {counterpartyLabel}
                </div>
                <p>
                  <span className="text-slate-500">{counterpartyLabel}:</span>{' '}
                  {selectedClient && canViewLinkedClients && onOpenClient ? (
                    <button
                      type="button"
                      onClick={() => onOpenClient(selectedClient.id)}
                      className="text-blue-600 underline hover:text-blue-700"
                    >
                      {selectedClient.name}
                    </button>
                  ) : (
                    selectedClient?.name || act.clientName || '—'
                  )}
                </p>
                {selectedClient?.clientStatus ? (
                  <div className="mt-2">
                    <ClientStatusBadge status={selectedClient.clientStatus} />
                  </div>
                ) : null}
                <p className="mt-2"><span className="text-slate-500">Телефон:</span> {selectedClient?.phone || '—'}</p>
                <p><span className="text-slate-500">Email:</span> {selectedClient?.email || '—'}</p>
                <p><span className="text-slate-500">Адрес:</span> {selectedClient?.address || '—'}</p>
              </div>

              <ObjectAuditLauncher
                objectType="act"
                objectId={act.id}
                createdAt={act.createdAt}
                createdByUserName={act.auditCreatedByUserName}
                updatedAt={act.auditUpdatedAt}
                updatedByUserName={act.auditUpdatedByUserName}
                isDeleted={act.auditIsDeleted}
                deletedAt={act.auditDeletedAt}
                deletedByUserName={act.auditDeletedByUserName}
                triggerTitle="Аудит акта"
                triggerDescription="Паспорт акта и история изменений открываются в отдельном окне."
                title="История акта"
                className="rounded-lg border-slate-300 bg-white"
                buttonClassName="bg-slate-50"
              />
            </aside>
          </div>

          <div className="flex flex-wrap items-start gap-2 rounded-lg border border-slate-300 bg-white p-2 [&_button]:h-10 [&_button]:whitespace-nowrap">
            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={delivery.busy || !canView || !canExport}
              className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {delivery.kind === 'email' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Отправить
            </button>

            {isAdmin && act.clientId ? (
              <button
                type="button"
                onClick={() => { if (canView && canExport && delivery.capture()) setMessengerDeliveryOpen(delivery.scope); }}
                className="inline-flex items-center justify-center gap-2 rounded border border-violet-200 bg-white px-3 py-2 text-sm text-violet-700 transition hover:bg-violet-50"
              >
                <Send className="h-4 w-4" />
                Мессенджер
              </button>
            ) : null}
            {isAdmin && act.clientId ? (
              <button
                type="button"
                onClick={() => { if (canView && canExport && delivery.capture()) setElectronicSignatureOpen(delivery.scope); }}
                className="inline-flex items-center justify-center gap-2 rounded border border-blue-200 bg-white px-3 py-2 text-sm text-blue-700 transition hover:bg-blue-50"
              >
                <FilePlus2 className="h-4 w-4" />
                Э-подпись
              </button>
            ) : null}
            </div>

            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
            <div className="relative" ref={printMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setPrintMenuOpen((previous) => !previous);
                  setDownloadMenuOpen(false);
                }}
                aria-expanded={printMenuOpen}
                disabled={!canExport || !canView}
                className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                Печать
                <ChevronDown className="h-4 w-4" />
              </button>
              {printMenuOpen ? (
                <div ref={printMenuLayout} className="absolute bottom-full left-0 z-30 mb-2 max-h-[70dvh] overflow-y-auto w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                  <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Акт</div>
                  <div className="grid grid-cols-2 gap-1">
                    <button type="button" onClick={() => requestDocumentCopy('print')} className="col-span-2 rounded-md px-2 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50">
                      По настройкам документа
                    </button>
                    <button type="button" onClick={() => void handlePrintDocument(false)} className="rounded-md px-2 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                      Без подписи и печати
                    </button>
                    <button type="button" onClick={() => void handlePrintDocument(true)} className="rounded-md px-2 py-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50">
                      С подписью и печатью
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => void handleUploadDocumentToYandexDisk()}
              disabled={delivery.busy || !canSendToDisk}
              className="inline-flex items-center justify-center gap-2 rounded border border-sky-200 bg-white px-3 py-2 text-sm text-sky-700 transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {delivery.kind === 'disk' ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              Я.Диск
            </button>

            <button
              type="button"
              onClick={() => void handleCreateCorrection()}
              disabled={correctionDisabled || pageActionLoading === 'correction'}
              className="inline-flex items-center justify-center gap-2 rounded border border-blue-200 bg-white px-3 py-2 text-sm text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
              title={act.originalActId ? 'Корректировка создается только от исходного акта' : 'Создать корректировочный акт'}
            >
              {pageActionLoading === 'correction' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />}
              Корректировка
            </button>

            <div className="relative" ref={downloadMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setDownloadMenuOpen((previous) => !previous);
                  setPrintMenuOpen(false);
                }}
                disabled={!canExport || !canView}
                className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-50"
              >
                <Download className="h-4 w-4" />
                Скачать
                <ChevronDown className="h-4 w-4" />
              </button>
              {downloadMenuOpen ? (
                <div ref={downloadMenuLayout} className="absolute bottom-full left-0 z-20 mb-2 max-h-[70dvh] overflow-y-auto w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                  <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Акт</div>
                  <div className="grid grid-cols-2 gap-1">
                  {(['pdf', 'word'] as const).map(format => (
                    <button key={format} type="button" onClick={() => requestDocumentCopy(format)} className="rounded-md px-2 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50">
                      {format === 'pdf' ? 'PDF' : 'Word'} по настройкам
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocument('pdf', false)}
                    className="rounded-md px-2 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <span>PDF без подписи и печати</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocument('pdf', true)}
                    className="rounded-md px-2 py-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50"
                  >
                    <span>PDF с подписью и печатью</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocument('word', false)}
                    className="rounded-md px-2 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <span>Word без подписи и печати</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadDocument('word', true)}
                    className="rounded-md px-2 py-2 text-left text-sm font-medium text-emerald-700 hover:bg-emerald-50"
                  >
                    <span>Word с подписью и печатью</span>
                  </button>
                  </div>
                </div>
              ) : null}
            </div>
            </div>

            <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => void handleStatusAction(
                'Created',
                'notSigned',
                'Отметить акт неподписанным',
                'Подтвердите перевод акта в статус «Не подписан».',
                'Не подписан',
                'Статус акта обновлен: Не подписан.',
              )}
              disabled={notSignedDisabled || statusOwner.busy}
              className={`inline-flex items-center justify-center gap-2 rounded border bg-white px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                currentWorkflowStatus === 'NotSigned'
                  ? 'border-slate-200 bg-slate-50 text-slate-700'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {statusOwner.kind === 'notSigned' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Не подписан
            </button>

            <button
              type="button"
              onClick={() => void handleStatusAction(
                'Transferred',
                'transferred',
                'Передать акт',
                'Подтвердите перевод акта в статус «Передано».',
                'Передан',
                'Статус акта обновлен: Передано.',
              )}
              disabled={transferredDisabled || statusOwner.busy}
              className={`inline-flex items-center justify-center gap-2 rounded border bg-white px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                act.status === 'Transferred'
                  ? 'border-amber-200 bg-amber-50 text-amber-700'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {statusOwner.kind === 'transferred' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Передан
            </button>

            <button
              type="button"
              onClick={() => void handleStatusAction(
                'Signed',
                'signed',
                'Подписать акт',
                'Подтвердите перевод акта в статус «Подписан клиентом».',
                'Подписан клиентом',
                'Статус акта обновлен: Подписан клиентом.',
              )}
              disabled={signedDisabled || statusOwner.busy}
              className={`inline-flex items-center justify-center gap-2 rounded border bg-white px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                act.status === 'Signed'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {statusOwner.kind === 'signed' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Подписан клиентом
            </button>

            <button
              type="button"
              onClick={() => void handleCancelAct()}
              disabled={cancelDisabled || pageActionLoading === 'cancel'}
              className={`inline-flex items-center justify-center gap-2 rounded border bg-white px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
                act.status === 'Terminated'
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-slate-200 text-slate-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700'
              }`}
            >
              {pageActionLoading === 'cancel' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Аннулировать
            </button>
            </div>

            {canDelete ? (
              <div className="flex flex-wrap gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={pageActionLoading === 'delete'}
                className="inline-flex items-center justify-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {pageActionLoading === 'delete' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Удалить
              </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <StatusChangeModal<ActWorkflowStatus>
        open={statusChangeOpen}
        title="Смена статуса документа"
        subject={statusChangeSubject}
        currentLabel={currentWorkflowStatusLabel}
        currentValue={currentWorkflowStatus}
        value={statusChangeValue}
        options={workflowStatusOptions}
        onChange={(value) => {
          setStatusChangeValue(value);
          if (statusChangeError) {
            setStatusChangeError(null);
          }
        }}
        reason={statusChangeReason}
        reasonRequired={requiresFinancialActionReason}
        onReasonChange={(value) => {
          setStatusChangeReason(value);
          if (statusChangeError) {
            setStatusChangeError(null);
          }
        }}
        consequences={statusChangeConsequences}
        onCancel={closeStatusChange}
        onConfirm={submitStatusChange}
        confirmLabel={`Изменить статус акта на «${statusChangeTargetLabel}»`}
        error={statusChangeError}
        loading={statusChangeSubmitting}
      />
      {imagePrintRequest && canView && canExport && imagePrintRequest.scope === printScope && imagePrintRequest.documentId === act.id ? (
        <DocumentImagePrintDialog key={`${act.id}:${imagePrintRequest.generation}`} owner={imagePrintRequest.owner}
          documentName={`Акт № ${act.number || act.id}`} initialOptions={imagePrintRequest.initialOptions}
          defaultsSource={imagePrintRequest.useDefaults ? { section: 'acts', documentId: act.id } : undefined}
          notice={act.type === 'Expense' ? 'В расходном акте изображения нашей компании не используются.' : undefined}
          confirmLabel={imagePrintRequest.format === 'print' ? 'Печатать' : `Скачать ${imagePrintRequest.format === 'word' ? 'Word' : 'PDF'}`}
          onConfirm={confirmDocumentCopy} onClose={() => setImagePrintRequest(null)} />
      ) : null}
      {messengerDeliveryOpen === delivery.scope && canView && canExport && isAdmin && act.id === actId && act.clientId ? (
        <MessengerDocumentDeliveryModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={act.clientId}
          document={{
            id: act.id,
            originalFileName: `act-${act.number || act.id}.pdf`,
            documentType: 'Акт',
            version: 1,
            sizeBytes: 0,
            sourceType: 'act',
          }}
          preparePdf={() => apiService.downloadActDocument(act.id, 'pdf')}
          onClose={() => setMessengerDeliveryOpen(null)}
        />
      ) : null}
      {electronicSignatureOpen === delivery.scope && canView && canExport && isAdmin && act.id === actId && act.clientId ? (
        <ElectronicSignatureModal
          key={delivery.scope} ownerScope={delivery.scope}
          clientId={act.clientId}
          documentId={act.id}
          documentName={`Акт ${act.number || act.id}`}
          documentType="act"
          preparePdf={(signal) => apiService.downloadActDocument(act.id, 'pdf', { signal })}
          onClose={() => setElectronicSignatureOpen(null)}
        />
      ) : null}
    </div>
  );
}
