import { useCallback, useMemo, useState } from "react";
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from "../../hooks/useDocumentDeliveryOwner";
import { apiService } from "../../services/api";
import type { ClientReconciliationSignature, ContractTerminationConfirmation } from "../../types";
import { extractDisplayErrorMessage } from "../../utils/errorUtils";
import { ContractTerminationEvidencePicker } from "../Contracts/ContractTerminationEvidencePicker";
import { SystemCheckbox } from "../ui/SystemCheckbox";

type Props = {
  clientId: number;
  companyId: number;
  contractId: number;
  versionId: string;
  onSaved: (signature: ClientReconciliationSignature) => void;
  onClose: () => void;
};

export function ReconciliationSignatureEditor({ clientId, companyId, contractId, versionId, onSaved, onClose }: Props) {
  const { capture, begin, busy } = useDocumentDeliveryOwner(`reconciliation-signature:${clientId}:${companyId}:${contractId}:${versionId}`);
  const owner = useMemo(() => capture(), [capture]);
  const readCases = useCallback((search: string, page: number, signal: AbortSignal) =>
    apiService.getReconciliationSignatureCases(clientId, companyId, contractId, versionId, search, page, signal),
  [clientId, companyId, contractId, versionId]);
  const [selected, setSelected] = useState<{ proof: ContractTerminationConfirmation; owner: DocumentDeliveryRead } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const proof = selected?.owner.isCurrent() ? selected.proof : null;

  const save = async () => {
    if (!proof || !confirmed) return;
    const operation = begin("signature");
    if (!operation) return;
    setError("");
    try {
      const saved = await apiService.recordReconciliationSignature(clientId, companyId, contractId,
        versionId, proof.caseId, proof.id, proof.version);
      if (operation.isCurrent()) onSaved(saved);
    } catch (failure) {
      if (operation.isCurrent()) setError(extractDisplayErrorMessage(failure, "Не удалось приложить подписанный акт."));
    } finally { operation.finish(); }
  };

  if (!owner) return null;
  if (!proof) return (
    <ContractTerminationEvidencePicker contractId={contractId} owner={owner} readCases={readCases} signedReconciliation
      onSelect={file => { setSelected({ proof: file, owner }); setConfirmed(false); }} onClose={onClose} />
  );
  return (
    <div className="space-y-2 border-t border-slate-200 pt-2 text-sm">
      <p>{proof.fileName} · {proof.caseTitle}</p>
      <label className="flex items-center gap-2">
        <SystemCheckbox checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
        Подтверждаю, что клиент подписал эту версию акта без разногласий
      </label>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white disabled:opacity-50"
          disabled={!confirmed || busy} onClick={() => void save()}>
          {busy ? "Сохраняю…" : "Сохранить подписанный экземпляр"}
        </button>
        <button type="button" disabled={busy} onClick={() => { setSelected(null); setConfirmed(false); setError(""); }}>
          Выбрать другой файл
        </button>
        <button type="button" disabled={busy} onClick={onClose}>Отмена</button>
      </div>
      {error ? <p role="alert" className="text-rose-700">{error}</p> : null}
    </div>
  );
}
