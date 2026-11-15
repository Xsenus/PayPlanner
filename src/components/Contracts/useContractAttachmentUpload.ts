import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import { createClientRequestId } from '../../utils/clientRequestId';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';

const MAXIMUM_BYTES = 25 * 1024 * 1024;

export function useContractAttachmentUpload(contractId: number, scope: string, canEdit: boolean, onSaved: () => void) {
  const owner = useDocumentDeliveryOwner(scope);
  const [state, setState] = useState<{
    scope: string;
    selection: { file: File; key: string } | null;
    error: string | null;
  } | null>(null);
  const current = state?.scope === owner.scope && canEdit ? state : null;
  useEffect(() => { setState(null); }, [owner.scope]);

  const choose = (file?: File) => {
    if (!canEdit || owner.busy || !owner.capture()) return;
    const invalid = file && (file.size === 0 || file.size > MAXIMUM_BYTES);
    setState({
      scope: owner.scope,
      selection: file && !invalid ? { file, key: createClientRequestId() } : null,
      error: invalid ? 'Выберите непустой файл размером до 25 МБ.' : null,
    });
  };

  const submit = async () => {
    const selection = current?.selection;
    if (!selection) return;
    const operation = owner.begin('upload');
    if (!operation) return;
    setState({ scope: owner.scope, selection, error: null });
    try {
      const saved = await apiService.uploadContractAttachment(contractId, selection.file, selection.key);
      if (!operation.isCurrent()) return;
      const fileName = selection.file.name.replace(/\\/g, '/').split('/').at(-1)?.trim();
      if (!Number.isSafeInteger(saved?.id) || saved.id <= 0 || saved.sizeBytes !== selection.file.size
        || saved.fileName !== fileName) throw new Error('CRM не подтвердила сохранение файла.');
      setState(null);
      onSaved();
    } catch (error) {
      if (operation.isCurrent()) setState({
        scope: owner.scope,
        selection,
        error: extractDisplayErrorMessage(error, 'Не удалось загрузить файл.'),
      });
    } finally {
      operation.finish();
    }
  };

  return { file: current?.selection?.file, error: current?.error, busy: owner.busy, choose, submit };
}
