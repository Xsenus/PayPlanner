import { useState } from 'react';

import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import type { SalesRequestFinalKind, SalesRequestStatusItem } from '../../types';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';

interface SalesRequestFunnelSettingsProps {
  statuses: SalesRequestStatusItem[];
  assignees: TaskJournalAssignee[];
  onChanged: () => void;
  onStageSaved: (status: SalesRequestStatusItem) => void;
}

const STAGE_TYPES: Record<SalesRequestFinalKind, string> = {
  None: 'Рабочий этап', Success: 'Закрытие с результатом', Failure: 'Закрытие без результата',
};
const STAGE_TYPE_HELP: Record<SalesRequestFinalKind, string> = {
  None: 'Заявка остаётся в работе.',
  Success: 'Для закрытия потребуется подтверждённая оплата. Если у заявки ещё нет дела, оно будет создано при закрытии.',
  Failure: 'Заявка закроется без подтверждения оплаты. Незавершённые задачи обрабатываются по правилам закрытия заявки.',
};

type RuleDraft = { title: string; assigneeUserId: string; dueInMinutes: string; amount: string; source: string; requestType: string };

const SOURCES: Array<[string, string]> = [['Call', 'Звонок'], ['Max', 'Макс'], ['Avito', 'Авито'], ['Site', 'Сайт'], ['Other', 'Другое']];
const TYPES: Array<[string, string]> = [['New', 'Новый'], ['Fixed', 'Фиксированный'], ['PerCase', 'По факту']];

/**
 * Настройка воронки заявок (только администратор): названия статусов, новые статусы и правила
 * «при входе в статус создать задачу». Изменения действуют на будущие переходы, созданные задачи не меняются.
 */
export function SalesRequestFunnelSettings({ statuses, assignees, onChanged, onStageSaved }: SalesRequestFunnelSettingsProps) {
  const toast = useToast();
  const [openId, setOpenId] = useState<number | null>(null);
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [newFinalKind, setNewFinalKind] = useState<SalesRequestFinalKind>('None');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, failure), 'Заявки');
    } finally {
      setBusy(false);
    }
  };

  const open = (status: SalesRequestStatusItem) => {
    setOpenId(status.id);
    setRules(
      status.rules.map((rule) => ({
        title: rule.title,
        assigneeUserId: rule.assigneeUserId ? String(rule.assigneeUserId) : '',
        dueInMinutes: String(rule.dueInMinutes),
        amount: rule.amountGreaterThan ? String(rule.amountGreaterThan) : '',
        source: rule.source ?? '',
        requestType: rule.requestType ?? '',
      })),
    );
  };

  const updateRule = (index: number, patch: Partial<RuleDraft>) =>
    setRules((prev) => prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));

  const rulesValid = rules.every((rule) => rule.title.trim() !== '' && Number(rule.dueInMinutes) >= 1 && (rule.amount === '' || Number(rule.amount.replace(',', '.')) >= 0));

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3" data-testid="sales-request-funnel-settings">
      <h2 className="font-semibold text-slate-900">Настройка воронки</h2>
      <p className="text-xs text-slate-500">Правила действуют на будущие переходы. Без исполнителя задача ставится на ответственного по заявке.</p>
      <ul className="mt-2 space-y-2 text-sm">
        {statuses.map((status) => (
          <li key={status.id} className="rounded-lg border border-slate-100 p-2">
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="text-left font-medium text-slate-800 hover:underline" onClick={() => (openId === status.id ? setOpenId(null) : open(status))}>
                {status.title}
                {status.isActive === false && <span className="text-xs font-normal text-slate-500"> · отключён</span>}
                <span className="text-xs font-normal text-slate-500">{status.finalKind !== 'None' ? ` · ${STAGE_TYPES[status.finalKind]}` : ''} · правил: {status.rules.length}</span>
              </button>
            </div>
            {openId === status.id ? (
              <div className="mt-2 space-y-2">
                <button type="button" disabled={busy} className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50"
                  onClick={() => void run(async () => {
                    onStageSaved(await apiService.saveSalesRequestStatus(status.id, { isActive: status.isActive === false }));
                  }, 'Не удалось изменить доступность этапа.')}>
                  {status.isActive === false ? 'Включить этап' : 'Отключить этап'}
                </button>
                <form key={status.title} className="flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault();
                  if (busy) return;
                  const title = String(new FormData(event.currentTarget).get('stageTitle') ?? '').trim();
                  if (!title || title.length > 100 || title === status.title) return;
                  void run(async () => {
                    onStageSaved(await apiService.saveSalesRequestStatus(status.id, { title }));
                  }, 'Не удалось сохранить название этапа.');
                }}>
                  <label className="grid min-w-0 gap-1">
                    Название этапа
                    <input name="stageTitle" required maxLength={100} defaultValue={status.title} disabled={busy}
                      className="w-64 max-w-full rounded-lg border border-slate-300 px-2 py-1" />
                  </label>
                  <button type="submit" disabled={busy}
                    className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Сохранить название</button>
                </form>
                <form key={status.sortOrder} className="flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault();
                  if (busy) return;
                  const rawOrder = new FormData(event.currentTarget).get('stageOrder');
                  if (typeof rawOrder !== 'string' || rawOrder.trim() === '') return;
                  const sortOrder = Number(rawOrder);
                  if (!Number.isInteger(sortOrder) || sortOrder < -2147483648 || sortOrder > 2147483647
                    || sortOrder === status.sortOrder) return;
                  void run(async () => {
                    onStageSaved(await apiService.saveSalesRequestStatus(status.id, { sortOrder }));
                  }, 'Не удалось сохранить порядок этапа.');
                }}>
                  <label className="grid gap-1">
                    Порядок этапа
                    <input name="stageOrder" type="number" step={1} min={-2147483648} max={2147483647}
                      required defaultValue={status.sortOrder} disabled={busy}
                      className="w-28 rounded-lg border border-slate-300 px-2 py-1" />
                  </label>
                  <button type="submit" disabled={busy}
                    className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Сохранить порядок</button>
                </form>
                <p className="text-xs text-slate-500">Меньшее число ставит этап раньше. Новые заявки начинают с первого рабочего этапа.</p>
                {rules.map((rule, index) => (
                  <div key={index} className="flex flex-wrap items-center gap-2">
                    <input aria-label="Текст задачи правила" value={rule.title} onChange={(event) => updateRule(index, { title: event.target.value })} className="w-64 rounded-lg border border-slate-300 px-2 py-1" />
                    <select aria-label="Исполнитель правила" value={rule.assigneeUserId} onChange={(event) => updateRule(index, { assigneeUserId: event.target.value })} className="rounded-lg border border-slate-300 px-2 py-1">
                      <option value="">Ответственный по заявке</option>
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
                        .filter((item) => item.id !== status.id && (item.isActive !== false || item.id === status.autoAdvanceToStatusId))
                        .map((item) => (
                          <option key={item.id} value={item.id}>{item.title}</option>
                        ))}
                    </select>
                  </label>
                ) : null}
                <div className="flex gap-2">
                  <button type="button" className="rounded-lg border border-slate-200 px-2 py-1" onClick={() => setRules((prev) => [...prev, { title: '', assigneeUserId: '', dueInMinutes: '60', amount: '', source: '', requestType: '' }])}>+ Правило</button>
                  <button
                    type="button"
                    disabled={busy || !rulesValid}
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
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <form className="mt-3 space-y-1 text-sm" onSubmit={event => {
        event.preventDefault();
        const title = newTitle.trim();
        if (busy || !title || title.length > 100) return;
        void run(async () => {
          onStageSaved(await apiService.saveSalesRequestStatus(null, { title, finalKind: newFinalKind }));
          setNewTitle('');
          setNewFinalKind('None');
        }, 'Не удалось добавить этап.');
      }}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 gap-1">
            Название нового этапа
            <input required maxLength={100} value={newTitle} onChange={event => setNewTitle(event.target.value)}
              disabled={busy} className="w-64 max-w-full rounded-lg border border-slate-300 px-2 py-1" />
          </label>
          <label className="grid gap-1">
            Тип нового этапа
            <select value={newFinalKind} onChange={event => setNewFinalKind(event.target.value as SalesRequestFinalKind)}
              disabled={busy} className="rounded-lg border border-slate-300 px-2 py-1">
              {Object.entries(STAGE_TYPES).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}
            </select>
          </label>
          <button type="submit" disabled={busy || !newTitle.trim()}
            className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Добавить этап</button>
        </div>
        <p className="text-xs text-slate-500">{STAGE_TYPE_HELP[newFinalKind]} Тип задаётся при создании этапа.</p>
      </form>
    </div>
  );
}
