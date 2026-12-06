import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSignature, Loader2, ShieldCheck, X } from 'lucide-react';

import {
  apiService,
  type ElectronicSignatureConfigurationDto,
  type ElectronicSignatureEnvelopeDto,
  type ElectronicSignatureRecipientDto,
} from '../../services/api';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SystemSelect } from '../ui/SystemSelect';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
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

const statusLabels: Record<string, string> = {
  draft: 'Черновик', prepared: 'Подготовлено', sending: 'Отправляется', pending: 'Ожидает подписания', completed: 'Подписано',
  declined: 'Отказ', expired: 'Истекло', cancelled: 'Отменено', failed: 'Ошибка', 'verification-failed': 'Ошибка проверки',
};

export function ElectronicSignatureModal(props: Props) {
  return <ElectronicSignatureForm key={JSON.stringify([props.ownerScope, props.documentType, props.documentId, props.documentName, props.clientId, captureAuthSessionIdentity()])} {...props} />;
}

function ElectronicSignatureForm({ documentType, documentId, documentName, clientId, preparePdf, onClose, ownerScope }: Props) {
  const delivery = useDocumentDeliveryOwner(JSON.stringify([ownerScope, documentType, documentId, clientId]));
  const { capture: captureDelivery } = delivery;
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
  const pendingPdf = useRef<AbortController | null>(null);
  const submitting = delivery.busy;
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [cancelCandidate, setCancelCandidate] = useState<ElectronicSignatureEnvelopeDto | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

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
        'Загрузка данных подписи заняла слишком много времени.',
      );
      if (!isCurrent()) return;
      setConfiguration(config);
      setRecipients(nextRecipients);
      setHistory(nextHistory);
      setConfirmed(false);
      setSignatureType(config.defaultSignatureType);
      setSigningOrder(config.defaultSigningOrder);
      setArchiveYears(config.defaultArchiveRetentionYears);
      setProvider(config.providers[0]?.name ?? 'KonturDiadoc');
    } catch (cause) {
      if (isCurrent()) setLoadError(cause instanceof Error ? cause.message : 'Не удалось загрузить контур электронной подписи.');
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

  useEffect(() => () => {
    pendingArchive.current?.abort();
    pendingPdf.current?.abort();
  }, []);

  const selectedProvider = useMemo(
    () => configuration?.providers.find((item) => item.name === provider),
    [configuration, provider],
  );

  const toggleSigner = (id: number) => {
    setConfirmed(false);
    setSignerIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]);
  };

  const changePreparationSetting = <T,>(current: T, next: T, update: (value: T) => void) => {
    if (submitting || next === current) return;
    update(next);
    setConfirmed(false);
  };

  const prepare = async () => {
    if (!configuration?.preparationEnabled) return setError('Подготовка электронной подписи выключена администратором.');
    if (signerIds.length === 0 || !confirmed) return setError('Выберите подписантов и подтвердите версию PDF и параметры подписания.');
    if (requiresMchd && !mchdReference.trim()) return setError('Укажите ссылку или номер МЧД.');
    if (loading) return;
    const operation = delivery.begin('prepare');
    if (!operation) return;
    const controller = new AbortController();
    pendingPdf.current = controller;
    setError('');
    setSuccess('');
    try {
      const pdf = await awaitAbortableRequest(
        controller, preparePdf, signaturePdfTimeoutMs,
        'Получение исходного PDF заняло слишком много времени. Повторите подготовку.',
      );
      pendingPdf.current = null;
      if (!operation.isCurrent()) return;
      if (pdf.size <= 0 || (pdf.type && pdf.type !== 'application/pdf')) throw new Error('CRM не сформировала корректный PDF.');
      const snapshot = await apiService.prepareElectronicSignatureEnvelope(documentType, documentId, pdf, {
        clientId,
        signerAccountIds: signerIds,
        signatureType,
        signingOrder,
        provider,
        archiveRetentionYears: archiveYears,
        requiresMachineReadablePowerOfAttorney: requiresMchd,
        powerOfAttorneyReference: requiresMchd ? mchdReference.trim() : undefined,
        confirmSnapshotAndSigners: true,
      });
      if (!operation.isCurrent()) return;
      setConfirmed(false);
      if (!snapshot || !Number.isSafeInteger(snapshot.id) || snapshot.id <= 0
        || snapshot.documentType !== documentType || snapshot.documentId !== documentId
        || typeof snapshot.publicId !== 'string' || !snapshot.publicId.trim()
        || !Object.hasOwn(statusLabels, snapshot.status) || !Array.isArray(snapshot.signers)) {
        throw new Error('Не удалось подтвердить снимок PDF. Откройте историю электронной подписи и проверьте результат.');
      }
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
      setError(cause instanceof Error ? cause.message : 'Не удалось подготовить документ к подписанию.');
    } finally {
      if (pendingPdf.current === controller) pendingPdf.current = null;
      operation.finish();
    }
  };

  const cancelPrepared = async (item: ElectronicSignatureEnvelopeDto) => {
    const operation = delivery.begin('cancel');
    if (!operation) return;
    setError('');
    setSuccess('');
    try {
      const cancelled = await apiService.cancelElectronicSignatureEnvelope(item.publicId);
      if (!operation.isCurrent()) return;
      if (cancelled?.id !== item.id || cancelled.publicId?.toLowerCase() !== item.publicId.toLowerCase()
        || cancelled.documentType !== documentType || cancelled.documentId !== documentId || cancelled.status !== 'cancelled') {
        throw new Error('Не удалось подтвердить отмену подготовленной версии.');
      }
      setHistory((current) => current.map((version) => version.id === item.id ? cancelled : version));
      setSuccess('Подготовленная версия отменена. PDF и история сохранены.');
    } catch (cause) {
      if (!operation.isCurrent()) return;
      setError(cause instanceof Error ? cause.message : 'Не удалось отменить подготовленную версию.');
    } finally {
      operation.finish();
    }
  };

  const downloadEvidence = async (item: ElectronicSignatureEnvelopeDto) => {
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

  return (
    <div className="fixed inset-0 z-[2600] flex items-center justify-center bg-slate-950/55 p-3" role="dialog" aria-modal="true" aria-label="Электронная подпись">
      <div className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div><h2 className="flex items-center gap-2 font-semibold text-slate-900"><FileSignature className="h-5 w-5 text-blue-600" /> Электронная подпись</h2><p className="mt-1 text-xs text-slate-500">{documentName}</p></div>
          <button type="button" onClick={() => { delivery.invalidate(); pendingLoad.current?.abort(); pendingArchive.current?.abort(); pendingPdf.current?.abort(); onClose(); }} aria-label="Закрыть" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </header>
        <div className="space-y-3 p-4">
          {loading ? <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Загрузка…</div> : null}
          {loadError ? <div className="space-y-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
            <p role="alert">{loadError}</p>
            <button type="button" onClick={() => void load()} className="font-semibold underline">Повторить загрузку</button>
          </div> : null}
          {!loading && !loadError && recipients.length === 0 ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Сначала выдайте клиенту или представителю явный доступ к делу в клиентском кабинете.</div> : null}
          <fieldset className="min-w-0 space-y-3" disabled={submitting || loading}>
            {recipients.length > 0 ? <section className="rounded-xl border border-slate-200 p-3"><h3 className="text-sm font-semibold text-slate-800">Подписанты</h3><div className="mt-2 grid gap-2 sm:grid-cols-2">{recipients.map((item) => <label key={item.id} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-sm"><SystemCheckbox checked={signerIds.includes(item.id)} onChange={() => toggleSigner(item.id)} /><span><strong className="block text-slate-800">{item.displayName}</strong><span className="text-xs text-slate-500">{item.email} · {item.isRepresentative ? 'представитель' : 'клиент'}</span></span></label>)}</div></section> : null}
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
            <label className="flex items-start gap-2 rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900"><SystemCheckbox checked={confirmed} onChange={() => setConfirmed((value) => !value)} /><span>Подтверждаю выбранную неизменяемую PDF-версию, подписантов и параметры подписания. Статус «Подписано» требует проверки криптографических артефактов.</span></label>
          </fieldset>
          {configuration && !configuration.enabled ? <div className="flex gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600"><ShieldCheck className="h-4 w-4 shrink-0" />Внешняя отправка безопасно выключена. Можно подготовить снимок, но он не покинет CRM до подключения официального провайдера.</div> : null}
          {error ? <div className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</div> : null}{success ? <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{success}</div> : null}
          <button type="button" disabled={submitting || loading || recipients.length === 0} onClick={() => void prepare()} className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{submitting ? 'Подготовка…' : 'Подготовить неизменяемую версию'}</button>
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
                          {snapshotLabel} · {statusLabels[item.status] ?? item.status}
                        </h4>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            disabled={downloadingId === item.id}
                            onClick={() => void downloadEvidence(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-700 disabled:opacity-50"
                          >
                            <Download className="h-3 w-3" />
                            {downloadingId === item.id ? 'Сборка…' : 'Архив'}
                          </button>
                          {item.status === 'prepared' ? (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => setCancelCandidate(item)}
                              className="rounded-md border border-rose-200 bg-white px-2 py-1 font-semibold text-rose-700 disabled:opacity-50"
                            >
                              Отменить
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <div>{item.provider} · {item.signers.map((signer) => `${signer.displayName} — ${statusLabels[signer.status] ?? signer.status}`).join(', ')}</div>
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
        onCancel={() => setCancelCandidate(null)}
        onConfirm={() => {
          const item = cancelCandidate;
          setCancelCandidate(null);
          if (item) void cancelPrepared(item);
        }}
      />
    </div>
  );
}
