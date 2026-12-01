import { useEffect, useState } from "react";
import { apiService } from "../../services/api";
import type { ClientReconciliationVersion, SaveClientReconciliationVersion } from "../../types";
import { toRuDate } from "../../utils/dateUtils";
import { downloadBlob } from "../../utils/downloadBlob";
import { SystemCheckbox } from "../ui/SystemCheckbox";

type Props = {
  clientId: number;
  companyId: number;
  contractId: number;
  canSave: boolean;
  statement: Omit<SaveClientReconciliationVersion, "reviewed"> | null;
};

const buttonClass = "rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";

export function ClientReconciliationVersions({ clientId, companyId, contractId, canSave, statement }: Props) {
  const [versions, setVersions] = useState<ClientReconciliationVersion[]>([]);
  const [reviewedStatement, setReviewedStatement] = useState<Props["statement"]>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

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
          {versions.map(version => (
            <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>{toRuDate(version.periodFrom)} – {toRuDate(version.periodTo)} · сохранён {toRuDate(version.preparedAtUtc)}</span>
              <button type="button" className={buttonClass} onClick={() => void download(version)}>Скачать PDF</button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
    </section>
  );
}
