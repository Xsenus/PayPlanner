import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSignature, Loader2, ShieldCheck, X } from 'lucide-react';

import {
  apiService,
  ApiHttpFailure,
  type ElectronicSignatureConfigurationDto,
  type ElectronicSignatureEnvelopeDto,
  type ElectronicSignatureRecipientDto,
} from '../../services/api';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SystemSelect } from '../ui/SystemSelect';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { awaitAbortableRequest } from '../../utils/awaitAbortableRequest';

type Props = {
  ownerScope?: string;
  documentType: 'invoice' | 'act' | 'contract';
  documentId: number;
  documentName: string;
  clientId: number;
  preparePdf: (signal: AbortSignal) => Promise<Blob>;
  onClose: () => void;
};

const signatureLoadTimeoutMs = 10_000;
const signatureArchiveTimeoutMs = 120_000;
const signaturePdfTimeoutMs = 120_000;
const signaturePreparationTimeoutMs = 120_000;
const signatureCancelTimeoutMs = 15_000;
const maxSigners = 20;
const loadTimeoutMessage = 'Загрузка данных подписи заняла слишком много времени.';

type SignaturePreparation = {
  pdf: Blob;
  payload: Parameters<typeof apiService.prepareElectronicSignatureEnvelope>[3];
};

const statusLabels: Record<string, string> = {
  draft: 'Черновик', prepared: 'Подготовлено', sending: 'Отправляется', pending: 'Ожидает подписания', completed: 'Подписано',
  declined: 'Отказ', expired: 'Истекло', cancelled: 'Отменено', failed: 'Ошибка', 'verification-failed': 'Ошибка проверки',
};

const statusLabel = (status: string) => Object.hasOwn(statusLabels, status) ? statusLabels[status] : 'Неизвестный статус';
const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0;
const hasText = (value: string) => typeof value === 'string' && value.trim().length > 0;

function validSnapshot(item: ElectronicSignatureEnvelopeDto, type: Props['documentType'], id: number) {
  return positiveId(item?.id) && item.documentType === type && item.documentId === id && positiveId(id)
    && positiveId(item.documentVersion) && positiveId(item.sizeBytes)
    && hasText(item.publicId) && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.publicId)
    && item.publicId !== '00000000-0000-0000-0000-000000000000'
    && hasText(item.originalFileName) && /\.pdf$/i.test(item.originalFileName)
    && hasText(item.checksumSha256) && /^[a-f0-9]{64}$/i.test(item.checksumSha256)
    && hasText(item.provider) && hasText(item.status)
    && Array.isArray(item.signers) && item.signers.length > 0 && item.signers.length <= maxSigners
    && item.signers.every((signer, index) => positiveId(signer?.id) && signer.order === index + 1
      && hasText(signer.displayName) && hasText(signer.status))
    && new Set(item.signers.map(signer => signer.id)).size === item.signers.length;
}

function validHistory(rows: ElectronicSignatureEnvelopeDto[], type: Props['documentType'], id: number) {
  return Array.isArray(rows) && rows.every(row => validSnapshot(row, type, id))
    && new Set(rows.map(row => row.id)).size === rows.length
    && new Set(rows.map(row => row.publicId.toLowerCase())).size === rows.length;
}

// Match the server's MaskContact format. Signer row IDs are different from recipient account IDs.
function maskedRecipient(email: string) {
  const value = email.trim();
  const at = value.indexOf('@');
  if (at > 1) return `${value[0]}***${value.slice(at - 1)}`;
  const digits = value.replace(/[^\p{Nd}]/gu, '');
  return digits.length >= 4 ? `***${digits.slice(-4)}` : '***';
}

function matchesPreparation(row: ElectronicSignatureEnvelopeDto, { pdf, payload }: SignaturePreparation,
  recipients: ElectronicSignatureRecipientDto[]) {
  return row.sizeBytes === pdf.size && row.provider === payload.provider
    && row.signatureType === payload.signatureType && row.signingOrder === payload.signingOrder
    && row.archiveRetentionYears === payload.archiveRetentionYears
    && row.requiresMachineReadablePowerOfAttorney === payload.requiresMachineReadablePowerOfAttorney
    && row.signers.length === payload.signerAccountIds.length && row.signers.every((signer, index) => {
      const recipient = recipients.find(item => item.id === payload.signerAccountIds[index]);
      return recipient && signer.displayName === recipient.displayName.trim()
        && signer.partyType === recipient.accountType.trim().toLowerCase()
        && signer.maskedContact === maskedRecipient(recipient.email)
        && signer.requiresMachineReadablePowerOfAttorney === payload.requiresMachineReadablePowerOfAttorney
        && (signer.powerOfAttorneyReference ?? '') === (payload.powerOfAttorneyReference ?? '');
    });
}

// The server may update status and event history, but a snapshot cannot change its PDF or signer order.
function sameSnapshot(row: ElectronicSignatureEnvelopeDto, other: ElectronicSignatureEnvelopeDto) {
  return row.id === other.id && row.publicId.toLowerCase() === other.publicId.toLowerCase()
    && row.documentType === other.documentType && row.documentId === other.documentId
    && row.documentVersion === other.documentVersion && row.originalFileName === other.originalFileName
    && row.sizeBytes === other.sizeBytes && row.checksumSha256.toLowerCase() === other.checksumSha256.toLowerCase()
    && row.provider === other.provider && row.signatureType === other.signatureType && row.signingOrder === other.signingOrder
    && row.archiveRetentionYears === other.archiveRetentionYears
    && row.requiresMachineReadablePowerOfAttorney === other.requiresMachineReadablePowerOfAttorney
    && row.signers.length === other.signers.length && row.signers.every((signer, i) => {
      const next = other.signers[i];
      return signer.id === next.id && signer.displayName === next.displayName && signer.partyType === next.partyType
        && signer.maskedContact === next.maskedContact
        && signer.requiresMachineReadablePowerOfAttorney === next.requiresMachineReadablePowerOfAttorney
        && (signer.powerOfAttorneyReference ?? '') === (next.powerOfAttorneyReference ?? '');
    });
}

export function ElectronicSignatureModal(props: Props) {
  const delivery = useDocumentDeliveryOwner(JSON.stringify([
    props.ownerScope, props.documentType, props.documentId, props.documentName, props.clientId,
  ]));
  return <ElectronicSignatureForm key={delivery.scope} {...props} delivery={delivery} />;
}

function ElectronicSignatureForm({ documentType, documentId, documentName, clientId, preparePdf, onClose, delivery }:
  Props & { delivery: ReturnType<typeof useDocumentDeliveryOwner> }) {
  const { capture: captureDelivery } = delivery;
  const [expired, setExpired] = useState(false);
  const [configuration, setConfiguration] = useState<ElectronicSignatureConfigurationDto | null>(null);
  const [recipients, setRecipients] = useState<ElectronicSignatureRecipientDto[]>([]);
  const [history, setHistory] = useState<ElectronicSignatureEnvelopeDto[]>([]);
  const [signerIds, setSignerIds] = useState<number[]>([]);
  const [signatureType, setSignatureType] = useState('qualified');
  const [signingOrder, setSigningOrder] = useState('sequential');
  const [provider, setProvider] = useState('KonturDiadoc');
  const [archiveYears, setArchiveYears] = useState(10);
  const [requiresMchd, setRequiresMchd] = useState(false);
  const [mchdReference, setMchdReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const pendingLoad = useRef<AbortController | null>(null);
  const pendingArchive = useRef<AbortController | null>(null);
  const pendingPreparation = useRef<AbortController | null>(null);
  const pendingCancellation = useRef<AbortController | null>(null);
  const submitting = delivery.busy;
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [cancelCandidate, setCancelCandidate] = useState<ElectronicSignatureEnvelopeDto | null>(null);
  const [unconfirmedCancellation, setUnconfirmedCancellation] = useState<ElectronicSignatureEnvelopeDto | null>(null);
  const [unconfirmedPreparation, setUnconfirmedPreparation] = useState<SignaturePreparation | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const stopRequests = useCallback(() => {
    pendingLoad.current?.abort();
    pendingArchive.current?.abort();
    pendingPreparation.current?.abort();
    pendingCancellation.current?.abort();
  }, []);

  const checkOwner = useCallback(() => {
    if (captureDelivery()) return true;
    stopRequests();
    setExpired(true);
    return false;
  }, [captureDelivery, stopRequests]);

  useEffect(() => {
    window.addEventListener('storage', checkOwner);
    return () => window.removeEventListener('storage', checkOwner);
  }, [checkOwner]);

  const load = useCallback(async () => {
    const owner = captureDelivery();
    if (!owner || pendingLoad.current) return;
    const controller = new AbortController();
    pendingLoad.current = controller;
    const isCurrent = () => pendingLoad.current === controller && owner.isCurrent();
    setLoading(true);
    setLoadError('');
    try {
      const [config, nextRecipients, nextHistory] = await awaitAbortableRequest(
        controller,
        (signal) => Promise.all([
          apiService.getElectronicSignatureConfiguration(signal),
          apiService.getElectronicSignatureRecipients(clientId, signal),
          apiService.getElectronicSignatureHistory(documentType, documentId, signal),
        ]),
        signatureLoadTimeoutMs,
        loadTimeoutMessage,
      );
      if (!isCurrent()) return;
      if (!validHistory(nextHistory, documentType, documentId)
        || !Array.isArray(nextRecipients) || !nextRecipients.every(item => positiveId(item?.id)
          && hasText(item.displayName) && typeof item.email === 'string')
        || new Set(nextRecipients.map(item => item.id)).size !== nextRecipients.length
        || !Array.isArray(config?.providers) || !config.providers.every(item => hasText(item?.name))) {
        throw new Error('Данные электронной подписи не подтверждены.');
      }
      setConfiguration(config);
      setRecipients(nextRecipients);
      setHistory(nextHistory);
      setSignerIds([]);
      setConfirmed(false);
      setSignatureType(config.defaultSignatureType);
      setSigningOrder(config.defaultSigningOrder);
      setArchiveYears(config.defaultArchiveRetentionYears);
      setProvider(config.providers[0]?.name ?? 'KonturDiadoc');
    } catch {
      if (isCurrent()) {
        setConfiguration(null);
        setHistory([]);
        setRecipients([]);
        setSignerIds([]);
        setConfirmed(false);
        setLoadError(controller.signal.aborted ? loadTimeoutMessage : 'Не удалось подтвердить данные электронной подписи для этого документа.');
      }
    } finally {
      controller.abort();
      if (isCurrent()) setLoading(false);
      if (pendingLoad.current === controller) pendingLoad.current = null;
    }
  }, [captureDelivery, clientId, documentId, documentType]);

  useEffect(() => {
    void load();
    return () => {
      const controller = pendingLoad.current;
      pendingLoad.current = null;
      controller?.abort();
    };
  }, [load]);

  useEffect(() => stopRequests, [stopRequests]);

  const selectedProvider = useMemo(
    () => configuration?.providers.find((item) => item.name === provider),
    [configuration, provider],
  );

  const toggleSigner = (id: number) => {
    if (!checkOwner() || submitting || unconfirmedPreparation) return;
    setConfirmed(false);
    setSignerIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : current.length < maxSigners ? [...current, id] : current);
  };

  const changePreparationSetting = <T,>(current: T, next: T, update: (value: T) => void) => {
    if (!checkOwner() || submitting || unconfirmedPreparation || next === current) return;
    update(next);
    setConfirmed(false);
  };

  const prepare = async () => {
    if (!checkOwner() || loading || loadError) return;
    if (!configuration?.preparationEnabled) return setError('Подготовка электронной подписи выключена администратором.');
    if (!unconfirmedPreparation) {
      if (!confirmed || !signerIds.length || signerIds.length > maxSigners
        || !signerIds.every(id => recipients.some(recipient => recipient.id === id))) {
        return setError('Выберите подписантов и подтвердите версию PDF и параметры подписания.');
      }
      if (requiresMchd && !mchdReference.trim()) return setError('Укажите ссылку или номер МЧД.');
    }
    const operation = delivery.begin('prepare');
    if (!operation) return;
    const controller = new AbortController();
    pendingPreparation.current = controller;
    setError('');
    setSuccess('');
    let attempt = unconfirmedPreparation;
    let outcomeUnknown = false;
    try {
      if (!attempt) {
        const pdf = await awaitAbortableRequest(
          controller, preparePdf, signaturePdfTimeoutMs,
          'Получение исходного PDF заняло слишком много времени. Повторите подготовку.',
        );
        if (!operation.isCurrent()) return;
        if (pdf.size <= 0 || (pdf.type && pdf.type !== 'application/pdf')) throw new Error('CRM не сформировала корректный PDF.');
        attempt = {
          pdf,
          payload: {
            clientId,
            signerAccountIds: signerIds,
            signatureType,
            signingOrder,
            provider,
            archiveRetentionYears: archiveYears,
            requiresMachineReadablePowerOfAttorney: requiresMchd,
            powerOfAttorneyReference: requiresMchd ? mchdReference.trim() : undefined,
            confirmSnapshotAndSigners: true,
          },
        };
      }
      const { pdf, payload } = attempt;
      let snapshot: ElectronicSignatureEnvelopeDto;
      try {
        snapshot = await awaitAbortableRequest(controller,
          signal => apiService.prepareElectronicSignatureEnvelope(documentType, documentId, pdf, payload, signal),
          signaturePreparationTimeoutMs, 'Сервер долго не подтверждает сохранение снимка PDF.');
      } catch (cause) {
        outcomeUnknown = controller.signal.aborted || cause instanceof TypeError || cause instanceof SyntaxError
          || cause instanceof ApiHttpFailure && (cause.status >= 500 || cause.status === 408
            || (cause.status >= 200 && cause.status < 300));
        throw cause;
      }
      if (!operation.isCurrent()) return;
      if (!validSnapshot(snapshot, documentType, documentId) || !Object.hasOwn(statusLabels, snapshot.status)
        || !matchesPreparation(snapshot, attempt, recipients)
        || history.some(row => (row.id === snapshot.id || row.publicId.toLowerCase() === snapshot.publicId.toLowerCase())
          && !sameSnapshot(row, snapshot))) {
        outcomeUnknown = true;
        throw new Error('Ответ не подтверждает снимок PDF.');
      }
      setConfirmed(false);
      setUnconfirmedPreparation(null);
      setHistory((current) => current.some((item) => item.id === snapshot.id)
        ? current.map((item) => item.id === snapshot.id ? snapshot : item)
        : [snapshot, ...current]);
      setSuccess(snapshot.status !== 'prepared'
        ? `Снимок PDF #${snapshot.id} уже есть в истории.`
        : selectedProvider?.enabled && configuration.enabled
          ? 'Неизменяемая версия подготовлена для отправки провайдеру.'
          : 'Неизменяемая версия подготовлена. Отправка останется выключенной до подключения официального провайдера.');
    } catch (cause) {
      if (!operation.isCurrent()) return;
      if (attempt) setConfirmed(false);
      setUnconfirmedPreparation(outcomeUnknown ? attempt : null);
      setError(outcomeUnknown ? 'Не удалось подтвердить снимок PDF. Можно повторить сохранение этой версии.'
        : cause instanceof Error ? cause.message : 'Не удалось подготовить документ к подписанию.');
    } finally {
      if (pendingPreparation.current === controller) pendingPreparation.current = null;
      operation.finish();
    }
  };

  const cancelPrepared = async (item: ElectronicSignatureEnvelopeDto, checkOnly = false) => {
    if (!checkOwner() || (!checkOnly && unconfirmedCancellation)) return;
    const operation = delivery.begin('cancel');
    if (!operation) return;
    const controller = new AbortController();
    pendingCancellation.current = controller;
    const isCurrent = () => !controller.signal.aborted && operation.isCurrent();
    const matchesSnapshot = (result: ElectronicSignatureEnvelopeDto) => sameSnapshot(result, item);
    setError('');
    setSuccess('');
    let checking = checkOnly;
    try {
      let latest: ElectronicSignatureEnvelopeDto | undefined;
      if (!checking) {
        const command = new AbortController();
        try {
          const result = await awaitAbortableRequest(command,
            signal => apiService.cancelElectronicSignatureEnvelope(item.publicId, undefined, signal),
            signatureCancelTimeoutMs, 'Сервер долго не отвечает.', controller.signal);
          if (!isCurrent()) return;
          if (validSnapshot(result, documentType, documentId) && matchesSnapshot(result) && result.status === 'cancelled') latest = result;
          else checking = true;
        } catch (cause) {
          if (!isCurrent()) return;
          if (!(command.signal.aborted || cause instanceof TypeError || cause instanceof SyntaxError
            || cause instanceof ApiHttpFailure && (cause.status >= 500 || cause.status === 408))) throw cause;
          checking = true;
        }
      }
      if (checking) {
        setUnconfirmedCancellation(item);
        const history = await awaitAbortableRequest(new AbortController(),
          signal => apiService.getElectronicSignatureHistory(documentType, documentId, signal),
          signatureLoadTimeoutMs, 'История подписи долго не отвечает.', controller.signal);
        if (!isCurrent()) return;
        if (!validHistory(history, documentType, documentId)) throw new Error('История подписи не подтверждена.');
        const matches = history.filter(matchesSnapshot);
        if (matches.length !== 1) throw new Error('Не удалось найти снимок в истории подписи.');
        [latest] = matches;
      }
      if (!isCurrent() || !latest) return;
      const confirmed = latest;
      setUnconfirmedCancellation(null);
      setHistory((current) => current.map((version) => matchesSnapshot(version) ? confirmed : version));
      if (confirmed.status === 'cancelled') setSuccess('Подготовленная версия отменена. PDF и история сохранены.');
      else setError('История обновлена. Отмена этой версии не подтверждена.');
    } catch (cause) {
      if (!isCurrent()) return;
      setError(checking ? 'Не удалось проверить отмену. Повторите проверку состояния.'
        : cause instanceof Error ? cause.message : 'Не удалось отменить подготовленную версию.');
    } finally {
      if (pendingCancellation.current === controller) pendingCancellation.current = null;
      operation.finish();
    }
  };

  const downloadEvidence = async (item: ElectronicSignatureEnvelopeDto) => {
    if (!checkOwner()) return;
    const operation = delivery.begin('archive');
    if (!operation) return;
    const controller = new AbortController();
    pendingArchive.current = controller;
    setDownloadingId(item.id);
    setError('');
    try {
      const result = await awaitAbortableRequest(
        controller,
        (signal) => apiService.downloadElectronicSignatureEvidencePackage(item.publicId, signal),
        signatureArchiveTimeoutMs,
        'Архив подписи не успел загрузиться. Повторите попытку.',
      );
      if (!operation.isCurrent()) return;
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.fileName || `electronic-signature-${item.documentId}-v${item.documentVersion}.zip`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      if (!operation.isCurrent()) return;
      setError(cause instanceof Error ? cause.message : 'Не удалось сформировать доказательный пакет.');
    } finally {
      if (pendingArchive.current === controller) pendingArchive.current = null;
      if (operation.isCurrent()) setDownloadingId(null);
      operation.finish();
    }
  };

  if (expired) return null;
  return (
    <div className="fixed inset-0 z-[2600] flex items-center justify-center bg-slate-950/55 p-3" role="dialog" aria-modal="true" aria-label="Электронная подпись">
      <div className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div><h2 className="flex items-center gap-2 font-semibold text-slate-900"><FileSignature className="h-5 w-5 text-blue-600" /> Электронная подпись</h2><p className="mt-1 text-xs text-slate-500">{documentName}</p></div>
          <button type="button" onClick={() => { if (checkOwner()) { delivery.invalidate(); stopRequests(); onClose(); } }} aria-label="Закрыть" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </header>
        <div className="space-y-3 p-4">
          {loading ? <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Загрузка…</div> : null}
          {loadError ? <div className="space-y-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
            <p role="alert">{loadError}</p>
            <button type="button" onClick={() => { if (checkOwner()) void load(); }} className="font-semibold underline">Повторить загрузку</button>
          </div> : null}
          {unconfirmedCancellation && !history.some((item) => item.publicId === unconfirmedCancellation.publicId) ? (
            <button type="button" disabled={submitting} onClick={() => void cancelPrepared(unconfirmedCancellation, true)}
              className="text-sm font-semibold text-slate-700 underline disabled:opacity-50">
              Проверить состояние снимка PDF #{unconfirmedCancellation.id}
            </button>
          ) : null}
          {!loading && !loadError && recipients.length === 0 ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Сначала выдайте клиенту или представителю явный доступ к делу в клиентском кабинете.</div> : null}
          <fieldset className="min-w-0 space-y-3" disabled={submitting || loading || !!loadError || !!unconfirmedPreparation}>
            {recipients.length > 0 ? (
              <section className="rounded-xl border border-slate-200 p-3">
                <h3 className="text-sm font-semibold text-slate-800">Подписанты</h3>
                <p className="mt-1 text-xs text-slate-600" aria-live="polite">
                  Выбрано {signerIds.length} из {maxSigners}.
                  {signingOrder === 'sequential' ? ' Порядок подписания совпадает с порядком выбора.' : ' Все подписанты могут подписать одновременно.'}
                </p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {recipients.map(item => {
                    const order = signerIds.indexOf(item.id) + 1;
                    return (
                      <label key={item.id} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-sm">
                        <SystemCheckbox checked={order > 0} disabled={!order && signerIds.length >= maxSigners} onChange={() => toggleSigner(item.id)} />
                        <span className="min-w-0 break-words">
                          <strong className="block text-slate-800">{item.displayName}</strong>
                          <span className="text-xs text-slate-500">{item.email} · {item.isRepresentative ? 'представитель' : 'клиент'}</span>
                          {order > 0 && signingOrder === 'sequential' && <span className="block text-xs font-semibold text-blue-700">В очереди №{order}</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </section>
            ) : null}
            <section className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-600">
                Вид подписи
                <SystemSelect value={signatureType} onChange={(event) => changePreparationSetting(signatureType, event.target.value, setSignatureType)} className="mt-1 w-full">
                  <option value="simple">ПЭП</option>
                  <option value="enhanced-unqualified">НЭП</option>
                  <option value="qualified">УКЭП</option>
                </SystemSelect>
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Порядок
                <SystemSelect value={signingOrder} onChange={(event) => changePreparationSetting(signingOrder, event.target.value, setSigningOrder)} className="mt-1 w-full">
                  <option value="sequential">Последовательно</option>
                  <option value="parallel">Параллельно</option>
                </SystemSelect>
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Провайдер
                <SystemSelect value={provider} onChange={(event) => changePreparationSetting(provider, event.target.value, setProvider)} className="mt-1 w-full">
                  {configuration?.providers.map((item) => <option key={item.name} value={item.name}>{item.name}{item.enabled ? '' : ' — выключен'}</option>)}
                </SystemSelect>
              </label>
              <label className="text-xs font-semibold text-slate-600">
                Архив
                <SystemSelect value={String(archiveYears)} onChange={(event) => changePreparationSetting(archiveYears, Number(event.target.value), setArchiveYears)} className="mt-1 w-full">
                  <option value="5">5 лет</option>
                  <option value="10">10 лет</option>
                  <option value="75">75 лет</option>
                </SystemSelect>
              </label>
            </section>
            <section className="rounded-xl border border-slate-200 p-3">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                <SystemCheckbox checked={requiresMchd} onChange={(event) => changePreparationSetting(requiresMchd, event.target.checked, setRequiresMchd)} />
                Требуется МЧД
              </label>
              {requiresMchd ? (
                <input
                  value={mchdReference}
                  onChange={(event) => changePreparationSetting(mchdReference, event.target.value, setMchdReference)}
                  placeholder="Номер или ссылка МЧД"
                  className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              ) : null}
            </section>
            <label className="flex items-start gap-2 rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900"><SystemCheckbox checked={confirmed} onChange={() => { if (checkOwner()) setConfirmed(value => !value); }} /><span>Подтверждаю выбранную неизменяемую PDF-версию, подписантов и параметры подписания. Статус «Подписано» требует проверки криптографических артефактов.</span></label>
          </fieldset>
          {configuration && !configuration.enabled ? <div className="flex gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600"><ShieldCheck className="h-4 w-4 shrink-0" />Внешняя отправка безопасно выключена. Можно подготовить снимок, но он не покинет CRM до подключения официального провайдера.</div> : null}
          {error ? <div className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</div> : null}{success ? <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{success}</div> : null}
          <button type="button" disabled={submitting || loading || recipients.length === 0} onClick={() => void prepare()} className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{delivery.kind === 'prepare' ? 'Подготовка…' : unconfirmedPreparation ? 'Повторить сохранение снимка' : 'Подготовить неизменяемую версию'}</button>
          {history.length > 0 ? (
            <section className="rounded-xl border border-slate-200 p-3">
              <h3 className="text-sm font-semibold text-slate-800">История версий</h3>
              <div className="mt-2 space-y-2">
                {history.map((item) => {
                  const snapshotLabel = `Снимок PDF #${item.id}`;
                  return (
                    <article key={item.id} aria-label={snapshotLabel} className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h4 className="font-semibold text-slate-800">
                          {snapshotLabel} · {statusLabel(item.status)}
                        </h4>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void downloadEvidence(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-700 disabled:opacity-50"
                          >
                            <Download className="h-3 w-3" />
                            {downloadingId === item.id ? 'Сборка…' : 'Архив'}
                          </button>
                          {unconfirmedCancellation?.publicId === item.publicId ? (
                            <button type="button" disabled={submitting} onClick={() => void cancelPrepared(item, true)}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1 font-semibold disabled:opacity-50">
                              Проверить состояние
                            </button>
                          ) : item.status === 'prepared' ? (
                            <button
                              type="button"
                              disabled={submitting || !!unconfirmedCancellation}
                              onClick={() => { if (checkOwner()) setCancelCandidate(item); }}
                              className="rounded-md border border-rose-200 bg-white px-2 py-1 font-semibold text-rose-700 disabled:opacity-50"
                            >
                              Отменить
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <div className="break-words font-medium">Версия {item.documentVersion} · {item.originalFileName}</div>
                      <div>{item.provider} · {item.signers.map((signer) => `${signer.displayName} — ${statusLabel(signer.status)}`).join(', ')}</div>
                      <div className="break-all font-mono text-[10px]">SHA-256 {item.checksumSha256}</div>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={cancelCandidate !== null}
        title="Отменить подготовленную версию?"
        description={cancelCandidate
          ? `Снимок PDF #${cancelCandidate.id} будет отменён. PDF и история останутся в CRM.`
          : undefined}
        confirmLabel="Отменить версию"
        cancelLabel="Оставить"
        variant="danger"
        onCancel={() => { if (checkOwner()) setCancelCandidate(null); }}
        onConfirm={() => {
          if (!checkOwner()) return;
          const item = cancelCandidate;
          setCancelCandidate(null);
          if (item) void cancelPrepared(item);
        }}
      />
    </div>
  );
}
