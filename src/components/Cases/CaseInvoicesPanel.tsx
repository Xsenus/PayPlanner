import { FilePlus2, FileText, RefreshCw } from 'lucide-react';
import { useCallback, useLayoutEffect } from 'react';
import { apiService } from '../../services/api';
import type { Invoice } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { JournalPagination, JournalPanel } from './CaseJournalShared';
import { useJournalPage } from './useCaseJournal';

interface CaseInvoicesPanelProps {
  caseId: number;
  onCreateInvoice?: () => void;
  onAccess?: (allowed: boolean) => void;
}

function caseInvoiceRow(invoice: Invoice, caseId: number) {
  if (!invoice || !(invoice.clientCaseId === caseId
    || (Array.isArray(invoice.clientCaseIds) && invoice.clientCaseIds.includes(caseId))
    || (Array.isArray(invoice.clientCases) && invoice.clientCases.some(item => item?.id === caseId)))
    || typeof invoice.number !== 'string' || typeof invoice.date !== 'string' || !Number.isFinite(Date.parse(invoice.date))
    || (invoice.type !== 'Income' && invoice.type !== 'Expense') || !Number.isFinite(invoice.amount)) {
    throw new Error('Не удалось проверить данные счёта по делу.');
  }
  const counterparty = [invoice.counterpartyName, invoice.legalEntityName, invoice.clientName]
    .find(name => typeof name === 'string' && name.trim())?.trim();
  // Keep only the fields displayed in this tab, including in the cached page.
  return {
    id: invoice.id, number: invoice.number.trim(), date: invoice.date, type: invoice.type,
    counterparty, amount: invoice.amount,
  };
}

export function CaseInvoicesPanel({ caseId, onCreateInvoice, onAccess }: CaseInvoicesPanelProps) {
  if (!Number.isSafeInteger(caseId) || caseId <= 0) return <p role="alert">Не удалось определить дело.</p>;
  return <CaseInvoicesList key={caseId} caseId={caseId} onCreateInvoice={onCreateInvoice} onAccess={onAccess} />;
}

function CaseInvoicesList({ caseId, onCreateInvoice, onAccess }: CaseInvoicesPanelProps) {
  const load = useCallback(async ({ page, pageSize }: { page: number; pageSize: number }, signal: AbortSignal) => {
    const result = await apiService.getInvoices({ caseId, page, pageSize }, { signal });
    // The invoice API clamps a vanished page to the last one. The journal hook resets its cursor and reloads it.
    const last = Math.max(1, Math.ceil(result.total / pageSize));
    if (result.page !== Math.min(page, last) || !Array.isArray(result.items) || result.items.length > pageSize) {
      throw new Error('Не удалось проверить страницу счетов.');
    }
    return { page, pageSize: result.pageSize, total: result.total, items: result.items.map(item => caseInvoiceRow(item, caseId)) };
  }, [caseId]);
  const list = useJournalPage(`invoices/${caseId}`, 10, load);
  useLayoutEffect(() => {
    if (list.accessDenied) onAccess?.(false);
    else if (!list.loading && !list.error) onAccess?.(true);
  }, [list.accessDenied, list.loading, list.error, onAccess]);

  return (
    <JournalPanel title="Счета по делу" icon={FileText} keepOpen actions={<>
      <button type="button" onClick={list.reload} aria-label={list.error ? 'Повторить загрузку счетов' : 'Обновить счета'}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
        <RefreshCw aria-hidden="true" className="h-4 w-4" />{list.error ? 'Повторить' : 'Обновить'}
      </button>
      {onCreateInvoice && !list.accessDenied && (
        <button type="button" onClick={onCreateInvoice}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700">
          <FilePlus2 aria-hidden="true" className="h-4 w-4" />Создать счёт
        </button>
      )}
    </>}>
      {list.loading ? <p role="status" className="text-slate-500">Загружаем счета…</p>
        : list.error ? <p role="alert" className="text-rose-700">{list.error}</p>
        : !list.items.length ? <p className="text-slate-500">Нет доступных счетов по делу.</p>
        : (
          <ul className="space-y-2">
            {list.items.map(invoice => (
              <li key={invoice.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                  <a href={`/invoices/${invoice.id}`} className="font-semibold text-blue-700 hover:underline">
                    {invoice.number ? `Счёт №${invoice.number}` : 'Счёт без номера'}
                  </a>
                  <p className="text-xs text-slate-500">{toRuDate(invoice.date)} · {invoice.type === 'Income' ? 'Доходный' : 'Расходный'}</p>
                  {invoice.counterparty && <p className="text-slate-700">{invoice.counterparty}</p>}
                </div>
                <span className="font-semibold tabular-nums text-slate-900">{formatCurrencySmart(invoice.amount).full}</span>
              </li>
            ))}
          </ul>
        )}
      <JournalPagination {...list} onChange={list.setPage} label="Страницы счетов" />
    </JournalPanel>
  );
}
