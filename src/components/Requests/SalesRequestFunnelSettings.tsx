import { useState } from 'react';

import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import { SOURCE_LABELS, TYPE_LABELS, money } from './salesRequestLabels';
import type { SalesRequestSource, SalesRequestStatusItem, SalesRequestType } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';

interface SalesRequestFunnelSettingsProps {
  statuses: SalesRequestStatusItem[];
  assignees: TaskJournalAssignee[];
  onChanged: () => void;
}

const FINAL_LABELS: Record<string, string> = { None: '', Success: ' · финал: успех', Failure: ' · финал: провал' };

type RuleDraft = { title: string; assigneeUserId: string; dueInMinutes: string; amount: string; source: string; requestType: string };

const SOURCES = Object.entries(SOURCE_LABELS);
const TYPES = Object.entries(TYPE_LABELS);
const MAX_MINUTES = 365 * 24 * 60;
const MAX_RULES = 20;
const validMinutes = (text: string) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= MAX_MINUTES;

function asDraft(rule: SalesRequestStatusItem['rules'][number]): RuleDraft {
  return {
    title: rule.title,
    assigneeUserId: rule.assigneeUserId ? String(rule.assigneeUserId) : '',
    dueInMinutes: String(rule.dueInMinutes),
    amount: rule.amountGreaterThan == null ? '' : String(rule.amountGreaterThan),
    source: rule.source ?? '',
    requestType: rule.requestType ?? '',
  };
}

function validateRule(rule: RuleDraft) {
  if (!rule.title.trim() || rule.title.trim().length > 300) return 'Укажите текст задачи длиной до 300 символов.';
  if (!validMinutes(rule.dueInMinutes)) return 'Срок задачи должен быть целым числом от 1 до 525 600 минут.';
  if (rule.amount !== '' && (!/^\d+(?:[.,]\d+)?$/.test(rule.amount) || !Number.isFinite(Number(rule.amount.replace(',', '.'))))) {
    return 'Укажите неотрицательный порог суммы или оставьте поле пустым.';
  }
  return '';
}

function canAdvanceTo(from: number, target: SalesRequestStatusItem, statuses: Map<number, SalesRequestStatusItem>) {
  if (target.finalKind !== 'None') return false;
  const seen = new Set([from]);
  let step: SalesRequestStatusItem | undefined = target;
  while (step) {
    if (seen.has(step.id)) return false;
    seen.add(step.id);
    step = step.autoAdvanceToStatusId ? statuses.get(step.autoAdvanceToStatusId) : undefined;
  }
  return true;
}

function RulesOverview({ statuses, assignees }: Pick<SalesRequestFunnelSettingsProps, 'statuses' | 'assignees'>) {
  const [type, setType] = useState('');
  const people = new Map(assignees.map((item) => [item.id, item.name]));
  const rows = statuses.flatMap((stage) => stage.rules
    .filter((rule) => !type || !rule.requestType || rule.requestType === type)
    .map((rule) => ({ stage, rule })));
  return (
    <div className="mt-2 space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Правила для типа заявки" className="rounded-lg border border-slate-300 px-2 py-1" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">Все типы заявок</option>
          {TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <span className="text-xs text-slate-600">Показаны сохранённые правила, включая общие для всех типов.</span>
      </div>
      {rows.length ? (
        <div className="max-h-72 overflow-auto">
          <table aria-label="Сохранённые правила воронки" className="w-full text-left">
            <thead className="sticky top-0 bg-slate-50 text-slate-600">
              <tr><th className="p-1">Этап</th><th className="p-1">Задача</th><th className="p-1">Условия</th><th className="p-1">Исполнитель</th><th className="p-1">Срок</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(({ stage, rule }) => (
                <tr key={rule.id}>
                  <td className="p-1">{stage.title}</td>
                  <td className="max-w-xs p-1 [overflow-wrap:anywhere]">{rule.title}</td>
                  <td className="p-1">
                    {rule.requestType ? TYPE_LABELS[rule.requestType as SalesRequestType] ?? rule.requestType : 'Любой тип'}
                    {rule.source ? ` · ${SOURCE_LABELS[rule.source as SalesRequestSource] ?? rule.source}` : ''}
                    {rule.amountGreaterThan != null ? ` · сумма > ${money(rule.amountGreaterThan)} ₽` : ''}
                  </td>
                  <td className="p-1">{rule.assigneeUserId ? people.get(rule.assigneeUserId) ?? `№${rule.assigneeUserId}` : 'Ответственный по заявке'}</td>
                  <td className="p-1">{rule.dueInMinutes} мин</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-slate-600">Правил для выбранного типа нет.</p>}
    </div>
  );
}

/**
 * Настройка воронки заявок (только администратор): названия статусов, новые статусы и правила
 * «при входе в статус создать задачу». Изменения действуют на будущие переходы, созданные задачи не меняются.
 */
export function SalesRequestFunnelSettings({ statuses, assignees, onChanged }: SalesRequestFunnelSettingsProps) {
  const toast = useToast();
  const owner = useAsyncOperationOwner('request-funnel');
  const [overview, setOverview] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const statusMap = new Map(statuses.map((item) => [item.id, item]));
  const [openId, setOpenId] = useState<number | null>(null);
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, failure: string) => {
    const epoch = owner.capture();
    setBusy(true);
    try {
      await action();
      if (owner.isCurrent(epoch)) onChanged();
    } catch (error) {
      if (owner.isCurrent(epoch)) toast.error(extractDisplayErrorMessage(error, failure), 'Заявки');
    } finally {
      setBusy(false);
    }
  };

  const open = (status: SalesRequestStatusItem) => {
    setOpenId(status.id);
    setTemplateId('');
    setRules(status.rules.map(asDraft));
  };

  const updateRule = (index: number, patch: Partial<RuleDraft>) =>
    setRules((prev) => prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));

  const invalidRule = rules.map(validateRule).find(Boolean);
  const templates = statuses.filter((stage) => stage.id !== openId && stage.rules.length > 0);
  const template = templates.find((stage) => stage.id === Number(templateId));
  const tooMany = rules.length + (template?.rules.length ?? 0) > MAX_RULES;
  const copyTemplate = () => {
    if (!template || tooMany || busy) return;
    setRules((draft) => [...draft, ...template.rules.map((rule) => ({ ...asDraft(rule), assigneeUserId: '' }))]);
    setTemplateId('');
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3" data-testid="sales-request-funnel-settings">
      <h2 className="font-semibold text-slate-900">Настройка воронки</h2>
      <p className="text-xs text-slate-500">Правила действуют на будущие переходы. Без исполнителя задача ставится на ответственного по заявке.</p>
      <button type="button" aria-pressed={overview} className="mt-2 rounded-lg border border-slate-300 px-2 py-1 text-sm aria-pressed:bg-blue-50"
        onClick={() => setOverview(!overview)}>Общий список правил</button>
      {overview ? <RulesOverview statuses={statuses} assignees={assignees} /> : null}
      <ul className="mt-2 grid gap-2 text-sm md:grid-cols-2 xl:grid-cols-3">
        {statuses.map((status) => (
          <li key={status.id} className={`min-w-0 rounded-lg border border-slate-200 p-2 ${openId === status.id ? 'col-span-full' : ''}`}>
            <div className="flex items-center justify-between gap-2">
              <button type="button" disabled={busy} aria-expanded={openId === status.id} className="text-left font-medium text-slate-800 hover:underline" onClick={() => (openId === status.id ? setOpenId(null) : open(status))}>
                {status.title}
                <span className="text-xs font-normal text-slate-500">{FINAL_LABELS[status.finalKind]} · правил: {status.rules.length}</span>
              </button>
            </div>
            {openId === status.id ? (
              <fieldset disabled={busy} className="mt-2 min-w-0 space-y-2">
                {rules.map((rule, index) => (
                  <div key={index} className="flex flex-wrap items-center gap-2">
                    <input aria-label="Текст задачи правила" value={rule.title} onChange={(event) => updateRule(index, { title: event.target.value })} className="w-64 max-w-full rounded-lg border border-slate-300 px-2 py-1" />
                    <select aria-label="Исполнитель правила" value={rule.assigneeUserId} onChange={(event) => updateRule(index, { assigneeUserId: event.target.value })} className="rounded-lg border border-slate-300 px-2 py-1">
                      <option value="">Ответственный по заявке</option>
                      {rule.assigneeUserId && !assignees.some((item) => item.id === Number(rule.assigneeUserId)) ? (
                        <option value={rule.assigneeUserId}>№{rule.assigneeUserId} (нет в списке)</option>
                      ) : null}
                      {assignees.map((item) => (
                        <option key={item.id} value={item.id}>{item.name}</option>
                      ))}
                    </select>
                    <input aria-label="Срок в минутах" inputMode="numeric" value={rule.dueInMinutes} onChange={(event) => updateRule(index, { dueInMinutes: event.target.value })} className="w-24 rounded-lg border border-slate-300 px-2 py-1" />
                    <span className="text-xs text-slate-500">мин</span>
                    <input aria-label="Условие: сумма больше" placeholder="сумма >" inputMode="decimal" value={rule.amount} onChange={(event) => updateRule(index, { amount: event.target.value })} className="w-24 rounded-lg border border-slate-300 px-2 py-1" />
                    <select aria-label="Условие: источник" value={rule.source} onChange={(event) => updateRule(index, { source: event.target.value })} className="rounded-lg border border-slate-300 px-2 py-1">
                      <option value="">любой источник</option>
                      {SOURCES.map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                    <select aria-label="Условие: тип" value={rule.requestType} onChange={(event) => updateRule(index, { requestType: event.target.value })} className="rounded-lg border border-slate-300 px-2 py-1">
                      <option value="">любой тип</option>
                      {TYPES.map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                    <button type="button" className="text-rose-600" onClick={() => setRules((prev) => prev.filter((_, i) => i !== index))}>Удалить</button>
                  </div>
                ))}
                {status.finalKind === 'None' ? (
                  <label className="flex flex-wrap items-center gap-2">
                    Лимит времени на этап (SLA), мин
                    <input
                      aria-label="SLA в минутах"
                      inputMode="numeric"
                      defaultValue={status.slaMinutes ?? ''}
                      disabled={busy}
                      onBlur={(event) => {
                        const value = Number(event.target.value);
                        if (event.target.value === '' && status.slaMinutes) {
                          void run(async () => { await apiService.saveSalesRequestStatus(status.id, { clearSla: true }); }, 'Не удалось сохранить SLA.');
                        } else if (event.target.value !== '' && !validMinutes(event.target.value)) {
                          event.target.value = String(status.slaMinutes ?? '');
                          toast.error('Лимит этапа должен быть целым числом от 1 до 525 600 минут.', 'Заявки');
                        } else if (value >= 1 && value !== status.slaMinutes) {
                          void run(async () => { await apiService.saveSalesRequestStatus(status.id, { slaMinutes: value }); }, 'Не удалось сохранить SLA.');
                        }
                      }}
                      className="w-24 rounded-lg border border-slate-300 px-2 py-1"
                    />
                  </label>
                ) : null}
                {status.finalKind === 'None' ? (
                  <label className="flex flex-wrap items-center gap-2">
                    После выполнения всех задач этапа перейти в
                    <select
                      aria-label="Автопереход"
                      value={status.autoAdvanceToStatusId ?? ''}
                      disabled={busy}
                      onChange={(event) =>
                        void run(async () => {
                          await apiService.saveSalesRequestStatus(
                            status.id,
                            event.target.value ? { autoAdvanceToStatusId: Number(event.target.value) } : { clearAutoAdvance: true },
                          );
                        }, 'Не удалось сохранить автопереход.')
                      }
                      className="rounded-lg border border-slate-300 px-2 py-1"
                    >
                      <option value="">не переходить</option>
                      {statuses
                        .filter((item) => canAdvanceTo(status.id, item, statusMap))
                        .map((item) => (
                          <option key={item.id} value={item.id}>{item.title}</option>
                        ))}
                    </select>
                  </label>
                ) : null}
                {templates.length ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Шаблон правил из этапа" className="max-w-full rounded-lg border border-slate-300 px-2 py-1" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
                      <option value="">Использовать другой этап как шаблон</option>
                      {templates.map((stage) => <option key={stage.id} value={stage.id}>{stage.title} ({stage.rules.length})</option>)}
                    </select>
                    <button type="button" disabled={!template || tooMany} className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50" onClick={copyTemplate}>Добавить из шаблона</button>
                    {template ? <p className="text-xs text-slate-600">Задачи добавятся к текущим правилам с прежними сроками и условиями. Исполнителем станет ответственный по заявке. Проверьте список перед сохранением.</p> : null}
                  </div>
                ) : null}
                {invalidRule ? <p role="alert" className="text-rose-700">{invalidRule}</p> : null}
                {tooMany || rules.length >= MAX_RULES ? <p role="status" className="text-slate-600">На одном этапе может быть не больше 20 правил.</p> : null}
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={rules.length >= MAX_RULES} className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50" onClick={() => setRules((prev) => [...prev, { title: '', assigneeUserId: '', dueInMinutes: '60', amount: '', source: '', requestType: '' }])}>+ Правило</button>
                  <button
                    type="button"
                    disabled={busy || Boolean(invalidRule)}
                    className="rounded-lg bg-blue-600 px-2 py-1 text-white disabled:opacity-50"
                    onClick={() =>
                      void run(async () => {
                        await apiService.replaceSalesRequestRules(
                          status.id,
                          rules.map((rule) => ({
                            title: rule.title.trim(),
                            assigneeUserId: rule.assigneeUserId ? Number(rule.assigneeUserId) : null,
                            dueInMinutes: Number(rule.dueInMinutes),
                            amountGreaterThan: rule.amount ? Number(rule.amount.replace(',', '.')) : null,
                            source: rule.source || null,
                            requestType: rule.requestType || null,
                          })),
                        );
                        setOpenId(null);
                      }, 'Не удалось сохранить правила.')
                    }
                  >
                    Сохранить правила
                  </button>
                </div>
              </fieldset>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        <input aria-label="Название нового статуса" placeholder="Новый статус воронки" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} className="w-64 max-w-full rounded-lg border border-slate-300 px-2 py-1" />
        <button
          type="button"
          disabled={busy || newTitle.trim() === ''}
          className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50"
          onClick={() =>
            void run(async () => {
              await apiService.saveSalesRequestStatus(null, { title: newTitle.trim() });
              setNewTitle('');
            }, 'Не удалось добавить статус.')
          }
        >
          Добавить статус
        </button>
      </div>
    </div>
  );
}
