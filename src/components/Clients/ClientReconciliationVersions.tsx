import { useEffect, useState } from "react";
import { apiService } from "../../services/api";
import type { ClientReconciliationEmailDelivery, ClientReconciliationEmailPreview, ClientReconciliationVersion, SaveClientReconciliationVersion } from "../../types";
import { createClientRequestId } from "../../utils/clientRequestId";
import { toRuDate } from "../../utils/dateUtils";
import { downloadBlob } from "../../utils/downloadBlob";
import { SystemCheckbox } from "../ui/SystemCheckbox";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ReconciliationSignatureEditor } from "./ReconciliationSignatureEditor";

type Props = {
  clientId: number;
  companyId: number;
  contractId: number;
  canSave: boolean;
  canSend: boolean;
  canRecordSignature: boolean;
  canReadSignature: boolean;
  statement: Omit<SaveClientReconciliationVersion, "reviewed"> | null;
};

const buttonClass = "rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const emailStateLabels: Record<ClientReconciliationEmailDelivery["state"], string> = {
  Sending: "Отправка началась",
  Sent: "Письмо принято почтовым сервером",
  Unavailable: "Отправка не состоялась",
  Uncertain: "Результат отправки не подтверждён",
};

export function ClientReconciliationVersions({
  clientId, companyId, contractId, canSave, canSend, canRecordSignature, canReadSignature, statement,
}: Props) {
  const [versions, setVersions] = useState<ClientReconciliationVersion[]>([]);
  const [reviewedStatement, setReviewedStatement] = useState<Props["statement"]>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [emailPreview, setEmailPreview] = useState<(ClientReconciliationEmailPreview & { versionId: string }) | null>(null);
  const [emailPending, setEmailPending] = useState(false);
  const [signatureVersionId, setSignatureVersionId] = useState<string | null>(null);

  useEffect(() => {
    const request = new AbortController();
    apiService.getClientReconciliationVersions(clientId, companyId, contractId, request.signal).then(
      items => { if (!request.signal.aborted) setVersions(items); },
      failure => { if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "Не удалось загрузить сохранённые акты."); },
    ).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [clientId, companyId, contractId]);

  const reviewed = statement !== null && reviewedStatement === statement;

  const save = async () => {
    if (!statement || !reviewed || !canSave || pending) return;
    setPending(true);
    setError("");
    try {
      const saved = await apiService.saveClientReconciliationVersion(clientId, { ...statement, reviewed });
      setVersions(previous => [saved, ...previous.filter(item => item.id !== saved.id)]);
      setReviewedStatement(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось сохранить итоговый акт.");
    } finally {
      setPending(false);
    }
  };

  const download = async (version: ClientReconciliationVersion) => {
    setError("");
    try {
      const file = await apiService.downloadClientReconciliationVersion(clientId, companyId, contractId, version.id);
      downloadBlob(file, `Акт-сверки-${version.periodTo}-${version.id.slice(0, 8)}.pdf`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось открыть сохранённый PDF.");
    }
  };

  const downloadSigned = async (caseId: number, documentId: number) => {
    setError("");
    try {
      const file = await apiService.downloadCaseDocument(caseId, documentId);
      downloadBlob(file.blob, file.fileName || "Подписанный-акт-сверки");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось открыть подписанный экземпляр.");
    }
  };

  const previewEmail = async (versionId: string) => {
    setEmailPending(true);
    setError("");
    try {
      const preview = await apiService.getClientReconciliationEmailPreview(clientId, companyId, contractId, versionId);
      setEmailPreview({ ...preview, versionId });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не удалось проверить адрес клиента.");
    } finally {
      setEmailPending(false);
    }
  };

  const refreshVersions = async () => {
    setVersions(await apiService.getClientReconciliationVersions(clientId, companyId, contractId, new AbortController().signal));
  };

  const refreshStatus = async () => {
    setEmailPending(true);
    setError("");
    try {
      await refreshVersions();
    } catch {
      setError("Не удалось обновить статус отправки.");
    } finally {
      setEmailPending(false);
    }
  };

  const sendEmail = async () => {
    if (!emailPreview || emailPending || !canSend) return;
    const { versionId, recipient, previousAttemptId } = emailPreview;
    setEmailPreview(null);
    setEmailPending(true);
    setError("");
    try {
      const delivery = await apiService.sendClientReconciliationEmail(clientId, companyId, contractId, versionId,
        createClientRequestId(), recipient, previousAttemptId);
      setVersions(previous => previous.map(item => item.id === versionId ? { ...item, emailDelivery: delivery } : item));
    } catch (failure) {
      await refreshVersions().catch(() => {});
      setError(failure instanceof Error ? failure.message : "Не удалось проверить результат отправки.");
    } finally {
      setEmailPending(false);
    }
  };

  return (
    <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
      <h3 className="text-sm font-semibold text-slate-900">Итоговый акт после возврата</h3>
      {canSave && statement ? (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <SystemCheckbox checked={reviewed} onChange={event => setReviewedStatement(event.target.checked ? statement : null)} />
            Проверил операции и сальдо по договору
          </label>
          <button type="button" className={buttonClass} disabled={pending || loading || !reviewed} onClick={() => void save()}>
            {pending ? "Сохраняю PDF…" : "Сохранить итоговый PDF"}
          </button>
        </div>
      ) : canSave ? (
        <p className="text-sm text-slate-600">Выберите период с поступлением и возвратом. Для итогового акта учтите все операции по договору и проверьте нулевое сальдо.</p>
      ) : null}
      {versions.length > 0 ? (
        <ul className="divide-y divide-slate-100">
          {versions.map(version => {
            const signedCaseId = version.signature?.documentCaseId;
            const signedDocumentId = version.signature?.documentId;
            return (
            <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                <span>{toRuDate(version.periodFrom)} – {toRuDate(version.periodTo)} · сохранён {toRuDate(version.preparedAtUtc)}</span>
                {version.emailDelivery ? (
                  <p role="status" className="text-xs text-slate-600">
                    {emailStateLabels[version.emailDelivery.state]} · {version.emailDelivery.recipient}
                  </p>
                ) : null}
                {version.signature?.recordedAtUtc ? (
                  <p role="status" className="text-xs text-emerald-700">Подписанный экземпляр приложен {toRuDate(version.signature.recordedAtUtc)}</p>
                ) : version.signature?.escalatedAtUtc ? (
                  <p role="status" className="text-xs text-amber-800">Срок подписи истёк. Задача передана на контроль {toRuDate(version.signature.escalatedAtUtc)}</p>
                ) : version.signature?.dueAtUtc ? (
                  <p className="text-xs text-slate-600">Подпись ожидается до {toRuDate(version.signature.dueAtUtc)}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass} onClick={() => void download(version)}>Скачать PDF</button>
                {signedCaseId && signedDocumentId && canReadSignature ? (
                  <button type="button" className={buttonClass}
                    onClick={() => void downloadSigned(signedCaseId, signedDocumentId)}>
                    Скачать подписанный экземпляр
                  </button>
                ) : canRecordSignature && !version.signature?.documentId ? (
                  <button type="button" className={buttonClass} onClick={() => setSignatureVersionId(version.id)}>Приложить подписанный акт</button>
                ) : null}
                {canSend && !signedDocumentId && (!version.emailDelivery || version.emailDelivery.state === "Unavailable") ? (
                  <button type="button" className={buttonClass} disabled={emailPending} onClick={() => void previewEmail(version.id)}>
                    {version.emailDelivery ? "Повторить отправку" : "Отправить по email"}
                  </button>
                ) : null}
                {version.emailDelivery?.state === "Sending" || version.emailDelivery?.state === "Uncertain" ? (
                  <button type="button" className={buttonClass} disabled={emailPending} onClick={() => void refreshStatus()}>
                    Обновить статус
                  </button>
                ) : null}
              </div>
              {signatureVersionId === version.id && canRecordSignature ? (
                <div className="basis-full">
                  <ReconciliationSignatureEditor clientId={clientId} companyId={companyId} contractId={contractId}
                    versionId={version.id} onClose={() => setSignatureVersionId(null)}
                    onSaved={signature => {
                      setVersions(previous => previous.map(item => item.id === version.id ? { ...item, signature } : item));
                      setSignatureVersionId(null);
                    }} />
                </div>
              ) : null}
            </li>
            );
          })}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
      <ConfirmDialog open={emailPreview !== null && canSend} title="Отправить итоговый акт"
        description={emailPreview ? `Сохранённый PDF за период с ${toRuDate(emailPreview.periodFrom)} по ${toRuDate(emailPreview.periodTo)} будет отправлен на ${emailPreview.recipient}.` : undefined}
        confirmLabel="Отправить" onConfirm={() => void sendEmail()} onCancel={() => setEmailPreview(null)} />
    </section>
  );
}
