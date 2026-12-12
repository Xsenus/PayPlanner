import { useEffect, useState } from 'react';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { InvoiceSummaryBucket } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { exactMoneyCents } from '../../utils/lineItemMoney';

type Journal = 'accountsIncome' | 'accountsExpense' | 'acts';
type Period = { from: string; to: string };
type Props = Period & {
  scope: string;
  invoices: boolean;
  acts: boolean;
  onOpen?: (journal: Journal) => void;
};
type Row = [string, InvoiceSummaryBucket];
const titles = { accountsIncome: 'Доходные счета', accountsExpense: 'Расходные счета', acts: 'Акты' };

// The journals own visibility, reversal and outstanding-amount rules. Never infer
// an outstanding balance by subtracting independently grouped document totals.
async function readSummary(journal: Journal, period: Period, signal: AbortSignal): Promise<Row[]> {
  let rows: Row[];
  if (journal === 'acts') {
    const summary = await apiService.getActsSummary(period, { signal });
    rows = [
      ['Всего', { count: summary.totalCount, amount: summary.totalAmount }],
      ['Созданы', summary.created], ['Переданы', summary.transferred],
      ['Подписаны', summary.signed], ['Расторгнуты', summary.terminated],
    ];
  } else {
    const type = journal === 'accountsIncome' ? 'Income' : 'Expense';
    const summary = await apiService.getInvoicesSummary({ ...period, type }, { signal });
    rows = [
      ['Начислено', summary.total], ['Оплачено', summary.paid],
      ['К оплате', summary.pending], ['Просрочено', summary.overdue],
    ];
  }
  for (const [, bucket] of rows) {
    if (!Number.isSafeInteger(bucket?.count) || bucket.count < 0 || bucket.count > rows[0][1].count
      || exactMoneyCents(bucket.amount) === null || Math.abs(bucket.amount) > Number.MAX_SAFE_INTEGER / 100) {
      throw new Error('Incomplete document summary');
    }
  }
  return rows;
}

function JournalSummary({ journal, from, to, scope, onOpen }: Pick<Props, 'scope' | 'onOpen'> & Period & { journal: Journal }) {
  const [rows, setRows] = useState<Row[] | null>();
  const [attempt, setAttempt] = useState(0);
  const { capture } = useDocumentDeliveryOwner(JSON.stringify([scope, journal, from, to]));
  useEffect(() => {
    const owner = capture();
    if (!owner) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void readSummary(journal, { from, to }, controller.signal)
      .then(result => { if (current()) setRows(result); })
      .catch(() => { if (current()) setRows(null); });
    return () => controller.abort();
  }, [attempt, capture, from, journal, to]);

  return (
    <section aria-label={titles[journal]} className="min-w-0 rounded-lg border border-slate-200 p-4">
      <h3 className="mb-3 font-semibold text-slate-900">{titles[journal]}</h3>
      {rows === undefined ? <p role="status">Загрузка…</p> : rows === null ? (
        <div className="text-sm text-amber-900">
          <p role="alert">Не удалось получить полную сводку.</p>
          <button type="button" className="mt-2 font-medium underline"
            onClick={() => { setRows(undefined); setAttempt(value => value + 1); }}>Повторить загрузку</button>
        </div>
      ) : (
        <dl className="space-y-2 text-sm">
          {rows.map(([label, { count, amount }]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-2">
              <dt className="text-slate-600">{label} · {count}</dt>
              <dd className="font-medium tabular-nums text-slate-900">{formatCurrencySmart(amount).full}</dd>
            </div>
          ))}
        </dl>
      )}
      {onOpen && <button type="button" className="mt-3 text-sm font-medium text-blue-700 underline"
        onClick={() => onOpen(journal)}>Открыть журнал «{titles[journal]}»</button>}
    </section>
  );
}

export function AccountingOverview({ scope, from, to, invoices, acts, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  if (!invoices && !acts) return null;
  const journals: Journal[] = [];
  if (invoices) journals.push('accountsIncome', 'accountsExpense');
  if (acts) journals.push('acts');
  return (
    <section className="rounded-xl border border-slate-200 bg-white px-5 py-4">
      <button type="button" aria-expanded={open} className="flex w-full items-center justify-between text-left font-semibold text-slate-900"
        onClick={() => setOpen(value => !value)}>
        Сводка по документам <span aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && <>
        <p className="mb-3 mt-1 text-sm text-slate-600">
          С {toRuDate(from)} по {toRuDate(to)} по всем доступным документам. У каждой суммы указано количество документов.
          Фильтры денежных операций здесь не применяются.
        </p>
        <div className="grid gap-3 xl:grid-cols-3">
          {journals.map(journal => <JournalSummary key={JSON.stringify([scope, from, to, journal])}
            journal={journal} scope={scope} from={from} to={to} onOpen={onOpen} />)}
        </div>
      </>}
    </section>
  );
}
