import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { ApiHttpFailure, apiService } from '../../services/api';
import type {
  ClientReconciliationEmailDelivery, ClientReconciliationEmailPreview, ContractTerminationConfirmation, ContractTerminationDisputeProtocolInput,
  ContractTerminationReconciliation, ContractTerminationReconciliationDisputeFiles,
  ContractTerminationReconciliationRejection, ContractTerminationReconciliationVersion,
  SavedContractTerminationDraft,
} from '../../types';
import { createClientRequestId } from '../../utils/clientRequestId';
import { toDateInputValue, toRuDate } from '../../utils/dateUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatDateTimeWithSecondsInTimeZone } from '../../utils/timeZoneDate';
import { SignedReconciliationEvidenceEditor } from '../Clients/ReconciliationSignatureEditor';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ContractTerminationAcceptancePanel } from './ContractTerminationAcceptancePanel';
import { ContractTerminationDisputeProtocolEditor } from './ContractTerminationDisputeProtocolEditor';
import { ContractTerminationSignatureExceptionPanel } from './ContractTerminationSignatureExceptionPanel';
import { parseDisputedAmount } from './terminationDisputedAmount';
import { ReconciliationRows } from './ContractTerminationReconciliationRows';

type Props = {
  contractId: number;
  date: string;
  savedDraft?: SavedContractTerminationDraft;
  canSend: boolean;
  canReadSignature: boolean;
  canRecordSignature: boolean;
  onReadinessChanged: () => void;
  owner: DocumentDeliveryRead;
};
const money = (amount: number) => formatCurrencySmart(amount).full;
const emailStatus: Record<ClientReconciliationEmailDelivery['state'], string> = {
  Sending: 'Отправка началась',
  Sent: 'Письмо принято почтовым сервером',
  Unavailable: 'Отправка не состоялась',
  Uncertain: 'Результат отправки не подтверждён',
};

export function ContractTerminationReconciliationPanel({
  contractId, date, savedDraft, canSend, canReadSignature, canRecordSignature, onReadinessChanged, owner,
}: Props) {
  const request = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<ContractTerminationReconciliation | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'calculate' | 'save' | 'download' | 'previewEmail' | 'sendEmail' | 'objection' | 'readVersion' | null>(null);
  const [versionReview, setVersionReview] = useState<{
    draftId: string; versionId: string; snapshot: ContractTerminationReconciliation;
  } | null>(null);
  const [emailPreview, setEmailPreview] = useState<(ClientReconciliationEmailPreview & { versionId: string; draftVersion: string }) | null>(null);
  const [archive, setArchive] = useState<{ items: ContractTerminationReconciliationVersion[]; hasMore: boolean }>();
  const [archiveError, setArchiveError] = useState('');
  const [loadingPage, setLoadingPage] = useState(false);
  const [page, setPage] = useState(1);
  const [archiveAttempt, setArchiveAttempt] = useState(0);
  const [signatureVersionId, setSignatureVersionId] = useState<string | null>(null);
  const [signatureExceptionVersionId, setSignatureExceptionVersionId] = useState<string | null>(null);
  const [acceptanceVersionId, setAcceptanceVersionId] = useState<string | null>(null);
  const [protocolVersionId, setProtocolVersionId] = useState<string | null>(null);
  const [disputeFiles, setDisputeFiles] = useState<{
    draftId: string; versionId: string; files: ContractTerminationReconciliationDisputeFiles;
  } | null>(null);
  const [objectionEditor, setObjectionEditor] = useState<
    ({ versionId: string; draftVersion: string } & ({ details: string; amount: string } | { confirm: boolean } | { reason: string })) | null
  >(null);
  const [rejectionLetter, setRejectionLetter] = useState<{
    draftId: string; versionId: string; letter: ContractTerminationReconciliationRejection;
  } | null>(null);
  const draftId = savedDraft?.id;
  const canSave = savedDraft && toDateInputValue(savedDraft.terminationDate) === date;
  const evidenceVersionId = signatureVersionId ?? protocolVersionId;
  const readSignatureCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    draftId && evidenceVersionId
      ? apiService.getContractTerminationReconciliationSignatureCases(contractId, draftId, evidenceVersionId, search, page, signal)
      : Promise.resolve({ items: [], hasMore: false }),
  [contractId, draftId, evidenceVersionId]);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!draftId) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationReconciliationVersions(contractId, draftId, page, controller.signal).then(result => {
      if (isCurrent()) { setArchive(result); setArchiveError(''); }
    }).catch(failure => {
      if (isCurrent()) setArchiveError(extractDisplayErrorMessage(failure, 'Не удалось загрузить сохранённые акты.'));
    }).finally(() => {
      if (isCurrent()) setLoadingPage(false);
    });
    return () => controller.abort();
  }, [archiveAttempt, contractId, draftId, owner, page]);

  const run = async (action: NonNullable<typeof busy>, fallback: string,
    perform: (signal: AbortSignal, isCurrent: () => boolean) => Promise<void>) => {
    if (request.current || !owner.isCurrent()) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setNotice('');
    setBusy(action);
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    try {
      await perform(controller.signal, isCurrent);
    } catch (failure) {
      if (!isCurrent()) return;
      if (action === 'save' && failure instanceof ApiHttpFailure && failure.status === 409) {
        setPreview(null);
        setReviewed(false);
      }
      setError(action !== 'objection' && failure instanceof ApiHttpFailure && failure.status === 403
        ? 'Для акта нужен полный доступ к счетам, актам и платежам этой компании.' : extractDisplayErrorMessage(failure, fallback));
    } finally {
      request.current = null;
      if (isCurrent()) setBusy(null);
    }
  };

  const calculate = () => run('calculate', 'Не удалось рассчитать акт сверки.', async (signal, isCurrent) => {
    setPreview(null);
    setReviewed(false);
    const result = await apiService.getContractTerminationReconciliation(contractId, date, signal);
    if (isCurrent()) setPreview(result);
  });

  const save = () => {
    if (!canSave || !savedDraft || !preview?.reviewVersion || !reviewed) return;
    const reviewVersion = preview.reviewVersion;
    return run('save', 'Не удалось сохранить PDF акта сверки.', async (signal, isCurrent) => {
      await apiService.saveContractTerminationReconciliationVersion(contractId, {
        draftId: savedDraft.id, draftVersion: savedDraft.version, date, reviewVersion,
      }, signal);
      if (isCurrent()) {
        setReviewed(false);
        setNotice('Версия акта сохранена. PDF доступен в списке версий.');
        onReadinessChanged();
        setPage(1);
        setArchiveAttempt(value => value + 1);
      }
    });
  };

  const download = (versionId: string) => {
    if (!draftId) return;
    return run('download', 'Не удалось скачать PDF акта сверки.', async (signal, isCurrent) => {
      const file = await apiService.downloadContractTerminationReconciliationVersion(contractId, draftId, versionId, signal);
      if (isCurrent()) downloadBlob(file, `Акт-сверки-при-расторжении-${versionId.replaceAll('-', '')}.pdf`);
    });
  };

  const reviewVersion = (versionId: string) => {
    if (!draftId) return;
    if (versionReview?.draftId === draftId && versionReview?.versionId === versionId) {
      setVersionReview(null);
      return;
    }
    return run('readVersion', 'Не удалось открыть строки сохранённого акта.', async (signal, isCurrent) => {
      setVersionReview(null);
      const snapshot = await apiService.getContractTerminationReconciliationVersionSnapshot(contractId, draftId, versionId, signal);
      if (isCurrent()) setVersionReview({ draftId, versionId, snapshot });
    });
  };

  const downloadSigned = (versionId: string) => {
    if (!draftId || !canReadSignature) return;
    return run('download', 'Не удалось открыть подписанный экземпляр.', async (signal, isCurrent) => {
      const proof = await apiService.getContractTerminationReconciliationSignature(contractId, draftId, versionId, signal);
      if (!isCurrent()) return;
      const file = await apiService.downloadCaseDocument(proof.caseId, proof.id, { signal });
      if (isCurrent()) downloadBlob(file.blob, file.fileName || proof.fileName);
    });
  };

  const previewEmail = (versionId: string) => {
    if (!canSend || !canSave || !savedDraft) return;
    setAcceptanceVersionId(null);
    setSignatureVersionId(null);
    setProtocolVersionId(null);
    setObjectionEditor(null);
    return run('previewEmail', 'Не удалось проверить адрес контрагента.', async (signal, isCurrent) => {
      setEmailPreview(null);
      const result = await apiService.getContractTerminationReconciliationEmailPreview(contractId, savedDraft.id, versionId, signal);
      if (isCurrent()) setEmailPreview({ ...result, versionId, draftVersion: savedDraft.version });
    });
  };

  const sendEmail = () => {
    if (!canSend || !canSave || !savedDraft || !emailPreview || emailPreview.draftVersion !== savedDraft.version) return;
    const { versionId, draftVersion, recipient, previousAttemptId } = emailPreview;
    return run('sendEmail', 'Не удалось проверить результат отправки.', async (signal, isCurrent) => {
      setEmailPreview(null);
      try {
        const delivery = await apiService.sendContractTerminationReconciliationEmail(contractId, versionId, {
          draftId: savedDraft.id, draftVersion, recipient, previousAttemptId, attemptId: createClientRequestId(),
        }, signal);
        if (isCurrent()) {
          setArchive(previous => previous && {
            ...previous, items: previous.items.map(item => item.id === versionId ? { ...item, emailDelivery: delivery } : item),
          });
        }
      } catch (failure) {
        if (isCurrent()) setArchiveAttempt(value => value + 1);
        throw failure;
      }
    });
  };

  const submitObjection = () => {
    if (!canRecordSignature || !canSave || !savedDraft || !objectionEditor || objectionEditor.draftVersion !== savedDraft.version) return;
    const editor = objectionEditor;
    const input = { draftId: savedDraft.id, draftVersion: savedDraft.version };
    if ('reason' in editor) {
      const reason = editor.reason.trim();
      if (!reason) return;
      return run('objection', 'Не удалось сохранить письменное обоснование.', async (signal, isCurrent) => {
        const letter = await apiService.rejectContractTerminationReconciliationObjection(contractId, editor.versionId, { ...input, reason }, signal);
        if (!isCurrent()) return;
        setArchive(previous => previous && {
          ...previous, items: previous.items.map(item => item.id === editor.versionId && item.objection
            ? { ...item, objection: { ...item.objection, rejectedAtUtc: letter.recordedAtUtc } } : item),
        });
        setRejectionLetter({ draftId: input.draftId, versionId: editor.versionId, letter });
        setObjectionEditor(null);
      });
    }
    const resolving = 'confirm' in editor;
    const disputedAmount = 'amount' in editor ? parseDisputedAmount(editor.amount) : undefined;
    if (Number.isNaN(disputedAmount)) return;
    if (resolving ? !editor.confirm : !editor.details.trim()) return;
    return run('objection', 'Не удалось сохранить ответ клиента по акту сверки.', async (signal, isCurrent) => {
      const objection = resolving
        ? await apiService.resolveContractTerminationReconciliationObjection(contractId, editor.versionId, input, signal)
        : await apiService.recordContractTerminationReconciliationObjection(contractId, editor.versionId, {
          ...input, details: editor.details.trim(), ...(disputedAmount !== undefined ? { disputedAmount } : {}),
        }, signal);
      if (!isCurrent()) return;
      setArchive(previous => previous && {
        ...previous, items: previous.items.map(item => item.id === editor.versionId ? { ...item, objection } : item),
      });
      setObjectionEditor(null);
      onReadinessChanged();
    });
  };

  const openRejectionLetter = (versionId: string) => {
    if (!draftId) return;
    if (rejectionLetter?.draftId === draftId && rejectionLetter.versionId === versionId) {
      setRejectionLetter(null);
      return;
    }
    return run('readVersion', 'Не удалось открыть письмо по акту сверки.', async (signal, isCurrent) => {
      setRejectionLetter(null);
      const letter = await apiService.getContractTerminationReconciliationRejection(contractId, draftId, versionId, signal);
      if (isCurrent()) setRejectionLetter({ draftId, versionId, letter });
    });
  };

  const escalateObjection = (versionId: string) => {
    if (!canRecordSignature || !canSave || !savedDraft) return;
    const input = { draftId: savedDraft.id, draftVersion: savedDraft.version };
    return run('objection', 'Не удалось передать разногласия руководителю.', async (signal, isCurrent) => {
      const objection = await apiService.escalateContractTerminationReconciliationObjection(contractId, versionId, input, signal);
      if (!isCurrent()) return;
      setArchive(previous => previous && {
        ...previous, items: previous.items.map(item => item.id === versionId ? { ...item, objection } : item),
      });
      setObjectionEditor(null);
    });
  };

  const saveDisputeProtocol = (versionId: string, input: ContractTerminationDisputeProtocolInput) => {
    if (!canRecordSignature || !canSave || !savedDraft) return;
    return run('objection', 'Не удалось сохранить акт и протокол разногласий.', async (signal, isCurrent) => {
      const objection = await apiService.recordContractTerminationReconciliationDisputeProtocol(contractId, versionId,
        { ...input, draftId: savedDraft.id, draftVersion: savedDraft.version }, signal);
      if (!isCurrent()) return;
      setArchive(previous => previous && {
        ...previous, items: previous.items.map(item => item.id === versionId ? { ...item, objection } : item),
      });
      setProtocolVersionId(null);
      if (!objection.escalatedAtUtc) setNotice('Акт и протокол сохранены. Руководитель с доступом к договору пока не найден.');
      onReadinessChanged();
    });
  };

  const openDisputeFiles = (versionId: string) => {
    if (!draftId || !canReadSignature) return;
    if (disputeFiles?.draftId === draftId && disputeFiles.versionId === versionId) {
      setDisputeFiles(null);
      return;
    }
    return run('readVersion', 'Не удалось открыть файлы разногласий.', async (signal, isCurrent) => {
      setDisputeFiles(null);
      const files = await apiService.getContractTerminationReconciliationDisputeProtocol(contractId, draftId, versionId, signal);
      if (isCurrent()) setDisputeFiles({ draftId, versionId, files });
    });
  };

  const downloadDisputeFile = (proof: ContractTerminationConfirmation) =>
    run('download', 'Не удалось скачать файл по разногласиям.', async (signal, isCurrent) => {
      const file = await apiService.downloadCaseDocument(proof.caseId, proof.id, { signal });
      if (isCurrent()) downloadBlob(file.blob, file.fileName || proof.fileName);
    });

  const movePage = (direction: number) => {
    setSignatureVersionId(null);
    setAcceptanceVersionId(null);
    setProtocolVersionId(null);
    setDisputeFiles(null);
    setEmailPreview(null);
    setObjectionEditor(null);
    setRejectionLetter(null);
    setLoadingPage(true);
    setPage(value => value + direction);
  };

  const amounts = preview ? [
    ['Сальдо на начало периода', preview.openingBalance],
    ['Начислено', preview.charged],
    ['Изменение начислений', preview.adjustments],
    ['Оплачено и зачтено', preview.paid],
    ['Возвращено или перенесено на баланс', preview.returnedOrCredited],
  ] as const : [];

  return (
    <section className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm" aria-label="Предварительный акт сверки">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Предварительный акт сверки</h3>
        <button type="button" disabled={busy !== null} className="font-medium text-blue-700 underline disabled:opacity-50"
          onClick={() => void calculate()}>
          {busy === 'calculate' ? 'Рассчитываем…' : preview ? 'Пересчитать акт сверки' : 'Рассчитать акт сверки'}
        </button>
      </div>
      {error ? <p role="alert" className="text-red-700">{error}</p> : null}
      {notice ? <p role="status" className="text-emerald-700">{notice}</p> : null}
      {busy === 'sendEmail' ? <p role="status" className="text-slate-700">Отправляем акт сверки…</p> : null}
      {busy === 'readVersion' ? <p role="status" className="text-slate-700">Загружаем строки сохранённого акта…</p> : null}
      {preview ? (
        <>
          <p>{preview.companyName} и {preview.counterpartyName}</p>
          <p className="text-slate-600">Период с {toRuDate(preview.from)} по {toRuDate(preview.through)}</p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            {amounts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-slate-600">{label}</dt>
                <dd className="text-right tabular-nums">{money(value)}</dd>
              </div>
            ))}
            <dt className="font-semibold">
              {preview.balance > 0 ? 'Задолженность клиента' : preview.balance < 0 ? 'Переплата клиента' : 'Конечное сальдо'}
            </dt>
            <dd className="text-right font-semibold tabular-nums">{money(Math.abs(preview.balance))}</dd>
          </dl>
          <ReconciliationRows rows={preview.rows} />
          {canSave && preview.reviewVersion ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                <SystemCheckbox checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
                Проверил суммы и операции за выбранный период
              </label>
              <button type="button" disabled={!reviewed || busy !== null} onClick={() => void save()}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium disabled:opacity-50">
                {busy === 'save' ? 'Сохраняем PDF…' : 'Сохранить PDF акта'}
              </button>
            </div>
          ) : !canSave ? <p className="text-slate-600">Сохраните черновик с выбранной датой, чтобы записать версию акта.</p> : null}
        </>
      ) : null}
      {archive && (archive.items.length > 0 || page > 1) ? (
        <div className="space-y-1 border-t border-slate-100 pt-2">
          <h4 className="font-medium">Сохранённые версии</h4>
          <ul className="divide-y divide-slate-100">
            {archive.items.map(version => {
              const editor = objectionEditor?.versionId === version.id && objectionEditor.draftVersion === savedDraft?.version
                ? objectionEditor : null;
              const objectionOpen = version.objection && !version.objection.resolvedAtUtc;
              const savedSnapshot = versionReview?.draftId === draftId && versionReview?.versionId === version.id
                ? versionReview.snapshot : undefined;
              const letter = rejectionLetter?.draftId === draftId && rejectionLetter?.versionId === version.id
                ? rejectionLetter.letter : undefined;
              const files = disputeFiles?.draftId === draftId && disputeFiles?.versionId === version.id
                ? disputeFiles.files : undefined;
              const awaitsReply = version.emailDelivery?.state === 'Sent' && !version.signatureRecordedAtUtc && !version.objection;
              const followUp = version.signatureFollowUp;
              const awaitingSignature = awaitsReply && followUp?.waiting !== false;
              return (
                <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <div>
                    <p>С {toRuDate(version.periodFrom)} по {toRuDate(version.periodTo)} · сохранён {formatDateTimeWithSecondsInTimeZone(version.preparedAtUtc)}</p>
                    {version.signatureRecordedAtUtc ? (
                      <p role="status" className="text-xs text-emerald-700">Подписанный экземпляр приложен {toRuDate(version.signatureRecordedAtUtc)}</p>
                    ) : null}
                    {version.emailDelivery ? (
                      <p role="status" className="text-xs text-slate-600">{emailStatus[version.emailDelivery.state]} · {version.emailDelivery.recipient}</p>
                    ) : null}
                    {awaitsReply ? (
                      <div className="space-y-1 text-xs text-slate-600">
                        <p>{awaitingSignature ? 'Ожидаем подписанный акт' : 'Ожидание подписи по этой версии завершено'}</p>
                        {awaitingSignature && followUp?.dueAtUtc ? (
                          <p>Подпись до {formatDateTimeWithSecondsInTimeZone(followUp.dueAtUtc)}</p>
                        ) : null}
                        {awaitingSignature && followUp?.escalatedAtUtc ? (
                          <p role="status" className="font-medium text-amber-800">Просрочка передана руководителю</p>
                        ) : null}
                      </div>
                    ) : null}
                    {version.objection ? (
                      <div className="space-y-1 text-xs">
                        <p role="status" className={objectionOpen ? 'font-medium text-amber-800' : 'text-emerald-700'}>
                          {objectionOpen ? version.objection.protocolRecordedAtUtc ? 'Подписан с разногласиями' : 'Есть разногласия'
                            : 'Разногласия урегулированы'}
                        </p>
                        {version.objection.disputedAmount != null ? <p>Сумма разногласий {money(version.objection.disputedAmount)}</p> : null}
                        {version.objection.escalatedAtUtc ? (
                          <p role="status" className="text-slate-600">
                            Передано на рассмотрение {formatDateTimeWithSecondsInTimeZone(version.objection.escalatedAtUtc)}
                          </p>
                        ) : null}
                        {version.objection.rejectedAtUtc ? (
                          <p role="status" className="text-slate-600">
                            Письменный отказ сохранён {formatDateTimeWithSecondsInTimeZone(version.objection.rejectedAtUtc)}
                          </p>
                        ) : null}
                        <p className="whitespace-pre-wrap break-words text-slate-700">{version.objection.details}</p>
                      </div>
                    ) : null}
                    {version.objection && savedDraft ? (
                      <button type="button" disabled={busy !== null || loadingPage} aria-expanded={acceptanceVersionId === version.id}
                        onClick={() => {
                          setEmailPreview(null);
                          setSignatureVersionId(null);
                          setProtocolVersionId(null);
                          setObjectionEditor(null);
                          setAcceptanceVersionId(acceptanceVersionId === version.id ? null : version.id);
                        }} className="text-blue-700 underline disabled:opacity-50">
                        {acceptanceVersionId === version.id ? 'Скрыть согласование' : 'Согласование позиции клиента'}
                      </button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button type="button" disabled={busy !== null} onClick={() => void download(version.id)}
                      className="font-medium text-blue-700 underline disabled:opacity-50">Скачать PDF</button>
                    {version.objection ? (
                      <button type="button" disabled={busy !== null || loadingPage} aria-expanded={Boolean(savedSnapshot)}
                        onClick={() => void reviewVersion(version.id)} className="text-blue-700 underline disabled:opacity-50">
                        {savedSnapshot ? 'Скрыть строки акта' : 'Сверить строки акта'}
                      </button>
                    ) : null}
                    {objectionOpen && !version.objection?.escalatedAtUtc && canRecordSignature && canSave && savedDraft ? (
                      <button type="button" disabled={busy !== null || loadingPage}
                        onClick={() => void escalateObjection(version.id)} className="text-blue-700 underline disabled:opacity-50">
                        Передать руководителю
                      </button>
                    ) : null}
                    {version.objection?.rejectedAtUtc ? (
                      <button type="button" disabled={busy !== null || loadingPage} aria-expanded={Boolean(letter)}
                        onClick={() => void openRejectionLetter(version.id)} className="text-blue-700 underline disabled:opacity-50">
                        {letter ? 'Скрыть письмо' : 'Открыть письмо'}
                      </button>
                    ) : objectionOpen && canRecordSignature && canSave && savedDraft ? (
                      <button type="button" disabled={busy !== null || loadingPage} onClick={() => {
                        setEmailPreview(null);
                        setSignatureVersionId(null);
                        setProtocolVersionId(null);
                        setAcceptanceVersionId(null);
                        setObjectionEditor({ versionId: version.id, draftVersion: savedDraft.version, reason: '' });
                      }} className="text-blue-700 underline disabled:opacity-50">
                        Отклонить с обоснованием
                      </button>
                    ) : null}
                    {version.objection?.protocolRecordedAtUtc && canReadSignature ? (
                      <button type="button" disabled={busy !== null || loadingPage} aria-expanded={Boolean(files)}
                        onClick={() => void openDisputeFiles(version.id)} className="text-blue-700 underline disabled:opacity-50">
                        {files ? 'Скрыть файлы разногласий' : 'Открыть файлы разногласий'}
                      </button>
                    ) : !version.signatureRecordedAtUtc && !version.objection?.resolvedAtUtc && !version.objection?.protocolRecordedAtUtc
                      && canRecordSignature && canSave && savedDraft ? (
                        <button type="button" disabled={busy !== null || loadingPage}
                          onClick={() => {
                            setEmailPreview(null);
                            setObjectionEditor(null);
                            setSignatureVersionId(null);
                            setAcceptanceVersionId(null);
                            setProtocolVersionId(version.id);
                          }} className="text-blue-700 underline disabled:opacity-50">
                          {objectionOpen ? 'Приложить протокол разногласий' : 'Подписан с разногласиями'}
                        </button>
                      ) : null}
                    {version.signatureRecordedAtUtc && canReadSignature ? (
                      <button type="button" disabled={busy !== null} onClick={() => void downloadSigned(version.id)}
                        className="text-blue-700 underline disabled:opacity-50">Скачать подписанный акт</button>
                    ) : null}
                    {!version.signatureRecordedAtUtc && canRecordSignature && canSave ? (
                      <button type="button" disabled={busy !== null || loadingPage}
                        onClick={() => {
                          setEmailPreview(null);
                          setObjectionEditor(null);
                          setProtocolVersionId(null);
                          setAcceptanceVersionId(null);
                          setSignatureVersionId(version.id);
                        }}
                        className="text-blue-700 underline disabled:opacity-50">Приложить подписанный акт</button>
                    ) : null}
                    {canRecordSignature && canSave && savedDraft && (objectionOpen || !version.objection && !version.signatureRecordedAtUtc) ? (
                      <button type="button" disabled={busy !== null || loadingPage}
                        onClick={() => {
                          setEmailPreview(null);
                          setSignatureVersionId(null);
                          setProtocolVersionId(null);
                          setAcceptanceVersionId(null);
                          const target = { versionId: version.id, draftVersion: savedDraft.version };
                          setObjectionEditor(objectionOpen ? { ...target, confirm: false } : { ...target, details: '', amount: '' });
                        }}
                        className="text-blue-700 underline disabled:opacity-50">
                        {objectionOpen ? 'Зафиксировать урегулирование' : 'Записать разногласия'}
                      </button>
                    ) : null}
                    {canSend && canSave && !version.signatureRecordedAtUtc && version.periodTo === date
                      && (!version.emailDelivery || version.emailDelivery.state === 'Unavailable') ? (
                      <button type="button" disabled={busy !== null || loadingPage} onClick={() => void previewEmail(version.id)}
                        className="font-medium text-blue-700 underline disabled:opacity-50">
                        {version.emailDelivery ? 'Повторить отправку акта' : 'Отправить акт по почте'}
                      </button>
                    ) : null}
                    {canReadSignature && savedDraft && version.emailDelivery?.state === 'Sent' ? (
                      <button type="button" disabled={busy !== null || loadingPage}
                        aria-expanded={signatureExceptionVersionId === version.id}
                        onClick={() => setSignatureExceptionVersionId(current => current === version.id ? null : version.id)}
                        className="text-blue-700 underline disabled:opacity-50">Решение при отсутствии ответа</button>
                    ) : null}
                    {version.emailDelivery?.state === 'Sending' || version.emailDelivery?.state === 'Uncertain' || awaitingSignature ? (
                      <button type="button" disabled={busy !== null || loadingPage}
                        onClick={() => { setLoadingPage(true); setArchiveAttempt(value => value + 1); }}
                        className="text-blue-700 underline disabled:opacity-50">Обновить статус акта</button>
                    ) : null}
                  </div>
                  {canReadSignature && savedDraft && signatureExceptionVersionId === version.id && version.emailDelivery?.state === 'Sent' ? (
                    <ContractTerminationSignatureExceptionPanel key={`${savedDraft.id}:${savedDraft.version}:${version.id}`}
                      contractId={contractId} versionId={version.id} draft={savedDraft} owner={owner}
                      canEdit={Boolean(canSave && canRecordSignature)} onChanged={onReadinessChanged} />
                  ) : null}
                  {savedSnapshot ? (
                    <section aria-label="Строки сохранённого акта" className="min-w-0 basis-full space-y-2 rounded border border-slate-200 p-2">
                      <h5 className="font-medium">Строки сохранённого акта</h5>
                      <p className="text-slate-600">С {toRuDate(savedSnapshot.from)} по {toRuDate(savedSnapshot.through)}
                        {' · '}Сальдо {money(savedSnapshot.balance)}</p>
                      <ReconciliationRows rows={savedSnapshot.rows} />
                    </section>
                  ) : null}
                  {letter ? (
                    <section aria-label="Письмо по разногласиям" className="min-w-0 basis-full space-y-2 rounded border border-slate-200 p-2">
                      <h5 className="font-medium">{letter.subject}</h5>
                      <p className="text-slate-600">Письмо сохранено. Его можно скачать для отправки клиенту.</p>
                      <textarea aria-label="Текст письма" readOnly value={letter.body} rows={7}
                        className="w-full rounded border border-slate-300 px-2 py-1" />
                      <button type="button" className="text-blue-700 underline" onClick={() => {
                        if (owner.isCurrent())
                          downloadBlob(new Blob([`${letter.subject}\n\n${letter.body}`], { type: 'text/plain;charset=utf-8' }), 'Ответ-по-акту-сверки.txt');
                      }}>Скачать письмо</button>
                    </section>
                  ) : null}
                  {files ? (
                    <section aria-label="Файлы разногласий" className="flex basis-full flex-wrap gap-3 rounded border border-slate-200 p-2">
                      <button type="button" disabled={busy !== null} className="text-blue-700 underline disabled:opacity-50"
                        onClick={() => void downloadDisputeFile(files.signedAct)}>
                        {files.signedAct.id === files.protocol.id ? 'Скачать акт и протокол' : 'Скачать акт с разногласиями'}
                      </button>
                      {files.signedAct.id !== files.protocol.id ? (
                        <button type="button" disabled={busy !== null} className="text-blue-700 underline disabled:opacity-50"
                          onClick={() => void downloadDisputeFile(files.protocol)}>Скачать протокол</button>
                      ) : null}
                    </section>
                  ) : null}
                  {acceptanceVersionId === version.id && version.objection && savedDraft ? (
                    <ContractTerminationAcceptancePanel key={`${savedDraft.id}:${savedDraft.version}:${version.id}`}
                      contractId={contractId} versionId={version.id} draft={savedDraft}
                      canRequest={Boolean(canRecordSignature && canSave && objectionOpen)}
                      onChanged={() => { onReadinessChanged(); setArchiveAttempt(value => value + 1); }} />
                  ) : null}
                  {editor && canRecordSignature && canSave ? (
                    <div className="basis-full space-y-2 rounded border border-slate-200 p-2">
                      {'confirm' in editor ? (
                        <label className="flex items-start gap-2">
                          <SystemCheckbox disabled={busy !== null} checked={editor.confirm}
                            onChange={event => setObjectionEditor({ ...editor, confirm: event.target.checked })} />
                          Клиент снял разногласия и подписал актуальный акт. Подписанный экземпляр приложен.
                        </label>
                      ) : (
                        <label className="block space-y-1">
                          <span>{'reason' in editor ? 'Почему оставляем расчёт по акту без изменений' : 'С чем не согласен клиент'}</span>
                          <textarea className="w-full rounded border border-slate-300 px-2 py-1" rows={3} maxLength={2000}
                            disabled={busy !== null} value={'reason' in editor ? editor.reason : editor.details}
                            onChange={event => setObjectionEditor('reason' in editor
                              ? { ...editor, reason: event.target.value } : { ...editor, details: event.target.value })} />
                        </label>
                      )}
                      {'amount' in editor ? (
                        <label className="grid gap-1">Сумма разногласий, ₽
                          <input className="w-full max-w-60 rounded border border-slate-300 px-2 py-1" value={editor.amount}
                            inputMode="decimal" maxLength={16} disabled={busy !== null} aria-invalid={Number.isNaN(parseDisputedAmount(editor.amount))}
                            onChange={event => setObjectionEditor({ ...editor, amount: event.target.value })} />
                        </label>
                      ) : null}
                      <div className="flex gap-3">
                        <button type="button" className="font-medium text-blue-700 underline disabled:opacity-50"
                          disabled={busy !== null || ('confirm' in editor ? !editor.confirm : 'reason' in editor ? !editor.reason.trim()
                            : !editor.details.trim() || Number.isNaN(parseDisputedAmount(editor.amount)))}
                          onClick={() => void submitObjection()}>
                          {'details' in editor ? 'Сохранить разногласия' : 'reason' in editor
                            ? 'Сохранить отказ и письмо' : 'Подтвердить урегулирование'}
                        </button>
                        <button type="button" disabled={busy !== null} onClick={() => setObjectionEditor(null)}>Отмена</button>
                      </div>
                    </div>
                  ) : null}
                  {protocolVersionId === version.id && !version.objection?.protocolRecordedAtUtc && !version.objection?.resolvedAtUtc
                    && !version.signatureRecordedAtUtc && canRecordSignature && canSave && savedDraft ? (
                      <ContractTerminationDisputeProtocolEditor key={`${savedDraft.id}:${savedDraft.version}:${version.id}`}
                        contractId={contractId} owner={owner} readCases={readSignatureCases} objection={version.objection}
                        busy={busy !== null} onSave={input => void saveDisputeProtocol(version.id, input)} onClose={() => setProtocolVersionId(null)} />
                    ) : null}
                  {signatureVersionId === version.id && !version.signatureRecordedAtUtc && canRecordSignature && canSave && savedDraft ? (
                    <div className="basis-full">
                      <SignedReconciliationEvidenceEditor key={`${savedDraft.id}:${savedDraft.version}:${version.id}`}
                        contractId={contractId} scope={`termination-reconciliation-signature:${contractId}:${savedDraft.id}:${version.id}`}
                        readCases={readSignatureCases}
                        saveSignature={proof => apiService.recordContractTerminationReconciliationSignature(contractId, version.id, {
                          draftId: savedDraft.id, draftVersion: savedDraft.version,
                          caseId: proof.caseId, documentId: proof.id, documentVersion: proof.version,
                        })}
                        onClose={() => setSignatureVersionId(null)}
                        onSaved={signed => {
                          if (!owner.isCurrent()) return;
                          setArchive(previous => previous && { ...previous, items: previous.items.map(item =>
                            item.id === version.id ? { ...item, signatureRecordedAtUtc: signed.recordedAtUtc } : item) });
                          setSignatureVersionId(null);
                          onReadinessChanged();
                        }} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {page > 1 || archive.hasMore ? (
            <div className="flex gap-3">
              {page > 1 ? <button type="button" disabled={loadingPage} onClick={() => movePage(-1)} className="text-blue-700 underline disabled:opacity-50">Предыдущие</button> : null}
              {archive.hasMore ? <button type="button" disabled={loadingPage} onClick={() => movePage(1)} className="text-blue-700 underline disabled:opacity-50">Следующие</button> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {emailPreview && canSend && canSave && emailPreview.draftVersion === savedDraft?.version ? (
        <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2" aria-label="Подтверждение отправки акта">
          <p>PDF за период с {toRuDate(emailPreview.periodFrom)} по {toRuDate(emailPreview.periodTo)} будет отправлен на {emailPreview.recipient}.</p>
          <div className="flex gap-3">
            <button type="button" disabled={busy !== null} onClick={() => void sendEmail()}
              className="rounded bg-blue-700 px-3 py-1.5 font-medium text-white disabled:opacity-50">Отправить PDF</button>
            <button type="button" onClick={() => setEmailPreview(null)} className="text-slate-700 underline">Отмена отправки</button>
          </div>
        </div>
      ) : null}
      {archiveError ? <p role="alert" className="text-red-700">{archiveError}</p> : null}
    </section>
  );
}
