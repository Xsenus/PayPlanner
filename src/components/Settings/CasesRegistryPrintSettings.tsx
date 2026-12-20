import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { SystemCheckbox } from '../ui/SystemCheckbox';

const printSections = {
  registry: {
    scope: 'cases-registry-print',
    title: 'Печать реестра дел',
    noun: 'реестра',
    label: 'Показывать строку «Сформировано» с датой и временем',
    description: 'По умолчанию строка включена. Настройка действует для всех пользователей при новой печати реестра и выгрузке в PDF и Excel. Даты дел, CSV и ранее созданные файлы не меняются.',
    load: (signal: AbortSignal) => apiService.getCasesRegistryPrintSettings({ signal }),
    save: (showGeneratedAt: boolean) => apiService.updateCasesRegistryPrintSettings({ showGeneratedAt }),
  },
  planning: {
    scope: 'tasks-planning-print',
    title: 'Печать планинга задач',
    noun: 'планинга',
    label: 'Показывать дату и время формирования в планинге',
    description: 'По умолчанию дата формирования включена. Настройка общая для всех пользователей. Она действует только на новые планы задач в HTML, PDF и Word. Сроки задач, отметки о просрочке, отбор и ранее созданные файлы не меняются.',
    load: (signal: AbortSignal) => apiService.getTaskPlanningPrintSettings({ signal }),
    save: (showGeneratedAt: boolean) => apiService.updateTaskPlanningPrintSettings({ showGeneratedAt }),
  },
};

export function CasesRegistryPrintSettings() {
  return <GeneratedAtPrintSettings section="registry" />;
}

export function TaskPlanningPrintSettings() {
  return <GeneratedAtPrintSettings section="planning" />;
}

function GeneratedAtPrintSettings({ section }: { section: keyof typeof printSections }) {
  const config = printSections[section];
  const { scope, capture, begin, busy } = useDocumentDeliveryOwner(config.scope);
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
    void config.load(controller.signal).then(response => {
      if (controller.signal.aborted || !owner.isCurrent()) return;
      if (typeof response?.showGeneratedAt !== 'boolean') throw new Error(`Не удалось проверить настройку печати ${config.noun}.`);
      setValues({ scope, saved: response.showGeneratedAt, draft: response.showGeneratedAt });
    }).catch(reason => {
      if (!controller.signal.aborted && owner.isCurrent())
        setError(extractDisplayErrorMessage(reason, `Не удалось загрузить настройку печати ${config.noun}.`));
    });
    return () => controller.abort();
  }, [capture, scope, reload, config]);

  const save = async () => {
    if (!current || current.saved === current.draft) return;
    const operation = begin('save');
    if (!operation) return;
    setError('');
    setSaved(false);
    try {
      const response = await config.save(current.draft);
      if (!operation.isCurrent()) return;
      if (response?.showGeneratedAt !== current.draft) throw new Error(`Сервер не подтвердил изменение настройки печати ${config.noun}.`);
      setValues({ ...current, saved: current.draft });
      setSaved(true);
    } catch (reason) {
      if (!operation.isCurrent()) return;
      if (isHttpErrorStatus(reason, 401) || isHttpErrorStatus(reason, 403)) setValues(null);
      setError(extractDisplayErrorMessage(reason, `Не удалось сохранить настройку печати ${config.noun}.`));
    } finally {
      operation.finish();
    }
  };

  return (
    <section aria-label={config.title} className="space-y-2 rounded-xl border border-gray-200 bg-white p-3 text-sm">
      <h4 className="font-semibold text-gray-900">{config.title}</h4>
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
            {config.label}
          </label>
          <button type="button" onClick={() => void save()} disabled={busy || current.saved === current.draft}
            className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {busy ? 'Сохранение…' : `Сохранить настройку ${config.noun}`}
          </button>
        </div>
      ) : error ? (
        <button type="button" className="rounded-lg border px-3 py-1" onClick={() => setReload(value => value + 1)}>
          Повторить загрузку
        </button>
      ) : <p role="status">Загрузка настройки печати…</p>}
      <p className="text-xs text-gray-600">
        {config.description}
      </p>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {saved && <p role="status" className="text-emerald-700">{`Настройка печати ${config.noun} сохранена.`}</p>}
    </section>
  );
}
