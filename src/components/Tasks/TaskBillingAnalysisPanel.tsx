import { WalletCards } from 'lucide-react';
import type { TaskJournalListParams } from '../../services/api';
import { LookupSelect, type LookupSelectOption } from '../ui/LookupSelect';

type BillingFilter = TaskJournalListParams['billingStatus'];
type BillingAnalysis = { unbilled: number; clientCount?: number; withoutClient?: number; fixed: number; nonBillable: number; invoiced: number; unclassified: number };
const russianPlural = new Intl.PluralRules('ru');
const taskNouns: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'задача', few: 'задачи' };
const formatTaskCount = (count: number) => `${count} ${taskNouns[russianPlural.select(count)] ?? 'задач'}`;

export function TaskBillingAnalysisPanel({ billingAnalysis, billingFilter, canFilterWithoutClient, responsibleName, selectedCount, hasSelection, invoiceSelectionError, canCreateInvoice, preparingInvoice, canReconcile, showReconciliation, unbilledOwnerOptions, resumeUnbilledOwner, refreshingUnbilledQueue, onReconcileUnbilledOwner, onBillingFilterClick, onCreateInvoice, onReconcile, onReconcileCase, onReconcileContract }: {
  billingAnalysis: BillingAnalysis;
  billingFilter: BillingFilter;
  canFilterWithoutClient: boolean;
  responsibleName?: string | null;
  selectedCount: number;
  hasSelection: boolean;
  invoiceSelectionError: string | null;
  canCreateInvoice: boolean;
  preparingInvoice: boolean;
  canReconcile: boolean;
  showReconciliation: boolean;
  unbilledOwnerOptions: LookupSelectOption[];
  resumeUnbilledOwner?: LookupSelectOption;
  refreshingUnbilledQueue: boolean;
  onReconcileUnbilledOwner: (value: string) => void;
  onBillingFilterClick: (filter: NonNullable<BillingFilter>) => void;
  onCreateInvoice: () => void;
  onReconcile: () => void;
  onReconcileCase?: () => void;
  onReconcileContract?: () => void;
}) {
  const unbilledClientTaskCount = billingAnalysis.unbilled;
  const { clientCount, withoutClient } = billingAnalysis;
  let counterLabel = `${formatTaskCount(unbilledClientTaskCount)} без счёта`;
  if (clientCount !== undefined && withoutClient !== undefined && clientCount > 0) {
    const clients = `у ${clientCount} ${russianPlural.select(clientCount) === 'one' ? 'клиента' : 'клиентов'}`;
    if (withoutClient > 0 && withoutClient < unbilledClientTaskCount) {
      counterLabel += `: ${formatTaskCount(unbilledClientTaskCount - withoutClient)} ${clients}, ${formatTaskCount(withoutClient)} без клиента`;
    } else if (withoutClient === 0) {
      counterLabel += ` ${clients}`;
    }
  } else if (withoutClient === unbilledClientTaskCount && withoutClient > 0) {
    counterLabel += ' и без клиента';
  }
  const firstUnbilledOwner = unbilledOwnerOptions[0];
  return (
          <section className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-gradient-to-r from-rose-50 to-amber-50 p-3" data-testid="task-unbilled-reminder">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-rose-600 p-2 text-white"><WalletCards className="h-5 w-5" /></span>
              <div>
                <div className="font-semibold text-rose-950">Анализ оплаты задач</div>
                <div className="mt-1 flex flex-wrap gap-2 text-xs font-bold">
                  <button type="button" aria-pressed={billingFilter === 'unbilled'} onClick={() => onBillingFilterClick('unbilled')} title="Показать платные задачи без счёта, включая выполненные" className={`rounded-lg border px-3 py-1.5 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow ${billingFilter === 'unbilled' ? 'border-rose-700 bg-rose-700 text-white ring-2 ring-rose-200' : 'border-rose-300 bg-rose-100 text-rose-900 hover:bg-rose-200'}`}>{counterLabel}</button>
                  <button type="button" aria-pressed={billingFilter === 'fixed'} onClick={() => onBillingFilterClick('fixed')} className={`rounded-lg border px-3 py-1.5 shadow-sm transition hover:-translate-y-0.5 ${billingFilter === 'fixed' ? 'border-violet-700 bg-violet-700 text-white ring-2 ring-violet-200' : 'border-violet-300 bg-violet-100 text-violet-900 hover:bg-violet-200'}`}>По фиксированному договору: {billingAnalysis.fixed}</button>
                  <button type="button" aria-pressed={billingFilter === 'internal'} onClick={() => onBillingFilterClick('internal')} className={`rounded-lg border px-3 py-1.5 shadow-sm transition hover:-translate-y-0.5 ${billingFilter === 'internal' ? 'border-slate-700 bg-slate-700 text-white ring-2 ring-slate-200' : 'border-slate-300 bg-slate-100 text-slate-800 hover:bg-slate-200'}`}>Неоплачиваемые: {billingAnalysis.nonBillable}</button>
                  <button type="button" aria-pressed={billingFilter === 'invoiced'} onClick={() => onBillingFilterClick('invoiced')} className={`rounded-lg border px-3 py-1.5 shadow-sm transition hover:-translate-y-0.5 ${billingFilter === 'invoiced' ? 'border-emerald-700 bg-emerald-700 text-white ring-2 ring-emerald-200' : 'border-emerald-300 bg-emerald-100 text-emerald-900 hover:bg-emerald-200'}`}>Уже включены в счёт: {billingAnalysis.invoiced}</button>
                  {billingAnalysis.unclassified > 0 ? (
                    <button type="button" aria-pressed={billingFilter === 'legacy'} onClick={() => onBillingFilterClick('legacy')} className={`rounded-lg border px-3 py-1.5 shadow-sm transition hover:-translate-y-0.5 ${billingFilter === 'legacy' ? 'border-amber-700 bg-amber-700 text-white ring-2 ring-amber-200' : 'border-amber-300 bg-amber-100 text-amber-900 hover:bg-amber-200'}`}>Нужно распределить: {billingAnalysis.unclassified}</button>
                  ) : null}
                </div>
                <div className="mt-1.5 text-xs leading-5 text-rose-800" data-testid="task-billing-counter-help">
                  {billingFilter === 'unbilledWithoutClient'
                    ? 'Откройте задачу и укажите клиента в её карточке, чтобы включить работу в счёт.'
                    : 'В счётчике показаны платные задачи, которые ещё не вошли в счета.'}
                  {((canFilterWithoutClient && (withoutClient ?? 0) > 0) || billingFilter === 'unbilledWithoutClient') && (
                    <button type="button" className="ml-2 font-semibold underline"
                      aria-pressed={billingFilter === 'unbilledWithoutClient'}
                      onClick={() => onBillingFilterClick('unbilledWithoutClient')}>
                      {billingFilter === 'unbilledWithoutClient' ? 'Снять отбор по клиенту' : 'Показать задачи без клиента'}
                    </button>
                  )}
                </div>
                <div className="mt-1 text-sm text-rose-700">
                  {billingFilter
                    ? 'Категория открыта в таблице ниже. Повторное нажатие снимет отбор по этой категории.'
                    : unbilledClientTaskCount > 0
                    ? 'В очереди остаются и выполненные задачи. Для сверки выберите контрагента в поиске или отметьте его задачи.'
                    : 'Все активные задачи распределены, новых счетов по ним готовить не требуется.'}
                </div>
                <div className={`mt-1 text-xs font-semibold ${responsibleName ? 'text-slate-700' : 'text-amber-800'}`}>
                  {responsibleName
                    ? `Ответственный за счета, акты и договоры: ${responsibleName}`
                    : 'Ответственный за счета, акты и договоры не назначен. Его может выбрать администратор в настройках журнала задач.'}
                </div>
              </div>
            </div>
            {refreshingUnbilledQueue && (
              <p role="status" className="text-sm text-rose-800">Обновляем очередь контрагентов…</p>
            )}
            {firstUnbilledOwner && (
              <div className="w-full max-w-md">
                <LookupSelect presentation="inline-search" label="Контрагенты с задачами без счёта"
                  placeholder="Выберите контрагента для сверки" value="" options={unbilledOwnerOptions}
                  onChange={onReconcileUnbilledOwner} />
                {!hasSelection && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-left text-sm font-medium text-rose-900">
                    {resumeUnbilledOwner && (
                      <button type="button" onClick={() => onReconcileUnbilledOwner(resumeUnbilledOwner.value)} className="underline underline-offset-2">
                        Продолжить сверку: {resumeUnbilledOwner.label}
                      </button>
                    )}
                    {resumeUnbilledOwner?.value !== firstUnbilledOwner.value && (
                      <button type="button" onClick={() => onReconcileUnbilledOwner(firstUnbilledOwner.value)} className="underline underline-offset-2">
                        Начать с первого в очереди: {firstUnbilledOwner.label}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {unbilledClientTaskCount > 0 ? (
              <div className="flex flex-wrap gap-2">
              {showReconciliation ? (
                <button type="button" onClick={onReconcile} disabled={!canReconcile}
                  title={canReconcile ? undefined : 'Выберите контрагента в поиске или отметьте задачи без счёта одного клиента'}
                  className="rounded-xl border border-rose-300 bg-white px-4 py-2.5 text-sm font-semibold text-rose-900 disabled:cursor-not-allowed disabled:opacity-50">
                  Сверка по клиенту
                </button>
              ) : null}
              {onReconcileCase && (
                <button type="button" onClick={onReconcileCase}
                  className="rounded-xl border border-rose-300 bg-white px-4 py-2.5 text-sm font-semibold text-rose-900">
                  Сверить дело
                </button>
              )}
              {onReconcileContract && (
                <button type="button" onClick={onReconcileContract}
                  className="rounded-xl border border-rose-300 bg-white px-4 py-2.5 text-sm font-semibold text-rose-900">
                  Сверить договор
                </button>
              )}
              <button
                type="button"
                onClick={onCreateInvoice}
                disabled={preparingInvoice || selectedCount === 0 || !canCreateInvoice || Boolean(invoiceSelectionError)}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <WalletCards className="h-4 w-4" />
                {preparingInvoice ? 'Проверяем задачи…' : `Подготовить счёт${selectedCount > 0 ? ` (${selectedCount})` : ''}`}
              </button>
              {canCreateInvoice && invoiceSelectionError && (
                <p role="status" className="basis-full text-sm text-rose-800">{invoiceSelectionError}</p>
              )}
              </div>
            ) : null}
          </section>
  );
}
