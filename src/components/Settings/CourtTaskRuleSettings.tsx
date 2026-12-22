import { useEffect, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import { apiService } from '../../services/api';
import type { CourtTaskRules } from '../../types/courtTaskRules';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { SystemCheckbox } from '../ui/SystemCheckbox';

const taskToggles = [
  ['preparationEnabled', 'Подготовка к заседанию'],
  ['attendanceEnabled', 'Участие в заседании'],
  ['compactHearingTitles', 'Краткие названия с клиентом и номером дела для заседаний и подготовки'],
  ['deadlinesEnabled', 'Процессуальные сроки'],
  ['appealsEnabled', 'Обжалование и контроль жалоб'],
  ['writsEnabled', 'Получение и подача исполнительных листов'],
  ['otherEnabled', 'Общий срок дела и подача иска'],
] as const;
const sourceToggles = [
  ['showHearingWizard', 'Открывать мастер при обнаружении неразобранных заседаний'],
  ['suggestHigherCourt', 'Предлагать поиск следующей инстанции'],
  ['syncLinkedInstances', 'Проверять также подтверждённые ссылки других инстанций'],
  ['protectScheduledHearings', 'Требовать ручной проверки, если будущее заседание исчезло или снова назначено после отмены'],
] as const;
const intervals = [
  ['preparationDays', 'Дней до заседания на подготовку', 'preparationEnabled'],
  ['appealFollowupDays', 'Дней после подачи жалобы до проверки', 'appealsEnabled'],
  ['writObtainDays', 'Дней до получения листа после вступления решения в силу', 'writsEnabled'],
  ['writSubmitDays', 'Дней на подачу полученного листа', 'writsEnabled'],
] as const;

function validated(data: CourtTaskRules) {
  if (!data || typeof data.version !== 'string'
    || [...taskToggles, ...sourceToggles].some(([field]) => typeof data[field] !== 'boolean')
    || intervals.some(([field]) => !Number.isInteger(data[field]) || data[field] < 1 || data[field] > 90)) {
    throw new Error('Сервер не подтвердил правила судебных задач. Обновите настройки.');
  }
  return data;
}

export function CourtTaskRuleSettings() {
  const [draft, setDraft] = useState<CourtTaskRules | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const current = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const request = ++current.current;
    setDraft(null); setSaved(false); setError('');
    const load = async () => {
      try {
        const result = await apiService.getCourtTaskRules(controller.signal);
        if (request === current.current) setDraft(validated(result));
      } catch (e) {
        if (request === current.current) setError(extractDisplayErrorMessage(e, 'Не удалось загрузить правила судебных задач.'));
      }
    };
    void load();
    return () => { current.current = request + 1; controller.abort(); };
  }, [revision]);

  const save = async () => {
    if (!draft || writing.current) return;
    const request = current.current;
    writing.current = true;
    setBusy(true); setSaved(false); setError('');
    try {
      if (intervals.some(([key]) => !Number.isInteger(draft[key]) || draft[key] < 1 || draft[key] > 90))
        throw new Error('Введите целые сроки от 1 до 90 дней.');
      const result = validated(await apiService.saveCourtTaskRules(validated(draft)));
      if (request !== current.current) return;
      if (result.version === draft.version) throw new Error('Изменение не подтверждено. Проверьте сохранённые правила.');
      setDraft(result); setSaved(true);
    } catch (e) {
      if (request === current.current) setError(extractDisplayErrorMessage(e, 'Не удалось сохранить правила судебных задач.'));
    } finally {
      writing.current = false;
      if (request === current.current) setBusy(false);
    }
  };

  return <section aria-labelledby="court-rules-title" className="rounded-xl border border-slate-200 bg-white p-3 text-sm lg:p-4">
    <h3 id="court-rules-title" className="font-semibold text-slate-900">Судебные задачи и инстанции</h3>
    <p className="mt-1 text-xs text-slate-600">Правила действуют для всей организации при следующей проверке дела. Перед включением проверьте ручные задачи в мастере. Расписание обновления источников задаётся отдельно.</p>
    {error && <div role="alert" className="mt-3 text-red-700">{error}{' '}
      <button type="button" disabled={busy} className="underline" onClick={() => setRevision(x => x + 1)}>Загрузить сохранённые правила</button>
    </div>}
    {!draft && !error && <p role="status">Загрузка правил…</p>}
    {draft && <>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <fieldset disabled={busy} className="space-y-2">
          <legend className="font-medium">Создавать автоматически</legend>
          {taskToggles.map(([field, label]) => <label key={field} className="flex items-center gap-2">
            <SystemCheckbox checked={draft[field]} onChange={e => { setDraft({ ...draft, [field]: e.target.checked }); setSaved(false); }} />
            {label}
          </label>)}
        </fieldset>
        <fieldset disabled={busy} className="space-y-2">
          <legend className="font-medium">Сроки в днях от 1 до 90</legend>
          {intervals.map(([field, label, requires]) => <label key={field} className="flex items-center justify-between gap-2">{label}
            <input type="number" min={1} max={90} step={1} required disabled={!draft[requires] && Number.isInteger(draft[field]) && draft[field] >= 1 && draft[field] <= 90} value={Number.isNaN(draft[field]) ? '' : draft[field]}
              className="w-20 rounded-lg border border-slate-300 px-2 py-1 disabled:bg-slate-100"
              onChange={e => { setDraft({ ...draft, [field]: e.target.valueAsNumber }); setSaved(false); }} />
          </label>)}
        </fieldset>
      </div>
      <fieldset disabled={busy} className="mt-4 space-y-2 border-t pt-3">
        <legend className="font-medium">Подсказки и проверка источников</legend>
        {sourceToggles.map(([field, label]) => <label key={field} className="flex items-center gap-2">
          <SystemCheckbox checked={draft[field]} onChange={e => { setDraft({ ...draft, [field]: e.target.checked }); setSaved(false); }} />
          {label}
        </label>)}
      </fieldset>
      <p className="mt-2 text-xs text-slate-600">
        При включённой защите спорное обновление откладывается. Сначала сравните данные с сайтом суда.
        Ручная проверка источника в деле применит его текущие данные.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-white disabled:opacity-60">
          <Save className="h-4 w-4" />{busy ? 'Сохранение…' : 'Сохранить правила задач'}
        </button>
        {saved && <span role="status" className="text-emerald-700">Правила судебных задач сохранены.</span>}
      </div>
    </>}
  </section>;
}
