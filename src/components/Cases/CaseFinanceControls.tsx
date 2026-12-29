import { Download, Loader2, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService, ApiHttpFailure } from '../../services/api';
import type { CaseFinanceFilters } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { appliedFinanceFilters, sameFinanceFilters } from './caseFinanceFilters';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';

interface FinanceControlsProps {
  caseId: number;
  filters?: CaseFinanceFilters;
  onApply: (filters?: CaseFinanceFilters) => void;
  canExport: boolean;
  onAccessChange: () => void;
}

export function CaseFinanceControls({ caseId, filters, onApply, canExport, onAccessChange }: FinanceControlsProps) {
  const [draft, setDraft] = useState<CaseFinanceFilters>(filters ?? {});
  const [failure, setFailure] = useState('');
  const values = appliedFinanceFilters(draft);
  const paymentDates = !draft.section || draft.section === 'payments';
  const dateLabel = paymentDates ? 'Дата платежа для отбора' : 'Дата для отбора';
  const documentDate = draft.section === 'powers' ? 'Дата загрузки'
    : draft.section === 'operations' ? 'Дата операции' : 'Дата документа';
  const dirty = !sameFinanceFilters(values, filters);
  const invalid = !!(draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo);
  const exportable = canExport && !dirty && !invalid;
  const delivery = useDocumentDeliveryOwner(JSON.stringify([caseId, filters, exportable]));
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [delivery.scope]);

  const update = (change: CaseFinanceFilters) => {
    setDraft(previous => ({ ...previous, ...change }));
    setFailure('');
  };
  const exportFile = async () => {
    const operation = exportable && delivery.begin('csv');
    if (!operation) return;
    setFailure('');
    const controller = new AbortController();
    request.current = controller;
    try {
      const file = await apiService.exportCaseFinanceCsv(caseId, filters ?? {}, controller.signal);
      if (operation.isCurrent()) downloadBlob(file, `case-${caseId}-finance.csv`);
    } catch (error) {
      if (!operation.isCurrent()) return;
      if (error instanceof ApiHttpFailure && [401, 403, 404].includes(error.status)) {
        setFailure('Экспорт недоступен. Проверьте права на дело и финансовые документы.');
        onAccessChange();
      } else {
        setFailure('Не удалось скачать CSV. Повторите экспорт.');
      }
    } finally {
      if (request.current === controller) request.current = null;
      operation.finish();
    }
  };

  return (
    <form aria-label="Фильтры финансов дела" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3"
      onSubmit={event => {
        event.preventDefault();
        if (invalid || !dirty) return;
        setFailure('');
        onApply(values);
      }}>
      <div className="grid items-end gap-2 min-[416px]:grid-cols-2 sm:grid-cols-[1fr_1fr_1.4fr]">
        <label className="min-w-0 text-xs font-medium text-slate-600">Период с
          <SystemDateInput aria-label="Период с" className="mt-1 w-full" type="date" value={draft.dateFrom ?? ''}
            emptyLabel="С начала" onChange={event => update({ dateFrom: event.target.value })} />
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600">Период по
          <SystemDateInput aria-label="Период по" className="mt-1 w-full" type="date" value={draft.dateTo ?? ''}
            emptyLabel="До конца" onChange={event => update({ dateTo: event.target.value })} />
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600 min-[416px]:col-span-2 sm:col-span-1">{dateLabel}
          <SystemSelect aria-label={dateLabel} className="mt-1 w-full" value={paymentDates ? draft.dateField ?? 'document' : 'document'}
            disabled={!paymentDates}
            onChange={event => update({ dateField: event.target.value as CaseFinanceFilters['dateField'] })}>
            <option value="document">{paymentDates ? 'Текущая дата' : documentDate}</option>
            {paymentDates && <option value="planned">Исходная плановая</option>}
            {paymentDates && <option value="paid">Дата полной оплаты</option>}
          </SystemSelect>
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600">Раздел финансов
          <SystemSelect aria-label="Раздел финансов" className="mt-1 w-full" value={draft.section ?? ''}
            onChange={event => update({ section: (event.target.value || undefined) as CaseFinanceFilters['section'] })}>
            <option value="">Сводка и документы</option>
            <option value="operations">Денежные операции</option>
            <option value="invoices">Счета</option>
            <option value="acts">Акты</option>
            <option value="payments">Платежи</option>
            <option value="contracts">Договоры</option>
            <option value="powers">Доверенности</option>
          </SystemSelect>
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600">Сортировка по дате
          <SystemSelect aria-label="Сортировка по дате" className="mt-1 w-full" value={draft.order === 'asc' ? 'asc' : ''}
            onChange={event => update({ order: event.target.value === 'asc' ? 'asc' : undefined })}>
            <option value="">Сначала новые</option>
            <option value="asc">Сначала старые</option>
          </SystemSelect>
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600 min-[416px]:col-span-2 sm:col-span-1">Поиск по финансам
          <span className="relative mt-1 block">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
            <input type="search" aria-label="Поиск по финансам" maxLength={200} placeholder="Описание, номер, контрагент"
              className="h-10 w-full rounded-lg border border-slate-300 pl-9 pr-2 text-sm font-normal focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              value={draft.search ?? ''} onChange={event => update({ search: event.target.value })} />
          </span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          type="submit" disabled={invalid || !dirty}>Применить</button>
        <button type="button" disabled={!filters && !dirty && !draft.dateField && !draft.search}
          className="rounded-lg px-2 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          onClick={() => { setDraft({}); setFailure(''); if (filters) onApply(undefined); }}>Сбросить</button>
        {canExport && (
          <button type="button" disabled={!exportable || delivery.busy} onClick={() => void exportFile()}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
            {delivery.busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Download aria-hidden="true" className="size-4" />}
            Экспорт CSV
          </button>
        )}
      </div>
      {invalid ? <p role="alert" className="text-sm text-rose-700">Дата начала периода не может быть позже даты окончания.</p>
        : dirty ? <p className="text-xs text-amber-800">Примените изменения, чтобы обновить результаты.</p>
        : <p className="text-xs text-slate-500">Период включает обе даты. {draft.section === 'operations'
            ? 'Учитывается дата операции в журнале.'
            : 'Для счетов, договоров и актов учитывается дата документа, для доверенностей — дата загрузки.'}
          {canExport ? ' В CSV попадут все страницы.' : ''}</p>}
      {failure && <p role="alert" className="text-sm text-rose-700">{failure}</p>}
    </form>
  );
}
