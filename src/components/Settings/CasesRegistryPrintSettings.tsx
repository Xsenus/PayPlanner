import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { SystemCheckbox } from '../ui/SystemCheckbox';

export function CasesRegistryPrintSettings() {
  const { scope, capture, begin, busy } = useDocumentDeliveryOwner('cases-registry-print');
  const [reload, setReload] = useState(0);
  const [values, setValues] = useState<{ scope: string; saved: boolean; draft: boolean } | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const current = values?.scope === scope ? values : null;

  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    setValues(null);
    setSaved(false);
    setError('');
    void apiService.getCasesRegistryPrintSettings({ signal: controller.signal }).then(response => {
      if (controller.signal.aborted || !owner.isCurrent()) return;
      if (typeof response?.showGeneratedAt !== 'boolean') throw new Error('Не удалось проверить настройку печати реестра.');
      setValues({ scope, saved: response.showGeneratedAt, draft: response.showGeneratedAt });
    }).catch(reason => {
      if (!controller.signal.aborted && owner.isCurrent())
        setError(extractDisplayErrorMessage(reason, 'Не удалось загрузить настройку печати реестра.'));
    });
    return () => controller.abort();
  }, [capture, scope, reload]);

  const save = async () => {
    if (!current || current.saved === current.draft) return;
    const operation = begin('save');
    if (!operation) return;
    setError('');
    setSaved(false);
    try {
      const response = await apiService.updateCasesRegistryPrintSettings({ showGeneratedAt: current.draft });
      if (!operation.isCurrent()) return;
      if (response?.showGeneratedAt !== current.draft) throw new Error('Сервер не подтвердил изменение настройки печати реестра.');
      setValues({ ...current, saved: current.draft });
      setSaved(true);
    } catch (reason) {
      if (!operation.isCurrent()) return;
      if (isHttpErrorStatus(reason, 401) || isHttpErrorStatus(reason, 403)) setValues(null);
      setError(extractDisplayErrorMessage(reason, 'Не удалось сохранить настройку печати реестра.'));
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-label="Печать реестра дел" className="space-y-2 rounded-xl border border-gray-200 bg-white p-3 text-sm">
      <h4 className="font-semibold text-gray-900">Печать реестра дел</h4>
      {current ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 font-medium text-gray-800">
            <SystemCheckbox
              type="checkbox" checked={current.draft} disabled={busy}
              onChange={event => {
                setValues({ ...current, draft: event.target.checked });
                setSaved(false);
                setError('');
              }}
            />
            Показывать строку «Сформировано» с датой и временем
          </label>
          <button type="button" onClick={() => void save()} disabled={busy || current.saved === current.draft}
            className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {busy ? 'Сохранение…' : 'Сохранить настройку реестра'}
          </button>
        </div>
      ) : error ? (
        <button type="button" className="rounded-lg border px-3 py-1" onClick={() => setReload(value => value + 1)}>
          Повторить загрузку
        </button>
      ) : <p role="status">Загрузка настройки печати…</p>}
      <p className="text-xs text-gray-600">
        По умолчанию строка включена. Настройка действует для всех пользователей при новой печати реестра и выгрузке в PDF и Excel.
        Даты дел, CSV и ранее созданные файлы не меняются.
      </p>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {saved && <p role="status" className="text-emerald-700">Настройка печати реестра сохранена.</p>}
    </section>
  );
}
