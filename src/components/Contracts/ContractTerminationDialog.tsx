import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { ApiHttpFailure, apiService } from '../../services/api';
import type {
  ContractTerminationCheck, ContractTerminationConfirmation, ContractTerminationConfirmationPreview, SavedContractTerminationDraft,
  ContractTerminationInstallmentDecision,
} from '../../types';
import { ContractTerminationEvidencePicker } from './ContractTerminationEvidencePicker';
import { ContractTerminationInvoiceReview } from './ContractTerminationInvoiceReview';
import { ContractTerminationRequestPanel } from './ContractTerminationRequestPanel';
import { ContractTerminationReconciliationPanel } from './ContractTerminationReconciliationPanel';
import { ContractTerminationWorkPanel } from './ContractTerminationWorkPanel';
import { todayYMD, toDateInputValue, toRuDate } from '../../utils/dateUtils';
import { hasOpenTerminationInstallments, installmentSettlementText } from '../../utils/contracts';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';

export type ContractTerminationDraft = {
  date: string;
  terms: string;
  reason: string;
  financialTerms: string;
};

type Props = {
  contractId: number;
  number: string;
  requiresReason: boolean;
  canViewInvoices: boolean;
  canReviewWork: boolean;
  canSendReconciliation: boolean;
  canReadReconciliationSignature: boolean;
  canRecordReconciliationSignature: boolean;
  owner: DocumentDeliveryRead;
  onClose: (hasDraft: boolean, saved?: boolean) => void;
  onWaitingChange: (waiting: boolean) => void;
  onDownloadPackage?: (draft: SavedContractTerminationDraft, signal: AbortSignal) => Promise<void>;
  onSubmit: (draft: ContractTerminationDraft, expectedVersion: string, savedDraft: SavedContractTerminationDraft,
    confirmationDocumentId: number, reconciliationVersionId: string, signatureExceptionId?: string) => Promise<void>;
};

const initialFields = (draft?: SavedContractTerminationDraft | null): ContractTerminationDraft => ({
  date: draft ? toDateInputValue(draft.terminationDate) : todayYMD(),
  terms: draft?.terms ?? '',
  reason: draft?.reason ?? '',
  financialTerms: draft?.financialTerms ?? '',
});

const initialInstallmentDecisions = (draft?: SavedContractTerminationDraft | null) =>
  draft?.installmentDecisionsNeedReview ? [] : draft?.installmentDecisions ?? [];

const isSavedDraft = (draft: SavedContractTerminationDraft): boolean =>
  Boolean(draft && typeof draft.id === 'string' && draft.id && typeof draft.version === 'string' && draft.version
    && draft.step === 'Conditions' && typeof draft.needsReview === 'boolean' && typeof draft.updatedAtUtc === 'string');

const checkInvoices = async (id: number, signal: AbortSignal) => {
  const data = await apiService.getContractTerminationCheck(id, signal);
  if (!data || typeof data.hasUnpaidInvoices !== 'boolean' || typeof data.version !== 'string'
    || !data.version.trim() || data.version.length > 1024) {
    throw new Error('CRM вернула неполные сведения о счетах договора.');
  }
  if (data.draft != null && !isSavedDraft(data.draft)) {
    throw new Error('CRM вернула неполный черновик расторжения.');
  }
  const { unpaidInvoiceCount: count, unpaidInvoiceAmount: amount } = data;
  if (count == null && amount == null) return data;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
    || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0
    || data.hasUnpaidInvoices !== (count > 0) || data.hasUnpaidInvoices !== (amount > 0)) {
    throw new Error('CRM вернула неполные сведения о счетах договора.');
  }
  return data;
};

export function ContractTerminationDialog({
  contractId, number, requiresReason, canViewInvoices, canReviewWork, canSendReconciliation, canReadReconciliationSignature,
  canRecordReconciliationSignature, owner, onClose, onSubmit, onWaitingChange, onDownloadPackage,
}: Props) {
  const { confirm } = useDialog();
  const headingId = useId();
  const finishHelpId = useId();
  const finishHelp = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const financialTermsRef = useRef<HTMLTextAreaElement>(null);
  const submission = useRef<AbortController | null>(null);
  const initialRead = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<ContractTerminationDraft>(() => initialFields());
  const [baseDraft, setBaseDraft] = useState<SavedContractTerminationDraft>();
  const [summary, setSummary] = useState<ContractTerminationCheck | null>(null);
  const [confirmation, setConfirmation] = useState<ContractTerminationConfirmation | null>(null);
  const [editedDecisions, setEditedDecisions] = useState<ContractTerminationInstallmentDecision[]>();
  const installmentDecisions = editedDecisions ?? initialInstallmentDecisions(summary?.draft);
  const installmentDecisionsEdited = editedDecisions !== undefined;
  const [clearConfirmation, setClearConfirmation] = useState(false);
  const [choosingConfirmation, setChoosingConfirmation] = useState(false);
  const [askingConfirmation, setAskingConfirmation] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [reviewChanged, setReviewChanged] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [reviewedAttempt, setReviewedAttempt] = useState(-1);
  const [busy, setBusy] = useState<'save' | 'finish' | 'request' | 'suspension' | 'reversal' | 'package' | null>(null);
  const [workOpen, setWorkOpen] = useState(false);
  const [overpaymentChoice, setOverpaymentChoice] = useState<'refund' | 'balance' | 'offset' | 'split'>('refund');
  const [workPending, setWorkPending] = useState(false);
  const [postedReversal, setPostedReversal] = useState('');
  const [readinessAttempt, setReadinessAttempt] = useState(0);
  const [readiness, setReadiness] = useState<{ key: string; versionId?: string; signatureExceptionId?: string; installmentDebtConfirmed?: boolean; message?: string }>();
  const close = () => { if (!submission.current && owner.isCurrent()) onClose(Boolean(summary?.draft ?? baseDraft)); };
  const trapFocus = useModalFocusTrap(container, true, close, container);

  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void checkInvoices(contractId, controller.signal).then(result => {
      if (!isCurrent()) return;
      if (!initialRead.current) {
        initialRead.current = true;
        setDraft(initialFields(result.draft));
        setBaseDraft(result.draft ?? undefined);
        setConfirmation(result.draft?.confirmation ?? null);
        setEditedDecisions(undefined);
        setLoaded(true);
      }
      setSummary(result);
      setReviewedAttempt(checkAttempt);
    }).catch(error => {
      if (isCurrent()) setCheckError(canViewInvoices
        ? extractDisplayErrorMessage(error, 'Не удалось загрузить условия расторжения.') : 'Не удалось загрузить условия расторжения.');
    });
    return () => controller.abort();
  }, [canViewInvoices, checkAttempt, contractId, owner]);
  useEffect(() => () => submission.current?.abort(), []);

  const missingFields = [
    !draft.date && 'дату',
    !draft.terms.trim() && 'условия расторжения',
    requiresReason && !draft.reason.trim() && 'причину',
    summary?.hasUnpaidInvoices && !draft.financialTerms.trim() && 'финансовые условия',
  ].filter(Boolean);
  const validDraft = missingFields.length === 0;
  const draftChanged = Boolean(summary && (summary.draft?.id !== baseDraft?.id || summary.draft?.version !== baseDraft?.version));
  const savedDateMatches = baseDraft && draft.date === toDateInputValue(baseDraft.terminationDate);
  const savedDraftId = baseDraft?.id;
  const savedDraftVersion = baseDraft?.version;
  const workDisputed = baseDraft?.step === 'WorkDispute';
  const invoicesCurrent = summary !== null && reviewedAttempt === checkAttempt;
  const readinessKey = invoicesCurrent && savedDateMatches && !draftChanged && !workDisputed
    ? JSON.stringify([savedDraftId, savedDraftVersion, draft.date, checkAttempt, readinessAttempt]) : '';
  const currentReadiness = readiness?.key === readinessKey ? readiness : undefined;
  const reconciliationVersionId = currentReadiness?.versionId;
  const signatureExceptionId = currentReadiness?.signatureExceptionId;

  useEffect(() => {
    if (!readinessKey || !savedDraftId || !savedDraftVersion) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationReconciliationReadiness(contractId, savedDraftId, savedDraftVersion, draft.date, controller.signal)
      .then(result => {
        if (!isCurrent()) return;
        setReadiness(result?.versionId ? { key: readinessKey, versionId: result.versionId,
          signatureExceptionId: result.signatureExceptionId ?? undefined,
          installmentDebtConfirmed: result.installmentDebtConfirmed === true }
          : { key: readinessKey, message: 'CRM не подтвердила готовность акта сверки.' });
      }).catch(error => {
        if (!isCurrent()) return;
        const message = error instanceof ApiHttpFailure && error.status === 403
          ? 'Для проверки акта нужен доступ к финансовым документам и делу.'
          : extractDisplayErrorMessage(error, 'Не удалось проверить подписанный акт сверки.');
        setReadiness({ key: readinessKey, message });
      });
    return () => controller.abort();
  }, [contractId, draft.date, owner, readinessKey, savedDraftId, savedDraftVersion]);

  const refreshReadiness = () => setReadinessAttempt(attempt => attempt + 1);
  const delivery = summary?.draft?.confirmationRequest;
  const hasOpenInstallments = summary?.invoices?.some(hasOpenTerminationInstallments) ?? false;
  const hasSuspendedInstallments = summary?.invoices?.some(invoice => invoice.installmentSuspension != null) ?? false;
  const installmentDebtConfirmed = hasOpenInstallments && !hasSuspendedInstallments && !installmentDecisionsEdited
    && currentReadiness?.installmentDebtConfirmed === true;
  const suggestedTerms = installmentDebtConfirmed && canViewInvoices && summary && !draft.financialTerms.trim()
    ? installmentSettlementText(summary) : undefined;
  const needsInstallmentReview = hasOpenInstallments && !hasSuspendedInstallments && !installmentDebtConfirmed;
  const finishSteps = [
    currentReadiness?.message,
    !validDraft && `Укажите ${missingFields.join(', ')}.`,
    !savedDateMatches && 'Нажмите «Сохранить черновик» с выбранной датой и продолжите расторжение.',
    !confirmation && 'Выберите письменное подтверждение клиента или запросите его.',
    workDisputed && 'Разрешите спор по объёму работ.',
    hasSuspendedInstallments && 'Возобновите приостановленные графики рассрочки.',
    installmentDecisionsEdited && 'Сохраните решение по взносам в черновике.',
    needsInstallmentReview && !installmentDecisionsEdited && 'Проверьте, какие взносы останутся к оплате после расторжения.',
    invoicesCurrent && !reconciliationVersionId && !workDisputed && !readinessKey && 'Приложите подписанный акт сверки.',
  ].filter((step): step is string => typeof step === 'string');
  const finishBlocked = finishSteps.length > 0 || !reconciliationVersionId;
  const reversalBasisSaved = Boolean(baseDraft && confirmation && !draftChanged && !choosingConfirmation && !askingConfirmation
    && draft.date === toDateInputValue(baseDraft.terminationDate)
    && confirmation.id === baseDraft.confirmation?.id && confirmation.version === baseDraft.confirmation?.version);
  const packageReady = reversalBasisSaved && reconciliationVersionId && validDraft && !installmentDecisionsEdited
    && draft.terms.trim() === (baseDraft?.terms ?? '') && draft.reason.trim() === (baseDraft?.reason ?? '')
    && draft.financialTerms.trim() === (baseDraft?.financialTerms ?? '');
  const downloadPackage = async () => {
    if (submission.current || workPending || !owner.isCurrent() || !onDownloadPackage || !baseDraft || !packageReady) return;
    const controller = new AbortController();
    submission.current = controller;
    setBusy('package');
    try {
      await onDownloadPackage(baseDraft, controller.signal);
    } finally {
      if (submission.current === controller) submission.current = null;
      if (!controller.signal.aborted && owner.isCurrent()) setBusy(null);
    }
  };
  const editInstallmentDecision = (paymentId: number, action: ContractTerminationInstallmentDecision['action'] | '') => {
    const others = installmentDecisions.filter(item => item.paymentId !== paymentId);
    setEditedDecisions(action ? [...others, { paymentId, action }] : others);
  };

  const submit = async (action: 'save' | 'finish') => {
    if (submission.current || workPending || !owner.isCurrent() || !invoicesCurrent || draftChanged || choosingConfirmation || askingConfirmation) return;
    if (action === 'finish' && (finishBlocked || !confirmation || !baseDraft || !reconciliationVersionId)) return;
    const controller = new AbortController();
    submission.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    const input = {
      date: draft.date, terms: draft.terms.trim(), reason: draft.reason.trim(), financialTerms: draft.financialTerms.trim(),
    };
    setBusy(action);
    setSubmitError('');
    try {
      if (action === 'save') {
        const saved = await apiService.saveContractTerminationDraft(contractId, {
          terminationDate: input.date || null,
          terms: input.terms,
          reason: input.reason,
          financialTerms: input.financialTerms,
          reviewedVersion: summary.version,
          draftId: baseDraft?.id,
          draftVersion: baseDraft?.version,
          confirmationDocumentId: confirmation?.id,
          clearConfirmation,
          ...(installmentDecisionsEdited ? { installmentDecisions } : {}),
        }, controller.signal);
        if (!isCurrent()) return;
        if (!isSavedDraft(saved) || (baseDraft && (saved.id !== baseDraft.id || saved.version === baseDraft.version))) {
          throw new Error('CRM не подтвердила сохранение черновика.');
        }
        onWaitingChange(Boolean(saved.confirmationRequest?.waiting));
        onClose(true, true);
        return;
      }

      if (!await confirm({
        title: 'Оформить расторжение договора?',
        description: `Договор №${number} будет расторгнут с ${toRuDate(input.date)}. Условия сохранятся в карточке договора.`
          + (installmentDebtConfirmed ? ' Подтверждённый долг останется к оплате по согласованным срокам.' : '')
          + (signatureExceptionId ? ' В дело добавится отметка об отсутствии подписи. Переписка уже приложена.' : ''),
        confirmLabel: 'Оформить расторжение',
        cancelLabel: 'Вернуться к условиям',
        variant: 'danger',
      }) || !isCurrent()) return;

      if (confirmation && baseDraft && reconciliationVersionId)
        await onSubmit(input, summary.version, baseDraft, confirmation.id, reconciliationVersionId, signatureExceptionId);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiHttpFailure && error.status === 409) {
        setEditedDecisions(undefined);
        setSummary(null);
        setReviewChanged(true);
        setCheckAttempt(value => value + 1);
        if (action === 'finish') refreshReadiness();
      } else {
        const message = action === 'save' ? 'Не удалось сохранить черновик.' : 'Не удалось оформить расторжение.';
        setSubmitError(canViewInvoices ? extractDisplayErrorMessage(error, message) : message);
      }
    } finally {
      if (submission.current === controller) submission.current = null;
      if (isCurrent()) setBusy(null);
    }
  };

  const changeInstallmentSuspension = async (paymentId: number, suspensionId?: string) => {
    if (submission.current || !owner.isCurrent() || !summary) return;
    if (!suspensionId && (installmentDecisionsEdited || draftChanged || !baseDraft || !summary.canEditInstallmentDecisions)) return;
    const controller = new AbortController();
    submission.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    setBusy('suspension');
    setSubmitError('');
    try {
      const response = await apiService.changeContractTerminationInstallmentSuspension(contractId, paymentId, {
        suspended: !suspensionId, suspensionId, draftId: baseDraft?.id, draftVersion: baseDraft?.version, reviewedVersion: summary.version,
      }, controller.signal);
      if (!isCurrent()) return;
      setSummary(previous => previous ? {
        ...previous,
        invoices: previous.invoices?.map(invoice => invoice.paymentId === paymentId
          ? { ...invoice, installmentSuspension: response.suspension } : invoice),
      } : previous);
      if (response.draftVersion && baseDraft) {
        setBaseDraft({ ...baseDraft, version: response.draftVersion });
        setEditedDecisions(previous => previous?.filter(item => item.paymentId !== paymentId || item.action !== 'Suspend'));
      }
    } catch (error) {
      if (isCurrent()) setSubmitError(extractDisplayErrorMessage(error, 'Не удалось подтвердить изменение графика.'));
    } finally {
      if (submission.current === controller) submission.current = null;
      if (isCurrent()) {
        setCheckAttempt(value => value + 1);
        setBusy(null);
      }
    }
  };

  const postReversal = async (paymentId: number, version: string) => {
    if (submission.current || !owner.isCurrent() || !reversalBasisSaved) return;
    const controller = new AbortController();
    submission.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    let submitted = false;
    setBusy('reversal');
    setSubmitError('');
    setPostedReversal('');
    try {
      if (!await confirm({
        title: 'Провести сторно по счёту?',
        description: 'CRM спишет неоплаченный остаток и сохранит все поступившие оплаты. Операция попадёт в историю счёта.',
        confirmLabel: 'Провести сторно',
        cancelLabel: 'Вернуться к расчёту',
        variant: 'danger',
      }) || !isCurrent()) return;
      submitted = true;
      const posted = await apiService.postContractTerminationReversal(contractId, paymentId, version, controller.signal);
      if (isCurrent()) setPostedReversal(`Сторно проведено на ${formatCurrencySmart(Math.abs(posted.adjustment)).full}.`);
    } catch (error) {
      if (isCurrent()) setSubmitError(extractDisplayErrorMessage(error, 'Проведение сторно не подтверждено. CRM заново проверит состояние счёта.'));
    } finally {
      if (submission.current === controller) submission.current = null;
      if (isCurrent()) {
        if (submitted) {
          setSummary(null);
          setReviewChanged(true);
          setCheckAttempt(value => value + 1);
        }
        setBusy(null);
      }
    }
  };

  const sendConfirmationRequest = async (preview: ContractTerminationConfirmationPreview) => {
    if (submission.current || !owner.isCurrent() || !summary || draftChanged || confirmation || installmentDecisionsEdited
      || !draft.date || !draft.terms.trim() || delivery?.waiting) return;
    const controller = new AbortController();
    submission.current = controller;
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    setBusy('request');
    setSubmitError('');
    try {
      const response = await apiService.requestContractTerminationConfirmation(contractId, {
        caseId: preview.caseId,
        draftId: baseDraft?.id,
        draftVersion: baseDraft?.version,
        terminationDate: draft.date,
        previewVersion: preview.version,
        reviewedVersion: summary.version,
        terms: draft.terms.trim(),
        reason: draft.reason.trim(),
        financialTerms: draft.financialTerms.trim(),
      }, controller.signal);
      if (!isCurrent()) return;
      onWaitingChange(response.waiting);
      initialRead.current = false;
      setAskingConfirmation(false);
      setSummary(null);
      setCheckAttempt(value => value + 1);
    } catch (error) {
      if (isCurrent()) setSubmitError(extractDisplayErrorMessage(error, 'Не удалось отправить запрос подтверждения.'));
    } finally {
      if (submission.current === controller) submission.current = null;
      if (isCurrent()) setBusy(null);
    }
  };

  const finish = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit('finish');
  };

  const shownAmount = canViewInvoices ? summary?.unpaidInvoiceAmount : null;
  const inputClass = 'rounded-lg border border-slate-300 px-3 py-2 text-slate-900';
  return createPortal(
    <div className="fixed inset-0 z-[2300] grid place-items-center bg-slate-950/50 p-3">
      <div ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={headingId}
        onKeyDown={trapFocus} className="max-h-full w-full min-w-0 max-w-5xl overflow-auto rounded-xl bg-white p-3 shadow-xl lg:p-4">
        <h2 id={headingId} className="text-lg font-semibold">Расторжение договора № {number}</h2>
        <form onSubmit={finish} className="mt-3 space-y-3">
          {summary && !draftChanged ? (
            <div ref={finishHelp} id={finishHelpId} tabIndex={-1} className="flex scroll-mt-4 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg text-sm focus-visible:ring-2 focus-visible:ring-blue-500">
              {finishSteps.length > 0 && (
                <div className="w-full rounded-lg bg-amber-50 px-3 py-2 text-amber-900" role="status">
                  <strong>Что осталось для расторжения</strong>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {finishSteps.map(step => <li key={step}>{step}</li>)}
                  </ul>
                </div>
              )}
              {readinessKey && !currentReadiness?.message && <p role="status" className={reconciliationVersionId ? 'text-emerald-700' : 'text-slate-700'}>
                {signatureExceptionId ? 'Руководитель разрешил закрытие по переписке.'
                  : reconciliationVersionId ? 'Подписанный акт соответствует текущему расчёту.'
                    : 'Проверяем акт сверки…'}
              </p>}
              {readinessKey && currentReadiness ? (
                <button type="button" className="font-medium text-blue-700 underline"
                  disabled={busy !== null} onClick={refreshReadiness}>Проверить акт заново</button>
              ) : null}
            </div>
          ) : null}
          <fieldset disabled={busy !== null || !loaded} className="min-w-0 space-y-3">
            {baseDraft && !draftChanged ? <p className="text-sm text-slate-600">Продолжение сохранённого черновика.</p> : null}
            <label className="grid gap-1 text-sm">Дата расторжения
              <input type="date" required value={draft.date}
                onChange={event => setDraft({ ...draft, date: event.target.value })} className={inputClass} />
            </label>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="grid gap-1 text-sm">Условия расторжения
                <textarea required maxLength={2000} rows={2} value={draft.terms}
                  onChange={event => setDraft({ ...draft, terms: event.target.value })} className={inputClass} />
              </label>
              <label className="grid gap-1 text-sm">{requiresReason ? 'Причина расторжения' : 'Причина расторжения (необязательно)'}
                <textarea required={requiresReason} maxLength={1000} rows={2} value={draft.reason}
                  onChange={event => setDraft({ ...draft, reason: event.target.value })} className={inputClass} />
              </label>
            </div>
            {summary ? (
              <p className={`rounded-lg p-3 text-sm ${summary.hasUnpaidInvoices ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
                {!summary.hasUnpaidInvoices ? 'По договору нет счетов с неоплаченным остатком.'
                  : shownAmount != null ? `Счетов с неоплаченным остатком: ${summary.unpaidInvoiceCount}. Остаток: ${formatCurrencySmart(shownAmount).full}.`
                    : 'По договору есть неоплаченные счета. Заполните финансовые условия.'}
              </p>
            ) : !checkError ? <p role="status" className="text-sm text-slate-600">Загружаем условия и проверяем счета договора…</p> : null}
            {canViewInvoices && summary?.invoices?.length ? (
              <ContractTerminationInvoiceReview invoices={summary.invoices} decisions={installmentDecisions}
                settlementReview={{ contractId, reviewedVersion: summary.version, owner, onRefresh: () => {
                  setReviewChanged(true);
                  setCheckAttempt(value => value + 1);
                } }}
                onDecisionChange={summary.canEditInstallmentDecisions && !draftChanged ? editInstallmentDecision : undefined}
                onSuspend={summary.canEditInstallmentDecisions && baseDraft && !draftChanged && !installmentDecisionsEdited
                  ? paymentId => void changeInstallmentSuspension(paymentId) : undefined}
                onPostReversal={reversalBasisSaved ? (paymentId, version) => void postReversal(paymentId, version) : undefined}
                onResume={(paymentId, suspensionId) => void changeInstallmentSuspension(paymentId, suspensionId)} />
            ) : null}
            {summary?.draft?.installmentDecisionsNeedReview ? (
              <p role="status" className="text-sm text-amber-800">График изменился. Выберите действия по взносам заново.</p>
            ) : null}
            {installmentDebtConfirmed ? (
              <p role="status" className="text-sm text-emerald-800">График подтверждён. После расторжения долг останется к оплате в согласованные сроки.</p>
            ) : needsInstallmentReview ? (
              <p className="text-sm text-slate-600">
                {installmentDecisionsEdited
                  ? 'Сохраните выбор по взносам в черновике перед выверкой долга.'
                  : 'Выбор в черновике сам по себе не меняет график.'}
                {canReviewWork
                  ? ' Если клиент остаётся должен, откройте расчёт фактически оказанных услуг и подтвердите решение в разделе «Выверка задолженности».'
                  : ' Для выверки задолженности обратитесь к сотруднику с доступом к расчёту работ.'}
                {' '}Если долга нет, проверьте оставшиеся взносы в разделе «Счета».
              </p>
            ) : null}
            {canReviewWork ? <div className="space-y-2">
              {workDisputed && !workOpen ? <p role="status" className="text-sm text-amber-800">Расторжение приостановлено из-за спора по объёму работ.</p> : null}
              <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50"
                disabled={!savedDateMatches || draftChanged || busy !== null || workPending}
                aria-expanded={workOpen} onClick={() => setWorkOpen(value => !value)}>
                {workOpen ? 'Скрыть расчёт работ' : 'Рассчитать фактически оказанные услуги'}
              </button>
              {!savedDateMatches ? <p className="text-sm text-slate-600">Для расчёта работ сохраните черновик с датой расторжения.</p> : null}
              {workOpen && baseDraft && savedDateMatches && !draftChanged ? (
                <ContractTerminationWorkPanel key={baseDraft.version} contractId={contractId} draftId={baseDraft.id}
                  draftVersion={baseDraft.version} settlementRevision={readinessAttempt} owner={owner} disabled={busy !== null}
                  debtLocked={installmentDecisionsEdited || !invoicesCurrent}
                  overpaymentChoice={overpaymentChoice} onOverpaymentChoice={setOverpaymentChoice}
                  onWorkingChanged={setWorkPending}
                  onConfirmed={(version, step) => {
                    setBaseDraft(previous => previous ? { ...previous, version, step: step ?? previous.step } : previous);
                    setSummary(null);
                    setCheckAttempt(value => value + 1);
                  }} />
              ) : null}
            </div> : null}
            {canViewInvoices && summary && !draftChanged && draft.date && !workDisputed ? (
              <ContractTerminationReconciliationPanel key={`${contractId}:${draft.date}:${summary.version}`}
                contractId={contractId} date={draft.date} savedDraft={baseDraft} canSend={canSendReconciliation}
                canReadSignature={canReadReconciliationSignature} canRecordSignature={canRecordReconciliationSignature}
                onReadinessChanged={refreshReadiness} owner={owner} />
            ) : null}
            {!draftChanged && (reviewChanged || baseDraft?.needsReview)
              ? <p role="alert" className="text-sm text-amber-800">Сверьте обновлённые сведения по договору и подтвердите расторжение.</p> : null}
            <label className="grid gap-1 text-sm">{summary?.hasUnpaidInvoices ? 'Финансовые условия' : 'Финансовые условия (необязательно)'}
              <textarea ref={financialTermsRef} required={summary?.hasUnpaidInvoices} maxLength={2000} rows={installmentDebtConfirmed ? 4 : 2} value={draft.financialTerms}
                onChange={event => setDraft({ ...draft, financialTerms: event.target.value })} className={inputClass} />
            </label>
            {installmentDebtConfirmed && canViewInvoices ? (
              <div className="space-y-1 text-sm">
                {suggestedTerms ? <button type="button" className="font-medium text-blue-700 underline"
                  onClick={() => {
                    setDraft({ ...draft, financialTerms: suggestedTerms });
                    financialTermsRef.current?.focus();
                  }}>
                  Вставить сумму долга и сроки из графика
                </button> : null}
                <p className="text-slate-600">В соглашение войдёт текст финансовых условий. Сверьте сумму долга и сроки с графиком.</p>
              </div>
            ) : null}
            <div className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
              <p className="font-medium">Письменное подтверждение клиента</p>
              {delivery ? (
                <div className="rounded bg-slate-50 p-2" role="status">
                  {delivery.waiting ? <p className="font-medium">Ожидаем письменного подтверждения</p> : null}
                  <p>{delivery.deliveryState === 'Sent' ? 'Запрос принят почтовым сервером.'
                    : delivery.deliveryState === 'Unavailable' ? 'Отправка почты недоступна. Черновик сохранён.'
                      : 'Результат отправки письма пока не подтверждён.'}</p>
                  {delivery.waiting ? (
                    <p>Срок ответа {toRuDate(delivery.replyDueAtUtc)}{delivery.taskId ? `. Задача №${delivery.taskId}` : ''}.</p>
                  ) : null}
                </div>
              ) : null}
              {confirmation ? (
                <p>{confirmation.fileName}, версия {confirmation.version}. Дело «{confirmation.caseTitle}».</p>
              ) : <p className="text-slate-600">Для оформления приложите письмо клиента или подписанное соглашение.</p>}
              {baseDraft?.hasConfirmation && !confirmation && !clearConfirmation
                ? <p className="text-amber-800">К сохранённому документу сейчас нет доступа. Для оформления выберите доступный документ.</p> : null}
              {askingConfirmation ? (
                <ContractTerminationRequestPanel contractId={contractId} date={draft.date} owner={owner}
                  busy={busy === 'request'} onSend={preview => void sendConfirmationRequest(preview)}
                  onClose={() => { setAskingConfirmation(false); setSubmitError(''); }} />
              ) : choosingConfirmation ? (
                <ContractTerminationEvidencePicker contractId={contractId} owner={owner}
                  onSelect={file => { setConfirmation(file); setClearConfirmation(false); setChoosingConfirmation(false); }}
                  onClose={() => setChoosingConfirmation(false)} />
              ) : (
                <div className="flex flex-wrap gap-3">
                  <button type="button" className="font-medium text-blue-700 underline" onClick={() => setChoosingConfirmation(true)}>
                    {confirmation ? 'Выбрать другой документ' : 'Выбрать или загрузить документ'}
                  </button>
                  {!confirmation && !delivery?.waiting ? (
                    <button type="button" disabled={!draft.date || !draft.terms.trim() || draftChanged || !summary || installmentDecisionsEdited}
                      className="font-medium text-blue-700 underline disabled:opacity-50"
                      onClick={() => setAskingConfirmation(true)}>Запросить подтверждение</button>
                  ) : null}
                  {confirmation ? <button type="button" className="font-medium text-slate-700 underline"
                    onClick={() => { setConfirmation(null); setClearConfirmation(true); }}>Открепить документ</button> : null}
                </div>
              )}
              {choosingConfirmation ? (
                <p role="status" className="text-slate-700">Чтобы сохранить черновик, приложите документ или нажмите «Закрыть выбор».</p>
              ) : installmentDecisionsEdited && !confirmation && !delivery?.waiting ? (
                <p className="text-slate-600">Сохраните выбор по взносам, чтобы отправить запрос клиенту.</p>
              ) : null}
            </div>
            <p className="text-sm text-slate-600">Финансовые условия сохраняются в договоре. Оплаты и остатки по счетам оформляются отдельно.</p>
          </fieldset>
          {postedReversal ? <p role="status" className="text-sm text-emerald-800">{postedReversal}</p> : null}
          {checkError ? (
            <div className="space-y-1 text-sm">
              <p role="alert" className="text-red-700">{checkError}</p>
              <button type="button" className="font-medium text-blue-700 underline" onClick={() => {
                setCheckError('');
                setCheckAttempt(value => value + 1);
              }}>Загрузить ещё раз</button>
            </div>
          ) : null}
          {draftChanged ? (
            <div className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <p role="alert">Сохранённый черновик обновился. При его загрузке текущие поля будут заменены.</p>
              <button type="button" className="font-medium underline" onClick={() => {
                setBaseDraft(summary?.draft ?? undefined);
                setDraft(initialFields(summary?.draft));
                setConfirmation(summary?.draft?.confirmation ?? null);
                setEditedDecisions(undefined);
                setClearConfirmation(false);
                setChoosingConfirmation(false);
                setAskingConfirmation(false);
              }}>{summary?.draft ? 'Загрузить сохранённый черновик' : 'Загрузить актуальные условия'}</button>
            </div>
          ) : null}
          {submitError ? <p role="alert" className="text-sm text-red-700">{submitError}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            {onDownloadPackage && baseDraft ? (
              <button type="button" disabled={busy !== null || workPending || !packageReady} onClick={() => void downloadPackage()}
                title={packageReady ? undefined : 'Сохраните условия, приложите подтверждение и проверьте акт сверки'}
                className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">
                {busy === 'package' ? 'Готовим комплект…' : 'Скачать комплект'}
              </button>
            ) : null}
            <button type="button" disabled={busy !== null} onClick={close}
              className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">Закрыть</button>
            <button type="button" disabled={busy !== null || workPending || !invoicesCurrent || draftChanged || choosingConfirmation || askingConfirmation} onClick={() => void submit('save')}
              className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">
              {busy === 'save' ? 'Сохраняем черновик…' : 'Сохранить черновик'}
            </button>
            {summary && !draftChanged && finishSteps.length > 0 && (
              <button type="button" className="rounded-lg px-3 py-2 text-sm font-medium text-blue-700 underline"
                aria-controls={finishHelpId} onClick={() => finishHelp.current?.focus()}>Что осталось сделать</button>
            )}
            <button type="submit" aria-describedby={summary && !draftChanged ? finishHelpId : undefined}
              disabled={busy !== null || workPending || !summary || draftChanged || choosingConfirmation || askingConfirmation || finishBlocked}
              className="rounded-lg bg-orange-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {busy === 'finish' ? 'Проверяем расторжение…' : 'Оформить расторжение'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
