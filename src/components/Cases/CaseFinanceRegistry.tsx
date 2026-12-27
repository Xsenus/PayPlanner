import { ArrowDownLeft, ArrowUpRight, Loader2, RotateCcw, Scale, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { ApiHttpFailure, apiService } from '../../services/api';
import type {
  CaseFinanceCompanyTotals, CaseFinanceReconciliation, CaseFinanceRegistryKind,
  CaseFinanceRegistryPage, CaseFinanceRegistryQuery, CaseFinanceRegistryRow,
} from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { isHttpErrorStatus } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { TablePagination } from '../ui/TablePagination';

interface RegistryProps {
  caseId: number;
  capture: () => DocumentDeliveryRead | null;
  onAccessDenied: () => void;
}

const kinds = {
  invoice: ['Счета', 'Счёт', 'invoices'],
  payment: ['Платежи', 'Платёж', 'payments'],
  accrual: ['Начисления', 'Начисление', 'payments'],
  contract: ['Договоры', 'Договор', 'contracts'],
  act: ['Акты', 'Акт', 'acts'],
  operation: ['Операции', 'Операция', null],
  powerOfAttorney: ['Доверенности', 'Доверенность', null],
} satisfies Record<CaseFinanceRegistryKind, [string, string, string | null]>;

const metrics = {
  accrued: 'Начислено', paid: 'Оплачено', outstanding: 'Остаток', actual: 'По операциям', difference: 'Разница',
} satisfies Record<keyof CaseFinanceReconciliation, string>;
const tabs = [undefined, ...Object.keys(kinds) as CaseFinanceRegistryKind[]];
const fields = Object.keys(metrics) as (keyof CaseFinanceReconciliation)[];
const pageSizes = [10, 20, 50];
const defaults: CaseFinanceRegistryQuery = { page: 1, pageSize: 20, sort: 'dateDesc' };
const card = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3';
const label = 'min-w-0 text-xs font-medium text-slate-600';
const control = 'mt-1 h-10 w-full min-w-0';

function money(value: number | null, currency = 'RUB') {
  if (value == null) return '—';
  return formatCurrencySmart(value, { currency }).full;
}

function validPage(data: CaseFinanceRegistryPage, caseId: number, query: CaseFinanceRegistryQuery) {
  if (data?.caseId !== caseId || data.page !== query.page || data.pageSize !== query.pageSize ||
    !Number.isSafeInteger(data.total) || data.total < 0 || typeof data.limited !== 'boolean' ||
    !Array.isArray(data.items) || !Array.isArray(data.companies) || !Array.isArray(data.totals) ||
    data.items.length !== Math.max(0, Math.min(query.pageSize, data.total - (query.page - 1) * query.pageSize))) return false;

  const companies = new Map(data.companies.map(company => [company.companyId, company.companyName]));
  const matches = (id: number, name: string) => companies.has(id) && companies.get(id) === name
    && (query.companyId === undefined || query.companyId === id);
  return data.companies.every(company => Number.isSafeInteger(company.companyId) && company.companyId >= 0
      && typeof company.companyName === 'string') && companies.size === data.companies.length
    && new Set(data.totals.map(company => company.companyId)).size === data.totals.length
    && data.totals.every(company => matches(company.companyId, company.companyName)
      && fields.every(field => Number.isFinite(company.income?.[field]) && Number.isFinite(company.expense?.[field])))
    && new Set(data.items.map(row => row.key)).size === data.items.length
    && data.items.every(row => matches(row.companyId, row.companyName) && typeof row.key === 'string' && row.key.length > 0
      && Object.hasOwn(kinds, row.kind) && (!query.kind || query.kind === row.kind)
      && (row.documentId == null || (Number.isSafeInteger(row.documentId) && row.documentId > 0))
      && (row.direction == null || row.direction === 'Income' || row.direction === 'Expense')
      && typeof row.title === 'string' && typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency)
      && [row.number, row.date, row.status].every(text => text == null || typeof text === 'string')
      && [row.amount, row.paid, row.outstanding].every(value => value == null || Number.isFinite(value)));
}

function CompanyComparison({ company }: { company: CaseFinanceCompanyTotals }) {
  return (
    <table className="w-full table-fixed text-right text-sm tabular-nums">
      <caption className="pb-2 text-left font-semibold text-slate-900">{company.companyName}</caption>
      <thead>
        <tr className="text-xs">
          <th scope="col" className="rounded-l-md bg-slate-50 p-2 text-left font-medium text-slate-600">Показатель</th>
          <th scope="col" className="bg-emerald-50 p-2 text-emerald-800">
            <ArrowDownLeft aria-hidden="true" className="mr-1 inline size-3.5" />Доходы
          </th>
          <th scope="col" className="rounded-r-md bg-rose-50 p-2 text-rose-800">
            <ArrowUpRight aria-hidden="true" className="mr-1 inline size-3.5" />Расходы
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {fields.map(field => (
          <tr key={field} className={field === 'difference' ? 'bg-slate-50 font-semibold' : ''}>
            <th scope="row" className="px-2 py-1.5 text-left text-xs font-medium text-slate-600">{metrics[field]}</th>
            {[company.income, company.expense].map((side, index) => (
              <td key={index} className={`px-2 py-1.5 ${field === 'difference' && side.difference !== 0 ? 'text-amber-800' : 'text-slate-900'}`}>
                {money(side[field])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Reconciliation({ totals, filtered }: { totals: CaseFinanceCompanyTotals[]; filtered: boolean }) {
  return (
    <section aria-label="Сверка по компаниям" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold text-slate-900">
          <Scale aria-hidden="true" className="size-4 text-blue-700" />Сверка по компаниям
        </h3>
        <span className="text-xs text-slate-600">Только рубли · все страницы</span>
      </div>
      <div className="grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr))]">
        {totals.map(company => <CompanyComparison key={company.companyId} company={company} />)}
      </div>
      <p className="text-xs leading-relaxed text-slate-600">
        Разница — «Оплачено» минус «По операциям». Стоимость договора и счёта с графиком не прибавляется повторно.
        {filtered && ' Фильтры и разные даты оплаты и операции могут влиять на разницу.'}
      </p>
    </section>
  );
}

// The available width depends on both the application menu and the case sidebar.
const columns = 'min-w-0 gap-2 [@container_registry_(min-width:680px)]:grid-cols-[7rem_minmax(0,1.3fr)_minmax(0,1fr)_minmax(9rem,0.8fr)]';

function RegistryItem({ row }: { row: CaseFinanceRegistryRow }) {
  const [, kind, route] = kinds[row.kind];
  const title = row.number ? `${kind} ${row.number.startsWith('#') ? row.number : `№${row.number}`}` : kind;
  const showDescription = row.title && row.title !== title && row.title !== kind && !/^\s*(?:\{.*\}|\[\s*\{.*\}\s*\])\s*$/su.test(row.title);
  return (
    <li className={`${columns} grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start px-2 py-3 text-sm text-slate-900`}>
      <div className="space-y-1">
        <div className="tabular-nums text-slate-600">{toRuDate(row.date) || 'Без даты'}</div>
        {row.direction && (
          <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${row.direction === 'Income'
            ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>
            {row.direction === 'Income' ? 'Доход' : 'Расход'}
          </span>
        )}
      </div>
      <div className="order-first col-span-2 min-w-0 [@container_registry_(min-width:680px)]:order-none [@container_registry_(min-width:680px)]:col-span-1">
        {route && row.documentId ? (
          <a href={`/${route}/${row.documentId}`} className="font-semibold text-blue-700 hover:underline">{title}</a>
        ) : <span className="font-semibold">{title}</span>}
        {showDescription && <div className="mt-1 text-xs text-slate-600">{row.title}</div>}
        {row.kind === 'powerOfAttorney' && <div className="text-xs text-slate-600">По клиенту, без привязки к делу</div>}
      </div>
      <div className="order-last col-span-2 [@container_registry_(min-width:680px)]:order-none [@container_registry_(min-width:680px)]:col-span-1">
        <span>{row.companyName}</span>
        {row.status && <div className="mt-1 text-xs font-medium text-slate-600">{row.status}</div>}
      </div>
      <div className="space-y-0.5 text-right text-xs tabular-nums text-slate-600">
        <div className="text-sm font-semibold text-slate-900">{money(row.amount, row.currency)}</div>
        {row.paid != null && <div>Оплачено {money(row.paid, row.currency)}</div>}
        {row.outstanding != null && <div>Остаток {money(row.outstanding, row.currency)}</div>}
      </div>
    </li>
  );
}

type Read = { request: CaseFinanceRegistryQuery } & (
  | { data: CaseFinanceRegistryPage; error?: never }
  | { data?: never; error: 'denied' | 'failed' }
);

export function CaseFinanceRegistry(props: RegistryProps) {
  return <RegistryView key={props.caseId} {...props} />;
}

function RegistryView({ caseId, capture, onAccessDenied }: RegistryProps) {
  const [query, setQuery] = useState(defaults);
  const [result, setResult] = useState<Read | null>(null);
  const search = query.search?.trim() || undefined;
  const settled = useDebouncedValue(search, 250);
  const invalid = !!(query.from && query.to && query.from > query.to);
  const ready = !invalid && (!search || settled === search);
  const request = useMemo(() => ready ? { ...query, search } : null, [query, ready, search]);
  const current = result?.request === request ? result : null;
  const data = current?.data;
  const filtered = Boolean(search || query.kind || query.from || query.to);
  const change = (patch: Partial<CaseFinanceRegistryQuery>) => setQuery({ ...query, ...patch, page: 1 });

  useEffect(() => {
    if (!request) return;
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && owner.isCurrent();
    apiService.getCaseFinanceRegistry(caseId, request, { signal: controller.signal }).then(page => {
      if (!isCurrent()) return;
      if (!validPage(page, caseId, request)) throw new Error('Некорректный ответ реестра');
      const last = Math.max(1, Math.ceil(page.total / page.pageSize));
      if (request.page > last) setQuery({ ...request, page: last });
      else setResult({ request, data: page });
    }).catch(error => {
      if (!isCurrent()) return;
      const denied = [401, 403, 404].some(status => error instanceof ApiHttpFailure
        ? error.status === status : isHttpErrorStatus(error, status));
      setResult({ request, error: denied ? 'denied' : 'failed' });
      if (denied) onAccessDenied();
    });
    return () => controller.abort();
  }, [caseId, capture, onAccessDenied, request]);

  if (current?.error === 'denied') {
    return <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Нет доступа к реестру этого дела.</p>;
  }

  return (
    <section aria-label="Реестр финансовых документов" className="min-w-0 space-y-3 [container-name:registry] [container-type:inline-size] [overflow-wrap:anywhere]">
      <div className={card}>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Вид документа">
          {tabs.map(kind => (
            <button type="button" key={kind ?? 'all'} aria-pressed={kind === query.kind} onClick={() => change({ kind })}
              className={`rounded-lg px-2.5 py-2 text-sm font-medium ${kind === query.kind
                ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-slate-100'}`}>
              {kind ? kinds[kind][0] : 'Все записи'}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 items-end gap-3 [@container_registry_(min-width:660px)]:grid-cols-4">
          <label className={`${label} col-span-2`}>
            Поиск по реестру
            <span className="relative block">
              <Search aria-hidden="true" className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <input type="search" value={query.search ?? ''} maxLength={100} onChange={event => change({ search: event.target.value })}
                placeholder="Номер, описание или статус" className={`${control} rounded-lg border border-slate-300 pl-9 pr-3 text-sm`} />
            </span>
          </label>
          <label className={label}>Период с
            <SystemDateInput type="date" aria-label="Период с" className={control} value={query.from ?? ''}
              onChange={event => change({ from: event.target.value || undefined })} />
          </label>
          <label className={label}>Период по
            <SystemDateInput type="date" aria-label="Период по" className={control} value={query.to ?? ''}
              onChange={event => change({ to: event.target.value || undefined })} />
          </label>
          <label className={`${label} col-span-2`}>Компания
            <SystemSelect aria-label="Компания" className={control} value={query.companyId ?? ''}
              onChange={event => change({ companyId: event.target.value ? Number(event.target.value) : undefined })}>
              <option value="">Все компании</option>
              {query.companyId !== undefined && !result?.data?.companies.some(company => company.companyId === query.companyId)
                && <option value={query.companyId}>Выбранная компания</option>}
              {result?.data?.companies.map(company => (
                <option key={company.companyId} value={company.companyId}>{company.companyName}</option>
              ))}
            </SystemSelect>
          </label>
          <label className={label}>Сортировка
            <SystemSelect aria-label="Сортировка" className={control} value={query.sort}
              onChange={event => change({ sort: event.target.value as CaseFinanceRegistryQuery['sort'] })}>
              <option value="dateDesc">Сначала новые</option>
              <option value="dateAsc">Сначала старые</option>
              <option value="amountDesc">Сначала крупные</option>
              <option value="amountAsc">Сначала мелкие</option>
            </SystemSelect>
          </label>
          <button type="button" onClick={() => setQuery({ ...defaults, pageSize: query.pageSize })}
            className="inline-flex min-h-10 items-center justify-center gap-1 rounded-lg px-1 text-sm font-semibold text-blue-700 hover:bg-blue-50">
            <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />Сбросить фильтры
          </button>
        </div>
        <p className="text-xs leading-relaxed text-slate-600">
          Границы периода включены. Для платежей и начислений учитывается плановая дата, для операций — фактическая, для остальных записей — дата документа.
        </p>
      </div>
      {invalid ? (
        <p role="alert" className="text-sm text-rose-700">Дата начала периода позже даты окончания.</p>
      ) : current?.error === 'failed' ? (
        <div role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Не удалось загрузить реестр.{' '}
          <button type="button" className="font-semibold underline" onClick={() => setQuery({ ...query })}>Повторить загрузку</button>
        </div>
      ) : !data ? (
        <div role="status" className="flex items-center gap-2 p-3 text-sm text-slate-600">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Загрузка реестра…
        </div>
      ) : (
        <>
          {data.limited && (
            <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Показаны только доступные записи. Сверка может быть неполной. Учитываются только суммы в рублях.
            </p>
          )}
          {data.totals.length > 0 && <Reconciliation totals={data.totals} filtered={filtered} />}
          <section aria-label="Записи реестра" className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-slate-900">Реестр финансовых документов</h3>
              <span role="status" className="text-sm text-slate-600">
                {data.total > 0 && `${(data.page - 1) * data.pageSize + 1}–${Math.min(data.total, data.page * data.pageSize)} из ${data.total}`}
              </span>
            </div>
            {data.total === 0 ? (
              <p className="text-sm text-slate-600">{filtered || query.companyId !== undefined
                ? 'По выбранным условиям записей нет.' : 'Нет доступных записей по делу.'}</p>
            ) : (
              <>
                <div aria-hidden="true" className={`${columns} hidden rounded-lg bg-slate-50 p-2 text-xs font-semibold text-slate-600 [@container_registry_(min-width:680px)]:grid`}>
                  <span>Дата и тип</span><span>Документ</span><span>Компания и статус</span><span className="text-right">Сумма</span>
                </div>
                <ol className="divide-y divide-slate-100">
                  {data.items.map(row => <RegistryItem key={row.key} row={row} />)}
                </ol>
              </>
            )}
            {data.total > pageSizes[0] && (
              <nav aria-label="Страницы реестра">
                <TablePagination page={data.page} pageSize={data.pageSize} pageSizeOptions={pageSizes} totalItems={data.total}
                  totalPages={Math.ceil(data.total / data.pageSize)} onPageChange={page => setQuery({ ...query, page })}
                  onPageSizeChange={pageSize => change({ pageSize })} className="flex-wrap !gap-2 rounded-lg !border-0 !p-2" />
              </nav>
            )}
          </section>
        </>
      )}
    </section>
  );
}
